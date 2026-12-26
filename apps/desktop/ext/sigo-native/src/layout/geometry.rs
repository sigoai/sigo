use super::{LayoutController, LayoutShellSnapshot, NativeDividerDrag};
use crate::runtime::RuntimeSpawner;
use crate::state::ShellError;
#[cfg(target_os = "macos")]
use sigo_layout_client::DividerDragSession;
use sigo_layout_client::{
    LayoutSceneView, SolvedLayoutGeometry, SplitChildSize, SplitNode, StageSize,
    presize_grid_from_rect, solve_layout_geometry_with_overrides,
};
use sigo_terminal_client::ControlPhase;
use sigo_types::id::{SplitChildId, SplitId};

impl LayoutController {
    pub(super) fn solve_active_geometry(&self, view: &LayoutSceneView) -> SolvedLayoutGeometry {
        let active_tab = view
            .active_space_id
            .as_ref()
            .zip(view.active_tab_id.as_ref())
            .and_then(|(space, tab)| view.model.tab(space, tab));
        let Some(tab) = active_tab else {
            return SolvedLayoutGeometry::default();
        };
        solve_layout_geometry_with_overrides(
            &tab.root,
            self.current_stage_size(),
            view.zoomed_pane_id.as_ref(),
            &live_weights(view),
        )
    }

    /// Captures the active split for an AppKit-only drag preview.
    #[cfg(target_os = "macos")]
    pub(crate) fn begin_native_divider_drag(
        &self,
        split_id: &SplitId,
        divider_index: usize,
        stage_size: StageSize,
    ) -> Option<NativeDividerDrag> {
        let view = self.current_client()?.snapshot();
        let space_id = view.active_space_id.as_ref()?;
        let tab_id = view.active_tab_id.as_ref()?;
        let tab = view.model.tab(space_id, tab_id)?;
        let preview = DividerDragSession::for_split(
            space_id,
            tab_id,
            &tab.root,
            split_id,
            divider_index,
            self.infer_writer_mode(&view),
        )?;
        let geometry = solve_layout_geometry_with_overrides(
            &tab.root,
            stage_size,
            view.zoomed_pane_id.as_ref(),
            &[],
        );
        let extent = geometry.divider(split_id, divider_index)?.container_extent;
        if extent <= 0.0 {
            return None;
        }
        let _ = self.set_stage_size_internal(stage_size.width, stage_size.height);
        Some(NativeDividerDrag {
            preview,
            root: tab.root.clone(),
            extent,
            stage_size,
            version: view.version,
            core_id: view.core_id,
        })
    }

    /// Persists the final preview against the version observed at pointer down.
    #[cfg(target_os = "macos")]
    pub(crate) async fn finish_native_divider_drag(&self, drag: &NativeDividerDrag) {
        let Some(client) = self.current_client() else {
            return;
        };
        if client.core_id() != &drag.core_id {
            return;
        }
        if let Some(intent) = drag.preview.into_resize_intent()
            && let Err(error) = client.edit_at_version(drag.version, intent).await
        {
            tracing::debug!(%error, "Divider resize did not commit");
        }
        let _ = self.publish_if_changed(&client.snapshot());
    }

    /// Gets the authoritative geometry at the point where AppKit hands back the viewport.
    #[cfg(target_os = "macos")]
    pub(crate) fn settled_divider_geometry(
        &self,
        drag: &NativeDividerDrag,
    ) -> Option<SolvedLayoutGeometry> {
        let view = self.current_client()?.snapshot();
        (view.core_id == drag.core_id
            && view.active_space_id.as_ref() == Some(&drag.preview.space_id)
            && view.active_tab_id.as_ref() == Some(&drag.preview.tab_id))
        .then(|| self.solve_active_geometry(&view))
    }

    /// Called directly from native AppKit `sigo.divider` on double-click — equalizes split weights.
    pub fn handle_native_divider_double_click(&self, split_id: SplitId, spawner: &RuntimeSpawner) {
        let controller = self.clone();
        spawner.spawn_tracked(async move {
            let _ = controller.equalize_split_async(&split_id).await;
        });
    }

