#![cfg(target_os = "macos")]

use super::LayoutController;
use sigo_layout_client::LayoutSceneView;
use sigo_types::id::{EnvironmentId, PaneId};

impl LayoutController {
    /// Keeps layout focus in sync when AppKit focuses a terminal through a pointer event.
    pub(crate) fn focus_native_terminal(&self, pane_id: &PaneId) {
        if let Some(client) = self.current_client() {
            client.focus_visible_pane(pane_id);
        }
    }

    pub(super) fn pending_input(&self) -> &sigo_shell_client::layout::input::LayoutInput {
        self.inner.workbench.layout_input()
    }

    pub(crate) fn selected_pane(&self) -> Option<PaneId> {
        self.current_client()
            .and_then(|client| client.with_current_view(|view| view.focused_pane_id.clone()))
    }

    pub(crate) fn pending_text_owner(&self, responder_pane_id: &PaneId) -> Option<PaneId> {
        self.pending_input().pending_text_owner(responder_pane_id)
    }

    pub(crate) fn blocks_pending_pane_input(&self, responder_pane_id: &PaneId) -> bool {
        self.pending_input().blocks(responder_pane_id)
    }

    pub(super) fn secure_pending_input(&self) -> bool {
        let secure = self.inner.workbench.interactions().secure_input_snapshot();
        secure.manual_enabled
            || secure.password_prompt_active
            || secure.os_active()
            || secure.os_reported_enabled()
    }

    pub(crate) fn commit_pending_text(
        &self,
        id: &PaneId,
        text: &str,
        responder: &sigo_terminal_client::TerminalPane,
        secure_at_admission: bool,
    ) {
        let secure = secure_at_admission
            || responder.is_input_gated()
            || self.pending_text_is_secure(responder);
        if let Some(client) = self.current_client() {
            client.with_current_view(|view| {
                let environment_id = self.pending_input_environment(view);
                let pane = self.inner.workbench.terminal_pane(id);
                self.pending_input().commit(
                    view,
                    environment_id.as_ref(),
                    id,
                    text,
                    pane.as_deref(),
                    secure,
                );
            });
        }
    }

    pub(crate) fn pending_text_is_secure(&self, pane: &sigo_terminal_client::TerminalPane) -> bool {
        pane.is_password_input() || self.secure_pending_input()
    }

    pub(super) fn pending_input_environment(
        &self,
        view: &LayoutSceneView,
    ) -> Option<EnvironmentId> {
        self.inner
            .workbench
            .connected_core()
            .filter(|handle| handle.core_id == view.core_id)
            .map(|handle| handle.environment_id)
    }

    pub(super) fn drain_pending_input(&self, view: &LayoutSceneView) {
        let environment_id = self.pending_input_environment(view);
        self.pending_input().drain(
            view,
            environment_id.as_ref(),
            self.secure_pending_input(),
            |id| self.inner.workbench.terminal_pane(id),
        );
    }
}
