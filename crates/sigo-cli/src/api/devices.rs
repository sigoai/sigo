use super::{
    ApiResultRecord, ApproveOwnerDeviceRequest, CliDaemonClient, CliError, Deserialize, DeviceId,
    ExitCode, LOCAL_CONNECT_TIMEOUT, LocalClientError, OutputWriter, PendingApproval,
    RevokedDevice, TrustedDevice, UNARY_CALL_TIMEOUT, Value, cli_state_dir, confirm_mutating,
    contract_usage_error, json, map_api_connect_error,
};

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum ApiOwnerDeviceInput {
    List {},
    Policy {
        policy: String,
    },
    #[serde(rename_all = "camelCase")]
    Approve {
        device_id: DeviceId,
        expected_code: Option<String>,
        expected_expires_at: Option<i64>,
    },
    #[serde(rename_all = "camelCase")]
    Deny {
        device_id: DeviceId,
    },
    #[serde(rename_all = "camelCase")]
    Confirm {
        device_id: DeviceId,
    },
    #[serde(rename_all = "camelCase")]
    Revoke {
        device_id: DeviceId,
    },
    #[serde(rename_all = "camelCase")]
    Restore {
        device_id: DeviceId,
    },
}

fn owner_devices_state_json(
    policy: &str,
    devices: Vec<TrustedDevice>,
    approvals: Vec<PendingApproval>,
    revoked: Vec<RevokedDevice>,
) -> Value {
    let devices: Vec<Value> = devices
        .into_iter()
        .map(|d| {
            json!({
                "id": d.id,
                "name": d.has_name.then_some(d.name),
                "kind": d.has_kind.then_some(d.kind),
                "addedVia": d.added_via,
                "addedAt": d.has_added_at.then_some(d.added_at_ms),
                "lastActiveAt": d.has_last_active_at.then_some(d.last_active_at_ms),
                "online": d.online,
                "confirmed": d.confirmed,
            })
        })
        .collect();
    let approvals: Vec<Value> = approvals
        .into_iter()
        .map(|a| {
            json!({
                "deviceId": a.device_id,
                "name": a.has_name.then_some(a.name),
                "kind": a.has_kind.then_some(a.kind),
                "code": a.code,
                "expiresAt": a.expires_at_ms,
            })
        })
        .collect();
    let revoked: Vec<Value> = revoked
        .into_iter()
        .map(|r| {
            json!({
                "id": r.id,
                "revokedAt": r.revoked_at_ms,
            })
        })
        .collect();
    json!({
        "policy": policy,
        "devices": devices,
        "approvals": approvals,
        "revoked": revoked,
    })
}

