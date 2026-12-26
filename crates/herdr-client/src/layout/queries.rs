use super::{
    HashMap, HashSet, LayoutIntent, LayoutIntentId, PaneId, SpaceId, TabId, TerminalId, Value,
    is_split_type, layout_ids, node_id, node_type,
};

pub(super) fn find_tab_root<'a>(
    doc: &'a Value,
    space_id: &SpaceId,
    tab_id: &TabId,
) -> Option<&'a Value> {
    let spaces = doc.as_object()?.get("spaces")?.as_array()?;
    let space = spaces
        .iter()
        .find(|s| node_id(s) == Some(space_id.as_str()))?;
    let tabs = space.as_object()?.get("tabs")?.as_array()?;
    let tab = tabs.iter().find(|t| node_id(t) == Some(tab_id.as_str()))?;
    tab.as_object()?.get("root")
}

pub fn find_block_by_id<'a>(node: &'a Value, target_id: &PaneId) -> Option<&'a Value> {
    match node_type(node) {
        Some("block") => (node_id(node) == Some(target_id.as_str())).then_some(node),
        t if is_split_type(t) => {
            let children = node.as_object()?.get("children")?.as_array()?;
            children
                .iter()
                .find_map(|child| find_block_by_id(child, target_id))
        }
        _ => None,
    }
}

pub(super) fn find_file_pane_id(node: &Value, path: &str) -> Option<PaneId> {
    match node_type(node) {
        Some("block") => {
            let file_path = node
                .as_object()?
                .get("content")?
                .as_object()?
                .get("file")?
                .as_object()?
                .get("path")?
                .as_str()?;
            (file_path == path)
                .then(|| node_id(node)?.parse().ok())
                .flatten()
        }
        t if is_split_type(t) => {
            let children = node.as_object()?.get("children")?.as_array()?;
            children
                .iter()
                .find_map(|child| find_file_pane_id(child, path))
        }
        _ => None,
    }
}

pub(super) fn collect_space_terminals(space: &Value, out: &mut Vec<TerminalId>) {
    if let Some(tabs) = space
        .as_object()
        .and_then(|o| o.get("tabs"))
        .and_then(Value::as_array)
    {
        for tab in tabs {
            if let Some(root) = tab.as_object().and_then(|o| o.get("root")) {
                collect_node_terminals(root, out);
            }
        }
    }
}

/// Collect all terminal addresses in a layout subtree in layout order (matching `nodeTerminals`).
pub fn collect_node_terminals(node: &Value, out: &mut Vec<TerminalId>) {
    match node_type(node) {
        Some("block") => {
            if let Some(addr) = node
                .as_object()
                .and_then(|o| o.get("content"))
                .and_then(Value::as_object)
                .and_then(|c| c.get("terminal"))
                .and_then(Value::as_str)
                .and_then(|value| value.parse().ok())
            {
                out.push(addr);
            }
        }
        t if is_split_type(t) => {
            if let Some(children) = node
                .as_object()
                .and_then(|o| o.get("children"))
                .and_then(Value::as_array)
            {
                for child in children {
                    collect_node_terminals(child, out);
                }
            }
        }
        _ => {}
    }
}

/// Collect deduplicated terminal addresses affected by `ClosePane` or `CloseTab` (matching
/// `contexts/layout/src/server/terminal-replacement.ts`).
pub fn closing_terminals(doc: &Value, intent: &LayoutIntent) -> Vec<TerminalId> {
    let mut raw = Vec::new();
    match intent {
        LayoutIntent::CloseTab {
            space_id, tab_id, ..
        } => {
            if let Some(root) = find_tab_root(doc, space_id, tab_id) {
                collect_node_terminals(root, &mut raw);
            }
        }
        LayoutIntent::ClosePane {
            space_id,
            tab_id,
            pane_id,
            ..
        } => {
            if let Some(root) = find_tab_root(doc, space_id, tab_id)
                && let Some(pane) = find_block_by_id(root, pane_id)
            {
                collect_node_terminals(pane, &mut raw);
            }
        }
        _ => return Vec::new(),
    }
    let mut seen = HashSet::new();
    raw.into_iter()
        .filter(|addr| seen.insert(addr.clone()))
        .collect()
}

/// The committed position of a terminal in the shared layout.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TerminalPosition {
    pub space_id: SpaceId,
    pub tab_id: TabId,
    pub pane_id: PaneId,
}

