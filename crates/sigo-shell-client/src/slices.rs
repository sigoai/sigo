//! Fine-grained `PartialEq` view-model slices produced by `sigo-shell-client` (ADR-0087, SIGO-1116).
//!
//! Every slice omits monotonic `revision` counters and unconditionally changing timestamps so
//! equality-checked signals emit zero QuickJS notifications when a slice is unchanged.

use serde::{Deserialize, Serialize};
use sigo_types::id::{
    ApprovalRequestId, BotId, CoreId, EnvironmentId, ExplainerId, PaneId, SpaceId, TabId, TaskId,
    TerminalId, WorkspaceEntityId, WorkspaceId,
};

use crate::features::FeatureProblem;

/// The shell wire format uses an empty string for an absent selection.
pub(crate) mod optional_id {
    use serde::{Deserialize, Deserializer, Serializer};
    use std::str::FromStr;

    #[expect(
        clippy::ref_option,
        reason = "serde with passes the field by reference"
    )]
    pub(crate) fn serialize<T: AsRef<str>, S: Serializer>(
        value: &Option<T>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(value.as_ref().map_or("", AsRef::as_ref))
    }

    pub(crate) fn deserialize<
        'de,
        T: FromStr<Err = sigo_types::id::IdError>,
        D: Deserializer<'de>,
    >(
        deserializer: D,
    ) -> Result<Option<T>, D::Error> {
        let value = Option::<String>::deserialize(deserializer)?.unwrap_or_default();
        (!value.is_empty())
            .then(|| value.parse())
            .transpose()
            .map_err(serde::de::Error::custom)
    }
}

/// Persisted appearance theme preference (`appearance.json` and slice JSON contract: `"system"`,
/// `"light"`, `"dark"`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ThemePreference {
    #[default]
    System,
    Light,
    Dark,
}

impl ThemePreference {
    /// Parses the persisted string form; unknown values return `None`.
    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "system" => Some(Self::System),
            "light" => Some(Self::Light),
            "dark" => Some(Self::Dark),
            _ => None,
        }
    }

    /// Returns the persisted string form.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }
}

/// Resolved shell theme (`"dark"` | `"light"`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ResolvedTheme {
    Light,
    #[default]
    Dark,
}

impl ResolvedTheme {
    /// Parses the slice string form; unknown values return `None`.
    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "light" => Some(Self::Light),
            "dark" => Some(Self::Dark),
            _ => None,
        }
    }

    /// Returns the slice string form.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }
}

/// Persisted appearance density (`"comfortable"` | `"compact"`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Density {
    #[default]
    Comfortable,
    Compact,
}

impl Density {
    /// Parses the persisted string form; unknown values return `None`.
    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "comfortable" => Some(Self::Comfortable),
            "compact" => Some(Self::Compact),
            _ => None,
        }
    }

    /// Returns the persisted string form.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Comfortable => "comfortable",
            Self::Compact => "compact",
        }
    }
}

/// Window-level shell chrome slice (title, active selection, connection status).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowChromeSlice {
    pub window_title: String,
    #[serde(default, with = "optional_id")]
    pub active_environment_id: Option<EnvironmentId>,
    pub active_computer_name: String,
    #[serde(default, with = "optional_id")]
    pub active_space_id: Option<SpaceId>,
    pub active_space_name: String,
    #[serde(default, with = "optional_id")]
    pub active_tab_id: Option<TabId>,
    #[serde(default, with = "optional_id")]
    pub active_pane_id: Option<PaneId>,
    pub connection_state: String,
    pub directory_freshness: String,
    pub viewer_presence: String,
    pub reduced_motion: bool,
    pub signed_in: bool,
    /// Persisted appearance theme preference: `"system"` | `"light"` | `"dark"`.
    pub theme_preference: ThemePreference,
    /// Resolved shell theme: `"dark"` | `"light"`.
    pub theme: ResolvedTheme,
    /// Persisted appearance density: `"comfortable"` | `"compact"`.
    pub density: Density,
}

impl Default for WindowChromeSlice {
    fn default() -> Self {
        Self {
            window_title: String::from("Sigo"),
            active_environment_id: None,
            active_computer_name: String::new(),
            active_space_id: None,
            active_space_name: String::new(),
            active_tab_id: None,
            active_pane_id: None,
            connection_state: String::from("disconnected"),
            directory_freshness: String::from("fresh"),
            viewer_presence: String::new(),
            reduced_motion: false,
            signed_in: false,
            theme_preference: ThemePreference::System,
            theme: ResolvedTheme::Dark,
            density: Density::Comfortable,
        }
    }
}

