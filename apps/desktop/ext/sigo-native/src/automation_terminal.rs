//! Feature-gated automation JSON-RPC handlers for `SIGO-1068` native terminal interactions
//! (`NT-01..NT-11`, `DP-080..087`, `DP-089`, `DP-092..103`).
//!
//! Compiled ONLY when `--features automation` is enabled.

use std::path::PathBuf;

use base64::Engine;
use serde_json::{Value, json};
use sigo_terminal_client::{
    CellPoints, CtrlVDecision, KeyAction, KeyInput, KeyMods, KeyboardAccessMode, LinkTarget,
    MouseAction, MouseButton, MouseInput, MouseRouteOutcome, SelectionMode, TerminalImageType,
    WheelDelta, WheelInput, WheelMotion, WheelPhase, WheelPointer, detect_image_type, keys,
};

use crate::numeric::{narrow_f32, saturating_u16};
use crate::state::ShellError;
use crate::terminal_interactions::ClipboardPayload;
use crate::workbench::WorkbenchManager;

/// Outcome of attempting to dispatch a terminal-interaction automation method.
pub(crate) enum DispatchResult {
    Handled(Result<Value, (i32, String)>),
    NotTerminalMethod,
}

/// Dispatches `pane.*` (interaction extensions) and `test.clipboard.*` automation RPCs.
pub(crate) fn dispatch(
    method: &str,
    params: &Value,
    workbench: &WorkbenchManager,
) -> DispatchResult {
    let result = match method {
        "pane.scroll" => handle_scroll(params, workbench),
        "pane.select" => handle_select(params, workbench),
        "pane.copy" => handle_copy(params, workbench),
        "pane.paste" => handle_paste(params, workbench),
        "pane.ctrlV" => handle_ctrl_v(params, workbench),
        "pane.search" => handle_search(params, workbench),
        "pane.hoverLink" => handle_hover_link(params, workbench),
        "pane.clickLink" => handle_click_link(params, workbench),
        "pane.filePeek" => Ok(handle_file_peek(params, workbench)),
        "pane.mouseEvent" => handle_mouse_event(params, workbench),
        "pane.dropFiles" => handle_drop_files(params, workbench),
        "pane.uploadReceipts" => handle_upload_receipts(params, workbench),
        "pane.font" => handle_font(params, workbench),
        "pane.optionAsAlt" => handle_option_as_alt(params, workbench),
        "pane.redraw" => handle_redraw(params, workbench),
        "pane.keyboardAccess" => handle_keyboard_access(params, workbench),
        "pane.setRemoteMachine" => handle_set_remote_machine(params, workbench),
        "pane.setFallbackCwd" => handle_set_fallback_cwd(params, workbench),
        "pane.secureInput" => Ok(handle_secure_input(params, workbench)),
        "pane.accessibility" => handle_accessibility(params, workbench),
        "pane.kittyState" => handle_kitty_state(params, workbench),
        "test.clipboard.set" => handle_clipboard_set(params, workbench),
        "test.clipboard.get" => Ok(handle_clipboard_get(workbench)),
        _ => return DispatchResult::NotTerminalMethod,
    };
    DispatchResult::Handled(result)
}

fn require_pane_id(params: &Value) -> Result<sigo_types::id::PaneId, (i32, String)> {
    params
        .get("paneId")
        .and_then(Value::as_str)
        .and_then(|id| id.parse().ok())
        .ok_or_else(|| {
            (
                -32602,
                String::from("Refresh the workbench and select the pane again."),
            )
        })
}

fn map_shell_err(err: &ShellError) -> (i32, String) {
    (-32000, err.to_string())
}

/// Optional unsigned integer param `key`; a value that does not fit `T` is an invalid param.
fn uint_param<T: TryFrom<u64>>(params: &Value, key: &str, default: T) -> Result<T, (i32, String)> {
    params
        .get(key)
        .and_then(Value::as_u64)
        .map_or(Ok(default), |value| {
            T::try_from(value).map_err(|_| (-32602, format!("param out of range: {key}")))
        })
}

/// Optional signed integer param `key`; a value that does not fit `T` is an invalid param.
fn int_param<T: TryFrom<i64>>(params: &Value, key: &str, default: T) -> Result<T, (i32, String)> {
    params
        .get(key)
        .and_then(Value::as_i64)
        .map_or(Ok(default), |value| {
            T::try_from(value).map_err(|_| (-32602, format!("param out of range: {key}")))
        })
}

