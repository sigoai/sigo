//! Unified multi-Computer workbench projection engine (`sigo-shell-client`, ADR-0087, SIGO-1116).
//!
//! Consumes local and remote Environments' directory streams, layout scenes, Inbox streams, and
//! Service computer metadata, and publishes 7 fine-grained `PartialEq` view-model slices with
//! zero-notification deduplication on unchanged slices.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};

use sigo_environment_client::{
    BotInboxChangeInfo, BotInboxEntryInfo, BotInboxInfo, BotSummaryInfo, DirectoryFreshnessKind,
    EnvironmentDirectoryInfo, EnvironmentStreamEvent, InboxEntryDetail, InboxMarkActionKind,
    InboxSnapshotInfo, InboxStreamEvent, LocalTaskInboxEntryInfo, OperationApprovalStateKind,
    ProjectedCoreDirectoryInfo, ProjectedMachineTargetInfo, ProjectedTerminalInfo,
    ProjectedTerminalProgramInfo,
};
use sigo_layout_client::{
    CoreLayout, LayoutSceneView, PaneContent, PaneNode, SpaceModel, SpaceRepositoryInfo,
    TabLabelTerminalInfo, TabModel, TabTerminalProgramInfo, group_spaces_by_worktree,
    tab_display_title,
};
use sigo_service_client::environments::AccountEnvironment;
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
    ComputerGroupSlice, Density, LocalTaskTarget, PaletteBotItem, PaletteComputerItem,
    PaletteInboxItem, PaletteIndexSlice, PaletteSpaceItem, PaletteTerminalItem,
    PaletteWebResultItem, PaletteWorkspaceItem, PaneChromeSlice, RemoteMachineGroupSlice,
    ResolvedTheme, SidebarBotItemSlice, SidebarBotsSlice, SidebarInboxSlice, SidebarSpaceSlice,
    SidebarSpacesSlice, SidebarTerminalSlice, SidebarWorkspaceItemSlice, TabBarSlice, TabItemSlice,
    TerminalTarget, ThemePreference, WindowChromeSlice,
};

/// Program table keys of the agents with a Chat view, as `CHAT_AGENTS` lists them for Web and phones.
const CHAT_PROGRAMS: &[&str] = &["antigravity", "claude", "codex"];

/// Service/connection metadata for one Computer in the multi-Computer projection.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "projection-layer state feeding the UI slices: each flag mirrors one independent display fact (SIGO-1176 follow-up)"
)]
pub struct ComputerMetadataInput {
    pub environment_id: String,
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
    /// Builds computer metadata from `sigo-service-client`'s [`AccountEnvironment`], preserving
    /// `last_seen_at` and `latency_ms`.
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

/// Parses `AccountEnvironment.last_seen_at` (which Service may serialize as Unix milliseconds
/// integer, numeric string, or ISO-8601 string) into Unix milliseconds when representable.
#[must_use]
pub fn parse_last_seen_at_ms(value: Option<&serde_json::Value>) -> Option<i64> {
    let val = value?;
    if let Some(n) = val.as_i64() {
        return Some(n);
    }
    if let Some(n) = val.as_u64() {
        return i64::try_from(n).ok();
    }
    if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        if let Ok(parsed) = trimmed.parse::<i64>() {
            return Some(parsed);
        }
        return parse_iso8601_utc_ms(trimmed);
    }
    None
}

/// Minimal dependency-free RFC-3339 UTC parser (`YYYY-MM-DDTHH:MM:SS[.sss]Z`) returning Unix ms.
fn parse_iso8601_utc_ms(raw: &str) -> Option<i64> {
    let stripped = raw.strip_suffix('Z')?;
    let (date_part, time_part) = stripped.split_once('T')?;
    let mut date_iter = date_part.split('-');
    let year: i64 = date_iter.next()?.parse().ok()?;
    let month: u32 = date_iter.next()?.parse().ok()?;
    let day: u32 = date_iter.next()?.parse().ok()?;
    if date_iter.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }

    let (hms, frac) = match time_part.split_once('.') {
        Some((h, f)) => (h, Some(f)),
        None => (time_part, None),
    };
    let mut time_iter = hms.split(':');
    let hour: i64 = time_iter.next()?.parse().ok()?;
    let minute: i64 = time_iter.next()?.parse().ok()?;
    let second: i64 = time_iter.next()?.parse().ok()?;
    if time_iter.next().is_some()
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&minute)
        || !(0..=60).contains(&second)
    {
        return None;
    }

    let millis: i64 = match frac {
        None | Some("") => 0,
        Some(f) => {
            let digits: String = f.chars().take(3).collect();
            let mut val: i64 = digits.parse().ok()?;
            for _ in digits.len()..3 {
                val *= 10;
            }
            val
        }
    };

    // Howard Hinnant's civil-from-days inverse algorithm for days since 1970-01-01.
    let adjusted_year = if month <= 2 { year - 1 } else { year };
    let era = adjusted_year.div_euclid(400);
    let yoe = adjusted_year - era * 400;
    let m_adj = i64::from(if month > 2 { month - 3 } else { month + 9 });
    let doy = (153 * m_adj + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let secs = days * 86_400 + hour * 3_600 + minute * 60 + second;
    secs.checked_mul(1_000)?.checked_add(millis)
}

/// The part of a layout that lists Spaces, for one core.
#[derive(Debug, Clone, PartialEq)]
struct TargetLayout {
    core_id: String,
    spaces: Vec<SpaceModel>,
    places: BTreeMap<String, String>,
    home: Option<String>,
    repositories: BTreeMap<String, SpaceRepositoryInfo>,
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
    environment_id: String,
    scene: LayoutSceneView,
}

#[derive(Debug)]
struct ComputerRecord {
    meta: ComputerMetadataInput,
    /// What `meta` said before the Computer was marked offline, for when its stream is back.
    meta_before_offline: Option<ComputerMetadataInput>,
    directory: Option<EnvironmentDirectoryInfo>,
    machines: BTreeMap<String, ProjectedMachineTargetInfo>,
    freshness: DirectoryFreshnessKind,
    /// Last known layout of each core, kept while the core or the Computer is offline.
    layouts: BTreeMap<String, TargetLayout>,
    inbox: InboxSnapshotInfo,
    inbox_entries: BTreeMap<(String, String), InboxEntryDetail>,
    bots: Vec<BotSummaryInfo>,
    bot_inbox: Vec<BotInboxEntryInfo>,
    /// Local Tasks that wait for their owner.
    local_tasks: Vec<LocalTaskInboxEntryInfo>,
    /// Features that fail while the Computer is online.
    problems: BTreeMap<Feature, FeatureProblem>,
}

impl ComputerRecord {
    fn new(meta: ComputerMetadataInput) -> Self {
        Self {
            meta,
            meta_before_offline: None,
            directory: None,
            machines: BTreeMap::new(),
            freshness: DirectoryFreshnessKind::Fresh,
            layouts: BTreeMap::new(),
            inbox: InboxSnapshotInfo::default(),
            inbox_entries: BTreeMap::new(),
            bots: Vec::new(),
            bot_inbox: Vec::new(),
            local_tasks: Vec::new(),
            problems: BTreeMap::new(),
        }
    }

    fn mark_offline(&mut self, offline: ComputerOfflineState) {
        if self.meta.online {
            self.meta_before_offline = Some(self.meta.clone());
        }
        self.meta.online = false;
        self.meta.service_online = false;
        self.meta.status = String::from("offline");
        self.meta.can_create = false;
        if !offline.status_message.is_empty() {
            self.meta.status_message = offline.status_message;
        }
        if offline.last_seen_at_ms.is_some() {
            self.meta.last_seen_at_ms = offline.last_seen_at_ms;
        }
    }

    fn apply_directory_snapshot(&mut self, dir: EnvironmentDirectoryInfo) {
        self.freshness = dir.freshness;
        for core in &dir.cores {
            if let Some(machine) = &core.machine {
                self.machines.insert(machine.id.clone(), machine.clone());
            }
        }
        self.directory = Some(dir);
    }

    fn apply_directory_event(&mut self, event: EnvironmentStreamEvent) {
        match event {
            EnvironmentStreamEvent::Snapshot {
                directory,
                machines,
                ..
            } => {
                self.machines.clear();
                for machine in machines {
                    self.machines.insert(machine.id.clone(), machine);
                }
                if let Some(dir) = directory {
                    self.apply_directory_snapshot(*dir);
                }
            }
            EnvironmentStreamEvent::Delta {
                core_id,
                upserts,
                removes,
                core,
                remove_core,
                freshness,
                ..
            } => {
                self.freshness = freshness;
                let dir = self
                    .directory
                    .get_or_insert_with(|| EnvironmentDirectoryInfo {
                        environment_id: self.meta.environment_id.clone(),
                        name: self.meta.name.clone(),
                        freshness,
                        core_status: None,
                        cores: Vec::new(),
                    });
                dir.freshness = freshness;
                if remove_core {
                    dir.cores.retain(|c| c.core_id != core_id);
                    return;
                }
                if let Some(updated_core) = core {
                    if let Some(machine) = &updated_core.machine {
                        self.machines.insert(machine.id.clone(), machine.clone());
                    }
                    if let Some(existing) = dir.cores.iter_mut().find(|c| c.core_id == core_id) {
                        *existing = *updated_core;
                    } else {
                        dir.cores.push(*updated_core);
                    }
                    return;
                }
                let target_core =
                    if let Some(existing) = dir.cores.iter_mut().find(|c| c.core_id == core_id) {
                        existing
                    } else {
                        dir.cores.push(ProjectedCoreDirectoryInfo {
                            core_id: core_id.clone(),
                            name: core_id.clone(),
                            machine: None,
                            freshness,
                            terminals: Vec::new(),
                        });
                        // The push immediately above guarantees `last_mut()` is `Some`.
                        let Some(last) = dir.cores.last_mut() else {
                            return;
                        };
                        last
                    };
                target_core.freshness = freshness;
                for removed_id in &removes {
                    target_core
                        .terminals
                        .retain(|t| t.terminal_id != *removed_id);
                }
                for upserted in upserts {
                    if let Some(existing) = target_core
                        .terminals
                        .iter_mut()
                        .find(|t| t.terminal_id == upserted.terminal_id)
                    {
                        *existing = upserted;
                    } else {
                        target_core.terminals.push(upserted);
                    }
                }
            }
            EnvironmentStreamEvent::StatusUpdate {
                local_core,
                freshness,
                machines,
                has_machines,
                ..
            } => {
                self.freshness = freshness;
                if has_machines {
                    self.machines.clear();
                    for machine in machines {
                        self.machines.insert(machine.id.clone(), machine);
                    }
                }
                if let Some(dir) = self.directory.as_mut() {
                    dir.freshness = freshness;
                    if local_core.is_some() {
                        dir.core_status = local_core;
                    }
                }
            }
            EnvironmentStreamEvent::Heartbeat { .. }
            | EnvironmentStreamEvent::CaughtUp { .. }
            | EnvironmentStreamEvent::ExplainerReady(_) => {}
        }
    }

