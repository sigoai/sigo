//! Desktop runtime and account adapters for the Live Preview owner.

use std::ops::Deref;
use tokio::sync::watch;

use crate::account::AccountSnapshot;
pub use crate::bindings::live_preview::snapshot::{LivePreviewSnapshot, LivePreviewWindowVm};
use crate::computers::ComputersManager;
use crate::runtime::RuntimeSpawner;
pub(crate) use sigo_live_preview_client::{
    PreviewLink, PreviewPort, PreviewRequest, ViewCommand, ViewEvent, ViewEvents,
};

#[derive(Clone)]
pub(crate) struct LivePreviewController(sigo_live_preview_client::LivePreviewController);

impl Deref for LivePreviewController {
    type Target = sigo_live_preview_client::LivePreviewController;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl LivePreviewController {
    pub(crate) fn new(port: impl PreviewPort, spawner: RuntimeSpawner) -> Self {
        let owner_spawner = spawner.clone();
        let shutdown = spawner.shutdown_token();
        let (controller, owner) = sigo_live_preview_client::LivePreviewController::new(
            port,
            move |future| spawner.spawn_tracked(future),
            shutdown,
        );
        owner_spawner.spawn_tracked(owner);
        Self(controller)
    }

    pub(crate) fn follow_account(
        &self,
        account: watch::Receiver<AccountSnapshot>,
        computers: ComputersManager,
    ) {
        self.0.follow_account(
            account,
            |snapshot| snapshot.account_id.as_ref().cloned(),
            move |id| computers.is_this_computer(id),
        );
    }

    #[cfg(feature = "automation")]
    pub(crate) fn snapshot(&self) -> LivePreviewSnapshot {
        self.0.snapshot().into()
    }
}
