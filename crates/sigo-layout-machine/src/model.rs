//! Pure layout scene model and order-preserving `herdr-app` JSON parser/validator.
//!
//! Zero async runtime, zero I/O, zero `unsafe`, and zero dependency on `herdr-client` (ADR-0087).

use alloc::borrow::ToOwned;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sigo_types::id::{
    GroupId, IdError, LayoutIntentId, PaneId, SpaceId, SplitChildId, SplitId, TabId, TerminalId,
};
use thiserror::Error;

/// Canonical shared layout document name stored in `herdr-core`.
pub const HERDR_APP_DOC_NAME: &str = "herdr-app";

/// Typed validation and model errors returned by `sigo-layout-machine`.
#[derive(Clone, Debug, Error, PartialEq, Eq)]
pub enum LayoutMachineError {
    /// Layout JSON violated a known structural invariant.
    #[error("invalid layout document at {path}: {reason}")]
    InvalidDocument { path: String, reason: String },

    /// Failed to parse serialized JSON payload.
    #[error("invalid layout json: {0}")]
    InvalidJson(String),

    /// Failed to apply a topic JSON patch cleanly.
    #[error("invalid topic patch: {0}")]
    InvalidPatch(String),
}

/// Canonical user-facing agent state vocabulary (GLOSSARY.md & ADR-0029).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AgentState {
    NeedsYou,
    InProgress,
    Done,
    #[default]
    Idle,
    Error,
}

impl AgentState {
    /// Returns the exact canonical UI label defined by GLOSSARY.md.
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::NeedsYou => "Needs you",
            Self::InProgress => "In progress",
            Self::Done => "Done",
            Self::Idle => "Idle",
            Self::Error => "Error",
        }
    }

    /// Parses a core/catalog state string into a canonical [`AgentState`].
    #[must_use]
    pub fn from_catalog_state(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "needs_you" | "needs you" | "attention" | "waiting" => Self::NeedsYou,
            "in_progress" | "in progress" | "active" | "working" | "running" | "busy" => {
                Self::InProgress
            }
            "done" | "completed" | "finished" => Self::Done,
            "error" | "failed" | "exited_error" => Self::Error,
            _ => Self::Idle,
        }
    }
}

/// Split container orientation in a `herdr-app` split tree.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SplitAxis {
    /// Horizontal arrangement (`row` in `herdr-app`, left-to-right children).
    Row,
    /// Vertical arrangement (`column` in `herdr-app`, top-to-bottom children).
    Column,
}

impl SplitAxis {
    #[must_use]
    pub const fn as_doc_type(self) -> &'static str {
        match self {
            Self::Row => "row",
            Self::Column => "column",
        }
    }
}

/// Direction for splitting an existing pane or moving keyboard focus.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SplitDirection {
    Right,
    Down,
    Left,
    Up,
}

impl SplitDirection {
    #[must_use]
    pub const fn axis(self) -> SplitAxis {
        match self {
            Self::Left | Self::Right => SplitAxis::Row,
            Self::Up | Self::Down => SplitAxis::Column,
        }
    }

    #[must_use]
    pub const fn inserts_before(self) -> bool {
        matches!(self, Self::Left | Self::Up)
    }
}

/// Drop zone for dragging/moving a pane onto another pane or the root container.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MovePaneZone {
    Center,
    Left,
    Right,
    Top,
    Bottom,
}

/// Target for [`crate::edit::LayoutIntent::MovePane`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MovePaneTarget {
    pub pane_id: PaneId,
    pub zone: MovePaneZone,
}

/// Weighted child entry in a split container resize intent.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitChildSize {
    pub id: SplitChildId,
    pub weight: f64,
}

/// Content inside a leaf pane (`block` node).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PaneContent {
    Terminal { terminal_id: TerminalId },
    File { path: String },
    Empty,
}

/// Leaf pane node parsed from a `herdr-app` document.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneNode {
    pub id: PaneId,
    pub title: Option<String>,
    pub weight: f64,
    pub content: PaneContent,
}

