//! The Secure channel owner: the only module that ends a connection generation (ADR-0095).
//!
//! A connection generation ends only when its Secure channel closes: the peer or Host daemon goes
//! away (the channel's own keepalive or EOF reports it through `wait_closed`), or the client
//! closes it for a planned restart, a retry or shutdown. A call error never ends it. Feature calls run through [`EnvironmentClient::call`], which hands every error back to
//! its caller unchanged; a replay-safe call that failed because its channel really closed is
//! repeated once on the next generation.

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use sigo_environment_machine::{
    ConnectionAction, ConnectionEvent, ConnectionState, DisconnectReason,
};
use tokio_util::sync::CancellationToken;

use super::{EnvironmentClient, RelayStateDetail};
use crate::transport::{BoxFuture, ChannelClose, EnvironmentConnectionPort};
use crate::types::{
    EnvironmentClientError, EnvironmentClientOptions, RelayAccessInfo, TransportTarget,
    VersionMismatchInfo,
};

/// How long a replay-safe call that failed with a channel-class error waits for its own channel
/// to report the close before handing the error back with the generation untouched.
const CHANNEL_CLOSE_SETTLE: Duration = Duration::from_millis(500);

/// Whether a call may run again after its Secure channel closed under it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Replay {
    /// Reads and stream opens: repeated once on a deadline or on the next generation.
    Safe,
    /// Writes: run exactly once; an ambiguous failure goes back to the caller (ADR-0016).
    Never,
}

impl EnvironmentClient {
    /// Runs one feature call on the current Secure channel and returns its result unchanged.
    ///
    /// No outcome of `op` ends the connection generation. With [`Replay::Safe`], a deadline is
    /// retried once on the same channel, and a channel-class error is retried once on the next
    /// generation only when the channel the call used has itself closed.
    pub(crate) async fn call<T, F>(
        &self,
        replay: Replay,
        op: F,
    ) -> Result<T, EnvironmentClientError>
    where
        F: Fn(
            Arc<dyn EnvironmentConnectionPort>,
            EnvironmentClientOptions,
        ) -> BoxFuture<'static, Result<T, EnvironmentClientError>>,
    {
        let conn = self.ensure_channel().await?;
        let err = match op(Arc::clone(&conn), self.inner.options.clone()).await {
            Ok(value) => return Ok(value),
            Err(err) => err,
        };
        if replay == Replay::Never {
            return Err(err);
        }
        if matches!(err, EnvironmentClientError::DeadlineExceeded) {
            return op(conn, self.inner.options.clone()).await;
        }
        if !err.may_signal_channel_close() || !self.channel_closed_within_settle(&conn).await {
            return Err(err);
        }
        // The channel closed under the call: a new generation is the normal recovery path.
        self.attempt_connect_once().await?;
        let fresh = self
            .current_connection()
            .await
            .ok_or(EnvironmentClientError::NotConnected)?;
        op(fresh, self.inner.options.clone()).await
    }

