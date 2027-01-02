//! Feature-gated automation JSON-RPC 2.0 server (`sigo.automation.v1`, ADR-0087 section 7).
//!
//! Compiled ONLY when `--features automation` is enabled. Never compiled into release builds.

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
#[cfg(unix)]
use tokio::net::{UnixListener, UnixStream};
use tokio_util::sync::CancellationToken;

use crate::account::AccountController;
use crate::chat::ChatController;
use crate::composition::CompositionRoot;
use crate::computers::ComputersManager;
use crate::daemon_supervisor::ComputerController;
use crate::files::FilesController;
use crate::handoff::HandoffController;
use crate::inbox::InboxController;
use crate::layout::LayoutController;
use crate::runtime::ShellRuntime;
use crate::scratch::ScratchController;
use crate::shortcuts::ShortcutsController;
use crate::state::{ShellError, ShellStore};
use crate::updater::UpdaterStore;
use crate::web_surface::WebSurfaceController;
use crate::workbench::WorkbenchManager;
use sigo_shell_client::SidebarChromeController;

macro_rules! optional_id {
    ($id:expr, $params:expr, $name:literal) => {
        match super::parse_id($params, $name) {
            Ok(value) => value,
            Err(()) => return super::invalid_id($id, $name),
        }
    };
}

macro_rules! required_id {
    ($id:expr, $params:expr, $name:literal, $ty:ty) => {
        match super::parse_id::<$ty>($params, $name) {
            Ok(Some(value)) => value,
            _ => return super::invalid_id($id, $name),
        }
    };
}

mod account;
mod computers;
mod daemon;
mod devices;
mod hooks;
mod inbox;
#[cfg(target_os = "macos")]
mod input;
mod scratch_rpc;
mod shortcuts;
mod updater;
mod web;
mod window;
mod workbench;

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
    "test.window.hoverTerminal",
    #[cfg(target_os = "macos")]
    "test.ui",
    #[cfg(target_os = "macos")]
    "test.window.clickElement",
    #[cfg(target_os = "macos")]
    "test.window.pressKey",
    #[cfg(target_os = "macos")]
    "test.window.modifiers",
    "test.window.clickWebPage",
    "test.window.composeInWebPage",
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
    "test.confirmDialog",
    "test.menu",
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
    fn unknown(id: Value, method: &str) -> Self {
        Self::err(id, -32601, format!("unknown method: {method}"), None)
    }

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
    sidebar_chrome: SidebarChromeController,
    files: FilesController,
}

impl From<&CompositionRoot> for AutomationDeps {
    fn from(app: &CompositionRoot) -> Self {
        Self {
            store: app.store.clone(),
            workbench: app.workbench.clone(),
            layout: app.layout.clone(),
            chat: app.chat.clone(),
            account: app.account.clone(),
            computers: app.computers.clone(),
            updater: app.updater.clone(),
            computer: app.computer.clone(),
            shortcuts: app.shortcuts.clone(),
            scratch: app.scratch.clone(),
            inbox: app.inbox.clone(),
            handoff: app.handoff.clone(),
            web_surface: app.web_surface.clone(),
            sidebar_chrome: (*app.sidebar_chrome).clone(),
            files: app.files.clone(),
        }
    }
}

/// Starts the automation Unix-socket listener if SIGO_AUTOMATION_SOCKET is set.
pub(crate) fn start_from_env(app: &CompositionRoot) -> Result<Option<PathBuf>, AutomationError> {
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
    start_on_socket(app, path.clone(), token)?;
    Ok(Some(path))
}

/// Only the socket-owned handles cross onto Tokio. The application itself stays with NSH.
pub(crate) fn start_on_socket(
    app: &CompositionRoot,
    socket_path: PathBuf,
    expected_token: Option<String>,
) -> Result<(), AutomationError> {
    listen(&app.runtime, app.into(), socket_path, expected_token)
}

#[cfg(unix)]
fn listen(
    runtime: &ShellRuntime,
    deps: AutomationDeps,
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
    let deps = std::sync::Arc::new(deps);
    let cleanup_path = socket_path;
    runtime.spawn_tracked(async move {
        accept_loop(listener, deps, expected_token, shutdown).await;
        let _ = std::fs::remove_file(&cleanup_path);
    });
    Ok(())
}