    fn apply_inbox_snapshot(&mut self, snapshot: InboxSnapshotInfo) {
        self.inbox_entries.clear();
        for entry in &snapshot.entries {
            self.inbox_entries.insert(
                (entry.core_id.clone(), entry.terminal_id.clone()),
                entry.clone(),
            );
        }
        self.inbox = snapshot;
    }

    /// Ends requests that ran out while their Host could not say so. A connected Computer keeps its
    /// own clock, which may differ from this one. Returns whether a request ended.
    fn expire_approvals(&mut self, now_ms: u64) -> bool {
        if self.meta.online && !self.meta.is_self {
            return false;
        }
        let mut changed = false;
        for approval in &mut self.inbox.approvals {
            if approval.state == OperationApprovalStateKind::Pending
                && approval.expires_at <= now_ms
            {
                approval.state = OperationApprovalStateKind::Expired;
                changed = true;
            }
        }
        changed
    }

    /// Shows a mark its Host accepted. A turn that finished meanwhile is not the marked one.
    fn mark_inbox_entry(&mut self, key: &(String, String), turn: u64, action: InboxMarkActionKind) {
        let Some(entry) = self.inbox_entries.get_mut(key) else {
            return;
        };
        let mark = &mut entry.mark;
        match action {
            InboxMarkActionKind::Read | InboxMarkActionKind::Unread if entry.turn != turn => return,
            InboxMarkActionKind::Read => {
                mark.read = true;
                // A finished turn that was seen is idle, as its Host will say (`herdr.seen`).
                // The reported state stays: the Host matches later marks by it.
                if entry.group == "Done" {
                    "Idle".clone_into(&mut entry.group);
                }
            }
            InboxMarkActionKind::Unread => mark.read = false,
            InboxMarkActionKind::Mute => mark.muted = true,
            InboxMarkActionKind::Unmute => mark.muted = false,
            InboxMarkActionKind::Pin => mark.pinned = true,
            InboxMarkActionKind::Unpin => mark.pinned = false,
            // The Host chose the time, and its stream brings it.
            InboxMarkActionKind::Snooze => mark.snoozed_until = Some(u64::MAX),
            InboxMarkActionKind::Unsnooze => mark.snoozed_until = None,
        }
        self.inbox.entries = self.inbox_entries.values().cloned().collect();
    }

    fn apply_inbox_event(&mut self, event: InboxStreamEvent) {
        // A stream that reconnects by itself is the only sign that the Computer is back.
        if let Some(meta) = self.meta_before_offline.take() {
            self.meta = meta;
        }
        match event {
            InboxStreamEvent::Snapshot { snapshot, .. } => {
                self.apply_inbox_snapshot(*snapshot);
            }
            InboxStreamEvent::Entry { entry, .. } => {
                let detail = *entry;
                let key = (detail.core_id.clone(), detail.terminal_id.clone());
                self.inbox_entries.insert(key, detail);
                self.inbox.entries = self.inbox_entries.values().cloned().collect();
            }
            InboxStreamEvent::Removed {
                core_id,
                terminal_id,
                ..
            } => {
                self.inbox_entries.remove(&(core_id, terminal_id));
                self.inbox.entries = self.inbox_entries.values().cloned().collect();
            }
            InboxStreamEvent::Resumed { .. } => {}
        }
    }

    /// The Remote machine that runs `core_id`. One that went offline is known by its machine alone,
    /// whose ID is also the ID of its core.
    fn machine_of_core(&self, core_id: &str) -> Option<&ProjectedMachineTargetInfo> {
        let listed = self
            .directory
            .iter()
            .flat_map(|directory| &directory.cores)
            .find(|core| core.core_id == core_id)
            .and_then(|core| core.machine.as_ref());
        listed
            .map(|machine| self.machines.get(&machine.id).unwrap_or(machine))
            .or_else(|| self.machines.get(core_id))
    }

    fn lists_core(&self, core_id: &str) -> bool {
        self.directory.as_ref().is_none_or(|directory| {
            directory.cores.iter().any(|core| core.core_id == core_id)
                || self.machines.contains_key(core_id)
        })
    }

    /// The layouts to list: the Computer's own, then each Remote machine's by name.
    fn target_layouts(&self, active: Option<&ActiveScene>) -> Vec<TargetLayout> {
        let front = active
            .filter(|active| active.environment_id == self.meta.environment_id)
            .map(|active| TargetLayout::from(&active.scene));
        let front_core = front.as_ref().map(|layout| layout.core_id.clone());
        let mut layouts: Vec<TargetLayout> = self
            .layouts
            .iter()
            .filter(|(core_id, _)| front_core.as_ref() != Some(core_id) && self.lists_core(core_id))
            .map(|(_, layout)| layout.clone())
            .chain(front)
            .collect();
        layouts.sort_by_cached_key(|layout| {
            (
                self.machine_of_core(&layout.core_id)
                    .map(|machine| machine.name.clone()),
                layout.core_id.clone(),
            )
        });
        layouts
    }

    /// Terminals by id. Terminal ids repeat across cores, so those of `scene_core_id` win.
    fn terminal_lookup(
        &self,
        scene_core_id: &str,
    ) -> BTreeMap<String, (&ProjectedCoreDirectoryInfo, &ProjectedTerminalInfo)> {
        let mut map = BTreeMap::new();
        if let Some(dir) = &self.directory {
            for core in &dir.cores {
                for term in &core.terminals {
                    if core.core_id == scene_core_id || !map.contains_key(&term.terminal_id) {
                        map.insert(term.terminal_id.clone(), (core, term));
                    }
                }
            }
        }
        map
    }
}

#[derive(Debug)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "projection-layer state feeding the UI slices: each flag mirrors one independent display fact (SIGO-1176 follow-up)"
)]
struct ProjectionState {
    window_title: String,
    active_environment_id: String,
    active_space_id: String,
    active_tab_id: String,
    active_pane_id: String,
    active_scene: Option<ActiveScene>,
    connection_state: String,
    reduced_motion: bool,
    signed_in: bool,
    theme_preference: ThemePreference,
    resolved_theme: ResolvedTheme,
    density: Density,
    inbox_collapsed: bool,
    group_collapsed_overrides: BTreeMap<String, bool>,
    computers: BTreeMap<String, ComputerRecord>,
    pane_runtime: BTreeMap<String, PaneRuntimeInput>,
    coalescer: MetadataCoalescer,
    hidden_bot_ids: BTreeSet<String>,
    workspaces: Vec<SidebarWorkspaceItemSlice>,
    explainer_available: bool,
    explainer_count: u32,
    explainer_has_unread: bool,
    web_palette_results: Vec<PaletteWebResultItem>,
    footer_attention_dot: bool,
}

impl Default for ProjectionState {
    fn default() -> Self {
        Self {
            window_title: String::from("Sigo"),
            active_environment_id: String::new(),
            active_space_id: String::new(),
            active_tab_id: String::new(),
            active_pane_id: String::new(),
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
            workspaces: Vec::new(),
            explainer_available: false,
            explainer_count: 0,
            explainer_has_unread: false,
            web_palette_results: Vec::new(),
            footer_attention_dot: false,
        }
    }
}

