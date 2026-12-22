use super::{
    BTreeMap, Component, CoreError, CoreSession, CoreTerminal, GIT_READ_TIMEOUT,
    HERDR_APP_DOC_NAME, HashSet, Path, SCRATCH_CLEANUP_TIMEOUT, SCRATCH_LABEL,
    SCRATCH_SUMMON_TIMEOUT, StatusCode, SummonScratchResponse, TerminalListParams, TerminalRef,
    TerminalRunParams, TerminalState, Trailer, Value, VersionedSnapshot, canonicalize_path, codes,
    fs, is_valid_absolute_file_path, login_shell, path_basename, run_hardened_git,
    validate_layout_document,
};

// ---------------------------------------------------------------------------
// Scratch helpers (Decision 0113)
// ---------------------------------------------------------------------------

pub(super) async fn summon_resolved_scratch(
    environment_id: &str,
    core_id: &str,
    session: &CoreSession,
    root_path: &str,
    name: &str,
) -> Result<SummonScratchResponse, Trailer> {
    let list = tokio::time::timeout(
        SCRATCH_SUMMON_TIMEOUT,
        session.terminal_list(TerminalListParams {
            all: Some(true),
            labels: None,
        }),
    )
    .await
    .map_err(|_| {
        Trailer::error(
            StatusCode::Unavailable,
            codes::CORE_UNAVAILABLE,
            "Timed out reading terminal directory.",
        )
    })?
    .map_err(|_| {
        Trailer::error(
            StatusCode::Unavailable,
            codes::CORE_UNAVAILABLE,
            "Could not read terminal directory.",
        )
    })?;

    let matches: Vec<&CoreTerminal> = list
        .terminals
        .iter()
        .filter(|t| t.labels.get(SCRATCH_LABEL).map(String::as_str) == Some(root_path))
        .collect();

    if let Some(live) = matches.iter().find(|t| t.state == TerminalState::Live) {
        return Ok(SummonScratchResponse {
            reference: Some(TerminalRef {
                environment_id: environment_id.to_owned(),
                core_id: core_id.to_owned(),
                terminal_id: live.address.clone(),
            }),
            root: root_path.to_owned(),
            name: name.to_owned(),
        });
    }

    for finished in matches {
        if finished.state != TerminalState::Live {
            let _ = tokio::time::timeout(
                SCRATCH_CLEANUP_TIMEOUT,
                kill_and_rm_terminal(session, &finished.address),
            )
            .await;
        }
    }

    let mut labels = BTreeMap::new();
    labels.insert(SCRATCH_LABEL.to_owned(), root_path.to_owned());
    let params = TerminalRunParams {
        argv: Some(vec![login_shell(), "-l".to_owned()]),
        cwd: Some(root_path.to_owned()),
        labels: Some(labels),
        keep: Some(true),
        no_parent: Some(true),
        no_notify: Some(true),
        ..Default::default()
    };

    let run_res = tokio::time::timeout(SCRATCH_SUMMON_TIMEOUT, session.terminal_run(params))
        .await
        .map_err(|_| {
            Trailer::error(
                StatusCode::DeadlineExceeded,
                codes::OUTCOME_UNKNOWN,
                "Scratch terminal launch timed out.",
            )
        })?
        .map_err(|err| {
            if err.is_write_outcome_unknown() {
                Trailer::error(
                    StatusCode::DeadlineExceeded,
                    codes::OUTCOME_UNKNOWN,
                    "Scratch terminal launch outcome is unknown.",
                )
            } else {
                Trailer::error(
                    StatusCode::Unavailable,
                    codes::CORE_UNAVAILABLE,
                    format!("Could not start Scratch terminal: {err}"),
                )
            }
        })?;

    Ok(SummonScratchResponse {
        reference: Some(TerminalRef {
            environment_id: environment_id.to_owned(),
            core_id: core_id.to_owned(),
            terminal_id: run_res.address,
        }),
        root: root_path.to_owned(),
        name: name.to_owned(),
    })
}

pub(super) async fn resolve_local_scratch_root(cwd: &str) -> Option<(String, String)> {
    let real_cwd = fs::canonicalize(cwd).ok()?;
    if !real_cwd.is_dir() {
        return None;
    }
    let real_cwd_str = real_cwd.to_string_lossy().into_owned();
    if let Ok(top) = run_hardened_git(
        &["rev-parse", "--show-toplevel"],
        &real_cwd_str,
        GIT_READ_TIMEOUT,
    )
    .await
        && top.ok
    {
        let trimmed = top.stdout.trim();
        if !trimmed.is_empty() {
            let root = canonicalize_path(trimmed).unwrap_or_else(|_| trimmed.to_owned());
            let name = path_basename(&root);
            return Some((root, name));
        }
    }
    let name = path_basename(&real_cwd_str);
    Some((real_cwd_str, name))
}