    pub(super) async fn finish_divider_drag_async(
        &self,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let client = self.ensure_client().await?;
        let should_resize_pty = client
            .snapshot()
            .divider_drag
            .as_ref()
            .is_some_and(|d| d.should_resize_pty() && d.dirty);
        let _ = client
            .finish_divider_drag()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let view = client.snapshot();
        if should_resize_pty {
            self.apply_solved_presize(&view, None, None);
        }
        Ok(self.reconcile_and_publish().await)
    }

    pub(super) async fn equalize_split_async(
        &self,
        split_id: &SplitId,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let client = self.ensure_client().await?;
        let snap = client.snapshot();
        let sp = snap
            .active_space_id
            .clone()
            .ok_or_else(|| ShellError::Workbench(String::from("no active Space")))?;
        let tb = snap
            .active_tab_id
            .clone()
            .ok_or_else(|| ShellError::Workbench(String::from("no active Tab")))?;
        let child_ids = snap
            .model
            .space(&sp)
            .and_then(|space| space.tabs.iter().find(|t| t.id == tb))
            .and_then(|tab| find_split_child_ids(&tab.root, split_id))
            .unwrap_or_default();
        if child_ids.is_empty() {
            return Ok(self.snapshot());
        }
        let sizes: Vec<SplitChildSize> = child_ids
            .into_iter()
            .map(|id| SplitChildSize { id, weight: 1.0 })
            .collect();
        let _ = client
            .resize_split(sp, tb, split_id.to_owned(), sizes)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let view = client.snapshot();
        if self.infer_writer_mode(&view) {
            self.apply_solved_presize(&view, None, None);
        }
        Ok(self.publish_from_view(&view))
    }

    pub(super) fn infer_writer_mode(&self, view: &LayoutSceneView) -> bool {
        let Some(fid) = view.focused_pane_id.as_ref() else {
            return true;
        };
        let Some(pane) = self.inner.workbench.terminal_pane(fid) else {
            return true;
        };
        pane.view_model().control_state != ControlPhase::Observing
    }

    pub(super) fn apply_drag_presize(
        &self,
        view: &LayoutSceneView,
        total_cols: Option<u16>,
        total_rows: Option<u16>,
    ) {
        if view.divider_drag.is_none() {
            return;
        }
        self.apply_solved_presize(view, total_cols, total_rows);
    }

    pub(super) fn apply_solved_presize(
        &self,
        view: &LayoutSceneView,
        total_cols: Option<u16>,
        total_rows: Option<u16>,
    ) {
        let solved = self.solve_active_geometry(view);
        if solved.panes.is_empty() || !solved.stage.is_valid() {
            return;
        }
        let fallback_cols = total_cols.unwrap_or(120).max(20);
        let fallback_rows = total_rows.unwrap_or(36).max(8);

        for pane_rect in &solved.panes {
            if !pane_rect.visible {
                continue;
            }
            if let Some(pane) = self.inner.workbench.terminal_pane(&pane_rect.pane_id)
                && !pane.awaits_first_mount()
            {
                let vm = pane.view_model();
                let (next_cols, next_rows) = presize_grid_from_rect(
                    pane_rect.rect,
                    solved.stage,
                    fallback_cols,
                    fallback_rows,
                );
                if next_cols != vm.cols || next_rows != vm.rows {
                    pane.resize(next_cols, next_rows, 0, 0);
                }
            }
        }
    }
}

/// Preview weights of the splits being resized by the mouse or the keyboard.
fn live_weights(view: &LayoutSceneView) -> Vec<(&SplitId, &[(SplitChildId, f64)])> {
    let mut live: Vec<_> = view
        .divider_drag
        .iter()
        .map(|drag| (&drag.split_id, drag.preview_weights.as_slice()))
        .collect();
    if let Some(resize) = &view.pane_resize {
        live.extend(resize.preview_weights());
    }
    live
}

fn find_split_child_ids(node: &SplitNode, target_split_id: &SplitId) -> Option<Vec<SplitChildId>> {
    match node {
        SplitNode::Split { id, children, .. } => {
            if id == target_split_id {
                return Some(children.iter().map(SplitNode::id).collect());
            }
            children
                .iter()
                .find_map(|c| find_split_child_ids(c, target_split_id))
        }
        SplitNode::Pane(_) | SplitNode::Unknown { .. } => None,
    }
}
