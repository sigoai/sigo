//! Workbench operations that may span the layout, visible terminal, and Computer in front.

mod actions;
mod closing;
pub mod follow;
pub mod history;
pub mod input;
pub mod mounts;
pub mod row_actions;
pub mod sidebar;
pub mod targets;
pub use actions::{LayoutActionError, LayoutEffect, terminal_launch};
pub use closing::{
    CloseKind, CloseQuestion, CloseQuestions, StaleCloseQuestion, pane_to_close, terminal_at,
};

use serde::{Deserialize, Serialize};
use sigo_layout_client::{
    AgentPreset, AgentState, CloseDisposition, MovePaneZone, PeekStackFrame, SplitChildSize,
    SplitDirection, ThemeMode,
};
use sigo_types::id::{
    CoreId, EnvironmentId, OperationId, PaneId, SpaceId, SplitId, TabId, TerminalId,
};

/// The core that has the Space or terminal of an intent. Their ids can repeat across cores.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LayoutTarget {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
}

impl From<&sigo_environment_client::ConnectedCoreHandle> for LayoutTarget {
    fn from(handle: &sigo_environment_client::ConnectedCoreHandle) -> Self {
        Self {
            environment_id: handle.environment_id.clone(),
            core_id: handle.core_id.clone(),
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
    /// Selects a Space and its named tab, putting the target in front when needed.
    SelectSpace {
        target: Option<LayoutTarget>,
        #[serde(rename = "spaceId")]
        space_id: SpaceId,
        #[serde(rename = "tabId", default)]
        tab_id: Option<TabId>,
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
pub enum PaneAttention {
    Given,
    /// Closing something matters only to the pane that gets the keyboard next.
    IfFocusMoves,
    None,
}

impl PaneAttention {
    #[must_use]
    pub fn of(intent: &LayoutShellIntent) -> Self {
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
