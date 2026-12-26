#![cfg(target_os = "macos")]

use super::{LayoutController, PEEK_PANE_ID, current_input_binding, pending_input};
use sigo_layout_client::LayoutSceneView;
use sigo_types::id::{EnvironmentId, PaneId};

impl LayoutController {
    /// Keeps layout focus in sync when AppKit focuses a terminal through a pointer event.
    #[cfg(target_os = "macos")]
    pub(crate) fn focus_native_terminal(&self, pane_id: &PaneId) {
        if let Some(client) = self.current_client() {
            client.focus_visible_pane(pane_id);
        }
    }

    #[cfg(target_os = "macos")]
    pub(super) fn pending_input(&self) -> std::sync::MutexGuard<'_, pending_input::PendingInput> {
        self.inner
            .pending_input
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn selected_pane(&self) -> Option<PaneId> {
        self.current_client()
            .and_then(|client| client.with_current_view(|view| view.focused_pane_id.clone()))
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn pending_text_owner(&self, responder_pane_id: &PaneId) -> Option<PaneId> {
        if responder_pane_id.as_str() == PEEK_PANE_ID {
            return None;
        }
        let focused = self.selected_pane()?;
        let input = self.pending_input();
        (input.waits(&focused) || &focused != responder_pane_id && input.contains(&focused))
            .then_some(focused)
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn blocks_pending_pane_input(&self, responder_pane_id: &PaneId) -> bool {
        if responder_pane_id.as_str() == PEEK_PANE_ID {
            return false;
        }
        let Some(client) = self.current_client() else {
            return false;
        };
        client.with_current_view(|view| {
            let input = self.pending_input();
            view.closing_pane_ids
                .iter()
                .any(|id| id == responder_pane_id)
                || view
                    .waiting_pane_ids
                    .iter()
                    .any(|id| id == responder_pane_id)
                || view
                    .focused_pane_id
                    .as_ref()
                    .is_some_and(|id| view.waiting_pane_ids.contains(id))
                || input.waits(responder_pane_id)
                || view.focused_pane_id.as_ref().is_some_and(|focused| {
                    input.waits(focused)
                        || focused != responder_pane_id
                            && (input.has_waiters() || input.contains(focused))
                })
        })
    }

    #[cfg(target_os = "macos")]
    pub(super) fn secure_pending_input(&self) -> bool {
        let secure = self.inner.workbench.interactions().secure_input_snapshot();
        secure.manual_enabled
            || secure.password_prompt_active
            || secure.os_active()
            || secure.os_reported_enabled()
    }

    #[cfg(target_os = "macos")]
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
                let mut input = self.pending_input();
                let environment_id = self.pending_input_environment(view);
                if input
                    .reconcile_binding(id, current_input_binding(view, id, environment_id.as_ref()))
                {
                    let pane = self.inner.workbench.terminal_pane(id);
                    input.commit(id, text, pane.as_deref(), secure);
                }
            });
        }
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn pending_text_is_secure(&self, pane: &sigo_terminal_client::TerminalPane) -> bool {
        pane.is_password_input() || self.secure_pending_input()
    }

    #[cfg(target_os = "macos")]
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

    #[cfg(target_os = "macos")]
    pub(super) fn drain_pending_input(&self, view: &LayoutSceneView) {
        let mut input = self.pending_input();
        let secure = input.has_waiters() && self.secure_pending_input();
        let environment_id = self.pending_input_environment(view);
        for id in input.ids() {
            if input.reconcile_binding(
                &id,
                current_input_binding(view, &id, environment_id.as_ref()),
            ) && let Some(pane) = self.inner.workbench.terminal_pane(&id)
            {
                input.drain(&id, &pane, secure);
            }
        }
    }
}
