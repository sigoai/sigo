//! Updater commands and test controls.

use super::RpcResponse;
use crate::updater::{UpdaterError, UpdaterStore, WindowBounds};
use serde_json::{Value, json};

pub(super) async fn dispatch(
    id: Value,
    method: &str,
    params: &Value,
    updater: &UpdaterStore,
) -> RpcResponse {
    let flag = |name: &str| params.get(name).and_then(Value::as_bool);
    let result = match method {
        "updater.snapshot" => Ok(()),
        "updater.check" if flag("manual").unwrap_or(true) => updater.check_now().await,
        "updater.check" => {
            updater.check_quietly().await;
            Ok(())
        }
        "updater.update" => updater.update_now().await,
        "updater.install" => {
            let silent = flag("silent").unwrap_or(false);
            updater.install_and_restart(silent).await
        }
        "updater.installAnyway" => updater.install_anyway().await,
        "updater.markAnnounced" => updater.mark_announced().await,
        "updater.setAutoCheck" => match flag("enabled") {
            Some(enabled) => updater.set_auto_check_preference(enabled).await,
            None => Err(UpdaterError::InvalidSetting),
        },
        "updater.openReleaseNotes" => updater.open_release_notes().await,
        "updater.openDownloadPage" => updater.open_download_page().await,
        "updater.recordWindowContext" => {
            return handle_updater_record_context(id, params, updater).await;
        }
        "updater.restoredHandoff" => {
            return RpcResponse::ok(id, json!({ "handoff": updater.restored_handoff() }));
        }
        "updater.setInstallBehavior" => {
            return handle_updater_set_install_behavior(id, params, updater);
        }
        other => return RpcResponse::unknown(id, other),
    };
    match result {
        Ok(()) => RpcResponse::ok(id, json!(updater.snapshot())),
        Err(err) => rpc_updater_error(id, &err),
    }
}

async fn handle_updater_record_context(
    id: Value,
    params: &Value,
    updater: &UpdaterStore,
) -> RpcResponse {
    let Some(route) = params.get("route").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: route", None);
    };
    let Some(active_tab) = params.get("activeTab").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: activeTab", None);
    };
    let bounds = match params.get("windowBounds") {
        Some(value) if !value.is_null() => {
            match serde_json::from_value::<WindowBounds>(value.clone()) {
                Ok(bounds) => Some(bounds),
                Err(_) => return RpcResponse::err(id, -32602, "invalid windowBounds", None),
            }
        }
        _ => None,
    };
    match updater
        .record_window_context(route.to_owned(), active_tab.to_owned(), bounds)
        .await
    {
        Ok(()) => RpcResponse::ok(id, json!({ "ok": true })),
        Err(err) => rpc_updater_error(id, &err),
    }
}

fn handle_updater_set_install_behavior(
    id: Value,
    params: &Value,
    updater: &UpdaterStore,
) -> RpcResponse {
    let Some(mode) = params.get("mode").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: mode", None);
    };
    let fails = match mode {
        "succeedAndQuit" => false,
        "fail" => true,
        _ => return RpcResponse::err(id, -32602, "mode must be succeedAndQuit or fail", None),
    };
    updater.set_test_install_fails(fails);
    RpcResponse::ok(id, json!({ "ok": true }))
}

fn rpc_updater_error(id: Value, err: &UpdaterError) -> RpcResponse {
    let (code, kind) = match err {
        UpdaterError::InvalidSetting => (-32602, "invalid_setting"),
        UpdaterError::InvalidUrl => (-32602, "invalid_url"),
        UpdaterError::NotReady => (-32006, "update_not_ready"),
        UpdaterError::PageNotOpened | UpdaterError::NotSaved | UpdaterError::InstallFailed => {
            (-32007, "update_failed")
        }
        UpdaterError::Stopped => (-32000, "internal_error"),
    };
    RpcResponse::err(id, code, err.to_string(), Some(json!({ "code": kind })))
}
