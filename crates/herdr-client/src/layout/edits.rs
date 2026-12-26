use super::{
    EditState, HashMap, HashSet, LayoutIntent, MovePaneOutcome, PaneId, PaneOp, SpaceId, Value,
    apply_move_pane, edit_tab_root_pane, find_tab_mut, is_file_pane_node, is_terminal_pane_node,
    layout_ids, make_pane, node_id, resize_split_in_place, split_tab_pane,
};

pub(super) fn apply_non_create_intent_in_place(
    doc: &mut Value,
    intent: &LayoutIntent,
) -> EditState {
    match intent {
        LayoutIntent::ReorderSpaces { order } => reorder_spaces_in_place(doc, order),
        LayoutIntent::Rename {
            space_id,
            tab_id: None,
            name,
        } => {
            let Some(spaces) = doc
                .as_object_mut()
                .and_then(|o| o.get_mut("spaces"))
                .and_then(Value::as_array_mut)
            else {
                return EditState::Obsolete;
            };
            let Some(space) = spaces
                .iter_mut()
                .find(|s| node_id(s) == Some(space_id.as_str()))
            else {
                return EditState::Obsolete;
            };
            let Some(obj) = space.as_object_mut() else {
                return EditState::Obsolete;
            };
            if obj.get("name").and_then(Value::as_str) == Some(name.as_str()) {
                return EditState::Noop;
            }
            obj.insert("name".into(), Value::String(name.clone()));
            EditState::Updated
        }
        LayoutIntent::Rename {
            space_id,
            tab_id: Some(tab_id),
            name,
        } => {
            let Some(tab) = find_tab_mut(doc, space_id, tab_id) else {
                return EditState::Obsolete;
            };
            let Some(obj) = tab.as_object_mut() else {
                return EditState::Obsolete;
            };
            if obj.get("name").and_then(Value::as_str) == Some(name.as_str()) {
                return EditState::Noop;
            }
            obj.insert("name".into(), Value::String(name.clone()));
            EditState::Updated
        }
        LayoutIntent::RenamePane {
            space_id,
            tab_id,
            pane_id,
            name,
        } => {
            let Some(tab) = find_tab_mut(doc, space_id, tab_id) else {
                return EditState::Obsolete;
            };
            let Some(root) = tab.as_object_mut().and_then(|o| o.get_mut("root")) else {
                return EditState::Obsolete;
            };
            rename_pane_node(root, pane_id, name).unwrap_or(EditState::Obsolete)
        }
        LayoutIntent::CloseTab {
            space_id, tab_id, ..
        } => {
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
                tabs.remove(tab_idx);
                tabs.is_empty()
            };
            if remove_space {
                spaces.remove(space_idx);
            }
            EditState::Updated
        }
        LayoutIntent::MoveTab {
            space_id,
            tab_id,
            index,
        } => {
            let Some(spaces) = doc
                .as_object_mut()
                .and_then(|o| o.get_mut("spaces"))
                .and_then(Value::as_array_mut)
            else {
                return EditState::Obsolete;
            };
            let Some(space) = spaces
                .iter_mut()
                .find(|s| node_id(s) == Some(space_id.as_str()))
            else {
                return EditState::Obsolete;
            };
            let Some(tabs) = space
                .as_object_mut()
                .and_then(|o| o.get_mut("tabs"))
                .and_then(Value::as_array_mut)
            else {
                return EditState::Obsolete;
            };
            let Some(from) = tabs
                .iter()
                .position(|t| node_id(t) == Some(tab_id.as_str()))
            else {
                return EditState::Obsolete;
            };
            let to = (*index).min(tabs.len().saturating_sub(1));
            if from == to {
                return EditState::Noop;
            }
            let tab = tabs.remove(from);
            tabs.insert(to, tab);
            EditState::Updated
        }
        LayoutIntent::ResizeSplit {
            space_id,
            tab_id,
            split_id,
            sizes,
        } => {
            let Some(tab) = find_tab_mut(doc, space_id, tab_id) else {
                return EditState::Obsolete;
            };
            let Some(root) = tab.as_object_mut().and_then(|o| o.get_mut("root")) else {
                return EditState::Obsolete;
            };
            resize_split_in_place(root, split_id, sizes)
        }
        LayoutIntent::MovePane {
            id,
            space_id,
            tab_id,
            pane_id,
            target,
        } => {
            let Some(tab) = find_tab_mut(doc, space_id, tab_id) else {
                return EditState::Obsolete;
            };
            let Some(root) = tab.as_object_mut().and_then(|o| o.get_mut("root")) else {
                return EditState::Obsolete;
            };
            match apply_move_pane(root, pane_id, target, id.as_ref()) {
                MovePaneOutcome::Updated(next_root) => {
                    *root = next_root;
                    EditState::Updated
                }
                MovePaneOutcome::Noop => EditState::Noop,
                MovePaneOutcome::Obsolete => EditState::Obsolete,
            }
        }
        LayoutIntent::SplitPane {
            id,
            space_id,
            tab_id,
            pane_id,
            terminal,
            direction,
            title,
        } => {
            let Some(ids) = layout_ids(id) else {
                return EditState::Obsolete;
            };
            split_tab_pane(
                doc,
                (space_id, tab_id, pane_id),
                ids.group_id,
                *direction,
                make_pane(&ids.pane_id, terminal.as_str(), title.as_deref()),
            )
        }
        LayoutIntent::ClosePane {
            space_id,
            tab_id,
            pane_id,
            ..
        } => edit_tab_root_pane(doc, space_id, tab_id, pane_id, &PaneOp::Close),
        LayoutIntent::OpenFilePane { .. } | LayoutIntent::CreateTerminal { .. } => {
            EditState::Obsolete
        }
    }
}

