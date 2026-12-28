//! CLI `sigo daemon <install|uninstall|start|stop|restart|status|logs>` and `sigo open`.

use std::fmt::Write as _;
use std::path::Path;

use serde::Serialize;
use sigo_os_service::{
    ServiceController, ServiceError, ServiceManagerKind, ServiceRegistration, ServiceState,
    daemon_registration, query_service_status, read_service_logs,
};
use sigo_store::HolderRecord;
use sigo_workspace_replica::StoredReplicaCredential;

use crate::codes::ExitCode;
use crate::credential_store::AccountCredentialStore;
use crate::failure::{FailureContext, daemon_service_failure};
use crate::local_state::{cli_state_dir, format_iso_utc_ms, read_environment_id_if_exists};
use crate::open_place::{OpenFlags, Place, open_place};
use crate::output::{CliError, OutputWriter};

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

/// Builds the lazy replica credential reader injected into the foreground Host daemon.
pub fn replica_credential_reader(
    state_dir: &Path,
) -> impl Fn(&str) -> sigo_types::BoxFuture<'static, Option<StoredReplicaCredential>>
+ Send
+ Sync
+ 'static {
    let state_dir = state_dir.to_path_buf();
    move |service| {
        let state_dir = state_dir.clone();
        let service = service.to_owned();
        Box::pin(async move {
            // The foreground daemon can recover work with the same process credential
            // after restart. Never send it to an origin selected by a pending write.
            if std::env::var_os("SIGO_TOKEN").is_some()
                && crate::account::read_service_origin().ok()?.as_str() == service
            {
                let account = crate::account::resolve_account(&state_dir, true)
                    .await
                    .ok()?;
                return Some(StoredReplicaCredential {
                    receipt_id: None,
                    bearer: account.credential.bearer,
                    account_id: account.account.id,
                });
            }
            let saved =
                AccountCredentialStore::run(&state_dir, &service, AccountCredentialStore::read)
                    .await
                    .ok()??;
            Some(StoredReplicaCredential {
                receipt_id: Some(saved.receipt_id()),
                bearer: saved.bearer,
                account_id: saved.account_id,
            })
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

    let service = ServiceController::new(&reg, sigo_store::acquire_registration_lock);
    let (status, removed_legacy) = match action {
        DaemonServiceAction::Install => match service.install() {
            Ok(outcome) => (Ok(outcome.status), outcome.removed_legacy_services),
            Err(err) => (Err(err), Vec::new()),
        },
        DaemonServiceAction::Uninstall => (service.uninstall(), Vec::new()),
        DaemonServiceAction::Start => (service.start(), Vec::new()),
        DaemonServiceAction::Stop => (service.stop(), Vec::new()),
        DaemonServiceAction::Restart => (service.restart(), Vec::new()),
        DaemonServiceAction::Status => (query_service_status(&reg), Vec::new()),
        DaemonServiceAction::Logs => return print_service_logs(&reg, output),
    };

    match status {
        Ok(status) => {
            let mut human = status.state.human_message().into_owned();
            if action == DaemonServiceAction::Install {
                if !removed_legacy.is_empty() {
                    let _ = write!(
                        human,
                        "\nRemoved legacy Host daemon service(s): {}.",
                        removed_legacy.join(", ")
                    );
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

/// Runs `sigo open [--web] [--print]`.
pub async fn run_open(flags: OpenFlags, output: &mut OutputWriter<'_>) -> ExitCode {
    let state_dir = cli_state_dir();
    let place = read_environment_id_if_exists(&state_dir)
        .await
        .map_or(Place::Home, |environment_id| Place::Computer {
            environment_id,
        });
    match open_place(&place, &state_dir, None, flags).await {
        Ok(opened) => {
            opened.report(output);
            ExitCode::Success
        }
        Err(err) => output.failure(&err),
    }
}
