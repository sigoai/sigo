use super::{
    BTreeMap, ComputerFilter, ComputerGroupSlice, ComputerInboxSource, CoreId, EnvironmentId,
    Feature, InboxProjectionOptions, PaletteComputerItem, PaletteInboxItem, PaletteIndexSlice,
    PaletteSpaceItem, PaletteTerminalItem, PaneChromeSlice, PaneId, PaneOverviewSlice,
    ProjectionState, SidebarBotsSlice, SidebarInboxSlice, SidebarSpacesSlice, SpaceId, TabBarSlice,
    TerminalId, WindowChromeSlice, agent_state_for_terminal, non_empty_title, own_problem,
    project_active_tab_and_panes, project_computer_spaces, project_pane_overview,
    project_remote_machines, project_sidebar_bots, project_unified_inbox,
};

type SpaceNames = BTreeMap<EnvironmentId, BTreeMap<(CoreId, TerminalId), String>>;

struct ComputerSlices {
    sidebar_spaces_slice: SidebarSpacesSlice,
    space_name_maps: SpaceNames,
    palette_computers: Vec<PaletteComputerItem>,
    palette_spaces: Vec<PaletteSpaceItem>,
    palette_terminals: Vec<PaletteTerminalItem>,
}

fn project_computers(state: &ProjectionState, ordered_all_ids: &[EnvironmentId]) -> ComputerSlices {
    let mut space_name_maps: SpaceNames = BTreeMap::new();
    let mut computer_groups: Vec<ComputerGroupSlice> = Vec::new();
    let mut palette_computers: Vec<PaletteComputerItem> = Vec::new();
    let mut palette_spaces: Vec<PaletteSpaceItem> = Vec::new();
    let mut palette_terminals: Vec<PaletteTerminalItem> = Vec::new();

    for env_id in ordered_all_ids {
        let Some(record) = state.computers.get(env_id) else {
            continue;
        };
        let grouped = project_computer_spaces(record, state);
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
                                    term.terminal_id.as_str(),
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
            .map(|active| active.scene.core_id.clone()),
        active_space_id: state.active_space_id.clone(),
        shown_environment_id: shown_environment_id(state),
        computers: computer_groups,
    };

    ComputerSlices {
        sidebar_spaces_slice,
        space_name_maps,
        palette_computers,
        palette_spaces,
        palette_terminals,
    }
}

/// The one Computer the sidebar lists, or `None` for all of them. A chosen Computer that is not in
/// the account (any more, or yet) gives way to this one; the choice itself stays.
fn shown_environment_id(state: &ProjectionState) -> Option<EnvironmentId> {
    if !state.signed_in || state.computers.len() < 2 {
        return None;
    }
    let this = || {
        state
            .computers
            .iter()
            .find(|(_, record)| record.meta.is_self)
            .map(|(id, _)| id.clone())
    };
    match &state.computer_filter {
        ComputerFilter::All => None,
        ComputerFilter::Computer(id) if state.computers.contains_key(id) => Some(id.clone()),
        ComputerFilter::This | ComputerFilter::Computer(_) => this(),
    }
}

fn project_inbox(
    state: &ProjectionState,
    ordered_all_ids: &[EnvironmentId],
    space_name_maps: &SpaceNames,
) -> SidebarInboxSlice {
    let empty_map = BTreeMap::new();
    let inbox_sources: Vec<ComputerInboxSource<'_>> = ordered_all_ids
        .iter()
        .filter_map(|env_id| {
            let record = state.computers.get(env_id)?;
            let space_names = space_name_maps.get(env_id).unwrap_or(&empty_map);
            Some(ComputerInboxSource {
                environment_id: env_id,
                computer_name: record.meta.name.as_str(),
                offline: !record.meta.online,
                snapshot: &record.inbox,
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

    inbox_slice.problem = own_problem(state, Feature::Inbox);

    inbox_slice
}

pub(super) struct Projection {
    pub(super) window_chrome_slice: WindowChromeSlice,
    pub(super) sidebar_spaces_slice: SidebarSpacesSlice,
    pub(super) sidebar_bots_slice: SidebarBotsSlice,
    pub(super) inbox_slice: SidebarInboxSlice,
    pub(super) tab_bar_slice: TabBarSlice,
    pub(super) pane_overview_slice: PaneOverviewSlice,
    pub(super) palette_slice: PaletteIndexSlice,
    pub(super) pane_slices: BTreeMap<PaneId, PaneChromeSlice>,
}

pub(super) fn derive(state: &ProjectionState) -> Projection {
    let ordered_all_ids = ordered_computer_ids(state);
    let ComputerSlices {
        sidebar_spaces_slice,
        space_name_maps,
        palette_computers,
        palette_spaces,
        palette_terminals,
    } = project_computers(state, &ordered_all_ids);
    let inbox_slice = project_inbox(state, &ordered_all_ids, &space_name_maps);
    // Build SidebarBotsSlice and palette Bots/Workspaces entries (independent of sigo.webview).
    let (sidebar_bots_slice, palette_bots, palette_workspaces) =
        project_sidebar_bots(state, &ordered_all_ids);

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
    let active_record = state
        .active_environment_id
        .as_ref()
        .and_then(|id| state.computers.get(id));
    let active_computer_name = active_record
        .map(|r| r.meta.name.clone())
        .unwrap_or_default();
    let active_freshness =
        active_record.map_or_else(|| String::from("fresh"), |r| r.freshness.label().to_owned());
    let space_name = |environment_id: Option<&EnvironmentId>,
                      core_id: Option<&CoreId>,
                      space_id: Option<&SpaceId>| {
        sidebar_spaces_slice
            .computers
            .iter()
            .flat_map(|computer| &computer.spaces)
            .find(|space| {
                Some(&space.environment_id) == environment_id
                    && Some(&space.core_id) == core_id
                    && Some(&space.space_id) == space_id
            })
            .map(|space| space.display_name.clone())
            .unwrap_or_default()
    };
    let active_space_name = state
        .active_scene
        .as_ref()
        .map(|active| {
            space_name(
                Some(&active.environment_id),
                Some(&active.scene.core_id),
                state.active_space_id.as_ref(),
            )
        })
        .unwrap_or_default();

    let (active_tab_id, mut tab_bar_slice, pane_slices, active_viewer_presence) =
        project_active_tab_and_panes(active_record, state);
    tab_bar_slice.space_name = space_name(
        tab_bar_slice.environment_id.as_ref(),
        tab_bar_slice.core_id.as_ref(),
        tab_bar_slice.space_id.as_ref(),
    );

    let pane_overview_slice =
        project_pane_overview(active_record, state, &tab_bar_slice, &pane_slices);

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
        web_results_query: state.web_palette_query.clone(),
    };

    Projection {
        window_chrome_slice,
        sidebar_spaces_slice,
        sidebar_bots_slice,
        inbox_slice,
        tab_bar_slice,
        pane_overview_slice,
        palette_slice,
        pane_slices,
    }
}
pub(super) fn ordered_computer_ids(state: &ProjectionState) -> Vec<EnvironmentId> {
    let mut ids: Vec<EnvironmentId> = state.computers.keys().cloned().collect();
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
