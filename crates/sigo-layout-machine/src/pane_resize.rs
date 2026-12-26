//! Keyboard Resize mode (decision 0183): the arrow keys move the closest divider of each axis around
//! one pane, as a preview, until the sizes are saved or put back.

use alloc::borrow::ToOwned;
use alloc::vec::Vec;
use sigo_types::id::{PaneId, SpaceId, SplitChildId, SplitId, TabId};

use serde::{Deserialize, Serialize};

use crate::edit::LayoutIntent;
use crate::model::{SplitDirection, SplitNode, TabModel};
use crate::scene::{DividerDragSession, MIN_SPLIT_FRACTION};

/// How far one key press moves a divider, as a share of the two sides together.
pub const RESIZE_STEP: f64 = 0.05;

/// How often a layout change from elsewhere ended Resize mode, and the pane it was on last.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PaneResizeStop {
    pub count: u32,
    pub pane_id: Option<PaneId>,
}

/// Resize mode of one pane. Each divider is an isolated [`DividerDragSession`] preview.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneResizeSession {
    pub space_id: SpaceId,
    pub tab_id: TabId,
    pub pane_id: PaneId,
    /// Layout version the mode started from; the sizes are saved against it.
    pub version: u64,
    /// At most one divider per axis.
    dividers: Vec<DividerDragSession>,
    /// The divider that moved last.
    active: Option<usize>,
    /// The sizes are on their way to the core. They stay on screen, and keys no longer apply.
    saving: bool,
}

/// One divider of the mode as the workbench draws it.
#[derive(Clone, Debug, PartialEq)]
pub struct PaneResizeDivider<'a> {
    pub split_id: &'a SplitId,
    pub divider_index: usize,
    /// Share of the side before the divider (left or upper), `0.0..=1.0` of the two sides together.
    pub first_share: f64,
    pub active: bool,
    /// The side before (or after) the divider is at its smallest.
    pub first_smallest: bool,
    pub second_smallest: bool,
}

/// What `Save` sends: at most one edit per moved divider, the first against `version`.
#[derive(Clone, Debug, PartialEq)]
pub struct PaneResizeSave {
    pub version: u64,
    pub intents: Vec<LayoutIntent>,
}

impl PaneResizeSession {
    /// Starts the mode, or returns `None` when no divider is next to the pane.
    #[must_use]
    pub fn start(
        space_id: &SpaceId,
        tab: &TabModel,
        pane_id: &PaneId,
        version: u64,
        writer_mode: bool,
    ) -> Option<Self> {
        let mut closest = Vec::new();
        if !closest_dividers(&tab.root, pane_id, &mut closest) || closest.is_empty() {
            return None;
        }
        let dividers = closest
            .into_iter()
            .filter_map(|(split_id, index)| {
                DividerDragSession::for_split(
                    space_id,
                    &tab.id,
                    &tab.root,
                    split_id,
                    index,
                    writer_mode,
                )
            })
            .collect();
        Some(Self {
            space_id: space_id.to_owned(),
            tab_id: tab.id.clone(),
            pane_id: pane_id.to_owned(),
            version,
            dividers,
            active: None,
            saving: false,
        })
    }

    /// Moves the divider of `direction`'s axis one step that way. Returns whether it moved.
    pub fn step(&mut self, direction: SplitDirection) -> bool {
        if self.saving {
            return false;
        }
        let Some(index) = self
            .dividers
            .iter()
            .position(|divider| divider.axis == direction.axis())
        else {
            return false;
        };
        let step = match direction {
            SplitDirection::Right | SplitDirection::Down => RESIZE_STEP,
            SplitDirection::Left | SplitDirection::Up => -RESIZE_STEP,
        };
        self.active = Some(index);
        self.dividers
            .get_mut(index)
            .is_some_and(|divider| divider.nudge(step))
    }

    /// Ends the key handling and returns the edits to send. Empty when every divider is where it was.
    pub(crate) fn begin_save(&mut self) -> Option<PaneResizeSave> {
        if self.saving {
            return None;
        }
        self.saving = true;
        Some(PaneResizeSave {
            version: self.version,
            intents: self
                .dividers
                .iter()
                .filter_map(DividerDragSession::into_resize_intent)
                .collect(),
        })
    }

    #[must_use]
    pub const fn is_saving(&self) -> bool {
        self.saving
    }

    /// Whether the panes' terminals follow the preview (`DP-073` vs `DP-074`).
    #[must_use]
    pub fn should_resize_pty(&self) -> bool {
        self.dividers
            .iter()
            .any(DividerDragSession::should_resize_pty)
    }

    /// Preview weights per split, for the geometry solver.
    #[must_use]
    pub fn preview_weights(&self) -> Vec<(&SplitId, &[(SplitChildId, f64)])> {
        self.dividers
            .iter()
            .map(|divider| (&divider.split_id, divider.preview_weights.as_slice()))
            .collect()
    }

