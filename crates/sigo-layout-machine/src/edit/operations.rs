//! Rename, move and resize operations on an order-preserving layout.
use super::{
    PureEditOutcome, find_node_by_id_mut, find_tab_root_mut, make_split_node,
    remove_node_from_tree, settled_noop, split_pane_in_tree, swap_panes,
};
use crate::model::{MovePaneTarget, MovePaneZone, SplitChildSize, SplitDirection, layout_ids};
use alloc::borrow::ToOwned;
use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;
use serde_json::{Map, Number, Value};
use sigo_types::id::{LayoutIntentId, PaneId, SpaceId, SplitId, TabId};

pub(super) fn rename(
    mut doc: Value,
    space_id: &SpaceId,
    tab_id: Option<&TabId>,
    name: &str,
) -> PureEditOutcome {
    let Some(spaces) = doc.get_mut("spaces").and_then(Value::as_array_mut) else {
        return settled_noop(true);
    };
    let Some(space) = spaces
        .iter_mut()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(space_id.as_str()))
    else {
        return settled_noop(true);
    };
    let target_obj = match tab_id {
        Some(tid) => {
            let Some(tabs) = space.get_mut("tabs").and_then(Value::as_array_mut) else {
                return settled_noop(true);
            };
            let Some(tab) = tabs
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str()))
            else {
                return settled_noop(true);
            };
            tab.as_object_mut()
        }
        None => space.as_object_mut(),
    };
    let Some(obj) = target_obj else {
        return settled_noop(true);
    };
    let trimmed = name.trim();
    let unchanged = if trimmed.is_empty() {
        obj.get("name").is_none_or(Value::is_null)
    } else {
        obj.get("name").and_then(Value::as_str) == Some(trimmed)
    };
    if unchanged {
        return settled_noop(false);
    }
    if trimmed.is_empty() {
        obj.remove("name");
    } else {
        obj.insert(String::from("name"), Value::String(trimmed.to_owned()));
    }
    PureEditOutcome::Settled {
        obsolete: false,
        created_space_id: None,
        created_tab_id: None,
        created_pane_id: None,
        focused_pane_id: None,
        after: Some(doc),
    }
}

pub(super) fn rename_pane(
    mut doc: Value,
    space_id: &SpaceId,
    tab_id: &TabId,
    pane_id: &PaneId,
    name: &str,
) -> PureEditOutcome {
    let Some(tab_root) = find_tab_root_mut(&mut doc, space_id, tab_id) else {
        return settled_noop(true);
    };
    let Some(pane) = find_node_by_id_mut(tab_root, pane_id) else {
        return settled_noop(true);
    };
    let Some(obj) = pane.as_object_mut() else {
        return settled_noop(true);
    };
    let trimmed = name.trim();
    let unchanged = if trimmed.is_empty() {
        obj.get("title").is_none_or(Value::is_null)
    } else {
        obj.get("title").and_then(Value::as_str) == Some(trimmed)
    };
    if unchanged {
        return settled_noop(false);
    }
    if trimmed.is_empty() {
        obj.remove("title");
    } else {
        obj.insert(String::from("title"), Value::String(trimmed.to_owned()));
    }
    PureEditOutcome::Settled {
        obsolete: false,
        created_space_id: None,
        created_tab_id: None,
        created_pane_id: None,
        focused_pane_id: Some(pane_id.clone()),
        after: Some(doc),
    }
}

pub(super) fn move_tab(
    mut doc: Value,
    space_id: &SpaceId,
    tab_id: &TabId,
    index: usize,
) -> PureEditOutcome {
    let Some(spaces) = doc.get_mut("spaces").and_then(Value::as_array_mut) else {
        return settled_noop(true);
    };
    let Some(space) = spaces
        .iter_mut()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(space_id.as_str()))
    else {
        return settled_noop(true);
    };
    let Some(tabs) = space.get_mut("tabs").and_then(Value::as_array_mut) else {
        return settled_noop(true);
    };
    let Some(current_idx) = tabs
        .iter()
        .position(|t| t.get("id").and_then(Value::as_str) == Some(tab_id.as_str()))
    else {
        return settled_noop(true);
    };
    let target_idx = index.min(tabs.len().saturating_sub(1));
    if current_idx == target_idx {
        return settled_noop(false);
    }
    let tab = tabs.remove(current_idx);
    tabs.insert(target_idx, tab);
    PureEditOutcome::Settled {
        obsolete: false,
        created_space_id: None,
        created_tab_id: None,
        created_pane_id: None,
        focused_pane_id: None,
        after: Some(doc),
    }
}

