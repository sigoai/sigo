//! `sigo status` (single-threaded Tokio runtime over local Unix socket) and bare `sigo` overview.

use std::time::Duration;

use serde::Serialize;
use sigo_daemon::client::{LocalClientError, LocalDaemonClient};
use sigo_service_client::environments::EnvironmentLinkStatusRequest;
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_store::{HolderRecord, read_instance_holder};

use crate::codes::{ErrorCode, ExitCode};
use crate::daemon::format_holder_detail;
use crate::local_state::{
    LocalAccountLink, cli_state_dir, mark_local_account_link_unlinked, now_unix_ms,
    read_environment_id_if_exists, read_local_account_link,
};
use crate::output::{CliError, OutputWriter};

const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const LOCAL_RPC_TIMEOUT: Duration = Duration::from_millis(1_500);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    holder: Option<HolderRecord>,
    link: &'a str,
    service: Option<&'a str>,
    trusted_devices: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OverviewRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    holder: Option<HolderRecord>,
    link: &'a str,
    service: Option<&'a str>,
    trusted_devices: usize,
    cache_age_ms: Option<u64>,
    cache_updated_at: Option<&'static str>,
    needs_you: Option<Vec<String>>,
}

const NOT_LINKED_TEXT: &str =
    "This computer is not linked to an account. Run sigo computer link to link your account.";
const NOT_RUNNING_TEXT: &str = "Computer service is not running.";

enum LinkState {
    NotLinked,
    Linked(LocalAccountLink),
    Unlinked(LocalAccountLink),
    Unknown(LocalAccountLink),
}

struct DaemonCachedStatus {
    holder: HolderRecord,
    link_state: String,
    service_origin: Option<String>,
    trusted_devices: usize,
}

/// Queries the running Host daemon over its local Unix socket using a single-threaded Tokio runtime
/// (ADR-0072) and returns the daemon's cached status directly.
fn query_daemon_status(state_dir: &std::path::Path) -> Result<DaemonCachedStatus, CliError> {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not initialize async runtime.",
                "sigo status",
            )
        })?;

    rt.block_on(async {
        let client = LocalDaemonClient::connect(state_dir, LOCAL_RPC_TIMEOUT)
            .await
            .map_err(map_local_client_error)?;
        let _hello = client
            .hello(
                APP_VERSION,
                vec!["status".to_owned(), "diagnostics".to_owned()],
                LOCAL_RPC_TIMEOUT,
            )
            .await
            .map_err(map_local_client_error)?;
        let status = client
            .status(LOCAL_RPC_TIMEOUT)
            .await
            .map_err(map_local_client_error)?;
        client.close();

        let daemon = status.daemon.ok_or_else(|| {
            CliError::new(
                ErrorCode::ComputerOffline,
                "Could not reach the Computer service.",
                "Check the Computer service and retry sigo status.",
            )
        })?;
        let holder = HolderRecord {
            host: if daemon.host.is_empty() {
                "cli".to_owned()
            } else {
                daemon.host
            },
            pid: daemon.pid as u32,
            started_at: daemon.started_at_ms,
        };
        let service_origin = (!status.service_origin.is_empty()).then_some(status.service_origin);
        Ok(DaemonCachedStatus {
            holder,
            link_state: if status.link_state.is_empty() {
                "not_linked".to_owned()
            } else {
                status.link_state
            },
            service_origin,
            trusted_devices: status.trusted_devices as usize,
        })
    })
}

fn map_local_client_error(err: LocalClientError) -> CliError {
    match err {
        LocalClientError::UpdateClient { .. } => CliError::new(
            ErrorCode::Failed,
            "Update the CLI to negotiate with the Host daemon.",
            "Install the latest Sigo CLI.",
        ),
        LocalClientError::UpdateDaemon { .. } => CliError::new(
            ErrorCode::Failed,
            "Update the Host daemon to negotiate with the CLI.",
            "Update Sigo on this computer and restart the Computer service.",
        ),
        LocalClientError::Permissions(sigo_daemon::paths::SocketPermissionError::Missing) => {
            CliError::new(
                ErrorCode::Failed,
                "The running Computer service does not support this Sigo CLI. Update the Computer service.",
                "Update Sigo on this computer and restart the Computer service.",
            )
        }
        _ => CliError::new(
            ErrorCode::ComputerOffline,
            "Could not reach the Computer service.",
            "Check the Computer service and retry sigo status.",
        ),
    }
}

fn check_live_link(state_dir: &std::path::Path) -> LinkState {
    let Some(link) = read_local_account_link(state_dir) else {
        return LinkState::NotLinked;
    };
    if link.unlinked_at.is_some() {
        return LinkState::Unlinked(link);
    }
    let Some(environment_id) = read_environment_id_if_exists(state_dir) else {
        return LinkState::Linked(link);
    };
    let Ok(origin) = ServiceOrigin::parse(&link.service) else {
        return LinkState::Unknown(link);
    };
    let Ok(rt) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return LinkState::Unknown(link);
    };
    let status = rt.block_on(async {
        let client = ServiceClient::new(origin).ok()?;
        client
            .environment_link_status(&EnvironmentLinkStatusRequest {
                environment_id,
                account_id: link.account_id.clone(),
                include_active: Some(true),
                public_key: None,
            })
            .await
            .ok()
    });
    match status {
        Some(res) if res.linked => LinkState::Linked(link),
        Some(_) => {
            let now = now_unix_ms();
            let _ = mark_local_account_link_unlinked(state_dir, &link, now);
            let mut updated = link;
            updated.unlinked_at = Some(now);
            LinkState::Unlinked(updated)
        }
        None => LinkState::Unknown(link),
    }
}

