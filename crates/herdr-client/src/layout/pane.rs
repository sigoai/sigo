use super::{
    EditState, GroupId, Map, PaneId, SpaceId, SplitChildSize, SplitDirection, SplitId, TabId,
    Value, find_block_by_id, find_tab_root, is_split_type, json_number, node_id, node_type,
    node_weight,
};

fn make_size_weight(weight: f64) -> Value {
    let mut sz = Map::new();
    sz.insert("weight".into(), json_number(weight));
    Value::Object(sz)
}

pub(super) fn with_weight(mut node: Value, weight: f64) -> Value {
    if let Some(obj) = node.as_object_mut() {
        obj.insert("size".into(), make_size_weight(weight));
    }
    node
}

pub(super) fn with_target_weight(mut node: Value, weight: f64) -> Value {
    if let Some(obj) = node.as_object_mut() {
        if let Some(size_obj) = obj.get_mut("size").and_then(Value::as_object_mut) {
            size_obj.insert("weight".into(), json_number(weight));
        } else {
            obj.insert("size".into(), make_size_weight(weight));
        }
    }
    node
}

pub(super) fn with_slot_size(mut node: Value, slot: &Value) -> Value {
    let slot_size = slot.as_object().and_then(|o| o.get("size")).cloned();
    if let Some(obj) = node.as_object_mut() {
        match slot_size {
            Some(sz) => {
                obj.insert("size".into(), sz);
            }
            None => {
                obj.shift_remove("size");
            }
        }
    }
    node
}

pub(super) fn split_tab_pane(
    doc: &mut Value,
    (space_id, tab_id, pane_id): (&SpaceId, &TabId, &PaneId),
    group_id: GroupId,
    direction: SplitDirection,
    next_pane: Value,
) -> EditState {
    let Some(root) = find_tab_root(doc, space_id, tab_id) else {
        return EditState::Obsolete;
    };
    if node_id(&next_pane)
        .and_then(|id| id.parse().ok())
        .is_some_and(|id| find_block_by_id(root, &id).is_some())
    {
        return EditState::Noop;
    }
    edit_tab_root_pane(
        doc,
        space_id,
        tab_id,
        pane_id,
        &PaneOp::Split {
            group_id,
            direction,
            next_pane,
        },
    )
}

pub(super) fn find_tab_mut<'a>(
    doc: &'a mut Value,
    space_id: &SpaceId,
    tab_id: &TabId,
) -> Option<&'a mut Value> {
    let spaces = doc.as_object_mut()?.get_mut("spaces")?.as_array_mut()?;
    let space = spaces
        .iter_mut()
        .find(|s| node_id(s) == Some(space_id.as_str()))?;
    let tabs = space.as_object_mut()?.get_mut("tabs")?.as_array_mut()?;
    tabs.iter_mut()
        .find(|t| node_id(t) == Some(tab_id.as_str()))
}

pub(super) enum PaneOp {
    Close,
    Split {
        group_id: GroupId,
        direction: SplitDirection,
        next_pane: Value,
    },
}

pub(super) fn edit_tab_root_pane(
    doc: &mut Value,
    space_id: &SpaceId,
    tab_id: &TabId,
    pane_id: &PaneId,
    op: &PaneOp,
) -> EditState {
    let Some(spaces) = doc
        .as_object_mut()
        .and_then(|o| o.get_mut("spaces"))
        .and_then(Value::as_array_mut)
    else {
        return EditState::Obsolete;
    };
    let Some(space_idx) = spaces
        .iter()
        .position(|s| node_id(s) == Some(space_id.as_str()))
    else {
        return EditState::Obsolete;
    };
    let remove_space = {
        let Some(tabs) = spaces
            .get_mut(space_idx)
            .and_then(Value::as_object_mut)
            .and_then(|o| o.get_mut("tabs"))
            .and_then(Value::as_array_mut)
        else {
            return EditState::Obsolete;
        };
        let Some(tab_idx) = tabs
            .iter()
            .position(|t| node_id(t) == Some(tab_id.as_str()))
        else {
            return EditState::Obsolete;
        };
        let root_val = tabs
            .get_mut(tab_idx)
            .and_then(Value::as_object_mut)
            .and_then(|o| o.get_mut("root"));
        let Some(root_ref) = root_val else {
            return EditState::Obsolete;
        };
        match edit_pane_node(root_ref, pane_id, op) {
            PaneEditResult::NotFound => return EditState::Obsolete,
            PaneEditResult::Replaced => false,
            PaneEditResult::RemovedSelf => {
                tabs.remove(tab_idx);
                tabs.is_empty()
            }
        }
    };
    if remove_space {
        spaces.remove(space_idx);
    }
    EditState::Updated
}

