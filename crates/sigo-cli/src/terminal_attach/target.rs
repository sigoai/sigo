use super::{
    AttachState, CLOUD_PROBE_WAIT, CLOUD_READINESS_WAIT, CLOUD_RETRY_INTERVAL, CatalogEntry,
    CliError, CloudEnvironmentState, CloudWakeOutcome, ComputerCatalog, Duration,
    EnvironmentCatalog, ErrorCode, FailureContext, Instant, OutputWriter, Path,
    REMOTE_CATALOG_TIMEOUT, ReferenceResolution, RemoteConnectError, ResourceKind, ServiceClient,
    ServiceError, TerminalReference, ensure_local_daemon_running, fetch_local_catalog,
    get_remote_workbench_catalog, load_computer_catalog, parse_reference,
    project_workbench_catalog, read_environment_id_if_exists, read_reference_context,
    recv_stop_signal, require_generation, resolve_pane_or_fail, resolve_reference, select_computer,
    service_failure,
};
use std::fmt::Write as _;

pub(super) struct RemoteAttachTarget {
    pub(super) catalog: ComputerCatalog,
    pub(super) entry: CatalogEntry,
}

pub(super) enum AttachTarget {
    Local,
    Remote(Box<RemoteAttachTarget>),
}

pub(super) enum PreparedAttach {
    Ready {
        target: AttachTarget,
        reference: TerminalReference,
    },
    Cancelled,
}

fn report_cloud_progress(output: &mut OutputWriter<'_>, state: &'static str, message: &str) {
    // Cloud progress stays visible on stderr even when stdout carries NDJSON.
    if output.is_json() {
        output.progress(message);
    }
    AttachState::report(output, state, Some(message));
}

fn cloud_timeout_error() -> CliError {
    CliError::new(
        ErrorCode::CloudWakeFailed,
        "The selected Terminal did not become ready after the Cloud wake request.",
        "Check the Computer's connection and the Terminal reference with sigo terminal list, then retry attach.",
    )
}

fn cloud_quota_error() -> CliError {
    CliError::new(
        ErrorCode::CloudWakeFailed,
        "The account has used its daily Cloud runtime.",
        "Check your Cloud plan or retry attach after the daily allowance resets.",
    )
}

fn resolve_remote_pane_ref(
    resp: &EnvironmentCatalog,
    computer_name: &str,
    selector: Option<&str>,
    require_ready: bool,
) -> Option<TerminalReference> {
    let mut patched = resp.clone();
    if !computer_name.is_empty() {
        computer_name.clone_into(&mut patched.name);
    }
    let projected =
        project_workbench_catalog(&patched, Some(ResourceKind::Pane), read_reference_context())
            .ok()?;
    let ReferenceResolution::Resolved { location } = resolve_reference(
        &projected.catalog,
        ResourceKind::Pane,
        selector,
        Some(&projected.context),
    ) else {
        return None;
    };
    let target_id = location.target_id?;
    let address = location.terminal_address?;
    if require_ready {
        let ready = resp.targets.iter().any(|t| {
            t.id == target_id.as_str()
                && t.status == "ready"
                && t.terminals
                    .iter()
                    .any(|term| term.terminal_id == address.as_str())
        });
        if !ready {
            return None;
        }
    }
    Some(TerminalReference {
        environment_id: location.computer_id,
        core_id: target_id,
        address,
    })
}

fn encode_computer_part(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if matches!(byte, b'%' | b':' | b'/') {
            let _ = write!(out, "%{byte:02X}");
        } else {
            out.push(byte as char);
        }
    }
    out
}

