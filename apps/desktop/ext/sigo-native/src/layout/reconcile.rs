use super::{HiddenPaneSizing, LayoutController, LayoutShellSnapshot, MeasuredPane, PEEK_PANE_ID};
use sigo_layout_client::{AgentState, LayoutSceneView, solve_layout_geometry_with_overrides};
use sigo_types::id::{PaneId, TerminalId};
use std::collections::HashSet;

impl LayoutController {
    /// Mounts and publishes only the latest scene. Mounting can yield while the user navigates.
    pub(super) async fn reconcile_and_publish(&self) -> LayoutShellSnapshot {
        let reconcile = self.inner.reconcile_lock.lock().await;
        while let Some(client) = self.current_client() {
            let view = client.snapshot();
            self.reconcile_mounted_panes(&view).await;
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

    /// Ensures every terminal pane present in the layout is mounted with its real layout `pane_id`,
    /// and hides panes in inactive tabs / non-zoomed siblings (0 GPU renders while VT keeps feeding).
    pub(super) async fn reconcile_mounted_panes(&self, view: &LayoutSceneView) {
        let visible_set: HashSet<&PaneId> = view.visible_pane_ids.iter().collect();
        let focused_id = view.focused_pane_id.as_ref();

        // Collect all terminal panes in deterministic document order (`space -> tab -> pane`).
        let mut desired: Vec<(PaneId, TerminalId)> = Vec::new();
        let mut desired_ids: HashSet<PaneId> = HashSet::new();
        for space in &view.model.spaces {
            for tab in &space.tabs {
                for pane in tab.panes() {
                    if let Some(tid) = pane.terminal_id()
                        && desired_ids.insert(pane.id.clone())
                    {
                        desired.push((pane.id.clone(), tid.to_owned()));
                    }
                }
            }
        }

        // Unmount layout panes removed from the document.
        let removed: Vec<PaneId> = {
            let mounted = self
                .inner
                .mounted_layout_panes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            mounted
                .keys()
                .filter(|id| !desired_ids.contains(*id) && !view.closing_pane_ids.contains(*id))
                .cloned()
                .collect()
        };
        for id in removed {
            self.inner.workbench.unmount_pane_if_present(&id);
            self.inner
                .mounted_layout_panes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(&id);
        }

        // Mount visible panes first (focused before non-focused) so the active tab renders
        // immediately, then mount hidden background tabs.
        desired.sort_by_key(|(pane_id, _)| {
            let is_focused = focused_id == Some(pane_id);
            let is_visible = visible_set.contains(pane_id);
            match (is_focused, is_visible) {
                (true, true) => 0u8,
                (false, true) => 1u8,
                (true, false) => 2u8,
                (false, false) => 3u8,
            }
        });

        let Some(handle) = self
            .inner
            .workbench
            .connected_core()
            .filter(|handle| handle.core_id == view.core_id)
        else {
            return;
        };
        let environment_id = handle.environment_id.clone();

        // Mount newly added layout panes and synchronize visibility/focus on existing ones.
        for (pane_id, terminal_id) in &desired {
            let visible = visible_set.contains(pane_id);
            let already_mounted = self
                .inner
                .workbench
                .terminal_pane(pane_id)
                .is_some_and(|pane| {
                    let address = pane.address();
                    address.environment_id == environment_id
                        && address.core_id == view.core_id
                        && address.terminal_id == *terminal_id
                });
            if already_mounted {
                self.inner
                    .workbench
                    .set_pane_visibility_if_present(pane_id, visible);
            } else {
                self.inner.workbench.unmount_pane_if_present(pane_id);
                self.inner
                    .workbench
                    .unmount_fallback_panes_for_terminal(terminal_id);
                let _ = self
                    .inner
                    .workbench
                    .mount_layout_pane(
                        &environment_id,
                        &view.core_id,
                        pane_id.clone(),
                        terminal_id.clone(),
                        visible,
                    )
                    .await;
                self.inner
                    .mounted_layout_panes
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .insert(pane_id.clone(), terminal_id.clone());
            }
        }

        // Refresh catalog-derived agent state map.
        let mut states = self
            .inner
            .agent_states
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        states.clear();
        for (tid, _, state_str, _) in self.inner.workbench.catalog_terminals() {
            states.insert(tid, AgentState::from_catalog_state(&state_str));
        }
    }

    /// Gives every pane out of sight the grid it will have on screen, so it mounts, passively, and
    /// its first take already has the right size (ADR-0095). Its surface does not exist, so the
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
