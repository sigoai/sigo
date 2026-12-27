use super::{
    AGENT_REQUEST_TIMEOUT, AgentRow, CachedRemoteAgent, CliDaemonClient, CliError, EntryKey,
    EnvironmentId, ErrorCode, HashMap, HashSet, InboxEntry, LOCAL_CONNECT_TIMEOUT,
    MultiComputerWorkbench, Path, ReferenceComputer, ReferenceLocation, ReferenceResolution,
    ResourceKind, TerminalRow, WorkbenchIssue, agent_failure, build_agent_catalog,
    effective_agent_state_label, entry_from_proto, entry_key, list_remote_agents,
    map_daemon_connect_error, now_ms_u64, parse_reference, read_workbench_catalog,
    resolve_reference, save_remote_agent_names,
};

pub(super) struct SelectedAgent {
    pub(super) entry: InboxEntry,
    pub(super) row: AgentRow,
}

pub(super) struct LoadedAgents {
    pub(super) workbench: MultiComputerWorkbench,
    pub(super) agent_catalog: Vec<ReferenceComputer>,
    pub(super) selected_order: Vec<SelectedAgent>,
}

pub(super) async fn load_agents(
    state_dir: &Path,
    computer_filter: Option<&str>,
    selector: Option<&str>,
    command: &str,
) -> Result<LoadedAgents, CliError> {
    let mut workbench = read_workbench_catalog(
        state_dir,
        computer_filter,
        selector,
        Some(ResourceKind::Pane),
        command,
    )
    .await?;

    let mut entries_by_key: HashMap<EntryKey, InboxEntry> = HashMap::new();
    let mut ordered_keys: Vec<EntryKey> = Vec::new();
    let mut completed_computers: HashSet<EnvironmentId> = HashSet::new();
    let mut any_succeeded = false;
    let total_computers = workbench.computers.len();

    for comp in &workbench.computers {
        if comp.snapshot.is_none() {
            continue;
        }
        let list_res = if comp.local {
            match CliDaemonClient::connect(state_dir, LOCAL_CONNECT_TIMEOUT).await {
                Ok(client) => {
                    let resp = client
                        .list_agents(AGENT_REQUEST_TIMEOUT)
                        .await
                        .map_err(map_daemon_connect_error);
                    client.close();
                    resp.and_then(|r| {
                        if r.error_code.is_empty() {
                            Ok(r.entries)
                        } else {
                            Err(agent_failure(&r.error_code))
                        }
                    })
                }
                Err(err) => Err(map_daemon_connect_error(err)),
            }
        } else {
            match (workbench.account.as_ref(), comp.entry.as_ref()) {
                (Some(acct), Some(entry)) => {
                    if entry.computer.online {
                        list_remote_agents(state_dir, acct, entry, AGENT_REQUEST_TIMEOUT)
                            .await
                            .map_err(crate::remote_computer::RemoteConnectError::into_cli_error)
                            .and_then(|r| {
                                if r.error_code.is_empty() {
                                    Ok(r.entries)
                                } else {
                                    Err(agent_failure(&r.error_code))
                                }
                            })
                    } else {
                        Err(CliError::new(
                            ErrorCode::ComputerOffline,
                            "The selected Computer is offline.",
                            "sigo computer list",
                        ))
                    }
                }
                _ => Err(CliError::new(
                    ErrorCode::SignInRequired,
                    "Sign in to reach another Computer.",
                    "sigo login",
                )),
            }
        };

        match list_res {
            Ok(proto_entries) => {
                for proto_entry in proto_entries {
                    let Some(entry) = entry_from_proto(proto_entry) else {
                        continue;
                    };
                    if entry.reference.environment_id != comp.id {
                        continue;
                    }
                    let key = entry_key(
                        &entry.reference.environment_id,
                        &entry.reference.core_id,
                        &entry.reference.address,
                    );
                    if !entries_by_key.contains_key(&key) {
                        ordered_keys.push(key.clone());
                    }
                    entries_by_key.insert(key, entry);
                }
                completed_computers.insert(comp.id.clone());
                any_succeeded = true;
            }
            Err(err) => {
                if total_computers == 1 {
                    return Err(err);
                }
                workbench.projected.issues.push(WorkbenchIssue {
                    computer_id: Some(comp.id.clone()),
                    computer_name: Some(comp.name.clone()),
                    target_id: None,
                    error: err,
                });
            }
        }
    }

    if !any_succeeded && let Some(issue) = workbench.projected.issues.first() {
        return Err(issue.error.clone());
    }

    let live_terminals: HashMap<EntryKey, &TerminalRow> = workbench
        .projected
        .terminal_rows
        .iter()
        .filter(|row| row.state == "live")
        .map(|row| {
            (
                entry_key(&row.computer_id, &row.target_id, &row.address),
                row,
            )
        })
        .collect();

    let mut selected_order: Vec<SelectedAgent> = Vec::new();
    for key in &ordered_keys {
        let Some(entry) = entries_by_key.get(key) else {
            continue;
        };
        let Some(terminal) = live_terminals.get(key) else {
            continue;
        };
        let row = AgentRow {
            selector: terminal.selector.clone(),
            computer_id: terminal.computer_id.clone(),
            computer: terminal.computer.clone(),
            target_id: terminal.target_id.clone(),
            target: terminal.target.clone(),
            address: terminal.address.clone(),
            name: entry.title.clone(),
            state: effective_agent_state_label(entry.state, entry.group),
            agent: entry.agent.clone(),
            message: entry.message.clone(),
            progress: entry.progress,
            request: entry.request.clone(),
            pinned: entry.mark.pinned,
        };
        selected_order.push(SelectedAgent {
            entry: entry.clone(),
            row,
        });
    }
    // Pinned live agents appear first while preserving canonical group/recency order within each half.
    selected_order.sort_by_key(|item| !item.row.pinned);

    let agent_catalog = build_agent_catalog(&workbench.projected.catalog, &entries_by_key);

    if let Some(ref acct) = workbench.account
        && let Some(ref scope) = acct.completion_scope
    {
        let observed = now_ms_u64();
        for comp in &workbench.computers {
            if comp.local || !completed_computers.contains(&comp.id) {
                continue;
            }
            let Some(generation) = comp.entry.as_ref().and_then(|e| e.generation.as_deref()) else {
                continue;
            };
            let names: Vec<CachedRemoteAgent> = selected_order
                .iter()
                .filter(|item| item.row.computer_id == comp.id)
                .map(|item| CachedRemoteAgent {
                    name: item.row.name.clone(),
                    selector: item.row.selector.clone(),
                })
                .collect();
            save_remote_agent_names(state_dir, scope, &comp.id, generation, &names, observed);
        }
    }

    Ok(LoadedAgents {
        workbench,
        agent_catalog,
        selected_order,
    })
}

