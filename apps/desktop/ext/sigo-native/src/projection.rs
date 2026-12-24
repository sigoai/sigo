//! Thin NSH signal binding layer for `sigo-shell-client` (ADR-0087, SIGO-1116).
//!
//! Contains ZERO domain logic (no Space/Tab naming, no worktree grouping, no Inbox sorting).
//! Adapts `sigo-shell-client`'s `PartialEq` slices into `JsObject` view models published via
//! equality-checked NSH `signal<T: PartialEq>` (`set`, never `global::<T>()` or `update`).

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::{EnvironmentClientError, InboxStreamEvent, InboxStreamPort};
use sigo_shell_client::{
    BotTaskTarget, BoxFuture, ComputerMetadataInput, FRAME_COALESCE_INTERVAL_MS, InboxTarget,
    PaneRuntimeInput, ShellInboxStreamPort, SliceReceiver, TerminalTarget, WorkbenchProjection,
};

use crate::account::AccountController;
use crate::computer_watch::{ComputerWatch, connected};
use crate::computers::ComputersManager;
use crate::explainer_ready::ExplainerReadyController;
use crate::layout::LayoutController;
use crate::runtime::ShellRuntime;
use crate::sidebar_chrome::SidebarChromeController;
use crate::state::ShellStore;
use crate::window::WindowWorkGate;
use crate::workbench::WorkbenchManager;

const STREAM_RETRY_BACKOFF: Duration = Duration::from_millis(500);

// ---- Thin JsObject mirrors of `sigo-shell-client` PartialEq slices (zero revision fields) ----

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WindowChromeSliceVm {
    pub window_title: String,
    pub active_environment_id: String,
    pub active_computer_name: String,
    pub active_space_id: String,
    pub active_space_name: String,
    pub active_tab_id: String,
    pub active_pane_id: String,
    pub connection_state: String,
    pub directory_freshness: String,
    pub viewer_presence: String,
    pub reduced_motion: bool,
    pub signed_in: bool,
    pub theme_preference: String,
    pub theme: String,
    pub density: String,
}

