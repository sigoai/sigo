use super::{
    Candidate, CoreId, EnvironmentId, HashMap, HashSet, PaletteGroupId, PaletteIndexSlice,
    PaletteItemId, PaletteQueryRequest, PaletteResultGroup, PaletteResultRow, PaletteRowLead,
    PaletteTargetId, SEARCH_ALL, SpaceId, SpaceKey, TerminalId, bot_candidate,
    bot_conversation_candidate, command_candidate, computer_candidate, inbox_candidate, plain_span,
    score_candidate, space_candidate, space_key, split_highlight, status_dot_for_agent_state,
    terminal_candidate, terminal_copy_text, terminal_row_id, tile_initial, tile_tone_for_key,
    web_result_candidate, workspace_candidate,
};

pub(super) fn project_spaces_scope(
    index: &PaletteIndexSlice,
    request: &PaletteQueryRequest,
    trimmed: &str,
    query_lower: &str,
    recent_map: &HashMap<&PaletteItemId, usize>,
    space_dots: &HashMap<SpaceKey<'_>, String>,
    offline_envs: &HashSet<&EnvironmentId>,
) -> Vec<PaletteResultGroup> {
    let mut non_current: Vec<(u16, usize, PaletteResultRow)> = Vec::new();
    let mut current_rows: Vec<(u16, usize, PaletteResultRow)> = Vec::new();

    for (idx, space) in index.spaces.iter().enumerate() {
        let Some(mut cand) = space_candidate(
            space,
            request,
            space_dots.get(&space_key(space)).cloned(),
            offline_envs.contains(&space.environment_id),
        ) else {
            continue;
        };
        cand.row.kind_label.clear();
        if cand.row.current {
            cand.row.meta = if cand.row.meta.is_empty() {
                String::from("Current")
            } else {
                format!("{} · Current", cand.row.meta)
            };
        }

        let score = if trimmed.is_empty() {
            let recent_bonus = recent_map.get(&cand.row.id).map_or(0, |r| {
                100u16.saturating_sub(u16::try_from(*r).unwrap_or(u16::MAX))
            });
            Some(recent_bonus)
        } else {
            score_candidate(
                &cand,
                trimmed,
                query_lower,
                recent_map.get(&cand.row.id).copied(),
            )
            .map(|(s, t_span, m_span)| {
                if let Some(span) = t_span {
                    cand.row.title = span;
                }
                if let Some(span) = m_span {
                    cand.row.meta_match = Some(span);
                }
                s
            })
        };

        if let Some(s) = score {
            if cand.row.current {
                current_rows.push((s, idx, cand.row));
            } else {
                non_current.push((s, idx, cand.row));
            }
        }
    }

    non_current.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    current_rows.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));

    let mut rows: Vec<PaletteResultRow> = non_current.into_iter().map(|(_, _, r)| r).collect();
    rows.extend(current_rows.into_iter().map(|(_, _, r)| r));

    if rows.is_empty() {
        return Vec::new();
    }

    vec![PaletteResultGroup {
        id: PaletteGroupId(String::from("spaces")),
        label: String::from("Spaces"),
        rows,
    }]
}

pub(super) fn project_commands_scope(
    request: &PaletteQueryRequest,
    trimmed: &str,
    query_lower: &str,
    recent_map: &HashMap<&PaletteItemId, usize>,
) -> Vec<PaletteResultGroup> {
    let mut scored: Vec<(u16, usize, PaletteResultRow)> = Vec::new();
    for (idx, cmd) in request.commands.iter().enumerate() {
        let mut cand = command_candidate(cmd);
        cand.row.kind_label.clear();
        if trimmed.is_empty() {
            let recent_bonus = recent_map.get(&cand.row.id).map_or(0, |r| {
                100u16.saturating_sub(u16::try_from(*r).unwrap_or(u16::MAX))
            });
            scored.push((recent_bonus, idx, cand.row));
        } else if let Some((s, t_span, m_span)) = score_candidate(
            &cand,
            trimmed,
            query_lower,
            recent_map.get(&cand.row.id).copied(),
        ) {
            if let Some(span) = t_span {
                cand.row.title = span;
            }
            if let Some(span) = m_span {
                cand.row.meta_match = Some(span);
            }
            scored.push((s, idx, cand.row));
        }
    }
    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let rows: Vec<PaletteResultRow> = scored.into_iter().map(|(_, _, r)| r).collect();
    if rows.is_empty() {
        return Vec::new();
    }
    vec![PaletteResultGroup {
        id: PaletteGroupId(String::from("commands")),
        label: String::from("Commands"),
        rows,
    }]
}

