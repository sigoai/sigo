//! The Secure channel owner: the only module that ends a connection generation (ADR-0095).
//!
//! A connection generation ends only when its Secure channel closes: the peer or Host daemon goes
//! away (the channel's own keepalive or EOF reports it through `wait_closed`), or the client
//! closes it for a planned restart, a retry, shutdown or an access verdict: the computer no longer
//! accepts this device, so automatic reconnects stop until the user asks again. A call error never
//! ends it. Feature calls run through [`EnvironmentClient::call_once`] and
//! [`EnvironmentClient::call_replayable`], which hand every error back to their caller unchanged; a
//! replayable call that broke off because its channel really closed is repeated once on the next
//! generation.

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use sigo_environment_machine::{
    ConnectionAction, ConnectionEvent, ConnectionState, DisconnectReason,
};
use sigo_types::BoxFuture;
use tokio::sync::{MutexGuard, Notify};
use tokio_util::sync::CancellationToken;

use super::channel_log::ChannelLog;
use super::{EnvironmentClient, RelayStateDetail, jitter_seed, snapshot_terminal_error};
use crate::error::{ChannelError, EnvironmentClientError};
use crate::transport::{ChannelClose, EnvironmentConnectionPort};
use crate::types::{
    EnvironmentClientOptions, RelayAccessInfo, TransportTarget, VersionMismatchInfo,
};

/// How long a replay-safe call that failed with a channel-class error waits for its own channel
/// to report the close before handing the error back with the generation untouched.
const CHANNEL_CLOSE_SETTLE: Duration = Duration::from_millis(500);

impl EnvironmentClient {
    /// Runs a write or another call that must not repeat: exactly once on the current Secure
    /// channel. An ambiguous failure goes back to the caller (ADR-0016).
    pub(crate) async fn call_once<T, Fut>(
        &self,
        op: impl FnOnce(Arc<dyn EnvironmentConnectionPort>) -> Fut,
    ) -> Result<T, EnvironmentClientError>
    where
        Fut: Future<Output = Result<T, EnvironmentClientError>>,
    {
        let conn = self.ensure_channel().await?;
        let result = op(Arc::clone(&conn)).await;
        self.heed_access_verdict(&conn, result).await
    }

    /// Runs a read or a stream open on the current Secure channel.
    ///
    /// A deadline is retried once on the same channel. A call that broke off is repeated once on
    /// the next generation, only when the channel it used has itself closed.
    pub(crate) async fn call_replayable<T, F>(&self, op: F) -> Result<T, EnvironmentClientError>
    where
        F: Fn(
            Arc<dyn EnvironmentConnectionPort>,
            EnvironmentClientOptions,
        ) -> BoxFuture<'static, Result<T, EnvironmentClientError>>,
    {
        let conn = self.ensure_channel().await?;
        let result = op(Arc::clone(&conn), self.inner.options.clone()).await;
        let err = match self.heed_access_verdict(&conn, result).await {
            Ok(value) => return Ok(value),
            Err(err) => err,
        };
        if err.is_deadline() {
            let result = op(Arc::clone(&conn), self.inner.options.clone()).await;
            return self.heed_access_verdict(&conn, result).await;
        }
        if !may_follow_channel_close(&err) || !self.channel_closed_within_settle(&conn).await {
            return Err(err);
        }
        // The channel closed under the call: a new generation is the normal recovery path.
        let fresh = self.ensure_channel().await?;
        let result = op(Arc::clone(&fresh), self.inner.options.clone()).await;
        self.heed_access_verdict(&fresh, result).await
    }

    /// Stops the channel when the computer answered that it no longer accepts this device. Every
    /// call passes here, and no other answer touches the channel.
    pub(super) async fn heed_access_verdict<T>(
        &self,
        conn: &Arc<dyn EnvironmentConnectionPort>,
        result: Result<T, EnvironmentClientError>,
    ) -> Result<T, EnvironmentClientError> {
        if let Err(EnvironmentClientError::Channel(ChannelError::DeviceRevoked)) = &result {
            self.end_generation(conn, &ChannelError::DeviceRevoked)
                .await;
        }
        result
    }

    /// Whether the computer refused this device and the user has not asked to try again.
    async fn is_access_refused(&self) -> bool {
        let stopped = matches!(
            self.inner.machine.lock().await.state(),
            ConnectionState::Failed {
                reason: DisconnectReason::PermissionDenied
            }
        );
        stopped
            && self
                .inner
                .relay_detail
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .access
                == RelayAccessInfo::Revoked
    }

