//! CLI `sigo daemon <run|install|uninstall|start|stop|restart|status|logs>` and `sigo open`.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use std::sync::Arc;

use serde::Serialize;
use sigo_daemon::core_probe::{
    CoreConfig, CoreReportJson, describe_core_human, format_core_report_json,
};
use sigo_daemon::daemon::{
    DaemonOptions, ReplicaCredentialProvider, StartOutcome, record_failure_and_backoff,
    start_daemon,
};
use sigo_host_core::{
    ENV_HANDOFF_PATH, ServiceError, ServiceManagerKind, ServiceRegistration, ServiceState,
    daemon_registration, install_service, issue_local_owner_token, local_workbench_url, now_ms_u64,
    query_service_status, read_local_owner_info, read_service_logs, restart_service, start_service,
    stop_service, uninstall_service,
};
use sigo_protocol::environment::v1::{DegradedCapability, DegradedCapabilityCode};
use sigo_store::{HolderRecord, read_instance_holder};
use sigo_workspace_replica::StoredReplicaCredential;
use tokio::sync::watch;

use crate::codes::{ErrorCode, ExitCode};
use crate::credential_store::AccountCredentialStore;
use crate::failure::{FailureContext, daemon_service_failure};
use crate::local_state::{cli_state_dir, format_iso_utc_ms};
use crate::output::{CliError, OutputWriter};

const DAEMON_RUN_NEXT: &str = "sigo daemon run";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DaemonServiceAction {
    Install,
    Uninstall,
    Start,
    Stop,
    Restart,
    Status,
    Logs,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DaemonReadyRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    origin: &'a str,
    workbench_url: &'a str,
    core: CoreReportJson,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DaemonServiceRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    manager: ServiceManagerKind,
    label: &'a str,
    installed: bool,
    state: ServiceState,
    pid: Option<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DaemonLogsRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    manager: ServiceManagerKind,
    label: &'a str,
    text: &'a str,
}

#[derive(Serialize)]
struct OpenRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    url: &'a str,
}

/// Formats a `HolderRecord` identically to `describeHostDaemonHolder` (`CLI (PID <pid>, started <iso>)`).
pub fn format_holder_detail(holder: &HolderRecord) -> String {
    let host_label = match holder.host.as_str() {
        "cli" => "CLI",
        "desktop" => "Desktop app",
        other => other,
    };
    let started = format_iso_utc_ms(holder.started_at);
    format!("{host_label} (PID {}, started {started})", holder.pid)
}

fn parse_core_sockets() -> Result<Option<Vec<PathBuf>>, CliError> {
    let primary = std::env::var("HC_SOCKET").ok().filter(|s| !s.is_empty());
    let additional_raw = std::env::var("SIGO_CORE_SOCKETS").unwrap_or_default();
    let additional: Vec<String> = if additional_raw.is_empty() {
        Vec::new()
    } else {
        serde_json::from_str(&additional_raw).map_err(|_| {
            CliError::new(
                ErrorCode::Usage,
                "SIGO_CORE_SOCKETS must be a JSON array of absolute socket paths.",
                DAEMON_RUN_NEXT,
            )
        })?
    };

    for path in &additional {
        if !Path::new(path).is_absolute() {
            return Err(CliError::new(
                ErrorCode::Usage,
                "SIGO_CORE_SOCKETS must be a JSON array of absolute socket paths.",
                DAEMON_RUN_NEXT,
            ));
        }
    }
    if let Some(ref sock) = primary
        && !Path::new(sock).is_absolute()
    {
        return Err(CliError::new(
            ErrorCode::Usage,
            "HC_SOCKET must be absolute.",
            DAEMON_RUN_NEXT,
        ));
    }
    if !additional.is_empty() && primary.is_none() {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Set HC_SOCKET when using SIGO_CORE_SOCKETS.",
            DAEMON_RUN_NEXT,
        ));
    }
    if let Some(sock) = primary {
        let mut all = vec![PathBuf::from(sock)];
        all.extend(additional.into_iter().map(PathBuf::from));
        Ok(Some(all))
    } else {
        Ok(None)
    }
}

fn parse_port() -> Result<u16, CliError> {
    let raw = std::env::var("SIGO_PORT").unwrap_or_default();
    if raw.is_empty() {
        return Ok(0);
    }
    raw.parse::<u16>().map_err(|_| {
        CliError::new(
            ErrorCode::Usage,
            "Invalid SIGO_PORT. Use a port between 0 and 65535.",
            DAEMON_RUN_NEXT,
        )
    })
}

fn validate_optional_positive_ms(name: &str) -> Result<(), CliError> {
    if let Ok(raw) = std::env::var(name)
        && !raw.is_empty()
    {
        let parsed = raw.parse::<u64>().ok().filter(|&v| v > 0);
        if parsed.is_none() {
            return Err(CliError::new(
                ErrorCode::Usage,
                format!("Invalid {name}. Use a positive integer."),
                DAEMON_RUN_NEXT,
            ));
        }
    }
    Ok(())
}

