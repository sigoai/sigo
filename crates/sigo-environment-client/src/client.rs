//! Single-owner `EnvironmentClient` driving `EnvironmentMachine` with structured concurrency
//! (`TaskTracker` + `CancellationToken`, zero detached `tokio::spawn`, ADR-0082 & ADR-0087).

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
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
use crate::model_access::{
    ConnectCustomEndpointSpec, ConnectModelCredentialInfo, ConnectModelCredentialSpec,
    DetectCliAgentsInfo, DisconnectModelCredentialInfo, DiscoverCustomModelsInfo,
    DiscoverCustomModelsSpec, MODEL_ACCESS_CONNECT_CREDENTIAL_PATH,
    MODEL_ACCESS_CONNECT_CUSTOM_ENDPOINT_PATH, MODEL_ACCESS_DETECT_CLI_AGENTS_PATH,
    MODEL_ACCESS_DISCONNECT_CREDENTIAL_PATH, MODEL_ACCESS_DISCOVER_CUSTOM_MODELS_PATH,
    MODEL_ACCESS_GET_CREDENTIAL_BALANCE_PATH, MODEL_ACCESS_GET_OVERVIEW_PATH,
    MODEL_ACCESS_GET_QUOTA_PATH, MODEL_ACCESS_RECHECK_CREDENTIAL_PATH,
    MODEL_ACCESS_REPLACE_CREDENTIAL_PATH, MODEL_ACCESS_START_CODING_PLAN_SIGN_IN_PATH,
    MODEL_ACCESS_UPDATE_SLOTS_PATH, ModelAccessOverviewInfo, ModelCredentialBalanceInfo,
    ModelQuotaInfo, ModelSlotTargetInfo, RecheckModelCredentialInfo, ReplaceModelCredentialInfo,
    ReplaceModelCredentialSpec, StartCodingPlanSignInInfo, UpdateModelSlotsInfo,
    UpdateModelSlotsSpec, decode_connect_credential_response,
    decode_connect_custom_endpoint_response, decode_detect_cli_agents_response,
    decode_disconnect_credential_response, decode_discover_custom_models_response,
    decode_get_credential_balance_response, decode_get_overview_response,
    decode_get_quota_response, decode_recheck_credential_response,
    decode_replace_credential_response, decode_start_coding_plan_sign_in_response,
    decode_update_slots_response, encode_connect_credential_request,
    encode_connect_custom_endpoint_request, encode_detect_cli_agents_request,
    encode_disconnect_credential_request, encode_discover_custom_models_request,
    encode_get_credential_balance_request, encode_get_overview_request, encode_get_quota_request,
    encode_recheck_credential_request, encode_replace_credential_request,
    encode_start_coding_plan_sign_in_request, encode_update_slots_request,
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
    LinkAccountResult, LocalProtocolMismatchInfo, RelayTarget, TerminalStreamPriority,
    TransportTarget,
};

#[derive(Debug, Default, Clone)]
struct RelayStateDetail {
    approval_pending_code: Option<String>,
    approval_expires_at_ms: i64,
    revoked: bool,
    offline: bool,
    local_protocol_mismatch: Option<LocalProtocolMismatchInfo>,
}

#[derive(Debug)]
struct AttemptState {
    epoch: u64,
    cancel: CancellationToken,
}

impl Default for AttemptState {
    fn default() -> Self {
        Self {
            epoch: 0,
            cancel: CancellationToken::new(),
        }
    }
}

