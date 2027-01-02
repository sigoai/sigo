use super::{
    ActiveScene, BTreeSet, BotId, BotSummaryInfo, ComputerFilter, ComputerMetadataInput,
    ComputerOfflineState, ComputerRecord, CoreId, CoreLayout, Density, EnvironmentDirectoryInfo,
    EnvironmentId, EnvironmentStreamEvent, Feature, FeatureProblem, LayoutSceneView,
    LocalTaskInboxEntryInfo, PaletteWebResultItem, PaneId, PaneRuntimeInput, ResolvedTheme,
    SidebarWorkspaceItemSlice, SpaceId, TabId, TargetLayout, ThemePreference, WorkbenchProjection,
    ensure_computer_record,
};
use super::{derive::ordered_computer_ids, spaces::machine_online};

impl WorkbenchProjection {
    /// Forgets a Computer that left the account, with its Spaces, Inbox and Bots.
    pub fn remove_computer(&self, environment_id: &EnvironmentId) {
        if self.lock_state().computers.remove(environment_id).is_some() {
            self.recompute_all();
        }
    }

    /// Replaces the read-only Bot summaries for a Computer (sourced from `ListBots`/`StreamBots`).
    pub fn set_computer_bots(&self, environment_id: &EnvironmentId, bots: Vec<BotSummaryInfo>) {
        {
            let mut state = self.lock_state();
            let record =
                ensure_computer_record(&mut state, environment_id, environment_id.as_str());
            record.bots = bots;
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

    /// Replaces the Workspaces summary list sourced from `sigo-service-client`. `None` says that
    /// the Service has not answered.
    pub fn set_workspaces(&self, workspaces: Option<Vec<SidebarWorkspaceItemSlice>>) {
        {
            let mut state = self.lock_state();
            state.workspaces = workspaces;
        }
        self.recompute_all();
    }

    /// Whether somebody who mentioned the person waits, as the Service says it.
    pub(crate) fn set_mention_waiting(&self, waiting: bool) {
        self.lock_state().mention_waiting = waiting;
        self.recompute_all();
    }

    /// The same from the Web surface, which knows the open Workspace before the Service sums it up.
    pub fn report_waiting_mentions(&self, waiting: bool) {
        self.set_mention_waiting(waiting);
        self.inner.mentions_reported.notify_one();
    }

    /// Resolves once the Web surface reported.
    pub(crate) async fn mentions_reported(&self) {
        self.inner.mentions_reported.notified().await;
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
            state.mention_waiting = false;
            state.web_palette_results.clear();
            state.web_palette_query.clear();
        }
        self.recompute_all();
    }

    /// Replaces Web-owned Command palette search results returned over `sigo.desktop_bridge.v1`
    /// with the answer to `query`.
    pub fn set_web_palette_results(&self, query: String, items: Vec<PaletteWebResultItem>) {
        {
            let mut state = self.lock_state();
            state.web_palette_results = items;
            state.web_palette_query = query;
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
                existing.meta_before_offline = None;
            } else {
                state.computers.insert(env_id, ComputerRecord::new(meta));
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
        // These events carry no directory data. An idle heartbeat must not recreate a removed
        // Computer or rebuild every projection slice.
        if matches!(
            event,
            EnvironmentStreamEvent::Heartbeat { .. }
                | EnvironmentStreamEvent::CaughtUp { .. }
                | EnvironmentStreamEvent::ExplainerReady(_)
        ) {
            return;
        }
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
    /// approvals whose time ran out.
    pub fn flush_coalesced(&self, now_ms: u64) -> Vec<PaneId> {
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
}
