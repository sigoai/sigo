//! Safe native Chat bridge (`SigoChat`) bridging `sigo-conversation-client` to NSH TSX
//! without `!Send` callbacks or `sigo-protocol` leakage (ADR-0086, ADR-0087).
//!
//! Streaming transcript updates flow per-session over `tokio::sync::watch` awaited via
//! `SigoChat::next_snapshot(session_id, after_version)`, so streaming replies NEVER re-render
//! terminal panes or mutate global shell/layout signals.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, RwLock};
use std::time::{Duration, Instant};

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_conversation_client::{
    AgentLimits, AnswerFailureKind, AnswerPermissionOutcome, ConfigFailureKind,
    ConversationSession, ConversationSessionOptions, ConversationSnapshot, ConversationTarget,
    ConversationTransportPort, EnvironmentConversationTransport, ImageFailureKind,
    LoadOlderOutcome, SendFailureKind, SendMessageOutcome, SetConfigOutcome, StopFailureKind,
    StopTurnOutcome, UploadImageOutcome,
};
use sigo_environment_client::{
    OperationApprovalDecisionKind, OperationApprovalInfo, OperationApprovalStateKind,
};
use tokio::sync::watch;

use crate::runtime::ShellRuntime;
use crate::state::ShellError;
use crate::workbench::WorkbenchManager;

/// Monotonic process clock origin for sub-millisecond toggle latency measurements.
static MONOTONIC_ORIGIN: LazyLock<Instant> = LazyLock::new(Instant::now);

const VIEW_PREFS_FILE: &str = "chat-view-prefs.json";

/// Acyclic snapshot of per-pane Terminal <-> Chat view modes (`"terminal" | "chat"`).
///
/// Only updates when a user explicitly toggles a pane between Terminal and Chat — never during
/// Chat message streaming.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ChatViewModesSnapshot {
    /// JSON map `{ "<paneId>": "terminal" | "chat", ... }` for active panes.
    pub pane_modes_json: String,
    /// JSON map `{ "<terminalId>": "terminal" | "chat", ... }` of persisted per-device preferences.
    pub terminal_prefs_json: String,
    /// Monotonic revision incremented only on explicit view-mode toggles.
    pub revision: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct PersistedViewPrefs {
    /// Per-device terminal view mode preferences (never synced across devices; ADR-0086).
    terminals: BTreeMap<String, String>,
}

struct ChatSessionRecord {
    session_id: String,
    pane_id: String,
    terminal_id: String,
    session: ConversationSession,
}

struct ChatControllerInner {
    workbench: WorkbenchManager,
    prefs_path: PathBuf,
    sessions: RwLock<BTreeMap<String, Arc<ChatSessionRecord>>>,
    pane_to_session: RwLock<BTreeMap<String, String>>,
    pane_modes: RwLock<BTreeMap<String, String>>,
    terminal_prefs: RwLock<BTreeMap<String, String>>,
    view_modes_tx: watch::Sender<ChatViewModesSnapshot>,
    next_session_id: AtomicU64,
    view_mode_revision: AtomicU64,
}

/// JSON-serializable result returned from `SigoChat.decideOperationApproval`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationApprovalDecisionResult {
    pub id: String,
    pub action: String,
    pub agent: String,
    pub target: String,
    pub state: String,
    pub decided_by: Option<String>,
}

impl From<OperationApprovalInfo> for OperationApprovalDecisionResult {
    fn from(info: OperationApprovalInfo) -> Self {
        let state = match info.state {
            OperationApprovalStateKind::Pending => "pending",
            OperationApprovalStateKind::Executing => "executing",
            OperationApprovalStateKind::Approved => "approved",
            OperationApprovalStateKind::Declined => "declined",
            OperationApprovalStateKind::Expired => "expired",
            OperationApprovalStateKind::Unavailable => "unavailable",
            OperationApprovalStateKind::OutcomeUnknown => "outcome_unknown",
            OperationApprovalStateKind::Unspecified => "unspecified",
        };
        Self {
            id: info.id,
            action: info.action,
            agent: info.agent,
            target: info.target,
            state: String::from(state),
            decided_by: info.decided_by,
        }
    }
}

