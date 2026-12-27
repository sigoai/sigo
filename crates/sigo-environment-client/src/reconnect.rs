//! Client-side core health, slow-directory tolerance, sleep/wake coordination, and sanitized
//! connection log tracker driving `sigo_environment_machine::CoreHealthMachine`.

use std::collections::VecDeque;

use sigo_environment_machine::{
    CoreDisconnectCause, CoreHealthAction, CoreHealthConfig, CoreHealthEvent, CoreHealthKind,
    CoreHealthMachine, CoreHealthPhase,
};
use sigo_types::time::UnixMs;
use tokio::sync::watch;

use crate::core_mgmt::{
    CorePowerEvent, CoreStateSnapshot, DirectoryFreshnessKind, EnvironmentStreamEvent,
    LocalCoreStatusInfo,
};

const MAX_CONNECTION_LOG_ENTRIES: usize = 128;

/// Sanitized client-side connection log entry (never carries tokens, terminal bytes, or input).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientConnectionLogEntry {
    pub at_ms: i64,
    pub stage: String,
    pub code: String,
    pub duration_ms: Option<u32>,
    pub attempt: Option<u32>,
    pub generation: Option<u64>,
    pub outcome: String,
}

/// Acyclic view-model snapshot of local core reachability and directory freshness.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreHealthSnapshot {
    pub phase: CoreHealthKind,
    /// `"fresh"`, `"syncing"`, or `"stale"`.
    pub directory_freshness: &'static str,
    /// `"idle"`, `"suspended"`, or `"probing"`.
    pub power_state: &'static str,
    /// Whether terminal input may be delivered to the local core.
    pub input_allowed: bool,
    /// Whether the global "Can't reach local core" warning should be displayed.
    pub shows_core_lost_warning: bool,
    /// Whether the neutral "Reconnecting…" banner should be displayed.
    pub shows_reconnecting_banner: bool,
    /// Consecutive core disconnect/probe failures (unaffected by sleep).
    pub consecutive_failures: u32,
    /// Selected core socket path, if explicitly chosen.
    pub selected_socket: Option<String>,
    /// Most recent error stage/code from the daemon's `LocalCoreStatus`, if any.
    pub last_error_stage: Option<String>,
    pub last_error_code: Option<String>,
    /// When the phase is next due to advance without a new event, if it is.
    pub next_tick_at: Option<UnixMs>,
}

impl Default for CoreHealthSnapshot {
    fn default() -> Self {
        Self {
            phase: CoreHealthKind::Connected,
            directory_freshness: "fresh",
            power_state: "idle",
            input_allowed: true,
            shows_core_lost_warning: false,
            shows_reconnecting_banner: false,
            consecutive_failures: 0,
            selected_socket: None,
            last_error_stage: None,
            last_error_code: None,
            next_tick_at: None,
        }
    }
}

/// Single-owner tracker wrapping `CoreHealthMachine` and a bounded sanitized connection log.
pub(crate) struct ReconnectTracker {
    machine: CoreHealthMachine,
    last_error_stage: Option<String>,
    last_error_code: Option<String>,
    log: VecDeque<ClientConnectionLogEntry>,
    snapshot_tx: watch::Sender<CoreHealthSnapshot>,
}

impl ReconnectTracker {
    pub(crate) fn new(config: CoreHealthConfig) -> Self {
        let machine = CoreHealthMachine::new(config);
        let (snapshot_tx, _) = watch::channel(CoreHealthSnapshot::default());
        Self {
            machine,
            last_error_stage: None,
            last_error_code: None,
            log: VecDeque::with_capacity(MAX_CONNECTION_LOG_ENTRIES),
            snapshot_tx,
        }
    }

