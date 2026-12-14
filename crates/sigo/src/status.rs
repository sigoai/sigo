use serde::Serialize;
use sigo_service_client::environments::EnvironmentLinkStatusRequest;
use sigo_service_client::{ServiceClient, ServiceOrigin};

use crate::codes::{ErrorCode, ExitCode};
use crate::local_state::{
    LocalAccountLink, cli_state_dir, mark_local_account_link_unlinked, now_unix_ms,
    read_environment_id_if_exists, read_local_account_link,
};
use crate::output::{CliError, OutputWriter};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    holder: Option<serde_json::Value>,
    link: &'static str,
    service: Option<&'a str>,
    trusted_devices: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OverviewRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    holder: Option<serde_json::Value>,
    link: &'static str,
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

pub fn run_status(output: &mut OutputWriter<'_>) -> ExitCode {
    let state_dir = cli_state_dir();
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
            let device_word = if trusted_devices == 1 {
                "device"
            } else {
                "devices"
            };
            let text = format!(
                "This computer is linked to an account ({}). {trusted_devices} trusted {device_word}.\n{NOT_RUNNING_TEXT}",
                link.service
            );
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
            let text = format!(
                "This computer was unlinked from {}. Run sigo computer link to link again.\n{NOT_RUNNING_TEXT}",
                link.service
            );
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
    let local_link = read_local_account_link(&state_dir);
    let (link_kind, service, account_line) = match local_link.as_ref() {
        None => ("not_linked", None, NOT_LINKED_TEXT.to_owned()),
        Some(link) if link.unlinked_at.is_some() => (
            "unlinked",
            Some(link.service.as_str()),
            format!(
                "This computer was unlinked from {}. Run sigo computer link to link again.",
                link.service
            ),
        ),
        Some(link) => (
            "linked",
            Some(link.service.as_str()),
            format!(
                "This computer is linked to an account ({}). 0 trusted devices.",
                link.service
            ),
        ),
    };
    let text = [
        account_line.as_str(),
        NOT_RUNNING_TEXT,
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
            holder: None,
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