impl PaneNode {
    /// Returns the backing terminal address if this pane hosts a terminal.
    #[must_use]
    pub fn terminal_id(&self) -> Option<&TerminalId> {
        match &self.content {
            PaneContent::Terminal { terminal_id } => Some(terminal_id),
            PaneContent::File { .. } | PaneContent::Empty => None,
        }
    }
}

/// Recursive split tree node inside a Tab.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SplitNode {
    Pane(PaneNode),
    Split {
        id: SplitId,
        axis: SplitAxis,
        title: Option<String>,
        weight: f64,
        children: Vec<SplitNode>,
    },
    /// Unknown forward-compatible node type preserved untouched in the raw JSON document.
    Unknown {
        id: SplitChildId,
        node_type: String,
        weight: f64,
    },
}

impl SplitNode {
    /// Stable node identifier.
    #[must_use]
    pub fn id(&self) -> SplitChildId {
        match self {
            Self::Pane(p) => (&p.id).into(),
            Self::Split { id, .. } => id.into(),
            Self::Unknown { id, .. } => id.clone(),
        }
    }

    /// Relative layout weight within its parent split container (defaults to `1.0`).
    #[must_use]
    pub const fn weight(&self) -> f64 {
        match self {
            Self::Pane(p) => p.weight,
            Self::Split { weight, .. } | Self::Unknown { weight, .. } => *weight,
        }
    }

    /// Collects all leaf panes in visual left-to-right / top-to-bottom depth-first order.
    pub fn collect_panes<'a>(&'a self, out: &mut Vec<&'a PaneNode>) {
        match self {
            Self::Pane(pane) => out.push(pane),
            Self::Split { children, .. } => {
                for child in children {
                    child.collect_panes(out);
                }
            }
            Self::Unknown { .. } => {}
        }
    }

    /// Finds a leaf pane by ID anywhere in this subtree.
    #[must_use]
    pub fn find_pane(&self, pane_id: &PaneId) -> Option<&PaneNode> {
        match self {
            Self::Pane(pane) => (pane.id == *pane_id).then_some(pane),
            Self::Split { children, .. } => children.iter().find_map(|c| c.find_pane(pane_id)),
            Self::Unknown { .. } => None,
        }
    }

    /// Returns `true` when this subtree contains at least one mounted terminal or file pane.
    #[must_use]
    pub fn has_available_pane(&self) -> bool {
        match self {
            Self::Pane(pane) => !matches!(pane.content, PaneContent::Empty),
            Self::Split { children, .. } => children.iter().any(Self::has_available_pane),
            Self::Unknown { .. } => false,
        }
    }

    /// Computes normalized `[x, y, width, height]` rects in `[0.0, 1.0]` for every leaf pane.
    pub fn layout_rects(&self, bounds: NormalizedRect, out: &mut Vec<(PaneId, NormalizedRect)>) {
        match self {
            Self::Pane(pane) => out.push((pane.id.clone(), bounds)),
            Self::Split { axis, children, .. } => {
                let total_weight: f64 = children
                    .iter()
                    .map(|c| normalize_weight(c.weight()))
                    .sum::<f64>()
                    .max(f64::EPSILON);
                let mut offset = 0.0;
                for child in children {
                    let frac = normalize_weight(child.weight()) / total_weight;
                    let child_bounds = match axis {
                        SplitAxis::Row => NormalizedRect {
                            x: bounds.x + bounds.w * offset,
                            y: bounds.y,
                            w: bounds.w * frac,
                            h: bounds.h,
                        },
                        SplitAxis::Column => NormalizedRect {
                            x: bounds.x,
                            y: bounds.y + bounds.h * offset,
                            w: bounds.w,
                            h: bounds.h * frac,
                        },
                    };
                    child.layout_rects(child_bounds, out);
                    offset += frac;
                }
            }
            Self::Unknown { .. } => {}
        }
    }
}