/// Optional pixel param `key` as `f32`.
fn f32_param(params: &Value, key: &str) -> Option<f32> {
    params.get(key).and_then(Value::as_f64).map(narrow_f32)
}

fn require_pane(
    params: &Value,
    workbench: &WorkbenchManager,
) -> Result<std::sync::Arc<sigo_terminal_client::TerminalPane>, (i32, String)> {
    let pane_id = require_pane_id(params)?;
    workbench
        .terminal_pane(&pane_id)
        .ok_or_else(|| map_shell_err(&ShellError::PaneNotFound(pane_id.to_string())))
}

fn handle_scroll(params: &Value, workbench: &WorkbenchManager) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    let action = params
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("wheel");
    let outcome = match action {
        "top" => {
            let _ = pane.scroll_to_top();
            json!({ "kind": "localScroll" })
        }
        "bottom" => {
            let _ = pane.scroll_to_bottom();
            json!({ "kind": "localScroll" })
        }
        "rows" => {
            let delta = int_param(params, "deltaRows", 0isize)?;
            let _ = pane.scroll_by_rows(delta);
            json!({ "kind": "localScroll" })
        }
        _ => {
            let number = |key: &str, default: f64| {
                params.get(key).and_then(Value::as_f64).unwrap_or(default)
            };
            let (x, y) = (number("deltaX", 0.0), number("deltaY", 0.0));
            let precise = params
                .get("precise")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let phase = match params
                .get("phase")
                .and_then(Value::as_str)
                .unwrap_or("changed")
            {
                "began" => WheelPhase::Began,
                "changed" => WheelPhase::Changed,
                "ended" => WheelPhase::Ended,
                "momentum" => WheelPhase::Momentum,
                "discrete" => WheelPhase::Discrete,
                other => return Err((-32602, format!("unknown wheel phase: {other}"))),
            };
            let input = WheelInput {
                delta: if precise {
                    WheelDelta::Pixels { x, y }
                } else {
                    WheelDelta::Lines { x, y }
                },
                phase,
                mods: KeyMods::from_bits(uint_param(params, "mods", 0u16)?),
            };
            let pointer = WheelPointer {
                x: f32_param(params, "x").unwrap_or(4.0),
                y: f32_param(params, "y").unwrap_or(4.0),
                cell: CellPoints {
                    width: f32_param(params, "cellWidth").unwrap_or(8.0),
                    height: f32_param(params, "cellHeight").unwrap_or(16.0),
                },
            };
            let outcome = match pane.handle_wheel(&input, pointer) {
                WheelMotion::Scroll { rows } => json!({ "kind": "scroll", "rows": rows }),
                WheelMotion::Report { cols, rows } => {
                    json!({ "kind": "report", "cols": cols, "rows": rows })
                }
                WheelMotion::CursorKeys { rows } => json!({ "kind": "cursorKeys", "rows": rows }),
                WheelMotion::None => json!({ "kind": "none" }),
            };
            // Observe the gesture as the next frame would apply it.
            let _ = pane.apply_pending_scroll();
            outcome
        }
    };
    // The window learns of the scroll through its own coalesced update, as it does from a wheel.
    let snap = pane.scrollback_snapshot();
    Ok(json!({
        "outcome": outcome,
        "totalRows": snap.total_rows,
        "viewportOffset": snap.viewport_offset,
        "visibleRows": snap.visible_rows,
        "rowsFromBottom": snap.rows_from_bottom,
        "subRow": snap.sub_row,
        "atBottom": snap.at_bottom,
        "followBottom": snap.follow_bottom,
    }))
}

fn handle_select(params: &Value, workbench: &WorkbenchManager) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    let action = params
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("range");
    match action {
        "clear" => {
            let cleared = pane.clear_selection();
            return Ok(json!({ "cleared": cleared, "text": "" }));
        }
        "word" => {
            let col = uint_param(params, "col", 0u16)?;
            let row = uint_param(params, "row", 0u16)?;
            pane.begin_selection(col, row, SelectionMode::Word);
            let _ = pane.finish_selection();
        }
        "line" => {
            let col = uint_param(params, "col", 0u16)?;
            let row = uint_param(params, "row", 0u16)?;
            pane.begin_selection(col, row, SelectionMode::Line);
            let _ = pane.finish_selection();
        }
        _ => {
            let start_col = uint_param(params, "startCol", 0u16)?;
            let start_row = uint_param(params, "startRow", 0u16)?;
            let end_col = uint_param(params, "endCol", 0u16)?;
            let end_row = uint_param(params, "endRow", 0u16)?;
            let rectangle = params
                .get("rectangle")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            pane.select_viewport_range(start_col, start_row, end_col, end_row, rectangle);
        }
    }
    let text = pane.selected_text().unwrap_or_default();
    Ok(json!({
        "hasSelection": pane.has_selection(),
        "text": text,
    }))
}

