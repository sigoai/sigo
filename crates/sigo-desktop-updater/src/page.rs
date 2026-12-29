//! The page of a version that can no longer sync runs the updater, and an update waits for what the
//! page has not synced yet (ADR-0090).
use sigo_account_client::{BridgeOutgoing, BridgeUpdatePhase as Phase};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use crate::{UnsyncedChanges, UpdateState, UpdaterSnapshot, UpdaterStore};

impl UpdaterStore {
    /// Hands `post` the step of the updater that a page shows, now and after each change.
    pub async fn follow_for_page(
        self,
        shutdown: CancellationToken,
        mut post: impl FnMut(BridgeOutgoing),
    ) {
        let mut snapshots = self.subscribe_snapshots();
        let post_each = async {
            loop {
                post(payload(&snapshots.borrow_and_update()));
                if snapshots.changed().await.is_err() {
                    return;
                }
            }
        };
        let _ = shutdown.run_until_cancelled(post_each).await;
    }

    /// Drops the count when another account uses the app: what one has not synced holds back no
    /// update of the next.
    pub async fn forget_unsynced_of_others<S, A: PartialEq>(
        self,
        shutdown: CancellationToken,
        mut states: watch::Receiver<S>,
        account_of: impl Fn(&S) -> A,
    ) {
        let mut last = account_of(&states.borrow_and_update());
        while let Some(Ok(())) = shutdown.run_until_cancelled(states.changed()).await {
            let next = account_of(&states.borrow_and_update());
            if next != last {
                self.page_unsynced(0, false).await;
                last = next;
            }
        }
    }

    /// Takes the count of a page. Nobody waits for the answer.
    pub async fn page_unsynced(&self, changes: u32, sync_stopped: bool) {
        let unsynced = UnsyncedChanges {
            changes,
            sync_stopped,
        };
        if let Err(error) = self.report_unsynced(unsynced).await {
            tracing::warn!(%error, "could not hold updates for unsynced changes");
        }
    }

    /// Does what a page asked for. The page shows the step that failed.
    pub async fn page_requests_update(&self) {
        if let Err(error) = self.take_next_step().await {
            tracing::warn!(%error, "could not start the update that a page asked for");
        }
    }
}

/// The step of the updater that a page shows while it needs a newer version.
fn payload(snapshot: &UpdaterSnapshot) -> BridgeOutgoing {
    let (phase, version, percent) = match &snapshot.state {
        _ if snapshot.disabled => (Phase::Off, None, 0),
        // A version that is required but not in the feed has a page to get it from.
        UpdateState::UpToDate { confirmed } => {
            if *confirmed && snapshot.required_version.is_none() {
                (Phase::UpToDate, None, 0)
            } else {
                (Phase::Idle, None, 0)
            }
        }
        UpdateState::Checking => (Phase::Checking, None, 0),
        UpdateState::Available { version, .. } => (Phase::Idle, Some(version), 0),
        UpdateState::Downloading { version, percent } => {
            (Phase::Downloading, Some(version), *percent)
        }
        UpdateState::Preparing { version } => (Phase::Preparing, Some(version), 0),
        UpdateState::Ready { version } => (Phase::Ready, Some(version), 0),
        UpdateState::Restarting { version } => (Phase::Restarting, Some(version), 0),
        UpdateState::Failed { .. } => (Phase::Failed, None, 0),
    };
    BridgeOutgoing::SyncDesktopUpdate {
        phase,
        version: version.cloned().unwrap_or_default(),
        percent,
    }
}