/// Normalized rectangle in `[0.0, 1.0]` coordinates used for directional focus navigation.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct NormalizedRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl NormalizedRect {
    pub const UNIT: Self = Self {
        x: 0.0,
        y: 0.0,
        w: 1.0,
        h: 1.0,
    };

    #[must_use]
    pub fn center_x(self) -> f64 {
        self.x + self.w * 0.5
    }

    #[must_use]
    pub fn center_y(self) -> f64 {
        self.y + self.h * 0.5
    }
}

/// One tab inside a Space.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabModel {
    pub id: TabId,
    pub name: Option<String>,
    pub root: SplitNode,
}

impl TabModel {
    /// Collects all leaf panes in visual order.
    #[must_use]
    pub fn panes(&self) -> Vec<&PaneNode> {
        let mut out = Vec::new();
        self.root.collect_panes(&mut out);
        out
    }

    /// Whether this tab has at least one available (non-empty) pane.
    #[must_use]
    pub fn is_available(&self) -> bool {
        self.root.has_available_pane()
    }
}

/// One Space in the shared `herdr-app` layout document.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceModel {
    pub id: SpaceId,
    pub name: Option<String>,
    pub folder: Option<String>,
    pub tabs: Vec<TabModel>,
}

/// Parsed, typed layout projection of a versioned `herdr-app` JSON document.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutModel {
    pub version: u64,
    pub spaces: Vec<SpaceModel>,
}

impl LayoutModel {
    /// Finds a space by ID.
    #[must_use]
    pub fn space(&self, space_id: &SpaceId) -> Option<&SpaceModel> {
        self.spaces.iter().find(|s| s.id == *space_id)
    }

    /// Finds a tab by space and tab ID.
    #[must_use]
    pub fn tab(&self, space_id: &SpaceId, tab_id: &TabId) -> Option<&TabModel> {
        self.space(space_id)?.tabs.iter().find(|t| t.id == *tab_id)
    }

    /// Finds `(space_id, tab_id, pane)` for a given `pane_id`.
    #[must_use]
    pub fn locate_pane(&self, pane_id: &PaneId) -> Option<(&SpaceModel, &TabModel, &PaneNode)> {
        for space in &self.spaces {
            for tab in &space.tabs {
                if let Some(pane) = tab.root.find_pane(pane_id) {
                    return Some((space, tab, pane));
                }
            }
        }
        None
    }

    /// Finds the Space that holds the Tab `tab_id`.
    #[must_use]
    pub fn space_of_tab(&self, tab_id: &TabId) -> Option<&SpaceModel> {
        self.spaces
            .iter()
            .find(|space| space.tabs.iter().any(|tab| tab.id == *tab_id))
    }

    /// Finds `(space_id, tab_id, pane)` for the first pane hosting `terminal_id`.
    #[must_use]
    pub fn locate_terminal(
        &self,
        terminal_id: &TerminalId,
    ) -> Option<(&SpaceModel, &TabModel, &PaneNode)> {
        for space in &self.spaces {
            for tab in &space.tabs {
                for pane in tab.panes() {
                    if pane.terminal_id() == Some(terminal_id) {
                        return Some((space, tab, pane));
                    }
                }
            }
        }
        None
    }
}

/// Versioned order-preserving `herdr-app` document combining raw JSON with parsed [`LayoutModel`].
#[derive(Clone, Debug, PartialEq)]
pub struct VersionedLayoutDocument {
    pub version: u64,
    pub raw: Option<Value>,
    pub model: LayoutModel,
}

impl Default for VersionedLayoutDocument {
    fn default() -> Self {
        Self::empty(0)
    }
}

impl VersionedLayoutDocument {
    /// Creates an empty versioned layout document.
    #[must_use]
    pub fn empty(version: u64) -> Self {
        Self {
            version,
            raw: None,
            model: LayoutModel {
                version,
                spaces: Vec::new(),
            },
        }
    }

