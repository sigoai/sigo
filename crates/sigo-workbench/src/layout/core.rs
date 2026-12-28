use super::{
    BTreeMap, CLOSE_TIMEOUT, CoreError, CoreErrorKind, CoreRpcCallOptions, CoreSession,
    CreateTerminalPlacement, DocGetParams, DocGetResult, DocSetParams, DocSetResult, DomainError,
    Duration, ErrorKind, HERDR_APP_DOC_NAME, HERDR_SPACE_LABEL, HERDR_TAB_LABEL,
    IDLE_CHECK_INTERVAL, IDLE_CHECKS, LayoutIntent, LayoutIntentId, LayoutManager, METHOD_DOC_GET,
    METHOD_DOC_SET, Path, RECLAIM_TIMEOUT, TERMINAL_NAME_LABEL, TerminalId, TerminalPosition,
    TerminalRunParams, TerminalState, Value, VersionedSnapshot, codes, layout_ids,
    layout_shows_terminal, validate_layout_document,
};
use sigo_types::id::{PaneId, SpaceId, TabId};

pub(super) enum LayoutResult {
    Conflict(VersionedSnapshot),
    Settled(LayoutEditSettled),
    Rejected(String),
    Created {
        snapshot: VersionedSnapshot,
        position: TerminalPosition,
        tab_created: bool,
    },
}

pub(super) struct LayoutEditSettled {
    pub snapshot: VersionedSnapshot,
    pub obsolete: bool,
    pub created_tab_id: Option<TabId>,
    pub created_pane_id: Option<PaneId>,
    pub focused_pane_id: Option<PaneId>,
    pub release_failures: Vec<LayoutReleaseFailure>,
    pub restored: Option<LayoutRestored>,
    pub needs_confirmation: bool,
}

pub(super) struct LayoutRestored {
    pub space_id: SpaceId,
    pub tab_id: TabId,
    pub pane_id: PaneId,
    pub moved: bool,
    pub already_open: bool,
    pub exited: u32,
}

pub(super) struct LayoutReleaseFailure {
    pub terminal_id: TerminalId,
    pub operation: String,
    pub reason: String,
}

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

pub(super) fn map_layout_core_error(err: &CoreError) -> DomainError {
    if err.is_write_outcome_unknown() {
        return DomainError::new(
            ErrorKind::DeadlineExceeded,
            codes::OUTCOME_UNKNOWN,
            "Layout write outcome is unknown.",
        );
    }
    DomainError::new(
        ErrorKind::Unavailable,
        codes::LAYOUT_UNAVAILABLE,
        err.to_string(),
    )
}

pub(super) fn conflict_response(snapshot: &VersionedSnapshot) -> LayoutResult {
    LayoutResult::Conflict(snapshot.clone())
}

pub(super) fn settled_response(
    snapshot: &VersionedSnapshot,
    obsolete: bool,
    created_tab_id: Option<TabId>,
    created_pane_id: Option<PaneId>,
    focused_pane_id: Option<PaneId>,
) -> LayoutResult {
    LayoutResult::Settled(LayoutEditSettled {
        snapshot: snapshot.clone(),
        obsolete,
        created_tab_id,
        created_pane_id,
        focused_pane_id,
        release_failures: Vec::new(),
        restored: None,
        needs_confirmation: false,
    })
}

pub(super) fn terminal_created_response(
    snapshot: &VersionedSnapshot,
    position: TerminalPosition,
    intent_id: &LayoutIntentId,
) -> Result<LayoutResult, DomainError> {
    let tab_created = position.tab_id
        == layout_ids(intent_id)
            .ok_or_else(|| invalid_req("Invalid intent.id."))?
            .tab_id;
    Ok(LayoutResult::Created {
        snapshot: snapshot.clone(),
        position,
        tab_created,
    })
}

pub(super) fn rejected_response(code: &str) -> LayoutResult {
    LayoutResult::Rejected(code.to_owned())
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
            if rpc_err.kind == CoreErrorKind::SpawnFailed && fallback_cwd.is_some() =>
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
    terminals: &[TerminalId],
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
        if active_doc.is_some_and(|doc| layout_shows_terminal(doc, address.as_str())) {
            if mode == CloseMode::End {
                failures.push(LayoutReleaseFailure {
                    terminal_id: address.clone(),
                    operation: operation.to_owned(),
                    reason: "still_in_layout".to_owned(),
                });
            }
            continue;
        }

        let target_addr = route_terminal_address(on, address.as_str());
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
    Pi,
}

impl ParsedAgentPreset {
    /// The agent whose program is all of `command`.
    pub(super) fn of_command(command: &str) -> Option<Self> {
        [
            Self::Claude,
            Self::Codex,
            Self::OpenCode,
            Self::Antigravity,
            Self::Pi,
        ]
        .into_iter()
        .find(|preset| preset.program() == command)
    }

    pub(super) fn program(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::OpenCode => "opencode",
            Self::Antigravity => "agy",
            Self::Pi => "pi",
        }
    }

    /// What comes before the first message on the agent's interactive command line.
    const fn prompt_flag(self) -> &'static str {
        match self {
            Self::Claude | Self::Codex | Self::Pi => "--",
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
    pub(super) shared_terminals: Vec<TerminalId>,
    /// Terminals to check for liveness: the closed pane's, or every one in the closed Tab.
    pub(super) terminals: Vec<TerminalId>,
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
        terminal: TerminalId,
        created_ms: u64,
        finished_ms: u64,
    },
    Standard {
        intent: LayoutIntent,
        closing: Option<CloseMode>,
    },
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

pub(super) fn invalid_req(msg: impl Into<String>) -> DomainError {
    DomainError::new(ErrorKind::InvalidArgument, codes::INVALID_REQUEST, msg)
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
    fn only_the_bare_name_of_an_agent_starts_it_as_that_agent() {
        assert_eq!(
            ParsedAgentPreset::of_command("pi"),
            Some(ParsedAgentPreset::Pi)
        );
        assert_eq!(
            ParsedAgentPreset::of_command("agy"),
            Some(ParsedAgentPreset::Antigravity)
        );
        for own in ["pi --resume", "pip", "/opt/pi", ""] {
            assert_eq!(ParsedAgentPreset::of_command(own), None, "{own}");
        }
    }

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
