//! Inbox actions and Handoff reports.

use super::{AutomationDeps, RpcResponse, rpc_shell_error};
use serde_json::{Value, json};
use sigo_shell_client::{InboxTarget, TerminalTarget};
use sigo_terminal_client::HandoffTarget;
use sigo_types::id::{CoreId, TerminalId};

pub(super) async fn dispatch(
    id: Value,
    method: &str,
    params: &Value,
    deps: &AutomationDeps,
) -> RpcResponse {
    let inbox = &deps.inbox;
    let handoff = &deps.handoff;
    let layout = &deps.layout;
    match method {
        "inbox.sidebar" => RpcResponse::ok(id, json!(inbox.sidebar())),
        "inbox.waiting" => RpcResponse::ok(id, json!(inbox.waiting())),
        "inbox.openEntry" => {
            let Ok(target) = serde_json::from_value::<InboxTarget>(
                params.get("target").cloned().unwrap_or_default(),
            ) else {
                return RpcResponse::err(id, -32602, "expected an Inbox target", None);
            };
            match inbox.open_target_async(&target).await {
                Ok(result) => RpcResponse::ok(
                    id,
                    json!({
                        "result": result,
                        "layout": layout.snapshot(),
                    }),
                ),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "inbox.markTerminal" => {
            let Ok(target) = serde_json::from_value::<TerminalTarget>(
                params.get("target").cloned().unwrap_or_default(),
            ) else {
                return RpcResponse::err(id, -32602, "expected a terminal target", None);
            };
            let Some(action) = params.get("action").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: action", None);
            };
            match inbox.mark_terminal_async(&target, action).await {
                Ok(()) => RpcResponse::ok(id, Value::Null),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "handoff.state" => RpcResponse::ok(id, json!(handoff.snapshot())),
        "handoff.reportFocus" => {
            let at_ms = params.get("atMs").and_then(Value::as_u64);
            let terminal: Option<TerminalId> = optional_id!(id, params, "terminalId");
            let target = match (optional_id!(id, params, "coreId"), terminal) {
                (Some(core_id), Some(terminal_id)) => Some(HandoffTarget {
                    core_id,
                    title: params
                        .get("title")
                        .and_then(Value::as_str)
                        .unwrap_or(terminal_id.as_str())
                        .to_owned(),
                    terminal_id,
                }),
                _ => None,
            };
            let state = handoff.report_focus_async(target, at_ms).await;
            RpcResponse::ok(id, json!(state))
        }
        "handoff.lockScreen" => {
            let at_ms = params.get("atMs").and_then(Value::as_u64);
            let state = handoff.lock_screen_async(at_ms).await;
            RpcResponse::ok(id, json!(state))
        }
        "handoff.unlockScreen" => {
            let at_ms = params.get("atMs").and_then(Value::as_u64);
            let state = handoff.unlock_screen_async(at_ms).await;
            RpcResponse::ok(id, json!(state))
        }
        "handoff.reportRemoteOpened" => {
            let core = required_id!(id, params, "coreId", CoreId);
            let terminal = required_id!(id, params, "terminalId", TerminalId);
            let state = handoff.report_remote_opened(&core, &terminal).await;
            RpcResponse::ok(id, json!(state))
        }
        _ => RpcResponse::unknown(id, method),
    }
}
