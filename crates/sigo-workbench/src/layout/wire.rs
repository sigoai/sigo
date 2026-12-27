use super::core::ParsedNewWorktree;
use super::{
    CloseMode, CreateTerminalPlacement, DomainError, ErrorKind, LayoutIntent, MAX_CLOSED_SPACE_LEN,
    MAX_COMMAND_LEN, MAX_ID_LEN, MAX_NAME_LEN, MAX_PATH_LEN, MAX_PROMPT_LEN, MAX_REORDER_SPACES,
    MAX_SPLIT_SIZES, MAX_SPLIT_WEIGHT, MovePaneTarget, MovePaneZone, ParsedAgentPreset,
    ParsedCreateTerminal, ParsedIntent, ParsedRestoreClosed, ParsedTerminalLaunch, SplitChildSize,
    SplitDirection, Uuid, Value, codes, collect_node_terminals, find_block_by_id, invalid_req,
    validate_layout_document,
};

use sigo_protocol::layout::v1::{
    AgentPreset as ProtoAgentPreset, CloseDisposition, MovePaneZone as ProtoMovePaneZone,
    RestoreClosedIntent, SplitDirection as ProtoSplitDirection, edit_layout_request,
    terminal_launch, terminal_placement,
};
/// The closed Space is client input that ends up in the shared document, so it must be a valid
/// layout on its own: one Space holding exactly one Tab.
fn parse_restore_closed(rc: RestoreClosedIntent) -> Result<ParsedRestoreClosed, DomainError> {
    validate_uuid(&rc.id, "intent.id")?;
    if let Some(ref pane_id) = rc.pane_id {
        validate_id(pane_id, "pane_id")?;
    }
    for address in &rc.shared_terminals {
        validate_id(address, "shared_terminals[]")?;
    }
    let invalid = || invalid_req("Invalid restore_closed.closed_space_json.");
    if rc.closed_space_json.len() > MAX_CLOSED_SPACE_LEN {
        return Err(invalid());
    }
    let closed_space: Value = serde_json::from_str(&rc.closed_space_json).map_err(|_| invalid())?;
    validate_layout_document(&serde_json::json!({ "spaces": [&closed_space] }))
        .map_err(|_| invalid())?;
    let root = match closed_space
        .get("tabs")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
    {
        Some([tab]) => tab.get("root").unwrap_or(&Value::Null),
        _ => return Err(invalid()),
    };
    let pane_id = rc.pane_id.as_deref().map(parse_id).transpose()?;
    let mut terminals = Vec::new();
    match pane_id.as_ref() {
        Some(pane_id) => {
            let pane = find_block_by_id(root, pane_id).ok_or_else(invalid)?;
            collect_node_terminals(pane, &mut terminals);
        }
        None => collect_node_terminals(root, &mut terminals),
    }
    terminals.sort_unstable();
    terminals.dedup();
    Ok(ParsedRestoreClosed {
        id: parse_id(&rc.id)?,
        closed_space,
        pane_id,
        space_index: rc.space_index as usize,
        tab_index: rc.tab_index as usize,
        shared_terminals: rc
            .shared_terminals
            .into_iter()
            .map(|s| parse_id(&s))
            .collect::<Result<_, _>>()?,
        terminals,
    })
}

pub(super) fn parse_id<T: std::str::FromStr>(value: &str) -> Result<T, DomainError> {
    value
        .parse()
        .map_err(|_| invalid_req("Invalid identifier."))
}

pub(super) fn validate_id(value: &str, field: &str) -> Result<(), DomainError> {
    if value.is_empty() || value.len() > MAX_ID_LEN {
        return Err(invalid_req(format!("Invalid {field}.")));
    }
    Ok(())
}

pub(super) fn validate_uuid(value: &str, field: &str) -> Result<(), DomainError> {
    Uuid::parse_str(value).map_err(|_| invalid_req(format!("Invalid UUID in {field}.")))?;
    Ok(())
}

