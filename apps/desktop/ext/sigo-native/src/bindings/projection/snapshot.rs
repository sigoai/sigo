use crate::binding_id::{JsId, OptionalJsId};
use crate::bindings::computers::snapshot::ComputerStatus;
use crate::bindings::labels::{
    AgentLabel, ApprovalState, ConnectionLabel, ControlLabel, DirectoryStatus, DisplayDensity,
    MachineStatus, PreferredScheme, ResolvedScheme, WorkspaceKind,
};
use crate::bindings::layout::snapshot::PaneSplitVm;
use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_types::id::{
    ApprovalRequestId, BotId, CoreId, EnvironmentId, ExplainerId, PaneId, SpaceId, TabId, TaskId,
    TerminalId, WorkspaceEntityId, WorkspaceId,
};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WindowChromeSliceVm {
    pub window_title: String,
    pub active_environment_id: OptionalJsId<EnvironmentId>,
    pub active_computer_name: String,
    pub active_space_id: OptionalJsId<SpaceId>,
    pub active_space_name: String,
    pub active_tab_id: OptionalJsId<TabId>,
    pub active_pane_id: OptionalJsId<PaneId>,
    pub connection_state: ConnectionLabel,
    pub directory_freshness: DirectoryStatus,
    pub viewer_presence: String,
    pub reduced_motion: bool,
    pub signed_in: bool,
    pub theme_preference: PreferredScheme,
    pub theme: ResolvedScheme,
    pub density: DisplayDensity,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarWorktreeVm {
    pub nested: bool,
    pub is_default_branch: bool,
    pub linked: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarSpaceSliceVm {
    pub environment_id: JsId<EnvironmentId>,
    pub core_id: JsId<CoreId>,
    pub space_id: JsId<SpaceId>,
    pub display_name: String,
    pub parent_space_id: Option<JsId<SpaceId>>,
    pub branch: Option<String>,
    pub behind: Option<u64>,
    pub highest_agent_state: Option<AgentLabel>,
    pub tab_count: u32,
    pub folder: String,
    pub checkout_path: Option<String>,
    pub is_remote_machine: bool,
    pub machine_name: Option<String>,
    pub online: bool,
    pub terminals: Vec<SidebarTerminalSliceVm>,
    #[serde(flatten)]
    pub worktree: SidebarWorktreeVm,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarTerminalSliceVm {
    pub core_id: JsId<CoreId>,
    pub terminal_id: JsId<TerminalId>,
    pub title: String,
    pub given_name: Option<String>,
    pub program_key: String,
    pub is_agent: bool,
    pub resting: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct RemoteMachineGroupSliceVm {
    pub environment_id: JsId<EnvironmentId>,
    pub id: JsId<CoreId>,
    pub name: String,
    pub state: MachineStatus,
    pub why: Option<String>,
    pub host: Option<String>,
    pub online: bool,
    pub freshness: DirectoryStatus,
    pub terminal_count: u32,
    pub space_count: u32,
    pub since_ms: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ComputerPermissionsVm {
    pub can_create: bool,
    pub can_remove: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ComputerGroupSliceVm {
    pub environment_id: JsId<EnvironmentId>,
    pub name: String,
    pub is_self: bool,
    pub status: ComputerStatus,
    pub online: bool,
    pub service_online: bool,
    pub last_seen_at_ms: Option<i64>,
    pub latency_ms: Option<u64>,
    pub status_message: String,
    pub freshness: DirectoryStatus,
    pub spaces: Vec<SidebarSpaceSliceVm>,
    pub remote_machines: Vec<RemoteMachineGroupSliceVm>,
    #[serde(flatten)]
    pub permissions: ComputerPermissionsVm,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarSpacesSliceVm {
    pub signed_in: bool,
    pub active_environment_id: OptionalJsId<EnvironmentId>,
    pub active_core_id: OptionalJsId<CoreId>,
    pub active_space_id: OptionalJsId<SpaceId>,
    /// The only Computer that the sidebar lists. `None` lists every one.
    pub shown_environment_id: Option<JsId<EnvironmentId>>,
    pub computers: Vec<ComputerGroupSliceVm>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxAgentRequestSliceVm {
    pub environment_id: JsId<EnvironmentId>,
    pub core_id: JsId<CoreId>,
    pub terminal_id: JsId<TerminalId>,
    pub created_at: u64,
    pub turn: u64,
    pub blocked_at: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxPermissionOptionSliceVm {
    pub key: String,
    pub text: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxPermissionPromptSliceVm {
    pub question: String,
    pub command: Option<String>,
    pub options: Vec<InboxPermissionOptionSliceVm>,
    pub escape: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ExplainerOperationApprovalSliceVm {
    pub id: JsId<ExplainerId>,
    pub version: u32,
    pub thumbnail: bool,
    pub workspace_name: Option<String>,
    pub member_count: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct OperationApprovalSliceVm {
    pub id: JsId<ApprovalRequestId>,
    pub origin: String,
    pub agent: String,
    pub environment_id: OptionalJsId<EnvironmentId>,
    pub computer_name: String,
    pub computer_offline: bool,
    pub core_id: OptionalJsId<CoreId>,
    pub terminal_id: OptionalJsId<TerminalId>,
    pub action: String,
    pub target: String,
    pub created_at: u64,
    pub expires_at: u64,
    pub state: ApprovalState,
    pub decided_by: Option<String>,
    pub explainer: Option<ExplainerOperationApprovalSliceVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxGroupSliceVm {
    pub label: String,
    pub count: u32,
    pub collapsed: bool,
}

/// What an Inbox item opens, as TSX sees `InboxTarget`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[prop(tag = "kind")]
pub enum InboxTargetVm {
    Terminal {
        environment_id: JsId<EnvironmentId>,
        core_id: JsId<CoreId>,
        terminal_id: JsId<TerminalId>,
    },
    // A Local Task that is answered in the conversation of its Bot.
    BotConversation {
        environment_id: JsId<EnvironmentId>,
        bot_id: JsId<BotId>,
        task_id: JsId<TaskId>,
    },
    // A Local Task whose card waits for its owner.
    LocalTask {
        environment_id: JsId<EnvironmentId>,
        bot_id: JsId<BotId>,
        task_id: JsId<TaskId>,
    },
}

/// Terminal named by a TSX call that accepts no Local Task.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct TerminalTargetVm {
    pub environment_id: JsId<EnvironmentId>,
    pub core_id: JsId<CoreId>,
    pub terminal_id: JsId<TerminalId>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct BotAvatarSliceVm {
    pub seed: u32,
    pub tone: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxAttentionVm {
    pub muted: bool,
    pub snoozed: bool,
    pub pinned: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxEntrySliceVm {
    pub target: InboxTargetVm,
    pub bot_avatar: Option<BotAvatarSliceVm>,
    pub computer_name: String,
    pub computer_offline: bool,
    pub space_name: String,
    pub group: String,
    pub state: AgentLabel,
    pub title: String,
    pub agent: String,
    pub kind: String,
    pub message: Option<String>,
    pub progress: Option<u32>,
    pub cwd: String,
    pub parent_core_id: Option<JsId<CoreId>>,
    pub parent_terminal_id: Option<JsId<TerminalId>>,
    pub depth: u32,
    pub unread: bool,
    pub since: u64,
    pub turn: u64,
    pub request: Option<InboxAgentRequestSliceVm>,
    pub permission: Option<InboxPermissionPromptSliceVm>,
    /// Set on the row of a Lent terminal only.
    pub loan: Option<InboxLoanSliceVm>,
    #[serde(flatten)]
    pub attention: InboxAttentionVm,
}

/// The Bot that looks after a Lent terminal (ADR-0104).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxLoanSliceVm {
    pub bot_id: JsId<BotId>,
    pub bot_name: String,
    pub avatar: BotAvatarSliceVm,
    /// The agent asked something and the Bot answers it.
    pub answering: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxFallbackSliceVm {
    pub environment_id: JsId<EnvironmentId>,
    pub computer_name: String,
    pub computer_offline: bool,
    pub core_id: JsId<CoreId>,
    pub terminal_id: JsId<TerminalId>,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxHandoffSliceVm {
    pub environment_id: JsId<EnvironmentId>,
    pub core_id: JsId<CoreId>,
    pub terminal_id: JsId<TerminalId>,
    pub title: String,
    pub left_at: u64,
    pub expires_at: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarInboxSliceVm {
    pub connected: bool,
    pub problem: Option<String>,
    pub inbox_collapsed: bool,
    pub needs_you_count: u32,
    pub has_fallback: bool,
    pub fallback: Vec<InboxFallbackSliceVm>,
    pub groups: Vec<InboxGroupSliceVm>,
    pub entries: Vec<InboxEntrySliceVm>,
    pub approvals: Vec<OperationApprovalSliceVm>,
    pub handoff: Option<InboxHandoffSliceVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TabProgramVm {
    pub program_key: Option<String>,
    pub is_agent: bool,
    pub agent_state: Option<AgentLabel>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TabItemSliceVm {
    pub id: JsId<TabId>,
    pub title: String,
    pub explicit_name: Option<String>,
    pub active: bool,
    pub available: bool,
    pub unread: bool,
    pub terminal_ids: Vec<JsId<TerminalId>>,
    #[serde(flatten)]
    pub program: TabProgramVm,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TabBarSliceVm {
    pub environment_id: OptionalJsId<EnvironmentId>,
    pub core_id: OptionalJsId<CoreId>,
    pub space_id: OptionalJsId<SpaceId>,
    pub space_name: String,
    pub tabs: Vec<TabItemSliceVm>,
}

/// One pane as the Pane overview shows it (design decision 0266).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaneCardSliceVm {
    pub pane_id: JsId<PaneId>,
    pub tab_id: JsId<TabId>,
    pub core_id: OptionalJsId<CoreId>,
    pub terminal_id: OptionalJsId<TerminalId>,
    /// The name a person gave it.
    pub given_name: Option<String>,
    pub title: String,
    pub cwd: Option<String>,
    pub branch: Option<String>,
    pub file_path: Option<String>,
    /// A shell at its prompt, or a program that ended.
    pub resting: bool,
    #[serde(flatten)]
    pub program: TabProgramVm,
    /// When the agent came into this state, in milliseconds since the epoch.
    pub since: Option<u64>,
    /// What the agent said last, or its question while it needs the person.
    pub message: Option<String>,
    pub focused: bool,
}

/// What was said last in one pane.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaneWordsVm {
    pub pane_id: JsId<PaneId>,
    /// What the person last asked the agent.
    pub asked: Option<String>,
    /// The branch the agent works on now, or the name of its checkout when that is on none.
    pub branch: Option<String>,
    /// The last line that a program without an agent wrote.
    pub last_line: Option<String>,
}

impl From<sigo_shell_client::PaneWords> for PaneWordsVm {
    fn from(words: sigo_shell_client::PaneWords) -> Self {
        Self {
            pane_id: words.pane_id.into(),
            asked: words.asked,
            branch: words.branch,
            last_line: words.last_line,
        }
    }
}

/// Every pane of the active Space, in the order of its tabs.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaneOverviewSliceVm {
    pub environment_id: OptionalJsId<EnvironmentId>,
    pub space_id: OptionalJsId<SpaceId>,
    pub space_name: String,
    pub online: bool,
    pub panes: Vec<PaneCardSliceVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaneProgramVm {
    pub program_key: Option<String>,
    pub program_name: Option<String>,
    pub is_agent: bool,
    pub agent_state: Option<AgentLabel>,
    pub chat_available: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaneLocationVm {
    pub is_remote_machine: bool,
    pub machine_name: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaneChromeSliceVm {
    pub pane_id: OptionalJsId<PaneId>,
    pub environment_id: OptionalJsId<EnvironmentId>,
    pub core_id: OptionalJsId<CoreId>,
    pub terminal_id: OptionalJsId<TerminalId>,
    pub title: String,
    pub cwd: Option<String>,
    pub progress: Option<u32>,
    pub control_state: ControlLabel,
    pub other_holder: String,
    pub viewer_presence: String,
    pub viewers: Vec<String>,
    pub attention_message: Option<String>,
    #[serde(flatten)]
    pub location: PaneLocationVm,
    pub file_path: Option<String>,
    pub cols: u16,
    pub rows: u16,
    pub visible: bool,
    pub focused: bool,
    pub exited: bool,
    pub exit_code: Option<i32>,
    #[serde(flatten)]
    pub program: PaneProgramVm,
    #[serde(flatten)]
    pub split: PaneSplitVm,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteComputerItemVm {
    pub environment_id: JsId<EnvironmentId>,
    pub name: String,
    pub is_self: bool,
    pub status: ComputerStatus,
    pub online: bool,
    pub last_seen_at_ms: Option<i64>,
    pub latency_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteSpaceItemVm {
    pub environment_id: JsId<EnvironmentId>,
    pub core_id: JsId<CoreId>,
    pub machine_name: Option<String>,
    pub computer_name: String,
    pub space_id: JsId<SpaceId>,
    pub display_name: String,
    pub branch: Option<String>,
    pub nested: bool,
    pub parent_space_id: Option<JsId<SpaceId>>,
    pub folder: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteTerminalItemVm {
    pub environment_id: JsId<EnvironmentId>,
    pub computer_name: String,
    pub core_id: JsId<CoreId>,
    pub terminal_id: JsId<TerminalId>,
    pub pane_id: Option<JsId<PaneId>>,
    pub space_id: Option<JsId<SpaceId>>,
    pub space_name: Option<String>,
    pub title: String,
    pub program_key: Option<String>,
    pub program_name: Option<String>,
    pub is_agent: bool,
    pub agent_state: Option<AgentLabel>,
    pub is_remote_machine: bool,
    pub machine_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteInboxItemVm {
    pub target: InboxTargetVm,
    pub computer_name: String,
    pub computer_offline: bool,
    pub group: String,
    pub state: AgentLabel,
    pub title: String,
    pub agent: String,
    pub space_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarBotItemSliceVm {
    pub bot_id: JsId<BotId>,
    pub environment_id: JsId<EnvironmentId>,
    pub name: String,
    pub avatar_seed: u32,
    pub avatar_tone: u32,
    pub unread: bool,
    pub needs_you_count: u32,
    pub in_progress_count: u32,
    pub paused: bool,
    pub offline_queue_count: u32,
    pub offline_computer_name: Option<String>,
    pub quota_exhausted: bool,
    pub last_message_preview: String,
    pub route: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarWorkspaceItemSliceVm {
    pub workspace_id: JsId<WorkspaceId>,
    pub name: String,
    pub shared: bool,
    pub route: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarExplainerVm {
    pub explainer_entry_visible: bool,
    pub explainer_count: u32,
    pub has_explainer_unread: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarBotsSliceVm {
    pub signed_in: bool,
    pub problem: Option<String>,
    pub active_bots: Vec<SidebarBotItemSliceVm>,
    pub paused_bots: Vec<SidebarBotItemSliceVm>,
    pub hidden_bot_ids: Vec<JsId<BotId>>,
    pub new_bot_route: String,
    pub mention_waiting: bool,
    /// Absent until the Service answered, which is not the same as an account without one.
    pub workspaces: Option<Vec<SidebarWorkspaceItemSliceVm>>,
    pub footer_attention_dot: bool,
    #[serde(flatten)]
    pub explainer: SidebarExplainerVm,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteBotItemVm {
    pub bot_id: JsId<BotId>,
    pub environment_id: JsId<EnvironmentId>,
    pub name: String,
    pub status: String,
    pub unread: bool,
    pub route: String,
    pub avatar_seed: u32,
    pub avatar_tone: u32,
    pub last_message_preview: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteWorkspaceItemVm {
    pub workspace_id: JsId<WorkspaceId>,
    pub name: String,
    pub shared: bool,
    pub route: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteWebResultItemVm {
    pub kind: WorkspaceKind,
    pub id: JsId<WorkspaceEntityId>,
    pub title: String,
    pub subtitle: String,
    pub route: String,
    pub workspace_id: OptionalJsId<WorkspaceId>,
    pub workspace_name: String,
    pub unread: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteIndexSliceVm {
    pub computers: Vec<PaletteComputerItemVm>,
    pub spaces: Vec<PaletteSpaceItemVm>,
    pub terminals: Vec<PaletteTerminalItemVm>,
    pub inbox: Vec<PaletteInboxItemVm>,
    pub bots: Vec<PaletteBotItemVm>,
    pub workspaces: Vec<PaletteWorkspaceItemVm>,
    pub web_results: Vec<PaletteWebResultItemVm>,
}
