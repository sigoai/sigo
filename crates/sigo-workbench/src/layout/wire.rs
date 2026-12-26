use super::{
    BTreeMap, CLOSE_TIMEOUT, CloseDisposition, CoreError, CoreRpcCallOptions, CoreSession,
    CreateTerminalPlacement, DocGetParams, DocGetResult, DocSetParams, DocSetResult, Duration,
    EditLayoutResponse, HERDR_APP_DOC_NAME, HERDR_SPACE_LABEL, HERDR_TAB_LABEL,
    IDLE_CHECK_INTERVAL, IDLE_CHECKS, LayoutEditConflict, LayoutEditRejected, LayoutEditSettled,
    LayoutIntent, LayoutManager, LayoutReleaseFailure, LayoutTerminalCreated, MAX_CLOSED_SPACE_LEN,
    MAX_COMMAND_LEN, MAX_ID_LEN, MAX_NAME_LEN, MAX_PATH_LEN, MAX_PROMPT_LEN, MAX_REORDER_SPACES,
    MAX_SPLIT_SIZES, MAX_SPLIT_WEIGHT, METHOD_DOC_GET, METHOD_DOC_SET, MovePaneTarget,
    MovePaneZone, Path, ProtoAgentPreset, ProtoMovePaneZone, ProtoSplitDirection, RECLAIM_TIMEOUT,
    RestoreClosedIntent, SplitChildSize, SplitDirection, StatusCode, TERMINAL_NAME_LABEL,
    TerminalPosition, TerminalRunParams, TerminalState, Trailer, Uuid, Value, VersionedSnapshot,
    codes, collect_node_terminals, edit_layout_request, edit_layout_response, find_block_by_id,
    layout_ids, layout_shows_terminal, terminal_launch, terminal_placement,
    validate_layout_document,
};
use sigo_types::id::{LayoutIntentId, PaneId, SpaceId, TabId};

