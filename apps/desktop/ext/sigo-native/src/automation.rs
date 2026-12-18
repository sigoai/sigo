//! Feature-gated automation JSON-RPC 2.0 server (`sigo.automation.v1`, ADR-0087 section 7).
//!
//! Compiled ONLY when `--features automation` is enabled. Never compiled into release builds.

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
#[cfg(unix)]
use tokio::net::{UnixListener, UnixStream};
use tokio_util::sync::CancellationToken;

use crate::runtime::ShellRuntime;
use crate::state::{ShellError, ShellIntent, ShellStore};
use crate::updater::{
    TestInstallBehavior, UpdaterError, UpdaterStore, WindowBounds,
};

/// Protocol identifier embedded only in automation-enabled builds.
pub const AUTOMATION_PROTOCOL: &str = "sigo.automation.v1";

/// Environment variable providing the local Unix socket path for test automation.
pub const AUTOMATION_SOCKET_ENV: &str = "SIGO_AUTOMATION_SOCKET";

/// Optional bearer token environment variable checked on every JSON-RPC request when set.
pub const AUTOMATION_TOKEN_ENV: &str = "SIGO_AUTOMATION_TOKEN";

/// Optional file path backing the test-mode isolated keychain across app restarts.
pub const TEST_KEYCHAIN_FILE_ENV: &str = "SIGO_TEST_KEYCHAIN_FILE";

/// Automation server setup and transport errors.
#[derive(Debug, Error)]
pub enum AutomationError {
    /// Failed to bind or clean up the Unix domain socket.
    #[error("automation socket error at {path}: {source}")]
    Socket {
        /// Socket filesystem path.
        path: PathBuf,
        /// Underlying I/O error.
        source: std::io::Error,
    },
}

/// Capabilities advertised by `automation.health`.
const CAPABILITIES: &[&str] = &[
    "workbench.snapshot",
    "workbench.dispatchIntent",
    "pane.gridText",
    "webview.eval",
    "test.keychain",
    "test.externalUrls",
    "test.deepLink",
    "test.loginItem",
    "test.quitDialog",
    "test.tray",
    "test.motion",
    "updater",
    "app.quit",
];

#[derive(Debug, Deserialize)]
struct RpcRequest {
    jsonrpc: String,
    #[serde(default)]
    id: Value,
    method: String,
    #[serde(default)]
    params: Value,
    #[serde(default)]
    token: Option<String>,
}

#[derive(Debug, Serialize)]
struct RpcResponse {
    jsonrpc: &'static str,
    id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<RpcErrorObject>,
}

#[derive(Debug, Serialize)]
struct RpcErrorObject {
    code: i32,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<Value>,
}

impl RpcResponse {
    fn ok(id: Value, result: Value) -> Self {
        Self {
            jsonrpc: "2.0",
            id,
            result: Some(result),
            error: None,
        }
    }

    fn err(id: Value, code: i32, message: impl Into<String>, data: Option<Value>) -> Self {
        Self {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(RpcErrorObject {
                code,
                message: message.into(),
                data,
            }),
        }
    }
}

/// Starts the automation Unix-socket listener if `SIGO_AUTOMATION_SOCKET` is set.
pub fn start_from_env(
    runtime: &ShellRuntime,
    store: ShellStore,
    updater: UpdaterStore,
) -> Result<Option<PathBuf>, AutomationError> {
    let Some(raw) = std::env::var_os(AUTOMATION_SOCKET_ENV) else {
        return Ok(None);
    };
    let path = PathBuf::from(raw);
    if path.as_os_str().is_empty() {
        return Ok(None);
    }
    let token = std::env::var(AUTOMATION_TOKEN_ENV)
        .ok()
        .filter(|value| !value.is_empty());
    load_test_keychain_if_configured(&store);
    start_on_socket(runtime, store, updater, path.clone(), token)?;
    Ok(Some(path))
}

