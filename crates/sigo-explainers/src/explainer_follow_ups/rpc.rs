use sigo_types::id::{ExplainerId, ExplainerPublishId};
use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::explainers::v1::{AnswerRequest, AnswerResponse, ExplainerService};
use sigo_rpc::{StatusCode, Trailer};
use sigo_service_client::explainer_delivery::{FollowUpOutcome, FollowUpResponder};
use sigo_types::error::codes;

use super::ledger::FollowUpKind;
use super::{CORE_TIMEOUT, LABEL, clean_bundle, current_link, ledger, trusted_executable};
use crate::explainer_follow_ups::ExplainerDeps;
use sigo_access::{DaemonAuthorizer, LocalOwnerCtx};
use sigo_git::{NO_FETCH_ENV, build_hardened_readonly_git_args};
use sigo_inbox::AgentContext;
use sigo_types::peer::{PeerCredentials, PeerOrigin};

/// Generated `sigo.explainers.v1.ExplainerService` implementation mounted on `DaemonRouter`
/// (ADR-0081).
pub(crate) struct ExplainerFollowUps {
    state: Arc<ExplainerDeps>,
}

impl ExplainerFollowUps {
    pub(crate) fn new(state: Arc<ExplainerDeps>) -> Self {
        Self { state }
    }
}

pub(crate) struct ExplainerAssignment {
    pub(crate) explainer_id: ExplainerId,
    pub(crate) publish_id: ExplainerPublishId,
}

pub(crate) async fn assignment_for_caller(
    state: &ExplainerDeps,
    peer: &PeerCredentials,
) -> Result<Option<ExplainerAssignment>, Trailer> {
    if peer.origin != PeerOrigin::UnixSocket || !peer.is_local_owner {
        return Err(permission_denied());
    }
    let Some((_, attempt)) = find_assignment(state, peer).await? else {
        return Ok(None);
    };
    assignment_from_attempt(&attempt)
}

fn assignment_from_attempt(
    attempt: &ledger::Attempt,
) -> Result<Option<ExplainerAssignment>, Trailer> {
    if matches!(
        attempt.phase,
        ledger::Phase::Active | ledger::Phase::SendingToOriginal
    ) {
        return Ok(Some(ExplainerAssignment {
            explainer_id: attempt.claim.id.clone(),
            publish_id: attempt.claim.attempt.clone(),
        }));
    }
    // Original conversation terminals return to normal publishing once the active follow-up settles
    // or while a queued follow-up is waiting for the terminal to become ready.
    if attempt.phase == ledger::Phase::WaitingForOriginal
        || attempt.responder == Some(FollowUpResponder::OriginalConversation)
    {
        return Ok(None);
    }
    if matches!(attempt.outcome, Some(FollowUpOutcome::Answered { .. })) {
        return Ok(Some(ExplainerAssignment {
            explainer_id: attempt.claim.id.clone(),
            publish_id: attempt.claim.attempt.clone(),
        }));
    }
    Err(permission_denied())
}

