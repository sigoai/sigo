use super::{
    BTreeMap, CHAT_PROGRAMS, ComputerRecord, LayoutSceneView, PaneChromeSlice, PaneContent, PaneId,
    PaneNode, ProjectedCoreDirectoryInfo, ProjectedTerminalInfo, ProjectionState, TabBarSlice,
    TabId, TabItemSlice, TabLabelPane, TabLabelTerminalInfo, TabModel, TabTerminalProgramInfo,
    TerminalId, agent_state_for_terminal, chosen_name, higher_agent_state,
    inbox_entry_for_terminal, is_telling_agent_title, shown_agent_state, tab_display_title,
};

/// Resolves the live display title for a terminal pane from the VT coalescer, the Host directory
/// (`status.title` / `sigo.prompt` / session title), and the Inbox entry.
///
/// For agent terminals, an empty or unnamed coalesced VT title (such as `"Antigravity"`,
/// `"Claude Code"`, a path, or `user@host`) must not shadow a telling Host directory or Inbox
/// title.
fn live_terminal_title(
    terminal_id: &TerminalId,
    program: Option<&TabTerminalProgramInfo>,
    coalesced: Option<&str>,
    dir_title: Option<&str>,
    inbox_title: Option<&str>,
) -> Option<String> {
    let telling = |text: Option<&str>| -> Option<String> {
        let trimmed = text?.trim();
        if trimmed.is_empty() || trimmed == terminal_id.as_str() {
            return None;
        }
        if let Some(prog) = program.filter(|p| p.agent)
            && !is_telling_agent_title(trimmed, terminal_id, prog)
        {
            return None;
        }
        Some(trimmed.to_owned())
    };

    telling(coalesced)
        .or_else(|| telling(dir_title))
        .or_else(|| telling(inbox_title))
}

