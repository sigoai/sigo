use crate::binding_id::{JsId, OptionalJsId};
use crate::bindings::labels::ResolvedScheme;
use crate::bindings::labels::{
    AgentLabel, CloseTarget, ControlLabel, PeekBoard, PeekControl, PeekFit,
};
use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_layout_client::SolvedPaneRect;
use sigo_types::id::{
    CoreId, EnvironmentId, OperationId, PaneId, SpaceId, SplitId, TabId, TerminalId,
};

/// Asks before a close that would end an agent at work.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct CloseQuestionVm {
    /// Names the question in the answer.
    pub seq: u32,
    /// `"pane"`, `"tab"` or `"space"`.
    pub kind: CloseTarget,
    /// Name of the Space, when one closes.
    pub name: String,
    /// Titles of the agents that work.
    pub working: Vec<String>,
    /// Titles of the agents that wait for the person.
    pub waiting: Vec<String>,
}

/// Resize mode as the workbench draws it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaneResizeVm {
    /// The pane being resized; empty outside the mode.
    pub pane_id: OptionalJsId<PaneId>,
    pub dividers: Vec<PaneResizeDividerVm>,
    /// Goes up each time a layout change from elsewhere ended the mode without saving.
    pub stopped_id: u32,
    pub stopped_pane_id: OptionalJsId<PaneId>,
}

/// One divider the arrow keys move.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaneResizeDividerVm {
    pub split_id: JsId<SplitId>,
    pub divider_index: u32,
    /// Whole percent of the left or upper side, and of the other one. They add up to 100.
    pub first_percent: u32,
    pub second_percent: u32,
    /// It moved last.
    pub active: bool,
    pub first_smallest: bool,
    pub second_smallest: bool,
}

/// What removing the worktree of a Space would mean, read before the question is asked.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeStateVm {
    pub path: String,
    /// Empty when no branch is checked out.
    pub branch: String,
    pub changed_files: u32,
    pub removable: bool,
    /// Why it cannot be removed, as a sentence. Empty when it can.
    pub reason: String,
}

/// Acyclic summary of one Space exposed to TSX sidebar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SpaceSummaryVm {
    pub id: JsId<SpaceId>,
    pub name: String,
    pub folder: String,
    pub tab_count: u32,
    pub active: bool,
}

/// Acyclic summary of one Tab inside the active Space.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TabSummaryVm {
    pub id: JsId<TabId>,
    pub name: String,
    pub pane_count: u32,
    pub available: bool,
    pub active: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaneSplitVm {
    pub zoomed: bool,
    pub solo: bool,
    /// A fixed fit ratio during a split drag for an observing viewer (DP-073).
    pub fit_locked: bool,
}

/// Acyclic chrome view model for one pane in the active Tab (zero terminal bytes).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaneChromeVm {
    pub pane_id: JsId<PaneId>,
    pub terminal_id: OptionalJsId<TerminalId>,
    pub title: String,
    /// Canonical agent state (`Needs you`, `In progress`, `Done`, `Idle`, `Error`).
    pub agent_state: AgentLabel,
    /// Canonical control state (`Observing`, `Controlled`, `Mounting`, `Taking`, `Unmounted`).
    pub control_state: ControlLabel,
    pub cols: u16,
    pub rows: u16,
    pub visible: bool,
    pub focused: bool,
    pub exited: bool,
    #[serde(flatten)]
    pub split: PaneSplitVm,
}

/// Acyclic helper item shown in Terminal Peek nested branch browsing (`DP-068`, `DP-071`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PeekHelperVm {
    pub terminal_id: JsId<TerminalId>,
    pub title: String,
    pub agent_state: AgentLabel,
}

/// The terminal can be waiting for its first frame, live, or displaying its last frame.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[prop(tag = "kind")]
#[serde(from = "PeekTerminalWire", into = "PeekTerminalWire")]
pub enum PeekTerminalVm {
    Loading,
    #[default]
    Ready,
    Exited {
        exit_code: Option<i32>,
    },
}

/// The automation layout snapshot retains the flat fields used by Desktop probes.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PeekTerminalWire {
    loading: bool,
    exited: bool,
    exit_code: i32,
    has_exit_code: bool,
}

