//! Safe workbench layout controller bridging `sigo-layout-client`, `WorkbenchManager`,
//! `ShellRuntime`, and acyclic NSH view-model signals (ADR-0087, SIGO-1053).
//!
//! Zero `unsafe` code and zero `sigo-protocol` types appear here.

use crate::binding_id::{JsId, OptionalJsId};
use sigo_types::id::{
    CoreId, EnvironmentId, OperationId, PaneId, SpaceId, SplitChildId, SplitId, TabId, TerminalId,
};
use std::collections::{BTreeMap, HashSet};
use std::io::Write as _;
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::sync::atomic::AtomicBool;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_environment_client::{
    AgentAvailabilityInfo, AgentPresetAvailabilityInfo, EnvironmentClient,
};
#[cfg(target_os = "macos")]
use sigo_layout_client::DividerDragSession;
use sigo_layout_client::{
    AgentPreset, AgentState, CloseDisposition, ClosedEntry, ClosedHistoryStore, LayoutClient,
    LayoutClientConfig, LayoutIntent, LayoutModel, LayoutSceneView, LayoutWatchHub, MovePaneTarget,
    MovePaneZone, PeekControlMode, PeekFitMode, PeekStackFrame, SolvedLayoutGeometry,
    SplitChildSize, SplitDirection, SplitNode, StageSize, TerminalLaunch, ThemeMode,
    presize_grid_from_rect, solve_layout_geometry_with_overrides,
};
use sigo_terminal_client::{ControlPhase, KeyAction, KeyInput, KeyMods, OptionAsAlt, keys};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

#[cfg(target_os = "macos")]
use crate::appkit::pane::viewport::PaneViewport;
use crate::runtime::{RuntimeSpawner, ShellRuntime};
use crate::state::ShellError;
use crate::workbench::{ActiveCatalog, ConnectedCoreHandle, WorkbenchManager, computer_offline};
pub use targets::LayoutTarget;
use worktree_picker::WorktreeEntry;

/// Reserved mounted pane ID for the active Terminal Peek overlay.
pub const PEEK_PANE_ID: &str = "__sigo_peek__";

#[cfg(target_os = "macos")]
mod pending_input;

#[cfg(target_os = "macos")]
fn current_input_binding<'a>(
    view: &'a LayoutSceneView,
    pane_id: &PaneId,
    environment_id: Option<&'a EnvironmentId>,
) -> Option<(&'a EnvironmentId, &'a CoreId, &'a TerminalId)> {
    Some((
        environment_id?,
        &view.core_id,
        view.model.locate_pane(pane_id)?.2.terminal_id()?,
    ))
}

mod closing;
mod file_actions;
mod pane_resize;
mod row_actions;
mod shell_completion;
mod targets;
mod worktree_picker;

pub use closing::CloseQuestionVm;
pub use pane_resize::{PaneResizeDividerVm, PaneResizeVm};
pub use row_actions::WorktreeStateVm;
use row_actions::target_of;
pub(crate) use targets::refusal;

const CLOSED_HISTORY_FILE: &str = "closed-history.json";
const CLOSED_HISTORY_VERSION: u32 = 2;
const LAST_SPACES_FILE: &str = "last-spaces.json";
const INPUT_REFUSED: &str =
    "Your last input was not sent. Too much was waiting for control of the terminal. Try again.";
const METADATA_COALESCE_INTERVAL: Duration = Duration::from_millis(50);

/// File-backed closed-history store (`0600` on Unix) so Reopen Closed survives
/// Desktop restarts (`DP-060`).
struct FileClosedHistoryStore {
    path: PathBuf,
}

#[derive(Serialize, Deserialize)]
struct ClosedHistoryFile<T> {
    version: u32,
    entries: T,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum StoredClosedHistory {
    Versioned(ClosedHistoryFile<Vec<ClosedEntry>>),
    Unversioned(Vec<ClosedEntry>),
}

impl FileClosedHistoryStore {
    fn new(handle: &ConnectedCoreHandle) -> Self {
        let state_dir = if handle.machine_target {
            let id = Sha256::digest(handle.core_id.as_str().as_bytes());
            handle
                .state_dir
                .join("machine-layouts")
                .join(URL_SAFE_NO_PAD.encode(id))
        } else {
            handle.state_dir.clone()
        };
        Self {
            path: state_dir.join(CLOSED_HISTORY_FILE),
        }
    }
}

impl ClosedHistoryStore for FileClosedHistoryStore {
    fn load(&self) -> Vec<ClosedEntry> {
        let Ok(raw) = std::fs::read_to_string(&self.path) else {
            return Vec::new();
        };
        match serde_json::from_str(&raw) {
            Ok(StoredClosedHistory::Versioned(file)) if file.version == CLOSED_HISTORY_VERSION => {
                file.entries
            }
            Ok(StoredClosedHistory::Unversioned(entries)) => entries,
            _ => Vec::new(),
        }
    }

    fn save(&self, entries: &[ClosedEntry]) {
        let Some(parent) = self.path.parent() else {
            return;
        };
        let temp_path = parent.join(format!(".closed-history.{}.tmp", uuid::Uuid::new_v4()));
        let result = (|| -> std::io::Result<()> {
            std::fs::create_dir_all(parent)?;
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = options.open(&temp_path)?;
            serde_json::to_writer(
                &mut file,
                &ClosedHistoryFile {
                    version: CLOSED_HISTORY_VERSION,
                    entries,
                },
            )?;
            file.flush()?;
            std::fs::rename(&temp_path, &self.path)
        })();
        if let Err(error) = result {
            let _ = std::fs::remove_file(&temp_path);
            tracing::warn!(%error, "could not save Reopen Closed history");
        }
    }
}

/// Where the last Space of a target is kept: its core ID, after its Computer when that is another
/// one, because core IDs repeat across Computers.
fn last_space_key(handle: &ConnectedCoreHandle) -> String {
    if handle.own_computer {
        handle.core_id.to_string()
    } else {
        format!("{}/{}", handle.environment_id, handle.core_id)
    }
}

/// The Space last in front on each target; empty when the file cannot be read.
fn load_last_spaces(state_dir: &Path) -> BTreeMap<String, SpaceId> {
    std::fs::read_to_string(state_dir.join(LAST_SPACES_FILE))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_last_space(state_dir: &Path, key: &str, space_id: &SpaceId) {
    let mut spaces = load_last_spaces(state_dir);
    if spaces.insert(key.to_owned(), space_id.to_owned()).as_ref() == Some(space_id) {
        return;
    }
    let saved = std::fs::create_dir_all(state_dir)
        .and_then(|()| serde_json::to_string(&spaces).map_err(std::io::Error::from))
        .and_then(|json| std::fs::write(state_dir.join(LAST_SPACES_FILE), json));
    if let Err(error) = saved {
        tracing::warn!(%error, "could not save the last used Space");
    }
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

/// Acyclic chrome view model for one pane in the active Tab (zero terminal bytes).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct PaneChromeVm {
    pub pane_id: JsId<PaneId>,
    pub terminal_id: OptionalJsId<TerminalId>,
    pub title: String,
    /// Canonical agent state (`Needs you`, `In progress`, `Done`, `Idle`, `Error`).
    pub agent_state: String,
    /// Canonical control state (`Observing`, `Controlled`, `Mounting`, `Taking`, `Unmounted`).
    pub control_state: String,
    pub cols: u16,
    pub rows: u16,
    pub visible: bool,
    pub focused: bool,
    pub zoomed: bool,
    pub solo: bool,
    pub exited: bool,
    /// `true` while an `Observing` viewer pane is locked to fixed fit ratio during split drag (`DP-073`).
    pub fit_locked: bool,
}

/// Acyclic helper item shown in Terminal Peek nested branch browsing (`DP-068`, `DP-071`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PeekHelperVm {
    pub terminal_id: JsId<TerminalId>,
    pub title: String,
    pub agent_state: String,
}

/// Acyclic Terminal Peek overlay view model matching `TerminalPeek.dc.html`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct PeekSnapshotVm {
    pub open: bool,
    pub pane_id: OptionalJsId<PaneId>,
    pub terminal_id: OptionalJsId<TerminalId>,
    pub title: String,
    pub parent_terminal_id: OptionalJsId<TerminalId>,
    pub parent_title: String,
    pub agent_state: String,
    pub control_mode: String,
    pub fit_mode: String,
    pub board_state: String,
    pub loading: bool,
    pub exited: bool,
    pub exit_code: i32,
    pub has_exit_code: bool,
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

/// Acyclic Worktree picker view model (`DP-078`, `DU-012`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WorktreePickerVm {
    pub open: bool,
    pub mode: String,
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
    pub variant: String,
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
}

/// Solved flat-stage rectangle for one split divider handle (`sigo-layout-machine`, SIGO-1117).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct StageDividerRectVm {
    pub split_id: JsId<SplitId>,
    pub axis: String,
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
}

impl Default for AgentAvailabilityVm {
    fn default() -> Self {
        Self {
            claude: String::from("unspecified"),
            codex: String::from("unspecified"),
            opencode: String::from("unspecified"),
            antigravity: String::from("unspecified"),
        }
    }
}

fn map_preset_availability(state: AgentPresetAvailabilityInfo) -> String {
    match state {
        AgentPresetAvailabilityInfo::Available => String::from("available"),
        AgentPresetAvailabilityInfo::Missing => String::from("missing"),
        AgentPresetAvailabilityInfo::Unspecified => String::from("unspecified"),
    }
}