    /// Parses and validates a versioned layout JSON string (or `None` for an uninitialized doc).
    pub fn from_json(version: u64, value_json: Option<&str>) -> Result<Self, LayoutMachineError> {
        let Some(raw_str) = value_json else {
            return Ok(Self::empty(version));
        };
        let trimmed = raw_str.trim();
        if trimmed.is_empty() || trimmed == "null" {
            return Ok(Self::empty(version));
        }
        let value: Value = serde_json::from_str(trimmed)
            .map_err(|err| LayoutMachineError::InvalidJson(err.to_string()))?;
        Self::from_value(version, Some(value))
    }

    /// Validates and parses an already-decoded JSON `Value`.
    pub fn from_value(version: u64, raw: Option<Value>) -> Result<Self, LayoutMachineError> {
        let Some(value) = raw else {
            return Ok(Self::empty(version));
        };
        if value.is_null() {
            return Ok(Self::empty(version));
        }
        let model = parse_layout_document(version, &value)?;
        Ok(Self {
            version,
            raw: Some(value),
            model,
        })
    }

    /// Serializes the raw document JSON when present.
    pub fn to_json_string(&self) -> Result<Option<String>, LayoutMachineError> {
        match &self.raw {
            Some(v) => serde_json::to_string(v)
                .map(Some)
                .map_err(|err| LayoutMachineError::InvalidJson(err.to_string())),
            None => Ok(None),
        }
    }
}

/// Deterministic layout IDs derived from an intent UUID (identical to `herdr-client::layout_ids`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LayoutIds {
    pub space_id: SpaceId,
    pub tab_id: TabId,
    pub pane_id: PaneId,
    pub group_id: GroupId,
}

#[must_use]
pub fn layout_ids(intent_id: &LayoutIntentId) -> Option<LayoutIds> {
    let suffix = intent_id.as_str().replace('-', "");
    Some(LayoutIds {
        space_id: format!("sp{suffix}").parse().ok()?,
        tab_id: format!("tb{suffix}").parse().ok()?,
        pane_id: format!("p{suffix}").parse().ok()?,
        group_id: format!("g{suffix}").parse().ok()?,
    })
}

/// Creates a canonical empty `herdr-app` JSON document (`{"spaces": []}`).
#[must_use]
pub fn empty_layout_value() -> Value {
    let mut map = Map::new();
    map.insert(String::from("spaces"), Value::Array(Vec::new()));
    Value::Object(map)
}

/// Validates and parses a `herdr-app` JSON document while tolerating unknown fields and node types.
pub fn parse_layout_document(version: u64, doc: &Value) -> Result<LayoutModel, LayoutMachineError> {
    let obj = doc
        .as_object()
        .ok_or_else(|| LayoutMachineError::InvalidDocument {
            path: String::from("$"),
            reason: String::from("document must be a JSON object"),
        })?;
    let spaces_val = obj.get("spaces").and_then(Value::as_array).ok_or_else(|| {
        LayoutMachineError::InvalidDocument {
            path: String::from("$.spaces"),
            reason: String::from("missing spaces array"),
        }
    })?;
    let mut spaces = Vec::with_capacity(spaces_val.len());
    for (si, space_val) in spaces_val.iter().enumerate() {
        let sp_path = format!("$.spaces[{si}]");
        let sp = space_val
            .as_object()
            .ok_or_else(|| LayoutMachineError::InvalidDocument {
                path: sp_path.clone(),
                reason: String::from("space must be an object"),
            })?;
        let id = parse_id(sp.get("id"), &format!("{sp_path}.id"))?;
        let name = optional_string(sp.get("name"), &format!("{sp_path}.name"))?;
        let folder = optional_string(sp.get("folder"), &format!("{sp_path}.folder"))?;
        let tabs_val = sp.get("tabs").and_then(Value::as_array).ok_or_else(|| {
            LayoutMachineError::InvalidDocument {
                path: format!("{sp_path}.tabs"),
                reason: String::from("missing tabs array"),
            }
        })?;
        let mut tabs = Vec::with_capacity(tabs_val.len());
        for (ti, tab_val) in tabs_val.iter().enumerate() {
            let tb_path = format!("{sp_path}.tabs[{ti}]");
            let tb = tab_val
                .as_object()
                .ok_or_else(|| LayoutMachineError::InvalidDocument {
                    path: tb_path.clone(),
                    reason: String::from("tab must be an object"),
                })?;
            let tab_id = parse_id(tb.get("id"), &format!("{tb_path}.id"))?;
            let tab_name = optional_string(tb.get("name"), &format!("{tb_path}.name"))?;
            let root_val = tb
                .get("root")
                .ok_or_else(|| LayoutMachineError::InvalidDocument {
                    path: format!("{tb_path}.root"),
                    reason: String::from("missing root node"),
                })?;
            let root = parse_node(root_val, &format!("{tb_path}.root"))?;
            tabs.push(TabModel {
                id: tab_id,
                name: tab_name,
                root,
            });
        }
        spaces.push(SpaceModel {
            id,
            name,
            folder,
            tabs,
        });
    }
    Ok(LayoutModel { version, spaces })
}

