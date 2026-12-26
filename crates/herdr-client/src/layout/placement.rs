use super::{
    CreateTerminalPlacement, EditState, LayoutIntent, LayoutIntentId, Map, PaneId, PaneOp, SpaceId,
    SplitDirection, StartedTerminal, TabId, TerminalId, Value, apply_non_create_intent_in_place,
    collect_space_terminals, edit_tab_root_pane, find_block_by_id, find_tab_root, layout_ids,
    node_id, split_tab_pane,
};

pub(super) fn make_pane(id: &PaneId, terminal: &str, title: Option<&str>) -> Value {
    let mut obj = Map::new();
    obj.insert("id".into(), Value::String(id.to_string()));
    obj.insert("type".into(), Value::String("block".into()));
    if let Some(t) = title
        && !t.is_empty()
    {
        obj.insert("title".into(), Value::String(t.to_owned()));
    }
    let mut content = Map::new();
    content.insert("terminal".into(), Value::String(terminal.to_owned()));
    obj.insert("content".into(), Value::Object(content));
    Value::Object(obj)
}

fn make_file_pane(id: &PaneId, path: &str) -> Value {
    let mut obj = Map::new();
    obj.insert("id".into(), Value::String(id.to_string()));
    obj.insert("type".into(), Value::String("block".into()));
    let mut file = Map::new();
    file.insert("path".into(), Value::String(path.to_owned()));
    let mut content = Map::new();
    content.insert("file".into(), Value::Object(file));
    obj.insert("content".into(), Value::Object(content));
    Value::Object(obj)
}

fn make_tab(
    tab_id: &TabId,
    pane_id: &PaneId,
    terminal: &str,
    name: Option<&str>,
    title: Option<&str>,
) -> Value {
    let mut root = Map::new();
    root.insert("id".into(), Value::String(tab_id.to_string()));
    root.insert("type".into(), Value::String("row".into()));
    root.insert(
        "children".into(),
        Value::Array(vec![make_pane(pane_id, terminal, title)]),
    );

    let mut tab = Map::new();
    tab.insert("id".into(), Value::String(tab_id.to_string()));
    if let Some(n) = name
        && !n.is_empty()
    {
        tab.insert("name".into(), Value::String(n.to_owned()));
    }
    tab.insert("root".into(), Value::Object(root));
    Value::Object(tab)
}

pub fn already_placed(doc: &Value, intent_id: &LayoutIntentId) -> bool {
    let Some(ids) = layout_ids(intent_id) else {
        return false;
    };
    let Some(spaces) = doc
        .as_object()
        .and_then(|o| o.get("spaces"))
        .and_then(Value::as_array)
    else {
        return false;
    };
    spaces.iter().any(|sp| {
        if node_id(sp) == Some(ids.space_id.as_str()) {
            return true;
        }
        sp.as_object()
            .and_then(|o| o.get("tabs"))
            .and_then(Value::as_array)
            .is_some_and(|tabs| {
                tabs.iter().any(|tb| {
                    tb.as_object()
                        .and_then(|o| o.get("root"))
                        .is_some_and(|root| find_block_by_id(root, &ids.pane_id).is_some())
                })
            })
    })
}

pub(super) fn placement_target_exists(doc: &Value, placement: &CreateTerminalPlacement) -> bool {
    let Some(spaces) = doc
        .as_object()
        .and_then(|o| o.get("spaces"))
        .and_then(Value::as_array)
    else {
        return matches!(placement, CreateTerminalPlacement::Space { .. });
    };
    match placement {
        CreateTerminalPlacement::Space { .. } => true,
        CreateTerminalPlacement::Tab { space_id }
        | CreateTerminalPlacement::TabCurrentDirectory { space_id, .. } => spaces
            .iter()
            .any(|sp| node_id(sp) == Some(space_id.as_str())),
        CreateTerminalPlacement::Split {
            space_id,
            tab_id,
            pane_id,
            ..
        } => find_tab_root(doc, space_id, tab_id)
            .is_some_and(|root| find_block_by_id(root, pane_id).is_some()),
        CreateTerminalPlacement::SplitCurrentDirectory {
            space_id,
            tab_id,
            pane_id,
            terminal,
            ..
        } => {
            let Some(root) = find_tab_root(doc, space_id, tab_id) else {
                return false;
            };
            let Some(pane) = find_block_by_id(root, pane_id) else {
                return false;
            };
            let source_terminal = pane
                .as_object()
                .and_then(|o| o.get("content"))
                .and_then(Value::as_object)
                .and_then(|c| c.get("terminal"))
                .and_then(Value::as_str);
            source_terminal == terminal.as_ref().map(TerminalId::as_str)
        }
    }
}