fn validate_optional_nonneg_ms(name: &str) -> Result<(), CliError> {
    if let Ok(raw) = std::env::var(name)
        && !raw.is_empty()
        && raw.parse::<u64>().is_err()
    {
        return Err(CliError::new(
            ErrorCode::Usage,
            format!("Invalid {name}. Use a non-negative integer."),
            DAEMON_RUN_NEXT,
        ));
    }
    Ok(())
}

/// Runs `sigo daemon run` in the foreground (never registers any OS service).
pub fn run_foreground(output: &mut OutputWriter<'_>) -> ExitCode {
    let explicit_sockets = match parse_core_sockets() {
        Ok(sockets) => sockets,
        Err(err) => return output.failure(&err),
    };
    let port = match parse_port() {
        Ok(port) => port,
        Err(err) => return output.failure(&err),
    };
    if let Err(err) = validate_optional_positive_ms("SIGO_INBOX_SNOOZE_MS") {
        return output.failure(&err);
    }
    if let Err(err) = validate_optional_positive_ms("SIGO_RUNTIME_IDLE_MS") {
        return output.failure(&err);
    }
    if let Err(err) = validate_optional_nonneg_ms("SIGO_UPGRADE_DRAIN_MS") {
        return output.failure(&err);
    }

    let state_dir = cli_state_dir();
    let _ = sigo_host_core::init_daemon_logging(&state_dir);
    let managed = std::env::var("SIGO_DAEMON_MANAGED").as_deref() == Ok("1");
    let handoff_path = std::env::var_os(ENV_HANDOFF_PATH)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);
    let core_config = CoreConfig::from_env(explicit_sockets);

    // Bounded worker & blocking thread pools keep idle footprint well under the 20 MiB budget (ADR-0072).
    let rt = match tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(4)
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(err) => {
            return output.failure(&CliError::new(
                ErrorCode::Failed,
                format!("Could not start async runtime: {err}"),
                DAEMON_RUN_NEXT,
            ));
        }
    };

    let app_version = crate::update::current_app_version();
    let json_mode = output.is_json();
    rt.block_on(async move {
        let (stop_tx, mut stop_rx) = watch::channel(false);
        spawn_signal_watcher(stop_tx);

        let cred_state_dir = state_dir.clone();
        let replica_credential_reader = Some(ReplicaCredentialProvider(Arc::new(move |service| {
            let store = AccountCredentialStore::open(&cred_state_dir, service);
            let saved = store.read().ok()??;
            Some(StoredReplicaCredential {
                receipt_id: saved.receipt_id().to_owned(),
                bearer: saved.bearer,
                account_id: saved.account_id,
            })
        })));

        let host = match std::env::var("SIGO_DAEMON_HOST").as_deref() {
            Ok("desktop") => "desktop".to_owned(),
            _ => "cli".to_owned(),
        };
        let _remote_updater_guard = if crate::update::resolve_release_feed_config().is_some() {
            let update_state_dir = state_dir.clone();
            Some(sigo_host_core::register_remote_updater(
                &state_dir,
                Arc::new(move |listening_port| {
                    let dir = update_state_dir.clone();
                    Box::pin(async move {
                        crate::update::trigger_remote_signed_update(dir, listening_port)
                            .await
                            .map_err(Into::into)
                    })
                }),
            ))
        } else {
            None
        };
        match start_daemon(DaemonOptions {
            state_dir: state_dir.clone(),
            app_version: app_version.clone(),
            host,
            port,
            managed,
            core_config: core_config.clone(),
            handoff_path,
            inbox_snooze_ms: sigo_daemon::agents::inbox_store::snooze_ms_from_env(),
            replica_credential_reader,
        })
        .await
        {
            StartOutcome::AlreadyRunning(holder) => output.failure(&CliError::new(
                ErrorCode::Failed,
                format!(
                    "Computer service is already running on this computer: {}. Stop it first before starting.",
                    format_holder_detail(&holder)
                ),
                "sigo status",
            )),
            StartOutcome::Failed {
                code,
                message,
                exit_class,
            } => {
                if managed {
                    record_failure_and_backoff(
                        &state_dir,
                        &app_version,
                        code,
                        &message,
                        stop_rx.clone(),
                        |failures, wait_ms| {
                            let secs = (wait_ms + 500) / 1_000;
                            output.progress(&format!(
                                "The Computer service failed to start {failures} times in a row. Retrying in {secs} s."
                            ));
                        },
                    )
                    .await;
                }
                let _ = exit_class;
                output.failure(&CliError::new(
                    ErrorCode::Failed,
                    format!("Could not start the Computer service. {message}"),
                    DAEMON_RUN_NEXT,
                ))
            }
            StartOutcome::Started(mut daemon) => {
                let probe_state_dir = state_dir.clone();
                daemon.supervision.register_probe(move || {
                    let snapshot_path =
                        sigo_protocol::runtime_state::runtime_state_path(&probe_state_dir);
                    let db_path = probe_state_dir.join("bots.sqlite");
                    let snapshot = sigo_protocol::runtime_state::read_runtime_state(&probe_state_dir)
                        .ok()
                        .flatten();
                    let snapshot_time =
                        std::fs::metadata(&snapshot_path).and_then(|meta| meta.modified());
                    let mut database_time: Option<std::time::SystemTime> = None;
                    for suffix in ["", "-wal", "-shm"] {
                        let path = if suffix.is_empty() {
                            db_path.clone()
                        } else {
                            probe_state_dir.join(format!("bots.sqlite{suffix}"))
                        };
                        if let Ok(modified) = std::fs::metadata(path).and_then(|meta| meta.modified())
                        {
                            database_time = Some(match database_time {
                                Some(current) => current.max(modified),
                                None => modified,
                            });
                        }
                    }
                    let snapshot_is_fresh = match (snapshot_time, database_time) {
                        (Ok(snapshot), Some(database)) => snapshot >= database,
                        (Ok(_), None) => true,
                        _ => false,
                    };
                    if let Some(snapshot) = snapshot.filter(|_| snapshot_is_fresh) {
                        return snapshot
                            .degraded_connectors
                            .into_iter()
                            .map(|item| DegradedCapability {
                                module: format!("connector:{}", item.connection_id),
                                code: DegradedCapabilityCode::CredentialUnavailable as i32,
                                message: item.message,
                                recovery_action: item.recovery_action,
                            })
                            .collect();
                    }
                    sigo_connectors::ConnectorsServiceState::inspect_connector_degradations(
                        &probe_state_dir,
                    )
                    .into_iter()
                    .map(|item| DegradedCapability {
                        module: format!("connector:{}", item.connection_id),
                        code: DegradedCapabilityCode::CredentialUnavailable as i32,
                        message: item.message,
                        recovery_action: item.recovery_action,
                    })
                    .collect()
                });
                if !json_mode {
                    let mut out = std::io::stdout().lock();
                    let _ = writeln!(out, "Listening at {}", daemon.origin);
                    if !managed {
                        let _ = writeln!(
                            out,
                            "Local workbench (use sigo open later to reopen):\n{}",
                            daemon.workbench_url
                        );
                    }
                    let _ = out.flush();
                    drop(out);

                    let diag = daemon.probe_core().await;
                    let core_line = describe_core_human(&daemon.core_config, &diag);
                    if managed {
                        output.progress(&core_line);
                    } else {
                        let mut out = std::io::stdout().lock();
                        let _ = writeln!(out, "{core_line}");
                        let _ = out.flush();
                    }
                } else {
                    let diag = daemon.probe_core().await;
                    let report = format_core_report_json(&daemon.core_config, &diag);
                    let record = DaemonReadyRecord {
                        record_type: "daemon_ready",
                        origin: &daemon.origin,
                        workbench_url: &daemon.workbench_url,
                        core: report,
                    };
                    output.record(&record);
                    let _ = std::io::stdout().flush();
                }

                #[cfg(unix)]
                {
                    use tokio::signal::unix::{SignalKind, signal};
                    let mut sigusr2 = signal(SignalKind::user_defined2()).ok();
                    let cloud_host = daemon.cloud_host.clone();
                    tokio::select! {
                        _ = stop_rx.wait_for(|&stopped| stopped) => {
                            daemon.stop().await;
                        }
                        _ = cloud_host.wait_stop() => {
                            daemon.stop().await;
                        }
                        maybe_req = daemon.recv_restart_request() => {
                            if let Some(req) = maybe_req {
                                let _ = daemon
                                    .perform_planned_restart(req.next_executable, Some(req.reply))
                                    .await;
                            } else {
                                daemon.stop().await;
                            }
                        }
                        _ = async {
                            if let Some(ref mut s) = sigusr2 {
                                s.recv().await;
                            } else {
                                std::future::pending::<()>().await;
                            }
                        } => {
                            let _ = daemon.perform_planned_restart(None, None).await;
                        }
                    }
                }
                #[cfg(not(unix))]
                {
                    tokio::select! {
                        _ = stop_rx.wait_for(|&stopped| stopped) => {}
                        _ = daemon.wait_cloud_stop() => {}
                    }
                    daemon.stop().await;
                }
                ExitCode::Success
            }
        }
    })
}

