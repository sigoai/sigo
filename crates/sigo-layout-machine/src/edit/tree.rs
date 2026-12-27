//! Local tree edits on an order-preserving document.

use super::close_tab_in_doc;
use alloc::format;
use alloc::string::String;
use alloc::vec;
use serde_json::Value;
use sigo_types::id::{GroupId, PaneId, SpaceId, TabId};

use super::blocks::make_split_node;
use crate::model::SplitDirection;

pub(super) fn find_tab_root<'a>(
    doc: &'a Value,
    space_id: &SpaceId,
    tab_id: &TabId,
) -> Option<&'a Value> {
    let spaces = doc.get("spaces")?.as_array()?;
    let space = spaces
        .iter()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(space_id.as_str()))?;
    let tabs = space.get("tabs")?.as_array()?;
    let tab = tabs
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(tab_id.as_str()))?;
    tab.get("root")
}

pub(super) fn find_tab_root_mut<'a>(
    doc: &'a mut Value,
    space_id: &SpaceId,
    tab_id: &TabId,
) -> Option<&'a mut Value> {
    let spaces = doc.get_mut("spaces")?.as_array_mut()?;
    let space = spaces
        .iter_mut()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(space_id.as_str()))?;
    let tabs = space.get_mut("tabs")?.as_array_mut()?;
    let tab = tabs
        .iter_mut()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(tab_id.as_str()))?;
    tab.get_mut("root")
}

pub(super) fn find_node_by_id<'a>(node: &'a Value, id: &PaneId) -> Option<&'a Value> {
    if node.get("id").and_then(Value::as_str) == Some(id.as_ref()) {
        return Some(node);
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            if let Some(found) = find_node_by_id(child, id) {
                return Some(found);
            }
        }
    }
    None
}

pub(super) fn find_node_by_id_mut<'a>(
    node: &'a mut Value,
    id: &impl AsRef<str>,
) -> Option<&'a mut Value> {
    if node.get("id").and_then(Value::as_str) == Some(id.as_ref()) {
        return Some(node);
    }
    if let Some(children) = node.get_mut("children").and_then(Value::as_array_mut) {
        for child in children {
            if let Some(found) = find_node_by_id_mut(child, id) {
                return Some(found);
            }
        }
    }
    None
}

pub(super) fn find_file_pane_id(node: &Value, path: &str) -> Option<PaneId> {
    if node.get("type").and_then(Value::as_str) == Some("block")
        && node
            .get("content")
            .and_then(|c| c.get("file"))
            .and_then(|f| f.get("path"))
            .and_then(Value::as_str)
            == Some(path)
    {
        return node.get("id")?.as_str()?.parse().ok();
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            if let Some(found) = find_file_pane_id(child, path) {
                return Some(found);
            }
        }
    }
    None
}

pub(super) fn split_pane_in_tree(
    node: &mut Value,
    target_pane_id: &PaneId,
    new_block: Value,
    direction: SplitDirection,
    group_id: &GroupId,
) -> bool {
    let desired_type = direction.axis().as_doc_type();
    if node.get("id").and_then(Value::as_str) == Some(target_pane_id.as_str()) {
        let mut existing = node.clone();
        let parent_size = existing.as_object_mut().and_then(|obj| obj.remove("size"));
        let children = if direction.inserts_before() {
            vec![new_block, existing]
        } else {
            vec![existing, new_block]
        };
        let mut split = make_split_node(group_id, desired_type, children);
        if let (Some(sz), Some(obj)) = (parent_size, split.as_object_mut()) {
            obj.insert(String::from("size"), sz);
        }
        *node = split;
        return true;
    }

    let is_same_axis = node.get("type").and_then(Value::as_str) == Some(desired_type);
    if let Some(children) = node.get_mut("children").and_then(Value::as_array_mut) {
        if is_same_axis
            && let Some(pos) = children
                .iter()
                .position(|c| c.get("id").and_then(Value::as_str) == Some(target_pane_id.as_str()))
        {
            let insert_at = if direction.inserts_before() {
                pos
            } else {
                pos + 1
            };
            children.insert(insert_at, new_block);
            return true;
        }
        for child in children.iter_mut() {
            if split_pane_in_tree(
                child,
                target_pane_id,
                new_block.clone(),
                direction,
                group_id,
            ) {
                return true;
            }
        }
    }
    false
}