    pub(crate) fn snapshot(&self) -> CoreHealthSnapshot {
        self.snapshot_tx.borrow().clone()
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<CoreHealthSnapshot> {
        self.snapshot_tx.subscribe()
    }

    pub(crate) fn connection_log(&self) -> Vec<ClientConnectionLogEntry> {
        self.log.iter().cloned().collect()
    }

    pub(crate) fn record_log(&mut self, entry: ClientConnectionLogEntry) {
        if self.log.len() >= MAX_CONNECTION_LOG_ENTRIES {
            let _ = self.log.pop_front();
        }
        self.log.push_back(entry);
    }

    pub(crate) fn transition(
        &mut self,
        event: CoreHealthEvent,
        now: UnixMs,
        jitter_seed: u32,
        generation: u64,
    ) -> Vec<CoreHealthAction> {
        let actions = self.machine.transition(event, now, jitter_seed);
        for action in &actions {
            if let CoreHealthAction::RecordLog { stage, code } = *action {
                let attempt = match self.machine.phase() {
                    CoreHealthPhase::Reconnecting { attempt, .. }
                    | CoreHealthPhase::Warning { attempt, .. } => Some(*attempt),
                    _ => None,
                };
                self.record_log(ClientConnectionLogEntry {
                    at_ms: now.0,
                    stage: stage.to_owned(),
                    code: code.to_owned(),
                    duration_ms: None,
                    attempt,
                    generation: Some(generation),
                    outcome: "recorded".to_owned(),
                });
            }
        }
        self.publish();
        actions
    }

    pub(crate) fn ingest_power_event(
        &mut self,
        event: CorePowerEvent,
        now: UnixMs,
        generation: u64,
    ) -> Vec<CoreHealthAction> {
        let core_event = match event {
            CorePowerEvent::Suspend => CoreHealthEvent::SystemSuspended,
            CorePowerEvent::Resume => CoreHealthEvent::SystemResumed,
        };
        self.transition(core_event, now, 0, generation)
    }

    pub(crate) fn ingest_core_state(
        &mut self,
        state: &CoreStateSnapshot,
        now: UnixMs,
        generation: u64,
    ) {
        let event = match state.current.state.as_str() {
            "reachable" | "connected" => CoreHealthEvent::CoreReachable,
            "not_found" => CoreHealthEvent::CoreNotFound,
            _ if state.current.source.sockets.is_empty() => CoreHealthEvent::CoreNotFound,
            _ => CoreHealthEvent::CoreDisconnected {
                cause: CoreDisconnectCause::CoreUnreachable,
            },
        };
        let _ = self.transition(event, now, 0, generation);
    }

    pub(crate) fn ingest_stream_event(
        &mut self,
        event: &EnvironmentStreamEvent,
        now: UnixMs,
        generation: u64,
    ) {
        match event {
            EnvironmentStreamEvent::Snapshot {
                local_core,
                directory,
                ..
            } => {
                if let Some(status) = local_core {
                    self.ingest_local_core_status(status, now, generation);
                }
                if let Some(dir) = directory {
                    if local_core.is_none()
                        && let Some(status) = &dir.core_status
                    {
                        self.ingest_local_core_status(status, now, generation);
                    }
                    self.ingest_freshness(dir.freshness, now, generation);
                }
            }
            EnvironmentStreamEvent::Delta { freshness, .. } => {
                self.ingest_freshness(*freshness, now, generation);
            }
            EnvironmentStreamEvent::StatusUpdate {
                local_core,
                freshness,
                ..
            } => {
                if let Some(status) = local_core {
                    self.ingest_local_core_status(status, now, generation);
                }
                self.ingest_freshness(*freshness, now, generation);
            }
            EnvironmentStreamEvent::Heartbeat { .. }
            | EnvironmentStreamEvent::CaughtUp { .. }
            | EnvironmentStreamEvent::ExplainerReady(_) => {}
        }
    }

    fn ingest_local_core_status(
        &mut self,
        status: &LocalCoreStatusInfo,
        now: UnixMs,
        generation: u64,
    ) {
        self.last_error_stage.clone_from(&status.last_error_stage);
        self.last_error_code.clone_from(&status.last_error_code);
        if status.suspended == Some(true) {
            let _ = self.transition(CoreHealthEvent::SystemSuspended, now, 0, generation);
            return;
        }
        match status.state.as_str() {
            "connected" => {
                let _ = self.transition(CoreHealthEvent::CoreReachable, now, 0, generation);
            }
            "not_found" => {
                let _ = self.transition(CoreHealthEvent::CoreNotFound, now, 0, generation);
            }
            "reconnecting" | "unreachable"
                if status.last_error_code.as_deref() == Some("no_socket") =>
            {
                let _ = self.transition(CoreHealthEvent::CoreNotFound, now, 0, generation);
            }
            "reconnecting" | "unreachable" => {
                let cause = if status.last_error_code.as_deref() == Some("heartbeat_timeout") {
                    CoreDisconnectCause::CoreFrozen
                } else {
                    CoreDisconnectCause::CoreUnreachable
                };
                let _ = self.transition(
                    CoreHealthEvent::CoreDisconnected { cause },
                    now,
                    0,
                    generation,
                );
            }
            _ => {}
        }
        self.ingest_freshness(status.freshness, now, generation);
    }

    fn ingest_freshness(
        &mut self,
        freshness: DirectoryFreshnessKind,
        now: UnixMs,
        generation: u64,
    ) {
        match freshness {
            DirectoryFreshnessKind::Syncing | DirectoryFreshnessKind::Stale => {
                let _ = self.transition(CoreHealthEvent::DirectoryTimeout, now, 0, generation);
            }
            DirectoryFreshnessKind::Fresh => {
                let _ = self.transition(CoreHealthEvent::DirectoryRecovered, now, 0, generation);
            }
        }
    }

    fn publish(&self) {
        let phase = self.machine.phase();
        let snap = CoreHealthSnapshot {
            phase: phase.kind(),
            directory_freshness: self.machine.directory_state().label(),
            power_state: self.machine.power_phase().label(),
            input_allowed: phase.input_allowed(),
            shows_core_lost_warning: phase.shows_core_lost_warning(),
            shows_reconnecting_banner: phase.shows_reconnecting_banner(),
            consecutive_failures: self.machine.consecutive_failures(),
            selected_socket: self.machine.selected_socket().map(str::to_owned),
            last_error_stage: self.last_error_stage.clone(),
            last_error_code: self.last_error_code.clone(),
            next_tick_at: self.machine.next_tick_at(),
        };
        let _ = self.snapshot_tx.send_replace(snap);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_types::id::CoreId;

    #[test]
    fn tracker_isolates_slow_directory_timeout_from_core_disconnect() {
        let mut tracker = ReconnectTracker::new(CoreHealthConfig::default());
        tracker.ingest_stream_event(
            &EnvironmentStreamEvent::StatusUpdate {
                revision: 2,
                generation: 1,
                local_core: Some(LocalCoreStatusInfo {
                    state: String::from("connected"),
                    generation: 1,
                    freshness: DirectoryFreshnessKind::Syncing,
                    last_synced_at_ms: Some(1_000),
                    last_error_stage: None,
                    last_error_code: None,
                    attempt: None,
                    next_retry_at_ms: None,
                    suspended: Some(false),
                    last_recovered_at_ms: None,
                }),
                freshness: DirectoryFreshnessKind::Syncing,
                machines: vec![],
                has_machines: false,
            },
            UnixMs(2_000),
            1,
        );
        let snap = tracker.snapshot();
        assert_eq!(snap.phase, CoreHealthKind::Connected);
        assert_eq!(snap.directory_freshness, "syncing");
        assert!(snap.input_allowed);
        assert!(!snap.shows_core_lost_warning);

        tracker.ingest_stream_event(
            &EnvironmentStreamEvent::Delta {
                revision: 3,
                generation: 1,
                core_id: CoreId::from_static("core-1"),
                upserts: vec![],
                removes: vec![],
                core: None,
                remove_core: false,
                freshness: DirectoryFreshnessKind::Fresh,
            },
            UnixMs(6_000),
            1,
        );
        assert_eq!(tracker.snapshot().directory_freshness, "fresh");
    }

    #[test]
    fn tracker_records_sanitized_power_and_recovery_log() {
        let mut tracker = ReconnectTracker::new(CoreHealthConfig::default());
        let _ = tracker.ingest_power_event(CorePowerEvent::Suspend, UnixMs(1_000), 1);
        assert_eq!(tracker.snapshot().power_state, "suspended");
        let _ = tracker.ingest_power_event(CorePowerEvent::Resume, UnixMs(2_000), 1);
        assert_eq!(tracker.snapshot().power_state, "probing");

        let log = tracker.connection_log();
        assert!(log.iter().any(|e| e.code == "power_suspend"));
        assert!(log.iter().any(|e| e.code == "power_resume"));
    }
}
