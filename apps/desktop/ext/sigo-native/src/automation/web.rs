//! Web surface and Live Preview actions.

use super::{AutomationDeps, RpcResponse, rpc_shell_error, shell_response};
use crate::state::{ShellError, ShellStore};
use crate::web_surface::WebSurfaceController;
use serde_json::{Value, json};
use sigo_account_client::{BridgeDensityPreference, BridgeThemePreference};
use sigo_types::id::TabId;
use sigo_types::page_address::{Page, build_page_address};

pub(super) async fn dispatch(
    id: Value,
    method: &str,
    params: Value,
    deps: &AutomationDeps,
) -> RpcResponse {
    let store = &deps.store;
    let web_surface = &deps.web_surface;
    match method {
        "webview.eval" => handle_webview_eval(id, params, store, web_surface).await,
        "webview.state" => RpcResponse::ok(id, json!(web_surface.snapshot())),
        "livePreview.snapshot" => RpcResponse::ok(id, json!(web_surface.live_preview_snapshot())),
        "webview.processId" => {
            #[cfg(target_os = "macos")]
            let pid = crate::appkit::webview::content_process_id().await;
            #[cfg(not(target_os = "macos"))]
            let pid = None::<i32>;
            RpcResponse::ok(id, json!({ "pid": pid }))
        }
        "webview.pageZoom" => {
            #[cfg(target_os = "macos")]
            let zoom = crate::appkit::webview::native_page_zoom().await;
            #[cfg(not(target_os = "macos"))]
            let zoom = None::<f64>;
            RpcResponse::ok(id, json!({ "pageZoom": zoom }))
        }
        "webview.carrierState" => RpcResponse::ok(id, json!(web_surface.carrier_snapshot())),
        "webview.openTab" => {
            let tab_id = optional_id!(id, &params, "tabId");
            let route = params
                .get("route")
                .and_then(Value::as_str)
                .unwrap_or("/")
                .to_owned();
            let title = params
                .get("title")
                .and_then(Value::as_str)
                .map(str::to_owned);
            RpcResponse::ok(id, json!(web_surface.open_tab(tab_id, &route, title)))
        }
        "webview.selectTab" => {
            let tab_id = &required_id!(id, &params, "tabId", TabId);
            RpcResponse::ok(id, json!(web_surface.select_tab(tab_id)))
        }
        "webview.closeTab" => {
            let tab_id = &required_id!(id, &params, "tabId", TabId);
            RpcResponse::ok(id, json!(web_surface.close_tab(tab_id)))
        }
        "webview.hide" => RpcResponse::ok(id, json!(web_surface.hide())),
        "webview.openExplainerPeek" => {
            let route = params.get("route").and_then(Value::as_str).map_or_else(
                || build_page_address(&Page::Explainers.into(), None),
                str::to_owned,
            );
            let title = params
                .get("title")
                .and_then(Value::as_str)
                .map(str::to_owned);
            RpcResponse::ok(id, json!(web_surface.open_explainer_peek(&route, title)))
        }
        "webview.pinExplainerPeek" => RpcResponse::ok(id, json!(web_surface.pin_explainer_peek())),
        "webview.closeExplainerPeek" => {
            RpcResponse::ok(id, json!(web_surface.close_explainer_peek()))
        }
        "webview.focus" => {
            let target = params
                .get("target")
                .and_then(Value::as_str)
                .unwrap_or("webview");
            if target == "pane" {
                let pane_id = optional_id!(id, &params, "paneId");
                let (focused, snapshot) = web_surface.focus_pane(pane_id).await;
                RpcResponse::ok(id, json!({ "focused": focused, "snapshot": snapshot }))
            } else {
                let restore_caret = params
                    .get("restoreCaret")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                let (focused, snapshot) = web_surface.focus_web(restore_caret).await;
                RpcResponse::ok(id, json!({ "focused": focused, "snapshot": snapshot }))
            }
        }
        "webview.setAppearance" => {
            let theme = params
                .get("theme")
                .and_then(Value::as_str)
                .map(BridgeThemePreference::parse);
            let density = params
                .get("density")
                .and_then(Value::as_str)
                .map(BridgeDensityPreference::parse);
            let reduced_motion = params.get("reducedMotion").and_then(Value::as_bool);
            let snap = web_surface
                .set_appearance(theme, density, reduced_motion)
                .await;
            RpcResponse::ok(id, json!(snap))
        }
        "webview.dispatchBridgeFrame" => {
            let Some(frame_b64) = params.get("frameBase64").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: frameBase64", None);
            };
            match web_surface.dispatch_incoming_bridge_b64(frame_b64).await {
                Ok(reply_b64) => RpcResponse::ok(
                    id,
                    json!({
                        "replyBase64": reply_b64,
                        "snapshot": web_surface.snapshot(),
                    }),
                ),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        _ => RpcResponse::unknown(id, method),
    }
}

async fn handle_webview_eval(
    id: Value,
    params: Value,
    store: &ShellStore,
    web_surface: &WebSurfaceController,
) -> RpcResponse {
    let Some(script) = params.get("script").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: script", None);
    };
    if script.trim().is_empty() {
        return RpcResponse::err(id, -32602, "script must not be empty", None);
    }
    match store.with_hooks(|hooks| hooks.web_surface_mounted) {
        Ok(true) => shell_response(
            id,
            web_surface
                .eval_js(script.to_owned())
                .await
                .map(|value| json!({ "value": value })),
        ),
        Ok(false) => rpc_shell_error(id, &ShellError::WebViewNotMounted),
        Err(err) => rpc_shell_error(id, &err),
    }
}