struct ProjectionInner {
    state: Mutex<ProjectionState>,
    window_chrome: SliceSlot<WindowChromeSlice>,
    sidebar_spaces: SliceSlot<SidebarSpacesSlice>,
    sidebar_bots: SliceSlot<SidebarBotsSlice>,
    sidebar_inbox: SliceSlot<SidebarInboxSlice>,
    tab_bar: SliceSlot<TabBarSlice>,
    pane_chromes: Mutex<BTreeMap<String, SliceSlot<PaneChromeSlice>>>,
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
                window_chrome: SliceSlot::new(WindowChromeSlice::default()),
                sidebar_spaces: SliceSlot::new(SidebarSpacesSlice::default()),
                sidebar_bots: SliceSlot::new(SidebarBotsSlice::default()),
                sidebar_inbox: SliceSlot::new(SidebarInboxSlice::default()),
                tab_bar: SliceSlot::new(TabBarSlice::default()),
                pane_chromes: Mutex::new(BTreeMap::new()),
                palette_index: SliceSlot::new(PaletteIndexSlice::default()),
            }),
        }
    }

    // ---- Slice subscriptions & current snapshots ----

    #[must_use]
    pub fn window_chrome(&self) -> WindowChromeSlice {
        self.inner.window_chrome.current()
    }

    #[must_use]
    pub fn subscribe_window_chrome(&self) -> SliceReceiver<WindowChromeSlice> {
        self.inner.window_chrome.subscribe()
    }

    #[must_use]
    pub fn window_chrome_notifications(&self) -> u64 {
        self.inner.window_chrome.notification_count()
    }

    #[must_use]
    pub fn sidebar_spaces(&self) -> SidebarSpacesSlice {
        self.inner.sidebar_spaces.current()
    }

    #[must_use]
    pub fn subscribe_sidebar_spaces(&self) -> SliceReceiver<SidebarSpacesSlice> {
        self.inner.sidebar_spaces.subscribe()
    }

    #[must_use]
    pub fn sidebar_spaces_notifications(&self) -> u64 {
        self.inner.sidebar_spaces.notification_count()
    }

    #[must_use]
    pub fn sidebar_bots(&self) -> SidebarBotsSlice {
        self.inner.sidebar_bots.current()
    }

    #[must_use]
    pub fn subscribe_sidebar_bots(&self) -> SliceReceiver<SidebarBotsSlice> {
        self.inner.sidebar_bots.subscribe()
    }

    #[must_use]
    pub fn sidebar_bots_notifications(&self) -> u64 {
        self.inner.sidebar_bots.notification_count()
    }

    /// Replaces the read-only Bot summaries for a Computer (sourced from `ListBots`/`StreamBots`).
    pub fn set_computer_bots(&self, environment_id: &str, bots: Vec<BotSummaryInfo>) {
        {
            let mut state = self.lock_state();
            let record = ensure_computer_record(&mut state, environment_id, environment_id);
            record.bots = bots;
        }
        self.recompute_all();
    }

    /// Replaces the Bot Inbox of a Computer (sourced from `GetBotInbox`).
    pub fn set_computer_bot_inbox(&self, environment_id: &str, inbox: BotInboxInfo) {
        {
            let mut state = self.lock_state();
            let record = ensure_computer_record(&mut state, environment_id, environment_id);
            record.bot_inbox = inbox.entries;
            record.local_tasks = inbox.local_tasks;
        }
        self.recompute_all();
    }

    /// Applies what changed in the Bot Inbox of a Computer (sourced from `StreamBots`).
    pub(crate) fn apply_bot_inbox_change(&self, environment_id: &str, change: BotInboxChangeInfo) {
        {
            let mut state = self.lock_state();
            let record = ensure_computer_record(&mut state, environment_id, environment_id);
            if let Some(local_tasks) = change.local_tasks {
                record.local_tasks = local_tasks;
            }
            if change.reset {
                record.bot_inbox = change.entries;
            } else {
                let gone: BTreeSet<&str> = change
                    .removed_task_ids
                    .iter()
                    .chain(change.entries.iter().map(|entry| &entry.task_id))
                    .map(String::as_str)
                    .collect();
                record
                    .bot_inbox
                    .retain(|entry| !gone.contains(entry.task_id.as_str()));
                record.bot_inbox.extend(change.entries);
                record.bot_inbox.sort_by(|a, b| {
                    bot_inbox_rank(&a.inbox_group)
                        .cmp(&bot_inbox_rank(&b.inbox_group))
                        .then(b.updated_at.cmp(&a.updated_at))
                        .then(b.task_number.cmp(&a.task_number))
                });
            }
        }
        self.recompute_all();
    }

    pub(crate) fn set_feature_problem(
        &self,
        environment_id: &str,
        feature: Feature,
        problem: Option<FeatureProblem>,
    ) {
        {
            let mut state = self.lock_state();
            let record = ensure_computer_record(&mut state, environment_id, environment_id);
            let previous = match problem {
                Some(problem) => record.problems.insert(feature, problem),
                None => record.problems.remove(&feature),
            };
            if previous == problem {
                return;
            }
        }
        self.recompute_all();
    }

    /// Display name of a Bot, or `None` when its Computer has not listed it.
    #[must_use]
    pub fn bot_name(&self, environment_id: &str, bot_id: &str) -> Option<String> {
        self.lock_state()
            .computers
            .get(environment_id)?
            .bots
            .iter()
            .find(|bot| bot.id == bot_id)
            .map(|bot| bot.name.clone())
    }

    /// Replaces the Bots that the sidebar leaves out. Search still finds them.
    pub fn set_hidden_bot_ids(&self, bot_ids: BTreeSet<String>) {
        {
            let mut state = self.lock_state();
            state.hidden_bot_ids = bot_ids;
        }
        self.recompute_all();
    }

    /// Replaces the Workspaces summary list sourced from `sigo-service-client`.
    pub fn set_workspaces(&self, workspaces: Vec<SidebarWorkspaceItemSlice>) {
        {
            let mut state = self.lock_state();
            state.workspaces = workspaces;
        }
        self.recompute_all();
    }

    /// Updates the Explainers sidebar entry summary pushed from the Web SPA over
    /// `sigo.desktop_bridge.v1`.
    pub fn set_explainer_summary(&self, available: bool, count: u32, has_unread: bool) {
        {
            let mut state = self.lock_state();
            state.explainer_available = available;
            state.explainer_count = if available { count } else { 0 };
            state.explainer_has_unread = available && has_unread;
        }
        self.recompute_all();
    }

    /// Clears Web-bridge-sourced summaries (e.g. before SPA is ready or on sign-out).
    pub fn reset_web_bridge_summaries(&self) {
        {
            let mut state = self.lock_state();
            state.explainer_available = false;
            state.explainer_count = 0;
            state.explainer_has_unread = false;
            state.web_palette_results.clear();
        }
        self.recompute_all();
    }

    /// Replaces Web-owned Command palette search results returned over `sigo.desktop_bridge.v1`.
    pub fn set_web_palette_results(&self, items: Vec<PaletteWebResultItem>) {
        {
            let mut state = self.lock_state();
            state.web_palette_results = items;
        }
        self.recompute_all();
    }

    /// Updates the footer Settings attention red dot (degraded module or pending device approval).
    pub fn set_footer_attention_dot(&self, attention: bool) {
        {
            let mut state = self.lock_state();
            state.footer_attention_dot = attention;
        }
        self.recompute_all();
    }

    #[must_use]
    pub fn sidebar_inbox(&self) -> SidebarInboxSlice {
        self.inner.sidebar_inbox.current()
    }

    #[must_use]
    pub fn subscribe_sidebar_inbox(&self) -> SliceReceiver<SidebarInboxSlice> {
        self.inner.sidebar_inbox.subscribe()
    }

    #[must_use]
    pub fn sidebar_inbox_notifications(&self) -> u64 {
        self.inner.sidebar_inbox.notification_count()
    }

    #[must_use]
    pub fn tab_bar(&self) -> TabBarSlice {
        self.inner.tab_bar.current()
    }

    #[must_use]
    pub fn subscribe_tab_bar(&self) -> SliceReceiver<TabBarSlice> {
        self.inner.tab_bar.subscribe()
    }

    #[must_use]
    pub fn tab_bar_notifications(&self) -> u64 {
        self.inner.tab_bar.notification_count()
    }

    #[must_use]
    pub fn pane_chrome(&self, pane_id: &str) -> PaneChromeSlice {
        let mut guard = self
            .inner
            .pane_chromes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard
            .entry(pane_id.to_owned())
            .or_insert_with(|| {
                SliceSlot::new(PaneChromeSlice {
                    pane_id: pane_id.to_owned(),
                    ..PaneChromeSlice::default()
                })
            })
            .current()
    }

    #[must_use]
    pub fn subscribe_pane_chrome(&self, pane_id: &str) -> SliceReceiver<PaneChromeSlice> {
        let mut guard = self
            .inner
            .pane_chromes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard
            .entry(pane_id.to_owned())
            .or_insert_with(|| {
                SliceSlot::new(PaneChromeSlice {
                    pane_id: pane_id.to_owned(),
                    ..PaneChromeSlice::default()
                })
            })
            .subscribe()
    }

    #[must_use]
    pub fn pane_chrome_notifications(&self, pane_id: &str) -> u64 {
        let guard = self
            .inner
            .pane_chromes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.get(pane_id).map_or(0, SliceSlot::notification_count)
    }

    #[must_use]
    pub fn palette_index(&self) -> PaletteIndexSlice {
        self.inner.palette_index.current()
    }

    /// Queries the unified Rust palette index with cross-type ranking, sectioning, highlight
    /// spans, and scope projection (`SIGO-1109`).
    #[must_use]
    pub fn query_palette(
        &self,
        request: &crate::palette::PaletteQueryRequest,
    ) -> crate::palette::PaletteQueryResult {
        let index = self.inner.palette_index.current();
        crate::palette::query_palette(&index, request)
    }

    #[must_use]
    pub fn subscribe_palette_index(&self) -> SliceReceiver<PaletteIndexSlice> {
        self.inner.palette_index.subscribe()
    }

    #[must_use]
    pub fn palette_index_notifications(&self) -> u64 {
        self.inner.palette_index.notification_count()
    }

    // ---- State mutation APIs ----

    /// Updates shell-level connection, auth, and reduced-motion flags.
    pub fn set_shell_flags(
        &self,
        connection_state: impl Into<String>,
        signed_in: bool,
        reduced_motion: bool,
    ) {
        {
            let mut state = self.lock_state();
            state.connection_state = connection_state.into();
            state.signed_in = signed_in;
            state.reduced_motion = reduced_motion;
        }
        self.recompute_all();
    }

    /// Updates shell appearance projected from the native appearance owner (no WebView needed).
    ///
    /// Invalid preference/density values keep the current value and invalid resolved themes fall
    /// back to dark so malformed input never produces an illegal shell state.
    pub fn set_appearance(&self, theme_preference: &str, resolved_theme: &str, density: &str) {
        {
            let mut state = self.lock_state();
            if let Some(preference) = ThemePreference::parse(theme_preference) {
                state.theme_preference = preference;
            }
            state.resolved_theme = ResolvedTheme::parse(resolved_theme).unwrap_or_default();
            if let Some(next_density) = Density::parse(density) {
                state.density = next_density;
            }
        }
        self.recompute_all();
    }

    /// Sets the active Environment / Space / Tab / Pane focus selection.
    pub fn set_active_selection(
        &self,
        environment_id: impl Into<String>,
        space_id: impl Into<String>,
        tab_id: impl Into<String>,
        pane_id: impl Into<String>,
    ) {
        {
            let mut state = self.lock_state();
            state.active_environment_id = environment_id.into();
            state.active_space_id = space_id.into();
            state.active_tab_id = tab_id.into();
            state.active_pane_id = pane_id.into();
        }
        self.recompute_all();
    }

    /// Updates whether the sidebar Inbox section is collapsed.
    pub fn set_inbox_collapsed(&self, collapsed: bool) {
        {
            let mut state = self.lock_state();
            state.inbox_collapsed = collapsed;
        }
        self.recompute_all();
    }

    /// Overrides the collapsed state of a specific Inbox group (e.g. `"Snoozed"`).
    pub fn set_inbox_group_collapsed(&self, group: impl Into<String>, collapsed: bool) {
        {
            let mut state = self.lock_state();
            state
                .group_collapsed_overrides
                .insert(group.into(), collapsed);
        }
        self.recompute_all();
    }

    /// Inserts or updates metadata for one Computer, preserving existing directory, layout, and
    /// Inbox snapshots.
    pub fn upsert_computer(&self, meta: ComputerMetadataInput) {
        {
            let mut state = self.lock_state();
            let env_id = meta.environment_id.clone();
            if state.active_environment_id.is_empty() && meta.is_self {
                state.active_environment_id.clone_from(&env_id);
            }
            if let Some(existing) = state.computers.get_mut(&env_id) {
                existing.meta = meta;
                existing.meta_before_offline = None;
            } else {
                state.computers.insert(env_id, ComputerRecord::new(meta));
            }
        }
        self.recompute_all();
    }

    /// Forgets a Computer that left the account, with its Spaces, Inbox and Bots.
    pub fn remove_computer(&self, environment_id: &str) {
        if self.lock_state().computers.remove(environment_id).is_some() {
            self.recompute_all();
        }
    }

    /// Marks a Computer offline while preserving its last Inbox and layout snapshots.
    pub fn set_computer_offline(&self, environment_id: &str, offline: ComputerOfflineState) {
        {
            let mut state = self.lock_state();
            if let Some(record) = state.computers.get_mut(environment_id) {
                record.mark_offline(offline);
            }
        }
        self.recompute_all();
    }

    /// Returns the online Computer `environment_id`s that keep an Inbox stream subscription.
    #[must_use]
    pub fn inbox_subscription_targets(&self) -> Vec<String> {
        let state = self.lock_state();
        ordered_computer_ids(&state)
            .into_iter()
            .filter(|env_id| state.computers.get(env_id).is_some_and(|c| c.meta.online))
            .collect()
    }

    /// Applies a full directory snapshot for `environment_id`.
    pub fn set_directory(&self, environment_id: &str, directory: EnvironmentDirectoryInfo) {
        {
            let mut state = self.lock_state();
            let record = ensure_computer_record(&mut state, environment_id, &directory.name);
            record.apply_directory_snapshot(directory);
        }
        self.recompute_all();
    }

    /// Applies one incremental `EnvironmentStreamEvent` for `environment_id`.
    pub fn apply_directory_event(&self, environment_id: &str, event: EnvironmentStreamEvent) {
        {
            let mut state = self.lock_state();
            let record = ensure_computer_record(&mut state, environment_id, environment_id);
            record.apply_directory_event(event);
        }
        self.recompute_all();
    }

    /// Puts `scene` of `environment_id` in front. Spaces of every other target stay listed.
    pub fn set_active_scene(&self, environment_id: &str, scene: LayoutSceneView) {
        {
            let mut state = self.lock_state();
            environment_id.clone_into(&mut state.active_environment_id);
            state.active_space_id = scene.active_space_id.clone().unwrap_or_default();
            state.active_tab_id = scene.active_tab_id.clone().unwrap_or_default();
            state.active_pane_id = scene.focused_pane_id.clone().unwrap_or_default();
            ensure_computer_record(&mut state, environment_id, environment_id)
                .layouts
                .entry(scene.core_id.clone())
                .or_insert_with(|| TargetLayout::from(&scene));
            state.active_scene = Some(ActiveScene {
                environment_id: environment_id.to_owned(),
                scene,
            });
        }
        self.recompute_all();
    }

    /// Records the layout of one core of `environment_id`, whichever target is in front.
    pub fn set_core_layout(&self, environment_id: &str, layout: &CoreLayout) {
        let next = TargetLayout::from(layout);
        {
            let mut state = self.lock_state();
            let layouts =
                &mut ensure_computer_record(&mut state, environment_id, environment_id).layouts;
            if layouts.get(&next.core_id) == Some(&next) {
                return;
            }
            layouts.insert(next.core_id.clone(), next);
        }
        self.recompute_all();
    }

    /// The cores of `environment_id` that a layout stream can reach now.
    #[must_use]
    pub fn reachable_cores(&self, environment_id: &str) -> BTreeSet<String> {
        let state = self.lock_state();
        let Some(record) = state.computers.get(environment_id) else {
            return BTreeSet::new();
        };
        record
            .directory
            .iter()
            .flat_map(|directory| &directory.cores)
            .map(|core| core.core_id.as_str())
            .filter(|core_id| record.machine_of_core(core_id).is_none_or(machine_online))
            .map(str::to_owned)
            .collect()
    }

    /// Applies a full `InboxSnapshotInfo` for `environment_id`.
    pub fn set_inbox_snapshot(&self, environment_id: &str, snapshot: InboxSnapshotInfo) {
        {
            let mut state = self.lock_state();
            let record = ensure_computer_record(&mut state, environment_id, environment_id);
            record.apply_inbox_snapshot(snapshot);
        }
        self.recompute_all();
    }

    /// The Inbox entry of an agent, on whichever Computer runs it.
    #[must_use]
    pub fn inbox_entry(&self, target: &TerminalTarget) -> Option<InboxEntryDetail> {
        let key = (target.core_id.clone(), target.terminal_id.clone());
        let state = self.lock_state();
        let record = state.computers.get(&target.environment_id)?;
        record.inbox_entries.get(&key).cloned()
    }

    /// Shows a mark the Host accepted for `turn`, before its stream says so.
    pub fn mark_inbox_entry(
        &self,
        target: &TerminalTarget,
        turn: u64,
        action: InboxMarkActionKind,
    ) {
        let key = (target.core_id.clone(), target.terminal_id.clone());
        if let Some(record) = self.lock_state().computers.get_mut(&target.environment_id) {
            record.mark_inbox_entry(&key, turn, action);
        }
        self.recompute_all();
    }

    /// Applies one incremental `InboxStreamEvent` for `environment_id`.
    pub fn apply_inbox_event(&self, environment_id: &str, event: InboxStreamEvent) {
        {
            let mut state = self.lock_state();
            let record = ensure_computer_record(&mut state, environment_id, environment_id);
            record.apply_inbox_event(event);
        }
        self.recompute_all();
    }

    /// Updates runtime presentation metadata for one pane (`cols`, `rows`, `control_state`,
    /// `other_holder`, `viewers`, `viewer_presence`, etc.).
    pub fn set_pane_runtime(&self, pane_id: impl Into<String>, runtime: PaneRuntimeInput) {
        {
            let mut state = self.lock_state();
            state.pane_runtime.insert(pane_id.into(), runtime);
        }
        self.recompute_all();
    }

    /// Pushes an output-driven terminal title update for `pane_id`, coalesced at 50ms.
    pub fn push_pane_title(&self, pane_id: &str, title: String, now_ms: u64) -> bool {
        let changed = {
            let mut state = self.lock_state();
            state.coalescer.push_title(pane_id, title, now_ms)
        };
        if changed {
            self.recompute_all();
        }
        changed
    }

    /// Pushes a terminal `cwd` update for `pane_id`, frame-coalesced at 16ms.
    pub fn push_pane_cwd(&self, pane_id: &str, cwd: Option<String>, now_ms: u64) -> bool {
        let changed = {
            let mut state = self.lock_state();
            state.coalescer.push_cwd(pane_id, cwd, now_ms)
        };
        if changed {
            self.recompute_all();
        }
        changed
    }

    /// Pushes a terminal `progress` update for `pane_id`, frame-coalesced at 16ms.
    pub fn push_pane_progress(&self, pane_id: &str, progress: Option<u32>, now_ms: u64) -> bool {
        let changed = {
            let mut state = self.lock_state();
            state.coalescer.push_progress(pane_id, progress, now_ms)
        };
        if changed {
            self.recompute_all();
        }
        changed
    }

    /// Flushes any due coalesced title/cwd/progress values at `now_ms`, and ends operation
    /// approvals whose time ran out.
    pub fn flush_coalesced(&self, now_ms: u64) -> Vec<String> {
        let (changed_panes, expired) = {
            let mut state = self.lock_state();
            let mut expired = false;
            for record in state.computers.values_mut() {
                expired |= record.expire_approvals(now_ms);
            }
            (state.coalescer.flush_due(now_ms), expired)
        };
        if expired || !changed_panes.is_empty() {
            self.recompute_all();
        }
        changed_panes
    }

    /// Consumes an environment directory stream port until clean completion, cancellation, or error.
    pub async fn ingest_directory_stream<P: ShellEnvironmentStreamPort>(
        &self,
        environment_id: &str,
        stream: &mut P,
        cancel: CancellationToken,
    ) -> Result<(), ShellClientError> {
        loop {
            let next = tokio::select! {
                () = cancel.cancelled() => {
                    stream.close();
                    return Ok(());
                }
                res = stream.next_event() => res?,
            };
            match next {
                Some(event) => self.apply_directory_event(environment_id, event),
                None => return Ok(()),
            }
        }
    }

    /// Consumes an Inbox stream port until clean completion or error. Dropping the future ends it.
    ///
    /// If the Secure channel is lost, the Computer is marked offline while preserving its last
    /// Inbox snapshot. A failed call says nothing about the Computer and leaves it online. The next stream that delivers an event ends that offline state:
    /// a reconnect on the same Environment client publishes no new Computer metadata.
    pub async fn ingest_inbox_stream<P: ShellInboxStreamPort>(
        &self,
        environment_id: &str,
        stream: &mut P,
    ) -> Result<(), ShellClientError> {
        loop {
            match stream.next_event().await {
                Ok(Some(event)) => {
                    self.apply_inbox_event(environment_id, event);
                }
                Ok(None) => return Ok(()),
                Err(err) => {
                    if err.as_call().is_some() {
                        return Err(ShellClientError::Environment(err));
                    }
                    if let Some(record) = self.lock_state().computers.get_mut(environment_id) {
                        record.mark_offline(ComputerOfflineState {
                            status_message: err.to_string(),
                            last_seen_at_ms: None,
                        });
                    }
                    self.recompute_all();
                    return Err(ShellClientError::Environment(err));
                }
            }
        }
    }

    // ---- Projection computation ----

    fn lock_state(&self) -> std::sync::MutexGuard<'_, ProjectionState> {
        self.inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn recompute_all(&self) {
        let state = self.lock_state();

        // 1. Build per-computer Space display names, terminal -> space maps, and SidebarSpacesSlice.
        let mut space_name_maps: BTreeMap<String, BTreeMap<(String, String), String>> =
            BTreeMap::new();
        let mut computer_groups: Vec<ComputerGroupSlice> = Vec::new();
        let mut palette_computers: Vec<PaletteComputerItem> = Vec::new();
        let mut palette_spaces: Vec<PaletteSpaceItem> = Vec::new();
        let mut palette_terminals: Vec<PaletteTerminalItem> = Vec::new();

        let ordered_all_ids = ordered_computer_ids(&state);
        for env_id in &ordered_all_ids {
            let Some(record) = state.computers.get(env_id) else {
                continue;
            };
            let grouped = project_computer_spaces(record, &state);
            space_name_maps.insert(
                env_id.clone(),
                grouped
                    .places
                    .iter()
                    .map(|(terminal, place)| (terminal.clone(), place.space_name.clone()))
                    .collect(),
            );

            palette_computers.push(PaletteComputerItem {
                environment_id: record.meta.environment_id.clone(),
                name: record.meta.name.clone(),
                is_self: record.meta.is_self,
                status: record.meta.status.clone(),
                online: record.meta.online,
                last_seen_at_ms: record.meta.last_seen_at_ms,
                latency_ms: record.meta.latency_ms,
            });

            for space in &grouped.spaces {
                palette_spaces.push(PaletteSpaceItem {
                    environment_id: env_id.clone(),
                    core_id: space.core_id.clone(),
                    computer_name: record.meta.name.clone(),
                    machine_name: space.machine_name.clone(),
                    space_id: space.space_id.clone(),
                    display_name: space.display_name.clone(),
                    branch: space.branch.clone(),
                    nested: space.nested,
                    parent_space_id: space.parent_space_id.clone(),
                    folder: space.folder.clone(),
                });
            }

            // Index terminals from directory + layout for Command palette.
            if let Some(dir) = &record.directory {
                for core in &dir.cores {
                    let is_remote = core.machine.is_some();
                    let machine_name = core.machine.as_ref().map(|m| m.name.clone());
                    for term in &core.terminals {
                        // Scratch terminals never appear in the Command palette terminal list
                        // (Decision 0113); only explicit `Open as pane` turns them into normal panes.
                        if term.scratch.is_some() {
                            continue;
                        }
                        let place = grouped
                            .places
                            .get(&(core.core_id.clone(), term.terminal_id.clone()));
                        let agent_state = agent_state_for_terminal(
                            &record.inbox_entries,
                            &core.core_id,
                            &term.terminal_id,
                        );
                        palette_terminals.push(PaletteTerminalItem {
                            environment_id: env_id.clone(),
                            computer_name: record.meta.name.clone(),
                            core_id: core.core_id.clone(),
                            terminal_id: term.terminal_id.clone(),
                            pane_id: place.map(|place| place.pane_id.clone()),
                            space_id: place.map(|place| place.space_id.clone()),
                            space_name: place.map(|place| place.space_name.clone()),
                            // As its pane and the sidebar name it, so a person finds what they see.
                            title: place
                                .and_then(|place| place.given_name.clone())
                                .unwrap_or_else(|| {
                                    non_empty_title(
                                        &term.title,
                                        term.name.as_deref(),
                                        &term.terminal_id,
                                    )
                                }),
                            program_key: term.program.as_ref().map(|p| p.key.clone()),
                            program_name: term.program.as_ref().map(|p| p.name.clone()),
                            is_agent: term.program.as_ref().is_some_and(|p| p.agent),
                            agent_state,
                            is_remote_machine: is_remote,
                            machine_name: machine_name.clone(),
                        });
                    }
                }
            }

            let remote_machines = project_remote_machines(record, &grouped.spaces);
            computer_groups.push(ComputerGroupSlice {
                environment_id: record.meta.environment_id.clone(),
                name: record.meta.name.clone(),
                is_self: record.meta.is_self,
                status: record.meta.status.clone(),
                online: record.meta.online,
                service_online: record.meta.service_online,
                last_seen_at_ms: record.meta.last_seen_at_ms,
                latency_ms: record.meta.latency_ms,
                status_message: record.meta.status_message.clone(),
                can_create: record.meta.can_create,
                can_remove: record.meta.can_remove,
                freshness: record.freshness.label().to_owned(),
                spaces: grouped.spaces,
                remote_machines,
            });
        }

        let sidebar_spaces_slice = SidebarSpacesSlice {
            signed_in: state.signed_in,
            active_environment_id: state.active_environment_id.clone(),
            active_core_id: state
                .active_scene
                .as_ref()
                .map(|active| active.scene.core_id.clone())
                .unwrap_or_default(),
            active_space_id: state.active_space_id.clone(),
            computers: computer_groups,
        };

        // 2. Build the unified SidebarInboxSlice across all Computers (online + offline preserved).
        let empty_map = BTreeMap::new();
        let inbox_sources: Vec<ComputerInboxSource<'_>> = ordered_all_ids
            .iter()
            .filter_map(|env_id| {
                let record = state.computers.get(env_id)?;
                let space_names = space_name_maps.get(env_id).unwrap_or(&empty_map);
                Some(ComputerInboxSource {
                    environment_id: env_id.as_str(),
                    computer_name: record.meta.name.as_str(),
                    offline: !record.meta.online,
                    snapshot: &record.inbox,
                    bot_tasks: if state.signed_in {
                        &record.bot_inbox
                    } else {
                        &[]
                    },
                    local_tasks: if state.signed_in {
                        &record.local_tasks
                    } else {
                        &[]
                    },
                    bots: &record.bots,
                    space_names_by_terminal: space_names,
                })
            })
            .collect();

        let any_connected =
            inbox_sources.iter().any(|s| !s.offline) || state.connection_state == "connected";
        let mut inbox_slice = project_unified_inbox(
            &inbox_sources,
            &InboxProjectionOptions {
                connected: any_connected,
                inbox_collapsed: state.inbox_collapsed,
                group_collapsed_overrides: state.group_collapsed_overrides.clone(),
            },
        );

        inbox_slice.problem = own_problem(&state, Feature::Inbox);

        // Build SidebarBotsSlice and palette Bots/Workspaces entries (independent of sigo.webview).
        let (sidebar_bots_slice, palette_bots, palette_workspaces) =
            project_sidebar_bots(&state, &ordered_all_ids);

        let palette_inbox: Vec<PaletteInboxItem> = inbox_slice
            .entries
            .iter()
            .map(|e| PaletteInboxItem {
                target: e.target.clone(),
                computer_name: e.computer_name.clone(),
                computer_offline: e.computer_offline,
                group: e.group.clone(),
                state: e.state.clone(),
                title: e.title.clone(),
                agent: e.agent.clone(),
                space_name: e.space_name.clone(),
            })
            .collect();

        // 3. Build PaneChromeSlices and WindowChromeSlice for the active Environment.
        let active_record = state.computers.get(&state.active_environment_id);
        let active_computer_name = active_record
            .map(|r| r.meta.name.clone())
            .unwrap_or_default();
        let active_freshness =
            active_record.map_or_else(|| String::from("fresh"), |r| r.freshness.label().to_owned());
        let active_space_name = sidebar_spaces_slice
            .computers
            .iter()
            .flat_map(|computer| &computer.spaces)
            .find(|space| space.active)
            .map(|space| space.display_name.clone())
            .unwrap_or_default();

        let (active_tab_id, mut tab_bar_slice, pane_slices, active_viewer_presence) =
            project_active_tab_and_panes(active_record, &state);
        tab_bar_slice.space_name = sidebar_spaces_slice
            .computers
            .iter()
            .flat_map(|computer| &computer.spaces)
            .find(|space| {
                space.environment_id == tab_bar_slice.environment_id
                    && space.core_id == tab_bar_slice.core_id
                    && space.space_id == tab_bar_slice.space_id
            })
            .map(|space| space.display_name.clone())
            .unwrap_or_default();

        let window_chrome_slice = WindowChromeSlice {
            window_title: state.window_title.clone(),
            active_environment_id: state.active_environment_id.clone(),
            active_computer_name,
            active_space_id: state.active_space_id.clone(),
            active_space_name,
            active_tab_id,
            active_pane_id: state.active_pane_id.clone(),
            connection_state: state.connection_state.clone(),
            directory_freshness: active_freshness,
            viewer_presence: active_viewer_presence,
            reduced_motion: state.reduced_motion,
            signed_in: state.signed_in,
            theme_preference: state.theme_preference,
            theme: state.resolved_theme,
            density: state.density,
        };

        let palette_slice = PaletteIndexSlice {
            computers: palette_computers,
            spaces: palette_spaces,
            terminals: palette_terminals,
            inbox: palette_inbox,
            bots: palette_bots,
            workspaces: palette_workspaces,
            web_results: state.web_palette_results.clone(),
        };

        // Release `state` lock before publishing to `SliceSlot`s.
        drop(state);

        self.inner.window_chrome.publish(window_chrome_slice);
        self.inner.sidebar_spaces.publish(sidebar_spaces_slice);
        self.inner.sidebar_bots.publish(sidebar_bots_slice);
        self.inner.sidebar_inbox.publish(inbox_slice);
        self.inner.tab_bar.publish(tab_bar_slice);
        self.inner.palette_index.publish(palette_slice);

        let mut pane_slots = self
            .inner
            .pane_chromes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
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
    environment_id: &str,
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

fn ordered_computer_ids(state: &ProjectionState) -> Vec<String> {
    let mut ids: Vec<String> = state.computers.keys().cloned().collect();
    ids.sort_by(|a, b| {
        let ra = state.computers.get(a);
        let rb = state.computers.get(b);
        let a_self = ra.is_some_and(|r| r.meta.is_self);
        let b_self = rb.is_some_and(|r| r.meta.is_self);
        b_self
            .cmp(&a_self)
            .then_with(|| {
                let na = ra.map_or("", |r| r.meta.name.as_str());
                let nb = rb.map_or("", |r| r.meta.name.as_str());
                na.cmp(nb)
            })
            .then_with(|| a.cmp(b))
    });
    ids
}

/// Where a terminal is in the layout of its target.
struct TerminalPlace {
    space_id: String,
    space_name: String,
    pane_id: String,
    given_name: Option<String>,
}

#[derive(Default)]
struct ProjectedSpaces {
    spaces: Vec<SidebarSpaceSlice>,
    /// By `(core_id, terminal_id)`.
    places: BTreeMap<(String, String), TerminalPlace>,
}

fn project_computer_spaces(record: &ComputerRecord, state: &ProjectionState) -> ProjectedSpaces {
    let mut projected = ProjectedSpaces::default();
    for layout in record.target_layouts(state.active_scene.as_ref()) {
        project_target_spaces(record, &layout, state, &mut projected);
    }
    projected
}

fn project_target_spaces(
    record: &ComputerRecord,
    layout: &TargetLayout,
    state: &ProjectionState,
    projected: &mut ProjectedSpaces,
) {
    let grouped = group_spaces_by_worktree(
        &layout.spaces,
        &layout.repositories,
        &layout.places,
        layout.home.as_deref(),
    );
    let space_by_id: BTreeMap<&str, &SpaceModel> =
        layout.spaces.iter().map(|s| (s.id.as_str(), s)).collect();
    let terminal_lookup = record.terminal_lookup(&layout.core_id);
    let machine = record.machine_of_core(&layout.core_id);
    let in_front = state.active_scene.as_ref().is_some_and(|active| {
        active.environment_id == record.meta.environment_id
            && active.scene.core_id == layout.core_id
    });

    for entry in grouped {
        let space_model = space_by_id.get(entry.space_id.as_str()).copied();
        let tab_count = space_model.map_or(0, |s| u32::try_from(s.tabs.len()).unwrap_or(u32::MAX));
        let folder = space_model
            .and_then(|s| s.folder.clone())
            .unwrap_or_default();

        let mut highest_agent: Option<String> = None;
        let mut terminals = Vec::new();
        if let Some(space) = space_model {
            for tab in &space.tabs {
                let panes = tab.panes();
                for pane in &panes {
                    if let Some(tid) = pane.terminal_id() {
                        let listed = terminal_lookup.get(tid);
                        let core_id = listed
                            .map_or(layout.core_id.as_str(), |(core, _)| core.core_id.as_str());
                        let program = listed.and_then(|(_, term)| term.program.as_ref());
                        let given = given_name(tab, &panes, pane, program);
                        projected.places.insert(
                            (core_id.to_owned(), tid.to_owned()),
                            TerminalPlace {
                                space_id: entry.space_id.clone(),
                                space_name: entry.display_name.clone(),
                                pane_id: pane.id.clone(),
                                given_name: given.map(str::to_owned),
                            },
                        );
                        let state_from_inbox =
                            agent_state_for_terminal(&record.inbox_entries, &layout.core_id, tid);
                        terminals.extend(listed.and_then(|(core, term)| {
                            sidebar_terminal(core, term, given, state_from_inbox.is_some())
                        }));
                        highest_agent =
                            higher_agent_state(highest_agent, state_from_inbox.as_deref());
                    }
                }
            }
        }

        let (branch, is_default_branch, behind, linked, checkout_path) = match entry.worktree {
            Some(wt) => (
                wt.branch,
                wt.is_default_branch,
                wt.behind,
                wt.linked,
                Some(wt.checkout_path),
            ),
            None => (None, false, None, false, None),
        };

        projected.spaces.push(SidebarSpaceSlice {
            environment_id: record.meta.environment_id.clone(),
            core_id: layout.core_id.clone(),
            space_id: entry.space_id.clone(),
            display_name: entry.display_name,
            nested: entry.nested,
            parent_space_id: entry.parent_space_id,
            branch,
            is_default_branch,
            behind,
            linked,
            highest_agent_state: highest_agent,
            tab_count,
            active: in_front && entry.space_id == state.active_space_id,
            folder,
            checkout_path,
            is_remote_machine: machine.is_some(),
            machine_name: machine.map(|machine| machine.name.clone()),
            online: record.meta.online && machine.is_none_or(machine_online),
            terminals,
        });
    }
}

fn machine_online(machine: &ProjectedMachineTargetInfo) -> bool {
    matches!(
        machine.state.as_str(),
        "connected" | "online" | "ready" | "live"
    )
}

/// A name that a person gave. A new agent is named after its program, which is no name: as in its
/// tab, its live title says more.
fn chosen_name<'a>(
    name: Option<&'a str>,
    program: Option<&ProjectedTerminalProgramInfo>,
) -> Option<&'a str> {
    name.map(str::trim)
        .filter(|name| !name.is_empty())
        .filter(|name| !program.is_some_and(|p| p.agent && p.name == *name))
}

