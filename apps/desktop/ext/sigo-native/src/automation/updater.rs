//! Updater commands and test controls.

use super::RpcResponse;
use crate::updater::{
    TestInstallBehavior, UpdaterError, UpdaterSnapshot, UpdaterStore, WindowBounds,
};
use serde_json::{Value, json};

pub(super) async fn dispatch(
    id: Value,
    method: &str,
    params: &Value,
    updater: &UpdaterStore,
) -> RpcResponse {
    let snapshot = match method {
        "updater.snapshot" => updater.snapshot(),
        "updater.clearComplete" => updater.clear_update_complete().await,
        "updater.openReleaseNotes" => updater.open_release_notes().await,
        "updater.openDownloadUrl" => updater.open_download_url().await,
        "updater.check" => {
            let manual = params
                .get("manual")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            return updater_response(id, updater.start_check(manual).await);
        }
        "updater.download" => return updater_response(id, updater.start_download().await),
        "updater.install" => return handle_updater_install(id, params, updater).await,
        "updater.dismiss" => return handle_updater_dismiss(id, params, updater).await,
        "updater.setAutoCheck" => return set_auto_check(id, params, updater).await,
        "updater.recordWindowContext" => {
            return handle_updater_record_context(id, params, updater).await;
        }
        "updater.restoredHandoff" => {
            return match updater.restored_handoff() {
                Ok(handoff) => RpcResponse::ok(id, json!({ "handoff": handoff })),
                Err(err) => rpc_updater_error(id, &err),
            };
        }
        "updater.setInstallBehavior" => {
            return handle_updater_set_install_behavior(id, params, updater).await;
        }
        "updater.installAttempts" => {
            return match updater.test_install_attempts() {
                Ok(attempts) => RpcResponse::ok(id, json!({ "attempts": attempts })),
                Err(err) => rpc_updater_error(id, &err),
            };
        }
        other => return RpcResponse::unknown(id, other),
    };
    updater_response(id, snapshot)
}

fn updater_response(id: Value, result: Result<UpdaterSnapshot, UpdaterError>) -> RpcResponse {
    match result {
        Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
        Err(err) => rpc_updater_error(id, &err),
    }
}

async fn handle_updater_install(id: Value, params: &Value, updater: &UpdaterStore) -> RpcResponse {
    let silent = params
        .get("silent")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    updater_response(id, updater.install_and_restart(silent).await)
}

async fn handle_updater_dismiss(id: Value, params: &Value, updater: &UpdaterStore) -> RpcResponse {
    let result = if let Some(version_value) = params.get("version") {
        let Some(version) = version_value.as_str() else {
            return rpc_updater_error(id, &UpdaterError::InvalidVersion);
        };
        updater.dismiss_version(version).await
    } else {
        updater.dismiss_update_prompt().await
    };
    updater_response(id, result)
}

async fn set_auto_check(id: Value, params: &Value, updater: &UpdaterStore) -> RpcResponse {
    let Some(enabled) = params.get("enabled").and_then(Value::as_bool) else {
        return rpc_updater_error(id, &UpdaterError::InvalidSetting);
    };
    updater_response(id, updater.set_auto_check_preference(enabled).await)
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

async fn handle_updater_set_install_behavior(
    id: Value,
    params: &Value,
    updater: &UpdaterStore,
) -> RpcResponse {
    let Some(mode) = params.get("mode").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: mode", None);
    };
    let behavior = match mode {
        "succeedAndQuit" => TestInstallBehavior::SucceedAndQuit,
        "fail" => TestInstallBehavior::Fail,
        _ => return RpcResponse::err(id, -32602, "mode must be succeedAndQuit or fail", None),
    };
    match updater.set_test_install_behavior(behavior).await {
        Ok(()) => RpcResponse::ok(id, json!({ "ok": true })),
        Err(err) => rpc_updater_error(id, &err),
    }
}

fn rpc_updater_error(id: Value, err: &UpdaterError) -> RpcResponse {
    let (code, kind) = match err {
        UpdaterError::InvalidSetting => (-32602, "invalid_setting"),
        UpdaterError::InvalidVersion => (-32602, "invalid_version"),
        UpdaterError::InvalidUrl => (-32602, "invalid_url"),
        UpdaterError::NotReady => (-32006, "update_not_ready"),
        UpdaterError::OperationFailed(_) => (-32007, "update_failed"),
        UpdaterError::Stopped => (-32000, "internal_error"),
    };
    RpcResponse::err(id, code, err.to_string(), Some(json!({ "code": kind })))
}
