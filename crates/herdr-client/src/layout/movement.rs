use super::{
    GroupId, HashSet, LayoutIntentId, MAX_NODE_ID_LENGTH, Map, MovePaneTarget, MovePaneZone,
    PaneId, Value, find_block_by_id, is_split_type, layout_ids, node_id, node_type,
    positive_weight, with_slot_size, with_target_weight, with_weight,
};

// --- Pure `move-pane` reducer matching `contexts/layout/src/move-pane.ts` ---

pub(super) enum MovePaneOutcome {
    Updated(Value),
    Noop,
    Obsolete,
}

fn split_type_for_zone(zone: MovePaneZone) -> &'static str {
    match zone {
        MovePaneZone::Left | MovePaneZone::Right => "row",
        MovePaneZone::Top | MovePaneZone::Bottom | MovePaneZone::Center => "column",
    }
}

fn is_before_zone(zone: MovePaneZone) -> bool {
    matches!(zone, MovePaneZone::Left | MovePaneZone::Top)
}

fn collect_ids(node: &Value, into: &mut HashSet<String>) {
    if let Some(id) = node_id(node) {
        into.insert(id.to_owned());
    }
    if is_split_type(node_type(node))
        && let Some(children) = node
            .as_object()
            .and_then(|o| o.get("children"))
            .and_then(Value::as_array)
    {
        for child in children {
            collect_ids(child, into);
        }
    }
}

fn resolve_group_id(
    root: &Value,
    intent_id: Option<&LayoutIntentId>,
    fallback_base: &str,
) -> Option<GroupId> {
    if let Some(id) = intent_id {
        return Some(layout_ids(id)?.group_id);
    }
    let mut existing = HashSet::new();
    collect_ids(root, &mut existing);
    let base: String = fallback_base
        .chars()
        .take(MAX_NODE_ID_LENGTH - 12)
        .collect();
    if !existing.contains(&base) {
        return base.parse().ok();
    }
    let mut suffix = 2u64;
    loop {
        let candidate = format!("{base}-{suffix}");
        if !existing.contains(&candidate) {
            return candidate.parse().ok();
        }
        suffix += 1;
    }
}

fn swap_blocks(node: &Value, source: &Value, target: &Value) -> Value {
    let src_id = node_id(source);
    let tgt_id = node_id(target);
    if node_type(node) == Some("block") {
        if node_id(node) == src_id {
            return with_slot_size(target.clone(), source);
        }
        if node_id(node) == tgt_id {
            return with_slot_size(source.clone(), target);
        }
        return node.clone();
    }
    if !is_split_type(node_type(node)) {
        return node.clone();
    }
    let mut next = node.clone();
    if let Some(children) = next
        .as_object_mut()
        .and_then(|o| o.get_mut("children"))
        .and_then(Value::as_array_mut)
    {
        for child in children.iter_mut() {
            *child = swap_blocks(child, source, target);
        }
    }
    next
}

fn is_adjacent_sibling_noop(
    node: &Value,
    source_id: &PaneId,
    target_id: &PaneId,
    split_type: &str,
    insert_before: bool,
) -> bool {
    if !is_split_type(node_type(node)) {
        return false;
    }
    let Some(children) = node
        .as_object()
        .and_then(|o| o.get("children"))
        .and_then(Value::as_array)
    else {
        return false;
    };
    if node_type(node) == Some(split_type) {
        let src_idx = children
            .iter()
            .position(|c| node_type(c) == Some("block") && node_id(c) == Some(source_id.as_str()));
        let tgt_idx = children
            .iter()
            .position(|c| node_type(c) == Some("block") && node_id(c) == Some(target_id.as_str()));
        if let (Some(si), Some(ti)) = (src_idx, tgt_idx) {
            return if insert_before {
                si + 1 == ti
            } else {
                ti + 1 == si
            };
        }
    }
    children.iter().any(|child| {
        is_adjacent_sibling_noop(child, source_id, target_id, split_type, insert_before)
    })
}

enum RemoveBlockResult {
    NotFound,
    RemovedSelf,
    Updated(Value),
}