    pub fn dividers(&self) -> impl Iterator<Item = PaneResizeDivider<'_>> {
        self.dividers
            .iter()
            .enumerate()
            .filter_map(|(index, divider)| {
                let first_share = divider.first_share()?;
                Some(PaneResizeDivider {
                    split_id: &divider.split_id,
                    divider_index: divider.divider_index,
                    first_share,
                    active: self.active == Some(index),
                    first_smallest: first_share <= MIN_SPLIT_FRACTION + 1e-6,
                    second_smallest: first_share >= 1.0 - MIN_SPLIT_FRACTION - 1e-6,
                })
            })
    }
}

/// Collects, from the pane outwards, the closest divider of each axis: the one after the pane, or
/// the one before it when the pane is last. Returns whether `node` contains the pane.
fn closest_dividers<'a>(
    node: &'a SplitNode,
    pane_id: &PaneId,
    found: &mut Vec<(&'a SplitId, usize)>,
) -> bool {
    fn visit<'a>(
        node: &'a SplitNode,
        pane_id: &PaneId,
        axes: &mut Vec<crate::model::SplitAxis>,
        found: &mut Vec<(&'a SplitId, usize)>,
    ) -> bool {
        match node {
            SplitNode::Pane(pane) => pane.id == *pane_id,
            SplitNode::Unknown { .. } => false,
            SplitNode::Split {
                id, axis, children, ..
            } => {
                let Some(index) = children
                    .iter()
                    .position(|child| visit(child, pane_id, axes, found))
                else {
                    return false;
                };
                if children.len() > 1 && !axes.contains(axis) {
                    axes.push(*axis);
                    found.push((id, index.min(children.len() - 2)));
                }
                true
            }
        }
    }
    visit(node, pane_id, &mut Vec::new(), found)
}

#[cfg(test)]
mod tests {
    use alloc::format;
    use alloc::vec;

    use serde_json::{Value, json};

    use super::*;
    use crate::model::VersionedLayoutDocument;
    use crate::scene::WorkbenchSceneMachine;

    fn block(id: &str) -> Value {
        json!({ "id": id, "type": "block", "content": { "terminal": format!("t-{id}") } })
    }

    fn document(version: u64, root: &Value) -> VersionedLayoutDocument {
        let raw = json!({ "spaces": [{ "id": "sp", "name": "Work", "folder": "/tmp", "tabs": [
            { "id": "tb", "root": root },
            { "id": "tb-other", "root": block("other") },
        ]}]});
        VersionedLayoutDocument::from_value(version, Some(raw)).unwrap()
    }

    /// `left | (top / (inner-left | inner-right))`
    fn nested() -> Value {
        json!({ "id": "row", "type": "row", "children": [
            block("left"),
            { "id": "column", "type": "column", "children": [
                block("top"),
                { "id": "inner", "type": "row", "children": [block("inner-left"), block("inner-right")] },
            ]},
        ]})
    }

    fn machine(root: &Value, pane: &str) -> WorkbenchSceneMachine {
        let mut machine = WorkbenchSceneMachine::new();
        machine.apply_document(document(1, root));
        assert!(machine.focus_pane(&pane.parse().unwrap()));
        machine
    }

    fn shares(machine: &WorkbenchSceneMachine) -> Vec<(String, f64)> {
        machine
            .pane_resize()
            .unwrap()
            .dividers()
            .map(|divider| {
                let percent = (divider.first_share * 100.0 * 1000.0).round() / 1000.0;
                (
                    format!("{}:{}", divider.split_id, divider.divider_index),
                    percent,
                )
            })
            .collect()
    }

    fn stop(count: u32) -> PaneResizeStop {
        PaneResizeStop {
            count,
            pane_id: Some(PaneId::from_static("left")),
        }
    }

    #[test]
    fn three_steps_move_the_divider_fifteen_percent_and_save_once() {
        let mut machine = machine(&nested(), "left");
        assert!(machine.begin_pane_resize(None, true));
        for _ in 0..3 {
            assert!(machine.step_pane_resize(SplitDirection::Right));
        }
        assert_eq!(shares(&machine), vec![(String::from("row:0"), 65.0)]);
        // There is no pane above or below the left one.
        assert!(!machine.step_pane_resize(SplitDirection::Down));

        let save = machine.begin_pane_resize_save().unwrap();
        assert_eq!(save.version, 1);
        let [
            LayoutIntent::ResizeSplit {
                split_id, sizes, ..
            },
        ] = save.intents.as_slice()
        else {
            panic!("expected one edit, got {:?}", save.intents);
        };
        assert_eq!(split_id.as_str(), "row");
        assert!((sizes[0].weight - 1.3).abs() < 1e-9);
        assert!((sizes[1].weight - 0.7).abs() < 1e-9);
        // A second Enter sends nothing, and keys no longer move the divider.
        assert_eq!(machine.begin_pane_resize_save(), None);
        assert!(!machine.step_pane_resize(SplitDirection::Right));
        machine.settle_pane_resize(true);
        assert!(machine.pane_resize().is_none());
        assert_eq!(machine.pane_resize_stop().count, 0);
    }