fn reorder_spaces_in_place(doc: &mut Value, order: &[SpaceId]) -> EditState {
    let Some(spaces) = doc
        .as_object_mut()
        .and_then(|o| o.get_mut("spaces"))
        .and_then(Value::as_array_mut)
    else {
        return EditState::Obsolete;
    };
    let current_ids: Vec<String> = spaces
        .iter()
        .filter_map(|s| node_id(s).map(ToOwned::to_owned))
        .collect();
    if order.len() != spaces.len() || current_ids.len() != spaces.len() {
        return EditState::Obsolete;
    }
    let unique: HashSet<&str> = order.iter().map(SpaceId::as_str).collect();
    if unique.len() != spaces.len() {
        return EditState::Obsolete;
    }
    if current_ids
        .iter()
        .zip(order.iter())
        .all(|(cur, req)| cur == req.as_str())
    {
        return EditState::Noop;
    }
    let mut by_id: HashMap<String, Value> = HashMap::with_capacity(spaces.len());
    for sp in spaces.drain(..) {
        if let Some(id) = node_id(&sp).map(ToOwned::to_owned) {
            by_id.insert(id, sp);
        }
    }
    let mut reordered = Vec::with_capacity(order.len());
    for id in order {
        let Some(sp) = by_id.remove(id.as_str()) else {
            // Put remaining back (unreachable when unique + len matched, but safe).
            return EditState::Obsolete;
        };
        reordered.push(sp);
    }
    *spaces = reordered;
    EditState::Updated
}

fn rename_pane_node(node: &mut Value, pane_id: &PaneId, name: &str) -> Option<EditState> {
    if node_id(node) == Some(pane_id.as_str()) {
        if !is_terminal_pane_node(node) || is_file_pane_node(node) {
            return Some(EditState::Obsolete);
        }
        let obj = node.as_object_mut()?;
        if !name.is_empty() {
            if obj.get("title").and_then(Value::as_str) == Some(name) {
                return Some(EditState::Noop);
            }
            obj.insert("title".into(), Value::String(name.to_owned()));
            return Some(EditState::Updated);
        }
        if !obj.contains_key("title") {
            return Some(EditState::Noop);
        }
        obj.shift_remove("title");
        return Some(EditState::Updated);
    }
    let node_type = node
        .as_object()
        .and_then(|o| o.get("type"))
        .and_then(Value::as_str);
    if !matches!(node_type, Some("row" | "column")) {
        return None;
    }
    let children = node
        .as_object_mut()
        .and_then(|o| o.get_mut("children"))
        .and_then(Value::as_array_mut)?;
    for child in children {
        if let Some(state) = rename_pane_node(child, pane_id, name) {
            return Some(state);
        }
    }
    None
}