fn format_account_line(link_kind: &str, service: Option<&str>, trusted_devices: usize) -> String {
    match link_kind {
        "linked" => {
            let device_word = if trusted_devices == 1 {
                "device"
            } else {
                "devices"
            };
            format!(
                "This computer is linked to an account ({}). {trusted_devices} trusted {device_word}.",
                service.unwrap_or("")
            )
        }
        "unlinked" => format!(
            "This computer was unlinked from {}. Run sigo computer link to link again.",
            service.unwrap_or("")
        ),
        _ => NOT_LINKED_TEXT.to_owned(),
    }
}

fn format_daemon_line(holder: Option<&HolderRecord>) -> String {
    match holder {
        Some(h) => format!("Computer service is running: {}.", format_holder_detail(h)),
        None => NOT_RUNNING_TEXT.to_owned(),
    }
}

pub fn run_status(output: &mut OutputWriter<'_>) -> ExitCode {
    let state_dir = cli_state_dir();
    let local_holder = read_instance_holder(&state_dir, false).ok().flatten();

    // When a Host daemon is running, query its cached status over the local Unix socket using a
    // single-threaded Tokio runtime (ADR-0072). When stopped and unlinked, skip Tokio completely
    // so cold start stays within the 2 ms paired budget.
    if local_holder.is_some() {
        let cached = match query_daemon_status(&state_dir) {
            Ok(cached) => cached,
            Err(err) => return output.failure(&err),
        };
        let account_line = format_account_line(
            &cached.link_state,
            cached.service_origin.as_deref(),
            cached.trusted_devices,
        );
        let daemon_line = format_daemon_line(Some(&cached.holder));
        let text = format!("{account_line}\n{daemon_line}");
        output.result(
            &StatusRecord {
                record_type: "status",
                holder: Some(cached.holder),
                link: &cached.link_state,
                service: cached.service_origin.as_deref(),
                trusted_devices: cached.trusted_devices,
            },
            &text,
        );
        return ExitCode::Success;
    }

    let link_state = check_live_link(&state_dir);
    let trusted_devices = 0usize;
    match link_state {
        LinkState::NotLinked => {
            let text = format!("{NOT_LINKED_TEXT}\n{NOT_RUNNING_TEXT}");
            output.result(
                &StatusRecord {
                    record_type: "status",
                    holder: None,
                    link: "not_linked",
                    service: None,
                    trusted_devices,
                },
                &text,
            );
            ExitCode::Success
        }
        LinkState::Linked(link) => {
            let account_line = format_account_line("linked", Some(&link.service), trusted_devices);
            let text = format!("{account_line}\n{NOT_RUNNING_TEXT}");
            output.result(
                &StatusRecord {
                    record_type: "status",
                    holder: None,
                    link: "linked",
                    service: Some(&link.service),
                    trusted_devices,
                },
                &text,
            );
            ExitCode::Success
        }
        LinkState::Unlinked(link) => {
            let account_line =
                format_account_line("unlinked", Some(&link.service), trusted_devices);
            let text = format!("{account_line}\n{NOT_RUNNING_TEXT}");
            output.result(
                &StatusRecord {
                    record_type: "status",
                    holder: None,
                    link: "unlinked",
                    service: Some(&link.service),
                    trusted_devices,
                },
                &text,
            );
            ExitCode::Success
        }
        LinkState::Unknown(link) => output.failure(&CliError::new(
            ErrorCode::Failed,
            format!(
                "Could not reach {} to check whether this computer is still linked to an account.",
                link.service
            ),
            "sigo status",
        )),
    }
}

pub fn run_overview(output: &mut OutputWriter<'_>) {
    let state_dir = cli_state_dir();
    let holder = read_instance_holder(&state_dir, false).ok().flatten();
    let local_link = read_local_account_link(&state_dir);
    let (link_kind, service, account_line) = match local_link.as_ref() {
        None => ("not_linked", None, NOT_LINKED_TEXT.to_owned()),
        Some(link) if link.unlinked_at.is_some() => (
            "unlinked",
            Some(link.service.as_str()),
            format_account_line("unlinked", Some(&link.service), 0),
        ),
        Some(link) => (
            "linked",
            Some(link.service.as_str()),
            format_account_line("linked", Some(&link.service), 0),
        ),
    };
    let daemon_line = format_daemon_line(holder.as_ref());
    let text = [
        account_line.as_str(),
        daemon_line.as_str(),
        "No cached update yet.",
        "",
        "No cached Agent state.",
        "",
        "sigo inbox   sigo status   sigo daemon run   sigo open   sigo --help",
    ]
    .join("\n");
    output.result(
        &OverviewRecord {
            record_type: "overview",
            holder,
            link: link_kind,
            service,
            trusted_devices: 0,
            cache_age_ms: None,
            cache_updated_at: None,
            needs_you: None,
        },
        &text,
    );
}