#[cfg(not(unix))]
fn listen(
    _runtime: &ShellRuntime,
    _deps: AutomationDeps,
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
    deps: std::sync::Arc<AutomationDeps>,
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
                        let deps_clone = std::sync::Arc::clone(&deps);
                        let token_clone = expected_token.clone();
                        let shutdown_clone = shutdown.clone();
                        drop(conn_tracker.spawn(async move {
                            Box::pin(handle_connection(
                                stream,
                                deps_clone,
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
    deps: std::sync::Arc<AutomationDeps>,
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
        let response = Box::pin(dispatch_rpc_line(&line, &deps, expected_token.as_deref())).await;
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
    ))
    .await
}

fn parse_id<T: std::str::FromStr>(params: &Value, field: &str) -> Result<Option<T>, ()> {
    match params.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) if raw.is_empty() => Ok(None),
        Some(Value::String(raw)) => raw.parse().map(Some).map_err(|_| ()),
        _ => Err(()),
    }
}

fn invalid_id(id: Value, field: &str) -> RpcResponse {
    RpcResponse::err(
        id,
        -32602,
        format!("Invalid {field}. Refresh the workbench and select the item again."),
        None,
    )
}

async fn dispatch_method(
    id: Value,
    method: &str,
    params: Value,
    deps: &AutomationDeps,
) -> RpcResponse {
    let group = method.split_once('.').map_or("", |(group, _)| group);
    let family = match group {
        "pane"
            if matches!(
                method,
                "pane.takeControl" | "pane.gridText" | "pane.metrics" | "pane.ime"
            ) =>
        {
            "workbench"
        }
        "computers"
            if matches!(
                method,
                "computers.listDevices" | "computers.approveDevice" | "computers.denyDevice"
            ) =>
        {
            "devices"
        }
        "test" if method.starts_with("test.confirmDialog.") => "account",
        "test" if method.starts_with("test.clipboard.") => "terminal",
        _ => group,
    };
    match family {
        "automation" if method == "automation.health" => handle_health(id, &deps.store),
        "account" => account::dispatch(id, method, params, &deps.account).await,
        "workbench" | "layout" | "glyphCache" => {
            workbench::dispatch(id, method, params, deps).await
        }
        "inbox" | "handoff" => inbox::dispatch(id, method, &params, deps).await,
        "app" | "daemon" | "computer" | "core" => daemon::dispatch(id, method, &params, deps).await,
        "webview" | "livePreview" => Box::pin(web::dispatch(id, method, params, deps)).await,
        "computers" => computers::dispatch(id, method, params, deps).await,
        "devices" => devices::dispatch(id, method, &params, deps).await,
        "updater" => updater::dispatch(id, method, &params, &deps.updater).await,
        "shortcuts" | "sidebarChrome" | "files" => {
            shortcuts::dispatch(id, method, params, deps).await
        }
        "scratch" => scratch_rpc::dispatch(id, method, &params, &deps.scratch).await,
        "window" => window::dispatch(id, method, &params, deps).await,
        "chat" => match crate::chat::handle_automation_method(
            method,
            &params,
            &deps.chat,
            &deps.workbench,
        )
        .await
        {
            Ok(result) => RpcResponse::ok(id, result),
            Err((code, msg)) => RpcResponse::err(id, code, msg, None),
        },
        #[cfg(target_os = "macos")]
        "test"
            if method.starts_with("test.window.")
                || method.starts_with("test.ui.")
                || method.starts_with("test.applicationMenu.") =>
        {
            input::dispatch(id, method, params).await
        }
        "test" => hooks::dispatch(id, method, params, deps).await,
        "pane" | "terminal" => {
            match crate::automation_terminal::dispatch(method, &params, &deps.workbench) {
                crate::automation_terminal::DispatchResult::Handled(Ok(result)) => {
                    RpcResponse::ok(id, result)
                }
                crate::automation_terminal::DispatchResult::Handled(Err((code, msg))) => {
                    RpcResponse::err(id, code, msg, None)
                }
                crate::automation_terminal::DispatchResult::NotTerminalMethod => {
                    RpcResponse::unknown(id, method)
                }
            }
        }
        _ => RpcResponse::unknown(id, method),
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
                "capabilities": CAPABILITIES,
            }),
        ),
        Err(err) => rpc_shell_error(id, &err),
    }
}

