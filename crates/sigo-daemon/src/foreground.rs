//! Foreground `sigo daemon run` / `sigo start` personality (ADR-0072, ADR-0082).

use sigo_host_state::{StartupHealth, record_startup_failure, startup_retry_delay_ms};
use sigo_types::time::{Clock, SystemClock};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use sigo_host_state::DegradedCapability;
use sigo_host_state::{ENV_HANDOFF_PATH, default_state_dir};
use sigo_store::HolderRecord;
use sigo_types::time::{UnixMs, format_rfc3339_millis};
use tokio::sync::watch;

use crate::core_probe::{CoreConfig, CoreReportJson, describe_core_human, format_core_report_json};
use crate::daemon::{DaemonOptions, DaemonRestartOutcome, ReplicaCredentialProvider, start_daemon};

const DAEMON_RUN_NEXT: &str = "sigo daemon run";

/// Failure category rendered through the CLI error contract by the caller.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForegroundFailureKind {
    Usage,
    Failed,
}

/// Failure reported by foreground daemon startup before the daemon begins serving.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForegroundFailure {
    pub kind: ForegroundFailureKind,
    pub message: String,
    pub next: &'static str,
}

impl ForegroundFailure {
    fn usage(message: impl Into<String>) -> Self {
        Self {
            kind: ForegroundFailureKind::Usage,
            message: message.into(),
            next: DAEMON_RUN_NEXT,
        }
    }
}

/// `daemon_ready` JSON record emitted by `sigo daemon run --json`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForegroundReadyRecord {
    #[serde(rename = "type")]
    pub record_type: &'static str,
    pub socket: String,
    pub core: CoreReportJson,
}

/// Callback producing connector degradations for the daemon supervision probe.
pub type DegradedProbe = Arc<dyn Fn(&Path) -> Vec<DegradedCapability> + Send + Sync>;

/// Presentation and host wiring supplied by the multi-personality `sigo` binary.
pub trait ForegroundOutput {
    fn is_json(&self) -> bool;
    fn app_version(&self) -> String;
    fn replica_credential_provider(&self, state_dir: &Path) -> Option<ReplicaCredentialProvider>;
    fn remote_updater(&self, state_dir: &Path) -> Option<sigo_types::RemoteUpdateCallback>;
    fn degraded_probe(&self) -> DegradedProbe;
    fn write_stdout_line(&mut self, line: &str);
    fn progress(&mut self, message: &str);
    fn record_ready(&mut self, record: &ForegroundReadyRecord);
    fn failure(&mut self, kind: ForegroundFailureKind, message: String, next: &str) -> i32;
}

fn format_holder_detail(holder: &HolderRecord) -> String {
    let host_label = match holder.host.as_str() {
        "cli" => "CLI",
        "desktop" => "Desktop app",
        other => other,
    };
    let started = format_rfc3339_millis(UnixMs(holder.started_at.max(0)));
    format!("{host_label} (PID {}, started {started})", holder.pid)
}