pub(super) async fn authorize_file_pane_target(session: &CoreSession, file_path: &str) -> bool {
    if !is_valid_absolute_file_path(file_path) {
        return false;
    }
    let canonical_target = canonical_local_file_path(file_path);

    // 1. Check pinned `{ file: { path } }` nodes in `herdr-app`.
    if let Ok(snapshot) = read_layout_doc(session).await
        && let Some(doc) = snapshot.value.as_ref()
    {
        for pinned in collect_layout_files(doc) {
            if pinned == file_path {
                return true;
            }
            if let Some(ref canon_target) = canonical_target
                && let Some(canon_pinned) = canonical_local_file_path(&pinned)
                && &canon_pinned == canon_target
            {
                return true;
            }
        }
    }

    // 2. Check whether the path lies inside any live terminal's resolved Files root.
    let target_to_check = canonical_target.as_deref().unwrap_or(file_path);
    let Ok(list) = session
        .terminal_list(TerminalListParams {
            all: Some(false),
            labels: None,
        })
        .await
    else {
        return false;
    };
    let mut seen_cwds = HashSet::new();
    for term in list.terminals {
        if term.state != TerminalState::Live {
            continue;
        }
        let Some(cwd) = terminal_effective_cwd(&term) else {
            continue;
        };
        if !seen_cwds.insert(cwd.clone()) {
            continue;
        }
        if let Some((root_path, _)) = resolve_local_scratch_root(&cwd).await
            && is_inside_root_path(&root_path, target_to_check)
        {
            return true;
        }
    }
    false
}

pub(super) fn canonical_local_file_path(file_path: &str) -> Option<String> {
    if let Ok(canon) = fs::canonicalize(file_path) {
        return Some(canon.to_string_lossy().into_owned());
    }
    let path = Path::new(file_path);
    let parent = fs::canonicalize(path.parent()?).ok()?;
    let name = path.file_name()?;
    Some(parent.join(name).to_string_lossy().into_owned())
}

pub(super) fn is_inside_root_path(root_path: &str, file_path: &str) -> bool {
    if file_path.contains('\0') {
        return false;
    }
    let root = Path::new(root_path);
    let file = Path::new(file_path);
    let Ok(rel) = file.strip_prefix(root) else {
        return false;
    };
    let mut has_normal = false;
    for comp in rel.components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return false,
            Component::Normal(_) => has_normal = true,
            Component::CurDir => {}
        }
    }
    has_normal
}

pub(super) fn collect_layout_files(doc: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let Some(spaces) = doc.get("spaces").and_then(Value::as_array) else {
        return out;
    };
    for space in spaces {
        let Some(tabs) = space.get("tabs").and_then(Value::as_array) else {
            continue;
        };
        for tab in tabs {
            if let Some(root) = tab.get("root") {
                collect_node_files(root, &mut out);
            }
        }
    }
    out
}

pub(super) fn collect_node_files(node: &Value, out: &mut Vec<String>) {
    if let Some(path) = node
        .get("content")
        .and_then(|c| c.get("file"))
        .and_then(|f| f.get("path"))
        .and_then(Value::as_str)
    {
        out.push(path.to_owned());
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            collect_node_files(child, out);
        }
    }
}

pub(super) fn collect_space_terminals(space: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let Some(tabs) = space.get("tabs").and_then(Value::as_array) else {
        return out;
    };
    for tab in tabs {
        if let Some(root) = tab.get("root") {
            collect_node_terminals(root, &mut out);
        }
    }
    out
}

pub(super) fn collect_node_terminals(node: &Value, out: &mut Vec<String>) {
    if let Some(addr) = node
        .get("content")
        .and_then(|c| c.get("terminal"))
        .and_then(Value::as_str)
    {
        out.push(addr.to_owned());
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            collect_node_terminals(child, out);
        }
    }
}

pub(super) async fn resolve_terminal_cwd(session: &CoreSession, address: &str) -> Option<String> {
    if let Ok(term) = session.terminal_get(address).await
        && let Some(cwd) = terminal_effective_cwd(&term)
    {
        return Some(cwd);
    }
    let list = session
        .terminal_list(TerminalListParams {
            all: Some(true),
            labels: None,
        })
        .await
        .ok()?;
    list.terminals
        .iter()
        .find(|t| t.address == address)
        .and_then(terminal_effective_cwd)
}

pub(super) fn terminal_effective_cwd(term: &CoreTerminal) -> Option<String> {
    term.foreground
        .as_ref()
        .map(|fg| fg.cwd.as_str())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| (!term.cwd.trim().is_empty()).then_some(term.cwd.as_str()))
        .map(ToOwned::to_owned)
}

pub(super) async fn read_layout_doc(session: &CoreSession) -> Result<VersionedSnapshot, CoreError> {
    let reply = session.doc_get(HERDR_APP_DOC_NAME).await?;
    let value = if reply.value.is_null() {
        None
    } else {
        validate_layout_document(&reply.value).map_err(|err| {
            CoreError::Protocol(herdr_client::error::CoreProtocolError::new(err.to_string()))
        })?;
        Some(reply.value)
    };
    Ok(VersionedSnapshot {
        version: reply.version,
        value,
    })
}

pub(super) async fn kill_and_rm_terminal(
    session: &CoreSession,
    address: &str,
) -> Result<(), CoreError> {
    match session.terminal_kill(address).await {
        Ok(_) => {}
        Err(CoreError::Rpc(ref rpc_err)) if rpc_err.is_not_found() => return Ok(()),
        Err(err) => return Err(err),
    }
    match session.terminal_rm(address).await {
        Ok(_) => Ok(()),
        Err(CoreError::Rpc(ref rpc_err)) if rpc_err.is_not_found() => Ok(()),
        Err(err) => Err(err),
    }
}

pub(super) async fn reclaim_terminal(session: &CoreSession, address: &str) {
    let _ = tokio::time::timeout(
        SCRATCH_CLEANUP_TIMEOUT,
        kill_and_rm_terminal(session, address),
    )
    .await;
}
