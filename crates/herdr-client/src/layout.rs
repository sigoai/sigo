//! Order-preserving in-place editing of the shared `herdr-app` layout document (ADR-0072).
//!
//! Because `herdr-client` enables `serde_json`'s `preserve_order` feature (`IndexMap`-backed
//! maps), mutating a `serde_json::Value` in place preserves every unknown field, unknown node
//! type (e.g. `webview`, `stack`, `floating`, `mod`), and existing key order byte-for-byte.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};
use sigo_types::id::{GroupId, LayoutIntentId, PaneId, SpaceId, SplitId, TabId, TerminalId};
use std::collections::{HashMap, HashSet};

/// Core document name for the shared `herdr-app` layout.
pub const HERDR_APP_DOC_NAME: &str = "herdr-app";

const MAX_NODE_ID_LENGTH: usize = 256;

mod placement;
pub use placement::{
    PlacementTargetInfo, already_placed, preview_terminal_split, resolve_placement_target,
};
use placement::{
    apply_open_file_pane_in_place, make_pane, place_terminal_in_place, placement_target_exists,
};
mod queries;
pub use queries::{
    TerminalPosition, closing_terminals, collect_node_terminals, created_terminal_position,
    find_block_by_id, layout_shows_terminal, mounted_terminal_position, space_places,
};
use queries::{
    collect_space_terminals, find_file_pane_id, find_tab_root, is_file_pane_node,
    is_terminal_pane_node,
};
mod edits;
use edits::apply_non_create_intent_in_place;
mod pane;
use pane::{
    PaneOp, edit_tab_root_pane, find_tab_mut, resize_split_in_place, split_tab_pane,
    with_slot_size, with_target_weight, with_weight,
};
mod movement;
use movement::{MovePaneOutcome, apply_move_pane};

mod restore;
pub use restore::{RestoreClosed, RestoreOutcome, RestoredPlace, restore_closed};

/// Deterministic layout entity IDs derived from a client-generated intent UUID.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LayoutIds {
    pub space_id: SpaceId,
    pub tab_id: TabId,
    pub pane_id: PaneId,
    pub group_id: GroupId,
}

pub fn layout_ids(intent_id: &LayoutIntentId) -> Option<LayoutIds> {
    let suffix = intent_id.as_str().replace('-', "");
    Some(LayoutIds {
        space_id: format!("sp{suffix}").parse().ok()?,
        tab_id: format!("tb{suffix}").parse().ok()?,
        pane_id: format!("p{suffix}").parse().ok()?,
        group_id: format!("g{suffix}").parse().ok()?,
    })
}

mod validation;
pub use validation::{LayoutValidationError, validate_layout_document};

/// Split direction for `split-pane`, `open-file-pane`, and `create-terminal`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SplitDirection {
    Right,
    Down,
    Left,
    Up,
}