/// One agent or terminal of a Space, in layout order (Decision 0168).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarTerminalSlice {
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub title: String,
    /// The name a person gave it: that of its pane, else that of its tab when it is alone there.
    pub given_name: Option<String>,
    pub program_key: String,
    pub is_agent: bool,
    /// A shell at its prompt, or a program that ended: the title menu lists it, the sidebar does not.
    pub resting: bool,
}

/// One Space row inside a Computer group in the sidebar, with canonical naming and linked worktree
/// nesting metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "UI projection slice mirrored 1:1 by the NSH TSX bridge: each flag is an independent display fact (SIGO-1176 follow-up)"
)]
pub struct SidebarSpaceSlice {
    pub environment_id: EnvironmentId,
    /// The core whose layout has this Space. Space ids can repeat across cores.
    pub core_id: CoreId,
    pub space_id: SpaceId,
    pub display_name: String,
    /// `true` when rendered indented beneath `parent_space_id` as a linked worktree.
    pub nested: bool,
    pub parent_space_id: Option<SpaceId>,
    /// Branch name (or short HEAD SHA when detached); `None` when unknown.
    pub branch: Option<String>,
    /// `true` when `branch` is `"main"` or `"master"`.
    pub is_default_branch: bool,
    /// Commits behind upstream when `> 0`.
    pub behind: Option<u64>,
    pub linked: bool,
    /// Highest-priority canonical `AgentState` among terminals in this Space, derived strictly
    /// from `InboxService` (`Needs you` > `Error` > `Done` > `In progress` > `Idle`).
    pub highest_agent_state: Option<String>,
    pub tab_count: u32,
    pub folder: String,
    pub checkout_path: Option<String>,
    /// Its layout belongs to a Remote machine, so `folder` is not on the disk of the Computer.
    pub is_remote_machine: bool,
    /// Name of that Remote machine.
    pub machine_name: Option<String>,
    /// `false` when its Computer or Remote machine is offline and this is its last known layout.
    pub online: bool,
    pub terminals: Vec<SidebarTerminalSlice>,
}

/// One Remote machine (`hc machine` target) grouped under its host Computer in the sidebar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteMachineGroupSlice {
    pub environment_id: EnvironmentId,
    pub id: CoreId,
    pub name: String,
    pub state: String,
    pub why: Option<String>,
    pub host: Option<String>,
    pub online: bool,
    pub freshness: String,
    pub terminal_count: u32,
    /// Spaces of this machine in the list of its Computer.
    pub space_count: u32,
    /// When it entered its present state, in Unix milliseconds. `None` while it is connected.
    pub since_ms: Option<i64>,
}

/// One Computer group in the sidebar Spaces section.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "UI projection slice mirrored 1:1 by the NSH TSX bridge: each flag is an independent display fact (SIGO-1176 follow-up)"
)]
pub struct ComputerGroupSlice {
    pub environment_id: EnvironmentId,
    pub name: String,
    pub is_self: bool,
    /// `"online"` | `"offline"` | `"pending_approval"` | `"refused"` | `"connecting"`.
    pub status: String,
    pub online: bool,
    pub service_online: bool,
    /// Last-seen timestamp in Unix milliseconds from `sigo-service-client`, when known.
    pub last_seen_at_ms: Option<i64>,
    /// Measured relay latency in milliseconds from `sigo-service-client`, when known.
    pub latency_ms: Option<u64>,
    pub status_message: String,
    pub can_create: bool,
    pub can_remove: bool,
    pub freshness: String,
    pub spaces: Vec<SidebarSpaceSlice>,
    pub remote_machines: Vec<RemoteMachineGroupSlice>,
}

/// Which Computers the sidebar lists, as the person chose it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ComputerFilter {
    /// The Computer that this app runs on, whatever its Environment ID becomes.
    #[default]
    This,
    All,
    /// One other Computer.
    Computer(EnvironmentId),
}

