use crate::binding_id::{JsId, OptionalJsId};
use crate::bindings::computers::snapshot::ComputerStatus;
use crate::bindings::labels::{
    AgentLabel, ApprovalState, ConnectionLabel, ControlLabel, DirectoryStatus, DisplayDensity,
    MachineStatus, PreferredScheme, ResolvedScheme, WorkspaceKind,
};
use crate::bindings::layout::snapshot::PaneSplitVm;
use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_types::id::{
    ApprovalRequestId, BotId, CoreId, DeviceId, EnvironmentId, ExplainerId, PaneId, SpaceId, TabId,
    TaskId, TerminalId, WorkspaceEntityId, WorkspaceId, WorkspaceRequestId,
};
use sigo_types::page_route::Place;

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
    pub has_fallback: bool,
    pub fallback: Vec<InboxFallbackSliceVm>,
    pub groups: Vec<InboxGroupSliceVm>,
    pub entries: Vec<InboxEntrySliceVm>,
    pub approvals: Vec<OperationApprovalSliceVm>,
    pub handoff: Option<InboxHandoffSliceVm>,
}

/// How many things wait in each Place.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PlaceCountsVm {
    pub bots: u32,
    pub terminals: u32,
    pub workspaces: u32,
}

/// A Bot, on the Computer that has it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WaitingBotVm {
    pub environment_id: JsId<EnvironmentId>,
    pub bot_id: JsId<BotId>,
}

/// A new device that waits to be let in to a Computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WaitingDeviceVm {
    pub environment_id: JsId<EnvironmentId>,
    pub computer_name: String,
    pub device_id: JsId<DeviceId>,
    pub name: String,
    pub kind: String,
    pub code: String,
    pub expires_at_ms: i64,
}

/// One of the three parts of Sigo that the navigation leads to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum PlaceVm {
    Bots,
    Terminals,
    Workspaces,
}

impl From<Place> for PlaceVm {
    fn from(place: Place) -> Self {
        match place {
            Place::Bots => Self::Bots,
            Place::Terminals => Self::Terminals,
            Place::Workspaces => Self::Workspaces,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WaitingThingVm {
    pub key: String,
    pub since: i64,
    pub place: PlaceVm,
    /// Empty for an agent without a title.
    pub name: String,
    pub agent: String,
    pub device: Option<WaitingDeviceVm>,
    /// The Bot that asks. `None` for a Task that its owner supervises.
    pub bot: Option<WaitingBotVm>,
    /// Where it waits, for what waits in a Workspace.
    pub workspace: Option<WaitingWorkspaceVm>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WaitingWorkspaceVm {
    pub workspace_id: JsId<WorkspaceId>,
    /// An invitation, a request to join or an ownership transfer; `None` for a mention.
    pub request_id: Option<JsId<WorkspaceRequestId>>,
}

/// Everything that waits for the person, the longest wait first. TSX shows it and counts nothing.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WaitingSliceVm {
    pub counts: PlaceCountsVm,
    pub things: Vec<WaitingThingVm>,
    /// Key of the thing that `Next that needs you` opened last.
    pub last: Option<String>,
    /// Computers that answer now. Only what they asked can be over when it is not in `things`.
    pub answering: Vec<AnsweringComputerVm>,
    /// How new devices ended that somebody answered.
    pub answered_devices: Vec<AnsweredDeviceVm>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct AnsweringComputerVm {
    pub environment_id: JsId<EnvironmentId>,
    /// Its Inbox is read too, which has the operations.
    pub inbox: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct AnsweredDeviceVm {
    pub environment_id: JsId<EnvironmentId>,
    pub device_id: JsId<DeviceId>,
    pub approved: bool,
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

/// One row of the list of Bots.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "a row mirrored 1:1 by the NSH TSX bridge: each flag is an independent display fact"
)]
pub struct SidebarBotItemSliceVm {
    pub bot_id: JsId<BotId>,
    pub environment_id: JsId<EnvironmentId>,
    pub name: String,
    pub avatar_seed: u32,
    pub avatar_tone: u32,
    pub unread: bool,
    /// What it asks or does now, or why it does nothing.
    pub line: String,
    /// `Needs you` or `In progress`; `None` while it neither asks nor works.
    pub activity: Option<AgentLabel>,
    /// When what `line` says began.
    pub since_ms: Option<i64>,
    /// It cannot work now, so its face and name are quiet.
    pub quiet: bool,
    /// Its Computer cannot be asked to change it.
    pub offline: bool,
    /// The person hid it. It is listed while it needs them or is open.
    pub hidden: bool,
    pub route: String,
}

/// The Bot that a Computer without one offers. The first message to it makes it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct FirstBotSliceVm {
    pub environment_id: JsId<EnvironmentId>,
    pub name: String,
    pub avatar_seed: u32,
    pub avatar_tone: u32,
    pub route: String,
}

/// A Task that the person supervises without a Bot and that waits for them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct OwnTaskSliceVm {
    pub environment_id: JsId<EnvironmentId>,
    pub task_id: JsId<TaskId>,
    pub title: String,
    pub line: String,
    pub since_ms: i64,
    pub route: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarWorkspaceItemSliceVm {
    pub workspace_id: JsId<WorkspaceId>,
    pub name: String,
    /// Color of its tile, from 1 to 4.
    pub tone: u32,
    pub shared: bool,
    pub route: String,
}

/// The lists of Bots and of Workspaces.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarBotsSliceVm {
    pub signed_in: bool,
    pub problem: Option<String>,
    /// The Bots of every Computer, also the hidden ones.
    pub bots: Vec<SidebarBotItemSliceVm>,
    /// Set while no Computer has a Bot.
    pub first_bot: Option<FirstBotSliceVm>,
    pub own_tasks: Vec<OwnTaskSliceVm>,
    pub new_bot_route: String,
    pub workspaces: Vec<SidebarWorkspaceItemSliceVm>,
    pub explainers_available: bool,
    pub footer_attention_dot: bool,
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
