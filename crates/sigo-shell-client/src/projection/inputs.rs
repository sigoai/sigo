use super::{
    AccountIdentity, ActiveScene, BTreeSet, BotId, BotSummaryInfo, ComputerFilter,
    ComputerMetadataInput, ComputerOfflineState, ComputerRecord, CoreId, CoreLayout, Density,
    EnvironmentDirectoryInfo, EnvironmentId, EnvironmentStreamEvent, Feature, FeatureProblem,
    FirstBotInfo, LayoutSceneView, LocalTaskInboxEntryInfo, PaletteWebResultItem, PaneId,
    PaneRuntimeInput, ResolvedTheme, SidebarWorkspaceItemSlice, SpaceId, TabId, TargetLayout,
    ThemePreference, WorkbenchProjection, WorkspaceInbox, ensure_computer_record,
};
use super::{derive::ordered_computer_ids, spaces::machine_online};

impl WorkbenchProjection {
    /// Forgets a Computer that left the account, with its Spaces, Inbox and Bots.
    pub fn remove_computer(&self, environment_id: &EnvironmentId) {
        if self.lock_state().computers.remove(environment_id).is_some() {
            self.recompute_all();
        }
    }

    /// Forgets every listed Computer that is not in `current`.
    pub(crate) fn keep_listed_computers(&self, current: &BTreeSet<EnvironmentId>) {
        let forgot = {
            let mut state = self.lock_state();
            let before = state.computers.len();
            state
                .computers
                .retain(|id, record| !record.listed || current.contains(id));
            state.computers.len() != before
        };
        if forgot {
            self.recompute_all();
        }
    }

    /// Says whose workbench this is. Everything that another account listed or reported goes in the
    /// same step, whether or not somebody signed out in between.
    pub fn set_account(&self, account: Option<AccountIdentity>) {
        {
            let mut state = self.lock_state();
            if state.account == account {
                return;
            }
            state.account = account;
            state.workspaces.clear();
            state.workspace_inbox = WorkspaceInbox::default();
            state.explainer_available = false;
            state.web_palette_results.clear();
            state.waiting_cursor = None;
            state
                .computers
                .retain(|_, record| !record.listed || record.meta.is_self);
            let front = state.active_environment_id.clone();
            if front.is_some_and(|front| !state.computers.contains_key(&front)) {
                state.active_scene = None;
                state.active_environment_id = None;
                state.active_space_id = None;
                state.active_tab_id = None;
                state.active_pane_id = None;
            }
        }
        self.recompute_all();
    }

    /// Replaces the read-only Bot summaries for a Computer (sourced from `ListBots`/`StreamBots`).
    pub fn set_computer_bots(&self, environment_id: &EnvironmentId, bots: Vec<BotSummaryInfo>) {
        self.set_offered_bots(environment_id, bots, None);
    }

    /// The same with the Bot that a Computer without one offers.
    pub fn set_offered_bots(
        &self,
        environment_id: &EnvironmentId,
        bots: Vec<BotSummaryInfo>,
        first_bot: Option<FirstBotInfo>,
    ) {
        {
            let mut state = self.lock_state();
            let record =
                ensure_computer_record(&mut state, environment_id, environment_id.as_str());
            record.bots = bots;
            record.first_bot = first_bot;
        }
        self.recompute_all();
    }

    /// Replaces the Local Tasks of a Computer that wait for their owner (sourced from `StreamBots`).
    pub fn set_waiting_local_tasks(
        &self,
        environment_id: &EnvironmentId,
        local_tasks: Vec<LocalTaskInboxEntryInfo>,
    ) {
        {
            let mut state = self.lock_state();
            let record =
                ensure_computer_record(&mut state, environment_id, environment_id.as_str());
            record.local_tasks = local_tasks;
        }
        self.recompute_all();
    }