/// Sidebar Spaces slice grouped by Computer and Remote machine with linked-worktree nesting.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarSpacesSlice {
    pub signed_in: bool,
    #[serde(default, with = "optional_id")]
    pub active_environment_id: Option<EnvironmentId>,
    #[serde(default, with = "optional_id")]
    pub active_core_id: Option<CoreId>,
    #[serde(default, with = "optional_id")]
    pub active_space_id: Option<SpaceId>,
    /// The only Computer that the sidebar lists. `None` lists every one.
    pub shown_environment_id: Option<EnvironmentId>,
    pub computers: Vec<ComputerGroupSlice>,
}

/// Active agent reply request metadata preserved on an Inbox entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxAgentRequestSlice {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub created_at: u64,
    pub turn: u64,
    pub blocked_at: u64,
}

/// One selectable option in an Inbox permission prompt.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxPermissionOptionSlice {
    pub key: String,
    pub text: String,
}

/// Permission prompt preserved on an Inbox entry.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxPermissionPromptSlice {
    pub question: String,
    pub command: Option<String>,
    pub options: Vec<InboxPermissionOptionSlice>,
    pub escape: Option<String>,
}

/// Explainer metadata attached to an Inbox operation approval.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainerOperationApprovalSlice {
    pub id: ExplainerId,
    pub version: u32,
    pub thumbnail: bool,
    pub workspace_name: Option<String>,
    pub member_count: Option<u32>,
}

/// Operation approval item preserved in the unified Inbox slice.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationApprovalSlice {
    pub id: ApprovalRequestId,
    pub origin: String,
    pub agent: String,
    #[serde(default, with = "optional_id")]
    pub environment_id: Option<EnvironmentId>,
    pub computer_name: String,
    pub computer_offline: bool,
    #[serde(default, with = "optional_id")]
    pub core_id: Option<CoreId>,
    #[serde(default, with = "optional_id")]
    pub terminal_id: Option<TerminalId>,
    pub action: String,
    pub target: String,
    pub created_at: u64,
    pub expires_at: u64,
    pub state: String,
    pub decided_by: Option<String>,
    pub explainer: Option<ExplainerOperationApprovalSlice>,
}

/// One collapsible group header in the unified Sidebar Inbox.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxGroupSlice {
    /// Canonical group name: `"Pinned"`, `"Needs you"`, `"Done"`, `"In progress"`, `"Idle"`,
    /// or `"Snoozed"`.
    pub label: String,
    /// Number of top-level rows in this group.
    pub count: u32,
    /// Whether this group is collapsed (`Snoozed` defaults to `true`).
    pub collapsed: bool,
}

/// Terminal an Inbox item belongs to.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalTarget {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
}

/// Local Task that waits for its owner.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalTaskTarget {
    pub environment_id: EnvironmentId,
    pub bot_id: BotId,
    pub task_id: TaskId,
}

/// What an Inbox item opens. Terminal marks take a [`TerminalTarget`], so they cannot reach a
/// Local Task.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum InboxTarget {
    Terminal(TerminalTarget),
    /// A Local Task that is answered in the conversation of its Bot.
    BotConversation(LocalTaskTarget),
    /// A Local Task that has a card of its own.
    LocalTask(LocalTaskTarget),
}

impl InboxTarget {
    #[must_use]
    pub const fn environment_id(&self) -> &EnvironmentId {
        match self {
            Self::Terminal(target) => &target.environment_id,
            Self::BotConversation(target) | Self::LocalTask(target) => &target.environment_id,
        }
    }

    #[must_use]
    pub const fn as_terminal(&self) -> Option<&TerminalTarget> {
        match self {
            Self::Terminal(target) => Some(target),
            Self::BotConversation(_) | Self::LocalTask(_) => None,
        }
    }
}

/// Avatar of the Bot that works the Local Task of a row.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotAvatarSlice {
    pub seed: u32,
    /// Accent tone, `1..=5`.
    pub tone: u32,
}