impl From<PeekTerminalVm> for PeekTerminalWire {
    fn from(terminal: PeekTerminalVm) -> Self {
        let exit_code = match terminal {
            PeekTerminalVm::Exited { exit_code } => exit_code,
            _ => None,
        };
        Self {
            loading: matches!(terminal, PeekTerminalVm::Loading),
            exited: matches!(terminal, PeekTerminalVm::Exited { .. }),
            exit_code: exit_code.unwrap_or_default(),
            has_exit_code: exit_code.is_some(),
        }
    }
}

impl From<PeekTerminalWire> for PeekTerminalVm {
    fn from(wire: PeekTerminalWire) -> Self {
        if wire.loading {
            Self::Loading
        } else if wire.exited {
            Self::Exited {
                exit_code: wire.has_exit_code.then_some(wire.exit_code),
            }
        } else {
            Self::Ready
        }
    }
}

/// Acyclic Terminal Peek overlay view model matching `TerminalPeek.dc.html`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PeekSnapshotVm {
    pub open: bool,
    pub pane_id: OptionalJsId<PaneId>,
    pub terminal_id: OptionalJsId<TerminalId>,
    pub title: String,
    pub parent_terminal_id: OptionalJsId<TerminalId>,
    pub parent_title: String,
    pub agent_state: AgentLabel,
    pub control_mode: PeekControl,
    pub fit_mode: PeekFit,
    pub board_state: PeekBoard,
    #[serde(flatten)]
    pub terminal: PeekTerminalVm,
    pub cols: u16,
    pub rows: u16,
    pub menu_open: bool,
    pub depth: u32,
    pub helpers: Vec<PeekHelperVm>,
}

/// Acyclic worktree entry shown in the header Create -> Open worktree picker (`DP-078`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeEntryVm {
    pub path: String,
    pub branch: String,
    pub head: String,
    pub space_id: OptionalJsId<SpaceId>,
    pub space_name: String,
    pub is_main: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "lowercase")]
pub enum WorktreeMode {
    #[default]
    Open,
    New,
}

/// Acyclic Worktree picker view model (`DP-078`, `DU-012`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WorktreePickerVm {
    pub open: bool,
    pub mode: WorktreeMode,
    pub query: String,
    pub error: String,
    pub source_common_dir: String,
    pub source_checkout: String,
    pub entries: Vec<WorktreeEntryVm>,
}

/// Acyclic Undo-Close toast view model matching `MainUndoClose.dc.html`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct UndoToastVm {
    pub visible: bool,
    /// Identity of the shown notice; changes whenever it is shown again or its text changes.
    pub seq: u64,
    pub variant: UndoVariant,
    pub text: String,
    pub detail: String,
    pub can_undo: bool,
}

/// Solved flat-stage rectangle for one leaf pane (`sigo-layout-machine`, SIGO-1117).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct StagePaneRectVm {
    pub pane_id: JsId<PaneId>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub visible: bool,
    pub zoomed: bool,
    /// Its tab has no other pane.
    pub alone: bool,
}

impl StagePaneRectVm {
    pub(crate) fn new(pane: &SolvedPaneRect, alone: bool) -> Self {
        Self {
            pane_id: pane.pane_id.clone().into(),
            x: pane.rect.x,
            y: pane.rect.y,
            width: pane.rect.width,
            height: pane.rect.height,
            visible: pane.visible,
            zoomed: pane.zoomed,
            alone,
        }
    }

    pub(crate) fn hidden(self) -> Self {
        Self {
            visible: false,
            ..self
        }
    }
}

/// Solved flat-stage rectangle for one split divider handle (`sigo-layout-machine`, SIGO-1117).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct StageDividerRectVm {
    pub split_id: JsId<SplitId>,
    pub axis: DividerAxis,
    pub divider_index: u32,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub container_extent: f64,
}

/// Acyclic view-model of coding-agent CLI availability on the connected core (`DP-063`, `SIGO-1107`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct AgentAvailabilityVm {
    pub claude: String,
    pub codex: String,
    pub opencode: String,
    pub antigravity: String,
    pub pi: String,
}