fn parse_core_sockets() -> Result<Option<Vec<PathBuf>>, ForegroundFailure> {
    let primary = std::env::var("HC_SOCKET").ok().filter(|s| !s.is_empty());
    let additional_raw = std::env::var("SIGO_CORE_SOCKETS").unwrap_or_default();
    let additional: Vec<String> = if additional_raw.is_empty() {
        Vec::new()
    } else {
        serde_json::from_str(&additional_raw).map_err(|_| {
            ForegroundFailure::usage(
                "SIGO_CORE_SOCKETS must be a JSON array of absolute socket paths.",
            )
        })?
    };

    for path in &additional {
        if !Path::new(path).is_absolute() {
            return Err(ForegroundFailure::usage(
                "SIGO_CORE_SOCKETS must be a JSON array of absolute socket paths.",
            ));
        }
    }
    if let Some(ref sock) = primary
        && !Path::new(sock).is_absolute()
    {
        return Err(ForegroundFailure::usage("HC_SOCKET must be absolute."));
    }
    if !additional.is_empty() && primary.is_none() {
        return Err(ForegroundFailure::usage(
            "Set HC_SOCKET when using SIGO_CORE_SOCKETS.",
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

fn validate_optional_positive_ms(name: &str) -> Result<(), ForegroundFailure> {
    if let Ok(raw) = std::env::var(name)
        && !raw.is_empty()
    {
        let parsed = raw.parse::<u64>().ok().filter(|&v| v > 0);
        if parsed.is_none() {
            return Err(ForegroundFailure::usage(format!(
                "Invalid {name}. Use a positive integer."
            )));
        }
    }
    Ok(())
}

fn validate_optional_nonneg_ms(name: &str) -> Result<(), ForegroundFailure> {
    if let Ok(raw) = std::env::var(name)
        && !raw.is_empty()
        && raw.parse::<u64>().is_err()
    {
        return Err(ForegroundFailure::usage(format!(
            "Invalid {name}. Use a non-negative integer."
        )));
    }
    Ok(())
}

/// Runs `sigo daemon run` in the foreground (never registers any OS service).
pub fn run_foreground(output: &mut dyn ForegroundOutput) -> i32 {
    let explicit_sockets = match parse_core_sockets() {
        Ok(sockets) => sockets,
        Err(err) => return output.failure(err.kind, err.message, err.next),
    };
    if let Err(err) = validate_optional_positive_ms("SIGO_INBOX_SNOOZE_MS") {
        return output.failure(err.kind, err.message, err.next);
    }
    if let Err(err) = validate_optional_positive_ms("SIGO_RUNTIME_IDLE_MS") {
        return output.failure(err.kind, err.message, err.next);
    }
    if let Err(err) = validate_optional_nonneg_ms("SIGO_UPGRADE_DRAIN_MS") {
        return output.failure(err.kind, err.message, err.next);
    }

    let state_dir = default_state_dir();
    let _ = sigo_logging::init_daemon_logging(&state_dir);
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
            return output.failure(
                ForegroundFailureKind::Failed,
                format!("Could not start async runtime: {err}"),
                DAEMON_RUN_NEXT,
            );
        }
    };

    let app_version = output.app_version();
    let json_mode = output.is_json();
    rt.block_on(async move {
        let (stop_tx, mut stop_rx) = watch::channel(false);
        spawn_signal_watcher(stop_tx);

        let replica_credential_reader = output.replica_credential_provider(&state_dir);

        let host = match std::env::var("SIGO_DAEMON_HOST").as_deref() {
            Ok("service") => "service".to_owned(),
            _ => "cli".to_owned(),
        };
        let remote_updater = output.remote_updater(&state_dir).map(sigo_peer_environment::RemoteUpdater::new);
        match start_daemon(DaemonOptions {
            state_dir: state_dir.clone(),
            app_version: app_version.clone(),
            host,
            managed,
            core_config: core_config.clone(),
            handoff_path,
            inbox_snooze_ms: sigo_inbox::snooze_ms_from_env(),
            replica_credential_reader,
            remote_updater,
        })
        .await
        {
            DaemonRestartOutcome::AlreadyRunning(holder) => output.failure(
                ForegroundFailureKind::Failed,
                format!(
                    "Computer service is already running on this computer: {}. Stop it first before starting.",
                    format_holder_detail(&holder)
                ),
                "sigo status",
            ),
            DaemonRestartOutcome::Failed {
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
                output.failure(
                    ForegroundFailureKind::Failed,
                    format!("Could not start the Computer service. {message}"),
                    DAEMON_RUN_NEXT,
                )
            }
            DaemonRestartOutcome::Started(mut daemon) => {
                let probe = output.degraded_probe();
                let probe_state_dir = state_dir.clone();
                daemon.supervision.register_probe(move || probe(&probe_state_dir));
                if json_mode {
                    let diag = daemon.probe_core().await;
                    let report = format_core_report_json(&daemon.core_config, diag);
                    let record = ForegroundReadyRecord {
                        record_type: "daemon_ready",
                        socket: daemon.socket_path.to_string_lossy().into_owned(),
                        core: report,
                    };
                    output.record_ready(&record);
                } else {
                    output.write_stdout_line(&format!(
                        "Listening on {}",
                        daemon.socket_path.display()
                    ));

                    let diag = daemon.probe_core().await;
                    let core_line = describe_core_human(&daemon.core_config, diag);
                    if managed {
                        output.progress(&core_line);
                    } else {
                        output.write_stdout_line(&core_line);
                    }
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
                        () = cloud_host.wait_stop() => {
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
                        () = async {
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
                0
            }
        }
    })
}

fn spawn_signal_watcher(stop_tx: watch::Sender<bool>) {
    #[expect(
        clippy::disallowed_methods,
        reason = "top-level OS signal adapter (SIGTERM/SIGINT) that lives for the whole process"
    )]
    tokio::spawn(async move {
        #[cfg(unix)]
        {
            use tokio::signal::unix::{SignalKind, signal};
            let mut sigterm = signal(SignalKind::terminate()).ok();
            let mut sigint = signal(SignalKind::interrupt()).ok();
            tokio::select! {
                () = async {
                    if let Some(ref mut s) = sigterm {
                        s.recv().await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                } => {}
                () = async {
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

/// Records a managed startup failure and waits the ADR-0068 exponential backoff delay
/// (interruptible immediately by `shutdown`).
async fn record_failure_and_backoff(
    state_dir: &Path,
    version: &str,
    code: &str,
    message: &str,
    mut shutdown: watch::Receiver<bool>,
    on_backoff: impl FnOnce(u32, u64),
) {
    let Ok(StartupHealth::Failed {
        consecutive_failures,
        ..
    }) = record_startup_failure(state_dir, version, Some(code), message, SystemClock.now().0)
    else {
        return;
    };
    let wait_ms = startup_retry_delay_ms(consecutive_failures);
    if wait_ms == 0 {
        return;
    }
    on_backoff(consecutive_failures, wait_ms);
    let _ = tokio::time::timeout(Duration::from_millis(wait_ms), shutdown.wait_for(|&v| v)).await;
}
