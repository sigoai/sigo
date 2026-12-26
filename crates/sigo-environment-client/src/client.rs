//! Single-owner `EnvironmentClient` driving `EnvironmentMachine` with structured concurrency
//! (`TaskTracker` + `CancellationToken`, zero detached `tokio::spawn`, ADR-0082 & ADR-0087).

mod channel;
mod channel_log;

use std::hash::{BuildHasher, RandomState};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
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

use self::channel_log::ChannelLog;
use crate::bots::{BOTS_DELETE_PATH, deleted_bot, encode_delete_bot_request};
use crate::core_mgmt::{CorePowerEvent, CoreStateSnapshot, EnvironmentStreamEvent};
use crate::error::{ChannelError, EnvironmentClientError};
use crate::reconnect::{ClientConnectionLogEntry, CoreHealthSnapshot, ReconnectTracker};
use crate::transport::local::LocalUnixConnector;
use crate::transport::relay::{RelayConnector, RelayCredentialPort};
use crate::transport::{
    ActivityStreamPort, CarrierStreamPort, EnvironmentConnectionPort, EnvironmentConnector,
    RecordsStreamPort, RpcResponseStreamPort, UpdateRequestStreamPort,
};
use crate::types::{
    CarrierStreamPriority, CreateTerminalSpec, DaemonDiagnostics, DaemonStatus, EnvironmentCatalog,
    EnvironmentClientOptions, EnvironmentConnectionSnapshot, EnvironmentDevicesInfo, HelloInfo,
    LayoutEditOutcome, LayoutSnapshot, LinkAccountResult, RelayAccessInfo, RelayTarget,
    TerminalStreamPriority, TransportTarget, UpdateStage, VersionMismatchInfo,
};

/// Ending a program waits until it is gone.
const END_TERMINAL_TIMEOUT: Duration = Duration::from_secs(15);
/// The daemon lets a dial over SSH take half a minute.
const RECONNECT_MACHINE_TIMEOUT: Duration = Duration::from_secs(40);
/// Longer than the daemon takes at most (its lock and two Service requests), so that a slow network
/// does not report a link that was made as one that failed.
const LINK_ACCOUNT_TIMEOUT: Duration = Duration::from_secs(35);

/// Relay-side access state plus the last refused version, kept between snapshots.
#[derive(Debug, Default, Clone)]
struct RelayStateDetail {
    access: RelayAccessInfo,
    version_mismatch: Option<VersionMismatchInfo>,
}

#[derive(Debug)]
struct AttemptState {
    epoch: u64,
    cancel: CancellationToken,
    /// Lets go of the channel of a remote computer that refused this version. The next attempt
    /// cancels it.
    refused: CancellationToken,
    /// Why the last attempt failed, for calls that wait for the next one.
    last_error: Option<ChannelError>,
}

