//! `sigo status` (single-threaded Tokio runtime over local Unix socket) and bare `sigo` overview.

use std::time::Duration;

use serde::Serialize;
use sigo_daemon::agents::cache::read_local_agents_cache;
use sigo_daemon::agents::inbox::{InboxGroup, entry_from_proto};
use sigo_daemon::client::{LocalClientError, LocalDaemonClient};
use sigo_service_client::environments::EnvironmentLinkStatusRequest;
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_store::{HolderRecord, read_instance_holder};

use crate::agent::sanitize_display;
use crate::codes::{ErrorCode, ExitCode};
use crate::daemon::format_holder_detail;
use crate::local_state::{
    LocalAccountLink, cli_state_dir, mark_local_account_link_unlinked, now_unix_ms,
    read_environment_id_if_exists, read_local_account_link,
};
use crate::output::{CliError, OutputWriter};

const LOCAL_RPC_TIMEOUT: Duration = Duration::from_millis(1_500);
const MAX_DISPLAYED_NEEDS_YOU: usize = 5;
const MAX_DISPLAYED_NAME_CHARS: usize = 64;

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
    cache_updated_at: Option<String>,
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
    daemon_version: String,
    link_state: String,
    service_origin: Option<String>,
    trusted_devices: usize,
    needs_you: Vec<String>,
}

