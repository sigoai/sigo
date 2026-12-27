//! Automation commands for the Scratch sheet.

use crate::bindings::scratch::snapshot::{ScratchPhase, ScratchPlacement, ScratchSnapshot};
use crate::state::ShellError;
use sigo_scratch_client::Action;
use sigo_types::id::SpaceId;

use super::{
    RpcResponse, ScratchController, Value, invalid_id, json, parse_id, rpc_shell_error,
    shell_response,
};

pub(super) async fn dispatch(
    id: Value,
    method: &str,
    params: &Value,
    scratch: &ScratchController,
) -> RpcResponse {
    match method {
        "scratch.snapshot" => RpcResponse::ok(id, automation_snapshot(&scratch.snapshot())),
        // Deterministic automation semantics: toggle/open wait until the request settles
        // (ready/hidden/error/core_lost/needs_space); *Now variants return immediately.
        "scratch.toggle" => respond(id, scratch.toggle_and_wait().await),
        "scratch.toggleNow" => respond(id, scratch.toggle().await),
        "scratch.open" => respond(id, scratch.open_and_wait(Action::Open).await),
        "scratch.openNow" => respond(id, scratch.act(Action::Open).await),
        "scratch.close" => respond(id, scratch.act(Action::Close).await),
        "scratch.toggleZoom" => respond(id, scratch.act(Action::ToggleZoom).await),
        "scratch.setZoomed" => {
            let Some(zoomed) = params.get("zoomed").and_then(Value::as_bool) else {
                return RpcResponse::err(id, -32602, "missing boolean param: zoomed", None);
            };
            respond(id, scratch.act(Action::SetZoomed(zoomed)).await)
        }
        "scratch.retry" => respond(id, scratch.act(Action::Retry).await),
        "scratch.openForSpace" => {
            let Ok(Some(space_id)) = parse_id::<SpaceId>(params, "spaceId") else {
                return invalid_id(id, "spaceId");
            };
            respond(id, scratch.act(Action::OpenForSpace(space_id)).await)
        }
        "scratch.cancelSpacePicker" => respond(id, scratch.act(Action::CancelSpacePicker).await),
        "scratch.dismissError" => respond(id, scratch.act(Action::DismissError).await),
        "scratch.openAsPane" => shell_response(id, scratch.open_as_pane().await),
        "scratch.setStageGeometry" => {
            let Some(width) = params.get("width").and_then(Value::as_f64) else {
                return RpcResponse::err(id, -32602, "missing number param: width", None);
            };
            let Some(height) = params.get("height").and_then(Value::as_f64) else {
                return RpcResponse::err(id, -32602, "missing number param: height", None);
            };
            respond(
                id,
                scratch.act(Action::SetStageGeometry(width, height)).await,
            )
        }
        "scratch.setSheetHeight" => {
            let Some(height) = params.get("height").and_then(Value::as_f64) else {
                return RpcResponse::err(id, -32602, "missing number param: height", None);
            };
            respond(id, scratch.act(Action::SetSheetHeight(height)).await)
        }
        "scratch.setSheetSize" => {
            let Some(width) = params.get("width").and_then(Value::as_f64) else {
                return RpcResponse::err(id, -32602, "missing number param: width", None);
            };
            let Some(height) = params.get("height").and_then(Value::as_f64) else {
                return RpcResponse::err(id, -32602, "missing number param: height", None);
            };
            respond(id, scratch.act(Action::SetSheetSize(width, height)).await)
        }
        "scratch.setFocus" => {
            let Some(target) = params.get("target").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: target", None);
            };
            respond(id, scratch.act(Action::SetFocus(target.to_owned())).await)
        }
        "scratch.setSearchOpen" => {
            let Some(open) = params.get("open").and_then(Value::as_bool) else {
                return RpcResponse::err(id, -32602, "missing boolean param: open", None);
            };
            respond(id, scratch.set_search_open(open).await)
        }
        "scratch.sendInput" => {
            let Some(text) = params.get("text").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: text", None);
            };
            match scratch
                .owner
                .input(text.to_owned())
                .await
                .map_err(ShellError::from)
            {
                Ok(()) => RpcResponse::ok(id, json!({ "ok": true })),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "scratch.paste" => shell_response(
            id,
            scratch.owner.paste(None).await.map_err(ShellError::from),
        ),
        "scratch.setHoldPaste" => {
            let hold = params.get("hold").and_then(Value::as_bool).unwrap_or(false);
            let pending = match scratch.owner.hold_paste(hold).await {
                Ok(pending) => pending,
                Err(error) => return rpc_shell_error(id, &error.into()),
            };
            RpcResponse::ok(id, json!({ "hold": hold, "pending": pending }))
        }
        "scratch.finishHeldPaste" => {
            let Some(text) = params.get("text").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: text", None);
            };
            shell_response(
                id,
                scratch
                    .owner
                    .finish_paste(text.to_owned())
                    .await
                    .map_err(ShellError::from),
            )
        }
        _ => RpcResponse::unknown(id, method),
    }
}

fn respond(id: Value, result: Result<ScratchSnapshot, ShellError>) -> RpcResponse {
    match result {
        Ok(snapshot) => RpcResponse::ok(id, automation_snapshot(&snapshot)),
        Err(error) => rpc_shell_error(id, &error),
    }
}

fn automation_snapshot(snapshot: &ScratchSnapshot) -> Value {
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct AutomationSnapshot<'a> {
        #[serde(flatten)]
        snapshot: &'a ScratchSnapshot,
        needs_space: bool,
        open_as_pane_busy: bool,
        observing: bool,
    }

    json!(AutomationSnapshot {
        snapshot,
        needs_space: snapshot.phase == ScratchPhase::NeedsSpace,
        open_as_pane_busy: snapshot.placement == ScratchPlacement::Placing,
        observing: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn automation_keeps_flat_scratch_fields_and_empty_ids() {
        let snapshot = ScratchSnapshot {
            phase: ScratchPhase::NeedsSpace,
            placement: ScratchPlacement::Placing,
            ..ScratchSnapshot::default()
        };
        let json = automation_snapshot(&snapshot);
        assert_eq!(json["needsSpace"], true);
        assert_eq!(json["openAsPaneBusy"], true);
        assert_eq!(json["observing"], false);
        assert_eq!(json["canOpen"], false);
        assert_eq!(json["pasteMenuEnabled"], true);
        assert_eq!(json["terminalId"], "");
        assert!(json.get("revision").is_none());
    }
}
