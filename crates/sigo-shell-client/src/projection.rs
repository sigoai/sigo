//! Unified multi-Computer workbench projection engine (`sigo-shell-client`, ADR-0087, SIGO-1116).
//!
//! Consumes local and remote Environments' directory streams, layout scenes, Inbox streams, and
//! Service computer metadata, and publishes 7 fine-grained `PartialEq` view-model slices with
//! zero-notification deduplication on unchanged slices.

mod bots;
mod chrome;
mod derive;
mod inputs;
mod overview;
mod records;
mod spaces;
mod streams;
mod subscriptions;
use bots::project_sidebar_bots;
pub use bots::{bot_route, local_task_route};
use chrome::project_active_tab_and_panes;
use overview::project_pane_overview;
use spaces::{
    chosen_name, given_name, non_empty_title, project_computer_spaces, project_remote_machines,
};
mod time;

mod inbox;

pub use time::parse_last_seen_at_ms;

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};

use sigo_environment_client::{
    BotSummaryInfo, DirectoryFreshnessKind, EnvironmentDirectoryInfo, EnvironmentStreamEvent,
    InboxEntryDetail, InboxMarkActionKind, InboxSnapshotInfo, InboxStreamEvent,
    LocalTaskInboxEntryInfo, OperationApprovalStateKind, ProjectedCoreDirectoryInfo,
    ProjectedMachineTargetInfo, ProjectedTerminalInfo, ProjectedTerminalProgramInfo,
};
use sigo_layout_client::{
    CoreLayout, LayoutSceneView, PaneContent, PaneNode, SpaceModel, SpaceRepositoryInfo,
    TabLabelPane, TabLabelTerminalInfo, TabModel, TabTerminalProgramInfo, agent_title,
    group_spaces_by_worktree, is_telling_agent_title, tab_display_title,
};
use sigo_service_client::AccountEnvironment;
use sigo_types::id::{BotId, CoreId, EnvironmentId, PaneId, SpaceId, TabId, TerminalId};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use crate::coalesce::MetadataCoalescer;
use crate::error::ShellClientError;
use crate::features::{Feature, FeatureProblem};
use crate::inbox::{
    ComputerInboxSource, InboxProjectionOptions, agent_state_for_terminal, higher_agent_state,
    inbox_entry_for_terminal, project_unified_inbox, shown_agent_state,
};
use crate::ports::{ShellEnvironmentStreamPort, ShellInboxStreamPort, SliceReceiver, SliceSlot};
use crate::slices::{
    ComputerFilter, ComputerGroupSlice, Density, PaletteBotItem, PaletteComputerItem,
    PaletteInboxItem, PaletteIndexSlice, PaletteSpaceItem, PaletteTerminalItem,
    PaletteWebResultItem, PaletteWorkspaceItem, PaneCardSlice, PaneChromeSlice, PaneOverviewSlice,
    RemoteMachineGroupSlice, ResolvedTheme, SidebarBotItemSlice, SidebarBotsSlice,
    SidebarInboxSlice, SidebarSpaceSlice, SidebarSpacesSlice, SidebarTerminalSlice,
    SidebarWorkspaceItemSlice, TabBarSlice, TabItemSlice, ThemePreference, WindowChromeSlice,
};

/// Program table keys of the agents with a Chat view, as `CHAT_AGENTS` lists them for Web and phones.
const CHAT_PROGRAMS: &[&str] = &["antigravity", "claude", "codex", "opencode", "pi"];

/// Service/connection metadata for one Computer in the multi-Computer projection.
#[derive(Debug, Clone, PartialEq, Eq)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "projection-layer state feeding the UI slices: each flag mirrors one independent display fact (SIGO-1176 follow-up)"
)]
pub struct ComputerMetadataInput {
    pub environment_id: EnvironmentId,
    pub name: String,
    pub is_self: bool,
    /// `"online"` | `"offline"` | `"pending_approval"` | `"refused"` | `"connecting"`.
    pub status: String,
    pub online: bool,
    pub service_online: bool,
    pub last_seen_at_ms: Option<i64>,
    pub latency_ms: Option<u64>,
    pub status_message: String,
    pub can_create: bool,
    pub can_remove: bool,
}

