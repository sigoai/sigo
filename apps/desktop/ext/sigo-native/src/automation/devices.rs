//! Device listings and owner decisions.

use super::{AutomationDeps, RpcResponse, rpc_shell_error, shell_response};
use serde_json::{Value, json};
use sigo_types::id::{DeviceId, EnvironmentId};

pub(super) async fn dispatch(
    id: Value,
    method: &str,
    params: &Value,
    deps: &AutomationDeps,
) -> RpcResponse {
    let computers = &deps.computers;
    let account = &deps.account;
    match method {
        "devices.list" => shell_response(id, crate::owner_devices::list(computers).await),
        "devices.revoke" => {
            let param = |name: &str| {
                params
                    .get(name)
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned()
            };
            let Ok(device_id) = param("deviceId").parse() else {
                return RpcResponse::err(
                    id,
                    -32602,
                    "Refresh Devices and select the device again.",
                    None,
                );
            };
            let action = crate::owner_devices::OwnerDeviceAction::Revoke {
                device_id,
                ask_as: Some(param("name")),
            };
            shell_response(
                id,
                crate::owner_devices::apply(computers, account, action)
                    .await
                    .map(|done| json!({ "done": done })),
            )
        }
        "computers.listDevices" => {
            let env_id = &required_id!(id, params, "environmentId", EnvironmentId);
            match computers.list_devices(env_id).await {
                Ok(info) => RpcResponse::ok(
                    id,
                    json!({
                        "policy": info.policy,
                        "currentDeviceId": info.current_device_id,
                        "approvals": info.approvals.iter().map(|a| json!({
                            "deviceId": a.device_id,
                            "name": a.name,
                            "kind": a.kind,
                            "code": a.code,
                            "expiresAtMs": a.expires_at_ms,
                        })).collect::<Vec<_>>(),
                        "devices": info.devices.iter().map(|d| json!({
                            "id": d.id,
                            "name": d.name,
                            "kind": d.kind,
                            "addedVia": d.added_via,
                            "online": d.online,
                            "confirmed": d.confirmed,
                        })).collect::<Vec<_>>(),
                        "revokedIds": info.revoked_ids,
                    }),
                ),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.approveDevice" => {
            let env_id = &required_id!(id, params, "environmentId", EnvironmentId);
            let device_id = &required_id!(id, params, "deviceId", DeviceId);
            let code = params.get("expectedCode").and_then(Value::as_str);
            let expires = params.get("expectedExpiresAtMs").and_then(Value::as_i64);
            shell_response(
                id,
                computers
                    .approve_device(env_id, device_id, code, expires)
                    .await
                    .map(|done| json!({ "done": done })),
            )
        }
        "computers.denyDevice" => {
            let env_id = &required_id!(id, params, "environmentId", EnvironmentId);
            let device_id = &required_id!(id, params, "deviceId", DeviceId);
            shell_response(
                id,
                computers
                    .deny_device(env_id, device_id)
                    .await
                    .map(|done| json!({ "done": done })),
            )
        }
        _ => RpcResponse::unknown(id, method),
    }
}
