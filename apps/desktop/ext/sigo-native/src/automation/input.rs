//! Native window input and accessibility probes.

use super::RpcResponse;
use crate::appkit::ui_automation::TestSelector;
use serde::Deserialize;
use serde_json::{Value, json};
use sigo_types::id::PaneId;

pub(super) async fn dispatch(id: Value, method: &str, params: Value) -> RpcResponse {
    match method {
        "test.window.elementText" => {
            let test_id = required_id!(id, &params, "testId", TestSelector);
            let text = crate::appkit::view_probe::element_text(test_id).await;
            RpcResponse::ok(id, json!({ "text": text }))
        }
        "test.applicationMenu.item" => {
            let path: Vec<String> = params
                .get("path")
                .and_then(|path| serde_json::from_value(path.clone()).ok())
                .unwrap_or_default();
            let choose = params.get("choose").and_then(Value::as_bool) == Some(true);
            let enabled =
                crate::appkit::pane::automation::application_menu_item(path, choose).await;
            RpcResponse::ok(id, json!({ "enabled": enabled }))
        }
        "test.window.clickTerminal" => {
            let pane_id = &required_id!(id, &params, "paneId", PaneId);
            let coordinate = |name| {
                let value = params.get(name).and_then(Value::as_u64)?;
                u16::try_from(value).ok()
            };
            let clicked = crate::appkit::pane::automation::click_terminal(
                pane_id.clone(),
                coordinate("col").zip(coordinate("row")),
                crate::appkit::pane::automation::modifiers(&params),
            )
            .await;
            RpcResponse::ok(id, json!({ "clicked": clicked }))
        }
        "test.window.clickElement" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct ClickParams {
                test_id: TestSelector,
                #[serde(default)]
                button: crate::appkit::ui_automation::MouseButton,
                /// `[x, y]` from the top left corner of the view; its center without it.
                #[serde(default)]
                at: Option<(f64, f64)>,
            }
            let modifiers = crate::appkit::pane::automation::modifiers(&params);
            let params: ClickParams = match serde_json::from_value(params) {
                Ok(params) => params,
                Err(err) => {
                    return RpcResponse::err(id, -32602, format!("invalid click: {err}"), None);
                }
            };
            let clicked = crate::appkit::ui_automation::click(
                params.test_id,
                params.button,
                params.at,
                modifiers,
            )
            .await;
            RpcResponse::ok(id, json!({ "clicked": clicked }))
        }
        "test.window.pressKey" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct KeyParams {
                test_id: TestSelector,
                text: String,
                key_code: u16,
            }
            let modifiers = crate::appkit::pane::automation::modifiers(&params);
            let params: KeyParams = match serde_json::from_value(params) {
                Ok(params) => params,
                Err(err) => {
                    return RpcResponse::err(id, -32602, format!("invalid key: {err}"), None);
                }
            };
            let pressed = crate::appkit::ui_automation::press_key(
                params.test_id,
                params.text,
                params.key_code,
                modifiers,
            )
            .await;
            RpcResponse::ok(id, json!({ "pressed": pressed }))
        }
        "test.window.modifiers" => {
            let test_id = required_id!(id, &params, "testId", TestSelector);
            let modifiers = crate::appkit::pane::automation::modifiers(&params);
            let sent = crate::appkit::ui_automation::change_modifiers(test_id, modifiers).await;
            RpcResponse::ok(id, json!({ "sent": sent }))
        }
        "test.window.clickWebPage" => {
            let coordinate = |name| params.get(name).and_then(Value::as_f64);
            let Some((x, y)) = coordinate("x").zip(coordinate("y")) else {
                return RpcResponse::err(id, -32602, "expected page coordinates", None);
            };
            let clicked = crate::appkit::webview::click_page(x, y).await;
            RpcResponse::ok(id, json!({ "clicked": clicked }))
        }
        "test.window.composeInWebPage" => {
            let text = params.get("text").and_then(Value::as_str);
            let composing = params.get("composing").and_then(Value::as_bool);
            let Some((text, composing)) = text.zip(composing) else {
                return RpcResponse::err(id, -32602, "expected text and composing", None);
            };
            let given = crate::appkit::webview::input_method_text(text.to_owned(), composing).await;
            RpcResponse::ok(id, json!({ "given": given }))
        }
        "test.ui.visibleIds" => RpcResponse::ok(
            id,
            json!({ "ids": crate::appkit::ui_automation::visible_ids().await }),
        ),
        "test.ui.insertText" => {
            let test_id = required_id!(id, &params, "testId", TestSelector);
            let Some(text) = params.get("text").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "expected testId and text", None);
            };
            let inserted =
                crate::appkit::ui_automation::insert_text(test_id, text.to_owned()).await;
            RpcResponse::ok(id, json!({ "inserted": inserted }))
        }
        "test.ui.openMenu" => RpcResponse::ok(
            id,
            json!({ "items": crate::appkit::ui_automation::open_menu().await }),
        ),
        "test.ui.chooseMenuItem" => {
            // `path` names the submenus on the way to the item, then the item; `title` alone is a path of one.
            let path = params
                .get("path")
                .cloned()
                .or_else(|| params.get("title").map(|title| json!([title])))
                .and_then(|path| serde_json::from_value::<Vec<String>>(path).ok());
            let Some(path) = path.filter(|path| !path.is_empty()) else {
                return RpcResponse::err(id, -32602, "expected title or path", None);
            };
            let chosen = crate::appkit::ui_automation::choose_menu_item(path).await;
            RpcResponse::ok(id, json!({ "chosen": chosen }))
        }
        "test.window.elementLabel" => {
            let test_id = required_id!(id, &params, "testId", TestSelector);
            let label = crate::appkit::ui_automation::label(test_id.clone()).await;
            let selected = crate::appkit::ui_automation::selected(test_id).await;
            RpcResponse::ok(id, json!({ "label": label, "selected": selected }))
        }
        "test.window.paste" => {
            let text = |key: &str| params.get(key).and_then(Value::as_str);
            let content = match (text("text"), text("pngPath"), text("filePath")) {
                (Some(text), None, None) => {
                    crate::appkit::pane::automation::PasteContent::Text(text.to_owned())
                }
                (None, Some(path), None) => match std::fs::read(path) {
                    Ok(bytes) => crate::appkit::pane::automation::PasteContent::Png(bytes),
                    Err(err) => return RpcResponse::err(id, -32000, err.to_string(), None),
                },
                (None, None, Some(path)) => {
                    crate::appkit::pane::automation::PasteContent::File(path.to_owned())
                }
                _ => {
                    return RpcResponse::err(
                        id,
                        -32602,
                        "expected one of text, pngPath, or filePath",
                        None,
                    );
                }
            };
            let test_id = required_id!(id, &params, "testId", TestSelector);
            let pasted = crate::appkit::pane::automation::paste(test_id, content).await;
            RpcResponse::ok(id, json!({ "pasted": pasted }))
        }
        "test.window.keyDown" => {
            let window_pane = required_id!(id, &params, "windowPaneId", PaneId);
            let text = params
                .get("text")
                .and_then(Value::as_str)
                .filter(|text| text.len() == 1 && text.is_ascii());
            let key_code = params
                .get("keyCode")
                .and_then(Value::as_u64)
                .and_then(|code| u16::try_from(code).ok());
            let expected_pane = params.get("expectedPaneId").and_then(Value::as_str);
            let (Some(text), Some(key_code), Some(expected_pane)) = (text, key_code, expected_pane)
            else {
                return RpcResponse::err(
                    id,
                    -32602,
                    "expected window pane, ASCII key, key code, and expected pane",
                    None,
                );
            };
            let focused = crate::appkit::pane::automation::send_window_key(
                window_pane,
                text.to_owned(),
                key_code,
                expected_pane.to_owned(),
                crate::appkit::pane::automation::modifiers(&params),
                params.get("repeat").and_then(Value::as_bool) == Some(true),
                through_application(&params),
            )
            .await;
            RpcResponse::ok(id, json!({ "firstResponderPaneId": focused }))
        }
        _ => RpcResponse::unknown(id, method),
    }
}

/// Whether a test event goes through `NSApplication`, where event monitors see it as they see a
/// user's, instead of straight to the window.
#[cfg(target_os = "macos")]
fn through_application(params: &Value) -> bool {
    params.get("throughApplication").and_then(Value::as_bool) == Some(true)
}
