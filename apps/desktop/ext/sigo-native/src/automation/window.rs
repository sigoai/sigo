//! Desktop window lifecycle and screenshot probes.

use super::{AutomationDeps, RpcResponse};
use serde_json::{Value, json};

#[cfg_attr(
    not(target_os = "macos"),
    expect(
        clippy::unused_async,
        reason = "awaits AppKit windows on macOS; other platforms answer at once"
    )
)]
pub(super) async fn dispatch(
    id: Value,
    method: &str,
    params: &Value,
    deps: &AutomationDeps,
) -> RpcResponse {
    let workbench = &deps.workbench;
    match method {
        #[cfg(target_os = "macos")]
        "window.settingsSnapshot" => RpcResponse::ok(
            id,
            json!(crate::appkit::window_placement::settings_snapshot().await),
        ),
        #[cfg(target_os = "macos")]
        "window.placement" => {
            let snap = crate::appkit::window_placement::placement_snapshot().await;
            RpcResponse::ok(id, json!(snap))
        }
        "window.lifecycle" => RpcResponse::ok(id, json!(workbench.window_demand().snapshot())),
        #[cfg(target_os = "macos")]
        "window.close" => {
            let _ = workbench.window_demand().set_open(false);
            let snap = crate::appkit::window_placement::close_main_window().await;
            RpcResponse::ok(id, json!(snap))
        }
        #[cfg(target_os = "macos")]
        "window.activate" => {
            let _ = workbench.window_demand().set_open(true);
            let snap = crate::appkit::window_placement::activate_and_center_main_window().await;
            RpcResponse::ok(id, json!(snap))
        }
        #[cfg(target_os = "macos")]
        "window.minimize" => {
            let snap = crate::appkit::window_placement::minimize_main_window().await;
            RpcResponse::ok(id, json!(snap))
        }
        #[cfg(target_os = "macos")]
        "window.restore" => {
            let snap = crate::appkit::window_placement::restore_main_window().await;
            RpcResponse::ok(id, json!(snap))
        }
        "window.setForeground" => {
            let Some(foreground) = params.get("foreground").and_then(Value::as_bool) else {
                return RpcResponse::err(id, -32602, "missing boolean param: foreground", None);
            };
            workbench.window_foreground().script(foreground);
            RpcResponse::ok(id, json!({ "foreground": foreground }))
        }
        #[cfg(target_os = "macos")]
        "window.setSize" => {
            let width = params
                .get("width")
                .and_then(Value::as_f64)
                .unwrap_or(crate::appkit::screenshot::DEFAULT_CAPTURE_WIDTH);
            let height = params
                .get("height")
                .and_then(Value::as_f64)
                .unwrap_or(crate::appkit::screenshot::DEFAULT_CAPTURE_HEIGHT);
            let scale = params.get("scale").and_then(Value::as_f64);
            match crate::appkit::screenshot::set_main_window_size(width, height, scale).await {
                Ok(snap) => RpcResponse::ok(id, json!(snap)),
                Err(err) => RpcResponse::err(id, -32602, err.to_string(), None),
            }
        }
        #[cfg(target_os = "macos")]
        "window.screenshot" => {
            let path = params
                .get("path")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let scale = params.get("scale").and_then(Value::as_f64);
            let region = match params.get("region") {
                None | Some(Value::Null) => None,
                Some(raw) => {
                    match serde_json::from_value::<crate::appkit::screenshot::CaptureRegion>(
                        raw.clone(),
                    ) {
                        Ok(r) => Some(r),
                        Err(err) => {
                            return RpcResponse::err(
                                id,
                                -32602,
                                format!("invalid region param: {err}"),
                                None,
                            );
                        }
                    }
                }
            };
            match crate::appkit::screenshot::capture_main_window_png(region, scale).await {
                Ok(shot) => {
                    let byte_len = shot.png_bytes.len();
                    if let Some(out_path) = path {
                        let target = std::path::Path::new(&out_path);
                        if let Some(parent) = target.parent()
                            && !parent.as_os_str().is_empty()
                            && let Err(err) = std::fs::create_dir_all(parent)
                        {
                            return RpcResponse::err(
                                id,
                                -32005,
                                format!("failed to create screenshot directory: {err}"),
                                None,
                            );
                        }
                        if let Err(err) = std::fs::write(target, &shot.png_bytes) {
                            return RpcResponse::err(
                                id,
                                -32005,
                                format!("failed to write screenshot PNG: {err}"),
                                None,
                            );
                        }
                        RpcResponse::ok(
                            id,
                            json!({
                                "path": out_path,
                                "bytes": byte_len,
                                "pixelWidth": shot.pixel_width,
                                "pixelHeight": shot.pixel_height,
                                "scale": shot.scale,
                                "method": shot.method,
                                "region": region,
                            }),
                        )
                    } else {
                        use base64::Engine as _;
                        let encoded =
                            base64::engine::general_purpose::STANDARD.encode(&shot.png_bytes);
                        RpcResponse::ok(
                            id,
                            json!({
                                "pngBase64": encoded,
                                "bytes": byte_len,
                                "pixelWidth": shot.pixel_width,
                                "pixelHeight": shot.pixel_height,
                                "scale": shot.scale,
                                "method": shot.method,
                                "region": region,
                            }),
                        )
                    }
                }
                Err(err) => RpcResponse::err(id, -32005, err.to_string(), None),
            }
        }
        #[cfg(not(target_os = "macos"))]
        "window.settingsSnapshot"
        | "window.placement"
        | "window.close"
        | "window.activate"
        | "window.minimize"
        | "window.restore"
        | "window.setSize"
        | "window.screenshot" => RpcResponse::err(
            id,
            -32005,
            format!("{method} is only available on macOS"),
            None,
        ),
        _ => RpcResponse::unknown(id, method),
    }
}
