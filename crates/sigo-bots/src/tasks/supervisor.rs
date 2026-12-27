//! Single-owner `RunSupervisor` Actor for `herdr-core` Bot runs (ADR-0030, ADR-0032,
//! ADR-0072, ADR-0082).
//!
//! - Owns `sessions_by_id` and the monitor `JoinSet`; shutdown closes sessions through the
//!   actor through its command channel, closing every session in order.
//! - Discovers local `herdr-core` Unix sockets (`HC_SOCKET`, Host selection, or scan).
//! - Spawns Bot-owned coding terminals tagged with `sigo.bot`, `sigo.bot_task`, `sigo.bot_run`,
//!   `sigo.bot_hidden=1`, `herdr.seen=0`, and `sigo.name=#N <title>`.
//! - Emits terminal facts and lost notifications over a constructor-injected channel so the
//!   Task coordinator serializes them without an unbounded per-terminal lock table.
use sigo_types::id::{BotId, CoreId, RunId, TaskId};

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

#[cfg(unix)]
use std::os::unix::fs::FileTypeExt;

use herdr_client::error::CoreError;
use herdr_client::events::{CoreEventNotification, CoreEventType};
use herdr_client::labels::{HERDR_SEEN_LABEL, SIGO_BOT_LABEL};
use herdr_client::session::{CoreSession, CoreSessionOptions};
use herdr_client::types::{
    AgentStatusState, EventsSubscribeParams, Terminal, TerminalReadParams, TerminalRunParams,
    TerminalSendParams, TerminalState,
};
use thiserror::Error;
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use super::asked::{prepare_run_chat_hook, press_run_keys, read_run_asked, shell_quote};
use super::guardrails::RunAsked;
use super::store::BotTerminalRef;
use super::worktrees::{
    ActiveWorktreeEntry, BotWorktreeRegistry, remove_isolated_worktree, run_terminal_key,
};
use crate::SavedCoreSelectionPort;

const CORE_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const CORE_RPC_TIMEOUT: Duration = Duration::from_secs(15);

/// Terminal fact or lost notification emitted by `RunSupervisor` to the Task coordinator.
#[derive(Debug)]
pub(crate) enum RunSupervisorEvent {
    Fact {
        core_id: CoreId,
        terminal: Box<Terminal>,
    },
    Lost {
        core_id: CoreId,
        address: String,
    },
}

/// Parameters for spawning a coding-agent run inside `herdr-core`.
#[derive(Debug, Clone)]
pub(crate) struct SpawnRunInput {
    pub bot_id: BotId,
    pub task_id: TaskId,
    pub task_number: u32,
    pub run_id: RunId,
    pub title: String,
    pub agent_driver: String,
    pub command: Option<String>,
    pub cwd: Option<String>,
    pub branch: Option<String>,
}

/// Metadata returned after spawning a coding-agent terminal inside `herdr-core`.
#[derive(Debug, Clone)]
pub(crate) struct SpawnRunResult {
    pub core_id: CoreId,
    pub terminal_address: String,
    pub worktree_path: Option<String>,
    pub repo_root: Option<String>,
    pub branch: Option<String>,
    pub command: String,
}

/// Failure while starting a coding-agent run in `herdr-core`.
#[derive(Debug, Error)]
pub enum SpawnRunError {
    #[error("No reachable herdr-core available for Bot task execution.")]
    NoCore,
    #[error(transparent)]
    Connect(CoreError),
    #[error("Failed to start coding terminal in herdr-core: {0}")]
    Start(#[source] CoreError),
    #[error("Timed out starting coding terminal in herdr-core.")]
    StartTimeout,
}

enum SupervisorCommand {
    EnsureConnectedLocalCore {
        reply: oneshot::Sender<Result<CoreSession, SpawnRunError>>,
    },
    FindCoreSession {
        core_id: CoreId,
        reply: oneshot::Sender<Option<CoreSession>>,
    },
}

/// Long-lived single-owner `herdr-core` Run supervisor shared by `TaskCoordinator`.
pub(crate) struct RunSupervisor {
    state_dir: PathBuf,
    worktrees: Arc<BotWorktreeRegistry>,
    shutdown_token: CancellationToken,
    commands: mpsc::Sender<SupervisorCommand>,
    events: mpsc::Sender<RunSupervisorEvent>,
}

impl RunSupervisor {
    pub(crate) fn new_with_lifecycle(
        state_dir: PathBuf,
        shutdown_token: CancellationToken,
        tracker: &TaskTracker,
        events: mpsc::Sender<RunSupervisorEvent>,
        saved_core: Arc<dyn SavedCoreSelectionPort>,
    ) -> Arc<Self> {
        let worktrees = Arc::new(BotWorktreeRegistry::new(state_dir.clone()));
        // Backpressure callers during slow core discovery. Shutdown bypasses the queue.
        let (commands, command_rx) = mpsc::channel(64);
        let actor = RunSupervisorActor {
            saved_core,
            sessions: HashMap::new(),
            monitored: HashSet::new(),
            monitors: JoinSet::new(),
            shutdown_token: shutdown_token.clone(),
            tracker: tracker.clone(),
            events: events.clone(),
            commands: command_rx,
        };
        tracker.spawn(async move {
            let _ = actor.run().await;
        });
        Arc::new(Self {
            state_dir,
            worktrees,
            shutdown_token,
            commands,
            events,
        })
    }

