use super::{
    Candidate, CoreId, EnvironmentId, InboxTarget, PaletteBotItem, PaletteCommandInput,
    PaletteComputerItem, PaletteInboxItem, PaletteItemId, PaletteQueryRequest, PaletteResultRow,
    PaletteRowLabel, PaletteRowLead, PaletteSpaceItem, PaletteTargetId, PaletteTerminalItem,
    PaletteWebResultItem, PaletteWorkspaceItem, SpaceId, TerminalId, plain_text,
};

pub(super) fn status_dot_for_agent_state(state: Option<&str>) -> Option<String> {
    match state {
        Some("Needs you" | "Error") => Some(String::from("attention")),
        Some("In progress") => Some(String::from("active")),
        Some("Done") => Some(String::from("done")),
        _ => None,
    }
}

fn canonical_space_subtitle(space: &PaletteSpaceItem) -> String {
    let mut parts: Vec<&str> = Vec::new();
    if !space.computer_name.is_empty() {
        parts.push(&space.computer_name);
    }
    if let Some(machine) = &space.machine_name {
        parts.push(machine);
    }
    if let Some(branch) = &space.branch
        && !branch.is_empty()
    {
        parts.push(branch);
    } else if !space.folder.is_empty() {
        parts.push(&space.folder);
    }
    if parts.is_empty() {
        String::from("This computer")
    } else {
        parts.join(" · ")
    }
}

/// Environment, core and ID. Two cores can use one Space ID.
pub(super) type SpaceKey<'a> = (&'a EnvironmentId, &'a CoreId, &'a SpaceId);

pub(super) fn space_key(space: &PaletteSpaceItem) -> SpaceKey<'_> {
    (&space.environment_id, &space.core_id, &space.space_id)
}

pub(super) fn space_candidate(
    space: &PaletteSpaceItem,
    request: &PaletteQueryRequest,
    status_dot: Option<String>,
    computer_offline: bool,
) -> Option<Candidate> {
    let display_name = if space.display_name.trim().is_empty() {
        String::from("Space")
    } else {
        space.display_name.clone()
    };
    let is_current = request.active_space_id.as_ref() == Some(&space.space_id)
        && request.active_core_id.as_ref() == Some(&space.core_id)
        && request.active_environment_id.as_ref() == Some(&space.environment_id);
    let mut meta = canonical_space_subtitle(space);
    if computer_offline {
        meta = if space.computer_name.is_empty() {
            String::from("Offline")
        } else {
            format!("{} · Offline", space.computer_name)
        };
    }
    let mut search_fields = vec![
        space.computer_name.clone(),
        space.folder.clone(),
        space.space_id.to_string(),
    ];
    search_fields.extend(space.branch.clone());
    search_fields.extend(space.machine_name.clone());
    let id = format!(
        "space:{}:{}:{}",
        space.environment_id, space.core_id, space.space_id
    );
    Some(Candidate {
        row: PaletteResultRow {
            id: id.parse().ok()?,
            item_kind: String::from("space"),
            kind_label: String::from("Space"),
            lead: PaletteRowLead::space(),
            title: plain_text(&display_name),
            full_title: display_name.clone(),
            labels: Vec::new(),
            meta_match: None,
            meta,
            open_count_label: None,
            status_dot,
            kbd: None,
            disabled: false,
            current: is_current,
            enterable: true,
            target_id: PaletteTargetId::of(&space.space_id)?,
            target_route: String::new(),
            inbox_target: None,
            pane_id: None,
            copy_text: None,
            environment_id: Some(space.environment_id.clone()),
            core_id: Some(space.core_id.clone()),
            space_id: Some(space.space_id.clone()),
            space_name: Some(display_name),
        },
        search_fields,
        pane_name: None,
        kind_rank: 1,
        is_needs_you: false,
        is_web_section: false,
        web_section_label: None,
        labels: Vec::new(),
        found_by_page: false,
    })
}

/// Two cores can use one terminal ID, so a row ID has all of the key.
pub(super) fn terminal_row_id(
    environment_id: Option<&EnvironmentId>,
    core_id: Option<&CoreId>,
    terminal_id: &TerminalId,
) -> Option<PaletteItemId> {
    let environment_id = environment_id.map_or("", EnvironmentId::as_str);
    let core_id = core_id.map_or("", CoreId::as_str);
    format!("terminal:{environment_id}:{core_id}:{terminal_id}")
        .parse()
        .ok()
}

