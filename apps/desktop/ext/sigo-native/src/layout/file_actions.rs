//! Layout intents that bring a file into the workbench: `Open as pane` and `Insert file...`
//! (Decisions 0045 and 0081, SIGO-1196).

use super::{LayoutController, LayoutShellSnapshot};
use crate::files_root::resolve_files_root_target;
use crate::state::{ShellError, ShellStore};
pub(super) use sigo_layout_client::FileOnComputer;
use sigo_layout_client::{
    FileActionError, FileActionPort, FileDestination, LayoutClient, SplitDirection,
};
use sigo_types::{BoxFuture, id::PaneId};
use std::path::PathBuf;

impl FileActionPort for LayoutController {
    fn destination(&self, pane_id: &PaneId) -> Option<FileDestination> {
        let pane = self.inner.workbench.terminal_pane(pane_id)?;
        let address = pane.address();
        Some(FileDestination {
            pane_id: pane_id.clone(),
            environment_id: address.environment_id.clone(),
            core_id: address.core_id.clone(),
            terminal_id: address.terminal_id.clone(),
        })
    }

    fn choose_file(&self) -> BoxFuture<'_, Option<PathBuf>> {
        Box::pin(choose_file(self.inner.workbench.store()))
    }

    fn insert(&self, destination: &FileDestination, path: PathBuf) -> Result<(), FileActionError> {
        let workbench = &self.inner.workbench;
        let pane = workbench
            .terminal_pane(&destination.pane_id)
            .ok_or(FileActionError::NoTerminal)?;
        let address = pane.address();
        if address.environment_id != destination.environment_id
            || address.core_id != destination.core_id
            || address.terminal_id != destination.terminal_id
        {
            return Err(FileActionError::NoTerminal);
        }
        if pane.is_input_gated() || workbench.drop_files_onto_pane(&pane, &[path]).is_err() {
            return Err(FileActionError::NotInserted);
        }
        Ok(())
    }

    fn focus(&self, pane_id: PaneId) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            #[cfg(target_os = "macos")]
            crate::appkit::pane::queue_focus(crate::appkit::pane::FocusRequest::Explicit(pane_id));
            #[cfg(not(target_os = "macos"))]
            let _ = pane_id;
        })
    }
}

impl LayoutController {
    /// Opens `file` beside the focused pane, or focuses the pane that already shows it. The caller
    /// reports a failure.
    pub(super) async fn open_file_pane(
        &self,
        client: &LayoutClient,
        file: FileOnComputer,
        direction: SplitDirection,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let shown = self
            .inner
            .workbench
            .files_target()
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let root = resolve_files_root_target(&self.inner.workbench, self, None);
        client
            .open_target_file(&shown, file, direction, root)
            .await
            .map_err(|error| match error {
                FileActionError::RelativePath => ShellError::InvalidIntent(error.to_string()),
                other => ShellError::Workbench(other.to_string()),
            })?;
        Ok(self.reconcile_and_publish().await)
    }

    /// Asks for one file and hands it to the terminal of `pane_id`, or of the focused pane, as a
    /// dropped file: its path on this computer, an upload for a Remote machine.
    pub(super) async fn insert_file(
        &self,
        client: &LayoutClient,
        pane_id: Option<PaneId>,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let pane = pane_id.or_else(|| client.snapshot().focused_pane_id);
        if let Err(error) = sigo_layout_client::insert_file(self, pane).await {
            return self.report_file_not_inserted(&error.to_string()).await;
        }
        Ok(self.snapshot())
    }

    async fn report_file_not_inserted(
        &self,
        message: &str,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        self.record_pane_edit_notice(message);
        self.reconcile_and_publish().await;
        Err(ShellError::Workbench(message.to_owned()))
    }
}

/// The file picked in the system panel, `None` when the person cancels. Automation builds answer
/// with the path of `test.openPanel.setFile` and never show the panel.
#[cfg_attr(
    any(feature = "automation", not(target_os = "macos")),
    expect(
        clippy::unused_async,
        reason = "awaits the AppKit open panel in macOS release builds"
    )
)]
async fn choose_file(store: &ShellStore) -> Option<PathBuf> {
    #[cfg(feature = "automation")]
    {
        store
            .with_hooks(|hooks| hooks.open_panel_file.clone())
            .ok()?
    }
    #[cfg(all(not(feature = "automation"), target_os = "macos"))]
    {
        let _ = store;
        crate::appkit::open_panel::choose_file().await
    }
    #[cfg(all(not(feature = "automation"), not(target_os = "macos")))]
    {
        let _ = store;
        None
    }
}
