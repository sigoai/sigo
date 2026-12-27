//! Test diagnostics, isolated keychain and menu actions.

use super::{AutomationDeps, RpcResponse, rpc_shell_error, shell_response};
use crate::account::AccountController;
use crate::computers::ComputersManager;
use crate::daemon_supervisor::ComputerController;
use crate::layout::LayoutController;
use crate::menu_bar::TrayCommand;
use crate::state::{ShellError, ShellIntent, ShellStore};
use crate::updater::UpdaterStore;
use crate::web_surface::WebSurfaceController;
use serde_json::{Value, json};
use std::path::PathBuf;

pub(super) async fn dispatch(
    id: Value,
    method: &str,
    params: Value,
    deps: &AutomationDeps,
) -> RpcResponse {
    let store = &deps.store;
    let layout = &deps.layout;
    let account = &deps.account;
    let computers = &deps.computers;
    let updater = &deps.updater;
    let computer = &deps.computer;
    let web_surface = &deps.web_surface;
    match method {
        "test.keychain.get" => handle_keychain_get(id, &params, store, account),
        "test.keychain.set" => handle_keychain_set(id, &params, store, account),
        "test.keychain.delete" => handle_keychain_delete(id, &params, store, account),
        "test.keychain.list" => handle_keychain_list(id, store, account),
        "test.externalUrls.list" => shell_response(
            id,
            store
                .with_hooks(|h| h.opened_urls.clone())
                .map(|urls| json!({ "urls": urls })),
        ),
        "test.externalUrls.clear" => match store.with_hooks_mut(|h| h.opened_urls.clear()) {
            Ok(()) => RpcResponse::ok(id, json!({ "ok": true })),
            Err(err) => rpc_shell_error(id, &err),
        },
        "test.localFiles.list" => shell_response(
            id,
            store
                .with_hooks(|h| h.local_file_opens.clone())
                .map(|opens| json!({ "opens": opens })),
        ),
        "test.openPanel.setFile" => {
            let file = match params.get("path") {
                None | Some(Value::Null) => None,
                Some(Value::String(path)) => Some(PathBuf::from(path)),
                Some(_) => {
                    return RpcResponse::err(id, -32602, "path must be a string or null", None);
                }
            };
            match store.with_hooks_mut(|h| h.open_panel_file = file) {
                Ok(()) => RpcResponse::ok(id, json!({ "ok": true })),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "test.deepLink.inject" => {
            handle_inject_deep_link(id, params, layout, computers, web_surface).await
        }
        "test.loginItem.get" => RpcResponse::ok(id, json!(computer.login_item().snapshot())),
        "test.loginItem.set" => {
            let raw = params.get("openAtLogin").cloned().unwrap_or(Value::Null);
            shell_response(id, computer.set_login_item_json(&raw).await)
        }
        "test.menu.snapshot" => shell_response(id, crate::menu_probe::shared().snapshot()),
        "test.menu.select" => {
            let Some(item_id) = params.get("id").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "id must be a non-empty string", None);
            };
            let Ok(item) = item_id.parse() else {
                return RpcResponse::err(
                    id,
                    -32602,
                    "Reopen the menu and select the item again.",
                    None,
                );
            };
            match crate::menu_probe::shared().select(&item) {
                Ok(request) => RpcResponse::ok(id, json!({ "ok": true, "request": request })),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "test.alert.list" => shell_response(
            id,
            crate::menu_probe::shared()
                .alerts()
                .map(|alerts| json!({ "alerts": alerts })),
        ),
        "test.tray.snapshot" => shell_response(id, store.with_hooks(|h| h.tray.clone())),
        "test.tray.click" => handle_tray_click(id, params, store, updater, computer).await,
        "test.runtimeMetrics.snapshot" => match crate::native_metrics::snapshot_json() {
            Ok(json_text) => match serde_json::from_str::<Value>(&json_text) {
                Ok(value) => RpcResponse::ok(id, value),
                Err(err) => RpcResponse::err(
                    id,
                    -32603,
                    format!("invalid runtime metrics payload: {err}"),
                    None,
                ),
            },
            Err(err) => RpcResponse::err(
                id,
                -32603,
                format!("failed to serialize runtime metrics: {err}"),
                None,
            ),
        },
        "test.motion.setReduced" => handle_set_reduced_motion(id, &params, store),
        _ => RpcResponse::unknown(id, method),
    }
}

fn handle_keychain_get(
    id: Value,
    params: &Value,
    store: &ShellStore,
    account: &AccountController,
) -> RpcResponse {
    let Some(key) = params.get("key").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: key", None);
    };
    if let Some(backend) = account.keychain().test_backend() {
        return RpcResponse::ok(id, json!({ "key": key, "value": backend.get_raw(key) }));
    }
    match store.with_hooks(|hooks| hooks.test_keychain.get(key).cloned()) {
        Ok(value) => RpcResponse::ok(id, json!({ "key": key, "value": value })),
        Err(err) => rpc_shell_error(id, &err),
    }
}

fn handle_keychain_set(
    id: Value,
    params: &Value,
    store: &ShellStore,
    account: &AccountController,
) -> RpcResponse {
    let Some(key) = params.get("key").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: key", None);
    };
    let Some(value) = params.get("value").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: value", None);
    };
    if let Some(backend) = account.keychain().test_backend() {
        return match backend.set_raw(key, value) {
            Ok(()) => RpcResponse::ok(id, json!({ "ok": true })),
            Err(err) => rpc_shell_error(id, &ShellError::Account(err.to_string())),
        };
    }
    match store.with_hooks_mut(|hooks| {
        hooks.test_keychain.insert(key.to_owned(), value.to_owned());
    }) {
        Ok(()) => RpcResponse::ok(id, json!({ "ok": true })),
        Err(err) => rpc_shell_error(id, &err),
    }
}