pub(super) fn project_inside_space(
    index: &PaletteIndexSlice,
    request: &PaletteQueryRequest,
    space_id: &SpaceId,
    space_name: &str,
    trimmed: &str,
) -> Vec<PaletteResultGroup> {
    let query_lower = trimmed.to_lowercase();
    let tile_letter = tile_initial(space_name);
    let tone = tile_tone_for_key(space_id.as_str());
    let mut groups: Vec<PaletteResultGroup> = Vec::new();

    if !request.inside_tabs.is_empty() {
        for (tab_idx, tab) in request.inside_tabs.iter().enumerate() {
            let mut rows: Vec<PaletteResultRow> = Vec::new();
            let tab_kbd = tab.shortcut.clone().or_else(|| {
                if tab_idx < 9 {
                    Some(format!("⌘{}", tab_idx + 1))
                } else {
                    None
                }
            });

            if tab.panes.is_empty() {
                let title = if tab.name.trim().is_empty() {
                    format!("Tab {}", tab_idx + 1)
                } else {
                    tab.name.clone()
                };
                if trimmed.is_empty() || title.to_lowercase().contains(&query_lower) {
                    let span =
                        split_highlight(&title, trimmed).unwrap_or_else(|| plain_span(&title));
                    let (Ok(id), Some(target_id)) = (
                        format!("tab:{}", tab.tab_id).parse(),
                        PaletteTargetId::of(&tab.tab_id),
                    ) else {
                        continue;
                    };
                    rows.push(PaletteResultRow {
                        id,
                        item_kind: String::from("tab"),
                        kind_label: String::new(),
                        lead: PaletteRowLead {
                            kind: String::from("tile"),
                            value: tile_letter.clone(),
                            tone,
                        },
                        title: span,
                        full_title: title,
                        meta_match: None,
                        meta: String::new(),
                        open_count_label: None,
                        status_dot: None,
                        kbd: tab_kbd,
                        disabled: !tab.available,
                        current: false,
                        enterable: false,
                        target_id,
                        target_route: String::new(),
                        inbox_target: None,
                        pane_id: None,
                        copy_text: None,
                        environment_id: request.active_environment_id.clone(),
                        core_id: request.active_core_id.clone(),
                        space_id: Some(space_id.to_owned()),
                        space_name: Some(space_name.to_owned()),
                    });
                }
            } else {
                for (pane_idx, pane) in tab.panes.iter().enumerate() {
                    let title = if pane.title.trim().is_empty() {
                        String::from("Terminal")
                    } else {
                        pane.title.clone()
                    };
                    let matches = trimmed.is_empty()
                        || title.to_lowercase().contains(&query_lower)
                        || pane.subtitle.to_lowercase().contains(&query_lower)
                        || tab.name.to_lowercase().contains(&query_lower);
                    if !matches {
                        continue;
                    }
                    let span =
                        split_highlight(&title, trimmed).unwrap_or_else(|| plain_span(&title));
                    let id = terminal_row_id(
                        request.active_environment_id.as_ref(),
                        request.active_core_id.as_ref(),
                        &pane.terminal_id,
                    );
                    let (Some(id), Some(target_id)) = (id, PaletteTargetId::of(&pane.terminal_id))
                    else {
                        continue;
                    };
                    rows.push(PaletteResultRow {
                        id,
                        item_kind: String::from("terminal"),
                        kind_label: String::new(),
                        lead: PaletteRowLead {
                            kind: String::from("tile"),
                            value: tile_letter.clone(),
                            tone,
                        },
                        title: span,
                        full_title: title,
                        meta_match: None,
                        meta: pane.subtitle.clone(),
                        open_count_label: None,
                        status_dot: status_dot_for_agent_state(pane.agent_state.as_deref()),
                        kbd: if pane_idx == 0 { tab_kbd.clone() } else { None },
                        disabled: !tab.available,
                        current: false,
                        enterable: false,
                        target_id,
                        target_route: String::new(),
                        inbox_target: None,
                        pane_id: pane.pane_id.clone(),
                        copy_text: Some(
                            index
                                .terminals
                                .iter()
                                .find(|terminal| {
                                    terminal.pane_id.is_some()
                                        && terminal.pane_id == pane.pane_id
                                        && request.active_environment_id.as_ref()
                                            == Some(&terminal.environment_id)
                                        && terminal.terminal_id == pane.terminal_id
                                })
                                .map_or_else(|| pane.terminal_id.to_string(), terminal_copy_text),
                        ),
                        environment_id: request.active_environment_id.clone(),
                        core_id: request.active_core_id.clone(),
                        space_id: Some(space_id.to_owned()),
                        space_name: Some(space_name.to_owned()),
                    });
                }
            }

            if !rows.is_empty() {
                groups.push(PaletteResultGroup {
                    id: PaletteGroupId(format!("tab-group-{}", tab.tab_id)),
                    label: format!("Tab {} · {}", tab_idx + 1, tab.name),
                    rows,
                });
            }
        }
        return groups;
    }

    // Fallback: list indexed terminals belonging to `space_id`.
    let mut rows: Vec<PaletteResultRow> = Vec::new();
    for term in &index.terminals {
        if term.space_id.as_ref() != Some(space_id) {
            continue;
        }
        let Some(mut cand) = terminal_candidate(term) else {
            continue;
        };
        cand.row.kind_label.clear();
        if !trimmed.is_empty() {
            let Some((_, t_span, _)) = score_candidate(&cand, trimmed, &query_lower, None) else {
                continue;
            };
            if let Some(span) = t_span {
                cand.row.title = span;
            }
        }
        rows.push(cand.row);
    }
    if !rows.is_empty() {
        groups.push(PaletteResultGroup {
            id: PaletteGroupId(format!("space-terminals-{space_id}")),
            label: format!("Tab 1 · {space_name}"),
            rows,
        });
    }
    groups
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub(super) fn project_root_scope(
    index: &PaletteIndexSlice,
    request: &PaletteQueryRequest,
    trimmed: &str,
    query_lower: &str,
    recent_map: &HashMap<&PaletteItemId, usize>,
    favorite_set: &HashSet<&PaletteItemId>,
    space_dots: &HashMap<SpaceKey<'_>, String>,
    offline_envs: &HashSet<&EnvironmentId>,
) -> Vec<PaletteResultGroup> {
    let mut all_candidates: Vec<Candidate> = Vec::new();
    let mut listed_terminals: HashSet<(&EnvironmentId, &CoreId, &TerminalId)> = HashSet::new();

    for space in &index.spaces {
        all_candidates.extend(space_candidate(
            space,
            request,
            space_dots.get(&space_key(space)).cloned(),
            offline_envs.contains(&space.environment_id),
        ));
    }
    for term in &index.terminals {
        listed_terminals.insert((&term.environment_id, &term.core_id, &term.terminal_id));
        all_candidates.extend(terminal_candidate(term));
    }
    for entry in &index.inbox {
        let listed = entry.target.as_terminal().is_some_and(|target| {
            listed_terminals.contains(&(
                &target.environment_id,
                &target.core_id,
                &target.terminal_id,
            ))
        });
        if !listed {
            all_candidates.extend(inbox_candidate(entry, &index.terminals));
        }
    }
    for bot in &index.bots {
        all_candidates.extend(bot_candidate(bot));
        all_candidates.extend(bot_conversation_candidate(bot));
    }
    for ws in &index.workspaces {
        all_candidates.extend(workspace_candidate(ws));
    }
    for computer in &index.computers {
        all_candidates.extend(computer_candidate(computer));
    }
    for cmd in &request.commands {
        all_candidates.push(command_candidate(cmd));
    }
    for web_item in &index.web_results {
        all_candidates.extend(web_result_candidate(web_item));
    }
    if let Some(range) = &request.range_environment_id {
        all_candidates.retain(|cand| in_range(&cand.row, range));
    }

    if trimmed.is_empty() {
        return project_empty_root(
            &all_candidates,
            recent_map,
            favorite_set,
            &request.current_ids,
        );
    }

    let mut native_scored: Vec<(u16, u8, String, PaletteResultRow)> = Vec::new();
    let mut web_sections: HashMap<&'static str, Vec<(u16, String, PaletteResultRow)>> =
        HashMap::new();

    for mut cand in all_candidates {
        let Some((score, t_span, m_span)) = score_candidate(
            &cand,
            trimmed,
            query_lower,
            recent_map.get(&cand.row.id).copied(),
        ) else {
            continue;
        };
        if let Some(span) = t_span {
            cand.row.title = span;
        }
        if let Some(span) = m_span {
            cand.row.meta_match = Some(span);
        }
        if cand.is_web_section
            && let Some(section) = cand.web_section_label
        {
            web_sections.entry(section).or_default().push((
                score,
                cand.row.full_title.to_lowercase(),
                cand.row,
            ));
        } else {
            native_scored.push((
                score,
                cand.kind_rank,
                cand.row.full_title.to_lowercase(),
                cand.row,
            ));
        }
    }

    native_scored.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.cmp(&b.2))
    });

    let mut groups: Vec<PaletteResultGroup> = Vec::new();
    if !native_scored.is_empty() {
        groups.push(PaletteResultGroup {
            id: PaletteGroupId(String::from("results")),
            label: String::from("Results"),
            rows: native_scored.into_iter().map(|(_, _, _, r)| r).collect(),
        });
    }

    // Append Web surface sections in canonical order (absent when Web SPA is not ready).
    for section in ["Tasks", "Projects", "Documents", "Explainers", "Labels"] {
        if let Some(mut items) = web_sections.remove(section) {
            items.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
            groups.push(PaletteResultGroup {
                id: PaletteGroupId(format!("web-{}", section.to_lowercase())),
                label: section.to_owned(),
                rows: items.into_iter().map(|(_, _, r)| r).collect(),
            });
        }
    }

    if request.range_environment_id.is_some() {
        groups.extend(search_all_row().map(|row| PaletteResultGroup {
            id: PaletteGroupId(String::from("range")),
            label: String::from("Other computers"),
            rows: vec![row],
        }));
    }
    groups
}