    pub(crate) fn retrack_worktree(
        &self,
        core_id: &CoreId,
        address: &str,
        entry: ActiveWorktreeEntry,
    ) {
        self.worktrees
            .track(run_terminal_key(core_id, address), entry);
    }

    /// Shuts down all background core event monitors and closes cached `CoreSession`s.
    pub(crate) fn shutdown(&self) {
        self.shutdown_token.cancel();
    }

    /// Connects to a reachable local `herdr-core` and ensures its event monitor is active.
    pub(crate) async fn ensure_connected_local_core(
        self: &Arc<Self>,
    ) -> Result<CoreSession, SpawnRunError> {
        let (reply_tx, reply_rx) = oneshot::channel();
        let _ = self
            .commands
            .send(SupervisorCommand::EnsureConnectedLocalCore { reply: reply_tx })
            .await;
        match reply_rx.await {
            Ok(result) => result,
            Err(_) => Err(SpawnRunError::NoCore),
        }
    }

    /// Finds an open session for `core_id`, reconnecting on demand if needed.
    pub(crate) async fn find_core_session(
        self: &Arc<Self>,
        core_id: &CoreId,
    ) -> Option<CoreSession> {
        let (reply_tx, reply_rx) = oneshot::channel();
        let _ = self
            .commands
            .send(SupervisorCommand::FindCoreSession {
                core_id: core_id.to_owned(),
                reply: reply_tx,
            })
            .await;
        reply_rx.await.ok().flatten()
    }

    /// Spawns a coding-agent run inside local `herdr-core` with isolated worktree preparation.
    pub(crate) async fn spawn_run(
        self: &Arc<Self>,
        input: SpawnRunInput,
    ) -> Result<SpawnRunResult, SpawnRunError> {
        let session = self.ensure_connected_local_core().await?;
        let shell = default_login_shell();
        let hook = if input
            .command
            .as_deref()
            .map(str::trim)
            .is_none_or(str::is_empty)
        {
            prepare_run_chat_hook(&input.agent_driver, &self.state_dir)
        } else {
            None
        };
        let command = input
            .command
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map_or_else(
                || {
                    let extra = hook.as_ref().map(|h| h.args.as_slice()).unwrap_or_default();
                    default_command_for_driver(&input.agent_driver, &input.title, extra)
                },
                ToOwned::to_owned,
            );

        let requested_cwd = input
            .cwd
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map_or_else(default_home_dir, PathBuf::from);

        let prepared = if input
            .cwd
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty())
        {
            self.worktrees
                .prepare(
                    &input.bot_id,
                    &input.run_id,
                    &requested_cwd,
                    input.branch.as_deref(),
                )
                .await
        } else {
            super::worktrees::PreparedWorktree {
                run_cwd: requested_cwd,
                entry: None,
            }
        };

        let cwd_str = prepared.run_cwd.to_string_lossy().into_owned();
        let terminal_name: String = format!("#{} {}", input.task_number, input.title)
            .chars()
            .take(100)
            .collect();

        let mut labels = BTreeMap::new();
        labels.insert(SIGO_BOT_LABEL.to_owned(), input.bot_id.to_string());
        labels.insert("sigo.bot_task".to_owned(), input.task_id.to_string());
        labels.insert("sigo.bot_run".to_owned(), input.run_id.to_string());
        labels.insert("sigo.bot_hidden".to_owned(), "1".to_owned());
        labels.insert(HERDR_SEEN_LABEL.to_owned(), "0".to_owned());
        labels.insert("sigo.name".to_owned(), terminal_name);
        if let Some(ref h) = hook {
            labels.insert(h.label_key.to_owned(), h.label_value.clone());
        }