fn remove_block(node: &Value, pane_id: &PaneId) -> RemoveBlockResult {
    if node_type(node) == Some("block") {
        return if node_id(node) == Some(pane_id.as_str()) {
            RemoveBlockResult::RemovedSelf
        } else {
            RemoveBlockResult::NotFound
        };
    }
    if !is_split_type(node_type(node)) {
        return RemoveBlockResult::NotFound;
    }
    let Some(children) = node
        .as_object()
        .and_then(|o| o.get("children"))
        .and_then(Value::as_array)
    else {
        return RemoveBlockResult::NotFound;
    };

    for (idx, child) in children.iter().enumerate() {
        match remove_block(child, pane_id) {
            RemoveBlockResult::NotFound => {}
            RemoveBlockResult::RemovedSelf => {
                let mut next_children = children.clone();
                next_children.remove(idx);
                if next_children.len() <= 1 {
                    return match next_children.pop() {
                        Some(only) => RemoveBlockResult::Updated(with_slot_size(only, node)),
                        None => RemoveBlockResult::RemovedSelf,
                    };
                }
                let mut updated = node.clone();
                if let Some(obj) = updated.as_object_mut() {
                    obj.insert("children".into(), Value::Array(next_children));
                }
                return RemoveBlockResult::Updated(updated);
            }
            RemoveBlockResult::Updated(new_child) => {
                let mut next_children = children.clone();
                if let Some(slot) = next_children.get_mut(idx) {
                    *slot = new_child;
                }
                let mut updated = node.clone();
                if let Some(obj) = updated.as_object_mut() {
                    obj.insert("children".into(), Value::Array(next_children));
                }
                return RemoveBlockResult::Updated(updated);
            }
        }
    }
    RemoveBlockResult::NotFound
}

fn wrap_pair(
    group_id: &GroupId,
    split_type: &str,
    source_block: &Value,
    target_block: &Value,
    insert_before: bool,
) -> Value {
    let source_child = with_weight(source_block.clone(), 1.0);
    let target_child = with_weight(target_block.clone(), 1.0);
    let children = if insert_before {
        vec![source_child, target_child]
    } else {
        vec![target_child, source_child]
    };
    let mut group = Map::new();
    group.insert("id".into(), Value::String(group_id.to_string()));
    group.insert("type".into(), Value::String(split_type.to_owned()));
    if let Some(sz) = target_block.as_object().and_then(|o| o.get("size")) {
        group.insert("size".into(), sz.clone());
    }
    group.insert("children".into(), Value::Array(children));
    Value::Object(group)
}

fn insert_beside_target(
    node: &Value,
    source_block: &Value,
    target_id: &PaneId,
    split_type: &str,
    insert_before: bool,
    group_id: &GroupId,
) -> Option<Value> {
    if node_type(node) == Some("block") {
        return (node_id(node) == Some(target_id.as_str()))
            .then(|| wrap_pair(group_id, split_type, source_block, node, insert_before));
    }
    if !is_split_type(node_type(node)) {
        return None;
    }
    let children = node.as_object()?.get("children")?.as_array()?;

    if let Some((direct_idx, target)) = children
        .iter()
        .enumerate()
        .find(|(_, c)| node_type(c) == Some("block") && node_id(c) == Some(target_id.as_str()))
    {
        let mut next_children = children.clone();
        if node_type(node) == Some(split_type) {
            let half = positive_weight(target) / 2.0;
            let next_source = with_weight(source_block.clone(), half);
            let next_target = with_target_weight(target.clone(), half);
            let pair = if insert_before {
                [next_source, next_target]
            } else {
                [next_target, next_source]
            };
            next_children.splice(direct_idx..=direct_idx, pair);
        } else {
            let wrapped = wrap_pair(group_id, split_type, source_block, target, insert_before);
            if let Some(slot) = next_children.get_mut(direct_idx) {
                *slot = wrapped;
            }
        }
        let mut updated = node.clone();
        if let Some(obj) = updated.as_object_mut() {
            obj.insert("children".into(), Value::Array(next_children));
        }
        return Some(updated);
    }

    for (idx, child) in children.iter().enumerate() {
        if let Some(updated_child) = insert_beside_target(
            child,
            source_block,
            target_id,
            split_type,
            insert_before,
            group_id,
        ) {
            let mut next_children = children.clone();
            if let Some(slot) = next_children.get_mut(idx) {
                *slot = updated_child;
            }
            let mut updated = node.clone();
            if let Some(obj) = updated.as_object_mut() {
                obj.insert("children".into(), Value::Array(next_children));
            }
            return Some(updated);
        }
    }
    None
}

