//! Multi-Computer navigation and remote terminal actions.

use super::{AutomationDeps, RpcResponse, rpc_shell_error, shell_response};
use crate::computers::OpenComputerTerminalRequest;
use serde_json::{Value, json};
use sigo_types::id::{EnvironmentId, PaneId, SpaceId};

pub(super) async fn dispatch(
    id: Value,
    method: &str,
    params: Value,
    deps: &AutomationDeps,
) -> RpcResponse {
    let computers = &deps.computers;
    match method {
        "computers.snapshot" => RpcResponse::ok(id, json!(computers.snapshot())),
        "computers.refresh" => shell_response(id, computers.refresh_computers().await),
        "computers.linkLocalDaemon" => shell_response(
            id,
            computers
                .link_local_daemon_if_available()
                .await
                .map(|linked| json!({ "linked": linked })),
        ),
        "computers.retry" => {
            let env_id = &required_id!(id, &params, "environmentId", EnvironmentId);
            shell_response(id, computers.retry_computer(env_id).await)
        }
        "computers.poll" => {
            let env_id = &required_id!(id, &params, "environmentId", EnvironmentId);
            shell_response(id, computers.poll_computer(env_id).await)
        }
        "computers.openTerminal" => {
            let req: OpenComputerTerminalRequest = match serde_json::from_value(params) {
                Ok(req) => req,
                Err(err) => {
                    return RpcResponse::err(
                        id,
                        -32602,
                        format!(
                            "invalid openTerminal params: {err}. Refresh My computers and choose the terminal again."
                        ),
                        None,
                    );
                }
            };
            shell_response(id, computers.open_terminal(req).await)
        }
        "computers.sendInput" => {
            let env_id = &required_id!(id, &params, "environmentId", EnvironmentId);
            let pane_id = &required_id!(id, &params, "paneId", PaneId);
            let Some(text) = params.get("text").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: text", None);
            };
            shell_response(
                id,
                computers
                    .send_pane_input(env_id, pane_id, text)
                    .map(|bytes| json!({ "bytes": bytes })),
            )
        }
        "computers.sendKey" => {
            let env_id = &required_id!(id, &params, "environmentId", EnvironmentId);
            let pane_id = &required_id!(id, &params, "paneId", PaneId);
            let Some(code) = params.get("code").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: code", None);
            };
            let text = params.get("text").and_then(Value::as_str);
            let Ok(mods) = params
                .get("mods")
                .and_then(Value::as_u64)
                .map(u16::try_from)
                .transpose()
            else {
                return RpcResponse::err(id, -32602, "param out of range: mods", None);
            };
            shell_response(
                id,
                computers
                    .send_pane_key(env_id, pane_id, code, text, mods)
                    .map(|bytes| json!({ "bytes": bytes })),
            )
        }
        "computers.pasteImage" => {
            let env_id = &required_id!(id, &params, "environmentId", EnvironmentId);
            let pane_id = &required_id!(id, &params, "paneId", PaneId);
            let mime_type = params
                .get("mimeType")
                .and_then(Value::as_str)
                .unwrap_or("image/png");
            let Some(data_b64) = params.get("dataBase64").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: dataBase64", None);
            };
            let bracketed = params
                .get("bracketed")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            shell_response(
                id,
                computers
                    .paste_pane_image(env_id, pane_id, mime_type, data_b64, bracketed)
                    .await
                    .map(|result| json!({ "result": result })),
            )
        }
        "computers.paneGridText" => {
            let env_id = &required_id!(id, &params, "environmentId", EnvironmentId);
            let pane_id = &required_id!(id, &params, "paneId", PaneId);
            shell_response(id, computers.pane_grid_text(env_id, pane_id))
        }
        "computers.paneMetrics" => {
            let env_id = &required_id!(id, &params, "environmentId", EnvironmentId);
            let pane_id = &required_id!(id, &params, "paneId", PaneId);
            shell_response(id, computers.pane_metrics(env_id, pane_id))
        }
        "computers.createTerminal" => {
            let env_id = &required_id!(id, &params, "environmentId", EnvironmentId);
            let core_id = optional_id!(id, &params, "coreId");
            let space_id = optional_id!(id, &params, "spaceId");
            let space_name = params
                .get("spaceName")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let folder = params
                .get("folder")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let worktree = params
                .get("worktree")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let command = params
                .get("command")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let name = params
                .get("name")
                .and_then(Value::as_str)
                .map(str::to_owned);
            match computers
                .create_terminal_on_computer(
                    env_id,
                    core_id,
                    sigo_shell_client::computers::NewTerminal {
                        space_id,
                        space_name,
                        folder,
                        worktree,
                        command,
                        name,
                    },
                )
                .await
            {
                Ok(result) => RpcResponse::ok(id, result),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.renameSpace" => {
            let env_id = &required_id!(id, &params, "environmentId", EnvironmentId);
            let space_id = &required_id!(id, &params, "spaceId", SpaceId);
            let Some(name) = params.get("name").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: name", None);
            };
            let core_id = optional_id!(id, &params, "coreId");
            match computers
                .rename_space_on_computer(env_id, core_id, space_id, name)
                .await
            {
                Ok(result) => RpcResponse::ok(id, result),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.requestRemove" => {
            let env_id = &required_id!(id, &params, "environmentId", EnvironmentId);
            shell_response(id, computers.request_remove_computer(env_id))
        }
        "computers.cancelRemove" => RpcResponse::ok(id, json!(computers.cancel_remove_computer())),
        "computers.confirmRemove" => {
            let env_id = optional_id!(id, &params, "environmentId");
            shell_response(id, computers.confirm_remove_computer(env_id.as_ref()).await)
        }
        "computers.historyBack" => shell_response(id, computers.history_back()),
        "computers.historyForward" => shell_response(id, computers.history_forward()),
        _ => RpcResponse::unknown(id, method),
    }
}
