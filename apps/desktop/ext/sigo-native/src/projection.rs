//! Thin NSH signal binding layer for `sigo-shell-client` (ADR-0087, SIGO-1116).
//!
//! Contains ZERO domain logic (no Space/Tab naming, no worktree grouping, no Inbox sorting).
//! Adapts `sigo-shell-client`'s `PartialEq` slices into view models published via
//! equality-checked NSH `signal<T: PartialEq>` (`set`, never `global::<T>()` or `update`).

use crate::bindings::account::snapshot::AccountStatus;
use crate::bindings::labels::{DisplayDensity, PreferredScheme, ResolvedScheme};
pub use crate::bindings::projection::snapshot::*;
use crate::computers::ComputerStatus;
use nsh_core::prelude::PropEnum;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use sigo_environment_client::InboxStreamEvent;
use sigo_shell_client::{
    BotTaskTarget, ComputerMetadataInput, FRAME_COALESCE_INTERVAL_MS, FeatureProblem, InboxTarget,
    PaneRuntimeInput, TerminalTarget, WorkbenchProjection,
};
use tokio::sync::Notify;

use crate::account::AccountController;
use crate::computer_watch::{ComputerWatch, connected};
use crate::computers::ComputersManager;
use crate::explainer_ready::ExplainerReadyController;
use crate::layout::{LayoutController, PaneSplitVm};
use crate::runtime::ShellRuntime;
use crate::sidebar_chrome::SidebarChromeController;
use crate::state::ShellStore;
use crate::workbench::WorkbenchManager;
use sigo_environment_client::WindowWorkGate;