async fn try_read_remote_attach_target(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    entry: &CatalogEntry,
    selector: Option<&str>,
    timeout: Duration,
    require_ready: bool,
) -> Result<TerminalReference, RemoteConnectError> {
    let resp = get_remote_workbench_catalog(state_dir, catalog, entry, timeout).await?;
    if resp.environment_id != entry.computer.id.as_str() {
        return Err(RemoteConnectError::Unconfirmed(CliError::new(
            ErrorCode::Failed,
            "Unexpected Computer catalog reply.",
            "sigo terminal list",
        )));
    }
    match resolve_remote_pane_ref(&resp, &entry.computer.name, selector, require_ready) {
        Some(term_ref) => Ok(term_ref),
        None => {
            if require_ready {
                Err(RemoteConnectError::ComputerOffline(CliError::new(
                    ErrorCode::ComputerOffline,
                    "The selected core is unavailable.",
                    "sigo status",
                )))
            } else {
                Err(RemoteConnectError::Other(CliError::new(
                    ErrorCode::Failed,
                    "The selected Terminal is unavailable.",
                    "sigo terminal list",
                )))
            }
        }
    }
}

#[cfg(unix)]
async fn select_remote_computer(
    state_dir: &Path,
    reference: Option<&str>,
) -> Result<Option<(ComputerCatalog, CatalogEntry)>, CliError> {
    let Some(comp) = reference
        .and_then(|sel| parse_reference(sel, ResourceKind::Pane))
        .and_then(|parts| parts.computer)
    else {
        return Ok(None);
    };
    let local_id = read_environment_id_if_exists(state_dir).await;
    if local_id.as_ref().is_some_and(|id| {
        id.as_str() == comp || id.as_str().to_lowercase().starts_with(&comp.to_lowercase())
    }) {
        return Ok(None);
    }
    let encoded = encode_computer_part(&comp);
    let local = fetch_local_catalog(state_dir).await;
    if let Ok(local) = &local
        && matches!(
            resolve_reference(&local.catalog, ResourceKind::Computer, Some(&encoded), None),
            ReferenceResolution::Resolved { .. }
        )
    {
        return Ok(None);
    }

    // Without a local daemon, only a confirmed remote selection should trigger the
    // offline error before any Cloud wake attempt.
    let selected = async {
        let catalog = load_computer_catalog(state_dir).await?;
        let entry = select_computer(&catalog, Some(&encoded), "sigo terminal attach")?.clone();
        Ok((!entry.computer.local).then_some((catalog, entry)))
    }
    .await;
    if local.is_err() {
        return Ok(selected.ok().flatten());
    }
    selected
}

