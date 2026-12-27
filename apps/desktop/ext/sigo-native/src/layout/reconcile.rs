#[cfg(target_os = "macos")]
use super::{HiddenPaneSizing, MeasuredPane};
use super::{LayoutController, LayoutShellSnapshot, PEEK_PANE_ID};
#[cfg(target_os = "macos")]
use sigo_layout_client::{LayoutSceneView, solve_layout_geometry_with_overrides};
use sigo_types::id::PaneId;

impl LayoutController {
    /// Mounts and publishes only the latest scene. Mounting can yield while the user navigates.
    pub(super) async fn reconcile_and_publish(&self) -> LayoutShellSnapshot {
        let mut reconcile = self.inner.reconcile_lock.lock().await;
        while let Some(client) = self.current_client() {
            let view = client.snapshot();
            if let Some(states) = reconcile.reconcile(&self.inner.workbench, &view).await {
                *self
                    .inner
                    .agent_states
                    .write()
                    .unwrap_or_else(std::sync::PoisonError::into_inner) = states;
            }
            #[cfg(target_os = "macos")]
            self.size_hidden_panes(&view, true);
            #[cfg(target_os = "macos")]
            let mut uncovered = None;
            let published = client.with_current_view(|current| {
                if current != &view {
                    return None;
                }
                if current.peek.is_none()
                    && self
                        .inner
                        .workbench
                        .terminal_pane(&PaneId::from_static(PEEK_PANE_ID))
                        .is_some()
                {
                    self.inner
                        .workbench
                        .unmount_pane_if_present(&PaneId::from_static(PEEK_PANE_ID));
                    // A terminal that was not on screen takes the keyboard when it appears.
                    #[cfg(target_os = "macos")]
                    if let Some(shown) = self.inner.scene_tx.borrow().as_ref() {
                        uncovered = current
                            .focused_pane_id
                            .clone()
                            .filter(|id| shown.visible_pane_ids.contains(id));
                    }
                }
                #[cfg(target_os = "macos")]
                self.drain_pending_input(current);
                if let Some(pane_id) = &current.focused_pane_id {
                    self.inner.workbench.focus_pane_if_present(pane_id);
                }
                let _ = self.inner.workbench.sync_store_snapshot();
                let scene_changed = self.inner.scene_tx.borrow().as_ref() != Some(current);
                Some(if scene_changed {
                    self.publish_from_view(current)
                } else {
                    self.publish_if_changed(current)
                })
            });
            if let Some(snapshot) = published {
                drop(reconcile);
                // The Peek held the keyboard; the terminal below gets it back.
                #[cfg(target_os = "macos")]
                if let Some(pane_id) = uncovered {
                    crate::appkit::pane::focus_pane_by_id(Some(pane_id)).await;
                }
                return snapshot;
            }
        }
        self.snapshot()
    }

    /// Gives every pane out of sight the grid it will have on screen, so it mounts, passively, and
    /// its first take already has the right size (ADR-0095). Its surface may not exist, so the
    /// measure comes from a pane on screen: same font, same frame, another place in the layout.
    /// Until one has been measured the panes out of sight stay unmounted.
    #[cfg(target_os = "macos")]
    pub(super) fn size_hidden_panes(&self, view: &LayoutSceneView, remounted: bool) {
        let shown = self.solve_active_geometry(view);
        let solo = shown.panes.iter().filter(|pane| pane.visible).count() == 1;
        let measured: Vec<MeasuredPane> = shown
            .panes
            .iter()
            .filter(|pane| pane.visible)
            .filter_map(|pane| {
                let viewport = self
                    .inner
                    .workbench
                    .render_metrics(&pane.pane_id)
                    .viewport()?;
                let (width, height) = viewport.points();
                let frame = (pane.rect.width - width, pane.rect.height - height);
                Some(MeasuredPane {
                    solo,
                    viewport,
                    frame,
                })
            })
            .collect();
        let sizing = HiddenPaneSizing {
            core_id: view.core_id.clone(),
            version: view.version,
            visible: view.visible_pane_ids.clone(),
            stage: shown.stage,
            measured,
        };
        {
            let mut last = self
                .inner
                .hidden_pane_sizing
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if !remounted && last.as_ref() == Some(&sizing) {
                return;
            }
            *last = Some(sizing.clone());
        }
        let tabs = view.model.spaces.iter().flat_map(|space| &space.tabs);
        for tab in tabs {
            let solo = tab.panes().len() == 1;
            let Some(sample) = sizing.sample(solo) else {
                return;
            };
            let solved = solve_layout_geometry_with_overrides(&tab.root, sizing.stage, None, &[]);
            for placed in &solved.panes {
                if view.visible_pane_ids.contains(&placed.pane_id) {
                    continue;
                }
                let Some(pane) = self.inner.workbench.terminal_pane(&placed.pane_id) else {
                    continue;
                };
                let viewport = sample.viewport.with_points(
                    placed.rect.width - sample.frame.0,
                    placed.rect.height - sample.frame.1,
                );
                let grid = viewport.grid();
                if pane.viewport_grid() != Some(grid) {
                    let (cell_width, cell_height) = viewport.cell_px;
                    pane.resize(grid.cols, grid.rows, cell_width, cell_height);
                }
            }
        }
    }
}
