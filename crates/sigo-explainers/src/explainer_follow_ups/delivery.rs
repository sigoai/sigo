//! Verify and route a claimed follow-up, preserving its ledger transitions across disconnects.

use super::{
    AgentStatusState, Attempt, BTreeMap, CORE_TIMEOUT, CoreSession, DeviceId,
    EnvironmentLinkSnapshot, EnvironmentSigner, ExplainerDeps, FollowUpClaim, FollowUpFailure,
    FollowUpJob, FollowUpKind, FollowUpOutcome, FollowUpResponder, FollowUpTerminal, LABEL,
    ORIGINAL_WAIT_TIMEOUT_MS, OriginalDeliveryState, Path, Phase, Provenance, SendOriginalOutcome,
    ServiceClient, TerminalRunParams, Uuid, check_repository, claim, current_link, discard, fail,
    follow_up_prompt, has_active_attempt_on_terminal, inspect_original_delivery, io, ledger,
    now_ms_u64, observe_terminal, proof, send_to_original_terminal, trusted_executable, watch,
    write_bundle,
};

pub(super) async fn deliver(
    state: &ExplainerDeps,
    client: &ServiceClient,
    signer: &EnvironmentSigner,
    link: &EnvironmentLinkSnapshot,
    scope: &str,
    job: FollowUpJob,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    if !state.host.allow_remote_writes {
        return Ok(());
    }
    let intent = &job.intent;
    if intent.environment_id != link.environment_id
        || Uuid::parse_str(intent.id.as_str()).is_err()
        || Uuid::parse_str(intent.follow_up_id.as_str()).is_err()
        || !(1..=(1u64 << 53) - 1).contains(&intent.revision)
    {
        return Ok(());
    }
    let device = proof::verify_job(&job, link.account_id.as_str(), link.environment_id.as_str());
    let attempt = Attempt {
        claim: FollowUpClaim {
            id: intent.id.clone(),
            follow_up_id: intent.follow_up_id.clone(),
            revision: intent.revision,
            attempt: Uuid::new_v4().to_string().parse()?,
        },
        phase: Phase::Reserved,
        core_id: None,
        pane_created_at: None,
        terminal: None,
        outcome: None,
        reported: false,
        bundle_cleaned: false,
        responder: None,
        original_conversation_id: None,
        original_agent: None,
        wait_started_ms: None,
        device_id: device.clone(),
        source: None,
        kind: if intent.kind.as_deref() == Some("code-check") {
            FollowUpKind::CodeCheck
        } else if intent.comment_quotes.is_empty() {
            FollowUpKind::Question
        } else {
            FollowUpKind::QuotedQuestion
        },
    };
    let (key, reservation) = (scope.to_owned(), attempt.clone());
    if !ledger::with_db(state.host.environment.state_dir(), move |db| {
        ledger::reserve(db, &key, &reservation)
    })
    .await?
    {
        return Ok(());
    }
    if !claim(client, signer, link, &attempt).await? {
        discard(state.host.environment.state_dir(), scope, &attempt).await?;
        return Ok(());
    }
    let Some(device) = device else {
        return fail(
            state.host.environment.state_dir(),
            scope,
            &attempt,
            FollowUpFailure::InvalidProof,
        )
        .await
        .map_err(Into::into);
    };
    if !state.host.access.is_trusted_async(&device).await {
        return fail(
            state.host.environment.state_dir(),
            scope,
            &attempt,
            FollowUpFailure::UntrustedDevice,
        )
        .await
        .map_err(Into::into);
    }
    let source = if let Some(launch) = &intent.launch {
        let intent_digest = proof::authorization_digest(link.account_id.as_str(), intent);
        let (key, proof, owner) = (scope.to_owned(), launch.clone(), device.clone());
        let Some(source) = ledger::with_db(state.host.environment.state_dir(), move |db| {
            ledger::consume_authorization(
                db,
                &key,
                &proof.capability,
                owner.as_str(),
                &intent_digest,
                &proof.repository_identity,
                &proof.commit,
                &proof.agent,
            )
        })
        .await?
        else {
            return fail(
                state.host.environment.state_dir(),
                scope,
                &attempt,
                FollowUpFailure::InvalidProof,
            )
            .await
            .map_err(Into::into);
        };
        let (_cancel, mut receiver) = watch::channel(false);
        if sigo_explainer_capture::explainer_sources::verify_repository_checkout(
            &source.repo,
            &launch.repository_identity,
            &launch.commit,
            &mut receiver,
        )
        .await
        .ok()
            != Some(source.repo.clone())
        {
            return fail(
                state.host.environment.state_dir(),
                scope,
                &attempt,
                FollowUpFailure::RepositoryUnavailable,
            )
            .await
            .map_err(Into::into);
        }
        source
    } else {
        let (key, id) = (scope.to_owned(), intent.id.clone());
        let (version, html, note) = (
            intent.version,
            intent.html_digest.clone(),
            intent.source_note_digest.clone(),
        );
        let Some(source) = ledger::with_db(state.host.environment.state_dir(), move |db| {
            ledger::provenance(db, &key, &id, version, &html, &note)
        })
        .await?
        else {
            return fail(
                state.host.environment.state_dir(),
                scope,
                &attempt,
                FollowUpFailure::RepositoryUnavailable,
            )
            .await
            .map_err(Into::into);
        };
        if !check_repository(&source).await {
            return fail(
                state.host.environment.state_dir(),
                scope,
                &attempt,
                FollowUpFailure::RepositoryUnavailable,
            )
            .await
            .map_err(Into::into);
        }
        source
    };
    let bundle = write_bundle(state.host.environment.state_dir(), &attempt, &job, &source)?;
    if let (Some(address), Some(conversation_id)) =
        (&source.terminal_address, &source.conversation_id)
    {
        let busy_with_follow_up = has_active_attempt_on_terminal(
            state.host.environment.state_dir(),
            scope,
            &source.core,
            address.as_str(),
        )
        .await?;
        match inspect_original_delivery(
            state,
            &source.core,
            address.as_str(),
            source.pane_created_at,
            &source.agent,
            conversation_id,
            busy_with_follow_up,
        )
        .await
        {
            OriginalDeliveryState::Ready {
                session,
                created_ms,
                status_state,
            } => {
                deliver_to_original_terminal(
                    state,
                    scope,
                    &attempt,
                    &source,
                    &device,
                    &session,
                    created_ms,
                    status_state,
                    &bundle,
                )
                .await?;
                return Ok(());
            }
            OriginalDeliveryState::Busy | OriginalDeliveryState::TransientError => {
                let mut waiting = attempt.clone();
                waiting.phase = Phase::WaitingForOriginal;
                waiting.core_id = Some(source.core.clone());
                waiting.pane_created_at = None;
                waiting.terminal = None;
                waiting.responder = None;
                waiting.original_conversation_id = Some(conversation_id.clone());
                waiting.original_agent = Some(source.agent.clone());
                waiting.wait_started_ms = Some(now_ms_u64());
                waiting.device_id = Some(device);
                waiting.source = Some(source);
                ledger::save_async(
                    state.host.environment.state_dir(),
                    scope,
                    &attempt,
                    &waiting,
                )
                .await?;
                return Ok(());
            }
            OriginalDeliveryState::Unavailable => {}
        }
    }
    launch_new_agent(state, scope, &attempt, &source, &device, &bundle).await?;
    Ok(())
}

