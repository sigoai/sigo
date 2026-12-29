//! Thin NSH signal binding layer for `sigo-shell-client` (ADR-0087, SIGO-1116).
//!
//! Contains ZERO domain logic (no Space/Tab naming, no worktree grouping, no Inbox sorting).
//! Adapts `sigo-shell-client`'s `PartialEq` slices into view models published via
//! equality-checked NSH `signal<T: PartialEq>` (`set`, never `global::<T>()` or `update`).

use crate::bindings::labels::{AgentLabel, DisplayDensity, PreferredScheme, ResolvedScheme};
pub use crate::bindings::projection::snapshot::*;
use nsh_core::prelude::PropEnum;

use crate::state::{PaneSummarySnapshot, ShellConnectionSnapshot, ShellWindowSnapshot};
use sigo_environment_client::PowerEventStream;
use sigo_service_client::{AccountIdentity, ServiceOrigin};
use sigo_shell_client::projection_driver::{
    AccountSessions, PaneInput, ProjectionDriver, ProjectionSources, ShellInput, ShellSource,
};
use sigo_shell_client::{
    FeatureProblem, InboxTarget, LocalTaskTarget, PaneRuntimeInput, TerminalTarget,
    WorkbenchProjection,
};
use sigo_types::{BoxFuture, secret::SecretString};
use std::sync::Arc;
use tokio::sync::watch;

use crate::account::AccountController;
use crate::computer_watch::ComputerWatch;
use crate::computers::{AccountUpdates, ComputersManager, account_view};
use crate::explainer_ready::ExplainerReadyController;
use crate::layout::{LayoutController, PaneSplitVm};
use crate::runtime::ShellRuntime;
use crate::sidebar_chrome::SidebarChromeController;
use crate::state::ShellStore;
use crate::workbench::WorkbenchManager;

impl From<sigo_shell_client::WindowChromeSlice> for WindowChromeSliceVm {
    fn from(s: sigo_shell_client::WindowChromeSlice) -> Self {
        Self {
            window_title: s.window_title,
            active_environment_id: s.active_environment_id.into(),
            active_computer_name: s.active_computer_name,
            active_space_id: s.active_space_id.into(),
            active_space_name: s.active_space_name,
            active_tab_id: s.active_tab_id.into(),
            active_pane_id: s.active_pane_id.into(),
            connection_state: s.connection_state.as_str().into(),
            directory_freshness: s.directory_freshness.as_str().into(),
            viewer_presence: s.viewer_presence,
            reduced_motion: s.reduced_motion,
            signed_in: s.signed_in,
            theme_preference: match s.theme_preference.as_str() {
                "dark" => PreferredScheme::Dark,
                "light" => PreferredScheme::Light,
                _ => PreferredScheme::System,
            },
            theme: match s.theme.as_str() {
                "light" => ResolvedScheme::Light,
                _ => ResolvedScheme::Dark,
            },
            density: match s.density.as_str() {
                "compact" => DisplayDensity::Compact,
                _ => DisplayDensity::Comfortable,
            },
        }
    }
}