/// What belongs to the account has no Environment, and a Computer is how a person gets to another.
fn in_range(row: &PaletteResultRow, range: &EnvironmentId) -> bool {
    row.item_kind == "computer" || row.environment_id.as_ref().is_none_or(|id| id == range)
}

/// Repeats the search on every Computer. It is the last row, one `ArrowUp` from the first.
fn search_all_row() -> Option<PaletteResultRow> {
    let title = String::from("Search all computers");
    Some(PaletteResultRow {
        id: SEARCH_ALL.parse().ok()?,
        item_kind: String::from(SEARCH_ALL),
        kind_label: String::new(),
        lead: PaletteRowLead {
            kind: String::from("icon"),
            value: String::from("search"),
            tone: 1,
        },
        title: plain_span(&title),
        full_title: title,
        meta_match: None,
        meta: String::new(),
        open_count_label: None,
        status_dot: None,
        kbd: None,
        disabled: false,
        current: false,
        enterable: false,
        target_id: PaletteTargetId::of(&SEARCH_ALL)?,
        target_route: String::new(),
        inbox_target: None,
        pane_id: None,
        copy_text: None,
        environment_id: None,
        core_id: None,
        space_id: None,
        space_name: None,
    })
}

fn project_empty_root(
    all_candidates: &[Candidate],
    recent_map: &HashMap<&PaletteItemId, usize>,
    favorite_set: &HashSet<&PaletteItemId>,
    current_ids: &[PaletteItemId],
) -> Vec<PaletteResultGroup> {
    let mut used_ids: HashSet<PaletteItemId> = HashSet::new();
    let mut groups: Vec<PaletteResultGroup> = Vec::new();

    // 1. Recent
    let mut recent_rows: Vec<(usize, PaletteResultRow)> = all_candidates
        .iter()
        .filter(|c| !current_ids.contains(&c.row.id))
        .filter_map(|c| recent_map.get(&c.row.id).map(|rank| (*rank, c.row.clone())))
        .collect();
    recent_rows.sort_by_key(|(rank, _)| *rank);
    let mut recent: Vec<PaletteResultRow> =
        recent_rows.into_iter().take(4).map(|(_, r)| r).collect();

    if recent.is_empty() {
        // Fresh workspace without visits yet: surface primary Spaces/Bots/Terminals.
        for cand in all_candidates.iter().filter(|c| {
            matches!(
                c.row.item_kind.as_str(),
                "space" | "bot" | "terminal" | "workspace"
            ) && !current_ids.contains(&c.row.id)
        }) {
            if recent.len() >= 4 {
                break;
            }
            recent.push(cand.row.clone());
        }
    }
    for row in &recent {
        used_ids.insert(row.id.clone());
    }
    if !recent.is_empty() {
        groups.push(PaletteResultGroup {
            id: PaletteGroupId(String::from("recent")),
            label: String::from("Recent"),
            rows: recent,
        });
    }

    // 2. Needs you
    let needs_you: Vec<PaletteResultRow> = all_candidates
        .iter()
        .filter(|c| c.is_needs_you && !used_ids.contains(&c.row.id))
        .map(|c| c.row.clone())
        .collect();
    for row in &needs_you {
        used_ids.insert(row.id.clone());
    }
    if !needs_you.is_empty() {
        groups.push(PaletteResultGroup {
            id: PaletteGroupId(String::from("needs-you")),
            label: String::from("Needs you"),
            rows: needs_you,
        });
    }

    // 3. Favorites
    let favorites: Vec<PaletteResultRow> = all_candidates
        .iter()
        .filter(|c| favorite_set.contains(&c.row.id) && !used_ids.contains(&c.row.id))
        .map(|c| c.row.clone())
        .collect();
    for row in &favorites {
        used_ids.insert(row.id.clone());
    }
    if !favorites.is_empty() {
        groups.push(PaletteResultGroup {
            id: PaletteGroupId(String::from("favorites")),
            label: String::from("Favorites"),
            rows: favorites,
        });
    }

    // Fallback so an empty workspace still exposes Commands.
    if groups.is_empty() {
        let commands: Vec<PaletteResultRow> = all_candidates
            .iter()
            .filter(|c| matches!(c.row.item_kind.as_str(), "command" | "settings-page"))
            .take(6)
            .map(|c| c.row.clone())
            .collect();
        if !commands.is_empty() {
            groups.push(PaletteResultGroup {
                id: PaletteGroupId(String::from("commands")),
                label: String::from("Commands"),
                rows: commands,
            });
        }
    }

    groups
}