fn handle_keychain_delete(
    id: Value,
    params: &Value,
    store: &ShellStore,
    account: &AccountController,
) -> RpcResponse {
    let Some(key) = params.get("key").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: key", None);
    };
    if let Some(backend) = account.keychain().test_backend() {
        return match backend.delete_raw(key) {
            Ok(deleted) => RpcResponse::ok(id, json!({ "deleted": deleted })),
            Err(err) => rpc_shell_error(id, &ShellError::Account(err.to_string())),
        };
    }
    shell_response(
        id,
        store
            .with_hooks_mut(|hooks| hooks.test_keychain.remove(key).is_some())
            .map(|deleted| json!({ "deleted": deleted })),
    )
}

fn handle_keychain_list(id: Value, store: &ShellStore, account: &AccountController) -> RpcResponse {
    if let Some(backend) = account.keychain().test_backend() {
        return RpcResponse::ok(id, json!({ "keys": backend.list_keys() }));
    }
    shell_response(
        id,
        store
            .with_hooks(|hooks| hooks.test_keychain.keys().cloned().collect::<Vec<_>>())
            .map(|keys| json!({ "keys": keys })),
    )
}

async fn handle_inject_deep_link(
    id: Value,
    params: Value,
    layout: &LayoutController,
    computers: &ComputersManager,
    web_surface: &WebSurfaceController,
) -> RpcResponse {
    let Some(url) = params.get("url").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: url", None);
    };
    let outcome =
        match crate::deep_link::handle_workbench_deep_link(url, layout, computers, web_surface)
            .await
        {
            Ok(outcome) => outcome,
            Err(err) => return rpc_shell_error(id, &err),
        };
    RpcResponse::ok(
        id,
        json!({
            "ok": true,
            "workbenchHandled": outcome.handled,
            "workbenchTarget": outcome.target,
        }),
    )
}

async fn handle_tray_click(
    id: Value,
    params: Value,
    store: &ShellStore,
    updater: &UpdaterStore,
    computer: &ComputerController,
) -> RpcResponse {
    let Some(item_id) = params.get("id").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: id", None);
    };
    let Ok(item) = item_id.parse::<crate::menu_probe::MenuItemId>() else {
        return RpcResponse::err(
            id,
            -32602,
            "Reopen the menu and select the item again.",
            None,
        );
    };
    if item_id == "desktop-update-action"
        && let Ok(snap) = updater.snapshot()
    {
        match snap.state.as_str() {
            "available" | "minimumVersionRequired" => {
                let _ = updater.open_download_url().await;
            }
            "readyToRestart" => {
                let _ = updater.install_and_restart(false).await;
            }
            _ => {
                let _ = updater.start_check(true).await;
            }
        }
    }
    if TrayCommand::parse(item.as_ref()).is_some() {
        return match computer.click_tray_item(&item).await {
            Ok(tray) => match store.dispatch(ShellIntent::TriggerTrayItem {
                id: item.as_ref().to_owned(),
            }) {
                Ok(snapshot) => RpcResponse::ok(
                    id,
                    json!({ "ok": true, "snapshot": snapshot, "tray": tray }),
                ),
                Err(err) => rpc_shell_error(id, &err),
            },
            Err(err) => rpc_shell_error(id, &err),
        };
    }
    match store.dispatch(ShellIntent::TriggerTrayItem {
        id: item.as_ref().to_owned(),
    }) {
        Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
        Err(err) => rpc_shell_error(id, &err),
    }
}

fn handle_set_reduced_motion(id: Value, params: &Value, store: &ShellStore) -> RpcResponse {
    let Some(enabled) = params.get("enabled").and_then(Value::as_bool) else {
        return RpcResponse::err(id, -32602, "missing boolean param: enabled", None);
    };
    match store.dispatch(ShellIntent::SetReducedMotion { enabled }) {
        Ok(snapshot) => RpcResponse::ok(
            id,
            json!({ "reducedMotion": snapshot.window.reduced_motion }),
        ),
        Err(err) => rpc_shell_error(id, &err),
    }
}