impl ComputerMetadataInput {
    /// Initializes a disconnected Computer before its first stream event.
    #[must_use]
    pub fn new(environment_id: EnvironmentId) -> Self {
        Self {
            environment_id,
            name: String::new(),
            is_self: false,
            status: String::new(),
            online: false,
            service_online: false,
            last_seen_at_ms: None,
            latency_ms: None,
            status_message: String::new(),
            can_create: false,
            can_remove: false,
        }
    }

    /// Builds a projection from the Service computer catalog.
    #[must_use]
    pub fn from_account_environment(
        env: &AccountEnvironment,
        is_self: bool,
        local_connected: bool,
    ) -> Self {
        let online = if is_self {
            local_connected || env.online
        } else {
            env.online
        };
        let status = if online {
            String::from("online")
        } else {
            String::from("offline")
        };
        Self {
            environment_id: env.id.clone(),
            name: env.name.clone(),
            is_self,
            status,
            online,
            service_online: env.online,
            last_seen_at_ms: parse_last_seen_at_ms(env.last_seen_at.as_ref()),
            latency_ms: env.latency_ms,
            status_message: String::new(),
            can_create: online,
            can_remove: !is_self,
        }
    }
}

/// Offline transition metadata applied when a Computer disconnects while preserving its last
/// Inbox and layout snapshots.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ComputerOfflineState {
    pub status_message: String,
    pub last_seen_at_ms: Option<i64>,
}

/// Runtime presentation metadata for a mounted terminal pane (sourced from `sigo-terminal-client`).
///
/// Whether its surface draws is not part of it: the shell sets that from [`PaneChromeSlice`], so
/// feeding it back would keep a pane hidden once anything had hidden it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PaneRuntimeInput {
    pub cols: u16,
    pub rows: u16,
    pub control_state: String,
    pub other_holder: String,
    pub viewers: Vec<String>,
    pub viewer_presence: String,
    pub fit_locked: bool,
    pub is_remote_machine: bool,
    pub machine_name: Option<String>,
    pub exited: bool,
    pub exit_code: Option<i32>,
}

/// The part of a layout that lists Spaces, for one core.
#[derive(Debug, Clone, PartialEq)]
struct TargetLayout {
    core_id: CoreId,
    spaces: Vec<SpaceModel>,
    places: BTreeMap<SpaceId, String>,
    home: Option<String>,
    repositories: BTreeMap<SpaceId, SpaceRepositoryInfo>,
}

impl From<&CoreLayout> for TargetLayout {
    fn from(layout: &CoreLayout) -> Self {
        Self {
            core_id: layout.core_id.clone(),
            spaces: layout.document.model.spaces.clone(),
            places: layout.places.clone(),
            home: layout.home.clone(),
            repositories: layout.repositories.clone(),
        }
    }
}

impl From<&LayoutSceneView> for TargetLayout {
    fn from(scene: &LayoutSceneView) -> Self {
        Self {
            core_id: scene.core_id.clone(),
            spaces: scene.model.spaces.clone(),
            places: scene.places.clone(),
            home: scene.home.clone(),
            repositories: scene.repositories.clone(),
        }
    }
}

/// The layout in front. It can be ahead of the watched layout of the same core.
#[derive(Debug)]
struct ActiveScene {
    environment_id: EnvironmentId,
    scene: LayoutSceneView,
}

