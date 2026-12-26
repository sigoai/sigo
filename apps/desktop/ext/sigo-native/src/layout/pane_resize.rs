//! Keyboard Resize mode of the workbench (decision 0183): the intents behind the pane menu, the
//! palette, the arrow keys and the title row, and what the workbench draws while the mode is on.

pub use crate::bindings::layout::snapshot::{PaneResizeDividerVm, PaneResizeVm};
use sigo_layout_client::{
    LayoutClientError, LayoutSceneView, PaneResizeSave, PaneResizeSession, SplitDirection,
};
use sigo_types::id::PaneId;

use super::{LayoutController, LayoutShellSnapshot};
#[cfg(target_os = "macos")]
use crate::runtime::RuntimeSpawner;

impl PaneResizeVm {
    pub(super) fn from_view(view: &LayoutSceneView) -> Self {
        let resize = view
            .pane_resize
            .as_ref()
            .filter(|resize| !resize.is_saving());
        Self {
            pane_id: resize.map(|resize| resize.pane_id.clone()).into(),
            dividers: resize
                .into_iter()
                .flat_map(PaneResizeSession::dividers)
                .map(|divider| {
                    let first_percent =
                        crate::numeric::saturating_u32((divider.first_share * 100.0).round());
                    PaneResizeDividerVm {
                        split_id: divider.split_id.to_owned().into(),
                        divider_index: u32::try_from(divider.divider_index).unwrap_or(u32::MAX),
                        first_percent,
                        second_percent: 100_u32.saturating_sub(first_percent),
                        active: divider.active,
                        first_smallest: divider.first_smallest,
                        second_smallest: divider.second_smallest,
                    }
                })
                .collect(),
            stopped_id: view.pane_resize_stop.count,
            stopped_pane_id: view.pane_resize_stop.pane_id.clone().into(),
        }
    }
}

impl LayoutController {
    /// Whether the arrow keys, Enter and Escape belong to Resize mode right now.
    #[cfg(target_os = "macos")]
    pub(crate) fn is_resizing_pane(&self) -> bool {
        self.current_client().is_some_and(|client| {
            client
                .snapshot()
                .pane_resize
                .is_some_and(|resize| !resize.is_saving())
        })
    }

    /// The pane being resized and where everything on a stage of this size is.
    #[cfg(target_os = "macos")]
    pub(crate) fn pane_resize_geometry(
        &self,
        stage: sigo_layout_client::StageSize,
    ) -> Option<(PaneId, sigo_layout_client::SolvedLayoutGeometry)> {
        let view = self.current_client()?.snapshot();
        let resize = view.pane_resize.as_ref()?;
        let tab = view.model.tab(&resize.space_id, &resize.tab_id)?;
        let geometry = sigo_layout_client::solve_layout_geometry_with_overrides(
            &tab.root,
            stage,
            None,
            &resize.preview_weights(),
        );
        Some((resize.pane_id.clone(), geometry))
    }

    pub(crate) fn begin_pane_resize(&self, pane_id: Option<&PaneId>) -> LayoutShellSnapshot {
        let Some(client) = self.current_client() else {
            return self.snapshot();
        };
        if let Some(pane_id) = pane_id {
            client.focus_pane(pane_id);
        }
        let writer_mode = self.infer_writer_mode(&client.snapshot());
        client.begin_pane_resize(pane_id, writer_mode);
        self.publish_if_changed(&client.snapshot())
    }

    pub(crate) fn step_pane_resize(&self, direction: SplitDirection) -> LayoutShellSnapshot {
        match self.current_client() {
            Some(client) => self.publish_if_changed(&client.step_pane_resize(direction)),
            None => self.snapshot(),
        }
    }

    pub(crate) fn cancel_pane_resize(&self) -> LayoutShellSnapshot {
        match self.current_client() {
            Some(client) => self.publish_if_changed(&client.cancel_pane_resize()),
            None => self.snapshot(),
        }
    }

    /// Ends the mode now, so that no later key can change what is saved, and saves on the runtime.
    #[cfg(target_os = "macos")]
    pub(crate) fn finish_pane_resize(&self, spawner: &RuntimeSpawner) {
        if let Some(save) = self.begin_pane_resize_save() {
            let controller = self.clone();
            spawner.spawn_tracked(async move {
                controller.save_pane_resize(save).await;
            });
        }
    }

    pub(super) async fn finish_pane_resize_async(&self) -> LayoutShellSnapshot {
        if let Some(save) = self.begin_pane_resize_save() {
            self.save_pane_resize(save).await;
        }
        self.snapshot()
    }

    fn begin_pane_resize_save(&self) -> Option<PaneResizeSave> {
        let client = self.current_client()?;
        let save = client.begin_pane_resize_save();
        self.publish_if_changed(&client.snapshot());
        save
    }

    async fn save_pane_resize(&self, save: PaneResizeSave) {
        let Some(client) = self.current_client() else {
            return;
        };
        match client.save_pane_resize(save).await {
            // A conflict ends the mode with its own notice (`stopped_id`).
            Ok(()) | Err(LayoutClientError::ConflictExhausted { .. }) => {}
            Err(error) => {
                tracing::debug!(%error, "Pane sizes were not saved");
                self.record_pane_edit_notice(
                    "Could not save the pane sizes. Check the connection and resize again.",
                );
            }
        }
        self.publish_if_changed(&client.snapshot());
    }
}
