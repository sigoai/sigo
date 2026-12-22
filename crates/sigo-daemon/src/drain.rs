//! Three-phase deterministic daemon shutdown and hot-upgrade drain (ADR-0082 section 4,
//! ADR-0085 section 3.2).
//!
//! Phase 1 stops admission (listeners and the RPC `AdmissionGate`), Phase 2 drains in-flight
//! non-terminal RPC responses and subsystem work within `SIGO_UPGRADE_DRAIN_MS`, and Phase 3
//! hard-cancels remaining tasks, releases the instance lock, and (on planned restart) starts the
//! replacement process.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use tokio::sync::Notify;
use tokio::time::Instant;

/// Environment variable bounding the Phase 2 drain window for shutdown and hot upgrades.
pub(crate) const ENV_UPGRADE_DRAIN_MS: &str = "SIGO_UPGRADE_DRAIN_MS";

/// Default bounded drain window when `SIGO_UPGRADE_DRAIN_MS` is unset (ADR-0082).
pub(crate) const DEFAULT_UPGRADE_DRAIN_MS: u64 = 2_000;

/// Upper bound for `SIGO_UPGRADE_DRAIN_MS` so a misconfigured environment cannot stall shutdown.
pub(crate) const MAX_UPGRADE_DRAIN_MS: u64 = 60_000;

/// Hard cap for Phase 3 task joining after child tokens are cancelled.
pub(crate) const HARD_CANCEL_WAIT_MS: u64 = 5_000;

/// Bounded drain and hard-cancel timing for one shutdown or planned restart.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DrainConfig {
    pub drain_timeout: Duration,
    pub hard_cancel_timeout: Duration,
}

impl Default for DrainConfig {
    fn default() -> Self {
        Self {
            drain_timeout: Duration::from_millis(DEFAULT_UPGRADE_DRAIN_MS),
            hard_cancel_timeout: Duration::from_millis(HARD_CANCEL_WAIT_MS),
        }
    }
}

impl DrainConfig {
    /// Reads and clamps `SIGO_UPGRADE_DRAIN_MS` (default 2000 ms, maximum 60000 ms).
    pub fn from_env() -> Self {
        let drain_ms = std::env::var(ENV_UPGRADE_DRAIN_MS)
            .ok()
            .and_then(|raw| raw.trim().parse::<u64>().ok())
            .unwrap_or(DEFAULT_UPGRADE_DRAIN_MS);
        Self::from_ms(drain_ms, HARD_CANCEL_WAIT_MS)
    }

    pub fn from_ms(drain_ms: u64, hard_cancel_ms: u64) -> Self {
        Self {
            drain_timeout: Duration::from_millis(drain_ms.min(MAX_UPGRADE_DRAIN_MS)),
            hard_cancel_timeout: Duration::from_millis(hard_cancel_ms.max(1)),
        }
    }
}

/// Deterministic Phase 2 deadline shared by admission draining and the hard-cancel budget.
#[derive(Debug, Clone, Copy)]
pub struct DrainDeadline {
    started_at: Instant,
    phase2_deadline: Instant,
    hard_deadline: Instant,
}

impl DrainDeadline {
    pub fn start(config: DrainConfig) -> Self {
        let started_at = Instant::now();
        Self {
            started_at,
            phase2_deadline: started_at + config.drain_timeout,
            hard_deadline: started_at + config.drain_timeout + config.hard_cancel_timeout,
        }
    }

    pub fn phase2_deadline(&self) -> Instant {
        self.phase2_deadline
    }

    pub fn hard_deadline(&self) -> Instant {
        self.hard_deadline
    }

    pub fn elapsed(&self) -> Duration {
        self.started_at.elapsed()
    }

    pub fn remaining_phase2(&self) -> Duration {
        self.phase2_deadline
            .saturating_duration_since(Instant::now())
    }
}

/// Admission gate shared by every daemon RPC transport (Unix socket, loopback, Relay).
///
/// Phase 1 closes the gate so new calls are rejected immediately with `Unavailable` while calls
/// already admitted keep running until they finish or the drain deadline expires.
#[derive(Clone, Default)]
pub(crate) struct AdmissionGate {
    inner: Arc<AdmissionGateInner>,
}

#[derive(Default)]
struct AdmissionGateInner {
    closed: AtomicBool,
    active: AtomicUsize,
    active_restart: AtomicUsize,
    idle: Notify,
}

impl AdmissionGate {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    /// Closes admission. Idempotent.
    pub(crate) fn close(&self) {
        if !self.inner.closed.swap(true, Ordering::AcqRel) {
            self.inner.idle.notify_waiters();
        }
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.inner.closed.load(Ordering::Acquire)
    }