impl From<sigo_shell_client::WindowChromeSlice> for WindowChromeSliceVm {
    fn from(s: sigo_shell_client::WindowChromeSlice) -> Self {
        Self {
            window_title: s.window_title,
            active_environment_id: s.active_environment_id,
            active_computer_name: s.active_computer_name,
            active_space_id: s.active_space_id,
            active_space_name: s.active_space_name,
            active_tab_id: s.active_tab_id,
            active_pane_id: s.active_pane_id,
            connection_state: s.connection_state,
            directory_freshness: s.directory_freshness,
            viewer_presence: s.viewer_presence,
            reduced_motion: s.reduced_motion,
            signed_in: s.signed_in,
            theme_preference: s.theme_preference.as_str().to_owned(),
            theme: s.theme.as_str().to_owned(),
            density: s.density.as_str().to_owned(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct SidebarSpaceSliceVm {
    pub environment_id: String,
    pub core_id: String,
    pub space_id: String,
    pub display_name: String,
    pub nested: bool,
    pub parent_space_id: Option<String>,
    pub branch: Option<String>,
    pub is_default_branch: bool,
    pub behind: Option<u64>,
    pub linked: bool,
    pub highest_agent_state: Option<String>,
    pub tab_count: u32,
    pub active: bool,
    pub folder: String,
    pub checkout_path: Option<String>,
    pub is_remote_machine: bool,
    pub machine_name: Option<String>,
    pub online: bool,
    pub terminals: Vec<SidebarTerminalSliceVm>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarTerminalSliceVm {
    pub core_id: String,
    pub terminal_id: String,
    pub title: String,
    pub given_name: Option<String>,
    pub program_key: String,
    pub is_agent: bool,
    pub resting: bool,
}

impl From<sigo_shell_client::SidebarTerminalSlice> for SidebarTerminalSliceVm {
    fn from(s: sigo_shell_client::SidebarTerminalSlice) -> Self {
        Self {
            core_id: s.core_id,
            terminal_id: s.terminal_id,
            title: s.title,
            given_name: s.given_name,
            program_key: s.program_key,
            is_agent: s.is_agent,
            resting: s.resting,
        }
    }
}

impl From<sigo_shell_client::SidebarSpaceSlice> for SidebarSpaceSliceVm {
    fn from(s: sigo_shell_client::SidebarSpaceSlice) -> Self {
        Self {
            environment_id: s.environment_id,
            core_id: s.core_id,
            space_id: s.space_id,
            display_name: s.display_name,
            nested: s.nested,
            parent_space_id: s.parent_space_id,
            branch: s.branch,
            is_default_branch: s.is_default_branch,
            behind: s.behind,
            linked: s.linked,
            highest_agent_state: s.highest_agent_state,
            tab_count: s.tab_count,
            active: s.active,
            folder: s.folder,
            checkout_path: s.checkout_path,
            is_remote_machine: s.is_remote_machine,
            machine_name: s.machine_name,
            online: s.online,
            terminals: s.terminals.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct RemoteMachineGroupSliceVm {
    pub environment_id: String,
    pub id: String,
    pub name: String,
    pub state: String,
    pub why: Option<String>,
    pub host: Option<String>,
    pub online: bool,
    pub freshness: String,
    pub terminal_count: u32,
    pub space_count: u32,
    pub since_ms: Option<i64>,
}

impl From<sigo_shell_client::RemoteMachineGroupSlice> for RemoteMachineGroupSliceVm {
    fn from(s: sigo_shell_client::RemoteMachineGroupSlice) -> Self {
        Self {
            environment_id: s.environment_id,
            id: s.id,
            name: s.name,
            state: s.state,
            why: s.why,
            host: s.host,
            online: s.online,
            freshness: s.freshness,
            terminal_count: s.terminal_count,
            space_count: s.space_count,
            since_ms: s.since_ms,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct ComputerGroupSliceVm {
    pub environment_id: String,
    pub name: String,
    pub is_self: bool,
    pub status: String,
    pub online: bool,
    pub service_online: bool,
    pub last_seen_at_ms: Option<i64>,
    pub latency_ms: Option<u64>,
    pub status_message: String,
    pub can_create: bool,
    pub can_remove: bool,
    pub freshness: String,
    pub spaces: Vec<SidebarSpaceSliceVm>,
    pub remote_machines: Vec<RemoteMachineGroupSliceVm>,
}

impl From<sigo_shell_client::ComputerGroupSlice> for ComputerGroupSliceVm {
    fn from(s: sigo_shell_client::ComputerGroupSlice) -> Self {
        Self {
            environment_id: s.environment_id,
            name: s.name,
            is_self: s.is_self,
            status: s.status,
            online: s.online,
            service_online: s.service_online,
            last_seen_at_ms: s.last_seen_at_ms,
            latency_ms: s.latency_ms,
            status_message: s.status_message,
            can_create: s.can_create,
            can_remove: s.can_remove,
            freshness: s.freshness,
            spaces: s.spaces.into_iter().map(Into::into).collect(),
            remote_machines: s.remote_machines.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarSpacesSliceVm {
    pub signed_in: bool,
    pub active_environment_id: String,
    pub active_core_id: String,
    pub active_space_id: String,
    pub computers: Vec<ComputerGroupSliceVm>,
}

impl From<sigo_shell_client::SidebarSpacesSlice> for SidebarSpacesSliceVm {
    fn from(s: sigo_shell_client::SidebarSpacesSlice) -> Self {
        Self {
            signed_in: s.signed_in,
            active_environment_id: s.active_environment_id,
            active_core_id: s.active_core_id,
            active_space_id: s.active_space_id,
            computers: s.computers.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxAgentRequestSliceVm {
    pub environment_id: String,
    pub core_id: String,
    pub terminal_id: String,
    pub created_at: u64,
    pub turn: u64,
    pub blocked_at: u64,
}

impl From<sigo_shell_client::InboxAgentRequestSlice> for InboxAgentRequestSliceVm {
    fn from(s: sigo_shell_client::InboxAgentRequestSlice) -> Self {
        Self {
            environment_id: s.environment_id,
            core_id: s.core_id,
            terminal_id: s.terminal_id,
            created_at: s.created_at,
            turn: s.turn,
            blocked_at: s.blocked_at,
        }
    }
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

impl From<sigo_shell_client::InboxPermissionPromptSlice> for InboxPermissionPromptSliceVm {
    fn from(s: sigo_shell_client::InboxPermissionPromptSlice) -> Self {
        Self {
            question: s.question,
            command: s.command,
            options: s
                .options
                .into_iter()
                .map(|o| InboxPermissionOptionSliceVm {
                    key: o.key,
                    text: o.text,
                })
                .collect(),
            escape: s.escape,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ExplainerOperationApprovalSliceVm {
    pub id: String,
    pub version: u32,
    pub thumbnail: bool,
    pub workspace_name: Option<String>,
    pub member_count: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct OperationApprovalSliceVm {
    pub id: String,
    pub origin: String,
    pub agent: String,
    pub environment_id: String,
    pub computer_name: String,
    pub computer_offline: bool,
    pub core_id: String,
    pub terminal_id: String,
    pub action: String,
    pub target: String,
    pub created_at: u64,
    pub expires_at: u64,
    pub state: String,
    pub decided_by: Option<String>,
    pub explainer: Option<ExplainerOperationApprovalSliceVm>,
}

impl From<sigo_shell_client::OperationApprovalSlice> for OperationApprovalSliceVm {
    fn from(s: sigo_shell_client::OperationApprovalSlice) -> Self {
        Self {
            id: s.id,
            origin: s.origin,
            agent: s.agent,
            environment_id: s.environment_id,
            computer_name: s.computer_name,
            computer_offline: s.computer_offline,
            core_id: s.core_id,
            terminal_id: s.terminal_id,
            action: s.action,
            target: s.target,
            created_at: s.created_at,
            expires_at: s.expires_at,
            state: s.state,
            decided_by: s.decided_by,
            explainer: s.explainer.map(|e| ExplainerOperationApprovalSliceVm {
                id: e.id,
                version: e.version,
                thumbnail: e.thumbnail,
                workspace_name: e.workspace_name,
                member_count: e.member_count,
            }),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxGroupSliceVm {
    pub label: String,
    pub count: u32,
    pub collapsed: bool,
}

/// What an Inbox item opens, as TSX sees [`InboxTarget`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[prop(tag = "kind")]
pub enum InboxTargetVm {
    Terminal {
        environment_id: String,
        core_id: String,
        terminal_id: String,
    },
    BotTask {
        environment_id: String,
        bot_id: String,
        task_id: String,
    },
}

impl From<InboxTarget> for InboxTargetVm {
    fn from(target: InboxTarget) -> Self {
        match target {
            InboxTarget::Terminal(target) => Self::Terminal {
                environment_id: target.environment_id,
                core_id: target.core_id,
                terminal_id: target.terminal_id,
            },
            InboxTarget::BotTask(target) => Self::BotTask {
                environment_id: target.environment_id,
                bot_id: target.bot_id,
                task_id: target.task_id,
            },
        }
    }
}

impl From<InboxTargetVm> for InboxTarget {
    fn from(target: InboxTargetVm) -> Self {
        match target {
            InboxTargetVm::Terminal {
                environment_id,
                core_id,
                terminal_id,
            } => Self::Terminal(TerminalTarget {
                environment_id,
                core_id,
                terminal_id,
            }),
            InboxTargetVm::BotTask {
                environment_id,
                bot_id,
                task_id,
            } => Self::BotTask(BotTaskTarget {
                environment_id,
                bot_id,
                task_id,
            }),
        }
    }
}

/// Terminal named by a TSX call that accepts no Bot task.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct TerminalTargetVm {
    pub environment_id: String,
    pub core_id: String,
    pub terminal_id: String,
}

impl From<TerminalTargetVm> for TerminalTarget {
    fn from(target: TerminalTargetVm) -> Self {
        Self {
            environment_id: target.environment_id,
            core_id: target.core_id,
            terminal_id: target.terminal_id,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct BotAvatarSliceVm {
    pub seed: u32,
    pub tone: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct InboxEntrySliceVm {
    pub target: InboxTargetVm,
    pub bot_avatar: Option<BotAvatarSliceVm>,
    pub computer_name: String,
    pub computer_offline: bool,
    pub space_name: String,
    pub group: String,
    pub state: String,
    pub title: String,
    pub agent: String,
    pub kind: String,
    pub message: Option<String>,
    pub progress: Option<u32>,
    pub cwd: String,
    pub parent_core_id: Option<String>,
    pub parent_terminal_id: Option<String>,
    pub depth: u32,
    pub unread: bool,
    pub muted: bool,
    pub snoozed: bool,
    pub pinned: bool,
    pub since: u64,
    pub turn: u64,
    pub request: Option<InboxAgentRequestSliceVm>,
    pub permission: Option<InboxPermissionPromptSliceVm>,
}

impl From<sigo_shell_client::InboxEntrySlice> for InboxEntrySliceVm {
    fn from(s: sigo_shell_client::InboxEntrySlice) -> Self {
        Self {
            target: s.target.into(),
            bot_avatar: s.bot_avatar.map(|avatar| BotAvatarSliceVm {
                seed: avatar.seed,
                tone: avatar.tone,
            }),
            computer_name: s.computer_name,
            computer_offline: s.computer_offline,
            space_name: s.space_name,
            group: s.group,
            state: s.state,
            title: s.title,
            agent: s.agent,
            kind: s.kind,
            message: s.message,
            progress: s.progress,
            cwd: s.cwd,
            parent_core_id: s.parent_core_id,
            parent_terminal_id: s.parent_terminal_id,
            depth: s.depth,
            unread: s.unread,
            muted: s.muted,
            snoozed: s.snoozed,
            pinned: s.pinned,
            since: s.since,
            turn: s.turn,
            request: s.request.map(Into::into),
            permission: s.permission.map(Into::into),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxFallbackSliceVm {
    pub environment_id: String,
    pub computer_name: String,
    pub computer_offline: bool,
    pub core_id: String,
    pub terminal_id: String,
    pub title: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct InboxHandoffSliceVm {
    pub environment_id: String,
    pub core_id: String,
    pub terminal_id: String,
    pub title: String,
    pub left_at: u64,
    pub expires_at: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarInboxSliceVm {
    pub connected: bool,
    pub inbox_collapsed: bool,
    pub needs_you_count: u32,
    pub has_fallback: bool,
    pub fallback: Vec<InboxFallbackSliceVm>,
    pub groups: Vec<InboxGroupSliceVm>,
    pub entries: Vec<InboxEntrySliceVm>,
    pub approvals: Vec<OperationApprovalSliceVm>,
    pub handoff: Option<InboxHandoffSliceVm>,
}

impl From<sigo_shell_client::SidebarInboxSlice> for SidebarInboxSliceVm {
    fn from(s: sigo_shell_client::SidebarInboxSlice) -> Self {
        Self {
            connected: s.connected,
            inbox_collapsed: s.inbox_collapsed,
            needs_you_count: s.needs_you_count,
            has_fallback: s.has_fallback,
            fallback: s
                .fallback
                .into_iter()
                .map(|f| InboxFallbackSliceVm {
                    environment_id: f.environment_id,
                    computer_name: f.computer_name,
                    computer_offline: f.computer_offline,
                    core_id: f.core_id,
                    terminal_id: f.terminal_id,
                    title: f.title,
                })
                .collect(),
            groups: s
                .groups
                .into_iter()
                .map(|g| InboxGroupSliceVm {
                    label: g.label,
                    count: g.count,
                    collapsed: g.collapsed,
                })
                .collect(),
            entries: s.entries.into_iter().map(Into::into).collect(),
            approvals: s.approvals.into_iter().map(Into::into).collect(),
            handoff: s.handoff.map(|h| InboxHandoffSliceVm {
                environment_id: h.environment_id,
                core_id: h.core_id,
                terminal_id: h.terminal_id,
                title: h.title,
                left_at: h.left_at,
                expires_at: h.expires_at,
            }),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct TabItemSliceVm {
    pub id: String,
    pub title: String,
    pub explicit_name: Option<String>,
    pub active: bool,
    pub available: bool,
    pub program_key: Option<String>,
    pub is_agent: bool,
    pub agent_state: Option<String>,
    pub unread: bool,
    pub terminal_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TabBarSliceVm {
    pub environment_id: String,
    pub core_id: String,
    pub space_id: String,
    pub space_name: String,
    pub tabs: Vec<TabItemSliceVm>,
}

impl From<sigo_shell_client::TabBarSlice> for TabBarSliceVm {
    fn from(s: sigo_shell_client::TabBarSlice) -> Self {
        Self {
            environment_id: s.environment_id,
            core_id: s.core_id,
            space_id: s.space_id,
            space_name: s.space_name,
            tabs: s
                .tabs
                .into_iter()
                .map(|t| TabItemSliceVm {
                    id: t.id,
                    title: t.title,
                    explicit_name: t.explicit_name,
                    active: t.active,
                    available: t.available,
                    program_key: t.program_key,
                    is_agent: t.is_agent,
                    agent_state: t.agent_state,
                    unread: t.unread,
                    terminal_ids: t.terminal_ids,
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct PaneChromeSliceVm {
    pub pane_id: String,
    pub environment_id: String,
    pub core_id: String,
    pub terminal_id: String,
    pub title: String,
    pub cwd: Option<String>,
    pub progress: Option<u32>,
    pub program_key: Option<String>,
    pub program_name: Option<String>,
    pub is_agent: bool,
    pub agent_state: Option<String>,
    pub chat_available: bool,
    pub control_state: String,
    pub other_holder: String,
    pub viewer_presence: String,
    pub viewers: Vec<String>,
    pub attention_message: Option<String>,
    pub is_remote_machine: bool,
    pub machine_name: Option<String>,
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

impl From<sigo_shell_client::PaneChromeSlice> for PaneChromeSliceVm {
    fn from(s: sigo_shell_client::PaneChromeSlice) -> Self {
        Self {
            pane_id: s.pane_id,
            environment_id: s.environment_id,
            core_id: s.core_id,
            terminal_id: s.terminal_id,
            title: s.title,
            cwd: s.cwd,
            progress: s.progress,
            program_key: s.program_key,
            program_name: s.program_name,
            is_agent: s.is_agent,
            agent_state: s.agent_state,
            chat_available: s.chat_available,
            control_state: s.control_state,
            other_holder: s.other_holder,
            viewer_presence: s.viewer_presence,
            viewers: s.viewers,
            attention_message: s.attention_message,
            is_remote_machine: s.is_remote_machine,
            machine_name: s.machine_name,
            file_path: s.file_path,
            cols: s.cols,
            rows: s.rows,
            visible: s.visible,
            focused: s.focused,
            zoomed: s.zoomed,
            solo: s.solo,
            exited: s.exited,
            exit_code: s.exit_code,
            fit_locked: s.fit_locked,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteComputerItemVm {
    pub environment_id: String,
    pub name: String,
    pub is_self: bool,
    pub status: String,
    pub online: bool,
    pub last_seen_at_ms: Option<i64>,
    pub latency_ms: Option<u64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteSpaceItemVm {
    pub environment_id: String,
    pub core_id: String,
    pub machine_name: Option<String>,
    pub computer_name: String,
    pub space_id: String,
    pub display_name: String,
    pub branch: Option<String>,
    pub nested: bool,
    pub parent_space_id: Option<String>,
    pub folder: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteTerminalItemVm {
    pub environment_id: String,
    pub computer_name: String,
    pub core_id: String,
    pub terminal_id: String,
    pub pane_id: Option<String>,
    pub space_id: Option<String>,
    pub space_name: Option<String>,
    pub title: String,
    pub program_key: Option<String>,
    pub program_name: Option<String>,
    pub is_agent: bool,
    pub agent_state: Option<String>,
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
    pub state: String,
    pub title: String,
    pub agent: String,
    pub space_name: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarBotItemSliceVm {
    pub bot_id: String,
    pub environment_id: String,
    pub name: String,
    pub avatar_seed: u32,
    pub avatar_tone: u32,
    pub unread: bool,
    pub needs_you_count: u32,
    pub paused: bool,
    pub offline_queue_count: u32,
    pub offline_computer_name: Option<String>,
    pub quota_exhausted: bool,
    pub last_message_preview: String,
    pub last_activity_label: String,
    pub route: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarWorkspaceItemSliceVm {
    pub workspace_id: String,
    pub name: String,
    pub shared: bool,
    pub route: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct SidebarBotsSliceVm {
    pub signed_in: bool,
    pub active_bots: Vec<SidebarBotItemSliceVm>,
    pub paused_bots: Vec<SidebarBotItemSliceVm>,
    pub hidden_bot_ids: Vec<String>,
    pub new_bot_route: String,
    pub has_workspaces_entry: bool,
    pub workspaces: Vec<SidebarWorkspaceItemSliceVm>,
    pub explainer_entry_visible: bool,
    pub explainer_count: u32,
    pub has_explainer_unread: bool,
    pub footer_attention_dot: bool,
}

impl From<sigo_shell_client::SidebarBotsSlice> for SidebarBotsSliceVm {
    fn from(s: sigo_shell_client::SidebarBotsSlice) -> Self {
        let map_bot = |b: sigo_shell_client::SidebarBotItemSlice| SidebarBotItemSliceVm {
            bot_id: b.bot_id,
            environment_id: b.environment_id,
            name: b.name,
            avatar_seed: b.avatar_seed,
            avatar_tone: b.avatar_tone,
            unread: b.unread,
            needs_you_count: b.needs_you_count,
            paused: b.paused,
            offline_queue_count: b.offline_queue_count,
            offline_computer_name: b.offline_computer_name,
            quota_exhausted: b.quota_exhausted,
            last_message_preview: b.last_message_preview,
            last_activity_label: b.last_activity_label,
            route: b.route,
        };
        Self {
            signed_in: s.signed_in,
            active_bots: s.active_bots.into_iter().map(map_bot).collect(),
            paused_bots: s.paused_bots.into_iter().map(map_bot).collect(),
            hidden_bot_ids: s.hidden_bot_ids,
            new_bot_route: s.new_bot_route,
            has_workspaces_entry: s.has_workspaces_entry,
            workspaces: s
                .workspaces
                .into_iter()
                .map(|w| SidebarWorkspaceItemSliceVm {
                    workspace_id: w.workspace_id,
                    name: w.name,
                    shared: w.shared,
                    route: w.route,
                })
                .collect(),
            explainer_entry_visible: s.explainer_entry_visible,
            explainer_count: s.explainer_count,
            has_explainer_unread: s.has_explainer_unread,
            footer_attention_dot: s.footer_attention_dot,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteBotItemVm {
    pub bot_id: String,
    pub environment_id: String,
    pub name: String,
    pub status: String,
    pub unread: bool,
    pub route: String,
    pub last_message_preview: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteWorkspaceItemVm {
    pub workspace_id: String,
    pub name: String,
    pub shared: bool,
    pub route: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteWebResultItemVm {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub route: String,
    pub workspace_id: String,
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

impl From<sigo_shell_client::PaletteIndexSlice> for PaletteIndexSliceVm {
    fn from(s: sigo_shell_client::PaletteIndexSlice) -> Self {
        Self {
            computers: s
                .computers
                .into_iter()
                .map(|c| PaletteComputerItemVm {
                    environment_id: c.environment_id,
                    name: c.name,
                    is_self: c.is_self,
                    status: c.status,
                    online: c.online,
                    last_seen_at_ms: c.last_seen_at_ms,
                    latency_ms: c.latency_ms,
                })
                .collect(),
            spaces: s
                .spaces
                .into_iter()
                .map(|sp| PaletteSpaceItemVm {
                    environment_id: sp.environment_id,
                    core_id: sp.core_id,
                    machine_name: sp.machine_name,
                    computer_name: sp.computer_name,
                    space_id: sp.space_id,
                    display_name: sp.display_name,
                    branch: sp.branch,
                    nested: sp.nested,
                    parent_space_id: sp.parent_space_id,
                    folder: sp.folder,
                })
                .collect(),
            terminals: s
                .terminals
                .into_iter()
                .map(|t| PaletteTerminalItemVm {
                    environment_id: t.environment_id,
                    computer_name: t.computer_name,
                    core_id: t.core_id,
                    terminal_id: t.terminal_id,
                    pane_id: t.pane_id,
                    space_id: t.space_id,
                    space_name: t.space_name,
                    title: t.title,
                    program_key: t.program_key,
                    program_name: t.program_name,
                    is_agent: t.is_agent,
                    agent_state: t.agent_state,
                    is_remote_machine: t.is_remote_machine,
                    machine_name: t.machine_name,
                })
                .collect(),
            inbox: s
                .inbox
                .into_iter()
                .map(|i| PaletteInboxItemVm {
                    target: i.target.into(),
                    computer_name: i.computer_name,
                    computer_offline: i.computer_offline,
                    group: i.group,
                    state: i.state,
                    title: i.title,
                    agent: i.agent,
                    space_name: i.space_name,
                })
                .collect(),
            bots: s
                .bots
                .into_iter()
                .map(|b| PaletteBotItemVm {
                    bot_id: b.bot_id,
                    environment_id: b.environment_id,
                    name: b.name,
                    status: b.status,
                    unread: b.unread,
                    route: b.route,
                    last_message_preview: b.last_message_preview,
                })
                .collect(),
            workspaces: s
                .workspaces
                .into_iter()
                .map(|w| PaletteWorkspaceItemVm {
                    workspace_id: w.workspace_id,
                    name: w.name,
                    shared: w.shared,
                    route: w.route,
                })
                .collect(),
            web_results: s
                .web_results
                .into_iter()
                .map(|r| PaletteWebResultItemVm {
                    kind: r.kind,
                    id: r.id,
                    title: r.title,
                    subtitle: r.subtitle,
                    route: r.route,
                    workspace_id: r.workspace_id,
                    workspace_name: r.workspace_name,
                    unread: r.unread,
                })
                .collect(),
        }
    }
}

// ---- Stream port adapters from `sigo-environment-client` to `sigo-shell-client` ----

struct InboxStreamAdapter(Box<dyn InboxStreamPort>);

impl ShellInboxStreamPort for InboxStreamAdapter {
    fn next_event(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<InboxStreamEvent>, EnvironmentClientError>> {
        self.0.next_event()
    }

    fn close(&mut self) {
        self.0.close();
    }
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// Thin composition-root controller bridging existing `sigo-native` runtime handles into
/// `sigo_shell_client::WorkbenchProjection` and exposing `PartialEq` slice receivers.
#[derive(Clone)]
pub struct ShellProjectionController {
    projection: WorkbenchProjection,
    store: ShellStore,
    account: AccountController,
    workbench: WorkbenchManager,
    layout: LayoutController,
    computers: ComputersManager,
}

impl ShellProjectionController {
    #[must_use]
    pub fn new(
        store: ShellStore,
        account: AccountController,
        workbench: WorkbenchManager,
        layout: LayoutController,
        computers: ComputersManager,
    ) -> Self {
        Self {
            projection: WorkbenchProjection::new(),
            store,
            account,
            workbench,
            layout,
            computers,
        }
    }

    /// Drops an ended program from the list before its computer reports that it is gone.
    pub(crate) fn remove_inbox_entry(&self, target: &TerminalTarget) {
        self.projection.apply_inbox_event(
            &target.environment_id,
            InboxStreamEvent::Removed {
                cursor: None,
                environment_id: target.environment_id.clone(),
                core_id: target.core_id.clone(),
                terminal_id: target.terminal_id.clone(),
            },
        );
    }

    /// Starts background watchers feeding `sigo-shell-client::WorkbenchProjection`.
    pub fn start(&self, runtime: &ShellRuntime, explainers: ExplainerReadyController) {
        self.spawn_shell_and_account_watcher(runtime);
        self.spawn_computers_watcher(runtime);
        self.spawn_layout_scene_watcher(runtime);
        self.spawn_local_streams_watcher(runtime);
        ComputerWatch {
            projection: self.projection.clone(),
            workbench: self.workbench.clone(),
            layout: self.layout.clone(),
            computers: self.computers.clone(),
            explainers,
        }
        .start(runtime);
        self.spawn_coalesce_ticker(runtime);
    }

    #[must_use]
    pub fn window_chrome(&self) -> WindowChromeSliceVm {
        self.projection.window_chrome().into()
    }

    #[must_use]
    pub fn subscribe_window_chrome(&self) -> SliceReceiver<sigo_shell_client::WindowChromeSlice> {
        self.projection.subscribe_window_chrome()
    }

    #[must_use]
    pub fn sidebar_spaces(&self) -> SidebarSpacesSliceVm {
        self.projection.sidebar_spaces().into()
    }

    #[must_use]
    pub fn subscribe_sidebar_spaces(&self) -> SliceReceiver<sigo_shell_client::SidebarSpacesSlice> {
        self.projection.subscribe_sidebar_spaces()
    }

    #[must_use]
    pub fn sidebar_bots(&self) -> SidebarBotsSliceVm {
        self.projection.sidebar_bots().into()
    }

    #[must_use]
    pub fn subscribe_sidebar_bots(&self) -> SliceReceiver<sigo_shell_client::SidebarBotsSlice> {
        self.projection.subscribe_sidebar_bots()
    }

    /// Leaves out of the sidebar the Bots that the person hid, now and after each change.
    pub fn follow_sidebar_chrome(&self, runtime: &ShellRuntime, chrome: &SidebarChromeController) {
        let projection = self.projection.clone();
        let shutdown = runtime.shutdown_token();
        let mut changes = chrome.subscribe();
        projection.set_hidden_bot_ids(changes.borrow_and_update().hidden_bot_ids.clone());
        runtime.spawn_tracked(async move {
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    changed = changes.changed() => {
                        if changed.is_err() {
                            break;
                        }
                        let hidden = changes.borrow_and_update().hidden_bot_ids.clone();
                        projection.set_hidden_bot_ids(hidden);
                    }
                }
            }
        });
    }

    pub fn set_appearance(&self, theme_preference: &str, resolved_theme: &str, density: &str) {
        self.projection
            .set_appearance(theme_preference, resolved_theme, density);
    }

    pub fn set_explainer_summary(&self, available: bool, count: u32, has_unread: bool) {
        self.projection
            .set_explainer_summary(available, count, has_unread);
    }

    pub fn set_web_palette_results(&self, items: Vec<sigo_shell_client::PaletteWebResultItem>) {
        self.projection.set_web_palette_results(items);
    }

    pub fn reset_web_bridge_summaries(&self) {
        self.projection.reset_web_bridge_summaries();
    }

    /// Projection state for native controllers that act on it.
    #[must_use]
    pub(crate) const fn workbench(&self) -> &WorkbenchProjection {
        &self.projection
    }

    #[must_use]
    pub fn sidebar_inbox(&self) -> SidebarInboxSliceVm {
        self.projection.sidebar_inbox().into()
    }

    #[must_use]
    pub fn subscribe_sidebar_inbox(&self) -> SliceReceiver<sigo_shell_client::SidebarInboxSlice> {
        self.projection.subscribe_sidebar_inbox()
    }

    #[must_use]
    pub fn tab_bar(&self) -> TabBarSliceVm {
        self.projection.tab_bar().into()
    }

    #[must_use]
    pub fn subscribe_tab_bar(&self) -> SliceReceiver<sigo_shell_client::TabBarSlice> {
        self.projection.subscribe_tab_bar()
    }

    #[must_use]
    pub fn pane_chrome(&self, pane_id: &str) -> PaneChromeSliceVm {
        self.projection.pane_chrome(pane_id).into()
    }

    #[must_use]
    pub fn subscribe_pane_chrome(
        &self,
        pane_id: &str,
    ) -> SliceReceiver<sigo_shell_client::PaneChromeSlice> {
        self.projection.subscribe_pane_chrome(pane_id)
    }

    #[must_use]
    pub fn palette_index(&self) -> PaletteIndexSliceVm {
        self.projection.palette_index().into()
    }

    pub fn query_palette_json(
        &self,
        request_json: &str,
    ) -> Result<String, crate::state::ShellError> {
        let request: sigo_shell_client::PaletteQueryRequest = serde_json::from_str(request_json)
            .map_err(|err| {
                crate::state::ShellError::InvalidIntent(format!("invalid palette query: {err}"))
            })?;
        let result = self.projection.query_palette(&request);
        serde_json::to_string(&result).map_err(|err| {
            crate::state::ShellError::InvalidIntent(format!("palette serialize failed: {err}"))
        })
    }

    #[must_use]
    pub fn subscribe_palette_index(&self) -> SliceReceiver<sigo_shell_client::PaletteIndexSlice> {
        self.projection.subscribe_palette_index()
    }

    fn spawn_shell_and_account_watcher(&self, runtime: &ShellRuntime) {
        let projection = self.projection.clone();
        let account = self.account.clone();
        let demand = self.workbench.window_demand();
        let shutdown = runtime.shutdown_token();
        let mut shell_rx = self.store.subscribe_snapshots();
        let mut account_rx = self.account.subscribe();
        let mut window_gate = WindowWorkGate::new(&demand, &shutdown, "projection.shell");

        runtime.spawn_tracked(async move {
            'outer: loop {
                if !window_gate.enter().await {
                    break 'outer;
                }
                let mut last_signed_in = false;
                loop {
                    let shell = shell_rx.borrow_and_update().clone();
                    let acct = account_rx.borrow_and_update().clone();
                    let signed_in = acct.phase == "signedIn";
                    projection.set_shell_flags(
                        shell.connection_state,
                        signed_in,
                        shell.reduced_motion,
                    );
                    if signed_in && !last_signed_in {
                        // Fetch Workspaces from `sigo-service-client` on startup/sign-in without
                        // waiting for `sigo.webview`.
                        let origin = account.service_origin();
                        if let Ok(bearer) = account.session_bearer().await
                            && let Ok(client) = sigo_service_client::ServiceClient::new(origin)
                            && let Ok(workspaces) =
                                client.list_workspaces(bearer.expose_secret()).await
                        {
                            let mapped = workspaces
                                .into_iter()
                                .map(|w| sigo_shell_client::SidebarWorkspaceItemSlice {
                                    route: format!("/?workspaces={}", w.id),
                                    workspace_id: w.id,
                                    name: w.name,
                                    shared: w.member_count > 1,
                                })
                                .collect();
                            projection.set_workspaces(mapped);
                        }
                    } else if !signed_in && last_signed_in {
                        projection.set_workspaces(Vec::new());
                        projection.reset_web_bridge_summaries();
                    }
                    last_signed_in = signed_in;
                    let now_ms = now_unix_ms();
                    for pane in shell.panes {
                        projection.push_pane_title(&pane.pane_id, pane.title, now_ms);
                        projection.set_pane_runtime(
                            pane.pane_id,
                            PaneRuntimeInput {
                                cols: pane.cols,
                                rows: pane.rows,
                                control_state: pane.control_state,
                                other_holder: pane.other_holder,
                                viewers: pane.viewers,
                                viewer_presence: pane.viewer_presence_label,
                                fit_locked: false,
                                is_remote_machine: pane.is_remote_machine,
                                machine_name: None,
                                exited: false,
                                exit_code: None,
                            },
                        );
                    }

                    tokio::select! {
                        () = shutdown.cancelled() => break 'outer,
                        closed = window_gate.closed() => {
                            if !closed {
                                break 'outer;
                            }
                            break;
                        }
                        res = shell_rx.changed() => {
                            if res.is_err() {
                                break 'outer;
                            }
                        }
                        res = account_rx.changed() => {
                            if res.is_err() {
                                break 'outer;
                            }
                        }
                    }
                }
            }
        });
    }

    fn spawn_computers_watcher(&self, runtime: &ShellRuntime) {
        let projection = self.projection.clone();
        let demand = self.workbench.window_demand();
        let shutdown = runtime.shutdown_token();
        let mut rx = self.computers.subscribe();
        let mut window_gate = WindowWorkGate::new(&demand, &shutdown, "projection.computers");

        runtime.spawn_tracked(async move {
            'outer: loop {
                if !window_gate.enter().await {
                    break 'outer;
                }
                loop {
                    let snap = rx.borrow_and_update().clone();
                    let mut footer_attention = false;
                    for comp in snap.computers {
                        if comp.status == "pending_approval" || comp.status == "refused" {
                            footer_attention = true;
                        }
                        let online = comp.status == "online";
                        projection.upsert_computer(ComputerMetadataInput {
                            environment_id: comp.environment_id,
                            name: comp.name,
                            is_self: comp.is_self,
                            status: comp.status,
                            online,
                            service_online: comp.service_online,
                            last_seen_at_ms: comp.last_seen_at_ms,
                            latency_ms: comp.latency_ms,
                            status_message: comp.status_message,
                            can_create: comp.can_create,
                            can_remove: comp.can_remove,
                        });
                    }
                    projection.set_footer_attention_dot(footer_attention);

                    tokio::select! {
                        () = shutdown.cancelled() => break 'outer,
                        closed = window_gate.closed() => {
                            if !closed {
                                break 'outer;
                            }
                            break;
                        }
                        res = rx.changed() => {
                            if res.is_err() {
                                break 'outer;
                            }
                        }
                    }
                }
            }
        });
    }

    fn spawn_layout_scene_watcher(&self, runtime: &ShellRuntime) {
        let projection = self.projection.clone();
        let workbench = self.workbench.clone();
        let demand = workbench.window_demand();
        let shutdown = runtime.shutdown_token();
        let mut rx = self.layout.subscribe_scene();
        let mut window_gate = WindowWorkGate::new(&demand, &shutdown, "projection.layout");

        runtime.spawn_tracked(async move {
            'outer: loop {
                if !window_gate.enter().await {
                    break 'outer;
                }
                loop {
                    let scene = rx.borrow_and_update().clone();
                    if let Some(scene) = scene
                        && let Some(front) = workbench
                            .connected_core()
                            .filter(|front| front.core_id == scene.core_id)
                    {
                        projection.set_active_scene(&front.environment_id, scene);
                    }

                    tokio::select! {
                        () = shutdown.cancelled() => break 'outer,
                        closed = window_gate.closed() => {
                            if !closed {
                                break 'outer;
                            }
                            break;
                        }
                        res = rx.changed() => {
                            if res.is_err() {
                                break 'outer;
                            }
                        }
                    }
                }
            }
        });
    }

    /// Inbox and Bots of this Computer, whichever target is in front.
    fn spawn_local_streams_watcher(&self, runtime: &ShellRuntime) {
        let projection = self.projection.clone();
        let demand = self.workbench.window_demand();
        let shutdown = runtime.shutdown_token();
        let mut local_rx = self.workbench.subscribe_environment();
        let mut window_gate = WindowWorkGate::new(&demand, &shutdown, "projection.core-streams");

        runtime.spawn_tracked(async move {
            'outer: loop {
                if !window_gate.enter().await {
                    break 'outer;
                }
                let local = local_rx.borrow_and_update().clone();
                if let Some(env) = local {
                    let inbox_proj = projection.clone();
                    let inbox_env = env.clone();
                    let bots_proj = projection.clone();
                    let bots_env = env.clone();
                    let stream_cancel = shutdown.child_token();

                    let inbox_cancel = stream_cancel.clone();
                    let inbox_fut = async move |inbox_env_id: String| {
                        if let Ok(port) = inbox_env.stream_inbox(None).await {
                            let mut adapter = InboxStreamAdapter(port);
                            let _ = inbox_proj
                                .ingest_inbox_stream(&inbox_env_id, &mut adapter, inbox_cancel)
                                .await;
                        }
                    };

                    let bots_cancel = stream_cancel.clone();
                    let bots_fut = async move |bots_env_id: String| {
                        // Initial read-only Bots & Bot Inbox fetch runs immediately on startup
                        // without depending on `sigo.webview`.
                        if let Ok(list) = bots_env.list_bots().await {
                            bots_proj.set_computer_bots(&bots_env_id, list.bots);
                        }
                        if let Ok(inbox) = bots_env.get_bot_inbox().await {
                            bots_proj.set_computer_bot_inbox(&bots_env_id, inbox.entries);
                        }
                        if let Ok(mut stream) = bots_env.stream_bots(None).await {
                            loop {
                                tokio::select! {
                                    () = bots_cancel.cancelled() => {
                                        stream.cancel();
                                        break;
                                    }
                                    ev = stream.recv() => {
                                        match ev {
                                            Ok(Some(event)) => {
                                                if event.kind != "heartbeat" {
                                                    if let Ok(list) = bots_env.list_bots().await {
                                                        bots_proj.set_computer_bots(&bots_env_id, list.bots);
                                                    }
                                                    if let Ok(inbox) = bots_env.get_bot_inbox().await {
                                                        bots_proj.set_computer_bot_inbox(&bots_env_id, inbox.entries);
                                                    }
                                                }
                                            }
                                            Ok(None) | Err(_) => break,
                                        }
                                    }
                                }
                            }
                        }
                    };

                    tokio::select! {
                        () = shutdown.cancelled() => {
                            stream_cancel.cancel();
                            break 'outer;
                        }
                        closed = window_gate.closed() => {
                            stream_cancel.cancel();
                            if !closed {
                                break 'outer;
                            }
                            continue 'outer;
                        }
                        res = local_rx.changed() => {
                            stream_cancel.cancel();
                            if res.is_err() {
                                break 'outer;
                            }
                            continue 'outer;
                        }
                        () = async {
                            // Only a connected local client knows its Environment ID, so streams
                            // that open again after a loss wait for it.
                            let env_id = connected(&env).await;
                            tokio::join!(inbox_fut(env_id.clone()), bots_fut(env_id));
                        } => {}
                    }

                    tokio::select! {
                        () = shutdown.cancelled() => break 'outer,
                        closed = window_gate.closed() => {
                            if !closed {
                                break 'outer;
                            }
                        }
                        res = local_rx.changed() => {
                            if res.is_err() {
                                break 'outer;
                            }
                        }
                        () = tokio::time::sleep(STREAM_RETRY_BACKOFF) => {}
                    }
                } else {
                    tokio::select! {
                        () = shutdown.cancelled() => break 'outer,
                        closed = window_gate.closed() => {
                            if !closed {
                                break 'outer;
                            }
                        }
                        res = local_rx.changed() => {
                            if res.is_err() {
                                break 'outer;
                            }
                        }
                    }
                }
            }
        });
    }

    fn spawn_coalesce_ticker(&self, runtime: &ShellRuntime) {
        let projection = self.projection.clone();
        let demand = self.workbench.window_demand();
        let shutdown = runtime.shutdown_token();
        let mut window_gate = WindowWorkGate::new(&demand, &shutdown, "projection.coalesce");

        runtime.spawn_tracked(async move {
            'outer: loop {
                if !window_gate.enter().await {
                    break 'outer;
                }
                let mut interval =
                    tokio::time::interval(Duration::from_millis(FRAME_COALESCE_INTERVAL_MS));
                interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                loop {
                    tokio::select! {
                        () = shutdown.cancelled() => break 'outer,
                        closed = window_gate.closed() => {
                            if !closed {
                                break 'outer;
                            }
                            break;
                        }
                        _ = interval.tick() => {
                            let _ = projection.flush_coalesced(now_unix_ms());
                        }
                    }
                }
            }
        });
    }
}