const STREAM_RETRY_BACKOFF: Duration = Duration::from_millis(500);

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
            InboxTarget::BotTask(target) => Self::BotTask {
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
            InboxTargetVm::BotTask {
                environment_id,
                bot_id,
                task_id,
            } => Self::BotTask(BotTaskTarget {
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
            bot_avatar: s.bot_avatar.map(|avatar| BotAvatarSliceVm {
                seed: avatar.seed,
                tone: avatar.tone,
            }),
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
            needs_you_count: s.needs_you_count,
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
        let map_bot = |b: sigo_shell_client::SidebarBotItemSlice| SidebarBotItemSliceVm {
            bot_id: b.bot_id.into(),
            environment_id: b.environment_id.into(),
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
            problem: problem_vm(s.problem),
            active_bots: s.active_bots.into_iter().map(map_bot).collect(),
            paused_bots: s.paused_bots.into_iter().map(map_bot).collect(),
            hidden_bot_ids: s.hidden_bot_ids.into_iter().map(Into::into).collect(),
            new_bot_route: s.new_bot_route,
            has_workspaces_entry: s.has_workspaces_entry,
            workspaces: s
                .workspaces
                .into_iter()
                .map(|w| SidebarWorkspaceItemSliceVm {
                    workspace_id: w.workspace_id.into(),
                    name: w.name,
                    shared: w.shared,
                    route: w.route,
                })
                .collect(),
            explainer: SidebarExplainerVm {
                explainer_entry_visible: s.explainer_entry_visible,
                explainer_count: s.explainer_count,
                has_explainer_unread: s.has_explainer_unread,
            },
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

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// Ends the pause between two tries of one feature of this Computer.
#[derive(Debug, Default)]
struct FeatureRetries {
    bots: Notify,
    inbox: Notify,
}

/// Thin composition-root controller bridging existing `sigo-native` runtime handles into
/// `sigo_shell_client::WorkbenchProjection` and exposing `PartialEq` slice receivers.
#[derive(Clone)]
pub struct ShellProjectionController {
    projection: WorkbenchProjection,
    retries: Arc<FeatureRetries>,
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
            retries: Arc::default(),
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

    /// Reads the Bots of this Computer now instead of after the pause between two tries.
    pub(crate) fn retry_bots(&self) {
        self.retries.bots.notify_one();
    }

    /// Follows the agents of this Computer again now instead of after the pause.
    pub(crate) fn retry_inbox(&self) {
        self.retries.inbox.notify_one();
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

    fn spawn_shell_and_account_watcher(&self, runtime: &ShellRuntime) {
        let projection = self.projection.clone();
        let account = self.account.clone();
        let demand = self.workbench.window_demand();
        let shutdown = runtime.shutdown_token();
        let mut window_rx = self.store.subscribe_window();
        let mut connection_rx = self.store.subscribe_connection();
        let mut panes_rx = self.store.subscribe_panes();
        let mut account_rx = self.account.subscribe();
        let mut window_gate = WindowWorkGate::new(&demand, &shutdown, "projection.shell");

        runtime.spawn_tracked(async move {
            'outer: loop {
                if !window_gate.enter().await {
                    break 'outer;
                }
                let mut last_signed_in = false;
                loop {
                    let connection = connection_rx.borrow_and_update().clone();
                    let reduced_motion = window_rx.borrow_and_update().reduced_motion;
                    let acct = account_rx.borrow_and_update().clone();
                    let signed_in = acct.phase == AccountStatus::SignedIn;
                    projection.set_shell_flags(
                        connection.connection_state.js_name().to_owned(),
                        signed_in,
                        reduced_motion,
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
                    for pane in panes_rx.borrow_and_update().clone() {
                        projection.push_pane_title(pane.pane_id.as_ref(), pane.title, now_ms);
                        projection.set_pane_runtime(
                            pane.pane_id.into_inner(),
                            PaneRuntimeInput {
                                cols: pane.cols,
                                rows: pane.rows,
                                control_state: pane.control_state.js_name().to_owned(),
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
                        res = window_rx.changed() => {
                            if res.is_err() {
                                break 'outer;
                            }
                        }
                        res = connection_rx.changed() => {
                            if res.is_err() {
                                break 'outer;
                            }
                        }
                        res = panes_rx.changed() => {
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
                        if matches!(
                            comp.status,
                            ComputerStatus::PendingApproval | ComputerStatus::Refused
                        ) {
                            footer_attention = true;
                        }
                        let online = comp.status == ComputerStatus::Online;
                        projection.upsert_computer(ComputerMetadataInput {
                            environment_id: comp.environment_id.into_inner(),
                            name: comp.name,
                            is_self: comp.is_self,
                            status: comp.status.label().to_owned(),
                            online,
                            service_online: comp.service_online,
                            last_seen_at_ms: comp.last_seen_at_ms,
                            latency_ms: comp.latency_ms,
                            status_message: comp.status_message,
                            can_create: comp.actions.can_create,
                            can_remove: comp.actions.can_remove,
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

    /// Inbox and Bots of this Computer, whichever target is in front. Each has a watcher of its
    /// own, so one that fails does not hold up the other (ADR-0095).
    fn spawn_local_streams_watcher(&self, runtime: &ShellRuntime) {
        let projection = self.projection.clone();
        let retries = Arc::clone(&self.retries);
        let demand = self.workbench.window_demand();
        let shutdown = runtime.shutdown_token();
        let mut local_rx = self.workbench.subscribe_environment();
        let mut window_gate = WindowWorkGate::new(&demand, &shutdown, "projection.core-streams");

        runtime.spawn_tracked(async move {
            while window_gate.enter().await {
                let local = local_rx.borrow_and_update().clone();
                let follow = async {
                    let Some(env) = local else {
                        return std::future::pending().await;
                    };
                    // Only a connected local client knows its Environment ID, so watchers that
                    // start again after a loss wait for it.
                    let inbox = async {
                        loop {
                            let id = connected(&env).await;
                            projection.watch_inbox(&id, &env, &retries.inbox).await;
                            tokio::time::sleep(STREAM_RETRY_BACKOFF).await;
                        }
                    };
                    let bots = async {
                        loop {
                            let id = connected(&env).await;
                            projection.watch_bots(&id, &env, &retries.bots).await;
                            tokio::time::sleep(STREAM_RETRY_BACKOFF).await;
                        }
                    };
                    tokio::join!(inbox, bots);
                };
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    closed = window_gate.closed() => if !closed { break },
                    changed = local_rx.changed() => if changed.is_err() { break },
                    () = follow => {}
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