/// One projected row in the unified cross-Computer Inbox.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "UI projection slice mirrored 1:1 by the NSH TSX bridge: each flag is an independent display fact (SIGO-1176 follow-up)"
)]
pub struct InboxEntrySlice {
    pub target: InboxTarget,
    /// Set on the rows of Local Tasks only.
    pub bot_avatar: Option<BotAvatarSlice>,
    pub computer_name: String,
    /// `true` when this entry comes from a preserved snapshot of an offline Computer.
    pub computer_offline: bool,
    /// Space name of a terminal row, or Bot name of the row of a Local Task.
    pub space_name: String,
    /// Canonical group label: `"Pinned"`, `"Needs you"`, `"Done"`, `"In progress"`, `"Idle"`,
    /// or `"Snoozed"`.
    pub group: String,
    /// Canonical agent state from `InboxService`: `"Needs you"`, `"In progress"`, `"Done"`,
    /// `"Idle"`, or `"Error"`.
    pub state: String,
    pub title: String,
    pub agent: String,
    pub kind: String,
    pub message: Option<String>,
    pub progress: Option<u32>,
    pub cwd: String,
    pub parent_core_id: Option<CoreId>,
    pub parent_terminal_id: Option<TerminalId>,
    /// Nesting depth (`0` for top-level, `1` for direct helper, `2+` for nested helper).
    pub depth: u32,
    pub unread: bool,
    pub muted: bool,
    pub snoozed: bool,
    pub pinned: bool,
    pub since: u64,
    pub turn: u64,
    pub request: Option<InboxAgentRequestSlice>,
    pub permission: Option<InboxPermissionPromptSlice>,
    /// Set on the row of a Lent terminal only.
    pub loan: Option<InboxLoanSlice>,
}

/// The Bot that looks after a Lent terminal (ADR-0104).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxLoanSlice {
    pub bot_id: BotId,
    pub bot_name: String,
    pub avatar: BotAvatarSlice,
    /// The agent asked something and the Bot answers it.
    pub answering: bool,
}

/// Fallback terminal listed when no terminal on a Computer has reported agent status yet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxFallbackSlice {
    pub environment_id: EnvironmentId,
    pub computer_name: String,
    pub computer_offline: bool,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub title: String,
}

/// Active Desktop handoff item preserved in the Inbox slice.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxHandoffSlice {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub title: String,
    pub left_at: u64,
    pub expires_at: u64,
}

/// Unified multi-Computer Sidebar Inbox slice.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarInboxSlice {
    pub connected: bool,
    /// Why the agents of this computer cannot be followed, while the last known ones stay listed.
    pub problem: Option<FeatureProblem>,
    pub inbox_collapsed: bool,
    /// Everything that waits for the person: `Needs you` and `Error` entries that are not snoozed
    /// and whose Computer is online, and pending operation approvals.
    pub needs_you_count: u32,
    pub has_fallback: bool,
    pub fallback: Vec<InboxFallbackSlice>,
    pub groups: Vec<InboxGroupSlice>,
    pub entries: Vec<InboxEntrySlice>,
    pub approvals: Vec<OperationApprovalSlice>,
    pub handoff: Option<InboxHandoffSlice>,
}

/// One tab of the active Space in the tab strip.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "UI projection slice mirrored 1:1 by the NSH TSX bridge: each flag is an independent display fact (SIGO-1176 follow-up)"
)]
pub struct TabItemSlice {
    pub id: TabId,
    pub title: String,
    /// The name a person gave it, or `None` while it follows its program.
    pub explicit_name: Option<String>,
    pub active: bool,
    /// False while its terminals cannot be reached.
    pub available: bool,
    pub program_key: Option<String>,
    pub is_agent: bool,
    /// The most urgent state of the agents in it, STRICTLY from `InboxService`.
    pub agent_state: Option<String>,
    /// An agent in it finished and nobody has looked yet.
    pub unread: bool,
    /// The terminals of its panes: the one that leads the tab, then the others in layout order.
    pub terminal_ids: Vec<TerminalId>,
}

/// The tabs of the active Space, in layout order.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabBarSlice {
    #[serde(default, with = "optional_id")]
    pub environment_id: Option<EnvironmentId>,
    /// The core whose layout is in front. Terminal IDs repeat across cores.
    #[serde(default, with = "optional_id")]
    pub core_id: Option<CoreId>,
    #[serde(default, with = "optional_id")]
    pub space_id: Option<SpaceId>,
    pub space_name: String,
    pub tabs: Vec<TabItemSlice>,
}

/// Whether a pane without an agent has a program at work.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PaneRest {
    /// A program runs, or the pane has an agent or no terminal.
    #[default]
    Busy,
    /// A shell waits, with its prompt as the last line.
    AtPrompt,
    /// The program ended, and what it wrote last is the last line.
    Ended,
}

