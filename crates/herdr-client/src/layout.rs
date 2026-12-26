//! Order-preserving in-place editing of the shared `herdr-app` layout document (ADR-0072).
//!
//! Because `herdr-client` enables `serde_json`'s `preserve_order` feature (`IndexMap`-backed
//! maps), mutating a `serde_json::Value` in place preserves every unknown field, unknown node
//! type (e.g. `webview`, `stack`, `floating`, `mod`), and existing key order byte-for-byte.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};
use sigo_types::id::{GroupId, LayoutIntentId, PaneId, SpaceId, SplitId, TabId};
use std::collections::{HashMap, HashSet};
use thiserror::Error;

/// Core document name for the shared `herdr-app` layout.
pub const HERDR_APP_DOC_NAME: &str = "herdr-app";

const MAX_NODE_ID_LENGTH: usize = 256;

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

pub fn layout_ids(intent_id: &LayoutIntentId) -> LayoutIds {
    let suffix = intent_id.as_str().replace('-', "");
    LayoutIds {
        space_id: format!("sp{suffix}")
            .parse()
            .expect("valid derived layout ID"),
        tab_id: format!("tb{suffix}")
            .parse()
            .expect("valid derived layout ID"),
        pane_id: format!("p{suffix}")
            .parse()
            .expect("valid derived layout ID"),
        group_id: format!("g{suffix}")
            .parse()
            .expect("valid derived layout ID"),
    }
}

/// Validation failure when checking known fields of a `herdr-app` layout document.
#[derive(Clone, Debug, Error, PartialEq, Eq)]
#[error("invalid layout document at {path}: {reason}")]
pub struct LayoutValidationError {
    pub path: String,
    pub reason: String,
}

/// Validate only the known structural fields of a `herdr-app` document while tolerating all
/// unknown top-level, space, tab, node, size, and content properties and unknown node types.
pub fn validate_layout_document(doc: &Value) -> Result<(), LayoutValidationError> {
    let obj = doc.as_object().ok_or_else(|| LayoutValidationError {
        path: "$".into(),
        reason: "document must be a JSON object".into(),
    })?;
    let spaces =
        obj.get("spaces")
            .and_then(Value::as_array)
            .ok_or_else(|| LayoutValidationError {
                path: "$.spaces".into(),
                reason: "missing spaces array".into(),
            })?;
    for (si, space) in spaces.iter().enumerate() {
        let sp_path = format!("$.spaces[{si}]");
        let sp = space.as_object().ok_or_else(|| LayoutValidationError {
            path: sp_path.clone(),
            reason: "space must be an object".into(),
        })?;
        require_non_empty_string(sp.get("id"), &format!("{sp_path}.id"))?;
        check_optional_nullable_string(sp.get("name"), &format!("{sp_path}.name"))?;
        check_optional_nullable_string(sp.get("folder"), &format!("{sp_path}.folder"))?;
        let tabs =
            sp.get("tabs")
                .and_then(Value::as_array)
                .ok_or_else(|| LayoutValidationError {
                    path: format!("{sp_path}.tabs"),
                    reason: "missing tabs array".into(),
                })?;
        for (ti, tab) in tabs.iter().enumerate() {
            let tb_path = format!("{sp_path}.tabs[{ti}]");
            let tb = tab.as_object().ok_or_else(|| LayoutValidationError {
                path: tb_path.clone(),
                reason: "tab must be an object".into(),
            })?;
            require_non_empty_string(tb.get("id"), &format!("{tb_path}.id"))?;
            check_optional_nullable_string(tb.get("name"), &format!("{tb_path}.name"))?;
            let root = tb.get("root").ok_or_else(|| LayoutValidationError {
                path: format!("{tb_path}.root"),
                reason: "missing root node".into(),
            })?;
            validate_node(root, &format!("{tb_path}.root"))?;
        }
    }
    Ok(())
}