impl From<sigo_shell_client::SidebarTerminalSlice> for SidebarTerminalSliceVm {
    fn from(s: sigo_shell_client::SidebarTerminalSlice) -> Self {
        Self {
            core_id: s.core_id.into(),
            terminal_id: s.terminal_id.into(),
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
            environment_id: s.environment_id.into(),
            core_id: s.core_id.into(),
            space_id: s.space_id.into(),
            display_name: s.display_name,
            worktree: SidebarWorktreeVm {
                nested: s.nested,
                is_default_branch: s.is_default_branch,
                linked: s.linked,
            },
            parent_space_id: s.parent_space_id.map(Into::into),
            branch: s.branch,
            behind: s.behind,
            highest_agent_state: s.highest_agent_state.as_deref().map(Into::into),
            tab_count: s.tab_count,
            folder: s.folder,
            checkout_path: s.checkout_path,
            is_remote_machine: s.is_remote_machine,
            machine_name: s.machine_name,
            online: s.online,
            terminals: s.terminals.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<sigo_shell_client::RemoteMachineGroupSlice> for RemoteMachineGroupSliceVm {
    fn from(s: sigo_shell_client::RemoteMachineGroupSlice) -> Self {
        Self {
            environment_id: s.environment_id.into(),
            id: s.id.into(),
            name: s.name,
            state: s.state.as_str().into(),
            why: s.why,
            host: s.host,
            online: s.online,
            freshness: s.freshness.as_str().into(),
            terminal_count: s.terminal_count,
            space_count: s.space_count,
            since_ms: s.since_ms,
        }
    }
}

impl From<sigo_shell_client::ComputerGroupSlice> for ComputerGroupSliceVm {
    fn from(s: sigo_shell_client::ComputerGroupSlice) -> Self {
        Self {
            environment_id: s.environment_id.into(),
            name: s.name,
            is_self: s.is_self,
            status: s.status.as_str().into(),
            online: s.online,
            service_online: s.service_online,
            last_seen_at_ms: s.last_seen_at_ms,
            latency_ms: s.latency_ms,
            status_message: s.status_message,
            permissions: ComputerPermissionsVm {
                can_create: s.can_create,
                can_remove: s.can_remove,
            },
            freshness: s.freshness.as_str().into(),
            spaces: s.spaces.into_iter().map(Into::into).collect(),
            remote_machines: s.remote_machines.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<sigo_shell_client::SidebarSpacesSlice> for SidebarSpacesSliceVm {
    fn from(s: sigo_shell_client::SidebarSpacesSlice) -> Self {
        Self {
            signed_in: s.signed_in,
            active_environment_id: s.active_environment_id.into(),
            active_core_id: s.active_core_id.into(),
            active_space_id: s.active_space_id.into(),
            shown_environment_id: s.shown_environment_id.map(Into::into),
            computers: s.computers.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<sigo_shell_client::InboxAgentRequestSlice> for InboxAgentRequestSliceVm {
    fn from(s: sigo_shell_client::InboxAgentRequestSlice) -> Self {
        Self {
            environment_id: s.environment_id.into(),
            core_id: s.core_id.into(),
            terminal_id: s.terminal_id.into(),
            created_at: s.created_at,
            turn: s.turn,
            blocked_at: s.blocked_at,
        }
    }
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

impl From<sigo_shell_client::OperationApprovalSlice> for OperationApprovalSliceVm {
    fn from(s: sigo_shell_client::OperationApprovalSlice) -> Self {
        Self {
            id: s.id.into(),
            origin: s.origin,
            agent: s.agent,
            environment_id: s.environment_id.into(),
            computer_name: s.computer_name,
            computer_offline: s.computer_offline,
            core_id: s.core_id.into(),
            terminal_id: s.terminal_id.into(),
            action: s.action,
            target: s.target,
            created_at: s.created_at,
            expires_at: s.expires_at,
            state: s.state.as_str().into(),
            decided_by: s.decided_by,
            explainer: s.explainer.map(|e| ExplainerOperationApprovalSliceVm {
                id: e.id.into(),
                version: e.version,
                thumbnail: e.thumbnail,
                workspace_name: e.workspace_name,
                member_count: e.member_count,
            }),
        }
    }
}

impl From<InboxTarget> for InboxTargetVm {
    fn from(target: InboxTarget) -> Self {
        match target {
            InboxTarget::Terminal(target) => Self::Terminal {
                environment_id: target.environment_id.into(),
                core_id: target.core_id.into(),
                terminal_id: target.terminal_id.into(),
            },
            InboxTarget::BotConversation(target) => Self::BotConversation {
                environment_id: target.environment_id.into(),
                bot_id: target.bot_id.into(),
                task_id: target.task_id.into(),
            },
            InboxTarget::LocalTask(target) => Self::LocalTask {
                environment_id: target.environment_id.into(),
                bot_id: target.bot_id.into(),
                task_id: target.task_id.into(),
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
                environment_id: environment_id.into_inner(),
                core_id: core_id.into_inner(),
                terminal_id: terminal_id.into_inner(),
            }),
            InboxTargetVm::BotConversation {
                environment_id,
                bot_id,
                task_id,
            } => Self::BotConversation(LocalTaskTarget {
                environment_id: environment_id.into_inner(),
                bot_id: bot_id.into_inner(),
                task_id: task_id.into_inner(),
            }),
            InboxTargetVm::LocalTask {
                environment_id,
                bot_id,
                task_id,
            } => Self::LocalTask(LocalTaskTarget {
                environment_id: environment_id.into_inner(),
                bot_id: bot_id.into_inner(),
                task_id: task_id.into_inner(),
            }),
        }
    }
}

impl From<TerminalTargetVm> for TerminalTarget {
    fn from(target: TerminalTargetVm) -> Self {
        Self {
            environment_id: target.environment_id.into_inner(),
            core_id: target.core_id.into_inner(),
            terminal_id: target.terminal_id.into_inner(),
        }
    }
}

impl From<sigo_shell_client::InboxEntrySlice> for InboxEntrySliceVm {
    fn from(s: sigo_shell_client::InboxEntrySlice) -> Self {
        Self {
            target: s.target.into(),
            bot_avatar: s.bot_avatar.map(Into::into),
            computer_name: s.computer_name,
            computer_offline: s.computer_offline,
            space_name: s.space_name,
            group: s.group,
            state: s.state.as_str().into(),
            title: s.title,
            agent: s.agent,
            kind: s.kind,
            message: s.message,
            progress: s.progress,
            cwd: s.cwd,
            parent_core_id: s.parent_core_id.map(Into::into),
            parent_terminal_id: s.parent_terminal_id.map(Into::into),
            depth: s.depth,
            unread: s.unread,
            attention: InboxAttentionVm {
                muted: s.muted,
                snoozed: s.snoozed,
                pinned: s.pinned,
            },
            since: s.since,
            turn: s.turn,
            request: s.request.map(Into::into),
            permission: s.permission.map(Into::into),
            loan: s.loan.map(|loan| InboxLoanSliceVm {
                bot_id: loan.bot_id.into(),
                bot_name: loan.bot_name,
                avatar: loan.avatar.into(),
                answering: loan.answering,
            }),
        }
    }
}

impl From<sigo_shell_client::BotAvatarSlice> for BotAvatarSliceVm {
    fn from(avatar: sigo_shell_client::BotAvatarSlice) -> Self {
        Self {
            seed: avatar.seed,
            tone: avatar.tone,
        }
    }
}

fn problem_vm(problem: Option<FeatureProblem>) -> Option<String> {
    problem.map(|problem| problem.as_str().to_owned())
}

impl From<sigo_shell_client::SidebarInboxSlice> for SidebarInboxSliceVm {
    fn from(s: sigo_shell_client::SidebarInboxSlice) -> Self {
        Self {
            connected: s.connected,
            problem: problem_vm(s.problem),
            inbox_collapsed: s.inbox_collapsed,
            has_fallback: s.has_fallback,
            fallback: s
                .fallback
                .into_iter()
                .map(|f| InboxFallbackSliceVm {
                    environment_id: f.environment_id.into(),
                    computer_name: f.computer_name,
                    computer_offline: f.computer_offline,
                    core_id: f.core_id.into(),
                    terminal_id: f.terminal_id.into(),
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
                environment_id: h.environment_id.into(),
                core_id: h.core_id.into(),
                terminal_id: h.terminal_id.into(),
                title: h.title,
                left_at: h.left_at,
                expires_at: h.expires_at,
            }),
        }
    }
}

impl From<sigo_shell_client::WaitingSlice> for WaitingSliceVm {
    fn from(s: sigo_shell_client::WaitingSlice) -> Self {
        Self {
            counts: PlaceCountsVm {
                bots: s.counts.bots,
                terminals: s.counts.terminals,
                workspaces: s.counts.workspaces,
            },
            things: s.things.into_iter().map(Into::into).collect(),
            last: s.last,
            answering: s
                .answering
                .into_iter()
                .map(|computer| AnsweringComputerVm {
                    environment_id: computer.environment_id.into(),
                    inbox: computer.inbox,
                })
                .collect(),
            answered_devices: s
                .answered_devices
                .into_iter()
                .map(|device| AnsweredDeviceVm {
                    environment_id: device.environment_id.into(),
                    device_id: device.device_id.into(),
                    approved: device.approved,
                })
                .collect(),
        }
    }
}

impl From<sigo_shell_client::WaitingThing> for WaitingThingVm {
    fn from(thing: sigo_shell_client::WaitingThing) -> Self {
        use sigo_shell_client::WaitingSubject;
        Self {
            workspace: match &thing.subject {
                WaitingSubject::WorkspaceRequest {
                    workspace_id,
                    request_id,
                } => Some(WaitingWorkspaceVm {
                    workspace_id: workspace_id.clone().into(),
                    request_id: Some(request_id.clone().into()),
                }),
                WaitingSubject::Mention { workspace_id, .. } => Some(WaitingWorkspaceVm {
                    workspace_id: workspace_id.clone().into(),
                    request_id: None,
                }),
                _ => None,
            },
            bot: match &thing.subject {
                WaitingSubject::BotAsk(ask) => ask.bot_id.as_ref().map(|bot_id| WaitingBotVm {
                    environment_id: ask.environment_id.clone().into(),
                    bot_id: bot_id.clone().into(),
                }),
                _ => None,
            },
            place: thing.subject.place().into(),
            key: thing.key,
            since: thing.since,
            name: thing.name,
            agent: thing.agent,
            device: match thing.subject {
                WaitingSubject::Device {
                    environment_id,
                    computer_name,
                    request,
                } => Some(WaitingDeviceVm {
                    environment_id: environment_id.into(),
                    computer_name,
                    device_id: request.device_id.into(),
                    name: request.name,
                    kind: request.kind,
                    code: request.code,
                    expires_at_ms: request.expires_at_ms,
                }),
                _ => None,
            },
        }
    }
}

impl From<sigo_shell_client::TabBarSlice> for TabBarSliceVm {
    fn from(s: sigo_shell_client::TabBarSlice) -> Self {
        Self {
            environment_id: s.environment_id.into(),
            core_id: s.core_id.into(),
            space_id: s.space_id.into(),
            space_name: s.space_name,
            tabs: s
                .tabs
                .into_iter()
                .map(|t| TabItemSliceVm {
                    id: t.id.into(),
                    title: t.title,
                    explicit_name: t.explicit_name,
                    active: t.active,
                    available: t.available,
                    program: TabProgramVm {
                        program_key: t.program_key,
                        is_agent: t.is_agent,
                        agent_state: t.agent_state.as_deref().map(Into::into),
                    },
                    unread: t.unread,
                    terminal_ids: t.terminal_ids.into_iter().map(Into::into).collect(),
                })
                .collect(),
        }
    }
}

impl From<sigo_shell_client::PaneChromeSlice> for PaneChromeSliceVm {
    fn from(s: sigo_shell_client::PaneChromeSlice) -> Self {
        Self {
            pane_id: s.pane_id.into(),
            environment_id: s.environment_id.into(),
            core_id: s.core_id.into(),
            terminal_id: s.terminal_id.into(),
            title: s.title,
            cwd: s.cwd,
            progress: s.progress,
            program: PaneProgramVm {
                program_key: s.program_key,
                program_name: s.program_name,
                is_agent: s.is_agent,
                agent_state: s.agent_state.as_deref().map(Into::into),
                chat_available: s.chat_available,
            },
            control_state: s.control_state.as_str().into(),
            other_holder: s.other_holder,
            viewer_presence: s.viewer_presence,
            viewers: s.viewers,
            attention_message: s.attention_message,
            location: PaneLocationVm {
                is_remote_machine: s.is_remote_machine,
                machine_name: s.machine_name,
            },
            file_path: s.file_path,
            cols: s.cols,
            rows: s.rows,
            visible: s.visible,
            focused: s.focused,
            split: PaneSplitVm {
                zoomed: s.zoomed,
                solo: s.solo,
                fit_locked: s.fit_locked,
            },
            exited: s.exited,
            exit_code: s.exit_code,
        }
    }
}

impl From<sigo_shell_client::SidebarBotsSlice> for SidebarBotsSliceVm {
    fn from(s: sigo_shell_client::SidebarBotsSlice) -> Self {
        use sigo_shell_client::BotActivity;
        Self {
            signed_in: s.signed_in,
            problem: problem_vm(s.problem),
            bots: s
                .bots
                .into_iter()
                .map(|b| SidebarBotItemSliceVm {
                    bot_id: b.bot_id.into(),
                    environment_id: b.environment_id.into(),
                    name: b.name,
                    avatar_seed: b.avatar_seed,
                    avatar_tone: b.avatar_tone,
                    unread: b.unread,
                    line: b.line,
                    activity: b.activity.map(|activity| match activity {
                        BotActivity::NeedsYou => AgentLabel::NeedsYou,
                        BotActivity::Working => AgentLabel::InProgress,
                    }),
                    since_ms: b.since_ms,
                    quiet: b.quiet,
                    offline: b.offline,
                    hidden: b.hidden,
                    route: b.route,
                })
                .collect(),
            first_bot: s.first_bot.map(|b| FirstBotSliceVm {
                environment_id: b.environment_id.into(),
                name: b.name,
                avatar_seed: b.avatar_seed,
                avatar_tone: b.avatar_tone,
                route: b.route,
            }),
            own_tasks: s
                .own_tasks
                .into_iter()
                .map(|t| OwnTaskSliceVm {
                    environment_id: t.environment_id.into(),
                    task_id: t.task_id.into(),
                    title: t.title,
                    line: t.line,
                    since_ms: t.since_ms,
                    route: t.route,
                })
                .collect(),
            new_bot_route: s.new_bot_route,
            workspaces: s
                .workspaces
                .into_iter()
                .map(|w| SidebarWorkspaceItemSliceVm {
                    workspace_id: w.workspace_id.into(),
                    name: w.name,
                    tone: w.tone,
                    shared: w.shared,
                    route: w.route,
                })
                .collect(),
            explainers_available: s.explainers_available,
            footer_attention_dot: s.footer_attention_dot,
        }
    }
}

impl From<sigo_shell_client::PaletteIndexSlice> for PaletteIndexSliceVm {
    fn from(s: sigo_shell_client::PaletteIndexSlice) -> Self {
        Self {
            computers: s
                .computers
                .into_iter()
                .map(|c| PaletteComputerItemVm {
                    environment_id: c.environment_id.into(),
                    name: c.name,
                    is_self: c.is_self,
                    status: c.status.as_str().into(),
                    online: c.online,
                    last_seen_at_ms: c.last_seen_at_ms,
                    latency_ms: c.latency_ms,
                })
                .collect(),
            spaces: s
                .spaces
                .into_iter()
                .map(|sp| PaletteSpaceItemVm {
                    environment_id: sp.environment_id.into(),
                    core_id: sp.core_id.into(),
                    machine_name: sp.machine_name,
                    computer_name: sp.computer_name,
                    space_id: sp.space_id.into(),
                    display_name: sp.display_name,
                    branch: sp.branch,
                    nested: sp.nested,
                    parent_space_id: sp.parent_space_id.map(Into::into),
                    folder: sp.folder,
                })
                .collect(),
            terminals: s
                .terminals
                .into_iter()
                .map(|t| PaletteTerminalItemVm {
                    environment_id: t.environment_id.into(),
                    computer_name: t.computer_name,
                    core_id: t.core_id.into(),
                    terminal_id: t.terminal_id.into(),
                    pane_id: t.pane_id.map(Into::into),
                    space_id: t.space_id.map(Into::into),
                    space_name: t.space_name,
                    title: t.title,
                    program_key: t.program_key,
                    program_name: t.program_name,
                    is_agent: t.is_agent,
                    agent_state: t.agent_state.as_deref().map(Into::into),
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
                    state: i.state.as_str().into(),
                    title: i.title,
                    agent: i.agent,
                    space_name: i.space_name,
                })
                .collect(),
            bots: s
                .bots
                .into_iter()
                .map(|b| PaletteBotItemVm {
                    bot_id: b.bot_id.into(),
                    environment_id: b.environment_id.into(),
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
                    workspace_id: w.workspace_id.into(),
                    name: w.name,
                    shared: w.shared,
                    route: w.route,
                })
                .collect(),
            web_results: s
                .web_results
                .into_iter()
                .map(|r| PaletteWebResultItemVm {
                    kind: r.kind.as_str().into(),
                    id: r.id.into(),
                    title: r.title,
                    subtitle: r.subtitle,
                    route: r.route,
                    workspace_id: r.workspace_id.into(),
                    workspace_name: r.workspace_name,
                    unread: r.unread,
                })
                .collect(),
        }
    }
}

/// Thin composition-root controller bridging existing `sigo-native` runtime handles into
/// `sigo_shell_client::WorkbenchProjection` and exposing `PartialEq` slice receivers.
#[derive(Clone)]
pub struct ShellProjectionController {
    projection: WorkbenchProjection,
    driver: ProjectionDriver,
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
        Self::with_projection(
            WorkbenchProjection::new(),
            store,
            account,
            workbench,
            layout,
            computers,
        )
    }

    pub(crate) fn with_projection(
        projection: WorkbenchProjection,
        store: ShellStore,
        account: AccountController,
        workbench: WorkbenchManager,
        layout: LayoutController,
        computers: ComputersManager,
    ) -> Self {
        Self {
            driver: ProjectionDriver::new(projection.clone()),
            projection,
            store,
            account,
            workbench,
            layout,
            computers,
        }
    }

    /// Reads the Bots of this Computer now instead of after the pause between two tries.
    pub(crate) fn retry_bots(&self) {
        self.driver.retry_bots();
    }

    /// Follows the agents of this Computer again now instead of after the pause.
    pub(crate) fn retry_inbox(&self) {
        self.driver.retry_inbox();
    }

    /// Starts background watchers feeding `sigo-shell-client::WorkbenchProjection`.
    pub fn start(
        &self,
        runtime: &ShellRuntime,
        explainers: ExplainerReadyController,
        power: PowerEventStream,
    ) {
        let sources = ProjectionSources {
            shell: Box::new(DesktopShell {
                window: self.store.subscribe_window(),
                connection: self.store.subscribe_connection(),
                panes: self.store.subscribe_panes(),
            }),
            account: Box::new(AccountUpdates(self.account.subscribe())),
            sessions: Arc::new(DesktopSessions(self.account.clone())),
            computers: self.computers.client.subscribe(),
            scene: self.layout.subscribe_scene(),
            front: self.workbench.subscribe_connected_core(),
            environment: self.workbench.subscribe_environment(),
            window: self.workbench.window_demand(),
            power,
        };
        runtime.spawn_tracked(self.driver.clone().run(sources, runtime.shutdown_token()));
        ComputerWatch {
            driver: self.driver.clone(),
            workbench: self.workbench.clone(),
            layout: self.layout.clone(),
            computers: self.computers.clone(),
            explainers,
        }
        .start(runtime);
    }

    /// Lists in the sidebar what the person chose, now and after each change.
    pub fn follow_sidebar_chrome(&self, runtime: &ShellRuntime, chrome: &SidebarChromeController) {
        runtime.spawn_tracked(
            self.driver
                .clone()
                .follow_sidebar((**chrome).clone(), runtime.shutdown_token()),
        );
    }

    pub fn set_appearance(&self, theme_preference: &str, resolved_theme: &str, density: &str) {
        self.projection
            .set_appearance(theme_preference, resolved_theme, density);
    }

    /// Projection state for native controllers that act on it.
    #[must_use]
    pub(crate) const fn workbench(&self) -> &WorkbenchProjection {
        &self.projection
    }
}

struct DesktopShell {
    window: watch::Receiver<ShellWindowSnapshot>,
    connection: watch::Receiver<ShellConnectionSnapshot>,
    panes: watch::Receiver<Vec<PaneSummarySnapshot>>,
}

impl ShellSource for DesktopShell {
    fn current(&mut self) -> ShellInput {
        ShellInput {
            connection: self
                .connection
                .borrow_and_update()
                .connection_state
                .js_name()
                .to_owned(),
            reduced_motion: self.window.borrow_and_update().reduced_motion,
            panes: self
                .panes
                .borrow_and_update()
                .clone()
                .into_iter()
                .map(|pane| PaneInput {
                    id: pane.pane_id.into_inner(),
                    title: pane.title,
                    runtime: PaneRuntimeInput {
                        cols: pane.cols,
                        rows: pane.rows,
                        control_state: pane.control_state.js_name().to_owned(),
                        other_holder: pane.other_holder,
                        viewers: pane.viewers,
                        viewer_presence: pane.viewer_presence_label,
                        is_remote_machine: pane.is_remote_machine,
                        ..PaneRuntimeInput::default()
                    },
                })
                .collect(),
        }
    }

    fn changed(&mut self) -> BoxFuture<'_, bool> {
        Box::pin(async move {
            tokio::select! {
                res = self.window.changed() => res.is_ok(),
                res = self.connection.changed() => res.is_ok(),
                res = self.panes.changed() => res.is_ok(),
            }
        })
    }
}

struct DesktopSessions(AccountController);

impl AccountSessions for DesktopSessions {
    fn session<'a>(
        &'a self,
        account: &'a AccountIdentity,
    ) -> BoxFuture<'a, Option<(ServiceOrigin, SecretString)>> {
        Box::pin(async move {
            let signed_in =
                || account_view(&self.0.snapshot()).identity().as_ref() == Some(account);
            if !signed_in() {
                return None;
            }
            let origin = self.0.service_origin();
            let bearer = self.0.session_bearer().await.ok()?;
            signed_in().then_some((origin, bearer))
        })
    }
}
