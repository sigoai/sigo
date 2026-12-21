//! Workbench window demand ownership for event-driven window-only release (`ADR-0093`,
//! `SIGO-1146`).
//!
//! The application keeps menu/tray/service state alive without a workbench window. This module
//! owns the single `open` demand bit shared by native controllers so window-only subscriptions,
//! timers, and render work park or detach when the last window closes and resume on reopen.
//! Controllers record their currently held window-scoped work with [`WindowWorkLease`] so tests
//! and diagnostics can observe that the release completed.

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

/// Snapshot of workbench window demand and currently active window-only work labels.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WindowLifecycleSnapshot {
    /// Whether the workbench window currently demands window-only work.
    pub open: bool,
    /// Number of transitions from open to closed.
    pub releases: u64,
    /// Number of transitions from closed to open.
    pub reopens: u64,
    /// Stable labels of window-only resources currently held.
    pub active_work: Vec<String>,
}

#[derive(Debug)]
struct WindowDemandInner {
    open: AtomicBool,
    releases: AtomicU64,
    reopens: AtomicU64,
    active_work: Mutex<BTreeSet<&'static str>>,
    tx: watch::Sender<bool>,
}

/// Cloneable owner of the workbench window demand bit.
#[derive(Clone)]
pub struct WindowDemand {
    inner: Arc<WindowDemandInner>,
}

/// RAII marker for one window-only subscription/timer/render resource.
///
/// Dropping the lease removes its label from [`WindowDemand::snapshot`].
#[derive(Debug)]
pub struct WindowWorkLease {
    inner: Arc<WindowDemandInner>,
    label: &'static str,
}

impl Drop for WindowWorkLease {
    fn drop(&mut self) {
        let mut active = self
            .inner
            .active_work
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        active.remove(self.label);
    }
}

impl WindowDemand {
    /// Creates window demand state starting open (`initial_open`).
    #[must_use]
    pub fn new(initial_open: bool) -> Self {
        let (tx, _) = watch::channel(initial_open);
        Self {
            inner: Arc::new(WindowDemandInner {
                open: AtomicBool::new(initial_open),
                releases: AtomicU64::new(0),
                reopens: AtomicU64::new(0),
                active_work: Mutex::new(BTreeSet::new()),
                tx,
            }),
        }
    }

    /// Returns whether a workbench window currently demands window-only work.
    #[must_use]
    pub fn is_open(&self) -> bool {
        self.inner.open.load(Ordering::Acquire)
    }

    /// Subscribes to demand transitions (`true` = window present, `false` = last window closed).
    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<bool> {
        self.inner.tx.subscribe()
    }

    /// Applies a window open/closed transition and notifies window-scoped controllers.
    pub fn set_open(&self, open: bool) -> WindowLifecycleSnapshot {
        let previous = self.inner.open.swap(open, Ordering::AcqRel);
        if previous != open {
            if open {
                self.inner.reopens.fetch_add(1, Ordering::Relaxed);
            } else {
                self.inner.releases.fetch_add(1, Ordering::Relaxed);
            }
            self.inner.tx.send_replace(open);
        }
        self.snapshot()
    }

    /// Marks `label` as active window-only work until the returned lease is dropped.
    #[must_use]
    pub fn work(&self, label: &'static str) -> WindowWorkLease {
        let mut active = self
            .inner
            .active_work
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        active.insert(label);
        WindowWorkLease {
            inner: Arc::clone(&self.inner),
            label,
        }
    }

    /// Marks or clears `label` without an owned lease.
    pub fn set_work_active(&self, label: &'static str, active_now: bool) {
        let mut active = self
            .inner
            .active_work
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if active_now {
            active.insert(label);
        } else {
            active.remove(label);
        }
    }

    /// Returns the current lifecycle snapshot for diagnostics/tests.
    #[must_use]
    pub fn snapshot(&self) -> WindowLifecycleSnapshot {
        WindowLifecycleSnapshot {
            open: self.inner.open.load(Ordering::Acquire),
            releases: self.inner.releases.load(Ordering::Relaxed),
            reopens: self.inner.reopens.load(Ordering::Relaxed),
            active_work: self
                .inner
                .active_work
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .iter()
                .map(|label| (*label).to_owned())
                .collect(),
        }
    }
}

impl Default for WindowDemand {
    fn default() -> Self {
        Self::new(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transitions_publish_only_on_change_and_leases_track_work() {
        let demand = WindowDemand::new(true);
        assert_eq!(demand.snapshot().releases, 0);
        let mut rx = demand.subscribe();
        assert!(*rx.borrow_and_update());

        let first = demand.set_open(true);
        assert_eq!(first.releases, 0);
        assert!(*rx.borrow_and_update());

        let lease = demand.work("projection.core-streams");
        assert_eq!(
            demand.snapshot().active_work,
            vec![String::from("projection.core-streams")]
        );

        let closed = demand.set_open(false);
        assert!(!closed.open);
        assert_eq!(closed.releases, 1);
        assert_eq!(closed.reopens, 0);
        assert!(rx.has_changed().unwrap_or(false));
        assert!(!*rx.borrow_and_update());

        // A second close is idempotent and emits no transition.
        let duplicate = demand.set_open(false);
        assert_eq!(duplicate.releases, 1);
        assert!(!rx.has_changed().unwrap_or(false));

        let reopened = demand.set_open(true);
        assert!(reopened.open);
        assert_eq!(reopened.reopens, 1);
        assert!(*rx.borrow_and_update());

        drop(lease);
        assert!(demand.snapshot().active_work.is_empty());
    }
}