/// Drop zone for `move-pane`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MovePaneZone {
    Center,
    Left,
    Right,
    Top,
    Bottom,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MovePaneTarget {
    pub pane_id: PaneId,
    pub zone: MovePaneZone,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SplitChildSize {
    pub id: SplitId,
    pub weight: f64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum CreateTerminalPlacement {
    Space {
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        folder: Option<String>,
    },
    Tab {
        #[serde(rename = "spaceId")]
        space_id: SpaceId,
    },
    TabCurrentDirectory {
        #[serde(rename = "spaceId")]
        space_id: SpaceId,
        #[serde(default)]
        terminal: Option<TerminalId>,
    },
    Split {
        #[serde(rename = "spaceId")]
        space_id: SpaceId,
        #[serde(rename = "tabId")]
        tab_id: TabId,
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        direction: SplitDirection,
    },
    SplitCurrentDirectory {
        #[serde(rename = "spaceId")]
        space_id: SpaceId,
        #[serde(rename = "tabId")]
        tab_id: TabId,
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        direction: SplitDirection,
        #[serde(default)]
        terminal: Option<TerminalId>,
    },
}

/// Supported layout intents matching `packages/golden-vectors/vectors/layout/intents.json`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum LayoutIntent {
    #[serde(rename_all = "camelCase")]
    SplitPane {
        id: LayoutIntentId,
        space_id: SpaceId,
        tab_id: TabId,
        pane_id: PaneId,
        terminal: TerminalId,
        direction: SplitDirection,
        #[serde(default)]
        title: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    OpenFilePane {
        id: LayoutIntentId,
        space_id: SpaceId,
        tab_id: TabId,
        pane_id: PaneId,
        path: String,
        direction: SplitDirection,
    },
    #[serde(rename_all = "camelCase")]
    ClosePane {
        space_id: SpaceId,
        tab_id: TabId,
        pane_id: PaneId,
        #[serde(default)]
        disposition: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    CloseTab {
        space_id: SpaceId,
        tab_id: TabId,
        #[serde(default)]
        disposition: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Rename {
        space_id: SpaceId,
        #[serde(default)]
        tab_id: Option<TabId>,
        name: String,
    },
    #[serde(rename_all = "camelCase")]
    RenamePane {
        space_id: SpaceId,
        tab_id: TabId,
        pane_id: PaneId,
        name: String,
    },
    #[serde(rename_all = "camelCase")]
    MoveTab {
        space_id: SpaceId,
        tab_id: TabId,
        index: usize,
    },
    #[serde(rename_all = "camelCase")]
    ResizeSplit {
        space_id: SpaceId,
        tab_id: TabId,
        split_id: SplitId,
        sizes: Vec<SplitChildSize>,
    },
    #[serde(rename_all = "camelCase")]
    ReorderSpaces { order: Vec<SpaceId> },
    #[serde(rename_all = "camelCase")]
    MovePane {
        #[serde(default)]
        id: Option<LayoutIntentId>,
        space_id: SpaceId,
        tab_id: TabId,
        pane_id: PaneId,
        target: MovePaneTarget,
    },
    #[serde(rename_all = "camelCase")]
    CreateTerminal {
        id: LayoutIntentId,
        placement: CreateTerminalPlacement,
        #[serde(default)]
        name: Option<String>,
    },
}

/// Started terminal metadata supplied when applying a `CreateTerminal` intent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StartedTerminal {
    pub address: TerminalId,
    pub cwd: Option<String>,
}

/// Pure outcome of applying an intent to a versioned layout document.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum LayoutEditOutcome {
    Conflict,
    #[serde(rename_all = "camelCase")]
    Settled {
        obsolete: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        created_tab_id: Option<TabId>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        created_pane_id: Option<PaneId>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        focused_pane_id: Option<PaneId>,
    },
}

/// Result of applying a layout intent to a versioned `herdr-app` JSON document.
#[derive(Clone, Debug, PartialEq)]
pub struct LayoutEditResult {
    pub outcome: LayoutEditOutcome,
    /// Updated JSON document to write back via `doc.set`, or `None` when nothing should be written.
    pub after: Option<Value>,
}

/// Apply `intent` at `expected_version` against a stored `herdr-app` document (`current_version`,
/// `current_doc`), editing a cloned order-preserving `serde_json::Value` in place.
pub fn edit_layout_document(
    current_version: u64,
    current_doc: Option<&Value>,
    expected_version: u64,
    intent: &LayoutIntent,
    started: Option<&StartedTerminal>,
) -> LayoutEditResult {
    if current_version != expected_version {
        return LayoutEditResult {
            outcome: LayoutEditOutcome::Conflict,
            after: None,
        };
    }

    let mut doc = current_doc.cloned().unwrap_or_else(empty_layout_document);

    match intent {
        LayoutIntent::CreateTerminal {
            id,
            placement,
            name,
        } => {
            if already_placed(&doc, id) {
                return settled(false, None, None, None, None);
            }
            if !placement_target_exists(&doc, placement) {
                return settled(true, None, None, None, None);
            }
            let Some(started) = started else {
                return settled(true, None, None, None, None);
            };
            if place_terminal_in_place(&mut doc, id, placement, name.as_deref(), started) {
                settled(false, None, None, None, Some(doc))
            } else {
                settled(true, None, None, None, None)
            }
        }
        LayoutIntent::OpenFilePane {
            id,
            space_id,
            tab_id,
            pane_id,
            path,
            direction,
        } => {
            let Some(tab_root) = find_tab_root(&doc, space_id, tab_id) else {
                return settled(true, None, None, None, None);
            };
            if let Some(existing_id) = find_file_pane_id(tab_root, path) {
                return settled(false, None, None, Some(existing_id), None);
            }
            let Some(ids) = layout_ids(id) else {
                return settled(true, None, None, None, None);
            };
            let created_pane_id = ids.pane_id;
            if find_block_by_id(tab_root, &created_pane_id).is_some() {
                return settled(false, None, Some(created_pane_id), None, None);
            }
            match apply_open_file_pane_in_place(
                &mut doc, id, space_id, tab_id, pane_id, path, *direction,
            ) {
                EditState::Updated => settled(false, None, Some(created_pane_id), None, Some(doc)),
                EditState::Noop => settled(false, None, None, None, None),
                EditState::Obsolete => settled(true, None, None, None, None),
            }
        }
        other => match apply_non_create_intent_in_place(&mut doc, other) {
            EditState::Updated => settled(false, None, None, None, Some(doc)),
            EditState::Noop => settled(false, None, None, None, None),
            EditState::Obsolete => settled(true, None, None, None, None),
        },
    }
}

fn settled(
    obsolete: bool,
    created_tab_id: Option<TabId>,
    created_pane_id: Option<PaneId>,
    focused_pane_id: Option<PaneId>,
    after: Option<Value>,
) -> LayoutEditResult {
    LayoutEditResult {
        outcome: LayoutEditOutcome::Settled {
            obsolete,
            created_tab_id,
            created_pane_id,
            focused_pane_id,
        },
        after,
    }
}

fn empty_layout_document() -> Value {
    let mut map = Map::new();
    map.insert("spaces".into(), Value::Array(Vec::new()));
    Value::Object(map)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum EditState {
    Updated,
    Noop,
    Obsolete,
}

fn json_number(val: f64) -> Value {
    match whole_i64(val) {
        Some(int) => Value::Number(Number::from(int)),
        None => Value::Number(Number::from_f64(val).unwrap_or_else(|| Number::from(1))),
    }
}

/// `val` as `i64` when it is a whole number inside the `i64` range.
#[expect(
    clippy::cast_possible_truncation,
    reason = "val is whole and inside [-2^63, 2^63), so it converts to i64 exactly"
)]
fn whole_i64(val: f64) -> Option<i64> {
    // 2^63 is exact in f64; `i64::MAX as f64` would round up to it and admit an out-of-range value.
    const TWO_POW_63: f64 = 9_223_372_036_854_775_808.0;
    (val.is_finite() && val.fract() == 0.0 && (-TWO_POW_63..TWO_POW_63).contains(&val))
        .then_some(val as i64)
}

fn node_id(node: &Value) -> Option<&str> {
    node.as_object()?.get("id")?.as_str()
}

fn node_type(node: &Value) -> Option<&str> {
    node.as_object()?.get("type")?.as_str()
}

fn is_split_type(t: Option<&str>) -> bool {
    matches!(t, Some("row" | "column"))
}

fn node_weight(node: &Value) -> Option<f64> {
    node.as_object()?
        .get("size")?
        .as_object()?
        .get("weight")?
        .as_f64()
}

fn positive_weight(node: &Value) -> f64 {
    node_weight(node).filter(|&w| w > 0.0).unwrap_or(1.0)
}

#[cfg(test)]
mod rename_pane_tests {
    use serde_json::json;

    use super::*;

    fn seed_doc() -> Value {
        json!({
            "spaces": [{
                "id": "space",
                "name": "Space name",
                "tabs": [{
                    "id": "tab",
                    "name": "Tab name",
                    "root": {
                        "id": "split",
                        "type": "column",
                        "future": "keep",
                        "children": [
                            {
                                "type": "block",
                                "id": "pane",
                                "content": { "terminal": "t1", "future": "keep" },
                                "size": { "weight": 2, "future": "keep" },
                                "future": ["keep"]
                            },
                            {
                                "type": "block",
                                "id": "other-pane",
                                "content": { "terminal": "t1", "future": "keep" },
                                "size": { "weight": 2, "future": "keep" },
                                "future": ["keep"]
                            },
                            {
                                "type": "block",
                                "id": "file",
                                "content": { "file": { "path": "/notes" } }
                            },
                            {
                                "type": "future",
                                "id": "future",
                                "content": { "terminal": "t2" }
                            },
                            {
                                "type": "block",
                                "id": "mixed",
                                "content": { "terminal": "t3", "file": { "path": "/notes" } }
                            }
                        ]
                    },
                    "future": "keep"
                }],
                "future": "keep"
            }],
            "future": "keep"
        })
    }

    #[test]
    fn renames_pane_title_preserves_unknown_fields_and_clears_when_empty() {
        let doc = seed_doc();
        let renamed_title = "Debug review";
        let res = edit_layout_document(
            1,
            Some(&doc),
            1,
            &LayoutIntent::RenamePane {
                space_id: "space".parse().unwrap(),
                tab_id: "tab".parse().unwrap(),
                pane_id: "pane".parse().unwrap(),
                name: renamed_title.into(),
            },
            None,
        );
        assert_eq!(
            res.outcome,
            LayoutEditOutcome::Settled {
                obsolete: false,
                created_tab_id: None,
                created_pane_id: None,
                focused_pane_id: None,
            }
        );
        let after = res.after.expect("updated doc");
        assert_eq!(
            after["spaces"][0]["tabs"][0]["root"]["children"][0]["title"],
            renamed_title
        );
        assert_eq!(
            after["spaces"][0]["tabs"][0]["root"]["children"][0]["future"],
            json!(["keep"])
        );
        assert_eq!(after["future"], "keep");

        // Same name is a no-op without producing a write.
        let noop = edit_layout_document(
            2,
            Some(&after),
            2,
            &LayoutIntent::RenamePane {
                space_id: "space".parse().unwrap(),
                tab_id: "tab".parse().unwrap(),
                pane_id: "pane".parse().unwrap(),
                name: renamed_title.into(),
            },
            None,
        );
        assert_eq!(noop.after, None);
        assert_eq!(
            noop.outcome,
            LayoutEditOutcome::Settled {
                obsolete: false,
                created_tab_id: None,
                created_pane_id: None,
                focused_pane_id: None,
            }
        );

        // Empty name deletes `title` cleanly.
        let cleared = edit_layout_document(
            2,
            Some(&after),
            2,
            &LayoutIntent::RenamePane {
                space_id: "space".parse().unwrap(),
                tab_id: "tab".parse().unwrap(),
                pane_id: "pane".parse().unwrap(),
                name: String::new(),
            },
            None,
        );
        let cleared_doc = cleared.after.expect("cleared doc");
        assert_eq!(cleared_doc, doc);

        // Clearing again is a no-op.
        let cleared_noop = edit_layout_document(
            3,
            Some(&cleared_doc),
            3,
            &LayoutIntent::RenamePane {
                space_id: "space".parse().unwrap(),
                tab_id: "tab".parse().unwrap(),
                pane_id: "pane".parse().unwrap(),
                name: String::new(),
            },
            None,
        );
        assert_eq!(cleared_noop.after, None);
    }

    #[test]
    fn settles_missing_and_non_terminal_targets_as_obsolete_without_writing() {
        let doc = seed_doc();
        for pane_id in ["missing", "file", "split", "future", "mixed"] {
            let res = edit_layout_document(
                3,
                Some(&doc),
                3,
                &LayoutIntent::RenamePane {
                    space_id: "space".parse().unwrap(),
                    tab_id: "tab".parse().unwrap(),
                    pane_id: pane_id.parse().unwrap(),
                    name: "No write".into(),
                },
                None,
            );
            assert_eq!(
                res.outcome,
                LayoutEditOutcome::Settled {
                    obsolete: true,
                    created_tab_id: None,
                    created_pane_id: None,
                    focused_pane_id: None,
                },
                "expected obsolete for pane_id={pane_id}"
            );
            assert_eq!(res.after, None, "expected no write for pane_id={pane_id}");
        }
    }

    #[test]
    fn detects_version_conflict_on_rename_pane() {
        let doc = seed_doc();
        let res = edit_layout_document(
            2,
            Some(&doc),
            1,
            &LayoutIntent::RenamePane {
                space_id: "space".parse().unwrap(),
                tab_id: "tab".parse().unwrap(),
                pane_id: "pane".parse().unwrap(),
                name: "Title".into(),
            },
            None,
        );
        assert_eq!(res.outcome, LayoutEditOutcome::Conflict);
        assert_eq!(res.after, None);
    }
}

#[cfg(test)]
mod whole_i64_tests {
    use super::whole_i64;

    #[test]
    fn whole_numbers_inside_the_i64_range_convert_exactly() {
        assert_eq!(whole_i64(3.0), Some(3));
        assert_eq!(whole_i64(-9_223_372_036_854_775_808.0), Some(i64::MIN));
    }

    #[test]
    fn fractions_non_finite_and_out_of_range_values_are_rejected() {
        assert_eq!(whole_i64(1.5), None);
        assert_eq!(whole_i64(f64::NAN), None);
        assert_eq!(whole_i64(f64::INFINITY), None);
        assert_eq!(whole_i64(9_223_372_036_854_775_808.0), None);
        assert_eq!(whole_i64(-1.0e19), None);
    }
}