    pub(crate) fn set_feature_problem(
        &self,
        environment_id: &EnvironmentId,
        feature: Feature,
        problem: Option<FeatureProblem>,
    ) {
        {
            let mut state = self.lock_state();
            let record =
                ensure_computer_record(&mut state, environment_id, environment_id.as_str());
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
    pub fn bot_name(&self, environment_id: &EnvironmentId, bot_id: &BotId) -> Option<String> {
        self.lock_state()
            .computers
            .get(environment_id)?
            .bots
            .iter()
            .find(|bot| &bot.id == bot_id)
            .map(|bot| bot.name.clone())
    }

    /// Replaces the Bots that the sidebar leaves out. Search still finds them.
    pub fn set_hidden_bot_ids(&self, bot_ids: BTreeSet<BotId>) {
        {
            let mut state = self.lock_state();
            state.hidden_bot_ids = bot_ids;
        }
        self.recompute_all();
    }

    /// Chooses the Computers that the sidebar lists. Nothing leaves the other slices.
    pub fn set_computer_filter(&self, filter: ComputerFilter) {
        {
            let mut state = self.lock_state();
            if state.computer_filter == filter {
                return;
            }
            state.computer_filter = filter;
        }
        self.recompute_all();
    }

    /// The filter that lists `environment_id` alone.
    #[must_use]
    pub fn filter_for(&self, environment_id: &EnvironmentId) -> ComputerFilter {
        let is_self = self
            .lock_state()
            .computers
            .get(environment_id)
            .is_some_and(|record| record.meta.is_self);
        if is_self {
            ComputerFilter::This
        } else {
            ComputerFilter::Computer(environment_id.clone())
        }
    }

    /// Replaces the Workspaces that the Service listed for `account`. A late answer for another
    /// account is dropped.
    pub fn set_workspaces(
        &self,
        account: &AccountIdentity,
        workspaces: Vec<SidebarWorkspaceItemSlice>,
    ) {
        {
            let mut state = self.lock_state();
            if state.account.as_ref() != Some(account) {
                return;
            }
            state.workspaces = workspaces;
        }
        self.recompute_all();
    }

    /// Whether the account has Explainers, as its page says over `sigo.desktop_bridge.v1`.
    pub fn set_explainers_available(&self, account: Option<&AccountIdentity>, available: bool) {
        {
            let mut state = self.lock_state();
            if state.account.as_ref() != account {
                return;
            }
            state.explainer_available = available;
        }
        self.recompute_all();
    }

    /// Replaces Web-owned Command palette search results returned over `sigo.desktop_bridge.v1` by
    /// the page of `account`.
    pub fn set_web_palette_results(
        &self,
        account: Option<&AccountIdentity>,
        items: Vec<PaletteWebResultItem>,
    ) {
        {
            let mut state = self.lock_state();
            if state.account.as_ref() != account {
                return;
            }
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

    // ---- State mutation APIs ----

    /// Updates shell-level connection and reduced-motion flags.
    pub fn set_shell_flags(&self, connection_state: impl Into<String>, reduced_motion: bool) {
        {
            let mut state = self.lock_state();
            state.connection_state = connection_state.into();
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
        environment_id: Option<EnvironmentId>,
        space_id: Option<SpaceId>,
        tab_id: Option<TabId>,
        pane_id: Option<PaneId>,
    ) {
        {
            let mut state = self.lock_state();
            state.active_environment_id = environment_id;
            state.active_space_id = space_id;
            state.active_tab_id = tab_id;
            state.active_pane_id = pane_id;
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
            if state.active_environment_id.is_none() && meta.is_self {
                state.active_environment_id = Some(env_id.clone());
            }
            if let Some(existing) = state.computers.get_mut(&env_id) {
                existing.meta = meta;
                existing.listed = true;
                existing.meta_before_offline = None;
            } else {
                let mut record = ComputerRecord::new(meta);
                record.listed = true;
                state.computers.insert(env_id, record);
            }
        }
        self.recompute_all();
    }

    /// Marks a Computer offline while preserving its last Inbox and layout snapshots.
    pub fn set_computer_offline(
        &self,
        environment_id: &EnvironmentId,
        offline: ComputerOfflineState,
    ) {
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
    pub fn inbox_subscription_targets(&self) -> Vec<EnvironmentId> {
        let state = self.lock_state();
        ordered_computer_ids(&state)
            .into_iter()
            .filter(|env_id| state.computers.get(env_id).is_some_and(|c| c.meta.online))
            .collect()
    }

    /// Applies a full directory snapshot for `environment_id`.
    pub fn set_directory(
        &self,
        environment_id: &EnvironmentId,
        directory: EnvironmentDirectoryInfo,
    ) {
        {
            let mut state = self.lock_state();
            let record = ensure_computer_record(&mut state, environment_id, &directory.name);
            record.apply_directory_snapshot(directory);
        }
        self.recompute_all();
    }

    /// Applies one incremental `EnvironmentStreamEvent` for `environment_id`.
    pub fn apply_directory_event(
        &self,
        environment_id: &EnvironmentId,
        event: EnvironmentStreamEvent,
    ) {
        {
            let mut state = self.lock_state();
            let record =
                ensure_computer_record(&mut state, environment_id, environment_id.as_str());
            record.apply_directory_event(event);
        }
        self.recompute_all();
    }

    /// Puts `scene` of `environment_id` in front. Spaces of every other target stay listed.
    pub fn set_active_scene(&self, environment_id: &EnvironmentId, scene: LayoutSceneView) {
        {
            let mut state = self.lock_state();
            state.active_environment_id = Some(environment_id.clone());
            state.active_space_id.clone_from(&scene.active_space_id);
            state.active_tab_id.clone_from(&scene.active_tab_id);
            state.active_pane_id.clone_from(&scene.focused_pane_id);
            ensure_computer_record(&mut state, environment_id, environment_id.as_str())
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
    pub fn set_core_layout(&self, environment_id: &EnvironmentId, layout: &CoreLayout) {
        let next = TargetLayout::from(layout);
        {
            let mut state = self.lock_state();
            let layouts =
                &mut ensure_computer_record(&mut state, environment_id, environment_id.as_str())
                    .layouts;
            if layouts.get(&next.core_id) == Some(&next) {
                return;
            }
            layouts.insert(next.core_id.clone(), next);
        }
        self.recompute_all();
    }

    /// The cores of `environment_id` that a layout stream can reach now.
    #[must_use]
    pub fn reachable_cores(&self, environment_id: &EnvironmentId) -> BTreeSet<CoreId> {
        let state = self.lock_state();
        let Some(record) = state.computers.get(environment_id) else {
            return BTreeSet::new();
        };
        record
            .directory
            .iter()
            .flat_map(|directory| &directory.cores)
            .map(|core| &core.core_id)
            .filter(|core_id| record.machine_of_core(core_id).is_none_or(machine_online))
            .cloned()
            .collect()
    }

    /// Updates runtime presentation metadata for one pane (`cols`, `rows`, `control_state`,
    /// `other_holder`, `viewers`, `viewer_presence`, etc.).
    pub fn set_pane_runtime(&self, pane_id: PaneId, runtime: PaneRuntimeInput) {
        {
            let mut state = self.lock_state();
            state.pane_runtime.insert(pane_id, runtime);
        }
        self.recompute_all();
    }

    /// Pushes an output-driven terminal title update for `pane_id`, coalesced at 50ms.
    pub fn push_pane_title(&self, pane_id: &PaneId, title: String, now_ms: u64) -> bool {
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
    pub fn push_pane_cwd(&self, pane_id: &PaneId, cwd: Option<String>, now_ms: u64) -> bool {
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
    pub fn push_pane_progress(&self, pane_id: &PaneId, progress: Option<u32>, now_ms: u64) -> bool {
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
    /// approvals and requests of new devices whose time ran out.
    pub fn flush_coalesced(&self, now_ms: u64) -> Vec<PaneId> {
        let (changed_panes, expired) = {
            let mut state = self.lock_state();
            let mut expired = false;
            for record in state.computers.values_mut() {
                expired |= record.expire_approvals(now_ms);
                expired |= record.expire_device_requests(now_ms.cast_signed());
            }
            (state.coalescer.flush_due(now_ms), expired)
        };
        if expired || !changed_panes.is_empty() {
            self.recompute_all();
        }
        changed_panes
    }
}