struct ClientInner {
    target: TransportTarget,
    options: EnvironmentClientOptions,
    connector: Arc<dyn EnvironmentConnector>,
    clock: Arc<dyn Clock>,
    machine: Mutex<EnvironmentMachine>,
    reconnect: Mutex<ReconnectTracker>,
    relay_detail: StdMutex<RelayStateDetail>,
    connection: Mutex<Option<Arc<dyn EnvironmentConnectionPort>>>,
    connect_gate: Mutex<()>,
    attempt: StdMutex<AttemptState>,
    force_reconnect: AtomicBool,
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
    /// Whether two handles belong to the same client lifecycle.
    #[must_use]
    pub fn same_client(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.inner, &other.inner)
    }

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
            relay_detail: StdMutex::new(RelayStateDetail::default()),
            connection: Mutex::new(None),
            connect_gate: Mutex::new(()),
            attempt: StdMutex::new(AttemptState::default()),
            force_reconnect: AtomicBool::new(false),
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
        initial_result?;
        client.spawn_reconnect_supervisor();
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
            relay_detail: StdMutex::new(RelayStateDetail::default()),
            connection: Mutex::new(None),
            connect_gate: Mutex::new(()),
            attempt: StdMutex::new(AttemptState::default()),
            force_reconnect: AtomicBool::new(false),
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

    /// Starts a background-managed local Environment client without blocking on the first attempt.
    #[must_use]
    pub fn start_local(state_dir: PathBuf, options: EnvironmentClientOptions) -> Self {
        Self::start_with_ports(
            TransportTarget::Local { state_dir },
            Arc::new(LocalUnixConnector),
            Arc::new(SystemClock),
            options,
        )
    }

    /// Waits for the current connection attempt to reach `Connected` within `timeout`.
    pub async fn wait_connected(
        &self,
        timeout: Duration,
    ) -> Result<EnvironmentConnectionSnapshot, EnvironmentClientError> {
        self.wait_connected_with_cancel(timeout, CancellationToken::new())
            .await
    }

    /// Waits for `Connected` within `timeout` while honoring `cancel` and client shutdown.
    pub async fn wait_connected_with_cancel(
        &self,
        timeout: Duration,
        cancel: CancellationToken,
    ) -> Result<EnvironmentConnectionSnapshot, EnvironmentClientError> {
        let mut rx = self.subscribe();
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            if self.inner.shutdown.is_cancelled() {
                return Err(EnvironmentClientError::Closed);
            }
            let snap = rx.borrow_and_update().clone();
            if snap.connected {
                return Ok(snap);
            }
            if let Some(err) = snapshot_terminal_error(&snap) {
                return Err(err);
            }
            tokio::select! {
                biased;
                () = cancel.cancelled() => return Err(EnvironmentClientError::Closed),
                () = self.inner.shutdown.cancelled() => return Err(EnvironmentClientError::Closed),
                changed = rx.changed() => {
                    if changed.is_err() {
                        return Err(EnvironmentClientError::Closed);
                    }
                }
                () = tokio::time::sleep_until(deadline) => {
                    return Err(EnvironmentClientError::Transport(format!(
                        "timed out waiting for environment connection ({})",
                        snap.state_label
                    )));
                }
            }
        }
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
        crate::metrics::record_status_call();
        self.call_idempotent(|conn, options| {
            Box::pin(async move { conn.status(options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `EnvironmentService/Diagnostics` (retries once after silent reconnect on drop).
    pub async fn diagnostics(&self) -> Result<DaemonDiagnostics, EnvironmentClientError> {
        crate::metrics::record_diagnostics_call();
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
                    self.record_transport_lost_for_connection(&conn, reason)
                        .await;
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
            self.record_error_on_connection(err, &conn).await;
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
                    self.record_transport_lost_for_connection(&conn, reason)
                        .await;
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
            self.record_error_on_connection(err, &conn).await;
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
            self.record_error_on_connection(err, &conn).await;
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
            self.record_error_on_connection(err, &conn).await;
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
            self.record_error_on_connection(err, &conn).await;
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
            self.record_error_on_connection(err, &conn).await;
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
            self.record_error_on_connection(err, &conn).await;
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
            self.record_error_on_connection(err, &conn).await;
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
            self.record_error_on_connection(err, &conn).await;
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
            self.record_error_on_connection(err, &conn).await;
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
            self.record_error_on_connection(err, &conn).await;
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
                    self.record_transport_lost_for_connection(&conn, reason)
                        .await;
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
        if let Err(ref err) = res {
            self.record_error_on_connection(err, &conn).await;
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
                    self.record_transport_lost_for_connection(&conn, reason)
                        .await;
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
        crate::metrics::record_reconnect_request();
        self.inner.force_reconnect.store(true, Ordering::Release);
        self.cancel_active_attempt();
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

    // -----------------------------------------------------------------------
    // ModelAccessService (SIGO-1120)
    // -----------------------------------------------------------------------

    /// Executes `ModelAccessService/GetOverview` (idempotent read).
    pub async fn get_model_access_overview(
        &self,
        bot_id: Option<&str>,
    ) -> Result<ModelAccessOverviewInfo, EnvironmentClientError> {
        let req = encode_get_overview_request(bot_id);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_GET_OVERVIEW_PATH, req, true)
            .await?;
        decode_get_overview_response(&bytes)
    }

    /// Executes `ModelAccessService/DetectCliAgents` (idempotent read).
    pub async fn detect_cli_agents(&self) -> Result<DetectCliAgentsInfo, EnvironmentClientError> {
        let req = encode_detect_cli_agents_request();
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_DETECT_CLI_AGENTS_PATH, req, true)
            .await?;
        decode_detect_cli_agents_response(&bytes)
    }

    /// Executes `ModelAccessService/UpdateSlots` (mutating; never auto-replayed).
    pub async fn update_model_slots(
        &self,
        spec: &UpdateModelSlotsSpec,
    ) -> Result<UpdateModelSlotsInfo, EnvironmentClientError> {
        let req = encode_update_slots_request(spec);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_UPDATE_SLOTS_PATH, req, false)
            .await?;
        decode_update_slots_response(&bytes)
    }

    /// Executes `ModelAccessService/ConnectCredential` (mutating; never auto-replayed).
    pub async fn connect_model_credential(
        &self,
        spec: &ConnectModelCredentialSpec,
    ) -> Result<ConnectModelCredentialInfo, EnvironmentClientError> {
        let req = encode_connect_credential_request(spec);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_CONNECT_CREDENTIAL_PATH, req, false)
            .await?;
        decode_connect_credential_response(&bytes)
    }

    /// Executes `ModelAccessService/ConnectCustomEndpoint` (mutating; never auto-replayed).
    pub async fn connect_custom_endpoint(
        &self,
        spec: &ConnectCustomEndpointSpec,
    ) -> Result<ConnectModelCredentialInfo, EnvironmentClientError> {
        let req = encode_connect_custom_endpoint_request(spec);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_CONNECT_CUSTOM_ENDPOINT_PATH, req, false)
            .await?;
        decode_connect_custom_endpoint_response(&bytes)
    }

    /// Executes `ModelAccessService/ReplaceCredential` (mutating; never auto-replayed).
    pub async fn replace_model_credential(
        &self,
        spec: &ReplaceModelCredentialSpec,
    ) -> Result<ReplaceModelCredentialInfo, EnvironmentClientError> {
        let req = encode_replace_credential_request(spec);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_REPLACE_CREDENTIAL_PATH, req, false)
            .await?;
        decode_replace_credential_response(&bytes)
    }

    /// Executes `ModelAccessService/RecheckCredential` (mutating verification; never auto-replayed).
    pub async fn recheck_model_credential(
        &self,
        credential_id: &str,
    ) -> Result<RecheckModelCredentialInfo, EnvironmentClientError> {
        let req = encode_recheck_credential_request(credential_id);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_RECHECK_CREDENTIAL_PATH, req, false)
            .await?;
        decode_recheck_credential_response(&bytes)
    }

    /// Executes `ModelAccessService/DisconnectCredential` (mutating; never auto-replayed).
    pub async fn disconnect_model_credential(
        &self,
        credential_id: &str,
        replacement: Option<&ModelSlotTargetInfo>,
    ) -> Result<DisconnectModelCredentialInfo, EnvironmentClientError> {
        let req = encode_disconnect_credential_request(credential_id, replacement);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_DISCONNECT_CREDENTIAL_PATH, req, false)
            .await?;
        decode_disconnect_credential_response(&bytes)
    }

    /// Executes `ModelAccessService/GetCredentialBalance` (idempotent read).
    pub async fn get_model_credential_balance(
        &self,
        credential_id: &str,
    ) -> Result<ModelCredentialBalanceInfo, EnvironmentClientError> {
        let req = encode_get_credential_balance_request(credential_id);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_GET_CREDENTIAL_BALANCE_PATH, req, true)
            .await?;
        decode_get_credential_balance_response(&bytes)
    }

    /// Executes `ModelAccessService/DiscoverCustomModels` (idempotent read).
    pub async fn discover_custom_models(
        &self,
        spec: &DiscoverCustomModelsSpec,
    ) -> Result<DiscoverCustomModelsInfo, EnvironmentClientError> {
        let req = encode_discover_custom_models_request(spec);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_DISCOVER_CUSTOM_MODELS_PATH, req, true)
            .await?;
        decode_discover_custom_models_response(&bytes)
    }

    /// Executes `ModelAccessService/GetQuota` (idempotent read).
    pub async fn get_model_quota(&self) -> Result<ModelQuotaInfo, EnvironmentClientError> {
        let req = encode_get_quota_request();
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_GET_QUOTA_PATH, req, true)
            .await?;
        decode_get_quota_response(&bytes)
    }

    /// Executes `ModelAccessService/StartCodingPlanSignIn` (mutating; never auto-replayed).
    pub async fn start_coding_plan_sign_in(
        &self,
        coding_plan: &str,
    ) -> Result<StartCodingPlanSignInInfo, EnvironmentClientError> {
        let req = encode_start_coding_plan_sign_in_request(coding_plan);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_START_CODING_PLAN_SIGN_IN_PATH, req, false)
            .await?;
        decode_start_coding_plan_sign_in_response(&bytes)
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
            self.record_error_on_connection(err, &conn).await;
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
            self.record_error_on_connection(err, &conn).await;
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
            self.record_error_on_connection(err, &conn).await;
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

    /// Feeds a stream event only if `generation` is still the active connected generation.
    ///
    /// Returns `false` when the stream belongs to a retired connection generation, ensuring
    /// stale stream results cannot mutate current core-health state.
    pub async fn ingest_stream_event_for_generation(
        &self,
        event: &EnvironmentStreamEvent,
        generation: u64,
    ) -> bool {
        let now = self.inner.clock.now();
        let mut reconnect = self.inner.reconnect.lock().await;
        let snap = self.snapshot();
        if !snap.connected || snap.generation != generation {
            return false;
        }
        reconnect.ingest_stream_event(event, now, generation);
        true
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
        let (generation, actions) = {
            let mut machine = self.inner.machine.lock().await;
            let actions = machine.transition(conn_event, now, seed);
            self.publish_snapshot(&machine);
            (machine.generation(), actions)
        };
        let _ = self
            .inner
            .reconnect
            .lock()
            .await
            .ingest_power_event(event, now, generation);
        match event {
            CorePowerEvent::Suspend => {
                self.cancel_active_attempt();
                self.inner.wakeup.notify_one();
            }
            CorePowerEvent::Resume => {
                self.inner.force_reconnect.store(true, Ordering::Release);
                self.inner.wakeup.notify_one();
                if actions
                    .iter()
                    .any(|action| matches!(action, ConnectionAction::ProbeHealth))
                {
                    self.probe_after_wake().await;
                }
            }
        }
    }

    async fn probe_after_wake(&self) {
        let Some(conn) = self.current_connection().await else {
            return;
        };
        crate::metrics::record_ping_call();
        if let Err(err) = conn.ping(self.inner.options.rpc_timeout).await {
            self.record_error_on_connection(&err, &conn).await;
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
        conn: &Arc<dyn EnvironmentConnectionPort>,
    ) -> Option<Arc<dyn EnvironmentConnectionPort>> {
        err.as_disconnect_reason()?;
        self.record_error_on_connection(err, conn).await;
        self.attempt_connect_once().await.ok()?;
        self.current_connection().await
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
        self.cancel_active_attempt();
        self.close_active_connection().await;
        {
            let mut detail = self
                .inner
                .relay_detail
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            detail.revoked = false;
            detail.offline = false;
            detail.local_protocol_mismatch = None;
        }
        let now = self.inner.clock.now();
        {
            let mut machine = self.inner.machine.lock().await;
            if !matches!(
                machine.state(),
                ConnectionState::Disconnected
                    | ConnectionState::Reconnecting { .. }
                    | ConnectionState::Failed { .. }
            ) {
                let _ = machine.transition(ConnectionEvent::DisconnectRequested, now, 0);
                self.publish_snapshot(&machine);
            }
        }
        self.inner.force_reconnect.store(true, Ordering::Release);
        let res = self.attempt_connect_once().await;
        self.inner.wakeup.notify_one();
        res
    }

    /// Gracefully shuts down the background reconnect task and closes the active transport.
    pub async fn shutdown(&self) {
        self.inner.shutdown.cancel();
        self.cancel_active_attempt();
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
        match op(Arc::clone(&conn), self.inner.options.clone()).await {
            Ok(value) => Ok(value),
            Err(EnvironmentClientError::DeadlineExceeded) => {
                op(conn, self.inner.options.clone()).await
            }
            Err(err) => {
                let Some(reason) = err.as_disconnect_reason() else {
                    return Err(err);
                };
                self.record_error_on_connection(&err, &conn).await;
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

    async fn is_current_connection(&self, expected: &Arc<dyn EnvironmentConnectionPort>) -> bool {
        self.current_connection()
            .await
            .is_some_and(|current| Arc::ptr_eq(&current, expected))
    }

    async fn close_connection_if_current(
        &self,
        expected: &Arc<dyn EnvironmentConnectionPort>,
    ) -> bool {
        let taken = {
            let mut slot = self.inner.connection.lock().await;
            if slot
                .as_ref()
                .is_some_and(|current| Arc::ptr_eq(current, expected))
            {
                slot.take()
            } else {
                None
            }
        };
        if let Some(conn) = taken {
            conn.close();
            true
        } else {
            false
        }
    }

    pub(crate) async fn record_error_on_connection(
        &self,
        err: &EnvironmentClientError,
        expected: &Arc<dyn EnvironmentConnectionPort>,
    ) {
        let Some(reason) = err.as_disconnect_reason() else {
            return;
        };
        if !self.is_current_connection(expected).await {
            return;
        }
        self.update_relay_detail_for_error(err);
        self.record_transport_lost_for_connection(expected, reason)
            .await;
    }

    fn update_relay_detail_for_error(&self, err: &EnvironmentClientError) {
        let mut detail = self
            .inner
            .relay_detail
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        detail.local_protocol_mismatch = None;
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
            EnvironmentClientError::LocalProtocolMismatch {
                update_desktop,
                daemon_version,
            } => {
                detail.local_protocol_mismatch = Some(LocalProtocolMismatchInfo {
                    update_desktop: *update_desktop,
                    daemon_version: daemon_version.clone(),
                });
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

    fn cancel_active_attempt(&self) {
        let mut attempt = self
            .inner
            .attempt
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        attempt.epoch = attempt.epoch.wrapping_add(1);
        attempt.cancel.cancel();
        attempt.cancel = CancellationToken::new();
    }

    fn begin_attempt(&self) -> (u64, CancellationToken) {
        let mut attempt = self
            .inner
            .attempt
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        attempt.epoch = attempt.epoch.wrapping_add(1);
        attempt.cancel.cancel();
        attempt.cancel = CancellationToken::new();
        (attempt.epoch, attempt.cancel.clone())
    }

    fn attempt_is_current(&self, epoch: u64, cancel: &CancellationToken) -> bool {
        if cancel.is_cancelled() || self.inner.shutdown.is_cancelled() {
            return false;
        }
        let attempt = self
            .inner
            .attempt
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        attempt.epoch == epoch && !attempt.cancel.is_cancelled()
    }

    fn stale_attempt_error(&self) -> EnvironmentClientError {
        if self.inner.shutdown.is_cancelled() {
            EnvironmentClientError::Closed
        } else {
            EnvironmentClientError::Transport(String::from("connection attempt superseded"))
        }
    }

    async fn record_transport_lost_for_connection(
        &self,
        expected: &Arc<dyn EnvironmentConnectionPort>,
        reason: DisconnectReason,
    ) {
        if !self.close_connection_if_current(expected).await {
            // Retired generation result: current connection and machine state stay untouched.
            return;
        }
        let now = self.inner.clock.now();
        let seed = self.next_jitter_seed();
        let changed = {
            let mut machine = self.inner.machine.lock().await;
            let generation = machine.generation();
            let actions = machine.transport_lost_for_generation(generation, reason, now, seed);
            let changed = !actions.is_empty();
            self.publish_snapshot(&machine);
            changed
        };
        if changed {
            self.inner.wakeup.notify_one();
        }
    }

    async fn attempt_connect_once(&self) -> Result<(), EnvironmentClientError> {
        if self.inner.shutdown.is_cancelled() {
            return Err(EnvironmentClientError::Closed);
        }
        let _attempt_gate = self.inner.connect_gate.lock().await;
        if self.inner.shutdown.is_cancelled() {
            return Err(EnvironmentClientError::Closed);
        }
        self.inner.force_reconnect.store(false, Ordering::Release);
        if self.current_connection().await.is_some()
            && self.inner.machine.lock().await.state().is_connected()
        {
            return Ok(());
        }

        let now = self.inner.clock.now();
        let seed = self.next_jitter_seed();
        let generation_before = {
            let mut machine = self.inner.machine.lock().await;
            let generation = machine.generation();
            let state_before = machine.state().clone();
            let actions = match state_before {
                ConnectionState::Connected { .. } => Vec::new(),
                _ => machine.transition(ConnectionEvent::ConnectRequested, now, seed),
            };
            let should_open = actions
                .iter()
                .any(|action| matches!(action, ConnectionAction::OpenTransport { .. }))
                || matches!(
                    machine.state(),
                    ConnectionState::Connecting { .. } | ConnectionState::Handshaking { .. }
                );
            if !should_open {
                return if self.current_connection().await.is_some() {
                    Ok(())
                } else {
                    Err(EnvironmentClientError::NotConnected)
                };
            }
            self.publish_snapshot(&machine);
            generation
        };

        let (epoch, cancel) = self.begin_attempt();
        crate::metrics::record_connect_attempt();
        let connect_result = tokio::select! {
            biased;
            () = self.inner.shutdown.cancelled() => return Err(EnvironmentClientError::Closed),
            () = cancel.cancelled() => return Err(self.stale_attempt_error()),
            () = tokio::time::sleep(self.inner.options.rpc_timeout) => {
                Err(EnvironmentClientError::Transport(String::from(
                    "timed out connecting to environment",
                )))
            }
            result = self
                .inner
                .connector
                .connect(&self.inner.target, self.inner.options.rpc_timeout) => result,
        };
        if !self.attempt_is_current(epoch, &cancel) {
            if let Ok(conn) = connect_result {
                conn.close();
            }
            return Err(self.stale_attempt_error());
        }

        let conn: Arc<dyn EnvironmentConnectionPort> = match connect_result {
            Ok(conn) => Arc::from(conn),
            Err(err) => {
                self.update_relay_detail_for_error(&err);
                let reason = err
                    .as_disconnect_reason()
                    .unwrap_or(DisconnectReason::TransportClosed);
                let now = self.inner.clock.now();
                let seed = self.next_jitter_seed();
                let mut machine = self.inner.machine.lock().await;
                if self.attempt_is_current(epoch, &cancel)
                    && machine.generation() == generation_before
                {
                    let _ =
                        machine.transition(ConnectionEvent::ConnectFailed { reason }, now, seed);
                    self.publish_snapshot(&machine);
                }
                return Err(err);
            }
        };

        {
            let now = self.inner.clock.now();
            let mut machine = self.inner.machine.lock().await;
            if !self.attempt_is_current(epoch, &cancel) || machine.generation() != generation_before
            {
                drop(machine);
                conn.close();
                return Err(self.stale_attempt_error());
            }
            let _ = machine.transition(ConnectionEvent::TransportOpened, now, 0);
            if !matches!(machine.state(), ConnectionState::Handshaking { .. }) {
                self.publish_snapshot(&machine);
                drop(machine);
                conn.close();
                return Err(self.stale_attempt_error());
            }
            self.publish_snapshot(&machine);
        }

        crate::metrics::record_hello_call();
        let hello_result = tokio::select! {
            biased;
            () = self.inner.shutdown.cancelled() => Err(EnvironmentClientError::Closed),
            () = cancel.cancelled() => Err(self.stale_attempt_error()),
            () = tokio::time::sleep(self.inner.options.rpc_timeout) => {
                Err(EnvironmentClientError::Transport(String::from(
                    "timed out during environment handshake",
                )))
            }
            result = conn.hello(
                &self.inner.options.app_version,
                &self.inner.options.features,
                self.inner.options.rpc_timeout,
            ) => result,
        };
        if !self.attempt_is_current(epoch, &cancel) {
            conn.close();
            return match hello_result {
                Ok(_) => Err(self.stale_attempt_error()),
                Err(err) => Err(err),
            };
        }

        match hello_result {
            Ok(hello) => {
                let daemon_pid = hello.daemon.as_ref().map_or(0, |d| d.pid);
                let environment_id = hello
                    .daemon
                    .as_ref()
                    .map(|d| d.environment_id.clone())
                    .unwrap_or_default();
                let now = self.inner.clock.now();
                let mut conn_slot = self.inner.connection.lock().await;
                let mut machine = self.inner.machine.lock().await;
                if !self.attempt_is_current(epoch, &cancel)
                    || machine.generation() != generation_before
                    || !matches!(machine.state(), ConnectionState::Handshaking { .. })
                    || conn_slot.is_some()
                {
                    drop(machine);
                    drop(conn_slot);
                    conn.close();
                    return Err(self.stale_attempt_error());
                }
                *conn_slot = Some(Arc::clone(&conn));
                self.clear_relay_detail();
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
                drop(conn_slot);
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
                if self.attempt_is_current(epoch, &cancel)
                    && machine.generation() == generation_before
                {
                    let _ =
                        machine.transition(ConnectionEvent::ConnectFailed { reason }, now, seed);
                    self.publish_snapshot(&machine);
                }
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
            if !client.is_current_connection(&conn).await {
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
            client.record_error_on_connection(&err, &conn).await;
        }));
    }

    fn spawn_reconnect_supervisor(&self) {
        let client = self.clone();
        let shutdown = self.inner.shutdown.clone();
        drop(self.inner.tracker.spawn(async move {
            loop {
                if shutdown.is_cancelled() {
                    break;
                }
                let (state, suspended, now) = {
                    let machine = client.inner.machine.lock().await;
                    (
                        machine.state().clone(),
                        machine.is_power_suspended(),
                        client.inner.clock.now(),
                    )
                };
                if suspended {
                    tokio::select! {
                        () = shutdown.cancelled() => break,
                        () = client.inner.wakeup.notified() => {}
                    }
                    continue;
                }
                let try_now = match state {
                    ConnectionState::Reconnecting { next_retry_at, .. } => {
                        if client.inner.force_reconnect.swap(false, Ordering::AcqRel) {
                            true
                        } else {
                            let delay = duration_until(next_retry_at, now);
                            tokio::select! {
                                () = shutdown.cancelled() => break,
                                () = client.inner.wakeup.notified() => continue,
                                () = tokio::time::sleep(delay) => true,
                            }
                        }
                    }
                    ConnectionState::Disconnected
                    | ConnectionState::Connecting { .. }
                    | ConnectionState::Handshaking { .. } => {
                        if client.inner.force_reconnect.swap(false, Ordering::AcqRel) {
                            true
                        } else {
                            tokio::select! {
                                () = shutdown.cancelled() => break,
                                () = client.inner.wakeup.notified() => true,
                            }
                        }
                    }
                    ConnectionState::Connected { .. } | ConnectionState::Failed { .. } => {
                        let _ = client.inner.force_reconnect.swap(false, Ordering::AcqRel);
                        tokio::select! {
                            () = shutdown.cancelled() => break,
                            () = client.inner.wakeup.notified() => {}
                        }
                        continue;
                    }
                };
                if !try_now || shutdown.is_cancelled() {
                    continue;
                }
                client.inner.force_reconnect.store(false, Ordering::Release);
                let should_try = {
                    let machine = client.inner.machine.lock().await;
                    !machine.is_power_suspended()
                        && !matches!(
                            machine.state(),
                            ConnectionState::Connected { .. } | ConnectionState::Failed { .. }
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
                failure_reason: None,
                local_protocol_mismatch: None,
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
            other => {
                let failure_reason = match other {
                    ConnectionState::Reconnecting { reason, .. }
                    | ConnectionState::Failed { reason } => Some(*reason),
                    _ => None,
                };
                let local_protocol_mismatch = match other {
                    ConnectionState::Failed {
                        reason: DisconnectReason::ProtocolMismatch,
                    } => detail.local_protocol_mismatch.clone(),
                    _ => None,
                };
                EnvironmentConnectionSnapshot {
                    state_label: other.label(),
                    connected: false,
                    generation: machine.generation(),
                    failure_reason,
                    local_protocol_mismatch,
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
                }
            }
        };
        let unchanged = { *self.inner.snapshot_tx.borrow() == snapshot };
        if !unchanged {
            let _ = self.inner.snapshot_tx.send_replace(snapshot);
        }
    }
}

fn snapshot_terminal_error(snap: &EnvironmentConnectionSnapshot) -> Option<EnvironmentClientError> {
    if snap.state_label != "failed" {
        return None;
    }
    match (snap.failure_reason, &snap.local_protocol_mismatch) {
        (Some(DisconnectReason::ProtocolMismatch), Some(mismatch)) => {
            Some(EnvironmentClientError::LocalProtocolMismatch {
                update_desktop: mismatch.update_desktop,
                daemon_version: mismatch.daemon_version.clone(),
            })
        }
        (Some(DisconnectReason::PermissionDenied), _) => Some(
            EnvironmentClientError::PermissionDenied(String::from("connection permission denied")),
        ),
        _ => Some(EnvironmentClientError::Transport(String::from(
            "environment connection failed",
        ))),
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
    async fn a_read_deadline_retries_without_replacing_the_connection() {
        let client = EnvironmentClient::connect_with_ports(
            TransportTarget::Local {
                state_dir: PathBuf::from("/tmp/fake-sigo-deadline"),
            },
            Arc::new(FakeConnector::new()),
            Arc::new(FakeClock::new(UnixMs(10_000))),
            EnvironmentClientOptions::default(),
        )
        .await
        .unwrap();
        let attempts = AtomicU32::new(0);
        let pid = client
            .call_idempotent(|conn, options| {
                let attempt = attempts.fetch_add(1, Ordering::Relaxed);
                Box::pin(async move {
                    if attempt == 0 {
                        return Err(EnvironmentClientError::DeadlineExceeded);
                    }
                    conn.status(options.rpc_timeout).await
                })
            })
            .await
            .unwrap()
            .daemon
            .unwrap()
            .pid;

        assert_eq!(attempts.load(Ordering::Relaxed), 2);
        assert_eq!(pid, 1000);
        assert_eq!(client.snapshot().generation, 1);
        client.shutdown().await;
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

    #[tokio::test]
    async fn model_access_service_wraps_all_twelve_rpcs_via_fake_connection() {
        use prost::Message as _;
        use sigo_protocol::model_access::v1 as ma_proto;
        use sigo_types::secret::SecretString;
        use std::sync::Mutex as StdMutex;

        struct ModelAccessFakeConn {
            seen_paths: Arc<StdMutex<Vec<String>>>,
        }

        impl EnvironmentConnectionPort for ModelAccessFakeConn {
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
                            environment_id: String::from("env-ma"),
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
                        environment_id: String::from("env-ma"),
                        name: String::from("MacBook Pro"),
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
                        version: 1,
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

            fn close(&self) {}

            fn unary_rpc_bytes<'a>(
                &'a self,
                path: &'a str,
                request_bytes: Vec<u8>,
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<Vec<u8>, EnvironmentClientError>> {
                let path_owned = path.to_owned();
                let seen = Arc::clone(&self.seen_paths);
                Box::pin(async move {
                    seen.lock().unwrap().push(path_owned.clone());
                    let cred = ma_proto::ModelCredentialSummary {
                        id: "cred-1".into(),
                        environment_id: "env-ma".into(),
                        provider: "anthropic".into(),
                        mode: "api_key".into(),
                        base_url: "https://api.anthropic.com".into(),
                        key_last4: "4f2a".into(),
                        status: "working".into(),
                        has_checked_at: true,
                        checked_at: 1_700_000_000_000,
                        region: String::new(),
                        protocol: "anthropic".into(),
                        created_at: 1_700_000_000_000,
                        updated_at: 1_700_000_000_000,
                    };
                    match path_owned.as_str() {
                        MODEL_ACCESS_GET_OVERVIEW_PATH => {
                            let req =
                                ma_proto::GetOverviewRequest::decode(request_bytes.as_slice())
                                    .unwrap();
                            assert_eq!(req.bot_id, "bot-iris");
                            Ok(ma_proto::GetOverviewResponse {
                                environment_id: "env-ma".into(),
                                credentials: vec![cred],
                                detected_clis: vec![ma_proto::DetectedCliAgent {
                                    id: "codex".into(),
                                    binary: "codex".into(),
                                    display_name: "Codex".into(),
                                    detected: true,
                                    status: "ready".into(),
                                    executable_path: "/usr/local/bin/codex".into(),
                                    version: "1.0.0".into(),
                                    brain_adapter_kind: "codex".into(),
                                    coding_run_command: "codex".into(),
                                    updated_at: 1_700_000_000_000,
                                }],
                                coding_plans: vec![ma_proto::CodingPlanReadiness {
                                    coding_plan: "codex".into(),
                                    display_name: "Codex".into(),
                                    readiness: Some(ma_proto::ModelReadiness {
                                        state: "ready".into(),
                                        coding_plan: "codex".into(),
                                        credential_id: String::new(),
                                        fix: None,
                                        has_checked_at: true,
                                        checked_at: 1_700_000_000_000,
                                    }),
                                }],
                                bot_model: None,
                                bot_models: vec![],
                                readiness: None,
                                quota_windows: vec![],
                                coding_plan_choices: vec![],
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_DETECT_CLI_AGENTS_PATH => {
                            Ok(ma_proto::DetectCliAgentsResponse {
                                detected_clis: vec![],
                                recommended_coding_cli: "claude_code".into(),
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_UPDATE_SLOTS_PATH => {
                            let req =
                                ma_proto::UpdateSlotsRequest::decode(request_bytes.as_slice())
                                    .unwrap();
                            assert_eq!(req.bot_id, "bot-iris");
                            Ok(ma_proto::UpdateSlotsResponse {
                                slots: Some(ma_proto::ModelSlotConfig {
                                    bot_id: req.bot_id,
                                    brain: req.brain,
                                    routine_cheap: req.routine_cheap,
                                    updated_at: 1_700_000_000_100,
                                }),
                                readiness: None,
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_CONNECT_CREDENTIAL_PATH => {
                            let req = ma_proto::ConnectCredentialRequest::decode(
                                request_bytes.as_slice(),
                            )
                            .unwrap();
                            assert_eq!(req.provider, "anthropic");
                            assert_eq!(req.api_key, "sk-ant-test-secret");
                            Ok(ma_proto::ConnectCredentialResponse {
                                credential: Some(cred),
                                slots: None,
                                readiness: None,
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_CONNECT_CUSTOM_ENDPOINT_PATH => {
                            let req = ma_proto::ConnectCustomEndpointRequest::decode(
                                request_bytes.as_slice(),
                            )
                            .unwrap();
                            assert_eq!(req.base_url, "http://127.0.0.1:11434/v1");
                            assert_eq!(req.protocol, "openai");
                            Ok(ma_proto::ConnectCustomEndpointResponse {
                                credential: Some(ma_proto::ModelCredentialSummary {
                                    provider: "custom".into(),
                                    ..cred
                                }),
                                slots: None,
                                readiness: None,
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_REPLACE_CREDENTIAL_PATH => {
                            let req = ma_proto::ReplaceCredentialRequest::decode(
                                request_bytes.as_slice(),
                            )
                            .unwrap();
                            assert_eq!(req.credential_id, "cred-1");
                            assert_eq!(req.api_key, "sk-ant-replacement");
                            Ok(ma_proto::ReplaceCredentialResponse {
                                credential: Some(ma_proto::ModelCredentialSummary {
                                    key_last4: "99aa".into(),
                                    ..cred
                                }),
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_RECHECK_CREDENTIAL_PATH => {
                            Ok(ma_proto::RecheckCredentialResponse {
                                credential: Some(cred),
                                ok: true,
                                error_code: String::new(),
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_DISCONNECT_CREDENTIAL_PATH => {
                            Ok(ma_proto::DisconnectCredentialResponse {
                                deleted: true,
                                credential_id: "cred-1".into(),
                                updated_bot_ids: vec!["bot-iris".into()],
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_GET_CREDENTIAL_BALANCE_PATH => {
                            Ok(ma_proto::GetCredentialBalanceResponse {
                                credential_id: "cred-1".into(),
                                provider: "openrouter".into(),
                                status: "available".into(),
                                has_amount: true,
                                amount: 12.4,
                                currency: "USD".into(),
                                formatted: "$12.40 left".into(),
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_DISCOVER_CUSTOM_MODELS_PATH => {
                            Ok(ma_proto::DiscoverCustomModelsResponse {
                                normalized_base_url: "http://127.0.0.1:11434/v1".into(),
                                models: vec!["qwen2.5-coder:32b".into(), "llama3.3:70b".into()],
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_GET_QUOTA_PATH => Ok(ma_proto::GetQuotaResponse {
                            windows: vec![ma_proto::QuotaWindowState {
                                subscription_key: "codex".into(),
                                environment_id: "env-ma".into(),
                                status: "ok".into(),
                                has_exhausted_at: false,
                                exhausted_at: 0,
                                has_resets_at: false,
                                resets_at: 0,
                                probe_count: 1,
                                has_reason: false,
                                reason: String::new(),
                                affected_bot_ids: vec![],
                                queued_count: 0,
                                updated_at: 1_700_000_000_000,
                            }],
                            queued_events: vec![],
                            has_next_wake_at: false,
                            next_wake_at: 0,
                        }
                        .encode_to_vec()),
                        MODEL_ACCESS_START_CODING_PLAN_SIGN_IN_PATH => {
                            let req = ma_proto::StartCodingPlanSignInRequest::decode(
                                request_bytes.as_slice(),
                            )
                            .unwrap();
                            assert_eq!(req.coding_plan, "claude_code");
                            Ok(ma_proto::StartCodingPlanSignInResponse {
                                terminal: Some(sigo_protocol::terminals::v1::TerminalRef {
                                    environment_id: "env-ma".into(),
                                    core_id: "core-1".into(),
                                    terminal_id: "term-login".into(),
                                }),
                                command: "claude login".into(),
                            }
                            .encode_to_vec())
                        }
                        other => Err(EnvironmentClientError::Transport(format!(
                            "unimplemented RPC {other}"
                        ))),
                    }
                })
            }
        }

        struct StaticConnector {
            seen_paths: Arc<StdMutex<Vec<String>>>,
        }
        impl EnvironmentConnector for StaticConnector {
            fn connect<'a>(
                &'a self,
                _target: &'a TransportTarget,
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, EnvironmentClientError>>
            {
                let seen_paths = Arc::clone(&self.seen_paths);
                Box::pin(async move {
                    Ok(Box::new(ModelAccessFakeConn { seen_paths })
                        as Box<dyn EnvironmentConnectionPort>)
                })
            }
        }

        let seen = Arc::new(StdMutex::new(Vec::new()));
        let clock: Arc<dyn Clock> = Arc::new(FakeClock::new(UnixMs(1_700_000_000_000)));
        let client = EnvironmentClient::connect_with_ports(
            TransportTarget::Local {
                state_dir: PathBuf::from("/tmp/fake-ma"),
            },
            Arc::new(StaticConnector {
                seen_paths: Arc::clone(&seen),
            }),
            clock,
            EnvironmentClientOptions::default(),
        )
        .await
        .unwrap();

        let overview = client
            .get_model_access_overview(Some("bot-iris"))
            .await
            .unwrap();
        assert_eq!(overview.environment_id, "env-ma");
        assert_eq!(overview.credentials.len(), 1);
        assert_eq!(overview.credentials[0].key_last4, "4f2a");
        assert_eq!(overview.coding_plans[0].coding_plan, "codex");

        let cli = client.detect_cli_agents().await.unwrap();
        assert_eq!(cli.recommended_coding_cli, "claude_code");

        let slots = client
            .update_model_slots(&UpdateModelSlotsSpec {
                bot_id: "bot-iris".into(),
                brain: Some(ModelSlotTargetInfo {
                    mode: "api_key".into(),
                    provider: "anthropic".into(),
                    model_id: "claude-sonnet-4-5".into(),
                    credential_id: "cred-1".into(),
                    cli_kind: String::new(),
                    effort: String::new(),
                }),
                routine_cheap: None,
            })
            .await
            .unwrap();
        assert_eq!(slots.slots.unwrap().bot_id, "bot-iris");

        let connected = client
            .connect_model_credential(&ConnectModelCredentialSpec {
                provider: "anthropic".into(),
                api_key: SecretString::new("sk-ant-test-secret".into()),
                model_id: "claude-sonnet-4-5".into(),
                bot_id: "bot-iris".into(),
            })
            .await
            .unwrap();
        assert_eq!(connected.credential.unwrap().id, "cred-1");

        let custom = client
            .connect_custom_endpoint(&ConnectCustomEndpointSpec {
                base_url: "http://127.0.0.1:11434/v1".into(),
                protocol: "openai".into(),
                api_key: None,
                model_id: "qwen2.5-coder:32b".into(),
                bot_id: String::new(),
            })
            .await
            .unwrap();
        assert_eq!(custom.credential.unwrap().provider, "custom");

        let replaced = client
            .replace_model_credential(&ReplaceModelCredentialSpec {
                credential_id: "cred-1".into(),
                api_key: SecretString::new("sk-ant-replacement".into()),
                model_id: String::new(),
            })
            .await
            .unwrap();
        assert_eq!(replaced.credential.unwrap().key_last4, "99aa");

        let rechecked = client.recheck_model_credential("cred-1").await.unwrap();
        assert!(rechecked.ok);

        let disconnected = client
            .disconnect_model_credential("cred-1", None)
            .await
            .unwrap();
        assert!(disconnected.deleted);
        assert_eq!(disconnected.updated_bot_ids, vec!["bot-iris"]);

        let balance = client.get_model_credential_balance("cred-1").await.unwrap();
        assert_eq!(balance.formatted, "$12.40 left");
        assert_eq!(balance.amount, Some(12.4));

        let discovered = client
            .discover_custom_models(&DiscoverCustomModelsSpec {
                base_url: "http://127.0.0.1:11434/v1".into(),
                protocol: "openai".into(),
                api_key: None,
            })
            .await
            .unwrap();
        assert_eq!(discovered.models.len(), 2);

        let quota = client.get_model_quota().await.unwrap();
        assert_eq!(quota.windows.len(), 1);
        assert_eq!(quota.windows[0].subscription_key, "codex");

        let sign_in = client
            .start_coding_plan_sign_in("claude_code")
            .await
            .unwrap();
        assert_eq!(sign_in.command, "claude login");
        assert_eq!(sign_in.terminal.unwrap().terminal_id, "term-login");

        assert_eq!(seen.lock().unwrap().len(), 12);
        client.shutdown().await;
    }
}