pub(super) fn place_terminal_in_place(
    doc: &mut Value,
    intent_id: &LayoutIntentId,
    placement: &CreateTerminalPlacement,
    name: Option<&str>,
    started: &StartedTerminal,
) -> bool {
    let Some(ids) = layout_ids(intent_id) else {
        return false;
    };
    match placement {
        CreateTerminalPlacement::Space {
            name: space_name, ..
        } => {
            let Some(spaces) = doc
                .as_object_mut()
                .and_then(|o| o.get_mut("spaces"))
                .and_then(Value::as_array_mut)
            else {
                return false;
            };
            let mut sp = Map::new();
            sp.insert("id".into(), Value::String(ids.space_id.into_inner()));
            if let Some(trimmed) = space_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                sp.insert("name".into(), Value::String(trimmed.to_owned()));
            }
            if let Some(cwd) = started.cwd.as_deref().filter(|s| !s.is_empty()) {
                sp.insert("folder".into(), Value::String(cwd.to_owned()));
            }
            sp.insert(
                "tabs".into(),
                Value::Array(vec![make_tab(
                    &ids.tab_id,
                    &ids.pane_id,
                    started.address.as_str(),
                    None,
                    name,
                )]),
            );
            spaces.push(Value::Object(sp));
            true
        }
        CreateTerminalPlacement::Tab { space_id }
        | CreateTerminalPlacement::TabCurrentDirectory { space_id, .. } => {
            let Some(spaces) = doc
                .as_object_mut()
                .and_then(|o| o.get_mut("spaces"))
                .and_then(Value::as_array_mut)
            else {
                return false;
            };
            let Some(space) = spaces
                .iter_mut()
                .find(|sp| node_id(sp) == Some(space_id.as_str()))
            else {
                return false;
            };
            let Some(tabs) = space
                .as_object_mut()
                .and_then(|o| o.get_mut("tabs"))
                .and_then(Value::as_array_mut)
            else {
                return false;
            };
            tabs.push(make_tab(
                &ids.tab_id,
                &ids.pane_id,
                started.address.as_str(),
                name,
                name,
            ));
            true
        }
        CreateTerminalPlacement::Split {
            space_id,
            tab_id,
            pane_id,
            direction,
        }
        | CreateTerminalPlacement::SplitCurrentDirectory {
            space_id,
            tab_id,
            pane_id,
            direction,
            ..
        } => {
            if matches!(
                placement,
                CreateTerminalPlacement::SplitCurrentDirectory { .. }
            ) && !placement_target_exists(doc, placement)
            {
                return false;
            }
            let split_intent = LayoutIntent::SplitPane {
                id: intent_id.clone(),
                space_id: space_id.clone(),
                tab_id: tab_id.clone(),
                pane_id: pane_id.clone(),
                terminal: started.address.clone(),
                direction: *direction,
                title: name.map(ToOwned::to_owned),
            };
            matches!(
                apply_non_create_intent_in_place(doc, &split_intent),
                EditState::Updated
            )
        }
    }
}

pub(super) fn apply_open_file_pane_in_place(
    doc: &mut Value,
    intent_id: &LayoutIntentId,
    space_id: &SpaceId,
    tab_id: &TabId,
    pane_id: &PaneId,
    path: &str,
    direction: SplitDirection,
) -> EditState {
    let Some(ids) = layout_ids(intent_id) else {
        return EditState::Obsolete;
    };
    let next_pane = make_file_pane(&ids.pane_id, path);
    edit_tab_root_pane(
        doc,
        space_id,
        tab_id,
        pane_id,
        &PaneOp::Split {
            group_id: ids.group_id,
            direction,
            next_pane,
        },
    )
}