fn handle_copy(params: &Value, workbench: &WorkbenchManager) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    if let Some(copied) = workbench.interactions().copy_selection(&pane) {
        Ok(json!({ "copied": true, "text": copied }))
    } else {
        Ok(json!({ "copied": false, "text": "" }))
    }
}

fn handle_paste(params: &Value, workbench: &WorkbenchManager) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    let outcome = workbench
        .paste_into_pane(&pane)
        .map_err(|err| map_shell_err(&err))?;
    Ok(json!(outcome))
}

fn handle_ctrl_v(params: &Value, workbench: &WorkbenchManager) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    let composing = params
        .get("composing")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let release = params
        .get("sendRelease")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    match pane.decide_ctrl_v(composing) {
        CtrlVDecision::PassThroughToPty => {
            if composing {
                return Ok(json!({ "mode": "composingIgnored", "bytesSent": 0 }));
            }
            let (key, unshifted) = keys::from_w3c_code("KeyV");
            let mut total = pane.send_key_with_pane_option(&KeyInput {
                action: KeyAction::Press,
                key,
                mods: KeyMods::CTRL,
                consumed_mods: KeyMods::NONE,
                composing: false,
                text: "",
                unshifted_codepoint: unshifted,
            });
            if release {
                total += pane.send_key_with_pane_option(&KeyInput {
                    action: KeyAction::Release,
                    key,
                    mods: KeyMods::CTRL,
                    consumed_mods: KeyMods::NONE,
                    composing: false,
                    text: "",
                    unshifted_codepoint: unshifted,
                });
            }
            Ok(json!({ "mode": "passThrough", "bytesSent": total }))
        }
        CtrlVDecision::InterceptForRemoteImagePaste => {
            let outcome = workbench
                .paste_into_pane(&pane)
                .map_err(|err| map_shell_err(&err))?;
            Ok(json!({ "mode": "remoteIntercept", "paste": outcome }))
        }
    }
}

fn handle_search(params: &Value, workbench: &WorkbenchManager) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    let action = params
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("status");
    let snap = match action {
        "open" => pane.open_search(),
        "close" => pane
            .close_search()
            .map_err(|err| (-32000, err.to_string()))?,
        "query" => {
            let query = params.get("query").and_then(Value::as_str).unwrap_or("");
            let case_sensitive = params
                .get("caseSensitive")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            pane.set_search_query(query, case_sensitive)
                .map_err(|err| (-32000, err.to_string()))?
        }
        "next" => pane.search_next(),
        "prev" => pane.search_prev(),
        _ => pane.search_snapshot(),
    };
    let _ = workbench.sync_store_snapshot();
    Ok(json!({
        "open": snap.open,
        "query": snap.query,
        "caseSensitive": snap.case_sensitive,
        "totalMatches": snap.total_matches,
        "loadedMatches": snap.loaded_matches,
        "activeIndex": snap.active_index_1based,
        "truncated": snap.truncated,
    }))
}

fn handle_hover_link(params: &Value, workbench: &WorkbenchManager) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    if params
        .get("clear")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        pane.clear_hover();
        return Ok(json!({ "link": Value::Null }));
    }
    let col = uint_param(params, "col", 0u16)?;
    let row = uint_param(params, "row", 0u16)?;
    let link = pane.hover_at(col, row).map(link_to_json);
    Ok(json!({ "link": link }))
}

fn handle_click_link(params: &Value, workbench: &WorkbenchManager) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    let col = uint_param(params, "col", 0u16)?;
    let row = uint_param(params, "row", 0u16)?;
    let Some(link) = pane.link_at(col, row) else {
        return Ok(json!({ "activated": false }));
    };
    let link_json = link_to_json(link.clone());
    let outcome = workbench
        .activate_pane_link(&pane, link.target)
        .map_err(|err| map_shell_err(&err))?;
    Ok(json!({
        "activated": true,
        "link": link_json,
        "outcome": outcome,
    }))
}