impl From<AgentAvailabilityInfo> for AgentAvailabilityVm {
    fn from(info: AgentAvailabilityInfo) -> Self {
        Self {
            claude: map_preset_availability(info.claude),
            codex: map_preset_availability(info.codex),
            opencode: map_preset_availability(info.opencode),
            antigravity: map_preset_availability(info.antigravity),
        }
    }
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
    pub revision: u64,
    /// Always `"Sigo"`; pane rename never mutates the native window title (`DP-059`).
    pub window_title: String,
    /// `"dark"` or `"light"`.
    pub theme: String,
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
    /// Compact JSON representation of the active Tab's recursive split tree (including live divider weights).
    pub active_tree_json: String,
    /// Flat Rust-solved pane rectangles for the active Tab (`SIGO-1117`).
    #[serde(default)]
    pub stage_panes: Vec<StagePaneRectVm>,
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

impl Default for LayoutShellSnapshot {
    fn default() -> Self {
        Self {
            connected: false,
            environment_id: Default::default(),
            core_id: Default::default(),
            version: 0,
            revision: 0,
            window_title: String::from("Sigo"),
            theme: String::from("dark"),
            full_screen: false,
            sidebar_toggle_x: 84,
            search_icon_x: 12,
            sidebar_toggle_aligned_with_search: false,
            active_space_id: Default::default(),
            active_tab_id: Default::default(),
            focused_pane_id: Default::default(),
            waiting_pane_ids: Vec::new(),
            pending_input_recovery_ids: Vec::new(),
            closing_pane_ids: Vec::new(),
            pane_edit_frame: 0,
            pane_edit_notice: String::new(),
            pane_edit_notice_id: 0,
            zoomed_pane_id: Default::default(),
            focus_directions: Vec::new(),
            spaces: Vec::new(),
            tabs: Vec::new(),
            panes: Vec::new(),
            active_tree_json: String::new(),
            stage_panes: Vec::new(),
            stage_dividers: Vec::new(),
            stage_gap: sigo_layout_client::PANE_GAP,
            pane_resize: PaneResizeVm::default(),
            peek: PeekSnapshotVm::default(),
            undo_toast: UndoToastVm::default(),
            close_question: None,
            closing_terminal_ids: Vec::new(),
            worktree_picker: WorktreePickerVm::default(),
            closed_history_len: 0,
            edit_write_count: 0,
            live_resize_present_count: 0,
            last_copied_terminal_id: Default::default(),
        }
    }
}

/// Typed layout intents dispatched from TSX (`SigoLayout.dispatch`) or the automation seam.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LayoutShellIntent {
    SyncLayout {
        #[serde(rename = "retryPaneId")]
        retry_pane_id: Option<PaneId>,
    },
    CopyPendingInput {
        #[serde(rename = "recoveryId")]
        recovery_id: OperationId,
    },
    DiscardPendingInput {
        #[serde(rename = "recoveryId")]
        recovery_id: OperationId,
    },
    /// Closes every tab of a Space under one undo notice.
    /// Its target goes in front first, because the notice belongs to the layout in front.
    CloseSpace {
        target: Option<LayoutTarget>,
        #[serde(rename = "spaceId")]
        space_id: SpaceId,
    },
    /// Answers the `CloseQuestionVm` with this `seq`.
    AnswerCloseQuestion {
        seq: u32,
        close: bool,
    },
    /// Names a terminal in whichever tab shows it, without bringing it to the front.
    RenameTerminal {
        target: Option<LayoutTarget>,
        #[serde(rename = "terminalId")]
        terminal_id: TerminalId,
        name: String,
    },
    CreateSpace {
        name: Option<String>,
        folder: Option<String>,
        command: Option<String>,
        #[serde(rename = "environmentId")]
        environment_id: Option<EnvironmentId>,
        #[serde(rename = "machineId")]
        machine_id: Option<CoreId>,
    },
    SelectRemoteMachine {
        #[serde(rename = "environmentId")]
        environment_id: EnvironmentId,
        #[serde(rename = "machineId")]
        machine_id: CoreId,
    },
    CreateTab {
        target: Option<LayoutTarget>,
        #[serde(rename = "spaceId")]
        space_id: Option<SpaceId>,
        command: Option<String>,
        name: Option<String>,
    },
    CreateAgentTab {
        #[serde(rename = "spaceId")]
        space_id: Option<SpaceId>,
        preset: AgentPreset,
        /// First message for the agent.
        #[serde(default)]
        prompt: String,
        name: Option<String>,
    },
    CreateSplit {
        #[serde(rename = "paneId")]
        pane_id: Option<PaneId>,
        direction: SplitDirection,
        command: Option<String>,
        name: Option<String>,
    },
    SplitPane {
        #[serde(rename = "spaceId")]
        space_id: Option<SpaceId>,
        #[serde(rename = "tabId")]
        tab_id: Option<TabId>,
        #[serde(rename = "paneId")]
        pane_id: Option<PaneId>,
        terminal: TerminalId,
        direction: SplitDirection,
        title: Option<String>,
    },
    /// Opens a file beside the focused pane, or focuses the pane of the Tab that already shows it.
    /// The computer is the one that has the file.
    OpenFilePane {
        #[serde(rename = "environmentId")]
        environment_id: EnvironmentId,
        #[serde(rename = "coreId")]
        core_id: CoreId,
        path: String,
        direction: Option<SplitDirection>,
    },
    /// Asks for a file and inserts its path into the terminal of `paneId`, or of the focused pane
    /// (Decision 0045).
    InsertFile {
        #[serde(rename = "paneId")]
        pane_id: Option<PaneId>,
    },
    /// Closes `paneId` wherever it is, or the focused pane.
    ClosePane {
        #[serde(rename = "spaceId")]
        space_id: Option<SpaceId>,
        #[serde(rename = "tabId")]
        tab_id: Option<TabId>,
        #[serde(rename = "paneId")]
        pane_id: Option<PaneId>,
        disposition: Option<CloseDisposition>,
    },
    /// Runs the command of an exited pane again; the new terminal takes its place.
    RerunPane {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
    },
    CloseTab {
        #[serde(rename = "spaceId")]
        space_id: Option<SpaceId>,
        #[serde(rename = "tabId")]
        tab_id: Option<TabId>,
        disposition: Option<CloseDisposition>,
    },
    QueueRapidClosePane {
        #[serde(rename = "spaceId")]
        space_id: Option<SpaceId>,
        #[serde(rename = "tabId")]
        tab_id: Option<TabId>,
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        disposition: Option<CloseDisposition>,
    },
    FlushRapidCloses,
    ReopenClosed,
    RenameSpace {
        target: Option<LayoutTarget>,
        #[serde(rename = "spaceId")]
        space_id: Option<SpaceId>,
        name: String,
    },
    RenameTab {
        #[serde(rename = "spaceId")]
        space_id: Option<SpaceId>,
        #[serde(rename = "tabId")]
        tab_id: Option<TabId>,
        name: String,
    },
    RenamePane {
        #[serde(rename = "spaceId")]
        space_id: Option<SpaceId>,
        #[serde(rename = "tabId")]
        tab_id: Option<TabId>,
        #[serde(rename = "paneId")]
        pane_id: Option<PaneId>,
        name: String,
    },
    MoveTab {
        #[serde(rename = "spaceId")]
        space_id: Option<SpaceId>,
        #[serde(rename = "tabId")]
        tab_id: TabId,
        index: usize,
    },
    MovePane {
        #[serde(rename = "spaceId")]
        space_id: Option<SpaceId>,
        #[serde(rename = "tabId")]
        tab_id: Option<TabId>,
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        #[serde(rename = "targetPaneId")]
        target_pane_id: PaneId,
        zone: MovePaneZone,
        #[serde(rename = "expectedVersion")]
        expected_version: Option<u64>,
    },
    /// Moves a pane into another existing Tab inside the active Space (`SIGO-1110`).
    MovePaneToTab {
        #[serde(rename = "spaceId")]
        space_id: Option<SpaceId>,
        #[serde(rename = "sourceTabId")]
        source_tab_id: Option<TabId>,
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        #[serde(rename = "targetTabId")]
        target_tab_id: TabId,
        #[serde(rename = "expectedVersion")]
        expected_version: Option<u64>,
    },
    /// Detaches a pane from a multi-pane Tab into a new Tab in the active Space (`SIGO-1110`).
    DetachPaneToNewTab {
        #[serde(rename = "spaceId")]
        space_id: Option<SpaceId>,
        #[serde(rename = "sourceTabId")]
        source_tab_id: Option<TabId>,
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        #[serde(rename = "expectedVersion")]
        expected_version: Option<u64>,
    },
    /// Updates the measured flat pane stage dimensions in points (`SIGO-1117`).
    SetStageSize {
        width: f64,
        height: f64,
    },
    /// Resets all children of `split_id` to equal weight (`1.0`, double-click divider).
    EqualizeSplit {
        #[serde(rename = "splitId")]
        split_id: SplitId,
    },
    ResizeSplit {
        #[serde(rename = "spaceId")]
        space_id: Option<SpaceId>,
        #[serde(rename = "tabId")]
        tab_id: Option<TabId>,
        #[serde(rename = "splitId")]
        split_id: SplitId,
        sizes: Vec<SplitChildSize>,
    },
    BeginDividerDrag {
        #[serde(rename = "splitId")]
        split_id: SplitId,
        #[serde(rename = "dividerIndex")]
        divider_index: usize,
        #[serde(rename = "writerMode")]
        writer_mode: Option<bool>,
    },
    UpdateDividerDrag {
        #[serde(rename = "deltaFraction")]
        delta_fraction: f64,
        #[serde(rename = "totalCols")]
        total_cols: Option<u16>,
        #[serde(rename = "totalRows")]
        total_rows: Option<u16>,
    },
    FinishDividerDrag,
    /// Starts keyboard Resize mode on `paneId`, or on the focused pane (decision 0183).
    BeginPaneResize {
        #[serde(rename = "paneId")]
        pane_id: Option<PaneId>,
    },
    StepPaneResize {
        direction: SplitDirection,
    },
    /// Saves the sizes on screen.
    FinishPaneResize,
    /// Puts every divider back.
    CancelPaneResize,
    /// Selects a Space, and puts its target in front when it is not there yet.
    SelectSpace {
        target: Option<LayoutTarget>,
        #[serde(rename = "spaceId")]
        space_id: SpaceId,
    },
    SelectTab {
        #[serde(rename = "spaceId")]
        space_id: Option<SpaceId>,
        #[serde(rename = "tabId")]
        tab_id: TabId,
        /// Sigo brings back what the window showed, so the Tab gets no attention.
        #[serde(default)]
        restored: bool,
    },
    StepTab {
        delta: isize,
    },
    FocusPane {
        #[serde(rename = "paneId")]
        pane_id: PaneId,
    },
    FocusTerminal {
        target: Option<LayoutTarget>,
        #[serde(rename = "terminalId")]
        terminal_id: TerminalId,
    },
    FocusPaneDirection {
        direction: SplitDirection,
    },
    StepPaneFocus {
        delta: isize,
    },
    ToggleZoomPane,
    OpenPeek {
        #[serde(rename = "terminalId")]
        terminal_id: TerminalId,
        title: Option<String>,
        #[serde(rename = "parentTerminalId")]
        parent_terminal_id: Option<TerminalId>,
        #[serde(rename = "parentTitle")]
        parent_title: Option<String>,
        status: Option<AgentState>,
        #[serde(rename = "initialCols")]
        initial_cols: Option<u16>,
        #[serde(rename = "initialRows")]
        initial_rows: Option<u16>,
        helpers: Option<Vec<PeekStackFrame>>,
    },
    MarkPeekFrameArrived,
    PeekSendKey {
        code: String,
        text: Option<String>,
        mods: Option<u16>,
    },
    PeekTakeControl,
    PeekMarkExited {
        #[serde(rename = "exitCode")]
        exit_code: Option<i32>,
    },
    PeekToggleFit,
    PeekToggleMenu,
    PeekBrowseHelper {
        #[serde(rename = "terminalId")]
        terminal_id: TerminalId,
        title: String,
        status: Option<AgentState>,
    },
    PeekNavigateParent,
    PinPeek {
        direction: Option<SplitDirection>,
    },
    ClosePeek,
    /// Copies `terminalId` as given, or the ID of the terminal in front.
    CopyTerminalId {
        #[serde(rename = "terminalId")]
        terminal_id: Option<TerminalId>,
    },
    SetFullScreen {
        #[serde(rename = "fullScreen")]
        full_screen: bool,
    },
    SetTheme {
        theme: ThemeMode,
    },
    /// Hides the Reopen Closed notice. `seq` is set when the notice's timer expires, so an
    /// older timer cannot hide a newer notice; the dismiss button omits it.
    DismissUndoToast {
        #[serde(default)]
        seq: Option<u64>,
    },
    /// Opens the header Create -> Open/New worktree picker via `WorktreeService/GetWorktreeCatalog` (`DP-078`, `DU-012`).
    ///
    /// The picker acts on `space_id`, or on the active Space when it is omitted, until it closes.
    OpenWorktreePicker {
        target: Option<LayoutTarget>,
        mode: Option<String>,
        #[serde(rename = "spaceId")]
        space_id: Option<SpaceId>,
    },
    /// Switches the open Worktree picker between `"open"` and `"new"` modes (`DU-012`).
    SetWorktreePickerMode {
        mode: String,
    },
    /// Filters visible worktrees in the open Worktree picker (`DP-078`).
    FilterWorktrees {
        query: String,
    },
    /// Dismisses the Worktree picker dialog (`DP-078`).
    CloseWorktreePicker,
    /// Opens an existing worktree checkout via `WorktreeService/EnterWorktree`, creating + activating its Space (`DP-078`).
    EnterWorktree {
        path: String,
    },
    /// Creates a new branch worktree via `WorktreeService/EnterWorktree` (`SIGO-1102`, `DU-012`).
    EnterWorktreeBranch {
        branch: String,
    },
}

/// Whether an intent turns the user's attention to the focused pane, which then takes control
/// (ADR-0016). Layout changes, restored views and Peek are passive.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PaneAttention {
    Given,
    /// Closing something matters only to the pane that gets the keyboard next.
    IfFocusMoves,
    None,
}

impl PaneAttention {
    fn of(intent: &LayoutShellIntent) -> Self {
        match intent {
            LayoutShellIntent::SelectTab { restored, .. } if *restored => Self::None,
            LayoutShellIntent::CreateSpace { .. }
            | LayoutShellIntent::CreateTab { .. }
            | LayoutShellIntent::CreateAgentTab { .. }
            | LayoutShellIntent::CreateSplit { .. }
            | LayoutShellIntent::SplitPane { .. }
            | LayoutShellIntent::RerunPane { .. }
            | LayoutShellIntent::ReopenClosed
            | LayoutShellIntent::EnterWorktree { .. }
            | LayoutShellIntent::EnterWorktreeBranch { .. }
            | LayoutShellIntent::SelectRemoteMachine { .. }
            | LayoutShellIntent::SelectSpace { .. }
            | LayoutShellIntent::SelectTab { .. }
            | LayoutShellIntent::StepTab { .. }
            | LayoutShellIntent::FocusPane { .. }
            | LayoutShellIntent::FocusTerminal { .. }
            | LayoutShellIntent::FocusPaneDirection { .. }
            | LayoutShellIntent::StepPaneFocus { .. }
            | LayoutShellIntent::PinPeek { .. } => Self::Given,
            LayoutShellIntent::ClosePane { .. }
            | LayoutShellIntent::CloseTab { .. }
            | LayoutShellIntent::CloseSpace { .. }
            | LayoutShellIntent::AnswerCloseQuestion { .. }
            | LayoutShellIntent::QueueRapidClosePane { .. } => Self::IfFocusMoves,
            _ => Self::None,
        }
    }
}

/// The room that the frame and title of a pane take from its place in the layout, in points.
#[cfg(target_os = "macos")]
#[derive(Clone, Copy, Debug, PartialEq)]
struct MeasuredPane {
    solo: bool,
    viewport: PaneViewport,
    frame: (f64, f64),
}

/// Everything the grids of the panes out of sight follow from.
#[cfg(target_os = "macos")]
#[derive(Clone, Debug, PartialEq)]
struct HiddenPaneSizing {
    core_id: CoreId,
    version: u64,
    visible: Vec<PaneId>,
    stage: StageSize,
    measured: Vec<MeasuredPane>,
}

#[cfg(target_os = "macos")]
impl HiddenPaneSizing {
    /// The measured pane that is framed like one that is, or is not, alone in its Tab. A notice in
    /// a pane takes room from its terminal for a while, so the one with the most room counts.
    fn sample(&self, solo: bool) -> Option<&MeasuredPane> {
        self.measured.iter().min_by(|a, b| {
            (a.solo != solo)
                .cmp(&(b.solo != solo))
                .then(a.frame.1.total_cmp(&b.frame.1))
        })
    }
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum ActiveTreeNodeJson {
    Pane {
        #[serde(rename = "paneId")]
        pane_id: SplitChildId,
        weight: f64,
    },
    Split {
        id: SplitId,
        axis: String,
        weight: f64,
        children: Vec<ActiveTreeNodeJson>,
    },
}

#[cfg(target_os = "macos")]
pub(crate) struct NativeDividerDrag {
    preview: DividerDragSession,
    root: SplitNode,
    extent: f64,
    stage_size: StageSize,
    version: u64,
    core_id: CoreId,
}

#[cfg(target_os = "macos")]
impl NativeDividerDrag {
    pub(crate) fn update(&mut self, delta_points: f64) -> SolvedLayoutGeometry {
        self.preview.apply_delta(delta_points / self.extent);
        solve_layout_geometry_with_overrides(
            &self.root,
            self.stage_size,
            None,
            &[(&self.preview.split_id, &self.preview.preview_weights)],
        )
    }
}

struct ActiveLayout {
    handle: ConnectedCoreHandle,
    client: LayoutClient,
    #[cfg(target_os = "macos")]
    presenter_active: Arc<AtomicBool>,
}

#[cfg(target_os = "macos")]
impl Drop for ActiveLayout {
    fn drop(&mut self) {
        self.presenter_active.store(false, Ordering::Release);
    }
}

impl ActiveLayout {
    fn is_target(&self, handle: &ConnectedCoreHandle) -> bool {
        self.handle.core_id == handle.core_id && self.handle.env.same_client(&handle.env)
    }
}

struct LayoutControllerInner {
    workbench: WorkbenchManager,
    computers: OnceLock<crate::computers::ComputersManager>,
    /// The only `WatchLayout` stream of each connected Computer while the window is open.
    watch_hubs: Mutex<Vec<(EnvironmentClient, LayoutWatchHub)>>,
    client: RwLock<Option<ActiveLayout>>,
    reconcile_lock: tokio::sync::Mutex<()>,
    attach_lock: tokio::sync::Mutex<()>,
    spawner: OnceLock<RuntimeSpawner>,
    snapshot_tx: watch::Sender<LayoutShellSnapshot>,
    scene_tx: watch::Sender<Option<LayoutSceneView>>,
    revision: AtomicU64,
    live_resize_presents: AtomicU64,
    clipboard: Mutex<Option<TerminalId>>,
    /// Tracks mounted layout pane IDs managed by this controller (`pane_id -> terminal_id`).
    mounted_layout_panes: Mutex<BTreeMap<PaneId, TerminalId>>,
    #[cfg(target_os = "macos")]
    hidden_pane_sizing: Mutex<Option<HiddenPaneSizing>>,
    pane_edit_notice: Mutex<(u32, String)>,
    shell_completions: Mutex<shell_completion::ShellCompletions>,
    #[cfg(target_os = "macos")]
    pending_input: Mutex<pending_input::PendingInput>,
    /// Coalesced per-pane custom agent state overrides (when catalog reports attention/active/done/error).
    agent_states: RwLock<BTreeMap<TerminalId, AgentState>>,
    /// Persisted/active shell theme even before a local `herdr-core` connects (`DP-118`).
    preferred_theme: RwLock<ThemeMode>,
    /// Active Worktree picker dialog state (`DP-078`).
    worktree_picker: Mutex<worktree_picker::WorktreePickerState>,
    /// Latest measured flat pane stage dimensions in points (`SIGO-1117`).
    stage_size: RwLock<StageSize>,
    /// Cancellation token for the active window-open layout subscription/coalesce task.
    active_task_cancel: Mutex<Option<CancellationToken>>,
    sidebar: OnceLock<sigo_shell_client::SliceReceiver<sigo_shell_client::SidebarSpacesSlice>>,
    sidebar_inbox: OnceLock<sigo_shell_client::SliceReceiver<sigo_shell_client::SidebarInboxSlice>>,
    close_questions: Mutex<closing::CloseQuestions>,
    worktree_paths: Mutex<BTreeMap<(LayoutTarget, SpaceId), String>>,
    /// One edit of a layout in the background at a time, so edits of one core do not collide.
    background_edit: Arc<tokio::sync::Mutex<()>>,
}

/// Process-wide layout controller coordinating `LayoutClient`, `WorkbenchManager`, native
/// `sigo.divider` drags, `CATransaction` resize telemetry, and TSX view-model signals.
#[derive(Clone)]
pub struct LayoutController {
    inner: Arc<LayoutControllerInner>,
}

impl LayoutController {
    /// Creates a new layout controller bound to `workbench`.
    #[must_use]
    pub fn new(workbench: WorkbenchManager) -> Self {
        let (snapshot_tx, _) = watch::channel(LayoutShellSnapshot::default());
        let (scene_tx, _) = watch::channel(None);
        Self {
            inner: Arc::new(LayoutControllerInner {
                workbench,
                computers: OnceLock::new(),
                watch_hubs: Mutex::default(),
                client: RwLock::new(None),
                reconcile_lock: tokio::sync::Mutex::new(()),
                attach_lock: tokio::sync::Mutex::new(()),
                spawner: OnceLock::new(),
                snapshot_tx,
                scene_tx,
                revision: AtomicU64::new(0),
                live_resize_presents: AtomicU64::new(0),
                clipboard: Mutex::new(None),
                mounted_layout_panes: Mutex::new(BTreeMap::new()),
                #[cfg(target_os = "macos")]
                hidden_pane_sizing: Mutex::new(None),
                pane_edit_notice: Mutex::default(),
                shell_completions: Mutex::default(),
                #[cfg(target_os = "macos")]
                pending_input: Mutex::default(),
                agent_states: RwLock::new(BTreeMap::new()),
                preferred_theme: RwLock::new(ThemeMode::Dark),
                worktree_picker: Mutex::default(),
                stage_size: RwLock::new(StageSize::new(1120.0, 740.0)),
                active_task_cancel: Mutex::new(None),
                sidebar: OnceLock::new(),
                sidebar_inbox: OnceLock::new(),
                close_questions: Mutex::default(),
                worktree_paths: Mutex::default(),
                background_edit: Arc::default(),
            }),
        }
    }

