use super::{
    BTreeMap, ComputerRecord, PaneCardSlice, PaneChromeSlice, PaneContent, PaneId,
    PaneOverviewSlice, ProjectionState, TabBarSlice, TabTerminalProgramInfo, agent_title,
    given_name, inbox_entry_for_terminal,
};
use crate::PaneRest;

/// Every pane of the active Space in the order of its tabs (design decision 0266). `tab_bar` and
/// `chromes` are what the tabs and the panes themselves show, so a pane has one title everywhere.
pub(super) fn project_pane_overview(
    record: Option<&ComputerRecord>,
    state: &ProjectionState,
    tab_bar: &TabBarSlice,
    chromes: &BTreeMap<PaneId, PaneChromeSlice>,
) -> PaneOverviewSlice {
    let mut overview = PaneOverviewSlice {
        environment_id: tab_bar.environment_id.clone(),
        space_id: tab_bar.space_id.clone(),
        space_name: tab_bar.space_name.clone(),
        online: record.is_some_and(|record| record.meta.online),
        panes: Vec::new(),
    };
    let (Some(record), Some(active)) = (record, &state.active_scene) else {
        return overview;
    };
    let scene = &active.scene;
    let Some(space) = scene
        .model
        .spaces
        .iter()
        .find(|space| Some(&space.id) == tab_bar.space_id.as_ref())
    else {
        return overview;
    };
    let terminals = record.terminal_lookup(&scene.core_id);
    // The branch of a folder is that of the innermost checkout around it.
    let branch_of = |folder: &str| {
        scene
            .repositories
            .values()
            .flat_map(|repository| {
                let checkout = &repository.checkout;
                let worktrees = &repository.worktrees;
                std::iter::once((&checkout.path, &checkout.branch))
                    .chain(worktrees.iter().map(|one| (&one.path, &one.branch)))
            })
            .filter(|(path, _)| std::path::Path::new(folder).starts_with(path))
            .max_by_key(|(path, _)| path.len())
            .and_then(|(_, branch)| branch.clone())
    };

    for tab in &space.tabs {
        let panes = tab.panes();
        for pane in &panes {
            let Some(chrome) = chromes.get(&pane.id) else {
                continue;
            };
            let program = match &pane.content {
                PaneContent::Terminal { terminal_id } => terminals
                    .get(terminal_id)
                    .and_then(|(_, terminal)| terminal.program.as_ref()),
                _ => None,
            };
            let entry = chrome
                .terminal_id
                .as_ref()
                .zip(chrome.core_id.as_ref())
                .and_then(|(terminal, core)| {
                    inbox_entry_for_terminal(&record.inbox_entries, core, terminal)
                });
            // An agent turns the spinner in its title many times a second.
            let title = program
                .filter(|program| program.agent)
                .zip(chrome.terminal_id.as_ref())
                .and_then(|(program, terminal)| {
                    let program = TabTerminalProgramInfo {
                        key: program.key.clone(),
                        name: program.name.clone(),
                        agent: true,
                    };
                    agent_title(&chrome.title, terminal, &program)
                })
                .unwrap_or_else(|| chrome.title.clone());
            overview.panes.push(PaneCardSlice {
                pane_id: pane.id.clone(),
                tab_id: tab.id.clone(),
                core_id: chrome.core_id.clone(),
                terminal_id: chrome.terminal_id.clone(),
                given_name: given_name(tab, &panes, pane, program).map(str::to_owned),
                title,
                cwd: chrome.cwd.clone(),
                branch: chrome.cwd.as_deref().and_then(branch_of),
                file_path: chrome.file_path.clone(),
                program_key: chrome.program_key.clone(),
                is_agent: chrome.is_agent,
                rest: if chrome.terminal_id.is_none() || chrome.is_agent {
                    PaneRest::Busy
                } else if chrome.exited {
                    PaneRest::Ended
                } else if program.is_none_or(|program| program.key == "shell") {
                    PaneRest::AtPrompt
                } else {
                    PaneRest::Busy
                },
                agent_state: chrome.agent_state.clone(),
                since: entry.and_then(|entry| entry.since),
                message: entry.and_then(|entry| entry.message.clone()),
                focused: chrome.focused,
            });
        }
    }
    overview
}