fn validate_node(node: &Value, path: &str) -> Result<(), LayoutValidationError> {
    let obj = node.as_object().ok_or_else(|| LayoutValidationError {
        path: path.into(),
        reason: "node must be an object".into(),
    })?;
    require_non_empty_string(obj.get("id"), &format!("{path}.id"))?;
    let node_type =
        obj.get("type")
            .and_then(Value::as_str)
            .ok_or_else(|| LayoutValidationError {
                path: format!("{path}.type"),
                reason: "missing string type".into(),
            })?;
    if matches!(node_type, "block" | "row" | "column") {
        check_optional_nullable_string(obj.get("title"), &format!("{path}.title"))?;
        if let Some(size) = obj.get("size")
            && !size.is_null()
        {
            let size_obj = size.as_object().ok_or_else(|| LayoutValidationError {
                path: format!("{path}.size"),
                reason: "size must be an object or null".into(),
            })?;
            if let Some(weight) = size_obj.get("weight") {
                let w = weight.as_f64().ok_or_else(|| LayoutValidationError {
                    path: format!("{path}.size.weight"),
                    reason: "weight must be a positive number".into(),
                })?;
                if !(w.is_finite() && w > 0.0) {
                    return Err(LayoutValidationError {
                        path: format!("{path}.size.weight"),
                        reason: "weight must be positive".into(),
                    });
                }
            }
        }
    }
    match node_type {
        "block" => {
            if let Some(content) = obj.get("content")
                && !content.is_null()
            {
                let cobj = content.as_object().ok_or_else(|| LayoutValidationError {
                    path: format!("{path}.content"),
                    reason: "content must be an object or null".into(),
                })?;
                if let Some(term) = cobj.get("terminal") {
                    require_non_empty_string(Some(term), &format!("{path}.content.terminal"))?;
                }
                if let Some(file) = cobj.get("file") {
                    let fobj = file.as_object().ok_or_else(|| LayoutValidationError {
                        path: format!("{path}.content.file"),
                        reason: "file must be an object".into(),
                    })?;
                    require_non_empty_string(
                        fobj.get("path"),
                        &format!("{path}.content.file.path"),
                    )?;
                }
            }
        }
        "row" | "column" => {
            let children = obj
                .get("children")
                .and_then(Value::as_array)
                .ok_or_else(|| LayoutValidationError {
                    path: format!("{path}.children"),
                    reason: "split node missing children array".into(),
                })?;
            for (ci, child) in children.iter().enumerate() {
                validate_node(child, &format!("{path}.children[{ci}]"))?;
            }
        }
        _ => {
            // Unknown node types (e.g. `webview`, `stack`, future herdr-app nodes) are preserved untouched.
        }
    }
    Ok(())
}

fn require_non_empty_string(val: Option<&Value>, path: &str) -> Result<(), LayoutValidationError> {
    let s = val
        .and_then(Value::as_str)
        .ok_or_else(|| LayoutValidationError {
            path: path.into(),
            reason: "expected non-empty string".into(),
        })?;
    if s.is_empty() {
        return Err(LayoutValidationError {
            path: path.into(),
            reason: "expected non-empty string".into(),
        });
    }
    Ok(())
}

fn check_optional_nullable_string(
    val: Option<&Value>,
    path: &str,
) -> Result<(), LayoutValidationError> {
    if let Some(v) = val
        && !v.is_null()
        && !v.is_string()
    {
        return Err(LayoutValidationError {
            path: path.into(),
            reason: "expected string or null".into(),
        });
    }
    Ok(())
}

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
    pub id: String,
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
        terminal: Option<String>,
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
        terminal: Option<String>,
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
        terminal: String,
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
    pub address: String,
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
            let created_pane_id = layout_ids(id).pane_id;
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