/// Starts the automation JSON-RPC server on `socket_path` using the owned Tokio runtime.
#[cfg(unix)]
pub fn start_on_socket(
    runtime: &ShellRuntime,
    store: ShellStore,
    updater: UpdaterStore,
    socket_path: PathBuf,
    expected_token: Option<String>,
) -> Result<(), AutomationError> {
    if let Some(parent) = socket_path.parent() {
        std::fs::create_dir_all(parent).map_err(|source| AutomationError::Socket {
            path: socket_path.clone(),
            source,
        })?;
    }
    if socket_path.exists() {
        std::fs::remove_file(&socket_path).map_err(|source| AutomationError::Socket {
            path: socket_path.clone(),
            source,
        })?;
    }

    let listener = {
        let _guard = runtime.handle().enter();
        UnixListener::bind(&socket_path).map_err(|source| AutomationError::Socket {
            path: socket_path.clone(),
            source,
        })?
    };

    if let Err(err) = std::fs::set_permissions(&socket_path, std::fs::Permissions::from_mode(0o600))
    {
        tracing::warn!(error = %err, path = %socket_path.display(), "failed to restrict automation socket permissions");
    }

    let shutdown = runtime.shutdown_token();
    let cleanup_path = socket_path;
    let handle = runtime.handle();
    runtime.spawn_tracked(async move {
        accept_loop(listener, store, updater, expected_token, shutdown, handle).await;
        let _ = std::fs::remove_file(&cleanup_path);
    });
    Ok(())
}

#[cfg(not(unix))]
pub fn start_on_socket(
    _runtime: &ShellRuntime,
    _store: ShellStore,
    _updater: UpdaterStore,
    socket_path: PathBuf,
    _expected_token: Option<String>,
) -> Result<(), AutomationError> {
    Err(AutomationError::Socket {
        path: socket_path,
        source: std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "automation Unix domain socket requires a Unix platform",
        ),
    })
}

#[cfg(unix)]
async fn accept_loop(
    listener: UnixListener,
    store: ShellStore,
    updater: UpdaterStore,
    expected_token: Option<String>,
    shutdown: CancellationToken,
    _handle: tokio::runtime::Handle,
) {
    let conn_tracker = tokio_util::task::TaskTracker::new();
    loop {
        tokio::select! {
            () = shutdown.cancelled() => break,
            accepted = listener.accept() => {
                match accepted {
                    Ok((stream, _addr)) => {
                        let store_clone = store.clone();
                        let updater_clone = updater.clone();
                        let token_clone = expected_token.clone();
                        let shutdown_clone = shutdown.clone();
                        let conn_tracker_clone = conn_tracker.clone();
                        drop(conn_tracker.spawn(async move {
                            handle_connection(
                                stream,
                                store_clone,
                                updater_clone,
                                conn_tracker_clone,
                                token_clone,
                                shutdown_clone,
                            )
                            .await;
                        }));
                    }
                    Err(err) => {
                        tracing::warn!(error = %err, "automation listener accept error");
                    }
                }
            }
        }
    }
    conn_tracker.close();
    conn_tracker.wait().await;
}

#[cfg(unix)]
async fn handle_connection(
    stream: UnixStream,
    store: ShellStore,
    updater: UpdaterStore,
    tracker: tokio_util::task::TaskTracker,
    expected_token: Option<String>,
    shutdown: CancellationToken,
) {
    let (reader, mut writer) = stream.into_split();
    let mut lines = BufReader::new(reader).lines();
    loop {
        let next_line = tokio::select! {
            () = shutdown.cancelled() => break,
            line = lines.next_line() => line,
        };
        let Ok(Some(line)) = next_line else {
            break;
        };
        if line.trim().is_empty() {
            continue;
        }
        let response = dispatch_rpc_line(&line, &store, &updater, &tracker, expected_token.as_deref());
        let Ok(mut payload) = serde_json::to_string(&response) else {
            break;
        };
        payload.push('\n');
        if writer.write_all(payload.as_bytes()).await.is_err() {
            break;
        }
        if writer.flush().await.is_err() {
            break;
        }
    }
}