#[derive(Debug)]
struct ComputerRecord {
    meta: ComputerMetadataInput,
    /// What `meta` said before the Computer was marked offline, for when its stream is back.
    meta_before_offline: Option<ComputerMetadataInput>,
    directory: Option<EnvironmentDirectoryInfo>,
    machines: BTreeMap<CoreId, ProjectedMachineTargetInfo>,
    freshness: DirectoryFreshnessKind,
    /// Last known layout of each core, kept while the core or the Computer is offline.
    layouts: BTreeMap<CoreId, TargetLayout>,
    inbox: InboxSnapshotInfo,
    inbox_entries: BTreeMap<(CoreId, TerminalId), InboxEntryDetail>,
    bots: Vec<BotSummaryInfo>,
    /// Local Tasks that wait for their owner.
    local_tasks: Vec<LocalTaskInboxEntryInfo>,
    /// Features that fail while the Computer is online.
    problems: BTreeMap<Feature, FeatureProblem>,
}

#[derive(Debug)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "projection-layer state feeding the UI slices: each flag mirrors one independent display fact (SIGO-1176 follow-up)"
)]
struct ProjectionState {
    window_title: String,
    active_environment_id: Option<EnvironmentId>,
    active_space_id: Option<SpaceId>,
    active_tab_id: Option<TabId>,
    active_pane_id: Option<PaneId>,
    active_scene: Option<ActiveScene>,
    connection_state: String,
    reduced_motion: bool,
    signed_in: bool,
    theme_preference: ThemePreference,
    resolved_theme: ResolvedTheme,
    density: Density,
    inbox_collapsed: bool,
    group_collapsed_overrides: BTreeMap<String, bool>,
    computers: BTreeMap<EnvironmentId, ComputerRecord>,
    pane_runtime: BTreeMap<PaneId, PaneRuntimeInput>,
    coalescer: MetadataCoalescer,
    hidden_bot_ids: BTreeSet<BotId>,
    computer_filter: ComputerFilter,
    /// `None` until the Service answered for this sign-in.
    workspaces: Option<Vec<SidebarWorkspaceItemSlice>>,
    mention_waiting: bool,
    explainer_available: bool,
    explainer_count: u32,
    explainer_has_unread: bool,
    web_palette_results: Vec<PaletteWebResultItem>,
    web_palette_query: String,
    footer_attention_dot: bool,
}

impl Default for ProjectionState {
    fn default() -> Self {
        Self {
            window_title: String::from("Sigo"),
            active_environment_id: None,
            active_space_id: None,
            active_tab_id: None,
            active_pane_id: None,
            active_scene: None,
            connection_state: String::from("disconnected"),
            reduced_motion: false,
            signed_in: false,
            theme_preference: ThemePreference::System,
            resolved_theme: ResolvedTheme::Dark,
            density: Density::Comfortable,
            inbox_collapsed: false,
            group_collapsed_overrides: BTreeMap::new(),
            computers: BTreeMap::new(),
            pane_runtime: BTreeMap::new(),
            coalescer: MetadataCoalescer::new(),
            hidden_bot_ids: BTreeSet::new(),
            computer_filter: ComputerFilter::default(),
            workspaces: None,
            mention_waiting: false,
            explainer_available: false,
            explainer_count: 0,
            explainer_has_unread: false,
            web_palette_results: Vec::new(),
            web_palette_query: String::new(),
            footer_attention_dot: false,
        }
    }
}

struct ProjectionInner {
    state: Mutex<ProjectionState>,
    /// The page said whether a mention waits, so an answer of the Service on its way is older.
    mentions_reported: Notify,
    window_chrome: SliceSlot<WindowChromeSlice>,
    sidebar_spaces: SliceSlot<SidebarSpacesSlice>,
    sidebar_bots: SliceSlot<SidebarBotsSlice>,
    sidebar_inbox: SliceSlot<SidebarInboxSlice>,
    tab_bar: SliceSlot<TabBarSlice>,
    pane_overview: SliceSlot<PaneOverviewSlice>,
    pane_chromes: Mutex<BTreeMap<PaneId, SliceSlot<PaneChromeSlice>>>,
    palette_index: SliceSlot<PaletteIndexSlice>,
}

/// Thread-safe, `Clone`-able unified multi-Computer workbench projection.
#[derive(Clone)]
pub struct WorkbenchProjection {
    inner: Arc<ProjectionInner>,
}

impl Default for WorkbenchProjection {
    fn default() -> Self {
        Self::new()
    }
}