fn shell_response<T: Serialize>(id: Value, result: Result<T, ShellError>) -> RpcResponse {
    match result {
        Ok(value) => RpcResponse::ok(id, json!(value)),
        Err(err) => rpc_shell_error(id, &err),
    }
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
        ShellError::Workbench(_)
        | ShellError::Notice(_)
        | ShellError::SplitPlacement { .. }
        | ShellError::Supervisor(_) => (-32009, "workbench_error"),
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
    use sigo_types::id::PaneId;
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
            &origin,
            service,
            DesktopKeychain::for_test(Some(dir.join("keychain.json"))),
        );
        let updater = crate::updater::start(
            crate::updater::UpdaterConfig {
                current_version: String::from("0.1.0"),
                feed_url: String::from("https://updates.sigo.sh/nsh/stable/latest.json"),
                public_key: None,
                data_dir: dir.join("updater-data"),
                disabled: true,
                allow_loopback_http: true,
            },
            store.clone(),
            &runtime,
        );
        let computers = ComputersManager::new(&runtime, account.clone(), workbench.clone());
        let computer = ComputerController::from_env(
            &runtime,
            workbench.clone(),
            account.clone(),
            store.clone(),
            updater.clone(),
        );
        let socket = dir.join("automation.sock");
        let layout = LayoutController::new(workbench.clone());
        let shortcuts = ShortcutsController::with_runtime(&runtime, dir.join("shortcuts-data"));
        let web_surface = WebSurfaceController::from_env(
            store.clone(),
            layout.clone(),
            account.clone(),
            computers.clone(),
            &shortcuts,
            updater.clone(),
        );
        let scratch = ScratchController::new(
            workbench.clone(),
            layout.clone(),
            shortcuts.client().clone(),
            web_surface.clone(),
            runtime.spawner(),
        );
        let chat = ChatController::new(workbench.clone());
        let projection = ShellProjectionController::new(
            sigo_shell_client::WorkbenchProjection::new(),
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
        let handoff = HandoffController::start(
            &runtime,
            &workbench,
            &layout,
            crate::presence::system_sources(
                sigo_environment_client::PowerEvents::new().subscribe(),
            ),
        );
        let (sidebar_chrome, owner) = SidebarChromeController::new(&dir);
        runtime.spawn_tracked(owner);
        let files = FilesController::new(
            runtime.spawner(),
            computers.clone(),
            workbench.clone(),
            Arc::new(crate::files::FilesSnapshotStore::new(&dir)),
            Some(layout.clone()),
        );
        listen(
            &runtime,
            AutomationDeps {
                store: store.clone(),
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
                sidebar_chrome,
                files,
            },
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

            // Prefix ownership must preserve the public method, error code and caller's ID.
            let unknown = rpc_call(
                &mut stream,
                json!({
                    "jsonrpc": "2.0", "id": "unknown", "token": "test-secret",
                    "method": "computers.typo"
                }),
            ).await;
            assert_eq!(unknown, json!({
                "jsonrpc": "2.0", "id": "unknown",
                "error": {"code": -32601, "message": "unknown method: computers.typo"}
            }));
            let bad_device = rpc_call(
                &mut stream,
                json!({
                    "jsonrpc": "2.0", "id": "bad-device", "token": "test-secret",
                    "method": "computers.approveDevice",
                    "params": {"environmentId": "env-1", "deviceId": 7}
                }),
            ).await;
            assert_eq!(bad_device["error"]["code"], -32602);
            assert_eq!(bad_device["error"]["message"], "Invalid deviceId. Refresh the workbench and select the item again.");

            // These projections must remain available on the socket worker with no NSH runtime.
            for (method, field) in [("files.snapshot", "rail"), ("sidebarChrome.snapshot", "sidebarCollapsed")] {
                let snapshot = rpc_call(
                    &mut stream,
                    json!({"jsonrpc": "2.0", "id": method, "token": "test-secret", "method": method}),
                ).await;
                assert!(snapshot["result"].get(field).is_some(), "{method} missed {field}");
            }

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
                    pane_id: PaneId::from_static("pane-1"),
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
                        "url": "sigo://workbench/computers/env-1/spaces/core-local/space-2"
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