pub(super) async fn read_layout_doc(
    session: &CoreSession,
    on: Option<&str>,
) -> Result<VersionedSnapshot, CoreError> {
    let reply = if let Some(machine_name) = on {
        let params = DocGetParams {
            name: HERDR_APP_DOC_NAME.to_owned(),
            on: Some(machine_name.to_owned()),
        };
        session
            .call_typed::<_, DocGetResult>(METHOD_DOC_GET, &params, CoreRpcCallOptions::default())
            .await?
    } else {
        session.doc_get(HERDR_APP_DOC_NAME).await?
    };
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

pub(super) fn map_layout_core_error(err: &CoreError) -> Trailer {
    if err.is_write_outcome_unknown() {
        return Trailer::error(
            StatusCode::DeadlineExceeded,
            codes::OUTCOME_UNKNOWN,
            "Layout write outcome is unknown.",
        );
    }
    Trailer::error(
        StatusCode::Unavailable,
        codes::LAYOUT_UNAVAILABLE,
        err.to_string(),
    )
}

pub(super) fn conflict_response(
    snapshot: &VersionedSnapshot,
) -> Result<EditLayoutResponse, Trailer> {
    Ok(EditLayoutResponse {
        result: Some(edit_layout_response::Result::Conflict(LayoutEditConflict {
            snapshot: Some(snapshot.to_proto()?),
        })),
    })
}

pub(super) fn settled_response(
    snapshot: &VersionedSnapshot,
    obsolete: bool,
    created_tab_id: Option<TabId>,
    created_pane_id: Option<PaneId>,
    focused_pane_id: Option<PaneId>,
) -> Result<EditLayoutResponse, Trailer> {
    Ok(EditLayoutResponse {
        result: Some(edit_layout_response::Result::Settled(LayoutEditSettled {
            snapshot: Some(snapshot.to_proto()?),
            obsolete,
            created_tab_id: created_tab_id.map(|id| id.into_inner()),
            created_pane_id: created_pane_id.map(|id| id.into_inner()),
            focused_pane_id: focused_pane_id.map(|id| id.into_inner()),
            release_failures: Vec::new(),
            restored: None,
            needs_confirmation: false,
        })),
    })
}

pub(super) fn terminal_created_response(
    snapshot: &VersionedSnapshot,
    position: TerminalPosition,
    intent_id: &LayoutIntentId,
) -> Result<EditLayoutResponse, Trailer> {
    let tab_created = position.tab_id == layout_ids(intent_id).tab_id;
    Ok(EditLayoutResponse {
        result: Some(edit_layout_response::Result::TerminalCreated(
            LayoutTerminalCreated {
                snapshot: Some(snapshot.to_proto()?),
                space_id: position.space_id.into_inner(),
                tab_id: position.tab_id.into_inner(),
                pane_id: position.pane_id.into_inner(),
                tab_created,
            },
        )),
    })
}

pub(super) fn rejected_response(code: &str) -> EditLayoutResponse {
    EditLayoutResponse {
        result: Some(edit_layout_response::Result::Rejected(LayoutEditRejected {
            code: code.to_owned(),
        })),
    }
}

pub(super) async fn write_layout_doc(
    session: &CoreSession,
    on: Option<&str>,
    version: u64,
    value: Value,
) -> Result<DocSetResult, CoreError> {
    if let Some(machine_name) = on {
        let params = DocSetParams {
            name: HERDR_APP_DOC_NAME.to_owned(),
            version,
            value,
            on: Some(machine_name.to_owned()),
        };
        session
            .call_typed::<_, DocSetResult>(
                METHOD_DOC_SET,
                &params,
                CoreRpcCallOptions {
                    write: true,
                    timeout: None,
                },
            )
            .await
    } else {
        session.doc_set(HERDR_APP_DOC_NAME, version, value).await
    }
}

pub(super) fn route_terminal_address(on: Option<&str>, address: &str) -> String {
    match on {
        Some(machine) if !address.starts_with(&format!("{machine}/")) => {
            format!("{machine}/{address}")
        }
        _ => address.to_owned(),
    }
}

pub(super) fn strip_machine_address(on: Option<&str>, address: &str) -> String {
    if let Some(machine) = on
        && let Some(rest) = address.strip_prefix(&format!("{machine}/"))
        && !rest.is_empty()
    {
        return rest.to_owned();
    }
    address.to_owned()
}

pub(super) async fn remote_is_existing_dir(
    session: &CoreSession,
    machine_name: &str,
    path: &str,
) -> bool {
    let argv = vec!["test".to_owned(), "-d".to_owned(), path.to_owned()];
    match session
        .machine_exec(
            &argv,
            None,
            Some(machine_name),
            Some(5),
            Some(Duration::from_secs(5)),
        )
        .await
    {
        Ok(res) => !res.timed_out && res.code == Some(0),
        Err(_) => false,
    }
}

pub(super) async fn read_remote_terminal_cwd(
    session: &CoreSession,
    machine_name: &str,
    address: &str,
) -> Option<String> {
    let routed = route_terminal_address(Some(machine_name), address);
    let term = session.terminal_get(&routed).await.ok()?;
    let candidate = term
        .foreground
        .as_ref()
        .map(|fg| fg.cwd.as_str())
        .filter(|c| !c.trim().is_empty())
        .or_else(|| (!term.cwd.trim().is_empty()).then_some(term.cwd.as_str()))?;
    remote_is_existing_dir(session, machine_name, candidate)
        .await
        .then(|| candidate.to_owned())
}

pub(super) async fn run_session_terminal(
    session: &CoreSession,
    on: Option<&str>,
    argv: Option<Vec<String>>,
    cwd: Option<String>,
    fallback_cwd: Option<String>,
    labels: BTreeMap<String, String>,
) -> Result<herdr_client::types::RunResult, CoreError> {
    let params = TerminalRunParams {
        argv,
        cwd,
        labels: Some(labels),
        on: on.map(ToOwned::to_owned),
        keep: Some(false),
        no_parent: Some(true),
        no_notify: Some(true),
        ..Default::default()
    };
    match session.terminal_run(params.clone()).await {
        Ok(res) => Ok(res),
        Err(CoreError::Rpc(ref rpc_err))
            if rpc_err.kind.as_str() == "spawn_failed" && fallback_cwd.is_some() =>
        {
            let mut retry_params = params;
            retry_params.cwd = fallback_cwd;
            session.terminal_run(retry_params).await
        }
        Err(err) => Err(err),
    }
}

pub(crate) async fn kill_and_rm_terminal(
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
    let _ = tokio::time::timeout(RECLAIM_TIMEOUT, kill_and_rm_terminal(session, address)).await;
}

pub(super) async fn read_terminal_cwd(session: &CoreSession, address: &str) -> Option<String> {
    let term = session.terminal_get(address).await.ok()?;
    let candidate = term
        .foreground
        .as_ref()
        .map(|fg| fg.cwd.as_str())
        .filter(|c| !c.trim().is_empty())
        .or_else(|| (!term.cwd.trim().is_empty()).then_some(term.cwd.as_str()))?;
    is_existing_dir(candidate).then(|| candidate.to_owned())
}

pub(super) async fn release_closed_terminals(
    session: &CoreSession,
    on: Option<&str>,
    terminals: &[String],
    mode: CloseMode,
    committed: &VersionedSnapshot,
) -> Vec<LayoutReleaseFailure> {
    let latest = read_layout_doc(session, on).await.ok();
    let operation = match mode {
        CloseMode::End => "end",
        CloseMode::Keep => "label",
    };
    let mut failures = Vec::new();

    for address in terminals {
        if latest.is_none() && mode == CloseMode::End {
            failures.push(LayoutReleaseFailure {
                terminal_id: address.clone(),
                operation: operation.to_owned(),
                reason: "unconfirmed".to_owned(),
            });
            continue;
        }
        let active_doc = latest
            .as_ref()
            .and_then(|s| s.value.as_ref())
            .or(committed.value.as_ref());
        if active_doc.is_some_and(|doc| layout_shows_terminal(doc, address)) {
            if mode == CloseMode::End {
                failures.push(LayoutReleaseFailure {
                    terminal_id: address.clone(),
                    operation: operation.to_owned(),
                    reason: "still_in_layout".to_owned(),
                });
            }
            continue;
        }

        let target_addr = route_terminal_address(on, address);
        let res = match mode {
            CloseMode::End => {
                tokio::time::timeout(CLOSE_TIMEOUT, kill_and_rm_terminal(session, &target_addr))
                    .await
            }
            CloseMode::Keep => {
                let mut clear = BTreeMap::new();
                clear.insert(HERDR_SPACE_LABEL.to_owned(), String::new());
                clear.insert(HERDR_TAB_LABEL.to_owned(), String::new());
                clear.insert(TERMINAL_NAME_LABEL.to_owned(), String::new());
                tokio::time::timeout(CLOSE_TIMEOUT, session.terminal_label(&target_addr, clear))
                    .await
                    .map(|inner| inner.map(|_| ()))
            }
        };
        if !matches!(res, Ok(Ok(()))) {
            failures.push(LayoutReleaseFailure {
                terminal_id: address.clone(),
                operation: operation.to_owned(),
                reason: "unconfirmed".to_owned(),
            });
        }
    }
    failures
}

pub(super) fn is_existing_dir(path: &str) -> bool {
    Path::new(path).is_dir()
}

pub(super) fn home_dir() -> Option<String> {
    if let Ok(home) = std::env::var("HOME")
        && !home.trim().is_empty()
    {
        return Some(home);
    }
    #[cfg(unix)]
    if let Ok(Some(user)) = sigo_platform::host::current_user()
        && let Some(home) = user.home_dir.to_str()
        && !home.is_empty()
    {
        return Some(home.to_owned());
    }
    None
}

pub(super) fn login_shell() -> String {
    #[cfg(unix)]
    if let Ok(Some(user)) = sigo_platform::host::current_user()
        && let Some(shell) = user.shell.to_str()
        && !shell.is_empty()
    {
        return shell.to_owned();
    }
    if let Ok(shell) = std::env::var("SHELL")
        && !shell.is_empty()
    {
        return shell;
    }
    "/bin/sh".to_owned()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum CloseMode {
    Keep,
    End,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ParsedAgentPreset {
    Claude,
    Codex,
    OpenCode,
    Antigravity,
}

impl ParsedAgentPreset {
    pub(super) fn program(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::OpenCode => "opencode",
            Self::Antigravity => "agy",
        }
    }

    /// What comes before the first message on the agent's interactive command line.
    const fn prompt_flag(self) -> &'static str {
        match self {
            Self::Claude | Self::Codex => "--",
            Self::OpenCode => "--prompt",
            Self::Antigravity => "--prompt-interactive",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum ParsedTerminalLaunch {
    Shell,
    Command(String),
    /// An agent and its first message, which may be empty.
    AgentPreset(ParsedAgentPreset, String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct ParsedNewWorktree {
    pub(super) name: String,
    pub(super) branch: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct ParsedCreateTerminal {
    pub(super) id: LayoutIntentId,
    pub(super) placement: CreateTerminalPlacement,
    pub(super) run: ParsedTerminalLaunch,
    pub(super) worktree: Option<String>,
    pub(super) new_worktree: Option<ParsedNewWorktree>,
    pub(super) name: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct ParsedRestoreClosed {
    pub(super) id: LayoutIntentId,
    pub(super) closed_space: Value,
    pub(super) pane_id: Option<PaneId>,
    pub(super) space_index: usize,
    pub(super) tab_index: usize,
    pub(super) shared_terminals: Vec<String>,
    /// Terminals to check for liveness: the closed pane's, or every one in the closed Tab.
    pub(super) terminals: Vec<String>,
}

pub(super) enum ParsedIntent {
    CreateTerminal(ParsedCreateTerminal),
    RestoreClosed(ParsedRestoreClosed),
    /// `close-pane` that ends the terminal only when nothing would be lost.
    EndIfIdle(LayoutIntent),
    CollapseFinishedShell {
        space_id: SpaceId,
        tab_id: TabId,
        pane_id: PaneId,
        terminal: String,
        created_ms: u64,
        finished_ms: u64,
    },
    Standard {
        intent: LayoutIntent,
        closing: Option<CloseMode>,
    },
}

/// The closed Space is client input that ends up in the shared document, so it must be a valid
/// layout on its own: one Space holding exactly one Tab.
fn parse_restore_closed(rc: RestoreClosedIntent) -> Result<ParsedRestoreClosed, Trailer> {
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
    let mut terminals = Vec::new();
    match rc.pane_id.as_deref() {
        Some(pane_id) => {
            let pane = find_block_by_id(root, &pane_id.parse().map_err(|_| invalid())?)
                .ok_or_else(invalid)?;
            collect_node_terminals(pane, &mut terminals);
        }
        None => collect_node_terminals(root, &mut terminals),
    }
    terminals.sort_unstable();
    terminals.dedup();
    Ok(ParsedRestoreClosed {
        id: parse_id(&rc.id)?,
        closed_space,
        pane_id: rc.pane_id.as_deref().map(parse_id).transpose()?,
        space_index: rc.space_index as usize,
        tab_index: rc.tab_index as usize,
        shared_terminals: rc.shared_terminals,
        terminals,
    })
}

impl LayoutManager {
    pub(super) fn terminal_argv(
        &self,
        shell: &str,
        launch: &ParsedTerminalLaunch,
        agent_extra_args: &[String],
    ) -> Vec<String> {
        match launch {
            ParsedTerminalLaunch::Shell => vec![shell.to_owned(), "-l".to_owned()],
            ParsedTerminalLaunch::Command(cmd) => {
                vec![
                    shell.to_owned(),
                    "-l".to_owned(),
                    "-c".to_owned(),
                    cmd.clone(),
                ]
            }
            ParsedTerminalLaunch::AgentPreset(preset, prompt) => {
                let mut command = vec![preset.program().to_owned()];
                command.extend(
                    agent_extra_args
                        .iter()
                        .map(|arg| self.config.agent_launch_hooks.shell_quote(arg)),
                );
                if !prompt.is_empty() {
                    command.push(format!("{} \"${AGENT_PROMPT_ENV}\"", preset.prompt_flag()));
                }
                target_login_argv(
                    &format!("{} <&3 >&4 2>&5 3<&- 4>&- 5>&-", command.join(" ")),
                    prompt,
                )
            }
        }
    }
}

/// Carries an agent's first message past the login shell. Shells quote text in different ways, but
/// all of them read a quoted variable as one word, so no message can end up being run.
const AGENT_PROMPT_ENV: &str = "SIGO_AGENT_PROMPT";

pub(super) fn target_login_argv(command: &str, prompt: &str) -> Vec<String> {
    let login = r#"exec "${SHELL:-/bin/sh}" -l -c "$1" </dev/null >/dev/null 2>&1"#;
    let mut argv = vec![
        "/bin/sh".to_owned(),
        "-c".to_owned(),
        if prompt.is_empty() {
            format!("exec 3<&0 4>&1 5>&2; {login}")
        } else {
            format!("exec 3<&0 4>&1 5>&2; export {AGENT_PROMPT_ENV}=\"$2\"; {login}")
        },
        "sigo-agent".to_owned(),
        command.to_owned(),
    ];
    if !prompt.is_empty() {
        argv.push(prompt.to_owned());
    }
    argv
}

pub(super) fn invalid_req(msg: impl Into<String>) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, msg)
}

pub(super) fn parse_id<T: std::str::FromStr>(value: &str) -> Result<T, Trailer> {
    value
        .parse()
        .map_err(|_| invalid_req("Invalid identifier."))
}

pub(super) fn validate_id(value: &str, field: &str) -> Result<(), Trailer> {
    if value.is_empty() || value.len() > MAX_ID_LEN {
        return Err(invalid_req(format!("Invalid {field}.")));
    }
    Ok(())
}

pub(super) fn validate_uuid(value: &str, field: &str) -> Result<(), Trailer> {
    Uuid::parse_str(value).map_err(|_| invalid_req(format!("Invalid UUID in {field}.")))?;
    Ok(())
}

pub(super) fn validate_optional_name(
    value: Option<String>,
    field: &str,
) -> Result<Option<String>, Trailer> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim().to_owned();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_NAME_LEN {
        return Err(invalid_req(format!("Invalid {field}.")));
    }
    Ok(Some(trimmed))
}

pub(super) fn validate_absolute_file_path(value: &str) -> Result<(), Trailer> {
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

pub(super) fn parse_split_direction(raw: i32) -> Result<SplitDirection, Trailer> {
    match ProtoSplitDirection::try_from(raw) {
        Ok(ProtoSplitDirection::Right) => Ok(SplitDirection::Right),
        Ok(ProtoSplitDirection::Down) => Ok(SplitDirection::Down),
        Ok(ProtoSplitDirection::Left) => Ok(SplitDirection::Left),
        Ok(ProtoSplitDirection::Up) => Ok(SplitDirection::Up),
        _ => Err(invalid_req("Invalid split direction.")),
    }
}

pub(super) fn parse_close_disposition(raw: i32) -> Result<CloseMode, Trailer> {
    match CloseDisposition::try_from(raw) {
        Ok(CloseDisposition::Unspecified | CloseDisposition::Keep) => Ok(CloseMode::Keep),
        Ok(CloseDisposition::End) => Ok(CloseMode::End),
        Ok(CloseDisposition::EndIfIdle) | Err(_) => Err(invalid_req("Invalid close disposition.")),
    }
}

pub(super) fn parse_move_zone(raw: i32) -> Result<MovePaneZone, Trailer> {
    match ProtoMovePaneZone::try_from(raw) {
        Ok(ProtoMovePaneZone::Left) => Ok(MovePaneZone::Left),
        Ok(ProtoMovePaneZone::Right) => Ok(MovePaneZone::Right),
        Ok(ProtoMovePaneZone::Top) => Ok(MovePaneZone::Top),
        Ok(ProtoMovePaneZone::Bottom) => Ok(MovePaneZone::Bottom),
        Ok(ProtoMovePaneZone::Center) => Ok(MovePaneZone::Center),
        _ => Err(invalid_req("Invalid move pane zone.")),
    }
}

pub(super) fn validate_worktree_name(name: &str) -> Result<(), Trailer> {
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

pub(super) fn validate_worktree_branch(branch: &str) -> Result<(), Trailer> {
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

#[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
pub(super) fn parse_proto_intent(
    intent: Option<edit_layout_request::Intent>,
) -> Result<ParsedIntent, Trailer> {
    let Some(intent) = intent else {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            codes::UNSUPPORTED_INTENT,
            "Missing or unsupported layout intent.",
        ));
    };

    match intent {
        edit_layout_request::Intent::CreateTerminal(c) => {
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
                        terminal: tb.terminal,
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
                        terminal: sp.terminal,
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
                    ParsedTerminalLaunch::Command(trimmed)
                }
                Some(terminal_launch::Kind::AgentPreset(ap)) => {
                    let preset = match ProtoAgentPreset::try_from(ap.preset) {
                        Ok(ProtoAgentPreset::Claude) => ParsedAgentPreset::Claude,
                        Ok(ProtoAgentPreset::Codex) => ParsedAgentPreset::Codex,
                        Ok(ProtoAgentPreset::Opencode) => ParsedAgentPreset::OpenCode,
                        Ok(ProtoAgentPreset::Antigravity) => ParsedAgentPreset::Antigravity,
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
                    terminal: sp.terminal,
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
                terminal: collapse.terminal,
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

/// Whether ending the terminal loses nothing: it has exited, or its own shell waits at the prompt. A shell that
/// just started has no foreground process yet or still runs its startup commands, so it gets a moment to settle.
pub(super) async fn nothing_runs_in(session: &CoreSession, address: &str) -> bool {
    for attempt in 0..IDLE_CHECKS {
        if attempt > 0 {
            tokio::time::sleep(IDLE_CHECK_INTERVAL).await;
        }
        let Ok(terminal) = session.terminal_get(address).await else {
            return false;
        };
        if terminal.state != TerminalState::Live {
            return true;
        }
        let (Some(shell), Some(foreground)) = (terminal.pid, terminal.foreground.as_ref()) else {
            continue;
        };
        if u32::try_from(foreground.pid) != Ok(shell)
            || crate::terminal_directory::resolve_program(None, &foreground.argv).key != "shell"
            || !is_interactive_shell_argv(&foreground.argv)
        {
            return false;
        }
        match has_child_process(shell).await {
            Some(false) => return true,
            Some(true) => {}
            None => return false,
        }
    }
    false
}

/// Whether the process has children, such as background jobs; `None` when the system cannot tell.
async fn has_child_process(pid: u32) -> Option<bool> {
    let listing = tokio::time::timeout(
        CLOSE_TIMEOUT,
        tokio::process::Command::new("ps")
            .args(["-A", "-o", "ppid="])
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    listing.status.success().then(|| {
        String::from_utf8_lossy(&listing.stdout)
            .lines()
            .any(|parent| parent.trim().parse() == Ok(pid))
    })
}

/// A shell started with a command or script (`-c`, or any operand) is running that, not waiting.
fn is_interactive_shell_argv(argv: &[String]) -> bool {
    argv.split_first().is_some_and(|(_, args)| {
        args.iter().all(|arg| match arg.strip_prefix("--") {
            Some(long) => !long.starts_with("command"),
            None => arg.len() > 1 && arg.starts_with('-') && !arg.contains('c'),
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_agent_gets_its_first_message_as_one_word_whatever_it_contains() {
        let message = r#"fix 'this'\'; touch /tmp/sigo-never "$HOME" `id`"#;
        let argv = target_login_argv(
            &format!("printf '<%s>' \"${AGENT_PROMPT_ENV}\" <&3 >&4 2>&5 3<&- 4>&- 5>&-"),
            message,
        );
        for shell in ["/bin/sh", "/bin/zsh", "/bin/bash"] {
            if !Path::new(shell).exists() {
                continue;
            }
            let output = std::process::Command::new(&argv[0])
                .args(&argv[1..])
                .env("SHELL", shell)
                .output()
                .unwrap();
            assert_eq!(
                String::from_utf8_lossy(&output.stdout),
                format!("<{message}>"),
                "{shell}"
            );
        }
        assert_eq!(target_login_argv("claude", "").len(), 5);
    }
}
