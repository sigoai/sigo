//! Project the active scene and publish ordered native edit frames.

use super::pending::project_pending_pane_edits;
use super::{ClientState, LayoutClient, LayoutSceneView, NEXT_PANE_EDIT_FRAME};
use sigo_layout_machine::SplitDirection;
use sigo_types::id::CoreId;
use std::sync::atomic::Ordering;

impl LayoutClient {
    pub(super) fn publish_locked(&self, state: &ClientState) -> LayoutSceneView {
        let writes = self.inner.edit_write_count.load(Ordering::Relaxed);
        let mut view = build_view(&self.inner.core_id, state, writes);
        let (stage_changed, was_editing) = {
            let previous = self.inner.view_tx.borrow();
            let stage_changed = view.model != previous.model
                || view.waiting_pane_ids != previous.waiting_pane_ids
                || view.closing_pane_ids != previous.closing_pane_ids
                || view.visible_pane_ids != previous.visible_pane_ids
                || view.active_tab_id != previous.active_tab_id;
            view.pane_edit_frame = if stage_changed {
                NEXT_PANE_EDIT_FRAME.fetch_add(1, Ordering::Relaxed)
            } else {
                previous.pane_edit_frame
            };
            (stage_changed, previous.has_pane_edit())
        };
        self.inner.view_tx.send_replace(view.clone());
        if stage_changed
            && (view.has_pane_edit() || was_editing)
            && let Some(present) = self.inner.pane_edit_presenter.get()
        {
            present(&view);
        }
        view
    }
}
impl LayoutSceneView {
    fn has_pane_edit(&self) -> bool {
        !self.waiting_pane_ids.is_empty() || !self.closing_pane_ids.is_empty()
    }
}

pub(super) fn build_view(
    core_id: &CoreId,
    state: &ClientState,
    edit_write_count: u64,
) -> LayoutSceneView {
    let (machine, waiting_pane_ids, closing_pane_ids) = project_pending_pane_edits(state);
    let machine = machine.as_ref().unwrap_or(&state.machine);
    LayoutSceneView {
        core_id: core_id.to_owned(),
        version: machine.document().version,
        model: machine.model().clone(),
        places: state.places.clone(),
        home: state.home.clone(),
        pending_repositories: state.pending_repositories.clone(),
        repositories: state.repositories.clone(),
        active_space_id: machine.active_space_id().cloned(),
        active_tab_id: machine.active_tab_id().cloned(),
        focused_pane_id: machine.focused_pane_id().cloned(),
        zoomed_pane_id: machine.zoomed_pane_id().cloned(),
        waiting_pane_ids,
        closing_pane_ids,
        pane_edit_frame: 0,
        visible_pane_ids: machine.visible_pane_ids(),
        peek: machine.peek().cloned(),
        divider_drag: machine.divider_drag().cloned(),
        pane_resize: machine.pane_resize().cloned(),
        pane_resize_stop: machine.pane_resize_stop().clone(),
        focus_directions: [
            SplitDirection::Left,
            SplitDirection::Right,
            SplitDirection::Up,
            SplitDirection::Down,
        ]
        .into_iter()
        .filter(|direction| machine.pane_toward(*direction).is_some())
        .collect(),
        undo_toast: machine.undo_toast().cloned(),
        closed_history_len: machine.closed_history().len(),
        closing_terminal_ids: machine.closing_terminals(),
        chrome: machine.chrome_metrics(),
        theme: machine.theme(),
        window_title: machine.window_title().to_owned(),
        edit_write_count,
    }
}
