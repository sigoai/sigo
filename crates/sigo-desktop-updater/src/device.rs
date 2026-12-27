//! The update that another device of the Account asks for (ADR-0108).
use sigo_environment_client::UpdateStage;

use crate::actor::{ReplyAt, Request};
use crate::machine::Check;
use crate::{Relaunch, UpdaterError, UpdaterStateKind, UpdaterStore};

impl UpdaterStore {
    /// Checks, downloads and installs without waiting for a moment when nobody uses Sigo, because
    /// another device asked for it. `report` gets each stage. Terminals go on in `herdr-core` while
    /// Sigo restarts.
    pub(crate) async fn update_for_device(
        &self,
        has_window: bool,
        report: impl Fn(UpdateStage) + Send + Sync,
    ) {
        let checked_before = self.status.borrow().last_check;
        let mut snapshots = self.subscribe_snapshots();
        let mut check =
            std::pin::pin!(self.request(Request::Check(Check::ForDevice, ReplyAt::Finished)));
        // Without the snapshot, which must not be held while the check goes on.
        let downloads = async {
            let _ = snapshots
                .wait_for(|now| now.kind() == UpdaterStateKind::Downloading)
                .await;
        };
        let checked = tokio::select! {
            checked = &mut check => checked,
            () = downloads => {
                report(UpdateStage::Downloading);
                check.await
            }
        };
        match checked.map(|snapshot| snapshot.kind()) {
            Ok(UpdaterStateKind::ReadyToRestart) => {}
            // A silent check that failed looks the same, but the feed did not answer it.
            Ok(UpdaterStateKind::UpToDate | UpdaterStateKind::UpdateComplete)
                if self.status.borrow().last_check != checked_before =>
            {
                return report(UpdateStage::UpToDate);
            }
            _ => return report(UpdateStage::Failed),
        }
        report(UpdateStage::Installing);
        let relaunch = if has_window {
            Relaunch::Behind
        } else {
            Relaunch::Hidden
        };
        match self.request(Request::InstallForDevice(relaunch)).await {
            // `NotReady` means that another install of the same update came first.
            Ok(_) | Err(UpdaterError::NotReady) => {}
            Err(_) => report(UpdateStage::Failed),
        }
    }
}