pub(super) async fn advance_waiting_original(
    state: &ExplainerDeps,
    scope: &str,
    attempt: &Attempt,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    if !state.host.allow_remote_writes
        || current_link(&state.host.environment)
            .await
            .is_none_or(|current| ledger::scope(&current) != scope)
    {
        return Ok(());
    }
    let Some(device) = attempt.device_id.as_ref() else {
        return fail(
            state.host.environment.state_dir(),
            scope,
            attempt,
            FollowUpFailure::UntrustedDevice,
        )
        .await
        .map_err(Into::into);
    };
    if !state.host.access.is_trusted_async(device).await {
        return fail(
            state.host.environment.state_dir(),
            scope,
            attempt,
            FollowUpFailure::UntrustedDevice,
        )
        .await
        .map_err(Into::into);
    }
    let Some(source) = attempt.source.as_ref() else {
        return fail(
            state.host.environment.state_dir(),
            scope,
            attempt,
            FollowUpFailure::LaunchUnconfirmed,
        )
        .await
        .map_err(Into::into);
    };
    let bundle = ledger::directory(state.host.environment.state_dir())?
        .join(format!("{}.json", attempt.claim.attempt));
    if !bundle.is_file() {
        return fail(
            state.host.environment.state_dir(),
            scope,
            attempt,
            FollowUpFailure::LaunchUnconfirmed,
        )
        .await
        .map_err(Into::into);
    }
    let (Some(address), Some(conversation_id)) =
        (&source.terminal_address, &source.conversation_id)
    else {
        launch_new_agent(state, scope, attempt, source, device, &bundle).await?;
        return Ok(());
    };
    let busy_with_follow_up = has_active_attempt_on_terminal(
        state.host.environment.state_dir(),
        scope,
        &source.core,
        address.as_str(),
    )
    .await?;
    match inspect_original_delivery(
        state,
        &source.core,
        address.as_str(),
        attempt.pane_created_at.or(source.pane_created_at),
        &source.agent,
        conversation_id,
        busy_with_follow_up,
    )
    .await
    {
        OriginalDeliveryState::Ready {
            session,
            created_ms,
            status_state,
        } => {
            deliver_to_original_terminal(
                state,
                scope,
                attempt,
                source,
                device,
                &session,
                created_ms,
                status_state,
                &bundle,
            )
            .await?;
        }
        OriginalDeliveryState::Busy | OriginalDeliveryState::TransientError => {
            let started = attempt.wait_started_ms.unwrap_or_else(now_ms_u64);
            if now_ms_u64().saturating_sub(started) >= ORIGINAL_WAIT_TIMEOUT_MS {
                launch_new_agent(state, scope, attempt, source, device, &bundle).await?;
            }
        }
        OriginalDeliveryState::Unavailable => {
            launch_new_agent(state, scope, attempt, source, device, &bundle).await?;
        }
    }
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
async fn deliver_to_original_terminal(
    state: &ExplainerDeps,
    scope: &str,
    prior: &Attempt,
    source: &Provenance,
    device: &DeviceId,
    session: &CoreSession,
    created_ms: u64,
    status_state: AgentStatusState,
    bundle: &Path,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    if current_link(&state.host.environment)
        .await
        .is_none_or(|current| ledger::scope(&current) != scope)
        || !state.host.access.is_trusted_async(device).await
    {
        return fail(
            state.host.environment.state_dir(),
            scope,
            prior,
            FollowUpFailure::UntrustedDevice,
        )
        .await
        .map_err(Into::into);
    }
    let Some(address) = source.terminal_address.as_ref() else {
        return launch_new_agent(state, scope, prior, source, device, bundle).await;
    };
    let terminal = FollowUpTerminal {
        core_id: source.core.clone(),
        address: address.clone(),
    };
    let wait_started_ms = prior.wait_started_ms.or_else(|| Some(now_ms_u64()));
    let mut sending = prior.clone();
    sending.phase = Phase::SendingToOriginal;
    sending.core_id = Some(source.core.clone());
    sending.pane_created_at = Some(created_ms);
    sending.terminal = Some(terminal.clone());
    sending.responder = Some(FollowUpResponder::OriginalConversation);
    sending.original_conversation_id = source.conversation_id.clone();
    sending.original_agent = Some(source.agent.clone());
    sending.wait_started_ms = wait_started_ms;
    sending.device_id = Some(device.clone());
    sending.source = Some(source.clone());
    sending.outcome = None;
    sending.reported = false;
    if !ledger::save_async(state.host.environment.state_dir(), scope, prior, &sending).await? {
        return Ok(());
    }
    let prompt = follow_up_prompt(bundle, prior.kind);
    match send_to_original_terminal(session, terminal.address.as_str(), status_state, prompt).await
    {
        SendOriginalOutcome::Sent | SendOriginalOutcome::Ambiguous => {
            let mut active = sending.clone();
            active.phase = Phase::Active;
            active.outcome = Some(FollowUpOutcome::Active {
                terminal,
                responder: Some(FollowUpResponder::OriginalConversation),
            });
            active.reported = false;
            // Ignore CAS miss if the agent already settled the attempt via `sigo explainer answer`.
            let _ =
                ledger::save_async(state.host.environment.state_dir(), scope, &sending, &active)
                    .await?;
            Ok(())
        }
        SendOriginalOutcome::RetryBusy => {
            let started = wait_started_ms.unwrap_or_else(now_ms_u64);
            if now_ms_u64().saturating_sub(started) >= ORIGINAL_WAIT_TIMEOUT_MS {
                return launch_new_agent(state, scope, &sending, source, device, bundle).await;
            }
            let mut waiting = sending.clone();
            waiting.phase = Phase::WaitingForOriginal;
            waiting.pane_created_at = None;
            waiting.terminal = None;
            waiting.responder = None;
            waiting.outcome = None;
            waiting.reported = false;
            let _ = ledger::save_async(
                state.host.environment.state_dir(),
                scope,
                &sending,
                &waiting,
            )
            .await;
            Ok(())
        }
        SendOriginalOutcome::Gone => {
            launch_new_agent(state, scope, &sending, source, device, bundle).await
        }
    }
}

async fn launch_new_agent(
    state: &ExplainerDeps,
    scope: &str,
    prior: &Attempt,
    source: &Provenance,
    device: &DeviceId,
    bundle: &Path,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let program = match source.agent.as_str() {
        "claude-code" => trusted_executable("claude"),
        "codex" => trusted_executable("codex"),
        _ => None,
    };
    let Some(program) = program else {
        return fail(
            state.host.environment.state_dir(),
            scope,
            prior,
            FollowUpFailure::AgentUnavailable,
        )
        .await
        .map_err(Into::into);
    };
    let Some((_, session)) = state.host.streams.find_core_session(&source.core).await else {
        return fail(
            state.host.environment.state_dir(),
            scope,
            prior,
            FollowUpFailure::AgentUnavailable,
        )
        .await
        .map_err(Into::into);
    };
    let mut launching = prior.clone();
    launching.phase = Phase::LaunchIntent;
    launching.core_id = Some(source.core.clone());
    launching.pane_created_at = None;
    launching.terminal = None;
    launching.responder = Some(FollowUpResponder::NewAgent);
    launching.original_conversation_id = None;
    launching.original_agent = None;
    launching.source = Some(source.clone());
    launching.outcome = None;
    launching.reported = false;
    if !ledger::save_async(state.host.environment.state_dir(), scope, prior, &launching).await? {
        return Ok(());
    }
    if current_link(&state.host.environment)
        .await
        .is_none_or(|current| ledger::scope(&current) != scope)
        || !state.host.access.is_trusted_async(device).await
    {
        return fail(
            state.host.environment.state_dir(),
            scope,
            &launching,
            FollowUpFailure::UntrustedDevice,
        )
        .await
        .map_err(Into::into);
    }
    let mut watcher = state
        .host
        .access
        .watch_device_async(device)
        .await
        .map_err(io::Error::other)?;
    let prompt = follow_up_prompt(bundle, prior.kind);
    let cwd = source
        .repo
        .to_str()
        .ok_or_else(|| io::Error::other("Invalid repository path"))?;
    let run = session.terminal_run(TerminalRunParams {
        argv: Some(vec![program, prompt]),
        cwd: Some(cwd.to_owned()),
        labels: Some(BTreeMap::from([(
            LABEL.to_owned(),
            prior.claim.attempt.to_string(),
        )])),
        no_parent: Some(true),
        ..Default::default()
    });
    tokio::select! {
        biased;
        () = watcher.revoked() => {}
        _ = tokio::time::timeout(CORE_TIMEOUT, run) => {}
    }
    // Even a timed-out call might have reached Core. Reconcile its unique label; never launch again.
    observe_terminal(state, scope, &launching).await?;
    Ok(())
}