fn parse_node(node: &Value, path: &str) -> Result<SplitNode, LayoutMachineError> {
    let obj = node
        .as_object()
        .ok_or_else(|| LayoutMachineError::InvalidDocument {
            path: path.to_owned(),
            reason: String::from("node must be an object"),
        })?;
    let id_path = format!("{path}.id");
    let node_type = obj.get("type").and_then(Value::as_str).ok_or_else(|| {
        LayoutMachineError::InvalidDocument {
            path: format!("{path}.type"),
            reason: String::from("missing string type"),
        }
    })?;
    let weight = parse_weight(obj.get("size"), &format!("{path}.size"))?;
    match node_type {
        "block" => {
            let title = optional_string(obj.get("title"), &format!("{path}.title"))?;
            let content = parse_content(obj.get("content"), &format!("{path}.content"))?;
            Ok(SplitNode::Pane(PaneNode {
                id: parse_id(obj.get("id"), &id_path)?,
                title,
                weight,
                content,
            }))
        }
        "row" | "column" => {
            let axis = if node_type == "row" {
                SplitAxis::Row
            } else {
                SplitAxis::Column
            };
            let title = optional_string(obj.get("title"), &format!("{path}.title"))?;
            let children_val = obj
                .get("children")
                .and_then(Value::as_array)
                .ok_or_else(|| LayoutMachineError::InvalidDocument {
                    path: format!("{path}.children"),
                    reason: String::from("split node missing children array"),
                })?;
            let mut children = Vec::with_capacity(children_val.len());
            for (ci, child_val) in children_val.iter().enumerate() {
                children.push(parse_node(child_val, &format!("{path}.children[{ci}]"))?);
            }
            Ok(SplitNode::Split {
                id: parse_id(obj.get("id"), &id_path)?,
                axis,
                title,
                weight,
                children,
            })
        }
        other => Ok(SplitNode::Unknown {
            id: parse_id(obj.get("id"), &id_path)?,
            node_type: other.to_owned(),
            weight,
        }),
    }
}

fn parse_weight(size_val: Option<&Value>, path: &str) -> Result<f64, LayoutMachineError> {
    let Some(size) = size_val else {
        return Ok(1.0);
    };
    if size.is_null() {
        return Ok(1.0);
    }
    let obj = size
        .as_object()
        .ok_or_else(|| LayoutMachineError::InvalidDocument {
            path: path.to_owned(),
            reason: String::from("size must be an object or null"),
        })?;
    let Some(weight_val) = obj.get("weight") else {
        return Ok(1.0);
    };
    let w = weight_val
        .as_f64()
        .ok_or_else(|| LayoutMachineError::InvalidDocument {
            path: format!("{path}.weight"),
            reason: String::from("weight must be a positive number"),
        })?;
    if !(w.is_finite() && w > 0.0) {
        return Err(LayoutMachineError::InvalidDocument {
            path: format!("{path}.weight"),
            reason: String::from("weight must be positive and finite"),
        });
    }
    Ok(w)
}

