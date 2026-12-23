//! Feature-gated automation JSON-RPC 2.0 server (`sigo.automation.v1`, ADR-0087 section 7).
//!
//! Compiled ONLY when `--features automation` is enabled. Never compiled into release builds.

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sigo_account_client::ConfirmationDecision;
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
#[cfg(unix)]
use tokio::net::{UnixListener, UnixStream};
use tokio_util::sync::CancellationToken;

use crate::account::{AccountController, SensitiveActionRequest};
use crate::chat::ChatController;
use crate::computers::{ComputersManager, OpenComputerTerminalRequest};
use crate::daemon_supervisor::ComputerController;
use crate::handoff::HandoffController;
use crate::inbox::InboxController;
use crate::layout::{LayoutController, LayoutShellIntent};
use crate::menu_bar::QuitOutcome;
use crate::runtime::ShellRuntime;
use crate::scratch::ScratchController;
use crate::shortcuts::{
    DiagnosticStateUpdate, PaletteStateUpdate, RuntimeSyncPayload, ShortcutError, ShortcutKeyEvent,
    ShortcutsController,
};
use crate::state::{ShellError, ShellIntent, ShellStore};
use crate::updater::{TestInstallBehavior, UpdaterError, UpdaterStore, WindowBounds};
use crate::web_surface::WebSurfaceController;
use crate::workbench::WorkbenchManager;
use sigo_account_client::{BridgeDensityPreference, BridgeThemePreference};
use sigo_environment_client::{CoreDisconnectCause, CoreHealthEvent, CorePowerEvent};
use sigo_shell_client::{InboxTarget, TerminalTarget};
use sigo_terminal_client::HandoffTarget;

/// Protocol identifier embedded only in automation-enabled builds.
pub const AUTOMATION_PROTOCOL: &str = "sigo.automation.v1";

/// Environment variable providing the local Unix socket path for test automation.
pub const AUTOMATION_SOCKET_ENV: &str = "SIGO_AUTOMATION_SOCKET";

/// Optional bearer token environment variable checked on every JSON-RPC request when set.
pub const AUTOMATION_TOKEN_ENV: &str = "SIGO_AUTOMATION_TOKEN";

/// Optional file path backing the test-mode isolated keychain across app restarts.
pub const TEST_KEYCHAIN_FILE_ENV: &str = crate::keychain::TEST_KEYCHAIN_FILE_ENV;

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
    "layout.snapshot",
    "layout.dispatchIntent",
    "layout.clipboard",
    "pane.gridText",
    "pane.metrics",
    "pane.interactions",
    "test.clipboard",
    #[cfg(target_os = "macos")]
    "test.window.keyDown",
    #[cfg(target_os = "macos")]
    "test.applicationMenu.item",
    #[cfg(target_os = "macos")]
    "test.window.clickTerminal",
    #[cfg(target_os = "macos")]
    "test.ui",
    #[cfg(target_os = "macos")]
    "test.window.clickElement",
    #[cfg(target_os = "macos")]
    "test.window.pressKey",
    "test.window.clickWebPage",
    #[cfg(target_os = "macos")]
    "test.window.elementText",
    "files",
    "sidebarChrome",
    #[cfg(target_os = "macos")]
    "test.window.elementLabel",
    #[cfg(target_os = "macos")]
    "test.window.paste",
    "pane.ime",
    "glyphCache.stats",
    "daemon.hello",
    "daemon.status",
    "daemon.diagnostics",
    "daemon.catalog",
    "daemon.socketInfo",
    "daemon.prepareRestart",
    "daemon.processInfo",
    "daemon.hostStatus",
    "computer.snapshot",
    "computer.lifecycle",
    "core.management",
    "core.power",
    "webview.eval",
    "webview.state",
    "livePreview.snapshot",
    "webview.processId",
    "webview.pageZoom",
    "webview.tabs",
    "webview.focus",
    "webview.appearance",
    "webview.explainerPeek",
    "account.snapshot",
    "account.signIn",
    "account.signOut",
    "account.mintJwt",
    "account.sensitiveAction",
    "account.bridgeFrame",
    "computers",
    "devices",
    "test.keychain",
    "test.externalUrls",
    "test.localFiles",
    "test.openPanel",
    "test.deepLink",
    "test.loginItem",
    "test.quitDialog",
    "test.confirmDialog",
    "test.menu",
    "test.alert",
    "test.tray",
    "test.runtimeMetrics",
    "test.motion",
    "updater",
    "shortcuts",
    "scratch",
    "window.placement",
    "window.lifecycle",
    "window.minimize",
    "window.restore",
    "window.setForeground",
    "window.settingsSnapshot",
    "window.setSize",
    "window.screenshot",
    "chat",
    "inbox",
    "handoff",
    "presence",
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

#[derive(Clone)]
struct AutomationDeps {
    store: ShellStore,
    workbench: WorkbenchManager,
    layout: LayoutController,
    chat: ChatController,
    account: AccountController,
    computers: ComputersManager,
    updater: UpdaterStore,
    computer: ComputerController,
    shortcuts: ShortcutsController,
    scratch: ScratchController,
    inbox: InboxController,
    handoff: HandoffController,
    web_surface: WebSurfaceController,
}

/// Starts the automation Unix-socket listener if `SIGO_AUTOMATION_SOCKET` is set.
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub fn start_from_env(
    runtime: &ShellRuntime,
    store: ShellStore,
    workbench: WorkbenchManager,
    layout: LayoutController,
    chat: ChatController,
    account: AccountController,
    computers: ComputersManager,
    updater: UpdaterStore,
    computer: ComputerController,
    shortcuts: ShortcutsController,
    scratch: ScratchController,
    inbox: InboxController,
    handoff: HandoffController,
    web_surface: WebSurfaceController,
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
    start_on_socket(
        runtime,
        store,
        workbench,
        layout,
        chat,
        account,
        computers,
        updater,
        computer,
        shortcuts,
        scratch,
        inbox,
        handoff,
        web_surface,
        path.clone(),
        token,
    )?;
    Ok(Some(path))
}

/// Starts the automation JSON-RPC server on `socket_path` using the owned Tokio runtime.
#[cfg(unix)]
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub fn start_on_socket(
    runtime: &ShellRuntime,
    store: ShellStore,
    workbench: WorkbenchManager,
    layout: LayoutController,
    chat: ChatController,
    account: AccountController,
    computers: ComputersManager,
    updater: UpdaterStore,
    computer: ComputerController,
    shortcuts: ShortcutsController,
    scratch: ScratchController,
    inbox: InboxController,
    handoff: HandoffController,
    web_surface: WebSurfaceController,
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
    let deps = AutomationDeps {
        store,
        workbench,
        layout,
        chat,
        account,
        computers,
        updater,
        computer,
        shortcuts,
        scratch,
        inbox,
        handoff,
        web_surface,
    };
    runtime.spawn_tracked(async move {
        accept_loop(listener, deps, expected_token, shutdown).await;
        let _ = std::fs::remove_file(&cleanup_path);
    });
    Ok(())
}