    /// Applies persisted shell theme before any window/client attaches so typed startup
    /// projections (layout snapshot and window chrome) are correct without a WebView.
    pub(crate) fn apply_persisted_theme(&self, theme: ThemeMode) {
        *self
            .inner
            .preferred_theme
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = theme;
        let mut next = self.snapshot();
        next.theme = match theme {
            ThemeMode::Light => String::from("light"),
            ThemeMode::Dark => String::from("dark"),
        };
        next.revision = self.inner.revision.fetch_add(1, Ordering::Relaxed) + 1;
        let _ = self.inner.snapshot_tx.send_replace(next);
    }

    /// Starts observing `WorkbenchManager::subscribe_connected_core()` so `LayoutClient` attaches
    /// automatically as soon as the local Host daemon connects.
    pub fn start_auto_attach(&self, runtime: &ShellRuntime) {
        let controller = self.clone();
        let _ = self.inner.spawner.set(runtime.spawner());
        let shutdown = runtime.shutdown_token();
        let mut connected_rx = self.inner.workbench.subscribe_connected_core();
        let mut window_rx = self.inner.workbench.window_demand().subscribe();

        runtime.spawn_tracked(async move {
            let mut attached_handle: Option<ConnectedCoreHandle> = None;
            loop {
                if shutdown.is_cancelled() {
                    break;
                }
                if !*window_rx.borrow_and_update() {
                    controller.pause_window_work().await;
                    attached_handle = None;
                    tokio::select! {
                        () = shutdown.cancelled() => break,
                        changed = window_rx.changed() => {
                            if changed.is_err() {
                                break;
                            }
                        }
                    }
                    continue;
                }

                let next_handle = connected_rx.borrow_and_update().clone();
                match next_handle {
                    Some(handle) => {
                        let already_attached = attached_handle
                            .as_ref()
                            .is_some_and(|current| same_connected_core(current, &handle));
                        if !already_attached {
                            // Reopen must resume terminal streams before mounting/reconciling panes.
                            let _ = controller.inner.workbench.resume_window_work().await;
                            let _ = controller.attach_connected_core(handle.clone(), None).await;
                            attached_handle = Some(handle);
                        }
                    }
                    None => {
                        if attached_handle.is_some() {
                            controller.pause_window_work().await;
                            attached_handle = None;
                        }
                    }
                }

                tokio::select! {
                    () = shutdown.cancelled() => break,
                    changed = window_rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                    }
                    changed = connected_rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                    }
                }
            }
            controller.pause_window_work().await;
        });
    }

    pub(crate) fn observe_shell_completion(
        &self,
        env: &EnvironmentClient,
        event: &sigo_environment_client::EnvironmentStreamEvent,
        spawner: &RuntimeSpawner,
    ) {
        let in_use = |current: Option<EnvironmentClient>| {
            current.is_some_and(|current| current.same_client(env))
        };
        let front = self.inner.workbench.connected_core().map(|core| core.env);
        if !in_use(self.inner.workbench.active_environment()) && !in_use(front) {
            return;
        }
        self.inner
            .shell_completions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .ingest(env, event);
        if let Some(handle) = self.inner.workbench.connected_core()
            && handle.env.same_client(env)
        {
            self.collapse_retained_shells(&handle, spawner);
        }
    }

    fn collapse_retained_shells(&self, handle: &ConnectedCoreHandle, spawner: &RuntimeSpawner) {
        let Some(client) = self.client_for_target(handle) else {
            return;
        };
        let intents = client.with_current_view(|view| {
            self.inner
                .shell_completions
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .take_matches(&handle.env, view)
        });
        for intent in intents {
            let controller = self.clone();
            let client = client.clone();
            let handle = handle.clone();
            spawner.spawn_tracked(async move {
                let LayoutIntent::CollapseFinishedShell {
                    space_id, tab_id, ..
                } = &intent
                else {
                    return;
                };
                let result = client
                    .collapse_finished_shell_if(intent.clone(), || {
                        let selected_core = controller
                            .inner
                            .workbench
                            .connected_core()
                            .is_some_and(|connected| {
                                connected.core_id == handle.core_id
                                    && connected.env.same_client(&handle.env)
                            });
                        client.with_current_view(|view| {
                            let selected_tab = view.active_space_id.as_ref() == Some(space_id)
                                && view.active_tab_id.as_ref() == Some(tab_id);
                            controller
                                .inner
                                .shell_completions
                                .lock()
                                .unwrap_or_else(std::sync::PoisonError::into_inner)
                                .update_claim(
                                    &handle.env,
                                    &handle.core_id,
                                    &intent,
                                    selected_core && selected_tab,
                                )
                        })
                    })
                    .await;
                controller
                    .inner
                    .shell_completions
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .update_claim(&handle.env, &handle.core_id, &intent, false);
                if result.is_err() && controller.client_for_target(&handle).is_some() {
                    controller.record_pane_edit_notice(
                        "Could not close the exited shell. Close the pane to dismiss it.",
                    );
                    controller.reconcile_and_publish().await;
                }
            });
        }
    }

    fn watch_retained_shells(
        &self,
        handle: ConnectedCoreHandle,
        client: &LayoutClient,
        spawner: &RuntimeSpawner,
    ) {
        let controller = self.clone();
        let mut rx = client.subscribe();
        let spawner_for_actions = spawner.clone();
        let shutdown = spawner.shutdown_token();
        spawner.spawn_tracked(async move {
            loop {
                let _ = rx.borrow_and_update();
                controller.collapse_retained_shells(&handle, &spawner_for_actions);
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    changed = rx.changed() => {
                        if changed.is_err() || controller.client_for_target(&handle).is_none() {
                            break;
                        }
                    }
                }
            }
        });
    }

    /// Releases the window-only layout stream subscription and 50 ms metadata coalesce task.
    /// The last published layout snapshot stays resident for a prompt window reopen.
    pub async fn pause_window_work(&self) {
        let cancel = self
            .inner
            .active_task_cancel
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(cancel) = cancel {
            cancel.cancel();
        }
        let active = self
            .inner
            .client
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(active) = active {
            #[cfg(target_os = "macos")]
            active.presenter_active.store(false, Ordering::Release);
            active.client.shutdown().await;
            self.inner
                .workbench
                .unmount_pane_if_present(&PaneId::from_static(PEEK_PANE_ID));
        }
        self.release_watch_hubs().await;
    }

    /// Reattaches the layout stream for the current connected core after window reopen.
    pub async fn resume_window_work(&self) {
        if !self.inner.workbench.window_demand().is_open() {
            return;
        }
        if let Some(handle) = self.inner.workbench.connected_core() {
            let _ = self.attach_connected_core(handle, None).await;
        }
    }

    /// Queries `WorktreeService/GetAgentAvailability` on the connected local core (`DP-063`, `SIGO-1107`).
    /// Returns all `"unspecified"` when no core is connected so the Create menu stays usable offline.
    pub async fn agent_availability(&self) -> Result<AgentAvailabilityVm, ShellError> {
        let Some(connected) = self.inner.workbench.connected_core() else {
            return Ok(AgentAvailabilityVm::default());
        };
        let info = connected
            .env
            .get_agent_availability(&connected.core_id)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        Ok(AgentAvailabilityVm::from(info))
    }

    /// Returns the workbench manager owning the shared window demand and terminal session.
    #[must_use]
    pub(crate) fn workbench(&self) -> &WorkbenchManager {
        &self.inner.workbench
    }

    pub fn snapshot(&self) -> LayoutShellSnapshot {
        let mut snap = self.inner.snapshot_tx.borrow().clone();
        snap.live_resize_present_count = self.inner.live_resize_presents.load(Ordering::Acquire);
        snap
    }

    /// Returns the latest raw layout scene view used by the shared Files root resolver (`Decision 0113`).
    #[must_use]
    pub fn current_scene(&self) -> Option<LayoutSceneView> {
        self.inner.scene_tx.borrow().clone()
    }

    /// Returns the measured stage size in points (`SIGO-1117`).
    #[must_use]
    pub fn stage_size(&self) -> StageSize {
        self.current_stage_size()
    }

    /// Keeps layout focus in sync when AppKit focuses a terminal through a pointer event.
    #[cfg(target_os = "macos")]
    pub(crate) fn focus_native_terminal(&self, pane_id: &PaneId) {
        if let Some(client) = self.current_client() {
            client.focus_visible_pane(pane_id);
        }
    }

    #[cfg(target_os = "macos")]
    fn pending_input(&self) -> std::sync::MutexGuard<'_, pending_input::PendingInput> {
        self.inner
            .pending_input
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn selected_pane(&self) -> Option<PaneId> {
        self.current_client()
            .and_then(|client| client.with_current_view(|view| view.focused_pane_id.clone()))
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn pending_text_owner(&self, responder_pane_id: &PaneId) -> Option<PaneId> {
        if responder_pane_id.as_str() == PEEK_PANE_ID {
            return None;
        }
        let focused = self.selected_pane()?;
        let input = self.pending_input();
        (input.waits(&focused) || &focused != responder_pane_id && input.contains(&focused))
            .then_some(focused)
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn blocks_pending_pane_input(&self, responder_pane_id: &PaneId) -> bool {
        if responder_pane_id.as_str() == PEEK_PANE_ID {
            return false;
        }
        let Some(client) = self.current_client() else {
            return false;
        };
        client.with_current_view(|view| {
            let input = self.pending_input();
            view.closing_pane_ids
                .iter()
                .any(|id| id == responder_pane_id)
                || view
                    .waiting_pane_ids
                    .iter()
                    .any(|id| id == responder_pane_id)
                || view
                    .focused_pane_id
                    .as_ref()
                    .is_some_and(|id| view.waiting_pane_ids.contains(id))
                || input.waits(responder_pane_id)
                || view.focused_pane_id.as_ref().is_some_and(|focused| {
                    input.waits(focused)
                        || focused != responder_pane_id
                            && (input.has_waiters() || input.contains(focused))
                })
        })
    }

    #[cfg(target_os = "macos")]
    fn secure_pending_input(&self) -> bool {
        let secure = self.inner.workbench.interactions().secure_input_snapshot();
        secure.manual_enabled
            || secure.password_prompt_active
            || secure.os_active
            || secure.os_reported_enabled
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn commit_pending_text(
        &self,
        id: &PaneId,
        text: &str,
        responder: &sigo_terminal_client::TerminalPane,
        secure_at_admission: bool,
    ) {
        let secure = secure_at_admission
            || responder.is_input_gated()
            || self.pending_text_is_secure(responder);
        if let Some(client) = self.current_client() {
            client.with_current_view(|view| {
                let mut input = self.pending_input();
                let environment_id = self.pending_input_environment(view);
                if input
                    .reconcile_binding(id, current_input_binding(view, id, environment_id.as_ref()))
                {
                    let pane = self.inner.workbench.terminal_pane(id);
                    input.commit(id, text, pane.as_deref(), secure);
                }
            });
        }
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn pending_text_is_secure(&self, pane: &sigo_terminal_client::TerminalPane) -> bool {
        pane.is_password_input() || self.secure_pending_input()
    }

    #[cfg(target_os = "macos")]
    fn pending_input_environment(&self, view: &LayoutSceneView) -> Option<EnvironmentId> {
        self.inner
            .workbench
            .connected_core()
            .filter(|handle| handle.core_id == view.core_id)
            .map(|handle| handle.environment_id)
    }

    #[cfg(target_os = "macos")]
    fn drain_pending_input(&self, view: &LayoutSceneView) {
        let mut input = self.pending_input();
        let secure = input.has_waiters() && self.secure_pending_input();
        let environment_id = self.pending_input_environment(view);
        for id in input.ids() {
            if input.reconcile_binding(
                &id,
                current_input_binding(view, &id, environment_id.as_ref()),
            ) && let Some(pane) = self.inner.workbench.terminal_pane(&id)
            {
                input.drain(&id, &pane, secure);
            }
        }
    }

    pub(crate) fn can_split_focused_terminal(&self) -> bool {
        let Some(client) = self.current_client() else {
            return false;
        };
        let scene = client.snapshot();
        scene
            .focused_pane_id
            .as_ref()
            .is_some_and(|id| scene.waiting_pane_ids.contains(id))
            || scene
                .focused_pane_id
                .as_ref()
                .and_then(|id| scene.model.locate_pane(id))
                .is_some_and(|(_, _, pane)| pane.terminal_id().is_some())
    }

    /// Subscribes to layout snapshot updates.
    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<LayoutShellSnapshot> {
        self.inner.snapshot_tx.subscribe()
    }

    /// Subscribes to raw `LayoutSceneView` updates for `sigo-shell-client` projection.
    #[must_use]
    pub fn subscribe_scene(&self) -> watch::Receiver<Option<LayoutSceneView>> {
        self.inner.scene_tx.subscribe()
    }

    /// Returns the latest clipboard text written by `CopyTerminalId` (`DP-049`).
    #[must_use]
    pub fn clipboard_text(&self) -> String {
        self.copied_terminal()
            .map_or_else(String::new, TerminalId::into_inner)
    }

    fn copied_terminal(&self) -> Option<TerminalId> {
        self.inner
            .clipboard
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Records a synchronized `CATransaction` live-resize presentation (`DP-052`, Gate 8) without
    /// publishing a snapshot to QuickJS (0 JS commits during live resize / divider drag).
    pub fn record_live_resize_present(&self) -> u64 {
        self.inner
            .live_resize_presents
            .fetch_add(1, Ordering::AcqRel)
            + 1
    }

    /// Updates macOS native full-screen alignment state from `NSWindow` notifications (`DP-050`).
    pub fn set_full_screen_from_window(&self, full_screen: bool) {
        if let Some(client) = self.current_client() {
            client.set_full_screen(full_screen);
        }
    }

    fn current_stage_size(&self) -> StageSize {
        *self
            .inner
            .stage_size
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn set_stage_size_internal(&self, width: f64, height: f64) -> bool {
        let next = StageSize::new(width, height);
        if !next.is_valid() {
            return false;
        }
        let mut guard = self
            .inner
            .stage_size
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if (guard.width - next.width).abs() < 0.5 && (guard.height - next.height).abs() < 0.5 {
            return false;
        }
        *guard = next;
        true
    }

    fn solve_active_geometry(&self, view: &LayoutSceneView) -> SolvedLayoutGeometry {
        let active_tab = view
            .active_space_id
            .as_ref()
            .and_then(|id| view.model.space(id))
            .and_then(|space| {
                view.active_tab_id
                    .as_ref()
                    .and_then(|tid| space.tabs.iter().find(|t| &t.id == tid))
            });
        let Some(tab) = active_tab else {
            return SolvedLayoutGeometry::default();
        };
        solve_layout_geometry_with_overrides(
            &tab.root,
            self.current_stage_size(),
            view.zoomed_pane_id.as_ref(),
            &live_weights(view),
        )
    }

    /// Captures the active split for an AppKit-only drag preview.
    #[cfg(target_os = "macos")]
    pub(crate) fn begin_native_divider_drag(
        &self,
        split_id: &SplitId,
        divider_index: usize,
        stage_size: StageSize,
    ) -> Option<NativeDividerDrag> {
        let view = self.current_client()?.snapshot();
        let space_id = view.active_space_id.as_ref()?;
        let tab_id = view.active_tab_id.as_ref()?;
        let tab = view.model.tab(space_id, tab_id)?;
        let preview = DividerDragSession::for_split(
            space_id,
            tab_id,
            &tab.root,
            split_id,
            divider_index,
            self.infer_writer_mode(&view),
        )?;
        let geometry = solve_layout_geometry_with_overrides(
            &tab.root,
            stage_size,
            view.zoomed_pane_id.as_ref(),
            &[],
        );
        let extent = geometry.divider(split_id, divider_index)?.container_extent;
        if extent <= 0.0 {
            return None;
        }
        let _ = self.set_stage_size_internal(stage_size.width, stage_size.height);
        Some(NativeDividerDrag {
            preview,
            root: tab.root.clone(),
            extent,
            stage_size,
            version: view.version,
            core_id: view.core_id,
        })
    }

    /// Persists the final preview against the version observed at pointer down.
    #[cfg(target_os = "macos")]
    pub(crate) async fn finish_native_divider_drag(&self, drag: &NativeDividerDrag) {
        let Some(client) = self.current_client() else {
            return;
        };
        if client.core_id() != &drag.core_id {
            return;
        }
        if let Some(intent) = drag.preview.into_resize_intent()
            && let Err(error) = client.edit_at_version(drag.version, intent).await
        {
            tracing::debug!(%error, "Divider resize did not commit");
        }
        let _ = self.publish_if_changed(&client.snapshot());
    }

    /// Gets the authoritative geometry at the point where AppKit hands back the viewport.
    #[cfg(target_os = "macos")]
    pub(crate) fn settled_divider_geometry(
        &self,
        drag: &NativeDividerDrag,
    ) -> Option<SolvedLayoutGeometry> {
        let view = self.current_client()?.snapshot();
        (view.core_id == drag.core_id
            && view.active_space_id.as_ref() == Some(&drag.preview.space_id)
            && view.active_tab_id.as_ref() == Some(&drag.preview.tab_id))
        .then(|| self.solve_active_geometry(&view))
    }

    /// Called directly from native AppKit `sigo.divider` on double-click — equalizes split weights.
    pub fn handle_native_divider_double_click(&self, split_id: SplitId, spawner: &RuntimeSpawner) {
        let controller = self.clone();
        spawner.spawn_tracked(async move {
            let _ = controller.equalize_split_async(&split_id).await;
        });
    }

    /// Dispatches a typed [`LayoutShellIntent`] asynchronously.
    pub async fn dispatch_intent_async(
        &self,
        intent: LayoutShellIntent,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        // The question is about the layout in front, so a Space of another target goes there first.
        if let LayoutShellIntent::CloseSpace {
            target: target @ Some(_),
            ..
        } = &intent
        {
            Box::pin(self.open_target(target.as_ref())).await?;
        }
        let Some(intent) = self.ask_before_closing(intent)? else {
            return Ok(match self.current_client() {
                Some(client) => self.publish_from_view(&client.snapshot()),
                None => self.snapshot(),
            });
        };
        let attention = PaneAttention::of(&intent);
        let focused_before = self.focused_pane();
        // Keep the bridge future small when callers dispatch through their own async commands.
        let outcome = Box::pin(self.apply_layout_intent(intent)).await;
        if outcome.is_ok()
            && let Some(focused) = self.focused_pane()
            && match attention {
                PaneAttention::Given => true,
                PaneAttention::IfFocusMoves => focused_before.as_ref() != Some(&focused),
                PaneAttention::None => false,
            }
        {
            self.inner.workbench.attend_pane(&focused);
        }
        if let Some((at, env, client)) = self.active_layout() {
            self.end_closed_programs(at, env, client);
        }
        outcome
    }

    /// The pane that has the keyboard, unless a Peek covers it.
    fn focused_pane(&self) -> Option<PaneId> {
        let view = self.current_client()?.snapshot();
        view.focused_pane_id
            .filter(|id| view.peek.is_none() && view.visible_pane_ids.contains(id))
    }

    #[expect(clippy::too_many_lines, reason = "split in SIGO-1256")]
    async fn apply_layout_intent(
        &self,
        intent: LayoutShellIntent,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        if let LayoutShellIntent::SetStageSize { width, height } = intent {
            let changed = self.set_stage_size_internal(width, height);
            if changed {
                return Ok(self.reconcile_and_publish().await);
            }
            return Ok(self.snapshot());
        }
        if let LayoutShellIntent::SetTheme { theme } = intent {
            *self
                .inner
                .preferred_theme
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = theme;
            if let Some(client) = self.current_client() {
                client.set_theme(theme);
                return Ok(self.reconcile_and_publish().await);
            }
            let mut next = self.snapshot();
            next.theme = match theme {
                ThemeMode::Light => String::from("light"),
                ThemeMode::Dark => String::from("dark"),
            };
            next.revision = self.inner.revision.fetch_add(1, Ordering::Relaxed) + 1;
            let _ = self.inner.snapshot_tx.send_replace(next.clone());
            return Ok(next);
        }
        if let LayoutShellIntent::CopyPendingInput { recovery_id } = &intent {
            #[cfg(target_os = "macos")]
            {
                let text = self.pending_input().recovery_text(recovery_id);
                if let Some(text) = text {
                    if !self
                        .inner
                        .workbench
                        .interactions()
                        .write_clipboard_text(&text)
                    {
                        return Err(ShellError::Workbench(String::from(
                            "Could not copy the unsent text. Try Copy again.",
                        )));
                    }
                    self.pending_input().discard(recovery_id);
                }
            }
            #[cfg(not(target_os = "macos"))]
            let _ = recovery_id;
            return Ok(self.reconcile_and_publish().await);
        }
        if let LayoutShellIntent::DiscardPendingInput { recovery_id } = &intent {
            #[cfg(target_os = "macos")]
            self.pending_input().discard(recovery_id);
            #[cfg(not(target_os = "macos"))]
            let _ = recovery_id;
            return Ok(self.reconcile_and_publish().await);
        }
        let intent = match intent {
            LayoutShellIntent::CreateSpace {
                name,
                folder,
                command,
                environment_id,
                machine_id,
            } => {
                return self
                    .create_space(
                        environment_id.as_ref(),
                        machine_id.as_ref(),
                        (name, folder, terminal_launch(command)),
                    )
                    .await;
            }
            LayoutShellIntent::RenameSpace {
                target,
                space_id,
                name,
            } => return self.rename_space(target, space_id, name).await,
            LayoutShellIntent::RenameTerminal {
                target,
                terminal_id,
                name,
            } => return self.rename_terminal(target, &terminal_id, name).await,
            other => other,
        };
        let client = match &intent {
            LayoutShellIntent::CreateTab { target, .. }
            | LayoutShellIntent::CloseSpace { target, .. }
            | LayoutShellIntent::SelectSpace { target, .. }
            | LayoutShellIntent::FocusTerminal { target, .. } => {
                self.open_target(target.as_ref()).await?
            }
            LayoutShellIntent::SelectRemoteMachine {
                environment_id,
                machine_id,
            } => {
                if let Err(error) = self
                    .select_layout_target(environment_id, Some(machine_id))
                    .await
                {
                    self.record_pane_edit_notice(
                        "Could not open the remote machine. Check its connection and select it again.",
                    );
                    self.reconcile_and_publish().await;
                    return Err(error);
                }
                return Ok(self.snapshot());
            }
            _ => self.ensure_client().await?,
        };
        match intent {
            LayoutShellIntent::SyncLayout { retry_pane_id } => {
                client
                    .refresh()
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                if let Some(pane_id) = retry_pane_id {
                    let _reconcile = self.inner.reconcile_lock.lock().await;
                    client.with_current_view(|view| {
                        if self
                            .inner
                            .workbench
                            .terminal_pane(&pane_id)
                            .is_some_and(|pane| {
                                pane.address().core_id == view.core_id
                                    && view
                                        .model
                                        .locate_pane(&pane_id)
                                        .and_then(|(_, _, pane)| pane.terminal_id())
                                        == Some(&pane.address().terminal_id)
                                    && pane.view_model().control_state == ControlPhase::Unmounted
                            })
                        {
                            self.inner.workbench.unmount_pane_if_present(&pane_id);
                        }
                    });
                }
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::CreateTab {
                space_id,
                command,
                name,
                ..
            } => {
                let _ = client
                    .create_tab(space_id, terminal_launch(command), name)
                    .await
                    .map_err(|err| self.front_error(&err))?;
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::CreateAgentTab {
                space_id,
                preset,
                prompt,
                name,
            } => {
                let _ = client
                    .create_agent_tab(space_id, preset, prompt, name)
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::CreateSplit {
                pane_id,
                direction,
                command,
                name,
            } => {
                let run = match command {
                    Some(cmd) if !cmd.trim().is_empty() => TerminalLaunch::Command { command: cmd },
                    _ => TerminalLaunch::Shell,
                };
                #[cfg(target_os = "macos")]
                let mut registration = None;
                #[cfg(target_os = "macos")]
                let environment_id = self
                    .inner
                    .workbench
                    .connected_core()
                    .map(|core| core.environment_id);
                let result = client
                    .create_split_with_preview(pane_id.as_ref(), direction, run, name, |id| {
                        #[cfg(target_os = "macos")]
                        {
                            registration = Some(pending_input::SplitRegistration::new(
                                &self.inner.pending_input,
                                id,
                            ));
                        }
                        #[cfg(not(target_os = "macos"))]
                        let _ = id;
                    })
                    .await;
                #[cfg(target_os = "macos")]
                if let Some(registration) = registration
                    && let Ok(Some(outcome)) = &result
                {
                    registration.confirm(outcome, client.core_id(), environment_id);
                }
                if let Err(error) = result {
                    return self.report_split_error(error).await;
                }
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::SplitPane {
                space_id,
                tab_id,
                pane_id,
                terminal,
                direction,
                title,
            } => {
                let snap = client.snapshot();
                let sp = space_id
                    .or(snap.active_space_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Space")))?;
                let tb = tab_id
                    .or(snap.active_tab_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Tab")))?;
                let pn = pane_id
                    .or(snap.focused_pane_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no focused Pane")))?;
                #[cfg(target_os = "macos")]
                let mut registration = None;
                #[cfg(target_os = "macos")]
                let environment_id = self
                    .inner
                    .workbench
                    .connected_core()
                    .map(|core| core.environment_id);
                let result = client
                    .split_existing_terminal((sp, tb, pn), terminal, direction, title, |id| {
                        #[cfg(target_os = "macos")]
                        {
                            registration = Some(pending_input::SplitRegistration::new(
                                &self.inner.pending_input,
                                id,
                            ));
                        }
                        #[cfg(not(target_os = "macos"))]
                        let _ = id;
                    })
                    .await;
                #[cfg(target_os = "macos")]
                if let Some(registration) = registration
                    && let Ok(outcome) = &result
                {
                    registration.confirm(outcome, client.core_id(), environment_id);
                }
                if let Err(error) = result {
                    return self.report_split_error(error).await;
                }
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::OpenFilePane {
                environment_id,
                core_id,
                path,
                direction,
            } => {
                let file = file_actions::FileOnComputer {
                    environment_id,
                    core_id,
                    path,
                };
                self.open_file_pane(&client, file, direction.unwrap_or(SplitDirection::Right))
                    .await
            }
            LayoutShellIntent::InsertFile { pane_id } => self.insert_file(&client, pane_id).await,
            LayoutShellIntent::ClosePane {
                space_id,
                tab_id,
                pane_id,
                disposition,
            } => {
                let snap = client.snapshot();
                let (sp, tb, pn) = pane_to_close(
                    &snap.model,
                    (space_id, tab_id, pane_id),
                    (
                        snap.active_space_id,
                        snap.active_tab_id,
                        snap.focused_pane_id,
                    ),
                )?;
                let disposition = disposition.unwrap_or(CloseDisposition::Keep);
                match client.close_pane(sp, tb, pn, disposition).await {
                    Err(error) => {
                        let message = if disposition == CloseDisposition::End {
                            "Could not end the terminal. Check the terminal list and try again."
                        } else {
                            "Could not close the pane. Check the current layout and try again."
                        };
                        return self.report_pane_edit_error(error, message).await;
                    }
                    Ok(sigo_layout_client::LayoutEditResult::Settled {
                        release_failures, ..
                    }) if !release_failures.is_empty() => {
                        self.record_pane_edit_notice(
                            "Could not end the terminal. Check the terminal list and try again.",
                        );
                    }
                    Ok(_) => {}
                }
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::CloseTab {
                space_id,
                tab_id,
                disposition,
            } => {
                let snap = client.snapshot();
                let sp = space_id
                    .or(snap.active_space_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Space")))?;
                let tb = tab_id
                    .or(snap.active_tab_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Tab")))?;
                let _ = client
                    .close_tab(sp, tb, disposition.unwrap_or(CloseDisposition::Keep))
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::QueueRapidClosePane {
                space_id,
                tab_id,
                pane_id,
                disposition,
            } => {
                let snap = client.snapshot();
                let sp = space_id
                    .or(snap.active_space_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Space")))?;
                let tb = tab_id
                    .or(snap.active_tab_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Tab")))?;
                client.queue_rapid_close(LayoutIntent::ClosePane {
                    space_id: sp,
                    tab_id: tb,
                    pane_id,
                    disposition: disposition.unwrap_or(CloseDisposition::Keep),
                });
                Ok(self.snapshot())
            }
            LayoutShellIntent::FlushRapidCloses => {
                let _ = client
                    .flush_coalesced_closes()
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::ReopenClosed => {
                let _ = client
                    .reopen_closed()
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::CloseSpace { space_id, .. } => {
                self.close_space(&client, space_id).await
            }
            LayoutShellIntent::RenameTab {
                space_id,
                tab_id,
                name,
            } => {
                let snap = client.snapshot();
                let sp = space_id
                    .or(snap.active_space_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Space")))?;
                let tb = tab_id
                    .or(snap.active_tab_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Tab")))?;
                let _ = client
                    .rename_space_or_tab(sp, Some(tb), name)
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::RerunPane { pane_id } => {
                let connected = self
                    .inner
                    .workbench
                    .connected_core()
                    .ok_or_else(|| ShellError::Notice(computer_offline("")))?;
                let terminal_id = client
                    .with_current_view(|view| {
                        view.model
                            .locate_pane(&pane_id)
                            .and_then(|(_, _, pane)| pane.terminal_id().cloned())
                    })
                    .ok_or_else(|| ShellError::Workbench("no terminal in this pane".into()))?;
                connected
                    .env
                    .rerun_terminal(&connected.environment_id, &connected.core_id, &terminal_id)
                    .await
                    .map_err(|err| ShellError::from_environment(&connected.computer_name, err))?;
                client
                    .refresh()
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::RenamePane {
                space_id,
                tab_id,
                pane_id,
                name,
            } => {
                let snap = client.snapshot();
                let sp = space_id
                    .or(snap.active_space_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Space")))?;
                let tb = tab_id
                    .or(snap.active_tab_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Tab")))?;
                let pn = pane_id
                    .or(snap.focused_pane_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no focused Pane")))?;
                let _ = client
                    .rename_pane(sp, tb, pn, name)
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::MoveTab {
                space_id,
                tab_id,
                index,
            } => {
                let snap = client.snapshot();
                let sp = space_id
                    .or(snap.active_space_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Space")))?;
                let _ = client
                    .move_tab(sp, tab_id, index)
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::MovePane {
                space_id,
                tab_id,
                pane_id,
                target_pane_id,
                zone,
                expected_version,
            } => {
                let snap = client.snapshot();
                if let Some(expected) = expected_version
                    && snap.version != expected
                {
                    return Err(ShellError::Workbench(format!(
                        "layout version conflict: expected {expected}, current {}",
                        snap.version
                    )));
                }
                let sp = space_id
                    .or(snap.active_space_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Space")))?;
                let tb = tab_id
                    .or(snap.active_tab_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Tab")))?;
                let _ = client
                    .move_pane(
                        sp,
                        tb,
                        pane_id,
                        MovePaneTarget {
                            pane_id: target_pane_id,
                            zone,
                        },
                    )
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                let view = client.snapshot();
                if self.infer_writer_mode(&view) {
                    self.apply_solved_presize(&view, None, None);
                }
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::MovePaneToTab {
                space_id,
                source_tab_id,
                pane_id,
                target_tab_id,
                expected_version,
            } => {
                Box::pin(self.move_pane_to_tab_async(
                    client,
                    space_id,
                    source_tab_id,
                    pane_id,
                    target_tab_id,
                    expected_version,
                ))
                .await
            }
            LayoutShellIntent::DetachPaneToNewTab {
                space_id,
                source_tab_id,
                pane_id,
                expected_version,
            } => {
                Box::pin(self.detach_pane_to_new_tab_async(
                    client,
                    space_id,
                    source_tab_id,
                    pane_id,
                    expected_version,
                ))
                .await
            }
            LayoutShellIntent::ResizeSplit {
                space_id,
                tab_id,
                split_id,
                sizes,
            } => {
                let snap = client.snapshot();
                let sp = space_id
                    .or(snap.active_space_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Space")))?;
                let tb = tab_id
                    .or(snap.active_tab_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Tab")))?;
                let _ = client
                    .resize_split(sp, tb, split_id, sizes)
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                Ok(self.publish_from_view(&client.snapshot()))
            }
            // Pending-input, remote-machine and close-answer intents return above before a client is needed.
            LayoutShellIntent::SetStageSize { .. }
            | LayoutShellIntent::CopyPendingInput { .. }
            | LayoutShellIntent::DiscardPendingInput { .. }
            | LayoutShellIntent::AnswerCloseQuestion { .. }
            | LayoutShellIntent::SelectRemoteMachine { .. }
            | LayoutShellIntent::CreateSpace { .. }
            | LayoutShellIntent::RenameSpace { .. }
            | LayoutShellIntent::RenameTerminal { .. } => Ok(self.snapshot()),
            LayoutShellIntent::EqualizeSplit { split_id } => {
                self.equalize_split_async(&split_id).await
            }
            LayoutShellIntent::BeginDividerDrag {
                split_id,
                divider_index,
                writer_mode,
            } => {
                let mode =
                    writer_mode.unwrap_or_else(|| self.infer_writer_mode(&client.snapshot()));
                self.inner.workbench.set_viewer_fit_locked(!mode);
                let _ = client.begin_divider_drag(&split_id, divider_index, mode);
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::UpdateDividerDrag {
                delta_fraction,
                total_cols,
                total_rows,
            } => {
                if let Some(drag) = client.update_divider_drag(delta_fraction)
                    && drag.should_resize_pty()
                {
                    self.apply_drag_presize(&client.snapshot(), total_cols, total_rows);
                    let _ = self
                        .inner
                        .live_resize_presents
                        .fetch_add(1, Ordering::AcqRel);
                }
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::FinishDividerDrag => self.finish_divider_drag_async().await,
            LayoutShellIntent::BeginPaneResize { pane_id } => {
                Ok(self.begin_pane_resize(pane_id.as_ref()))
            }
            LayoutShellIntent::StepPaneResize { direction } => Ok(self.step_pane_resize(direction)),
            LayoutShellIntent::FinishPaneResize => Ok(self.finish_pane_resize_async().await),
            LayoutShellIntent::CancelPaneResize => Ok(self.cancel_pane_resize()),
            LayoutShellIntent::SelectSpace { space_id, .. } => {
                client.select_space(&space_id);
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::SelectTab {
                space_id, tab_id, ..
            } => {
                let view = client.snapshot();
                let sp = space_id
                    .or_else(|| Some(view.model.space_of_tab(&tab_id)?.id.clone()))
                    .or(view.active_space_id)
                    .ok_or_else(|| ShellError::Workbench(String::from("no active Space")))?;
                client.select_tab(&sp, &tab_id);
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::StepTab { delta } => {
                client.step_tab(delta);
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::FocusPane { pane_id } => {
                client.focus_pane(&pane_id);
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::FocusTerminal { terminal_id, .. } => {
                client.focus_terminal(&terminal_id);
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::FocusPaneDirection { direction } => {
                client.focus_pane_direction(direction);
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::StepPaneFocus { delta } => {
                client.step_pane_focus(delta);
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::ToggleZoomPane => {
                client.toggle_zoom_focused_pane();
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::OpenPeek {
                terminal_id,
                title,
                parent_terminal_id,
                parent_title,
                status,
                initial_cols,
                initial_rows,
                helpers,
            } => {
                let cols = initial_cols.unwrap_or(96).max(2);
                let rows = initial_rows.unwrap_or(28).max(1);
                let resolved_title = title.unwrap_or_else(|| terminal_id.to_string());
                let parent = parent_terminal_id
                    .map(|pid| (pid.clone(), parent_title.unwrap_or_else(|| pid.to_string())));
                // Publish Peek header immediately (`loading = true`) before mounting/first frame (`DP-067`, `DP-070`).
                let view = client.open_peek(
                    terminal_id.clone(),
                    resolved_title,
                    parent,
                    status.unwrap_or(AgentState::InProgress),
                    cols,
                    rows,
                    helpers.unwrap_or_default(),
                );
                let _ = self.publish_from_view(&view);

                // The Peek observes until a key, paste or click (`DP-064`); its surface measures the grid.
                self.inner
                    .workbench
                    .unmount_pane_if_present(&PaneId::from_static(PEEK_PANE_ID));
                let _ = self
                    .inner
                    .workbench
                    .mount_overlay_pane(PaneId::from_static(PEEK_PANE_ID), terminal_id, true)
                    .await;
                let _ = self.inner.workbench.sync_store_snapshot();
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::MarkPeekFrameArrived => {
                let view = client.mark_peek_frame_arrived();
                Ok(self.publish_from_view(&view))
            }
            LayoutShellIntent::PeekSendKey { code, text, mods } => {
                let view = client.peek_take_control();
                if let Some(pane) = self
                    .inner
                    .workbench
                    .terminal_pane(&PaneId::from_static(PEEK_PANE_ID))
                {
                    pane.set_focused(true);
                    let (key, unshifted) = keys::from_w3c_code(&code);
                    let text_ref = text.as_deref().unwrap_or("");
                    let key_mods = KeyMods::from_bits(mods.unwrap_or(0));
                    let _ = pane.send_key(
                        &KeyInput {
                            action: KeyAction::Press,
                            key,
                            mods: key_mods,
                            consumed_mods: KeyMods::NONE,
                            composing: false,
                            text: text_ref,
                            unshifted_codepoint: unshifted,
                        },
                        OptionAsAlt::True,
                    );
                }
                Ok(self.publish_from_view(&view))
            }
            LayoutShellIntent::PeekTakeControl => {
                let view = client.peek_take_control();
                if let Some(pane) = self
                    .inner
                    .workbench
                    .terminal_pane(&PaneId::from_static(PEEK_PANE_ID))
                {
                    pane.set_focused(true);
                    pane.request_take();
                }
                Ok(self.publish_from_view(&view))
            }
            LayoutShellIntent::PeekMarkExited { exit_code } => {
                let view = client.peek_mark_exited(exit_code);
                Ok(self.publish_from_view(&view))
            }
            LayoutShellIntent::PeekToggleFit => {
                let view = client.peek_toggle_fit();
                Ok(self.publish_from_view(&view))
            }
            LayoutShellIntent::PeekToggleMenu => {
                let view = client.peek_toggle_menu();
                Ok(self.publish_from_view(&view))
            }
            LayoutShellIntent::PeekBrowseHelper {
                terminal_id,
                title,
                status,
            } => {
                let view = client.peek_browse_helper(
                    terminal_id.clone(),
                    title,
                    status.unwrap_or(AgentState::InProgress),
                );
                let _ = self.publish_from_view(&view);
                self.inner
                    .workbench
                    .unmount_pane_if_present(&PaneId::from_static(PEEK_PANE_ID));
                let _ = self
                    .inner
                    .workbench
                    .mount_overlay_pane(PaneId::from_static(PEEK_PANE_ID), terminal_id, true)
                    .await;
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::PeekNavigateParent => {
                let view = client.peek_navigate_parent();
                if let Some(peek) = view.peek.as_ref() {
                    self.inner
                        .workbench
                        .unmount_pane_if_present(&PaneId::from_static(PEEK_PANE_ID));
                    let _ = self
                        .inner
                        .workbench
                        .mount_overlay_pane(
                            PaneId::from_static(PEEK_PANE_ID),
                            peek.terminal_id.clone(),
                            true,
                        )
                        .await;
                }
                Ok(self.publish_from_view(&view))
            }
            LayoutShellIntent::PinPeek { direction } => {
                self.inner
                    .workbench
                    .unmount_pane_if_present(&PaneId::from_static(PEEK_PANE_ID));
                let _ = client
                    .pin_peek(direction.unwrap_or(SplitDirection::Right))
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::ClosePeek => {
                client.close_peek();
                Ok(self.reconcile_and_publish().await)
            }
            LayoutShellIntent::CopyTerminalId { terminal_id } => {
                let copied = terminal_id
                    .or_else(|| client.active_copy_terminal_id())
                    .ok_or_else(|| ShellError::Workbench(String::from("no terminal to copy")))?;
                if !self
                    .inner
                    .workbench
                    .interactions()
                    .write_clipboard_text(copied.as_str())
                {
                    return Err(ShellError::Workbench(String::from(
                        "the clipboard refused the terminal ID",
                    )));
                }
                *self
                    .inner
                    .clipboard
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(copied);
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::SetFullScreen { full_screen } => {
                let view = client.set_full_screen(full_screen);
                Ok(self.publish_from_view(&view))
            }
            LayoutShellIntent::SetTheme { theme } => {
                let view = client.set_theme(theme);
                Ok(self.publish_from_view(&view))
            }
            LayoutShellIntent::DismissUndoToast { seq } => {
                let view = client.dismiss_undo_toast(seq);
                Ok(self.publish_from_view(&view))
            }
            LayoutShellIntent::OpenWorktreePicker {
                target,
                mode,
                space_id,
            } => {
                self.open_worktree_picker(&client, mode.as_deref(), target, space_id)
                    .await
            }
            LayoutShellIntent::SetWorktreePickerMode { mode } => {
                self.worktree_picker().set_mode(&mode);
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::FilterWorktrees { query } => {
                self.worktree_picker().set_query(query);
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::CloseWorktreePicker => {
                self.worktree_picker().close();
                Ok(self.publish_from_view(&client.snapshot()))
            }
            LayoutShellIntent::EnterWorktree { path } => {
                self.enter_worktree(&client, WorktreeEntry::Checkout(path))
                    .await
            }
            LayoutShellIntent::EnterWorktreeBranch { branch } => {
                self.enter_worktree(&client, WorktreeEntry::NewBranch(branch))
                    .await
            }
        }
    }

    /// Gracefully shuts down the active `LayoutClient` without blocking the caller's thread.
    pub async fn shutdown_async(&self) {
        self.pause_window_work().await;
    }

    async fn move_pane_to_tab_async(
        &self,
        client: LayoutClient,
        space_id: Option<SpaceId>,
        source_tab_id: Option<TabId>,
        pane_id: PaneId,
        target_tab_id: TabId,
        expected_version: Option<u64>,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let snap = client.snapshot();
        if let Some(expected) = expected_version
            && snap.version != expected
        {
            return Err(ShellError::Workbench(format!(
                "layout version conflict: expected {expected}, current {}",
                snap.version
            )));
        }
        let sp = space_id
            .or(snap.active_space_id)
            .ok_or_else(|| ShellError::Workbench(String::from("no active Space")))?;
        let src_tb = source_tab_id
            .or(snap.active_tab_id)
            .ok_or_else(|| ShellError::Workbench(String::from("no active Tab")))?;
        let _ = client
            .move_pane_to_tab(sp, src_tb, pane_id, target_tab_id)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let view = client.snapshot();
        if self.infer_writer_mode(&view) {
            self.apply_solved_presize(&view, None, None);
        }
        Ok(self.reconcile_and_publish().await)
    }

    async fn detach_pane_to_new_tab_async(
        &self,
        client: LayoutClient,
        space_id: Option<SpaceId>,
        source_tab_id: Option<TabId>,
        pane_id: PaneId,
        expected_version: Option<u64>,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let snap = client.snapshot();
        if let Some(expected) = expected_version
            && snap.version != expected
        {
            return Err(ShellError::Workbench(format!(
                "layout version conflict: expected {expected}, current {}",
                snap.version
            )));
        }
        let sp = space_id
            .or(snap.active_space_id)
            .ok_or_else(|| ShellError::Workbench(String::from("no active Space")))?;
        let src_tb = source_tab_id
            .or(snap.active_tab_id)
            .ok_or_else(|| ShellError::Workbench(String::from("no active Tab")))?;
        let _ = client
            .detach_pane_to_new_tab(sp, src_tb, pane_id)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let view = client.snapshot();
        if self.infer_writer_mode(&view) {
            self.apply_solved_presize(&view, None, None);
        }
        Ok(self.reconcile_and_publish().await)
    }

    async fn finish_divider_drag_async(&self) -> Result<LayoutShellSnapshot, ShellError> {
        let client = self.ensure_client().await?;
        let should_resize_pty = client
            .snapshot()
            .divider_drag
            .as_ref()
            .is_some_and(|d| d.should_resize_pty() && d.dirty);
        let _ = client
            .finish_divider_drag()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let view = client.snapshot();
        if should_resize_pty {
            self.apply_solved_presize(&view, None, None);
        }
        Ok(self.reconcile_and_publish().await)
    }

    async fn equalize_split_async(
        &self,
        split_id: &SplitId,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let client = self.ensure_client().await?;
        let snap = client.snapshot();
        let sp = snap
            .active_space_id
            .clone()
            .ok_or_else(|| ShellError::Workbench(String::from("no active Space")))?;
        let tb = snap
            .active_tab_id
            .clone()
            .ok_or_else(|| ShellError::Workbench(String::from("no active Tab")))?;
        let child_ids = snap
            .model
            .space(&sp)
            .and_then(|space| space.tabs.iter().find(|t| t.id == tb))
            .and_then(|tab| find_split_child_ids(&tab.root, split_id))
            .unwrap_or_default();
        if child_ids.is_empty() {
            return Ok(self.snapshot());
        }
        let sizes: Vec<SplitChildSize> = child_ids
            .into_iter()
            .map(|id| SplitChildSize { id, weight: 1.0 })
            .collect();
        let _ = client
            .resize_split(sp, tb, split_id.to_owned(), sizes)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let view = client.snapshot();
        if self.infer_writer_mode(&view) {
            self.apply_solved_presize(&view, None, None);
        }
        Ok(self.publish_from_view(&view))
    }

    fn current_client(&self) -> Option<LayoutClient> {
        self.inner
            .client
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
            .map(|active| active.client.clone())
    }

    /// The Computer whose layout is in front, or empty before the first one.
    fn environment_of_layout(&self) -> Option<EnvironmentId> {
        self.inner
            .client
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
            .map(|active| active.handle.environment_id.clone())
    }

    fn client_for_target(&self, handle: &ConnectedCoreHandle) -> Option<LayoutClient> {
        self.inner
            .client
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
            .filter(|active| active.is_target(handle))
            .map(|active| active.client.clone())
    }

    async fn ensure_client(&self) -> Result<LayoutClient, ShellError> {
        if let Some(existing) = self.current_client() {
            return Ok(existing);
        }
        let handle = self.inner.workbench.connected_core().ok_or_else(|| {
            ShellError::Workbench(String::from("layout client not connected to a core"))
        })?;
        self.attach_connected_core(handle, None).await
    }

    async fn attach_connected_core(
        &self,
        handle: ConnectedCoreHandle,
        catalog: Option<ActiveCatalog>,
    ) -> Result<LayoutClient, ShellError> {
        let _attach = self.inner.attach_lock.lock().await;
        if !self.inner.workbench.window_demand().is_open() {
            return Err(ShellError::Workbench(String::from(
                "The workbench window is closed.",
            )));
        }
        let current = self.inner.workbench.connected_core();
        let target_is_current = current.as_ref().is_some_and(|current| {
            current.core_id == handle.core_id && current.env.same_client(&handle.env)
        });
        if let Some(client) = self.client_for_target(&handle) {
            return Ok(client);
        }
        if catalog.is_none() && !target_is_current {
            return Err(ShellError::Workbench(String::from(
                "The selected target changed.",
            )));
        }
        let spawner = self.inner.spawner.get().ok_or_else(|| {
            ShellError::Workbench(String::from("Desktop layout is starting. Try again."))
        })?;
        let store: Arc<dyn ClosedHistoryStore> = Arc::new(FileClosedHistoryStore::new(&handle));
        let hub = self.watch_hub(&handle.env).ok_or_else(|| {
            ShellError::Workbench(String::from("The workbench window is closed."))
        })?;
        let client = LayoutClient::connect_with_ports(
            handle.core_id.clone(),
            hub.transport(),
            store,
            LayoutClientConfig::default(),
        )
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))?;

        let preferred = *self
            .inner
            .preferred_theme
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        client.set_theme(preferred);
        let names = Arc::downgrade(&self.inner);
        let at = target_of(&handle);
        client.set_terminal_title(move |terminal_id| {
            let inner = names.upgrade()?;
            LayoutController { inner }.title_on_screen(&at, terminal_id)
        });
        // The Space used last is in front again (decision 0179); one that is gone changes nothing.
        if let Some(space_id) = load_last_spaces(&handle.state_dir).get(&last_space_key(&handle)) {
            client.select_space(space_id);
        }
        #[cfg(target_os = "macos")]
        let presenter_active = Arc::new(AtomicBool::new(true));
        #[cfg(target_os = "macos")]
        {
            let weak = Arc::downgrade(&self.inner);
            let active = Arc::clone(&presenter_active);
            client.set_pane_edit_presenter(move |view| {
                if active.load(Ordering::Acquire)
                    && let Some(inner) = weak.upgrade()
                {
                    let controller = LayoutController { inner };
                    crate::appkit::pane_edit::present(
                        controller.solve_active_geometry(view),
                        view.waiting_pane_ids.clone(),
                        view.closing_pane_ids.clone(),
                        view.pane_edit_frame,
                        Arc::clone(&active),
                    );
                }
            });
        }
        let old = {
            let _reconcile = self.inner.reconcile_lock.lock().await;
            if let Some(catalog) = catalog {
                self.inner
                    .workbench
                    .activate_layout_target(handle.clone(), catalog);
            }
            self.inner
                .client
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .replace(ActiveLayout {
                    handle: handle.clone(),
                    client: client.clone(),
                    #[cfg(target_os = "macos")]
                    presenter_active,
                })
        };
        if let Some(old) = old {
            #[cfg(target_os = "macos")]
            old.presenter_active.store(false, Ordering::Release);
            // Its notice goes with it. On the same core it only connected again.
            let left = target_of(&old.handle);
            if left != target_of(&handle) {
                old.client.dismiss_undo_toast(None);
                self.end_closed_programs(left, old.handle.env.clone(), old.client.clone());
            }
            old.client.shutdown().await;
            self.inner
                .workbench
                .unmount_pane_if_present(&PaneId::from_static(PEEK_PANE_ID));
        }

        self.watch_retained_shells(handle.clone(), &client, spawner);
        // Subscribe before reconciling so a concurrent focus change remains observable.
        let mut rx = client.subscribe();
        self.reconcile_and_publish().await;
        let controller = self.clone();
        let shutdown = spawner.shutdown_token();
        let task_cancel = CancellationToken::new();
        *self
            .inner
            .active_task_cancel
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(task_cancel.clone());
        spawner.spawn_tracked(async move {
            let _work = controller
                .inner
                .workbench
                .window_demand()
                .work("layout.subscription");
            let mut coalesce_tick = tokio::time::interval(METADATA_COALESCE_INTERVAL);
            coalesce_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let mut last_space = None;
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    () = task_cancel.cancelled() => break,
                    changed = rx.changed() => {
                        if changed.is_err() || controller.client_for_target(&handle).is_none() {
                            break;
                        }
                        let _ = rx.borrow_and_update();
                        let front = controller.reconcile_and_publish().await;
                        if front.core_id.as_ref() == Some(&handle.core_id)
                            && let Some(space) = front.active_space_id.into_option()
                            && last_space.as_ref() != Some(&space)
                        {
                            save_last_space(&handle.state_dir, &last_space_key(&handle), &space);
                            last_space = Some(space);
                        }
                    }
                    _ = coalesce_tick.tick() => {
                        let Some(active_client) = controller.client_for_target(&handle) else {
                            break;
                        };
                        let current = active_client.snapshot();
                        #[cfg(target_os = "macos")]
                        active_client.with_current_view(|view| controller.drain_pending_input(view));
                        // Detect first frame arrival on active Peek automatically (covers both
                        // live PTY output chunks and initial VT snapshot delivery).
                        if let Some(peek) = &current.peek
                            && peek.loading
                            && let Some(pane) = controller.inner.workbench.terminal_pane(&PaneId::from_static(PEEK_PANE_ID))
                            && (pane.view_model().output_bytes > 0 || pane.dirty_generation() > 0)
                        {
                            active_client.mark_peek_frame_arrived();
                            continue;
                        }
                        // The first key in the Peek takes control inside the terminal client.
                        if let Some(peek) = &current.peek
                            && peek.control_mode == PeekControlMode::Observing
                            && controller
                                .inner
                                .workbench
                                .terminal_pane(&PaneId::from_static(PEEK_PANE_ID))
                                .is_some_and(|pane| pane.control_snapshot().is_controlled)
                        {
                            active_client.peek_take_control();
                            continue;
                        }
                        let _reconcile = controller.inner.reconcile_lock.lock().await;
                        active_client.with_current_view(|view| {
                            let is_published = controller.inner.scene_tx.borrow().as_ref() == Some(view);
                            if is_published {
                                controller.inner.workbench.sync_visible_pane_input(&view.visible_pane_ids);
                                if controller.inner.workbench.take_input_refusal(&view.visible_pane_ids) {
                                    controller.record_pane_edit_notice(INPUT_REFUSED);
                                }
                                #[cfg(target_os = "macos")]
                                controller.size_hidden_panes(view, false);
                                let _ = controller.publish_if_changed(view);
                            }
                        });
                    }
                }
            }
        });
        Ok(client)
    }

    fn record_pane_edit_notice(&self, message: &str) {
        let mut notice = self
            .inner
            .pane_edit_notice
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        notice.0 = notice.0.wrapping_add(1);
        message.clone_into(&mut notice.1);
    }

    async fn report_split_error(
        &self,
        error: sigo_layout_client::LayoutClientError,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        use crate::state::SplitPlacementFailure;
        use sigo_layout_client::LayoutClientError;
        let (kind, message) = match &error {
            LayoutClientError::Domain { code, message } if code == "outcome_unknown" => {
                (SplitPlacementFailure::OutcomeUnconfirmed, message.clone())
            }
            LayoutClientError::SplitPlacementVerified => (
                SplitPlacementFailure::Rejected,
                String::from("The split was found in the layout. Select its pane to continue."),
            ),
            LayoutClientError::Transport(_) => (
                SplitPlacementFailure::OutcomeUnconfirmed,
                String::from(
                    "The split could not be confirmed. Reconnect and check the current layout.",
                ),
            ),
            LayoutClientError::Rejected { code } if code == "split_target_changed" => (
                SplitPlacementFailure::TargetChanged,
                String::from("The split target changed. Select an open pane and try again."),
            ),
            _ => (
                SplitPlacementFailure::Rejected,
                String::from("Could not split the pane. Select an open terminal and try again."),
            ),
        };
        self.record_pane_edit_notice(&message);
        self.reconcile_and_publish().await;
        Err(ShellError::SplitPlacement {
            kind,
            detail: error.to_string(),
        })
    }

    async fn report_pane_edit_error(
        &self,
        error: sigo_layout_client::LayoutClientError,
        message: &str,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        self.record_pane_edit_notice(message);
        self.reconcile_and_publish().await;
        Err(ShellError::Workbench(error.to_string()))
    }

    /// Mounts and publishes only the latest scene. Mounting can yield while the user navigates.
    async fn reconcile_and_publish(&self) -> LayoutShellSnapshot {
        let reconcile = self.inner.reconcile_lock.lock().await;
        while let Some(client) = self.current_client() {
            let view = client.snapshot();
            self.reconcile_mounted_panes(&view).await;
            #[cfg(target_os = "macos")]
            self.size_hidden_panes(&view, true);
            #[cfg(target_os = "macos")]
            let mut uncovered = None;
            let published = client.with_current_view(|current| {
                if current != &view {
                    return None;
                }
                if current.peek.is_none()
                    && self
                        .inner
                        .workbench
                        .terminal_pane(&PaneId::from_static(PEEK_PANE_ID))
                        .is_some()
                {
                    self.inner
                        .workbench
                        .unmount_pane_if_present(&PaneId::from_static(PEEK_PANE_ID));
                    // A terminal that was not on screen takes the keyboard when it appears.
                    #[cfg(target_os = "macos")]
                    if let Some(shown) = self.inner.scene_tx.borrow().as_ref() {
                        uncovered = current
                            .focused_pane_id
                            .clone()
                            .filter(|id| shown.visible_pane_ids.contains(id));
                    }
                }
                #[cfg(target_os = "macos")]
                self.drain_pending_input(current);
                if let Some(pane_id) = &current.focused_pane_id {
                    self.inner.workbench.focus_pane_if_present(pane_id);
                }
                let _ = self.inner.workbench.sync_store_snapshot();
                let scene_changed = self.inner.scene_tx.borrow().as_ref() != Some(current);
                Some(if scene_changed {
                    self.publish_from_view(current)
                } else {
                    self.publish_if_changed(current)
                })
            });
            if let Some(snapshot) = published {
                drop(reconcile);
                // The Peek held the keyboard; the terminal below gets it back.
                #[cfg(target_os = "macos")]
                if let Some(pane_id) = uncovered {
                    crate::appkit::pane::focus_pane_by_id(Some(pane_id)).await;
                }
                return snapshot;
            }
        }
        self.snapshot()
    }

    /// Ensures every terminal pane present in the layout is mounted with its real layout `pane_id`,
    /// and hides panes in inactive tabs / non-zoomed siblings (0 GPU renders while VT keeps feeding).
    async fn reconcile_mounted_panes(&self, view: &LayoutSceneView) {
        let visible_set: HashSet<&PaneId> = view.visible_pane_ids.iter().collect();
        let focused_id = view.focused_pane_id.as_ref();

        // Collect all terminal panes in deterministic document order (`space -> tab -> pane`).
        let mut desired: Vec<(PaneId, TerminalId)> = Vec::new();
        let mut desired_ids: HashSet<PaneId> = HashSet::new();
        for space in &view.model.spaces {
            for tab in &space.tabs {
                for pane in tab.panes() {
                    if let Some(tid) = pane.terminal_id()
                        && desired_ids.insert(pane.id.clone())
                    {
                        desired.push((pane.id.clone(), tid.to_owned()));
                    }
                }
            }
        }

        // Unmount layout panes removed from the document.
        let removed: Vec<PaneId> = {
            let mounted = self
                .inner
                .mounted_layout_panes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            mounted
                .keys()
                .filter(|id| !desired_ids.contains(*id) && !view.closing_pane_ids.contains(*id))
                .cloned()
                .collect()
        };
        for id in removed {
            self.inner.workbench.unmount_pane_if_present(&id);
            self.inner
                .mounted_layout_panes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(&id);
        }

        // Mount visible panes first (focused before non-focused) so the active tab renders
        // immediately, then mount hidden background tabs.
        desired.sort_by_key(|(pane_id, _)| {
            let is_focused = focused_id == Some(pane_id);
            let is_visible = visible_set.contains(pane_id);
            match (is_focused, is_visible) {
                (true, true) => 0u8,
                (false, true) => 1u8,
                (true, false) => 2u8,
                (false, false) => 3u8,
            }
        });

        let Some(handle) = self
            .inner
            .workbench
            .connected_core()
            .filter(|handle| handle.core_id == view.core_id)
        else {
            return;
        };
        let environment_id = handle.environment_id.clone();

        // Mount newly added layout panes and synchronize visibility/focus on existing ones.
        for (pane_id, terminal_id) in &desired {
            let visible = visible_set.contains(pane_id);
            let already_mounted = self
                .inner
                .workbench
                .terminal_pane(pane_id)
                .is_some_and(|pane| {
                    let address = pane.address();
                    address.environment_id == environment_id
                        && address.core_id == view.core_id
                        && address.terminal_id == *terminal_id
                });
            if already_mounted {
                self.inner
                    .workbench
                    .set_pane_visibility_if_present(pane_id, visible);
            } else {
                self.inner.workbench.unmount_pane_if_present(pane_id);
                self.inner
                    .workbench
                    .unmount_fallback_panes_for_terminal(terminal_id);
                let _ = self
                    .inner
                    .workbench
                    .mount_layout_pane(
                        &environment_id,
                        &view.core_id,
                        pane_id.clone(),
                        terminal_id.clone(),
                        visible,
                    )
                    .await;
                self.inner
                    .mounted_layout_panes
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .insert(pane_id.clone(), terminal_id.clone());
            }
        }

        // Refresh catalog-derived agent state map.
        let mut states = self
            .inner
            .agent_states
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        states.clear();
        for (tid, _, state_str, _) in self.inner.workbench.catalog_terminals() {
            states.insert(tid, AgentState::from_catalog_state(&state_str));
        }
    }

    /// Gives every pane out of sight the grid it will have on screen, so it mounts, passively, and
    /// its first take already has the right size (ADR-0095). Its surface does not exist, so the
    /// measure comes from a pane on screen: same font, same frame, another place in the layout.
    /// Until one has been measured the panes out of sight stay unmounted.
    #[cfg(target_os = "macos")]
    fn size_hidden_panes(&self, view: &LayoutSceneView, remounted: bool) {
        let shown = self.solve_active_geometry(view);
        let solo = shown.panes.iter().filter(|pane| pane.visible).count() == 1;
        let measured: Vec<MeasuredPane> = shown
            .panes
            .iter()
            .filter(|pane| pane.visible)
            .filter_map(|pane| {
                let viewport = self
                    .inner
                    .workbench
                    .render_metrics(&pane.pane_id)
                    .viewport()?;
                let (width, height) = viewport.points();
                let frame = (pane.rect.width - width, pane.rect.height - height);
                Some(MeasuredPane {
                    solo,
                    viewport,
                    frame,
                })
            })
            .collect();
        let sizing = HiddenPaneSizing {
            core_id: view.core_id.clone(),
            version: view.version,
            visible: view.visible_pane_ids.clone(),
            stage: shown.stage,
            measured,
        };
        {
            let mut last = self
                .inner
                .hidden_pane_sizing
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if !remounted && last.as_ref() == Some(&sizing) {
                return;
            }
            *last = Some(sizing.clone());
        }
        let tabs = view.model.spaces.iter().flat_map(|space| &space.tabs);
        for tab in tabs {
            let solo = tab.panes().len() == 1;
            let Some(sample) = sizing.sample(solo) else {
                return;
            };
            let solved = solve_layout_geometry_with_overrides(&tab.root, sizing.stage, None, &[]);
            for placed in &solved.panes {
                if view.visible_pane_ids.contains(&placed.pane_id) {
                    continue;
                }
                let Some(pane) = self.inner.workbench.terminal_pane(&placed.pane_id) else {
                    continue;
                };
                let viewport = sample.viewport.with_points(
                    placed.rect.width - sample.frame.0,
                    placed.rect.height - sample.frame.1,
                );
                let grid = viewport.grid();
                if pane.viewport_grid() != Some(grid) {
                    let (cell_width, cell_height) = viewport.cell_px;
                    pane.resize(grid.cols, grid.rows, cell_width, cell_height);
                }
            }
        }
    }

    fn infer_writer_mode(&self, view: &LayoutSceneView) -> bool {
        let Some(fid) = view.focused_pane_id.as_ref() else {
            return true;
        };
        let Some(pane) = self.inner.workbench.terminal_pane(fid) else {
            return true;
        };
        pane.view_model().control_state != ControlPhase::Observing
    }

    fn apply_drag_presize(
        &self,
        view: &LayoutSceneView,
        total_cols: Option<u16>,
        total_rows: Option<u16>,
    ) {
        if view.divider_drag.is_none() {
            return;
        }
        self.apply_solved_presize(view, total_cols, total_rows);
    }

    fn apply_solved_presize(
        &self,
        view: &LayoutSceneView,
        total_cols: Option<u16>,
        total_rows: Option<u16>,
    ) {
        let solved = self.solve_active_geometry(view);
        if solved.panes.is_empty() || !solved.stage.is_valid() {
            return;
        }
        let fallback_cols = total_cols.unwrap_or(120).max(20);
        let fallback_rows = total_rows.unwrap_or(36).max(8);

        for pane_rect in &solved.panes {
            if !pane_rect.visible {
                continue;
            }
            if let Some(pane) = self.inner.workbench.terminal_pane(&pane_rect.pane_id)
                && !pane.awaits_first_mount()
            {
                let vm = pane.view_model();
                let (next_cols, next_rows) = presize_grid_from_rect(
                    pane_rect.rect,
                    solved.stage,
                    fallback_cols,
                    fallback_rows,
                );
                if next_cols != vm.cols || next_rows != vm.rows {
                    pane.resize(next_cols, next_rows, 0, 0);
                }
            }
        }
    }

    #[expect(clippy::too_many_lines, reason = "split in SIGO-1256")]
    fn build_snapshot(&self, view: &LayoutSceneView, next_rev: u64) -> LayoutShellSnapshot {
        let spaces: Vec<SpaceSummaryVm> = view
            .model
            .spaces
            .iter()
            .map(|s| SpaceSummaryVm {
                id: s.id.clone().into(),
                name: s
                    .name
                    .clone()
                    .filter(|n| !n.trim().is_empty())
                    .unwrap_or_else(|| s.id.to_string()),
                folder: s.folder.clone().unwrap_or_default(),
                tab_count: u32::try_from(s.tabs.len()).unwrap_or(u32::MAX),
                active: view.active_space_id.as_ref() == Some(&s.id),
            })
            .collect();

        let active_space = view
            .active_space_id
            .as_ref()
            .and_then(|id| view.model.space(id));

        let tabs: Vec<TabSummaryVm> = active_space
            .map(|space| {
                space
                    .tabs
                    .iter()
                    .map(|t| TabSummaryVm {
                        id: t.id.clone().into(),
                        name: t
                            .name
                            .clone()
                            .filter(|n| !n.trim().is_empty())
                            .unwrap_or_else(|| t.id.to_string()),
                        pane_count: u32::try_from(t.panes().len()).unwrap_or(u32::MAX),
                        available: t.is_available(),
                        active: view.active_tab_id.as_ref() == Some(&t.id),
                    })
                    .collect()
            })
            .unwrap_or_default();

        let active_tab = active_space.and_then(|space| {
            view.active_tab_id
                .as_ref()
                .and_then(|tid| space.tabs.iter().find(|t| &t.id == tid))
        });

        let agent_states = self
            .inner
            .agent_states
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let drag_viewer_lock = view
            .divider_drag
            .as_ref()
            .is_some_and(|d| !d.should_resize_pty());
        let visible_set: HashSet<&PaneId> = view.visible_pane_ids.iter().collect();

        let panes: Vec<PaneChromeVm> = active_tab
            .map(|tab| {
                let all_panes = tab.panes();
                let solo = all_panes.len() == 1;
                all_panes
                    .into_iter()
                    .map(|p| {
                        let tid = p.terminal_id();
                        let live_vm = self
                            .inner
                            .workbench
                            .terminal_pane(&p.id)
                            .map(|tp| tp.view_model());
                        let title = p
                            .title
                            .clone()
                            .filter(|t| !t.trim().is_empty())
                            .or_else(|| {
                                live_vm
                                    .as_ref()
                                    .map(|v| v.title.clone())
                                    .filter(|t| !t.trim().is_empty())
                            })
                            .unwrap_or_else(|| {
                                tid.map_or_else(|| p.id.to_string(), ToString::to_string)
                            });
                        let agent_state = tid
                            .and_then(|id| agent_states.get(id))
                            .copied()
                            .unwrap_or(AgentState::Idle)
                            .label()
                            .to_owned();
                        let (cols, rows, control_state, exited) = match live_vm {
                            Some(vm) => (
                                vm.cols,
                                vm.rows,
                                vm.control_state.label().to_owned(),
                                vm.unmounted_reason.is_some(),
                            ),
                            None => (80, 24, String::from("Observing"), false),
                        };
                        PaneChromeVm {
                            pane_id: p.id.clone().into(),
                            terminal_id: tid.cloned().into(),
                            title,
                            agent_state,
                            control_state: control_state.clone(),
                            cols,
                            rows,
                            visible: visible_set.contains(&p.id),
                            focused: view.focused_pane_id.as_ref() == Some(&p.id),
                            zoomed: view.zoomed_pane_id.as_ref() == Some(&p.id),
                            solo,
                            exited,
                            fit_locked: drag_viewer_lock && control_state == "Observing",
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();

        let live_weights = live_weights(view);

        let solved = active_tab
            .map(|tab| {
                solve_layout_geometry_with_overrides(
                    &tab.root,
                    self.current_stage_size(),
                    view.zoomed_pane_id.as_ref(),
                    &live_weights,
                )
            })
            .unwrap_or_default();

        let stage_panes: Vec<StagePaneRectVm> = solved
            .panes
            .iter()
            .map(|p| StagePaneRectVm {
                pane_id: p.pane_id.clone().into(),
                x: p.rect.x,
                y: p.rect.y,
                width: p.rect.width,
                height: p.rect.height,
                visible: p.visible,
                zoomed: p.zoomed,
            })
            .collect();

        let stage_dividers: Vec<StageDividerRectVm> = solved
            .dividers
            .iter()
            .map(|d| StageDividerRectVm {
                split_id: d.split_id.clone().into(),
                axis: d.axis.as_doc_type().to_owned(),
                divider_index: u32::try_from(d.divider_index).unwrap_or(u32::MAX),
                x: d.rect.x,
                y: d.rect.y,
                width: d.rect.width,
                height: d.rect.height,
                container_extent: d.container_extent,
            })
            .collect();

        let stage_gap = solved.gap;

        let active_tree_json = active_tab
            .and_then(|tab| {
                let tree = if let Some(zoomed) = view.zoomed_pane_id.as_ref()
                    && tab.root.find_pane(zoomed).is_some()
                {
                    ActiveTreeNodeJson::Pane {
                        pane_id: zoomed.into(),
                        weight: 1.0,
                    }
                } else {
                    encode_active_tree(&tab.root, &live_weights)
                };
                serde_json::to_string(&tree).ok()
            })
            .unwrap_or_default();

        let peek = match &view.peek {
            Some(p) => {
                let live_peek = self
                    .inner
                    .workbench
                    .terminal_pane(&PaneId::from_static(PEEK_PANE_ID))
                    .filter(|pane| !pane.awaits_first_mount())
                    .map(|tp| tp.view_model());
                let (cols, rows) = match live_peek {
                    Some(vm) => (vm.cols, vm.rows),
                    None => (p.initial_cols, p.initial_rows),
                };
                PeekSnapshotVm {
                    open: true,
                    pane_id: PaneId::from_static(PEEK_PANE_ID).into(),
                    terminal_id: p.terminal_id.clone().into(),
                    title: p.title.clone(),
                    parent_terminal_id: p.parent_terminal_id.clone().into(),
                    parent_title: p.parent_title.clone().unwrap_or_default(),
                    agent_state: p.status.label().to_owned(),
                    control_mode: p.control_mode.label().to_owned(),
                    fit_mode: match p.fit_mode {
                        PeekFitMode::Fitted => String::from("fitted"),
                        PeekFitMode::ActualSize => String::from("actual"),
                    },
                    board_state: p.board_state().to_owned(),
                    loading: p.loading,
                    exited: p.exited,
                    exit_code: p.exit_code.unwrap_or(0),
                    has_exit_code: p.exit_code.is_some(),
                    cols,
                    rows,
                    menu_open: p.menu_open,
                    depth: u32::try_from(p.back_stack.len()).unwrap_or(u32::MAX),
                    helpers: p
                        .helper_terminals
                        .iter()
                        .map(|h| PeekHelperVm {
                            terminal_id: h.terminal_id.clone().into(),
                            title: h.title.clone(),
                            agent_state: h.status.label().to_owned(),
                        })
                        .collect(),
                }
            }
            None => PeekSnapshotVm::default(),
        };

        let undo_toast = match &view.undo_toast {
            Some(t) => UndoToastVm {
                visible: true,
                seq: t.seq,
                variant: t.variant.clone(),
                text: t.text.clone(),
                detail: t.detail.clone().unwrap_or_default(),
                can_undo: t.can_undo,
            },
            None => UndoToastVm::default(),
        };

        let worktree_picker = self.worktree_picker().to_vm();

        let (pane_edit_notice_id, pane_edit_notice) = self
            .inner
            .pane_edit_notice
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        LayoutShellSnapshot {
            pane_edit_notice_id,
            pane_edit_notice,
            connected: true,
            environment_id: self.environment_of_layout().into(),
            core_id: view.core_id.clone().into(),
            version: view.version,
            revision: next_rev,
            window_title: view.window_title.clone(),
            theme: match view.theme {
                ThemeMode::Dark => String::from("dark"),
                ThemeMode::Light => String::from("light"),
            },
            full_screen: view.chrome.full_screen,
            sidebar_toggle_x: view.chrome.sidebar_toggle_x,
            search_icon_x: view.chrome.search_icon_x,
            sidebar_toggle_aligned_with_search: view.chrome.sidebar_toggle_aligned_with_search,
            active_space_id: view.active_space_id.clone().into(),
            active_tab_id: view.active_tab_id.clone().into(),
            focused_pane_id: view.focused_pane_id.clone().into(),
            waiting_pane_ids: view
                .waiting_pane_ids
                .iter()
                .cloned()
                .map(Into::into)
                .collect(),
            #[cfg(target_os = "macos")]
            pending_input_recovery_ids: self
                .pending_input()
                .recovery_ids()
                .into_iter()
                .map(Into::into)
                .collect(),
            #[cfg(not(target_os = "macos"))]
            pending_input_recovery_ids: Vec::new(),
            closing_pane_ids: view
                .closing_pane_ids
                .iter()
                .cloned()
                .map(Into::into)
                .collect(),
            pane_edit_frame: view.pane_edit_frame,
            zoomed_pane_id: view.zoomed_pane_id.clone().into(),
            focus_directions: focus_direction_names(&view.focus_directions),
            spaces,
            tabs,
            panes,
            active_tree_json,
            stage_panes,
            stage_dividers,
            stage_gap,
            pane_resize: PaneResizeVm::from_view(view),
            peek,
            undo_toast,
            close_question: self.close_question(),
            closing_terminal_ids: view
                .closing_terminal_ids
                .iter()
                .cloned()
                .map(Into::into)
                .collect(),
            worktree_picker,
            closed_history_len: u32::try_from(view.closed_history_len).unwrap_or(u32::MAX),
            edit_write_count: view.edit_write_count,
            live_resize_present_count: self.inner.live_resize_presents.load(Ordering::Acquire),
            last_copied_terminal_id: self.copied_terminal().into(),
        }
    }

    fn publish_from_view(&self, view: &LayoutSceneView) -> LayoutShellSnapshot {
        let rev = self.inner.revision.fetch_add(1, Ordering::AcqRel) + 1;
        let next = self.build_snapshot(view, rev);
        #[cfg(target_os = "macos")]
        crate::appkit::resize_keys::set_active(!next.pane_resize.pane_id.is_empty());
        let _ = self.inner.scene_tx.send_replace(Some(view.clone()));
        let _ = self.inner.snapshot_tx.send_replace(next.clone());
        next
    }

    fn publish_if_changed(&self, view: &LayoutSceneView) -> LayoutShellSnapshot {
        let current = self.snapshot();
        let candidate = self.build_snapshot(view, current.revision);
        if candidate == current {
            return current;
        }
        self.publish_from_view(view)
    }
}

/// The Space, Tab and pane a close is about: what the intent names, then where the layout has that
/// pane, then what is in front. A pane does not have to be in front to be closed by its ID alone.
fn pane_to_close(
    model: &LayoutModel,
    named: (Option<SpaceId>, Option<TabId>, Option<PaneId>),
    front: (Option<SpaceId>, Option<TabId>, Option<PaneId>),
) -> Result<(SpaceId, TabId, PaneId), ShellError> {
    let missing = |what: &str| ShellError::Workbench(String::from(what));
    let pane = named
        .2
        .or(front.2)
        .ok_or_else(|| missing("no focused Pane"))?;
    let (at_space, at_tab) = model
        .locate_pane(&pane)
        .map(|(space, tab, _)| (space.id.clone(), tab.id.clone()))
        .unzip();
    let space = named
        .0
        .or(at_space)
        .or(front.0)
        .ok_or_else(|| missing("no active Space"))?;
    let tab = named
        .1
        .or(at_tab)
        .or(front.1)
        .ok_or_else(|| missing("no active Tab"))?;
    Ok((space, tab, pane))
}

/// Preview weights of the splits being resized by the mouse or the keyboard.
fn live_weights(view: &LayoutSceneView) -> Vec<(&SplitId, &[(SplitChildId, f64)])> {
    let mut live: Vec<_> = view
        .divider_drag
        .iter()
        .map(|drag| (&drag.split_id, drag.preview_weights.as_slice()))
        .collect();
    if let Some(resize) = &view.pane_resize {
        live.extend(resize.preview_weights());
    }
    live
}

fn encode_active_tree(
    node: &SplitNode,
    live_weights: &[(&SplitId, &[(SplitChildId, f64)])],
) -> ActiveTreeNodeJson {
    match node {
        SplitNode::Pane(p) => ActiveTreeNodeJson::Pane {
            pane_id: (&p.id).into(),
            weight: p.weight,
        },
        SplitNode::Split {
            id,
            axis,
            weight,
            children,
            ..
        } => {
            let weights_for_this = live_weights
                .iter()
                .find_map(|(sid, ws)| (*sid == id).then_some(*ws));
            let encoded_children = children
                .iter()
                .map(|c| {
                    let mut child_node = encode_active_tree(c, live_weights);
                    if let Some(ws) = weights_for_this
                        && let Some((_, override_w)) = ws.iter().find(|(cid, _)| *cid == c.id())
                    {
                        match &mut child_node {
                            ActiveTreeNodeJson::Pane { weight, .. }
                            | ActiveTreeNodeJson::Split { weight, .. } => {
                                *weight = *override_w;
                            }
                        }
                    }
                    child_node
                })
                .collect();
            ActiveTreeNodeJson::Split {
                id: id.clone(),
                axis: axis.as_doc_type().to_owned(),
                weight: *weight,
                children: encoded_children,
            }
        }
        SplitNode::Unknown { id, weight, .. } => ActiveTreeNodeJson::Pane {
            pane_id: id.clone(),
            weight: *weight,
        },
    }
}

fn find_split_child_ids(node: &SplitNode, target_split_id: &SplitId) -> Option<Vec<SplitChildId>> {
    match node {
        SplitNode::Split { id, children, .. } => {
            if id == target_split_id {
                return Some(children.iter().map(SplitNode::id).collect());
            }
            children
                .iter()
                .find_map(|c| find_split_child_ids(c, target_split_id))
        }
        SplitNode::Pane(_) | SplitNode::Unknown { .. } => None,
    }
}

/// Starts `command`, or the shell when there is none.
fn terminal_launch(command: Option<String>) -> TerminalLaunch {
    match command {
        Some(command) if !command.trim().is_empty() => TerminalLaunch::Command { command },
        _ => TerminalLaunch::Shell,
    }
}

fn same_connected_core(a: &ConnectedCoreHandle, b: &ConnectedCoreHandle) -> bool {
    a.core_id == b.core_id && a.state_dir == b.state_dir && a.env.same_client(&b.env)
}

fn focus_direction_names(directions: &[SplitDirection]) -> Vec<String> {
    let name = |direction: &SplitDirection| match direction {
        SplitDirection::Left => "left",
        SplitDirection::Right => "right",
        SplitDirection::Up => "up",
        SplitDirection::Down => "down",
    };
    directions.iter().map(|one| name(one).to_owned()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::ShellStore;

    #[test]
    fn only_intents_that_turn_the_user_to_a_pane_give_it_attention() {
        let attention = |intent: serde_json::Value| {
            PaneAttention::of(&serde_json::from_value(intent).expect("a layout intent"))
        };
        let given = [
            serde_json::json!({ "type": "selectTab", "tabId": "tab" }),
            serde_json::json!({ "type": "focusPane", "paneId": "pane" }),
        ];
        for intent in given {
            assert_eq!(attention(intent), PaneAttention::Given);
        }
        // An update restarts Sigo and brings the Tab back; the user did not select it.
        assert_eq!(
            attention(serde_json::json!({ "type": "selectTab", "tabId": "tab", "restored": true })),
            PaneAttention::None
        );
        assert_eq!(
            attention(serde_json::json!({ "type": "closePane", "paneId": "pane" })),
            PaneAttention::IfFocusMoves
        );
        assert_eq!(
            attention(serde_json::json!({ "type": "setStageSize", "width": 800, "height": 600 })),
            PaneAttention::None
        );
    }

    #[test]
    fn closed_history_upgrades_unversioned_entries_and_persists_tab_focus() {
        let dir =
            std::env::temp_dir().join(format!("sigo-closed-history-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = FileClosedHistoryStore {
            path: dir.join(CLOSED_HISTORY_FILE),
        };
        std::fs::write(
            &store.path,
            r#"[{
            "id": "undo",
            "label": "Cargo",
            "isTab": true,
            "closedSpaceJson": "{}",
            "paneId": null,
            "spaceIndex": 0,
            "tabIndex": 1,
            "sharedTerminals": []
        }]"#,
        )
        .unwrap();
        let mut entries = store.load();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].focused_pane_id, None);
        entries[0].focused_pane_id = Some(PaneId::from_static("p-right"));
        store.save(&entries);
        assert_eq!(store.load(), entries);
        let saved = std::fs::read_to_string(&store.path).unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&saved).unwrap()["version"],
            2
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn intent(json: &str) -> LayoutShellIntent {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn file_intents_parse_with_and_without_their_optional_fields() {
        let opened = |direction| LayoutShellIntent::OpenFilePane {
            environment_id: EnvironmentId::from_static("env-1"),
            core_id: CoreId::from_static("core-1"),
            path: String::from("/repo/a.rs"),
            direction,
        };
        assert_eq!(
            intent(
                r#"{"type":"openFilePane","environmentId":"env-1","coreId":"core-1","path":"/repo/a.rs","direction":"down"}"#
            ),
            opened(Some(SplitDirection::Down))
        );
        assert_eq!(
            intent(
                r#"{"type":"openFilePane","environmentId":"env-1","coreId":"core-1","path":"/repo/a.rs"}"#
            ),
            opened(None)
        );
        assert_eq!(
            intent(r#"{"type":"insertFile","paneId":"p-1"}"#),
            LayoutShellIntent::InsertFile {
                pane_id: Some(PaneId::from_static("p-1"))
            }
        );
        assert_eq!(
            intent(r#"{"type":"insertFile"}"#),
            LayoutShellIntent::InsertFile { pane_id: None }
        );
    }

    /// A TSX caller drops the error of a failed dispatch, so an intent without a variant is a
    /// control that does nothing.
    #[test]
    fn every_layout_intent_sent_by_the_window_has_a_variant() {
        const CALLS: [&str; 3] = [
            "dispatchLayout({",
            " layout({",
            "SigoLayout.dispatch(JSON.stringify({",
        ];
        let mut sent = BTreeMap::<String, PathBuf>::new();
        let mut folders = vec![Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src")];
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    folders.push(path);
                } else if path
                    .extension()
                    .is_some_and(|ext| ext == "ts" || ext == "tsx")
                {
                    let source = std::fs::read_to_string(&path).unwrap();
                    for call in CALLS {
                        for (_, body) in source
                            .match_indices(call)
                            .map(|(at, found)| source.split_at(at + found.len()))
                        {
                            if let Some(name) = body
                                .trim_start()
                                .strip_prefix("type: \"")
                                .and_then(|rest| rest.split('"').next())
                            {
                                sent.insert(name.to_owned(), path.clone());
                            }
                        }
                    }
                }
            }
        }
        assert!(sent.contains_key("insertFile") && sent.contains_key("closePane"));
        sent.retain(|name, _| {
            serde_json::from_value::<LayoutShellIntent>(serde_json::json!({ "type": name }))
                .is_err_and(|err| err.to_string().contains("unknown variant"))
        });
        assert!(sent.is_empty(), "without a variant: {sent:?}");
    }

    #[test]
    fn a_close_finds_its_pane_anywhere_in_the_layout() {
        let model = sigo_layout_client::VersionedLayoutDocument::from_value(
            1,
            Some(serde_json::json!({ "spaces": [
                { "id": "sp-a", "name": "a", "tabs": [{ "id": "tb-a", "name": "a",
                    "root": { "id": "p-a", "type": "block", "content": { "terminal": "t1" } } }] },
                { "id": "sp-b", "name": "b", "tabs": [{ "id": "tb-b", "name": "b",
                    "root": { "id": "p-b", "type": "block", "content": { "terminal": "t2" } } }] },
            ] })),
        )
        .unwrap()
        .model;
        let id = |value: &str| Some(value.parse().unwrap());
        let ids = |space: &str, tab: &str, pane: &str| {
            (
                space.parse().unwrap(),
                tab.parse().unwrap(),
                pane.parse().unwrap(),
            )
        };
        let front = || {
            (
                Some(SpaceId::from_static("sp-a")),
                Some(TabId::from_static("tb-a")),
                id("p-a"),
            )
        };
        assert_eq!(
            pane_to_close(&model, (None, None, id("p-b")), front()).unwrap(),
            ids("sp-b", "tb-b", "p-b")
        );
        assert_eq!(
            pane_to_close(&model, (None, None, None), front()).unwrap(),
            ids("sp-a", "tb-a", "p-a")
        );
        assert!(pane_to_close(&model, (None, None, None), (None, None, None)).is_err());
    }

    #[test]
    fn copy_terminal_id_parses_with_and_without_a_terminal() {
        assert_eq!(
            intent(r#"{"type":"copyTerminalId","terminalId":"t9"}"#),
            LayoutShellIntent::CopyTerminalId {
                terminal_id: Some(TerminalId::from_static("t9"))
            }
        );
        assert_eq!(
            intent(r#"{"type":"copyTerminalId"}"#),
            LayoutShellIntent::CopyTerminalId { terminal_id: None }
        );
    }

    #[test]
    fn last_space_is_kept_for_each_core_and_a_broken_file_is_ignored() {
        let dir = std::env::temp_dir().join(format!("sigo-last-spaces-{}", uuid::Uuid::new_v4()));
        assert!(load_last_spaces(&dir).is_empty());
        save_last_space(&dir, "core-a", &SpaceId::from_static("sp-1"));
        save_last_space(&dir, "core-b", &SpaceId::from_static("sp-9"));
        save_last_space(&dir, "core-a", &SpaceId::from_static("sp-2"));
        let spaces = load_last_spaces(&dir);
        assert_eq!(spaces["core-a"].as_str(), "sp-2");
        assert_eq!(spaces["core-b"].as_str(), "sp-9");
        std::fs::write(dir.join(LAST_SPACES_FILE), "{not json").unwrap();
        assert!(load_last_spaces(&dir).is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn default_layout_snapshot_uses_canonical_title_and_windowed_chrome_metrics() {
        let store = ShellStore::new();
        let wb = WorkbenchManager::new(store);
        let controller = LayoutController::new(wb);
        let snap = controller.snapshot();
        assert_eq!(snap.window_title, "Sigo");
        assert_eq!(snap.theme, "dark");
        assert_eq!(snap.sidebar_toggle_x, 84);
        assert!(!snap.sidebar_toggle_aligned_with_search);
        assert!(!snap.peek.open);
    }

    #[test]
    fn apply_persisted_theme_updates_snapshot_before_webview_or_client_attach() {
        let store = ShellStore::new();
        let wb = WorkbenchManager::new(store);
        let controller = LayoutController::new(wb);
        let before = controller.snapshot().revision;
        controller.apply_persisted_theme(ThemeMode::Light);
        let snap = controller.snapshot();
        assert_eq!(snap.theme, "light");
        assert!(snap.revision > before);
        assert!(!snap.connected);
    }

    #[test]
    fn maps_agent_availability_presets_to_canonical_strings() {
        let vm = AgentAvailabilityVm::from(AgentAvailabilityInfo {
            claude: AgentPresetAvailabilityInfo::Available,
            codex: AgentPresetAvailabilityInfo::Missing,
            opencode: AgentPresetAvailabilityInfo::Unspecified,
            antigravity: AgentPresetAvailabilityInfo::Missing,
        });
        assert_eq!(vm.claude, "available");
        assert_eq!(vm.codex, "missing");
        assert_eq!(vm.opencode, "unspecified");
        assert_eq!(vm.antigravity, "missing");
    }

    #[test]
    fn parses_the_row_menu_intents_as_the_ui_sends_them() {
        let parse = |json| serde_json::from_str::<LayoutShellIntent>(json).expect(json);
        assert_eq!(
            parse(r#"{"type":"closeSpace","spaceId":"sp-1"}"#),
            LayoutShellIntent::CloseSpace {
                target: None,
                space_id: SpaceId::from_static("sp-1")
            }
        );
        assert_eq!(
            parse(
                r#"{"type":"renameTerminal","target":{"environmentId":"vps","coreId":"gpu"},"terminalId":"t1","name":""}"#
            ),
            LayoutShellIntent::RenameTerminal {
                target: Some(LayoutTarget {
                    environment_id: EnvironmentId::from_static("vps"),
                    core_id: CoreId::from_static("gpu"),
                }),
                terminal_id: TerminalId::from_static("t1"),
                name: String::new()
            }
        );
    }
}
