//! `herdr-core` Run supervisor for Bot Tasks (ADR-0030, ADR-0032, ADR-0072).
//!
//! - Discovers local `herdr-core` Unix sockets (`HC_SOCKET`, `environment.sqlite`, or standard scan).
//! - Spawns Bot-owned coding terminals tagged with `sigo.bot`, `sigo.bot_task`, `sigo.bot_run`,
//!   `sigo.bot_hidden=1`, `herdr.seen=0`, and `sigo.name=#N <title>`.
//! - Subscribes to `herdr-core` `events.subscribe` and serializes OSC 7501 `blocked`/`error`/exit
//!   handling per `(core_id, address)` so concurrent deltas never race `last_prompt_key`.
//! - Holds `RuntimeActivityTracker::acquire_lease()` while any run is active (`running` | `blocked`)
//!   and releases it (plus stops duration timers) once active runs reach zero.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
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
use sigo_store::open_query_only_existing;
use sigo_types::sync::MutexExt;
use thiserror::Error;
use tokio::sync::{Mutex as AsyncMutex, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use super::asked::{prepare_run_chat_hook, press_run_keys, read_run_asked, shell_quote};
use super::guardrails::RunAsked;
use super::store::BotTerminalRef;
use super::worktrees::{
    ActiveWorktreeEntry, BotWorktreeRegistry, remove_isolated_worktree, run_terminal_key,
};

const CORE_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const CORE_RPC_TIMEOUT: Duration = Duration::from_secs(15);
const ENVIRONMENT_DB_FILE: &str = "environment.sqlite";

/// Parameters for spawning a coding-agent run inside `herdr-core`.
#[derive(Debug, Clone)]
pub struct SpawnRunInput {
    pub bot_id: String,
    pub task_id: String,
    pub task_number: u32,
    pub run_id: String,
    pub title: String,
    pub agent_driver: String,
    pub command: Option<String>,
    pub cwd: Option<String>,
    pub branch: Option<String>,
}

/// Metadata returned after spawning a coding-agent terminal inside `herdr-core`.
#[derive(Debug, Clone)]
pub struct SpawnRunResult {
    pub core_id: String,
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

/// Callback interface delivered by `RunSupervisor` when a supervised terminal changes state.
pub type TerminalFactCallback = Arc<
    dyn Fn(String, Terminal) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>
        + Send
        + Sync,
>;

/// Callback invoked when a supervised terminal disappears from `herdr-core` (e.g. removed/lost
/// across a Runtime restart).
pub type TerminalLostCallback = Arc<
    dyn Fn(String, String) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>
        + Send
        + Sync,
>;

/// Long-lived `herdr-core` Run supervisor shared by `TaskCoordinator`.
pub struct RunSupervisor {
    state_dir: PathBuf,
    worktrees: Arc<BotWorktreeRegistry>,
    /// Active sessions keyed by `core_id`.
    sessions_by_id: AsyncMutex<HashMap<String, CoreSession>>,
    /// Active event-monitor abort senders keyed by `core_id`.
    monitors: Mutex<HashMap<String, watch::Sender<bool>>>,
    /// Per-`(core_id, address)` async serialization locks.
    terminal_locks: Mutex<HashMap<String, Arc<AsyncMutex<()>>>>,
    shutdown_token: CancellationToken,
    tracker: TaskTracker,
    on_terminal_fact: Mutex<Option<TerminalFactCallback>>,
    on_terminal_lost: Mutex<Option<TerminalLostCallback>>,
}

impl RunSupervisor {
    pub fn new(state_dir: PathBuf) -> Arc<Self> {
        Self::new_with_lifecycle(state_dir, CancellationToken::new(), TaskTracker::new())
    }

    pub fn new_with_lifecycle(
        state_dir: PathBuf,
        shutdown_token: CancellationToken,
        tracker: TaskTracker,
    ) -> Arc<Self> {
        let worktrees = Arc::new(BotWorktreeRegistry::new(state_dir.clone()));
        Arc::new(Self {
            state_dir,
            worktrees,
            sessions_by_id: AsyncMutex::new(HashMap::new()),
            monitors: Mutex::new(HashMap::new()),
            terminal_locks: Mutex::new(HashMap::new()),
            shutdown_token,
            tracker,
            on_terminal_fact: Mutex::new(None),
            on_terminal_lost: Mutex::new(None),
        })
    }

    pub fn set_callbacks(&self, on_fact: TerminalFactCallback, on_lost: TerminalLostCallback) {
        *self.on_terminal_fact.lock_unpoisoned() = Some(on_fact);
        *self.on_terminal_lost.lock_unpoisoned() = Some(on_lost);
    }

    pub fn worktrees(&self) -> &BotWorktreeRegistry {
        &self.worktrees
    }

    pub fn retrack_worktree(&self, core_id: &str, address: &str, entry: ActiveWorktreeEntry) {
        self.worktrees
            .track(run_terminal_key(core_id, address), entry);
    }

    /// Shuts down all background core event monitors and closes cached `CoreSession`s.
    pub fn shutdown(&self) {
        self.shutdown_token.cancel();
        let senders: Vec<watch::Sender<bool>> = {
            let mut guard = self.monitors.lock_unpoisoned();
            guard.drain().map(|(_, tx)| tx).collect()
        };
        for tx in senders {
            tx.send_replace(true);
        }
        if let Ok(mut guard) = self.sessions_by_id.try_lock() {
            for (_, session) in guard.drain() {
                session.close("runtime shutting down");
            }
        }
    }

    /// Connects to a reachable local `herdr-core` and ensures its event monitor is active.
    pub async fn ensure_connected_local_core(
        self: &Arc<Self>,
    ) -> Result<CoreSession, SpawnRunError> {
        // Reuse an already-open session if available.
        {
            let mut guard = self.sessions_by_id.lock().await;
            guard.retain(|_, s| s.is_open());
            if let Some(session) = guard.values().next().cloned() {
                drop(guard);
                self.ensure_monitor_for_session(session.clone());
                return Ok(session);
            }
        }

        let sockets = discover_core_sockets(&self.state_dir);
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
                    {
                        let mut guard = self.sessions_by_id.lock().await;
                        guard.insert(core_id, session.clone());
                    }
                    self.ensure_monitor_for_session(session.clone());
                    return Ok(session);
                }
                Err(err) => {
                    last_err = Some(err);
                }
            }
        }

        Err(last_err.map_or(SpawnRunError::NoCore, SpawnRunError::Connect))
    }

    /// Finds an open session for `core_id`, reconnecting on demand if needed.
    pub async fn find_core_session(self: &Arc<Self>, core_id: &str) -> Option<CoreSession> {
        {
            let mut guard = self.sessions_by_id.lock().await;
            guard.retain(|_, s| s.is_open());
            if let Some(session) = guard.get(core_id).cloned() {
                drop(guard);
                self.ensure_monitor_for_session(session.clone());
                return Some(session);
            }
        }
        // Scan all candidate sockets looking for matching `core_id`.
        for socket in discover_core_sockets(&self.state_dir) {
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
                {
                    let mut guard = self.sessions_by_id.lock().await;
                    guard.insert(id.clone(), session.clone());
                }
                self.ensure_monitor_for_session(session.clone());
                if id == core_id {
                    return Some(session);
                }
            }
        }
        None
    }

    /// Spawns a coding-agent run inside local `herdr-core` with isolated worktree preparation.
    pub async fn spawn_run(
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
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| {
                let extra = hook.as_ref().map(|h| h.args.as_slice()).unwrap_or(&[]);
                default_command_for_driver(&input.agent_driver, &input.title, extra)
            });

        let requested_cwd = input
            .cwd
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(default_home_dir);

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
        labels.insert(SIGO_BOT_LABEL.to_owned(), input.bot_id.clone());
        labels.insert("sigo.bot_task".to_owned(), input.task_id.clone());
        labels.insert("sigo.bot_run".to_owned(), input.run_id.clone());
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
    pub async fn send_run_input(self: &Arc<Self>, terminal: &BotTerminalRef, text: &str) -> bool {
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
    pub async fn send_run_keys(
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
    pub async fn read_run_asked(
        self: &Arc<Self>,
        core_id: &str,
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
    pub async fn stop_run(self: &Arc<Self>, terminal: &BotTerminalRef) {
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
    pub async fn read_run_tail(
        self: &Arc<Self>,
        core_id: &str,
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
    /// per-terminal serialized handler (eliminates fast-exit races right after `spawn_run`).
    pub async fn reconcile_terminal(self: &Arc<Self>, core_id: &str, address: &str) {
        let Some(session) = self.find_core_session(core_id).await else {
            return;
        };
        self.dispatch_terminal_get(core_id, address, &session).await;
    }

    /// Reconciles a list of persisted active runs on Runtime startup by connecting to their cores,
    /// ensuring event subscriptions, and inspecting each terminal's live state.
    pub async fn reconcile_recovered_runs(self: &Arc<Self>, runs: &[(String, String)]) {
        for (core_id, address) in runs {
            match self.find_core_session(core_id).await {
                Some(session) => {
                    match tokio::time::timeout(CORE_RPC_TIMEOUT, session.terminal_get(address))
                        .await
                    {
                        Ok(Ok(terminal)) => {
                            self.handle_terminal_serialized(core_id, terminal).await;
                        }
                        Ok(Err(CoreError::Rpc(rpc)))
                            if rpc.kind == herdr_client::types::CoreErrorKind::NotFound =>
                        {
                            self.notify_terminal_lost(core_id, address).await;
                        }
                        _ => {}
                    }
                }
                None => {
                    // Core unreachable right now; leave run persisted until core returns or user cancels.
                }
            }
        }
    }

    pub async fn cleanup_bot_worktrees(&self, bot_id: &str) {
        self.worktrees.cleanup_bot(bot_id).await;
    }

    fn ensure_monitor_for_session(self: &Arc<Self>, session: CoreSession) {
        let core_id = session.core_id().to_owned();
        {
            let mut guard = self.monitors.lock_unpoisoned();
            if guard.contains_key(&core_id) {
                return;
            }
            let (stop_tx, stop_rx) = watch::channel(false);
            guard.insert(core_id.clone(), stop_tx);
            let sup = Arc::clone(self);
            let shutdown_token = self.shutdown_token.clone();
            self.tracker.spawn(async move {
                Arc::clone(&sup)
                    .run_core_event_loop(core_id.clone(), session, stop_rx, shutdown_token)
                    .await;
                sup.monitors.lock_unpoisoned().remove(&core_id);
            });
        }
    }

    async fn run_core_event_loop(
        self: Arc<Self>,
        core_id: String,
        session: CoreSession,
        mut stop_rx: watch::Receiver<bool>,
        shutdown_token: CancellationToken,
    ) {
        let sub_res = tokio::select! {
            biased;
            () = shutdown_token.cancelled() => return,
            res = session.subscribe_events(EventsSubscribeParams::default(), Some(CORE_RPC_TIMEOUT)) => res,
        };
        let Ok(mut sub) = sub_res else {
            return;
        };

        // Reconcile initial snapshot terminals immediately (picks up state changes across restarts).
        let initial_terminals = sub.initial().terminals.clone();
        for term in initial_terminals {
            if term.labels.contains_key(SIGO_BOT_LABEL) {
                let sup = Arc::clone(&self);
                let cid = core_id.clone();
                let sess = session.clone();
                let addr = term.address.clone();
                self.tracker.spawn(async move {
                    sup.dispatch_terminal_get(&cid, &addr, &sess).await;
                });
            }
        }

        loop {
            tokio::select! {
                biased;
                () = shutdown_token.cancelled() => break,
                _ = stop_rx.wait_for(|&stop| stop) => break,
                next = sub.next_event() => {
                    let Some(event) = next else {
                        break;
                    };
                    match event {
                        Ok(CoreEventNotification::Event { event_type, terminal, .. }) => {
                            let relevant = matches!(
                                event_type,
                                CoreEventType::Status
                                    | CoreEventType::Finished
                                    | CoreEventType::Lost
                                    | CoreEventType::Removed
                            ) || event_type.as_str() == "exited";
                            if !relevant || terminal.is_empty() {
                                continue;
                            }
                            if matches!(event_type, CoreEventType::Lost | CoreEventType::Removed) {
                                let sup = Arc::clone(&self);
                                let cid = core_id.clone();
                                self.tracker.spawn(async move {
                                    sup.notify_terminal_lost(&cid, &terminal).await;
                                });
                                continue;
                            }
                            let sup = Arc::clone(&self);
                            let cid = core_id.clone();
                            let sess = session.clone();
                            self.tracker.spawn(async move {
                                sup.dispatch_terminal_get(&cid, &terminal, &sess).await;
                            });
                        }
                        Ok(CoreEventNotification::Missed { terminals, .. }) => {
                            for term in terminals {
                                if term.labels.contains_key(SIGO_BOT_LABEL) {
                                    let sup = Arc::clone(&self);
                                    let cid = core_id.clone();
                                    let sess = session.clone();
                                    let addr = term.address.clone();
                                    self.tracker.spawn(async move {
                                        sup.dispatch_terminal_get(&cid, &addr, &sess).await;
                                    });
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

    async fn dispatch_terminal_get(&self, core_id: &str, address: &str, session: &CoreSession) {
        let Ok(Ok(terminal)) =
            tokio::time::timeout(CORE_RPC_TIMEOUT, session.terminal_get(address)).await
        else {
            return;
        };
        self.handle_terminal_serialized(core_id, terminal).await;
    }

    async fn handle_terminal_serialized(&self, core_id: &str, terminal: Terminal) {
        let key = run_terminal_key(core_id, &terminal.address);
        let lock = {
            let mut guard = self.terminal_locks.lock_unpoisoned();
            Arc::clone(
                guard
                    .entry(key)
                    .or_insert_with(|| Arc::new(AsyncMutex::new(()))),
            )
        };
        let _permit = lock.lock().await;
        let cb = self.on_terminal_fact.lock_unpoisoned().clone();
        if let Some(callback) = cb {
            callback(core_id.to_owned(), terminal).await;
        }
    }

    async fn notify_terminal_lost(&self, core_id: &str, address: &str) {
        let key = run_terminal_key(core_id, address);
        let lock = {
            let mut guard = self.terminal_locks.lock_unpoisoned();
            Arc::clone(
                guard
                    .entry(key)
                    .or_insert_with(|| Arc::new(AsyncMutex::new(()))),
            )
        };
        let _permit = lock.lock().await;
        let cb = self.on_terminal_lost.lock_unpoisoned().clone();
        if let Some(callback) = cb {
            callback(core_id.to_owned(), address.to_owned()).await;
        }
    }
}

/// Extracts normalized status info from a `herdr-core` `Terminal` fact.
pub fn extract_terminal_status(
    terminal: &Terminal,
) -> (Option<&AgentStatusState>, Option<&str>, u64) {
    let state = terminal.status.as_ref().map(|s| &s.state);
    let msg = terminal.status.as_ref().and_then(|s| s.msg.as_deref());
    let status_ms = terminal.status_ms.unwrap_or(0);
    (state, msg, status_ms)
}

pub fn is_terminal_finished(terminal: &Terminal) -> bool {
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
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/"))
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
/// 2. Saved selection in `<state_dir>/environment.sqlite` (`core_selection` table)
/// 3. Standard local socket directories (`XDG_RUNTIME_DIR/herdr-core`, `XDG_STATE_HOME/herdr-core`, `~/.herdr`)
pub fn discover_core_sockets(state_dir: &Path) -> Vec<PathBuf> {
    if let Ok(primary) = std::env::var("HC_SOCKET")
        && !primary.trim().is_empty()
    {
        let mut out = vec![PathBuf::from(primary.trim())];
        if let Ok(extra_raw) = std::env::var("SIGO_CORE_SOCKETS")
            && let Ok(extra) = serde_json::from_str::<Vec<String>>(&extra_raw)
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

    if let Some(saved) = read_saved_core_selection(state_dir) {
        return vec![saved];
    }

    scan_local_core_sockets()
}

fn read_saved_core_selection(state_dir: &Path) -> Option<PathBuf> {
    let db_path = state_dir.join(ENVIRONMENT_DB_FILE);
    if !db_path.exists() {
        return None;
    }
    let conn = open_query_only_existing(&db_path, -1024, Duration::from_secs(2)).ok()?;
    let has_table: bool = conn
        .query_row(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'core_selection'",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if !has_table {
        return None;
    }
    let socket: String = conn
        .query_row(
            "SELECT socket FROM core_selection WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .ok()?;
    let p = PathBuf::from(socket.trim());
    p.is_absolute().then_some(p)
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
    if !name.ends_with(".sock") || name.contains(".holder.") {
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

    #[test]
    fn shutdown_reaches_a_monitor_that_starts_afterwards() {
        let supervisor = RunSupervisor::new(PathBuf::from("unused-state-dir"));
        supervisor.shutdown();
        assert!(supervisor.shutdown_token.is_cancelled());
        assert!(supervisor.shutdown_token.child_token().is_cancelled());
    }
}
