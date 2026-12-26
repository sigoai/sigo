//! Minimal runtime measurement hooks for the Desktop idle/recovery benchmark (SIGO-1140, ADR-0093).
//!
//! These counters only observe behavior: native tray commits (including equivalent-projection
//! commits), tray projection fetches, supervisor projection/refresh ticks, and periodic liveness
//! probes. Downstream tickets drive the deltas to zero; no optimization policy lives here.

use crate::TrayProjection;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use sigo_environment_client::{EnvironmentClientMetrics, environment_client_metrics_snapshot};

/// Tray menu commit and projection fetch counters recorded at the TSX/native boundary.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayMetricsSnapshot {
    /// Calls reaching native `Tray.set`.
    pub commits: u64,
    /// Subset of commits whose displayed projection (status, items, menu, tooltip) matched the
    /// immediately preceding commit.
    pub equivalent_commits: u64,
    /// Legacy `traySnapshotJson` reads; zero after typed projection cutover.
    pub projection_fetches: u64,
}

/// Desktop supervisor loop counters for projection invalidation and liveness probes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopLoopMetricsSnapshot {
    /// Supervisor loop wakeups (currently one per 250 ms tick).
    pub periodic_supervisor_ticks: u64,
    /// `ComputerController::refresh_projection` calls.
    pub projection_refreshes: u64,
    /// `MenuBarController::sync_tray` calls.
    pub tray_projection_syncs: u64,
    /// Periodic checks of the daemon process. Desktop has none, and the idle gate holds it to that.
    pub daemon_liveness_polls: u64,
    /// Periodic connection attempts without a connected environment. The idle gate allows none.
    pub local_connect_probes: u64,
}

/// Complete runtime probe snapshot exposed through the automation seam for benchmark deltas.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeMetricsSnapshot {
    pub tray: TrayMetricsSnapshot,
    pub desktop: DesktopLoopMetricsSnapshot,
    pub environment: EnvironmentClientMetrics,
}

#[derive(Debug)]
struct RuntimeMetricsInner {
    tray_commits: AtomicU64,
    tray_equivalent_commits: AtomicU64,
    tray_projection_fetches: AtomicU64,
    periodic_supervisor_ticks: AtomicU64,
    projection_refreshes: AtomicU64,
    tray_projection_syncs: AtomicU64,
    daemon_liveness_polls: AtomicU64,
    local_connect_probes: AtomicU64,
    last_tray_projection: Mutex<Option<TrayProjection>>,
}

/// Process-wide thread-safe runtime metrics controller.
#[derive(Debug)]
pub struct RuntimeMetrics {
    inner: RuntimeMetricsInner,
}

impl Default for RuntimeMetrics {
    fn default() -> Self {
        Self::new()
    }
}

impl RuntimeMetrics {
    #[must_use]
    pub fn new() -> Self {
        Self {
            inner: RuntimeMetricsInner {
                tray_commits: AtomicU64::new(0),
                tray_equivalent_commits: AtomicU64::new(0),
                tray_projection_fetches: AtomicU64::new(0),
                periodic_supervisor_ticks: AtomicU64::new(0),
                projection_refreshes: AtomicU64::new(0),
                tray_projection_syncs: AtomicU64::new(0),
                daemon_liveness_polls: AtomicU64::new(0),
                local_connect_probes: AtomicU64::new(0),
                last_tray_projection: Mutex::new(None),
            },
        }
    }

    /// Records a native tray commit and returns whether its displayed projection was unchanged.
    pub fn record_tray_commit(&self, projection: TrayProjection) -> bool {
        let _ = self.inner.tray_commits.fetch_add(1, Ordering::Relaxed);
        let mut last = self
            .inner
            .last_tray_projection
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let equivalent = last.as_ref() == Some(&projection);
        if equivalent {
            let _ = self
                .inner
                .tray_equivalent_commits
                .fetch_add(1, Ordering::Relaxed);
        }
        *last = Some(projection);
        equivalent
    }

    pub fn record_tray_projection_fetch(&self) {
        let _ = self
            .inner
            .tray_projection_fetches
            .fetch_add(1, Ordering::Relaxed);
    }