/// Process-wide native Chat controller owned by `CompositionRoot`.
#[derive(Clone)]
pub struct ChatController {
    inner: Arc<ChatControllerInner>,
}

impl ChatController {
    /// Creates a new Chat controller bound to `workbench`, loading any locally persisted
    /// per-device Terminal/Chat preferences (`0600`, never synced; ADR-0086).
    #[must_use]
    pub fn new(workbench: WorkbenchManager) -> Self {
        let prefs_path = workbench.state_dir().join(VIEW_PREFS_FILE);
        let terminal_prefs = load_view_prefs(&prefs_path);
        let initial = build_view_modes_snapshot(&BTreeMap::new(), &terminal_prefs, 0);
        let (view_modes_tx, _) = watch::channel(initial);
        Self {
            inner: Arc::new(ChatControllerInner {
                workbench,
                prefs_path,
                sessions: RwLock::new(BTreeMap::new()),
                pane_to_session: RwLock::new(BTreeMap::new()),
                pane_modes: RwLock::new(BTreeMap::new()),
                terminal_prefs: RwLock::new(terminal_prefs),
                view_modes_tx,
                next_session_id: AtomicU64::new(1),
                view_mode_revision: AtomicU64::new(0),
            }),
        }
    }

    /// Monotonic milliseconds elapsed since module initialization (high-res toggle timer).
    #[must_use]
    pub fn now_ms() -> f64 {
        MONOTONIC_ORIGIN.elapsed().as_secs_f64() * 1000.0
    }

    /// Returns the latest per-pane Terminal <-> Chat view-mode snapshot.
    #[must_use]
    pub fn view_modes_snapshot(&self) -> ChatViewModesSnapshot {
        self.inner.view_modes_tx.borrow().clone()
    }

    /// Subscribes to explicit Terminal <-> Chat view-mode toggles.
    #[must_use]
    pub fn subscribe_view_modes(&self) -> watch::Receiver<ChatViewModesSnapshot> {
        self.inner.view_modes_tx.subscribe()
    }

    /// Returns the effective view mode (`"terminal"` by default on Desktop; ADR-0086) for a
    /// terminal, plus whether an explicit per-device preference was stored.
    #[must_use]
    pub fn view_mode_for_terminal(&self, terminal_id: &str) -> (String, bool) {
        let prefs = self
            .inner
            .terminal_prefs
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(saved) = prefs.get(terminal_id) {
            (saved.clone(), true)
        } else {
            (String::from("terminal"), false)
        }
    }

    /// Returns the active view mode for a pane (checking explicit pane override, then per-device
    /// terminal preference, defaulting to `"terminal"` on Desktop per ADR-0086).
    #[must_use]
    pub fn view_mode_for_pane(&self, pane_id: &str, terminal_id: Option<&str>) -> String {
        if let Some(mode) = self
            .inner
            .pane_modes
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(pane_id)
            .cloned()
        {
            return mode;
        }
        if let Some(tid) = terminal_id
            && !tid.is_empty()
        {
            return self.view_mode_for_terminal(tid).0;
        }
        String::from("terminal")
    }

    /// Toggles same-pane Terminal <-> Chat visibility WITHOUT unmounting the terminal pane.
    ///
    /// Persists the per-device preference keyed by `terminal_id` (when non-empty) and returns
    /// `(updated_snapshot, elapsed_ms)`.
    pub fn set_pane_view_mode(
        &self,
        pane_id: &str,
        terminal_id: Option<&str>,
        raw_mode: &str,
    ) -> Result<(ChatViewModesSnapshot, f64), ShellError> {
        let started = Instant::now();
        let mode = match raw_mode.trim().to_ascii_lowercase().as_str() {
            "chat" => String::from("chat"),
            "terminal" => String::from("terminal"),
            other => {
                return Err(ShellError::InvalidIntent(format!(
                    "unsupported pane view mode '{other}' (expected 'terminal' or 'chat')"
                )));
            }
        };

        let resolved_terminal_id = terminal_id
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned)
            .or_else(|| {
                self.inner
                    .workbench
                    .terminal_pane(pane_id)
                    .map(|p| p.address().terminal_id.clone())
            });

