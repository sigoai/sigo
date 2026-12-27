use super::{
    BTreeMap, ComputerRecord, CoreId, PaneId, PaneNode, ProjectedCoreDirectoryInfo,
    ProjectedMachineTargetInfo, ProjectedTerminalInfo, ProjectedTerminalProgramInfo,
    ProjectionState, RemoteMachineGroupSlice, SidebarSpaceSlice, SidebarTerminalSlice, SpaceId,
    SpaceModel, TabModel, TargetLayout, TerminalId, agent_state_for_terminal,
    group_spaces_by_worktree, higher_agent_state,
};

/// Where a terminal is in the layout of its target.
pub(super) struct TerminalPlace {
    pub(super) space_id: SpaceId,
    pub(super) space_name: String,
    pub(super) pane_id: PaneId,
    pub(super) given_name: Option<String>,
}

#[derive(Default)]
pub(super) struct ProjectedSpaces {
    pub(super) spaces: Vec<SidebarSpaceSlice>,
    /// By `(core_id, terminal_id)`.
    pub(super) places: BTreeMap<(CoreId, TerminalId), TerminalPlace>,
}

pub(super) fn project_computer_spaces(
    record: &ComputerRecord,
    state: &ProjectionState,
) -> ProjectedSpaces {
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
    let space_by_id: BTreeMap<&SpaceId, &SpaceModel> =
        layout.spaces.iter().map(|s| (&s.id, s)).collect();
    let terminal_lookup = record.terminal_lookup(&layout.core_id);
    let machine = record.machine_of_core(&layout.core_id);
    let in_front = state.active_scene.as_ref().is_some_and(|active| {
        active.environment_id == record.meta.environment_id
            && active.scene.core_id == layout.core_id
    });

    for entry in grouped {
        let space_model = space_by_id.get(&entry.space_id).copied();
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
                        let core_id = listed.map_or(&layout.core_id, |(core, _)| &core.core_id);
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
            active: in_front && Some(&entry.space_id) == state.active_space_id.as_ref(),
            folder,
            checkout_path,
            is_remote_machine: machine.is_some(),
            machine_name: machine.map(|machine| machine.name.clone()),
            online: record.meta.online && machine.is_none_or(machine_online),
            terminals,
        });
    }
}

pub(super) fn machine_online(machine: &ProjectedMachineTargetInfo) -> bool {
    matches!(
        machine.state.as_str(),
        "connected" | "online" | "ready" | "live"
    )
}

/// A name that a person gave. A new agent is named after its program, which is no name: as in its
/// tab, its live title says more.
pub(super) fn chosen_name<'a>(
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
pub(super) fn sidebar_terminal(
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
        || non_empty_title(&term.title, term.name.as_deref(), term.terminal_id.as_str()),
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

pub(super) fn project_remote_machines(
    record: &ComputerRecord,
    spaces: &[SidebarSpaceSlice],
) -> Vec<RemoteMachineGroupSlice> {
    let mut space_counts: BTreeMap<&CoreId, u32> = BTreeMap::new();
    for space in spaces {
        if let Some(machine) = record.machine_of_core(&space.core_id) {
            *space_counts.entry(&machine.id).or_insert(0) += 1;
        }
    }
    let mut terminal_counts: BTreeMap<CoreId, u32> = BTreeMap::new();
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
                space_count: space_counts.get(&machine.id).copied().unwrap_or(0),
                since_ms: machine.since_ms,
            }
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));
    out
}

pub(super) fn non_empty_title(title: &str, name: Option<&str>, fallback: &str) -> String {
    let trimmed = title.trim();
    if !trimmed.is_empty() {
        return trimmed.to_owned();
    }
    if let Some(n) = name.map(str::trim).filter(|s| !s.is_empty()) {
        return n.to_owned();
    }
    fallback.to_owned()
}
