use super::{
    CreateTerminalPlacement, DomainError, MAX_COMMAND_LEN, MAX_PATH_LEN, MAX_PROMPT_LEN,
    ParsedAgentPreset, ParsedCreateTerminal, ParsedIntent, ParsedNewWorktree, ParsedTerminalLaunch,
    ProtoAgentPreset, invalid_req, parse_id, parse_split_direction, terminal_launch,
    terminal_placement, validate_id, validate_optional_name, validate_uuid,
};
use sigo_protocol::layout::v1::CreateTerminalIntent;

fn validate_worktree_name(name: &str) -> Result<(), DomainError> {
    if name.is_empty()
        || name.len() > 32
        || !name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
    {
        return Err(invalid_req("Invalid worktree name."));
    }
    Ok(())
}

fn validate_worktree_branch(branch: &str) -> Result<(), DomainError> {
    if branch.is_empty()
        || branch.len() > 255
        || branch.starts_with('-')
        || branch.contains("@{")
        || branch.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(invalid_req("Invalid worktree branch."));
    }
    Ok(())
}

pub(super) fn parse_create_terminal(c: CreateTerminalIntent) -> Result<ParsedIntent, DomainError> {
    validate_uuid(&c.id, "intent.id")?;
    let placement = match c.placement.and_then(|p| p.kind) {
        Some(terminal_placement::Kind::Space(sp)) => {
            let name = validate_optional_name(sp.name, "placement.name")?;
            let folder = match sp.folder {
                Some(f) => {
                    let t = f.trim().to_owned();
                    if t.is_empty() || t.len() > MAX_PATH_LEN {
                        return Err(invalid_req("Invalid placement.folder."));
                    }
                    Some(t)
                }
                None => None,
            };
            CreateTerminalPlacement::Space { name, folder }
        }
        Some(terminal_placement::Kind::Tab(tb)) => {
            validate_id(&tb.space_id, "placement.space_id")?;
            CreateTerminalPlacement::Tab {
                space_id: parse_id(&tb.space_id)?,
            }
        }
        Some(terminal_placement::Kind::TabCurrentDirectory(tb)) => {
            validate_id(&tb.space_id, "placement.space_id")?;
            if let Some(ref t) = tb.terminal {
                validate_id(t, "placement.terminal")?;
            }
            CreateTerminalPlacement::TabCurrentDirectory {
                space_id: parse_id(&tb.space_id)?,
                terminal: tb.terminal.as_deref().map(parse_id).transpose()?,
            }
        }
        Some(terminal_placement::Kind::Split(sp)) => {
            validate_id(&sp.space_id, "placement.space_id")?;
            validate_id(&sp.tab_id, "placement.tab_id")?;
            validate_id(&sp.pane_id, "placement.pane_id")?;
            CreateTerminalPlacement::Split {
                space_id: parse_id(&sp.space_id)?,
                tab_id: parse_id(&sp.tab_id)?,
                pane_id: parse_id(&sp.pane_id)?,
                direction: parse_split_direction(sp.direction)?,
            }
        }
        Some(terminal_placement::Kind::SplitCurrentDirectory(sp)) => {
            validate_id(&sp.space_id, "placement.space_id")?;
            validate_id(&sp.tab_id, "placement.tab_id")?;
            validate_id(&sp.pane_id, "placement.pane_id")?;
            if let Some(ref t) = sp.terminal {
                validate_id(t, "placement.terminal")?;
            }
            CreateTerminalPlacement::SplitCurrentDirectory {
                space_id: parse_id(&sp.space_id)?,
                tab_id: parse_id(&sp.tab_id)?,
                pane_id: parse_id(&sp.pane_id)?,
                direction: parse_split_direction(sp.direction)?,
                terminal: sp.terminal.as_deref().map(parse_id).transpose()?,
            }
        }
        None => return Err(invalid_req("Missing create_terminal.placement.")),
    };

    let run = match c.run.and_then(|r| r.kind) {
        Some(terminal_launch::Kind::Shell(_)) => ParsedTerminalLaunch::Shell,
        Some(terminal_launch::Kind::Command(cmd)) => {
            let trimmed = cmd.command.trim().to_owned();
            if trimmed.is_empty() || trimmed.chars().count() > MAX_COMMAND_LEN {
                return Err(invalid_req("Invalid command launch."));
            }
            // The New terminal dialog sends an agent as text. Started as the agent, it has its Chat hook too.
            match ParsedAgentPreset::of_command(&trimmed) {
                Some(preset) => ParsedTerminalLaunch::AgentPreset(preset, String::new()),
                None => ParsedTerminalLaunch::Command(trimmed),
            }
        }
        Some(terminal_launch::Kind::AgentPreset(ap)) => {
            let preset = match ProtoAgentPreset::try_from(ap.preset) {
                Ok(ProtoAgentPreset::Claude) => ParsedAgentPreset::Claude,
                Ok(ProtoAgentPreset::Codex) => ParsedAgentPreset::Codex,
                Ok(ProtoAgentPreset::Opencode) => ParsedAgentPreset::OpenCode,
                Ok(ProtoAgentPreset::Antigravity) => ParsedAgentPreset::Antigravity,
                Ok(ProtoAgentPreset::Pi) => ParsedAgentPreset::Pi,
                _ => return Err(invalid_req("Invalid agent preset.")),
            };
            let prompt = ap.prompt.trim();
            if prompt.chars().count() > MAX_PROMPT_LEN || prompt.contains('\0') {
                return Err(invalid_req("Invalid agent message."));
            }
            ParsedTerminalLaunch::AgentPreset(preset, prompt.to_owned())
        }
        None => return Err(invalid_req("Missing create_terminal.run.")),
    };

    if let Some(ref wt) = c.worktree
        && (wt.is_empty() || wt.len() > MAX_PATH_LEN)
    {
        return Err(invalid_req("Invalid worktree path."));
    }
    let new_worktree = match c.new_worktree {
        Some(nw) => {
            validate_worktree_name(&nw.name)?;
            validate_worktree_branch(&nw.branch)?;
            Some(ParsedNewWorktree {
                name: nw.name,
                branch: nw.branch,
            })
        }
        None => None,
    };
    let name = validate_optional_name(c.name, "intent.name")?;

    Ok(ParsedIntent::CreateTerminal(ParsedCreateTerminal {
        id: parse_id(&c.id)?,
        placement,
        run,
        worktree: c.worktree,
        new_worktree,
        name,
    }))
}
