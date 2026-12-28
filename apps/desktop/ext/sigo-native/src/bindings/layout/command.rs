//! Typed commands accepted from the Desktop shell.

use super::snapshot::WorktreeMode;
use crate::LayoutShellIntent;
use crate::binding_id::JsId;
use crate::layout::LayoutTarget;
use nsh_core::prelude::{JsObject, PropEnum};
use sigo_layout_client::{
    AgentPreset, AgentState, CloseDisposition, MovePaneZone, PeekStackFrame, SplitChildSize,
    SplitDirection, ThemeMode,
};
use sigo_types::id::{
    CoreId, EnvironmentId, OperationId, PaneId, SpaceId, SplitChildId, SplitId, TabId, TerminalId,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PropEnum)]
pub enum JsSplitDirection {
    Right,
    Down,
    Left,
    Up,
}
impl From<JsSplitDirection> for SplitDirection {
    fn from(value: JsSplitDirection) -> Self {
        match value {
            JsSplitDirection::Right => Self::Right,
            JsSplitDirection::Down => Self::Down,
            JsSplitDirection::Left => Self::Left,
            JsSplitDirection::Up => Self::Up,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PropEnum)]
pub enum JsMovePaneZone {
    Center,
    Left,
    Right,
    Top,
    Bottom,
}
impl From<JsMovePaneZone> for MovePaneZone {
    fn from(value: JsMovePaneZone) -> Self {
        match value {
            JsMovePaneZone::Center => Self::Center,
            JsMovePaneZone::Left => Self::Left,
            JsMovePaneZone::Right => Self::Right,
            JsMovePaneZone::Top => Self::Top,
            JsMovePaneZone::Bottom => Self::Bottom,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PropEnum)]
pub enum JsCloseDisposition {
    Keep,
    End,
    #[prop(rename = "end-if-idle")]
    EndIfIdle,
}
impl From<JsCloseDisposition> for CloseDisposition {
    fn from(value: JsCloseDisposition) -> Self {
        match value {
            JsCloseDisposition::Keep => Self::Keep,
            JsCloseDisposition::End => Self::End,
            JsCloseDisposition::EndIfIdle => Self::EndIfIdle,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PropEnum)]
pub enum JsAgentPreset {
    Claude,
    Codex,
    OpenCode,
    Antigravity,
    Pi,
}
impl From<JsAgentPreset> for AgentPreset {
    fn from(value: JsAgentPreset) -> Self {
        match value {
            JsAgentPreset::Claude => Self::Claude,
            JsAgentPreset::Codex => Self::Codex,
            JsAgentPreset::OpenCode => Self::OpenCode,
            JsAgentPreset::Antigravity => Self::Antigravity,
            JsAgentPreset::Pi => Self::Pi,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PropEnum)]
pub enum JsAgentState {
    NeedsYou,
    InProgress,
    Done,
    Idle,
    Error,
}
impl From<JsAgentState> for AgentState {
    fn from(value: JsAgentState) -> Self {
        match value {
            JsAgentState::NeedsYou => Self::NeedsYou,
            JsAgentState::InProgress => Self::InProgress,
            JsAgentState::Done => Self::Done,
            JsAgentState::Idle => Self::Idle,
            JsAgentState::Error => Self::Error,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PropEnum)]
pub enum JsThemeMode {
    Dark,
    Light,
}
impl From<JsThemeMode> for ThemeMode {
    fn from(value: JsThemeMode) -> Self {
        match value {
            JsThemeMode::Dark => Self::Dark,
            JsThemeMode::Light => Self::Light,
        }
    }
}

#[derive(Debug, JsObject)]
#[prop(exact)]
pub struct CommandTarget {
    environment_id: JsId<EnvironmentId>,
    core_id: JsId<CoreId>,
}

impl From<CommandTarget> for LayoutTarget {
    fn from(target: CommandTarget) -> Self {
        Self {
            environment_id: target.environment_id.into_inner(),
            core_id: target.core_id.into_inner(),
        }
    }
}

#[derive(Debug, JsObject)]
#[prop(exact)]
pub struct CommandSplitSize {
    id: JsId<SplitChildId>,
    weight: f64,
}

impl From<CommandSplitSize> for SplitChildSize {
    fn from(size: CommandSplitSize) -> Self {
        Self {
            id: size.id.into_inner(),
            weight: size.weight,
        }
    }
}

#[derive(Debug, JsObject)]
#[prop(exact)]
pub struct CommandPeekFrame {
    terminal_id: JsId<TerminalId>,
    title: String,
    status: JsAgentState,
}

impl From<CommandPeekFrame> for PeekStackFrame {
    fn from(frame: CommandPeekFrame) -> Self {
        Self {
            terminal_id: frame.terminal_id.into_inner(),
            title: frame.title,
            status: frame.status.into(),
        }
    }
}

#[derive(Debug, JsObject)]
#[prop(tag = "type", exact)]
pub enum LayoutCommand {
    SyncLayout {
        retry_pane_id: Option<JsId<PaneId>>,
    },
    CopyPendingInput {
        recovery_id: JsId<OperationId>,
    },
    DiscardPendingInput {
        recovery_id: JsId<OperationId>,
    },
    CloseSpace {
        target: Option<CommandTarget>,
        space_id: JsId<SpaceId>,
    },
    AnswerCloseQuestion {
        seq: u32,
        close: bool,
    },
    RenameTerminal {
        target: Option<CommandTarget>,
        terminal_id: JsId<TerminalId>,
        name: String,
    },
    CreateSpace {
        name: Option<String>,
        folder: Option<String>,
        command: Option<String>,
        environment_id: Option<JsId<EnvironmentId>>,
        machine_id: Option<JsId<CoreId>>,
    },
    SelectRemoteMachine {
        environment_id: JsId<EnvironmentId>,
        machine_id: JsId<CoreId>,
    },
    CreateTab {
        target: Option<CommandTarget>,
        space_id: Option<JsId<SpaceId>>,
        command: Option<String>,
        name: Option<String>,
    },
    CreateAgentTab {
        space_id: Option<JsId<SpaceId>>,
        preset: JsAgentPreset,
        #[prop(default)]
        prompt: String,
        name: Option<String>,
    },
    CreateSplit {
        pane_id: Option<JsId<PaneId>>,
        direction: JsSplitDirection,
        command: Option<String>,
        name: Option<String>,
    },
    SplitPane {
        space_id: Option<JsId<SpaceId>>,
        tab_id: Option<JsId<TabId>>,
        pane_id: Option<JsId<PaneId>>,
        terminal: JsId<TerminalId>,
        direction: JsSplitDirection,
        title: Option<String>,
    },
    OpenFilePane {
        environment_id: JsId<EnvironmentId>,
        core_id: JsId<CoreId>,
        path: String,
        direction: Option<JsSplitDirection>,
    },
    InsertFile {
        pane_id: Option<JsId<PaneId>>,
    },
    ClosePane {
        space_id: Option<JsId<SpaceId>>,
        tab_id: Option<JsId<TabId>>,
        pane_id: Option<JsId<PaneId>>,
        disposition: Option<JsCloseDisposition>,
    },
    RerunPane {
        pane_id: JsId<PaneId>,
    },
    CloseTab {
        space_id: Option<JsId<SpaceId>>,
        tab_id: Option<JsId<TabId>>,
        disposition: Option<JsCloseDisposition>,
    },
    QueueRapidClosePane {
        space_id: Option<JsId<SpaceId>>,
        tab_id: Option<JsId<TabId>>,
        pane_id: JsId<PaneId>,
        disposition: Option<JsCloseDisposition>,
    },
    FlushRapidCloses,
    ReopenClosed,
    RenameSpace {
        target: Option<CommandTarget>,
        space_id: Option<JsId<SpaceId>>,
        name: String,
    },
    RenameTab {
        space_id: Option<JsId<SpaceId>>,
        tab_id: Option<JsId<TabId>>,
        name: String,
    },
    RenamePane {
        space_id: Option<JsId<SpaceId>>,
        tab_id: Option<JsId<TabId>>,
        pane_id: Option<JsId<PaneId>>,
        name: String,
    },
    MoveTab {
        space_id: Option<JsId<SpaceId>>,
        tab_id: JsId<TabId>,
        index: usize,
    },
    MovePane {
        space_id: Option<JsId<SpaceId>>,
        tab_id: Option<JsId<TabId>>,
        pane_id: JsId<PaneId>,
        target_pane_id: JsId<PaneId>,
        zone: JsMovePaneZone,
        expected_version: Option<u64>,
    },
    MovePaneToTab {
        space_id: Option<JsId<SpaceId>>,
        source_tab_id: Option<JsId<TabId>>,
        pane_id: JsId<PaneId>,
        target_tab_id: JsId<TabId>,
        expected_version: Option<u64>,
    },
    DetachPaneToNewTab {
        space_id: Option<JsId<SpaceId>>,
        source_tab_id: Option<JsId<TabId>>,
        pane_id: JsId<PaneId>,
        expected_version: Option<u64>,
    },
    SetStageSize {
        width: f64,
        height: f64,
    },
    EqualizeSplit {
        split_id: JsId<SplitId>,
    },
    ResizeSplit {
        space_id: Option<JsId<SpaceId>>,
        tab_id: Option<JsId<TabId>>,
        split_id: JsId<SplitId>,
        sizes: Vec<CommandSplitSize>,
    },
    BeginDividerDrag {
        split_id: JsId<SplitId>,
        divider_index: usize,
        writer_mode: Option<bool>,
    },
    UpdateDividerDrag {
        delta_fraction: f64,
        total_cols: Option<u16>,
        total_rows: Option<u16>,
    },
    FinishDividerDrag,
    BeginPaneResize {
        pane_id: Option<JsId<PaneId>>,
    },
    StepPaneResize {
        direction: JsSplitDirection,
    },
    FinishPaneResize,
    CancelPaneResize,
    SelectSpace {
        target: Option<CommandTarget>,
        space_id: JsId<SpaceId>,
    },
    SelectTab {
        space_id: Option<JsId<SpaceId>>,
        tab_id: JsId<TabId>,
        #[prop(default)]
        restored: bool,
    },
    StepTab {
        delta: i32,
    },
    FocusPane {
        pane_id: JsId<PaneId>,
    },
    FocusTerminal {
        target: Option<CommandTarget>,
        terminal_id: JsId<TerminalId>,
    },
    FocusPaneDirection {
        direction: JsSplitDirection,
    },
    StepPaneFocus {
        delta: i32,
    },
    ToggleZoomPane,
    OpenPeek {
        terminal_id: JsId<TerminalId>,
        title: Option<String>,
        parent_terminal_id: Option<JsId<TerminalId>>,
        parent_title: Option<String>,
        status: Option<JsAgentState>,
        initial_cols: Option<u16>,
        initial_rows: Option<u16>,
        helpers: Option<Vec<CommandPeekFrame>>,
    },
    MarkPeekFrameArrived,
    PeekSendKey {
        code: String,
        text: Option<String>,
        mods: Option<u16>,
    },
    PeekTakeControl,
    PeekMarkExited {
        exit_code: Option<i32>,
    },
    PeekToggleFit,
    PeekToggleMenu,
    PeekBrowseHelper {
        terminal_id: JsId<TerminalId>,
        title: String,
        status: Option<JsAgentState>,
    },
    PeekNavigateParent,
    PinPeek {
        direction: Option<JsSplitDirection>,
    },
    ClosePeek,
    CopyTerminalId {
        terminal_id: Option<JsId<TerminalId>>,
    },
    SetFullScreen {
        full_screen: bool,
    },
    SetTheme {
        theme: JsThemeMode,
    },
    DismissUndoToast {
        seq: Option<u64>,
    },
    OpenWorktreePicker {
        target: Option<CommandTarget>,
        mode: Option<WorktreeMode>,
        space_id: Option<JsId<SpaceId>>,
    },
    SetWorktreePickerMode {
        mode: WorktreeMode,
    },
    FilterWorktrees {
        query: String,
    },
    CloseWorktreePicker,
    EnterWorktree {
        path: String,
    },
    EnterWorktreeBranch {
        branch: String,
    },
}
impl LayoutCommand {
    fn into_layout_change(self) -> Result<LayoutShellIntent, Self> {
        Ok(match self {
            LayoutCommand::SyncLayout { retry_pane_id } => LayoutShellIntent::SyncLayout {
                retry_pane_id: retry_pane_id.map(JsId::into_inner),
            },
            LayoutCommand::CopyPendingInput { recovery_id } => {
                LayoutShellIntent::CopyPendingInput {
                    recovery_id: recovery_id.into_inner(),
                }
            }
            LayoutCommand::DiscardPendingInput { recovery_id } => {
                LayoutShellIntent::DiscardPendingInput {
                    recovery_id: recovery_id.into_inner(),
                }
            }
            LayoutCommand::CloseSpace { target, space_id } => LayoutShellIntent::CloseSpace {
                target: target.map(Into::into),
                space_id: space_id.into_inner(),
            },
            LayoutCommand::AnswerCloseQuestion { seq, close } => {
                LayoutShellIntent::AnswerCloseQuestion { seq, close }
            }
            LayoutCommand::RenameTerminal {
                target,
                terminal_id,
                name,
            } => LayoutShellIntent::RenameTerminal {
                target: target.map(Into::into),
                terminal_id: terminal_id.into_inner(),
                name,
            },
            LayoutCommand::CreateSpace {
                name,
                folder,
                command,
                environment_id,
                machine_id,
            } => LayoutShellIntent::CreateSpace {
                name,
                folder,
                command,
                environment_id: environment_id.map(JsId::into_inner),
                machine_id: machine_id.map(JsId::into_inner),
            },
            LayoutCommand::SelectRemoteMachine {
                environment_id,
                machine_id,
            } => LayoutShellIntent::SelectRemoteMachine {
                environment_id: environment_id.into_inner(),
                machine_id: machine_id.into_inner(),
            },
            LayoutCommand::CreateTab {
                target,
                space_id,
                command,
                name,
            } => LayoutShellIntent::CreateTab {
                target: target.map(Into::into),
                space_id: space_id.map(JsId::into_inner),
                command,
                name,
            },
            LayoutCommand::CreateAgentTab {
                space_id,
                preset,
                prompt,
                name,
            } => LayoutShellIntent::CreateAgentTab {
                space_id: space_id.map(JsId::into_inner),
                preset: preset.into(),
                prompt,
                name,
            },
            LayoutCommand::CreateSplit {
                pane_id,
                direction,
                command,
                name,
            } => LayoutShellIntent::CreateSplit {
                pane_id: pane_id.map(JsId::into_inner),
                direction: direction.into(),
                command,
                name,
            },
            LayoutCommand::SplitPane {
                space_id,
                tab_id,
                pane_id,
                terminal,
                direction,
                title,
            } => LayoutShellIntent::SplitPane {
                space_id: space_id.map(JsId::into_inner),
                tab_id: tab_id.map(JsId::into_inner),
                pane_id: pane_id.map(JsId::into_inner),
                terminal: terminal.into_inner(),
                direction: direction.into(),
                title,
            },
            LayoutCommand::OpenFilePane {
                environment_id,
                core_id,
                path,
                direction,
            } => LayoutShellIntent::OpenFilePane {
                environment_id: environment_id.into_inner(),
                core_id: core_id.into_inner(),
                path,
                direction: direction.map(Into::into),
            },
            LayoutCommand::InsertFile { pane_id } => LayoutShellIntent::InsertFile {
                pane_id: pane_id.map(JsId::into_inner),
            },
            LayoutCommand::ClosePane {
                space_id,
                tab_id,
                pane_id,
                disposition,
            } => LayoutShellIntent::ClosePane {
                space_id: space_id.map(JsId::into_inner),
                tab_id: tab_id.map(JsId::into_inner),
                pane_id: pane_id.map(JsId::into_inner),
                disposition: disposition.map(Into::into),
            },
            LayoutCommand::RerunPane { pane_id } => LayoutShellIntent::RerunPane {
                pane_id: pane_id.into_inner(),
            },
            LayoutCommand::CloseTab {
                space_id,
                tab_id,
                disposition,
            } => LayoutShellIntent::CloseTab {
                space_id: space_id.map(JsId::into_inner),
                tab_id: tab_id.map(JsId::into_inner),
                disposition: disposition.map(Into::into),
            },
            LayoutCommand::QueueRapidClosePane {
                space_id,
                tab_id,
                pane_id,
                disposition,
            } => LayoutShellIntent::QueueRapidClosePane {
                space_id: space_id.map(JsId::into_inner),
                tab_id: tab_id.map(JsId::into_inner),
                pane_id: pane_id.into_inner(),
                disposition: disposition.map(Into::into),
            },
            LayoutCommand::FlushRapidCloses => LayoutShellIntent::FlushRapidCloses,
            LayoutCommand::ReopenClosed => LayoutShellIntent::ReopenClosed,
            LayoutCommand::RenameSpace {
                target,
                space_id,
                name,
            } => LayoutShellIntent::RenameSpace {
                target: target.map(Into::into),
                space_id: space_id.map(JsId::into_inner),
                name,
            },
            LayoutCommand::RenameTab {
                space_id,
                tab_id,
                name,
            } => LayoutShellIntent::RenameTab {
                space_id: space_id.map(JsId::into_inner),
                tab_id: tab_id.map(JsId::into_inner),
                name,
            },
            LayoutCommand::RenamePane {
                space_id,
                tab_id,
                pane_id,
                name,
            } => LayoutShellIntent::RenamePane {
                space_id: space_id.map(JsId::into_inner),
                tab_id: tab_id.map(JsId::into_inner),
                pane_id: pane_id.map(JsId::into_inner),
                name,
            },
            LayoutCommand::MoveTab {
                space_id,
                tab_id,
                index,
            } => LayoutShellIntent::MoveTab {
                space_id: space_id.map(JsId::into_inner),
                tab_id: tab_id.into_inner(),
                index,
            },
            LayoutCommand::MovePane {
                space_id,
                tab_id,
                pane_id,
                target_pane_id,
                zone,
                expected_version,
            } => LayoutShellIntent::MovePane {
                space_id: space_id.map(JsId::into_inner),
                tab_id: tab_id.map(JsId::into_inner),
                pane_id: pane_id.into_inner(),
                target_pane_id: target_pane_id.into_inner(),
                zone: zone.into(),
                expected_version,
            },
            LayoutCommand::MovePaneToTab {
                space_id,
                source_tab_id,
                pane_id,
                target_tab_id,
                expected_version,
            } => LayoutShellIntent::MovePaneToTab {
                space_id: space_id.map(JsId::into_inner),
                source_tab_id: source_tab_id.map(JsId::into_inner),
                pane_id: pane_id.into_inner(),
                target_tab_id: target_tab_id.into_inner(),
                expected_version,
            },
            LayoutCommand::DetachPaneToNewTab {
                space_id,
                source_tab_id,
                pane_id,
                expected_version,
            } => LayoutShellIntent::DetachPaneToNewTab {
                space_id: space_id.map(JsId::into_inner),
                source_tab_id: source_tab_id.map(JsId::into_inner),
                pane_id: pane_id.into_inner(),
                expected_version,
            },
            command => return Err(command),
        })
    }
}

impl TryFrom<LayoutCommand> for LayoutShellIntent {
    type Error = crate::ShellError;

