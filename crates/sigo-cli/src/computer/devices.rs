use super::{
    CliDaemonClient, CliError, DeviceId, ErrorCode, LOCAL_RPC_TIMEOUT, ListOwnerDevicesResponse,
    OutputWriter, Path, Serialize, WireId, cli_state_dir, current_app_version,
    load_computer_catalog, sanitize_computer_name, select_computer,
};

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
    id: WireId<DeviceId>,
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
    device_id: WireId<DeviceId>,
    name: Option<String>,
    kind: Option<String>,
    code: String,
    expires_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RevokedJson {
    id: WireId<DeviceId>,
    revoked_at: i64,
}

pub async fn run_device_list(
    computer_ref: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let is_remote = if let Some(ref_str) = computer_ref {
        let catalog = load_computer_catalog(&state_dir).await?;
        let selected = select_computer(&catalog, Some(ref_str), "sigo device list")?;
        if selected.computer.local {
            false
        } else {
            if catalog.link.is_none() {
                return Err(CliError::new(
                    ErrorCode::AccountMismatch,
                    "Link this Computer to the account before connecting to another Computer.",
                    "sigo computer link",
                ));
            }
            true
        }
    } else {
        false
    };

    if is_remote {
        // Remote device listing routes through the local Computer service; report computer_offline
        // when the local daemon is not running (matches `apps/cli/src/computer-remote.ts`).
        let client = CliDaemonClient::connect(&state_dir, LOCAL_RPC_TIMEOUT)
            .await
            .map_err(|_| {
                CliError::new(
                    ErrorCode::ComputerOffline,
                    "Could not confirm the request with the local Computer service.",
                    "sigo status",
                )
            })?;
        client.close();
        return Err(CliError::new(
            ErrorCode::Failed,
            "Remote device listing over Relay is not yet implemented in the Rust CLI.",
            "sigo device list",
        ));
    }

    let snapshot = query_local_devices(&state_dir).await?;
    let policy = if snapshot.policy.is_empty() {
        "approve"
    } else {
        snapshot.policy.as_str()
    };
    let devices: Vec<DeviceJson> = snapshot
        .devices
        .into_iter()
        .map(|d| DeviceJson {
            id: d.id.into(),
            name: (!d.name.is_empty()).then_some(d.name),
            kind: (!d.kind.is_empty()).then_some(d.kind),
            added_via: d.added_via,
            added_at: d.has_added_at.then_some(d.added_at_ms),
            last_active_at: d.has_last_active_at.then_some(d.last_active_at_ms),
            confirmed: d.confirmed,
        })
        .collect();
    let pending: Vec<PendingJson> = snapshot
        .approvals
        .into_iter()
        .map(|p| PendingJson {
            device_id: p.device_id.into(),
            name: (!p.name.is_empty()).then_some(p.name),
            kind: (!p.kind.is_empty()).then_some(p.kind),
            code: p.code,
            expires_at: p.expires_at_ms,
        })
        .collect();
    let revoked: Vec<RevokedJson> = snapshot
        .revoked
        .into_iter()
        .map(|r| RevokedJson {
            id: r.id.into(),
            revoked_at: r.revoked_at_ms,
        })
        .collect();

    let policy_label = if policy == "approve" { "on" } else { "off" };
    let mut lines = vec![format!(
        "New-device approval: {policy_label} (sigo device approval on|off)"
    )];
    if devices.is_empty() {
        lines.push(
            "No devices can access this computer yet. Devices signed in to the same account will appear here after opening this computer.".to_owned(),
        );
    } else {
        lines.push(format!(
            "Devices that can access this computer ({}):",
            devices.len()
        ));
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

async fn query_local_devices(state_dir: &Path) -> Result<ListOwnerDevicesResponse, CliError> {
    if let Ok(client) = CliDaemonClient::connect(state_dir, LOCAL_RPC_TIMEOUT).await {
        let _ = client
            .hello(
                &current_app_version(),
                vec!["computer".to_owned()],
                LOCAL_RPC_TIMEOUT,
            )
            .await;
        if let Ok(resp) = client.list_owner_devices(LOCAL_RPC_TIMEOUT).await {
            client.close();
            return Ok(resp);
        }
        client.close();
    }
    crate::device::offline_owner_devices(state_dir)
}

/// Validates `--computer <ref>` for `sigo device *`, rejecting remote Computers with the
/// ADR-0063 error codes (`computer_offline` / `remote_write_disabled` / `account_mismatch`).
pub(crate) async fn validate_local_device_computer(
    state_dir: &Path,
    ref_str: &str,
    action: &str,
) -> Result<(), CliError> {
    let catalog = load_computer_catalog(state_dir).await?;
    let selected = select_computer(&catalog, Some(ref_str), &format!("sigo device {action}"))?;
    if selected.computer.local {
        return Ok(());
    }
    if action == "list" {
        if catalog.link.is_none() {
            return Err(CliError::new(
                ErrorCode::AccountMismatch,
                "Link this Computer to the account before connecting to another Computer.",
                "sigo computer link",
            ));
        }
        let client = CliDaemonClient::connect(state_dir, LOCAL_RPC_TIMEOUT)
            .await
            .map_err(|_| {
                CliError::new(
                    ErrorCode::ComputerOffline,
                    "Could not confirm the request with the local Computer service.",
                    "sigo status",
                )
            })?;
        client.close();
        return Err(CliError::new(
            ErrorCode::Failed,
            "Remote device listing over Relay is not yet implemented in the Rust CLI.",
            "sigo device list",
        ));
    }
    if std::env::var("SIGO_ALLOW_REMOTE_WRITES").as_deref() != Ok("1") {
        return Err(CliError::new(
            ErrorCode::RemoteWriteDisabled,
            "Cross-Computer writes are disabled.",
            "Run the command on the selected Computer.",
        ));
    }
    Err(CliError::new(
        ErrorCode::Failed,
        "Device management requires access to the selected Computer.",
        format!(
            "Run sigo device {action} on {}.",
            sanitize_computer_name(&selected.computer.name)
        ),
    ))
}

pub async fn run_device_change(action: &str, computer_ref: Option<&str>) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    if let Some(ref_str) = computer_ref {
        let catalog = load_computer_catalog(&state_dir).await?;
        let selected = select_computer(&catalog, Some(ref_str), &format!("sigo device {action}"))?;
        if !selected.computer.local {
            if std::env::var("SIGO_ALLOW_REMOTE_WRITES").as_deref() != Ok("1") {
                return Err(CliError::new(
                    ErrorCode::RemoteWriteDisabled,
                    "Cross-Computer writes are disabled.",
                    "Run the command on the selected Computer.",
                ));
            }
            return Err(CliError::new(
                ErrorCode::Failed,
                "Device management requires access to the selected Computer.",
                format!(
                    "Run sigo device {action} on {}.",
                    sanitize_computer_name(&selected.computer.name)
                ),
            ));
        }
    }
    Err(CliError::new(
        ErrorCode::Failed,
        "Local device management mutations are not yet implemented in the Rust CLI.",
        "sigo device list",
    ))
}