fn dispatch_rpc_line(
    line: &str,
    store: &ShellStore,
    updater: &UpdaterStore,
    tracker: &tokio_util::task::TaskTracker,
    expected_token: Option<&str>,
) -> RpcResponse {
    let request: RpcRequest = match serde_json::from_str(line) {
        Ok(req) => req,
        Err(err) => {
            return RpcResponse::err(Value::Null, -32700, format!("parse error: {err}"), None);
        }
    };
    if request.jsonrpc != "2.0" {
        return RpcResponse::err(request.id, -32600, "jsonrpc must be \"2.0\"", None);
    }
    if let Some(expected) = expected_token
        && request.token.as_deref() != Some(expected)
    {
        return RpcResponse::err(request.id, -32001, "unauthorized automation request", None);
    }
    dispatch_method(request.id, &request.method, request.params, store, updater, tracker)
}

fn dispatch_method(
    id: Value,
    method: &str,
    params: Value,
    store: &ShellStore,
    updater: &UpdaterStore,
    tracker: &tokio_util::task::TaskTracker,
) -> RpcResponse {
    match method {
        "automation.health" => handle_health(id, store),
        "workbench.snapshot" => match store.snapshot() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, err),
        },
        "workbench.dispatchIntent" => handle_dispatch_intent(id, params, store),
        "pane.gridText" => handle_pane_grid_text(id, params, store),
        "webview.eval" => handle_webview_eval(id, params, store),
        "test.keychain.get" => handle_keychain_get(id, params, store),
        "test.keychain.set" => handle_keychain_set(id, params, store),
        "test.keychain.delete" => handle_keychain_delete(id, params, store),
        "test.keychain.list" => handle_keychain_list(id, store),
        "test.externalUrls.list" => match store.with_hooks(|h| h.opened_urls.clone()) {
            Ok(urls) => RpcResponse::ok(id, json!({ "urls": urls })),
            Err(err) => rpc_shell_error(id, err),
        },
        "test.externalUrls.clear" => match store.with_hooks_mut(|h| h.opened_urls.clear()) {
            Ok(()) => RpcResponse::ok(id, json!({ "ok": true })),
            Err(err) => rpc_shell_error(id, err),
        },
        "test.deepLink.inject" => handle_inject_deep_link(id, params, store),
        "test.loginItem.get" => match store.snapshot() {
            Ok(snapshot) => RpcResponse::ok(id, json!({ "openAtLogin": snapshot.open_at_login })),
            Err(err) => rpc_shell_error(id, err),
        },
        "test.loginItem.set" => handle_set_login_item(id, params, store),
        "test.quitDialog.list" => match store.with_hooks(|h| h.quit_dialogs.clone()) {
            Ok(dialogs) => RpcResponse::ok(id, json!({ "dialogs": dialogs })),
            Err(err) => rpc_shell_error(id, err),
        },
        "test.quitDialog.answer" => handle_answer_quit_dialog(id, params, store),
        "test.tray.snapshot" => match store.with_hooks(|h| h.tray.clone()) {
            Ok(tray) => RpcResponse::ok(id, json!(tray)),
            Err(err) => rpc_shell_error(id, err),
        },
        "test.tray.click" => handle_tray_click(id, params, store, updater, tracker),
        "test.motion.setReduced" => handle_set_reduced_motion(id, params, store),
        "updater.snapshot" => match updater.snapshot() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_updater_error(id, err),
        },
        "updater.check" => handle_updater_check(id, params, updater, tracker),
        "updater.download" => handle_updater_download(id, updater, tracker),
        "updater.install" => handle_updater_install(id, params, updater),
        "updater.dismiss" => handle_updater_dismiss(id, params, updater),
        "updater.setAutoCheck" => handle_updater_set_auto_check(id, params, updater),
        "updater.clearComplete" => match updater.clear_update_complete() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_updater_error(id, err),
        },
        "updater.openReleaseNotes" => match updater.open_release_notes() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_updater_error(id, err),
        },
        "updater.openDownloadUrl" => match updater.open_download_url() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_updater_error(id, err),
        },
        "updater.recordWindowContext" => handle_updater_record_context(id, params, updater),
        "updater.restoredHandoff" => match updater.restored_handoff() {
            Ok(handoff) => RpcResponse::ok(id, json!({ "handoff": handoff })),
            Err(err) => rpc_updater_error(id, err),
        },
        "updater.setInstallBehavior" => handle_updater_set_install_behavior(id, params, updater),
        "updater.installAttempts" => match updater.test_install_attempts() {
            Ok(attempts) => RpcResponse::ok(id, json!({ "attempts": attempts })),
            Err(err) => rpc_updater_error(id, err),
        },
        "app.quit" => {
            store.request_app_quit();
            RpcResponse::ok(id, json!({ "ok": true }))
        }
        other => RpcResponse::err(id, -32601, format!("unknown method: {other}"), None),
    }
}