/// The name a person gave a terminal: that of its pane, else that of its tab when it is alone there.
fn given_name<'a>(
    tab: &'a TabModel,
    panes: &[&PaneNode],
    pane: &'a PaneNode,
    program: Option<&ProjectedTerminalProgramInfo>,
) -> Option<&'a str> {
    chosen_name(pane.title.as_deref(), program)
        .or_else(|| chosen_name(tab.name.as_deref(), program).filter(|_| panes.len() == 1))
}

/// A terminal of a Space. It rests unless it is an agent or runs something other than its shell.
fn sidebar_terminal(
    core: &ProjectedCoreDirectoryInfo,
    term: &ProjectedTerminalInfo,
    given_name: Option<&str>,
    in_inbox: bool,
) -> Option<SidebarTerminalSlice> {
    let program = term.program.as_ref();
    let is_agent = in_inbox || program.is_some_and(|p| p.agent);
    let running = term.state == "live" && program.is_some_and(|p| p.key != "shell");
    if term.scratch.is_some() {
        return None;
    }
    let title = given_name.map_or_else(
        || non_empty_title(&term.title, term.name.as_deref(), &term.terminal_id),
        str::to_owned,
    );
    Some(SidebarTerminalSlice {
        core_id: core.core_id.clone(),
        terminal_id: term.terminal_id.clone(),
        title,
        given_name: given_name.map(str::to_owned),
        program_key: program.map(|p| p.key.clone()).unwrap_or_default(),
        is_agent,
        resting: !(is_agent || running),
    })
}

