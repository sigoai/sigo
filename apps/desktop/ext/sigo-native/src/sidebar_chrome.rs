//! Connect the sidebar owner to the Desktop runtime and NSH snapshot.

pub use crate::bindings::sidebar_chrome::snapshot::{
    ComputerFoldVm, MachineFoldVm, SidebarChromeSnapshot,
};
use crate::{ShellRuntime, shortcuts::resolve_data_dir};
pub use sigo_shell_client::Fold;

#[derive(Clone)]
pub struct SidebarChromeController(sigo_shell_client::SidebarChromeController);

impl SidebarChromeController {
    pub(crate) fn from_env(runtime: &ShellRuntime) -> Self {
        let (controller, owner) =
            sigo_shell_client::SidebarChromeController::new(&resolve_data_dir());
        let shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            shutdown.run_until_cancelled(owner).await;
        });
        Self(controller)
    }

    #[must_use]
    pub fn snapshot(&self) -> SidebarChromeSnapshot {
        SidebarChromeSnapshot::from(&self.chrome())
    }
}

impl std::ops::Deref for SidebarChromeController {
    type Target = sigo_shell_client::SidebarChromeController;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