        let params = TerminalRunParams {
            argv: Some(vec![
                shell,
                "-l".to_owned(),
                "-c".to_owned(),
                command.clone(),
            ]),
            cwd: Some(cwd_str.clone()),
            name: None,
            labels: Some(labels),
            keep: Some(true),
            on: None,
            ..Default::default()
        };

        let run_res =
            match tokio::time::timeout(CORE_RPC_TIMEOUT, session.terminal_run(params)).await {
                Ok(Ok(res)) => res,
                Ok(Err(err)) => {
                    if let Some(ref entry) = prepared.entry {
                        remove_isolated_worktree(entry).await;
                    }
                    return Err(SpawnRunError::Start(err));
                }
                Err(_) => {
                    if let Some(ref entry) = prepared.entry {
                        remove_isolated_worktree(entry).await;
                    }
                    return Err(SpawnRunError::StartTimeout);
                }
            };

        let core_id = session.core_id().to_owned();
        let (worktree_path, repo_root) = match prepared.entry {
            Some(entry) => {
                let wt = entry.worktree_path.to_string_lossy().into_owned();
                let rr = entry.repo_root.to_string_lossy().into_owned();
                self.worktrees
                    .track(run_terminal_key(&core_id, &run_res.address), entry);
                (Some(wt), Some(rr))
            }
            None => (Some(cwd_str), None),
        };

        Ok(SpawnRunResult {
            core_id,
            terminal_address: run_res.address,
            worktree_path,
            repo_root,
            branch: input.branch,
            command,
        })
    }

    /// Sends a single text line (with Enter) to a supervised terminal via `terminal.send`.
    pub(crate) async fn send_run_input(
        self: &Arc<Self>,
        terminal: &BotTerminalRef,
        text: &str,
    ) -> bool {
        let Some(session) = self.find_core_session(&terminal.core_id).await else {
            return false;
        };
        let params = TerminalSendParams {
            caller: None,
            force: Some(true),
            condition: None,
            terminal: terminal.address.clone(),
            text: text.to_owned(),
            timeout: None,
            wait: Some(false),
        };
        matches!(
            tokio::time::timeout(CORE_RPC_TIMEOUT, session.terminal_send(params)).await,
            Ok(Ok(_))
        )
    }

    /// Presses answer keys one at a time (250 ms apart), then optionally types `text` + Enter.
    pub(crate) async fn send_run_keys(
        self: &Arc<Self>,
        terminal: &BotTerminalRef,
        keys: &[String],
        text: Option<&str>,
    ) -> bool {
        let Some(session) = self.find_core_session(&terminal.core_id).await else {
            return false;
        };
        press_run_keys(&session, &terminal.address, keys, text).await
    }

    /// Reads the agent's own structured prompt from its conversation/hook for a blocked Run.
    pub(crate) async fn read_run_asked(
        self: &Arc<Self>,
        core_id: &CoreId,
        address: &str,
        blocked_message: Option<&str>,
        blocked_at_ms: Option<i64>,
    ) -> Option<(String, RunAsked)> {
        let session = self.find_core_session(core_id).await?;
        read_run_asked(
            &session,
            &self.state_dir,
            address,
            blocked_message,
            blocked_at_ms,
        )
        .await
    }

    /// Kills a supervised terminal and cleans up any tracked isolated Git worktree.
    pub(crate) async fn stop_run(self: &Arc<Self>, terminal: &BotTerminalRef) {
        if let Some(session) = self.find_core_session(&terminal.core_id).await {
            let _ =
                tokio::time::timeout(CORE_RPC_TIMEOUT, session.terminal_kill(&terminal.address))
                    .await;
        }
        self.worktrees
            .release(&run_terminal_key(&terminal.core_id, &terminal.address))
            .await;
    }

    /// Reads the last `lines` lines from a supervised terminal (fallback when OSC 7501 msg is empty).
    pub(crate) async fn read_run_tail(
        self: &Arc<Self>,
        core_id: &CoreId,
        address: &str,
        lines: u32,
    ) -> Vec<String> {
        let Some(session) = self.find_core_session(core_id).await else {
            return Vec::new();
        };
        let params = TerminalReadParams {
            caller: None,
            lines: Some(u64::from(lines)),
            terminal: address.to_owned(),
        };
        match tokio::time::timeout(CORE_RPC_TIMEOUT, session.terminal_read(params)).await {
            Ok(Ok(res)) => res.text.lines().map(ToOwned::to_owned).collect(),
            _ => Vec::new(),
        }
    }