    /// Returns the current Secure channel, connecting first when there is none.
    ///
    /// The first dial after a channel ended is prompt. Once a dial failed too, calls wait for the
    /// next one of the backoff, so that many features cannot dial past it.
    async fn ensure_channel(
        &self,
    ) -> Result<Arc<dyn EnvironmentConnectionPort>, EnvironmentClientError> {
        if self.inner.shutdown.is_cancelled() {
            return Err(EnvironmentClientError::Closed);
        }
        if let Some(conn) = self.current_connection().await {
            return Ok(conn);
        }
        // Only `retry_connect` leaves a refusal: a background call must not dial again and again.
        if self.is_access_refused().await {
            return Err(ChannelError::DeviceRevoked.into());
        }
        // A dial in progress ends first: its outcome decides whether this call may dial.
        let gate = self.inner.connect_gate.lock().await;
        let backing_off = matches!(
            self.inner.machine.lock().await.state(),
            ConnectionState::Reconnecting { attempt, .. } if *attempt > 1
        );
        if backing_off {
            drop(gate);
            self.wait_for_next_dial().await?;
        } else {
            self.dial(gate).await?;
        }
        self.current_connection()
            .await
            .ok_or_else(|| ChannelError::NotConnected.into())
    }

    /// Waits, at most for one call timeout, for the outcome of the dial that the backoff scheduled.
    async fn wait_for_next_dial(&self) -> Result<(), EnvironmentClientError> {
        let mut snapshots = self.subscribe();
        let failures = snapshots.borrow_and_update().consecutive_failures;
        let outcome = async {
            loop {
                {
                    let snapshot = snapshots.borrow_and_update();
                    if snapshot.connected {
                        return Ok(());
                    }
                    if let Some(err) = snapshot_terminal_error(&snapshot) {
                        return Err(err);
                    }
                    if snapshot.consecutive_failures > failures {
                        return Err(self.last_dial_error());
                    }
                }
                if snapshots.changed().await.is_err() {
                    return Err(EnvironmentClientError::Closed);
                }
            }
        };
        tokio::select! {
            biased;
            () = self.inner.shutdown.cancelled() => Err(EnvironmentClientError::Closed),
            outcome = outcome => outcome,
            () = tokio::time::sleep(self.inner.options.rpc_timeout) => Err(self.last_dial_error()),
        }
    }