fn handle_health(id: Value, store: &ShellStore) -> RpcResponse {
    match store.snapshot() {
        Ok(snapshot) => RpcResponse::ok(
            id,
            json!({
                "protocol": AUTOMATION_PROTOCOL,
                "pid": std::process::id(),
                "appVersion": env!("CARGO_PKG_VERSION"),
                "runtimeReady": snapshot.runtime_ready,
                "signalRevision": snapshot.revision,
                "capabilities": CAPABILITIES,
            }),
        ),
        Err(err) => rpc_shell_error(id, err),
    }
}

fn handle_dispatch_intent(id: Value, params: Value, store: &ShellStore) -> RpcResponse {
    let intent_value = params.get("intent").cloned().unwrap_or(params);
    let intent: ShellIntent = match serde_json::from_value(intent_value) {
        Ok(intent) => intent,
        Err(err) => {
            return RpcResponse::err(id, -32602, format!("invalid intent: {err}"), None);
        }
    };
    match store.dispatch(intent) {
        Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
        Err(err) => rpc_shell_error(id, err),
    }
}

fn handle_pane_grid_text(id: Value, params: Value, store: &ShellStore) -> RpcResponse {
    let Some(pane_id) = params.get("paneId").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: paneId", None);
    };
    match store.pane_grid_text(pane_id) {
        Ok(grid) => RpcResponse::ok(id, json!(grid)),
        Err(err) => rpc_shell_error(id, err),
    }
}

fn handle_webview_eval(id: Value, params: Value, store: &ShellStore) -> RpcResponse {
    let Some(script) = params.get("script").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: script", None);
    };
    if script.trim().is_empty() {
        return RpcResponse::err(id, -32602, "script must not be empty", None);
    }
    match store.with_hooks(|hooks| hooks.web_surface_mounted) {
        Ok(true) => RpcResponse::ok(id, json!({ "value": Value::Null })),
        Ok(false) => rpc_shell_error(id, ShellError::WebViewNotMounted),
        Err(err) => rpc_shell_error(id, err),
    }
}

fn handle_keychain_get(id: Value, params: Value, store: &ShellStore) -> RpcResponse {
    let Some(key) = params.get("key").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: key", None);
    };
    match store.with_hooks(|hooks| hooks.test_keychain.get(key).cloned()) {
        Ok(value) => RpcResponse::ok(id, json!({ "key": key, "value": value })),
        Err(err) => rpc_shell_error(id, err),
    }
}