fn project_remote_machines(
    record: &ComputerRecord,
    spaces: &[SidebarSpaceSlice],
) -> Vec<RemoteMachineGroupSlice> {
    let mut space_counts: BTreeMap<&str, u32> = BTreeMap::new();
    for space in spaces {
        if let Some(machine) = record.machine_of_core(&space.core_id) {
            *space_counts.entry(&machine.id).or_insert(0) += 1;
        }
    }
    let mut terminal_counts: BTreeMap<String, u32> = BTreeMap::new();
    if let Some(dir) = &record.directory {
        for core in &dir.cores {
            if let Some(machine) = &core.machine {
                *terminal_counts.entry(machine.id.clone()).or_insert(0) +=
                    u32::try_from(core.terminals.len()).unwrap_or(u32::MAX);
            }
        }
    }

    let mut out: Vec<RemoteMachineGroupSlice> = record
        .machines
        .values()
        .map(|machine| {
            let freshness = machine
                .freshness
                .unwrap_or(record.freshness)
                .label()
                .to_owned();
            RemoteMachineGroupSlice {
                environment_id: record.meta.environment_id.clone(),
                id: machine.id.clone(),
                name: machine.name.clone(),
                state: machine.state.clone(),
                why: machine.why.clone(),
                host: machine.host.clone(),
                online: machine_online(machine),
                freshness,
                terminal_count: terminal_counts.get(&machine.id).copied().unwrap_or(0),
                space_count: space_counts.get(machine.id.as_str()).copied().unwrap_or(0),
                since_ms: machine.since_ms,
            }
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));
    out
}