    pub(crate) fn active(&self) -> usize {
        self.inner.active.load(Ordering::Acquire)
    }

    pub(crate) fn active_non_restart(&self) -> usize {
        self.inner
            .active
            .load(Ordering::Acquire)
            .saturating_sub(self.inner.active_restart.load(Ordering::Acquire))
    }

    /// Admits one ordinary call when the gate is open. Dropping the guard marks it complete.
    pub(crate) fn try_admit(&self) -> Option<AdmissionGuard> {
        self.try_admit_inner(false)
    }

    /// Admits the planned-restart handoff call. It is counted as active (so its response trailer
    /// can be awaited before closing client sessions) but excluded from the pre-handoff drain of
    /// ordinary in-flight RPCs, because it only completes after the replacement is spawned.
    pub(crate) fn try_admit_restart(&self) -> Option<AdmissionGuard> {
        self.try_admit_inner(true)
    }

    fn try_admit_inner(&self, restart: bool) -> Option<AdmissionGuard> {
        if self.inner.closed.load(Ordering::Acquire) {
            return None;
        }
        self.inner.active.fetch_add(1, Ordering::AcqRel);
        if restart {
            self.inner.active_restart.fetch_add(1, Ordering::AcqRel);
        }
        if self.inner.closed.load(Ordering::Acquire) {
            // Lost the race with `close()`: undo the admission and reject.
            self.release(restart);
            return None;
        }
        Some(AdmissionGuard {
            gate: self.clone(),
            restart,
        })
    }

    fn release(&self, restart: bool) {
        if restart {
            self.inner.active_restart.fetch_sub(1, Ordering::AcqRel);
        }
        self.inner.active.fetch_sub(1, Ordering::AcqRel);
        self.inner.idle.notify_waiters();
    }

    /// Resolves once no admitted calls remain.
    pub(crate) async fn wait_idle(&self) {
        self.wait_until(|gate| gate.active() == 0).await;
    }

    /// Resolves once no ordinary admitted calls remain (the planned-restart caller may still wait
    /// for its reply).
    pub(crate) async fn wait_non_restart_idle(&self) {
        self.wait_until(|gate| gate.active_non_restart() == 0).await;
    }

    async fn wait_until(&self, predicate: impl Fn(&Self) -> bool) {
        loop {
            let notified = self.inner.idle.notified();
            tokio::pin!(notified);
            // Register before re-checking the counter to avoid a lost wakeup.
            notified.as_mut().enable();
            if predicate(self) {
                return;
            }
            notified.await;
        }
    }

    /// Waits for all admitted calls to complete until `deadline`.
    ///
    /// Returns `true` when the gate drained before the deadline, `false` on deadline expiry.
    pub(crate) async fn drain_until(&self, deadline: Instant) -> bool {
        if self.active() == 0 {
            return true;
        }
        tokio::select! {
            biased;
            () = self.wait_idle() => true,
            () = tokio::time::sleep_until(deadline) => self.active() == 0,
        }
    }

    /// Phase 2 drain of in-flight non-restart RPCs (pre-handoff).
    pub(crate) async fn drain_non_restart_until(&self, deadline: Instant) -> bool {
        if self.active_non_restart() == 0 {
            return true;
        }
        tokio::select! {
            biased;
            () = self.wait_non_restart_idle() => true,
            () = tokio::time::sleep_until(deadline) => self.active_non_restart() == 0,
        }
    }
}

impl std::fmt::Debug for AdmissionGate {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AdmissionGate")
            .field("closed", &self.is_closed())
            .field("active", &self.active())
            .finish()
    }
}

/// RAII proof that one RPC call was admitted before Phase 1 closed the gate.
pub(crate) struct AdmissionGuard {
    gate: AdmissionGate,
    restart: bool,
}