enum PaneEditResult {
    NotFound,
    Replaced,
    RemovedSelf,
}

fn edit_pane_node(node: &mut Value, target_pane_id: &PaneId, op: &PaneOp) -> PaneEditResult {
    if node_type(node) == Some("block") && node_id(node) == Some(target_pane_id.as_str()) {
        return match op {
            PaneOp::Close => PaneEditResult::RemovedSelf,
            PaneOp::Split {
                group_id,
                direction,
                next_pane,
            } => {
                let weight = node_weight(node);
                let original = node.clone();
                let mut sibling = next_pane.clone();
                if let Some(w) = weight
                    && let Some(sib_obj) = sibling.as_object_mut()
                {
                    sib_obj.insert("size".into(), make_size_weight(w));
                }
                let mut group = Map::new();
                group.insert("id".into(), Value::String(group_id.to_string()));
                group.insert(
                    "type".into(),
                    Value::String(
                        match direction {
                            SplitDirection::Right | SplitDirection::Left => "row",
                            SplitDirection::Down | SplitDirection::Up => "column",
                        }
                        .into(),
                    ),
                );
                if let Some(w) = weight {
                    group.insert("size".into(), make_size_weight(w));
                }
                let children = match direction {
                    SplitDirection::Right | SplitDirection::Down => vec![original, sibling],
                    SplitDirection::Left | SplitDirection::Up => vec![sibling, original],
                };
                group.insert("children".into(), Value::Array(children));
                *node = Value::Object(group);
                PaneEditResult::Replaced
            }
        };
    }

    if !is_split_type(node_type(node)) {
        return PaneEditResult::NotFound;
    }
    let Some(children) = node
        .as_object_mut()
        .and_then(|o| o.get_mut("children"))
        .and_then(Value::as_array_mut)
    else {
        return PaneEditResult::NotFound;
    };

    for idx in 0..children.len() {
        let Some(child) = children.get_mut(idx) else {
            break;
        };
        match edit_pane_node(child, target_pane_id, op) {
            PaneEditResult::NotFound => {}
            PaneEditResult::Replaced => return PaneEditResult::Replaced,
            PaneEditResult::RemovedSelf => {
                children.remove(idx);
                return if children.is_empty() {
                    PaneEditResult::RemovedSelf
                } else {
                    PaneEditResult::Replaced
                };
            }
        }
    }
    PaneEditResult::NotFound
}

pub(super) fn resize_split_in_place(
    node: &mut Value,
    split_id: &SplitId,
    sizes: &[SplitChildSize],
) -> EditState {
    if !is_split_type(node_type(node)) {
        return EditState::Obsolete;
    }
    let is_target = node_id(node) == Some(split_id.as_str());
    let Some(children) = node
        .as_object_mut()
        .and_then(|o| o.get_mut("children"))
        .and_then(Value::as_array_mut)
    else {
        return EditState::Obsolete;
    };

    if is_target {
        if children.len() != sizes.len()
            || children
                .iter()
                .zip(sizes.iter())
                .any(|(child, sz)| node_id(child) != Some(sz.id.as_str()))
        {
            return EditState::Obsolete;
        }
        if children
            .iter()
            .zip(sizes.iter())
            .all(|(child, sz)| node_weight(child) == Some(sz.weight))
        {
            return EditState::Noop;
        }
        for (child, sz) in children.iter_mut().zip(sizes.iter()) {
            if let Some(cobj) = child.as_object_mut() {
                if let Some(size_obj) = cobj.get_mut("size").and_then(Value::as_object_mut) {
                    size_obj.insert("weight".into(), json_number(sz.weight));
                } else {
                    cobj.insert("size".into(), make_size_weight(sz.weight));
                }
            }
        }
        return EditState::Updated;
    }

    for child in children.iter_mut() {
        let res = resize_split_in_place(child, split_id, sizes);
        if res != EditState::Obsolete {
            return res;
        }
    }
    EditState::Obsolete
}