fn non_empty_title(title: &str, name: Option<&str>, fallback: &str) -> String {
    let trimmed = title.trim();
    if !trimmed.is_empty() {
        return trimmed.to_owned();
    }
    if let Some(n) = name.map(str::trim).filter(|s| !s.is_empty()) {
        return n.to_owned();
    }
    fallback.to_owned()
}

/// The active tab, the tabs of the active Space (`space_name` is left to the caller), every pane
/// in them, and who else watches the active tab.
fn project_active_tab_and_panes(
    active_record: Option<&ComputerRecord>,
    state: &ProjectionState,
) -> (
    String,
    TabBarSlice,
    BTreeMap<String, PaneChromeSlice>,
    String,
) {
    let mut tab_bar = TabBarSlice::default();
    let Some(record) = active_record else {
        return (String::new(), tab_bar, BTreeMap::new(), String::new());
    };
    tab_bar
        .environment_id
        .clone_from(&record.meta.environment_id);
    let Some(layout) = state
        .active_scene
        .as_ref()
        .filter(|active| active.environment_id == record.meta.environment_id)
        .map(|active| &active.scene)
    else {
        tab_bar.space_id.clone_from(&state.active_space_id);
        return (
            state.active_tab_id.clone(),
            tab_bar,
            BTreeMap::new(),
            String::new(),
        );
    };

    tab_bar.core_id.clone_from(&layout.core_id);

    let term_lookup = record.terminal_lookup(&layout.core_id);
    let active_space = layout
        .model
        .spaces
        .iter()
        .find(|s| s.id == state.active_space_id)
        .or_else(|| layout.model.spaces.first());

    let Some(space) = active_space else {
        return (String::new(), tab_bar, BTreeMap::new(), String::new());
    };
    tab_bar.space_id.clone_from(&space.id);

    let active_tab_id = if !state.active_tab_id.is_empty()
        && space.tabs.iter().any(|t| t.id == state.active_tab_id)
    {
        state.active_tab_id.clone()
    } else {
        space.tabs.first().map(|t| t.id.clone()).unwrap_or_default()
    };

    let mut pane_slices: BTreeMap<String, PaneChromeSlice> = BTreeMap::new();
    let mut viewer_presence = String::new();

    for tab in &space.tabs {
        let is_active_tab = tab.id == active_tab_id;
        let panes = tab.panes();
        tab_bar.tabs.push(build_tab_item(
            tab,
            &panes,
            is_active_tab,
            record,
            layout,
            &term_lookup,
            state,
        ));
        let solo = panes.len() == 1;
        for pane in panes {
            let slice = build_pane_chrome(
                pane,
                record,
                layout,
                &term_lookup,
                state,
                solo,
                layout.zoomed_pane_id.as_deref() == Some(pane.id.as_str()),
            );
            if is_active_tab && viewer_presence.is_empty() && !slice.viewer_presence.is_empty() {
                viewer_presence.clone_from(&slice.viewer_presence);
            }
            pane_slices.insert(pane.id.clone(), slice);
        }
    }

    (active_tab_id, tab_bar, pane_slices, viewer_presence)
}

/// One tab, named and marked by the pane that leads it: the first agent, else the first pane.
fn build_tab_item(
    tab: &TabModel,
    panes: &[&PaneNode],
    active: bool,
    record: &ComputerRecord,
    layout: &LayoutSceneView,
    term_lookup: &BTreeMap<String, (&ProjectedCoreDirectoryInfo, &ProjectedTerminalInfo)>,
    state: &ProjectionState,
) -> TabItemSlice {
    let mut addresses: Vec<String> = Vec::new();
    let mut terminals: Vec<TabLabelTerminalInfo> = Vec::new();
    let mut agent_state: Option<String> = None;
    let mut unread = false;
    let mut available = panes.is_empty();

    for pane in panes {
        let PaneContent::Terminal { terminal_id } = &pane.content else {
            available = true;
            addresses.push(pane.id.clone());
            continue;
        };
        addresses.push(terminal_id.clone());
        let dir_entry = term_lookup.get(terminal_id).copied();
        available |= record.meta.online && dir_entry.is_some();
        let title = state
            .coalescer
            .published(&pane.id)
            .and_then(|c| c.title.as_deref())
            .or_else(|| dir_entry.map(|(_, t)| t.title.as_str()))
            .or(pane.title.as_deref())
            .unwrap_or_default()
            .to_owned();
        terminals.push(TabLabelTerminalInfo {
            address: terminal_id.clone(),
            title,
            program: dir_entry.and_then(|(_, t)| t.program.as_ref()).map(|p| {
                TabTerminalProgramInfo {
                    key: p.key.clone(),
                    name: p.name.clone(),
                    agent: p.agent,
                }
            }),
        });
        let core_id = dir_entry.map_or(layout.core_id.as_str(), |(c, _)| c.core_id.as_str());
        if let Some(entry) = inbox_entry_for_terminal(&record.inbox_entries, core_id, terminal_id) {
            let shown = shown_agent_state(entry);
            unread |= !entry.mark.read && shown == Some("Done");
            agent_state = higher_agent_state(agent_state, shown);
        }
    }

    let lead = terminals
        .iter()
        .find(|t| t.program.as_ref().is_some_and(|p| p.agent))
        .or_else(|| {
            terminals
                .iter()
                .find(|t| addresses.first() == Some(&t.address))
        });
    let mut terminal_ids: Vec<String> = Vec::with_capacity(terminals.len());
    for terminal in lead.into_iter().chain(&terminals) {
        if !terminal_ids.contains(&terminal.address) {
            terminal_ids.push(terminal.address.clone());
        }
    }
    let lead = lead.and_then(|t| t.program.as_ref());
    // A file that leads its tab names it; the label rule only knows terminals.
    let file_name = match panes.first().map(|pane| &pane.content) {
        Some(PaneContent::File { path }) if lead.is_none() => path.rsplit(['/', '\\']).next(),
        _ => None,
    };

    TabItemSlice {
        id: tab.id.clone(),
        title: tab_display_title(
            tab.name.as_deref().or(file_name),
            &addresses,
            &terminals,
            false,
        ),
        explicit_name: tab.name.clone(),
        active,
        available,
        program_key: lead.map(|p| p.key.clone()),
        is_agent: lead.is_some_and(|p| p.agent),
        agent_state,
        unread,
        terminal_ids,
    }
}

