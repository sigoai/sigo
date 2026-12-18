//! CLI `sigo daemon <install|uninstall|start|stop|restart|status|logs>` and `sigo open`.

use std::path::Path;
use std::process::{Command, Stdio};

use serde::Serialize;
use sigo_host_core::{
    ServiceError, ServiceManagerKind, ServiceRegistration, ServiceState, daemon_registration,
    install_service, issue_local_owner_token, local_workbench_url, now_ms_u64,
    query_service_status, read_local_owner_info, read_service_logs, restart_service, start_service,
    stop_service, uninstall_service,
};
use sigo_store::{HolderRecord, read_instance_holder};
use sigo_workspace_replica::StoredReplicaCredential;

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

/// Builds the lazy replica credential reader injected into the foreground Host daemon.
pub fn replica_credential_reader(
    state_dir: &Path,
) -> impl Fn(&str) -> Option<StoredReplicaCredential> + Send + Sync + 'static {
    let state_dir = state_dir.to_path_buf();
    move |service| {
        let store = AccountCredentialStore::open(&state_dir, service);
        let saved = store.read().ok()??;
        Some(StoredReplicaCredential {
            receipt_id: saved.receipt_id().to_owned(),
            bearer: saved.bearer,
            account_id: saved.account_id,
        })
    }
}

pub fn format_holder_detail(holder: &HolderRecord) -> String {
    let host_label = match holder.host.as_str() {
        "cli" => "CLI",
        "desktop" => "Desktop app",
        other => other,
    };
    let started = format_iso_utc_ms(holder.started_at);
    format!("{host_label} (PID {}, started {started})", holder.pid)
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
