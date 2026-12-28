//! Workbench window demand ownership for event-driven window-only release (`ADR-0093`,
//! `SIGO-1146`).
//!
//! The application keeps menu/tray/service state alive without a workbench window. This module
//! owns the single `open` demand bit shared by native controllers so window-only subscriptions,
//! timers, and render work park or detach when the last window closes and resume on reopen.
//! Controllers record their currently held window-scoped work with [`WindowWorkLease`] so tests
//! and diagnostics can observe that the release completed.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowLifecycleState {
    pub open: bool,
    pub releases: u64,
    pub reopens: u64,
    pub active_work: Vec<String>,
}

#[derive(Debug)]
struct WindowDemandInner {
    open: AtomicBool,
    releases: AtomicU64,
    reopens: AtomicU64,
    active_work: Mutex<BTreeMap<&'static str, usize>>,
    tx: watch::Sender<bool>,
}

/// Cloneable owner of the workbench window demand bit.
#[derive(Clone)]
pub struct WindowDemand {
    inner: Arc<WindowDemandInner>,
}

/// Whether the workbench window is in front of the user: the app is active, the window has the
/// keyboard and is not covered. Starts as `false` until the platform reports.
#[derive(Debug, Clone)]
pub struct WindowForeground {
    tx: watch::Sender<bool>,
    /// A test drives the value, so the real focus of the Mac running it is ignored.
    #[cfg(feature = "test-support")]
    scripted: Arc<AtomicBool>,
}

impl Default for WindowForeground {
    fn default() -> Self {
        Self::new()
    }
}

impl WindowForeground {
    /// Creates the state with no platform observer.
    #[must_use]
    pub fn new() -> Self {
        Self {
            tx: watch::Sender::new(false),
            #[cfg(feature = "test-support")]
            scripted: Arc::new(AtomicBool::new(false)),
        }
    }

    /// Subscribes to changes.
    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<bool> {
        self.tx.subscribe()
    }

    /// Applies what the platform reports.
    pub fn set(&self, foreground: bool) {
        self.tx.send_if_modified(|current| {
            #[cfg(feature = "test-support")]
            if self.scripted.load(Ordering::Acquire) {
                return false;
            }
            std::mem::replace(current, foreground) != foreground
        });
    }

    /// Replaces the platform state from now on.
    #[cfg(feature = "test-support")]
    pub fn script(&self, foreground: bool) {
        self.tx.send_if_modified(|current| {
            self.scripted.store(true, Ordering::Release);
            std::mem::replace(current, foreground) != foreground
        });
    }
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
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(count) = active.get_mut(self.label) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                active.remove(self.label);
            }
        }
    }
}

/// Reusable demand gate for background tasks that own window-only subscriptions, timers, or
/// render work (`ADR-0093`, `SIGO-1146`).
///
/// The gate parks a task while the last workbench window is closed, holds one counted work lease
/// while the window is open (released before the next `enter` or on drop), and exposes a
/// cancel-safe future for `select!` loops to observe window close.
pub struct WindowWorkGate {
    demand: WindowDemand,
    rx: watch::Receiver<bool>,
    shutdown: CancellationToken,
    label: &'static str,
    lease: Option<WindowWorkLease>,
}

impl WindowWorkGate {
    /// Creates a gate for one window-scoped task label.
    #[must_use]
    pub fn new(demand: &WindowDemand, shutdown: &CancellationToken, label: &'static str) -> Self {
        Self {
            demand: demand.clone(),
            rx: demand.subscribe(),
            shutdown: shutdown.clone(),
            label,
            lease: None,
        }
    }

    /// Waits until the window is open and acquires this task's work lease.
    ///
    /// Returns `false` when shutdown fires or the demand watch closes.
    pub async fn enter(&mut self) -> bool {
        self.lease = None;
        loop {
            if *self.rx.borrow_and_update() {
                self.lease = Some(self.demand.work(self.label));
                return true;
            }
            tokio::select! {
                () = self.shutdown.cancelled() => return false,
                changed = self.rx.changed() => {
                    if changed.is_err() {
                        return false;
                    }
                }
            }
        }
    }

    /// Hands each value of `values` to `take` while the window is open, and the current one whenever
    /// it opens again. Returns on shutdown, or when either side is gone.
    pub async fn follow<T: Clone>(
        mut self,
        mut values: watch::Receiver<T>,
        mut take: impl FnMut(T),
    ) {
        let shutdown = self.shutdown.clone();
        while self.enter().await {
            loop {
                let value = values.borrow_and_update().clone();
                take(value);
                tokio::select! {
                    () = shutdown.cancelled() => return,
                    closed = self.closed() => {
                        if !closed {
                            return;
                        }
                        break;
                    }
                    changed = values.changed() => {
                        if changed.is_err() {
                            return;
                        }
                    }
                }
            }
        }
    }

    /// Resolves when window demand becomes closed.
    ///
    /// Returns `true` when the window closed and `false` if the demand watch was dropped.
    pub async fn closed(&mut self) -> bool {
        loop {
            if !*self.rx.borrow_and_update() {
                return true;
            }
            if self.rx.changed().await.is_err() {
                return false;
            }
        }
    }