fn build_pane_chrome(
    pane: &PaneNode,
    record: &ComputerRecord,
    layout: &LayoutSceneView,
    term_lookup: &BTreeMap<String, (&ProjectedCoreDirectoryInfo, &ProjectedTerminalInfo)>,
    state: &ProjectionState,
    solo: bool,
    zoomed: bool,
) -> PaneChromeSlice {
    let runtime = state.pane_runtime.get(&pane.id);
    let coalesced = state.coalescer.published(&pane.id);

    match &pane.content {
        PaneContent::File { path } => {
            let file_name = path
                .rsplit(['/', '\\'])
                .next()
                .filter(|s| !s.is_empty())
                .unwrap_or(path.as_str());
            PaneChromeSlice {
                pane_id: pane.id.clone(),
                environment_id: record.meta.environment_id.clone(),
                core_id: layout.core_id.clone(),
                terminal_id: String::new(),
                title: pane.title.clone().unwrap_or_else(|| file_name.to_owned()),
                cwd: None,
                progress: None,
                program_key: None,
                program_name: None,
                is_agent: false,
                agent_state: None,
                chat_available: false,
                control_state: String::new(),
                other_holder: String::new(),
                viewer_presence: String::new(),
                viewers: Vec::new(),
                attention_message: None,
                is_remote_machine: false,
                machine_name: None,
                file_path: Some(path.clone()),
                cols: 0,
                rows: 0,
                visible: layout.visible_pane_ids.contains(&pane.id),
                focused: state.active_pane_id == pane.id,
                zoomed,
                solo,
                exited: false,
                exit_code: None,
                fit_locked: false,
            }
        }
        PaneContent::Empty => PaneChromeSlice {
            pane_id: pane.id.clone(),
            environment_id: record.meta.environment_id.clone(),
            core_id: layout.core_id.clone(),
            title: pane.title.clone().unwrap_or_default(),
            focused: state.active_pane_id == pane.id,
            zoomed,
            solo,
            ..PaneChromeSlice::default()
        },
        PaneContent::Terminal { terminal_id } => {
            let dir_entry = term_lookup.get(terminal_id).copied();
            let core_id =
                dir_entry.map_or_else(|| layout.core_id.clone(), |(core, _)| core.core_id.clone());

            let inbox_detail = record
                .inbox_entries
                .get(&(core_id.clone(), terminal_id.clone()))
                .or_else(|| {
                    record
                        .inbox_entries
                        .iter()
                        .find(|((_, tid), _)| tid == terminal_id)
                        .map(|(_, detail)| detail)
                });

            // `AgentState` comes STRICTLY from `InboxService`, never from daemon `live`/`finished`.
            let agent_state =
                agent_state_for_terminal(&record.inbox_entries, &core_id, terminal_id);
            let attention_message = inbox_detail.and_then(|d| d.message.clone());

            let program = dir_entry.and_then(|(_, t)| t.program.as_ref());
            let program_key = program.map(|p| p.key.clone());
            let program_name = program.map(|p| p.name.clone());
            let is_agent = program.is_some_and(|p| p.agent);
            // A terminal without a title is titled with its own address, which names nothing.
            let telling = |text: Option<&str>| {
                text.map(str::trim)
                    .filter(|t| !t.is_empty() && t != terminal_id)
                    .map(str::to_owned)
            };
            let title = chosen_name(pane.title.as_deref(), program)
                .map(str::to_owned)
                .or_else(|| telling(coalesced.and_then(|c| c.title.as_deref())))
                .or_else(|| telling(dir_entry.map(|(_, t)| t.title.as_str())))
                .or_else(|| telling(dir_entry.and_then(|(_, t)| t.name.as_deref())))
                .or_else(|| program_name.clone())
                .unwrap_or_else(|| String::from("Terminal"));

            let cwd = coalesced
                .and_then(|c| c.cwd.clone())
                .or_else(|| dir_entry.and_then(|(_, t)| t.cwd.clone()))
                .or_else(|| {
                    inbox_detail
                        .map(|d| d.cwd.as_str())
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                });

            let progress = coalesced
                .and_then(|c| c.progress)
                .or_else(|| inbox_detail.and_then(|d| d.progress));

            let dir_machine = dir_entry.and_then(|(core, _)| core.machine.as_ref());
            let is_remote_machine =
                dir_machine.is_some() || runtime.is_some_and(|r| r.is_remote_machine);
            let machine_name = dir_machine
                .map(|m| m.name.clone())
                .or_else(|| runtime.and_then(|r| r.machine_name.clone()));

            let dir_exited =
                dir_entry.is_some_and(|(_, t)| t.state.eq_ignore_ascii_case("finished"));
            let exited = dir_exited || runtime.is_some_and(|r| r.exited);
            // Any supported agent has Chat, however it was started, but not on a Remote machine (ADR-0086).
            let chat_available = !exited
                && !is_remote_machine
                && program.is_some_and(|p| p.agent && CHAT_PROGRAMS.contains(&p.key.as_str()));
            let exit_code = dir_entry
                .and_then(|(_, t)| t.exit_code)
                .or_else(|| runtime.and_then(|r| r.exit_code));

            PaneChromeSlice {
                pane_id: pane.id.clone(),
                environment_id: record.meta.environment_id.clone(),
                core_id,
                terminal_id: terminal_id.clone(),
                title,
                cwd,
                progress,
                program_key,
                program_name,
                is_agent,
                agent_state,
                chat_available,
                control_state: runtime.map(|r| r.control_state.clone()).unwrap_or_default(),
                other_holder: runtime.map(|r| r.other_holder.clone()).unwrap_or_default(),
                viewer_presence: runtime
                    .map(|r| r.viewer_presence.clone())
                    .unwrap_or_default(),
                viewers: runtime.map(|r| r.viewers.clone()).unwrap_or_default(),
                attention_message,
                is_remote_machine,
                machine_name,
                file_path: None,
                cols: runtime.map_or(0, |r| r.cols),
                rows: runtime.map_or(0, |r| r.rows),
                visible: layout.visible_pane_ids.contains(&pane.id),
                focused: state.active_pane_id == pane.id,
                zoomed,
                solo,
                exited,
                exit_code,
                fit_locked: runtime.is_some_and(|r| r.fit_locked),
            }
        }
    }
}

/// Web surface route of one Bot: `/?bot=<id>&env=<environmentId>`.
///
/// Every native entry that opens a Bot builds its route here. The Web surface parses it in
/// `parseDesktopWebRoute`.
#[must_use]
pub fn bot_route(bot_id: &str, environment_id: &str) -> String {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("bot", bot_id)
        .append_pair("env", environment_id)
        .finish();
    format!("/?{query}")
}

/// The card of a Local Task, which the page draws over the window.
#[must_use]
pub fn local_task_route(target: &LocalTaskTarget) -> String {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("bot", &target.bot_id)
        .append_pair("env", &target.environment_id)
        .append_pair("task", &target.task_id)
        .finish();
    format!("/?{query}")
}

/// The problem of a feature of this computer, the only one whose problems the sidebar shows.
fn own_problem(state: &ProjectionState, feature: Feature) -> Option<FeatureProblem> {
    let own = state
        .computers
        .values()
        .find(|record| record.meta.is_self)?;
    own.problems.get(&feature).copied()
}

/// The order that the Host daemon gives the Bot Inbox.
fn bot_inbox_rank(group: &str) -> u8 {
    match group {
        "attention" => 0,
        "active" => 1,
        _ => 2,
    }
}

/// Web surface route of the New Bot dialog on this computer.
fn new_bot_route(state: &ProjectionState) -> String {
    let environment_id = state
        .computers
        .iter()
        .find(|(_, record)| record.meta.is_self)
        // The Environment carrier resolves `local` to this computer until its ID is known.
        .map_or("local", |(id, _)| id.as_str());
    bot_route("new", environment_id)
}

fn project_sidebar_bots(
    state: &ProjectionState,
    all_env_ids: &[String],
) -> (
    SidebarBotsSlice,
    Vec<PaletteBotItem>,
    Vec<PaletteWorkspaceItem>,
) {
    let mut active_bots = Vec::new();
    let mut paused_bots = Vec::new();
    let mut hidden_bot_ids = BTreeSet::new();
    let mut palette_bots = Vec::new();

    if state.signed_in {
        for env_id in all_env_ids {
            let Some(record) = state.computers.get(env_id) else {
                continue;
            };
            let computer_offline = !record.meta.online;
            for bot in &record.bots {
                let route = bot_route(&bot.id, env_id);
                palette_bots.push(PaletteBotItem {
                    bot_id: bot.id.clone(),
                    environment_id: env_id.clone(),
                    name: bot.name.clone(),
                    status: bot.status.clone(),
                    unread: bot.unread || bot.needs_you_count > 0,
                    route: route.clone(),
                    last_message_preview: bot.last_message_preview.clone(),
                });

                if state.hidden_bot_ids.contains(&bot.id) {
                    hidden_bot_ids.insert(bot.id.clone());
                    continue;
                }

                let status_lower = bot.status.to_ascii_lowercase();
                let is_quota_exhausted =
                    status_lower == "quota_exhausted" || status_lower == "quota";
                let is_manually_paused = bot.paused_at.is_some() || status_lower == "paused";
                let is_local_offline =
                    computer_offline && !bot.runtime.eq_ignore_ascii_case("cloud");
                let offline_queue_count = if is_local_offline {
                    bot.in_progress_count.max(bot.needs_you_count)
                } else {
                    0
                };
                let offline_computer_name = if is_local_offline {
                    Some(record.meta.name.clone())
                } else {
                    None
                };

                let item = SidebarBotItemSlice {
                    bot_id: bot.id.clone(),
                    environment_id: env_id.clone(),
                    name: bot.name.clone(),
                    avatar_seed: bot.avatar.seed,
                    avatar_tone: bot.avatar.tone.clamp(1, 5),
                    unread: bot.unread || bot.needs_you_count > 0,
                    needs_you_count: bot.needs_you_count,
                    paused: is_manually_paused || is_quota_exhausted,
                    offline_queue_count,
                    offline_computer_name,
                    quota_exhausted: is_quota_exhausted,
                    last_message_preview: bot.last_message_preview.clone(),
                    last_activity_label: String::new(),
                    route,
                };

                // Manually paused Bots with no pending work fold into `Paused N`.
                if is_manually_paused && !is_quota_exhausted && bot.needs_you_count == 0 {
                    paused_bots.push(item);
                } else {
                    active_bots.push(item);
                }
            }
        }
    }

    let workspaces = if state.signed_in {
        state.workspaces.clone()
    } else {
        Vec::new()
    };
    let palette_workspaces: Vec<PaletteWorkspaceItem> = workspaces
        .iter()
        .map(|w| PaletteWorkspaceItem {
            workspace_id: w.workspace_id.clone(),
            name: w.name.clone(),
            shared: w.shared,
            route: w.route.clone(),
        })
        .collect();

    let slice = SidebarBotsSlice {
        signed_in: state.signed_in,
        problem: own_problem(state, Feature::Bots).filter(|_| state.signed_in),
        active_bots,
        paused_bots,
        hidden_bot_ids: hidden_bot_ids.into_iter().collect(),
        new_bot_route: new_bot_route(state),
        has_workspaces_entry: state.signed_in && !workspaces.is_empty(),
        workspaces,
        explainer_entry_visible: state.explainer_available,
        explainer_count: state.explainer_count,
        has_explainer_unread: state.explainer_available && state.explainer_has_unread,
        footer_attention_dot: state.footer_attention_dot,
    };

    (slice, palette_bots, palette_workspaces)
}

