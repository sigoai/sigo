//! `sigo status` over the local Unix socket and bare `sigo` overview.

use std::time::Duration;

use crate::daemon_rpc::CliDaemonClient;
use serde::Serialize;
use sigo_daemon_client::LocalClientError;
use sigo_environment_store::{EndedLink, LinkEnd};
use sigo_host_state::now_ms_u64;
use sigo_inbox::read_local_agents_cache;
use sigo_inbox::{InboxGroup, entry_from_proto};
use sigo_protocol::environment::v1::HostActivity;
use sigo_service_client::EnvironmentLinkStatusRequest;
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_store::{HolderRecord, read_instance_holder};

use crate::agent::sanitize_display;
use crate::codes::{ErrorCode, ExitCode};
use crate::daemon::format_holder_detail;
use crate::failure::{FailureContext, local_client_failure};
use crate::local_state::{
    LocalAccountLink, cli_state_dir, format_iso_utc_ms, mark_local_account_link_ended,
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
    /// Left out when no daemon runs, or when it does not report its activity.
    #[serde(skip_serializing_if = "Option::is_none")]
    activity: Option<&'static str>,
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
    /// Unlinked or superseded.
    Ended(LocalAccountLink),
    Unknown(LocalAccountLink),
}

struct DaemonCachedStatus {
    holder: HolderRecord,
    daemon_version: String,
    link_state: String,
    service_origin: Option<String>,
    trusted_devices: usize,
    activity: Option<&'static str>,
    needs_you: Vec<String>,
}

fn activity_name(value: i32) -> Option<&'static str> {
    match HostActivity::try_from(value).ok()? {
        HostActivity::Unspecified => None,
        HostActivity::Idle => Some("idle"),
        HostActivity::BotTurnRunning => Some("bot_turn_running"),
    }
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

/// Queries the running Host daemon for cached status and live `Needs you` agents.
async fn query_daemon_status(state_dir: &std::path::Path) -> Result<DaemonCachedStatus, CliError> {
    let client = CliDaemonClient::connect(state_dir, LOCAL_RPC_TIMEOUT)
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
        pid: u32::try_from(daemon.pid).unwrap_or(0),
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
        activity: status.activity.and_then(activity_name),
        needs_you,
    })
}

fn map_local_client_error(err: LocalClientError) -> CliError {
    CliError::from_domain(local_client_failure(err), FailureContext::LocalStatus)
}

fn check_live_link(state_dir: &std::path::Path) -> Result<LinkState, CliError> {
    let Some(link) = sigo_environment_store::EnvironmentStore::new(state_dir)
        .read_account_link_offline()
        .ok()
        .flatten()
    else {
        return Ok(LinkState::NotLinked);
    };
    if link.ended.is_some() {
        return Ok(LinkState::Ended(link));
    }
    let Some(environment_id) = sigo_environment_store::EnvironmentStore::new(state_dir)
        .read_environment_id_offline()
        .ok()
        .flatten()
    else {
        return Ok(LinkState::Linked(link));
    };
    let Ok(origin) = ServiceOrigin::parse(&link.service) else {
        return Ok(LinkState::Unknown(link));
    };
    crate::run_async(async {
        let status = async {
            let client = ServiceClient::new(origin).ok()?;
            client
                .environment_link_status(&EnvironmentLinkStatusRequest {
                    environment_id: environment_id.clone(),
                    account_id: link.account_id.clone(),
                    include_active: Some(true),
                    public_key: None,
                })
                .await
                .ok()
        }
        .await;
        match status {
            Some(res) if res.linked => LinkState::Linked(link),
            Some(res) => {
                let reason = if res.superseded {
                    LinkEnd::Superseded
                } else {
                    LinkEnd::Unlinked
                };
                let ended = EndedLink::now(reason);
                let _ = mark_local_account_link_ended(state_dir, &link, ended).await;
                LinkState::Ended(LocalAccountLink {
                    ended: Some(ended),
                    ..link
                })
            }
            None => LinkState::Unknown(link),
        }
    })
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
        "superseded" => format!(
            "Another Sigo replaced the account link of this computer ({}). This one stays disconnected and keeps working locally. To replace the other one, run sigo computer link.",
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

    // A stopped, unlinked Computer needs no Tokio runtime (ADR-0072).
    if let Some(holder) = local_holder {
        return crate::run_async(run_daemon_status(&state_dir, &holder, output))
            .unwrap_or_else(|err| output.failure(&err));
    }
    match check_live_link(&state_dir) {
        Ok(link_state) => write_local_status(link_state, output),
        Err(err) => output.failure(&err),
    }
}

async fn run_daemon_status(
    state_dir: &std::path::Path,
    holder: &HolderRecord,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let mut cached = match query_daemon_status(state_dir).await {
        Ok(cached) => cached,
        Err(err) => return output.failure(&err),
    };
    if holder.host == "cli"
        && let Ok(true) = crate::update::maybe_update_older_local_daemon(
            state_dir,
            &cached.daemon_version,
            output,
        )
        .await
    {
        cached = match query_daemon_status(state_dir).await {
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
            activity: cached.activity,
        },
        &text,
    );
    ExitCode::Success
}

fn write_local_status(link_state: LinkState, output: &mut OutputWriter<'_>) -> ExitCode {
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
                    activity: None,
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
                    activity: None,
                },
                &text,
            );
            ExitCode::Success
        }
        LinkState::Ended(link) => {
            let account_line =
                format_account_line(link.state(), Some(&link.service), trusted_devices);
            let text = format!("{account_line}\n{NOT_RUNNING_TEXT}");
            output.result(
                &StatusRecord {
                    record_type: "status",
                    holder: None,
                    link: link.state(),
                    service: Some(&link.service),
                    trusted_devices,
                    activity: None,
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
    let local_link = sigo_environment_store::EnvironmentStore::new(&state_dir)
        .read_account_link_offline()
        .ok()
        .flatten();
    let (link_kind, service, account_line, link_time) = match local_link.as_ref() {
        None => ("not_linked", None, NOT_LINKED_TEXT.to_owned(), None),
        Some(link) if link.ended.is_some() => (
            link.state(),
            Some(link.service.as_str()),
            format_account_line(link.state(), Some(&link.service), 0),
            link.ended.and_then(|ended| u64::try_from(ended.at).ok()),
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
    let cache_updated_at =
        timestamp.map(|ts| format_iso_utc_ms(i64::try_from(ts).unwrap_or(i64::MAX)));
    let now_ms = now_ms_u64();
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
    fn an_activity_that_this_build_does_not_know_is_left_out() {
        assert_eq!(activity_name(1), Some("idle"));
        assert_eq!(activity_name(2), Some("bot_turn_running"));
        assert_eq!(activity_name(0), None);
        assert_eq!(activity_name(99), None);
    }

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
