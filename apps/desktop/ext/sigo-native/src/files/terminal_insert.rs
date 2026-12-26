//! Layout and terminal effects supplied to Files.

use super::FilesController;
pub use sigo_shell_client::files::terminal_insert::TerminalInsertError;
use sigo_shell_client::files::terminal_insert::{self, TerminalInsertPort};
use sigo_terminal_client::TerminalPane;
use sigo_types::id::{CoreId, EnvironmentId, PaneId};
use std::sync::Arc;

impl TerminalInsertPort for FilesController {
    fn focused_scene(&self) -> Option<sigo_layout_client::LayoutSceneView> {
        self.layout.as_ref()?.current_scene()
    }

    fn terminal_pane(&self, id: &PaneId) -> Option<Arc<TerminalPane>> {
        self.workbench.terminal_pane(id)
    }

    fn paste(&self, pane: &TerminalPane, text: &str) -> Result<(), TerminalInsertError> {
        self.workbench
            .paste_text_into_pane(pane, text)
            .map_err(|_| TerminalInsertError::NotReady)
    }
}

impl FilesController {
    pub fn insert_path(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        path: &str,
    ) -> Result<(), TerminalInsertError> {
        terminal_insert::insert_path(self, environment_id, core_id, path)
    }

    pub fn insert_into_focused_terminal(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        text: &str,
    ) -> Result<(), TerminalInsertError> {
        terminal_insert::insert_into_focused_terminal(self, environment_id, core_id, text)
    }
}