#[cfg(test)]
mod bots_projection_tests {
    use super::*;
    use crate::slices::{BotTaskTarget, InboxEntrySlice, InboxTarget};
    use sigo_environment_client::BotAvatarInfo;

    fn sample_bot(id: &str, name: &str, status: &str, runtime: &str) -> BotSummaryInfo {
        BotSummaryInfo {
            id: id.into(),
            environment_id: "env-local".into(),
            name: name.into(),
            avatar: BotAvatarInfo { seed: 2, tone: 3 },
            runtime: runtime.into(),
            status: status.into(),
            ..Default::default()
        }
    }

    #[test]
    fn projects_bots_workspaces_explainers_and_inbox_merge() {
        let proj = WorkbenchProjection::new();
        proj.upsert_computer(ComputerMetadataInput {
            environment_id: "env-local".into(),
            name: "MacBook Pro".into(),
            is_self: true,
            status: "online".into(),
            online: true,
            service_online: true,
            ..Default::default()
        });

        let mut iris = sample_bot("bot-1", "Iris", "active", "cloud");
        iris.unread = true;
        iris.needs_you_count = 2;
        let mut paused = sample_bot("bot-2", "Dependency check", "paused", "local");
        paused.paused_at = Some(1_700_000_000_000);
        let mut quota = sample_bot("bot-3", "Sentry on-call", "quota_exhausted", "cloud");
        quota.needs_you_count = 1;

        proj.set_computer_bots("env-local", vec![iris, paused, quota]);
        proj.set_computer_bot_inbox(
            "env-local",
            BotInboxInfo {
                entries: vec![BotInboxEntryInfo {
                    kind: "bot_task".into(),
                    environment_id: "env-local".into(),
                    bot_id: "bot-1".into(),
                    bot_name: "Iris".into(),
                    task_id: "task-43".into(),
                    task_number: 43,
                    title: "Guardrail awaiting approval".into(),
                    status: "waiting_for_you".into(),
                    inbox_group: "needs_you".into(),
                    unread: true,
                    ..Default::default()
                }],
                ..Default::default()
            },
        );
        proj.set_workspaces(vec![SidebarWorkspaceItemSlice {
            workspace_id: "ws-1".into(),
            name: "Payments".into(),
            shared: true,
            route: "/?workspaces=ws-1".into(),
        }]);

        // Signed out: Bots, Workspaces, and Bot Inbox entries stay hidden.
        let out = proj.sidebar_bots();
        assert!(!out.signed_in);
        assert_eq!(out.active_bots, Vec::<SidebarBotItemSlice>::new());
        assert_eq!(out.paused_bots, Vec::<SidebarBotItemSlice>::new());
        assert!(!out.has_workspaces_entry);
        assert!(!out.explainer_entry_visible);
        assert_eq!(proj.sidebar_inbox().entries, Vec::<InboxEntrySlice>::new());

        // Sign in (before SPA is ready): Bots and Workspaces appear immediately; Explainers stays hidden.
        proj.set_shell_flags("connected", true, false);
        let signed = proj.sidebar_bots();
        assert!(signed.signed_in);
        assert_eq!(signed.active_bots.len(), 2);
        assert_eq!(signed.paused_bots.len(), 1);
        assert_eq!(signed.paused_bots[0].bot_id, "bot-2");
        assert!(signed.active_bots[1].quota_exhausted);
        assert!(signed.has_workspaces_entry);
        assert!(!signed.explainer_entry_visible);

        // The sidebar row, the palette entry, and New Bot open routes the Web surface parses.
        assert_eq!(signed.active_bots[0].route, "/?bot=bot-1&env=env-local");
        assert_eq!(signed.paused_bots[0].route, "/?bot=bot-2&env=env-local");
        assert_eq!(signed.new_bot_route, "/?bot=new&env=env-local");
        assert_eq!(
            proj.palette_index().bots[0].route,
            "/?bot=bot-1&env=env-local"
        );
        let found = crate::query_palette(
            &proj.palette_index(),
            &crate::PaletteQueryRequest {
                query: "Iris".into(),
                ..Default::default()
            },
        );
        let row = found
            .groups
            .iter()
            .flat_map(|group| &group.rows)
            .find(|row| row.item_kind == "bot")
            .expect("palette Bot row");
        assert_eq!(row.target_route, "/?bot=bot-1&env=env-local");
        assert_eq!(bot_route("a&b", "c d"), "/?bot=a%26b&env=c+d");

        // Bot Inbox merged into SidebarInboxSlice and PaletteIndexSlice.
        let inbox = proj.sidebar_inbox();
        assert_eq!(inbox.needs_you_count, 1);
        assert_eq!(inbox.entries.len(), 1);
        assert_eq!(
            inbox.entries[0].target,
            InboxTarget::BotTask(BotTaskTarget {
                environment_id: "env-local".into(),
                bot_id: "bot-1".into(),
                task_id: "task-43".into(),
            })
        );
        assert_eq!(inbox.entries[0].space_name, "Iris");

        let palette = proj.palette_index();
        assert_eq!(palette.bots.len(), 3);
        assert_eq!(palette.workspaces.len(), 1);

        // Hide from sidebar removes from sidebar_bots without affecting palette_bots.
        // A hidden Bot that no longer exists cannot be shown again, so it is not reported.
        proj.set_hidden_bot_ids(["bot-1".into(), "bot-deleted".into()].into());
        assert_eq!(proj.sidebar_bots().active_bots.len(), 1);
        assert_eq!(proj.sidebar_bots().hidden_bot_ids, ["bot-1"]);
        assert_eq!(proj.palette_index().bots.len(), 3);

        // Bridge pushes Explainers summary and Web palette results.
        proj.set_explainer_summary(true, 3, true);
        assert!(proj.sidebar_bots().explainer_entry_visible);
        assert!(proj.sidebar_bots().has_explainer_unread);

        proj.set_web_palette_results(vec![PaletteWebResultItem {
            kind: "explainer".into(),
            id: "exp-1".into(),
            title: "How auth works".into(),
            subtitle: "Explainer".into(),
            route: "/?explainers=exp-1".into(),
            workspace_id: String::new(),
            workspace_name: String::new(),
            unread: true,
        }]);
        assert_eq!(proj.palette_index().web_results.len(), 1);

        // Zero-notification deduplication on identical update.
        let before = proj.sidebar_bots_notifications();
        proj.set_explainer_summary(true, 3, true);
        assert_eq!(proj.sidebar_bots_notifications(), before);
    }

    #[test]
    fn local_offline_bot_shows_offline_computer_and_queue_count() {
        let proj = WorkbenchProjection::new();
        proj.set_shell_flags("connected", true, false);
        proj.upsert_computer(ComputerMetadataInput {
            environment_id: "env-local".into(),
            name: "MacBook Pro".into(),
            is_self: true,
            status: "offline".into(),
            online: false,
            service_online: false,
            ..Default::default()
        });

        let mut local_bot = sample_bot("bot-local", "PR acceptance", "active", "local");
        local_bot.in_progress_count = 2;
        let cloud_bot = sample_bot("bot-cloud", "Sentry on-call", "active", "cloud");
        proj.set_computer_bots("env-local", vec![local_bot, cloud_bot]);

        let bots = proj.sidebar_bots();
        assert_eq!(bots.active_bots.len(), 2);
        assert_eq!(
            bots.active_bots[0].offline_computer_name.as_deref(),
            Some("MacBook Pro")
        );
        assert_eq!(bots.active_bots[0].offline_queue_count, 2);
        // Cloud bot is unaffected by local computer offline.
        assert_eq!(bots.active_bots[1].offline_computer_name, None);
        assert_eq!(bots.active_bots[1].offline_queue_count, 0);
    }

    #[test]
    fn bots_of_every_computer_are_listed_until_the_computer_leaves() {
        let proj = WorkbenchProjection::new();
        proj.set_shell_flags("connected", true, false);
        for (id, is_self) in [("env-other", false), ("env-local", true)] {
            proj.upsert_computer(ComputerMetadataInput {
                environment_id: id.into(),
                name: id.into(),
                is_self,
                online: true,
                ..Default::default()
            });
        }
        proj.set_computer_bots(
            "env-other",
            vec![sample_bot("nova", "Nova", "active", "local")],
        );
        proj.set_computer_bots(
            "env-local",
            vec![sample_bot("iris", "Iris", "active", "local")],
        );
        let routes = || -> Vec<String> {
            let bots = proj.sidebar_bots().active_bots;
            bots.into_iter().map(|bot| bot.route).collect()
        };
        assert_eq!(
            routes(),
            ["/?bot=iris&env=env-local", "/?bot=nova&env=env-other"]
        );

        proj.remove_computer("env-other");
        assert_eq!(routes(), ["/?bot=iris&env=env-local"]);
        assert_eq!(proj.palette_index().bots.len(), 1);
    }
}

#[cfg(test)]
mod scratch_palette_projection_tests {
    use super::*;
    use sigo_environment_client::{
        DirectoryFreshnessKind, EnvironmentDirectoryInfo, ProjectedCoreDirectoryInfo,
        ProjectedTerminalInfo, ProjectedTerminalProgramInfo, ProjectedTerminalScratchInfo,
    };

    fn terminal(id: &str, scratch: Option<ProjectedTerminalScratchInfo>) -> ProjectedTerminalInfo {
        ProjectedTerminalInfo {
            terminal_id: id.into(),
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
    fn palette_terminal_list_excludes_scratch_terminals() {
        let proj = WorkbenchProjection::new();
        proj.set_directory(
            "env-local",
            EnvironmentDirectoryInfo {
                environment_id: "env-local".into(),
                name: "Mac".into(),
                freshness: DirectoryFreshnessKind::Fresh,
                core_status: None,
                cores: vec![ProjectedCoreDirectoryInfo {
                    core_id: "core-1".into(),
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
            core_id: "core-1".into(),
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