pub(super) fn resize_split(
    mut doc: Value,
    space_id: &SpaceId,
    tab_id: &TabId,
    split_id: &SplitId,
    sizes: &[SplitChildSize],
) -> PureEditOutcome {
    let Some(tab_root) = find_tab_root_mut(&mut doc, space_id, tab_id) else {
        return settled_noop(true);
    };
    let Some(split) = find_node_by_id_mut(tab_root, split_id) else {
        return settled_noop(true);
    };
    let Some(children) = split.get_mut("children").and_then(Value::as_array_mut) else {
        return settled_noop(true);
    };
    let weights: BTreeMap<&str, f64> = sizes
        .iter()
        .filter(|s| s.weight.is_finite() && s.weight > 0.0)
        .map(|s| (s.id.as_str(), s.weight))
        .collect();
    let mut changed = false;
    for child in children.iter_mut() {
        let Some(cid) = child.get("id").and_then(Value::as_str) else {
            continue;
        };
        if let Some(&weight) = weights.get(cid)
            && let Some(num) = Number::from_f64(weight)
            && let Some(cobj) = child.as_object_mut()
        {
            let existing = cobj
                .get("size")
                .and_then(|s| s.get("weight"))
                .and_then(Value::as_f64);
            if existing.is_none_or(|prev| (prev - weight).abs() > 1e-6) {
                let size_entry = cobj
                    .entry(String::from("size"))
                    .or_insert_with(|| Value::Object(Map::new()));
                if !size_entry.is_object() {
                    *size_entry = Value::Object(Map::new());
                }
                if let Some(sobj) = size_entry.as_object_mut() {
                    sobj.insert(String::from("weight"), Value::Number(num));
                    changed = true;
                }
            }
        }
    }
    if !changed {
        return settled_noop(false);
    }
    PureEditOutcome::Settled {
        obsolete: false,
        created_space_id: None,
        created_tab_id: None,
        created_pane_id: None,
        focused_pane_id: None,
        after: Some(doc),
    }
}

pub(super) fn move_pane(
    mut doc: Value,
    id: Option<&LayoutIntentId>,
    space_id: &SpaceId,
    tab_id: &TabId,
    pane_id: &PaneId,
    target: &MovePaneTarget,
) -> PureEditOutcome {
    let Some(tab_root) = find_tab_root_mut(&mut doc, space_id, tab_id) else {
        return settled_noop(true);
    };
    if target.pane_id == *pane_id {
        return settled_noop(false);
    }
    if target.zone == MovePaneZone::Center {
        if !swap_panes(tab_root, pane_id, &target.pane_id) {
            return settled_noop(true);
        }
    } else {
        let Some(extracted) = remove_node_from_tree(tab_root, pane_id) else {
            return settled_noop(true);
        };
        let direction = match target.zone {
            MovePaneZone::Left => SplitDirection::Left,
            MovePaneZone::Right | MovePaneZone::Center => SplitDirection::Right,
            MovePaneZone::Top => SplitDirection::Up,
            MovePaneZone::Bottom => SplitDirection::Down,
        };
        let group_id = id.map_or_else(
            || format!("g_move_{pane_id}").parse().ok(),
            |u| layout_ids(u).map(|ids| ids.group_id),
        );
        let Some(group_id) = group_id else {
            return settled_noop(true);
        };
        let inserted = if target.pane_id.as_str() == "root" {
            let prev_root = tab_root.clone();
            let children = if direction.inserts_before() {
                vec![extracted, prev_root]
            } else {
                vec![prev_root, extracted]
            };
            *tab_root = make_split_node(&group_id, direction.axis().as_doc_type(), children);
            true
        } else {
            split_pane_in_tree(tab_root, &target.pane_id, extracted, direction, &group_id)
        };
        if !inserted {
            return settled_noop(true);
        }
    }
    PureEditOutcome::Settled {
        obsolete: false,
        created_space_id: None,
        created_tab_id: None,
        created_pane_id: None,
        focused_pane_id: Some(pane_id.clone()),
        after: Some(doc),
    }
}

pub(super) fn reorder_spaces(mut doc: Value, order: &[SpaceId]) -> PureEditOutcome {
    let Some(spaces) = doc.get_mut("spaces").and_then(Value::as_array_mut) else {
        return settled_noop(true);
    };
    let before_ids: Vec<SpaceId> = spaces
        .iter()
        .filter_map(|s| s.get("id")?.as_str()?.parse().ok())
        .collect();
    let mut rank: BTreeMap<SpaceId, usize> = BTreeMap::new();
    for (idx, id) in order.iter().enumerate() {
        rank.entry(id.clone()).or_insert(idx);
    }
    spaces.sort_by_key(|s| {
        s.get("id")
            .and_then(Value::as_str)
            .and_then(|id| rank.get(id).copied())
            .unwrap_or(usize::MAX)
    });
    let after_ids: Vec<SpaceId> = spaces
        .iter()
        .filter_map(|s| s.get("id")?.as_str()?.parse().ok())
        .collect();
    if before_ids == after_ids {
        return settled_noop(false);
    }
    PureEditOutcome::Settled {
        obsolete: false,
        created_space_id: None,
        created_tab_id: None,
        created_pane_id: None,
        focused_pane_id: None,
        after: Some(doc),
    }
}