impl Drop for AdmissionGuard {
    fn drop(&mut self) {
        self.gate.release(self.restart);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drain_config_clamps_to_bound() {
        assert_eq!(
            DrainConfig::from_ms(12, 34).drain_timeout,
            Duration::from_millis(12)
        );
        assert_eq!(
            DrainConfig::from_ms(MAX_UPGRADE_DRAIN_MS + 9_000, 34).drain_timeout,
            Duration::from_millis(MAX_UPGRADE_DRAIN_MS)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn sim_admission_gate_rejects_after_phase1_and_wakes_immediately_when_idle() {
        let gate = AdmissionGate::new();
        let guard = gate.try_admit().expect("open gate admits call");
        gate.close();
        assert!(
            gate.try_admit().is_none(),
            "Phase 1 rejects new calls immediately"
        );
        assert_eq!(gate.active(), 1);

        let started = Instant::now();
        let deadline = started + Duration::from_secs(30);
        let waiter = {
            let gate = gate.clone();
            tokio::spawn(async move { gate.drain_until(deadline).await })
        };
        tokio::task::yield_now().await;
        drop(guard);
        let drained = waiter.await.unwrap();
        assert!(drained);
        assert_eq!(
            started.elapsed(),
            Duration::ZERO,
            "drain must finish immediately once in-flight calls complete"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn sim_admission_gate_deterministically_times_out_at_virtual_deadline() {
        let gate = AdmissionGate::new();
        let _guard = gate.try_admit().unwrap();
        gate.close();
        let started = Instant::now();
        let deadline = started + Duration::from_millis(17);
        let drained = gate.drain_until(deadline).await;
        assert!(!drained);
        assert_eq!(started.elapsed(), Duration::from_millis(17));
    }

    #[tokio::test(start_paused = true)]
    async fn sim_three_phase_drain_bounded_deadline_cancellation_and_zero_leaked_tasks() {
        use tokio::sync::oneshot;
        use tokio_util::sync::CancellationToken;
        use tokio_util::task::TaskTracker;

        // Phase 1: a unary call admitted before close finishes at +10 ms; a streaming call stays
        // open past the drain deadline and is deterministically cancelled in Phase 3.
        let gate = AdmissionGate::new();
        let unary_guard = gate.try_admit().unwrap();
        let stream_guard = gate.try_admit().unwrap();
        let unary_done = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(10)).await;
            drop(unary_guard);
        });
        let started = Instant::now();
        let config = DrainConfig::from_ms(2_000, 500);
        let deadline = DrainDeadline::start(config);
        gate.close();
        assert!(
            gate.try_admit().is_none(),
            "Phase 1 rejects new requests immediately"
        );
        assert!(gate.try_admit_restart().is_none());
        let _ = unary_done.await;

        // A streaming call that finishes after the deadline is not waited on past the deadline.
        let drained = gate.drain_until(deadline.phase2_deadline()).await;
        assert!(!drained);
        assert_eq!(started.elapsed(), config.drain_timeout);
        assert_eq!(gate.active(), 1);

        // Immediate completion when a call finishes before the deadline: no blind sleep.
        let gate2 = AdmissionGate::new();
        let guard2 = gate2.try_admit().unwrap();
        let started2 = Instant::now();
        let deadline2 = DrainDeadline::start(config);
        gate2.close();
        let releaser = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(3)).await;
            drop(guard2);
        });
        assert!(gate2.drain_until(deadline2.phase2_deadline()).await);
        assert_eq!(started2.elapsed(), Duration::from_millis(3));
        let _ = releaser.await;

        // Phase 3: cancel remaining child token, join tracker under hard cap, zero leaked tasks.
        let cancel = CancellationToken::new();
        let tracker = TaskTracker::new();
        let (started_tx, started_rx) = oneshot::channel();
        let (stopped_tx, stopped_rx) = oneshot::channel();
        let child = cancel.child_token();
        tracker.spawn(async move {
            let _ = started_tx.send(());
            child.cancelled().await;
            let _ = stopped_tx.send(());
        });
        let _ = started_rx.await;
        drop(stream_guard);
        cancel.cancel();
        tracker.close();
        let hard_deadline = Instant::now() + config.hard_cancel_timeout;
        assert!(
            tokio::time::timeout_at(hard_deadline, tracker.wait())
                .await
                .is_ok()
        );
        assert!(stopped_rx.await.is_ok());
        assert!(tracker.is_empty(), "zero leaked tasks after Phase 3");
        assert_eq!(gate.active(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn sim_trailer_flush_precedes_stream_close_on_wire() {
        use sigo_channel::carrier::memory_carrier_pair;
        use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
        use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
        use sigo_rpc::{Trailer, encode_trailer_frame};

        let (a, b) = memory_carrier_pair(64 * 1024);
        let initiator =
            MuxSession::open_local(a, SessionRole::Initiator, SessionOptions::default());
        let responder =
            MuxSession::open_local(b, SessionRole::Responder, SessionOptions::default());
        let stream = initiator
            .open_stream(&StreamOptions::new(StreamPriority::Control))
            .unwrap();
        let accepted = responder.accept_stream().await.unwrap();
        let trailer = Trailer::ok();
        stream.send(encode_trailer_frame(&trailer)).await.unwrap();
        stream.close_and_flush().await;
        let frames = accepted.recv().await.unwrap();
        assert!(
            frames.is_some(),
            "trailer frame must be flushed before close"
        );
        assert_eq!(
            accepted.recv().await.unwrap(),
            None,
            "clean CLOSE follows the flushed trailer"
        );
    }
}