#[cfg(unix)]
pub(super) async fn prepare_attach_target(
    state_dir: &Path,
    reference: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<PreparedAttach, CliError> {
    if let Some(sel) = reference
        && parse_reference(sel, ResourceKind::Pane).is_none()
    {
        return Err(CliError::new(
            ErrorCode::Usage,
            format!(
                "Invalid Terminal reference: {sel}. Use {}.",
                ResourceKind::Pane.usage()
            ),
            "sigo terminal attach --help",
        ));
    }

    let remote_selection = select_remote_computer(state_dir, reference).await?;
    let Some((catalog, entry)) = remote_selection else {
        let projected = fetch_local_catalog(state_dir).await?;
        let (row, _loc) =
            resolve_pane_or_fail(&projected, reference, "sigo terminal attach", false)?;
        return Ok(PreparedAttach::Ready {
            target: AttachTarget::Local,
            reference: TerminalReference {
                environment_id: row.computer_id.to_string().into(),
                core_id: row.target_id.to_string().into(),
                address: row.address.to_string().into(),
            },
        });
    };

    prepare_remote_target(state_dir, reference, output, catalog, entry).await
}

async fn prepare_remote_target(
    state_dir: &Path,
    reference: Option<&str>,
    output: &mut OutputWriter<'_>,
    catalog: ComputerCatalog,
    entry: CatalogEntry,
) -> Result<PreparedAttach, CliError> {
    use tokio::signal::unix::{SignalKind, signal};

    // Remote Computer attach path with Cloud auto-wake (mirrors apps/cli/src/cloud-terminal-attach.ts).
    // 1. Originating local daemon MUST be running before any remote access or Cloud wake!
    if let Err(err) = ensure_local_daemon_running(state_dir).await {
        return Err(err.into_cli_error());
    }

    let mut sigint = signal(SignalKind::interrupt()).ok();
    let mut sigterm = signal(SignalKind::terminate()).ok();
    let mut sighup = signal(SignalKind::hangup()).ok();
    let mut sigquit = signal(SignalKind::quit()).ok();

    // 2. Initial read attempt if directory says Computer is online.
    let initial_err = if entry.computer.online {
        tokio::select! {
            biased;
            () = recv_stop_signal(&mut sigint, &mut sigterm, &mut sighup, &mut sigquit) => {
                return Ok(PreparedAttach::Cancelled);
            }
            res = try_read_remote_attach_target(
                state_dir,
                &catalog,
                &entry,
                reference,
                REMOTE_CATALOG_TIMEOUT,
                false,
            ) => match res {
                Ok(term_ref) => {
                    return Ok(PreparedAttach::Ready {
                        target: AttachTarget::Remote(Box::new(RemoteAttachTarget {
                            catalog,
                            entry,
                        })),
                        reference: term_ref,
                    });
                }
                Err(err) => err,
            }
        }
    } else {
        RemoteConnectError::ComputerOffline(CliError::new(
            ErrorCode::ComputerOffline,
            "The selected Computer is offline.",
            "sigo computer list",
        ))
    };

    if !initial_err.is_cloud_wake_eligible() {
        return Err(initial_err.into_cli_error());
    }

    // 3. Check Cloud environment status (zero-wake GET /v1/cloud/environments/:id).
    let deadline = Instant::now() + CLOUD_READINESS_WAIT;
    let probe_client = ServiceClient::with_timeout(catalog.service.clone(), CLOUD_PROBE_WAIT)
        .map_err(|_| {
            CliError::new(
                ErrorCode::CloudWakeFailed,
                "Could not check the selected Cloud Computer with the Service.",
                "Check your Service connection and account with sigo whoami, then retry attach.",
            )
        })?;

    let status_res = tokio::select! {
        biased;
        () = recv_stop_signal(&mut sigint, &mut sigterm, &mut sighup, &mut sigquit) => {
            return Ok(PreparedAttach::Cancelled);
        }
        res = probe_client.fetch_cloud_environment_status(catalog.bearer.expose_secret(), &entry.computer.id) => res,
    };

    let mut status = match status_res {
        Ok(st) if st.environment_id == entry.computer.id => st,
        Err(ServiceError::NotFound) => return Err(initial_err.into_cli_error()),
        _ => {
            return Err(CliError::new(
                ErrorCode::CloudWakeFailed,
                "Could not check the selected Cloud Computer with the Service.",
                "Check your Service connection and account with sigo whoami, then retry attach.",
            ));
        }
    };

    let generation = require_generation(entry.generation.as_deref())?.to_owned();

    // 4. If directory showed offline, try one quick probe before spending Cloud runtime.
    if !entry.computer.online {
        let probe_res = tokio::select! {
            biased;
            () = recv_stop_signal(&mut sigint, &mut sigterm, &mut sighup, &mut sigquit) => {
                return Ok(PreparedAttach::Cancelled);
            }
            res = try_read_remote_attach_target(
                state_dir,
                &catalog,
                &entry,
                reference,
                CLOUD_PROBE_WAIT,
                true,
            ) => res,
        };
        match probe_res {
            Ok(term_ref) => {
                return Ok(PreparedAttach::Ready {
                    target: AttachTarget::Remote(Box::new(RemoteAttachTarget { catalog, entry })),
                    reference: term_ref,
                });
            }
            Err(err) if !err.is_cloud_wake_eligible() => return Err(err.into_cli_error()),
            Err(_) => {}
        }
    }

    // 5. Wake if Hibernated!
    if status.state == CloudEnvironmentState::Hibernated {
        report_cloud_progress(output, "waking", "Waking Cloud Computer...");
        let wake_client = ServiceClient::with_timeout(
            catalog.service.clone(),
            CLOUD_READINESS_WAIT,
        )
        .map_err(|_| {
            CliError::new(
                ErrorCode::CloudWakeFailed,
                "The Service could not wake the selected Cloud Computer.",
                "Check your Cloud plan and the Computer in the Workbench, then retry attach.",
            )
        })?;
        let wake_res = tokio::select! {
            biased;
            () = recv_stop_signal(&mut sigint, &mut sigterm, &mut sighup, &mut sigquit) => {
                return Ok(PreparedAttach::Cancelled);
            }
            () = tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)) => {
                return Err(cloud_timeout_error());
            }
            res = wake_client.wake_cloud_environment(
                catalog.bearer.expose_secret(),
                &entry.computer.id,
                Some("terminal_attach"),
                Some(&generation),
            ) => res,
        };
        match wake_res {
            Ok(CloudWakeOutcome::Awake(st)) if st.environment_id == entry.computer.id => {
                status = st;
            }
            Ok(CloudWakeOutcome::QuotaExhausted) => return Err(cloud_quota_error()),
            Err(err) => {
                return Err(CliError::from_domain(
                    service_failure(err),
                    FailureContext::CloudWake,
                ));
            }
            Ok(CloudWakeOutcome::Awake(_)) => {
                return Err(CliError::new(
                    ErrorCode::CloudWakeFailed,
                    "The Service could not wake the selected Cloud Computer.",
                    "Check your Cloud plan and the Computer in the Workbench, then retry attach.",
                ));
            }
        }
    }

    // 6. Wait for the woken Cloud Computer and requested Terminal to become ready.
    report_cloud_progress(
        output,
        "waiting_for_terminal",
        "Waiting for the selected Terminal...",
    );

    loop {
        if Instant::now() >= deadline {
            return Err(cloud_timeout_error());
        }
        if status.quota_exhausted {
            return Err(cloud_quota_error());
        }
        if status.state == CloudEnvironmentState::Hibernated {
            return Err(CliError::new(
                ErrorCode::CloudWakeFailed,
                "The Service could not wake the selected Cloud Computer.",
                "Check your Cloud plan and the Computer in the Workbench, then retry attach.",
            ));
        }

        if status.state == CloudEnvironmentState::Running {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let attempt_timeout = remaining.min(CLOUD_PROBE_WAIT);
            if !attempt_timeout.is_zero() {
                let attempt = tokio::select! {
                    biased;
                    () = recv_stop_signal(&mut sigint, &mut sigterm, &mut sighup, &mut sigquit) => {
                        return Ok(PreparedAttach::Cancelled);
                    }
                    res = try_read_remote_attach_target(
                        state_dir,
                        &catalog,
                        &entry,
                        reference,
                        attempt_timeout,
                        true,
                    ) => res,
                };
                match attempt {
                    Ok(term_ref) => {
                        return Ok(PreparedAttach::Ready {
                            target: AttachTarget::Remote(Box::new(RemoteAttachTarget {
                                catalog,
                                entry,
                            })),
                            reference: term_ref,
                        });
                    }
                    Err(
                        RemoteConnectError::Other(err)
                        | RemoteConnectError::PendingApproval { error: err, .. },
                    ) => return Err(err),
                    Err(_) => {}
                }
            }
        }

        let sleep_until = Instant::now() + CLOUD_RETRY_INTERVAL;
        let next_tick = sleep_until.min(deadline);
        tokio::select! {
            biased;
            () = recv_stop_signal(&mut sigint, &mut sigterm, &mut sighup, &mut sigquit) => {
                return Ok(PreparedAttach::Cancelled);
            }
            () = tokio::time::sleep_until(tokio::time::Instant::from_std(next_tick)) => {}
        }
        if Instant::now() >= deadline {
            return Err(cloud_timeout_error());
        }

        let refreshed = tokio::select! {
            biased;
            () = recv_stop_signal(&mut sigint, &mut sigterm, &mut sighup, &mut sigquit) => {
                return Ok(PreparedAttach::Cancelled);
            }
            () = tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)) => {
                return Err(cloud_timeout_error());
            }
            res = probe_client.fetch_cloud_environment_status(catalog.bearer.expose_secret(), &entry.computer.id) => res,
        };
        match refreshed {
            Ok(st) if st.environment_id == entry.computer.id => status = st,
            _ => {
                return Err(CliError::new(
                    ErrorCode::CloudWakeFailed,
                    "The Service could not wake the selected Cloud Computer.",
                    "Check your Cloud plan and the Computer in the Workbench, then retry attach.",
                ));
            }
        }
    }
}
