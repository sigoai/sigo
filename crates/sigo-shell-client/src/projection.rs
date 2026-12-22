//! Unified multi-Computer workbench projection engine (`sigo-shell-client`, ADR-0087, SIGO-1116).
//!
//! Consumes local and remote Environments' directory streams, layout scenes, Inbox streams, and
//! Service computer metadata, and publishes 6 fine-grained `PartialEq` view-model slices with
//! zero-notification deduplication on unchanged slices.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};

use sigo_environment_client::{
    BotInboxEntryInfo, BotSummaryInfo, DirectoryFreshnessKind, EnvironmentDirectoryInfo,
    EnvironmentStreamEvent, InboxEntryDetail, InboxSnapshotInfo, InboxStreamEvent,
    ProjectedCoreDirectoryInfo, ProjectedMachineTargetInfo, ProjectedTerminalInfo,
};
use sigo_layout_client::{
    LayoutSceneView, PaneContent, PaneNode, SpaceModel, TabLabelTerminalInfo, TabModel,
    TabTerminalProgramInfo, group_spaces_by_worktree, tab_display_title,
};
use sigo_service_client::environments::AccountEnvironment;
use tokio_util::sync::CancellationToken;

use crate::coalesce::MetadataCoalescer;
use crate::error::ShellClientError;
use crate::inbox::{
    ComputerInboxSource, InboxProjectionOptions, agent_state_for_terminal, higher_agent_state,
    project_unified_inbox,
};
use crate::ports::{ShellEnvironmentStreamPort, ShellInboxStreamPort, SliceReceiver, SliceSlot};
use crate::slices::{
    ComputerGroupSlice, Density, InboxEntrySlice, InboxGroupSlice, PaletteBotItem,
    PaletteComputerItem, PaletteInboxItem, PaletteIndexSlice, PaletteSpaceItem,
    PaletteTerminalItem, PaletteWebResultItem, PaletteWorkspaceItem, PaneChromeSlice,
    RemoteMachineGroupSlice, ResolvedTheme, SidebarBotItemSlice, SidebarBotsSlice,
    SidebarInboxSlice, SidebarSpaceSlice, SidebarSpacesSlice, SidebarWorkspaceItemSlice,
    TabBarSlice, TabItemSlice, ThemePreference, WindowChromeSlice,
};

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
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "projection-layer state feeding the UI slices: each flag mirrors one independent display fact (SIGO-1176 follow-up)"
)]
pub struct PaneRuntimeInput {
    pub cols: u16,
    pub rows: u16,
    pub visible: bool,
    pub focused: bool,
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

#[derive(Debug)]
struct ComputerRecord {
    meta: ComputerMetadataInput,
    directory: Option<EnvironmentDirectoryInfo>,
    machines: BTreeMap<String, ProjectedMachineTargetInfo>,
    freshness: DirectoryFreshnessKind,
    layout: Option<LayoutSceneView>,
    inbox: InboxSnapshotInfo,
    inbox_entries: BTreeMap<(String, String), InboxEntryDetail>,
    bots: Vec<BotSummaryInfo>,
    bot_inbox: Vec<BotInboxEntryInfo>,
}

impl ComputerRecord {
    fn new(meta: ComputerMetadataInput) -> Self {
        Self {
            meta,
            directory: None,
            machines: BTreeMap::new(),
            freshness: DirectoryFreshnessKind::Fresh,
            layout: None,
            inbox: InboxSnapshotInfo::default(),
            inbox_entries: BTreeMap::new(),
            bots: Vec::new(),
            bot_inbox: Vec::new(),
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
            EnvironmentStreamEvent::Heartbeat { .. } | EnvironmentStreamEvent::CaughtUp { .. } => {}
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

    fn apply_inbox_event(&mut self, event: InboxStreamEvent) {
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
    connection_state: String,
    reduced_motion: bool,
    signed_in: bool,
    computer_filter: String,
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
            connection_state: String::from("disconnected"),
            reduced_motion: false,
            signed_in: false,
            computer_filter: String::from("this"),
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

    /// Replaces the read-only Bot Inbox entries for a Computer (sourced from `GetBotInbox`).
    pub fn set_computer_bot_inbox(&self, environment_id: &str, entries: Vec<BotInboxEntryInfo>) {
        {
            let mut state = self.lock_state();
            let record = ensure_computer_record(&mut state, environment_id, environment_id);
            record.bot_inbox = entries;
        }
        self.recompute_all();
    }

    /// Hides a Bot from the sidebar list (local UI preference; never mutates daemon state).
    pub fn hide_bot_from_sidebar(&self, bot_id: &str) {
        if bot_id.trim().is_empty() {
            return;
        }
        {
            let mut state = self.lock_state();
            state.hidden_bot_ids.insert(bot_id.to_owned());
        }
        self.recompute_all();
    }

    /// Replaces the set of hidden Bot IDs in the sidebar.
    pub fn set_hidden_bot_ids(&self, bot_ids: Vec<String>) {
        {
            let mut state = self.lock_state();
            state.hidden_bot_ids = bot_ids.into_iter().collect();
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

    /// Sets the active Computer filter (`"this"`, `"all"`, or `<environment_id>`).
    pub fn set_computer_filter(&self, filter: impl Into<String>) {
        {
            let mut state = self.lock_state();
            state.computer_filter = filter.into();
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
            } else {
                state.computers.insert(env_id, ComputerRecord::new(meta));
            }
        }
        self.recompute_all();
    }

    /// Marks a Computer offline while preserving its last Inbox and layout snapshots.
    pub fn set_computer_offline(&self, environment_id: &str, offline: ComputerOfflineState) {
        {
            let mut state = self.lock_state();
            if let Some(record) = state.computers.get_mut(environment_id) {
                record.meta.online = false;
                record.meta.service_online = false;
                record.meta.status = String::from("offline");
                record.meta.can_create = false;
                if !offline.status_message.is_empty() {
                    record.meta.status_message = offline.status_message;
                }
                if offline.last_seen_at_ms.is_some() {
                    record.meta.last_seen_at_ms = offline.last_seen_at_ms;
                }
            }
        }
        self.recompute_all();
    }

    /// Returns the list of online Computer `environment_id`s currently within the active filter
    /// that should maintain an active Inbox stream subscription.
    #[must_use]
    pub fn inbox_subscription_targets(&self) -> Vec<String> {
        let state = self.lock_state();
        filtered_computer_ids(&state)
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

    /// Applies the latest `LayoutSceneView` for `environment_id`.
    pub fn set_layout(&self, environment_id: &str, layout: LayoutSceneView) {
        {
            let mut state = self.lock_state();
            let is_active = state.active_environment_id.is_empty()
                || state.active_environment_id == environment_id;
            if is_active {
                environment_id.clone_into(&mut state.active_environment_id);
                if let Some(space_id) = &layout.active_space_id {
                    state.active_space_id.clone_from(space_id);
                }
                if let Some(tab_id) = &layout.active_tab_id {
                    state.active_tab_id.clone_from(tab_id);
                }
                if let Some(pane_id) = &layout.focused_pane_id {
                    state.active_pane_id.clone_from(pane_id);
                }
            }
            let record = ensure_computer_record(&mut state, environment_id, environment_id);
            record.layout = Some(layout);
        }
        self.recompute_all();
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

    /// Flushes any due coalesced title/cwd/progress values at `now_ms`.
    pub fn flush_coalesced(&self, now_ms: u64) -> Vec<String> {
        let changed_panes = {
            let mut state = self.lock_state();
            state.coalescer.flush_due(now_ms)
        };
        if !changed_panes.is_empty() {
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

    /// Consumes an Inbox stream port until clean completion, cancellation, or error.
    ///
    /// If the stream terminates with an error, the Computer is marked offline while preserving
    /// its last Inbox snapshot.
    pub async fn ingest_inbox_stream<P: ShellInboxStreamPort>(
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
                res = stream.next_event() => res,
            };
            match next {
                Ok(Some(event)) => self.apply_inbox_event(environment_id, event),
                Ok(None) => return Ok(()),
                Err(err) => {
                    self.set_computer_offline(
                        environment_id,
                        ComputerOfflineState {
                            status_message: err.to_string(),
                            last_seen_at_ms: None,
                        },
                    );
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
        let in_scope_ids = filtered_computer_ids(&state);

        // 1. Build per-computer Space display names, terminal -> space maps, and SidebarSpacesSlice.
        let mut space_names_by_env: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();
        let mut terminal_space_by_env: BTreeMap<String, BTreeMap<String, (String, String)>> =
            BTreeMap::new();
        let mut computer_groups: Vec<ComputerGroupSlice> = Vec::new();
        let mut palette_computers: Vec<PaletteComputerItem> = Vec::new();
        let mut palette_spaces: Vec<PaletteSpaceItem> = Vec::new();
        let mut palette_terminals: Vec<PaletteTerminalItem> = Vec::new();

        // Palette always indexes all known computers; SidebarSpaces respects `computer_filter`.
        let ordered_all_ids = ordered_computer_ids(&state);
        for env_id in &ordered_all_ids {
            let Some(record) = state.computers.get(env_id) else {
                continue;
            };
            let grouped = project_computer_spaces(
                record,
                &state.active_environment_id,
                &state.active_space_id,
            );
            space_names_by_env.insert(env_id.clone(), grouped.space_name_by_id.clone());
            terminal_space_by_env.insert(env_id.clone(), grouped.terminal_space_by_id.clone());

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
                    computer_name: record.meta.name.clone(),
                    space_id: space.space_id.clone(),
                    display_name: space.display_name.clone(),
                    branch: space.branch.clone(),
                    nested: space.nested,
                    parent_space_id: space.parent_space_id.clone(),
                    folder: space.folder.clone(),
                });
            }

            // Index terminals from directory + layout for Command palette.
            let pane_by_terminal = pane_id_by_terminal(record.layout.as_ref());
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
                        let space_info = grouped.terminal_space_by_id.get(&term.terminal_id);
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
                            pane_id: pane_by_terminal.get(&term.terminal_id).cloned(),
                            space_id: space_info.map(|(sid, _)| sid.clone()),
                            space_name: space_info.map(|(_, sname)| sname.clone()),
                            title: non_empty_title(
                                &term.title,
                                term.name.as_deref(),
                                &term.terminal_id,
                            ),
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

            if in_scope_ids.contains(env_id) {
                let remote_machines = project_remote_machines(record);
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
        }

        let sidebar_spaces_slice = SidebarSpacesSlice {
            filter: state.computer_filter.clone(),
            signed_in: state.signed_in,
            active_environment_id: state.active_environment_id.clone(),
            active_space_id: state.active_space_id.clone(),
            computers: computer_groups,
        };

        // 2. Build unified SidebarInboxSlice across in-scope Computers (online + offline preserved).
        let space_name_maps: BTreeMap<String, BTreeMap<String, String>> = terminal_space_by_env
            .iter()
            .map(|(env_id, m)| {
                (
                    env_id.clone(),
                    m.iter()
                        .map(|(tid, (_, sname))| (tid.clone(), sname.clone()))
                        .collect(),
                )
            })
            .collect();
        let empty_map = BTreeMap::new();
        let inbox_sources: Vec<ComputerInboxSource<'_>> = in_scope_ids
            .iter()
            .filter_map(|env_id| {
                let record = state.computers.get(env_id)?;
                let space_names = space_name_maps.get(env_id).unwrap_or(&empty_map);
                Some(ComputerInboxSource {
                    environment_id: env_id.as_str(),
                    computer_name: record.meta.name.as_str(),
                    offline: !record.meta.online,
                    snapshot: &record.inbox,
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

        // Merge read-only Bot Inbox entries into the unified Inbox slice when signed in.
        if state.signed_in {
            merge_bot_inbox_entries(&state, &in_scope_ids, &mut inbox_slice);
        }

        // Build SidebarBotsSlice and palette Bots/Workspaces entries (independent of sigo.webview).
        let (sidebar_bots_slice, palette_bots, palette_workspaces) =
            project_sidebar_bots(&state, &ordered_all_ids);

        let palette_inbox: Vec<PaletteInboxItem> = inbox_slice
            .entries
            .iter()
            .map(|e| PaletteInboxItem {
                environment_id: e.environment_id.clone(),
                computer_name: e.computer_name.clone(),
                computer_offline: e.computer_offline,
                core_id: e.core_id.clone(),
                terminal_id: e.terminal_id.clone(),
                group: e.group.clone(),
                state: e.state.clone(),
                title: e.title.clone(),
                agent: e.agent.clone(),
                space_name: e.space_name.clone(),
            })
            .collect();

        // 3. Build TabBarSlice, PaneChromeSlices, and WindowChromeSlice for the active Environment.
        let active_record = state.computers.get(&state.active_environment_id);
        let active_computer_name = active_record
            .map(|r| r.meta.name.clone())
            .unwrap_or_default();
        let active_freshness =
            active_record.map_or_else(|| String::from("fresh"), |r| r.freshness.label().to_owned());
        let active_space_name = space_names_by_env
            .get(&state.active_environment_id)
            .and_then(|m| m.get(&state.active_space_id))
            .cloned()
            .unwrap_or_default();

        let (tab_bar_slice, pane_slices, active_viewer_presence) = project_active_tab_and_panes(
            active_record,
            &state,
            &active_space_name,
            &active_freshness,
        );

        let window_chrome_slice = WindowChromeSlice {
            window_title: state.window_title.clone(),
            active_environment_id: state.active_environment_id.clone(),
            active_computer_name,
            active_space_id: state.active_space_id.clone(),
            active_space_name,
            active_tab_id: tab_bar_slice.active_tab_id.clone(),
            active_pane_id: state.active_pane_id.clone(),
            connection_state: state.connection_state.clone(),
            directory_freshness: active_freshness,
            viewer_presence: active_viewer_presence,
            reduced_motion: state.reduced_motion,
            signed_in: state.signed_in,
            computer_filter: state.computer_filter.clone(),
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

fn filtered_computer_ids(state: &ProjectionState) -> Vec<String> {
    let all = ordered_computer_ids(state);
    match state.computer_filter.as_str() {
        "all" => all,
        "this" => {
            let self_ids: Vec<String> = all
                .iter()
                .filter(|id| state.computers.get(*id).is_some_and(|r| r.meta.is_self))
                .cloned()
                .collect();
            if self_ids.is_empty() && !state.active_environment_id.is_empty() {
                all.into_iter()
                    .filter(|id| *id == state.active_environment_id)
                    .collect()
            } else {
                self_ids
            }
        }
        specific => all.into_iter().filter(|id| id == specific).collect(),
    }
}

struct ProjectedSpacesResult {
    spaces: Vec<SidebarSpaceSlice>,
    space_name_by_id: BTreeMap<String, String>,
    terminal_space_by_id: BTreeMap<String, (String, String)>,
}

fn project_computer_spaces(
    record: &ComputerRecord,
    active_env_id: &str,
    active_space_id: &str,
) -> ProjectedSpacesResult {
    let Some(layout) = &record.layout else {
        return ProjectedSpacesResult {
            spaces: Vec::new(),
            space_name_by_id: BTreeMap::new(),
            terminal_space_by_id: BTreeMap::new(),
        };
    };

    let grouped = group_spaces_by_worktree(
        &layout.model.spaces,
        &layout.repositories,
        &layout.places,
        layout.home.as_deref(),
    );
    let space_by_id: BTreeMap<&str, &SpaceModel> = layout
        .model
        .spaces
        .iter()
        .map(|s| (s.id.as_str(), s))
        .collect();

    let mut space_name_by_id = BTreeMap::new();
    let mut terminal_space_by_id = BTreeMap::new();
    let mut spaces = Vec::with_capacity(grouped.len());

    for entry in grouped {
        space_name_by_id.insert(entry.space_id.clone(), entry.display_name.clone());
        let space_model = space_by_id.get(entry.space_id.as_str()).copied();
        let tab_count = space_model.map_or(0, |s| u32::try_from(s.tabs.len()).unwrap_or(u32::MAX));
        let folder = space_model
            .and_then(|s| s.folder.clone())
            .unwrap_or_default();

        let mut highest_agent: Option<String> = None;
        if let Some(space) = space_model {
            for tab in &space.tabs {
                for pane in tab.panes() {
                    if let Some(tid) = pane.terminal_id() {
                        terminal_space_by_id.insert(
                            tid.to_owned(),
                            (entry.space_id.clone(), entry.display_name.clone()),
                        );
                        let state_from_inbox =
                            agent_state_for_terminal(&record.inbox_entries, &layout.core_id, tid);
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

        spaces.push(SidebarSpaceSlice {
            environment_id: record.meta.environment_id.clone(),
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
            active: record.meta.environment_id == active_env_id
                && entry.space_id == active_space_id,
            folder,
            checkout_path,
        });
    }

    ProjectedSpacesResult {
        spaces,
        space_name_by_id,
        terminal_space_by_id,
    }
}

fn project_remote_machines(record: &ComputerRecord) -> Vec<RemoteMachineGroupSlice> {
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
            let online = matches!(
                machine.state.as_str(),
                "connected" | "online" | "ready" | "live"
            );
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
                online,
                freshness,
                terminal_count: terminal_counts.get(&machine.id).copied().unwrap_or(0),
            }
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));
    out
}

fn pane_id_by_terminal(layout: Option<&LayoutSceneView>) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    if let Some(scene) = layout {
        for space in &scene.model.spaces {
            for tab in &space.tabs {
                for pane in tab.panes() {
                    if let Some(tid) = pane.terminal_id() {
                        map.insert(tid.to_owned(), pane.id.clone());
                    }
                }
            }
        }
    }
    map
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

fn project_active_tab_and_panes(
    active_record: Option<&ComputerRecord>,
    state: &ProjectionState,
    active_space_name: &str,
    active_freshness: &str,
) -> (TabBarSlice, BTreeMap<String, PaneChromeSlice>, String) {
    let Some(record) = active_record else {
        return (TabBarSlice::default(), BTreeMap::new(), String::new());
    };
    let Some(layout) = &record.layout else {
        return (
            TabBarSlice {
                environment_id: record.meta.environment_id.clone(),
                space_id: state.active_space_id.clone(),
                space_name: active_space_name.to_owned(),
                active_tab_id: state.active_tab_id.clone(),
                viewer_presence: String::new(),
                directory_freshness: active_freshness.to_owned(),
                tabs: Vec::new(),
            },
            BTreeMap::new(),
            String::new(),
        );
    };

    let term_lookup = record.terminal_lookup(&layout.core_id);
    let active_space = layout
        .model
        .spaces
        .iter()
        .find(|s| s.id == state.active_space_id)
        .or_else(|| layout.model.spaces.first());

    let Some(space) = active_space else {
        return (
            TabBarSlice {
                environment_id: record.meta.environment_id.clone(),
                space_id: String::new(),
                space_name: String::new(),
                active_tab_id: String::new(),
                viewer_presence: String::new(),
                directory_freshness: active_freshness.to_owned(),
                tabs: Vec::new(),
            },
            BTreeMap::new(),
            String::new(),
        );
    };

    let active_tab_id = if !state.active_tab_id.is_empty()
        && space.tabs.iter().any(|t| t.id == state.active_tab_id)
    {
        state.active_tab_id.clone()
    } else {
        space.tabs.first().map(|t| t.id.clone()).unwrap_or_default()
    };

    let mut tabs_out: Vec<TabItemSlice> = Vec::with_capacity(space.tabs.len());
    let mut pane_slices: BTreeMap<String, PaneChromeSlice> = BTreeMap::new();
    let mut viewer_presence = String::new();

    for tab in &space.tabs {
        let is_active_tab = tab.id == active_tab_id;
        let panes = tab.panes();
        let tab_zoomed = is_active_tab
            && layout
                .zoomed_pane_id
                .as_deref()
                .is_some_and(|zid| panes.iter().any(|p| p.id == zid));

        let tab_item = build_tab_item(
            tab,
            &panes,
            is_active_tab,
            tab_zoomed,
            record,
            layout,
            &term_lookup,
            state,
        );
        tabs_out.push(tab_item);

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

    let tab_bar = TabBarSlice {
        environment_id: record.meta.environment_id.clone(),
        space_id: space.id.clone(),
        space_name: active_space_name.to_owned(),
        active_tab_id,
        viewer_presence: viewer_presence.clone(),
        directory_freshness: active_freshness.to_owned(),
        tabs: tabs_out,
    };

    (tab_bar, pane_slices, viewer_presence)
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
fn build_tab_item(
    tab: &TabModel,
    panes: &[&PaneNode],
    active: bool,
    zoomed: bool,
    record: &ComputerRecord,
    layout: &LayoutSceneView,
    term_lookup: &BTreeMap<String, (&ProjectedCoreDirectoryInfo, &ProjectedTerminalInfo)>,
    state: &ProjectionState,
) -> TabItemSlice {
    let mut pane_addresses: Vec<String> = Vec::new();
    let mut label_terminals: Vec<TabLabelTerminalInfo> = Vec::new();
    let mut primary_program: Option<(String, String, bool)> = None;
    let mut highest_agent_state: Option<String> = None;
    let mut any_available = panes.is_empty();

    for pane in panes {
        match &pane.content {
            PaneContent::Terminal { terminal_id } => {
                pane_addresses.push(terminal_id.clone());
                let dir_entry = term_lookup.get(terminal_id).copied();
                if dir_entry.is_some() {
                    any_available = true;
                }
                let coalesced = state.coalescer.published(&pane.id);
                let live_title = coalesced
                    .and_then(|c| c.title.as_deref())
                    .or_else(|| dir_entry.map(|(_, t)| t.title.as_str()))
                    .or(pane.title.as_deref())
                    .unwrap_or("")
                    .to_owned();
                let program = dir_entry.and_then(|(_, t)| t.program.as_ref());
                if let Some(prog) = program
                    && (primary_program.is_none()
                        || (prog.agent && primary_program.as_ref().is_some_and(|p| !p.2)))
                {
                    primary_program = Some((prog.key.clone(), prog.name.clone(), prog.agent));
                }
                label_terminals.push(TabLabelTerminalInfo {
                    address: terminal_id.clone(),
                    title: live_title,
                    program: program.map(|p| TabTerminalProgramInfo {
                        key: p.key.clone(),
                        name: p.name.clone(),
                        agent: p.agent,
                    }),
                });
                let core_id =
                    dir_entry.map_or(layout.core_id.as_str(), |(c, _)| c.core_id.as_str());
                let inbox_state =
                    agent_state_for_terminal(&record.inbox_entries, core_id, terminal_id);
                highest_agent_state =
                    higher_agent_state(highest_agent_state, inbox_state.as_deref());
            }
            PaneContent::File { path } => {
                any_available = true;
                pane_addresses.push(path.clone());
            }
            PaneContent::Empty => {
                any_available = true;
            }
        }
    }

    let title = tab_display_title(
        tab.name.as_deref(),
        &pane_addresses,
        &label_terminals,
        zoomed,
    );
    let (program_key, program_name, is_agent) = match primary_program {
        Some((k, n, a)) => (Some(k), Some(n), a),
        None => (None, None, false),
    };

    TabItemSlice {
        id: tab.id.clone(),
        title,
        explicit_name: tab.name.clone(),
        pane_count: u32::try_from(panes.len()).unwrap_or(u32::MAX),
        active,
        zoomed,
        available: any_available,
        program_key,
        program_name,
        is_agent,
        agent_state: highest_agent_state,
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
                focused: state.active_pane_id == pane.id || runtime.is_some_and(|r| r.focused),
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
            let chat_available = dir_entry.is_some_and(|(_, t)| t.chat_hook);

            let title = pane
                .title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .or_else(|| coalesced.and_then(|c| c.title.clone()))
                .or_else(|| {
                    dir_entry.and_then(|(_, t)| {
                        let trimmed = t.title.trim();
                        if trimmed.is_empty() {
                            t.name.clone()
                        } else {
                            Some(trimmed.to_owned())
                        }
                    })
                })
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
                visible: runtime.is_some_and(|r| r.visible),
                focused: state.active_pane_id == pane.id || runtime.is_some_and(|r| r.focused),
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
                });

                if state.hidden_bot_ids.contains(&bot.id) {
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
        active_bots,
        paused_bots,
        hidden_bot_ids: state.hidden_bot_ids.iter().cloned().collect(),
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

fn map_bot_inbox_group(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "pinned" => "Pinned",
        "needs_you" | "needs you" | "attention" | "error" => "Needs you",
        "done" | "completed" => "Done",
        "in_progress" | "in progress" | "running" | "active" => "In progress",
        "snoozed" => "Snoozed",
        _ => "Idle",
    }
}

fn map_bot_inbox_state(status: &str, group: &str) -> &'static str {
    match status.trim().to_ascii_lowercase().as_str() {
        "error" | "failed" => "Error",
        "waiting_for_you" | "needs_you" | "attention" => "Needs you",
        "running" | "in_progress" | "active" => "In progress",
        "done" | "completed" => "Done",
        _ => match group {
            "Needs you" => "Needs you",
            "In progress" => "In progress",
            "Done" => "Done",
            _ => "Idle",
        },
    }
}

fn merge_bot_inbox_entries(
    state: &ProjectionState,
    in_scope_ids: &[String],
    inbox_slice: &mut SidebarInboxSlice,
) {
    let mut added_any = false;
    for env_id in in_scope_ids {
        let Some(record) = state.computers.get(env_id) else {
            continue;
        };
        let computer_offline = !record.meta.online;
        for entry in &record.bot_inbox {
            let group = map_bot_inbox_group(&entry.inbox_group);
            let canonical_state = map_bot_inbox_state(&entry.status, group);
            if group == "Needs you" {
                inbox_slice.needs_you_count = inbox_slice.needs_you_count.saturating_add(1);
            }
            inbox_slice.entries.push(InboxEntrySlice {
                environment_id: env_id.clone(),
                computer_name: record.meta.name.clone(),
                computer_offline,
                space_name: entry.bot_name.clone(),
                core_id: format!("bot:{}", entry.bot_id),
                terminal_id: format!("bot:{}:{}", entry.bot_id, entry.task_id),
                group: group.to_owned(),
                state: canonical_state.to_owned(),
                title: entry.title.clone(),
                agent: String::from("bot"),
                kind: if entry.kind.is_empty() {
                    String::from("bot_task")
                } else {
                    entry.kind.clone()
                },
                message: entry.waiting_reason.clone(),
                progress: None,
                cwd: String::new(),
                parent_core_id: None,
                parent_terminal_id: None,
                depth: 0,
                unread: entry.unread,
                muted: false,
                snoozed: group == "Snoozed",
                pinned: group == "Pinned",
                since: u64::try_from(entry.since.max(0)).unwrap_or(0),
                turn: u64::from(entry.task_number),
                request: None,
                permission: None,
            });
            added_any = true;
        }
    }

    if !added_any {
        return;
    }

    // Recompute group counts preserving canonical group order.
    let mut counts: BTreeMap<&str, u32> = BTreeMap::new();
    for entry in &inbox_slice.entries {
        if entry.depth == 0 {
            *counts.entry(entry.group.as_str()).or_insert(0) += 1;
        }
    }
    let existing_collapsed: BTreeMap<String, bool> = inbox_slice
        .groups
        .iter()
        .map(|g| (g.label.clone(), g.collapsed))
        .collect();
    inbox_slice.groups = crate::inbox::INBOX_GROUP_ORDER
        .iter()
        .filter_map(|&label| {
            let count = counts.get(label).copied().unwrap_or(0);
            if count == 0 {
                return None;
            }
            let collapsed = existing_collapsed
                .get(label)
                .copied()
                .unwrap_or(label == "Snoozed");
            Some(InboxGroupSlice {
                label: label.to_owned(),
                count,
                collapsed,
            })
        })
        .collect();
}

#[cfg(test)]
mod bots_projection_tests {
    use super::*;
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
            vec![BotInboxEntryInfo {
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
        assert_eq!(inbox.entries[0].kind, "bot_task");
        assert_eq!(inbox.entries[0].space_name, "Iris");

        let palette = proj.palette_index();
        assert_eq!(palette.bots.len(), 3);
        assert_eq!(palette.workspaces.len(), 1);

        // Hide from sidebar removes from sidebar_bots without affecting palette_bots.
        proj.hide_bot_from_sidebar("bot-1");
        assert_eq!(proj.sidebar_bots().active_bots.len(), 1);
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
}