fn handle_keychain_set(id: Value, params: Value, store: &ShellStore) -> RpcResponse {
    let Some(key) = params.get("key").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: key", None);
    };
    let Some(value) = params.get("value").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: value", None);
    };
    match store.with_hooks_mut(|hooks| {
        hooks.test_keychain.insert(key.to_owned(), value.to_owned());
    }) {
        Ok(()) => {
            persist_test_keychain_if_configured(store);
            RpcResponse::ok(id, json!({ "ok": true }))
        }
        Err(err) => rpc_shell_error(id, err),
    }
}

fn handle_keychain_delete(id: Value, params: Value, store: &ShellStore) -> RpcResponse {
    let Some(key) = params.get("key").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: key", None);
    };
    match store.with_hooks_mut(|hooks| hooks.test_keychain.remove(key).is_some()) {
        Ok(deleted) => {
            persist_test_keychain_if_configured(store);
            RpcResponse::ok(id, json!({ "deleted": deleted }))
        }
        Err(err) => rpc_shell_error(id, err),
    }
}

fn handle_keychain_list(id: Value, store: &ShellStore) -> RpcResponse {
    match store.with_hooks(|hooks| hooks.test_keychain.keys().cloned().collect::<Vec<_>>()) {
        Ok(keys) => RpcResponse::ok(id, json!({ "keys": keys })),
        Err(err) => rpc_shell_error(id, err),
    }
}

fn handle_inject_deep_link(id: Value, params: Value, store: &ShellStore) -> RpcResponse {
    let Some(url) = params.get("url").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: url", None);
    };
    match store.dispatch(ShellIntent::InjectDeepLink {
        url: url.to_owned(),
    }) {
        Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
        Err(err) => rpc_shell_error(id, err),
    }
}

fn handle_set_login_item(id: Value, params: Value, store: &ShellStore) -> RpcResponse {
    let Some(open_at_login) = params.get("openAtLogin").and_then(Value::as_bool) else {
        return RpcResponse::err(id, -32602, "missing boolean param: openAtLogin", None);
    };
    match store.dispatch(ShellIntent::SetLoginItem { open_at_login }) {
        Ok(snapshot) => RpcResponse::ok(id, json!({ "openAtLogin": snapshot.open_at_login })),
        Err(err) => rpc_shell_error(id, err),
    }
}

fn handle_answer_quit_dialog(id: Value, params: Value, store: &ShellStore) -> RpcResponse {
    let Some(answer) = params.get("answer").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: answer", None);
    };
    if answer != "quit" && answer != "cancel" {
        return RpcResponse::err(id, -32602, "answer must be \"quit\" or \"cancel\"", None);
    }
    let result = store.with_hooks_mut(|hooks| {
        let dialog = hooks
            .quit_dialogs
            .iter_mut()
            .rev()
            .find(|d| d.answer.is_none());
        dialog.map(|record| {
            record.answer = Some(answer.to_owned());
            record.clone()
        })
    });
    match result {
        Ok(Some(record)) => {
            if answer == "quit" {
                store.request_app_quit();
            }
            RpcResponse::ok(id, json!({ "dialog": record }))
        }
        Ok(None) => RpcResponse::err(id, -32004, "no pending quit dialog", None),
        Err(err) => rpc_shell_error(id, err),
    }
}

fn handle_tray_click(
    id: Value,
    params: Value,
    store: &ShellStore,
    updater: &UpdaterStore,
    tracker: &tokio_util::task::TaskTracker,
) -> RpcResponse {
    let Some(item_id) = params.get("id").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: id", None);
    };
    if item_id == "desktop-update-action"
        && let Ok(snap) = updater.snapshot()
    {
        match snap.state.as_str() {
            "available" | "minimumVersionRequired" => {
                let _ = updater.open_download_url();
            }
            "readyToRestart" => {
                let _ = updater.install_and_restart(false);
            }
            _ => {
                let updater_clone = updater.clone();
                drop(tracker.spawn(async move {
                    let _ = updater_clone.run_check(true).await;
                }));
            }
        }
    }
    match store.dispatch(ShellIntent::TriggerTrayItem {
        id: item_id.to_owned(),
    }) {
        Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
        Err(err) => rpc_shell_error(id, err),
    }
}

