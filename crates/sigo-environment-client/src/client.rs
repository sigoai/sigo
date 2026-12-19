//! Single-owner `EnvironmentClient` driving `EnvironmentMachine` with structured concurrency
//! (`TaskTracker` + `CancellationToken`, zero detached `tokio::spawn`, ADR-0082 & ADR-0087).

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use sigo_environment_machine::{
    ConnectionAction, ConnectionEvent, ConnectionState, CoreHealthEvent, DisconnectReason,
    EnvironmentMachine,
};
use sigo_types::time::{Clock, SystemClock, UnixMs};
use tokio::sync::{Mutex, Notify, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::bots::{
    BOTS_GET_INBOX_PATH, BOTS_LIST_PATH, BOTS_STREAM_PATH, BotInboxInfo, BotsListInfo,
    BotsStreamPort, RpcBotsStream, decode_get_bot_inbox_response, decode_list_bots_response,
    encode_get_bot_inbox_request, encode_list_bots_request, encode_stream_bots_request,
};
use crate::core_mgmt::{CorePowerEvent, CoreStateSnapshot, EnvironmentStreamEvent};
use crate::files::{
    FILES_CANCEL_OPERATION_PATH, FILES_HELLO_PATH, FILES_LIST_DIR_PATH,
    FILES_OPEN_ROOT_FOR_FILE_PATH, FILES_OPEN_ROOT_FOR_SPACE_PATH, FILES_READ_DIFF_PATH,
    FILES_READ_FILE_PATH, FILES_RESOLVE_TERMINAL_PATH, FILES_SEARCH_PATH,
    FILES_SET_OPEN_FILES_PATH, FILES_WATCH_CHANGES_PATH, FILES_WATCH_PATH, FilesHelloInfo,
    FilesReadDiffResult, FilesReadFileResult, FilesReadPurpose, FilesRootInfo,
    FilesSearchStreamPort, FilesTerminalResolveModeInfo, FilesTerminalTarget,
    FilesWatchChangesStreamPort, FilesWatchStreamPort, ListDirInfo, OpenRootForFileInfo,
    ResolveTerminalPathInfo, RpcFilesSearchStream, RpcFilesWatchChangesStream, RpcFilesWatchStream,
    collect_read_diff_stream, collect_read_file_stream, decode_cancel_operation_response,
    decode_files_hello_response, decode_list_dir_response, decode_open_root_for_file_response,
    decode_open_root_for_space_response, decode_resolve_terminal_path_response,
    decode_set_open_files_response, encode_cancel_operation_request, encode_files_hello_request,
    encode_list_dir_request, encode_open_root_for_file_request, encode_open_root_for_space_request,
    encode_read_diff_request, encode_read_file_request, encode_resolve_terminal_path_request,
    encode_search_request, encode_set_open_files_request, encode_watch_changes_request,
    encode_watch_request,
};
use crate::inbox_handoff::{
    HandoffFocusTarget, InboxCursorInfo, InboxDisplayStreamPort, InboxMarkActionKind,
    InboxMarkTarget, InboxSnapshotInfo, InboxStreamPort, OperationApprovalDecisionKind,
    OperationApprovalInfo,
};
use crate::reconnect::{ClientConnectionLogEntry, CoreHealthSnapshot, ReconnectTracker};
use crate::transport::local::LocalUnixConnector;
use crate::transport::relay::{RelayConnector, RelayCredentialPort};
use crate::transport::{
    CarrierStreamPort, EnvironmentConnectionPort, EnvironmentConnector, RecordsStreamPort,
    RpcResponseStreamPort,
};
use crate::types::{
    CarrierStreamPriority, CreateTerminalSpec, DaemonDiagnostics, DaemonStatus, EnvironmentCatalog,
    EnvironmentClientError, EnvironmentClientOptions, EnvironmentConnectionSnapshot,
    EnvironmentDevicesInfo, EnvironmentInbox, HelloInfo, LayoutEditOutcome, LayoutSnapshot,
    LinkAccountResult, RelayTarget, TerminalStreamPriority, TransportTarget,
};

#[derive(Debug, Default, Clone)]
struct RelayStateDetail {
    approval_pending_code: Option<String>,
    approval_expires_at_ms: i64,
    revoked: bool,
    offline: bool,
}

struct ClientInner {
    target: TransportTarget,
    options: EnvironmentClientOptions,
    connector: Arc<dyn EnvironmentConnector>,
    clock: Arc<dyn Clock>,
    machine: Mutex<EnvironmentMachine>,
    reconnect: Mutex<ReconnectTracker>,
    relay_detail: std::sync::Mutex<RelayStateDetail>,
    connection: Mutex<Option<Arc<dyn EnvironmentConnectionPort>>>,
    snapshot_tx: watch::Sender<EnvironmentConnectionSnapshot>,
    wakeup: Notify,
    jitter_counter: AtomicU32,
    tracker: TaskTracker,
    shutdown: CancellationToken,
}

/// Async handle to one Sigo Environment (local Unix daemon now; Relay pluggable in `SIGO-1055`).
///
/// Reconnects silently on daemon restart using [`EnvironmentMachine`] backoff and structured
/// concurrency (`TaskTracker` + `CancellationToken`).
#[derive(Clone)]
pub struct EnvironmentClient {
    inner: Arc<ClientInner>,
}

impl EnvironmentClient {
    /// Connects to the local Host daemon resolved from `state_dir` using `LocalUnixConnector`.
    pub async fn connect_local(
        state_dir: PathBuf,
        options: EnvironmentClientOptions,
    ) -> Result<Self, EnvironmentClientError> {
        Self::connect_with_ports(
            TransportTarget::Local { state_dir },
            Arc::new(LocalUnixConnector),
            Arc::new(SystemClock),
            options,
        )
        .await
    }

    /// Connects to a remote Environment over Relay v2 + Noise NK using the shared Layer 2
    /// `sigo-relay-initiator` and consumer-owned [`RelayCredentialPort`] (ADR-0066, ADR-0087).
    pub async fn connect_relay(
        target: RelayTarget,
        credentials: Arc<dyn RelayCredentialPort>,
        options: EnvironmentClientOptions,
    ) -> Result<Self, EnvironmentClientError> {
        Self::connect_with_ports(
            TransportTarget::Relay(Box::new(target)),
            Arc::new(RelayConnector::new(credentials)),
            Arc::new(SystemClock),
            options,
        )
        .await
    }

    /// Starts a background-managed Relay v2 + Noise NK connection to a remote Environment without
    /// blocking startup when the computer is offline or awaiting approval.
    #[must_use]
    pub fn start_relay(
        target: RelayTarget,
        credentials: Arc<dyn RelayCredentialPort>,
        options: EnvironmentClientOptions,
    ) -> Self {
        Self::start_with_ports(
            TransportTarget::Relay(Box::new(target)),
            Arc::new(RelayConnector::new(credentials)),
            Arc::new(SystemClock),
            options,
        )
    }

    /// Creates an `EnvironmentClient` with injected connector and clock ports (S2 fake-port seam).
    pub async fn connect_with_ports(
        target: TransportTarget,
        connector: Arc<dyn EnvironmentConnector>,
        clock: Arc<dyn Clock>,
        options: EnvironmentClientOptions,
    ) -> Result<Self, EnvironmentClientError> {
        let machine = EnvironmentMachine::new(options.backoff);
        let reconnect = ReconnectTracker::new(options.core_health);
        let (snapshot_tx, _) = watch::channel(EnvironmentConnectionSnapshot::default());
        let inner = Arc::new(ClientInner {
            target,
            options,
            connector,
            clock,
            machine: Mutex::new(machine),
            reconnect: Mutex::new(reconnect),
            relay_detail: std::sync::Mutex::new(RelayStateDetail::default()),
            connection: Mutex::new(None),
            snapshot_tx,
            wakeup: Notify::new(),
            jitter_counter: AtomicU32::new(1),
            tracker: TaskTracker::new(),
            shutdown: CancellationToken::new(),
        });
        let client = Self {
            inner: Arc::clone(&inner),
        };

        // Run the first connection attempt synchronously so callers get immediate feedback or
        // error, then start the tracked supervisor loop for automatic silent reconnects.
        let initial_result = client.attempt_connect_once().await;
        client.spawn_reconnect_supervisor();
        initial_result?;
        Ok(client)
    }

    /// Creates an `EnvironmentClient` that connects and retries in the background without failing
    /// startup if the local daemon is still starting.
    #[must_use]
    pub fn start_with_ports(
        target: TransportTarget,
        connector: Arc<dyn EnvironmentConnector>,
        clock: Arc<dyn Clock>,
        options: EnvironmentClientOptions,
    ) -> Self {
        let machine = EnvironmentMachine::new(options.backoff);
        let reconnect = ReconnectTracker::new(options.core_health);
        let (snapshot_tx, _) = watch::channel(EnvironmentConnectionSnapshot::default());
        let inner = Arc::new(ClientInner {
            target,
            options,
            connector,
            clock,
            machine: Mutex::new(machine),
            reconnect: Mutex::new(reconnect),
            relay_detail: std::sync::Mutex::new(RelayStateDetail::default()),
            connection: Mutex::new(None),
            snapshot_tx,
            wakeup: Notify::new(),
            jitter_counter: AtomicU32::new(1),
            tracker: TaskTracker::new(),
            shutdown: CancellationToken::new(),
        });
        let client = Self { inner };
        client.spawn_reconnect_supervisor();
        client.inner.wakeup.notify_one();
        client
    }

    /// Returns the latest connection view-model snapshot.
    #[must_use]
    pub fn snapshot(&self) -> EnvironmentConnectionSnapshot {
        self.inner.snapshot_tx.borrow().clone()
    }

    /// Subscribes to connection state snapshot updates.
    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<EnvironmentConnectionSnapshot> {
        self.inner.snapshot_tx.subscribe()
    }

    /// Returns the transport target this client connects to.
    #[must_use]
    pub fn target(&self) -> &TransportTarget {
        &self.inner.target
    }

    /// Executes `EnvironmentService/Hello` (retries once after silent reconnect on transport drop).
    pub async fn hello(&self) -> Result<HelloInfo, EnvironmentClientError> {
        self.call_idempotent(|conn, options| {
            Box::pin(async move {
                conn.hello(&options.app_version, &options.features, options.rpc_timeout)
                    .await
            })
        })
        .await
    }

    /// Executes `EnvironmentService/Status` (retries once after silent reconnect on transport drop).
    pub async fn status(&self) -> Result<DaemonStatus, EnvironmentClientError> {
        self.call_idempotent(|conn, options| {
            Box::pin(async move { conn.status(options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `EnvironmentService/Diagnostics` (retries once after silent reconnect on drop).
    pub async fn diagnostics(&self) -> Result<DaemonDiagnostics, EnvironmentClientError> {
        self.call_idempotent(|conn, options| {
            Box::pin(async move { conn.diagnostics(options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `WorkbenchService/GetCatalog` (retries once after silent reconnect on drop).
    pub async fn get_catalog(&self) -> Result<EnvironmentCatalog, EnvironmentClientError> {
        self.call_idempotent(|conn, options| {
            Box::pin(async move { conn.get_catalog(options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `InboxService/GetInbox` (retries once after silent reconnect on drop).
    pub async fn get_inbox(&self) -> Result<EnvironmentInbox, EnvironmentClientError> {
        self.call_idempotent(|conn, options| {
            Box::pin(async move { conn.get_inbox(options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `InboxService/GetInbox` returning the full snapshot (marks, parent refs, fallback, handoff).
    pub async fn get_inbox_snapshot(&self) -> Result<InboxSnapshotInfo, EnvironmentClientError> {
        self.call_idempotent(|conn, options| {
            Box::pin(async move { conn.get_inbox_snapshot(options.rpc_timeout).await })
        })
        .await
    }

    /// Opens an `InboxService/StreamInbox` server stream (retries once after silent reconnect).
    pub async fn stream_inbox(
        &self,
        resume_cursor: Option<InboxCursorInfo>,
    ) -> Result<Box<dyn InboxStreamPort>, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        let timeout = self.inner.options.rpc_timeout;
        match conn.stream_inbox(resume_cursor.clone(), timeout).await {
            Ok(stream) => Ok(stream),
            Err(err) => {
                if let Some(reason) = err.as_disconnect_reason() {
                    self.record_transport_lost(reason).await;
                    if self.attempt_connect_once().await.is_ok()
                        && let Some(fresh) = self.current_connection().await
                    {
                        return fresh.stream_inbox(resume_cursor, timeout).await;
                    }
                }
                Err(err)
            }
        }
    }

    /// Executes `InboxService/MarkInbox` (`read`, `unread`, `snooze`, `mute`, `unmute`, `pin`, `unpin`).
    pub async fn mark_inbox(
        &self,
        action: InboxMarkActionKind,
        target: InboxMarkTarget,
    ) -> Result<bool, EnvironmentClientError> {
        self.call_idempotent(move |conn, options| {
            let target = target.clone();
            Box::pin(async move { conn.mark_inbox(action, target, options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `InboxService/DecideOperationApproval` (`approve` or `decline`).
    pub async fn decide_operation_approval(
        &self,
        request_id: &str,
        decision: OperationApprovalDecisionKind,
    ) -> Result<OperationApprovalInfo, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        let res = conn
            .decide_operation_approval(request_id, decision, self.inner.options.rpc_timeout)
            .await;
        if let Err(ref err) = res {
            self.record_error_if_disconnect(err).await;
        }
        res
    }

    /// Opens an `InboxService/StreamInboxDisplay` server stream.
    pub async fn stream_inbox_display(
        &self,
        resume_cursor: Option<InboxCursorInfo>,
    ) -> Result<Box<dyn InboxDisplayStreamPort>, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        let timeout = self.inner.options.rpc_timeout;
        match conn
            .stream_inbox_display(resume_cursor.clone(), timeout)
            .await
        {
            Ok(stream) => Ok(stream),
            Err(err) => {
                if let Some(reason) = err.as_disconnect_reason() {
                    self.record_transport_lost(reason).await;
                    if self.attempt_connect_once().await.is_ok()
                        && let Some(fresh) = self.current_connection().await
                    {
                        return fresh.stream_inbox_display(resume_cursor, timeout).await;
                    }
                }
                Err(err)
            }
        }
    }

    /// Executes `NotificationsService/ReportHandoffFocus` (Local owner only, `DP-051`).
    pub async fn report_handoff_focus(
        &self,
        target: Option<HandoffFocusTarget>,
        since_ms: u64,
    ) -> Result<bool, EnvironmentClientError> {
        self.call_idempotent(move |conn, options| {
            let target = target.clone();
            Box::pin(async move {
                conn.report_handoff_focus(target, since_ms, options.rpc_timeout)
                    .await
            })
        })
        .await
    }

    /// Executes `NotificationsService/ReportHandoffPresence` (Local owner only, `DP-051`).
    pub async fn report_handoff_presence(
        &self,
        away: bool,
        at_ms: u64,
    ) -> Result<bool, EnvironmentClientError> {
        self.call_idempotent(move |conn, options| {
            Box::pin(async move {
                conn.report_handoff_presence(away, at_ms, options.rpc_timeout)
                    .await
            })
        })
        .await
    }

    /// Executes `LayoutService/ReadLayout` (retries once after silent reconnect on drop).
    pub async fn read_layout(
        &self,
        core_id: &str,
    ) -> Result<LayoutSnapshot, EnvironmentClientError> {
        let core_id = core_id.to_owned();
        self.call_idempotent(move |conn, options| {
            let core_id = core_id.clone();
            Box::pin(async move { conn.read_layout(&core_id, options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `LayoutService/EditLayout` (`CreateTerminal`). Never auto-replayed on ambiguous
    /// disconnect (ADR-0016 / coding standards).
    pub async fn create_terminal(
        &self,
        core_id: &str,
        version: u64,
        spec: CreateTerminalSpec,
    ) -> Result<LayoutEditOutcome, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        let res = conn
            .create_terminal(core_id, version, spec, self.inner.options.rpc_timeout)
            .await;
        if let Err(ref err) = res {
            self.record_error_if_disconnect(err).await;
        }
        res
    }

    /// Executes `LayoutService/EditLayout` (`RenameIntent` for a Space). Never auto-replayed.
    pub async fn rename_space(
        &self,
        core_id: &str,
        version: u64,
        space_id: &str,
        name: &str,
    ) -> Result<LayoutEditOutcome, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        let res = conn
            .rename_space(
                core_id,
                version,
                space_id,
                name,
                self.inner.options.rpc_timeout,
            )
            .await;
        if let Err(ref err) = res {
            self.record_error_if_disconnect(err).await;
        }
        res
    }

    /// Executes `CoreManagementService/LinkAccount` on the local Host daemon (connects the local
    /// Host daemon to the Relay immediately after Desktop sign-in, `DP-037`/`DP-038`).
    pub async fn link_account(
        &self,
        service_origin: &str,
        bearer: Option<&str>,
    ) -> Result<LinkAccountResult, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        let res = conn
            .link_account(service_origin, bearer, self.inner.options.rpc_timeout)
            .await;
        if let Err(ref err) = res {
            self.record_error_if_disconnect(err).await;
        }
        res
    }

    /// Lists devices and pending approvals on this Environment.
    pub async fn list_devices(&self) -> Result<EnvironmentDevicesInfo, EnvironmentClientError> {
        self.call_idempotent(|conn, options| {
            Box::pin(async move { conn.list_devices(options.rpc_timeout).await })
        })
        .await
    }

    /// Approves a pending device request on this Environment.
    pub async fn approve_device(
        &self,
        device_id: &str,
        expected_code: Option<&str>,
        expected_expires_at_ms: Option<i64>,
    ) -> Result<bool, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        let res = conn
            .approve_device(
                device_id,
                expected_code,
                expected_expires_at_ms,
                self.inner.options.rpc_timeout,
            )
            .await;
        if let Err(ref err) = res {
            self.record_error_if_disconnect(err).await;
        }
        res
    }

    /// Denies a pending device request on this Environment.
    pub async fn deny_device(&self, device_id: &str) -> Result<bool, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        let res = conn
            .deny_device(device_id, self.inner.options.rpc_timeout)
            .await;
        if let Err(ref err) = res {
            self.record_error_if_disconnect(err).await;
        }
        res
    }

    /// Confirms an auto-trusted new device on the local Environment (`OwnerAccessService`).
    pub async fn confirm_owner_device(
        &self,
        device_id: &str,
    ) -> Result<bool, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        let res = conn
            .confirm_owner_device(device_id, self.inner.options.rpc_timeout)
            .await;
        if let Err(ref err) = res {
            self.record_error_if_disconnect(err).await;
        }
        res
    }

    /// Revokes a trusted device on the local Environment (`OwnerAccessService`).
    pub async fn revoke_owner_device(
        &self,
        device_id: &str,
    ) -> Result<bool, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        let res = conn
            .revoke_owner_device(device_id, self.inner.options.rpc_timeout)
            .await;
        if let Err(ref err) = res {
            self.record_error_if_disconnect(err).await;
        }
        res
    }

    /// Restores a revoked device on the local Environment (`OwnerAccessService`).
    pub async fn restore_owner_device(
        &self,
        device_id: &str,
    ) -> Result<bool, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        let res = conn
            .restore_owner_device(device_id, self.inner.options.rpc_timeout)
            .await;
        if let Err(ref err) = res {
            self.record_error_if_disconnect(err).await;
        }
        res
    }

    /// Updates the new-device approval policy on the local Environment (`OwnerAccessService`).
    pub async fn set_owner_policy(&self, policy: &str) -> Result<String, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        let res = conn
            .set_owner_policy(policy, self.inner.options.rpc_timeout)
            .await;
        if let Err(ref err) = res {
            self.record_error_if_disconnect(err).await;
        }
        res
    }

    /// Opens a policy-approved raw mux stream on this Environment channel for the Web surface carrier.
    pub async fn open_raw_mux_stream(
        &self,
        priority: CarrierStreamPriority,
        compressible: bool,
        open_header: Vec<u8>,
    ) -> Result<Box<dyn CarrierStreamPort>, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        let res = conn.open_raw_mux_stream(priority, compressible, open_header);
        if let Err(ref err) = res {
            self.record_error_if_disconnect(err).await;
        }
        res
    }

    /// Opens a rev-7 binary `TerminalService/Records` stream on the active Environment session.
    pub async fn open_terminal_records_stream(
        &self,
        priority: TerminalStreamPriority,
    ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        match conn.open_terminal_records_stream(priority) {
            Ok(stream) => Ok(stream),
            Err(err) => {
                if let Some(reason) = err.as_disconnect_reason() {
                    self.record_transport_lost(reason).await;
                    if self.attempt_connect_once().await.is_ok()
                        && let Some(fresh) = self.current_connection().await
                    {
                        return fresh.open_terminal_records_stream(priority);
                    }
                }
                Err(err)
            }
        }
    }

    /// Executes a unary protobuf RPC on the active Environment channel (`idempotent` retries once
    /// after silent reconnect; non-idempotent writes never auto-replay).
    pub async fn unary_rpc_bytes(
        &self,
        method: &str,
        request: Vec<u8>,
        idempotent: bool,
    ) -> Result<Vec<u8>, EnvironmentClientError> {
        if idempotent {
            let method = method.to_owned();
            return self
                .call_idempotent(move |conn, options| {
                    let method = method.clone();
                    let request = request.clone();
                    Box::pin(async move {
                        conn.unary_rpc_bytes(&method, request, options.rpc_timeout)
                            .await
                    })
                })
                .await;
        }
        let conn = self.ensure_connected_handle().await?;
        let res = conn
            .unary_rpc_bytes(method, request, self.inner.options.rpc_timeout)
            .await;
        if let Err(ref err) = res
            && let Some(reason) = err.as_disconnect_reason()
        {
            self.record_transport_lost(reason).await;
        }
        res
    }

    /// Opens a server-streaming protobuf RPC on the active Environment channel.
    pub async fn open_server_stream_bytes(
        &self,
        method: &str,
        request: Vec<u8>,
    ) -> Result<Box<dyn RpcResponseStreamPort>, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        match conn.open_server_stream_bytes(method, request.clone()).await {
            Ok(stream) => Ok(stream),
            Err(err) => {
                if let Some(reason) = err.as_disconnect_reason() {
                    self.record_transport_lost(reason).await;
                    if self.attempt_connect_once().await.is_ok()
                        && let Some(fresh) = self.current_connection().await
                    {
                        return fresh.open_server_stream_bytes(method, request).await;
                    }
                }
                Err(err)
            }
        }
    }

    /// Requests an immediate reconnect attempt when disconnected or backing off.
    pub fn request_reconnect(&self) {
        self.inner.wakeup.notify_one();
    }

    /// Executes `BotsService/ListBots` (read-only; retries once after silent reconnect on drop).
    pub async fn list_bots(&self) -> Result<BotsListInfo, EnvironmentClientError> {
        let req = encode_list_bots_request();
        let bytes = self.unary_rpc_bytes(BOTS_LIST_PATH, req, true).await?;
        decode_list_bots_response(&bytes)
    }

    /// Opens a `BotsService/StreamBots` read-only server stream.
    pub async fn stream_bots(
        &self,
        bot_id: Option<&str>,
    ) -> Result<Box<dyn BotsStreamPort>, EnvironmentClientError> {
        let req = encode_stream_bots_request(bot_id);
        let stream = self.open_server_stream_bytes(BOTS_STREAM_PATH, req).await?;
        Ok(Box::new(RpcBotsStream::new(stream)))
    }

    /// Executes `BotsService/GetBotInbox` (read-only; retries once after silent reconnect on drop).
    pub async fn get_bot_inbox(&self) -> Result<BotInboxInfo, EnvironmentClientError> {
        let req = encode_get_bot_inbox_request();
        let bytes = self.unary_rpc_bytes(BOTS_GET_INBOX_PATH, req, true).await?;
        decode_get_bot_inbox_response(&bytes)
    }

    /// Executes `FilesService/FilesHello` (native Desktop client only; denied on Web carrier).
    pub async fn files_hello(&self) -> Result<FilesHelloInfo, EnvironmentClientError> {
        let req = encode_files_hello_request();
        let bytes = self.unary_rpc_bytes(FILES_HELLO_PATH, req, true).await?;
        decode_files_hello_response(&bytes)
    }

    /// Executes `FilesService/OpenRootForSpace` to resolve a Space's Git/directory root handle.
    pub async fn files_open_root_for_space(
        &self,
        environment_id: &str,
        core_id: &str,
        space_id: &str,
        operation_id: &str,
    ) -> Result<FilesRootInfo, EnvironmentClientError> {
        let req =
            encode_open_root_for_space_request(environment_id, core_id, space_id, operation_id);
        let bytes = self
            .unary_rpc_bytes(FILES_OPEN_ROOT_FOR_SPACE_PATH, req, true)
            .await?;
        decode_open_root_for_space_response(&bytes)
    }

    /// Executes `FilesService/OpenRootForFile` to resolve a root handle and relative path for a file.
    pub async fn files_open_root_for_file(
        &self,
        environment_id: &str,
        core_id: &str,
        path: &str,
        operation_id: &str,
    ) -> Result<OpenRootForFileInfo, EnvironmentClientError> {
        let req = encode_open_root_for_file_request(environment_id, core_id, path, operation_id);
        let bytes = self
            .unary_rpc_bytes(FILES_OPEN_ROOT_FOR_FILE_PATH, req, true)
            .await?;
        decode_open_root_for_file_response(&bytes)
    }

    /// Executes `FilesService/ResolveTerminalPath` against a terminal's active cell cwd.
    pub async fn files_resolve_terminal_path(
        &self,
        environment_id: &str,
        core_id: &str,
        terminal_id: &str,
        target: &FilesTerminalTarget,
        mode: FilesTerminalResolveModeInfo,
        operation_id: &str,
    ) -> Result<ResolveTerminalPathInfo, EnvironmentClientError> {
        let req = encode_resolve_terminal_path_request(
            environment_id,
            core_id,
            terminal_id,
            target,
            mode,
            operation_id,
        );
        let bytes = self
            .unary_rpc_bytes(FILES_RESOLVE_TERMINAL_PATH, req, true)
            .await?;
        decode_resolve_terminal_path_response(&bytes)
    }

    /// Executes `FilesService/ListDir` for lazy per-directory listing.
    pub async fn files_list_dir(
        &self,
        root: &str,
        path: &str,
        operation_id: &str,
    ) -> Result<ListDirInfo, EnvironmentClientError> {
        let req = encode_list_dir_request(root, path, operation_id);
        let bytes = self.unary_rpc_bytes(FILES_LIST_DIR_PATH, req, true).await?;
        decode_list_dir_response(&bytes)
    }

    /// Streams and collects `FilesService/ReadFile` metadata and content chunks.
    pub async fn files_read_file(
        &self,
        root: &str,
        path: &str,
        max_bytes: Option<u64>,
        purpose: FilesReadPurpose,
        operation_id: &str,
    ) -> Result<FilesReadFileResult, EnvironmentClientError> {
        let req = encode_read_file_request(root, path, max_bytes, purpose, operation_id);
        let mut stream = self
            .open_server_stream_bytes(FILES_READ_FILE_PATH, req)
            .await?;
        collect_read_file_stream(stream.as_mut()).await
    }

    /// Streams and collects `FilesService/ReadDiff` metadata and structured hunks.
    pub async fn files_read_diff(
        &self,
        root: &str,
        path: &str,
        operation_id: &str,
    ) -> Result<FilesReadDiffResult, EnvironmentClientError> {
        let req = encode_read_diff_request(root, path, operation_id);
        let mut stream = self
            .open_server_stream_bytes(FILES_READ_DIFF_PATH, req)
            .await?;
        collect_read_diff_stream(stream.as_mut()).await
    }

    /// Opens a `FilesService/Watch` server stream (on-demand while Files rail is open).
    pub async fn files_watch(
        &self,
        root: &str,
        operation_id: &str,
        session_id: &str,
    ) -> Result<Box<dyn FilesWatchStreamPort>, EnvironmentClientError> {
        let req = encode_watch_request(root, operation_id, session_id);
        let stream = self.open_server_stream_bytes(FILES_WATCH_PATH, req).await?;
        Ok(Box::new(RpcFilesWatchStream::new(stream)))
    }

    /// Opens a `FilesService/WatchChanges` server stream (on-demand while Files rail is open).
    pub async fn files_watch_changes(
        &self,
        root: &str,
        operation_id: &str,
        session_id: &str,
    ) -> Result<Box<dyn FilesWatchChangesStreamPort>, EnvironmentClientError> {
        let req = encode_watch_changes_request(root, operation_id, session_id);
        let stream = self
            .open_server_stream_bytes(FILES_WATCH_CHANGES_PATH, req)
            .await?;
        Ok(Box::new(RpcFilesWatchChangesStream::new(stream)))
    }

    /// Opens a `FilesService/Search` server stream.
    pub async fn files_search(
        &self,
        root: &str,
        query: &str,
        limit: Option<u32>,
        operation_id: &str,
    ) -> Result<Box<dyn FilesSearchStreamPort>, EnvironmentClientError> {
        let req = encode_search_request(root, query, limit, operation_id);
        let stream = self
            .open_server_stream_bytes(FILES_SEARCH_PATH, req)
            .await?;
        Ok(Box::new(RpcFilesSearchStream::new(stream)))
    }

    /// Executes `FilesService/SetOpenFiles` to report open FilePeek/file-pane paths for watch priority.
    pub async fn files_set_open_files(
        &self,
        session_id: &str,
        root: &str,
        paths: &[String],
    ) -> Result<(), EnvironmentClientError> {
        let req = encode_set_open_files_request(session_id, root, paths);
        let bytes = self
            .unary_rpc_bytes(FILES_SET_OPEN_FILES_PATH, req, true)
            .await?;
        decode_set_open_files_response(&bytes)
    }

    /// Executes `FilesService/CancelOperation` to cancel an in-flight Files RPC.
    pub async fn files_cancel_operation(
        &self,
        operation_id: &str,
    ) -> Result<bool, EnvironmentClientError> {
        let req = encode_cancel_operation_request(operation_id);
        let bytes = self
            .unary_rpc_bytes(FILES_CANCEL_OPERATION_PATH, req, false)
            .await?;
        decode_cancel_operation_response(&bytes)
    }

    /// Executes `WorktreeService/GetWorktreeCatalog` (`DP-078`).
    pub async fn get_worktree_catalog(
        &self,
        core_id: &str,
        space_id: &str,
        source: Option<crate::worktree::WorktreeSourceInfo>,
        branch: Option<String>,
    ) -> Result<crate::worktree::WorktreeCatalogInfo, EnvironmentClientError> {
        let core_id = core_id.to_owned();
        let space_id = space_id.to_owned();
        self.call_idempotent(move |conn, opts| {
            let core_id = core_id.clone();
            let space_id = space_id.clone();
            let source = source.clone();
            let branch = branch.clone();
            Box::pin(async move {
                conn.get_worktree_catalog(
                    &core_id,
                    &space_id,
                    source.as_ref(),
                    branch.as_deref(),
                    opts.rpc_timeout,
                )
                .await
            })
        })
        .await
    }

    /// Executes `WorktreeService/EnterWorktree` with either an existing checkout (`Open`) or a
    /// branch plan (`Branch`, including creating a new branch).
    pub async fn enter_worktree(
        &self,
        core_id: &str,
        space_id: &str,
        source: &crate::worktree::WorktreeSourceInfo,
        choice: &crate::worktree::EnterWorktreeChoice,
    ) -> Result<crate::worktree::EnterWorktreeInfo, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        let res = conn
            .enter_worktree(
                core_id,
                space_id,
                source,
                choice,
                self.inner.options.rpc_timeout,
            )
            .await;
        if let Err(ref err) = res {
            self.record_error_if_disconnect(err).await;
        }
        res
    }

    /// Executes `WorktreeService/EnterWorktree` with `WorktreeOpenChoice` (`DP-078`).
    pub async fn enter_worktree_open(
        &self,
        core_id: &str,
        space_id: &str,
        source: &crate::worktree::WorktreeSourceInfo,
        path: &str,
    ) -> Result<crate::worktree::EnterWorktreeInfo, EnvironmentClientError> {
        let choice = crate::worktree::EnterWorktreeChoice::Open {
            path: path.to_owned(),
        };
        self.enter_worktree(core_id, space_id, source, &choice)
            .await
    }

    /// Executes `WorktreeService/GetAgentAvailability`.
    pub async fn get_agent_availability(
        &self,
        core_id: &str,
    ) -> Result<crate::worktree::AgentAvailabilityInfo, EnvironmentClientError> {
        let core_id = core_id.to_owned();
        self.call_idempotent(move |conn, opts| {
            let core_id = core_id.clone();
            Box::pin(async move {
                conn.get_agent_availability(&core_id, opts.rpc_timeout)
                    .await
            })
        })
        .await
    }

    /// Executes `WorktreeService/SummonScratch` (`DP-091`, `DP-112`).
    pub async fn summon_scratch(
        &self,
        target: crate::worktree::ScratchSummonTarget,
    ) -> Result<crate::worktree::ScratchTerminalInfo, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        let res = conn
            .summon_scratch(target, self.inner.options.rpc_timeout)
            .await;
        if let Err(ref err) = res {
            self.record_error_if_disconnect(err).await;
        }
        res
    }

    /// Executes `WorktreeService/RemoveScratch`.
    pub async fn remove_scratch(
        &self,
        environment_id: &str,
        core_id: &str,
        terminal_id: &str,
    ) -> Result<bool, EnvironmentClientError> {
        let conn = self.ensure_connected_handle().await?;
        let res = conn
            .remove_scratch(
                environment_id,
                core_id,
                terminal_id,
                self.inner.options.rpc_timeout,
            )
            .await;
        if let Err(ref err) = res {
            self.record_error_if_disconnect(err).await;
        }
        res
    }

    /// Returns the latest local core health and slow-directory freshness snapshot.
    pub async fn core_health_snapshot(&self) -> CoreHealthSnapshot {
        self.inner.reconnect.lock().await.snapshot()
    }

    /// Subscribes to local core health snapshot updates.
    pub async fn subscribe_core_health(&self) -> watch::Receiver<CoreHealthSnapshot> {
        self.inner.reconnect.lock().await.subscribe()
    }

    /// Returns sanitized client-side connection log entries (never carries secrets or terminal bytes).
    pub async fn client_connection_log(&self) -> Vec<ClientConnectionLogEntry> {
        self.inner.reconnect.lock().await.connection_log()
    }

    /// Feeds an [`EnvironmentStreamEvent`] into the client's `CoreHealthMachine`.
    pub async fn ingest_stream_event(&self, event: &EnvironmentStreamEvent) {
        let now = self.inner.clock.now();
        let generation = self.snapshot().generation;
        self.inner
            .reconnect
            .lock()
            .await
            .ingest_stream_event(event, now, generation);
    }

    /// Applies an explicit [`CoreHealthEvent`] (for example `RetryRequested` or `Tick`).
    pub async fn apply_core_health_event(&self, event: CoreHealthEvent) {
        let now = self.inner.clock.now();
        let seed = self.next_jitter_seed();
        let generation = self.snapshot().generation;
        let _ = self
            .inner
            .reconnect
            .lock()
            .await
            .transition(event, now, seed, generation);
    }

    /// Transitions the environment connection into planned-restart drain mode (DP-023) so
    /// user-facing disconnect notices are suppressed while the replacement daemon takes over.
    pub async fn begin_planned_restart(&self, target_pid: Option<u64>) {
        self.close_active_connection().await;
        let now = self.inner.clock.now();
        let seed = self.next_jitter_seed();
        let generation = {
            let mut machine = self.inner.machine.lock().await;
            let _ = machine.transition(
                ConnectionEvent::PlannedRestartStarted { target_pid },
                now,
                seed,
            );
            self.publish_snapshot(&machine);
            machine.generation()
        };
        self.inner
            .reconnect
            .lock()
            .await
            .record_log(crate::reconnect::ClientConnectionLogEntry {
                at_ms: now.0,
                stage: "restart".to_owned(),
                code: "planned_restart".to_owned(),
                duration_ms: None,
                attempt: None,
                generation: Some(generation),
                outcome: "draining".to_owned(),
            });
        self.inner.wakeup.notify_one();
    }

    /// Notifies `EnvironmentMachine` and `CoreHealthMachine` of an OS sleep or wake event (DP-001).
    pub async fn apply_power_event(&self, event: CorePowerEvent) {
        let now = self.inner.clock.now();
        let seed = self.next_jitter_seed();
        let conn_event = match event {
            CorePowerEvent::Suspend => ConnectionEvent::SystemSuspended,
            CorePowerEvent::Resume => ConnectionEvent::SystemResumed,
        };
        let generation = {
            let mut machine = self.inner.machine.lock().await;
            let _ = machine.transition(conn_event, now, seed);
            self.publish_snapshot(&machine);
            machine.generation()
        };
        let _ = self
            .inner
            .reconnect
            .lock()
            .await
            .ingest_power_event(event, now, generation);
        if event == CorePowerEvent::Resume {
            self.inner.wakeup.notify_one();
        }
    }

    pub(crate) async fn ingest_core_state(&self, state: &CoreStateSnapshot) {
        let now = self.inner.clock.now();
        let generation = self.snapshot().generation;
        self.inner
            .reconnect
            .lock()
            .await
            .ingest_core_state(state, now, generation);
    }

    pub(crate) fn rpc_timeout(&self) -> Duration {
        self.inner.options.rpc_timeout
    }

    pub(crate) async fn ensure_connected_port(
        &self,
    ) -> Result<Arc<dyn EnvironmentConnectionPort>, EnvironmentClientError> {
        self.ensure_connected_handle().await
    }

    pub(crate) async fn reconnect_after_disconnect(
        &self,
        err: &EnvironmentClientError,
    ) -> Option<Arc<dyn EnvironmentConnectionPort>> {
        let reason = err.as_disconnect_reason()?;
        self.record_transport_lost(reason).await;
        if self.attempt_connect_once().await.is_ok() {
            return self.current_connection().await;
        }
        None
    }

    pub(crate) async fn call_idempotent_rpc<T, F>(&self, op: F) -> Result<T, EnvironmentClientError>
    where
        F: Fn(
            Arc<dyn EnvironmentConnectionPort>,
            EnvironmentClientOptions,
        ) -> crate::transport::BoxFuture<'static, Result<T, EnvironmentClientError>>,
    {
        self.call_idempotent(op).await
    }

    /// Explicitly retries connecting even from a non-retryable terminal state such as
    /// `DeviceRevoked` (`DP-032` Retry button after device access is restored).
    pub async fn retry_connect(&self) -> Result<(), EnvironmentClientError> {
        self.close_active_connection().await;
        {
            let mut detail = self
                .inner
                .relay_detail
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            detail.revoked = false;
            detail.offline = false;
        }
        let res = self.attempt_connect_once().await;
        self.inner.wakeup.notify_one();
        res
    }

    /// Gracefully shuts down the background reconnect task and closes the active transport.
    pub async fn shutdown(&self) {
        self.inner.shutdown.cancel();
        self.inner.wakeup.notify_waiters();
        let now = self.inner.clock.now();
        let actions = {
            let mut machine = self.inner.machine.lock().await;
            let actions = machine.transition(ConnectionEvent::DisconnectRequested, now, 0);
            self.publish_snapshot(&machine);
            actions
        };
        if actions
            .iter()
            .any(|action| matches!(action, ConnectionAction::CloseTransport))
        {
            self.close_active_connection().await;
        }
        self.inner.tracker.close();
        self.inner.tracker.wait().await;
    }

    async fn call_idempotent<T, F>(&self, op: F) -> Result<T, EnvironmentClientError>
    where
        F: Fn(
            Arc<dyn EnvironmentConnectionPort>,
            EnvironmentClientOptions,
        ) -> crate::transport::BoxFuture<'static, Result<T, EnvironmentClientError>>,
    {
        if self.inner.shutdown.is_cancelled() {
            return Err(EnvironmentClientError::Closed);
        }
        let conn = self.ensure_connected_handle().await?;
        match op(conn, self.inner.options.clone()).await {
            Ok(value) => Ok(value),
            Err(err) => {
                let Some(reason) = err.as_disconnect_reason() else {
                    return Err(err);
                };
                self.record_error_if_disconnect(&err).await;
                if !reason.is_retryable() {
                    return Err(err);
                }
                // Silent reconnect attempt: if the daemon restarted on the same socket, recover
                // transparently on the very next call.
                self.attempt_connect_once().await?;
                let fresh = self
                    .current_connection()
                    .await
                    .ok_or(EnvironmentClientError::NotConnected)?;
                op(fresh, self.inner.options.clone()).await
            }
        }
    }

    async fn ensure_connected_handle(
        &self,
    ) -> Result<Arc<dyn EnvironmentConnectionPort>, EnvironmentClientError> {
        if self.inner.shutdown.is_cancelled() {
            return Err(EnvironmentClientError::Closed);
        }
        if let Some(conn) = self.current_connection().await {
            return Ok(conn);
        }
        self.attempt_connect_once().await?;
        self.current_connection()
            .await
            .ok_or(EnvironmentClientError::NotConnected)
    }

    async fn current_connection(&self) -> Option<Arc<dyn EnvironmentConnectionPort>> {
        self.inner.connection.lock().await.clone()
    }

    async fn close_active_connection(&self) {
        let old = self.inner.connection.lock().await.take();
        if let Some(conn) = old {
            conn.close();
        }
    }

    async fn record_error_if_disconnect(&self, err: &EnvironmentClientError) {
        let Some(reason) = err.as_disconnect_reason() else {
            return;
        };
        self.update_relay_detail_for_error(err);
        self.record_transport_lost(reason).await;
    }

    fn update_relay_detail_for_error(&self, err: &EnvironmentClientError) {
        let mut detail = self
            .inner
            .relay_detail
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match err {
            EnvironmentClientError::ApprovalPending {
                verification_code,
                expires_at_ms,
            } => {
                detail.approval_pending_code = Some(verification_code.clone());
                detail.approval_expires_at_ms = *expires_at_ms;
                detail.revoked = false;
                detail.offline = false;
            }
            EnvironmentClientError::DeviceRevoked => {
                detail.approval_pending_code = None;
                detail.approval_expires_at_ms = 0;
                detail.revoked = true;
                detail.offline = false;
            }
            EnvironmentClientError::ComputerOffline(_) | EnvironmentClientError::Transport(_) => {
                detail.approval_pending_code = None;
                detail.approval_expires_at_ms = 0;
                detail.revoked = false;
                if matches!(self.inner.target, TransportTarget::Relay(_)) {
                    detail.offline = true;
                }
            }
            _ => {}
        }
    }

    fn clear_relay_detail(&self) {
        let mut detail = self
            .inner
            .relay_detail
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *detail = RelayStateDetail::default();
    }

    async fn record_transport_lost(&self, reason: DisconnectReason) {
        self.close_active_connection().await;
        let now = self.inner.clock.now();
        let seed = self.next_jitter_seed();
        {
            let mut machine = self.inner.machine.lock().await;
            let _ = machine.transition(ConnectionEvent::TransportLost { reason }, now, seed);
            self.publish_snapshot(&machine);
        }
        self.inner.wakeup.notify_one();
    }

    async fn attempt_connect_once(&self) -> Result<(), EnvironmentClientError> {
        if self.inner.shutdown.is_cancelled() {
            return Err(EnvironmentClientError::Closed);
        }
        let now = self.inner.clock.now();
        let seed = self.next_jitter_seed();
        let should_open = {
            let mut machine = self.inner.machine.lock().await;
            let actions = machine.transition(ConnectionEvent::ConnectRequested, now, seed);
            self.publish_snapshot(&machine);
            actions
                .iter()
                .any(|action| matches!(action, ConnectionAction::OpenTransport { .. }))
        };
        if !should_open && self.current_connection().await.is_some() {
            return Ok(());
        }

        let conn_box = match self
            .inner
            .connector
            .connect(&self.inner.target, self.inner.options.rpc_timeout)
            .await
        {
            Ok(conn) => conn,
            Err(err) => {
                self.update_relay_detail_for_error(&err);
                let reason = err
                    .as_disconnect_reason()
                    .unwrap_or(DisconnectReason::TransportClosed);
                let now = self.inner.clock.now();
                let seed = self.next_jitter_seed();
                let mut machine = self.inner.machine.lock().await;
                let _ = machine.transition(ConnectionEvent::ConnectFailed { reason }, now, seed);
                self.publish_snapshot(&machine);
                return Err(err);
            }
        };

        let conn: Arc<dyn EnvironmentConnectionPort> = Arc::from(conn_box);
        {
            let now = self.inner.clock.now();
            let mut machine = self.inner.machine.lock().await;
            let _ = machine.transition(ConnectionEvent::TransportOpened, now, 0);
            self.publish_snapshot(&machine);
        }

        match conn
            .hello(
                &self.inner.options.app_version,
                &self.inner.options.features,
                self.inner.options.rpc_timeout,
            )
            .await
        {
            Ok(hello) => {
                let daemon_pid = hello.daemon.as_ref().map_or(0, |d| d.pid);
                let environment_id = hello
                    .daemon
                    .as_ref()
                    .map(|d| d.environment_id.clone())
                    .unwrap_or_default();
                *self.inner.connection.lock().await = Some(Arc::clone(&conn));
                self.clear_relay_detail();
                let now = self.inner.clock.now();
                let mut machine = self.inner.machine.lock().await;
                let _ = machine.transition(
                    ConnectionEvent::HelloAccepted {
                        daemon_pid,
                        environment_id,
                        protocol_version: hello.protocol_version,
                    },
                    now,
                    0,
                );
                self.publish_snapshot(&machine);
                drop(machine);
                self.spawn_connection_close_watcher(conn);
                Ok(())
            }
            Err(err) => {
                conn.close();
                self.update_relay_detail_for_error(&err);
                let reason = err
                    .as_disconnect_reason()
                    .unwrap_or(DisconnectReason::TransportClosed);
                let now = self.inner.clock.now();
                let seed = self.next_jitter_seed();
                let mut machine = self.inner.machine.lock().await;
                let _ = machine.transition(ConnectionEvent::ConnectFailed { reason }, now, seed);
                self.publish_snapshot(&machine);
                Err(err)
            }
        }
    }

    fn spawn_connection_close_watcher(&self, conn: Arc<dyn EnvironmentConnectionPort>) {
        let client = self.clone();
        let shutdown = self.inner.shutdown.clone();
        drop(self.inner.tracker.spawn(async move {
            let reason = tokio::select! {
                () = shutdown.cancelled() => return,
                res = conn.wait_closed() => res,
            };
            let Some(reason_text) = reason else {
                return;
            };
            let still_current = client
                .current_connection()
                .await
                .is_some_and(|current| Arc::ptr_eq(&current, &conn));
            if !still_current {
                return;
            }
            let lower = reason_text.to_lowercase();
            let err = if lower.contains("revoked") || lower.contains("permission_denied") {
                EnvironmentClientError::DeviceRevoked
            } else if matches!(client.inner.target, TransportTarget::Relay(_)) {
                EnvironmentClientError::ComputerOffline(reason_text)
            } else {
                EnvironmentClientError::Transport(reason_text)
            };
            client.record_error_if_disconnect(&err).await;
        }));
    }

    fn spawn_reconnect_supervisor(&self) {
        let client = self.clone();
        let shutdown = self.inner.shutdown.clone();
        drop(self.inner.tracker.spawn(async move {
            loop {
                let next_sleep = {
                    let machine = client.inner.machine.lock().await;
                    match machine.state() {
                        ConnectionState::Reconnecting { next_retry_at, .. } => {
                            let now = client.inner.clock.now();
                            Some(duration_until(*next_retry_at, now))
                        }
                        ConnectionState::Disconnected => Some(Duration::from_millis(
                            client.inner.options.backoff.initial_ms,
                        )),
                        ConnectionState::Connected { .. }
                        | ConnectionState::Connecting { .. }
                        | ConnectionState::Handshaking { .. }
                        | ConnectionState::Failed { .. } => None,
                    }
                };

                match next_sleep {
                    Some(delay) => {
                        tokio::select! {
                            () = shutdown.cancelled() => break,
                            () = client.inner.wakeup.notified() => {}
                            () = tokio::time::sleep(delay) => {}
                        }
                    }
                    None => {
                        tokio::select! {
                            () = shutdown.cancelled() => break,
                            () = client.inner.wakeup.notified() => {}
                        }
                    }
                }
                if shutdown.is_cancelled() {
                    break;
                }
                let should_try = {
                    let machine = client.inner.machine.lock().await;
                    matches!(
                        machine.state(),
                        ConnectionState::Disconnected | ConnectionState::Reconnecting { .. }
                    )
                };
                if should_try && let Err(err) = client.attempt_connect_once().await {
                    tracing::debug!(error = %err, "environment reconnect attempt deferred");
                }
            }
        }));
    }

    fn next_jitter_seed(&self) -> u32 {
        self.inner.jitter_counter.fetch_add(1, Ordering::Relaxed)
    }

    fn publish_snapshot(&self, machine: &EnvironmentMachine) {
        let planned_restart = machine.is_planned_restart();
        let power_suspended = machine.is_power_suspended();
        let suppress_interruption_notice = machine.suppress_interruption_notice();
        let consecutive_failures = machine.consecutive_failures();
        let detail = self
            .inner
            .relay_detail
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let snapshot = match machine.state() {
            ConnectionState::Connected {
                generation,
                daemon_pid,
                environment_id,
                protocol_version,
            } => EnvironmentConnectionSnapshot {
                state_label: machine.state().label(),
                connected: true,
                generation: *generation,
                daemon_pid: *daemon_pid,
                environment_id: environment_id.clone(),
                protocol_version: *protocol_version,
                planned_restart,
                power_suspended,
                suppress_interruption_notice,
                consecutive_failures,
                approval_pending_code: None,
                approval_expires_at_ms: 0,
                revoked: false,
                offline: false,
            },
            other => EnvironmentConnectionSnapshot {
                state_label: other.label(),
                connected: false,
                generation: machine.generation(),
                daemon_pid: 0,
                environment_id: match &self.inner.target {
                    TransportTarget::Relay(r) => r.environment_id.clone(),
                    TransportTarget::Local { .. } => String::new(),
                },
                protocol_version: 0,
                planned_restart,
                power_suspended,
                suppress_interruption_notice,
                consecutive_failures,
                approval_pending_code: detail.approval_pending_code,
                approval_expires_at_ms: detail.approval_expires_at_ms,
                revoked: detail.revoked,
                offline: detail.offline,
            },
        };
        let _ = self.inner.snapshot_tx.send_replace(snapshot);
    }
}

fn duration_until(target: UnixMs, now: UnixMs) -> Duration {
    target
        .saturating_duration_since(now)
        .max(Duration::from_millis(10))
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicU64};

    use sigo_types::time::FakeClock;

    use super::*;
    use crate::transport::BoxFuture;
    use crate::types::{CatalogTargetInfo, CatalogTerminalInfo, CoreHealth, DaemonDescriptorInfo};

    struct FakeRecordsStream;

    impl RecordsStreamPort for FakeRecordsStream {
        fn send(&self, _bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
            Box::pin(async { Ok(()) })
        }

        fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
            Box::pin(async { Ok(None) })
        }

        fn close(&self) {}
    }

    struct FakeConnection {
        pid: u64,
        alive: Arc<AtomicBool>,
    }

    impl FakeConnection {
        fn check_alive(&self) -> Result<(), EnvironmentClientError> {
            if self.alive.load(Ordering::Acquire) {
                Ok(())
            } else {
                Err(EnvironmentClientError::Transport(String::from(
                    "daemon restarted",
                )))
            }
        }
    }

    impl EnvironmentConnectionPort for FakeConnection {
        fn hello<'a>(
            &'a self,
            app_version: &'a str,
            features: &'a [String],
            _timeout: Duration,
        ) -> BoxFuture<'a, Result<HelloInfo, EnvironmentClientError>> {
            let app_version = app_version.to_owned();
            let features = features.to_vec();
            Box::pin(async move {
                self.check_alive()?;
                Ok(HelloInfo {
                    protocol_version: 1,
                    app_version,
                    features,
                    daemon: Some(DaemonDescriptorInfo {
                        environment_id: String::from("env-fake"),
                        app_version: String::from("0.1.0"),
                        pid: self.pid,
                        started_at_ms: 1_000,
                        host: String::from("cli"),
                    }),
                    degraded: vec![],
                })
            })
        }

        fn status(
            &self,
            _timeout: Duration,
        ) -> BoxFuture<'_, Result<DaemonStatus, EnvironmentClientError>> {
            Box::pin(async move {
                self.check_alive()?;
                Ok(DaemonStatus {
                    daemon: Some(DaemonDescriptorInfo {
                        environment_id: String::from("env-fake"),
                        app_version: String::from("0.1.0"),
                        pid: self.pid,
                        started_at_ms: 1_000,
                        host: String::from("cli"),
                    }),
                    link_state: String::from("not_linked"),
                    service_origin: String::new(),
                    trusted_devices: 0,
                    workbench_origin: String::new(),
                    degraded: vec![],
                })
            })
        }

        fn diagnostics(
            &self,
            _timeout: Duration,
        ) -> BoxFuture<'_, Result<DaemonDiagnostics, EnvironmentClientError>> {
            Box::pin(async move {
                self.check_alive()?;
                Ok(DaemonDiagnostics {
                    daemon: Some(DaemonDescriptorInfo {
                        environment_id: String::from("env-fake"),
                        app_version: String::from("0.1.0"),
                        pid: self.pid,
                        started_at_ms: 1_000,
                        host: String::from("cli"),
                    }),
                    core_health: CoreHealth::Reachable,
                    degraded: vec![],
                })
            })
        }

        fn get_catalog(
            &self,
            _timeout: Duration,
        ) -> BoxFuture<'_, Result<EnvironmentCatalog, EnvironmentClientError>> {
            Box::pin(async move {
                self.check_alive()?;
                Ok(EnvironmentCatalog {
                    environment_id: String::from("env-fake"),
                    name: String::from("This computer"),
                    targets: vec![CatalogTargetInfo {
                        id: String::from("core-1"),
                        name: String::from("default"),
                        socket_path: String::from("/tmp/hc.sock"),
                        status: String::from("ready"),
                        spaces: vec![],
                        terminals: vec![CatalogTerminalInfo {
                            terminal_id: String::from("t1"),
                            name: String::from("shell"),
                            title: String::from("zsh"),
                            state: String::from("idle"),
                        }],
                    }],
                })
            })
        }

        fn read_layout<'a>(
            &'a self,
            _core_id: &'a str,
            _timeout: Duration,
        ) -> BoxFuture<'a, Result<LayoutSnapshot, EnvironmentClientError>> {
            Box::pin(async move {
                self.check_alive()?;
                Ok(LayoutSnapshot {
                    version: 1,
                    value_json: None,
                })
            })
        }

        fn create_terminal<'a>(
            &'a self,
            _core_id: &'a str,
            version: u64,
            _spec: CreateTerminalSpec,
            _timeout: Duration,
        ) -> BoxFuture<'a, Result<LayoutEditOutcome, EnvironmentClientError>> {
            Box::pin(async move {
                self.check_alive()?;
                Ok(LayoutEditOutcome::Settled {
                    version: version + 1,
                    created_tab_id: Some(String::from("tab-1")),
                    created_pane_id: Some(String::from("pane-1")),
                    focused_pane_id: Some(String::from("pane-1")),
                })
            })
        }

        fn open_terminal_records_stream(
            &self,
            _priority: TerminalStreamPriority,
        ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
            self.check_alive()?;
            Ok(Box::new(FakeRecordsStream))
        }

        fn prepare_restart(
            &self,
            _next_executable: Option<String>,
            _timeout: Duration,
        ) -> BoxFuture<'_, Result<crate::core_mgmt::PrepareRestartInfo, EnvironmentClientError>>
        {
            let next_pid = self.pid + 1;
            Box::pin(async move {
                self.check_alive()?;
                Ok(crate::core_mgmt::PrepareRestartInfo {
                    new_pid: next_pid,
                    transferred_streams: 2,
                    listener_inherited: true,
                })
            })
        }

        fn report_core_power(
            &self,
            event: CorePowerEvent,
            _at_ms: i64,
            _timeout: Duration,
        ) -> BoxFuture<'_, Result<crate::core_mgmt::CorePowerReport, EnvironmentClientError>>
        {
            let state = match event {
                CorePowerEvent::Suspend => crate::core_mgmt::CorePowerStatus::Suspended,
                CorePowerEvent::Resume => crate::core_mgmt::CorePowerStatus::Probing,
            };
            Box::pin(async move {
                self.check_alive()?;
                Ok(crate::core_mgmt::CorePowerReport { ok: true, state })
            })
        }

        fn close(&self) {
            self.alive.store(false, Ordering::Release);
        }
    }

    struct FakeConnector {
        next_pid: AtomicU64,
        last_alive: std::sync::Mutex<Option<Arc<AtomicBool>>>,
    }

    impl FakeConnector {
        fn new() -> Self {
            Self {
                next_pid: AtomicU64::new(1000),
                last_alive: std::sync::Mutex::new(None),
            }
        }

        fn simulate_daemon_restart(&self) {
            if let Some(alive) = self.last_alive.lock().unwrap().as_ref() {
                alive.store(false, Ordering::Release);
            }
        }
    }

    impl EnvironmentConnector for FakeConnector {
        fn connect<'a>(
            &'a self,
            _target: &'a TransportTarget,
            _timeout: Duration,
        ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, EnvironmentClientError>>
        {
            let pid = self.next_pid.fetch_add(1, Ordering::Relaxed);
            let alive = Arc::new(AtomicBool::new(true));
            *self.last_alive.lock().unwrap() = Some(Arc::clone(&alive));
            Box::pin(async move {
                Ok(Box::new(FakeConnection { pid, alive }) as Box<dyn EnvironmentConnectionPort>)
            })
        }
    }

    #[tokio::test]
    async fn fake_port_connects_reads_rpcs_and_reconnects_silently_on_restart() {
        let connector = Arc::new(FakeConnector::new());
        let clock = Arc::new(FakeClock::new(UnixMs(10_000)));
        let client = EnvironmentClient::connect_with_ports(
            TransportTarget::Local {
                state_dir: PathBuf::from("/tmp/fake-sigo"),
            },
            Arc::clone(&connector) as Arc<dyn EnvironmentConnector>,
            clock,
            EnvironmentClientOptions::default(),
        )
        .await
        .unwrap();

        assert!(client.snapshot().connected);
        assert_eq!(client.snapshot().daemon_pid, 1000);
        assert_eq!(client.snapshot().generation, 1);

        let hello = client.hello().await.unwrap();
        assert_eq!(hello.protocol_version, 1);
        assert_eq!(hello.daemon.unwrap().pid, 1000);

        let status = client.status().await.unwrap();
        assert_eq!(status.daemon.unwrap().pid, 1000);

        let diag = client.diagnostics().await.unwrap();
        assert_eq!(diag.core_health, CoreHealth::Reachable);

        let catalog = client.get_catalog().await.unwrap();
        assert_eq!(catalog.targets.len(), 1);
        assert_eq!(catalog.targets[0].terminals[0].terminal_id, "t1");

        // Simulate daemon restart: active transport drops, next status() reconnects silently.
        connector.simulate_daemon_restart();
        let recovered = client.status().await.unwrap();
        assert_eq!(recovered.daemon.unwrap().pid, 1001);
        assert_eq!(client.snapshot().generation, 2);
        assert_eq!(client.snapshot().daemon_pid, 1001);

        client.shutdown().await;
        assert!(!client.snapshot().connected);
    }

    #[tokio::test]
    async fn fake_port_handles_planned_restart_and_power_events() {
        let connector = Arc::new(FakeConnector::new());
        let clock = Arc::new(FakeClock::new(UnixMs(20_000)));
        let client = EnvironmentClient::connect_with_ports(
            TransportTarget::Local {
                state_dir: PathBuf::from("/tmp/fake-sigo-restart"),
            },
            Arc::clone(&connector) as Arc<dyn EnvironmentConnector>,
            clock,
            EnvironmentClientOptions::default(),
        )
        .await
        .unwrap();

        let suspend = client
            .report_core_power(CorePowerEvent::Suspend, 20_100)
            .await
            .unwrap();
        assert_eq!(suspend.state, crate::core_mgmt::CorePowerStatus::Suspended);
        assert!(client.snapshot().power_suspended);

        let resume = client
            .report_core_power(CorePowerEvent::Resume, 20_500)
            .await
            .unwrap();
        assert_eq!(resume.state, crate::core_mgmt::CorePowerStatus::Probing);
        assert!(!client.snapshot().power_suspended);

        let handoff = client.prepare_restart(None).await.unwrap();
        assert_eq!(handoff.new_pid, 1001);
        assert!(handoff.listener_inherited);

        // Next call silently reconnects and clears planned_restart.
        let status = client.status().await.unwrap();
        assert_eq!(status.daemon.unwrap().pid, 1001);
        assert_eq!(client.snapshot().generation, 2);
        assert!(!client.snapshot().planned_restart);

        client.shutdown().await;
    }

    #[tokio::test]
    async fn fake_port_handles_operation_approval_inbox_display_new_branch_worktree_and_agent_availability()
     {
        use std::collections::VecDeque;

        use crate::inbox_handoff::{
            InboxDisplayEntryInfo, InboxDisplaySnapshotInfo, InboxDisplayStreamEvent,
            InboxMarkInfo, OperationApprovalStateKind,
        };
        use crate::worktree::{
            AgentAvailabilityInfo, AgentPresetAvailabilityInfo, EnterWorktreeChoice,
            EnterWorktreeInfo, WorktreeBranchPlanInfo, WorktreeBranchPlanKindInfo,
            WorktreeSourceInfo,
        };

        struct FakeDisplayStream {
            events: VecDeque<InboxDisplayStreamEvent>,
        }

        impl InboxDisplayStreamPort for FakeDisplayStream {
            fn next_event(
                &mut self,
            ) -> BoxFuture<'_, Result<Option<InboxDisplayStreamEvent>, EnvironmentClientError>>
            {
                let next = self.events.pop_front();
                Box::pin(async move { Ok(next) })
            }

            fn close(&mut self) {
                self.events.clear();
            }
        }

        struct ExtendedFakeConn {
            recorded_branch: Arc<std::sync::Mutex<Option<(String, WorktreeBranchPlanInfo)>>>,
        }

        impl EnvironmentConnectionPort for ExtendedFakeConn {
            fn hello<'a>(
                &'a self,
                app_version: &'a str,
                features: &'a [String],
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<HelloInfo, EnvironmentClientError>> {
                let app_version = app_version.to_owned();
                let features = features.to_vec();
                Box::pin(async move {
                    Ok(HelloInfo {
                        protocol_version: 2,
                        app_version,
                        features,
                        daemon: Some(DaemonDescriptorInfo {
                            environment_id: String::from("env-ext"),
                            app_version: String::from("0.1.0"),
                            pid: 2026,
                            started_at_ms: 1_000,
                            host: String::from("fake-host"),
                        }),
                        degraded: vec![],
                    })
                })
            }

            fn status(
                &self,
                _timeout: Duration,
            ) -> BoxFuture<'_, Result<DaemonStatus, EnvironmentClientError>> {
                Box::pin(async {
                    Ok(DaemonStatus {
                        daemon: None,
                        link_state: String::from("linked"),
                        service_origin: String::new(),
                        trusted_devices: 1,
                        workbench_origin: String::new(),
                        degraded: vec![],
                    })
                })
            }

            fn diagnostics(
                &self,
                _timeout: Duration,
            ) -> BoxFuture<'_, Result<DaemonDiagnostics, EnvironmentClientError>> {
                Box::pin(async {
                    Ok(DaemonDiagnostics {
                        daemon: None,
                        core_health: CoreHealth::Reachable,
                        degraded: vec![],
                    })
                })
            }

            fn get_catalog(
                &self,
                _timeout: Duration,
            ) -> BoxFuture<'_, Result<EnvironmentCatalog, EnvironmentClientError>> {
                Box::pin(async {
                    Ok(EnvironmentCatalog {
                        environment_id: String::from("env-ext"),
                        name: String::from("Fake"),
                        targets: vec![],
                    })
                })
            }

            fn read_layout<'a>(
                &'a self,
                _core_id: &'a str,
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<LayoutSnapshot, EnvironmentClientError>> {
                Box::pin(async {
                    Ok(LayoutSnapshot {
                        version: 1,
                        value_json: None,
                    })
                })
            }

            fn create_terminal<'a>(
                &'a self,
                _core_id: &'a str,
                _version: u64,
                _spec: CreateTerminalSpec,
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<LayoutEditOutcome, EnvironmentClientError>> {
                Box::pin(async {
                    Ok(LayoutEditOutcome::Settled {
                        version: 2,
                        created_tab_id: None,
                        created_pane_id: None,
                        focused_pane_id: None,
                    })
                })
            }

            fn open_terminal_records_stream(
                &self,
                _priority: TerminalStreamPriority,
            ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
                Err(EnvironmentClientError::Transport(String::from("unused")))
            }

            fn decide_operation_approval<'a>(
                &'a self,
                request_id: &'a str,
                decision: OperationApprovalDecisionKind,
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<OperationApprovalInfo, EnvironmentClientError>> {
                let request_id = request_id.to_owned();
                Box::pin(async move {
                    let state = match decision {
                        OperationApprovalDecisionKind::Approve => {
                            OperationApprovalStateKind::Approved
                        }
                        OperationApprovalDecisionKind::Decline => {
                            OperationApprovalStateKind::Declined
                        }
                    };
                    Ok(OperationApprovalInfo {
                        id: request_id,
                        origin: String::from("explainer"),
                        agent: String::from("claude"),
                        environment_id: String::from("env-ext"),
                        core_id: String::from("core-1"),
                        terminal_id: String::from("t1"),
                        action: String::from("share"),
                        target: String::from("exp-1"),
                        created_at: 100,
                        expires_at: 200,
                        state,
                        decided_by: Some(String::from("desktop")),
                        explainer: None,
                    })
                })
            }

            fn stream_inbox_display(
                &self,
                resume_cursor: Option<InboxCursorInfo>,
                _timeout: Duration,
            ) -> BoxFuture<'_, Result<Box<dyn InboxDisplayStreamPort>, EnvironmentClientError>>
            {
                let mut events = VecDeque::new();
                if let Some(cur) = resume_cursor {
                    events.push_back(InboxDisplayStreamEvent::Resumed { cursor: Some(cur) });
                }
                events.push_back(InboxDisplayStreamEvent::Snapshot {
                    cursor: Some(InboxCursorInfo {
                        id: String::from("disp-1"),
                        seq: 9,
                    }),
                    snapshot: Box::new(InboxDisplaySnapshotInfo {
                        saved_at: 12_345,
                        entries: vec![InboxDisplayEntryInfo {
                            environment_id: String::from("env-ext"),
                            core_id: String::from("core-1"),
                            terminal_id: String::from("t1"),
                            created_at: Some(10),
                            group: String::from("Needs you"),
                            state: String::from("Needs you"),
                            title: String::from("Review diff"),
                            agent: String::from("claude"),
                            kind: String::from("question"),
                            cwd: String::from("/repo"),
                            progress: None,
                            since: Some(9_000),
                            turn: 2,
                            parent_core_id: None,
                            parent_terminal_id: None,
                            detached: false,
                            mark: InboxMarkInfo::default(),
                        }],
                    }),
                });
                Box::pin(async move {
                    Ok(Box::new(FakeDisplayStream { events }) as Box<dyn InboxDisplayStreamPort>)
                })
            }

            fn enter_worktree<'a>(
                &'a self,
                _core_id: &'a str,
                _space_id: &'a str,
                _source: &'a WorktreeSourceInfo,
                choice: &'a EnterWorktreeChoice,
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<EnterWorktreeInfo, EnvironmentClientError>> {
                if let EnterWorktreeChoice::Branch { branch, expected } = choice {
                    *self.recorded_branch.lock().unwrap() =
                        Some((branch.clone(), expected.clone()));
                }
                let checkout = match choice {
                    EnterWorktreeChoice::Open { path } => path.clone(),
                    EnterWorktreeChoice::Branch { expected, .. } => expected.path.clone(),
                };
                Box::pin(async move {
                    Ok(EnterWorktreeInfo {
                        space_id: String::from("sp-new"),
                        checkout,
                        snapshot_version: 5,
                        snapshot_value_json: Some(String::from("{}")),
                    })
                })
            }

            fn get_agent_availability<'a>(
                &'a self,
                _core_id: &'a str,
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<AgentAvailabilityInfo, EnvironmentClientError>> {
                Box::pin(async {
                    Ok(AgentAvailabilityInfo {
                        claude: AgentPresetAvailabilityInfo::Available,
                        codex: AgentPresetAvailabilityInfo::Available,
                        opencode: AgentPresetAvailabilityInfo::Missing,
                        antigravity: AgentPresetAvailabilityInfo::Missing,
                    })
                })
            }

            fn close(&self) {}
        }

        struct ExtendedFakeConnector {
            recorded_branch: Arc<std::sync::Mutex<Option<(String, WorktreeBranchPlanInfo)>>>,
        }

        impl EnvironmentConnector for ExtendedFakeConnector {
            fn connect<'a>(
                &'a self,
                _target: &'a TransportTarget,
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, EnvironmentClientError>>
            {
                let recorded_branch = Arc::clone(&self.recorded_branch);
                Box::pin(async move {
                    Ok(Box::new(ExtendedFakeConn { recorded_branch })
                        as Box<dyn EnvironmentConnectionPort>)
                })
            }
        }

        let recorded_branch = Arc::new(std::sync::Mutex::new(None));
        let connector = Arc::new(ExtendedFakeConnector {
            recorded_branch: Arc::clone(&recorded_branch),
        });
        let clock = Arc::new(FakeClock::new(UnixMs(30_000)));
        let client = EnvironmentClient::connect_with_ports(
            TransportTarget::Local {
                state_dir: PathBuf::from("/tmp/fake-sigo-ext"),
            },
            connector as Arc<dyn EnvironmentConnector>,
            clock,
            EnvironmentClientOptions::default(),
        )
        .await
        .unwrap();

        // 1. DecideOperationApproval
        let decided = client
            .decide_operation_approval("op-42", OperationApprovalDecisionKind::Approve)
            .await
            .unwrap();
        assert_eq!(decided.id, "op-42");
        assert_eq!(decided.state, OperationApprovalStateKind::Approved);
        assert_eq!(decided.decided_by.as_deref(), Some("desktop"));

        // 2. StreamInboxDisplay
        let mut display_stream = client
            .stream_inbox_display(Some(InboxCursorInfo {
                id: String::from("disp-0"),
                seq: 1,
            }))
            .await
            .unwrap();
        match display_stream.next_event().await.unwrap().unwrap() {
            InboxDisplayStreamEvent::Resumed { cursor } => {
                assert_eq!(cursor.unwrap().seq, 1);
            }
            other => panic!("expected Resumed, got {other:?}"),
        }
        match display_stream.next_event().await.unwrap().unwrap() {
            InboxDisplayStreamEvent::Snapshot { cursor, snapshot } => {
                assert_eq!(cursor.unwrap().seq, 9);
                assert_eq!(snapshot.saved_at, 12_345);
                assert_eq!(snapshot.entries.len(), 1);
                assert_eq!(snapshot.entries[0].title, "Review diff");
            }
            other => panic!("expected Snapshot, got {other:?}"),
        }
        display_stream.close();

        // 3. EnterWorktree with new branch
        let source = WorktreeSourceInfo {
            common_dir: String::from("/repo/.git"),
            checkout: String::from("/repo"),
        };
        let expected_plan = WorktreeBranchPlanInfo {
            kind: WorktreeBranchPlanKindInfo::NewBranch,
            path: String::from("/repo/.worktrees/feat-1102"),
        };
        let entered = client
            .enter_worktree(
                "core-1",
                "sp-1",
                &source,
                &EnterWorktreeChoice::Branch {
                    branch: String::from("feat/sigo-1102"),
                    expected: expected_plan.clone(),
                },
            )
            .await
            .unwrap();
        assert_eq!(entered.space_id, "sp-new");
        assert_eq!(entered.checkout, "/repo/.worktrees/feat-1102");
        let recorded = recorded_branch.lock().unwrap().clone().unwrap();
        assert_eq!(recorded.0, "feat/sigo-1102");
        assert_eq!(recorded.1, expected_plan);

        // 4. GetAgentAvailability
        let avail = client.get_agent_availability("core-1").await.unwrap();
        assert_eq!(avail.claude, AgentPresetAvailabilityInfo::Available);
        assert_eq!(avail.codex, AgentPresetAvailabilityInfo::Available);
        assert_eq!(avail.opencode, AgentPresetAvailabilityInfo::Missing);
        assert_eq!(avail.antigravity, AgentPresetAvailabilityInfo::Missing);

        client.shutdown().await;
    }
}