    #[test]
    fn each_axis_moves_the_divider_closest_to_the_pane() {
        let mut machine = machine(&nested(), "inner-right");
        assert!(machine.begin_pane_resize(None, true));
        // The pane is last in its row, so the divider before it moves; Up and Down reach the column.
        assert!(machine.step_pane_resize(SplitDirection::Left));
        assert!(machine.step_pane_resize(SplitDirection::Up));
        assert!(machine.step_pane_resize(SplitDirection::Up));
        assert_eq!(
            shares(&machine),
            vec![
                (String::from("inner:0"), 45.0),
                (String::from("column:0"), 40.0)
            ]
        );
        let active: Vec<bool> = machine
            .pane_resize()
            .unwrap()
            .dividers()
            .map(|divider| divider.active)
            .collect();
        assert_eq!(active, vec![false, true]);
        assert_eq!(machine.begin_pane_resize_save().unwrap().intents.len(), 2);
    }

    #[test]
    fn a_middle_pane_moves_the_divider_after_it() {
        let root = json!({ "id": "row", "type": "row", "children": [
            block("a"), block("b"), block("c"),
        ]});
        let mut machine = machine(&root, "b");
        assert!(machine.begin_pane_resize(None, true));
        assert!(machine.step_pane_resize(SplitDirection::Right));
        assert_eq!(shares(&machine), vec![(String::from("row:1"), 55.0)]);
    }

    #[test]
    fn the_smallest_size_stops_the_divider_and_the_way_back_is_whole_steps() {
        let mut machine = machine(&nested(), "left");
        assert!(machine.begin_pane_resize(None, true));
        for _ in 0..7 {
            assert!(machine.step_pane_resize(SplitDirection::Left));
        }
        assert_eq!(shares(&machine)[0].1, 15.0);
        assert!(machine.step_pane_resize(SplitDirection::Left));
        assert!(!machine.step_pane_resize(SplitDirection::Left));
        let divider = machine.pane_resize().unwrap().dividers().next().unwrap();
        assert!(divider.first_smallest && !divider.second_smallest);
        assert_eq!(shares(&machine)[0].1, 12.0);
        assert!(machine.step_pane_resize(SplitDirection::Right));
        assert_eq!(shares(&machine)[0].1, 17.0);
    }

    #[test]
    fn cancel_and_an_unmoved_save_send_nothing() {
        let mut machine = machine(&nested(), "left");
        assert!(machine.begin_pane_resize(None, true));
        assert!(machine.step_pane_resize(SplitDirection::Right));
        assert!(machine.cancel_pane_resize());
        assert!(machine.pane_resize().is_none());

        assert!(machine.begin_pane_resize(None, true));
        assert!(machine.step_pane_resize(SplitDirection::Right));
        assert!(machine.step_pane_resize(SplitDirection::Left));
        assert_eq!(machine.begin_pane_resize_save().unwrap().intents, []);
        assert_eq!(machine.pane_resize_stop().count, 0);
    }

    #[test]
    fn a_layout_change_from_elsewhere_stops_the_mode_and_says_so() {
        let mut machine = machine(&nested(), "left");
        assert!(machine.begin_pane_resize(None, true));
        assert!(machine.step_pane_resize(SplitDirection::Right));
        // The same version again (a reconnect) changes nothing.
        machine.apply_document(document(1, &nested()));
        assert!(machine.pane_resize().is_some());

        machine.apply_document(document(2, &nested()));
        assert!(machine.pane_resize().is_none());
        assert_eq!(machine.begin_pane_resize_save(), None);
        assert_eq!(machine.pane_resize_stop(), &stop(1));

        // A save the core refused stops the mode the same way.
        assert!(machine.begin_pane_resize(None, true));
        assert!(machine.step_pane_resize(SplitDirection::Right));
        assert!(machine.begin_pane_resize_save().is_some());
        machine.apply_document(document(3, &nested()));
        assert!(
            machine.pane_resize().is_some(),
            "the preview stays until the save settles"
        );
        machine.settle_pane_resize(false);
        assert_eq!(machine.pane_resize_stop(), &stop(2));
    }

    #[test]
    fn nothing_to_resize_without_a_visible_split() {
        let mut single = machine(&block("only"), "only");
        assert!(!single.begin_pane_resize(None, true));

        let mut zoomed = machine(&nested(), "left");
        zoomed.toggle_zoom_focused_pane();
        assert!(!zoomed.begin_pane_resize(None, true));

        let mut left = machine(&nested(), "left");
        assert!(left.begin_pane_resize(Some(&PaneId::from_static("top")), true));
        assert_eq!(left.focused_pane_id().map(PaneId::as_str), Some("top"));
        assert!(left.select_tab(&SpaceId::from_static("sp"), &TabId::from_static("tb-other")));
        assert!(left.pane_resize().is_none());
    }
}
