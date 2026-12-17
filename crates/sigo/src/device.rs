//! `sigo device list/approval/approve/deny/confirm/revoke/restore` CLI commands (ADR-0063, ADR-0072).

use std::io::IsTerminal;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use sigo_daemon::access::store::{AccessStore, StoredDevice, StoredPendingApproval};
use sigo_daemon::client::{LocalClientError, LocalDaemonClient};
use sigo_protocol::access::v1::{
    ApproveOwnerDeviceRequest, ListOwnerDevicesResponse, PendingApproval, RevokedDevice,
    TrustedDevice,
};

use crate::codes::{ErrorCode, ExitCode};
use crate::computer::{load_computer_catalog, select_computer, validate_local_device_computer};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};
use crate::remote_computer::list_remote_devices;
use crate::table::format_table;

const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const LOCAL_RPC_TIMEOUT: Duration = Duration::from_secs(5);
const MIN_DEVICE_PREFIX: usize = 6;
const SHORT_ID_LEN: usize = 12;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceListRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    policy: &'a str,
    devices: Vec<DeviceJson>,
    pending: Vec<PendingJson>,
    revoked: Vec<RevokedJson>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceJson {
    id: String,
    name: Option<String>,
    kind: Option<String>,
    added_via: String,
    added_at: Option<i64>,
    last_active_at: Option<i64>,
    confirmed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PendingJson {
    device_id: String,
    name: Option<String>,
    kind: Option<String>,
    code: String,
    expires_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RevokedJson {
    id: String,
    revoked_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DevicePolicyRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    policy: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceActionRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    action: &'a str,
    device_id: &'a str,
}

fn build_rt() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("tokio current_thread runtime")
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn sanitize_device_name(name: Option<&str>) -> String {
    match name {
        Some(raw) if !raw.is_empty() => raw
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .collect(),
        _ => "Unnamed device".to_owned(),
    }
}

fn short_id(id: &str) -> &str {
    let end = id.len().min(SHORT_ID_LEN);
    &id[..end]
}

fn format_month_day(epoch_ms: i64) -> String {
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let days = epoch_ms.div_euclid(86_400_000);
    // Howard Hinnant's civil_from_days algorithm (UTC, zero dependencies).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let month_label = MONTHS
        .get(month.saturating_sub(1) as usize)
        .copied()
        .unwrap_or("Jan");
    format!("{month_label} {day}")
}

fn ago_label(at_ms: i64, now_ms: i64) -> String {
    let minutes = (now_ms - at_ms).max(0) / 60_000;
    if minutes < 2 {
        "just now".to_owned()
    } else if minutes < 60 {
        format!("{minutes}m ago")
    } else {
        let hours = minutes / 60;
        if hours < 24 {
            format!("{hours}h ago")
        } else {
            format!("{}d ago", hours / 24)
        }
    }
}

fn confirm_change(yes: bool, prompt: &str, command: &str) -> Result<(), CliError> {
    if yes {
        return Ok(());
    }
    let next = format!("{command} --yes");
    if !std::io::stdin().is_terminal() || !std::io::stderr().is_terminal() {
        return Err(CliError::new(
            ErrorCode::Usage,
            format!("{prompt} Pass --yes to confirm."),
            next,
        ));
    }
    eprint!("{prompt} [y/N] ");
    let mut line = String::new();
    let _ = std::io::stdin().read_line(&mut line);
    if matches!(line.trim().to_ascii_lowercase().as_str(), "y" | "yes") {
        Ok(())
    } else {
        Err(CliError::new(ErrorCode::Failed, "Canceled.", next))
    }
}

fn offline_owner_devices(state_dir: &Path) -> ListOwnerDevicesResponse {
    let store = AccessStore::new(state_dir.to_path_buf());
    let devices = store
        .list_devices()
        .into_iter()
        .map(|d: StoredDevice| TrustedDevice {
            id: d.id,
            has_name: d.name.is_some(),
            name: d.name.unwrap_or_default(),
            has_kind: d.kind.is_some(),
            kind: d.kind.unwrap_or_default(),
            added_via: d.added_via,
            has_added_at: d.added_at_ms.is_some(),
            added_at_ms: d.added_at_ms.unwrap_or(0),
            has_last_active_at: d.last_active_at_ms.is_some(),
            last_active_at_ms: d.last_active_at_ms.unwrap_or(0),
            online: false,
            confirmed: d.confirmed,
        })
        .collect();
    let approvals = store
        .pending_approvals()
        .into_iter()
        .map(|p: StoredPendingApproval| PendingApproval {
            device_id: p.device_id,
            has_name: p.name.is_some(),
            name: p.name.unwrap_or_default(),
            has_kind: p.kind.is_some(),
            kind: p.kind.unwrap_or_default(),
            code: p.code,
            expires_at_ms: p.expires_at_ms,
        })
        .collect();
    let revoked = store
        .revoked_devices()
        .into_iter()
        .map(|r| RevokedDevice {
            id: r.id,
            revoked_at_ms: r.revoked_at_ms,
        })
        .collect();
    ListOwnerDevicesResponse {
        policy: store.policy(),
        approvals,
        devices,
        revoked,
    }
}

async fn connect_daemon_for_access(state_dir: &Path) -> Option<LocalDaemonClient> {
    let client = LocalDaemonClient::connect(state_dir, LOCAL_RPC_TIMEOUT)
        .await
        .ok()?;
    let _ = client
        .hello(APP_VERSION, vec!["access".to_owned()], LOCAL_RPC_TIMEOUT)
        .await;
    Some(client)
}

async fn query_owner_devices(state_dir: &Path) -> ListOwnerDevicesResponse {
    if let Some(client) = connect_daemon_for_access(state_dir).await {
        let res = client.list_owner_devices(LOCAL_RPC_TIMEOUT).await;
        client.close();
        if let Ok(state) = res {
            return state;
        }
    }
    offline_owner_devices(state_dir)
}

pub fn run_device_list(computer: Option<String>, output: &mut OutputWriter<'_>) -> ExitCode {
    let rt = build_rt();
    match rt.block_on(device_list_async(computer.as_deref(), output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn device_list_async(
    computer_ref: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let state = if let Some(ref_str) = computer_ref {
        let catalog = load_computer_catalog(&state_dir).await?;
        let selected = select_computer(&catalog, Some(ref_str), "sigo device list")?;
        if selected.computer.local {
            query_owner_devices(&state_dir).await
        } else {
            let remote =
                list_remote_devices(&state_dir, &catalog, selected, Duration::from_secs(16))
                    .await
                    .map_err(|err| err.into_cli_error())?;
            ListOwnerDevicesResponse {
                policy: remote.policy,
                approvals: remote.approvals,
                devices: remote.devices,
                revoked: Vec::new(),
            }
        }
    } else {
        query_owner_devices(&state_dir).await
    };
    let policy = if state.policy.is_empty() {
        "trust"
    } else {
        state.policy.as_str()
    };

    let devices: Vec<DeviceJson> = state
        .devices
        .into_iter()
        .map(|d| DeviceJson {
            id: d.id,
            name: d.has_name.then_some(d.name),
            kind: d.has_kind.then_some(d.kind),
            added_via: d.added_via,
            added_at: d.has_added_at.then_some(d.added_at_ms),
            last_active_at: d.has_last_active_at.then_some(d.last_active_at_ms),
            confirmed: d.confirmed,
        })
        .collect();
    let pending: Vec<PendingJson> = state
        .approvals
        .into_iter()
        .map(|p| PendingJson {
            device_id: p.device_id,
            name: p.has_name.then_some(p.name),
            kind: p.has_kind.then_some(p.kind),
            code: p.code,
            expires_at: p.expires_at_ms,
        })
        .collect();
    let revoked: Vec<RevokedJson> = state
        .revoked
        .into_iter()
        .map(|r| RevokedJson {
            id: r.id,
            revoked_at: r.revoked_at_ms,
        })
        .collect();

    let now = now_unix_ms();
    let policy_label = if policy == "approve" { "on" } else { "off" };
    let mut lines = vec![format!(
        "New-device approval: {policy_label} (sigo device approval on|off)"
    )];

    if !pending.is_empty() {
        lines.push(format!(
            "Waiting for approval ({}); approve only if the verification code matches the device:",
            pending.len()
        ));
        let rows: Vec<Vec<String>> = pending
            .iter()
            .map(|req| {
                let mins = ((req.expires_at - now + 59_999) / 60_000).max(1);
                vec![
                    short_id(&req.device_id).to_owned(),
                    sanitize_device_name(req.name.as_deref()),
                    req.kind.clone().unwrap_or_else(|| "device".to_owned()),
                    format!("Verification code {}", req.code),
                    format!("expires in {mins} min"),
                ]
            })
            .collect();
        lines.extend(format_table(&rows));
    }

    if !devices.is_empty() {
        lines.push(format!(
            "Devices that can access this computer ({}):",
            devices.len()
        ));
        let rows: Vec<Vec<String>> = devices
            .iter()
            .map(|dev| {
                let via_base = if dev.added_via == "ticket" {
                    "QR code added"
                } else {
                    "Account sign-in"
                };
                let via = match dev.added_at {
                    Some(ts) => format!("{via_base} · {}", format_month_day(ts)),
                    None => via_base.to_owned(),
                };
                let active = match dev.last_active_at {
                    Some(ts) => format!("Last active {}", ago_label(ts, now)),
                    None => "Never active".to_owned(),
                };
                let unconfirmed = if dev.confirmed {
                    String::new()
                } else {
                    "New device, unconfirmed".to_owned()
                };
                vec![
                    short_id(&dev.id).to_owned(),
                    sanitize_device_name(dev.name.as_deref()),
                    dev.kind.clone().unwrap_or_else(|| "device".to_owned()),
                    via,
                    active,
                    unconfirmed,
                ]
            })
            .collect();
        lines.extend(format_table(&rows));
    } else {
        lines.push(
            "No devices can access this computer yet. Devices signed in to the same account will appear here after opening this computer."
                .to_owned(),
        );
    }

    if !revoked.is_empty() {
        lines.push(format!(
            "Revoked or denied ({}); your account cannot authorize them again. Run sigo device restore <device> to undo:",
            revoked.len()
        ));
        for item in &revoked {
            lines.push(format!(
                "  {}  Revoked {}",
                short_id(&item.id),
                format_month_day(item.revoked_at)
            ));
        }
    }

    let text = lines.join("\n");
    output.result(
        &DeviceListRecord {
            record_type: "devices",
            policy,
            devices,
            pending,
            revoked,
        },
        &text,
    );
    Ok(())
}

pub fn run_device_approval(setting: &str, yes: bool, output: &mut OutputWriter<'_>) -> ExitCode {
    let rt = build_rt();
    match rt.block_on(device_approval_async(setting, yes, output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn device_approval_async(
    setting: &str,
    yes: bool,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let policy = match setting {
        "on" => "approve",
        "off" => "trust",
        _ => {
            return Err(CliError::new(
                ErrorCode::Usage,
                "Expected 'on' or 'off' for device approval.",
                "sigo device approval on|off",
            ));
        }
    };
    if policy == "trust" {
        confirm_change(
            yes,
            "Allow new devices to connect without approval?",
            "sigo device approval off",
        )?;
    }

    let state_dir = cli_state_dir();
    if let Some(client) = connect_daemon_for_access(&state_dir).await {
        let res = client.set_owner_policy(policy, LOCAL_RPC_TIMEOUT).await;
        client.close();
        if let Err(err) = res {
            return Err(map_client_error(err));
        }
    } else {
        AccessStore::new(state_dir)
            .set_policy(policy)
            .map_err(|err| CliError::new(ErrorCode::Failed, err.to_string(), "sigo device list"))?;
    }

    let text = if policy == "approve" {
        "New-device approval enabled: new devices signed in to your account must match a verification code and be approved before connecting."
    } else {
        "New-device approval disabled: new devices signed in to your account can connect directly, and this computer will show a \"New device connected\" notice."
    };
    output.result(
        &DevicePolicyRecord {
            record_type: "device_policy",
            policy,
        },
        text,
    );
    Ok(())
}

pub fn run_device_change(
    action: &str,
    target: Option<String>,
    yes: bool,
    computer: Option<String>,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = build_rt();
    match rt.block_on(device_change_async(
        action,
        target.as_deref(),
        yes,
        computer.as_deref(),
        output,
    )) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

struct MatchedCandidate {
    id: String,
    name: Option<String>,
    approval: Option<(String, i64)>,
}

fn match_candidate(
    state: &ListOwnerDevicesResponse,
    action: &str,
    prefix: &str,
) -> Result<MatchedCandidate, CliError> {
    let needle = prefix.trim().to_ascii_lowercase();
    let label = match action {
        "restore" => "revoked device",
        "approve" | "deny" => "pending device",
        _ => "device",
    };
    if needle.len() < MIN_DEVICE_PREFIX || !needle.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(CliError::new(
            ErrorCode::Failed,
            format!(
                "No {label} matching {prefix} (enter at least {MIN_DEVICE_PREFIX} characters)."
            ),
            "sigo device list",
        ));
    }

    let candidates: Vec<MatchedCandidate> = match action {
        "restore" => state
            .revoked
            .iter()
            .map(|r| MatchedCandidate {
                id: r.id.clone(),
                name: None,
                approval: None,
            })
            .collect(),
        "approve" | "deny" => state
            .approvals
            .iter()
            .map(|p| MatchedCandidate {
                id: p.device_id.clone(),
                name: p.has_name.then(|| p.name.clone()),
                approval: Some((p.code.clone(), p.expires_at_ms)),
            })
            .collect(),
        _ => state
            .devices
            .iter()
            .map(|d| MatchedCandidate {
                id: d.id.clone(),
                name: d.has_name.then(|| d.name.clone()),
                approval: None,
            })
            .collect(),
    };

    let mut matches: Vec<MatchedCandidate> = candidates
        .into_iter()
        .filter(|c| c.id.starts_with(&needle))
        .collect();
    match matches.len() {
        0 => Err(CliError::new(
            ErrorCode::Failed,
            format!(
                "No {label} matching {prefix} (enter at least {MIN_DEVICE_PREFIX} characters)."
            ),
            "sigo device list",
        )),
        1 => Ok(matches.remove(0)),
        _ => {
            let listing: Vec<String> = matches
                .iter()
                .map(|m| format!("{} ({})", sanitize_device_name(m.name.as_deref()), m.id))
                .collect();
            Err(CliError::new(
                ErrorCode::Usage,
                format!(
                    "Multiple {label}s start with {prefix}. Enter more characters.\n{}",
                    listing.join("\n")
                ),
                "sigo device list",
            ))
        }
    }
}

async fn device_change_async(
    action: &str,
    target: Option<&str>,
    yes: bool,
    computer_ref: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    if let Some(ref_str) = computer_ref {
        validate_local_device_computer(&state_dir, ref_str, action).await?;
    }

    let Some(prefix) = target else {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Specify a device ID or unique prefix.",
            format!("sigo device {action} --help"),
        ));
    };

    let state = query_owner_devices(&state_dir).await;
    let matched = match_candidate(&state, action, prefix)?;
    let display_name = sanitize_device_name(matched.name.as_deref());
    let command = format!("sigo device {action} {}", matched.id);

    if action == "approve"
        && let Some((ref code, _)) = matched.approval
    {
        confirm_change(
            yes,
            &format!(
                "Does {display_name} show verification code {code}? Approve access to this computer?"
            ),
            &command,
        )?;
    }
    if action == "revoke" || action == "deny" {
        confirm_change(
            yes,
            &format!("Prevent {display_name} from accessing this computer?"),
            &command,
        )?;
    }

    let applied_policy = apply_owner_action(&state_dir, action, &matched).await?;
    let text = match action {
        "restore" => {
            let suffix = if applied_policy == "approve" {
                ", after matching the verification code and being approved"
            } else {
                ""
            };
            format!(
                "Restored {}: it can sign in to your account to open this computer again{suffix}.",
                short_id(&matched.id)
            )
        }
        "approve" => format!("Approved {display_name}: it can now access this computer."),
        "deny" => format!(
            "Denied {display_name}: it cannot access this computer, and your account cannot authorize it again."
        ),
        "confirm" => format!("Confirmed {display_name} as your device."),
        "revoke" => format!(
            "Revoked {display_name}: its active sessions on this computer were terminated, and your account cannot authorize it again (run sigo device restore {} to undo).",
            short_id(&matched.id)
        ),
        _ => format!("Applied {action} for {}.", short_id(&matched.id)),
    };

    output.result(
        &DeviceActionRecord {
            record_type: "device_action",
            action,
            device_id: &matched.id,
        },
        &text,
    );
    Ok(())
}

async fn apply_owner_action(
    state_dir: &Path,
    action: &str,
    matched: &MatchedCandidate,
) -> Result<String, CliError> {
    if let Some(client) = connect_daemon_for_access(state_dir).await {
        let res: Result<String, LocalClientError> = match action {
            "approve" => {
                let (expected_code, expected_expires_at_ms, has_expected_approval) =
                    match &matched.approval {
                        Some((code, exp)) => (code.clone(), *exp, true),
                        None => (String::new(), 0, false),
                    };
                client
                    .approve_owner_device(
                        &ApproveOwnerDeviceRequest {
                            device_id: matched.id.clone(),
                            expected_code,
                            has_expected_approval,
                            expected_expires_at_ms,
                        },
                        LOCAL_RPC_TIMEOUT,
                    )
                    .await
                    .map(|r| r.policy)
            }
            "deny" => client
                .deny_owner_device(&matched.id, LOCAL_RPC_TIMEOUT)
                .await
                .map(|r| r.policy),
            "confirm" => client
                .confirm_owner_device(&matched.id, LOCAL_RPC_TIMEOUT)
                .await
                .map(|r| r.policy),
            "revoke" => client
                .revoke_owner_device(&matched.id, LOCAL_RPC_TIMEOUT)
                .await
                .map(|r| r.policy),
            "restore" => client
                .restore_owner_device(&matched.id, LOCAL_RPC_TIMEOUT)
                .await
                .map(|r| r.policy),
            _ => Err(LocalClientError::Rpc(
                "unsupported device action".to_owned(),
            )),
        };
        client.close();
        return match res {
            Ok(policy) => Ok(policy),
            Err(LocalClientError::Domain { code, .. })
                if code == "unknown_request" || code == "unknown_device" =>
            {
                Err(missing_device_error(action, matched.name.as_deref()))
            }
            Err(err) => Err(map_client_error(err)),
        };
    }

    // Offline fallback when Host daemon is not running: update `access.sqlite` directly.
    let store = AccessStore::new(state_dir.to_path_buf());
    let applied = match action {
        "approve" => match &matched.approval {
            Some((code, exp)) => match store.pending_approval_link(&matched.id) {
                Some(pending) if pending.code == *code && pending.expires_at_ms == *exp => {
                    store.approve(&matched.id, Some(&pending.receipt_digest))
                }
                _ => Ok(false),
            },
            None => store.approve(&matched.id, None),
        },
        "deny" => store.deny(&matched.id),
        "confirm" => store.confirm_device(&matched.id),
        "revoke" => store.revoke_known_device(&matched.id),
        "restore" => store.restore_device(&matched.id),
        _ => Ok(false),
    }
    .map_err(|err| CliError::new(ErrorCode::Failed, err.to_string(), "sigo device list"))?;

    if !applied {
        return Err(missing_device_error(action, matched.name.as_deref()));
    }
    Ok(store.policy())
}

fn missing_device_error(action: &str, name: Option<&str>) -> CliError {
    let label = sanitize_device_name(name);
    let message = if action == "approve" {
        format!(
            "Request from {label} has changed or expired. Ask the device to request access again and verify the new code."
        )
    } else {
        format!("The device {label} is no longer available for this operation.")
    };
    CliError::new(ErrorCode::Failed, message, "sigo device list")
}

fn map_client_error(err: LocalClientError) -> CliError {
    match err {
        LocalClientError::Domain {
            code,
            message,
            request_id,
        } => {
            if let Some(mapped) = CliError::operation_approval_error(&code, request_id) {
                return mapped;
            }
            CliError::new(ErrorCode::Failed, message, "sigo device list")
        }
        LocalClientError::PermissionDenied => CliError::new(
            ErrorCode::Failed,
            "Permission denied by local Computer service.",
            "sigo status",
        ),
        other => CliError::new(ErrorCode::Failed, other.to_string(), "sigo device list"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_month_day_matches_short_month_and_numeric_day() {
        assert_eq!(format_month_day(0), "Jan 1");
        assert_eq!(format_month_day(1_700_000_000_000), "Nov 14");
        assert_eq!(format_month_day(1_709_164_800_000), "Feb 29");
    }

    #[test]
    fn match_candidate_resolves_pending_trusted_and_revoked_prefixes() {
        let state = ListOwnerDevicesResponse {
            policy: "approve".to_owned(),
            approvals: vec![PendingApproval {
                device_id: "abcdef123456".to_owned() + &"0".repeat(52),
                name: "Pixel 8".to_owned(),
                has_name: true,
                kind: "phone".to_owned(),
                has_kind: true,
                code: "ABCD-2345".to_owned(),
                expires_at_ms: 123_456,
            }],
            devices: vec![TrustedDevice {
                id: "1234567890ab".to_owned() + &"1".repeat(52),
                name: "iPad Air".to_owned(),
                has_name: true,
                kind: "tablet".to_owned(),
                has_kind: true,
                added_via: "account".to_owned(),
                added_at_ms: 1_700_000_000_000,
                has_added_at: true,
                last_active_at_ms: 0,
                has_last_active_at: false,
                online: false,
                confirmed: false,
            }],
            revoked: vec![RevokedDevice {
                id: "fedcba987654".to_owned() + &"2".repeat(52),
                revoked_at_ms: 1_700_000_000_000,
            }],
        };

        let pending = match_candidate(&state, "approve", "abcdef").unwrap();
        assert_eq!(pending.name.as_deref(), Some("Pixel 8"));
        assert_eq!(pending.approval, Some(("ABCD-2345".to_owned(), 123_456)));

        let confirmed = match_candidate(&state, "confirm", "123456").unwrap();
        assert_eq!(confirmed.name.as_deref(), Some("iPad Air"));

        let restored = match_candidate(&state, "restore", "fedcba").unwrap();
        assert!(restored.id.starts_with("fedcba987654"));

        assert!(match_candidate(&state, "approve", "abc").is_err());
        assert!(match_candidate(&state, "revoke", "ffffff").is_err());
    }
}