    pub fn record_periodic_supervisor_tick(&self) {
        let _ = self
            .inner
            .periodic_supervisor_ticks
            .fetch_add(1, Ordering::Relaxed);
    }

    pub fn record_projection_refresh(&self) {
        let _ = self
            .inner
            .projection_refreshes
            .fetch_add(1, Ordering::Relaxed);
    }

    pub fn record_tray_projection_sync(&self) {
        let _ = self
            .inner
            .tray_projection_syncs
            .fetch_add(1, Ordering::Relaxed);
    }

    pub fn record_daemon_liveness_poll(&self) {
        let _ = self
            .inner
            .daemon_liveness_polls
            .fetch_add(1, Ordering::Relaxed);
    }

    pub fn record_local_connect_probe(&self) {
        let _ = self
            .inner
            .local_connect_probes
            .fetch_add(1, Ordering::Relaxed);
    }

    #[must_use]
    pub fn snapshot(&self) -> RuntimeMetricsSnapshot {
        RuntimeMetricsSnapshot {
            tray: TrayMetricsSnapshot {
                commits: self.inner.tray_commits.load(Ordering::Relaxed),
                equivalent_commits: self.inner.tray_equivalent_commits.load(Ordering::Relaxed),
                projection_fetches: self.inner.tray_projection_fetches.load(Ordering::Relaxed),
            },
            desktop: DesktopLoopMetricsSnapshot {
                periodic_supervisor_ticks: self
                    .inner
                    .periodic_supervisor_ticks
                    .load(Ordering::Relaxed),
                projection_refreshes: self.inner.projection_refreshes.load(Ordering::Relaxed),
                tray_projection_syncs: self.inner.tray_projection_syncs.load(Ordering::Relaxed),
                daemon_liveness_polls: self.inner.daemon_liveness_polls.load(Ordering::Relaxed),
                local_connect_probes: self.inner.local_connect_probes.load(Ordering::Relaxed),
            },
            environment: environment_client_metrics_snapshot(),
        }
    }
}

static SHARED: OnceLock<RuntimeMetrics> = OnceLock::new();

/// Process-wide runtime metrics shared between native hooks and the automation seam.
pub fn shared() -> &'static RuntimeMetrics {
    SHARED.get_or_init(RuntimeMetrics::new)
}

/// Serializes the current runtime metrics snapshot to JSON for `test.runtimeMetrics.snapshot`.
pub fn snapshot_json() -> Result<String, serde_json::Error> {
    serde_json::to_string(&shared().snapshot())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_equal_projection_commits_separately_from_changes() {
        let metrics = RuntimeMetrics::new();
        let mut projection = TrayProjection::default();
        assert!(!metrics.record_tray_commit(projection.clone()));
        assert!(metrics.record_tray_commit(projection.clone()));
        projection.dimmed = false;
        assert!(!metrics.record_tray_commit(projection));
        let snap = metrics.snapshot();
        assert_eq!(snap.tray.commits, 3);
        assert_eq!(snap.tray.equivalent_commits, 1);
    }

    #[test]
    fn records_desktop_loop_counters_and_serializes_snapshot() {
        let metrics = RuntimeMetrics::new();
        metrics.record_tray_projection_fetch();
        metrics.record_periodic_supervisor_tick();
        metrics.record_projection_refresh();
        metrics.record_tray_projection_sync();
        metrics.record_daemon_liveness_poll();
        metrics.record_local_connect_probe();
        let snap = metrics.snapshot();
        assert_eq!(snap.tray.projection_fetches, 1);
        assert_eq!(snap.desktop.periodic_supervisor_ticks, 1);
        assert_eq!(snap.desktop.projection_refreshes, 1);
        assert_eq!(snap.desktop.tray_projection_syncs, 1);
        assert_eq!(snap.desktop.daemon_liveness_polls, 1);
        assert_eq!(snap.desktop.local_connect_probes, 1);
        let json = serde_json::to_string(&snap).expect("serialize snapshot");
        assert!(
            json.contains("\"equivalentCommits\":1") || json.contains("\"equivalentCommits\":0")
        );
        assert!(json.contains("\"projectionFetches\":1"));
    }
}
