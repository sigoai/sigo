//! Layout intents that bring a file into the workbench: `Open as pane` and `Insert file...`
//! (Decisions 0045 and 0081, SIGO-1196).

use sigo_types::id::{CoreId, EnvironmentId, PaneId};
use std::path::PathBuf;

use sigo_layout_client::LayoutClient;
use sigo_layout_machine::SplitDirection;

use super::{LayoutController, LayoutShellSnapshot};
use crate::files_root::resolve_files_root_target;
use crate::state::{ShellError, ShellStore};

const NO_TERMINAL_FOR_FILE: &str =
    "Could not insert the file. Select an open terminal and try again.";
const FILE_NOT_INSERTED: &str = "Could not insert the file. Check that the file can be read and the terminal is connected, then try again.";

/// A file and the computer that has it.
pub(super) struct FileOnComputer {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub path: String,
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
        // A pane reads its file from the computer of its layout, so a file of another one would
        // open a different file or none.
        let shown = self
            .inner
            .workbench
            .files_target()
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        if shown.environment_id() != file.environment_id
            || shown.core_id() != file.core_id
            || client.core_id() != file.core_id
        {
            return Err(ShellError::Workbench(String::from(
                "the file is on another computer than the open panes",
            )));
        }
        if !file.path.starts_with('/') {
            return Err(ShellError::InvalidIntent(String::from(
                "a file pane needs an absolute path",
            )));
        }
        let scene = client.snapshot();
        let origin = resolve_files_root_target(&self.inner.workbench, self, None)
            .filter(|target| {
                !target.origin_pane_id.is_empty()
                    && scene.model.locate_pane(&target.origin_pane_id).is_some()
            })
            .map(|target| (target.space_id, target.tab_id, target.origin_pane_id))
            .or_else(|| {
                Some((
                    scene.active_space_id?,
                    scene.active_tab_id?,
                    scene.focused_pane_id?,
                ))
            })
            .ok_or_else(|| ShellError::Workbench(String::from("no focused Pane")))?;
        client
            .open_file_pane(origin, file.path, direction)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        Ok(self.reconcile_and_publish().await)
    }

    /// Asks for one file and hands it to the terminal of `pane_id`, or of the focused pane, as a
    /// dropped file: its path on this computer, an upload for a Remote machine.
    pub(super) async fn insert_file(
        &self,
        client: &LayoutClient,
        pane_id: Option<PaneId>,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let workbench = &self.inner.workbench;
        let Some(pane) = pane_id
            .or_else(|| client.snapshot().focused_pane_id)
            .and_then(|pane_id| workbench.terminal_pane(&pane_id))
        else {
            return self.report_file_not_inserted(NO_TERMINAL_FOR_FILE).await;
        };
        let (pane_id, address) = (pane.pane_id().to_owned(), pane.address().clone());
        drop(pane);
        let Some(path) = choose_file(workbench.store()).await else {
            return Ok(self.snapshot());
        };
        // The pane can close, or show another terminal, while the panel is open.
        let Some(pane) = workbench
            .terminal_pane(&pane_id)
            .filter(|pane| *pane.address() == address)
        else {
            return self.report_file_not_inserted(NO_TERMINAL_FOR_FILE).await;
        };
        if pane.is_input_gated() || workbench.drop_files_onto_pane(&pane, &[path]).is_err() {
            return self.report_file_not_inserted(FILE_NOT_INSERTED).await;
        }
        drop(pane);
        // The next key goes on with the command, wherever the keyboard was before.
        #[cfg(target_os = "macos")]
        crate::appkit::pane::focus_pane_by_id(pane_id).await;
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