        {
            let mut pane_modes = self
                .inner
                .pane_modes
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            pane_modes.insert(pane_id.to_owned(), mode.clone());
        }

        if let Some(tid) = resolved_terminal_id {
            let mut prefs = self
                .inner
                .terminal_prefs
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            prefs.insert(tid, mode.clone());
            save_view_prefs(&self.inner.prefs_path, &prefs);
        }

        // Keep the terminal pane mounted; only flip Metal surface visibility so GPU rendering
        // pauses while Chat is shown and resumes in < 10 ms on switch back (ADR-0087 §4).
        self.inner
            .workbench
            .set_pane_visibility_if_present(pane_id, mode == "terminal");

        let rev = self
            .inner
            .view_mode_revision
            .fetch_add(1, Ordering::AcqRel)
            .saturating_add(1);
        let snapshot = {
            let pane_modes = self
                .inner
                .pane_modes
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let prefs = self
                .inner
                .terminal_prefs
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            build_view_modes_snapshot(&pane_modes, &prefs, rev)
        };
        let _ = self.inner.view_modes_tx.send_replace(snapshot.clone());
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
        Ok((snapshot, elapsed_ms))
    }

    /// Opens (or reuses) a live `ConversationSession` for `pane_id` over the active
    /// `EnvironmentClient` (zero duplicate sockets, survives Host daemon restarts).
    pub fn open_session(
        &self,
        runtime: &ShellRuntime,
        pane_id: &str,
        explicit_terminal_id: Option<&str>,
        explicit_core_id: Option<&str>,
        explicit_env_id: Option<&str>,
    ) -> Result<String, ShellError> {
        self.open_session_on_handle(
            &runtime.handle(),
            pane_id,
            explicit_terminal_id,
            explicit_core_id,
            explicit_env_id,
        )
    }

    /// Opens (or reuses) a live `ConversationSession` on an explicit Tokio runtime handle.
    pub fn open_session_on_handle(
        &self,
        handle: &tokio::runtime::Handle,
        pane_id: &str,
        explicit_terminal_id: Option<&str>,
        explicit_core_id: Option<&str>,
        explicit_env_id: Option<&str>,
    ) -> Result<String, ShellError> {
        let (target, label) = self.resolve_target(
            pane_id,
            explicit_terminal_id,
            explicit_core_id,
            explicit_env_id,
        )?;

        // Reuse existing session if already open for the same pane and terminal.
        if let Some(existing_id) = self
            .inner
            .pane_to_session
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(pane_id)
            .cloned()
            && let Some(rec) = self
                .inner
                .sessions
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .get(&existing_id)
                .cloned()
            && rec.terminal_id == target.terminal_id
        {
            return Ok(existing_id);
        }

        // Close any previous session bound to this pane for a different terminal.
        self.close_pane_session(pane_id);

        let connected = self.inner.workbench.connected_core().ok_or_else(|| {
            ShellError::Workbench(String::from("local environment not connected"))
        })?;

        let transport: Arc<dyn ConversationTransportPort> =
            Arc::new(EnvironmentConversationTransport::new(connected.env));
        let agent_name = infer_agent_name(&label);
        let options = ConversationSessionOptions {
            coalesce_interval: Duration::from_millis(33),
            reopen_delay: Duration::from_millis(400),
            terminal_label: label,
            agent_name,
        };

        let session = {
            let _guard = handle.enter();
            ConversationSession::open(target.clone(), transport, options)
        };

        let seq = self.inner.next_session_id.fetch_add(1, Ordering::Relaxed);
        let session_id = format!("chat-{seq}");
        let record = Arc::new(ChatSessionRecord {
            session_id: session_id.clone(),
            pane_id: pane_id.to_owned(),
            terminal_id: target.terminal_id,
            session,
        });
        self.inner
            .sessions
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(session_id.clone(), record);
        if !pane_id.is_empty() {
            self.inner
                .pane_to_session
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .insert(pane_id.to_owned(), session_id.clone());
        }
        Ok(session_id)
    }

    /// Returns the latest `ConversationSnapshot` for `session_id` (or by `pane_id`).
    pub fn snapshot(&self, session_or_pane: &str) -> Result<ConversationSnapshot, ShellError> {
        let rec = self.resolve_session(session_or_pane)?;
        Ok(rec.session.snapshot())
    }

    /// Waits asynchronously until `session_id`'s snapshot version exceeds `after_version` without
    /// polling or `!Send` callbacks.
    pub async fn next_snapshot(
        &self,
        session_id: &str,
        after_version: u64,
    ) -> Result<Option<ConversationSnapshot>, ShellError> {
        let Ok(rec) = self.resolve_session(session_id) else {
            return Ok(None);
        };
        let mut rx = rec.session.subscribe();
        loop {
            {
                let current = rx.borrow();
                if current.version > after_version {
                    return Ok(Some(current.clone()));
                }
            }
            if rx.changed().await.is_err() {
                return Ok(None);
            }
        }
    }

    /// Sends a user message to the agent terminal.
    pub async fn send_message(
        &self,
        session_or_pane: &str,
        text: String,
        replace_draft: bool,
    ) -> SendMessageOutcome {
        let Ok(rec) = self.resolve_session(session_or_pane) else {
            return SendMessageOutcome::Failed(SendFailureKind::NotOpen.into());
        };
        rec.session.send_message(text, replace_draft).await
    }

    /// Answers an active permission or question prompt (hybrid Inbox/Conversation routing).
    pub async fn answer_permission(
        &self,
        session_or_pane: &str,
        entry_id: String,
        keys: Vec<String>,
        label: Option<String>,
    ) -> AnswerPermissionOutcome {
        let Ok(rec) = self.resolve_session(session_or_pane) else {
            return AnswerPermissionOutcome::Failed(AnswerFailureKind::NotOpen.into());
        };
        rec.session.answer_permission(entry_id, keys, label).await
    }

    /// Decides a pending operation approval via `InboxService/DecideOperationApproval` (SIGO-1102).
    pub async fn decide_operation_approval(
        &self,
        request_id: String,
        raw_decision: &str,
    ) -> Result<OperationApprovalDecisionResult, ShellError> {
        let decision = parse_operation_approval_decision(raw_decision)?;
        let trimmed = request_id.trim();
        if trimmed.is_empty() {
            return Err(ShellError::InvalidIntent(String::from(
                "missing operation approval request_id",
            )));
        }
        let connected = self.inner.workbench.connected_core().ok_or_else(|| {
            ShellError::Workbench(String::from("local environment not connected"))
        })?;
        connected
            .env
            .decide_operation_approval(trimmed, decision)
            .await
            .map(OperationApprovalDecisionResult::from)
            .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Requests stopping the agent's active turn.
    pub async fn stop_turn(&self, session_or_pane: &str) -> StopTurnOutcome {
        let Ok(rec) = self.resolve_session(session_or_pane) else {
            return StopTurnOutcome::Failed(StopFailureKind::NotOpen.into());
        };
        rec.session.stop_turn().await
    }

    /// Loads an older page of transcript entries.
    pub async fn load_older(&self, session_or_pane: &str) -> Result<LoadOlderOutcome, ShellError> {
        let rec = self.resolve_session(session_or_pane)?;
        rec.session
            .load_older()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Updates an agent setting (Model, Effort, Permissions).
    pub async fn set_config(
        &self,
        session_or_pane: &str,
        config_id: String,
        value: String,
    ) -> SetConfigOutcome {
        let Ok(rec) = self.resolve_session(session_or_pane) else {
            return SetConfigOutcome::Failed(ConfigFailureKind::NotOpen.into());
        };
        rec.session.set_config(config_id, value).await
    }

    /// Uploads an image for a message to the terminal's computer.
    pub async fn upload_image(
        &self,
        session_or_pane: &str,
        upload_id: String,
        media_type: String,
        bytes: Vec<u8>,
    ) -> UploadImageOutcome {
        let Ok(rec) = self.resolve_session(session_or_pane) else {
            return UploadImageOutcome::Failed(ImageFailureKind::NotOpen.into());
        };
        rec.session.upload_image(upload_id, media_type, bytes).await
    }

    /// Cancels an upload that has not finished; a closed session has none.
    pub fn cancel_image(&self, session_or_pane: &str, upload_id: String) {
        if let Ok(rec) = self.resolve_session(session_or_pane) {
            rec.session.cancel_image(upload_id);
        }
    }

    /// Reads what the terminal's agent last reported about its limits (ADR-0053).
    pub async fn read_agent_limits(
        &self,
        session_or_pane: &str,
    ) -> Result<Option<AgentLimits>, ShellError> {
        let rec = self.resolve_session(session_or_pane)?;
        rec.session
            .read_agent_limits()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Reads the next message that the terminal's agent suggests now (decision 0127).
    pub async fn read_suggestion(
        &self,
        session_or_pane: &str,
    ) -> Result<Option<String>, ShellError> {
        let rec = self.resolve_session(session_or_pane)?;
        Ok(rec.session.read_suggestion().await)
    }

    /// Clears a `HasDraft` conflict banner without sending.
    pub fn clear_draft_conflict(&self, session_or_pane: &str) -> Result<(), ShellError> {
        let rec = self.resolve_session(session_or_pane)?;
        rec.session.clear_draft_conflict();
        Ok(())
    }

    /// Forces an immediate channel reopen ("Try again").
    pub fn retry(&self, session_or_pane: &str) -> Result<(), ShellError> {
        let rec = self.resolve_session(session_or_pane)?;
        rec.session.retry();
        Ok(())
    }

    /// Closes a session by session ID or pane ID.
    pub fn close_session(&self, session_or_pane: &str) {
        let target_id = if self
            .inner
            .sessions
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .contains_key(session_or_pane)
        {
            Some(session_or_pane.to_owned())
        } else {
            self.inner
                .pane_to_session
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .get(session_or_pane)
                .cloned()
        };
        let Some(sid) = target_id else {
            return;
        };
        let removed = self
            .inner
            .sessions
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&sid);
        if let Some(rec) = removed {
            let mut pane_map = self
                .inner
                .pane_to_session
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if pane_map
                .get(&rec.pane_id)
                .is_some_and(|v| v == &rec.session_id)
            {
                pane_map.remove(&rec.pane_id);
            }
            rec.session.close_nowait();
        }
    }

    fn close_pane_session(&self, pane_id: &str) {
        if let Some(sid) = self
            .inner
            .pane_to_session
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(pane_id)
            && let Some(rec) = self
                .inner
                .sessions
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(&sid)
        {
            rec.session.close_nowait();
        }
    }

    /// Gracefully closes all active chat sessions during application shutdown.
    pub fn shutdown(&self) {
        let drained: Vec<Arc<ChatSessionRecord>> = self
            .inner
            .sessions
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .values()
            .cloned()
            .collect();
        self.inner
            .sessions
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
        self.inner
            .pane_to_session
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
        for rec in drained {
            rec.session.close_nowait();
        }
    }

    fn resolve_session(&self, session_or_pane: &str) -> Result<Arc<ChatSessionRecord>, ShellError> {
        {
            let sessions = self
                .inner
                .sessions
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(rec) = sessions.get(session_or_pane) {
                return Ok(Arc::clone(rec));
            }
        }
        let sid = self
            .inner
            .pane_to_session
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(session_or_pane)
            .cloned();
        if let Some(sid) = sid {
            let sessions = self
                .inner
                .sessions
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(rec) = sessions.get(&sid) {
                return Ok(Arc::clone(rec));
            }
        }
        Err(ShellError::PaneNotFound(session_or_pane.to_owned()))
    }

    fn resolve_target(
        &self,
        pane_id: &str,
        explicit_terminal_id: Option<&str>,
        explicit_core_id: Option<&str>,
        explicit_env_id: Option<&str>,
    ) -> Result<(ConversationTarget, String), ShellError> {
        let connected = self.inner.workbench.connected_core().ok_or_else(|| {
            ShellError::Workbench(String::from("local environment not connected"))
        })?;

        let mounted_pane = (!pane_id.is_empty())
            .then(|| self.inner.workbench.terminal_pane(pane_id))
            .flatten();

        let env_id = explicit_env_id
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned)
            .or_else(|| {
                mounted_pane
                    .as_ref()
                    .map(|p| p.address().environment_id.clone())
                    .filter(|s| !s.is_empty())
            })
            .or_else(|| {
                let snap = connected.env.snapshot();
                (!snap.environment_id.is_empty()).then_some(snap.environment_id)
            })
            .unwrap_or_default();

        let core_id = explicit_core_id
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned)
            .or_else(|| {
                mounted_pane
                    .as_ref()
                    .map(|p| p.address().core_id.clone())
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_else(|| connected.core_id.clone());

        let terminal_id = explicit_terminal_id
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned)
            .or_else(|| {
                mounted_pane
                    .as_ref()
                    .map(|p| p.address().terminal_id.clone())
                    .filter(|s| !s.is_empty())
            })
            .or_else(|| {
                let terminals = self.inner.workbench.catalog_terminals();
                terminals
                    .iter()
                    .find(|(_, name, _, _)| {
                        let lower = name.to_ascii_lowercase();
                        lower.contains("claude") || lower.contains("codex") || lower.contains("agy")
                    })
                    .or_else(|| terminals.first())
                    .map(|(id, _, _, _)| id.clone())
            })
            .ok_or_else(|| {
                ShellError::PaneNotFound(format!("no terminal resolved for pane '{pane_id}'"))
            })?;

        let catalog_name = self
            .inner
            .workbench
            .catalog_terminals()
            .into_iter()
            .find(|(id, _, _, _)| id == &terminal_id)
            .map(|(_, name, _, _)| name)
            .filter(|name| !name.trim().is_empty());

        let label = match catalog_name {
            Some(name) => format!("{name} ({terminal_id})"),
            None => terminal_id.clone(),
        };

        Ok((
            ConversationTarget {
                environment_id: env_id,
                core_id,
                terminal_id,
            },
            label,
        ))
    }
}