pub(super) fn validate_optional_name(
    value: Option<String>,
    field: &str,
) -> Result<Option<String>, DomainError> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim().to_owned();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_NAME_LEN {
        return Err(invalid_req(format!("Invalid {field}.")));
    }
    Ok(Some(trimmed))
}

pub(super) fn validate_absolute_file_path(value: &str) -> Result<(), DomainError> {
    if value.is_empty() || value.len() > MAX_PATH_LEN {
        return Err(invalid_req("Invalid file path."));
    }
    if value.bytes().any(|b| b <= 0x1f || b == 0x7f) {
        return Err(invalid_req("File path contains control characters."));
    }
    let is_posix = value.starts_with('/');
    let is_unc = value.starts_with("\\\\");
    let is_drive = matches!(
        value.as_bytes(),
        [drive, b':', b'\\' | b'/', ..] if drive.is_ascii_alphabetic()
    );
    if !is_posix && !is_unc && !is_drive {
        return Err(invalid_req("Expected an absolute file path."));
    }
    Ok(())
}

pub(super) fn parse_split_direction(raw: i32) -> Result<SplitDirection, DomainError> {
    match ProtoSplitDirection::try_from(raw) {
        Ok(ProtoSplitDirection::Right) => Ok(SplitDirection::Right),
        Ok(ProtoSplitDirection::Down) => Ok(SplitDirection::Down),
        Ok(ProtoSplitDirection::Left) => Ok(SplitDirection::Left),
        Ok(ProtoSplitDirection::Up) => Ok(SplitDirection::Up),
        _ => Err(invalid_req("Invalid split direction.")),
    }
}

pub(super) fn parse_close_disposition(raw: i32) -> Result<CloseMode, DomainError> {
    match CloseDisposition::try_from(raw) {
        Ok(CloseDisposition::Unspecified | CloseDisposition::Keep) => Ok(CloseMode::Keep),
        Ok(CloseDisposition::End) => Ok(CloseMode::End),
        Ok(CloseDisposition::EndIfIdle) | Err(_) => Err(invalid_req("Invalid close disposition.")),
    }
}

pub(super) fn parse_move_zone(raw: i32) -> Result<MovePaneZone, DomainError> {
    match ProtoMovePaneZone::try_from(raw) {
        Ok(ProtoMovePaneZone::Left) => Ok(MovePaneZone::Left),
        Ok(ProtoMovePaneZone::Right) => Ok(MovePaneZone::Right),
        Ok(ProtoMovePaneZone::Top) => Ok(MovePaneZone::Top),
        Ok(ProtoMovePaneZone::Bottom) => Ok(MovePaneZone::Bottom),
        Ok(ProtoMovePaneZone::Center) => Ok(MovePaneZone::Center),
        _ => Err(invalid_req("Invalid move pane zone.")),
    }
}

mod create;

