//! Automation commands for the Scratch sheet.

use super::{
    RpcResponse, ScratchController, SpaceId, Value, invalid_id, json, parse_id, rpc_shell_error,
};

pub(super) async fn dispatch(
    id: Value,
    method: &str,
    params: &Value,
    scratch: &ScratchController,
) -> RpcResponse {
    match method {
        "scratch.snapshot" => RpcResponse::ok(id, json!(scratch.snapshot())),
        // Deterministic automation semantics: toggle/open wait until the request settles
        // (ready/hidden/error/core_lost/needs_space); *Now variants return immediately.
        "scratch.toggle" => match scratch.toggle_and_wait().await {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "scratch.toggleNow" => match scratch.toggle() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "scratch.open" => match scratch.open_and_wait().await {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "scratch.openNow" => match scratch.open() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "scratch.close" => RpcResponse::ok(id, json!(scratch.close())),
        "scratch.toggleZoom" => RpcResponse::ok(id, json!(scratch.toggle_zoom())),
        "scratch.setZoomed" => {
            let Some(zoomed) = params.get("zoomed").and_then(Value::as_bool) else {
                return RpcResponse::err(id, -32602, "missing boolean param: zoomed", None);
            };
            RpcResponse::ok(id, json!(scratch.set_zoomed(zoomed)))
        }
        "scratch.retry" => match scratch.retry() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "scratch.openForSpace" => {
            let Ok(Some(space_id)) = parse_id::<SpaceId>(params, "spaceId") else {
                return invalid_id(id, "spaceId");
            };
            match scratch.open_for_space(&space_id) {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "scratch.cancelSpacePicker" => RpcResponse::ok(id, json!(scratch.cancel_space_picker())),
        "scratch.dismissError" => RpcResponse::ok(id, json!(scratch.dismiss_error())),
        "scratch.openAsPane" => match scratch.open_as_pane().await {
            Ok(outcome) => RpcResponse::ok(id, json!(outcome)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "scratch.setStageGeometry" => {
            let Some(width) = params.get("width").and_then(Value::as_f64) else {
                return RpcResponse::err(id, -32602, "missing number param: width", None);
            };
            let Some(height) = params.get("height").and_then(Value::as_f64) else {
                return RpcResponse::err(id, -32602, "missing number param: height", None);
            };
            RpcResponse::ok(id, json!(scratch.set_stage_geometry(width, height)))
        }
        "scratch.setSheetHeight" => {
            let Some(height) = params.get("height").and_then(Value::as_f64) else {
                return RpcResponse::err(id, -32602, "missing number param: height", None);
            };
            RpcResponse::ok(id, json!(scratch.set_sheet_height(height)))
        }
        "scratch.setSheetSize" => {
            let Some(width) = params.get("width").and_then(Value::as_f64) else {
                return RpcResponse::err(id, -32602, "missing number param: width", None);
            };
            let Some(height) = params.get("height").and_then(Value::as_f64) else {
                return RpcResponse::err(id, -32602, "missing number param: height", None);
            };
            RpcResponse::ok(id, json!(scratch.set_sheet_size(width, height)))
        }
        "scratch.setFocus" => {
            let Some(target) = params.get("target").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: target", None);
            };
            match scratch.set_focus(target) {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "scratch.setSearchOpen" => {
            let Some(open) = params.get("open").and_then(Value::as_bool) else {
                return RpcResponse::err(id, -32602, "missing boolean param: open", None);
            };
            match scratch.set_search_open(open) {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "scratch.sendInput" => {
            let Some(text) = params.get("text").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: text", None);
            };
            match scratch.send_input(text) {
                Ok(()) => RpcResponse::ok(id, json!({ "ok": true })),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "scratch.paste" => match scratch.paste_active() {
            Ok(outcome) => RpcResponse::ok(id, json!(outcome)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "scratch.setHoldPaste" => {
            let hold = params.get("hold").and_then(Value::as_bool).unwrap_or(false);
            scratch.set_hold_paste(hold);
            RpcResponse::ok(
                id,
                json!({ "hold": hold, "pending": scratch.has_pending_held_paste() }),
            )
        }
        "scratch.finishHeldPaste" => {
            let Some(text) = params.get("text").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: text", None);
            };
            match scratch.finish_held_paste(text.to_owned()) {
                Ok(outcome) => RpcResponse::ok(id, json!(outcome)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        _ => RpcResponse::err(id, -32601, format!("unknown method: {method}"), None),
    }
}