    /// Returns the current Secure channel, connecting first when there is none.
    pub(crate) async fn ensure_channel(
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

    /// Exercises the channel after a system wake so a channel that died in sleep closes now.
    pub(super) async fn probe_after_wake(&self) {
        let Some(conn) = self.current_connection().await else {
            return;
        };
        crate::metrics::record_ping_call();
        // The ping only makes a dead channel notice its close sooner; the close itself, not
        // the ping error, ends the generation.
        if let Err(err) = conn.ping(self.inner.options.rpc_timeout).await
            && err.may_signal_channel_close()
        {
            self.channel_closed_within_settle(&conn).await;
        }
    }

    /// Waits briefly for `conn` to report its own close, recording it when it does.
    async fn channel_closed_within_settle(
        &self,
        conn: &Arc<dyn EnvironmentConnectionPort>,
    ) -> bool {
        match tokio::time::timeout(CHANNEL_CLOSE_SETTLE, conn.wait_closed()).await {
            Err(_elapsed) => false,
            Ok(None) => true,
            Ok(Some(closed)) => {
                self.channel_closed(conn, closed).await;
                true
            }
        }
    }

    pub(super) async fn current_connection(&self) -> Option<Arc<dyn EnvironmentConnectionPort>> {
        self.inner.connection.lock().await.clone()
    }

    pub(super) async fn close_active_connection(&self) {
        let old = self.inner.connection.lock().await.take();
        if let Some(conn) = old {
            conn.close();
        }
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

    /// Ends the generation `conn` belongs to because its Secure channel closed.
    ///
    /// The single caller of [`sigo_environment_machine::EnvironmentMachine::channel_closed_for_generation`];
    /// a channel that is no longer current leaves the active generation untouched.
    async fn channel_closed(
        &self,
        conn: &Arc<dyn EnvironmentConnectionPort>,
        closed: ChannelClose,
    ) {
        if !self.close_connection_if_current(conn).await {
            return;
        }
        let err = self.close_error(closed);
        self.update_relay_detail_for_error(&err);
        let reason = err.connect_failure_reason();
        let now = self.inner.clock.now();
        let seed = self.next_jitter_seed();
        let changed = {
            let mut machine = self.inner.machine.lock().await;
            let generation = machine.generation();
            let actions = machine.channel_closed_for_generation(generation, reason, now, seed);
            let changed = !actions.is_empty();
            self.publish_snapshot(&machine);
            changed
        };
        if changed {
            self.inner.wakeup.notify_one();
        }
    }

    fn close_error(&self, closed: ChannelClose) -> EnvironmentClientError {
        match closed {
            ChannelClose::DeviceRevoked => EnvironmentClientError::DeviceRevoked,
            ChannelClose::Lost(reason)
                if matches!(self.inner.target, TransportTarget::Relay(_)) =>
            {
                EnvironmentClientError::ComputerOffline(reason)
            }
            ChannelClose::Lost(reason) => EnvironmentClientError::Transport(reason),
        }
    }

    /// Keeps the channel of a remote computer that refused this version, and connects again once
    /// it closes: an update restarts the Host daemon. Until then there is nothing to retry.
    fn watch_refused_channel(&self, conn: Arc<dyn EnvironmentConnectionPort>) {
        let client = self.clone();
        let shutdown = self.inner.shutdown.clone();
        let superseded = self
            .inner
            .attempt
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .refused
            .clone();
        drop(self.inner.tracker.spawn(async move {
            let closed = tokio::select! {
                () = shutdown.cancelled() => None,
                () = superseded.cancelled() => None,
                reason = conn.wait_closed() => reason,
            };
            conn.close();
            let Some(closed) = closed else {
                return;
            };
            let err = client.close_error(closed);
            let now = client.inner.clock.now();
            let seed = client.next_jitter_seed();
            {
                let mut machine = client.inner.machine.lock().await;
                let refused = ConnectionState::Failed {
                    reason: DisconnectReason::ProtocolMismatch,
                };
                if superseded.is_cancelled() || *machine.state() != refused {
                    return;
                }
                client.update_relay_detail_for_error(&err);
                let reason = err.connect_failure_reason();
                let _ = machine.transition(ConnectionEvent::ChannelClosed { reason }, now, seed);
                client.publish_snapshot(&machine);
            }
            client.inner.wakeup.notify_one();
        }));
    }

    fn update_relay_detail_for_error(&self, err: &EnvironmentClientError) {
        let mut detail = self
            .inner
            .relay_detail
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        detail.version_mismatch = None;
        match err {
            EnvironmentClientError::ApprovalPending {
                verification_code,
                expires_at_ms,
            } => {
                detail.access = RelayAccessInfo::ApprovalPending {
                    verification_code: verification_code.clone(),
                    expires_at_ms: *expires_at_ms,
                };
            }
            EnvironmentClientError::DeviceRevoked => {
                detail.access = RelayAccessInfo::Revoked;
            }
            EnvironmentClientError::VersionMismatch {
                update_desktop,
                daemon_version,
            } => {
                // The computer answered, so it is neither offline nor waiting for approval.
                detail.access = RelayAccessInfo::Clear;
                detail.version_mismatch = Some(VersionMismatchInfo {
                    update_desktop: *update_desktop,
                    daemon_version: daemon_version.clone(),
                });
            }
            EnvironmentClientError::ComputerOffline(_) | EnvironmentClientError::Transport(_) => {
                detail.access = if matches!(self.inner.target, TransportTarget::Relay(_)) {
                    RelayAccessInfo::Offline
                } else {
                    RelayAccessInfo::Clear
                };
            }
            _ => {}
        }
    }

    fn clear_relay_detail(&self) {
        let mut detail = self
            .inner
            .relay_detail
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *detail = RelayStateDetail::default();
    }

    pub(super) fn cancel_active_attempt(&self) {
        let mut attempt = self
            .inner
            .attempt
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        attempt.epoch = attempt.epoch.wrapping_add(1);
        attempt.cancel.cancel();
        attempt.cancel = CancellationToken::new();
    }

    fn begin_attempt(&self) -> (u64, CancellationToken) {
        let mut attempt = self
            .inner
            .attempt
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        attempt.epoch = attempt.epoch.wrapping_add(1);
        attempt.cancel.cancel();
        attempt.cancel = CancellationToken::new();
        attempt.refused.cancel();
        attempt.refused = CancellationToken::new();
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
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        attempt.epoch == epoch && !attempt.cancel.is_cancelled()
    }

    fn stale_attempt_error(&self) -> EnvironmentClientError {
        if self.inner.shutdown.is_cancelled() {
            EnvironmentClientError::Closed
        } else {
            EnvironmentClientError::Transport(String::from("connection attempt superseded"))
        }
    }

    pub(super) async fn attempt_connect_once(&self) -> Result<(), EnvironmentClientError> {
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
                let reason = err.connect_failure_reason();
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
                // The daemon supervisor follows the local daemon through its own update.
                let watch = matches!(err, EnvironmentClientError::VersionMismatch { .. })
                    && matches!(self.inner.target, TransportTarget::Relay(_));
                if !watch {
                    conn.close();
                }
                self.update_relay_detail_for_error(&err);
                let reason = err.connect_failure_reason();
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
                drop(machine);
                if watch {
                    self.watch_refused_channel(conn);
                }
                Err(err)
            }
        }
    }

    fn spawn_connection_close_watcher(&self, conn: Arc<dyn EnvironmentConnectionPort>) {
        let client = self.clone();
        let shutdown = self.inner.shutdown.clone();
        drop(self.inner.tracker.spawn(async move {
            let closed = tokio::select! {
                () = shutdown.cancelled() => return,
                closed = conn.wait_closed() => closed,
            };
            // `None` means this client closed the channel itself and already moved on.
            if let Some(closed) = closed {
                client.channel_closed(&conn, closed).await;
            }
        }));
    }
}
