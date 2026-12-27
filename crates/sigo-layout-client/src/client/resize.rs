//! Preview divider and keyboard changes and persist explicit weights.

use super::{LayoutClient, LayoutSceneView};
use crate::types::{LayoutClientError, LayoutEditResult};
use sigo_layout_machine::{
    DividerDragSession, LayoutIntent, PaneResizeSave, SplitChildSize, SplitDirection,
};
use sigo_types::id::{PaneId, SpaceId, SplitId, TabId};

impl LayoutClient {
    /// Persists explicit split weights via `LayoutService/EditLayout`.
    pub async fn resize_split(
        &self,
        space_id: SpaceId,
        tab_id: TabId,
        split_id: SplitId,
        sizes: Vec<SplitChildSize>,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        self.edit_cas(LayoutIntent::ResizeSplit {
            space_id,
            tab_id,
            split_id,
            sizes,
        })
        .await
    }

    /// Begins a live divider drag without issuing any RPC (`DP-052`, `DP-073`, `DP-074`).
    pub fn begin_divider_drag(
        &self,
        split_id: &SplitId,
        divider_index: usize,
        writer_mode: bool,
    ) -> bool {
        let mut guard = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let ok = guard
            .machine
            .begin_divider_drag(split_id, divider_index, writer_mode);
        if ok {
            let _ = self.publish_locked(&guard);
        }
        ok
    }

    /// Updates live divider preview weights during drag (zero RPCs during drag).
    pub fn update_divider_drag(&self, delta_fraction: f64) -> Option<DividerDragSession> {
        let mut guard = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let drag = guard.machine.update_divider_drag(delta_fraction)?.clone();
        let _ = self.publish_locked(&guard);
        Some(drag)
    }

    /// Finishes the live divider drag and persists `ResizeSplit` **once** on release (`DP-074`).
    pub async fn finish_divider_drag(&self) -> Result<Option<LayoutEditResult>, LayoutClientError> {
        let intent = {
            let mut guard = self
                .inner
                .state
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let intent = guard.machine.finish_divider_drag();
            let _ = self.publish_locked(&guard);
            intent
        };
        match intent {
            Some(resize) => self.edit_cas(resize).await.map(Some),
            None => Ok(None),
        }
    }

    /// Starts keyboard Resize mode on `pane_id`, or on the focused pane (decision 0183).
    pub fn begin_pane_resize(&self, pane_id: Option<&PaneId>, writer_mode: bool) -> bool {
        let mut started = false;
        self.mutate_scene(|m| started = m.begin_pane_resize(pane_id, writer_mode));
        started
    }

    /// Moves the divider of `direction`'s axis one step. Issues no RPC.
    pub fn step_pane_resize(&self, direction: SplitDirection) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.step_pane_resize(direction);
        })
    }

    /// Leaves Resize mode with every divider back where it was.
    pub fn cancel_pane_resize(&self) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.cancel_pane_resize();
        })
    }

    /// Stops taking keys and returns what [`Self::save_pane_resize`] has to send, once.
    #[must_use]
    pub fn begin_pane_resize_save(&self) -> Option<PaneResizeSave> {
        let mut save = None;
        self.mutate_scene(|m| save = m.begin_pane_resize_save());
        save
    }

    /// Saves the sizes against the version the mode started from, one edit per moved divider.
    pub async fn save_pane_resize(&self, save: PaneResizeSave) -> Result<(), LayoutClientError> {
        let mut version = save.version;
        let mut result = Ok(());
        for intent in save.intents {
            match self.edit_at_version(version, intent).await {
                Ok(LayoutEditResult::Settled { document, .. }) => version = document.version,
                Ok(_) => {}
                Err(error) => {
                    result = Err(error);
                    break;
                }
            }
        }
        let conflict = matches!(result, Err(LayoutClientError::ConflictExhausted { .. }));
        self.mutate_scene(|m| m.settle_pane_resize(!conflict));
        result
    }
}