fn make_pane(id: &PaneId, terminal: &str, title: Option<&str>) -> Value {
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

fn make_size_weight(weight: f64) -> Value {
    let mut sz = Map::new();
    sz.insert("weight".into(), json_number(weight));
    Value::Object(sz)
}

fn with_weight(mut node: Value, weight: f64) -> Value {
    if let Some(obj) = node.as_object_mut() {
        obj.insert("size".into(), make_size_weight(weight));
    }
    node
}

fn with_target_weight(mut node: Value, weight: f64) -> Value {
    if let Some(obj) = node.as_object_mut() {
        if let Some(size_obj) = obj.get_mut("size").and_then(Value::as_object_mut) {
            size_obj.insert("weight".into(), json_number(weight));
        } else {
            obj.insert("size".into(), make_size_weight(weight));
        }
    }
    node
}

fn with_slot_size(mut node: Value, slot: &Value) -> Value {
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

fn find_tab_root<'a>(doc: &'a Value, space_id: &SpaceId, tab_id: &TabId) -> Option<&'a Value> {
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

fn find_file_pane_id(node: &Value, path: &str) -> Option<PaneId> {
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

fn collect_space_terminals(space: &Value, out: &mut Vec<String>) {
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
pub fn collect_node_terminals(node: &Value, out: &mut Vec<String>) {
    match node_type(node) {
        Some("block") => {
            if let Some(addr) = node
                .as_object()
                .and_then(|o| o.get("content"))
                .and_then(Value::as_object)
                .and_then(|c| c.get("terminal"))
                .and_then(Value::as_str)
            {
                out.push(addr.to_owned());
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

pub fn already_placed(doc: &Value, intent_id: &LayoutIntentId) -> bool {
    let ids = layout_ids(intent_id);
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

fn placement_target_exists(doc: &Value, placement: &CreateTerminalPlacement) -> bool {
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
            source_terminal == terminal.as_deref()
        }
    }
}

fn place_terminal_in_place(
    doc: &mut Value,
    intent_id: &LayoutIntentId,
    placement: &CreateTerminalPlacement,
    name: Option<&str>,
    started: &StartedTerminal,
) -> bool {
    let ids = layout_ids(intent_id);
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
                    &started.address,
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
                &started.address,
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

fn apply_open_file_pane_in_place(
    doc: &mut Value,
    intent_id: &LayoutIntentId,
    space_id: &SpaceId,
    tab_id: &TabId,
    pane_id: &PaneId,
    path: &str,
    direction: SplitDirection,
) -> EditState {
    let ids = layout_ids(intent_id);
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

fn apply_non_create_intent_in_place(doc: &mut Value, intent: &LayoutIntent) -> EditState {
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
            let ids = layout_ids(id);
            split_tab_pane(
                doc,
                (space_id, tab_id, pane_id),
                ids.group_id,
                *direction,
                make_pane(&ids.pane_id, terminal, title.as_deref()),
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
    let ids = layout_ids(id);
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

fn split_tab_pane(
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

fn find_tab_mut<'a>(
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

enum PaneOp {
    Close,
    Split {
        group_id: GroupId,
        direction: SplitDirection,
        next_pane: Value,
    },
}

fn edit_tab_root_pane(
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

fn resize_split_in_place(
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

// --- Pure `move-pane` reducer matching `contexts/layout/src/move-pane.ts` ---

enum MovePaneOutcome {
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
) -> GroupId {
    if let Some(id) = intent_id {
        return layout_ids(id).group_id;
    }
    let mut existing = HashSet::new();
    collect_ids(root, &mut existing);
    let base: String = fallback_base
        .chars()
        .take(MAX_NODE_ID_LENGTH - 12)
        .collect();
    if !existing.contains(&base) {
        return base.parse().expect("valid group ID");
    }
    let mut suffix = 2u64;
    loop {
        let candidate = format!("{base}-{suffix}");
        if !existing.contains(&candidate) {
            return candidate.parse().expect("valid group ID");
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

    let group_id = resolve_group_id(root, intent_id, &format!("g-{split_type}-root-{src_id}"));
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

fn apply_move_pane(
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
    let group_id = resolve_group_id(
        root,
        intent_id,
        &format!("g-{split_type}-{}-{pane_id}", target.pane_id),
    );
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

/// Resolved target metadata for `create-terminal` placement validation and cwd inheritance.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlacementTargetInfo {
    pub space_folder: Option<String>,
    pub source_terminal: Option<String>,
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
                .map(ToOwned::to_owned);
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
                .map(ToOwned::to_owned);
            if source_terminal.as_deref() != terminal.as_deref() {
                return None;
            }
            Some(PlacementTargetInfo {
                space_folder,
                source_terminal,
            })
        }
    }
}

/// Collect deduplicated terminal addresses affected by `ClosePane` or `CloseTab` (matching
/// `contexts/layout/src/server/terminal-replacement.ts`).
pub fn closing_terminals(doc: &Value, intent: &LayoutIntent) -> Vec<String> {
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
    let pane_id = layout_ids(intent_id).pane_id;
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
                    .get(addr)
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
    terminals.iter().any(|t| t == address)
}

fn is_terminal_pane_node(node: &Value) -> bool {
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

fn is_file_pane_node(node: &Value) -> bool {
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