fn parse_operation_approval_decision(
    raw: &str,
) -> Result<OperationApprovalDecisionKind, ShellError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "approve" | "approved" => Ok(OperationApprovalDecisionKind::Approve),
        "decline" | "declined" | "deny" => Ok(OperationApprovalDecisionKind::Decline),
        other => Err(ShellError::InvalidIntent(format!(
            "unsupported operation approval decision '{other}' (expected 'approve' or 'decline')"
        ))),
    }
}

fn infer_agent_name(label: &str) -> String {
    let lower = label.to_ascii_lowercase();
    if lower.contains("codex") {
        String::from("Codex")
    } else if lower.contains("agy") || lower.contains("antigravity") {
        String::from("Antigravity")
    } else {
        String::from("Claude Code")
    }
}

fn build_view_modes_snapshot(
    pane_modes: &BTreeMap<String, String>,
    terminal_prefs: &BTreeMap<String, String>,
    revision: u64,
) -> ChatViewModesSnapshot {
    ChatViewModesSnapshot {
        pane_modes_json: serde_json::to_string(pane_modes).unwrap_or_else(|_| String::from("{}")),
        terminal_prefs_json: serde_json::to_string(terminal_prefs)
            .unwrap_or_else(|_| String::from("{}")),
        revision,
    }
}

