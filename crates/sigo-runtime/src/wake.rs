//! Internal Runtime wake source and active-lease coordination (ADR-0072, ADR-0081).
//!
//! Exposes the wake sources (`request`, `schedule`, `webhook`, `condition_check`) and an RAII
//! active-lease tracker so long-running tasks (Model access `sign-in`, Routines `run-now`,
//! Connectors `mcp/inspect`) hold leases preventing premature idle exit.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use sigo_protocol::runtime::v1::WakeSource;
use sigo_types::sync::MutexExt;

/// Trigger source for waking the on-demand Runtime process.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RuntimeWakeSource {
    Request,
    Schedule,
    Webhook,
    ConditionCheck,
}

impl TryFrom<WakeSource> for RuntimeWakeSource {
    type Error = &'static str;

    fn try_from(value: WakeSource) -> Result<Self, Self::Error> {
        match value {
            WakeSource::Unspecified => Err("WakeSource must not be unspecified."),
            WakeSource::Request => Ok(Self::Request),
            WakeSource::Schedule => Ok(Self::Schedule),
            WakeSource::Webhook => Ok(Self::Webhook),
            WakeSource::ConditionCheck => Ok(Self::ConditionCheck),
        }
    }
}

/// Shared Runtime activity and wake-hook tracker.
#[derive(Clone, Default)]
pub(crate) struct RuntimeActivityTracker {
    active_leases: Arc<AtomicUsize>,
    next_wake_at_ms: Arc<Mutex<Option<i64>>>,
}

/// RAII lease guard keeping the Runtime process from idle-exiting while a long-running task runs.
pub(crate) struct ActiveLeaseGuard {
    counter: Arc<AtomicUsize>,
}

impl Drop for ActiveLeaseGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::AcqRel);
    }
}

impl RuntimeActivityTracker {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn acquire_lease(&self) -> ActiveLeaseGuard {
        self.active_leases.fetch_add(1, Ordering::AcqRel);
        ActiveLeaseGuard {
            counter: Arc::clone(&self.active_leases),
        }
    }

    pub(crate) fn active_leases(&self) -> usize {
        self.active_leases.load(Ordering::Acquire)
    }

    pub(crate) fn set_next_wake_at_ms(&self, wake_at: Option<i64>) {
        *self.next_wake_at_ms.lock_unpoisoned() = wake_at;
    }

    pub(crate) fn next_wake_at_ms(&self) -> Option<i64> {
        *self.next_wake_at_ms.lock_unpoisoned()
    }

    pub(crate) fn record_wake(&self, _source: RuntimeWakeSource) {}
}