fn handle_updater_check(
    id: Value,
    params: Value,
    updater: &UpdaterStore,
    tracker: &tokio_util::task::TaskTracker,
) -> RpcResponse {
    let manual = params
        .get("manual")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let updater_clone = updater.clone();
    drop(tracker.spawn(async move {
        let _ = updater_clone.run_check(manual).await;
    }));
    match updater.snapshot() {
        Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
        Err(err) => rpc_updater_error(id, err),
    }
}

fn handle_updater_download(
    id: Value,
    updater: &UpdaterStore,
    tracker: &tokio_util::task::TaskTracker,
) -> RpcResponse {
    let updater_clone = updater.clone();
    drop(tracker.spawn(async move {
        let _ = updater_clone.run_download().await;
    }));
    match updater.snapshot() {
        Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
        Err(err) => rpc_updater_error(id, err),
    }
}

fn handle_updater_install(id: Value, params: Value, updater: &UpdaterStore) -> RpcResponse {
    let silent = params
        .get("silent")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    match updater.install_and_restart(silent) {
        Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
        Err(err) => rpc_updater_error(id, err),
    }
}

fn handle_updater_dismiss(id: Value, params: Value, updater: &UpdaterStore) -> RpcResponse {
    let result = if let Some(version_value) = params.get("version") {
        let Some(version) = version_value.as_str() else {
            return rpc_updater_error(id, UpdaterError::InvalidVersion);
        };
        updater.dismiss_version(version)
    } else {
        updater.dismiss_update_prompt()
    };
    match result {
        Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
        Err(err) => rpc_updater_error(id, err),
    }
}

fn handle_updater_set_auto_check(id: Value, params: Value, updater: &UpdaterStore) -> RpcResponse {
    let Some(enabled) = params.get("enabled").and_then(Value::as_bool) else {
        return rpc_updater_error(id, UpdaterError::InvalidSetting);
    };
    match updater.set_auto_check_preference(enabled) {
        Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
        Err(err) => rpc_updater_error(id, err),
    }
}

fn handle_updater_record_context(id: Value, params: Value, updater: &UpdaterStore) -> RpcResponse {
    let Some(route) = params.get("route").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: route", None);
    };
    let Some(active_tab) = params.get("activeTab").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: activeTab", None);
    };
    let bounds = match params.get("windowBounds") {
        Some(value) if !value.is_null() => match serde_json::from_value::<WindowBounds>(value.clone())
        {
            Ok(bounds) => Some(bounds),
            Err(_) => return RpcResponse::err(id, -32602, "invalid windowBounds", None),
        },
        _ => None,
    };
    match updater.record_window_context(route.to_owned(), active_tab.to_owned(), bounds) {
        Ok(()) => RpcResponse::ok(id, json!({ "ok": true })),
        Err(err) => rpc_updater_error(id, err),
    }
}

fn handle_updater_set_install_behavior(
    id: Value,
    params: Value,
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
    match updater.set_test_install_behavior(behavior) {
        Ok(()) => RpcResponse::ok(id, json!({ "ok": true })),
        Err(err) => rpc_updater_error(id, err),
    }
}

fn rpc_updater_error(id: Value, err: UpdaterError) -> RpcResponse {
    let (code, kind) = match &err {
        UpdaterError::InvalidSetting => (-32602, "invalid_setting"),
        UpdaterError::InvalidVersion => (-32602, "invalid_version"),
        UpdaterError::InvalidUrl => (-32602, "invalid_url"),
        UpdaterError::NotReady => (-32006, "update_not_ready"),
        UpdaterError::OperationFailed(_) => (-32007, "update_failed"),
        UpdaterError::StatePoisoned => (-32000, "internal_error"),
    };
    RpcResponse::err(id, code, err.to_string(), Some(json!({ "code": kind })))
}

