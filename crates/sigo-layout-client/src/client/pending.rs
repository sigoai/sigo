//! The lifetime of an optimistic preview is bounded by the client's request future.

use super::{ClientState, LayoutClient};
use sigo_layout_machine::{WorkbenchSceneMachine, pending::PreviewKey};
use sigo_types::id::PaneId;

pub(super) struct PendingPaneEditGuard<'a>(pub(super) &'a LayoutClient, pub(super) PreviewKey);

impl Drop for PendingPaneEditGuard<'_> {
    fn drop(&mut self) {
        let mut state = self
            .0
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if state.pending.cancel(&self.1) {
            self.0.publish_locked(&state);
        }
    }
}

pub(super) fn project_pending_pane_edits(
    state: &ClientState,
) -> (Option<WorkbenchSceneMachine>, Vec<PaneId>, Vec<PaneId>) {
    state.pending.project(&state.machine).map_or_else(
        || (None, Vec::new(), Vec::new()),
        |projected| (Some(projected.scene), projected.waiting, projected.closing),
    )
}