    /// Returns whether window demand is currently open.
    #[must_use]
    pub fn is_open(&self) -> bool {
        *self.rx.borrow()
    }
}

/// Watches window open/closed transitions for pause/resume owners that do not hold a work lease.
pub struct WindowDemandWatcher {
    rx: watch::Receiver<bool>,
}

impl WindowDemandWatcher {
    /// Subscribes to window demand transitions.
    #[must_use]
    pub fn new(demand: &WindowDemand) -> Self {
        Self {
            rx: demand.subscribe(),
        }
    }

    /// Waits for the next open/closed transition; returns `None` when the demand watch closes.
    pub async fn next_change(&mut self) -> Option<bool> {
        self.rx.changed().await.ok()?;
        Some(*self.rx.borrow_and_update())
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
                active_work: Mutex::new(BTreeMap::new()),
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
    pub fn set_open(&self, open: bool) -> WindowLifecycleState {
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
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *active.entry(label).or_insert(0) += 1;
        WindowWorkLease {
            inner: Arc::clone(&self.inner),
            label,
        }
    }

    /// Returns the current lifecycle snapshot for diagnostics/tests.
    #[must_use]
    pub fn snapshot(&self) -> WindowLifecycleState {
        WindowLifecycleState {
            open: self.inner.open.load(Ordering::Acquire),
            releases: self.inner.releases.load(Ordering::Relaxed),
            reopens: self.inner.reopens.load(Ordering::Relaxed),
            active_work: self
                .inner
                .active_work
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .keys()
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
    fn window_foreground_publishes_only_changes() {
        let foreground = WindowForeground::new();
        let mut rx = foreground.subscribe();
        assert!(!*rx.borrow_and_update());
        foreground.set(false);
        assert!(!rx.has_changed().unwrap());
        foreground.set(true);
        assert!(rx.has_changed().unwrap());
        assert!(*rx.borrow_and_update());
    }

    #[cfg(feature = "test-support")]
    #[test]
    fn a_scripted_window_foreground_ignores_the_platform() {
        let foreground = WindowForeground::new();
        let rx = foreground.subscribe();
        foreground.script(true);
        foreground.set(false);
        assert!(*rx.borrow());
        foreground.script(false);
        foreground.set(true);
        assert!(!*rx.borrow());
    }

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
        assert_eq!(demand.snapshot().active_work, Vec::<String>::new());
    }

    #[test]
    fn duplicate_label_leases_keep_work_active_until_last_lease_drops() {
        let demand = WindowDemand::new(true);
        let first = demand.work("layout.subscription");
        let second = demand.work("layout.subscription");
        assert_eq!(
            demand.snapshot().active_work,
            vec![String::from("layout.subscription")]
        );
        drop(first);
        assert_eq!(
            demand.snapshot().active_work,
            vec![String::from("layout.subscription")],
            "dropping an older duplicate lease must not erase the newer lease label"
        );
        let third = demand.work("layout.subscription");
        drop(second);
        assert_eq!(
            demand.snapshot().active_work,
            vec![String::from("layout.subscription")]
        );
        drop(third);
        assert_eq!(demand.snapshot().active_work, Vec::<String>::new());
    }

    #[tokio::test]
    async fn a_follower_gets_values_only_while_the_window_is_open() {
        let demand = WindowDemand::new(true);
        let shutdown = CancellationToken::new();
        let gate = WindowWorkGate::new(&demand, &shutdown, "follow.test");
        let (values, values_rx) = watch::channel(1);
        let (taken_tx, mut taken) = tokio::sync::mpsc::channel(8);
        let follower = tokio::spawn(gate.follow(values_rx, move |value| {
            taken_tx.try_send(value).expect("room for each value");
        }));
        assert_eq!(taken.recv().await, Some(1));
        values.send_replace(2);
        assert_eq!(taken.recv().await, Some(2));

        demand.set_open(false);
        while !demand.snapshot().active_work.is_empty() {
            tokio::task::yield_now().await;
        }
        values.send_replace(3);
        values.send_replace(4);
        demand.set_open(true);
        assert_eq!(taken.recv().await, Some(4), "the current value on reopen");

        shutdown.cancel();
        follower.await.expect("follower ends");
        assert_eq!(taken.recv().await, None);
    }

    #[tokio::test]
    async fn work_gate_holds_lease_only_while_window_is_open() {
        let demand = WindowDemand::new(false);
        let shutdown = CancellationToken::new();
        let mut gate = WindowWorkGate::new(&demand, &shutdown, "gate.test");
        tokio::select! {
            _ = gate.enter() => panic!("closed window must park enter"),
            () = tokio::task::yield_now() => {}
        }
        assert_eq!(demand.snapshot().active_work, Vec::<String>::new());
        demand.set_open(true);
        assert!(gate.enter().await);
        assert_eq!(
            demand.snapshot().active_work,
            vec![String::from("gate.test")]
        );
        assert!(gate.enter().await);
        assert_eq!(
            demand.snapshot().active_work,
            vec![String::from("gate.test")]
        );
        demand.set_open(false);
        assert!(gate.closed().await);
        shutdown.cancel();
        assert!(!gate.enter().await);
        assert_eq!(demand.snapshot().active_work, Vec::<String>::new());
    }
}