pub(super) fn parse_proto_intent(
    intent: Option<edit_layout_request::Intent>,
) -> Result<ParsedIntent, DomainError> {
    let Some(intent) = intent else {
        return Err(DomainError::new(
            ErrorKind::InvalidArgument,
            codes::UNSUPPORTED_INTENT,
            "Missing or unsupported layout intent.",
        ));
    };

    match intent {
        edit_layout_request::Intent::CreateTerminal(c) => create::parse_create_terminal(c),
        edit_layout_request::Intent::SplitPane(sp) => {
            validate_uuid(&sp.id, "intent.id")?;
            validate_id(&sp.space_id, "space_id")?;
            validate_id(&sp.tab_id, "tab_id")?;
            validate_id(&sp.pane_id, "pane_id")?;
            validate_id(&sp.terminal, "terminal")?;
            let direction = parse_split_direction(sp.direction)?;
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::SplitPane {
                    id: parse_id(&sp.id)?,
                    space_id: parse_id(&sp.space_id)?,
                    tab_id: parse_id(&sp.tab_id)?,
                    pane_id: parse_id(&sp.pane_id)?,
                    terminal: parse_id(&sp.terminal)?,
                    direction,
                    title: None,
                },
                closing: None,
            })
        }
        edit_layout_request::Intent::OpenFilePane(of) => {
            validate_uuid(&of.id, "intent.id")?;
            validate_id(&of.space_id, "space_id")?;
            validate_id(&of.tab_id, "tab_id")?;
            validate_id(&of.pane_id, "pane_id")?;
            validate_absolute_file_path(&of.path)?;
            let direction = parse_split_direction(of.direction)?;
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::OpenFilePane {
                    id: parse_id(&of.id)?,
                    space_id: parse_id(&of.space_id)?,
                    tab_id: parse_id(&of.tab_id)?,
                    pane_id: parse_id(&of.pane_id)?,
                    path: of.path,
                    direction,
                },
                closing: None,
            })
        }
        edit_layout_request::Intent::ClosePane(cp) => {
            validate_id(&cp.space_id, "space_id")?;
            validate_id(&cp.tab_id, "tab_id")?;
            validate_id(&cp.pane_id, "pane_id")?;
            if cp.disposition == CloseDisposition::EndIfIdle as i32 {
                return Ok(ParsedIntent::EndIfIdle(LayoutIntent::ClosePane {
                    space_id: parse_id(&cp.space_id)?,
                    tab_id: parse_id(&cp.tab_id)?,
                    pane_id: parse_id(&cp.pane_id)?,
                    disposition: Some("end".to_owned()),
                }));
            }
            let mode = parse_close_disposition(cp.disposition)?;
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::ClosePane {
                    space_id: parse_id(&cp.space_id)?,
                    tab_id: parse_id(&cp.tab_id)?,
                    pane_id: parse_id(&cp.pane_id)?,
                    disposition: Some(match mode {
                        CloseMode::Keep => "keep".to_owned(),
                        CloseMode::End => "end".to_owned(),
                    }),
                },
                closing: Some(mode),
            })
        }
        edit_layout_request::Intent::CollapseFinishedShell(collapse) => {
            validate_id(&collapse.space_id, "space_id")?;
            validate_id(&collapse.tab_id, "tab_id")?;
            validate_id(&collapse.pane_id, "pane_id")?;
            validate_id(&collapse.terminal, "terminal")?;
            if collapse.created_ms == 0 || collapse.finished_ms == 0 {
                return Err(invalid_req("Invalid shell completion timestamps."));
            }
            Ok(ParsedIntent::CollapseFinishedShell {
                space_id: parse_id(&collapse.space_id)?,
                tab_id: parse_id(&collapse.tab_id)?,
                pane_id: parse_id(&collapse.pane_id)?,
                terminal: parse_id(&collapse.terminal)?,
                created_ms: collapse.created_ms,
                finished_ms: collapse.finished_ms,
            })
        }
        edit_layout_request::Intent::CloseTab(ct) => {
            validate_id(&ct.space_id, "space_id")?;
            validate_id(&ct.tab_id, "tab_id")?;
            let mode = parse_close_disposition(ct.disposition)?;
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::CloseTab {
                    space_id: parse_id(&ct.space_id)?,
                    tab_id: parse_id(&ct.tab_id)?,
                    disposition: Some(match mode {
                        CloseMode::Keep => "keep".to_owned(),
                        CloseMode::End => "end".to_owned(),
                    }),
                },
                closing: Some(mode),
            })
        }
        edit_layout_request::Intent::Rename(rn) => {
            validate_id(&rn.space_id, "space_id")?;
            if let Some(ref tid) = rn.tab_id {
                validate_id(tid, "tab_id")?;
            }
            let trimmed = rn.name.trim().to_owned();
            if trimmed.chars().count() > MAX_NAME_LEN {
                return Err(invalid_req("Rename name exceeds 100 characters."));
            }
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::Rename {
                    space_id: parse_id(&rn.space_id)?,
                    tab_id: rn.tab_id.as_deref().map(parse_id).transpose()?,
                    name: trimmed,
                },
                closing: None,
            })
        }
        edit_layout_request::Intent::MoveTab(mt) => {
            validate_id(&mt.space_id, "space_id")?;
            validate_id(&mt.tab_id, "tab_id")?;
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::MoveTab {
                    space_id: parse_id(&mt.space_id)?,
                    tab_id: parse_id(&mt.tab_id)?,
                    index: mt.index as usize,
                },
                closing: None,
            })
        }
        edit_layout_request::Intent::ResizeSplit(rs) => {
            validate_id(&rs.space_id, "space_id")?;
            validate_id(&rs.tab_id, "tab_id")?;
            validate_id(&rs.split_id, "split_id")?;
            if rs.sizes.len() < 2 || rs.sizes.len() > MAX_SPLIT_SIZES {
                return Err(invalid_req("resize_split.sizes must have 2..=64 entries."));
            }
            let mut sizes = Vec::with_capacity(rs.sizes.len());
            for sz in rs.sizes {
                validate_id(&sz.id, "sizes[].id")?;
                if !sz.weight.is_finite() || sz.weight <= 0.0 || sz.weight > MAX_SPLIT_WEIGHT {
                    return Err(invalid_req("Invalid split weight."));
                }
                sizes.push(SplitChildSize {
                    id: parse_id(&sz.id)?,
                    weight: sz.weight,
                });
            }
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::ResizeSplit {
                    space_id: parse_id(&rs.space_id)?,
                    tab_id: parse_id(&rs.tab_id)?,
                    split_id: parse_id(&rs.split_id)?,
                    sizes,
                },
                closing: None,
            })
        }
        edit_layout_request::Intent::ReorderSpaces(ro) => {
            if ro.order.len() > MAX_REORDER_SPACES {
                return Err(invalid_req("reorder_spaces.order exceeds limit."));
            }
            for id in &ro.order {
                validate_id(id, "order[]")?;
            }
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::ReorderSpaces {
                    order: ro
                        .order
                        .iter()
                        .map(|id| parse_id(id))
                        .collect::<Result<_, _>>()?,
                },
                closing: None,
            })
        }
        edit_layout_request::Intent::MovePane(mp) => {
            if let Some(ref id) = mp.id {
                validate_uuid(id, "move_pane.id")?;
            }
            validate_id(&mp.space_id, "space_id")?;
            validate_id(&mp.tab_id, "tab_id")?;
            validate_id(&mp.pane_id, "pane_id")?;
            let Some(target) = mp.target else {
                return Err(invalid_req("Missing move_pane.target."));
            };
            validate_id(&target.pane_id, "target.pane_id")?;
            let zone = parse_move_zone(target.zone)?;
            if target.pane_id == "root" && zone == MovePaneZone::Center {
                return Err(invalid_req("Root target cannot use center zone."));
            }
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::MovePane {
                    id: mp.id.as_deref().map(parse_id).transpose()?,
                    space_id: parse_id(&mp.space_id)?,
                    tab_id: parse_id(&mp.tab_id)?,
                    pane_id: parse_id(&mp.pane_id)?,
                    target: MovePaneTarget {
                        pane_id: parse_id(&target.pane_id)?,
                        zone,
                    },
                },
                closing: None,
            })
        }
        edit_layout_request::Intent::RenamePane(rp) => {
            validate_id(&rp.space_id, "space_id")?;
            validate_id(&rp.tab_id, "tab_id")?;
            validate_id(&rp.pane_id, "pane_id")?;
            let trimmed = rp.name.trim().to_owned();
            if trimmed.chars().count() > MAX_NAME_LEN {
                return Err(invalid_req("Rename name exceeds 100 characters."));
            }
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::RenamePane {
                    space_id: parse_id(&rp.space_id)?,
                    tab_id: parse_id(&rp.tab_id)?,
                    pane_id: parse_id(&rp.pane_id)?,
                    name: trimmed,
                },
                closing: None,
            })
        }
        edit_layout_request::Intent::RestoreClosed(rc) => {
            parse_restore_closed(rc).map(ParsedIntent::RestoreClosed)
        }
    }
}