    /// Performs an immediate `terminal.get` probe and feeds the authoritative fact through the
    /// serialized event channel.
    pub(crate) async fn reconcile_terminal(self: &Arc<Self>, core_id: &CoreId, address: &str) {
        let Some(session) = self.find_core_session(core_id).await else {
            return;
        };
        fetch_and_emit(
            core_id.to_owned(),
            address.to_owned(),
            session,
            &self.events,
        )
        .await;
    }

    /// Reconciles a list of persisted active runs on Runtime startup by connecting to their cores,
    /// ensuring event subscriptions, and inspecting each terminal's live state.
    pub(crate) async fn reconcile_recovered_runs(self: &Arc<Self>, runs: &[(CoreId, String)]) {
        for (core_id, address) in runs {
            if let Some(session) = self.find_core_session(core_id).await {
                match tokio::time::timeout(CORE_RPC_TIMEOUT, session.terminal_get(address)).await {
                    Ok(Ok(terminal)) => {
                        let _ = self
                            .events
                            .send(RunSupervisorEvent::Fact {
                                core_id: core_id.clone(),
                                terminal: Box::new(terminal),
                            })
                            .await;
                    }
                    Ok(Err(CoreError::Rpc(rpc)))
                        if rpc.kind == herdr_client::types::CoreErrorKind::NotFound =>
                    {
                        let _ = self
                            .events
                            .send(RunSupervisorEvent::Lost {
                                core_id: core_id.clone(),
                                address: address.clone(),
                            })
                            .await;
                    }
                    _ => {}
                }
            }
        }
    }

    pub(crate) async fn cleanup_bot_worktrees(&self, bot_id: &BotId) {
        self.worktrees.cleanup_bot(bot_id).await;
    }
}

async fn fetch_and_emit(
    core_id: CoreId,
    address: String,
    session: CoreSession,
    events: &mpsc::Sender<RunSupervisorEvent>,
) {
    let Ok(Ok(terminal)) =
        tokio::time::timeout(CORE_RPC_TIMEOUT, session.terminal_get(&address)).await
    else {
        return;
    };
    let _ = events
        .send(RunSupervisorEvent::Fact {
            core_id,
            terminal: Box::new(terminal),
        })
        .await;
}

fn spawn_fact_fetch(
    tracker: &TaskTracker,
    core_id: CoreId,
    address: String,
    session: CoreSession,
    events: mpsc::Sender<RunSupervisorEvent>,
) {
    tracker.spawn(async move {
        fetch_and_emit(core_id, address, session, &events).await;
    });
}

struct RunSupervisorActor {
    saved_core: Arc<dyn SavedCoreSelectionPort>,
    sessions: HashMap<CoreId, CoreSession>,
    monitored: HashSet<CoreId>,
    monitors: JoinSet<CoreId>,
    shutdown_token: CancellationToken,
    tracker: TaskTracker,
    events: mpsc::Sender<RunSupervisorEvent>,
    commands: mpsc::Receiver<SupervisorCommand>,
}

impl RunSupervisorActor {
    async fn run(mut self) -> Result<(), SpawnRunError> {
        loop {
            tokio::select! {
                biased;
                () = self.shutdown_token.cancelled() => {
                    self.close_all();
                    return Ok(());
                }
                Some(done) = self.monitors.join_next(), if !self.monitors.is_empty() => {
                    if let Ok(core_id) = done {
                        self.monitored.remove(&core_id);
                    }
                }
                command = self.commands.recv() => {
                    let Some(command) = command else {
                        self.close_all();
                        return Ok(());
                    };
                    match command {
                        SupervisorCommand::EnsureConnectedLocalCore { reply } => {
                            let result = self.ensure_connected_local_core().await;
                            let _ = reply.send(result);
                        }
                        SupervisorCommand::FindCoreSession { core_id, reply } => {
                            let session = self.find_core_session(&core_id).await;
                            let _ = reply.send(session);
                        }
                    }
                }
            }
        }
    }

    fn close_all(&mut self) {
        self.shutdown_token.cancel();
        for (_, session) in self.sessions.drain() {
            session.close("runtime shutting down");
        }
        self.monitors.abort_all();
    }