fn load_view_prefs(path: &Path) -> BTreeMap<String, String> {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return BTreeMap::new();
    };
    serde_json::from_str::<PersistedViewPrefs>(&raw)
        .map(|p| p.terminals)
        .unwrap_or_default()
}

fn save_view_prefs(path: &Path, terminals: &BTreeMap<String, String>) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let payload = PersistedViewPrefs {
        terminals: terminals.clone(),
    };
    let Ok(serialized) = serde_json::to_string_pretty(&payload) else {
        return;
    };
    if std::fs::write(path, serialized).is_ok() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
    }
}

#[cfg(feature = "automation")]
pub async fn handle_automation_method(
    method: &str,
    params: &serde_json::Value,
    chat: &ChatController,
    workbench: &WorkbenchManager,
) -> Result<serde_json::Value, (i32, String)> {
    use serde_json::json;

    let opt_str = |key: &str| -> Option<String> {
        params
            .get(key)
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned)
    };
    let target_key = || -> Result<String, (i32, String)> {
        opt_str("sessionId")
            .or_else(|| opt_str("paneId"))
            .filter(|s| !s.is_empty())
            .ok_or_else(|| (-32602, String::from("missing sessionId or paneId")))
    };

    match method {
        "chat.open" => {
            let pane_id = opt_str("paneId").unwrap_or_else(|| String::from("pane-0"));
            let term_id = opt_str("terminalId");
            let core_id = opt_str("coreId");
            let env_id = opt_str("environmentId");
            let handle = tokio::runtime::Handle::current();
            let sid = chat
                .open_session_on_handle(
                    &handle,
                    &pane_id,
                    term_id.as_deref(),
                    core_id.as_deref(),
                    env_id.as_deref(),
                )
                .map_err(|err| (-32000, err.to_string()))?;
            let snap = chat
                .snapshot(&sid)
                .map_err(|err| (-32000, err.to_string()))?;
            Ok(json!({ "sessionId": sid, "snapshot": snap }))
        }
        "chat.snapshot" => {
            let key = target_key()?;
            let snap = chat
                .snapshot(&key)
                .map_err(|err| (-32000, err.to_string()))?;
            Ok(json!(snap))
        }
        "chat.sendMessage" => {
            let key = target_key()?;
            let text = opt_str("text").ok_or_else(|| (-32602, String::from("missing text")))?;
            let replace_draft = params
                .get("replaceDraft")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            let outcome = chat.send_message(&key, text, replace_draft).await;
            Ok(json!({ "outcome": outcome }))
        }
        "chat.answerPermission" => {
            let key = target_key()?;
            let entry_id = opt_str("entryId").unwrap_or_default();
            let keys: Vec<String> = params
                .get("keys")
                .and_then(serde_json::Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(serde_json::Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            let label = opt_str("label");
            let outcome = chat.answer_permission(&key, entry_id, keys, label).await;
            Ok(json!(outcome))
        }
        "chat.decideOperationApproval" => {
            let request_id =
                opt_str("requestId").ok_or_else(|| (-32602, String::from("missing requestId")))?;
            let decision =
                opt_str("decision").ok_or_else(|| (-32602, String::from("missing decision")))?;
            let approval = chat
                .decide_operation_approval(request_id, &decision)
                .await
                .map_err(|err| (-32000, err.to_string()))?;
            Ok(json!(approval))
        }
        "chat.stopTurn" => {
            let key = target_key()?;
            let outcome = chat.stop_turn(&key).await;
            Ok(json!(outcome))
        }
        "chat.loadOlder" => {
            let key = target_key()?;
            let outcome = chat
                .load_older(&key)
                .await
                .map_err(|err| (-32000, err.to_string()))?;
            Ok(json!(outcome))
        }
        "chat.setConfig" => {
            let key = target_key()?;
            let config_id =
                opt_str("configId").ok_or_else(|| (-32602, String::from("missing configId")))?;
            let value = opt_str("value").ok_or_else(|| (-32602, String::from("missing value")))?;
            let outcome = chat.set_config(&key, config_id, value).await;
            Ok(json!(outcome))
        }
        "chat.clearDraftConflict" => {
            let key = target_key()?;
            chat.clear_draft_conflict(&key)
                .map_err(|err| (-32000, err.to_string()))?;
            Ok(json!({ "ok": true }))
        }
        "chat.retry" => {
            let key = target_key()?;
            chat.retry(&key).map_err(|err| (-32000, err.to_string()))?;
            Ok(json!({ "ok": true }))
        }
        "chat.close" => {
            let key = target_key()?;
            chat.close_session(&key);
            Ok(json!({ "ok": true }))
        }
        "chat.getViewMode" => {
            let pane_id = opt_str("paneId").unwrap_or_default();
            let terminal_id = opt_str("terminalId").or_else(|| {
                (!pane_id.is_empty())
                    .then(|| workbench.terminal_pane(&pane_id))
                    .flatten()
                    .map(|p| p.address().terminal_id.clone())
            });
            let (persisted_mode, persisted) = terminal_id.as_deref().map_or_else(
                || (String::from("terminal"), false),
                |tid| chat.view_mode_for_terminal(tid),
            );
            let mode = if pane_id.is_empty() {
                persisted_mode
            } else {
                chat.view_mode_for_pane(&pane_id, terminal_id.as_deref())
            };
            Ok(json!({
                "mode": mode,
                "persisted": persisted,
                "terminalId": terminal_id,
                "viewModes": chat.view_modes_snapshot(),
            }))
        }
        "chat.setViewMode" => {
            let pane_id = opt_str("paneId").unwrap_or_else(|| String::from("pane-0"));
            let terminal_id = opt_str("terminalId");
            let mode = opt_str("mode").ok_or_else(|| (-32602, String::from("missing mode")))?;
            let (snapshot, elapsed_ms) = chat
                .set_pane_view_mode(&pane_id, terminal_id.as_deref(), &mode)
                .map_err(|err| (-32602, err.to_string()))?;
            Ok(json!({
                "ok": true,
                "paneId": pane_id,
                "mode": mode,
                "toggleElapsedMs": elapsed_ms,
                "viewModes": snapshot,
            }))
        }
        "chat.copyText" => {
            let text = opt_str("text").ok_or_else(|| (-32602, String::from("missing text")))?;
            let wrote = workbench.interactions().write_clipboard_text(&text);
            let read_back = match workbench.interactions().read_clipboard() {
                crate::terminal_interactions::ClipboardPayload::Text(value) => value,
                _ => String::new(),
            };
            Ok(json!({
                "ok": wrote,
                "copiedLen": text.len(),
                "readBack": read_back,
                "matched": wrote && read_back == text,
            }))
        }
        _ => Err((-32601, format!("unknown chat automation method: {method}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::ShellStore;

    #[test]
    fn defaults_to_terminal_and_persists_per_device_view_preference() {
        let tmp =
            std::env::temp_dir().join(format!("sigo-chat-prefs-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let prefs_file = tmp.join(VIEW_PREFS_FILE);

        let store = ShellStore::new();
        let wb = WorkbenchManager::new(store);
        let controller = ChatController::new(wb);

        // Desktop defaults to Terminal view per ADR-0086.
        let (mode, persisted) = controller.view_mode_for_terminal("t-nonexistent");
        assert_eq!(mode, "terminal");
        assert!(!persisted);

        // Saving per-device preference writes 0600 file and reloads cleanly.
        let mut prefs = BTreeMap::new();
        prefs.insert(String::from("t-claude"), String::from("chat"));
        save_view_prefs(&prefs_file, &prefs);
        let reloaded = load_view_prefs(&prefs_file);
        assert_eq!(reloaded.get("t-claude").map(String::as_str), Some("chat"));

        // Invalid view mode is rejected with typed error.
        let err = controller.set_pane_view_mode("pane-0", Some("t1"), "invalid");
        assert!(err.is_err());

        // Operation approval decision parsing accepts approve/decline and rejects invalid inputs.
        assert_eq!(
            parse_operation_approval_decision("approve").unwrap(),
            OperationApprovalDecisionKind::Approve
        );
        assert_eq!(
            parse_operation_approval_decision("decline").unwrap(),
            OperationApprovalDecisionKind::Decline
        );
        assert!(parse_operation_approval_decision("maybe").is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