/// The active tab, the tabs of the active Space (`space_name` is left to the caller), every pane
/// in them, and who else watches the active tab.
pub(super) fn project_active_tab_and_panes(
    active_record: Option<&ComputerRecord>,
    state: &ProjectionState,
) -> (
    Option<TabId>,
    TabBarSlice,
    BTreeMap<PaneId, PaneChromeSlice>,
    String,
) {
    let mut tab_bar = TabBarSlice::default();
    let Some(record) = active_record else {
        return (None, tab_bar, BTreeMap::new(), String::new());
    };
    tab_bar.environment_id = Some(record.meta.environment_id.clone());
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

    tab_bar.core_id = Some(layout.core_id.clone());

    let term_lookup = record.terminal_lookup(&layout.core_id);
    let active_space = layout
        .model
        .spaces
        .iter()
        .find(|s| Some(&s.id) == state.active_space_id.as_ref())
        .or_else(|| layout.model.spaces.first());

    let Some(space) = active_space else {
        return (None, tab_bar, BTreeMap::new(), String::new());
    };
    tab_bar.space_id = Some(space.id.clone());

    let active_tab_id = if state.active_tab_id.is_some()
        && space
            .tabs
            .iter()
            .any(|t| Some(&t.id) == state.active_tab_id.as_ref())
    {
        state.active_tab_id.clone()
    } else {
        space.tabs.first().map(|t| t.id.clone())
    };

    let mut pane_slices: BTreeMap<PaneId, PaneChromeSlice> = BTreeMap::new();
    let mut viewer_presence = String::new();

    for tab in &space.tabs {
        let is_active_tab = Some(&tab.id) == active_tab_id.as_ref();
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
                layout.zoomed_pane_id.as_ref() == Some(&pane.id),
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
    term_lookup: &BTreeMap<TerminalId, (&ProjectedCoreDirectoryInfo, &ProjectedTerminalInfo)>,
    state: &ProjectionState,
) -> TabItemSlice {
    let mut addresses = Vec::new();
    let mut terminals: Vec<TabLabelTerminalInfo> = Vec::new();
    let mut agent_state: Option<String> = None;
    let mut unread = false;
    let mut available = panes.is_empty();

    for pane in panes {
        let PaneContent::Terminal { terminal_id } = &pane.content else {
            available = true;
            addresses.push(TabLabelPane::Other(pane.id.clone()));
            continue;
        };
        addresses.push(TabLabelPane::Terminal(terminal_id.clone()));
        let dir_entry = term_lookup.get(terminal_id).copied();
        available |= record.meta.online && dir_entry.is_some();
        let core_id = dir_entry.map_or(&layout.core_id, |(c, _)| &c.core_id);
        let inbox_entry = inbox_entry_for_terminal(&record.inbox_entries, core_id, terminal_id);
        if let Some(entry) = inbox_entry {
            let shown = shown_agent_state(entry);
            unread |= !entry.mark.read && shown == Some("Done");
            agent_state = higher_agent_state(agent_state, shown);
        }
        let program =
            dir_entry
                .and_then(|(_, t)| t.program.as_ref())
                .map(|p| TabTerminalProgramInfo {
                    key: p.key.clone(),
                    name: p.name.clone(),
                    agent: p.agent,
                });
        let title = live_terminal_title(
            terminal_id,
            program.as_ref(),
            state
                .coalescer
                .published(&pane.id)
                .and_then(|c| c.title.as_deref()),
            dir_entry.map(|(_, t)| t.title.as_str()),
            inbox_entry.map(|e| e.title.as_str()),
        )
        .or_else(|| pane.title.clone())
        .unwrap_or_default();
        terminals.push(TabLabelTerminalInfo {
            address: terminal_id.clone(),
            title,
            program,
        });
    }

    let lead = terminals
        .iter()
        .find(|t| t.program.as_ref().is_some_and(|p| p.agent))
        .or_else(|| {
            terminals
                .iter()
                .find(|t| matches!(addresses.first(), Some(TabLabelPane::Terminal(id)) if id == &t.address))
        });
    let mut terminal_ids: Vec<TerminalId> = Vec::with_capacity(terminals.len());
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
    term_lookup: &BTreeMap<TerminalId, (&ProjectedCoreDirectoryInfo, &ProjectedTerminalInfo)>,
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
                pane_id: Some(pane.id.clone()),
                environment_id: Some(record.meta.environment_id.clone()),
                core_id: Some(layout.core_id.clone()),
                terminal_id: None,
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
                focused: state.active_pane_id.as_ref() == Some(&pane.id),
                zoomed,
                solo,
                exited: false,
                exit_code: None,
                fit_locked: false,
            }
        }
        PaneContent::Empty => PaneChromeSlice {
            pane_id: Some(pane.id.clone()),
            environment_id: Some(record.meta.environment_id.clone()),
            core_id: Some(layout.core_id.clone()),
            title: pane.title.clone().unwrap_or_default(),
            focused: state.active_pane_id.as_ref() == Some(&pane.id),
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
            let tab_program = program.map(|p| TabTerminalProgramInfo {
                key: p.key.clone(),
                name: p.name.clone(),
                agent: p.agent,
            });
            // A terminal without a title is titled with its own address, which names nothing.
            let telling_plain = |text: Option<&str>| {
                text.map(str::trim)
                    .filter(|t| !t.is_empty() && *t != terminal_id.as_str())
                    .map(str::to_owned)
            };
            let title = chosen_name(pane.title.as_deref(), program)
                .map(str::to_owned)
                .or_else(|| {
                    live_terminal_title(
                        terminal_id,
                        tab_program.as_ref(),
                        coalesced.and_then(|c| c.title.as_deref()),
                        dir_entry.map(|(_, t)| t.title.as_str()),
                        inbox_detail.map(|d| d.title.as_str()),
                    )
                })
                .or_else(|| telling_plain(dir_entry.and_then(|(_, t)| t.name.as_deref())))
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
            // Any supported agent has however it was started, but not on a Remote machine (ADR-0086).
            let chat_available = !exited
                && !is_remote_machine
                && program.is_some_and(|p| p.agent && CHAT_PROGRAMS.contains(&p.key.as_str()));
            let exit_code = dir_entry
                .and_then(|(_, t)| t.exit_code)
                .or_else(|| runtime.and_then(|r| r.exit_code));

            PaneChromeSlice {
                pane_id: Some(pane.id.clone()),
                environment_id: Some(record.meta.environment_id.clone()),
                core_id: Some(core_id),
                terminal_id: Some(terminal_id.clone()),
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
                focused: state.active_pane_id.as_ref() == Some(&pane.id),
                zoomed,
                solo,
                exited,
                exit_code,
                fit_locked: runtime.is_some_and(|r| r.fit_locked),
            }
        }
    }
}