    fn ensure_monitor(&mut self, session: CoreSession) {
        let core_id = session.core_id().to_owned();
        if !self.monitored.insert(core_id.clone()) {
            return;
        }
        let shutdown_token = self.shutdown_token.clone();
        let events = self.events.clone();
        let tracker = self.tracker.clone();
        self.monitors.spawn(async move {
            run_core_event_loop(core_id.clone(), session, shutdown_token, events, tracker).await;
            core_id
        });
    }

    async fn ensure_connected_local_core(&mut self) -> Result<CoreSession, SpawnRunError> {
        self.sessions.retain(|_, session| session.is_open());
        if let Some(session) = self.sessions.values().next().cloned() {
            self.ensure_monitor(session.clone());
            return Ok(session);
        }
        let sockets = discover_core_sockets(self.saved_core.as_ref()).await;
        if sockets.is_empty() {
            return Err(SpawnRunError::NoCore);
        }
        let mut last_err = None;
        for socket in sockets {
            let opts = CoreSessionOptions {
                framed: true,
                connect_timeout: CORE_CONNECT_TIMEOUT,
                handshake_timeout: CORE_CONNECT_TIMEOUT,
                default_rpc_timeout: CORE_RPC_TIMEOUT,
                idle_heartbeat: Some(Duration::from_secs(15)),
                ..Default::default()
            };
            match Box::pin(CoreSession::connect(&socket, opts)).await {
                Ok(session) => {
                    let core_id = session.core_id().to_owned();
                    self.sessions.insert(core_id, session.clone());
                    self.ensure_monitor(session.clone());
                    return Ok(session);
                }
                Err(err) => last_err = Some(err),
            }
        }
        Err(last_err.map_or(SpawnRunError::NoCore, SpawnRunError::Connect))
    }

    async fn find_core_session(&mut self, core_id: &CoreId) -> Option<CoreSession> {
        self.sessions.retain(|_, session| session.is_open());
        if let Some(session) = self.sessions.get(core_id).cloned() {
            self.ensure_monitor(session.clone());
            return Some(session);
        }
        for socket in discover_core_sockets(self.saved_core.as_ref()).await {
            let opts = CoreSessionOptions {
                framed: true,
                connect_timeout: CORE_CONNECT_TIMEOUT,
                handshake_timeout: CORE_CONNECT_TIMEOUT,
                default_rpc_timeout: CORE_RPC_TIMEOUT,
                idle_heartbeat: Some(Duration::from_secs(15)),
                ..Default::default()
            };
            if let Ok(session) = Box::pin(CoreSession::connect(&socket, opts)).await {
                let id = session.core_id().to_owned();
                self.sessions.insert(id.clone(), session.clone());
                self.ensure_monitor(session.clone());
                if &id == core_id {
                    return Some(session);
                }
            }
        }
        None
    }
}

async fn run_core_event_loop(
    core_id: CoreId,
    session: CoreSession,
    shutdown_token: CancellationToken,
    events: mpsc::Sender<RunSupervisorEvent>,
    tracker: TaskTracker,
) {
    let sub_res = tokio::select! {
        biased;
        () = shutdown_token.cancelled() => return,
        res = session.subscribe_events(EventsSubscribeParams::default(), Some(CORE_RPC_TIMEOUT)) => res,
    };
    let Ok(mut sub) = sub_res else {
        return;
    };

    let initial_terminals = sub.initial().terminals.clone();
    for term in initial_terminals {
        if term.labels.contains_key(SIGO_BOT_LABEL) {
            spawn_fact_fetch(
                &tracker,
                core_id.clone(),
                term.address.clone(),
                session.clone(),
                events.clone(),
            );
        }
    }

    loop {
        tokio::select! {
            biased;
            () = shutdown_token.cancelled() => break,
            next = sub.next_event() => {
                let Some(event) = next else {
                    break;
                };
                match event {
                    Ok(CoreEventNotification::Event { event_type, terminal, .. }) => {
                        let relevant = matches!(
                            event_type,
                            CoreEventType::Status
                                | CoreEventType::Finished { .. }
                                | CoreEventType::Lost
                                | CoreEventType::Removed
                            | CoreEventType::Exited
                        );
                        if !relevant || terminal.is_empty() {
                            continue;
                        }
                        if matches!(event_type, CoreEventType::Lost | CoreEventType::Removed) {
                            let _ = events.send(RunSupervisorEvent::Lost {
                                core_id: core_id.clone(),
                                address: terminal,
                            }).await;
                            continue;
                        }
                        spawn_fact_fetch(
                            &tracker,
                            core_id.clone(),
                            terminal.clone(),
                            session.clone(),
                            events.clone(),
                        );
                    }
                    Ok(CoreEventNotification::Missed { terminals, .. }) => {
                        for term in terminals {
                            if term.labels.contains_key(SIGO_BOT_LABEL) {
                                spawn_fact_fetch(
                                    &tracker,
                                    core_id.clone(),
                                    term.address.clone(),
                                    session.clone(),
                                    events.clone(),
                                );
                            }
                        }
                    }
                    Ok(CoreEventNotification::Heartbeat | CoreEventNotification::Unknown { .. }) => {}
                    Err(_) => break,
                }
            }
        }
    }
}