fn handle_file_peek(params: &Value, workbench: &WorkbenchManager) -> Value {
    if params.get("action").and_then(Value::as_str) == Some("close") {
        workbench.interactions().close_file_peek();
        let _ = workbench.sync_store_snapshot();
    }
    let peek = workbench.interactions().file_peek();
    json!({ "peek": {
        "open": peek.open,
        "paneId": peek.pane_id.as_ref().map_or("", |id| id.as_str()),
        "environmentId": peek.environment_id.as_ref().map_or("", |id| id.as_str()),
        "coreId": peek.core_id.as_ref().map_or("", |id| id.as_str()),
        "terminalId": peek.terminal_id.as_ref().map_or("", |id| id.as_str()),
        "rawPath": peek.raw_path,
        "resolvedPath": peek.resolved_path,
        "line": peek.line,
        "column": peek.column,
    } })
}

fn handle_mouse_event(
    params: &Value,
    workbench: &WorkbenchManager,
) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    let action = match params
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("press")
    {
        "release" => MouseAction::Release,
        "motion" => MouseAction::Motion,
        _ => MouseAction::Press,
    };
    let button = params
        .get("button")
        .and_then(Value::as_str)
        .and_then(|b| match b {
            "left" => Some(MouseButton::Left),
            "middle" => Some(MouseButton::Middle),
            "right" => Some(MouseButton::Right),
            "wheelUp" => Some(MouseButton::WheelUp),
            "wheelDown" => Some(MouseButton::WheelDown),
            _ => None,
        });
    let mods = KeyMods::from_bits(uint_param(params, "mods", 0u16)?);
    let cell_width = f32_param(params, "cellWidth").unwrap_or(8.0);
    let cell_height = f32_param(params, "cellHeight").unwrap_or(16.0);
    let x = match f32_param(params, "x") {
        Some(x) => x,
        None => f32::from(uint_param(params, "col", 0u16)?) * cell_width + 1.0,
    };
    let y = match f32_param(params, "y") {
        Some(y) => y,
        None => f32::from(uint_param(params, "row", 0u16)?) * cell_height + 1.0,
    };
    let track_last_cell = params
        .get("trackLastCell")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let outcome = pane.handle_mouse_event(&MouseInput {
        action,
        button,
        mods,
        x,
        y,
        cell_width,
        cell_height,
        track_last_cell,
    });
    Ok(match outcome {
        MouseRouteOutcome::ReportToPty(bytes) => json!({
            "outcome": "reportToPty",
            "bytesHex": sigo_types::hex_lower(&bytes),
            "text": String::from_utf8_lossy(&bytes),
        }),
        MouseRouteOutcome::HandleLocally => json!({ "outcome": "handleLocally" }),
        MouseRouteOutcome::ConsumedSilent => json!({ "outcome": "consumedSilent" }),
    })
}

fn handle_drop_files(params: &Value, workbench: &WorkbenchManager) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    let paths: Vec<PathBuf> = params
        .get("paths")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(PathBuf::from)
                .collect()
        })
        .unwrap_or_default();
    let outcome = workbench
        .drop_files_onto_pane(&pane, &paths)
        .map_err(|err| map_shell_err(&err))?;
    Ok(json!(outcome))
}

fn handle_upload_receipts(
    params: &Value,
    workbench: &WorkbenchManager,
) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    let receipts: Vec<Value> = pane
        .take_upload_receipts()
        .into_iter()
        .map(|r| match r {
            sigo_terminal_client::UploadReceipt::Paste { paste_id, result } => json!({
                "kind": "paste",
                "pasteId": paste_id,
                "result": format!("{result:?}"),
            }),
            sigo_terminal_client::UploadReceipt::File { paste_id, status } => json!({
                "kind": "file",
                "pasteId": paste_id,
                "status": format!("{status:?}"),
            }),
        })
        .collect();
    Ok(json!({ "receipts": receipts }))
}