impl Default for AttemptState {
    fn default() -> Self {
        Self {
            epoch: 0,
            cancel: CancellationToken::new(),
            refused: CancellationToken::new(),
            last_error: None,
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
    channel_log: StdMutex<ChannelLog>,
    connect_gate: Mutex<()>,
    attempt: StdMutex<AttemptState>,
    force_reconnect: AtomicBool,
    snapshot_tx: watch::Sender<EnvironmentConnectionSnapshot>,
    generation_tx: watch::Sender<Option<u64>>,
    wakeup: Notify,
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

    fn new(
        target: TransportTarget,
        connector: Arc<dyn EnvironmentConnector>,
        clock: Arc<dyn Clock>,
        options: EnvironmentClientOptions,
    ) -> Self {
        let machine = EnvironmentMachine::new(options.backoff);
        let reconnect = ReconnectTracker::new(options.core_health);
        let (snapshot_tx, _) = watch::channel(EnvironmentConnectionSnapshot::default());
        let channel_log = ChannelLog::new(&target, cfg!(debug_assertions));
        Self {
            inner: Arc::new(ClientInner {
                target,
                options,
                connector,
                clock,
                machine: Mutex::new(machine),
                reconnect: Mutex::new(reconnect),
                relay_detail: StdMutex::new(RelayStateDetail::default()),
                connection: Mutex::new(None),
                channel_log: StdMutex::new(channel_log),
                connect_gate: Mutex::new(()),
                attempt: StdMutex::new(AttemptState::default()),
                force_reconnect: AtomicBool::new(false),
                snapshot_tx,
                generation_tx: watch::Sender::new(None),
                wakeup: Notify::new(),
                tracker: TaskTracker::new(),
                shutdown: CancellationToken::new(),
            }),
        }
    }

    /// Creates an `EnvironmentClient` with injected connector and clock ports (S2 fake-port seam).
    pub async fn connect_with_ports(
        target: TransportTarget,
        connector: Arc<dyn EnvironmentConnector>,
        clock: Arc<dyn Clock>,
        options: EnvironmentClientOptions,
    ) -> Result<Self, EnvironmentClientError> {
        let client = Self::new(target, connector, clock, options);

        // Run the first connection attempt synchronously so callers get immediate feedback or
        // error, then start the tracked supervisor loop for automatic silent reconnects.
        let initial_result = client.attempt_connect_once().await;
        initial_result?;
        client.spawn_reconnect_supervisor();
        client.spawn_core_health_timer();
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
        let client = Self::new(target, connector, clock, options);
        client.spawn_reconnect_supervisor();
        client.spawn_core_health_timer();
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
                    return Err(EnvironmentClientError::Channel(ChannelError::Unreachable(format!(
                        "timed out waiting for environment connection ({})",
                        snap.state_label
                    ))));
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

    /// Subscribes to the generation of the open Secure channel: `None` while there is none. It
    /// changes only when a channel opens or ends, so state that lives on a channel, such as terminal
    /// streams, is rebuilt from here and never on a timer (ADR-0093).
    #[must_use]
    pub fn subscribe_generation(&self) -> watch::Receiver<Option<u64>> {
        self.inner.generation_tx.subscribe()
    }

    /// Waits for an open Secure channel of another generation than `after`, and never dials.
    ///
    /// Fails only when no channel will come by itself: [`ChannelError::DeviceRevoked`] when the
    /// computer no longer accepts this device, and [`EnvironmentClientError::Closed`] after
    /// [`Self::shutdown`].
    pub async fn next_generation(&self, after: Option<u64>) -> Result<u64, EnvironmentClientError> {
        let mut snapshots = self.subscribe();
        loop {
            if self.inner.shutdown.is_cancelled() {
                return Err(EnvironmentClientError::Closed);
            }
            {
                let snapshot = snapshots.borrow_and_update();
                if snapshot.connected && after != Some(snapshot.generation) {
                    return Ok(snapshot.generation);
                }
                if let Some(err @ EnvironmentClientError::Channel(ChannelError::DeviceRevoked)) =
                    snapshot_terminal_error(&snapshot)
                {
                    return Err(err);
                }
            }
            tokio::select! {
                () = self.inner.shutdown.cancelled() => {}
                _ = snapshots.changed() => {}
            }
        }
    }

    /// Returns the transport target this client connects to.
    #[must_use]
    pub fn target(&self) -> &TransportTarget {
        &self.inner.target
    }

    /// Executes `EnvironmentService/Hello` (repeated once if its Secure channel closed).
    pub async fn hello(&self) -> Result<HelloInfo, EnvironmentClientError> {
        self.call_replayable(|conn, options| {
            Box::pin(async move {
                conn.hello(&options.app_version, &options.features, options.rpc_timeout)
                    .await
            })
        })
        .await
    }

    /// Executes `EnvironmentService/Status` (repeated once if its Secure channel closed).
    pub async fn status(&self) -> Result<DaemonStatus, EnvironmentClientError> {
        crate::metrics::record_status_call();
        self.call_replayable(|conn, options| {
            Box::pin(async move { conn.status(options.rpc_timeout).await })
        })
        .await
    }

    /// Watches the Host daemon activity on the Secure channel that is open now, so a client learns
    /// that it became idle without polling. It never dials: the watch comes back with
    /// [`Self::next_generation`].
    pub async fn watch_activity(
        &self,
    ) -> Result<Box<dyn ActivityStreamPort>, EnvironmentClientError> {
        let conn = self
            .current_connection()
            .await
            .ok_or(ChannelError::NotConnected)?;
        let opened = conn.watch_activity().await;
        self.heed_access_verdict(&conn, opened).await
    }

    /// Watches for updates that another device asks for, like [`Self::watch_activity`].
    pub async fn watch_update_requests(
        &self,
    ) -> Result<Box<dyn UpdateRequestStreamPort>, EnvironmentClientError> {
        let conn = self
            .current_connection()
            .await
            .ok_or(ChannelError::NotConnected)?;
        let opened = conn.watch_update_requests().await;
        self.heed_access_verdict(&conn, opened).await
    }

    /// Executes `EnvironmentService/ReportUpdate` (repeated once if its channel closed).
    pub async fn report_update(&self, stage: UpdateStage) -> Result<(), EnvironmentClientError> {
        self.call_replayable(|conn, options| {
            Box::pin(async move { conn.report_update(stage, options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `EnvironmentService/Diagnostics` (retries once after silent reconnect on drop).
    pub async fn diagnostics(&self) -> Result<DaemonDiagnostics, EnvironmentClientError> {
        crate::metrics::record_diagnostics_call();
        self.call_replayable(|conn, options| {
            Box::pin(async move { conn.diagnostics(options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `WorkbenchService/GetCatalog` (retries once after silent reconnect on drop).
    pub async fn get_catalog(&self) -> Result<EnvironmentCatalog, EnvironmentClientError> {
        self.call_replayable(|conn, options| {
            Box::pin(async move { conn.get_catalog(options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `LayoutService/ReadLayout` (retries once after silent reconnect on drop).
    pub async fn read_layout(
        &self,
        core_id: &str,
    ) -> Result<LayoutSnapshot, EnvironmentClientError> {
        let core_id = core_id.to_owned();
        self.call_replayable(move |conn, options| {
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
        self.call_once(|conn| async move {
            conn.create_terminal(core_id, version, spec, self.inner.options.rpc_timeout)
                .await
        })
        .await
    }

    /// Executes `TerminalDirectoryService/RerunTerminal`. Never auto-replayed.
    pub async fn rerun_terminal(
        &self,
        environment_id: &str,
        core_id: &str,
        terminal_id: &str,
    ) -> Result<String, EnvironmentClientError> {
        self.call_once(|conn| async move {
            conn.rerun_terminal(
                environment_id,
                core_id,
                terminal_id,
                self.inner.options.rpc_timeout,
            )
            .await
        })
        .await
    }

    /// Executes `TerminalDirectoryService/EndTerminal`. Never auto-replayed.
    pub async fn end_terminal(
        &self,
        environment_id: &str,
        core_id: &str,
        terminal_id: &str,
    ) -> Result<(), EnvironmentClientError> {
        let timeout = self.inner.options.rpc_timeout.max(END_TERMINAL_TIMEOUT);
        self.call_once(|conn| async move {
            conn.end_terminal(environment_id, core_id, terminal_id, timeout)
                .await
        })
        .await
    }

    /// Executes `BotsService/DeleteBot`, which first ends what the Bot runs. Never auto-replayed.
    pub async fn delete_bot(&self, bot_id: &str) -> Result<(), EnvironmentClientError> {
        let timeout = self.inner.options.rpc_timeout.max(END_TERMINAL_TIMEOUT);
        let request = encode_delete_bot_request(bot_id);
        deleted_bot(
            self.call_once(|conn| async move {
                conn.unary_rpc_bytes(BOTS_DELETE_PATH, request, timeout)
                    .await
            })
            .await,
        )
    }

    /// Executes `TerminalDirectoryService/ReconnectMachine`. Never auto-replayed.
    pub async fn reconnect_machine(
        &self,
        environment_id: &str,
        machine_id: &str,
    ) -> Result<(), EnvironmentClientError> {
        let timeout = self
            .inner
            .options
            .rpc_timeout
            .max(RECONNECT_MACHINE_TIMEOUT);
        self.call_once(|conn| async move {
            conn.reconnect_machine(environment_id, machine_id, timeout)
                .await
        })
        .await
    }

    /// Executes `TerminalDirectoryService/RemoveMachine`. Never auto-replayed.
    pub async fn remove_machine(
        &self,
        environment_id: &str,
        machine_id: &str,
    ) -> Result<(), EnvironmentClientError> {
        let timeout = self.inner.options.rpc_timeout.max(END_TERMINAL_TIMEOUT);
        self.call_once(|conn| async move {
            conn.remove_machine(environment_id, machine_id, timeout)
                .await
        })
        .await
    }

    /// Executes `LayoutService/EditLayout` (`RenameIntent` for a Space). Never auto-replayed.
    pub async fn rename_space(
        &self,
        core_id: &str,
        version: u64,
        space_id: &str,
        name: &str,
    ) -> Result<LayoutEditOutcome, EnvironmentClientError> {
        self.call_once(|conn| async move {
            conn.rename_space(
                core_id,
                version,
                space_id,
                name,
                self.inner.options.rpc_timeout,
            )
            .await
        })
        .await
    }

    /// Executes `CoreManagementService/LinkAccount` on the local Host daemon (connects the local
    /// Host daemon to the Relay immediately after Desktop sign-in, `DP-037`/`DP-038`).
    ///
    /// `replaces` is the generation of the link that the user agreed to replace (ADR-0100), from
    /// [`LinkAccountResult::active_computer`] or from a duplicate in the computer list.
    pub async fn link_account(
        &self,
        service_origin: &str,
        bearer: Option<&str>,
        replaces: Option<&str>,
    ) -> Result<LinkAccountResult, EnvironmentClientError> {
        self.call_once(|conn| async move {
            conn.link_account(
                service_origin,
                bearer,
                replaces,
                self.inner.options.rpc_timeout.max(LINK_ACCOUNT_TIMEOUT),
            )
            .await
        })
        .await
    }

    /// Lists devices and pending approvals on this Environment.
    pub async fn list_devices(&self) -> Result<EnvironmentDevicesInfo, EnvironmentClientError> {
        self.call_replayable(|conn, options| {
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
        self.call_once(|conn| async move {
            conn.approve_device(
                device_id,
                expected_code,
                expected_expires_at_ms,
                self.inner.options.rpc_timeout,
            )
            .await
        })
        .await
    }

    /// Denies a pending device request on this Environment.
    pub async fn deny_device(&self, device_id: &str) -> Result<bool, EnvironmentClientError> {
        self.call_once(|conn| async move {
            conn.deny_device(device_id, self.inner.options.rpc_timeout)
                .await
        })
        .await
    }

    /// Ends this device's own trust on a remote Environment, as signing out does (ADR-0098).
    /// Succeeds when the Environment does not trust this device in the first place.
    pub async fn end_own_trust(&self) -> Result<(), EnvironmentClientError> {
        let timeout = self.inner.options.rpc_timeout;
        let ended = self.call_once(|conn| async move {
            let devices = conn.list_devices(timeout).await?;
            let Some(device_id) = devices.current_device_id else {
                return Err(ChannelError::NotConnected.into());
            };
            conn.revoke_device(&device_id, timeout).await
        });
        match ended.await {
            Ok(_)
            | Err(EnvironmentClientError::Channel(
                ChannelError::DeviceRevoked | ChannelError::ApprovalPending { .. },
            )) => Ok(()),
            Err(err) => Err(err),
        }
    }

    /// Confirms an auto-trusted new device on the local Environment (`OwnerAccessService`).
    pub async fn confirm_owner_device(
        &self,
        device_id: &str,
    ) -> Result<bool, EnvironmentClientError> {
        self.call_once(|conn| async move {
            conn.confirm_owner_device(device_id, self.inner.options.rpc_timeout)
                .await
        })
        .await
    }

    /// Revokes a trusted device on the local Environment (`OwnerAccessService`).
    pub async fn revoke_owner_device(
        &self,
        device_id: &str,
    ) -> Result<bool, EnvironmentClientError> {
        self.call_once(|conn| async move {
            conn.revoke_owner_device(device_id, self.inner.options.rpc_timeout)
                .await
        })
        .await
    }

    /// Restores a revoked device on the local Environment (`OwnerAccessService`).
    pub async fn restore_owner_device(
        &self,
        device_id: &str,
    ) -> Result<bool, EnvironmentClientError> {
        self.call_once(|conn| async move {
            conn.restore_owner_device(device_id, self.inner.options.rpc_timeout)
                .await
        })
        .await
    }

    /// Updates the new-device approval policy on the local Environment (`OwnerAccessService`).
    pub async fn set_owner_policy(&self, policy: &str) -> Result<String, EnvironmentClientError> {
        self.call_once(|conn| async move {
            conn.set_owner_policy(policy, self.inner.options.rpc_timeout)
                .await
        })
        .await
    }

    /// Opens a policy-approved raw mux stream on this Environment channel for the Web surface carrier.
    pub async fn open_raw_mux_stream(
        &self,
        priority: CarrierStreamPriority,
        compressible: bool,
        open_header: Vec<u8>,
    ) -> Result<Box<dyn CarrierStreamPort>, EnvironmentClientError> {
        self.call_once(|conn| async move {
            conn.open_raw_mux_stream(priority, compressible, open_header)
        })
        .await
    }

    /// Opens a rev-7 binary `TerminalService/Records` stream on the open Secure channel. Unlike other
    /// calls it never dials: terminal sessions follow [`Self::subscribe_generation`] instead, so only
    /// this client's own backoff decides when a lost computer is tried again.
    pub async fn open_terminal_records_stream(
        &self,
        priority: TerminalStreamPriority,
    ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
        let conn = self
            .current_connection()
            .await
            .ok_or(ChannelError::NotConnected)?;
        conn.open_terminal_records_stream(priority)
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
                .call_replayable(move |conn, options| {
                    let method = method.clone();
                    let request = request.clone();
                    Box::pin(async move {
                        conn.unary_rpc_bytes(&method, request, options.rpc_timeout)
                            .await
                    })
                })
                .await;
        }
        self.unary_rpc_bytes_once(method, request, self.inner.options.rpc_timeout)
            .await
    }

    /// Executes a unary protobuf RPC that may take up to `timeout`. Never replayed: the Chat calls
    /// type into a live terminal (ADR-0102).
    pub async fn unary_rpc_bytes_once(
        &self,
        method: &str,
        request: Vec<u8>,
        timeout: Duration,
    ) -> Result<Vec<u8>, EnvironmentClientError> {
        self.call_once(|conn| async move { conn.unary_rpc_bytes(method, request, timeout).await })
            .await
    }

    /// Opens a server-streaming protobuf RPC on the active Environment channel.
    pub async fn open_server_stream_bytes(
        &self,
        method: &str,
        request: Vec<u8>,
    ) -> Result<Box<dyn RpcResponseStreamPort>, EnvironmentClientError> {
        let method = method.to_owned();
        self.call_replayable(move |conn, _options| {
            let method = method.clone();
            let request = request.clone();
            Box::pin(async move { conn.open_server_stream_bytes(&method, request).await })
        })
        .await
    }

    /// Opens a server-streaming protobuf RPC on the Secure channel that is open now. It never
    /// dials: a stream that lives as long as its channel comes back with
    /// [`Self::next_generation`].
    pub async fn open_server_stream_bytes_on_channel(
        &self,
        method: &str,
        request: Vec<u8>,
    ) -> Result<Box<dyn RpcResponseStreamPort>, EnvironmentClientError> {
        let conn = self
            .current_connection()
            .await
            .ok_or(ChannelError::NotConnected)?;
        let opened = conn.open_server_stream_bytes(method, request).await;
        self.heed_access_verdict(&conn, opened).await
    }

    /// Requests an immediate reconnect attempt when disconnected or backing off.
    pub fn request_reconnect(&self) {
        crate::metrics::record_reconnect_request();
        self.inner.force_reconnect.store(true, Ordering::Release);
        self.cancel_active_attempt();
        self.inner.wakeup.notify_one();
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
        let seed = jitter_seed();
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
        self.close_active_connection(DisconnectReason::Restarting)
            .await;
        let now = self.inner.clock.now();
        let seed = jitter_seed();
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
            .record_log(ClientConnectionLogEntry {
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
        let seed = jitter_seed();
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

    /// `DeviceRevoked` (`DP-032` Retry button after device access is restored).
    pub async fn retry_connect(&self) -> Result<(), EnvironmentClientError> {
        self.cancel_active_attempt();
        self.close_active_connection(DisconnectReason::Manual).await;
        {
            let mut detail = self
                .inner
                .relay_detail
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            // Retry clears a refusal or offline mark; a pending approval code stays valid.
            if matches!(
                detail.access,
                RelayAccessInfo::Revoked | RelayAccessInfo::Offline
            ) {
                detail.access = RelayAccessInfo::Clear;
            }
            detail.version_mismatch = None;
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
            self.close_active_connection(DisconnectReason::Manual).await;
        }
        self.inner.tracker.close();
        self.inner.tracker.wait().await;
    }

    /// Advances `Grace -> Reconnecting -> Warning` on time. The Host daemon reports a lost core
    /// once, so without this the core-lost card would never appear.
    fn spawn_core_health_timer(&self) {
        let client = self.clone();
        let shutdown = self.inner.shutdown.clone();
        drop(self.inner.tracker.spawn(async move {
            let mut health = client.subscribe_core_health().await;
            loop {
                let due = health.borrow_and_update().next_tick_at;
                let tick = async {
                    match due {
                        Some(at) => {
                            tokio::time::sleep(duration_until(at, client.inner.clock.now())).await;
                        }
                        None => std::future::pending().await,
                    }
                };
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    changed = health.changed() => {
                        if changed.is_err() {
                            break;
                        }
                    }
                    () = tick => client.apply_core_health_event(CoreHealthEvent::Tick).await,
                }
            }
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
                    ConnectionState::Connecting { .. } | ConnectionState::Handshaking { .. } => {
                        // The attempt in progress holds the gate. Free, with the state unchanged,
                        // means that its caller dropped it.
                        client.inner.force_reconnect.swap(false, Ordering::AcqRel)
                            || tokio::select! {
                                () = shutdown.cancelled() => break,
                                () = client.inner.wakeup.notified() => continue,
                                _gate = client.inner.connect_gate.lock() => matches!(
                                    client.inner.machine.lock().await.state(),
                                    ConnectionState::Connecting { .. }
                                        | ConnectionState::Handshaking { .. }
                                ),
                            }
                    }
                    ConnectionState::Disconnected => {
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

    fn publish_snapshot(&self, machine: &EnvironmentMachine) {
        let planned_restart = machine.is_planned_restart();
        let power_suspended = machine.is_power_suspended();
        let consecutive_failures = machine.consecutive_failures();
        let detail = self
            .inner
            .relay_detail
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        let generation = match machine.state() {
            ConnectionState::Connected { generation, .. } => Some(*generation),
            _ => None,
        };
        self.inner.generation_tx.send_if_modified(|current| {
            let changed = *current != generation;
            *current = generation;
            changed
        });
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
                version_mismatch: None,
                daemon_pid: *daemon_pid,
                environment_id: environment_id.clone(),
                protocol_version: *protocol_version,
                planned_restart,
                power_suspended,
                consecutive_failures,
                relay_access: RelayAccessInfo::Clear,
            },
            other => {
                let failure_reason = match other {
                    ConnectionState::Reconnecting { reason, .. }
                    | ConnectionState::Failed { reason } => Some(*reason),
                    _ => None,
                };
                let version_mismatch = match other {
                    ConnectionState::Failed {
                        reason: DisconnectReason::ProtocolMismatch,
                    } => detail.version_mismatch.clone(),
                    _ => None,
                };
                EnvironmentConnectionSnapshot {
                    state_label: other.label(),
                    connected: false,
                    generation: machine.generation(),
                    failure_reason,
                    version_mismatch,
                    daemon_pid: 0,
                    environment_id: match &self.inner.target {
                        TransportTarget::Relay(r) => r.environment_id.clone(),
                        TransportTarget::Local { .. } => String::new(),
                    },
                    protocol_version: 0,
                    planned_restart,
                    power_suspended,
                    consecutive_failures,
                    relay_access: detail.access,
                }
            }
        };
        let unchanged = { *self.inner.snapshot_tx.borrow() == snapshot };
        if !unchanged {
            let _ = self.inner.snapshot_tx.send_replace(snapshot);
        }
    }
}

/// Entropy for [`sigo_environment_machine::BackoffConfig::delay_ms`], so that clients which lost the
/// same computer at the same moment do not come back at the same moment.
#[must_use]
pub fn jitter_seed() -> u32 {
    let random = RandomState::new().hash_one(0_u8);
    u32::try_from(random >> 32).unwrap_or_default()
}

fn snapshot_terminal_error(snap: &EnvironmentConnectionSnapshot) -> Option<EnvironmentClientError> {
    if snap.state_label != "failed" {
        return None;
    }
    match (snap.failure_reason, &snap.version_mismatch) {
        (Some(DisconnectReason::ProtocolMismatch), Some(mismatch)) => Some(
            EnvironmentClientError::Channel(ChannelError::VersionMismatch {
                update_desktop: mismatch.update_desktop,
                daemon_version: mismatch.daemon_version.clone(),
            }),
        ),
        _ if snap.relay_access == RelayAccessInfo::Revoked => {
            Some(ChannelError::DeviceRevoked.into())
        }
        (Some(DisconnectReason::PermissionDenied), _) => Some(EnvironmentClientError::Channel(
            ChannelError::PermissionDenied(String::from("connection permission denied")),
        )),
        _ => Some(EnvironmentClientError::Channel(ChannelError::Unreachable(
            String::from("environment connection failed"),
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
    use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64};

    use sigo_environment_machine::{BackoffConfig, CoreDisconnectCause, CoreHealthConfig};
    use sigo_types::time::FakeClock;

    use super::*;
    use sigo_types::error::ErrorKind;

    use crate::error::CallError;
    use crate::inbox_handoff::{
        InboxCursorInfo, InboxDisplayStreamPort, OperationApprovalDecisionKind,
        OperationApprovalInfo,
    };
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

    /// One fake Secure channel: the peer can close it, and the next call can be made to fail.
    struct FakeChannel {
        alive: AtomicBool,
        peer_closed: watch::Sender<bool>,
    }

    struct FakeConnection {
        pid: u64,
        channel: Arc<FakeChannel>,
        next_call_error: Arc<std::sync::Mutex<Option<EnvironmentClientError>>>,
    }

    impl FakeConnection {
        fn check_alive(&self) -> Result<(), EnvironmentClientError> {
            if !self.channel.alive.load(Ordering::Acquire) {
                return Err(EnvironmentClientError::Channel(ChannelError::Lost(
                    String::from("daemon restarted"),
                )));
            }
            match self.next_call_error.lock().unwrap().take() {
                Some(err) => Err(err),
                None => Ok(()),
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
                    activity: None,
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
            self.channel.alive.store(false, Ordering::Release);
        }

        fn wait_closed(&self) -> BoxFuture<'_, Option<crate::transport::ChannelClose>> {
            let mut peer_closed = self.channel.peer_closed.subscribe();
            Box::pin(async move {
                let _ = peer_closed.wait_for(|closed| *closed).await;
                Some(crate::transport::ChannelClose::Lost(String::from(
                    "daemon restarted",
                )))
            })
        }
    }

    struct FakeConnector {
        next_pid: AtomicU64,
        connects: AtomicU32,
        last_channel: std::sync::Mutex<Option<Arc<FakeChannel>>>,
        next_call_error: Arc<std::sync::Mutex<Option<EnvironmentClientError>>>,
    }

    impl FakeConnector {
        fn new() -> Self {
            Self {
                next_pid: AtomicU64::new(1000),
                connects: AtomicU32::new(0),
                last_channel: std::sync::Mutex::new(None),
                next_call_error: Arc::new(std::sync::Mutex::new(None)),
            }
        }

        /// The Host daemon goes away: its side of the Secure channel closes.
        fn simulate_daemon_restart(&self) {
            if let Some(channel) = self.last_channel.lock().unwrap().as_ref() {
                channel.alive.store(false, Ordering::Release);
                channel.peer_closed.send_replace(true);
            }
        }

        /// The next call on the live channel fails with `err` while the channel stays open.
        fn fail_next_call(&self, err: EnvironmentClientError) {
            *self.next_call_error.lock().unwrap() = Some(err);
        }
    }

    impl EnvironmentConnector for FakeConnector {
        fn connect<'a>(
            &'a self,
            _target: &'a TransportTarget,
            _timeout: Duration,
        ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, ChannelError>> {
            self.connects.fetch_add(1, Ordering::Relaxed);
            let pid = self.next_pid.fetch_add(1, Ordering::Relaxed);
            let channel = Arc::new(FakeChannel {
                alive: AtomicBool::new(true),
                peer_closed: watch::Sender::new(false),
            });
            *self.last_channel.lock().unwrap() = Some(Arc::clone(&channel));
            let next_call_error = Arc::clone(&self.next_call_error);
            Box::pin(async move {
                Ok::<Box<dyn EnvironmentConnectionPort>, _>(Box::new(FakeConnection {
                    pid,
                    channel,
                    next_call_error,
                }))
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
            Arc::<FakeConnector>::clone(&connector),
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

    /// Every way a call can fail while its Secure channel stays open.
    fn call_errors() -> Vec<EnvironmentClientError> {
        ErrorKind::ALL
            .into_iter()
            .flat_map(|kind| {
                [
                    CallError::new(kind, "SQLite error: no such column"),
                    CallError::domain(kind, "feature_failed", "SQLite error: no such column"),
                ]
            })
            .map(EnvironmentClientError::Call)
            // A stream can report a loss that its channel does not confirm.
            .chain([ChannelError::Lost(String::from("stream hiccup")).into()])
            .collect()
    }

    async fn connect_fake(connector: &Arc<FakeConnector>) -> EnvironmentClient {
        EnvironmentClient::connect_with_ports(
            TransportTarget::Local {
                state_dir: PathBuf::from("/tmp/fake-sigo-generation"),
            },
            Arc::<FakeConnector>::clone(connector),
            Arc::new(FakeClock::new(UnixMs(10_000))),
            EnvironmentClientOptions::default(),
        )
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn a_lost_core_reaches_the_warning_without_further_events() {
        let connector = Arc::new(FakeConnector::new());
        let client = EnvironmentClient::connect_with_ports(
            TransportTarget::Local {
                state_dir: PathBuf::from("/tmp/fake-sigo"),
            },
            connector,
            Arc::new(SystemClock),
            EnvironmentClientOptions {
                core_health: CoreHealthConfig {
                    grace_ms: 10,
                    warning_ms: 60,
                    backoff: BackoffConfig {
                        initial_ms: 10,
                        max_ms: 20,
                        max_jitter_percent: 0,
                    },
                },
                ..EnvironmentClientOptions::default()
            },
        )
        .await
        .unwrap();
        let mut health = client.subscribe_core_health().await;

        // The Host daemon reports a lost core once and then stays silent while it reconnects.
        client
            .apply_core_health_event(CoreHealthEvent::CoreDisconnected {
                cause: CoreDisconnectCause::CoreUnreachable,
            })
            .await;
        assert_eq!(client.core_health_snapshot().await.phase.label(), "grace");

        for phase in ["reconnecting", "warning"] {
            tokio::time::timeout(
                Duration::from_secs(5),
                health.wait_for(|snap| snap.phase.label() == phase),
            )
            .await
            .unwrap()
            .unwrap();
        }

        client
            .apply_core_health_event(CoreHealthEvent::CoreReachable)
            .await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(
            client.core_health_snapshot().await.phase.label(),
            "connected"
        );
        client.shutdown().await;
    }

    #[tokio::test(start_paused = true)]
    async fn no_call_error_ends_the_connection_generation() {
        let connector = Arc::new(FakeConnector::new());
        let client = connect_fake(&connector).await;
        let before = client.snapshot();
        assert!(before.connected);
        assert_eq!(before.generation, 1);

        let calls = call_errors()
            .into_iter()
            .zip(call_errors())
            .zip(call_errors());
        for ((read_err, write_err), stream_err) in calls {
            let label = format!("{read_err:?}");
            // A read asks again once after a deadline, and the fake fails only one call.
            let answered = read_err.is_deadline();
            connector.fail_next_call(read_err);
            assert_eq!(client.status().await.is_ok(), answered, "read: {label}");
            connector.fail_next_call(write_err);
            let write = client
                .create_terminal(
                    "core-1",
                    1,
                    CreateTerminalSpec {
                        intent_id: String::from("intent-1"),
                        space_name: None,
                        folder: None,
                        tab_space_id: None,
                        worktree: None,
                        command: None,
                        name: None,
                    },
                )
                .await;
            assert!(write.is_err(), "write: {label}");
            connector.fail_next_call(stream_err);
            let stream = client
                .open_terminal_records_stream(TerminalStreamPriority::Background)
                .await;
            // The terminal session opens it again, at its own pace.
            assert!(stream.is_err(), "stream open: {label}");

            assert_eq!(
                client.snapshot(),
                before,
                "generation changed after {label}"
            );
            assert_eq!(connector.connects.load(Ordering::Relaxed), 1, "{label}");
        }

        // The untouched channel keeps serving calls.
        assert_eq!(client.status().await.unwrap().daemon.unwrap().pid, 1000);
        client.shutdown().await;
    }

    #[tokio::test(start_paused = true)]
    async fn only_a_secure_channel_close_ends_the_connection_generation() {
        let connector = Arc::new(FakeConnector::new());
        let client = connect_fake(&connector).await;
        let mut snapshots = client.subscribe();

        connector.simulate_daemon_restart();
        let next = snapshots
            .wait_for(|snap| snap.connected && snap.generation == 2)
            .await
            .unwrap()
            .clone();

        assert_eq!(next.daemon_pid, 1001);
        assert_eq!(connector.connects.load(Ordering::Relaxed), 2);
        assert_eq!(client.status().await.unwrap().daemon.unwrap().pid, 1001);
        client.shutdown().await;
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
            .call_replayable(|conn, options| {
                let attempt = attempts.fetch_add(1, Ordering::Relaxed);
                Box::pin(async move {
                    if attempt == 0 {
                        return Err(CallError::deadline().into());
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

    #[tokio::test(start_paused = true)]
    async fn an_activity_watch_neither_dials_nor_ends_the_generation() {
        let connector = Arc::new(FakeConnector::new());
        let client = connect_fake(&connector).await;
        // This daemon does not offer the call.
        let refused = client.watch_activity().await.err().unwrap();
        assert!(refused.as_call().is_some(), "{refused}");
        assert_eq!(client.snapshot().generation, 1);

        // The daemon left, and the next attempt of the client waits for its pause.
        let mut snapshots = client.subscribe();
        connector.simulate_daemon_restart();
        snapshots.wait_for(|snap| !snap.connected).await.unwrap();
        let away = client.watch_activity().await.err().unwrap();
        assert!(matches!(
            away,
            EnvironmentClientError::Channel(ChannelError::NotConnected)
        ));
        assert_eq!(connector.connects.load(Ordering::Relaxed), 1);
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
            Arc::<FakeConnector>::clone(&connector),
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
                        activity: None,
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
                Err(EnvironmentClientError::Channel(ChannelError::Lost(
                    String::from("unused"),
                )))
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
                    Ok::<Box<dyn InboxDisplayStreamPort>, _>(Box::new(FakeDisplayStream { events }))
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
            ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, ChannelError>>
            {
                let recorded_branch = Arc::clone(&self.recorded_branch);
                Box::pin(async move {
                    Ok::<Box<dyn EnvironmentConnectionPort>, _>(Box::new(ExtendedFakeConn {
                        recorded_branch,
                    }))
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
            connector,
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
            other @ InboxDisplayStreamEvent::Snapshot { .. } => {
                panic!("expected Resumed, got {other:?}")
            }
        }
        match display_stream.next_event().await.unwrap().unwrap() {
            InboxDisplayStreamEvent::Snapshot { cursor, snapshot } => {
                assert_eq!(cursor.unwrap().seq, 9);
                assert_eq!(snapshot.saved_at, 12_345);
                assert_eq!(snapshot.entries.len(), 1);
                assert_eq!(snapshot.entries[0].title, "Review diff");
            }
            other @ InboxDisplayStreamEvent::Resumed { .. } => {
                panic!("expected Snapshot, got {other:?}")
            }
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