/// Extracts normalized status info from a `herdr-core` `Terminal` fact.
pub(crate) fn extract_terminal_status(
    terminal: &Terminal,
) -> (Option<&AgentStatusState>, Option<&str>, u64) {
    let state = terminal.status.as_ref().map(|s| &s.state);
    let msg = terminal.status.as_ref().and_then(|s| s.msg.as_deref());
    let status_ms = terminal.status_ms.unwrap_or(0);
    (state, msg, status_ms)
}

pub(crate) fn is_terminal_finished(terminal: &Terminal) -> bool {
    terminal.state == TerminalState::Finished
}

fn default_login_shell() -> String {
    std::env::var("SHELL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "/bin/sh".to_owned())
}

fn default_home_dir() -> PathBuf {
    std::env::var("HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map_or_else(|| PathBuf::from("/"), PathBuf::from)
}

fn default_command_for_driver(driver: &str, title: &str, args: &[String]) -> String {
    let mut parts: Vec<String> = args.iter().map(|a| shell_quote(a)).collect();
    parts.push(shell_quote(title));
    let escaped = parts.join(" ");
    match driver {
        "codex" => format!("codex {escaped}"),
        "opencode" => format!("opencode --prompt {}", shell_quote(title)),
        _ => format!("claude {escaped}"),
    }
}

/// Discovers local `herdr-core` Unix sockets matching `sigo-daemon` precedence:
/// 1. Explicit `HC_SOCKET` (+ optional `SIGO_CORE_SOCKETS` JSON array)
/// 2. The Host's current saved selection
/// 3. Standard local socket directories (`XDG_RUNTIME_DIR/herdr-core`, `XDG_STATE_HOME/herdr-core`, `~/.herdr`)
async fn discover_core_sockets(saved_core: &dyn SavedCoreSelectionPort) -> Vec<PathBuf> {
    let primary = std::env::var("HC_SOCKET").ok();
    let extra = std::env::var("SIGO_CORE_SOCKETS").ok();
    discover_with_selection(saved_core, primary.as_deref(), extra.as_deref()).await
}

async fn discover_with_selection(
    saved_core: &dyn SavedCoreSelectionPort,
    primary: Option<&str>,
    extra: Option<&str>,
) -> Vec<PathBuf> {
    if let Some(primary) = primary
        && !primary.trim().is_empty()
    {
        let mut out = vec![PathBuf::from(primary.trim())];
        if let Some(extra_raw) = extra
            && let Ok(extra) = serde_json::from_str::<Vec<String>>(extra_raw)
        {
            for s in extra {
                let p = PathBuf::from(s.trim());
                if !s.trim().is_empty() && !out.contains(&p) {
                    out.push(p);
                }
            }
        }
        return out;
    }

    if let Ok(Some(saved)) = saved_core.saved_core_socket().await
        && saved.is_absolute()
    {
        return vec![saved];
    }

    scan_local_core_sockets()
}

fn scan_local_core_sockets() -> Vec<PathBuf> {
    let mut raw_paths = Vec::new();
    if let Ok(xdg) = std::env::var("XDG_RUNTIME_DIR")
        && !xdg.is_empty()
        && Path::new(&xdg).is_absolute()
    {
        collect_sock_files(&PathBuf::from(&xdg).join("herdr-core"), &mut raw_paths);
        collect_sock_files(&PathBuf::from(&xdg).join("herdr"), &mut raw_paths);
    }

    let state_base = std::env::var("XDG_STATE_HOME")
        .ok()
        .filter(|v| !v.is_empty() && Path::new(v).is_absolute())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var("HOME")
                .ok()
                .filter(|v| !v.is_empty())
                .map(|home| PathBuf::from(home).join(".local").join("state"))
        });

    if let Some(base) = state_base {
        let hc_state = base.join("herdr-core");
        if let Ok(entries) = fs::read_dir(&hc_state) {
            for entry in entries.flatten() {
                if entry.file_type().is_ok_and(|ft| ft.is_dir())
                    && let Some(name) = entry.file_name().to_str()
                {
                    let candidate = entry.path().join(format!("{name}.sock"));
                    if is_candidate_socket(&candidate) {
                        raw_paths.push(candidate);
                    }
                }
            }
        }
        collect_sock_files(&base.join("herdr"), &mut raw_paths);
    }

    if let Ok(home) = std::env::var("HOME")
        && !home.is_empty()
    {
        collect_sock_files(&PathBuf::from(&home).join(".herdr"), &mut raw_paths);
        #[cfg(target_os = "macos")]
        collect_sock_files(
            &PathBuf::from(&home).join("Library/Application Support/herdr"),
            &mut raw_paths,
        );
    }

    let session_filter = std::env::var("HC_SESSION")
        .ok()
        .filter(|v| !v.is_empty())
        .map(|s| format!("{s}.sock"));

    let mut by_canonical: BTreeMap<PathBuf, PathBuf> = BTreeMap::new();
    for path in raw_paths {
        if let Some(ref wanted) = session_filter
            && path.file_name().and_then(|n| n.to_str()) != Some(wanted.as_str())
        {
            continue;
        }
        let identity = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
        match by_canonical.get(&identity) {
            Some(existing) if existing.as_os_str().len() <= path.as_os_str().len() => {}
            _ => {
                by_canonical.insert(identity, path);
            }
        }
    }

    let mut sockets: Vec<PathBuf> = by_canonical.into_values().collect();
    sockets.sort();
    sockets
}

