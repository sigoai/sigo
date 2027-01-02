//! Shortcut, sidebar and Files automation.

use super::{AutomationDeps, RpcResponse};
use crate::shortcuts::{
    DiagnosticStateUpdate, PaletteStateUpdate, RuntimeSyncPayload, ShortcutError, ShortcutKeyEvent,
};
use serde_json::{Value, json};
use sigo_types::id::SpaceId;

pub(super) async fn dispatch(
    id: Value,
    method: &str,
    params: Value,
    deps: &AutomationDeps,
) -> RpcResponse {
    let workbench = &deps.workbench;
    let layout = &deps.layout;
    let shortcuts = &deps.shortcuts;
    match method {
        "shortcuts.snapshot" => RpcResponse::ok(id, json!(shortcuts.snapshot())),
        "shortcuts.savePreferences" => {
            let raw = match params.get("preferencesJson").and_then(Value::as_str) {
                Some(s) => s.to_owned(),
                None => match params.get("preferences") {
                    Some(v) => v.to_string(),
                    None => {
                        return RpcResponse::err(
                            id,
                            -32602,
                            "missing preferencesJson or preferences param",
                            None,
                        );
                    }
                },
            };
            let data = match serde_json::from_str(&raw) {
                Ok(data) => data,
                Err(err) => return RpcResponse::err(id, -32602, err.to_string(), None),
            };
            shortcut_response(id, shortcuts.save_preferences(data).await)
        }
        "shortcuts.resetAll" => shortcut_response(id, shortcuts.reset_all_preferences().await),
        "shortcuts.savePaletteMemory" => {
            let raw = params
                .get("memoryJson")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .or_else(|| params.get("memory").map(Value::to_string));
            let Some(raw) = raw else {
                return RpcResponse::err(id, -32602, "missing memoryJson param", None);
            };
            let data = match serde_json::from_str(&raw) {
                Ok(data) => data,
                Err(err) => return RpcResponse::err(id, -32602, err.to_string(), None),
            };
            shortcut_response(id, shortcuts.save_palette_memory(data).await)
        }
        "shortcuts.savePaletteFavorites" => {
            let raw = params
                .get("favoritesJson")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .or_else(|| params.get("favorites").map(Value::to_string));
            let Some(raw) = raw else {
                return RpcResponse::err(id, -32602, "missing favoritesJson param", None);
            };
            let data = match serde_json::from_str(&raw) {
                Ok(data) => data,
                Err(err) => return RpcResponse::err(id, -32602, err.to_string(), None),
            };
            shortcut_response(id, shortcuts.save_palette_favorites(data).await)
        }
        "shortcuts.syncRuntimeBindings" => {
            let payload: RuntimeSyncPayload = match serde_json::from_value(params) {
                Ok(p) => p,
                Err(err) => {
                    return RpcResponse::err(
                        id,
                        -32602,
                        format!("invalid runtime bindings payload: {err}"),
                        None,
                    );
                }
            };
            shortcut_response(id, shortcuts.sync_runtime_bindings(payload).await)
        }
        "shortcuts.syncPaletteState" => {
            let update: PaletteStateUpdate = match serde_json::from_value(params) {
                Ok(u) => u,
                Err(err) => {
                    return RpcResponse::err(
                        id,
                        -32602,
                        format!("invalid palette state update: {err}"),
                        None,
                    );
                }
            };
            shortcut_response(id, shortcuts.sync_palette_state(update).await)
        }
        "shortcuts.openPalette" => {
            let scope = params
                .get("scope")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let restore_pane_id = optional_id!(id, &params, "restorePaneId")
                .unwrap_or_else(|| layout.snapshot().focused_pane_id);
            let open = sigo_command_client::Command::OpenPalette {
                scope,
                query: String::new(),
                restore: restore_pane_id.into_inner(),
            };
            shortcut_response(id, shortcuts.apply(open).await)
        }
        "shortcuts.closePalette" => shortcut_response(id, shortcuts.close_palette().await),
        "shortcuts.setSettingsState" => {
            let open = params.get("open").and_then(Value::as_bool).unwrap_or(false);
            let section = params
                .get("section")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            shortcut_response(id, shortcuts.set_settings_state(open, section).await)
        }
        "shortcuts.syncDiagnosticState" => {
            let update: DiagnosticStateUpdate = match serde_json::from_value(params) {
                Ok(u) => u,
                Err(err) => {
                    return RpcResponse::err(
                        id,
                        -32602,
                        format!("invalid diagnostic state update: {err}"),
                        None,
                    );
                }
            };
            shortcut_response(id, shortcuts.sync_diagnostic_state(update).await)
        }
        "shortcuts.recordSpaceVisit" => {
            let space_id = &required_id!(id, &params, "spaceId", SpaceId);
            if let Err(err) = shortcuts.record_space_visit(space_id).await {
                return rpc_shortcut_error(id, &err);
            }
            RpcResponse::ok(id, json!({ "ok": true }))
        }
        "shortcuts.windowBlur" => shortcut_response(id, shortcuts.handle_window_blur().await),
        "shortcuts.closeNewTerminalDialog" => {
            shortcut_response(id, shortcuts.close_new_terminal_dialog().await)
        }
        "shortcuts.invokeMenuItem" => {
            let Some(item_id) = params.get("id").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: id", None);
            };
            let expected_generation = params.get("expectedGeneration").and_then(Value::as_u64);
            let expected_space_id = optional_id!(id, &params, "expectedSpaceId");
            let Ok(item) = item_id.parse() else {
                return RpcResponse::err(
                    id,
                    -32602,
                    "Reopen the menu and select the item again.",
                    None,
                );
            };
            shortcut_response(
                id,
                Box::pin(shortcuts.invoke_menu_item(
                    &item,
                    expected_generation,
                    expected_space_id.as_ref(),
                    layout,
                    workbench,
                ))
                .await,
            )
        }
        "sidebarChrome.snapshot" => RpcResponse::ok(
            id,
            json!(crate::SidebarChromeSnapshot::from(
                &deps.sidebar_chrome.chrome()
            )),
        ),
        "sidebarChrome.toggleSidebar" => {
            deps.sidebar_chrome.toggle_sidebar().await;
            RpcResponse::ok(
                id,
                json!(crate::SidebarChromeSnapshot::from(
                    &deps.sidebar_chrome.chrome()
                )),
            )
        }
        "files.snapshot" => RpcResponse::ok(
            id,
            json!({ "rail": deps.files.files_rail(), "peek": deps.files.file_peek() }),
        ),
        "shortcuts.dispatchKey" => dispatch_key(id, params, deps).await,

        _ => RpcResponse::unknown(id, method),
    }
}

