#[cfg(target_os = "macos")]
use super::NativeDividerDrag;
use super::{LayoutController, LayoutShellSnapshot};
use crate::runtime::RuntimeSpawner;
use crate::state::ShellError;
use sigo_layout_client::{LayoutSceneView, SolvedLayoutGeometry, presize_grid_from_rect};
use sigo_terminal_client::ControlPhase;
use sigo_types::id::SplitId;

impl LayoutController {
    pub(super) fn solve_active_geometry(&self, view: &LayoutSceneView) -> SolvedLayoutGeometry {
        view.geometry(self.current_stage_size())
    }

    /// Captures the active split for an AppKit-only drag preview.
    #[cfg(target_os = "macos")]
    pub(crate) fn begin_native_divider_drag(
        &self,
        split_id: &SplitId,
        divider_index: usize,
        stage_size: sigo_layout_client::StageSize,
    ) -> Option<NativeDividerDrag> {
        let client = self.current_client()?;
        let writer = client.with_current_view(|view| self.infer_writer_mode(view));
        let preview = client.divider_preview(split_id, divider_index, stage_size, writer)?;
        let _ = self.set_stage_size_internal(stage_size.width, stage_size.height);
        Some(preview)
    }

    /// Persists the final preview against the version observed at pointer down.
    #[cfg(target_os = "macos")]
    pub(crate) async fn finish_native_divider_drag(&self, drag: &NativeDividerDrag) {
        let Some(client) = self.current_client() else {
            return;
        };
        if let Err(error) = drag.commit(&client).await {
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
        drag.settled_geometry(&self.current_client()?, self.current_stage_size())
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
        if !client
            .equalize_split(split_id)
            .await
            .map_err(|error| ShellError::Workbench(error.to_string()))?
        {
            return Ok(self.snapshot());
        }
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
