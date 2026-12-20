//! Single-owner `ConversationSession` actor with structured concurrency (`TaskTracker` +
//! `CancellationToken`, zero bare `tokio::spawn`, ADR-0082 & ADR-0087).
//!
//! Speaks `ConversationsService/Channel` (bidi stream) and `InboxService` (`StreamInbox`,
//! `PreviewInbox`, `ReplyInbox`) through [`ConversationTransportPort`], coalesces rapid streaming
//! updates at <= 30 Hz, routes permission answers with hybrid `InboxService/ReplyInbox` ->
//! `ConversationsService::AnswerQuestion` fallback, and automatically reopens across Host daemon
//! restarts (`DP-079`).

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::{mpsc, oneshot, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::port::{ConversationChannelSender, ConversationTransportPort};
use crate::projection::ConversationProjection;
use crate::types::{
    AnswerPermissionOutcome, ConversationChannelCommand, ConversationChannelEvent,
    ConversationClientError, ConversationEntryDomain, ConversationSnapshot, ConversationStatus,
    ConversationTarget, InboxReplyStatus, InboxStreamEvent, LoadOlderOutcome, PermissionSource,
    SendFailureKind, SendMessageOutcome, SetConfigOutcome, StopTurnOutcome,
};

const SUB_ID: u64 = 1;
const DEFAULT_COALESCE_INTERVAL: Duration = Duration::from_millis(33);
const DEFAULT_REOPEN_DELAY: Duration = Duration::from_millis(400);
const MAX_STARTUP_UNAVAILABLE_RETRIES: u32 = 20;

/// Configuration options for [`ConversationSession`].
#[derive(Debug, Clone)]
pub struct ConversationSessionOptions {
    /// Snapshot publish coalescing interval during rapid streaming (default 33 ms / 30 Hz).
    pub coalesce_interval: Duration,
    /// Delay before reopening after a channel drop or startup `Unavailable` event.
    pub reopen_delay: Duration,
    /// Initial terminal display label shown before the first snapshot settles.
    pub terminal_label: String,
    /// Initial agent name shown in UI copy (updated dynamically from Inbox/transcript).
    pub agent_name: String,
}

impl Default for ConversationSessionOptions {
    fn default() -> Self {
        Self {
            coalesce_interval: DEFAULT_COALESCE_INTERVAL,
            reopen_delay: DEFAULT_REOPEN_DELAY,
            terminal_label: String::from("Connecting..."),
            agent_name: String::from("Claude Code"),
        }
    }
}

enum SessionCommand {
    Send {
        text: String,
        replace_draft: bool,
        reply: oneshot::Sender<Result<SendMessageOutcome, ConversationClientError>>,
    },
    Answer {
        entry_id: String,
        keys: Vec<String>,
        label: Option<String>,
        reply: oneshot::Sender<Result<AnswerPermissionOutcome, ConversationClientError>>,
    },
    Stop {
        reply: oneshot::Sender<Result<StopTurnOutcome, ConversationClientError>>,
    },
    LoadOlder {
        reply: oneshot::Sender<Result<LoadOlderOutcome, ConversationClientError>>,
    },
    SetConfig {
        config_id: String,
        value: String,
        reply: oneshot::Sender<Result<SetConfigOutcome, ConversationClientError>>,
    },
    ListCommands,
    ClearDraftConflict,
    Retry,
    Close,
}

/// Async handle to one active native Chat conversation session.
#[derive(Clone)]
pub struct ConversationSession {
    cmd_tx: mpsc::UnboundedSender<SessionCommand>,
    snap_rx: watch::Receiver<ConversationSnapshot>,
    shutdown: CancellationToken,
    tracker: TaskTracker,
}

impl ConversationSession {
    /// Starts a new [`ConversationSession`] bound to `target` over `transport`.
    #[must_use]
    pub fn open(
        target: ConversationTarget,
        transport: Arc<dyn ConversationTransportPort>,
        options: ConversationSessionOptions,
    ) -> Self {
        let mut proj = ConversationProjection::new(options.terminal_label.clone());
        proj.set_agent_name(options.agent_name.clone());
        let initial = proj.snapshot();
        let (snap_tx, snap_rx) = watch::channel(initial);
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let shutdown = CancellationToken::new();
        let tracker = TaskTracker::new();

        let actor_shutdown = shutdown.clone();
        let actor_tracker = tracker.clone();
        tracker.spawn(async move {
            run_session_actor(
                target,
                transport,
                options,
                proj,
                cmd_rx,
                snap_tx,
                actor_shutdown,
                actor_tracker,
            )
            .await;
        });

        Self {
            cmd_tx,
            snap_rx,
            shutdown,
            tracker,
        }
    }

    /// Returns the latest acyclic [`ConversationSnapshot`].
    #[must_use]
    pub fn snapshot(&self) -> ConversationSnapshot {
        self.snap_rx.borrow().clone()
    }

    /// Subscribes to future [`ConversationSnapshot`] updates.
    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<ConversationSnapshot> {
        self.snap_rx.clone()
    }

    /// Sends a user message to the agent terminal (setting `replace_draft = true` after the user
    /// confirms `Replace and send` on a `HasDraft` conflict per ADR-0086).
    pub async fn send_message(
        &self,
        text: String,
        replace_draft: bool,
    ) -> Result<SendMessageOutcome, ConversationClientError> {
        let (tx, rx) = oneshot::channel();
        self.cmd_tx
            .send(SessionCommand::Send {
                text,
                replace_draft,
                reply: tx,
            })
            .map_err(|_| ConversationClientError::Closed)?;
        rx.await.map_err(|_| ConversationClientError::Closed)?
    }

    /// Answers an active permission or question prompt using hybrid routing:
    /// `InboxService/ReplyInbox` when an active `AgentRequest` exists, falling back to
    /// `ConversationsService::AnswerQuestion` otherwise.
    pub async fn answer_permission(
        &self,
        entry_id: String,
        keys: Vec<String>,
        label: Option<String>,
    ) -> Result<AnswerPermissionOutcome, ConversationClientError> {
        let (tx, rx) = oneshot::channel();
        self.cmd_tx
            .send(SessionCommand::Answer {
                entry_id,
                keys,
                label,
                reply: tx,
            })
            .map_err(|_| ConversationClientError::Closed)?;
        rx.await.map_err(|_| ConversationClientError::Closed)?
    }

    /// Requests stopping the agent's active turn (`StopTurn`).
    pub async fn stop_turn(&self) -> Result<StopTurnOutcome, ConversationClientError> {
        let (tx, rx) = oneshot::channel();
        self.cmd_tx
            .send(SessionCommand::Stop { reply: tx })
            .map_err(|_| ConversationClientError::Closed)?;
        rx.await.map_err(|_| ConversationClientError::Closed)?
    }

    /// Loads an older page of transcript entries (`LoadOlder`).
    pub async fn load_older(&self) -> Result<LoadOlderOutcome, ConversationClientError> {
        let (tx, rx) = oneshot::channel();
        self.cmd_tx
            .send(SessionCommand::LoadOlder { reply: tx })
            .map_err(|_| ConversationClientError::Closed)?;
        rx.await.map_err(|_| ConversationClientError::Closed)?
    }

    /// Changes an agent setting (Model, Effort, Permissions) via `SetConfig` (decision 0114).
    pub async fn set_config(
        &self,
        config_id: String,
        value: String,
    ) -> Result<SetConfigOutcome, ConversationClientError> {
        let (tx, rx) = oneshot::channel();
        self.cmd_tx
            .send(SessionCommand::SetConfig {
                config_id,
                value,
                reply: tx,
            })
            .map_err(|_| ConversationClientError::Closed)?;
        rx.await.map_err(|_| ConversationClientError::Closed)?
    }

    /// Requests the agent's `/` command catalog (`ListCommands`).
    pub fn list_commands(&self) {
        let _ = self.cmd_tx.send(SessionCommand::ListCommands);
    }

    /// Dismisses a `HasDraft` conflict banner without replacing the terminal's draft.
    pub fn clear_draft_conflict(&self) {
        let _ = self.cmd_tx.send(SessionCommand::ClearDraftConflict);
    }

    /// Forces an immediate channel reopen ("Try again").
    pub fn retry(&self) {
        let _ = self.cmd_tx.send(SessionCommand::Retry);
    }

    /// Gracefully closes the conversation channel and waits for all tracked tasks to finish.
    pub async fn close(&self) {
        let _ = self.cmd_tx.send(SessionCommand::Close);
        self.shutdown.cancel();
        self.tracker.close();
        self.tracker.wait().await;
    }

    /// Requests asynchronous shutdown without awaiting completion (for synchronous drop/close hooks).
    pub fn close_nowait(&self) {
        let _ = self.cmd_tx.send(SessionCommand::Close);
        self.shutdown.cancel();
        self.tracker.close();
    }
}

struct ActiveStream {
    sender: Box<dyn ConversationChannelSender>,
    channel_rx: mpsc::UnboundedReceiver<Result<ConversationChannelEvent, ConversationClientError>>,
    inbox_rx: mpsc::UnboundedReceiver<InboxStreamEvent>,
    stream_cancel: CancellationToken,
}

impl ActiveStream {
    fn abort(self) {
        self.stream_cancel.cancel();
        self.sender.close();
    }
}

fn publish(proj: &mut ConversationProjection, snap_tx: &watch::Sender<ConversationSnapshot>) {
    proj.mark_published();
    let _ = snap_tx.send(proj.snapshot());
}

async fn open_active_stream(
    target: &ConversationTarget,
    transport: &Arc<dyn ConversationTransportPort>,
    parent_cancel: &CancellationToken,
    tracker: &TaskTracker,
) -> Result<ActiveStream, ConversationClientError> {
    let (sender, mut receiver) = transport.open_channel().await?;
    sender
        .send(ConversationChannelCommand::Open {
            sub_id: SUB_ID,
            target: target.clone(),
        })
        .await?;

    let stream_cancel = parent_cancel.child_token();
    let (channel_tx, channel_rx) = mpsc::unbounded_channel();
    let chan_cancel = stream_cancel.clone();
    tracker.spawn(async move {
        loop {
            let next = tokio::select! {
                biased;
                () = chan_cancel.cancelled() => {
                    receiver.cancel();
                    break;
                }
                item = receiver.recv() => item,
            };
            match next {
                Ok(Some(ev)) => {
                    if channel_tx.send(Ok(ev)).is_err() {
                        break;
                    }
                }
                Ok(None) => break,
                Err(err) => {
                    let _ = channel_tx.send(Err(err));
                    break;
                }
            }
        }
    });

    let (inbox_tx, inbox_rx) = mpsc::unbounded_channel();
    let inbox_transport = Arc::clone(transport);
    let inbox_target = target.clone();
    let inbox_cancel = stream_cancel.clone();
    tracker.spawn(async move {
        let Ok(mut stream) = inbox_transport.open_inbox_stream(inbox_target).await else {
            return;
        };
        loop {
            let next = tokio::select! {
                biased;
                () = inbox_cancel.cancelled() => {
                    stream.cancel();
                    break;
                }
                item = stream.recv() => item,
            };
            match next {
                Ok(Some(ev)) => {
                    if inbox_tx.send(ev).is_err() {
                        break;
                    }
                }
                Ok(None) | Err(_) => break,
            }
        }
    });

    Ok(ActiveStream {
        sender,
        channel_rx,
        inbox_rx,
        stream_cancel,
    })
}

type PendingSendMap =
    HashMap<u64, oneshot::Sender<Result<SendMessageOutcome, ConversationClientError>>>;
type PendingAnswerEntry = (
    String,
    Option<String>,
    oneshot::Sender<Result<AnswerPermissionOutcome, ConversationClientError>>,
);
type PendingAnswerMap = HashMap<u64, PendingAnswerEntry>;
type PendingStopMap =
    HashMap<u64, oneshot::Sender<Result<StopTurnOutcome, ConversationClientError>>>;
type PendingOlderMap =
    HashMap<u64, oneshot::Sender<Result<LoadOlderOutcome, ConversationClientError>>>;
type PendingConfigEntry = (
    String,
    String,
    oneshot::Sender<Result<SetConfigOutcome, ConversationClientError>>,
);
type PendingConfigMap = HashMap<u64, PendingConfigEntry>;

fn fail_pending_requests(
    pending_sends: &mut PendingSendMap,
    pending_answers: &mut PendingAnswerMap,
    pending_stops: &mut PendingStopMap,
    pending_older: &mut PendingOlderMap,
    pending_configs: &mut PendingConfigMap,
    reason: &str,
) {
    for (_, tx) in pending_sends.drain() {
        let _ = tx.send(Err(ConversationClientError::Transport(reason.to_owned())));
    }
    for (_, (_, _, tx)) in pending_answers.drain() {
        let _ = tx.send(Err(ConversationClientError::Transport(reason.to_owned())));
    }
    for (_, tx) in pending_stops.drain() {
        let _ = tx.send(Err(ConversationClientError::Transport(reason.to_owned())));
    }
    for (_, tx) in pending_older.drain() {
        let _ = tx.send(Err(ConversationClientError::Transport(reason.to_owned())));
    }
    for (_, (_, _, tx)) in pending_configs.drain() {
        let _ = tx.send(Err(ConversationClientError::Transport(reason.to_owned())));
    }
}

#[expect(
    clippy::too_many_arguments,
    clippy::too_many_lines,
    reason = "session actor owns the full message loop; splitting it scatters the state machine"
)]
async fn run_session_actor(
    target: ConversationTarget,
    transport: Arc<dyn ConversationTransportPort>,
    options: ConversationSessionOptions,
    mut proj: ConversationProjection,
    mut cmd_rx: mpsc::UnboundedReceiver<SessionCommand>,
    snap_tx: watch::Sender<ConversationSnapshot>,
    shutdown: CancellationToken,
    tracker: TaskTracker,
) {
    publish(&mut proj, &snap_tx);

    let mut conn_watch = transport.subscribe_connection();
    let mut last_conn_generation = conn_watch.as_ref().map(|rx| rx.borrow().generation);

    let mut active: Option<ActiveStream> = None;
    let mut reopen_at: Option<tokio::time::Instant> = Some(tokio::time::Instant::now());
    let mut startup_unavailable_retries: u32 = 0;
    let mut has_opened_once = false;

    let mut next_seq: u64 = 1;
    let mut pending_sends: PendingSendMap = HashMap::new();
    let mut pending_answers: PendingAnswerMap = HashMap::new();
    let mut pending_stops: PendingStopMap = HashMap::new();
    let mut pending_older: PendingOlderMap = HashMap::new();
    let mut pending_configs: PendingConfigMap = HashMap::new();

    let mut dirty = false;
    let mut coalesce_tick = tokio::time::interval(options.coalesce_interval);
    coalesce_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        // Attempt initial or scheduled reopen when no stream is active.
        if active.is_none()
            && let Some(when) = reopen_at
            && tokio::time::Instant::now() >= when
        {
            reopen_at = None;
            match open_active_stream(&target, &transport, &shutdown, &tracker).await {
                Ok(stream) => {
                    if has_opened_once {
                        proj.record_reopen();
                    }
                    active = Some(stream);
                }
                Err(err) => {
                    proj.set_status(ConversationStatus::Connecting, Some(err.to_string()));
                    publish(&mut proj, &snap_tx);
                    reopen_at = Some(tokio::time::Instant::now() + options.reopen_delay);
                }
            }
        }

        let conn_changed = async {
            if let Some(ref mut rx) = conn_watch {
                rx.changed().await.is_ok()
            } else {
                std::future::pending::<bool>().await
            }
        };

        let (mut chan_rx_opt, mut inbox_rx_opt) = match active.as_mut() {
            Some(stream) => (Some(&mut stream.channel_rx), Some(&mut stream.inbox_rx)),
            None => (None, None),
        };

        let next_channel = async move {
            if let Some(ref mut rx) = chan_rx_opt {
                Some(rx.recv().await)
            } else {
                std::future::pending::<
                    Option<Option<Result<ConversationChannelEvent, ConversationClientError>>>,
                >()
                .await
            }
        };

        let next_inbox = async move {
            if let Some(ref mut rx) = inbox_rx_opt {
                rx.recv().await
            } else {
                std::future::pending::<Option<InboxStreamEvent>>().await
            }
        };

        tokio::select! {
            biased;
            () = shutdown.cancelled() => {
                if let Some(stream) = active.take() {
                    let _ = stream.sender.send(ConversationChannelCommand::Close { sub_id: SUB_ID }).await;
                    stream.abort();
                }
                fail_pending_requests(
                    &mut pending_sends,
                    &mut pending_answers,
                    &mut pending_stops,
                    &mut pending_older,
                    &mut pending_configs,
                    "conversation session closed",
                );
                break;
            }
            cmd = cmd_rx.recv() => {
                let Some(cmd) = cmd else {
                    if let Some(stream) = active.take() {
                        let _ = stream.sender.send(ConversationChannelCommand::Close { sub_id: SUB_ID }).await;
                        stream.abort();
                    }
                    break;
                };
                match cmd {
                    SessionCommand::Send { text, replace_draft, reply } => {
                        let Some(ref stream) = active else {
                            let _ = reply.send(Err(ConversationClientError::Transport(
                                String::from("conversation channel is reconnecting"),
                            )));
                            continue;
                        };
                        let seq = next_seq;
                        next_seq += 1;
                        pending_sends.insert(seq, reply);
                        if let Err(err) = stream.sender.send(ConversationChannelCommand::Send {
                            sub_id: SUB_ID,
                            seq,
                            text,
                            replace_draft,
                        }).await
                            && let Some(tx) = pending_sends.remove(&seq)
                        {
                            let _ = tx.send(Err(err));
                        }
                    }
                    SessionCommand::Answer { entry_id, keys, label, reply } => {
                        // Hybrid permission routing: prefer `InboxService/ReplyInbox` when an
                        // active `AgentRequest` exists for this terminal (Claude Code / Codex
                        // PermissionRequest hooks); fall back to `ConversationsService::AnswerQuestion`.
                        if let Some(token) = proj.active_inbox_request() {
                            match transport.reply_inbox(token, keys.clone()).await {
                                Ok(outcome) => {
                                    let ok = outcome.status == InboxReplyStatus::Sent;
                                    let err = if ok {
                                        None
                                    } else {
                                        Some(format!("Inbox reply status: {}", outcome.status.as_str()))
                                    };
                                    proj.apply_answer_result(&entry_id, ok, label, err.clone());
                                    publish(&mut proj, &snap_tx);
                                    dirty = false;
                                    let _ = reply.send(Ok(AnswerPermissionOutcome {
                                        ok,
                                        via: PermissionSource::Inbox,
                                        status: outcome.status.as_str().to_owned(),
                                        error: err,
                                    }));
                                    continue;
                                }
                                Err(err) => {
                                    if entry_id.starts_with("inbox:") {
                                        let msg = format!("ReplyInbox failed: {err}");
                                        proj.apply_answer_result(&entry_id, false, None, Some(msg.clone()));
                                        publish(&mut proj, &snap_tx);
                                        dirty = false;
                                        let _ = reply.send(Ok(AnswerPermissionOutcome {
                                            ok: false,
                                            via: PermissionSource::Inbox,
                                            status: String::from("Error"),
                                            error: Some(msg),
                                        }));
                                        continue;
                                    }
                                }
                            }
                        }

                        let Some(ref stream) = active else {
                            let _ = reply.send(Err(ConversationClientError::Transport(
                                String::from("conversation channel is reconnecting"),
                            )));
                            continue;
                        };
                        let seq = next_seq;
                        next_seq += 1;
                        pending_answers.insert(seq, (entry_id.clone(), label, reply));
                        if let Err(err) = stream.sender.send(ConversationChannelCommand::Answer {
                            sub_id: SUB_ID,
                            seq,
                            entry_id,
                            keys,
                        }).await
                            && let Some((eid, _, tx)) = pending_answers.remove(&seq)
                        {
                            let msg = err.to_string();
                            proj.apply_answer_result(&eid, false, None, Some(msg.clone()));
                            publish(&mut proj, &snap_tx);
                            let _ = tx.send(Ok(AnswerPermissionOutcome {
                                ok: false,
                                via: PermissionSource::Conversation,
                                status: String::from("Error"),
                                error: Some(msg),
                            }));
                        }
                    }
                    SessionCommand::Stop { reply } => {
                        let Some(ref stream) = active else {
                            let _ = reply.send(Err(ConversationClientError::Transport(
                                String::from("conversation channel is reconnecting"),
                            )));
                            continue;
                        };
                        let seq = next_seq;
                        next_seq += 1;
                        pending_stops.insert(seq, reply);
                        if let Err(err) = stream.sender.send(ConversationChannelCommand::Stop {
                            sub_id: SUB_ID,
                            seq,
                        }).await
                            && let Some(tx) = pending_stops.remove(&seq)
                        {
                            let _ = tx.send(Err(err));
                        }
                    }
                    SessionCommand::LoadOlder { reply } => {
                        let Some(ref stream) = active else {
                            let _ = reply.send(Err(ConversationClientError::Transport(
                                String::from("conversation channel is reconnecting"),
                            )));
                            continue;
                        };
                        let seq = next_seq;
                        next_seq += 1;
                        proj.set_loading_older(true);
                        publish(&mut proj, &snap_tx);
                        pending_older.insert(seq, reply);
                        if let Err(err) = stream.sender.send(ConversationChannelCommand::LoadOlder {
                            sub_id: SUB_ID,
                            seq,
                        }).await
                            && let Some(tx) = pending_older.remove(&seq)
                        {
                            proj.set_loading_older(false);
                            publish(&mut proj, &snap_tx);
                            let _ = tx.send(Err(err));
                        }
                    }
                    SessionCommand::SetConfig { config_id, value, reply } => {
                        let Some(ref stream) = active else {
                            let _ = reply.send(Err(ConversationClientError::Transport(
                                String::from("conversation channel is reconnecting"),
                            )));
                            continue;
                        };
                        let seq = next_seq;
                        next_seq += 1;
                        pending_configs.insert(seq, (config_id.clone(), value.clone(), reply));
                        if let Err(err) = stream.sender.send(ConversationChannelCommand::SetConfig {
                            sub_id: SUB_ID,
                            seq,
                            config_id,
                            value,
                        }).await
                            && let Some((_, _, tx)) = pending_configs.remove(&seq)
                        {
                            let _ = tx.send(Err(err));
                        }
                    }
                    SessionCommand::ListCommands => {
                        if let Some(ref stream) = active {
                            let seq = next_seq;
                            next_seq += 1;
                            let _ = stream.sender.send(ConversationChannelCommand::ListCommands {
                                sub_id: SUB_ID,
                                seq,
                            }).await;
                        }
                    }
                    SessionCommand::ClearDraftConflict => {
                        proj.clear_draft_conflict();
                        publish(&mut proj, &snap_tx);
                        dirty = false;
                    }
                    SessionCommand::Retry => {
                        if let Some(stream) = active.take() {
                            stream.abort();
                        }
                        startup_unavailable_retries = 0;
                        proj.set_status(ConversationStatus::Connecting, None);
                        publish(&mut proj, &snap_tx);
                        reopen_at = Some(tokio::time::Instant::now());
                    }
                    SessionCommand::Close => {
                        if let Some(stream) = active.take() {
                            let _ = stream.sender.send(ConversationChannelCommand::Close { sub_id: SUB_ID }).await;
                            stream.abort();
                        }
                        fail_pending_requests(
                            &mut pending_sends,
                            &mut pending_answers,
                            &mut pending_stops,
                            &mut pending_older,
                            &mut pending_configs,
                            "conversation session closed",
                        );
                        break;
                    }
                }
            }
            changed = conn_changed => {
                if changed
                    && let Some(ref rx) = conn_watch
                {
                    let snap = rx.borrow().clone();
                    let new_gen = Some(snap.generation);
                    if snap.connected && new_gen != last_conn_generation {
                        last_conn_generation = new_gen;
                        // Host daemon reconnected on a new generation: transparently reopen the
                        // Conversations channel so Chat survives Host daemon restarts (DP-079).
                        if let Some(stream) = active.take() {
                            stream.abort();
                        }
                        fail_pending_requests(
                            &mut pending_sends,
                            &mut pending_answers,
                            &mut pending_stops,
                            &mut pending_older,
                            &mut pending_configs,
                            "environment reconnected; reopening conversation",
                        );
                        startup_unavailable_retries = 0;
                        reopen_at = Some(tokio::time::Instant::now());
                    }
                }
            }
            maybe_channel = next_channel => {
                match maybe_channel {
                    Some(Some(Ok(event))) => {
                        let publish_now = match event {
                            ConversationChannelEvent::Opened { conversation_id, entries, more } => {
                                has_opened_once = true;
                                reopen_at = None;
                                startup_unavailable_retries = 0;
                                proj.apply_opened(conversation_id, entries, more);
                                true
                            }
                            ConversationChannelEvent::Entries { entries } => {
                                let urgent = entries.iter().any(|e| {
                                    matches!(
                                        e,
                                        ConversationEntryDomain::Permission { .. }
                                            | ConversationEntryDomain::Notice { .. }
                                    )
                                });
                                proj.apply_entries(entries);
                                urgent
                            }
                            ConversationChannelEvent::Older { seq, entries, more } => {
                                let added = entries.len();
                                proj.apply_older(entries, more);
                                if let Some(tx) = pending_older.remove(&seq) {
                                    let _ = tx.send(Ok(LoadOlderOutcome {
                                        ok: true,
                                        added_entries: added,
                                        has_more: more,
                                    }));
                                }
                                true
                            }
                            ConversationChannelEvent::NotStarted { config } => {
                                has_opened_once = true;
                                reopen_at = None;
                                startup_unavailable_retries = 0;
                                proj.apply_not_started(config);
                                true
                            }
                            ConversationChannelEvent::Unavailable { reason } => {
                                proj.apply_unavailable(reason);
                                if reason.is_retryable_on_startup()
                                    && startup_unavailable_retries < MAX_STARTUP_UNAVAILABLE_RETRIES
                                {
                                    startup_unavailable_retries += 1;
                                    reopen_at = Some(tokio::time::Instant::now() + options.reopen_delay);
                                }
                                true
                            }
                            ConversationChannelEvent::NeedsTerminal { active: is_active, reason } => {
                                proj.apply_needs_terminal(is_active, reason);
                                true
                            }
                            ConversationChannelEvent::Config { options: opts } => {
                                proj.apply_config(opts);
                                true
                            }
                            ConversationChannelEvent::Commands { seq: _, commands } => {
                                proj.apply_commands(commands);
                                true
                            }
                            ConversationChannelEvent::Sent { seq } => {
                                proj.apply_send_result(true, None);
                                if let Some(tx) = pending_sends.remove(&seq) {
                                    let _ = tx.send(Ok(SendMessageOutcome::Sent));
                                }
                                true
                            }
                            ConversationChannelEvent::SendFailed { seq, reason, draft } => {
                                proj.apply_send_result(false, Some((reason, draft.clone())));
                                if let Some(tx) = pending_sends.remove(&seq) {
                                    let outcome = if reason == SendFailureKind::HasDraft {
                                        SendMessageOutcome::HasDraft { draft }
                                    } else {
                                        SendMessageOutcome::Failed { reason }
                                    };
                                    let _ = tx.send(Ok(outcome));
                                }
                                true
                            }
                            ConversationChannelEvent::Answered { seq } => {
                                if let Some((eid, label, tx)) = pending_answers.remove(&seq) {
                                    proj.apply_answer_result(&eid, true, label, None);
                                    let _ = tx.send(Ok(AnswerPermissionOutcome {
                                        ok: true,
                                        via: PermissionSource::Conversation,
                                        status: String::from("Answered"),
                                        error: None,
                                    }));
                                }
                                true
                            }
                            ConversationChannelEvent::AnswerFailed { seq, reason } => {
                                if let Some((eid, _, tx)) = pending_answers.remove(&seq) {
                                    let msg = format!("AnswerFailed: {reason:?}");
                                    proj.apply_answer_result(&eid, false, None, Some(msg.clone()));
                                    let _ = tx.send(Ok(AnswerPermissionOutcome {
                                        ok: false,
                                        via: PermissionSource::Conversation,
                                        status: String::from("Failed"),
                                        error: Some(msg),
                                    }));
                                }
                                true
                            }
                            ConversationChannelEvent::Stopped { seq } => {
                                if let Some(tx) = pending_stops.remove(&seq) {
                                    let _ = tx.send(Ok(StopTurnOutcome {
                                        ok: true,
                                        error: None,
                                    }));
                                }
                                true
                            }
                            ConversationChannelEvent::StopFailed { seq, reason } => {
                                if let Some(tx) = pending_stops.remove(&seq) {
                                    let _ = tx.send(Ok(StopTurnOutcome {
                                        ok: false,
                                        error: Some(reason),
                                    }));
                                }
                                true
                            }
                            ConversationChannelEvent::ConfigSet { seq } => {
                                if let Some((cid, val, tx)) = pending_configs.remove(&seq) {
                                    proj.apply_config_selected(&cid, &val);
                                    let _ = tx.send(Ok(SetConfigOutcome {
                                        ok: true,
                                        error: None,
                                    }));
                                }
                                true
                            }
                            ConversationChannelEvent::ConfigFailed { seq, reason } => {
                                if let Some((_, _, tx)) = pending_configs.remove(&seq) {
                                    let _ = tx.send(Ok(SetConfigOutcome {
                                        ok: false,
                                        error: Some(format!("ConfigFailed: {reason:?}")),
                                    }));
                                }
                                true
                            }
                            ConversationChannelEvent::Error { code } => {
                                proj.set_status(ConversationStatus::Error, Some(code));
                                true
                            }
                            ConversationChannelEvent::End { reason } => {
                                if let Some(stream) = active.take() {
                                    stream.abort();
                                }
                                fail_pending_requests(
                                    &mut pending_sends,
                                    &mut pending_answers,
                                    &mut pending_stops,
                                    &mut pending_older,
                                    &mut pending_configs,
                                    &reason,
                                );
                                // Reopen automatically on daemon shutdown / core change (DP-079).
                                proj.set_status(ConversationStatus::Connecting, Some(reason));
                                publish(&mut proj, &snap_tx);
                                reopen_at = Some(tokio::time::Instant::now() + options.reopen_delay);
                                dirty = false;
                                continue;
                            }
                        };
                        if publish_now {
                            publish(&mut proj, &snap_tx);
                            dirty = false;
                        } else {
                            dirty = true;
                        }
                    }
                    Some(Some(Err(err))) => {
                        if let Some(stream) = active.take() {
                            stream.abort();
                        }
                        let msg = err.to_string();
                        fail_pending_requests(
                            &mut pending_sends,
                            &mut pending_answers,
                            &mut pending_stops,
                            &mut pending_older,
                            &mut pending_configs,
                            &msg,
                        );
                        // Transport dropped (e.g. Host daemon killed/restarting): schedule reopen.
                        proj.set_status(ConversationStatus::Connecting, Some(msg));
                        publish(&mut proj, &snap_tx);
                        reopen_at = Some(tokio::time::Instant::now() + options.reopen_delay);
                        dirty = false;
                    }
                    Some(None) => {
                        if let Some(stream) = active.take() {
                            stream.abort();
                        }
                        fail_pending_requests(
                            &mut pending_sends,
                            &mut pending_answers,
                            &mut pending_stops,
                            &mut pending_older,
                            &mut pending_configs,
                            "conversation stream closed",
                        );
                        proj.set_status(ConversationStatus::Connecting, None);
                        publish(&mut proj, &snap_tx);
                        reopen_at = Some(tokio::time::Instant::now() + options.reopen_delay);
                        dirty = false;
                    }
                    None => {}
                }
            }
            maybe_inbox = next_inbox => {
                if let Some(update) = maybe_inbox {
                    proj.apply_inbox_event(update);
                    publish(&mut proj, &snap_tx);
                    dirty = false;
                }
            }
            _ = coalesce_tick.tick() => {
                if let Some(when) = reopen_at
                    && tokio::time::Instant::now() >= when
                    && let Some(ref stream) = active
                {
                    // Retry `OpenConversation` on the existing channel for startup `Unavailable`.
                    reopen_at = None;
                    let _ = stream
                        .sender
                        .send(ConversationChannelCommand::Open {
                            sub_id: SUB_ID,
                            target: target.clone(),
                        })
                        .await;
                }
                if dirty {
                    publish(&mut proj, &snap_tx);
                    dirty = false;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::Mutex;

    use sigo_environment_client::EnvironmentConnectionSnapshot;

    use super::*;
    use crate::port::{
        BoxFuture, ConversationChannelReceiver, ConversationChannelSender,
        ConversationTransportPort, InboxStreamPort,
    };
    use crate::types::{
        AgentConfigChoice, AgentConfigOption, ChatEntryKind, ComposerState, ConversationAskDomain,
        ConversationAskOptionDomain, ConversationChannelCommand, ConversationChannelEvent,
        ConversationEntryDomain, InboxAgentState, InboxPermissionDetail,
        InboxPermissionOptionDetail, InboxReplyOutcome, InboxReplyStatus, InboxRequestToken,
        InboxStreamEvent, MessageKindDomain, NeedsTerminalReason, NoticeTone, PermissionOption,
        PermissionSource, SendFailureKind, ToolHunkDomain, ToolKind, ToolStatus, UnavailableReason,
    };

    struct FakeChannelScript {
        events_tx: mpsc::UnboundedSender<Result<ConversationChannelEvent, ConversationClientError>>,
        events_rx: Mutex<
            Option<
                mpsc::UnboundedReceiver<Result<ConversationChannelEvent, ConversationClientError>>,
            >,
        >,
    }

    impl FakeChannelScript {
        fn new() -> Self {
            let (events_tx, events_rx) = mpsc::unbounded_channel();
            Self {
                events_tx,
                events_rx: Mutex::new(Some(events_rx)),
            }
        }

        fn push(&self, ev: ConversationChannelEvent) {
            let _ = self.events_tx.send(Ok(ev));
        }

        fn push_err(&self, msg: &str) {
            let _ = self
                .events_tx
                .send(Err(ConversationClientError::Transport(msg.to_owned())));
        }
    }

    struct FakeSender {
        sent: Arc<Mutex<Vec<ConversationChannelCommand>>>,
    }

    impl ConversationChannelSender for FakeSender {
        fn send(
            &self,
            command: ConversationChannelCommand,
        ) -> BoxFuture<'_, Result<(), ConversationClientError>> {
            self.sent.lock().unwrap().push(command);
            Box::pin(async { Ok(()) })
        }

        fn close(&self) {}
    }

    struct FakeReceiver {
        rx: mpsc::UnboundedReceiver<Result<ConversationChannelEvent, ConversationClientError>>,
    }

    impl ConversationChannelReceiver for FakeReceiver {
        fn recv(
            &mut self,
        ) -> BoxFuture<'_, Result<Option<ConversationChannelEvent>, ConversationClientError>>
        {
            Box::pin(async move {
                match self.rx.recv().await {
                    Some(Ok(ev)) => Ok(Some(ev)),
                    Some(Err(err)) => Err(err),
                    None => Ok(None),
                }
            })
        }

        fn cancel(&self) {}
    }

    struct FakeInboxStream {
        rx: mpsc::UnboundedReceiver<InboxStreamEvent>,
    }

    impl InboxStreamPort for FakeInboxStream {
        fn recv(
            &mut self,
        ) -> BoxFuture<'_, Result<Option<InboxStreamEvent>, ConversationClientError>> {
            Box::pin(async move { Ok(self.rx.recv().await) })
        }

        fn cancel(&self) {}
    }

    struct FakeTransport {
        channels: Mutex<VecDeque<Arc<FakeChannelScript>>>,
        sent_commands: Arc<Mutex<Vec<ConversationChannelCommand>>>,
        inbox_txs: Mutex<Vec<mpsc::UnboundedSender<InboxStreamEvent>>>,
        inbox_replies: Mutex<Vec<(InboxRequestToken, Vec<String>)>>,
        reply_outcome: Mutex<Result<InboxReplyOutcome, String>>,
        conn_tx: watch::Sender<EnvironmentConnectionSnapshot>,
    }

    impl FakeTransport {
        fn new() -> Self {
            let (conn_tx, _) = watch::channel(EnvironmentConnectionSnapshot {
                connected: true,
                state_label: "connected",
                generation: 1,
                ..Default::default()
            });
            Self {
                channels: Mutex::new(VecDeque::new()),
                sent_commands: Arc::new(Mutex::new(Vec::new())),
                inbox_txs: Mutex::new(Vec::new()),
                inbox_replies: Mutex::new(Vec::new()),
                reply_outcome: Mutex::new(Ok(InboxReplyOutcome {
                    status: InboxReplyStatus::Sent,
                })),
                conn_tx,
            }
        }

        fn enqueue_channel(&self) -> Arc<FakeChannelScript> {
            let script = Arc::new(FakeChannelScript::new());
            self.channels.lock().unwrap().push_back(Arc::clone(&script));
            script
        }

        fn push_inbox(&self, ev: InboxStreamEvent) {
            for tx in self.inbox_txs.lock().unwrap().iter() {
                let _ = tx.send(ev.clone());
            }
        }

        fn bump_connection_generation(&self, generation: u64) {
            let _ = self.conn_tx.send(EnvironmentConnectionSnapshot {
                connected: true,
                state_label: "connected",
                generation,
                ..Default::default()
            });
        }
    }

    impl ConversationTransportPort for FakeTransport {
        fn open_channel(
            &self,
        ) -> BoxFuture<'_, Result<crate::port::ConversationChannelPair, ConversationClientError>>
        {
            let next = self.channels.lock().unwrap().pop_front();
            let sent = Arc::clone(&self.sent_commands);
            Box::pin(async move {
                let script = next.ok_or_else(|| {
                    ConversationClientError::Transport(String::from("no queued fake channel"))
                })?;
                let rx = script
                    .events_rx
                    .lock()
                    .unwrap()
                    .take()
                    .ok_or_else(|| ConversationClientError::Transport(String::from("taken")))?;
                Ok((
                    Box::new(FakeSender { sent }) as Box<dyn ConversationChannelSender>,
                    Box::new(FakeReceiver { rx }) as Box<dyn ConversationChannelReceiver>,
                ))
            })
        }

        fn open_inbox_stream(
            &self,
            _target: ConversationTarget,
        ) -> BoxFuture<'_, Result<Box<dyn InboxStreamPort>, ConversationClientError>> {
            let (tx, rx) = mpsc::unbounded_channel();
            self.inbox_txs.lock().unwrap().push(tx);
            Box::pin(
                async move { Ok(Box::new(FakeInboxStream { rx }) as Box<dyn InboxStreamPort>) },
            )
        }

        fn reply_inbox(
            &self,
            request: InboxRequestToken,
            keys: Vec<String>,
        ) -> BoxFuture<'_, Result<InboxReplyOutcome, ConversationClientError>> {
            self.inbox_replies.lock().unwrap().push((request, keys));
            let res = self.reply_outcome.lock().unwrap().clone();
            Box::pin(async move { res.map_err(ConversationClientError::Transport) })
        }

        fn preview_inbox(
            &self,
            _request: InboxRequestToken,
        ) -> BoxFuture<'_, Result<Option<InboxPermissionDetail>, ConversationClientError>> {
            Box::pin(async { Ok(None) })
        }

        fn subscribe_connection(&self) -> Option<watch::Receiver<EnvironmentConnectionSnapshot>> {
            Some(self.conn_tx.subscribe())
        }
    }

    fn target() -> ConversationTarget {
        ConversationTarget {
            environment_id: String::from("env-1"),
            core_id: String::from("core-1"),
            terminal_id: String::from("t1"),
        }
    }

    async fn wait_for<F>(session: &ConversationSession, mut predicate: F) -> ConversationSnapshot
    where
        F: FnMut(&ConversationSnapshot) -> bool,
    {
        let mut rx = session.subscribe();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        loop {
            let current = rx.borrow().clone();
            if predicate(&current) {
                return current;
            }
            tokio::time::timeout_at(deadline, rx.changed())
                .await
                .expect("timed out waiting for snapshot condition")
                .expect("snapshot channel closed");
        }
    }

    #[tokio::test]
    async fn opens_streams_coalesces_messages_and_groups_tools_with_edit_diffs() {
        let transport = Arc::new(FakeTransport::new());
        let ch = transport.enqueue_channel();
        let session = ConversationSession::open(
            target(),
            Arc::clone(&transport) as Arc<dyn ConversationTransportPort>,
            ConversationSessionOptions {
                coalesce_interval: Duration::from_millis(10),
                reopen_delay: Duration::from_millis(20),
                terminal_label: String::from("claude (t1)"),
                agent_name: String::from("Claude Code"),
            },
        );

        ch.push(ConversationChannelEvent::Opened {
            conversation_id: String::from("conv-1"),
            entries: vec![
                ConversationEntryDomain::Message {
                    id: String::from("u1"),
                    kind: MessageKindDomain::User,
                    text: String::from("Fix chat.rs"),
                    continues: false,
                    ask: None,
                },
                ConversationEntryDomain::ToolCall {
                    id: String::from("tc1"),
                    tool_use_id: String::from("tu1"),
                    tool_kind: ToolKind::Command,
                    name: String::from("Bash"),
                    text: String::from("cargo test"),
                    file: None,
                    input: vec![],
                    description: Some(String::from("Run tests")),
                    ask: None,
                },
                ConversationEntryDomain::ToolResult {
                    id: String::from("tr1"),
                    tool_use_id: String::from("tu1"),
                    status: ToolStatus::Done,
                    text: String::from("ok"),
                    line_count: 1,
                    exit_code: Some(0),
                    hunks: vec![],
                    added: None,
                    removed: None,
                    duration_ms: Some(120),
                },
                ConversationEntryDomain::ToolCall {
                    id: String::from("tc2"),
                    tool_use_id: String::from("tu2"),
                    tool_kind: ToolKind::File,
                    name: String::from("Read"),
                    text: String::new(),
                    file: Some(String::from("src/chat.rs")),
                    input: vec![],
                    description: None,
                    ask: None,
                },
                ConversationEntryDomain::ToolResult {
                    id: String::from("tr2"),
                    tool_use_id: String::from("tu2"),
                    status: ToolStatus::Done,
                    text: String::from("fn main() {}"),
                    line_count: 1,
                    exit_code: None,
                    hunks: vec![],
                    added: None,
                    removed: None,
                    duration_ms: None,
                },
                ConversationEntryDomain::ToolCall {
                    id: String::from("tc3"),
                    tool_use_id: String::from("tu3"),
                    tool_kind: ToolKind::Edit,
                    name: String::from("Edit"),
                    text: String::new(),
                    file: Some(String::from("src/chat.rs")),
                    input: vec![],
                    description: None,
                    ask: None,
                },
                ConversationEntryDomain::ToolResult {
                    id: String::from("tr3"),
                    tool_use_id: String::from("tu3"),
                    status: ToolStatus::Done,
                    text: String::new(),
                    line_count: 2,
                    exit_code: None,
                    hunks: vec![ToolHunkDomain {
                        old_start: 10,
                        new_start: 10,
                        lines: vec![String::from("-old"), String::from("+new")],
                    }],
                    added: Some(1),
                    removed: Some(1),
                    duration_ms: None,
                },
            ],
            more: true,
        });

        let snap = wait_for(&session, |s| s.status == ConversationStatus::Connected).await;
        assert_eq!(snap.conversation_id, "conv-1");
        assert!(snap.has_older);
        // u1 (Message), group:tc1 (ToolGroup of tc1+tc2), tc3 (Edit with diff kept visible)
        assert_eq!(snap.rows.len(), 3);
        assert_eq!(snap.rows[1].kind, ChatEntryKind::ToolGroup);
        assert_eq!(snap.rows[1].title, "Ran 1 command, read 1 file");
        assert_eq!(snap.rows[1].grouped_tools.len(), 2);
        assert_eq!(snap.rows[2].kind, ChatEntryKind::ToolCall);
        assert!(snap.rows[2].diff_patch.as_deref().unwrap().contains("+new"));
        assert_eq!(snap.rows[2].diff_added, 1);
        assert_eq!(snap.rows[2].diff_removed, 1);

        // Live streaming assistant chunks coalesce into one row.
        ch.push(ConversationChannelEvent::Entries {
            entries: vec![ConversationEntryDomain::Message {
                id: String::from("a1"),
                kind: MessageKindDomain::Assistant,
                text: String::from("```rust\nfn hi() {}\n```"),
                continues: false,
                ask: None,
            }],
        });
        ch.push(ConversationChannelEvent::Entries {
            entries: vec![ConversationEntryDomain::Message {
                id: String::from("a2"),
                kind: MessageKindDomain::Assistant,
                text: String::from("All done."),
                continues: true,
                ask: None,
            }],
        });
        ch.push(ConversationChannelEvent::Entries {
            entries: vec![ConversationEntryDomain::Notice {
                id: String::from("n1"),
                text: String::from("Worked for 2s"),
                tone: NoticeTone::Done,
                duration_ms: Some(2000),
            }],
        });

        let streamed = wait_for(&session, |s| {
            s.rows.iter().any(|r| r.text.contains("All done.")) && !s.streaming
        })
        .await;
        assert!(streamed.stats.has_code_block);
        assert!(streamed.stats.has_diff);
        let assistant_rows: Vec<_> = streamed
            .rows
            .iter()
            .filter(|r| r.kind == ChatEntryKind::Message && r.role == "assistant")
            .collect();
        assert_eq!(assistant_rows.len(), 1);
        assert!(assistant_rows[0].text.contains("fn hi()"));
        assert!(assistant_rows[0].text.contains("All done."));

        session.close().await;
    }

    #[tokio::test]
    async fn routes_permissions_hybrid_inbox_then_conversation_fallback() {
        let transport = Arc::new(FakeTransport::new());
        let ch = transport.enqueue_channel();
        let session = ConversationSession::open(
            target(),
            Arc::clone(&transport) as Arc<dyn ConversationTransportPort>,
            ConversationSessionOptions {
                coalesce_interval: Duration::from_millis(10),
                reopen_delay: Duration::from_millis(20),
                ..Default::default()
            },
        );

        ch.push(ConversationChannelEvent::Opened {
            conversation_id: String::from("conv-perm"),
            entries: vec![],
            more: false,
        });
        wait_for(&session, |s| s.status == ConversationStatus::Connected).await;

        // 1. Inbox permission arrives with AgentRequest token -> routes via InboxService/ReplyInbox.
        let req_token = InboxRequestToken {
            target: target(),
            created_at: 100,
            turn: 3,
            blocked_at: 200,
        };
        transport.push_inbox(InboxStreamEvent::Entry(Box::new(
            crate::types::InboxStreamEntry {
                state: InboxAgentState::NeedsYou,
                agent: String::from("claude-code"),
                message: Some(String::from("Allow cargo test?")),
                request: Some(req_token.clone()),
                permission: Some(InboxPermissionDetail {
                    question: String::from("Allow Bash?"),
                    command: Some(String::from("cargo test")),
                    options: vec![
                        InboxPermissionOptionDetail {
                            key: String::from("1"),
                            text: String::from("Yes"),
                        },
                        InboxPermissionOptionDetail {
                            key: String::from("2"),
                            text: String::from("No"),
                        },
                    ],
                    escape: Some(String::from("esc")),
                }),
            },
        )));

        let perm_snap = wait_for(&session, |s| {
            s.composer_state == ComposerState::NeedsPermission
                && s.active_permission
                    .as_ref()
                    .is_some_and(|p| p.source == PermissionSource::Inbox)
        })
        .await;
        let inbox_entry_id = perm_snap
            .active_permission
            .as_ref()
            .unwrap()
            .entry_id
            .clone();

        let answer = session
            .answer_permission(
                inbox_entry_id,
                vec![String::from("1")],
                Some(String::from("1. Yes")),
            )
            .await
            .unwrap();
        assert!(answer.ok);
        assert_eq!(answer.via, PermissionSource::Inbox);
        assert_eq!(transport.inbox_replies.lock().unwrap().len(), 1);
        assert_eq!(transport.inbox_replies.lock().unwrap()[0].1, vec!["1"]);

        // 2. Conversation-sourced permission without Inbox token -> falls back to AnswerQuestion.
        ch.push(ConversationChannelEvent::Entries {
            entries: vec![ConversationEntryDomain::Permission {
                id: String::from("perm-conv-1"),
                tool_use_id: String::from("tu-9"),
                question: String::from("Proceed with migration?"),
                command: None,
                options: vec![PermissionOption {
                    label: String::from("1. Continue"),
                    description: None,
                    keys: vec![String::from("1")],
                }],
                escape: Some(String::from("esc")),
                diff_patch: None,
            }],
        });
        wait_for(&session, |s| {
            s.active_permission
                .as_ref()
                .is_some_and(|p| p.entry_id == "perm-conv-1" && !p.settled)
        })
        .await;

        let session_for_answer = session.clone();
        let answer_task = tokio::spawn(async move {
            session_for_answer
                .answer_permission(
                    String::from("perm-conv-1"),
                    vec![String::from("1")],
                    Some(String::from("1. Continue")),
                )
                .await
        });
        let answer_seq = loop {
            if let Some(seq) =
                transport
                    .sent_commands
                    .lock()
                    .unwrap()
                    .iter()
                    .find_map(|c| match c {
                        ConversationChannelCommand::Answer { seq, entry_id, .. }
                            if entry_id == "perm-conv-1" =>
                        {
                            Some(*seq)
                        }
                        _ => None,
                    })
            {
                break seq;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        };
        ch.push(ConversationChannelEvent::Answered { seq: answer_seq });

        let conv_answer = answer_task.await.unwrap().unwrap();
        assert!(conv_answer.ok);
        assert_eq!(conv_answer.via, PermissionSource::Conversation);

        // 3. AskUserQuestion inside ToolCall also surfaces as a Conversation permission card.
        ch.push(ConversationChannelEvent::Entries {
            entries: vec![ConversationEntryDomain::ToolCall {
                id: String::from("ask-tc"),
                tool_use_id: String::from("tu-ask"),
                tool_kind: ToolKind::Other,
                name: String::from("AskUserQuestion"),
                text: String::new(),
                file: None,
                input: vec![],
                description: None,
                ask: Some(ConversationAskDomain {
                    header: Some(String::from("Scope")),
                    question: String::from("Which test layer?"),
                    options: vec![ConversationAskOptionDomain {
                        label: String::from("Unit"),
                        description: Some(String::from("Fast in-memory tests")),
                        keys: vec![String::from("1")],
                    }],
                    several: false,
                    questions: vec![],
                }),
            }],
        });
        let ask_snap = wait_for(&session, |s| {
            s.active_permission
                .as_ref()
                .is_some_and(|p| p.question == "Which test layer?")
        })
        .await;
        assert_eq!(
            ask_snap
                .active_permission
                .as_ref()
                .unwrap()
                .header
                .as_deref(),
            Some("Scope")
        );

        session.close().await;
    }

    #[tokio::test]
    async fn handles_unavailable_needs_terminal_has_draft_and_config() {
        let transport = Arc::new(FakeTransport::new());
        let ch = transport.enqueue_channel();
        let session = ConversationSession::open(
            target(),
            Arc::clone(&transport) as Arc<dyn ConversationTransportPort>,
            ConversationSessionOptions {
                coalesce_interval: Duration::from_millis(10),
                reopen_delay: Duration::from_millis(20),
                ..Default::default()
            },
        );

        ch.push(ConversationChannelEvent::Unavailable {
            reason: UnavailableReason::CodexDaemonMode,
        });
        let unavail = wait_for(&session, |s| s.status == ConversationStatus::Unavailable).await;
        assert_eq!(
            unavail.unavailable_reason,
            Some(UnavailableReason::CodexDaemonMode)
        );
        assert!(
            unavail
                .unavailable_message
                .as_deref()
                .unwrap()
                .contains("--no-daemon")
        );
        assert_eq!(unavail.composer_state, ComposerState::Unavailable);

        ch.push(ConversationChannelEvent::Opened {
            conversation_id: String::from("conv-2"),
            entries: vec![],
            more: false,
        });
        ch.push(ConversationChannelEvent::NeedsTerminal {
            active: true,
            reason: Some(NeedsTerminalReason::TrustDialog),
        });
        let nt = wait_for(&session, |s| {
            s.composer_state == ComposerState::NeedsTerminal
        })
        .await;
        assert_eq!(
            nt.needs_terminal_reason,
            Some(NeedsTerminalReason::TrustDialog)
        );

        ch.push(ConversationChannelEvent::NeedsTerminal {
            active: false,
            reason: None,
        });
        wait_for(&session, |s| s.composer_state == ComposerState::Ready).await;

        // Send fails with HasDraft -> surfaces draft_conflict; Replace and send succeeds.
        let s1 = session.clone();
        let send1 =
            tokio::spawn(async move { s1.send_message(String::from("hello"), false).await });
        let seq1 = loop {
            if let Some(seq) =
                transport
                    .sent_commands
                    .lock()
                    .unwrap()
                    .iter()
                    .find_map(|c| match c {
                        ConversationChannelCommand::Send {
                            seq,
                            replace_draft: false,
                            ..
                        } => Some(*seq),
                        _ => None,
                    })
            {
                break seq;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        };
        ch.push(ConversationChannelEvent::SendFailed {
            seq: seq1,
            reason: SendFailureKind::HasDraft,
            draft: Some(String::from("typed in terminal")),
        });
        let outcome1 = send1.await.unwrap().unwrap();
        assert_eq!(
            outcome1,
            SendMessageOutcome::HasDraft {
                draft: Some(String::from("typed in terminal"))
            }
        );
        let conflict_snap = wait_for(&session, |s| s.draft_conflict.is_some()).await;
        assert_eq!(
            conflict_snap.draft_conflict.as_deref(),
            Some("typed in terminal")
        );

        let s2 = session.clone();
        let send2 = tokio::spawn(async move { s2.send_message(String::from("hello"), true).await });
        let seq2 = loop {
            if let Some(seq) =
                transport
                    .sent_commands
                    .lock()
                    .unwrap()
                    .iter()
                    .find_map(|c| match c {
                        ConversationChannelCommand::Send {
                            seq,
                            replace_draft: true,
                            ..
                        } => Some(*seq),
                        _ => None,
                    })
            {
                break seq;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        };
        ch.push(ConversationChannelEvent::Sent { seq: seq2 });
        assert_eq!(send2.await.unwrap().unwrap(), SendMessageOutcome::Sent);
        wait_for(&session, |s| s.draft_conflict.is_none()).await;

        // Agent settings (`Config` + `SetConfig`).
        ch.push(ConversationChannelEvent::Config {
            options: vec![AgentConfigOption {
                id: String::from("model"),
                name: String::from("Model"),
                category: None,
                value: String::from("sonnet"),
                label: Some(String::from("Sonnet")),
                note: Some(String::from("For this session only")),
                more: None,
                choices: vec![
                    AgentConfigChoice {
                        value: String::from("sonnet"),
                        name: String::from("Sonnet"),
                        description: None,
                        danger: false,
                    },
                    AgentConfigChoice {
                        value: String::from("opus"),
                        name: String::from("Opus"),
                        description: Some(String::from("Most capable")),
                        danger: false,
                    },
                ],
            }],
        });
        wait_for(&session, |s| !s.config_options.is_empty()).await;

        let s3 = session.clone();
        let cfg_task = tokio::spawn(async move {
            s3.set_config(String::from("model"), String::from("opus"))
                .await
        });
        let cfg_seq = loop {
            if let Some(seq) =
                transport
                    .sent_commands
                    .lock()
                    .unwrap()
                    .iter()
                    .find_map(|c| match c {
                        ConversationChannelCommand::SetConfig { seq, .. } => Some(*seq),
                        _ => None,
                    })
            {
                break seq;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        };
        ch.push(ConversationChannelEvent::ConfigSet { seq: cfg_seq });
        assert!(cfg_task.await.unwrap().unwrap().ok);
        let updated_cfg = wait_for(&session, |s| {
            s.config_options.first().is_some_and(|o| o.value == "opus")
        })
        .await;
        assert_eq!(updated_cfg.config_options[0].label.as_deref(), Some("Opus"));

        session.close().await;
    }

    #[tokio::test]
    async fn survives_host_daemon_restart_and_reopens_channel_automatically() {
        let transport = Arc::new(FakeTransport::new());
        let ch1 = transport.enqueue_channel();
        let ch2 = transport.enqueue_channel();
        let session = ConversationSession::open(
            target(),
            Arc::clone(&transport) as Arc<dyn ConversationTransportPort>,
            ConversationSessionOptions {
                coalesce_interval: Duration::from_millis(10),
                reopen_delay: Duration::from_millis(25),
                ..Default::default()
            },
        );

        ch1.push(ConversationChannelEvent::Opened {
            conversation_id: String::from("conv-restart"),
            entries: vec![ConversationEntryDomain::Message {
                id: String::from("m1"),
                kind: MessageKindDomain::User,
                text: String::from("before restart"),
                continues: false,
                ask: None,
            }],
            more: false,
        });
        wait_for(&session, |s| {
            s.rows.iter().any(|r| r.text == "before restart")
        })
        .await;

        // Simulate Host daemon SIGKILL + reconnect on a new connection generation.
        ch1.push_err("transport closed");
        transport.bump_connection_generation(2);

        ch2.push(ConversationChannelEvent::Opened {
            conversation_id: String::from("conv-restart"),
            entries: vec![
                ConversationEntryDomain::Message {
                    id: String::from("m1"),
                    kind: MessageKindDomain::User,
                    text: String::from("before restart"),
                    continues: false,
                    ask: None,
                },
                ConversationEntryDomain::Message {
                    id: String::from("m2"),
                    kind: MessageKindDomain::Assistant,
                    text: String::from("appended reply"),
                    continues: false,
                    ask: None,
                },
            ],
            more: false,
        });

        let recovered = wait_for(&session, |s| {
            s.reopen_count >= 1 && s.rows.iter().any(|r| r.text == "appended reply")
        })
        .await;
        assert_eq!(recovered.status, ConversationStatus::Connected);
        assert_eq!(recovered.reopen_count, 1);

        session.close().await;
    }
}