pub(super) fn choose_agent<'a>(
    loaded: &'a LoadedAgents,
    selector: Option<&str>,
    command: &str,
) -> Result<(&'a SelectedAgent, ReferenceLocation), CliError> {
    if let Some(sel) = selector
        && parse_reference(sel, ResourceKind::Pane).is_none()
    {
        return Err(CliError::new(
            ErrorCode::Usage,
            format!(
                "Invalid Agent reference: {sel}. Use {}.",
                ResourceKind::Pane.usage()
            ),
            format!("{command} --help"),
        ));
    }

    let res = resolve_reference(
        &loaded.agent_catalog,
        ResourceKind::Pane,
        selector,
        Some(&loaded.workbench.projected.context),
    );

    match res {
        ReferenceResolution::Resolved { location } => {
            let Some(target_id) = location.target_id.as_ref() else {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "The selected agent is unavailable.",
                    "sigo agent list",
                ));
            };
            let Some(address) = location.terminal_address.as_ref() else {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "The selected agent is unavailable.",
                    "sigo agent list",
                ));
            };
            let found = loaded
                .selected_order
                .iter()
                .find(|item| {
                    item.row.computer_id.as_str() == location.computer_id.as_str()
                        && item.row.target_id.as_str() == target_id.as_str()
                        && item.row.address.as_str() == address.as_str()
                })
                .ok_or_else(|| {
                    CliError::new(
                        ErrorCode::Failed,
                        "The selected agent is unavailable.",
                        "sigo agent list",
                    )
                })?;
            Ok((found, location))
        }
        ReferenceResolution::Invalid => Err(CliError::new(
            ErrorCode::Usage,
            format!(
                "Invalid Agent reference. Use {}.",
                ResourceKind::Pane.usage()
            ),
            format!("{command} --help"),
        )),
        ReferenceResolution::Missing { candidates } => {
            let next = candidates.first().map_or_else(
                || "sigo agent list".to_owned(),
                |c| format!("{command} {}", c.selector),
            );
            Err(CliError::new(
                ErrorCode::Usage,
                "Specify an Agent reference.",
                next,
            ))
        }
        ReferenceResolution::Ambiguous { candidates } => {
            let list: Vec<&str> = candidates.iter().map(|c| c.selector.as_str()).collect();
            let next = candidates.first().map_or_else(
                || "sigo agent list".to_owned(),
                |c| format!("{command} {}", c.selector),
            );
            Err(CliError::new(
                ErrorCode::Usage,
                format!("Ambiguous Agent reference. Matches: {}.", list.join(", ")),
                next,
            ))
        }
        ReferenceResolution::Unmatched { resource, value } => Err(CliError::new(
            ErrorCode::Failed,
            format!("No matching {resource:?} found for '{value}'."),
            "sigo agent list",
        )),
    }
}