pub(super) async fn run_scoped_owner_device(
    input_json: Value,
    yes: bool,
    stdin_is_tty: bool,
    stderr_is_tty: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let parsed: ApiOwnerDeviceInput = match serde_json::from_value(input_json) {
        Ok(v) => v,
        Err(_) => return output.failure(&contract_usage_error()),
    };

    let mutating = match &parsed {
        ApiOwnerDeviceInput::List {} => false,
        ApiOwnerDeviceInput::Policy { policy } => {
            if policy != "approve" && policy != "trust" {
                return output.failure(&contract_usage_error());
            }
            policy == "trust"
        }
        ApiOwnerDeviceInput::Approve { .. }
        | ApiOwnerDeviceInput::Deny { .. }
        | ApiOwnerDeviceInput::Confirm { .. }
        | ApiOwnerDeviceInput::Revoke { .. }
        | ApiOwnerDeviceInput::Restore { .. } => true,
    };

    if mutating
        && let Err(err) = confirm_mutating(
            yes,
            "ownerDevice",
            stdin_is_tty && stderr_is_tty && !output.is_json(),
        )
    {
        return output.failure(&err);
    }

    let state_dir = cli_state_dir();
    let res = async {
        let client = CliDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
            .await
            .map_err(map_api_connect_error)?;
        let out: Result<Value, LocalClientError> = match parsed {
            ApiOwnerDeviceInput::List {} => client
                .list_owner_devices(UNARY_CALL_TIMEOUT)
                .await
                .map(|s| {
                    json!({
                        "kind": "state",
                        "state": owner_devices_state_json(&s.policy, s.devices, s.approvals, s.revoked),
                    })
                }),
            ApiOwnerDeviceInput::Policy { policy } => {
                match client.set_owner_policy(&policy, UNARY_CALL_TIMEOUT).await {
                    Ok(_) => client.list_owner_devices(UNARY_CALL_TIMEOUT).await.map(|s| {
                        json!({
                            "kind": "applied",
                            "state": owner_devices_state_json(&s.policy, s.devices, s.approvals, s.revoked),
                        })
                    }),
                    Err(err) => Err(err),
                }
            }
            ApiOwnerDeviceInput::Approve {
                device_id,
                expected_code,
                expected_expires_at,
            } => {
                let (has_expected_approval, code, exp) = match (expected_code, expected_expires_at)
                {
                    (Some(c), Some(e)) => (true, c, e),
                    _ => (false, String::new(), 0),
                };
                match client
                    .approve_owner_device(
                        &ApproveOwnerDeviceRequest {
                            device_id: device_id.to_string(),
                            expected_code: code,
                            has_expected_approval,
                            expected_expires_at_ms: exp,
                        },
                        UNARY_CALL_TIMEOUT,
                    )
                    .await
                {
                    Ok(_) => client.list_owner_devices(UNARY_CALL_TIMEOUT).await.map(|s| {
                        json!({
                            "kind": "applied",
                            "state": owner_devices_state_json(&s.policy, s.devices, s.approvals, s.revoked),
                        })
                    }),
                    Err(err) => Err(err),
                }
            }
            ApiOwnerDeviceInput::Deny { device_id } => {
                match client.deny_owner_device(&device_id, UNARY_CALL_TIMEOUT).await {
                    Ok(_) => client.list_owner_devices(UNARY_CALL_TIMEOUT).await.map(|s| {
                        json!({
                            "kind": "applied",
                            "state": owner_devices_state_json(&s.policy, s.devices, s.approvals, s.revoked),
                        })
                    }),
                    Err(err) => Err(err),
                }
            }
            ApiOwnerDeviceInput::Confirm { device_id } => {
                match client
                    .confirm_owner_device(&device_id, UNARY_CALL_TIMEOUT)
                    .await
                {
                    Ok(_) => client.list_owner_devices(UNARY_CALL_TIMEOUT).await.map(|s| {
                        json!({
                            "kind": "applied",
                            "state": owner_devices_state_json(&s.policy, s.devices, s.approvals, s.revoked),
                        })
                    }),
                    Err(err) => Err(err),
                }
            }
            ApiOwnerDeviceInput::Revoke { device_id } => {
                match client
                    .revoke_owner_device(&device_id, UNARY_CALL_TIMEOUT)
                    .await
                {
                    Ok(_) => client.list_owner_devices(UNARY_CALL_TIMEOUT).await.map(|s| {
                        json!({
                            "kind": "applied",
                            "state": owner_devices_state_json(&s.policy, s.devices, s.approvals, s.revoked),
                        })
                    }),
                    Err(err) => Err(err),
                }
            }
            ApiOwnerDeviceInput::Restore { device_id } => {
                match client
                    .restore_owner_device(&device_id, UNARY_CALL_TIMEOUT)
                    .await
                {
                    Ok(_) => client.list_owner_devices(UNARY_CALL_TIMEOUT).await.map(|s| {
                        json!({
                            "kind": "applied",
                            "state": owner_devices_state_json(&s.policy, s.devices, s.approvals, s.revoked),
                        })
                    }),
                    Err(err) => Err(err),
                }
            }
        };
        client.close();
        let val = out.map_err(map_api_connect_error)?;
        output.record(&ApiResultRecord {
            record_type: "api_result",
            procedure: "ownerDevice",
            result: &val,
        });
        Ok::<(), CliError>(())
    }.await;

    match res {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}