/// Acyclic, read-only layout view-model snapshot exposed from Rust to NSH TSX as `SigoLayout.snapshot()`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct LayoutShellSnapshot {
    pub connected: bool,
    /// Computer whose layout this is. Two Computers can use one `core_id`, so neither it nor a
    /// terminal ID says where a pane runs.
    pub environment_id: OptionalJsId<EnvironmentId>,
    pub core_id: OptionalJsId<CoreId>,
    pub version: u64,
    /// Always `"Sigo"`; pane rename never mutates the native window title (`DP-059`).
    pub window_title: String,
    /// `"dark"` or `"light"`.
    pub theme: ResolvedScheme,
    pub full_screen: bool,
    pub sidebar_toggle_x: u16,
    pub search_icon_x: u16,
    pub sidebar_toggle_aligned_with_search: bool,
    pub active_space_id: OptionalJsId<SpaceId>,
    pub active_tab_id: OptionalJsId<TabId>,
    pub focused_pane_id: OptionalJsId<PaneId>,
    pub waiting_pane_ids: Vec<JsId<PaneId>>,
    pub pending_input_recovery_ids: Vec<JsId<OperationId>>,
    pub closing_pane_ids: Vec<JsId<PaneId>>,
    pub pane_edit_frame: u64,
    pub pane_edit_notice: String,
    pub pane_edit_notice_id: u32,
    pub zoomed_pane_id: OptionalJsId<PaneId>,
    /// `"left"`, `"right"`, `"up"` and `"down"`, where the focus can move to another pane.
    pub focus_directions: Vec<String>,
    pub spaces: Vec<SpaceSummaryVm>,
    pub tabs: Vec<TabSummaryVm>,
    pub panes: Vec<PaneChromeVm>,
    /// Flat Rust-solved pane rectangles for the active Tab (`SIGO-1117`).
    #[serde(default)]
    pub stage_panes: Vec<StagePaneRectVm>,
    /// Hidden panes of tabs that were in front before, which stay mounted to come back at once.
    #[serde(default)]
    pub kept_panes: Vec<StagePaneRectVm>,
    /// Flat Rust-solved divider rectangles for the active Tab (`SIGO-1117`).
    #[serde(default)]
    pub stage_dividers: Vec<StageDividerRectVm>,
    /// Inter-pane gap in points (`PANE_GAP`).
    #[serde(default)]
    pub stage_gap: f64,
    /// Keyboard Resize mode (decision 0183).
    #[serde(default)]
    pub pane_resize: PaneResizeVm,
    pub peek: PeekSnapshotVm,
    pub undo_toast: UndoToastVm,
    pub close_question: Option<CloseQuestionVm>,
    /// Terminals of closes on this core. Their programs end, so no list shows them any more.
    pub closing_terminal_ids: Vec<JsId<TerminalId>>,
    pub worktree_picker: WorktreePickerVm,
    pub closed_history_len: u32,
    pub edit_write_count: u64,
    pub live_resize_present_count: u64,
    pub last_copied_terminal_id: OptionalJsId<TerminalId>,
}

impl LayoutShellSnapshot {
    pub(crate) fn focuses(&self, terminal: &TerminalId) -> bool {
        let mut panes = self.panes.iter();
        panes.any(|pane| pane.focused && pane.terminal_id.as_ref() == Some(terminal))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "lowercase")]
pub enum DividerAxis {
    Row,
    Column,
}

impl From<sigo_layout_machine::SplitAxis> for DividerAxis {
    fn from(axis: sigo_layout_machine::SplitAxis) -> Self {
        match axis {
            sigo_layout_machine::SplitAxis::Row => Self::Row,
            sigo_layout_machine::SplitAxis::Column => Self::Column,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "lowercase")]
pub enum UndoVariant {
    #[default]
    #[prop(rename = "")]
    #[serde(rename = "")]
    None,
    Offer,
    Several,
    Space,
    Fallback,
    Partial,
    Failed,
    Stuck,
}

impl From<&str> for UndoVariant {
    fn from(value: &str) -> Self {
        match value {
            "offer" => Self::Offer,
            "several" => Self::Several,
            "space" => Self::Space,
            "fallback" => Self::Fallback,
            "partial" => Self::Partial,
            "stuck" => Self::Stuck,
            _ => Self::Failed,
        }
    }
}