/// One pane as the Pane overview shows it (design decision 0266).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneCardSlice {
    pub pane_id: PaneId,
    pub tab_id: TabId,
    /// The core that runs the terminal, which is another one on a Remote machine.
    #[serde(default, with = "optional_id")]
    pub core_id: Option<CoreId>,
    #[serde(default, with = "optional_id")]
    pub terminal_id: Option<TerminalId>,
    /// The name a person gave it, or `None`.
    pub given_name: Option<String>,
    pub title: String,
    pub cwd: Option<String>,
    /// The branch of the checkout it stands in, when a Space of the Computer has that checkout.
    pub branch: Option<String>,
    pub file_path: Option<String>,
    pub program_key: Option<String>,
    pub is_agent: bool,
    pub rest: PaneRest,
    pub agent_state: Option<String>,
    /// When the agent came into this state, in milliseconds since the epoch.
    pub since: Option<u64>,
    /// What the agent said last, or its question while it needs the person.
    pub message: Option<String>,
    pub focused: bool,
}

/// Every pane of the active Space, in the order of its tabs.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneOverviewSlice {
    #[serde(default, with = "optional_id")]
    pub environment_id: Option<EnvironmentId>,
    #[serde(default, with = "optional_id")]
    pub space_id: Option<SpaceId>,
    pub space_name: String,
    /// `false` while the Computer of the Space is offline and this is its last known layout.
    pub online: bool,
    pub panes: Vec<PaneCardSlice>,
}

/// Per-pane chrome slice keyed by `pane_id`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "UI projection slice mirrored 1:1 by the NSH TSX bridge: each flag is an independent display fact (SIGO-1176 follow-up)"
)]
pub struct PaneChromeSlice {
    #[serde(default, with = "optional_id")]
    pub pane_id: Option<PaneId>,
    #[serde(default, with = "optional_id")]
    pub environment_id: Option<EnvironmentId>,
    #[serde(default, with = "optional_id")]
    pub core_id: Option<CoreId>,
    #[serde(default, with = "optional_id")]
    pub terminal_id: Option<TerminalId>,
    pub title: String,
    pub cwd: Option<String>,
    pub progress: Option<u32>,
    pub program_key: Option<String>,
    pub program_name: Option<String>,
    pub is_agent: bool,
    /// Canonical agent state strictly from `InboxService` (`Needs you`, `In progress`, `Done`,
    /// `Idle`, `Error`), or `None` when no Inbox entry exists. Never derived from daemon `live` /
    /// `finished` terminal state.
    pub agent_state: Option<String>,
    pub chat_available: bool,
    pub control_state: String,
    pub other_holder: String,
    pub viewer_presence: String,
    pub viewers: Vec<String>,
    pub attention_message: Option<String>,
    pub is_remote_machine: bool,
    pub machine_name: Option<String>,
    /// File path when this pane displays a file (`PaneContent::File`).
    pub file_path: Option<String>,
    pub cols: u16,
    pub rows: u16,
    pub visible: bool,
    pub focused: bool,
    pub zoomed: bool,
    pub solo: bool,
    pub exited: bool,
    pub exit_code: Option<i32>,
    pub fit_locked: bool,
}

/// Computer item indexed for the Command palette.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteComputerItem {
    pub environment_id: EnvironmentId,
    pub name: String,
    pub is_self: bool,
    pub status: String,
    pub online: bool,
    pub last_seen_at_ms: Option<i64>,
    pub latency_ms: Option<u64>,
}

/// Space item indexed for the Command palette.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteSpaceItem {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub computer_name: String,
    pub machine_name: Option<String>,
    pub space_id: SpaceId,
    pub display_name: String,
    pub branch: Option<String>,
    pub nested: bool,
    pub parent_space_id: Option<SpaceId>,
    pub folder: String,
}

/// Terminal item indexed for the Command palette.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteTerminalItem {
    pub environment_id: EnvironmentId,
    pub computer_name: String,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub pane_id: Option<PaneId>,
    pub space_id: Option<SpaceId>,
    pub space_name: Option<String>,
    pub title: String,
    pub program_key: Option<String>,
    pub program_name: Option<String>,
    pub is_agent: bool,
    pub agent_state: Option<String>,
    pub is_remote_machine: bool,
    pub machine_name: Option<String>,
}

/// Inbox item indexed for the Command palette.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteInboxItem {
    pub target: InboxTarget,
    pub computer_name: String,
    pub computer_offline: bool,
    pub group: String,
    pub state: String,
    pub title: String,
    pub agent: String,
    pub space_name: String,
}