pub(super) fn terminal_copy_text(terminal: &PaletteTerminalItem) -> String {
    match terminal.machine_name.as_deref().map(str::trim) {
        Some(machine) if terminal.is_remote_machine && !machine.is_empty() => {
            format!("{machine}/{}", terminal.terminal_id)
        }
        _ => terminal.terminal_id.to_string(),
    }
}

pub(super) fn terminal_candidate(terminal: &PaletteTerminalItem) -> Option<Candidate> {
    let title = if !terminal.title.trim().is_empty() {
        terminal.title.clone()
    } else if let Some(program) = &terminal.program_name {
        program.clone()
    } else {
        String::from("Terminal")
    };
    let state = terminal.agent_state.as_deref();
    let status_dot = status_dot_for_agent_state(state);
    let state_meta = match state {
        Some("Needs you") => Some("Waiting for reply"),
        Some("Error") => Some("Error"),
        Some("In progress") => Some("Working"),
        Some("Done") => Some("Done"),
        _ => None,
    };
    let mut meta_parts: Vec<&str> = Vec::new();
    if let Some(sm) = state_meta {
        meta_parts.push(sm);
    }
    if let Some(space_name) = &terminal.space_name
        && !space_name.is_empty()
    {
        meta_parts.push(space_name);
    } else if !terminal.computer_name.is_empty() {
        meta_parts.push(&terminal.computer_name);
    }
    if let Some(machine_name) = &terminal.machine_name
        && terminal.is_remote_machine
        && !machine_name.is_empty()
    {
        meta_parts.push(machine_name);
    }
    let meta = meta_parts.join(" · ");
    let mut search_fields = vec![terminal.computer_name.clone()];
    if let Some(space_name) = &terminal.space_name {
        search_fields.push(space_name.clone());
    }
    if let Some(program_name) = &terminal.program_name {
        search_fields.push(program_name.clone());
    }
    if let Some(machine_name) = &terminal.machine_name {
        search_fields.push(machine_name.clone());
    }
    if let Some(st) = state {
        search_fields.push(st.to_owned());
    }
    let id = terminal_row_id(
        Some(&terminal.environment_id),
        Some(&terminal.core_id),
        &terminal.terminal_id,
    )?;
    Some(Candidate {
        row: PaletteResultRow {
            id,
            item_kind: String::from("terminal"),
            kind_label: String::from("Terminal"),
            lead: PaletteRowLead::program(terminal.program_key.as_deref()),
            title: plain_text(&title),
            full_title: title,
            labels: Vec::new(),
            meta_match: None,
            meta,
            open_count_label: None,
            status_dot,
            kbd: None,
            disabled: false,
            current: false,
            enterable: false,
            target_id: PaletteTargetId::of(&terminal.terminal_id)?,
            target_route: String::new(),
            inbox_target: None,
            pane_id: terminal.pane_id.clone(),
            copy_text: Some(terminal_copy_text(terminal)),
            environment_id: Some(terminal.environment_id.clone()),
            core_id: Some(terminal.core_id.clone()),
            space_id: terminal.space_id.clone(),
            space_name: terminal.space_name.clone(),
        },
        search_fields,
        pane_name: None,
        kind_rank: 2,
        is_needs_you: matches!(state, Some("Needs you" | "Error")),
        is_web_section: false,
        web_section_label: None,
        labels: Vec::new(),
        found_by_page: false,
    })
}

pub(super) fn computer_candidate(computer: &PaletteComputerItem) -> Option<Candidate> {
    let name = if computer.name.trim().is_empty() {
        String::from("Computer")
    } else {
        computer.name.clone()
    };
    let meta = if computer.is_self {
        if computer.online {
            String::from("This computer · Online")
        } else {
            String::from("This computer · Offline")
        }
    } else if computer.online {
        match computer.latency_ms {
            Some(ms) => format!("Online · {ms} ms"),
            None => String::from("Online"),
        }
    } else {
        String::from("Offline")
    };
    let id = format!("computer:{}", computer.environment_id);
    Some(Candidate {
        row: PaletteResultRow {
            id: id.parse().ok()?,
            item_kind: String::from("computer"),
            kind_label: String::from("Computer"),
            lead: PaletteRowLead {
                kind: String::from("icon"),
                value: String::from("laptop"),
                tone: 0,
            },
            title: plain_text(&name),
            full_title: name,
            labels: Vec::new(),
            meta_match: None,
            meta,
            open_count_label: None,
            status_dot: if computer.online {
                None
            } else {
                Some(String::from("attention"))
            },
            kbd: None,
            disabled: false,
            current: false,
            enterable: false,
            target_id: PaletteTargetId::of(&computer.environment_id)?,
            target_route: String::new(),
            inbox_target: None,
            pane_id: None,
            copy_text: None,
            environment_id: Some(computer.environment_id.clone()),
            core_id: None,
            space_id: None,
            space_name: None,
        },
        search_fields: vec![computer.status.clone()],
        pane_name: None,
        kind_rank: 5,
        is_needs_you: false,
        is_web_section: false,
        web_section_label: None,
        labels: Vec::new(),
        found_by_page: false,
    })
}