fn handle_set_reduced_motion(id: Value, params: Value, store: &ShellStore) -> RpcResponse {
    let Some(enabled) = params.get("enabled").and_then(Value::as_bool) else {
        return RpcResponse::err(id, -32602, "missing boolean param: enabled", None);
    };
    match store.dispatch(ShellIntent::SetReducedMotion { enabled }) {
        Ok(snapshot) => RpcResponse::ok(id, json!({ "reducedMotion": snapshot.reduced_motion })),
        Err(err) => rpc_shell_error(id, err),
    }
}

fn rpc_shell_error(id: Value, err: ShellError) -> RpcResponse {
    let (code, kind) = match &err {
        ShellError::InvalidIntent(_) | ShellError::InvalidExternalUrl(_) => {
            (-32602, "invalid_params")
        }
        ShellError::PaneNotFound(_) => (-32004, "pane_not_found"),
        ShellError::WebViewNotMounted => (-32005, "webview_not_mounted"),
        ShellError::RuntimeInit(_) | ShellError::StatePoisoned => (-32000, "internal_error"),
    };
    RpcResponse::err(id, code, err.to_string(), Some(json!({ "code": kind })))
}

fn keychain_file_path() -> Option<PathBuf> {
    std::env::var_os(TEST_KEYCHAIN_FILE_ENV)
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
}

fn load_test_keychain_if_configured(store: &ShellStore) {
    let Some(path) = keychain_file_path() else {
        return;
    };
    let Ok(text) = std::fs::read_to_string(&path) else {
        return;
    };
    let Ok(map) = serde_json::from_str::<std::collections::BTreeMap<String, String>>(&text) else {
        return;
    };
    let _ = store.with_hooks_mut(|hooks| {
        hooks.test_keychain = map;
    });
}

