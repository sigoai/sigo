//! Navigate palette results and order spaces by the most recent visit.
use sigo_types::id::{PaletteItemId, SpaceId};

use crate::binding_id::OptionalJsId;
use crate::layout::LayoutController;

use super::ShortcutsController;

impl ShortcutsController {
    pub(super) fn ordered_spaces(&self, layout: &LayoutController) -> Vec<SpaceId> {
        let layout_snap = layout.snapshot();
        let active = layout_snap.active_space_id.as_ref();
        let visit_order = self
            .inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .space_visit_order
            .clone();
        let mut non_current = Vec::new();
        for visited in visit_order {
            if Some(&visited) != active
                && layout_snap.spaces.iter().any(|s| s.id.as_ref() == &visited)
            {
                non_current.push(visited);
            }
        }
        for space in &layout_snap.spaces {
            let id = space.id.as_ref();
            if Some(id) != active && !non_current.contains(id) {
                non_current.push(id.clone());
            }
        }
        if let Some(active) = active
            && layout_snap.spaces.iter().any(|s| s.id.as_ref() == active)
        {
            non_current.push(active.clone());
        }
        non_current
    }

    pub(super) fn palette_navigable_ids(&self, layout: &LayoutController) -> Vec<PaletteItemId> {
        let snap = self.snapshot();
        if snap.palette_scope_stack.last().map(String::as_str) == Some("spaces") {
            return self
                .ordered_spaces(layout)
                .iter()
                .filter_map(|id| id.as_str().parse().ok())
                .collect();
        }
        let layout_snap = layout.snapshot();
        if snap
            .palette_scope_stack
            .last()
            .is_some_and(|s| s.starts_with("inside:"))
        {
            return layout_snap
                .tabs
                .iter()
                .filter_map(|tab| tab.id.as_str().parse().ok())
                .collect();
        }
        layout_snap
            .spaces
            .iter()
            .map(|space| space.id.as_str())
            .chain(
                layout_snap
                    .panes
                    .iter()
                    .map(|pane| pane.terminal_id.as_str()),
            )
            .filter_map(|id| id.parse().ok())
            .collect()
    }
}

pub(super) fn palette_key(id: &impl AsRef<str>) -> OptionalJsId<PaletteItemId> {
    id.as_ref().parse::<PaletteItemId>().ok().into()
}

pub(super) fn step_selection<T: Clone + AsRef<str>>(
    ids: &[T],
    current: &str,
    delta: isize,
) -> Option<T> {
    if ids.is_empty() {
        return None;
    }
    let len = isize::try_from(ids.len()).ok()?;
    let index = ids
        .iter()
        .position(|id| id.as_ref() == current)
        .map_or(Some(if delta > 0 { -1 } else { 0 }), |i| {
            isize::try_from(i).ok()
        })?;
    let next = (index + delta).rem_euclid(len) as usize;
    ids.get(next).cloned()
}