pub(super) fn inbox_candidate(
    entry: &PaletteInboxItem,
    terminals: &[PaletteTerminalItem],
    bots: &[PaletteBotItem],
) -> Option<Candidate> {
    let title = if !entry.title.trim().is_empty() {
        entry.title.clone()
    } else if !entry.agent.trim().is_empty() {
        entry.agent.clone()
    } else if entry.target.as_terminal().is_some() {
        String::from("Terminal")
    } else {
        String::from("Task")
    };
    let state_label = match entry.state.as_str() {
        "Needs you" => "Waiting for reply",
        other => other,
    };
    let mut meta_parts: Vec<&str> = Vec::new();
    if !state_label.is_empty() {
        meta_parts.push(state_label);
    }
    if !entry.space_name.is_empty() {
        meta_parts.push(&entry.space_name);
    } else if !entry.computer_name.is_empty() {
        meta_parts.push(&entry.computer_name);
    }
    let meta = meta_parts.join(" · ");
    let (id, target_id, kind_label, disabled) = match &entry.target {
        InboxTarget::Terminal(target) => (
            format!(
                "inbox:{}:{}:{}",
                target.environment_id, target.core_id, target.terminal_id
            ),
            PaletteTargetId::of(&target.terminal_id)?,
            "Terminal",
            entry.computer_offline,
        ),
        // The Bot page explains an offline Computer itself, so the row stays usable.
        InboxTarget::BotConversation(target) => (
            format!("inbox:bot:{}:{}", target.bot_id, target.task_id),
            PaletteTargetId::of(&target.task_id)?,
            "Bot",
            false,
        ),
        // Its card explains an offline Computer as well.
        InboxTarget::LocalTask(target) => (
            format!("inbox:task:{}:{}", target.bot_id, target.task_id),
            PaletteTargetId::of(&target.task_id)?,
            "Bot",
            false,
        ),
    };
    let bot_id = match &entry.target {
        InboxTarget::Terminal(_) => None,
        InboxTarget::BotConversation(target) | InboxTarget::LocalTask(target) => {
            Some(&target.bot_id)
        }
    };
    let lead = match bot_id {
        None => PaletteRowLead::program(Some(&entry.agent)),
        Some(id) => bots
            .iter()
            .find(|bot| bot.bot_id == *id)
            .map_or_else(|| PaletteRowLead::icon("bot"), bot_lead),
    };
    let indexed = entry.target.as_terminal().and_then(|target| {
        terminals.iter().find(|terminal| {
            terminal.environment_id == target.environment_id
                && terminal.core_id == target.core_id
                && terminal.terminal_id == target.terminal_id
        })
    });
    Some(Candidate {
        row: PaletteResultRow {
            id: id.parse().ok()?,
            item_kind: String::from("inbox"),
            kind_label: String::from(kind_label),
            lead,
            title: plain_text(&title),
            full_title: title,
            labels: Vec::new(),
            meta_match: None,
            meta,
            open_count_label: None,
            status_dot: status_dot_for_agent_state(Some(&entry.state)),
            kbd: None,
            disabled,
            current: false,
            enterable: false,
            target_id,
            target_route: String::new(),
            inbox_target: Some(entry.target.clone()),
            pane_id: indexed.and_then(|terminal| terminal.pane_id.clone()),
            copy_text: entry.target.as_terminal().map(|target| {
                indexed.map_or_else(|| target.terminal_id.to_string(), terminal_copy_text)
            }),
            environment_id: Some(entry.target.environment_id().to_owned()),
            core_id: entry
                .target
                .as_terminal()
                .map(|target| target.core_id.clone()),
            space_id: None,
            space_name: if entry.space_name.is_empty() {
                None
            } else {
                Some(entry.space_name.clone())
            },
        },
        search_fields: vec![
            entry.agent.clone(),
            entry.space_name.clone(),
            entry.computer_name.clone(),
            entry.state.clone(),
        ],
        pane_name: None,
        kind_rank: 3,
        is_needs_you: matches!(entry.state.as_str(), "Needs you" | "Error"),
        is_web_section: false,
        web_section_label: None,
        labels: Vec::new(),
        found_by_page: false,
    })
}