    fn try_from(command: LayoutCommand) -> Result<Self, Self::Error> {
        let command = match command.into_layout_change() {
            Ok(change) => return Ok(change),
            Err(command) => command,
        };
        Ok(match command {
            LayoutCommand::SetStageSize { width, height } => Self::SetStageSize { width, height },
            LayoutCommand::EqualizeSplit { split_id } => Self::EqualizeSplit {
                split_id: split_id.into_inner(),
            },
            LayoutCommand::ResizeSplit {
                space_id,
                tab_id,
                split_id,
                sizes,
            } => Self::ResizeSplit {
                space_id: space_id.map(JsId::into_inner),
                tab_id: tab_id.map(JsId::into_inner),
                split_id: split_id.into_inner(),
                sizes: sizes.into_iter().map(Into::into).collect(),
            },
            LayoutCommand::BeginDividerDrag {
                split_id,
                divider_index,
                writer_mode,
            } => Self::BeginDividerDrag {
                split_id: split_id.into_inner(),
                divider_index,
                writer_mode,
            },
            LayoutCommand::UpdateDividerDrag {
                delta_fraction,
                total_cols,
                total_rows,
            } => Self::UpdateDividerDrag {
                delta_fraction,
                total_cols,
                total_rows,
            },
            LayoutCommand::FinishDividerDrag => Self::FinishDividerDrag,
            LayoutCommand::BeginPaneResize { pane_id } => Self::BeginPaneResize {
                pane_id: pane_id.map(JsId::into_inner),
            },
            LayoutCommand::StepPaneResize { direction } => Self::StepPaneResize {
                direction: direction.into(),
            },
            LayoutCommand::FinishPaneResize => Self::FinishPaneResize,
            LayoutCommand::CancelPaneResize => Self::CancelPaneResize,
            LayoutCommand::SelectSpace { target, space_id } => Self::SelectSpace {
                target: target.map(Into::into),
                space_id: space_id.into_inner(),
            },
            LayoutCommand::SelectTab {
                space_id,
                tab_id,
                restored,
            } => Self::SelectTab {
                space_id: space_id.map(JsId::into_inner),
                tab_id: tab_id.into_inner(),
                restored,
            },
            LayoutCommand::StepTab { delta } => Self::StepTab {
                delta: delta as isize,
            },
            LayoutCommand::FocusPane { pane_id } => Self::FocusPane {
                pane_id: pane_id.into_inner(),
            },
            LayoutCommand::FocusTerminal {
                target,
                terminal_id,
            } => Self::FocusTerminal {
                target: target.map(Into::into),
                terminal_id: terminal_id.into_inner(),
            },
            LayoutCommand::FocusPaneDirection { direction } => Self::FocusPaneDirection {
                direction: direction.into(),
            },
            LayoutCommand::StepPaneFocus { delta } => Self::StepPaneFocus {
                delta: delta as isize,
            },
            LayoutCommand::ToggleZoomPane => Self::ToggleZoomPane,
            LayoutCommand::OpenPeek {
                terminal_id,
                title,
                parent_terminal_id,
                parent_title,
                status,
                initial_cols,
                initial_rows,
                helpers,
            } => Self::OpenPeek {
                terminal_id: terminal_id.into_inner(),
                title,
                parent_terminal_id: parent_terminal_id.map(JsId::into_inner),
                parent_title,
                status: status.map(Into::into),
                initial_cols,
                initial_rows,
                helpers: helpers.map(|frames| frames.into_iter().map(Into::into).collect()),
            },
            LayoutCommand::MarkPeekFrameArrived => Self::MarkPeekFrameArrived,
            LayoutCommand::PeekSendKey { code, text, mods } => {
                Self::PeekSendKey { code, text, mods }
            }
            LayoutCommand::PeekTakeControl => Self::PeekTakeControl,
            LayoutCommand::PeekMarkExited { exit_code } => Self::PeekMarkExited { exit_code },
            LayoutCommand::PeekToggleFit => Self::PeekToggleFit,
            LayoutCommand::PeekToggleMenu => Self::PeekToggleMenu,
            LayoutCommand::PeekBrowseHelper {
                terminal_id,
                title,
                status,
            } => Self::PeekBrowseHelper {
                terminal_id: terminal_id.into_inner(),
                title,
                status: status.map(Into::into),
            },
            LayoutCommand::PeekNavigateParent => Self::PeekNavigateParent,
            LayoutCommand::PinPeek { direction } => Self::PinPeek {
                direction: direction.map(Into::into),
            },
            LayoutCommand::ClosePeek => Self::ClosePeek,
            LayoutCommand::CopyTerminalId { terminal_id } => Self::CopyTerminalId {
                terminal_id: terminal_id.map(JsId::into_inner),
            },
            LayoutCommand::SetFullScreen { full_screen } => Self::SetFullScreen { full_screen },
            LayoutCommand::SetTheme { theme } => Self::SetTheme {
                theme: theme.into(),
            },
            LayoutCommand::DismissUndoToast { seq } => Self::DismissUndoToast { seq },
            LayoutCommand::OpenWorktreePicker {
                target,
                mode,
                space_id,
            } => Self::OpenWorktreePicker {
                target: target.map(Into::into),
                mode: mode.map(|mode| mode.js_name().to_owned()),
                space_id: space_id.map(JsId::into_inner),
            },
            LayoutCommand::SetWorktreePickerMode { mode } => Self::SetWorktreePickerMode {
                mode: mode.js_name().to_owned(),
            },
            LayoutCommand::FilterWorktrees { query } => Self::FilterWorktrees { query },
            LayoutCommand::CloseWorktreePicker => Self::CloseWorktreePicker,
            LayoutCommand::EnterWorktree { path } => Self::EnterWorktree { path },
            LayoutCommand::EnterWorktreeBranch { branch } => Self::EnterWorktreeBranch { branch },
            _ => {
                return Err(crate::ShellError::InvalidIntent(
                    "Refresh the workbench and try the layout action again.".into(),
                ));
            }
        })
    }
}