fn handle_font(params: &Value, workbench: &WorkbenchManager) -> Result<Value, (i32, String)> {
    let action = params
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("get");
    match action {
        "set" => {
            let family = params
                .get("family")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let size_px = f32_param(params, "sizePx");
            let snapshot = workbench
                .set_terminal_font(family, size_px)
                .map_err(|err| map_shell_err(&err))?;
            Ok(json!({
                "family": snapshot.terminal.terminal_font_family,
                "sizePx": snapshot.terminal.terminal_font_size_px,
            }))
        }
        "zoom" => {
            let direction = int_param(params, "direction", 0i8)?;
            let snapshot = workbench
                .step_terminal_font_size(direction)
                .map_err(|err| map_shell_err(&err))?;
            Ok(json!({
                "family": snapshot.terminal.terminal_font_family,
                "sizePx": snapshot.terminal.terminal_font_size_px,
            }))
        }
        _ => {
            let settings = workbench.interactions().settings();
            Ok(json!({
                "family": settings.font_family,
                "sizePx": saturating_u16(settings.font_size_px.round()),
            }))
        }
    }
}

fn handle_option_as_alt(
    params: &Value,
    workbench: &WorkbenchManager,
) -> Result<Value, (i32, String)> {
    if let Some(mode) = params.get("mode").and_then(Value::as_str) {
        let snapshot = workbench
            .set_terminal_option_as_alt(mode)
            .map_err(|err| map_shell_err(&err))?;
        return Ok(json!({ "mode": snapshot.terminal.terminal_option_as_alt }));
    }
    Ok(json!({
        "mode": workbench.interactions().settings().option_as_alt,
    }))
}

fn handle_redraw(params: &Value, workbench: &WorkbenchManager) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    let triggered = pane.trigger_redraw();
    Ok(json!({ "triggered": triggered }))
}

fn handle_keyboard_access(
    params: &Value,
    workbench: &WorkbenchManager,
) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    if let Some(key_action) = params.get("key").and_then(Value::as_str) {
        let mods = KeyMods::from_bits(uint_param(params, "mods", 0u16)?);
        if key_action == "Escape" && mods == KeyMods::SHIFT {
            pane.set_keyboard_access(KeyboardAccessMode::Output);
        } else if key_action == "Enter"
            && mods == KeyMods::NONE
            && pane.keyboard_access() == KeyboardAccessMode::Output
        {
            pane.set_keyboard_access(KeyboardAccessMode::Input);
        }
        let _ = workbench.sync_store_snapshot();
    } else if let Some(mode) = params.get("mode").and_then(Value::as_str) {
        let parsed = if mode.eq_ignore_ascii_case("output") {
            KeyboardAccessMode::Output
        } else {
            KeyboardAccessMode::Input
        };
        pane.set_keyboard_access(parsed);
        let _ = workbench.sync_store_snapshot();
    }
    Ok(json!({ "mode": pane.keyboard_access().label() }))
}

fn handle_set_remote_machine(
    params: &Value,
    workbench: &WorkbenchManager,
) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    let is_remote = params
        .get("isRemote")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    pane.set_remote_machine(is_remote);
    let _ = workbench.sync_store_snapshot();
    Ok(json!({ "isRemote": pane.is_remote_machine() }))
}

fn handle_set_fallback_cwd(
    params: &Value,
    workbench: &WorkbenchManager,
) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    let cwd = params.get("cwd").and_then(Value::as_str).map(str::to_owned);
    pane.set_fallback_cwd(cwd.clone());
    Ok(json!({ "cwd": cwd }))
}

fn handle_secure_input(params: &Value, workbench: &WorkbenchManager) -> Value {
    let action = params
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("get");
    let snap = match action {
        "setManual" => {
            let enabled = params
                .get("enabled")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let s = workbench
                .interactions()
                .set_secure_keyboard_entry_manual(enabled);
            let _ = workbench.sync_store_snapshot();
            s
        }
        "syncFocus" => {
            let focused = params
                .get("focused")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let password = params
                .get("passwordPrompt")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let s = workbench
                .interactions()
                .sync_pane_security(focused, password);
            let _ = workbench.sync_store_snapshot();
            s
        }
        _ => workbench.interactions().secure_input_snapshot(),
    };
    json!({
        "manualEnabled": snap.manual_enabled,
        "passwordPromptActive": snap.password_prompt_active,
        "osActive": snap.os_active(),
        "osReportedEnabled": snap.os_reported_enabled(),
        "enableCount": snap.enable_count,
        "disableCount": snap.disable_count,
    })
}