fn bot_lead(bot: &PaletteBotItem) -> PaletteRowLead {
    PaletteRowLead::bot(bot.avatar_seed, bot.avatar_tone)
}

pub(super) fn bot_candidate(bot: &PaletteBotItem) -> Option<Candidate> {
    let name = if bot.name.trim().is_empty() {
        String::from("Bot")
    } else {
        bot.name.clone()
    };
    let meta = if bot.status.is_empty() {
        String::from("Bot")
    } else {
        format!("Bot · {}", bot.status)
    };
    let status_dot = match bot.status.as_str() {
        "needs_you" | "Needs you" | "error" => Some(String::from("attention")),
        "active" | "running" | "In progress" => Some(String::from("active")),
        _ => None,
    };
    let id = format!("bot:{}", bot.bot_id);
    Some(Candidate {
        row: PaletteResultRow {
            id: id.parse().ok()?,
            item_kind: String::from("bot"),
            kind_label: String::from("Bot"),
            lead: bot_lead(bot),
            title: plain_text(&name),
            full_title: name,
            labels: Vec::new(),
            meta_match: None,
            meta,
            open_count_label: None,
            status_dot,
            kbd: None,
            disabled: false,
            current: false,
            enterable: false,
            target_id: PaletteTargetId::of(&bot.bot_id)?,
            target_route: bot.route.clone(),
            inbox_target: None,
            pane_id: None,
            copy_text: None,
            environment_id: Some(bot.environment_id.clone()),
            core_id: None,
            space_id: None,
            space_name: None,
        },
        search_fields: vec![String::from("bot"), bot.status.clone()],
        pane_name: None,
        kind_rank: 2,
        is_needs_you: matches!(bot.status.as_str(), "needs_you" | "Needs you"),
        is_web_section: false,
        web_section_label: None,
        labels: Vec::new(),
        found_by_page: false,
    })
}

/// The one conversation of a Bot, found by its latest message. It opens the page of the Bot. The
/// Bot row already says that the Bot needs an answer, so this one does not say it again.
pub(super) fn bot_conversation_candidate(bot: &PaletteBotItem) -> Option<Candidate> {
    let latest = bot.last_message_preview.trim();
    if latest.is_empty() {
        return None;
    }
    let mut candidate = bot_candidate(bot)?;
    let bot_name = std::mem::replace(&mut candidate.row.full_title, latest.to_owned());
    candidate.row.id = format!("bot-conversation:{}", bot.bot_id).parse().ok()?;
    candidate.row.item_kind = String::from("bot-conversation");
    candidate.row.kind_label = String::from("Conversation");
    candidate.row.title = plain_text(latest);
    candidate.row.meta.clone_from(&bot_name);
    candidate.row.status_dot = None;
    candidate.search_fields = vec![bot_name];
    candidate.kind_rank = 3;
    candidate.is_needs_you = false;
    Some(candidate)
}

pub(super) fn workspace_candidate(ws: &PaletteWorkspaceItem) -> Option<Candidate> {
    let name = if ws.name.trim().is_empty() {
        String::from("Workspace")
    } else {
        ws.name.clone()
    };
    let meta = if ws.shared {
        String::from("Shared workspace")
    } else {
        String::from("Personal workspace")
    };
    let id = format!("workspace:{}", ws.workspace_id);
    Some(Candidate {
        row: PaletteResultRow {
            id: id.parse().ok()?,
            item_kind: String::from("workspace"),
            kind_label: String::from("Workspace"),
            lead: PaletteRowLead {
                kind: String::from("icon"),
                value: String::from("globe"),
                tone: 0,
            },
            title: plain_text(&name),
            full_title: name,
            labels: Vec::new(),
            meta_match: None,
            meta: meta.clone(),
            open_count_label: None,
            status_dot: None,
            kbd: None,
            disabled: false,
            current: false,
            enterable: false,
            target_id: PaletteTargetId::of(&ws.workspace_id)?,
            target_route: ws.route.clone(),
            inbox_target: None,
            pane_id: None,
            copy_text: None,
            environment_id: None,
            core_id: None,
            space_id: None,
            space_name: None,
        },
        search_fields: vec![String::from("workspace"), meta],
        pane_name: None,
        kind_rank: 4,
        is_needs_you: false,
        is_web_section: false,
        web_section_label: None,
        labels: Vec::new(),
        found_by_page: false,
    })
}