impl WorkbenchProjection {
    /// Creates a new projection initialized with empty default slices.
    #[must_use]
    pub fn new() -> Self {
        Self {
            inner: Arc::new(ProjectionInner {
                state: Mutex::new(ProjectionState::default()),
                mentions_reported: Notify::new(),
                window_chrome: SliceSlot::new(WindowChromeSlice::default()),
                sidebar_spaces: SliceSlot::new(SidebarSpacesSlice::default()),
                sidebar_bots: SliceSlot::new(SidebarBotsSlice::default()),
                sidebar_inbox: SliceSlot::new(SidebarInboxSlice::default()),
                tab_bar: SliceSlot::new(TabBarSlice::default()),
                pane_overview: SliceSlot::new(PaneOverviewSlice::default()),
                pane_chromes: Mutex::new(BTreeMap::new()),
                palette_index: SliceSlot::new(PaletteIndexSlice::default()),
            }),
        }
    }

    fn lock_state(&self) -> std::sync::MutexGuard<'_, ProjectionState> {
        self.inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn recompute_all(&self) {
        let slices = {
            let state = self.lock_state();
            derive::derive(&state)
        };
        self.publish(slices);
    }

    fn publish(&self, slices: derive::Projection) {
        let derive::Projection {
            window_chrome_slice,
            sidebar_spaces_slice,
            sidebar_bots_slice,
            inbox_slice,
            tab_bar_slice,
            pane_overview_slice,
            palette_slice,
            pane_slices,
        } = slices;
        self.inner.window_chrome.publish(window_chrome_slice);
        self.inner.sidebar_spaces.publish(sidebar_spaces_slice);
        self.inner.sidebar_bots.publish(sidebar_bots_slice);
        self.inner.sidebar_inbox.publish(inbox_slice);
        self.inner.tab_bar.publish(tab_bar_slice);
        self.inner.pane_overview.publish(pane_overview_slice);
        self.inner.palette_index.publish(palette_slice);

        let mut pane_slots = self
            .inner
            .pane_chromes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        // Only the Space in front is projected. A pane of another one may still be mounted, and must
        // not go on saying that it is seen and has the keyboard.
        for (pane_id, slot) in pane_slots.iter() {
            if !pane_slices.contains_key(pane_id) {
                slot.publish(PaneChromeSlice {
                    visible: false,
                    focused: false,
                    ..slot.current()
                });
            }
        }
        for (pane_id, slice) in pane_slices {
            if let Some(slot) = pane_slots.get(&pane_id) {
                slot.publish(slice);
            } else {
                pane_slots.insert(pane_id, SliceSlot::new(slice));
            }
        }
    }
}

fn ensure_computer_record<'a>(
    state: &'a mut ProjectionState,
    environment_id: &EnvironmentId,
    default_name: &str,
) -> &'a mut ComputerRecord {
    state
        .computers
        .entry(environment_id.to_owned())
        .or_insert_with(|| {
            ComputerRecord::new(ComputerMetadataInput {
                environment_id: environment_id.to_owned(),
                name: default_name.to_owned(),
                is_self: false,
                status: String::from("online"),
                online: true,
                service_online: true,
                last_seen_at_ms: None,
                latency_ms: None,
                status_message: String::new(),
                can_create: true,
                can_remove: true,
            })
        })
}

/// The problem of a feature of this computer, the only one whose problems the sidebar shows.
fn own_problem(state: &ProjectionState, feature: Feature) -> Option<FeatureProblem> {
    let own = state
        .computers
        .values()
        .find(|record| record.meta.is_self)?;
    own.problems.get(&feature).copied()
}

#[cfg(test)]
mod scratch_palette_projection_tests {
    use super::spaces::sidebar_terminal;
    use super::*;
    use sigo_environment_client::{
        DirectoryFreshnessKind, EnvironmentDirectoryInfo, ProjectedCoreDirectoryInfo,
        ProjectedTerminalInfo, ProjectedTerminalProgramInfo, ProjectedTerminalScratchInfo,
    };