async fn dispatch_key(id: Value, params: Value, deps: &AutomationDeps) -> RpcResponse {
    let shortcuts = &deps.shortcuts;
    let layout = &deps.layout;
    let workbench = &deps.workbench;
    let scratch = &deps.scratch;
    let event: ShortcutKeyEvent = match serde_json::from_value(params) {
        Ok(e) => e,
        Err(err) => {
            return RpcResponse::err(
                id,
                -32602,
                format!("invalid shortcut key event: {err}"),
                None,
            );
        }
    };
    let is_cmd_enter = event.phase == "keyDown"
        && event.modifiers == sigo_terminal_client::KeyMods::SUPER
        && (event.key.eq_ignore_ascii_case("enter")
            || event.code == "Enter"
            || event.code == "NumpadEnter");
    let scratch_snap = scratch.snapshot();
    if is_cmd_enter
        && scratch_snap.open
        && scratch_snap.phase == crate::bindings::scratch::snapshot::ScratchPhase::Ready
        && matches!(
            scratch_snap.focus_target.as_str(),
            "scratch-input" | "scratch-header" | "scratch-search"
        )
    {
        let _ = scratch.open_as_pane().await;
        return RpcResponse::ok(
            id,
            json!({
                "handledBy": "native-shortcut",
                "action": "open-as-pane",
                "keystroke": "cmd+enter",
                "consumed": true,
                "sentToPty": false,
                "snapshot": shortcuts.snapshot(),
            }),
        );
    }
    shortcut_response(
        id,
        shortcuts.dispatch_key_event(event, layout, workbench).await,
    )
}

fn shortcut_response<T: serde::Serialize>(
    id: Value,
    result: Result<T, ShortcutError>,
) -> RpcResponse {
    match result {
        Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
        Err(error) => rpc_shortcut_error(id, &error),
    }
}

fn rpc_shortcut_error(id: Value, err: &ShortcutError) -> RpcResponse {
    let (code, kind) = match err {
        ShortcutError::InvalidPreferences(_) | ShortcutError::InvalidPaletteData(_) => {
            (-32602, "invalid_params")
        }
        ShortcutError::ForbiddenBinding(_) => (-32010, "forbidden_binding"),
        ShortcutError::Persistence(_) => (-32011, "persistence_error"),
        ShortcutError::Dispatch(_) => (-32012, "dispatch_error"),
    };
    RpcResponse::err(id, code, err.to_string(), Some(json!({ "code": kind })))
}