fn persist_test_keychain_if_configured(store: &ShellStore) {
    let Some(path) = keychain_file_path() else {
        return;
    };
    let Ok(map) = store.with_hooks(|hooks| hooks.test_keychain.clone()) else {
        return;
    };
    if let Some(parent) = Path::new(&path).parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(&map) {
        let _ = std::fs::write(&path, text);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::state::PaneGridSnapshot;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::UnixStream;

    async fn rpc_call(stream: &mut UnixStream, request: Value) -> Value {
        let mut line = serde_json::to_string(&request).unwrap();
        line.push('\n');
        stream.write_all(line.as_bytes()).await.unwrap();
        stream.flush().await.unwrap();
        let mut response = String::new();
        let mut reader = BufReader::new(stream);
        reader.read_line(&mut response).await.unwrap();
        serde_json::from_str(&response).unwrap()
    }

    #[test]
    fn automation_endpoint_handles_snapshot_intents_and_test_hooks() {
        let runtime = ShellRuntime::new().unwrap();
        let store = ShellStore::new();
        let dir = std::env::temp_dir().join(format!(
            "sigo-native-automation-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let updater = UpdaterStore::new(
            crate::updater::UpdaterConfig {
                current_version: String::from("0.1.0"),
                feed_url: String::from("https://updates.sigo.sh/nsh/stable/latest.json"),
                public_key: None,
                data_dir: dir.join("updater-data"),
                disabled: true,
                allow_loopback_http: true,
            },
            store.clone(),
        );
        let socket = dir.join("automation.sock");
        start_on_socket(
            &runtime,
            store.clone(),
            updater,
            socket.clone(),
            Some(String::from("test-secret")),
        )
        .unwrap();

        runtime.handle().block_on(async {
            let mut stream = UnixStream::connect(&socket).await.unwrap();

            // Unauthorized request fails closed.
            let unauth = rpc_call(
                &mut stream,
                json!({ "jsonrpc": "2.0", "id": 1, "method": "automation.health" }),
            )
            .await;
            assert_eq!(unauth["error"]["code"], -32001);

            // Health returns protocol and capability manifest.
            let health = rpc_call(
                &mut stream,
                json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "token": "test-secret",
                    "method": "automation.health"
                }),
            )
            .await;
            assert_eq!(health["result"]["protocol"], AUTOMATION_PROTOCOL);
            assert_eq!(health["result"]["runtimeReady"], true);

            // Dispatch intent updates reactive snapshot.
            let updated = rpc_call(
                &mut stream,
                json!({
                    "jsonrpc": "2.0",
                    "id": 3,
                    "token": "test-secret",
                    "method": "workbench.dispatchIntent",
                    "params": { "intent": { "type": "setStatusLabel", "label": "Connected" } }
                }),
            )
            .await;
            assert_eq!(updated["result"]["snapshot"]["statusLabel"], "Connected");

            // External URL rejects non-http(s) schemes and captures valid https URLs.
            let bad_url = rpc_call(
                &mut stream,
                json!({
                    "jsonrpc": "2.0",
                    "id": 4,
                    "token": "test-secret",
                    "method": "workbench.dispatchIntent",
                    "params": { "intent": { "type": "openExternal", "url": "file:///etc/passwd" } }
                }),
            )
            .await;
            assert_eq!(bad_url["error"]["code"], -32602);

            let ok_url = rpc_call(
                &mut stream,
                json!({
                    "jsonrpc": "2.0",
                    "id": 5,
                    "token": "test-secret",
                    "method": "workbench.dispatchIntent",
                    "params": { "intent": { "type": "openExternal", "url": "https://sigo.sh/docs" } }
                }),
            )
            .await;
            assert_eq!(
                ok_url["result"]["snapshot"]["lastExternalUrl"],
                "https://sigo.sh/docs"
            );

            // Keychain hook stores and retrieves secrets in memory.
            let _ = rpc_call(
                &mut stream,
                json!({
                    "jsonrpc": "2.0",
                    "id": 6,
                    "token": "test-secret",
                    "method": "test.keychain.set",
                    "params": { "key": "account-bearer", "value": "tok_123" }
                }),
            )
            .await;
            let got = rpc_call(
                &mut stream,
                json!({
                    "jsonrpc": "2.0",
                    "id": 7,
                    "token": "test-secret",
                    "method": "test.keychain.get",
                    "params": { "key": "account-bearer" }
                }),
            )
            .await;
            assert_eq!(got["result"]["value"], "tok_123");

            // Pane grid query returns structured error when unmounted and snapshot when mounted.
            let missing_pane = rpc_call(
                &mut stream,
                json!({
                    "jsonrpc": "2.0",
                    "id": 8,
                    "token": "test-secret",
                    "method": "pane.gridText",
                    "params": { "paneId": "pane-1" }
                }),
            )
            .await;
            assert_eq!(missing_pane["error"]["data"]["code"], "pane_not_found");

            store
                .set_pane_grid(PaneGridSnapshot {
                    pane_id: String::from("pane-1"),
                    cols: 80,
                    rows: 24,
                    lines: vec![String::from("$ echo ok"), String::from("ok")],
                    text: String::from("$ echo ok\nok"),
                })
                .unwrap();
            let mounted_pane = rpc_call(
                &mut stream,
                json!({
                    "jsonrpc": "2.0",
                    "id": 9,
                    "token": "test-secret",
                    "method": "pane.gridText",
                    "params": { "paneId": "pane-1" }
                }),
            )
            .await;
            assert_eq!(mounted_pane["result"]["text"], "$ echo ok\nok");

            // Web surface eval reports unmounted error cleanly in skeleton.
            let web_eval = rpc_call(
                &mut stream,
                json!({
                    "jsonrpc": "2.0",
                    "id": 10,
                    "token": "test-secret",
                    "method": "webview.eval",
                    "params": { "script": "document.title" }
                }),
            )
            .await;
            assert_eq!(web_eval["error"]["data"]["code"], "webview_not_mounted");
        });

        runtime.request_shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
