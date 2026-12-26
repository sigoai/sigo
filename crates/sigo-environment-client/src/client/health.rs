//! Core health and power events for the current connection generation.

use std::sync::atomic::Ordering;

use sigo_environment_machine::{
    ConnectionAction, ConnectionEvent, CoreHealthEvent, DisconnectReason,
};
use tokio::sync::watch;

use super::{EnvironmentClient, jitter_seed};
use crate::core_mgmt::{CorePowerEvent, CoreStateSnapshot, EnvironmentStreamEvent};
use crate::reconnect::{ClientConnectionLogEntry, CoreHealthSnapshot};

impl EnvironmentClient {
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
}
