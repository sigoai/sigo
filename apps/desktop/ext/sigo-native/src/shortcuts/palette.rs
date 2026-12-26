//! Navigate palette results and order spaces by the most recent visit.
use sigo_types::id::{PaletteItemId, SpaceId};

use crate::binding_id::OptionalJsId;
use crate::layout::LayoutController;

use super::ShortcutsController;

impl ShortcutsController {
    pub(super) fn ordered_spaces(&self, layout: &LayoutController) -> Vec<SpaceId> {
        let layout_snap = layout.snapshot();
        let spaces: Vec<_> = layout_snap
            .spaces
            .iter()
            .map(|space| space.id.as_ref().clone())
            .collect();
        sigo_command_client::ordered_spaces(
            self.client.visit_order(),
            &spaces,
            layout_snap.active_space_id.as_ref(),
        )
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