pub(super) fn remove_node_from_tree(node: &mut Value, target_id: &PaneId) -> Option<Value> {
    let children = node.get_mut("children")?.as_array_mut()?;
    if let Some(pos) = children
        .iter()
        .position(|c| c.get("id").and_then(Value::as_str) == Some(target_id.as_str()))
    {
        let removed = children.remove(pos);
        if children.len() == 1
            && let Some(mut only) = children.pop()
        {
            if let Some(parent_size) = node.as_object_mut().and_then(|o| o.remove("size"))
                && let Some(o) = only.as_object_mut()
            {
                o.insert(String::from("size"), parent_size);
            }
            *node = only;
        }
        return Some(removed);
    }
    for child in children.iter_mut() {
        if let Some(removed) = remove_node_from_tree(child, target_id) {
            return Some(removed);
        }
    }
    None
}

pub(super) fn swap_panes(root: &mut Value, a_id: &PaneId, b_id: &PaneId) -> bool {
    let Some(a_clone) = find_node_by_id(root, a_id).cloned() else {
        return false;
    };
    let Some(b_clone) = find_node_by_id(root, b_id).cloned() else {
        return false;
    };
    let mut a_no_size = a_clone;
    let mut b_no_size = b_clone;
    let a_size = a_no_size.as_object_mut().and_then(|o| o.remove("size"));
    let b_size = b_no_size.as_object_mut().and_then(|o| o.remove("size"));
    if let (Some(sz), Some(o)) = (a_size, b_no_size.as_object_mut()) {
        o.insert(String::from("size"), sz);
    }
    if let (Some(sz), Some(o)) = (b_size, a_no_size.as_object_mut()) {
        o.insert(String::from("size"), sz);
    }
    let sentinel = format!("__swap_tmp_{a_id}");
    if let Some(slot_a) = find_node_by_id_mut(root, a_id)
        && let Some(o) = slot_a.as_object_mut()
    {
        o.insert(String::from("id"), Value::String(sentinel.clone()));
    }
    if let Some(slot_b) = find_node_by_id_mut(root, b_id) {
        *slot_b = a_no_size;
    }
    if let Some(slot_a) = find_node_by_id_mut(root, &sentinel) {
        *slot_a = b_no_size;
    }
    true
}

/// The provisional sibling inherits the source weight and has no terminal until receipt.
pub(crate) fn preview_split(
    doc: &mut Value,
    space: &SpaceId,
    tab: &TabId,
    source: &PaneId,
    predicted: &PaneId,
    group: &GroupId,
    direction: SplitDirection,
) -> bool {
    let Some(node) =
        find_tab_root_mut(doc, space, tab).and_then(|root| find_node_by_id_mut(root, source))
    else {
        return false;
    };
    let mut waiting = serde_json::json!({"id": predicted, "type": "block"});
    let weight = node.pointer("/size/weight").and_then(Value::as_f64);
    if let Some(weight) = weight
        && let Some(block) = waiting.as_object_mut()
    {
        block.insert(String::from("size"), serde_json::json!({"weight": weight}));
    }
    let original = core::mem::take(node);
    let children = if direction.inserts_before() {
        vec![waiting, original]
    } else {
        vec![original, waiting]
    };
    *node = make_split_node(group, direction.axis().as_doc_type(), children);
    if let Some(weight) = weight
        && let Some(split) = node.as_object_mut()
    {
        split.insert(String::from("size"), serde_json::json!({"weight": weight}));
    }
    true
}

/// Match the Host's close projection, including single-child groups and empty ancestors.
pub(crate) fn preview_close(doc: &mut Value, space: &SpaceId, tab: &TabId, pane: &PaneId) -> bool {
    fn remove(node: &mut Value, pane: &PaneId) -> Option<bool> {
        if node.get("id").and_then(Value::as_str) == Some(pane.as_str()) {
            return Some(true);
        }
        let children = node.get_mut("children")?.as_array_mut()?;
        for index in 0..children.len() {
            if let Some(removed) = remove(children.get_mut(index)?, pane) {
                if removed {
                    children.remove(index);
                }
                return Some(children.is_empty());
            }
        }
        None
    }
    let Some(root) = find_tab_root_mut(doc, space, tab) else {
        return false;
    };
    match remove(root, pane) {
        Some(true) => close_tab_in_doc(doc, space, tab),
        Some(false) => true,
        None => false,
    }
}
