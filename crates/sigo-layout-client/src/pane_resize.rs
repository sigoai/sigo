//! Keyboard Resize mode, independent of the keys or native view that drive it.

use crate::{
    LayoutClient, LayoutSceneView, SolvedLayoutGeometry, StageSize,
    solve_layout_geometry_with_overrides,
};
use sigo_types::id::PaneId;

impl LayoutSceneView {
    #[must_use]
    pub fn is_resizing_pane(&self) -> bool {
        self.pane_resize
            .as_ref()
            .is_some_and(|resize| !resize.is_saving())
    }

    #[must_use]
    pub fn pane_resize_geometry(&self, stage: StageSize) -> Option<(PaneId, SolvedLayoutGeometry)> {
        let resize = self.pane_resize.as_ref()?;
        let tab = self.model.tab(&resize.space_id, &resize.tab_id)?;
        let geometry =
            solve_layout_geometry_with_overrides(&tab.root, stage, None, &resize.preview_weights());
        Some((resize.pane_id.clone(), geometry))
    }
}

impl LayoutClient {
    /// Focus first, then check control of that pane before changing any terminal grid.
    pub fn start_keyboard_resize(
        &self,
        pane_id: Option<&PaneId>,
        writer_mode: impl FnOnce(&LayoutSceneView) -> bool,
    ) -> LayoutSceneView {
        if let Some(pane_id) = pane_id {
            self.focus_pane(pane_id);
        }
        let writer = writer_mode(&self.snapshot());
        self.begin_pane_resize(pane_id, writer);
        self.snapshot()
    }
}