fn collect_sock_files(dir: &Path, out: &mut Vec<PathBuf>) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if is_candidate_socket(&path) {
                out.push(path);
            }
        }
    }
}

fn is_candidate_socket(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("sock"))
        || name.contains(".holder.")
    {
        return false;
    }
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        meta.file_type().is_socket()
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Host(std::sync::Mutex<Vec<sigo_service_client::ServiceResult<Option<PathBuf>>>>);

    impl SavedCoreSelectionPort for Host {
        fn saved_core_socket(
            &self,
        ) -> sigo_types::BoxFuture<'_, sigo_service_client::ServiceResult<Option<PathBuf>>>
        {
            Box::pin(async { self.0.lock().unwrap().remove(0) })
        }
    }

    #[tokio::test]
    async fn explicit_sockets_win_and_saved_selection_is_refreshed_on_every_discovery() {
        let host = Host(std::sync::Mutex::new(vec![
            Ok(Some("/first.sock".into())),
            Ok(Some("/second.sock".into())),
            Ok(Some("relative.sock".into())),
            Ok(None),
            Err(sigo_service_client::ServiceError::Protocol(
                "Host unavailable".into(),
            )),
        ]));
        let explicit = discover_with_selection(
            &host,
            Some(" /primary.sock "),
            Some(r#"["/extra.sock", " /primary.sock ", "", "/extra.sock"]"#),
        )
        .await;
        assert_eq!(
            explicit,
            [PathBuf::from("/primary.sock"), PathBuf::from("/extra.sock")]
        );
        for expected in ["/first.sock", "/second.sock"] {
            assert_eq!(
                discover_with_selection(&host, None, None).await,
                [PathBuf::from(expected)]
            );
        }
        for _ in 0..3 {
            assert_eq!(
                discover_with_selection(&host, None, None).await,
                scan_local_core_sockets()
            );
        }
    }

    #[tokio::test]
    async fn shutdown_reaches_a_monitor_that_starts_afterwards() {
        let (events, _rx) = mpsc::channel(1);
        let supervisor = RunSupervisor::new_with_lifecycle(
            PathBuf::from("unused-state-dir"),
            CancellationToken::new(),
            &TaskTracker::new(),
            events,
            Arc::new(crate::config::NoSavedCore),
        );
        supervisor.shutdown();
        assert!(supervisor.shutdown_token.is_cancelled());
        assert!(supervisor.shutdown_token.child_token().is_cancelled());
    }
}
