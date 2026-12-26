//! Reconcile layout-owned terminals without affecting independent overlays.

use crate::workbench::Workbench;
use sigo_layout_client::{AgentState, LayoutSceneView};
use sigo_terminal_client::ControlPhase;
use sigo_types::id::{PaneId, TerminalId};
use std::collections::{BTreeMap, BTreeSet, HashSet};

#[derive(Default)]
pub struct LayoutMounts {
    mounted: BTreeSet<PaneId>,
}

impl LayoutMounts {
    /// Only discard the failed mount if it still belongs to the same terminal.
    pub fn retry_unmounted(workbench: &Workbench, view: &LayoutSceneView, pane_id: &PaneId) {
        if workbench.terminal_pane(pane_id).is_some_and(|pane| {
            pane.address().core_id == view.core_id
                && view
                    .model
                    .locate_pane(pane_id)
                    .and_then(|(_, _, pane)| pane.terminal_id())
                    == Some(&pane.address().terminal_id)
                && pane.view_model().control_state == ControlPhase::Unmounted
        }) {
            let _ = workbench.unmount_pane(pane_id);
        }
    }

    /// Ensures every terminal pane present in the layout is mounted with its real layout `pane_id`,
    /// and hides panes in inactive tabs / non-zoomed siblings (0 GPU renders while VT keeps feeding).
    pub async fn reconcile(
        &mut self,
        workbench: &Workbench,
        view: &LayoutSceneView,
    ) -> Option<BTreeMap<TerminalId, AgentState>> {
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
        self.mounted.retain(|id| {
            let keep = desired_ids.contains(id) || view.closing_pane_ids.contains(id);
            if !keep {
                let _ = workbench.unmount_pane(id);
            }
            keep
        });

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

        let handle = workbench
            .connected_core()
            .filter(|handle| handle.core_id == view.core_id)?;
        let environment_id = handle.environment_id;

        // Mount newly added layout panes and synchronize visibility/focus on existing ones.
        for (pane_id, terminal_id) in &desired {
            let visible = visible_set.contains(pane_id);
            if let Some(pane) = workbench.terminal_pane(pane_id).filter(|pane| {
                let address = pane.address();
                address.environment_id == environment_id
                    && address.core_id == view.core_id
                    && address.terminal_id == *terminal_id
            }) {
                pane.set_visible(visible);
            } else {
                let _ = workbench.unmount_pane(pane_id);
                workbench.unmount_fallback_panes_for_terminal(terminal_id);
                let _ = workbench
                    .mount_layout_pane(
                        &environment_id,
                        &view.core_id,
                        pane_id.clone(),
                        terminal_id.clone(),
                        visible,
                    )
                    .await;
                self.mounted.insert(pane_id.clone());
            }
        }

        // Refresh catalog-derived agent state map.
        Some(
            workbench
                .catalog_terminals()
                .into_iter()
                .map(|(id, _, state, _)| (id, AgentState::from_catalog_state(&state)))
                .collect(),
        )
    }
}