async fn find_assignment(
    state: &ExplainerDeps,
    peer: &PeerCredentials,
) -> Result<Option<(String, ledger::Attempt)>, Trailer> {
    let Some(link) = current_link(&state.host.environment).await else {
        return Ok(None);
    };
    let scope = ledger::scope(&link);
    let AgentContext::Agent(pane) = state
        .host
        .callers
        .classify(peer, &link.environment_id)
        .await
    else {
        return Ok(None);
    };
    let created = pane.created_at.ok_or_else(permission_denied)?;
    if current_link(&state.host.environment)
        .await
        .is_none_or(|current| ledger::scope(&current) != scope)
    {
        return Err(permission_denied());
    }
    let (key, terminal) = (scope.clone(), pane.terminal.clone());
    let attempt = ledger::with_db(state.host.environment.state_dir(), move |db| {
        ledger::for_pane(
            db,
            &key,
            terminal.core_id.as_str(),
            terminal.address.as_str(),
            created,
        )
    })
    .await
    .map_err(|_| unavailable())?;
    if let Some(attempt) = attempt {
        return Ok(Some((scope, attempt)));
    }
    // Core may have accepted a new-agent terminal before the worker records the pane in its ledger.
    // Refuse an unbound publication until that assignment is visible.
    let (_, core) = state
        .host
        .streams
        .find_core_session(&pane.terminal.core_id)
        .await
        .ok_or_else(unavailable)?;
    let terminal = tokio::time::timeout(
        CORE_TIMEOUT,
        core.terminal_get(pane.terminal.address.as_str()),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(|_| unavailable())?;
    if terminal.created_ms != created || terminal.labels.contains_key(LABEL) {
        return Err(unavailable());
    }
    Ok(None)
}

fn validate_choices(raw: &[String], needs_you: bool) -> Result<Vec<String>, Trailer> {
    if raw.is_empty() {
        return Ok(Vec::new());
    }
    if !needs_you || raw.len() > 4 {
        return Err(invalid_answer());
    }
    let mut choices = Vec::with_capacity(raw.len());
    for item in raw {
        let trimmed = item.trim();
        if trimmed.is_empty() || trimmed.encode_utf16().count() > 120 {
            return Err(invalid_answer());
        }
        choices.push(trimmed.to_owned());
    }
    Ok(choices)
}

async fn current_repo_head(repo: &Path) -> Option<String> {
    let args =
        build_hardened_readonly_git_args(&["rev-parse", "--verify", "HEAD^{commit}"]).ok()?;
    let git = trusted_executable("git")?;
    let mut command = tokio::process::Command::new(git);
    command
        .args(args)
        .current_dir(repo)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("GIT_") {
            command.env_remove(key);
        }
    }
    command
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .envs(NO_FETCH_ENV.iter().copied());
    let output = tokio::time::timeout(Duration::from_secs(3), command.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let commit = std::str::from_utf8(&output.stdout).ok()?.trim();
    if matches!(commit.len(), 40 | 64)
        && commit
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
    {
        Some(commit.to_owned())
    } else {
        None
    }
}

impl ExplainerService<DaemonAuthorizer> for ExplainerFollowUps {
    async fn answer(
        &self,
        caller: LocalOwnerCtx,
        request: AnswerRequest,
    ) -> Result<AnswerResponse, Trailer> {
        let peer = caller.peer();
        if peer.origin != PeerOrigin::UnixSocket {
            return Err(permission_denied());
        }
        let answer = request.answer.trim();
        if answer.is_empty() || answer.encode_utf16().count() > 8000 {
            return Err(invalid_answer());
        }
        if request.checked && request.needs_you {
            return Err(invalid_answer());
        }
        let choices = validate_choices(&request.choices, request.needs_you)?;
        for _ in 0..5 {
            let (scope, attempt) = find_assignment(&self.state, peer)
                .await?
                .ok_or_else(permission_denied)?;
            if request.checked && attempt.kind != FollowUpKind::CodeCheck {
                return Err(invalid_answer());
            }
            let response = AnswerResponse {
                follow_up_id: attempt.claim.follow_up_id.to_string(),
            };
            if !request.needs_you
                && let Some(FollowUpOutcome::Answered {
                    answer: prior,
                    checked: prior_checked,
                    ..
                }) = &attempt.outcome
                && prior == answer
                && *prior_checked == request.checked
            {
                return Ok(response);
            }
            if request.needs_you
                && let Some(FollowUpOutcome::NeedsYou {
                    question: prior,
                    choices: prior_choices,
                    ..
                }) = &attempt.outcome
                && prior == answer
                && *prior_choices == choices
            {
                return Ok(response);
            }
            if !matches!(
                attempt.phase,
                ledger::Phase::Active | ledger::Phase::SendingToOriginal
            ) {
                return Err(permission_denied());
            }
            let checked_commit = if request.checked {
                if let Some(source) = &attempt.source {
                    current_repo_head(&source.repo).await
                } else {
                    None
                }
            } else {
                None
            };
            let responder = Some(attempt.responder.unwrap_or(FollowUpResponder::NewAgent));
            let mut result = attempt.clone();
            result.phase = ledger::Phase::Settled;
            result.reported = false;
            result.outcome = Some(if request.needs_you {
                FollowUpOutcome::NeedsYou {
                    question: answer.to_owned(),
                    choices: choices.clone(),
                    responder,
                }
            } else {
                FollowUpOutcome::Answered {
                    answer: answer.to_owned(),
                    responder,
                    checked: request.checked,
                    checked_commit,
                }
            });
            if ledger::save_async(
                self.state.host.environment.state_dir(),
                &scope,
                &attempt,
                &result,
            )
            .await
            .map_err(|_| unavailable())?
            {
                let _ =
                    clean_bundle(self.state.host.environment.state_dir(), &scope, &result).await;
                self.state.wake_follow_ups();
                return Ok(response);
            }
        }
        Err(unavailable())
    }
}

fn permission_denied() -> Trailer {
    Trailer::error(
        StatusCode::PermissionDenied,
        codes::PERMISSION_DENIED,
        "Answer from the agent terminal assigned to this Explainer follow-up.",
    )
}

fn invalid_answer() -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        "",
        "Enter an answer of 1 to 8000 characters.",
    )
}

fn unavailable() -> Trailer {
    Trailer::error(
        StatusCode::Unavailable,
        "",
        "Could not save the answer. Try again.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_service_client::explainer_delivery::{FollowUpClaim, FollowUpFailure};

    fn base_attempt(phase: ledger::Phase, responder: Option<FollowUpResponder>) -> ledger::Attempt {
        ledger::Attempt {
            claim: FollowUpClaim {
                id: "explainer-1".parse().unwrap(),
                follow_up_id: "fu-1".parse().unwrap(),
                revision: 1,
                attempt: "attempt-1".parse().unwrap(),
            },
            phase,
            core_id: Some("local".parse().unwrap()),
            pane_created_at: Some(99),
            terminal: None,
            outcome: None,
            reported: false,
            bundle_cleaned: false,
            responder,
            original_conversation_id: None,
            original_agent: None,
            wait_started_ms: None,
            device_id: None,
            source: None,
            kind: FollowUpKind::Question,
        }
    }

    #[test]
    fn original_terminal_publish_is_allowed_while_waiting_or_after_failed_or_settled() {
        assert!(
            assignment_from_attempt(&base_attempt(ledger::Phase::WaitingForOriginal, None))
                .unwrap()
                .is_none()
        );
        let mut failed_original = base_attempt(
            ledger::Phase::Settled,
            Some(FollowUpResponder::OriginalConversation),
        );
        failed_original.outcome = Some(FollowUpOutcome::Failed {
            failure: FollowUpFailure::AgentExited,
        });
        assert!(assignment_from_attempt(&failed_original).unwrap().is_none());

        assert!(
            assignment_from_attempt(&base_attempt(
                ledger::Phase::SendingToOriginal,
                Some(FollowUpResponder::OriginalConversation),
            ))
            .unwrap()
            .is_some()
        );
        assert!(
            assignment_from_attempt(&base_attempt(
                ledger::Phase::Active,
                Some(FollowUpResponder::OriginalConversation),
            ))
            .unwrap()
            .is_some()
        );
    }
}