    fn last_dial_error(&self) -> EnvironmentClientError {
        self.inner
            .attempt
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .last_error
            .clone()
            .unwrap_or(ChannelError::NotConnected)
            .into()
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
            && may_follow_channel_close(&err)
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

    pub(super) async fn close_active_connection(&self, reason: DisconnectReason) {
        let old = self.inner.connection.lock().await.take();
        if let Some(conn) = old {
            self.channel_log().closed(reason);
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

    async fn channel_closed(
        &self,
        conn: &Arc<dyn EnvironmentConnectionPort>,
        closed: ChannelClose,
    ) {
        self.end_generation(conn, &self.close_error(closed)).await;
    }

    /// Ends the generation `conn` belongs to: its Secure channel closed, or the computer refused
    /// this device and the client closes it.
    ///
    /// The single caller of [`sigo_environment_machine::EnvironmentMachine::channel_closed_for_generation`];
    /// a channel that is no longer current leaves the active generation untouched. It takes a
    /// [`ChannelError`], so a failed call cannot get here.
    async fn end_generation(&self, conn: &Arc<dyn EnvironmentConnectionPort>, err: &ChannelError) {
        if !self.close_connection_if_current(conn).await {
            return;
        }
        self.channel_log().lost(err);
        self.update_relay_detail_for_error(err);
        let reason = err.disconnect_reason();
        let now = self.inner.clock.now();
        let seed = jitter_seed();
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

    fn channel_log(&self) -> std::sync::MutexGuard<'_, ChannelLog> {
        self.inner
            .channel_log
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn close_error(&self, closed: ChannelClose) -> ChannelError {
        match closed {
            ChannelClose::DeviceRevoked => ChannelError::DeviceRevoked,
            ChannelClose::Lost(reason)
                if matches!(self.inner.target, TransportTarget::Relay(_)) =>
            {
                ChannelError::ComputerOffline(reason)
            }
            ChannelClose::Lost(reason) => ChannelError::Lost(reason),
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
            let seed = jitter_seed();
            {
                let mut machine = client.inner.machine.lock().await;
                let refused = ConnectionState::Failed {
                    reason: DisconnectReason::ProtocolMismatch,
                };
                if superseded.is_cancelled() || *machine.state() != refused {
                    return;
                }
                client.update_relay_detail_for_error(&err);
                let reason = err.disconnect_reason();
                let _ = machine.transition(ConnectionEvent::ChannelClosed { reason }, now, seed);
                client.publish_snapshot(&machine);
            }
            client.inner.wakeup.notify_one();
        }));
    }

    fn update_relay_detail_for_error(&self, err: &ChannelError) {
        let mut detail = self
            .inner
            .relay_detail
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        detail.version_mismatch = None;
        match err {
            ChannelError::ApprovalPending {
                verification_code,
                expires_at_ms,
            } => {
                detail.access = RelayAccessInfo::ApprovalPending {
                    verification_code: verification_code.clone(),
                    expires_at_ms: *expires_at_ms,
                };
            }
            ChannelError::DeviceRevoked => {
                detail.access = RelayAccessInfo::Revoked;
            }
            ChannelError::VersionMismatch {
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
            ChannelError::ComputerOffline(_)
            | ChannelError::Unreachable(_)
            | ChannelError::Lost(_)
            | ChannelError::Superseded => {
                detail.access = if matches!(self.inner.target, TransportTarget::Relay(_)) {
                    RelayAccessInfo::Offline
                } else {
                    RelayAccessInfo::Clear
                };
            }
            ChannelError::SocketMissing
            | ChannelError::SocketRefused
            | ChannelError::PermissionDenied(_)
            | ChannelError::ProtocolMismatch(_)
            | ChannelError::SignInRequired
            | ChannelError::LinkChanged(_)
            | ChannelError::HandshakeFailed(_)
            | ChannelError::NotConnected => {}
        }
    }

    fn dial_failed(&self, err: &ChannelError) {
        self.update_relay_detail_for_error(err);
        self.inner
            .attempt
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .last_error = Some(err.clone());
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
            ChannelError::Superseded.into()
        }
    }

    pub(super) async fn attempt_connect_once(&self) -> Result<(), EnvironmentClientError> {
        if self.inner.shutdown.is_cancelled() {
            return Err(EnvironmentClientError::Closed);
        }
        let gate = self.inner.connect_gate.lock().await;
        self.dial(gate).await
    }

    /// One connection attempt. It holds the gate until it ends.
    async fn dial(&self, _gate: MutexGuard<'_, ()>) -> Result<(), EnvironmentClientError> {
        // However this attempt ends, also when its caller drops it, the supervisor looks again.
        let _look_again = NotifyOnDrop(&self.inner.wakeup);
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
        let seed = jitter_seed();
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
                    Err(ChannelError::NotConnected.into())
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
                Err(ChannelError::Unreachable(String::from(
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
                self.dial_failed(&err);
                let reason = err.disconnect_reason();
                let now = self.inner.clock.now();
                let seed = jitter_seed();
                let mut machine = self.inner.machine.lock().await;
                if self.attempt_is_current(epoch, &cancel)
                    && machine.generation() == generation_before
                {
                    let _ =
                        machine.transition(ConnectionEvent::ConnectFailed { reason }, now, seed);
                    self.publish_snapshot(&machine);
                }
                return Err(err.into());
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
                Err(ChannelError::Unreachable(String::from(
                    "timed out during environment handshake",
                ))
                .into())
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
                        environment_id: environment_id.clone(),
                        protocol_version: hello.protocol_version,
                    },
                    now,
                    0,
                );
                self.channel_log()
                    .established(machine.generation(), &environment_id, now);
                self.publish_snapshot(&machine);
                drop(machine);
                drop(conn_slot);
                self.spawn_connection_close_watcher(conn);
                Ok(())
            }
            Err(err) => {
                let err = handshake_error(err);
                // Desktop looks at the system service, which updates the local daemon.
                let watch = matches!(err, ChannelError::VersionMismatch { .. })
                    && matches!(self.inner.target, TransportTarget::Relay(_));
                if !watch {
                    conn.close();
                }
                self.dial_failed(&err);
                let reason = err.disconnect_reason();
                let now = self.inner.clock.now();
                let seed = jitter_seed();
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
                Err(err.into())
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

struct NotifyOnDrop<'a>(&'a Notify);

impl Drop for NotifyOnDrop<'_> {
    fn drop(&mut self) {
        self.0.notify_one();
    }
}

/// Whether a failed call is worth a look at its channel. It never ends the generation by itself: a
/// draining Host daemon, for example, answers `Unavailable` just before it closes the channel.
const fn may_follow_channel_close(err: &EnvironmentClientError) -> bool {
    match err {
        EnvironmentClientError::Channel(ChannelError::Lost(_)) => true,
        EnvironmentClientError::Call(call) => call.is_unanswered(),
        EnvironmentClientError::Channel(_) | EnvironmentClientError::Closed => false,
    }
}

/// A handshake that fails for any reason leaves no usable Secure channel.
fn handshake_error(err: EnvironmentClientError) -> ChannelError {
    match err {
        EnvironmentClientError::Channel(err) => err,
        EnvironmentClientError::Call(call) => ChannelError::HandshakeFailed(call),
        EnvironmentClientError::Closed => {
            ChannelError::Lost(String::from("closed during the handshake"))
        }
    }
}