/// Projects a split with the same edit as a confirmed launch, before it has a terminal address.
/// The returned document is for display only.
pub fn preview_terminal_split(
    document: &Value,
    id: &LayoutIntentId,
    placement: &CreateTerminalPlacement,
) -> Option<(Value, PaneId)> {
    let CreateTerminalPlacement::SplitCurrentDirectory {
        space_id,
        tab_id,
        pane_id,
        direction,
        ..
    } = placement
    else {
        return None;
    };
    if !placement_target_exists(document, placement) {
        return None;
    }
    let ids = layout_ids(id)?;
    let mut projected = document.clone();
    let waiting = serde_json::json!({ "id": ids.pane_id, "type": "block" });
    let outcome = split_tab_pane(
        &mut projected,
        (space_id, tab_id, pane_id),
        ids.group_id,
        *direction,
        waiting,
    );
    (outcome == EditState::Updated).then_some((projected, ids.pane_id))
}

/// Resolved target metadata for `create-terminal` placement validation and cwd inheritance.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlacementTargetInfo {
    pub space_folder: Option<String>,
    pub source_terminal: Option<TerminalId>,
}

/// Resolve the target Space and optional source Terminal for a `create-terminal` placement.
/// Returns `None` when the target Space, Tab, or Pane no longer exists (or `SplitCurrentDirectory`
/// source terminal mismatch).
pub fn resolve_placement_target(
    doc: &Value,
    placement: &CreateTerminalPlacement,
) -> Option<PlacementTargetInfo> {
    let space_id = match placement {
        CreateTerminalPlacement::Space { .. } => {
            return Some(PlacementTargetInfo {
                space_folder: None,
                source_terminal: None,
            });
        }
        CreateTerminalPlacement::Tab { space_id }
        | CreateTerminalPlacement::TabCurrentDirectory { space_id, .. }
        | CreateTerminalPlacement::Split { space_id, .. }
        | CreateTerminalPlacement::SplitCurrentDirectory { space_id, .. } => space_id,
    };
    let spaces = doc.as_object()?.get("spaces")?.as_array()?;
    let space = spaces
        .iter()
        .find(|sp| node_id(sp) == Some(space_id.as_str()))?;
    let space_folder = space
        .as_object()
        .and_then(|o| o.get("folder"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    match placement {
        CreateTerminalPlacement::Space { .. } | CreateTerminalPlacement::Tab { .. } => {
            Some(PlacementTargetInfo {
                space_folder,
                source_terminal: None,
            })
        }
        CreateTerminalPlacement::TabCurrentDirectory { terminal, .. } => {
            let mut terminals = Vec::new();
            collect_space_terminals(space, &mut terminals);
            let source_terminal = terminal
                .as_ref()
                .filter(|t| terminals.iter().any(|candidate| candidate == *t))
                .cloned();
            Some(PlacementTargetInfo {
                space_folder,
                source_terminal,
            })
        }
        CreateTerminalPlacement::Split {
            tab_id, pane_id, ..
        } => {
            let root = find_tab_root(doc, space_id, tab_id)?;
            let pane = find_block_by_id(root, pane_id)?;
            let source_terminal = pane
                .as_object()
                .and_then(|o| o.get("content"))
                .and_then(Value::as_object)
                .and_then(|c| c.get("terminal"))
                .and_then(Value::as_str)
                .and_then(|value| value.parse().ok());
            Some(PlacementTargetInfo {
                space_folder,
                source_terminal,
            })
        }
        CreateTerminalPlacement::SplitCurrentDirectory {
            tab_id,
            pane_id,
            terminal,
            ..
        } => {
            let root = find_tab_root(doc, space_id, tab_id)?;
            let pane = find_block_by_id(root, pane_id)?;
            let source_terminal = pane
                .as_object()
                .and_then(|o| o.get("content"))
                .and_then(Value::as_object)
                .and_then(|c| c.get("terminal"))
                .and_then(Value::as_str)
                .and_then(|value| value.parse().ok());
            if source_terminal.as_ref().map(TerminalId::as_str)
                != terminal.as_ref().map(TerminalId::as_str)
            {
                return None;
            }
            Some(PlacementTargetInfo {
                space_folder,
                source_terminal,
            })
        }
    }
}
