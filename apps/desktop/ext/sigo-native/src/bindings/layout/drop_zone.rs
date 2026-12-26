//! The drag bridge only needs the stage and its visible panes, never divider state.

use super::command::JsMovePaneZone;
use super::snapshot::StagePaneRectVm;
use crate::binding_id::JsId;
use nsh_core::prelude::{JsObject, PropEnum};
use sigo_layout_client::{
    MovePaneZone, PANE_GAP, PaneDropTarget, ResolvedDropZone, SolvedLayoutGeometry, SolvedPaneRect,
    StageRect, StageSize, resolve_pane_drop_zone,
};
use sigo_types::id::PaneId;

#[derive(Debug, JsObject)]
#[prop(exact)]
pub struct DropQuery {
    stage_width: f64,
    stage_height: f64,
    stage_panes: Vec<StagePaneRectVm>,
    source_pane_id: JsId<PaneId>,
    root_child_count: usize,
    x: f64,
    y: f64,
    previous: Option<DropTarget>,
}

#[derive(Debug, JsObject)]
#[prop(tag = "kind", exact)]
pub enum DropTarget {
    Outer {
        zone: OuterDropZone,
    },
    Pane {
        pane_id: JsId<PaneId>,
        zone: JsMovePaneZone,
    },
}

#[derive(Debug, PropEnum)]
pub enum OuterDropZone {
    Left,
    Right,
    Top,
    Bottom,
}

impl From<DropTarget> for PaneDropTarget {
    fn from(target: DropTarget) -> Self {
        match target {
            DropTarget::Outer { zone } => Self::Outer {
                zone: match zone {
                    OuterDropZone::Left => MovePaneZone::Left,
                    OuterDropZone::Right => MovePaneZone::Right,
                    OuterDropZone::Top => MovePaneZone::Top,
                    OuterDropZone::Bottom => MovePaneZone::Bottom,
                },
            },
            DropTarget::Pane { pane_id, zone } => Self::Pane {
                pane_id: pane_id.into_inner(),
                zone: zone.into(),
            },
        }
    }
}

#[derive(Debug, JsObject)]
pub(super) struct DropHighlight {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Debug, JsObject)]
pub struct DropResult {
    target: DropTarget,
    highlight_rect: DropHighlight,
    is_swap: bool,
    is_outer: bool,
}

impl DropQuery {
    pub(super) fn resolve(self) -> Option<DropResult> {
        let geometry = SolvedLayoutGeometry {
            stage: StageSize::new(self.stage_width, self.stage_height),
            gap: PANE_GAP,
            panes: self
                .stage_panes
                .into_iter()
                .map(|pane| SolvedPaneRect {
                    pane_id: pane.pane_id.into_inner(),
                    rect: StageRect::new(pane.x, pane.y, pane.width, pane.height),
                    visible: pane.visible,
                    zoomed: pane.zoomed,
                })
                .collect(),
            dividers: Vec::new(),
        };
        let ResolvedDropZone {
            target,
            highlight_rect,
            is_swap,
            is_outer,
        } = resolve_pane_drop_zone(
            &geometry,
            self.source_pane_id.as_ref(),
            self.root_child_count,
            self.x,
            self.y,
            self.previous.map(Into::into).as_ref(),
        )?;
        let target = match target {
            PaneDropTarget::Outer { zone } => DropTarget::Outer {
                zone: match zone {
                    MovePaneZone::Left => OuterDropZone::Left,
                    MovePaneZone::Right => OuterDropZone::Right,
                    MovePaneZone::Top => OuterDropZone::Top,
                    MovePaneZone::Bottom => OuterDropZone::Bottom,
                    MovePaneZone::Center => return None,
                },
            },
            PaneDropTarget::Pane { pane_id, zone } => DropTarget::Pane {
                pane_id: pane_id.into(),
                zone: match zone {
                    MovePaneZone::Center => JsMovePaneZone::Center,
                    MovePaneZone::Left => JsMovePaneZone::Left,
                    MovePaneZone::Right => JsMovePaneZone::Right,
                    MovePaneZone::Top => JsMovePaneZone::Top,
                    MovePaneZone::Bottom => JsMovePaneZone::Bottom,
                },
            },
        };
        Some(DropResult {
            target,
            highlight_rect: DropHighlight {
                x: highlight_rect.x,
                y: highlight_rect.y,
                width: highlight_rect.width,
                height: highlight_rect.height,
            },
            is_swap,
            is_outer,
        })
    }
}