/// Formats a Unix millisecond timestamp into ISO-8601 UTC (`YYYY-MM-DDTHH:MM:SS.sssZ`),
/// matching `new Date(ms).toISOString()`.
pub fn format_iso_utc_ms(epoch_ms: u64) -> String {
    let secs = epoch_ms / 1_000;
    let millis = epoch_ms % 1_000;
    let days = (secs / 86_400) as i64;
    let sod = secs % 86_400;
    let hour = sod / 3_600;
    let minute = (sod % 3_600) / 60;
    let second = sod % 60;

    // Howard Hinnant's civil-from-days algorithm (exact for all proleptic Gregorian dates).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if month <= 2 { 1 } else { 0 };

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn format_needs_you_lines(needs_you: &[String]) -> Vec<String> {
    let mut lines = Vec::with_capacity(needs_you.len().min(MAX_DISPLAYED_NEEDS_YOU) + 2);
    lines.push(format!("Needs you ({})", needs_you.len()));
    for name in needs_you.iter().take(MAX_DISPLAYED_NEEDS_YOU) {
        let truncated: String = sanitize_display(name)
            .chars()
            .take(MAX_DISPLAYED_NAME_CHARS)
            .collect();
        lines.push(format!("  {truncated}"));
    }
    if needs_you.len() > MAX_DISPLAYED_NEEDS_YOU {
        lines.push("  See sigo inbox for more.".to_owned());
    }
    lines
}

/// Queries the running Host daemon over its local Unix socket using a single-threaded Tokio runtime
/// (ADR-0072) and returns the daemon's cached status plus live `Needs you` agents.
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
        let app_version = crate::update::current_app_version();
        let hello = client
            .hello(
                &app_version,
                vec![
                    "cli-agent".to_owned(),
                    "diagnostics".to_owned(),
                    "status".to_owned(),
                ],
                LOCAL_RPC_TIMEOUT,
            )
            .await
            .map_err(map_local_client_error)?;
        let daemon_version = hello
            .daemon
            .as_ref()
            .map(|d| d.app_version.as_str())
            .filter(|v| !v.is_empty())
            .unwrap_or(hello.app_version.as_str())
            .to_owned();
        let status = client
            .status(LOCAL_RPC_TIMEOUT)
            .await
            .map_err(map_local_client_error)?;
        let needs_you: Vec<String> = match client.list_agents(LOCAL_RPC_TIMEOUT).await {
            Ok(resp) if resp.error_code.is_empty() => resp
                .entries
                .into_iter()
                .filter_map(entry_from_proto)
                .filter(|entry| entry.group == InboxGroup::Attention)
                .map(|entry| entry.title)
                .collect(),
            _ => Vec::new(),
        };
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
            daemon_version,
            link_state: if status.link_state.is_empty() {
                "not_linked".to_owned()
            } else {
                status.link_state
            },
            service_origin,
            trusted_devices: status.trusted_devices as usize,
            needs_you,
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
        "unlinked" => {
            let device_word = if trusted_devices == 1 {
                "device"
            } else {
                "devices"
            };
            format!(
                "Account unlinked: this computer is no longer linked to an account on {}, and the account will no longer issue access grants.\n{trusted_devices} trusted {device_word} can still access this computer; revoke them in the device list if no longer needed, or run sigo computer link to link a new account.",
                service.unwrap_or("")
            )
        }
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
    if let Some(ref holder) = local_holder {
        let mut cached = match query_daemon_status(&state_dir) {
            Ok(cached) => cached,
            Err(err) => return output.failure(&err),
        };
        if holder.host == "cli"
            && let Ok(true) = crate::update::maybe_update_older_local_daemon(
                &state_dir,
                &cached.daemon_version,
                output,
            )
        {
            cached = match query_daemon_status(&state_dir) {
                Ok(updated) => updated,
                Err(err) => return output.failure(&err),
            };
        }
        let account_line = format_account_line(
            &cached.link_state,
            cached.service_origin.as_deref(),
            cached.trusted_devices,
        );
        let daemon_line = format_daemon_line(Some(&cached.holder));
        let text = if cached.needs_you.is_empty() {
            format!("{account_line}\n{daemon_line}")
        } else {
            let mut lines = vec![account_line, daemon_line, String::new()];
            lines.extend(format_needs_you_lines(&cached.needs_you));
            lines.join("\n")
        };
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
    let (link_kind, service, account_line, link_time) = match local_link.as_ref() {
        None => ("not_linked", None, NOT_LINKED_TEXT.to_owned(), None),
        Some(link) if link.unlinked_at.is_some() => (
            "unlinked",
            Some(link.service.as_str()),
            format_account_line("unlinked", Some(&link.service), 0),
            link.unlinked_at.and_then(|ts| u64::try_from(ts).ok()),
        ),
        Some(link) => (
            "linked",
            Some(link.service.as_str()),
            format_account_line("linked", Some(&link.service), 0),
            u64::try_from(link.linked_at).ok(),
        ),
    };

    let snapshot = read_local_agents_cache(&state_dir);
    let timestamp = snapshot.as_ref().map(|s| s.observed_at).or(link_time);
    let cache_updated_at = timestamp.map(format_iso_utc_ms);
    let now_ms = u64::try_from(now_unix_ms()).unwrap_or(0);
    let cache_age_ms = timestamp.map(|ts| now_ms.saturating_sub(ts));
    let needs_you: Option<Vec<String>> = snapshot.as_ref().map(|s| {
        s.agents
            .iter()
            .filter(|a| a.needs_you)
            .map(|a| a.name.clone())
            .collect()
    });

    let daemon_line = format_daemon_line(holder.as_ref());
    let cache_line = match &cache_updated_at {
        None => "No cached update yet.".to_owned(),
        Some(iso) => {
            let label = if snapshot.is_some() {
                "Inbox"
            } else {
                "account link"
            };
            format!("Cached {label} updated {iso}.")
        }
    };
    let agent_lines: Vec<String> = match &needs_you {
        None => vec!["No cached Agent state.".to_owned()],
        Some(items) if items.is_empty() => {
            vec!["No agents need you in the cached Inbox.".to_owned()]
        }
        Some(items) => format_needs_you_lines(items),
    };

    let mut lines = vec![account_line, daemon_line, cache_line, String::new()];
    lines.extend(agent_lines);
    lines.push(String::new());
    lines.push("sigo inbox   sigo status   sigo daemon run   sigo open   sigo --help".to_owned());
    let text = lines.join("\n");

    output.result(
        &OverviewRecord {
            record_type: "overview",
            holder,
            link: link_kind,
            service,
            trusted_devices: 0,
            cache_age_ms,
            cache_updated_at,
            needs_you,
        },
        &text,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_iso_utc_timestamps_matching_js_date_to_iso_string() {
        assert_eq!(format_iso_utc_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            format_iso_utc_ms(1_700_000_000_123),
            "2023-11-14T22:13:20.123Z"
        );
        assert_eq!(
            format_iso_utc_ms(1_709_251_199_999),
            "2024-02-29T23:59:59.999Z"
        );
        assert_eq!(
            format_iso_utc_ms(1_709_251_200_000),
            "2024-03-01T00:00:00.000Z"
        );
    }
}
