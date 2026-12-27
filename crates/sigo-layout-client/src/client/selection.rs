//! Local selection, navigation, Peek and window chrome.

use super::pending::project_pending_pane_edits;
use super::{ClientState, LayoutClient, LayoutSceneView, new_intent_id};
use crate::types::{LayoutClientError, LayoutEditResult};
use sigo_layout_machine::{
    AgentState, PeekStackFrame, SplitDirection, ThemeMode, WorkbenchSceneMachine,
};
use sigo_types::id::{PaneId, SpaceId, TabId, TerminalId};

impl LayoutClient {
    /// The first read can predate a newly created Space. Wait for the stream before selecting it.
    pub async fn select_new_space(&self, space_id: &SpaceId) {
        let mut views = self.subscribe();
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            views.wait_for(|view| view.model.space(space_id).is_some()),
        )
        .await;
        self.select_space(space_id);
    }

    /// Local scene selection / navigation mutations (synchronous, zero RPCs).
    pub fn select_space(&self, space_id: &SpaceId) -> LayoutSceneView {
        let mut state = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if state.machine.select_space(space_id) {
            state.pending.selection_changed();
        }
        self.publish_locked(&state)
    }

    pub fn select_tab(&self, space_id: &SpaceId, tab_id: &TabId) -> LayoutSceneView {
        let mut state = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if state.machine.select_tab(space_id, tab_id) {
            state.pending.selection_changed();
        }
        self.publish_locked(&state)
    }

    pub fn step_tab(&self, delta: isize) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.step_tab(delta);
        })
    }

    pub fn focus_pane(&self, pane_id: &PaneId) -> LayoutSceneView {
        let mut state = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let waiting = self.with_current_view(|view| {
            view.waiting_pane_ids.iter().any(|id| id == pane_id)
                && view.active_tab_id.as_ref().is_some_and(|tab| {
                    view.model
                        .locate_pane(pane_id)
                        .is_some_and(|(_, owner, _)| owner.id == *tab)
                })
        });
        Self::apply_pane_focus(&mut state, pane_id, waiting);
        self.publish_locked(&state)
    }

    fn apply_pane_focus(state: &mut ClientState, pane_id: &PaneId, waiting: bool) {
        if waiting {
            state.pending.focus_waiting(pane_id);
        } else if state.machine.focus_pane(pane_id) {
            state.pending.selection_changed();
        }
    }

    /// Records a pointer focus change from the visible native terminal surface.
    pub fn focus_visible_pane(&self, pane_id: &PaneId) {
        let mut guard = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !guard
            .machine
            .visible_pane_ids()
            .iter()
            .any(|id| id == pane_id)
        {
            return;
        }
        guard.pending.selection_changed();
        let changed =
            guard.machine.focused_pane_id() != Some(pane_id) && guard.machine.focus_pane(pane_id);
        if changed || !guard.pending.is_empty() {
            self.publish_locked(&guard);
        }
    }

    pub fn focus_terminal(&self, terminal_id: &TerminalId) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.focus_terminal(terminal_id);
        })
    }

    pub fn focus_pane_direction(&self, direction: SplitDirection) -> LayoutSceneView {
        self.navigate_pane_focus(|scene| scene.focus_pane_direction(direction))
    }

    pub fn step_pane_focus(&self, delta: isize) -> LayoutSceneView {
        self.navigate_pane_focus(|scene| scene.step_pane_focus(delta))
    }

    fn navigate_pane_focus(
        &self,
        navigate: impl FnOnce(&mut WorkbenchSceneMachine) -> Option<PaneId>,
    ) -> LayoutSceneView {
        let mut state = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let (projection, waiting, _) = project_pending_pane_edits(&state);
        if let Some(mut projected) = projection {
            if let Some(id) = navigate(&mut projected) {
                Self::apply_pane_focus(&mut state, &id, waiting.contains(&id));
            }
        } else if navigate(&mut state.machine).is_some() {
            state.pending.selection_changed();
        }
        self.publish_locked(&state)
    }

    pub fn toggle_zoom_focused_pane(&self) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.toggle_zoom_focused_pane();
        })
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub fn open_peek(
        &self,
        terminal_id: TerminalId,
        title: String,
        parent: Option<(TerminalId, String)>,
        status: AgentState,
        initial_cols: u16,
        initial_rows: u16,
        helpers: Vec<PeekStackFrame>,
    ) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.open_peek(
                terminal_id,
                title,
                parent,
                status,
                initial_cols,
                initial_rows,
                helpers,
            );
        })
    }

    pub fn mark_peek_frame_arrived(&self) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.mark_peek_frame_arrived();
        })
    }

    pub fn peek_take_control(&self) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.peek_take_control();
        })
    }

    pub fn peek_mark_exited(&self, exit_code: Option<i32>) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.peek_mark_exited(exit_code);
        })
    }

    pub fn peek_toggle_fit(&self) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.peek_toggle_fit();
        })
    }

    pub fn peek_toggle_menu(&self) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.peek_toggle_menu();
        })
    }

    pub fn peek_browse_helper(
        &self,
        helper_terminal_id: TerminalId,
        helper_title: String,
        helper_status: AgentState,
    ) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.peek_browse_helper(helper_terminal_id, helper_title, helper_status);
        })
    }

    pub fn peek_navigate_parent(&self) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.peek_navigate_parent();
        })
    }

    /// Pins the active Peek into the active tab as a split pane (`DP-065`).
    pub async fn pin_peek(
        &self,
        direction: SplitDirection,
    ) -> Result<Option<LayoutEditResult>, LayoutClientError> {
        let intent = {
            let mut guard = self
                .inner
                .state
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let intent = guard
                .machine
                .pin_peek_into_workbench(new_intent_id(), direction);
            let _ = self.publish_locked(&guard);
            intent
        };
        match intent {
            Some(split) => self.edit_cas(split).await.map(Some),
            None => Ok(None),
        }
    }

    pub fn close_peek(&self) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.close_peek();
        })
    }

    pub fn set_full_screen(&self, full_screen: bool) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.set_full_screen(full_screen);
        })
    }

    pub fn set_theme(&self, theme: ThemeMode) -> LayoutSceneView {
        self.mutate_scene(|m| m.set_theme(theme))
    }

    /// Hides the Reopen Closed notice; with `Some(seq)` only if it is still that notice.
    ///
    /// The programs of closes that were not undone are to end then; see [`Self::start_ending`].
    pub fn dismiss_undo_toast(&self, seq: Option<u64>) -> LayoutSceneView {
        self.edit_closed_history(|machine| machine.dismiss_undo_toast(seq));
        self.snapshot()
    }

    /// Takes the terminals that closes left to end. Call [`Self::ending_failed`] for those that
    /// did not.
    #[must_use]
    pub fn start_ending(&self) -> Vec<TerminalId> {
        self.inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .machine
            .start_ending()
    }

    /// Puts `terminals` back on the lists, because ending them did not work.
    pub fn ending_failed(&self, terminals: &[TerminalId]) -> LayoutSceneView {
        self.mutate_scene(|machine| machine.ending_failed(terminals))
    }

    pub(super) fn mutate_scene(
        &self,
        f: impl FnOnce(&mut WorkbenchSceneMachine),
    ) -> LayoutSceneView {
        let mut guard = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let before = selection(&guard.machine);
        f(&mut guard.machine);
        if before != selection(&guard.machine) {
            guard.pending.selection_changed();
        }
        self.publish_locked(&guard)
    }
}
fn selection(scene: &WorkbenchSceneMachine) -> (Option<SpaceId>, Option<TabId>, Option<PaneId>) {
    (
        scene.active_space_id().cloned(),
        scene.active_tab_id().cloned(),
        scene.focused_pane_id().cloned(),
    )
}