fn apply_outer_move(
    root: &Value,
    source_block: &Value,
    zone: MovePaneZone,
    intent_id: Option<&LayoutIntentId>,
) -> MovePaneOutcome {
    let split_type = split_type_for_zone(zone);
    let insert_before = is_before_zone(zone);
    let src_id = node_id(source_block).unwrap_or("");
    if node_type(root) == Some("block") {
        return MovePaneOutcome::Noop;
    }
    if node_type(root) == Some(split_type)
        && let Some(children) = root
            .as_object()
            .and_then(|o| o.get("children"))
            .and_then(Value::as_array)
        && !children.is_empty()
    {
        let boundary = if insert_before {
            children.first()
        } else {
            children.last()
        };
        if let Some(b) = boundary
            && node_type(b) == Some("block")
            && node_id(b) == Some(src_id)
        {
            return MovePaneOutcome::Noop;
        }
    }

    let Ok(source) = src_id.parse() else {
        return MovePaneOutcome::Obsolete;
    };
    let reduced = match remove_block(root, &source) {
        RemoveBlockResult::NotFound => return MovePaneOutcome::Obsolete,
        RemoveBlockResult::RemovedSelf => return MovePaneOutcome::Noop,
        RemoveBlockResult::Updated(r) => r,
    };

    if node_type(&reduced) == Some(split_type)
        && let Some(children) = reduced
            .as_object()
            .and_then(|o| o.get("children"))
            .and_then(Value::as_array)
        && !children.is_empty()
    {
        let total: f64 = children.iter().map(positive_weight).sum();
        let inserted = with_weight(
            source_block.clone(),
            total / u32::try_from(children.len()).map_or(f64::from(u32::MAX), f64::from),
        );
        let mut next_children = children.clone();
        if insert_before {
            next_children.insert(0, inserted);
        } else {
            next_children.push(inserted);
        }
        let mut updated = reduced;
        if let Some(obj) = updated.as_object_mut() {
            obj.insert("children".into(), Value::Array(next_children));
        }
        return MovePaneOutcome::Updated(updated);
    }

    let Some(group_id) =
        resolve_group_id(root, intent_id, &format!("g-{split_type}-root-{src_id}"))
    else {
        return MovePaneOutcome::Obsolete;
    };
    let next_source = with_weight(source_block.clone(), 1.0);
    let next_reduced = with_weight(reduced, 1.0);
    let children = if insert_before {
        vec![next_source, next_reduced]
    } else {
        vec![next_reduced, next_source]
    };
    let mut group = Map::new();
    group.insert("id".into(), Value::String(group_id.into_inner()));
    group.insert("type".into(), Value::String(split_type.to_owned()));
    group.insert("children".into(), Value::Array(children));
    MovePaneOutcome::Updated(Value::Object(group))
}

pub(super) fn apply_move_pane(
    root: &Value,
    pane_id: &PaneId,
    target: &MovePaneTarget,
    intent_id: Option<&LayoutIntentId>,
) -> MovePaneOutcome {
    if target.pane_id.as_str() == "root" {
        if target.zone == MovePaneZone::Center {
            return MovePaneOutcome::Obsolete;
        }
        let Some(source_block) = find_block_by_id(root, pane_id).cloned() else {
            return MovePaneOutcome::Obsolete;
        };
        return apply_outer_move(root, &source_block, target.zone, intent_id);
    }

    let Some(source_block) = find_block_by_id(root, pane_id).cloned() else {
        return MovePaneOutcome::Obsolete;
    };
    if pane_id == &target.pane_id {
        return MovePaneOutcome::Noop;
    }
    let Some(target_block) = find_block_by_id(root, &target.pane_id).cloned() else {
        return MovePaneOutcome::Obsolete;
    };

    if target.zone == MovePaneZone::Center {
        return MovePaneOutcome::Updated(swap_blocks(root, &source_block, &target_block));
    }

    let split_type = split_type_for_zone(target.zone);
    let insert_before = is_before_zone(target.zone);
    if is_adjacent_sibling_noop(root, pane_id, &target.pane_id, split_type, insert_before) {
        return MovePaneOutcome::Noop;
    }

    let reduced = match remove_block(root, pane_id) {
        RemoveBlockResult::Updated(r) => r,
        RemoveBlockResult::NotFound | RemoveBlockResult::RemovedSelf => {
            return MovePaneOutcome::Obsolete;
        }
    };
    let Some(group_id) = resolve_group_id(
        root,
        intent_id,
        &format!("g-{split_type}-{}-{pane_id}", target.pane_id),
    ) else {
        return MovePaneOutcome::Obsolete;
    };
    match insert_beside_target(
        &reduced,
        &source_block,
        &target.pane_id,
        split_type,
        insert_before,
        &group_id,
    ) {
        Some(inserted) => MovePaneOutcome::Updated(inserted),
        None => MovePaneOutcome::Obsolete,
    }
}
