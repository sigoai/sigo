//! JSON contracts for palette requests and result rows.
use serde::{Deserialize, Serialize};
use sigo_types::id::{CoreId, EnvironmentId, PaletteItemId, PaneId, SpaceId, TabId, TerminalId};

use crate::slices::{InboxTarget, optional_id};

/// One scope frame on the palette scope stack.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PaletteScope {
    /// Spaces-only scope (`⌘P`).
    Spaces,
    /// Commands-and-settings scope (`⇧⌘P`).
    Commands,
    /// Drilled inside a specific Space (`Tab` on a Space row).
    InsideSpace {
        #[serde(rename = "spaceId")]
        space_id: SpaceId,
    },
}

/// A raw navigation ID, interpreted by the item's kind at the UI boundary.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct PaletteTargetId(PaletteItemId);

impl From<PaletteItemId> for PaletteTargetId {
    fn from(id: PaletteItemId) -> Self {
        Self(id)
    }
}

impl PaletteTargetId {
    pub(super) fn of(id: &impl AsRef<str>) -> Option<Self> {
        id.as_ref().parse().ok().map(Self)
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        self.0.as_str()
    }
}

/// Command or native Settings entry supplied from `@sigo/commands` / `@sigo/keymap`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteCommandInput {
    pub id: PaletteItemId,
    /// `"command"` | `"settings-page"`.
    pub kind: String,
    pub title: String,
    pub subtitle: String,
    #[serde(default)]
    pub search_terms: Vec<String>,
    #[serde(default)]
    pub shortcut: Option<String>,
    /// What the entry needs before it can run. `None` when it can run now.
    #[serde(default)]
    pub unavailable_reason: Option<String>,
    /// Target command ID or settings page ID.
    pub target_id: PaletteTargetId,
}

/// One pane inside a Space tab for `inside:<spaceId>` drill-in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteInsidePaneInput {
    pub terminal_id: TerminalId,
    pub pane_id: Option<PaneId>,
    pub title: String,
    pub subtitle: String,
    pub agent_state: Option<String>,
    pub program_key: Option<String>,
    pub is_agent: bool,
}

/// One tab inside a Space for `inside:<spaceId>` drill-in (`Tab 1 · main`, `Tab 2 · web`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteInsideTabInput {
    pub tab_id: TabId,
    pub name: String,
    pub shortcut: Option<String>,
    pub available: bool,
    #[serde(default)]
    pub panes: Vec<PaletteInsidePaneInput>,
}

/// Query request executed against the Rust palette index.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteQueryRequest {
    #[serde(default)]
    pub query: String,
    #[serde(default)]
    pub scope_stack: Vec<PaletteScope>,
    #[serde(default, with = "optional_id")]
    pub active_space_id: Option<SpaceId>,
    #[serde(default, with = "optional_id")]
    pub active_environment_id: Option<EnvironmentId>,
    #[serde(default, with = "optional_id")]
    pub active_core_id: Option<CoreId>,
    /// Lists only what is on this Computer, besides what belongs to the account, and offers the rest
    /// in one row. Computers are always listed, and a scope searches all of them.
    #[serde(default, with = "optional_id")]
    pub range_environment_id: Option<EnvironmentId>,
    #[serde(default)]
    pub quick_switch_phase: String,
    #[serde(default)]
    pub actions_open: bool,
    #[serde(default, with = "optional_id")]
    pub selected_id: Option<PaletteItemId>,
    #[serde(default)]
    pub recent_ids: Vec<PaletteItemId>,
    /// Rows of the items the user looks at now. Going to one of them goes nowhere (ADR-0065).
    #[serde(default)]
    pub current_ids: Vec<PaletteItemId>,
    #[serde(default)]
    pub favorite_ids: Vec<PaletteItemId>,
    #[serde(default)]
    pub commands: Vec<PaletteCommandInput>,
    #[serde(default)]
    pub inside_tabs: Vec<PaletteInsideTabInput>,
}

/// Scope pill displayed inside the 60px search bar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteScopeChip {
    pub key: String,
    pub label: String,
    pub aria: String,
}

/// Leading visual descriptor for a 40px palette row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteRowLead {
    /// `"tile"` | `"icon"` | `"page"` | `"label-dot"`.
    pub kind: String,
    /// Single uppercase letter (`tile`), vector icon name (`icon`), or label color key (`label-dot`).
    pub value: String,
    /// Deterministic tile tone `1..=4` when `kind == "tile"`.
    pub tone: u8,
}

/// Highlighted text split (`pre`, matched `hit`, `post`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteTextSpan {
    pub pre: String,
    pub hit: String,
    pub post: String,
}

/// One projected 40px row inside a palette section.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteResultRow {
    pub id: PaletteItemId,
    /// Canonical item kind: `"space"`, `"tab"`, `"terminal"`, `"computer"`, `"inbox"`, `"bot"`,
    /// `"bot-conversation"`, `"workspace"`, `"task"`, `"project"`, `"document"`, `"explainer"`, `"label"`, `"command"`,
    /// `"settings-page"`, `"search-all"`.
    pub item_kind: String,
    /// Right-aligned kind label (empty in single-kind scopes such as `spaces` or `commands`).
    pub kind_label: String,
    pub lead: PaletteRowLead,
    pub title: PaletteTextSpan,
    pub full_title: String,
    pub meta_match: Option<PaletteTextSpan>,
    pub meta: String,
    pub open_count_label: Option<String>,
    /// `"attention"` | `"active"` | `"done"` | `"error"` | `None`.
    pub status_dot: Option<String>,
    pub kbd: Option<String>,
    pub disabled: bool,
    pub current: bool,
    pub enterable: bool,
    pub target_id: PaletteTargetId,
    pub target_route: String,
    /// What an `"inbox"` row opens. `None` on every other kind.
    pub inbox_target: Option<InboxTarget>,
    /// Pane that shows the terminal in the layout of its computer. `None` when no pane does, and
    /// on every row that is not a terminal.
    pub pane_id: Option<PaneId>,
    /// What `Copy terminal ID` copies: `<machine>/<id>` for a terminal of a Remote machine
    /// (Decision 0144). `None` on every row that is not a terminal.
    #[serde(rename = "copyId")]
    pub copy_text: Option<String>,
    #[serde(default, with = "optional_id")]
    pub environment_id: Option<EnvironmentId>,
    /// The core of a Space row or of a terminal in the index. `None` on every other row; a terminal
    /// listed from the layout in front is on that core.
    pub core_id: Option<CoreId>,
    pub space_id: Option<SpaceId>,
    pub space_name: Option<String>,
}

/// Stable grouping key for a palette section, distinct from a selectable row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct PaletteGroupId(pub(super) String);

impl PaletteGroupId {
    #[must_use]
    pub fn into_string(self) -> String {
        self.0
    }
}

/// One labeled group of palette rows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteResultGroup {
    pub id: PaletteGroupId,
    pub label: String,
    pub rows: Vec<PaletteResultRow>,
}

/// Complete projected view for `DeskPalette`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteQueryResult {
    pub placeholder: String,
    pub list_label: String,
    pub chips: Vec<PaletteScopeChip>,
    pub groups: Vec<PaletteResultGroup>,
    #[serde(default, with = "optional_id")]
    pub default_selected_id: Option<PaletteItemId>,
    pub hints_left: Vec<String>,
    pub hints_right: Vec<String>,
}
