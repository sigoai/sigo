//! Workbench, layout and pane inspection methods.

use super::{AutomationDeps, RpcResponse, invalid_id, parse_id, rpc_shell_error, shell_response};
use crate::layout::{LayoutController, LayoutShellIntent};
use crate::state::ShellIntent;
use crate::web_surface::WebSurfaceController;
use crate::workbench::WorkbenchManager;
use serde_json::{Value, json};
use sigo_types::id::PaneId;

pub(super) async fn dispatch(
    id: Value,
    method: &str,
    params: Value,
    deps: &AutomationDeps,
) -> RpcResponse {
    let store = &deps.store;
    let workbench = &deps.workbench;
    let layout = &deps.layout;
    let web_surface = &deps.web_surface;
    match method {
        "workbench.snapshot" => {
            if workbench.local_environment().is_some() {
                let _ = workbench.sync_store_snapshot();
            }
            shell_response(id, store.snapshot())
        }
        "workbench.dispatchIntent" => handle_dispatch_intent(id, params, workbench).await,
        "workbench.leaveTerminalView" => match workbench.leave_terminal_view() {
            Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
            Err(err) => rpc_shell_error(id, &err),
        },
        "pane.takeControl" => {
            let pane_id = &required_id!(id, &params, "paneId", PaneId);
            match workbench.take_control_pane(pane_id) {
                Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "layout.snapshot" => RpcResponse::ok(id, json!(layout.snapshot())),
        "layout.dispatchIntent" => {
            handle_layout_dispatch_intent(id, params, layout, web_surface).await
        }
        "layout.clipboard" => RpcResponse::ok(id, json!({ "text": layout.clipboard_text() })),
        "pane.gridText" => handle_pane_grid_text(id, &params, workbench),
        "pane.metrics" => handle_pane_metrics(id, &params, workbench),
        "pane.ime" => handle_pane_ime(id, &params),
        "glyphCache.stats" => handle_glyph_cache_stats(id),
        _ => RpcResponse::unknown(id, method),
    }
}

async fn handle_dispatch_intent(
    id: Value,
    params: Value,
    workbench: &WorkbenchManager,
) -> RpcResponse {
    let intent_value = params.get("intent").cloned().unwrap_or(params);
    let intent: ShellIntent = match serde_json::from_value(intent_value) {
        Ok(intent) => intent,
        Err(err) => {
            return RpcResponse::err(
                id,
                -32602,
                format!("invalid intent: {err}. Refresh the workbench and choose the item again."),
                None,
            );
        }
    };
    match workbench.dispatch_intent_async(intent).await {
        Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
        Err(err) => rpc_shell_error(id, &err),
    }
}

async fn handle_layout_dispatch_intent(
    id: Value,
    params: Value,
    layout: &LayoutController,
    web_surface: &WebSurfaceController,
) -> RpcResponse {
    let intent_value = params.get("intent").cloned().unwrap_or(params);
    let intent: LayoutShellIntent = match serde_json::from_value(intent_value) {
        Ok(intent) => intent,
        Err(err) => {
            return RpcResponse::err(
                id,
                -32602,
                format!(
                    "invalid layout intent: {err}. Refresh the layout and choose the item again."
                ),
                None,
            );
        }
    };
    match crate::dispatch_desktop_layout_intent(layout, web_surface, intent).await {
        Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
        Err(err) => rpc_shell_error(id, &err),
    }
}

fn handle_pane_grid_text(id: Value, params: &Value, workbench: &WorkbenchManager) -> RpcResponse {
    let Ok(Some(pane)) = parse_id(params, "paneId") else {
        return invalid_id(id, "paneId");
    };
    shell_response(id, workbench.pane_grid_text(&pane))
}

fn handle_pane_metrics(id: Value, params: &Value, workbench: &WorkbenchManager) -> RpcResponse {
    let Ok(Some(pane)) = parse_id(params, "paneId") else {
        return invalid_id(id, "paneId");
    };
    shell_response(id, workbench.pane_metrics(&pane))
}

#[cfg(target_os = "macos")]
fn handle_pane_ime(id: Value, params: &Value) -> RpcResponse {
    let Ok(Some(pane)) = parse_id::<PaneId>(params, "paneId") else {
        return invalid_id(id, "paneId");
    };
    let command: crate::appkit::pane::ime::automation_bridge::ImeAutomationCommand =
        match serde_json::from_value(params.clone()) {
            Ok(cmd) => cmd,
            Err(err) => {
                return RpcResponse::err(id, -32602, format!("invalid IME command: {err}"), None);
            }
        };
    match crate::appkit::pane::ime::automation_bridge::dispatch(pane.clone(), command) {
        Some(snapshot) => RpcResponse::ok(id, json!(snapshot)),
        None => rpc_shell_error(
            id,
            &crate::state::ShellError::PaneNotFound(pane.into_inner()),
        ),
    }
}

#[cfg(not(target_os = "macos"))]
fn handle_pane_ime(id: Value, _params: &Value) -> RpcResponse {
    RpcResponse::err(id, -32005, "pane.ime is only available on macOS", None)
}

#[cfg(target_os = "macos")]
fn handle_glyph_cache_stats(id: Value) -> RpcResponse {
    let stats = crate::appkit::glyph_cache::AsyncGlyphCache::global_stats();
    RpcResponse::ok(
        id,
        json!({
            "hits": stats.hits,
            "misses": stats.misses,
            "placeholderFramesMax": stats.placeholder_frames_max,
            "placeholderFramesTotal": stats.placeholder_frames_total,
            "glyphsResolved": stats.glyphs_resolved,
            "cachedEntries": stats.cached_entries,
            "prewarmDone": stats.prewarm_done,
            "prewarmMs": stats.prewarm_ms,
            "readyUsMax": stats.ready_us_max,
        }),
    )
}

#[cfg(not(target_os = "macos"))]
fn handle_glyph_cache_stats(id: Value) -> RpcResponse {
    RpcResponse::ok(
        id,
        json!({
            "hits": 0,
            "misses": 0,
            "placeholderFramesMax": 0,
            "placeholderFramesTotal": 0,
            "glyphsResolved": 0,
            "cachedEntries": 0,
            "prewarmDone": 0,
            "prewarmMs": null,
            "readyUsMax": 0,
        }),
    )
}
