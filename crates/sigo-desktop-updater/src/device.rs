//! The update that another device of the Account asks for (ADR-0108).

use sigo_environment_client::UpdateStage;
use tokio::sync::oneshot;

use crate::actor::Request;
use crate::machine::{Asked, WhileUnsynced};
use crate::{Relaunch, UpdateState, UpdaterError, UpdaterStore};

impl UpdaterStore {
    /// Checks, downloads and installs without waiting for a moment when nobody uses Sigo, because
    /// another device asked for it. The install still waits for unsynced changes. `report` gets each
    /// stage. Terminals go on in `herdr-core` while Sigo restarts.
    pub(crate) async fn update_for_device(
        &self,
        has_window: bool,
        report: impl Fn(UpdateStage) + Send + Sync,
    ) {
        let mut snapshots = self.subscribe_snapshots();
        let mut check = std::pin::pin!(self.check_for_device());
        // Without the snapshot, which must not be held while the check goes on.
        let downloads = async {
            let _ = snapshots
                .wait_for(|now| matches!(now.state, UpdateState::Downloading { .. }))
                .await;
        };
        let worked = tokio::select! {
            worked = &mut check => worked,
            () = downloads => {
                report(UpdateStage::Downloading);
                check.await
            }
        };
        match self.snapshot().state {
            UpdateState::Ready { .. } => {}
            UpdateState::UpToDate { .. } if worked => return report(UpdateStage::UpToDate),
            _ => return report(UpdateStage::Failed),
        }
        report(UpdateStage::Installing);
        let install = Request::Install {
            silent: true,
            relaunch: if has_window {
                Relaunch::Behind
            } else {
                Relaunch::Hidden
            },
            unsynced: WhileUnsynced::Wait,
        };
        match self.request(install).await {
            // `NotReady` means that another install of the same update came first.
            Ok(()) | Err(UpdaterError::NotReady) => {}
            Err(_) => report(UpdateStage::Failed),
        }
    }

    /// Whether a check of its own, and the download it led to, worked.
    async fn check_for_device(&self) -> bool {
        let (done, worked) = oneshot::channel();
        let check = Request::Check(Asked::Device, Some(done));
        self.request(check).await.is_ok() && worked.await.unwrap_or(false)
    }
}