fn parse_content(
    content_val: Option<&Value>,
    path: &str,
) -> Result<PaneContent, LayoutMachineError> {
    let Some(content) = content_val else {
        return Ok(PaneContent::Empty);
    };
    if content.is_null() {
        return Ok(PaneContent::Empty);
    }
    let obj = content
        .as_object()
        .ok_or_else(|| LayoutMachineError::InvalidDocument {
            path: path.to_owned(),
            reason: String::from("content must be an object or null"),
        })?;
    if let Some(term) = obj.get("terminal") {
        let terminal_id = parse_id(Some(term), &format!("{path}.terminal"))?;
        return Ok(PaneContent::Terminal { terminal_id });
    }
    if let Some(file) = obj.get("file") {
        let fobj = file
            .as_object()
            .ok_or_else(|| LayoutMachineError::InvalidDocument {
                path: format!("{path}.file"),
                reason: String::from("file must be an object"),
            })?;
        let file_path = require_non_empty_string(fobj.get("path"), &format!("{path}.file.path"))?;
        return Ok(PaneContent::File { path: file_path });
    }
    Ok(PaneContent::Empty)
}

fn parse_id<T: core::str::FromStr<Err = IdError>>(
    val: Option<&Value>,
    path: &str,
) -> Result<T, LayoutMachineError> {
    val.and_then(Value::as_str)
        .unwrap_or_default()
        .parse()
        .map_err(|err: IdError| LayoutMachineError::InvalidDocument {
            path: path.to_owned(),
            reason: err.to_string(),
        })
}

fn require_non_empty_string(val: Option<&Value>, path: &str) -> Result<String, LayoutMachineError> {
    let s = val
        .and_then(Value::as_str)
        .ok_or_else(|| LayoutMachineError::InvalidDocument {
            path: path.to_owned(),
            reason: String::from("expected non-empty string"),
        })?;
    if s.is_empty() {
        return Err(LayoutMachineError::InvalidDocument {
            path: path.to_owned(),
            reason: String::from("expected non-empty string"),
        });
    }
    Ok(s.to_owned())
}

fn optional_string(val: Option<&Value>, path: &str) -> Result<Option<String>, LayoutMachineError> {
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(_) => Err(LayoutMachineError::InvalidDocument {
            path: path.to_owned(),
            reason: String::from("expected string or null"),
        }),
    }
}

#[must_use]
pub(crate) fn normalize_weight(weight: f64) -> f64 {
    if weight.is_finite() && weight > 0.0 {
        weight
    } else {
        1.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_types::id::{LayoutIntentId, PaneId, SpaceId, SplitChildId, TabId, TerminalId};

    #[test]
    fn parses_typed_layout_without_changing_the_raw_document() {
        let raw = r#"{"spaces":[{"id":"s","tabs":[{"id":"t","root":{"type":"row","id":"g","children":[{"type":"block","id":"p","content":{"terminal":"term"}},{"type":"future","id":"future","extra":true}]}}]}]}"#;
        let doc = VersionedLayoutDocument::from_json(1, Some(raw)).unwrap();
        let tab = doc
            .model
            .tab(&SpaceId::from_static("s"), &TabId::from_static("t"))
            .unwrap();
        let pane = tab.root.find_pane(&PaneId::from_static("p")).unwrap();
        assert_eq!(pane.terminal_id(), Some(&TerminalId::from_static("term")));
        let SplitNode::Split { children, .. } = &tab.root else {
            panic!("expected a split")
        };
        assert_eq!(children[1].id(), SplitChildId::from_static("future"));
        assert_eq!(doc.to_json_string().unwrap().as_deref(), Some(raw));
    }

    #[test]
    fn generated_layout_ids_keep_the_existing_prefix_and_reject_overflow() {
        let ids = layout_ids(&LayoutIntentId::from_static("a-b")).unwrap();
        assert_eq!(ids.space_id.as_str(), "spab");
        assert_eq!(ids.tab_id.as_str(), "tbab");
        assert_eq!(ids.pane_id.as_str(), "pab");
        assert_eq!(ids.group_id.as_str(), "gab");
        assert!(layout_ids(&"a".repeat(256).parse().unwrap()).is_none());
    }
}