fn handle_accessibility(
    params: &Value,
    workbench: &WorkbenchManager,
) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    let snap = pane
        .accessibility_snapshot()
        .map_err(|err| (-32000, err.to_string()))?;
    Ok(json!({
        "paneId": snap.pane_id,
        "label": snap.label,
        "roleDescription": snap.role_description,
        "visibleLines": snap.visible_lines,
        "value": snap.value,
        "cursorCol": snap.cursor_col,
        "cursorRow": snap.cursor_row,
        "selectedText": snap.selected_text,
        "selectedRangeUtf16": [snap.selected_range_utf16.0, snap.selected_range_utf16.1],
        "keyboardAccess": snap.keyboard_access,
        "passwordInput": snap.password_input,
    }))
}

fn handle_kitty_state(
    params: &Value,
    workbench: &WorkbenchManager,
) -> Result<Value, (i32, String)> {
    let pane = require_pane(params, workbench)?;
    let info = pane
        .with_render_frame(false, |state, extras| {
            let placements: Vec<Value> = state
                .placements
                .iter()
                .map(|p| {
                    json!({
                        "imageId": p.image_id,
                        "generation": p.generation,
                        "col": p.col,
                        "row": p.row,
                        "width": p.width,
                        "height": p.height,
                        "imageWidth": p.image_width,
                        "imageHeight": p.image_height,
                    })
                })
                .collect();
            json!({
                "placementCount": placements.len(),
                "placements": placements,
                "scrollOffset": extras.kitty_scroll_offset,
                "altScreen": extras.alt_screen,
            })
        })
        .map_err(|err| (-32000, err.to_string()))?;
    Ok(info)
}

fn handle_clipboard_set(
    params: &Value,
    workbench: &WorkbenchManager,
) -> Result<Value, (i32, String)> {
    let kind = params.get("kind").and_then(Value::as_str).unwrap_or("text");
    let payload = match kind {
        "empty" => ClipboardPayload::Empty,
        "error" => ClipboardPayload::ReadError(
            params
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("permission denied")
                .to_owned(),
        ),
        "image" => {
            let b64 = params
                .get("base64")
                .and_then(Value::as_str)
                .ok_or_else(|| (-32602, String::from("missing string param: base64")))?;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(b64)
                .map_err(|err| (-32602, format!("invalid base64: {err}")))?;
            let image_type = detect_image_type(&bytes).unwrap_or(TerminalImageType::Png);
            ClipboardPayload::Image { image_type, bytes }
        }
        "files" => {
            let paths = params
                .get("paths")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(PathBuf::from)
                        .collect()
                })
                .unwrap_or_default();
            ClipboardPayload::Files(paths)
        }
        _ => {
            let text = params
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            if text.is_empty() {
                ClipboardPayload::Empty
            } else {
                ClipboardPayload::Text(text)
            }
        }
    };
    workbench.interactions().set_test_clipboard(payload);
    Ok(json!({ "ok": true }))
}

fn handle_clipboard_get(workbench: &WorkbenchManager) -> Value {
    let alert = workbench.interactions().take_last_alert();
    let last_copied = workbench.interactions().last_copied_text();
    let current = match workbench.interactions().read_clipboard() {
        ClipboardPayload::Empty => json!({ "kind": "empty", "text": "" }),
        ClipboardPayload::Text(text) => json!({ "kind": "text", "text": text }),
        ClipboardPayload::Image { bytes, .. } => json!({ "kind": "image", "bytes": bytes.len() }),
        ClipboardPayload::Files(paths) => json!({
            "kind": "files",
            "paths": paths.iter().map(|p| p.to_string_lossy()).collect::<Vec<_>>(),
        }),
        ClipboardPayload::ReadError(msg) => json!({ "kind": "error", "message": msg }),
    };
    json!({
        "current": current,
        "lastCopied": last_copied,
        "lastAlert": alert,
    })
}

fn link_to_json(link: sigo_terminal_client::DetectedLink) -> Value {
    match link.target {
        LinkTarget::ExternalUrl(url) => json!({
            "kind": "externalUrl",
            "row": link.row,
            "startCol": link.start_col,
            "endCol": link.end_col,
            "url": url,
        }),
        LinkTarget::FilePath {
            raw,
            resolved_path,
            line,
            column,
        } => json!({
            "kind": "filePath",
            "row": link.row,
            "startCol": link.start_col,
            "endCol": link.end_col,
            "raw": raw,
            "resolvedPath": resolved_path,
            "line": line,
            "column": column,
        }),
    }
}