pub fn created_terminal_position(
    doc: &Value,
    intent_id: &LayoutIntentId,
    expected_address: Option<&str>,
) -> Option<TerminalPosition> {
    let pane_id = layout_ids(intent_id)?.pane_id;
    terminal_position(doc, |root| {
        let pane = find_block_by_id(root, &pane_id)?;
        let address = pane.get("content")?.get("terminal")?.as_str()?;
        expected_address
            .is_none_or(|expected| expected == address)
            .then_some(pane)
    })
}

pub fn mounted_terminal_position(doc: &Value, address: &str) -> Option<TerminalPosition> {
    terminal_position(doc, |root| find_block_by_terminal(root, address))
}

fn terminal_position(
    doc: &Value,
    find_block: impl Fn(&Value) -> Option<&Value>,
) -> Option<TerminalPosition> {
    for space in doc.get("spaces")?.as_array()? {
        let (Some(space_id), Some(tabs)) =
            (node_id(space), space.get("tabs").and_then(Value::as_array))
        else {
            continue;
        };
        for tab in tabs {
            if let (Some(tab_id), Some(pane_id)) = (
                node_id(tab),
                tab.get("root").and_then(&find_block).and_then(node_id),
            ) {
                return Some(TerminalPosition {
                    space_id: space_id.parse().ok()?,
                    tab_id: tab_id.parse().ok()?,
                    pane_id: pane_id.parse().ok()?,
                });
            }
        }
    }
    None
}

fn find_block_by_terminal<'a>(node: &'a Value, address: &str) -> Option<&'a Value> {
    match node_type(node) {
        Some("block") => {
            let term = node
                .as_object()?
                .get("content")?
                .as_object()?
                .get("terminal")?
                .as_str()?;
            (term == address).then_some(node)
        }
        t if is_split_type(t) => {
            let children = node.as_object()?.get("children")?.as_array()?;
            children
                .iter()
                .find_map(|child| find_block_by_terminal(child, address))
        }
        _ => None,
    }
}

/// Compute per-Space places (first terminal's cwd in layout order, falling back to Space `folder`),
/// matching `contexts/layout/src/contract/spaces.ts` `spacePlaces`.
pub fn space_places<S: std::hash::BuildHasher>(
    doc: Option<&Value>,
    terminal_cwds: &HashMap<String, String, S>,
) -> HashMap<String, String> {
    let mut places = HashMap::new();
    let Some(spaces) = doc
        .and_then(Value::as_object)
        .and_then(|o| o.get("spaces"))
        .and_then(Value::as_array)
    else {
        return places;
    };
    for space in spaces {
        let Some(space_id) = node_id(space) else {
            continue;
        };
        let mut terminals = Vec::new();
        collect_space_terminals(space, &mut terminals);
        let place = terminals
            .iter()
            .find_map(|addr| {
                terminal_cwds
                    .get(addr.as_str())
                    .filter(|c| !c.trim().is_empty())
                    .cloned()
            })
            .or_else(|| {
                space
                    .as_object()
                    .and_then(|o| o.get("folder"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
            });
        if let Some(p) = place {
            places.insert(space_id.to_owned(), p);
        }
    }
    places
}

/// Helper: check whether a terminal address is currently referenced anywhere in a layout document.
pub fn layout_shows_terminal(doc: &Value, address: &str) -> bool {
    let Some(spaces) = doc
        .as_object()
        .and_then(|o| o.get("spaces"))
        .and_then(Value::as_array)
    else {
        return false;
    };
    let mut terminals = Vec::new();
    for space in spaces {
        collect_space_terminals(space, &mut terminals);
    }
    terminals.iter().any(|t| t.as_str() == address)
}

pub(super) fn is_terminal_pane_node(node: &Value) -> bool {
    let Some(obj) = node.as_object() else {
        return false;
    };
    obj.get("type").and_then(Value::as_str) == Some("block")
        && obj
            .get("content")
            .and_then(Value::as_object)
            .and_then(|c| c.get("terminal"))
            .and_then(Value::as_str)
            .is_some()
}

pub(super) fn is_file_pane_node(node: &Value) -> bool {
    let Some(obj) = node.as_object() else {
        return false;
    };
    obj.get("type").and_then(Value::as_str) == Some("block")
        && obj
            .get("content")
            .and_then(Value::as_object)
            .and_then(|c| c.get("file"))
            .and_then(Value::as_object)
            .and_then(|f| f.get("path"))
            .and_then(Value::as_str)
            .is_some()
}
