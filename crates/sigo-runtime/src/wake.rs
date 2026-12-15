//! Internal Runtime wake protocol and active-lease coordination (ADR-0072).
//!
//! Exposes the wake sources (`request`, `schedule`, `webhook`, `condition_check`) and an RAII
//! active-lease tracker so future Stage 7 slices (Model access `sign-in`, Routines `run-now`,
//! Connectors `mcp/inspect`) can hold leases preventing premature idle exit.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

/// Trigger source for waking the on-demand Runtime process.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RuntimeWakeSource {
    Request,
    Schedule,
    Webhook,
    ConditionCheck,
}

/// Internal `/sigo.runtime.internal/Wake` request payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RuntimeWakeRequest {
    pub source: RuntimeWakeSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// Internal `/sigo.runtime.internal/Wake` response payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RuntimeWakeResponse {
    pub accepted: bool,
    pub pid: u32,
    pub active_leases: usize,
    pub next_wake_at_ms: Option<i64>,
}

/// Internal `/sigo.runtime.internal/IdleCheck` response payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RuntimeIdleCheckResponse {
    pub idle: bool,
    pub active_leases: usize,
    pub next_wake_at_ms: Option<i64>,
}

/// Internal `/sigo.runtime.internal/Drain` response payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RuntimeDrainResponse {
    pub drained: bool,
}

/// Shared Runtime activity and wake-hook tracker.
#[derive(Clone, Default)]
pub struct RuntimeActivityTracker {
    active_leases: Arc<AtomicUsize>,
    next_wake_at_ms: Arc<Mutex<Option<i64>>>,
    last_wake_source: Arc<Mutex<Option<RuntimeWakeSource>>>,
}

/// RAII lease guard keeping the Runtime process from idle-exiting while a long-running task runs.
pub struct ActiveLeaseGuard {
    counter: Arc<AtomicUsize>,
}

impl Drop for ActiveLeaseGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::AcqRel);
    }
}

impl RuntimeActivityTracker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn acquire_lease(&self) -> ActiveLeaseGuard {
        self.active_leases.fetch_add(1, Ordering::AcqRel);
        ActiveLeaseGuard {
            counter: Arc::clone(&self.active_leases),
        }
    }

    pub fn active_leases(&self) -> usize {
        self.active_leases.load(Ordering::Acquire)
    }

    pub fn set_next_wake_at_ms(&self, wake_at: Option<i64>) {
        *self.next_wake_at_ms.lock().expect("next_wake lock") = wake_at;
    }

    pub fn next_wake_at_ms(&self) -> Option<i64> {
        *self.next_wake_at_ms.lock().expect("next_wake lock")
    }

    pub fn record_wake(&self, source: RuntimeWakeSource) {
        *self.last_wake_source.lock().expect("last_wake lock") = Some(source);
    }

    pub fn last_wake_source(&self) -> Option<RuntimeWakeSource> {
        *self.last_wake_source.lock().expect("last_wake lock")
    }
}