/// `answers_query` tells that the page found the item for the query of now, and not for an earlier one.
pub(super) fn web_result_candidate(
    item: &PaletteWebResultItem,
    answers_query: bool,
) -> Option<Candidate> {
    let (item_kind, kind_label, lead, section_label) = match item.kind.as_str() {
        "project" => (
            "project",
            "Project",
            PaletteRowLead {
                kind: String::from("icon"),
                value: String::from("target"),
                tone: 0,
            },
            "Projects",
        ),
        "document" => (
            "document",
            "Document",
            PaletteRowLead {
                kind: String::from("page"),
                value: String::from("file"),
                tone: 0,
            },
            "Documents",
        ),
        "explainer" => (
            "explainer",
            "Explainer",
            PaletteRowLead {
                kind: String::from("page"),
                value: String::from("book-open"),
                tone: 0,
            },
            "Explainers",
        ),
        "label" => (
            "label",
            "Label",
            PaletteRowLead {
                kind: String::from("label-dot"),
                value: String::from("label-blue"),
                tone: 0,
            },
            "Labels",
        ),
        _ => (
            "task",
            "Task",
            PaletteRowLead {
                kind: String::from("icon"),
                value: String::from("check-circle-2"),
                tone: 0,
            },
            "Tasks",
        ),
    };
    let title = if item.title.trim().is_empty() {
        kind_label.to_owned()
    } else {
        item.title.clone()
    };
    let meta = if item.subtitle.is_empty() {
        item.workspace_name.clone()
    } else {
        item.subtitle.clone()
    };
    let id = format!("{item_kind}:{}", item.id);
    Some(Candidate {
        row: PaletteResultRow {
            id: id.parse().ok()?,
            item_kind: item_kind.to_owned(),
            kind_label: kind_label.to_owned(),
            lead,
            title: plain_text(&title),
            full_title: title,
            labels: Vec::new(),
            meta_match: None,
            meta,
            open_count_label: None,
            status_dot: None,
            kbd: None,
            disabled: false,
            current: false,
            enterable: false,
            target_id: PaletteTargetId::of(&item.id)?,
            target_route: item.route.clone(),
            inbox_target: None,
            pane_id: None,
            copy_text: None,
            environment_id: None,
            core_id: None,
            space_id: None,
            space_name: None,
        },
        // A Task is found by its number, its title and its labels only (Design Decision 0281).
        search_fields: if item_kind == "task" {
            Vec::new()
        } else {
            vec![
                item.subtitle.clone(),
                item.workspace_name.clone(),
                item.kind.clone(),
            ]
        },
        pane_name: None,
        kind_rank: 3,
        is_needs_you: false,
        is_web_section: true,
        web_section_label: Some(section_label),
        labels: item
            .labels
            .iter()
            .map(|label| PaletteRowLabel {
                name: label.name.clone(),
                color: label.color.clone(),
                text: plain_text(&label.name),
            })
            .collect(),
        found_by_page: answers_query,
    })
}

pub(super) fn command_candidate(cmd: &PaletteCommandInput) -> Candidate {
    let is_settings = cmd.kind == "settings-page";
    let kind_label = if is_settings { "Settings" } else { "Command" };
    let icon_name = if is_settings { "settings" } else { "command" };
    let kbd = cmd
        .shortcut
        .clone()
        .filter(|s| !s.is_empty() && s != "Unbound");
    Candidate {
        row: PaletteResultRow {
            id: cmd.id.clone(),
            item_kind: if is_settings {
                String::from("settings-page")
            } else {
                String::from("command")
            },
            kind_label: kind_label.to_owned(),
            lead: PaletteRowLead {
                kind: String::from("icon"),
                value: icon_name.to_owned(),
                tone: 0,
            },
            title: plain_text(&cmd.title),
            full_title: cmd.title.clone(),
            labels: Vec::new(),
            meta_match: None,
            // What it needs, when it cannot run. Where it acts is said by its name.
            meta: cmd.unavailable_reason.clone().unwrap_or_default(),
            open_count_label: None,
            status_dot: None,
            kbd,
            disabled: cmd.unavailable_reason.is_some(),
            current: false,
            enterable: false,
            target_id: cmd.target_id.clone(),
            target_route: String::new(),
            inbox_target: None,
            pane_id: None,
            copy_text: None,
            environment_id: None,
            core_id: None,
            space_id: None,
            space_name: None,
        },
        search_fields: cmd.search_terms.clone(),
        pane_name: None,
        kind_rank: if is_settings { 7 } else { 6 },
        is_needs_you: false,
        is_web_section: false,
        web_section_label: None,
        labels: Vec::new(),
        found_by_page: false,
    }
}