/// One Bot row projected for the native Desktop sidebar Bots section (`SIGO-1106`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarBotItemSlice {
    pub bot_id: BotId,
    pub environment_id: EnvironmentId,
    pub name: String,
    pub avatar_seed: u32,
    pub avatar_tone: u32,
    pub unread: bool,
    pub needs_you_count: u32,
    /// What the Bot answers or has given out now (Design Decision 0269).
    pub in_progress_count: u32,
    pub paused: bool,
    pub offline_queue_count: u32,
    pub offline_computer_name: Option<String>,
    pub quota_exhausted: bool,
    pub last_message_preview: String,
    pub route: String,
}

/// One Workspace summary sourced from `sigo-service-client` (`SIGO-1106`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarWorkspaceItemSlice {
    pub workspace_id: WorkspaceId,
    pub name: String,
    pub shared: bool,
    pub route: String,
}

/// Sidebar Bots, Explainers entry, Workspaces summary, and Footer attention slice (`SIGO-1106`).
///
/// Bots and Workspaces are populated from native Rust clients on startup without depending on
/// `sigo.webview`. `explainer_entry_visible` stays `false` until the Web SPA reports ready and
/// available over `sigo.desktop_bridge.v1`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "UI projection slice mirrored 1:1 by the NSH TSX bridge: each flag is an independent display fact (SIGO-1176 follow-up)"
)]
pub struct SidebarBotsSlice {
    pub signed_in: bool,
    /// Why the Bots of this computer are unavailable, while the last known ones stay listed.
    pub problem: Option<FeatureProblem>,
    pub active_bots: Vec<SidebarBotItemSlice>,
    pub paused_bots: Vec<SidebarBotItemSlice>,
    pub hidden_bot_ids: Vec<BotId>,
    /// Web surface route that opens New Bot on this computer.
    pub new_bot_route: String,
    /// Somebody who mentioned the person waits in a Workspace. Ordinary updates never set it.
    pub mention_waiting: bool,
    /// `None` until the Service answered, which is not the same as an account without one.
    pub workspaces: Option<Vec<SidebarWorkspaceItemSlice>>,
    pub explainer_entry_visible: bool,
    pub explainer_count: u32,
    pub has_explainer_unread: bool,
    pub footer_attention_dot: bool,
}

/// Bot item indexed for the Command palette (`SIGO-1106`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteBotItem {
    pub bot_id: BotId,
    pub environment_id: EnvironmentId,
    pub name: String,
    pub status: String,
    pub unread: bool,
    pub route: String,
    pub avatar_seed: u32,
    pub avatar_tone: u32,
    /// Latest message of its one conversation; empty before the first.
    pub last_message_preview: String,
}

/// Workspace item indexed for the Command palette (`SIGO-1106`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteWorkspaceItem {
    pub workspace_id: WorkspaceId,
    pub name: String,
    pub shared: bool,
    pub route: String,
}

/// A label of a Task, as the page sends it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteWebResultLabel {
    pub name: String,
    pub color: String,
}

/// Web-owned entity (Task, Project, Document, Explainer) returned over `sigo.desktop_bridge.v1` for the
/// Command palette (`SIGO-1106`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteWebResultItem {
    /// `"task"` | `"project"` | `"document"` | `"explainer"`.
    pub kind: String,
    pub id: WorkspaceEntityId,
    pub title: String,
    pub subtitle: String,
    pub route: String,
    #[serde(default, with = "optional_id")]
    pub workspace_id: Option<WorkspaceId>,
    pub workspace_name: String,
    pub unread: bool,
    /// The labels that the page found a Task by, when its title is not enough.
    pub labels: Vec<PaletteWebResultLabel>,
}

/// Command palette search index slice across Computers, Spaces, Terminals, Inbox, Bots,
/// Workspaces, and bridge-sourced Web entities (Tasks, Projects, Documents, Explainers).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteIndexSlice {
    pub computers: Vec<PaletteComputerItem>,
    pub spaces: Vec<PaletteSpaceItem>,
    pub terminals: Vec<PaletteTerminalItem>,
    pub inbox: Vec<PaletteInboxItem>,
    pub bots: Vec<PaletteBotItem>,
    pub workspaces: Vec<PaletteWorkspaceItem>,
    pub web_results: Vec<PaletteWebResultItem>,
    /// The query that `web_results` answer.
    pub web_results_query: String,
}