    fn terminal(id: &str, scratch: Option<ProjectedTerminalScratchInfo>) -> ProjectedTerminalInfo {
        ProjectedTerminalInfo {
            terminal_id: id.parse().unwrap(),
            name: Some(id.into()),
            title: id.into(),
            state: "live".into(),
            cwd: Some("/repo".into()),
            exit_code: None,
            finished_at_ms: None,
            program: Some(ProjectedTerminalProgramInfo {
                key: "shell".into(),
                name: "Shell".into(),
                agent: false,
            }),
            chat_hook: false,
            scratch,
            shell_completion: None,
        }
    }

    #[test]
    fn a_late_heartbeat_does_not_recreate_a_removed_computer() {
        let projection = WorkbenchProjection::new();
        let id = "env-local".parse().unwrap();
        projection.set_directory(
            &id,
            EnvironmentDirectoryInfo {
                environment_id: id.clone(),
                name: "Mac".into(),
                freshness: DirectoryFreshnessKind::Fresh,
                core_status: None,
                cores: vec![],
            },
        );
        projection.remove_computer(&id);
        projection.apply_directory_event(
            &id,
            EnvironmentStreamEvent::Heartbeat {
                revision: 1,
                generation: 1,
                at_ms: 1,
                superseded: false,
            },
        );
        assert_eq!(projection.palette_index().computers, Vec::new());
    }

    #[test]
    fn palette_terminal_list_excludes_scratch_terminals() {
        let proj = WorkbenchProjection::new();
        proj.set_directory(
            &"env-local".parse().unwrap(),
            EnvironmentDirectoryInfo {
                environment_id: "env-local".parse().unwrap(),
                name: "Mac".into(),
                freshness: DirectoryFreshnessKind::Fresh,
                core_status: None,
                cores: vec![ProjectedCoreDirectoryInfo {
                    core_id: "core-1".parse().unwrap(),
                    name: "core-1".into(),
                    machine: None,
                    freshness: DirectoryFreshnessKind::Fresh,
                    terminals: vec![
                        terminal("normal-term", None),
                        terminal(
                            "scratch-term",
                            Some(ProjectedTerminalScratchInfo {
                                root: "/repo".into(),
                                foreground_busy: Some(true),
                            }),
                        ),
                    ],
                }],
            },
        );
        let index = proj.palette_index();
        let ids: Vec<&str> = index
            .terminals
            .iter()
            .map(|t| t.terminal_id.as_str())
            .collect();
        assert_eq!(ids, vec!["normal-term"]);
        // Normal terminal stays visible in directory projections; Scratch is excluded only from palette.
        let snapshot = format!("{index:?}");
        assert!(snapshot.contains("normal-term"));
        assert!(!snapshot.contains("scratch-term"));
    }
    #[test]
    fn space_terminals_rest_unless_they_are_agents_or_run_something() {
        let core = ProjectedCoreDirectoryInfo {
            core_id: "core-1".parse().unwrap(),
            name: "core-1".into(),
            machine: None,
            freshness: DirectoryFreshnessKind::Fresh,
            terminals: Vec::new(),
        };
        let listed = |key: &str, agent: bool, state: &str, in_inbox: bool| {
            let mut term = terminal("t1", None);
            term.state = state.into();
            term.program = Some(ProjectedTerminalProgramInfo {
                key: key.into(),
                name: key.into(),
                agent,
            });
            sidebar_terminal(&core, &term, None, in_inbox).map(|row| (row.is_agent, row.resting))
        };
        assert_eq!(listed("shell", false, "live", false), Some((false, true)));
        assert_eq!(
            listed("program", false, "live", false),
            Some((false, false))
        );
        assert_eq!(
            listed("program", false, "finished", false),
            Some((false, true))
        );
        assert_eq!(
            listed("claude", true, "finished", false),
            Some((true, false))
        );
        // An agent the program table does not know still has an Inbox entry.
        assert_eq!(listed("shell", false, "live", true), Some((true, false)));
    }
}