fn spawn_signal_watcher(stop_tx: watch::Sender<bool>) {
    // sigo-allow-raw-spawn: top-level OS signal adapter (SIGTERM/SIGINT)
    tokio::spawn(async move {
        #[cfg(unix)]
        {
            use tokio::signal::unix::{SignalKind, signal};
            let mut sigterm = signal(SignalKind::terminate()).ok();
            let mut sigint = signal(SignalKind::interrupt()).ok();
            tokio::select! {
                _ = async {
                    if let Some(ref mut s) = sigterm {
                        s.recv().await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                } => {}
                _ = async {
                    if let Some(ref mut s) = sigint {
                        s.recv().await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                } => {}
            }
        }
        #[cfg(not(unix))]
        {
            let _ = tokio::signal::ctrl_c().await;
        }
        let _ = stop_tx.send(true);
    });
}

/// Executes `sigo daemon <install|uninstall|start|stop|restart|status|logs>`.
pub fn run_service_action(action: DaemonServiceAction, output: &mut OutputWriter<'_>) -> ExitCode {
    let state_dir = cli_state_dir();
    let reg = match daemon_registration(&state_dir) {
        Ok(reg) => reg,
        Err(err) => return emit_service_error(&err, output),
    };

    let (status, removed_legacy) = match action {
        DaemonServiceAction::Install => match install_service(&reg) {
            Ok(outcome) => (Ok(outcome.status), outcome.removed_legacy_services),
            Err(err) => (Err(err), Vec::new()),
        },
        DaemonServiceAction::Uninstall => (uninstall_service(&reg), Vec::new()),
        DaemonServiceAction::Start => (start_service(&reg), Vec::new()),
        DaemonServiceAction::Stop => (stop_service(&reg), Vec::new()),
        DaemonServiceAction::Restart => (restart_service(&reg), Vec::new()),
        DaemonServiceAction::Status => (query_service_status(&reg), Vec::new()),
        DaemonServiceAction::Logs => return print_service_logs(&reg, output),
    };

    match status {
        Ok(status) => {
            let mut human = status.state.human_message().to_owned();
            if action == DaemonServiceAction::Install {
                if !removed_legacy.is_empty() {
                    human.push_str(&format!(
                        "\nRemoved legacy Host daemon service(s): {}.",
                        removed_legacy.join(", ")
                    ));
                    human.push_str(
                        "\nNext: link this Computer again with `sigo computer link` and approve Trusted devices with `sigo device approve`.",
                    );
                } else if !state_dir.join("account-link.json").exists() {
                    human.push_str(
                        "\nNext: link this Computer with `sigo computer link` and approve Trusted devices with `sigo device approve`.",
                    );
                }
            }
            output.result(
                &DaemonServiceRecord {
                    record_type: "daemon_service",
                    manager: reg.manager,
                    label: &reg.label,
                    installed: status.installed,
                    state: status.state,
                    pid: status.pid,
                },
                &human,
            );
            ExitCode::Success
        }
        Err(err) => emit_service_error(&err, output),
    }
}

fn print_service_logs(reg: &ServiceRegistration, output: &mut OutputWriter<'_>) -> ExitCode {
    match read_service_logs(reg) {
        Ok(text) => {
            let human = if text.is_empty() {
                "No recent logs.\n"
            } else {
                &text
            };
            output.exact(
                &DaemonLogsRecord {
                    record_type: "daemon_logs",
                    manager: reg.manager,
                    label: &reg.label,
                    text: &text,
                },
                human,
            );
            ExitCode::Success
        }
        Err(err) => emit_service_error(&err, output),
    }
}

fn emit_service_error(err: &ServiceError, output: &mut OutputWriter<'_>) -> ExitCode {
    output.failure(&CliError::from_domain(
        daemon_service_failure(err),
        FailureContext::DaemonService,
    ))
}

/// Runs `sigo open [--print]`.
pub fn run_open(print_only: bool, output: &mut OutputWriter<'_>) -> ExitCode {
    let state_dir = cli_state_dir();
    let holder = read_instance_holder(&state_dir, false).ok().flatten();
    let owner_info = holder.and_then(|_| read_local_owner_info(&state_dir));
    let Some(info) = owner_info else {
        return output.failure(&CliError::new(
            ErrorCode::ComputerOffline,
            "Computer service is not running.",
            DAEMON_RUN_NEXT,
        ));
    };

    let token = issue_local_owner_token(info.secret.expose_secret(), now_ms_u64());
    let url = local_workbench_url(&info.origin, token.expose_secret());
    let human = format!("Local workbench (single-use link):\n{url}");
    output.result(
        &OpenRecord {
            record_type: "open",
            url: &url,
        },
        &human,
    );
    if !print_only {
        open_in_browser(&url);
    }
    ExitCode::Success
}

fn open_in_browser(url: &str) {
    #[cfg(target_os = "macos")]
    let _ = Command::new("open")
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    #[cfg(target_os = "linux")]
    let _ = Command::new("xdg-open")
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let _ = url;
}