#[cfg(not(unix))]
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub fn start_on_socket(
    _runtime: &ShellRuntime,
    _store: ShellStore,
    _workbench: WorkbenchManager,
    _layout: LayoutController,
    _chat: ChatController,
    _account: AccountController,
    _computers: ComputersManager,
    _updater: UpdaterStore,
    _computer: ComputerController,
    _shortcuts: ShortcutsController,
    _scratch: ScratchController,
    _inbox: InboxController,
    _handoff: HandoffController,
    _web_surface: WebSurfaceController,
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
    deps: AutomationDeps,
    expected_token: Option<String>,
    shutdown: CancellationToken,
) {
    let conn_tracker = tokio_util::task::TaskTracker::new();
    loop {
        tokio::select! {
            () = shutdown.cancelled() => break,
            accepted = listener.accept() => {
                match accepted {
                    Ok((stream, _addr)) => {
                        let deps_clone = deps.clone();
                        let token_clone = expected_token.clone();
                        let shutdown_clone = shutdown.clone();
                        let conn_tracker_clone = conn_tracker.clone();
                        drop(conn_tracker.spawn(async move {
                            Box::pin(handle_connection(
                                stream,
                                deps_clone,
                                conn_tracker_clone,
                                token_clone,
                                shutdown_clone,
                            ))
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
    deps: AutomationDeps,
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
        let response = Box::pin(dispatch_rpc_line(
            &line,
            &deps,
            &tracker,
            expected_token.as_deref(),
        ))
        .await;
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

async fn dispatch_rpc_line(
    line: &str,
    deps: &AutomationDeps,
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
    Box::pin(dispatch_method(
        request.id,
        &request.method,
        request.params,
        deps,
        tracker,
    ))
    .await
}

async fn dispatch_method(
    id: Value,
    method: &str,
    params: Value,
    deps: &AutomationDeps,
    tracker: &tokio_util::task::TaskTracker,
) -> RpcResponse {
    let store = &deps.store;
    let workbench = &deps.workbench;
    let layout = &deps.layout;
    let account = &deps.account;
    let computers = &deps.computers;
    let updater = &deps.updater;
    let computer = &deps.computer;
    let shortcuts = &deps.shortcuts;
    let scratch = &deps.scratch;
    let inbox = &deps.inbox;
    let handoff = &deps.handoff;
    let web_surface = &deps.web_surface;
    match method {
        "automation.health" => handle_health(id, store),
        "workbench.snapshot" => {
            if workbench.local_environment().is_some() {
                let _ = workbench.sync_store_snapshot();
            }
            match store.snapshot() {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "workbench.dispatchIntent" => handle_dispatch_intent(id, params, workbench).await,
        "workbench.leaveTerminalView" => match workbench.leave_terminal_view() {
            Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
            Err(err) => rpc_shell_error(id, &err),
        },
        "pane.takeControl" => {
            let Some(pane_id) = params.get("paneId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: paneId", None);
            };
            match workbench.take_control_pane(pane_id) {
                Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "inbox.snapshot" => RpcResponse::ok(id, json!(inbox.snapshot())),
        "inbox.sidebar" => RpcResponse::ok(id, json!(inbox.sidebar())),
        "inbox.refresh" => match inbox.refresh_async().await {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "inbox.nextNeedsYou" => match inbox.next_needs_you_async().await {
            Ok(result) => RpcResponse::ok(
                id,
                json!({
                    "result": result,
                    "inbox": inbox.snapshot(),
                    "layout": layout.snapshot(),
                }),
            ),
            Err(err) => rpc_shell_error(id, &err),
        },
        "inbox.openEntry" => {
            let Ok(target) = serde_json::from_value::<InboxTarget>(
                params.get("target").cloned().unwrap_or_default(),
            ) else {
                return RpcResponse::err(id, -32602, "expected an Inbox target", None);
            };
            match inbox.open_target_async(&target).await {
                Ok(result) => RpcResponse::ok(
                    id,
                    json!({
                        "result": result,
                        "inbox": inbox.snapshot(),
                        "layout": layout.snapshot(),
                    }),
                ),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "inbox.markTerminal" => {
            let Ok(target) = serde_json::from_value::<TerminalTarget>(
                params.get("target").cloned().unwrap_or_default(),
            ) else {
                return RpcResponse::err(id, -32602, "expected a terminal target", None);
            };
            let Some(action) = params.get("action").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: action", None);
            };
            match inbox.mark_terminal_async(&target, action).await {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "inbox.toggleCollapsed" => RpcResponse::ok(id, json!(inbox.toggle_collapsed())),
        "inbox.toggleGroup" => {
            let Some(group) = params.get("group").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: group", None);
            };
            RpcResponse::ok(id, json!(inbox.toggle_group(group)))
        }
        "handoff.state" => RpcResponse::ok(id, json!(handoff.snapshot())),
        "handoff.reportFocus" => {
            let at_ms = params.get("atMs").and_then(Value::as_u64);
            let target = match (
                params.get("coreId").and_then(Value::as_str),
                params.get("terminalId").and_then(Value::as_str),
            ) {
                (Some(core_id), Some(terminal_id))
                    if !core_id.is_empty() && !terminal_id.is_empty() =>
                {
                    let title = params
                        .get("title")
                        .and_then(Value::as_str)
                        .unwrap_or(terminal_id)
                        .to_owned();
                    Some(HandoffTarget {
                        core_id: core_id.to_owned(),
                        terminal_id: terminal_id.to_owned(),
                        title,
                    })
                }
                _ => None,
            };
            let state = handoff.report_focus_async(target, at_ms).await;
            RpcResponse::ok(id, json!(state))
        }
        "handoff.lockScreen" => {
            let at_ms = params.get("atMs").and_then(Value::as_u64);
            let state = handoff.lock_screen_async(at_ms).await;
            RpcResponse::ok(id, json!(state))
        }
        "handoff.unlockScreen" => {
            let at_ms = params.get("atMs").and_then(Value::as_u64);
            let state = handoff.unlock_screen_async(at_ms).await;
            RpcResponse::ok(id, json!(state))
        }
        "handoff.reportRemoteOpened" => {
            let core_id = params.get("coreId").and_then(Value::as_str).unwrap_or("");
            let terminal_id = params
                .get("terminalId")
                .and_then(Value::as_str)
                .unwrap_or("");
            let state = handoff.report_remote_opened(core_id, terminal_id);
            RpcResponse::ok(id, json!(state))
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
        "daemon.hello" => match workbench.daemon_hello().await {
            Ok(info) => RpcResponse::ok(id, WorkbenchManager::hello_to_json(&info)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "daemon.status" => match workbench.daemon_status().await {
            Ok(status) => RpcResponse::ok(id, WorkbenchManager::status_to_json(&status)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "daemon.diagnostics" => match workbench.daemon_diagnostics().await {
            Ok(diag) => RpcResponse::ok(id, WorkbenchManager::diagnostics_to_json(&diag)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "daemon.catalog" => match workbench.daemon_catalog().await {
            Ok(catalog) => RpcResponse::ok(id, WorkbenchManager::catalog_to_json(&catalog)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "daemon.socketInfo" => match workbench.daemon_socket_info() {
            Ok(ep) => RpcResponse::ok(
                id,
                json!({
                    "path": ep.path.to_string_lossy(),
                    "isFallback": ep.is_fallback,
                }),
            ),
            Err(err) => rpc_shell_error(id, &err),
        },
        "daemon.prepareRestart" => {
            let next_executable = params
                .get("nextExecutable")
                .and_then(Value::as_str)
                .map(str::to_owned);
            match computer.prepare_restart(next_executable).await {
                Ok(info) => RpcResponse::ok(
                    id,
                    json!({
                        "newPid": info.new_pid,
                        "transferredStreams": info.transferred_streams,
                        "listenerInherited": info.listener_inherited,
                    }),
                ),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "daemon.processInfo" => RpcResponse::ok(id, json!(computer.process_info())),
        "daemon.hostStatus" => match computer.get_host_daemon_status().await {
            Ok(status) => RpcResponse::ok(
                id,
                json!({
                    "host": status.host,
                    "pid": status.pid,
                    "startedAtMs": status.started_at_ms,
                    "appVersion": status.app_version,
                }),
            ),
            Err(err) => rpc_shell_error(id, &err),
        },
        "computer.snapshot" => RpcResponse::ok(id, json!(computer.snapshot())),
        "computer.updateComputer" => match computer.update_computer().await {
            Ok(snap) => RpcResponse::ok(id, json!(snap)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "computer.sync" => match computer.sync_from_environment().await {
            Ok(snap) => RpcResponse::ok(id, json!(snap)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "computer.degraded" => {
            let modules: Vec<Value> = computer
                .degraded_modules()
                .into_iter()
                .map(|m| {
                    json!({
                        "module": m.module,
                        "code": m.code,
                        "message": m.message,
                        "recoveryAction": m.recovery_action,
                    })
                })
                .collect();
            RpcResponse::ok(id, json!({ "modules": modules }))
        }
        "computer.interruptionNotices" => {
            RpcResponse::ok(id, json!({ "notices": computer.interruption_notices() }))
        }
        "computer.clearInterruptionNotices" => {
            computer.clear_interruption_notices();
            RpcResponse::ok(id, json!({ "ok": true }))
        }
        "computer.goOffline" => match computer.go_offline().await {
            Ok(snap) => RpcResponse::ok(id, json!(snap)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "computer.goOnline" => match computer.go_online().await {
            Ok(snap) => RpcResponse::ok(id, json!(snap)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "computer.removeSigo" => match computer.remove_sigo().await {
            Ok(snap) => RpcResponse::ok(id, json!(snap)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "computer.retry" => match computer.retry_connection().await {
            Ok(snap) => RpcResponse::ok(id, json!(snap)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "computer.activateWindow" => RpcResponse::ok(id, json!(computer.activate_window())),
        "computer.closeWindow" => RpcResponse::ok(id, json!(computer.close_window())),
        "core.localEnvironment" => match computer.get_local_environment().await {
            Ok(env_info) => {
                RpcResponse::ok(id, json!({ "id": env_info.id, "name": env_info.name }))
            }
            Err(err) => rpc_shell_error(id, &err),
        },
        "core.state" => match computer.get_core_state().await {
            Ok(state) => RpcResponse::ok(
                id,
                json!({
                    "current": {
                        "source": {
                            "kind": state.current.source.kind,
                            "sockets": state.current.source.sockets,
                        },
                        "state": state.current.state,
                        "coreIds": state.current.core_ids,
                    },
                    "candidates": state.candidates.into_iter().map(|c| json!({
                        "socket": c.socket,
                        "state": c.state,
                        "coreId": c.core_id,
                        "terminals": c.terminals,
                    })).collect::<Vec<_>>(),
                }),
            ),
            Err(err) => rpc_shell_error(id, &err),
        },
        "core.select" => {
            let Some(socket) = params.get("socket").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: socket", None);
            };
            match computer.select_core(socket).await {
                Ok(outcome) => RpcResponse::ok(id, json!({ "outcome": outcome.label() })),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "core.log" => match computer.get_core_log().await {
            Ok(entries) => RpcResponse::ok(
                id,
                json!({ "entries": crate::core_log::core_log_entries(entries) }),
            ),
            Err(err) => rpc_shell_error(id, &err),
        },
        "core.power" => {
            let event_str = params.get("event").and_then(Value::as_str).unwrap_or("");
            let event = match event_str {
                "suspend" => CorePowerEvent::Suspend,
                "resume" => CorePowerEvent::Resume,
                _ => {
                    return RpcResponse::err(
                        id,
                        -32602,
                        "event must be \"suspend\" or \"resume\"",
                        None,
                    );
                }
            };
            let at_ms = params.get("atMs").and_then(Value::as_i64);
            match computer.report_power(event, at_ms).await {
                Ok(report) => RpcResponse::ok(
                    id,
                    json!({ "ok": report.ok, "state": report.state.label() }),
                ),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "core.advanceEvent" => {
            let kind = params.get("event").and_then(Value::as_str).unwrap_or("");
            let core_event = match kind {
                "disconnect" => CoreHealthEvent::CoreDisconnected {
                    cause: CoreDisconnectCause::CoreUnreachable,
                },
                "tick" => CoreHealthEvent::Tick,
                "retry" => CoreHealthEvent::RetryRequested,
                "reachable" => CoreHealthEvent::CoreReachable,
                "notFound" => CoreHealthEvent::CoreNotFound,
                "directoryTimeout" => CoreHealthEvent::DirectoryTimeout,
                "directoryRecovered" => CoreHealthEvent::DirectoryRecovered,
                _ => {
                    return RpcResponse::err(id, -32602, "unknown core health event", None);
                }
            };
            match computer.advance_core_health_event(core_event).await {
                Ok(snap) => RpcResponse::ok(id, json!(snap)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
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
            let tab_id = params
                .get("tabId")
                .and_then(Value::as_str)
                .map(str::to_owned);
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
            let Some(tab_id) = params.get("tabId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: tabId", None);
            };
            RpcResponse::ok(id, json!(web_surface.select_tab(tab_id)))
        }
        "webview.closeTab" => {
            let Some(tab_id) = params.get("tabId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: tabId", None);
            };
            RpcResponse::ok(id, json!(web_surface.close_tab(tab_id)))
        }
        "webview.hide" => RpcResponse::ok(id, json!(web_surface.hide())),
        "webview.openExplainerPeek" => {
            let route = params
                .get("route")
                .and_then(Value::as_str)
                .unwrap_or("/?explainers=list")
                .to_owned();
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
                let pane_id = params
                    .get("paneId")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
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
        "account.snapshot" => RpcResponse::ok(id, json!(account.snapshot())),
        "account.signIn" => handle_account_sign_in(id, account).await,
        "account.openBrowserAgain" => match account.open_browser_again().await {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "account.cancelSignIn" => RpcResponse::ok(id, json!(account.cancel_sign_in().await)),
        "account.signOut" => {
            let reason = params
                .get("reason")
                .and_then(Value::as_str)
                .unwrap_or("user_action");
            match account.sign_out(reason).await {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "account.mintJwt" => {
            let force_refresh = params
                .get("forceRefresh")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            match account.mint_account_jwt(force_refresh).await {
                Ok(jwt) => RpcResponse::ok(id, json!(jwt)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "account.sensitiveAction" => handle_account_sensitive_action(id, params, account).await,
        "account.bridgeFrame" => handle_account_bridge_frame(id, params, account).await,
        "account.signOutEvents" => {
            RpcResponse::ok(id, json!({ "events": account.sign_out_events() }))
        }
        "account.refreshLinkedNotice" => {
            RpcResponse::ok(id, json!(account.refresh_linked_notice().await))
        }
        "account.switchServiceOrigin" => {
            let Some(address) = params.get("address").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: address", None);
            };
            match account.switch_service_origin(address).await {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "account.useOfficialServer" => match account.use_official_service().await {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "account.clearServiceSwitchError" => {
            RpcResponse::ok(id, json!(account.clear_service_switch_error()))
        }
        "computers.snapshot" => RpcResponse::ok(id, json!(computers.snapshot())),
        "computers.refresh" => match computers.refresh_computers().await {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "computers.linkLocalDaemon" => match computers.link_local_daemon_if_available().await {
            Ok(linked) => RpcResponse::ok(id, json!({ "linked": linked })),
            Err(err) => rpc_shell_error(id, &err),
        },
        "computers.retry" => {
            let Some(env_id) = params.get("environmentId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: environmentId", None);
            };
            match computers.retry_computer(env_id).await {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.poll" => {
            let Some(env_id) = params.get("environmentId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: environmentId", None);
            };
            match computers.poll_computer(env_id).await {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.openTerminal" => {
            let req: OpenComputerTerminalRequest = match serde_json::from_value(params) {
                Ok(req) => req,
                Err(err) => {
                    return RpcResponse::err(
                        id,
                        -32602,
                        format!("invalid openTerminal params: {err}"),
                        None,
                    );
                }
            };
            match computers.open_terminal(req).await {
                Ok(res) => RpcResponse::ok(id, json!(res)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.sendInput" => {
            let Some(env_id) = params.get("environmentId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: environmentId", None);
            };
            let Some(pane_id) = params.get("paneId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: paneId", None);
            };
            let Some(text) = params.get("text").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: text", None);
            };
            match computers.send_pane_input(env_id, pane_id, text) {
                Ok(bytes) => RpcResponse::ok(id, json!({ "bytes": bytes })),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.sendKey" => {
            let Some(env_id) = params.get("environmentId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: environmentId", None);
            };
            let Some(pane_id) = params.get("paneId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: paneId", None);
            };
            let Some(code) = params.get("code").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: code", None);
            };
            let text = params.get("text").and_then(Value::as_str);
            let Ok(mods) = params
                .get("mods")
                .and_then(Value::as_u64)
                .map(u16::try_from)
                .transpose()
            else {
                return RpcResponse::err(id, -32602, "param out of range: mods", None);
            };
            match computers.send_pane_key(env_id, pane_id, code, text, mods) {
                Ok(bytes) => RpcResponse::ok(id, json!({ "bytes": bytes })),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.pasteImage" => {
            let Some(env_id) = params.get("environmentId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: environmentId", None);
            };
            let Some(pane_id) = params.get("paneId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: paneId", None);
            };
            let mime_type = params
                .get("mimeType")
                .and_then(Value::as_str)
                .unwrap_or("image/png");
            let Some(data_b64) = params.get("dataBase64").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: dataBase64", None);
            };
            let bracketed = params
                .get("bracketed")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            match computers
                .paste_pane_image(env_id, pane_id, mime_type, data_b64, bracketed)
                .await
            {
                Ok(result) => RpcResponse::ok(id, json!({ "result": result })),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.paneGridText" => {
            let Some(env_id) = params.get("environmentId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: environmentId", None);
            };
            let Some(pane_id) = params.get("paneId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: paneId", None);
            };
            match computers.pane_grid_text(env_id, pane_id) {
                Ok(grid) => RpcResponse::ok(id, json!(grid)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.paneMetrics" => {
            let Some(env_id) = params.get("environmentId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: environmentId", None);
            };
            let Some(pane_id) = params.get("paneId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: paneId", None);
            };
            match computers.pane_metrics(env_id, pane_id) {
                Ok(metrics) => RpcResponse::ok(id, json!(metrics)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.createTerminal" => {
            let Some(env_id) = params.get("environmentId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: environmentId", None);
            };
            let core_id = params
                .get("coreId")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let space_id = params
                .get("spaceId")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let space_name = params
                .get("spaceName")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let folder = params
                .get("folder")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let worktree = params
                .get("worktree")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let command = params
                .get("command")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let name = params
                .get("name")
                .and_then(Value::as_str)
                .map(str::to_owned);
            match computers
                .create_terminal_on_computer(
                    env_id, core_id, space_id, space_name, folder, worktree, command, name,
                )
                .await
            {
                Ok(result) => RpcResponse::ok(id, result),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.renameSpace" => {
            let Some(env_id) = params.get("environmentId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: environmentId", None);
            };
            let Some(space_id) = params.get("spaceId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: spaceId", None);
            };
            let Some(name) = params.get("name").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: name", None);
            };
            let core_id = params
                .get("coreId")
                .and_then(Value::as_str)
                .map(str::to_owned);
            match computers
                .rename_space_on_computer(env_id, core_id, space_id, name)
                .await
            {
                Ok(result) => RpcResponse::ok(id, result),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.requestRemove" => {
            let Some(env_id) = params.get("environmentId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: environmentId", None);
            };
            match computers.request_remove_computer(env_id) {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.cancelRemove" => RpcResponse::ok(id, json!(computers.cancel_remove_computer())),
        "computers.confirmRemove" => {
            let env_id = params.get("environmentId").and_then(Value::as_str);
            match computers.confirm_remove_computer(env_id).await {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.historyBack" => match computers.history_back() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "computers.historyForward" => match computers.history_forward() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "devices.list" => match crate::owner_devices::list(computers).await {
            Ok(devices) => RpcResponse::ok(id, json!(devices)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "devices.revoke" => {
            let param = |name: &str| {
                params
                    .get(name)
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned()
            };
            let action = crate::owner_devices::OwnerDeviceAction::Revoke {
                device_id: param("deviceId"),
                ask_as: Some(param("name")),
            };
            match crate::owner_devices::apply(computers, account, action).await {
                Ok(done) => RpcResponse::ok(id, json!({ "done": done })),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.listDevices" => {
            let Some(env_id) = params.get("environmentId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: environmentId", None);
            };
            match computers.list_devices(env_id).await {
                Ok(info) => RpcResponse::ok(
                    id,
                    json!({
                        "policy": info.policy,
                        "currentDeviceId": info.current_device_id,
                        "approvals": info.approvals.iter().map(|a| json!({
                            "deviceId": a.device_id,
                            "name": a.name,
                            "kind": a.kind,
                            "code": a.code,
                            "expiresAtMs": a.expires_at_ms,
                        })).collect::<Vec<_>>(),
                        "devices": info.devices.iter().map(|d| json!({
                            "id": d.id,
                            "name": d.name,
                            "kind": d.kind,
                            "addedVia": d.added_via,
                            "online": d.online,
                            "confirmed": d.confirmed,
                        })).collect::<Vec<_>>(),
                        "revokedIds": info.revoked_ids,
                    }),
                ),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.approveDevice" => {
            let Some(env_id) = params.get("environmentId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: environmentId", None);
            };
            let Some(device_id) = params.get("deviceId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: deviceId", None);
            };
            let code = params.get("expectedCode").and_then(Value::as_str);
            let expires = params.get("expectedExpiresAtMs").and_then(Value::as_i64);
            match computers
                .approve_device(env_id, device_id, code, expires)
                .await
            {
                Ok(done) => RpcResponse::ok(id, json!({ "done": done })),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "computers.denyDevice" => {
            let Some(env_id) = params.get("environmentId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: environmentId", None);
            };
            let Some(device_id) = params.get("deviceId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: deviceId", None);
            };
            match computers.deny_device(env_id, device_id).await {
                Ok(done) => RpcResponse::ok(id, json!({ "done": done })),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "test.keychain.get" => handle_keychain_get(id, &params, store, account),
        "test.keychain.set" => handle_keychain_set(id, &params, store, account),
        "test.keychain.delete" => handle_keychain_delete(id, &params, store, account),
        "test.keychain.list" => handle_keychain_list(id, store, account),
        "test.externalUrls.list" => match store.with_hooks(|h| h.opened_urls.clone()) {
            Ok(urls) => RpcResponse::ok(id, json!({ "urls": urls })),
            Err(err) => rpc_shell_error(id, &err),
        },
        "test.externalUrls.clear" => match store.with_hooks_mut(|h| h.opened_urls.clear()) {
            Ok(()) => RpcResponse::ok(id, json!({ "ok": true })),
            Err(err) => rpc_shell_error(id, &err),
        },
        "test.localFiles.list" => match store.with_hooks(|h| h.local_file_opens.clone()) {
            Ok(opens) => RpcResponse::ok(id, json!({ "opens": opens })),
            Err(err) => rpc_shell_error(id, &err),
        },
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
            match computer.set_login_item_json(&raw) {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "test.quitDialog.list" => match store.with_hooks(|h| h.quit_dialogs.clone()) {
            Ok(dialogs) => RpcResponse::ok(id, json!({ "dialogs": dialogs })),
            Err(err) => rpc_shell_error(id, &err),
        },
        "test.quitDialog.setAnswer" => {
            let answer = match params.get("answer") {
                None | Some(Value::Null) => None,
                Some(Value::String(s)) if s == "quit" || s == "cancel" => Some(s.clone()),
                _ => {
                    return RpcResponse::err(
                        id,
                        -32602,
                        "answer must be \"quit\", \"cancel\", or null",
                        None,
                    );
                }
            };
            computer.menu_bar().set_default_quit_answer(answer);
            RpcResponse::ok(id, json!({ "ok": true }))
        }
        "test.quitDialog.answer" => handle_answer_quit_dialog(id, &params, store),
        "test.confirmDialog.list" => {
            RpcResponse::ok(id, json!({ "dialogs": account.confirmation().records() }))
        }
        "test.confirmDialog.setAnswer" => handle_set_confirm_answer(id, &params, account),
        "test.confirmDialog.answer" => handle_answer_confirm_dialog(id, &params, account),
        "test.menu.snapshot" => match crate::menu_probe::shared().snapshot() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "test.menu.select" => {
            let Some(item_id) = params.get("id").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "id must be a non-empty string", None);
            };
            match crate::menu_probe::shared().select(item_id) {
                Ok(request) => RpcResponse::ok(id, json!({ "ok": true, "request": request })),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "test.alert.list" => match crate::menu_probe::shared().alerts() {
            Ok(alerts) => RpcResponse::ok(id, json!({ "alerts": alerts })),
            Err(err) => rpc_shell_error(id, &err),
        },
        "test.tray.snapshot" => match store.with_hooks(|h| h.tray.clone()) {
            Ok(tray) => RpcResponse::ok(id, json!(tray)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "test.tray.click" => handle_tray_click(id, params, store, updater, computer, tracker).await,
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
        "updater.snapshot" => match updater.snapshot() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_updater_error(id, &err),
        },
        "updater.check" => handle_updater_check(id, &params, updater, tracker),
        "updater.download" => handle_updater_download(id, updater, tracker),
        "updater.install" => handle_updater_install(id, &params, updater),
        "updater.dismiss" => handle_updater_dismiss(id, &params, updater),
        "updater.setAutoCheck" => handle_updater_set_auto_check(id, &params, updater),
        "updater.clearComplete" => match updater.clear_update_complete() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_updater_error(id, &err),
        },
        "updater.openReleaseNotes" => match updater.open_release_notes() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_updater_error(id, &err),
        },
        "updater.openDownloadUrl" => match updater.open_download_url() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_updater_error(id, &err),
        },
        "updater.recordWindowContext" => handle_updater_record_context(id, &params, updater),
        "updater.restoredHandoff" => match updater.restored_handoff() {
            Ok(handoff) => RpcResponse::ok(id, json!({ "handoff": handoff })),
            Err(err) => rpc_updater_error(id, &err),
        },
        "updater.setInstallBehavior" => handle_updater_set_install_behavior(id, &params, updater),
        "updater.installAttempts" => match updater.test_install_attempts() {
            Ok(attempts) => RpcResponse::ok(id, json!({ "attempts": attempts })),
            Err(err) => rpc_updater_error(id, &err),
        },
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
            match shortcuts.save_preferences(&raw) {
                Ok(snap) => RpcResponse::ok(id, json!(snap)),
                Err(err) => rpc_shortcut_error(id, &err),
            }
        }
        "shortcuts.resetAll" => match shortcuts.reset_all_preferences() {
            Ok(snap) => RpcResponse::ok(id, json!(snap)),
            Err(err) => rpc_shortcut_error(id, &err),
        },
        "shortcuts.savePaletteMemory" => {
            let raw = params
                .get("memoryJson")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .or_else(|| params.get("memory").map(Value::to_string));
            let Some(raw) = raw else {
                return RpcResponse::err(id, -32602, "missing memoryJson param", None);
            };
            match shortcuts.save_palette_memory(&raw) {
                Ok(snap) => RpcResponse::ok(id, json!(snap)),
                Err(err) => rpc_shortcut_error(id, &err),
            }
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
            match shortcuts.save_palette_favorites(&raw) {
                Ok(snap) => RpcResponse::ok(id, json!(snap)),
                Err(err) => rpc_shortcut_error(id, &err),
            }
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
            match shortcuts.sync_runtime_bindings(payload) {
                Ok(snap) => RpcResponse::ok(id, json!(snap)),
                Err(err) => rpc_shortcut_error(id, &err),
            }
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
            RpcResponse::ok(id, json!(shortcuts.sync_palette_state(update)))
        }
        "shortcuts.openPalette" => {
            let scope = params
                .get("scope")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let restore_pane_id = params
                .get("restorePaneId")
                .and_then(Value::as_str)
                .map_or_else(|| layout.snapshot().focused_pane_id, str::to_owned);
            RpcResponse::ok(id, json!(shortcuts.open_palette(&scope, restore_pane_id)))
        }
        "shortcuts.closePalette" => RpcResponse::ok(id, json!(shortcuts.close_palette())),
        "shortcuts.setSettingsState" => {
            let open = params.get("open").and_then(Value::as_bool).unwrap_or(false);
            let section = params
                .get("section")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            RpcResponse::ok(id, json!(shortcuts.set_settings_state(open, section)))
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
            RpcResponse::ok(id, json!(shortcuts.sync_diagnostic_state(update)))
        }
        "shortcuts.recordSpaceVisit" => {
            let Some(space_id) = params.get("spaceId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: spaceId", None);
            };
            shortcuts.record_space_visit(space_id);
            RpcResponse::ok(id, json!({ "ok": true }))
        }
        "shortcuts.windowBlur" => RpcResponse::ok(id, json!(shortcuts.handle_window_blur())),
        "shortcuts.closeNewTerminalDialog" => {
            RpcResponse::ok(id, json!(shortcuts.close_new_terminal_dialog()))
        }
        "shortcuts.invokeMenuItem" => {
            let Some(item_id) = params.get("id").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: id", None);
            };
            let expected_generation = params.get("expectedGeneration").and_then(Value::as_u64);
            let expected_space_id = params.get("expectedSpaceId").and_then(Value::as_str);
            match Box::pin(shortcuts.invoke_menu_item(
                item_id,
                expected_generation,
                expected_space_id,
                layout,
                workbench,
            ))
            .await
            {
                Ok(result) => {
                    if result.executed && item_id == "toggle-scratch" {
                        let _ = scratch.toggle_and_wait().await;
                    }
                    RpcResponse::ok(id, json!(result))
                }
                Err(err) => rpc_shortcut_error(id, &err),
            }
        }
        "sidebarChrome.snapshot" => match crate::sidebar_chrome().map(|chrome| chrome.snapshot()) {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "sidebarChrome.toggleSidebar" => match crate::sidebar_chrome() {
            Ok(chrome) => {
                chrome.toggle_sidebar();
                RpcResponse::ok(id, json!(chrome.snapshot()))
            }
            Err(err) => rpc_shell_error(id, &err),
        },
        "files.snapshot" => match crate::files_snapshot() {
            Ok(snapshot) => RpcResponse::ok(id, snapshot),
            Err(err) => rpc_shell_error(id, &err),
        },
        #[cfg(target_os = "macos")]
        "test.window.elementText" => {
            let Some(test_id) = params.get("testId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "expected test ID", None);
            };
            let text = crate::appkit::view_probe::element_text(test_id.to_owned()).await;
            RpcResponse::ok(id, json!({ "text": text }))
        }
        #[cfg(target_os = "macos")]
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
        #[cfg(target_os = "macos")]
        "test.window.clickTerminal" => {
            let Some(pane_id) = params.get("paneId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "expected pane ID", None);
            };
            let coordinate = |name| {
                let value = params.get(name).and_then(Value::as_u64)?;
                u16::try_from(value).ok()
            };
            let clicked = crate::appkit::pane::automation::click_terminal(
                pane_id.to_owned(),
                coordinate("col").zip(coordinate("row")),
                crate::appkit::pane::automation::modifiers(&params),
            )
            .await;
            RpcResponse::ok(id, json!({ "clicked": clicked }))
        }
        #[cfg(target_os = "macos")]
        "test.window.clickElement" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct ClickParams {
                test_id: String,
                #[serde(default)]
                button: crate::appkit::ui_automation::MouseButton,
                /// `[x, y]` from the top left corner of the view; its center without it.
                #[serde(default)]
                at: Option<(f64, f64)>,
            }
            let params: ClickParams = match serde_json::from_value(params) {
                Ok(params) => params,
                Err(err) => {
                    return RpcResponse::err(id, -32602, format!("invalid click: {err}"), None);
                }
            };
            let clicked =
                crate::appkit::ui_automation::click(params.test_id, params.button, params.at).await;
            RpcResponse::ok(id, json!({ "clicked": clicked }))
        }
        #[cfg(target_os = "macos")]
        "test.window.pressKey" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct KeyParams {
                test_id: String,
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
        #[cfg(target_os = "macos")]
        "test.window.clickWebPage" => {
            let coordinate = |name| params.get(name).and_then(Value::as_f64);
            let Some((x, y)) = coordinate("x").zip(coordinate("y")) else {
                return RpcResponse::err(id, -32602, "expected page coordinates", None);
            };
            let clicked = crate::appkit::webview::click_page(x, y).await;
            RpcResponse::ok(id, json!({ "clicked": clicked }))
        }
        #[cfg(target_os = "macos")]
        "test.ui.visibleIds" => RpcResponse::ok(
            id,
            json!({ "ids": crate::appkit::ui_automation::visible_ids().await }),
        ),
        #[cfg(target_os = "macos")]
        "test.ui.insertText" => {
            let (Some(test_id), Some(text)) = (
                params.get("testId").and_then(Value::as_str),
                params.get("text").and_then(Value::as_str),
            ) else {
                return RpcResponse::err(id, -32602, "expected testId and text", None);
            };
            let inserted =
                crate::appkit::ui_automation::insert_text(test_id.to_owned(), text.to_owned())
                    .await;
            RpcResponse::ok(id, json!({ "inserted": inserted }))
        }
        #[cfg(target_os = "macos")]
        "test.ui.openMenu" => RpcResponse::ok(
            id,
            json!({ "items": crate::appkit::ui_automation::open_menu().await }),
        ),
        #[cfg(target_os = "macos")]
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
        #[cfg(target_os = "macos")]
        "test.window.elementLabel" => {
            let Some(test_id) = params.get("testId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "expected test ID", None);
            };
            let label = crate::appkit::ui_automation::label(test_id.to_owned()).await;
            RpcResponse::ok(id, json!({ "label": label }))
        }
        #[cfg(target_os = "macos")]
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
            let Some(test_id) = text("testId") else {
                return RpcResponse::err(id, -32602, "expected test ID", None);
            };
            let pasted = crate::appkit::pane::automation::paste(test_id.to_owned(), content).await;
            RpcResponse::ok(id, json!({ "pasted": pasted }))
        }
        #[cfg(target_os = "macos")]
        "test.window.keyDown" => {
            let window_pane = params.get("windowPaneId").and_then(Value::as_str);
            let text = params
                .get("text")
                .and_then(Value::as_str)
                .filter(|text| text.len() == 1 && text.is_ascii());
            let key_code = params
                .get("keyCode")
                .and_then(Value::as_u64)
                .and_then(|code| u16::try_from(code).ok());
            let expected_pane = params.get("expectedPaneId").and_then(Value::as_str);
            let (Some(window_pane), Some(text), Some(key_code), Some(expected_pane)) =
                (window_pane, text, key_code, expected_pane)
            else {
                return RpcResponse::err(
                    id,
                    -32602,
                    "expected window pane, ASCII key, key code, and expected pane",
                    None,
                );
            };
            let focused = crate::appkit::pane::automation::send_window_key(
                window_pane.to_owned(),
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
        "shortcuts.dispatchKey" => {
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
                && event.meta
                && !event.ctrl
                && !event.alt
                && !event.shift
                && (event.key.eq_ignore_ascii_case("enter")
                    || event.code == "Enter"
                    || event.code == "NumpadEnter");
            let scratch_snap = scratch.snapshot();
            if is_cmd_enter
                && scratch_snap.open
                && scratch_snap.phase == "ready"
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
            match shortcuts.dispatch_key_event(event, layout, workbench).await {
                Ok(outcome) => {
                    if outcome.consumed && outcome.action == "toggle-scratch" {
                        let _ = scratch.toggle_and_wait().await;
                    }
                    RpcResponse::ok(id, json!(outcome))
                }
                Err(err) => rpc_shortcut_error(id, &err),
            }
        }
        "scratch.snapshot" => RpcResponse::ok(id, json!(scratch.snapshot())),
        // Deterministic automation semantics: toggle/open wait until the request settles
        // (ready/hidden/error/core_lost/needs_space); *Now variants return immediately.
        "scratch.toggle" => match scratch.toggle_and_wait().await {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "scratch.toggleNow" => match scratch.toggle() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "scratch.open" => match scratch.open_and_wait().await {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "scratch.openNow" => match scratch.open() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "scratch.close" => RpcResponse::ok(id, json!(scratch.close())),
        "scratch.toggleZoom" => RpcResponse::ok(id, json!(scratch.toggle_zoom())),
        "scratch.setZoomed" => {
            let Some(zoomed) = params.get("zoomed").and_then(Value::as_bool) else {
                return RpcResponse::err(id, -32602, "missing boolean param: zoomed", None);
            };
            RpcResponse::ok(id, json!(scratch.set_zoomed(zoomed)))
        }
        "scratch.retry" => match scratch.retry() {
            Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "scratch.openForSpace" => {
            let Some(space_id) = params.get("spaceId").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: spaceId", None);
            };
            match scratch.open_for_space(space_id) {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "scratch.cancelSpacePicker" => RpcResponse::ok(id, json!(scratch.cancel_space_picker())),
        "scratch.dismissError" => RpcResponse::ok(id, json!(scratch.dismiss_error())),
        "scratch.openAsPane" => match scratch.open_as_pane().await {
            Ok(outcome) => RpcResponse::ok(id, json!(outcome)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "scratch.setStageGeometry" => {
            let Some(width) = params.get("width").and_then(Value::as_f64) else {
                return RpcResponse::err(id, -32602, "missing number param: width", None);
            };
            let Some(height) = params.get("height").and_then(Value::as_f64) else {
                return RpcResponse::err(id, -32602, "missing number param: height", None);
            };
            RpcResponse::ok(id, json!(scratch.set_stage_geometry(width, height)))
        }
        "scratch.setSheetHeight" => {
            let Some(height) = params.get("height").and_then(Value::as_f64) else {
                return RpcResponse::err(id, -32602, "missing number param: height", None);
            };
            RpcResponse::ok(id, json!(scratch.set_sheet_height(height)))
        }
        "scratch.setSheetSize" => {
            let Some(width) = params.get("width").and_then(Value::as_f64) else {
                return RpcResponse::err(id, -32602, "missing number param: width", None);
            };
            let Some(height) = params.get("height").and_then(Value::as_f64) else {
                return RpcResponse::err(id, -32602, "missing number param: height", None);
            };
            RpcResponse::ok(id, json!(scratch.set_sheet_size(width, height)))
        }
        "scratch.setFocus" => {
            let Some(target) = params.get("target").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: target", None);
            };
            match scratch.set_focus(target) {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "scratch.setSearchOpen" => {
            let Some(open) = params.get("open").and_then(Value::as_bool) else {
                return RpcResponse::err(id, -32602, "missing boolean param: open", None);
            };
            match scratch.set_search_open(open) {
                Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "scratch.sendInput" => {
            let Some(text) = params.get("text").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: text", None);
            };
            match scratch.send_input(text) {
                Ok(()) => RpcResponse::ok(id, json!({ "ok": true })),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "scratch.paste" => match scratch.paste_active() {
            Ok(outcome) => RpcResponse::ok(id, json!(outcome)),
            Err(err) => rpc_shell_error(id, &err),
        },
        "scratch.setHoldPaste" => {
            let hold = params.get("hold").and_then(Value::as_bool).unwrap_or(false);
            scratch.set_hold_paste(hold);
            RpcResponse::ok(
                id,
                json!({ "hold": hold, "pending": scratch.has_pending_held_paste() }),
            )
        }
        "scratch.finishHeldPaste" => {
            let Some(text) = params.get("text").and_then(Value::as_str) else {
                return RpcResponse::err(id, -32602, "missing string param: text", None);
            };
            match scratch.finish_held_paste(text.to_owned()) {
                Ok(outcome) => RpcResponse::ok(id, json!(outcome)),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        "window.settingsSnapshot" => {
            #[cfg(target_os = "macos")]
            {
                RpcResponse::ok(
                    id,
                    json!(crate::appkit::window_placement::settings_snapshot().await),
                )
            }
            #[cfg(not(target_os = "macos"))]
            {
                RpcResponse::err(
                    id,
                    -32005,
                    "window.settingsSnapshot is only available on macOS",
                    None,
                )
            }
        }
        "window.placement" => {
            #[cfg(target_os = "macos")]
            {
                let snap = crate::appkit::window_placement::placement_snapshot().await;
                RpcResponse::ok(id, json!(snap))
            }
            #[cfg(not(target_os = "macos"))]
            {
                RpcResponse::err(
                    id,
                    -32005,
                    "window.placement is only available on macOS",
                    None,
                )
            }
        }
        "window.lifecycle" => RpcResponse::ok(id, json!(workbench.window_demand().snapshot())),
        "window.close" => {
            #[cfg(target_os = "macos")]
            {
                let _ = workbench.window_demand().set_open(false);
                let snap = crate::appkit::window_placement::close_main_window().await;
                RpcResponse::ok(id, json!(snap))
            }
            #[cfg(not(target_os = "macos"))]
            {
                RpcResponse::err(id, -32005, "window.close is only available on macOS", None)
            }
        }
        "window.activate" => {
            #[cfg(target_os = "macos")]
            {
                let _ = workbench.window_demand().set_open(true);
                let snap = crate::appkit::window_placement::activate_and_center_main_window().await;
                RpcResponse::ok(id, json!(snap))
            }
            #[cfg(not(target_os = "macos"))]
            {
                RpcResponse::err(
                    id,
                    -32005,
                    "window.activate is only available on macOS",
                    None,
                )
            }
        }
        "window.minimize" => {
            #[cfg(target_os = "macos")]
            {
                let snap = crate::appkit::window_placement::minimize_main_window().await;
                RpcResponse::ok(id, json!(snap))
            }
            #[cfg(not(target_os = "macos"))]
            {
                RpcResponse::err(
                    id,
                    -32005,
                    "window.minimize is only available on macOS",
                    None,
                )
            }
        }
        "window.restore" => {
            #[cfg(target_os = "macos")]
            {
                let snap = crate::appkit::window_placement::restore_main_window().await;
                RpcResponse::ok(id, json!(snap))
            }
            #[cfg(not(target_os = "macos"))]
            {
                RpcResponse::err(
                    id,
                    -32005,
                    "window.restore is only available on macOS",
                    None,
                )
            }
        }
        "window.setForeground" => {
            let Some(foreground) = params.get("foreground").and_then(Value::as_bool) else {
                return RpcResponse::err(id, -32602, "missing boolean param: foreground", None);
            };
            workbench.window_foreground().script(foreground);
            RpcResponse::ok(id, json!({ "foreground": foreground }))
        }
        "window.setSize" => {
            #[cfg(target_os = "macos")]
            {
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
            #[cfg(not(target_os = "macos"))]
            {
                RpcResponse::err(
                    id,
                    -32005,
                    "window.setSize is only available on macOS",
                    None,
                )
            }
        }
        "window.screenshot" => {
            #[cfg(target_os = "macos")]
            {
                let path = params
                    .get("path")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned);
                let scale = params.get("scale").and_then(Value::as_f64);
                let region = match params.get("region") {
                    None | Some(Value::Null) => None,
                    Some(raw) => match serde_json::from_value::<
                        crate::appkit::screenshot::CaptureRegion,
                    >(raw.clone())
                    {
                        Ok(r) => Some(r),
                        Err(err) => {
                            return RpcResponse::err(
                                id,
                                -32602,
                                format!("invalid region param: {err}"),
                                None,
                            );
                        }
                    },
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
            {
                RpcResponse::err(
                    id,
                    -32005,
                    "window.screenshot is only available on macOS",
                    None,
                )
            }
        }
        "app.quit" => {
            let force = params.get("force").and_then(Value::as_bool).unwrap_or(true);
            match computer.request_quit(force).await {
                Ok(QuitOutcome::Proceed {
                    stop_managed_daemon,
                }) => RpcResponse::ok(
                    id,
                    json!({
                        "ok": true,
                        "quit": true,
                        "stopManagedDaemon": stop_managed_daemon,
                    }),
                ),
                Ok(QuitOutcome::Cancelled { dialog_id, message }) => RpcResponse::ok(
                    id,
                    json!({
                        "ok": true,
                        "quit": false,
                        "dialogId": dialog_id,
                        "message": message,
                    }),
                ),
                Err(err) => rpc_shell_error(id, &err),
            }
        }
        m if m.starts_with("chat.") => {
            match crate::chat::handle_automation_method(m, &params, &deps.chat, workbench).await {
                Ok(result) => RpcResponse::ok(id, result),
                Err((code, msg)) => RpcResponse::err(id, code, msg, None),
            }
        }
        other => match crate::automation_terminal::dispatch(other, &params, workbench) {
            crate::automation_terminal::DispatchResult::Handled(Ok(result)) => {
                RpcResponse::ok(id, result)
            }
            crate::automation_terminal::DispatchResult::Handled(Err((code, msg))) => {
                RpcResponse::err(id, code, msg, None)
            }
            crate::automation_terminal::DispatchResult::NotTerminalMethod => {
                RpcResponse::err(id, -32601, format!("unknown method: {other}"), None)
            }
        },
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
        Err(err) => rpc_shell_error(id, &err),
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
            return RpcResponse::err(id, -32602, format!("invalid intent: {err}"), None);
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
            return RpcResponse::err(id, -32602, format!("invalid layout intent: {err}"), None);
        }
    };
    match crate::dispatch_desktop_layout_intent(layout, web_surface, intent).await {
        Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
        Err(err) => rpc_shell_error(id, &err),
    }
}

fn handle_pane_grid_text(id: Value, params: &Value, workbench: &WorkbenchManager) -> RpcResponse {
    let Some(pane_id) = params.get("paneId").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: paneId", None);
    };
    match workbench.pane_grid_text(pane_id) {
        Ok(grid) => RpcResponse::ok(id, json!(grid)),
        Err(err) => rpc_shell_error(id, &err),
    }
}

fn handle_pane_metrics(id: Value, params: &Value, workbench: &WorkbenchManager) -> RpcResponse {
    let Some(pane_id) = params.get("paneId").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: paneId", None);
    };
    match workbench.pane_metrics(pane_id) {
        Ok(metrics) => RpcResponse::ok(id, json!(metrics)),
        Err(err) => rpc_shell_error(id, &err),
    }
}

#[cfg(target_os = "macos")]
fn handle_pane_ime(id: Value, params: &Value) -> RpcResponse {
    let Some(pane_id) = params.get("paneId").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: paneId", None);
    };
    let command: crate::appkit::pane::ime::automation_bridge::ImeAutomationCommand =
        match serde_json::from_value(params.clone()) {
            Ok(cmd) => cmd,
            Err(err) => {
                return RpcResponse::err(id, -32602, format!("invalid IME command: {err}"), None);
            }
        };
    match crate::appkit::pane::ime::automation_bridge::dispatch(pane_id.to_owned(), command) {
        Some(snapshot) => RpcResponse::ok(id, json!(snapshot)),
        None => rpc_shell_error(id, &ShellError::PaneNotFound(pane_id.to_owned())),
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
        Ok(true) => match web_surface.eval_js(script.to_owned()).await {
            Ok(value) => RpcResponse::ok(id, json!({ "value": value })),
            Err(err) => rpc_shell_error(id, &err),
        },
        Ok(false) => rpc_shell_error(id, &ShellError::WebViewNotMounted),
        Err(err) => rpc_shell_error(id, &err),
    }
}

async fn handle_account_sign_in(id: Value, account: &AccountController) -> RpcResponse {
    match account.begin_sign_in().await {
        Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
        Err(err) => rpc_shell_error(id, &err),
    }
}

async fn handle_account_sensitive_action(
    id: Value,
    params: Value,
    account: &AccountController,
) -> RpcResponse {
    let action_value = params.get("action").cloned().unwrap_or(params);
    let request: SensitiveActionRequest = match serde_json::from_value(action_value) {
        Ok(req) => req,
        Err(err) => {
            return RpcResponse::err(id, -32602, format!("invalid sensitive action: {err}"), None);
        }
    };
    match account.execute_sensitive_action(request).await {
        Ok(result) => RpcResponse::ok(id, result),
        Err(err) => rpc_shell_error(id, &err),
    }
}

async fn handle_account_bridge_frame(
    id: Value,
    params: Value,
    account: &AccountController,
) -> RpcResponse {
    let Some(frame_b64) = params.get("frameBase64").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: frameBase64", None);
    };
    match account.dispatch_bridge_frame_b64(frame_b64).await {
        Ok(reply_b64) => RpcResponse::ok(id, json!({ "frameBase64": reply_b64 })),
        Err(err) => rpc_shell_error(id, &err),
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
    match store.with_hooks_mut(|hooks| hooks.test_keychain.remove(key).is_some()) {
        Ok(deleted) => RpcResponse::ok(id, json!({ "deleted": deleted })),
        Err(err) => rpc_shell_error(id, &err),
    }
}

fn handle_keychain_list(id: Value, store: &ShellStore, account: &AccountController) -> RpcResponse {
    if let Some(backend) = account.keychain().test_backend() {
        return RpcResponse::ok(id, json!({ "keys": backend.list_keys() }));
    }
    match store.with_hooks(|hooks| hooks.test_keychain.keys().cloned().collect::<Vec<_>>()) {
        Ok(keys) => RpcResponse::ok(id, json!({ "keys": keys })),
        Err(err) => rpc_shell_error(id, &err),
    }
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

fn handle_set_confirm_answer(
    id: Value,
    params: &Value,
    account: &AccountController,
) -> RpcResponse {
    let answer = params.get("answer");
    let decision = match answer {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s == "confirm" => Some(ConfirmationDecision::Confirmed),
        Some(Value::String(s)) if s == "cancel" => Some(ConfirmationDecision::Cancelled),
        _ => {
            return RpcResponse::err(
                id,
                -32602,
                "answer must be \"confirm\", \"cancel\", or null",
                None,
            );
        }
    };
    match account.confirmation().set_auto_answer(decision) {
        Ok(()) => RpcResponse::ok(id, json!({ "ok": true })),
        Err(err) => rpc_shell_error(id, &err),
    }
}

fn handle_answer_confirm_dialog(
    id: Value,
    params: &Value,
    account: &AccountController,
) -> RpcResponse {
    let Some(answer) = params.get("answer").and_then(Value::as_str) else {
        return RpcResponse::err(id, -32602, "missing string param: answer", None);
    };
    let confirmed = match answer {
        "confirm" => true,
        "cancel" => false,
        _ => {
            return RpcResponse::err(id, -32602, "answer must be \"confirm\" or \"cancel\"", None);
        }
    };
    let expected_id = params.get("id").and_then(Value::as_u64);
    match account.resolve_confirmation(expected_id, confirmed) {
        Ok(record) => RpcResponse::ok(id, json!({ "dialog": record })),
        Err(err) => rpc_shell_error(id, &err),
    }
}

fn handle_answer_quit_dialog(id: Value, params: &Value, store: &ShellStore) -> RpcResponse {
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
        Err(err) => rpc_shell_error(id, &err),
    }
}

async fn handle_tray_click(
    id: Value,
    params: Value,
    store: &ShellStore,
    updater: &UpdaterStore,
    computer: &ComputerController,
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
    if matches!(
        item_id,
        "Open Sigo"
            | "open-sigo"
            | "Go offline"
            | "go-offline"
            | "Go online"
            | "go-online"
            | "Quit Sigo"
            | "quit-sigo"
    ) {
        return match computer.click_tray_item(item_id).await {
            Ok(tray) => match store.dispatch(ShellIntent::TriggerTrayItem {
                id: item_id.to_owned(),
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
        id: item_id.to_owned(),
    }) {
        Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
        Err(err) => rpc_shell_error(id, &err),
    }
}

fn handle_updater_check(
    id: Value,
    params: &Value,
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
        Err(err) => rpc_updater_error(id, &err),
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
        Err(err) => rpc_updater_error(id, &err),
    }
}

fn handle_updater_install(id: Value, params: &Value, updater: &UpdaterStore) -> RpcResponse {
    let silent = params
        .get("silent")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    match updater.install_and_restart(silent) {
        Ok(snapshot) => RpcResponse::ok(id, json!({ "ok": true, "snapshot": snapshot })),
        Err(err) => rpc_updater_error(id, &err),
    }
}

fn handle_updater_dismiss(id: Value, params: &Value, updater: &UpdaterStore) -> RpcResponse {
    let result = if let Some(version_value) = params.get("version") {
        let Some(version) = version_value.as_str() else {
            return rpc_updater_error(id, &UpdaterError::InvalidVersion);
        };
        updater.dismiss_version(version)
    } else {
        updater.dismiss_update_prompt()
    };
    match result {
        Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
        Err(err) => rpc_updater_error(id, &err),
    }
}

fn handle_updater_set_auto_check(id: Value, params: &Value, updater: &UpdaterStore) -> RpcResponse {
    let Some(enabled) = params.get("enabled").and_then(Value::as_bool) else {
        return rpc_updater_error(id, &UpdaterError::InvalidSetting);
    };
    match updater.set_auto_check_preference(enabled) {
        Ok(snapshot) => RpcResponse::ok(id, json!(snapshot)),
        Err(err) => rpc_updater_error(id, &err),
    }
}

fn handle_updater_record_context(id: Value, params: &Value, updater: &UpdaterStore) -> RpcResponse {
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
    match updater.record_window_context(route.to_owned(), active_tab.to_owned(), bounds) {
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
    let behavior = match mode {
        "succeedAndQuit" => TestInstallBehavior::SucceedAndQuit,
        "fail" => TestInstallBehavior::Fail,
        _ => return RpcResponse::err(id, -32602, "mode must be succeedAndQuit or fail", None),
    };
    match updater.set_test_install_behavior(behavior) {
        Ok(()) => RpcResponse::ok(id, json!({ "ok": true })),
        Err(err) => rpc_updater_error(id, &err),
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

fn rpc_updater_error(id: Value, err: &UpdaterError) -> RpcResponse {
    let (code, kind) = match err {
        UpdaterError::InvalidSetting => (-32602, "invalid_setting"),
        UpdaterError::InvalidVersion => (-32602, "invalid_version"),
        UpdaterError::InvalidUrl => (-32602, "invalid_url"),
        UpdaterError::NotReady => (-32006, "update_not_ready"),
        UpdaterError::OperationFailed(_) => (-32007, "update_failed"),
        UpdaterError::StatePoisoned => (-32000, "internal_error"),
    };
    RpcResponse::err(id, code, err.to_string(), Some(json!({ "code": kind })))
}

fn handle_set_reduced_motion(id: Value, params: &Value, store: &ShellStore) -> RpcResponse {
    let Some(enabled) = params.get("enabled").and_then(Value::as_bool) else {
        return RpcResponse::err(id, -32602, "missing boolean param: enabled", None);
    };
    match store.dispatch(ShellIntent::SetReducedMotion { enabled }) {
        Ok(snapshot) => RpcResponse::ok(id, json!({ "reducedMotion": snapshot.reduced_motion })),
        Err(err) => rpc_shell_error(id, &err),
    }
}

/// Whether a test event goes through `NSApplication`, where event monitors see it as they see a
/// user's, instead of straight to the window.
#[cfg(target_os = "macos")]
fn through_application(params: &Value) -> bool {
    params.get("throughApplication").and_then(Value::as_bool) == Some(true)
}

fn rpc_shell_error(id: Value, err: &ShellError) -> RpcResponse {
    let (code, kind) = match err {
        ShellError::InvalidIntent(_) | ShellError::InvalidExternalUrl(_) => {
            (-32602, "invalid_params")
        }
        ShellError::PaneNotFound(_) => (-32004, "pane_not_found"),
        ShellError::WebViewNotMounted => (-32005, "webview_not_mounted"),
        ShellError::ActionCancelled => (-32006, "action_cancelled"),
        ShellError::Unauthenticated(_) => (-32007, "unauthenticated"),
        ShellError::Account(_) => (-32008, "account_error"),
        ShellError::Workbench(_) | ShellError::Target(_) | ShellError::SplitPlacement { .. } => {
            (-32009, "workbench_error")
        }
        ShellError::RuntimeInit(_) | ShellError::StatePoisoned => (-32000, "internal_error"),
    };
    RpcResponse::err(id, code, err.to_string(), Some(json!({ "code": kind })))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::keychain::DesktopKeychain;
    use crate::projection::ShellProjectionController;
    use crate::state::PaneGridSnapshot;
    use sigo_account_client::HttpServiceAccountPort;
    use sigo_service_client::{ServiceClient, ServiceOrigin};
    use std::sync::Arc;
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
        let workbench = WorkbenchManager::new(store.clone());
        let dir = std::env::temp_dir().join(format!(
            "sigo-native-automation-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let origin = ServiceOrigin::parse("https://api.sigo.test").unwrap();
        let service = Arc::new(HttpServiceAccountPort::new(
            ServiceClient::new(origin.clone()).unwrap(),
        ));
        let account = AccountController::with_ports(
            &runtime,
            store.clone(),
            origin,
            service,
            DesktopKeychain::for_test(Some(dir.join("keychain.json"))),
            false,
            Some("Test MacBook".into()),
            None,
        );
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
        let computers = ComputersManager::new(&runtime, account.clone(), workbench.clone());
        let computer = ComputerController::from_env(
            workbench.clone(),
            account.clone(),
            store.clone(),
            updater.clone(),
        );
        let socket = dir.join("automation.sock");
        let layout = LayoutController::new(workbench.clone());
        let shortcuts = ShortcutsController::new(dir.join("shortcuts-data"));
        let web_surface = WebSurfaceController::from_env(
            store.clone(),
            layout.clone(),
            account.clone(),
            computers.clone(),
            shortcuts.clone(),
        );
        let scratch = ScratchController::new(
            workbench.clone(),
            layout.clone(),
            shortcuts.clone(),
            web_surface.clone(),
            runtime.spawner(),
        );
        let chat = ChatController::new(workbench.clone());
        let projection = ShellProjectionController::new(
            store.clone(),
            account.clone(),
            workbench.clone(),
            layout.clone(),
            computers.clone(),
        );
        let inbox = InboxController::new(
            workbench.clone(),
            layout.clone(),
            computers.clone(),
            web_surface.clone(),
            projection,
        );
        let handoff = HandoffController::new(workbench.clone(), layout.clone());
        start_on_socket(
            &runtime,
            store.clone(),
            workbench,
            layout,
            chat,
            account,
            computers,
            updater,
            computer,
            shortcuts,
            scratch,
            inbox,
            handoff,
            web_surface,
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

            // Runtime measurement hooks expose tray commit and periodic probe counters (SIGO-1140).
            let metrics = rpc_call(
                &mut stream,
                json!({
                    "jsonrpc": "2.0",
                    "id": 21,
                    "token": "test-secret",
                    "method": "test.runtimeMetrics.snapshot"
                }),
            )
            .await;
            assert!(metrics["result"]["desktop"]["periodicSupervisorTicks"].is_number());
            assert!(metrics["result"]["tray"]["commits"].is_number());
            assert!(metrics["result"]["tray"]["equivalentCommits"].is_number());
            assert!(metrics["result"]["environment"]["statusCalls"].is_number());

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

            // Workbench deep links (`sigo://open`, space, terminal) are routed and reported.
            let deep_open = rpc_call(
                &mut stream,
                json!({
                    "jsonrpc": "2.0",
                    "id": 11,
                    "token": "test-secret",
                    "method": "test.deepLink.inject",
                    "params": { "url": "sigo://open" }
                }),
            )
            .await;
            assert_eq!(deep_open["result"]["workbenchHandled"], true);
            assert_eq!(deep_open["result"]["workbenchTarget"]["kind"], "open");

            let deep_space = rpc_call(
                &mut stream,
                json!({
                    "jsonrpc": "2.0",
                    "id": 12,
                    "token": "test-secret",
                    "method": "test.deepLink.inject",
                    "params": {
                        "url": "sigo://workbench/computers/env-1?core=core-local&space=space-2"
                    }
                }),
            )
            .await;
            assert_eq!(deep_space["result"]["workbenchHandled"], true);
            assert_eq!(deep_space["result"]["workbenchTarget"]["kind"], "space");
            assert_eq!(
                deep_space["result"]["workbenchTarget"]["spaceId"],
                "space-2"
            );

            let deep_term = rpc_call(
                &mut stream,
                json!({
                    "jsonrpc": "2.0",
                    "id": 13,
                    "token": "test-secret",
                    "method": "test.deepLink.inject",
                    "params": {
                        "url": "sigo://workbench/computers/env-1/terminals/core-1/t7"
                    }
                }),
            )
            .await;
            assert_eq!(deep_term["result"]["workbenchHandled"], true);
            assert_eq!(deep_term["result"]["workbenchTarget"]["kind"], "terminal");
            assert_eq!(deep_term["result"]["workbenchTarget"]["terminalId"], "t7");
        });

        runtime.request_shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
