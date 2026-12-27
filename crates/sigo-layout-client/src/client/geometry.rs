//! Layout-only geometry and divider previews, independent of the presentation platform.

use super::{LayoutClient, LayoutSceneView};
use crate::{
    DividerDragSession, LayoutClientError, SolvedLayoutGeometry, SplitChildSize, SplitNode,
    StageSize, solve_layout_geometry_with_overrides,
};
use sigo_types::id::{SplitChildId, SplitId};
use std::sync::Arc;

pub struct LayoutDividerDrag {
    preview: DividerDragSession,
    root: SplitNode,
    stage_size: StageSize,
    extent: f64,
    version: u64,
    client: LayoutClient,
}

impl LayoutDividerDrag {
    pub fn update(&mut self, delta_points: f64) -> SolvedLayoutGeometry {
        self.preview.apply_delta(delta_points / self.extent);
        solve_layout_geometry_with_overrides(
            &self.root,
            self.stage_size,
            None,
            &[(&self.preview.split_id, &self.preview.preview_weights)],
        )
    }
}

impl LayoutDividerDrag {
    /// A drag belongs to the exact session that rendered the initial geometry. Core IDs can repeat
    /// on different Computers and an old preview must never write to a replacement session.
    pub async fn commit(&self, current: &LayoutClient) -> Result<(), LayoutClientError> {
        if Arc::ptr_eq(&self.client.inner, &current.inner)
            && let Some(intent) = self.preview.into_resize_intent()
        {
            current.edit_at_version(self.version, intent).await?;
        }
        Ok(())
    }

    pub fn settled_geometry(
        &self,
        current: &LayoutClient,
        stage: StageSize,
    ) -> Option<SolvedLayoutGeometry> {
        if !Arc::ptr_eq(&self.client.inner, &current.inner) {
            return None;
        }
        let view = current.snapshot();
        (view.active_space_id.as_ref() == Some(&self.preview.space_id)
            && view.active_tab_id.as_ref() == Some(&self.preview.tab_id))
        .then(|| view.geometry(stage))
    }
}

impl LayoutSceneView {
    pub fn can_split_focused_terminal(&self) -> bool {
        self.focused_pane_id.as_ref().is_some_and(|id| {
            self.waiting_pane_ids.contains(id)
                || self
                    .model
                    .locate_pane(id)
                    .is_some_and(|(_, _, pane)| pane.terminal_id().is_some())
        })
    }

    pub fn geometry(&self, stage: StageSize) -> SolvedLayoutGeometry {
        let active_tab = self
            .active_space_id
            .as_ref()
            .zip(self.active_tab_id.as_ref())
            .and_then(|(space, tab)| self.model.tab(space, tab));
        let Some(tab) = active_tab else {
            return SolvedLayoutGeometry::default();
        };
        solve_layout_geometry_with_overrides(
            &tab.root,
            stage,
            self.zoomed_pane_id.as_ref(),
            &live_weights(self),
        )
    }
}

impl LayoutClient {
    pub fn divider_preview(
        &self,
        split_id: &SplitId,
        divider_index: usize,
        stage_size: StageSize,
        writer: bool,
    ) -> Option<LayoutDividerDrag> {
        let view = self.snapshot();
        let space_id = view.active_space_id.as_ref()?;
        let tab_id = view.active_tab_id.as_ref()?;
        let tab = view.model.tab(space_id, tab_id)?;
        let preview = DividerDragSession::for_split(
            space_id,
            tab_id,
            &tab.root,
            split_id,
            divider_index,
            writer,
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
        Some(LayoutDividerDrag {
            preview,
            root: tab.root.clone(),
            extent,
            stage_size,
            version: view.version,
            client: self.clone(),
        })
    }

    pub async fn equalize_split(&self, split_id: &SplitId) -> Result<bool, LayoutClientError> {
        let snap = self.snapshot();
        let sp = snap
            .active_space_id
            .clone()
            .ok_or_else(|| LayoutClientError::Domain {
                code: String::from("space_not_found"),
                message: String::from("no active Space"),
            })?;
        let tb = snap
            .active_tab_id
            .clone()
            .ok_or_else(|| LayoutClientError::Domain {
                code: String::from("tab_not_found"),
                message: String::from("no active Tab"),
            })?;
        let child_ids = snap
            .model
            .space(&sp)
            .and_then(|space| space.tabs.iter().find(|t| t.id == tb))
            .and_then(|tab| find_split_child_ids(&tab.root, split_id))
            .unwrap_or_default();
        if child_ids.is_empty() {
            return Ok(false);
        }
        let sizes: Vec<SplitChildSize> = child_ids
            .into_iter()
            .map(|id| SplitChildSize { id, weight: 1.0 })
            .collect();
        let _ = self
            .resize_split(sp, tb, split_id.to_owned(), sizes)
            .await?;
        Ok(true)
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
