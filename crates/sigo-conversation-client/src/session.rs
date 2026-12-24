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

use crate::agent_limits::AgentLimits;
use crate::image_upload::{ImageUpload, ImageUploads};
use crate::port::{ConversationChannelSender, ConversationTransportPort};
use crate::projection::{ConversationProjection, SendMark, UnansweredMessage};
use crate::types::{
    AnswerFailureKind, AnswerPermissionOutcome, ConfigFailureKind, ConversationChannelCommand,
    ConversationChannelEvent, ConversationClientError, ConversationEntryDomain,
    ConversationSnapshot, ConversationStatus, ConversationTarget, ImageFailureKind,
    InboxStreamEvent, LoadOlderOutcome, PermissionSource, SendFailureKind, SendMessageOutcome,
    SetConfigOutcome, StopFailureKind, StopTurnOutcome, UploadImageOutcome,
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
        reply: oneshot::Sender<SendMessageOutcome>,
    },
    Answer {
        entry_id: String,
        keys: Vec<String>,
        label: Option<String>,
        reply: oneshot::Sender<AnswerPermissionOutcome>,
    },
    Stop {
        reply: oneshot::Sender<StopTurnOutcome>,
    },
    LoadOlder {
        reply: oneshot::Sender<Result<LoadOlderOutcome, ConversationClientError>>,
    },
    SetConfig {
        config_id: String,
        value: String,
        reply: oneshot::Sender<SetConfigOutcome>,
    },
    UploadImage {
        id: String,
        media_type: String,
        bytes: Vec<u8>,
        reply: oneshot::Sender<UploadImageOutcome>,
    },
    CancelImage {
        id: String,
    },
    ListCommands,
    ReadSuggestion {
        reply: oneshot::Sender<Option<String>>,
    },
    ClearDraftConflict,
    Retry,
    Close,
}

/// Async handle to one active native Chat conversation session.
#[derive(Clone)]
pub struct ConversationSession {
    core_id: String,
    transport: Arc<dyn ConversationTransportPort>,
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

        let core_id = target.core_id.clone();
        let actor_transport = Arc::clone(&transport);
        let actor_shutdown = shutdown.clone();
        let actor_tracker = tracker.clone();
        tracker.spawn(async move {
            run_session_actor(
                target,
                actor_transport,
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
            core_id,
            transport,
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

    /// Reads what the terminal's agent last reported about its limits (ADR-0053), without waking
    /// the agent. `None` when it reported no windows, or the session closes meanwhile.
    pub async fn read_agent_limits(&self) -> Result<Option<AgentLimits>, ConversationClientError> {
        let Some(agent) = self.snap_rx.borrow().limits_agent else {
            return Ok(None);
        };
        tokio::select! {
            () = self.shutdown.cancelled() => Ok(None),
            limits = self.transport.read_agent_limits(self.core_id.clone(), agent) => limits,
        }
    }

    /// Sends a user message to the agent terminal (setting `replace_draft = true` after the user
    /// confirms `Replace and send` on a `HasDraft` conflict per ADR-0086).
    pub async fn send_message(&self, text: String, replace_draft: bool) -> SendMessageOutcome {
        let (tx, rx) = oneshot::channel();
        let queued = self
            .cmd_tx
            .send(SessionCommand::Send {
                text,
                replace_draft,
                reply: tx,
            })
            .is_ok();
        if !queued {
            return SendMessageOutcome::Failed(SendFailureKind::NotOpen.into());
        }
        rx.await
            .unwrap_or_else(|_| SendMessageOutcome::Failed(SendFailureKind::Unknown.into()))
    }

    /// Answers an active permission or question prompt using hybrid routing:
    /// `InboxService/ReplyInbox` when an active `AgentRequest` exists, falling back to
    /// `ConversationsService::AnswerQuestion` otherwise.
    pub async fn answer_permission(
        &self,
        entry_id: String,
        keys: Vec<String>,
        label: Option<String>,
    ) -> AnswerPermissionOutcome {
        let (tx, rx) = oneshot::channel();
        let queued = self
            .cmd_tx
            .send(SessionCommand::Answer {
                entry_id,
                keys,
                label,
                reply: tx,
            })
            .is_ok();
        if !queued {
            return AnswerPermissionOutcome::Failed(AnswerFailureKind::NotOpen.into());
        }
        rx.await
            .unwrap_or_else(|_| AnswerPermissionOutcome::Failed(AnswerFailureKind::Unknown.into()))
    }

    /// Requests stopping the agent's active turn (`StopTurn`).
    pub async fn stop_turn(&self) -> StopTurnOutcome {
        let (tx, rx) = oneshot::channel();
        let queued = self.cmd_tx.send(SessionCommand::Stop { reply: tx }).is_ok();
        if !queued {
            return StopTurnOutcome::Failed(StopFailureKind::NotOpen.into());
        }
        rx.await
            .unwrap_or_else(|_| StopTurnOutcome::Failed(StopFailureKind::Unknown.into()))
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
    pub async fn set_config(&self, config_id: String, value: String) -> SetConfigOutcome {
        let (tx, rx) = oneshot::channel();
        let queued = self
            .cmd_tx
            .send(SessionCommand::SetConfig {
                config_id,
                value,
                reply: tx,
            })
            .is_ok();
        if !queued {
            return SetConfigOutcome::Failed(ConfigFailureKind::NotOpen.into());
        }
        rx.await
            .unwrap_or_else(|_| SetConfigOutcome::Failed(ConfigFailureKind::Unknown.into()))
    }

    /// Uploads an image to the terminal's computer, so a message can name its path. `id` is the
    /// caller's name for this upload in [`Self::cancel_image`].
    pub async fn upload_image(
        &self,
        id: String,
        media_type: String,
        bytes: Vec<u8>,
    ) -> UploadImageOutcome {
        let (tx, rx) = oneshot::channel();
        let queued = self
            .cmd_tx
            .send(SessionCommand::UploadImage {
                id,
                media_type,
                bytes,
                reply: tx,
            })
            .is_ok();
        if !queued {
            return UploadImageOutcome::Failed(ImageFailureKind::NotOpen.into());
        }
        rx.await
            .unwrap_or_else(|_| UploadImageOutcome::Failed(ImageFailureKind::Failed.into()))
    }

    /// Cancels an upload that has not finished; its [`Self::upload_image`] answers `Cancelled`.
    pub fn cancel_image(&self, id: String) {
        let _ = self.cmd_tx.send(SessionCommand::CancelImage { id });
    }

    /// Requests the agent's `/` command catalog (`ListCommands`).
    pub fn list_commands(&self) {
        let _ = self.cmd_tx.send(SessionCommand::ListCommands);
    }

    /// Reads the next message that the agent suggests in its own input now (decision 0127). `None`
    /// when it suggests nothing, never drafts one, or the channel goes away before the reply.
    pub async fn read_suggestion(&self) -> Option<String> {
        let (tx, rx) = oneshot::channel();
        self.cmd_tx
            .send(SessionCommand::ReadSuggestion { reply: tx })
            .ok()?;
        rx.await.ok().flatten()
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

/// Requests written to the channel that wait for the Host daemon's reply, by sequence number.
#[derive(Default)]
struct PendingRequests {
    sends: HashMap<u64, PendingSend>,
    answers: HashMap<u64, PendingAnswer>,
    stops: HashMap<u64, PendingStop>,
    older: HashMap<u64, oneshot::Sender<Result<LoadOlderOutcome, ConversationClientError>>>,
    configs: HashMap<u64, PendingConfig>,
    suggestions: HashMap<u64, oneshot::Sender<Option<String>>>,
    images: ImageUploads,
}

struct PendingSend {
    text: String,
    mark: SendMark,
    reply: oneshot::Sender<SendMessageOutcome>,
}

struct PendingAnswer {
    entry_id: String,
    label: Option<String>,
    reply: oneshot::Sender<AnswerPermissionOutcome>,
}

struct PendingStop {
    unanswered: Option<UnansweredMessage>,
    reply: oneshot::Sender<StopTurnOutcome>,
}

struct PendingConfig {
    config_id: String,
    value: String,
    reply: oneshot::Sender<SetConfigOutcome>,
}

impl PendingRequests {
    /// Settles every request whose channel went away. The Host daemon may have acted on them
    /// before it did, so the outcome is unknown rather than refused.
    fn fail_all(&mut self, reason: &str) {
        for (_, pending) in self.sends.drain() {
            let _ = pending
                .reply
                .send(SendMessageOutcome::Failed(SendFailureKind::Unknown.into()));
        }
        for (_, pending) in self.answers.drain() {
            let _ = pending.reply.send(AnswerPermissionOutcome::Failed(
                AnswerFailureKind::Unknown.into(),
            ));
        }
        for (_, pending) in self.stops.drain() {
            let _ = pending
                .reply
                .send(StopTurnOutcome::Failed(StopFailureKind::Unknown.into()));
        }
        for (_, tx) in self.older.drain() {
            let _ = tx.send(Err(ConversationClientError::Transport(reason.to_owned())));
        }
        for (_, pending) in self.configs.drain() {
            let _ = pending
                .reply
                .send(SetConfigOutcome::Failed(ConfigFailureKind::Unknown.into()));
        }
        // Dropping a reply answers `None`: what the old channel read is no suggestion any more.
        self.suggestions.clear();
        self.images.fail_all();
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
    let mut pending = PendingRequests::default();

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

        let image_due = active.is_some() && pending.images.has_slice();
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
                pending.fail_all("conversation session closed");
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
                            let _ = reply.send(SendMessageOutcome::Failed(
                                SendFailureKind::NotOpen.into(),
                            ));
                            continue;
                        };
                        let seq = next_seq;
                        next_seq += 1;
                        pending.sends.insert(seq, PendingSend {
                            text: text.clone(),
                            mark: proj.send_mark(),
                            reply,
                        });
                        if stream.sender.send(ConversationChannelCommand::Send {
                            sub_id: SUB_ID,
                            seq,
                            text,
                            replace_draft,
                        }).await.is_err()
                            && let Some(pending) = pending.sends.remove(&seq)
                        {
                            let _ = pending.reply.send(SendMessageOutcome::Failed(
                                SendFailureKind::Unknown.into(),
                            ));
                        }
                    }
                    SessionCommand::Answer { entry_id, keys, label, reply } => {
                        // Hybrid permission routing: prefer `InboxService/ReplyInbox` when an
                        // active `AgentRequest` exists for this terminal (Claude Code / Codex
                        // PermissionRequest hooks); fall back to `ConversationsService::AnswerQuestion`.
                        if let Some(token) = proj.active_inbox_request() {
                            let failure = match transport.reply_inbox(token, keys.clone()).await {
                                Ok(outcome) => Some(outcome.status.failure()),
                                Err(_) if entry_id.starts_with("inbox:") => {
                                    Some(Some(AnswerFailureKind::Unknown))
                                }
                                // The conversation can still take the answer.
                                Err(_) => None,
                            };
                            if let Some(failure) = failure {
                                let outcome = if let Some(kind) = failure {
                                    AnswerPermissionOutcome::Failed(kind.into())
                                } else {
                                    proj.apply_answered(&entry_id, label);
                                    publish(&mut proj, &snap_tx);
                                    dirty = false;
                                    AnswerPermissionOutcome::Answered { via: PermissionSource::Inbox }
                                };
                                let _ = reply.send(outcome);
                                continue;
                            }
                        }

                        let Some(ref stream) = active else {
                            let _ = reply.send(AnswerPermissionOutcome::Failed(
                                AnswerFailureKind::NotOpen.into(),
                            ));
                            continue;
                        };
                        let seq = next_seq;
                        next_seq += 1;
                        pending.answers.insert(seq, PendingAnswer {
                            entry_id: entry_id.clone(),
                            label,
                            reply,
                        });
                        if stream.sender.send(ConversationChannelCommand::Answer {
                            sub_id: SUB_ID,
                            seq,
                            entry_id,
                            keys,
                        }).await.is_err()
                            && let Some(pending) = pending.answers.remove(&seq)
                        {
                            let _ = pending.reply.send(AnswerPermissionOutcome::Failed(
                                AnswerFailureKind::Unknown.into(),
                            ));
                        }
                    }
                    SessionCommand::Stop { reply } => {
                        let Some(ref stream) = active else {
                            let _ = reply.send(StopTurnOutcome::Failed(
                                StopFailureKind::NotOpen.into(),
                            ));
                            continue;
                        };
                        let seq = next_seq;
                        next_seq += 1;
                        pending.stops.insert(seq, PendingStop {
                            unanswered: proj.unanswered_message(),
                            reply,
                        });
                        if stream.sender.send(ConversationChannelCommand::Stop {
                            sub_id: SUB_ID,
                            seq,
                        }).await.is_err()
                            && let Some(pending) = pending.stops.remove(&seq)
                        {
                            let _ = pending.reply.send(StopTurnOutcome::Failed(
                                StopFailureKind::Unknown.into(),
                            ));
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
                        pending.older.insert(seq, reply);
                        if let Err(err) = stream.sender.send(ConversationChannelCommand::LoadOlder {
                            sub_id: SUB_ID,
                            seq,
                        }).await
                            && let Some(tx) = pending.older.remove(&seq)
                        {
                            proj.set_loading_older(false);
                            publish(&mut proj, &snap_tx);
                            let _ = tx.send(Err(err));
                        }
                    }
                    SessionCommand::SetConfig { config_id, value, reply } => {
                        let Some(ref stream) = active else {
                            let _ = reply.send(SetConfigOutcome::Failed(
                                ConfigFailureKind::NotOpen.into(),
                            ));
                            continue;
                        };
                        let seq = next_seq;
                        next_seq += 1;
                        pending.configs.insert(seq, PendingConfig {
                            config_id: config_id.clone(),
                            value: value.clone(),
                            reply,
                        });
                        if stream.sender.send(ConversationChannelCommand::SetConfig {
                            sub_id: SUB_ID,
                            seq,
                            config_id,
                            value,
                        }).await.is_err()
                            && let Some(pending) = pending.configs.remove(&seq)
                        {
                            let _ = pending.reply.send(SetConfigOutcome::Failed(
                                ConfigFailureKind::Unknown.into(),
                            ));
                        }
                    }
                    SessionCommand::UploadImage { id, media_type, bytes, reply } => {
                        if active.is_none() {
                            let _ = reply.send(UploadImageOutcome::Failed(
                                ImageFailureKind::NotOpen.into(),
                            ));
                        } else if let Some(upload) = ImageUpload::accept(id, media_type, bytes, reply) {
                            pending.images.add(upload);
                        }
                    }
                    SessionCommand::CancelImage { id } => {
                        if let Some(seq) = pending.images.cancel(&id)
                            && let Some(ref stream) = active
                        {
                            // A failed write means the channel is gone, and the upload with it.
                            let _ = stream.sender.send(ConversationChannelCommand::CancelImage {
                                sub_id: SUB_ID,
                                seq,
                            }).await;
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
                    SessionCommand::ReadSuggestion { reply } => {
                        // Dropping `reply` answers `None`.
                        if let Some(ref stream) = active
                            && proj.suggests_next_message()
                        {
                            let seq = next_seq;
                            next_seq += 1;
                            pending.suggestions.insert(seq, reply);
                            if stream.sender.send(ConversationChannelCommand::ReadSuggestion {
                                sub_id: SUB_ID,
                                seq,
                            }).await.is_err() {
                                pending.suggestions.remove(&seq);
                            }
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
                        pending.fail_all("conversation reopened");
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
                        pending.fail_all("conversation session closed");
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
                        pending.fail_all("environment reconnected; reopening conversation");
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
                                if let Some(tx) = pending.older.remove(&seq) {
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
                                // The Host daemon drops its uploads with the conversation.
                                pending.images.fail_all();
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
                                if let Some(PendingSend { text, mark, reply }) = pending.sends.remove(&seq) {
                                    proj.apply_sent(text, mark);
                                    let _ = reply.send(SendMessageOutcome::Sent);
                                }
                                true
                            }
                            ConversationChannelEvent::SendFailed { seq, reason, draft } => {
                                proj.apply_send_failed(reason, draft.clone());
                                if let Some(pending) = pending.sends.remove(&seq) {
                                    let outcome = if reason == SendFailureKind::HasDraft {
                                        SendMessageOutcome::HasDraft { draft }
                                    } else {
                                        SendMessageOutcome::Failed(reason.into())
                                    };
                                    let _ = pending.reply.send(outcome);
                                }
                                true
                            }
                            ConversationChannelEvent::Answered { seq } => {
                                if let Some(PendingAnswer { entry_id, label, reply }) = pending.answers.remove(&seq) {
                                    proj.apply_answered(&entry_id, label);
                                    let _ = reply.send(AnswerPermissionOutcome::Answered {
                                        via: PermissionSource::Conversation,
                                    });
                                }
                                true
                            }
                            ConversationChannelEvent::AnswerFailed { seq, reason } => {
                                if let Some(pending) = pending.answers.remove(&seq) {
                                    let _ = pending.reply.send(AnswerPermissionOutcome::Failed(reason.into()));
                                }
                                false
                            }
                            ConversationChannelEvent::Stopped { seq } => {
                                if let Some(PendingStop { unanswered, reply }) = pending.stops.remove(&seq) {
                                    let handed_back = proj.take_handed_back(unanswered);
                                    let _ = reply.send(StopTurnOutcome::Stopped { handed_back });
                                }
                                true
                            }
                            ConversationChannelEvent::StopFailed { seq, reason } => {
                                if let Some(pending) = pending.stops.remove(&seq) {
                                    let _ = pending.reply.send(StopTurnOutcome::Failed(reason.into()));
                                }
                                false
                            }
                            ConversationChannelEvent::ConfigSet { seq } => {
                                if let Some(PendingConfig { config_id, value, reply }) = pending.configs.remove(&seq) {
                                    proj.apply_config_selected(&config_id, &value);
                                    let _ = reply.send(SetConfigOutcome::Set);
                                }
                                true
                            }
                            ConversationChannelEvent::ConfigFailed { seq, reason } => {
                                if let Some(pending) = pending.configs.remove(&seq) {
                                    let _ = pending.reply.send(SetConfigOutcome::Failed(reason.into()));
                                }
                                false
                            }
                            ConversationChannelEvent::Suggestion { seq, text } => {
                                if let Some(reply) = pending.suggestions.remove(&seq) {
                                    let _ = reply.send(text);
                                }
                                false
                            }
                            ConversationChannelEvent::ImageSaved { seq, path } => {
                                pending.images.finish(seq, UploadImageOutcome::Uploaded { path });
                                false
                            }
                            ConversationChannelEvent::ImageFailed { seq, reason } => {
                                pending.images.finish(seq, UploadImageOutcome::Failed(reason.into()));
                                false
                            }
                            ConversationChannelEvent::Error { code } => {
                                proj.set_status(ConversationStatus::Error, Some(code));
                                true
                            }
                            ConversationChannelEvent::End { reason } => {
                                if let Some(stream) = active.take() {
                                    stream.abort();
                                }
                                pending.fail_all(&reason);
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
                        pending.fail_all(&msg);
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
                        pending.fail_all("conversation stream closed");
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
            // Last in this biased select: one slice goes out only when nothing else is due.
            () = std::future::ready(()), if image_due => {
                if let Some(ref stream) = active
                    && let Some(slice) = pending.images.next_slice(&mut next_seq)
                {
                    let seq = slice.seq;
                    let written = tokio::select! {
                        biased;
                        // A stalled channel must not hold up closing the session.
                        () = shutdown.cancelled() => continue,
                        written = stream.sender.send(ConversationChannelCommand::Image {
                            sub_id: SUB_ID,
                            slice,
                        }) => written,
                    };
                    if written.is_err() {
                        pending.images.finish(
                            seq,
                            UploadImageOutcome::Failed(ImageFailureKind::Failed.into()),
                        );
                    }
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
    use crate::agent_limits::LimitsAgent;
    use crate::port::{
        BoxFuture, ConversationChannelReceiver, ConversationChannelSender,
        ConversationTransportPort, InboxStreamPort,
    };
    use crate::types::{
        AgentConfigChoice, AgentConfigOption, ChatEntryKind, ComposerState, ConversationAskDomain,
        ConversationAskOptionDomain, ConversationChannelCommand, ConversationChannelEvent,
        ConversationEntryDomain, ImageSlice, InboxAgentState, InboxPermissionDetail,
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
        slice_permits: Arc<tokio::sync::Semaphore>,
    }

    impl ConversationChannelSender for FakeSender {
        fn send(
            &self,
            command: ConversationChannelCommand,
        ) -> BoxFuture<'_, Result<(), ConversationClientError>> {
            Box::pin(async move {
                if matches!(command, ConversationChannelCommand::Image { .. }) {
                    self.slice_permits.acquire().await.unwrap().forget();
                }
                self.sent.lock().unwrap().push(command);
                Ok(())
            })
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
        /// One permit per image slice the channel takes; a test that empties it stalls the channel.
        slice_permits: Arc<tokio::sync::Semaphore>,
        inbox_txs: Mutex<Vec<mpsc::UnboundedSender<InboxStreamEvent>>>,
        inbox_replies: Mutex<Vec<(InboxRequestToken, Vec<String>)>>,
        reply_outcome: Mutex<Result<InboxReplyOutcome, String>>,
        conn_tx: watch::Sender<EnvironmentConnectionSnapshot>,
        limit_reads: Mutex<Vec<(String, LimitsAgent)>>,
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
                slice_permits: Arc::new(tokio::sync::Semaphore::new(1_000)),
                inbox_txs: Mutex::new(Vec::new()),
                inbox_replies: Mutex::new(Vec::new()),
                reply_outcome: Mutex::new(Ok(InboxReplyOutcome {
                    status: InboxReplyStatus::Sent,
                })),
                conn_tx,
                limit_reads: Mutex::new(Vec::new()),
            }
        }

        fn enqueue_channel(&self) -> Arc<FakeChannelScript> {
            let script = Arc::new(FakeChannelScript::new());
            self.channels.lock().unwrap().push_back(Arc::clone(&script));
            script
        }

        fn push_inbox(&self, ev: &InboxStreamEvent) {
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
            let slice_permits = Arc::clone(&self.slice_permits);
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
                Ok::<crate::port::ConversationChannelPair, _>((
                    Box::new(FakeSender {
                        sent,
                        slice_permits,
                    }),
                    Box::new(FakeReceiver { rx }),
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
                async move { Ok::<Box<dyn InboxStreamPort>, _>(Box::new(FakeInboxStream { rx })) },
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

        fn read_agent_limits(
            &self,
            core_id: String,
            agent: LimitsAgent,
        ) -> BoxFuture<'_, Result<Option<AgentLimits>, ConversationClientError>> {
            self.limit_reads.lock().unwrap().push((core_id, agent));
            Box::pin(async move {
                Ok(Some(AgentLimits {
                    agent,
                    reported_at_ms: 1_000,
                    windows: Vec::new(),
                }))
            })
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
            Arc::<FakeTransport>::clone(&transport),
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
            Arc::<FakeTransport>::clone(&transport),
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
        transport.push_inbox(&InboxStreamEvent::Entry(Box::new(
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
            .await;
        assert_eq!(
            answer,
            AnswerPermissionOutcome::Answered {
                via: PermissionSource::Inbox
            }
        );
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

        assert_eq!(
            answer_task.await.unwrap(),
            AnswerPermissionOutcome::Answered {
                via: PermissionSource::Conversation
            }
        );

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
            Arc::<FakeTransport>::clone(&transport),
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
        let outcome1 = send1.await.unwrap();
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
        assert_eq!(send2.await.unwrap(), SendMessageOutcome::Sent);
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
        assert_eq!(cfg_task.await.unwrap(), SetConfigOutcome::Set);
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
            Arc::<FakeTransport>::clone(&transport),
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

    fn open_session(transport: &Arc<FakeTransport>) -> ConversationSession {
        ConversationSession::open(
            target(),
            Arc::<FakeTransport>::clone(transport),
            ConversationSessionOptions {
                coalesce_interval: Duration::from_millis(10),
                reopen_delay: Duration::from_millis(20),
                ..Default::default()
            },
        )
    }

    fn message(id: &str, kind: MessageKindDomain, text: &str) -> ConversationEntryDomain {
        ConversationEntryDomain::Message {
            id: id.to_owned(),
            kind,
            text: text.to_owned(),
            continues: false,
            ask: None,
        }
    }

    fn opened(entries: Vec<ConversationEntryDomain>) -> ConversationChannelEvent {
        ConversationChannelEvent::Opened {
            conversation_id: String::from("conv-stop"),
            entries,
            more: false,
        }
    }

    fn working(agent: &str) -> InboxStreamEvent {
        InboxStreamEvent::Entry(Box::new(crate::types::InboxStreamEntry {
            state: InboxAgentState::InProgress,
            agent: agent.to_owned(),
            message: None,
            request: None,
            permission: None,
        }))
    }

    /// Waits until the session has written the `nth` command that `pick` recognizes.
    async fn sent_seq(
        transport: &FakeTransport,
        nth: usize,
        pick: fn(&ConversationChannelCommand) -> Option<u64>,
    ) -> u64 {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let seq = transport
                    .sent_commands
                    .lock()
                    .unwrap()
                    .iter()
                    .filter_map(pick)
                    .nth(nth);
                if let Some(seq) = seq {
                    return seq;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("command written to the channel")
    }

    fn stop_seq(command: &ConversationChannelCommand) -> Option<u64> {
        match command {
            ConversationChannelCommand::Stop { seq, .. } => Some(*seq),
            _ => None,
        }
    }

    fn send_seq(command: &ConversationChannelCommand) -> Option<u64> {
        match command {
            ConversationChannelCommand::Send { seq, .. } => Some(*seq),
            _ => None,
        }
    }

    /// Opens a conversation of `agent` that is working on `entries`.
    async fn open_working(
        agent: &str,
        entries: Vec<ConversationEntryDomain>,
    ) -> (
        Arc<FakeTransport>,
        Arc<FakeChannelScript>,
        ConversationSession,
    ) {
        let transport = Arc::new(FakeTransport::new());
        let channel = transport.enqueue_channel();
        let session = open_session(&transport);
        let rows = entries.len();
        channel.push(opened(entries));
        wait_for(&session, |s| {
            s.status == ConversationStatus::Connected && s.rows.len() == rows
        })
        .await;
        transport.push_inbox(&working(agent));
        wait_for(&session, |s| s.streaming).await;
        (transport, channel, session)
    }

    #[tokio::test]
    async fn stop_reports_each_typed_failure_with_the_shared_copy() {
        let (transport, channel, session) = open_working("claude-code", vec![]).await;
        // Copy from docs/design/ChatThread.dc.html (`stopFailed`) and `CHAT_STOP_FAILURE_COPY` in
        // contexts/conversations/src/headless/chat-status.ts.
        let cases = [
            (
                StopFailureKind::NotStopped,
                r#"{"status":"failed","reason":"not_stopped","title":"Stop did not take effect","message":"The agent is still working."}"#,
            ),
            (
                StopFailureKind::Forbidden,
                r#"{"status":"failed","reason":"forbidden","title":"Stop did not take effect","message":"This device can view this terminal but not stop it."}"#,
            ),
            (
                StopFailureKind::Unavailable,
                r#"{"status":"failed","reason":"unavailable","title":"Stop did not take effect","message":"This agent can't be stopped from Chat yet."}"#,
            ),
            (
                StopFailureKind::NotOpen,
                r#"{"status":"failed","reason":"not_open","title":"Stop did not take effect","message":"Chat is not connected yet. Try again in a moment."}"#,
            ),
            (
                StopFailureKind::Unknown,
                r#"{"status":"failed","reason":"unknown","title":"The agent may still be working","message":"Check the terminal."}"#,
            ),
        ];
        for (nth, (reason, json)) in cases.into_iter().enumerate() {
            let caller = session.clone();
            let stop = tokio::spawn(async move { caller.stop_turn().await });
            let seq = sent_seq(&transport, nth, stop_seq).await;
            channel.push(ConversationChannelEvent::StopFailed { seq, reason });
            let outcome = stop.await.unwrap();
            assert_eq!(serde_json::to_string(&outcome).unwrap(), json);
        }
        session.close().await;
    }

    #[tokio::test]
    async fn actions_while_the_channel_reconnects_are_not_open() {
        // No queued channel: every open attempt fails, so the session keeps reconnecting.
        let transport = Arc::new(FakeTransport::new());
        let session = open_session(&transport);

        assert_eq!(
            session.stop_turn().await,
            StopTurnOutcome::Failed(StopFailureKind::NotOpen.into())
        );
        assert_eq!(
            session.send_message(String::from("hello"), false).await,
            SendMessageOutcome::Failed(SendFailureKind::NotOpen.into())
        );
        assert_eq!(
            session
                .answer_permission(String::from("ask"), vec![String::from("1")], None)
                .await,
            AnswerPermissionOutcome::Failed(AnswerFailureKind::NotOpen.into())
        );
        assert_eq!(
            session
                .set_config(String::from("model"), String::from("opus"))
                .await,
            SetConfigOutcome::Failed(ConfigFailureKind::NotOpen.into())
        );
        session.close().await;
        assert_eq!(
            session.stop_turn().await,
            StopTurnOutcome::Failed(StopFailureKind::NotOpen.into())
        );
    }

    #[tokio::test]
    async fn a_channel_lost_after_stop_was_written_leaves_the_outcome_unknown() {
        let (transport, channel, session) = open_working("claude-code", vec![]).await;
        let caller = session.clone();
        let stop = tokio::spawn(async move { caller.stop_turn().await });
        sent_seq(&transport, 0, stop_seq).await;
        channel.push_err("host daemon exited");
        assert_eq!(
            stop.await.unwrap(),
            StopTurnOutcome::Failed(StopFailureKind::Unknown.into())
        );
        session.close().await;
    }

    #[tokio::test]
    async fn stop_before_the_answer_hands_the_message_back_and_takes_it_out_of_the_stream() {
        let history = vec![
            message("u1", MessageKindDomain::User, "first"),
            message("a1", MessageKindDomain::Assistant, "done"),
            message("u2", MessageKindDomain::User, "fix the build"),
        ];
        let (transport, channel, session) = open_working("claude-code", history.clone()).await;
        let caller = session.clone();
        let stop = tokio::spawn(async move { caller.stop_turn().await });
        let seq = sent_seq(&transport, 0, stop_seq).await;
        channel.push(ConversationChannelEvent::Stopped { seq });
        assert_eq!(
            stop.await.unwrap(),
            StopTurnOutcome::Stopped {
                handed_back: Some(String::from("fix the build"))
            }
        );
        let after = wait_for(&session, |s| s.rows.len() == 2).await;
        assert!(after.rows.iter().all(|row| row.id != "u2"));

        // The transcript still holds the entry when the channel reopens.
        channel.push(opened(history));
        channel.push(ConversationChannelEvent::Entries {
            entries: vec![message("u3", MessageKindDomain::User, "fix the tests")],
        });
        let reopened = wait_for(&session, |s| s.rows.iter().any(|row| row.id == "u3")).await;
        assert!(reopened.rows.iter().all(|row| row.id != "u2"));
        session.close().await;
    }

    #[tokio::test]
    async fn stop_hands_back_a_message_the_agent_already_dropped_from_the_transcript() {
        let (transport, channel, session) = open_working(
            "claude-code",
            vec![
                message("a1", MessageKindDomain::Assistant, "done"),
                message("u2", MessageKindDomain::User, "fix the build"),
            ],
        )
        .await;
        let caller = session.clone();
        let stop = tokio::spawn(async move { caller.stop_turn().await });
        let seq = sent_seq(&transport, 0, stop_seq).await;
        channel.push(opened(vec![message(
            "a1",
            MessageKindDomain::Assistant,
            "done",
        )]));
        channel.push(ConversationChannelEvent::Stopped { seq });
        assert_eq!(
            stop.await.unwrap(),
            StopTurnOutcome::Stopped {
                handed_back: Some(String::from("fix the build"))
            }
        );
        session.close().await;
    }

    #[tokio::test]
    async fn stop_hands_back_a_sent_message_the_transcript_has_not_recorded() {
        let transport = Arc::new(FakeTransport::new());
        let channel = transport.enqueue_channel();
        let session = open_session(&transport);
        channel.push(opened(vec![message(
            "a1",
            MessageKindDomain::Assistant,
            "done",
        )]));
        wait_for(&session, |s| s.rows.len() == 1).await;
        let caller = session.clone();
        let send =
            tokio::spawn(async move { caller.send_message(String::from("fix it"), false).await });
        let seq = sent_seq(&transport, 0, send_seq).await;
        channel.push(ConversationChannelEvent::Sent { seq });
        assert_eq!(send.await.unwrap(), SendMessageOutcome::Sent);
        transport.push_inbox(&working("claude-code"));
        wait_for(&session, |s| s.streaming).await;

        let caller = session.clone();
        let stop = tokio::spawn(async move { caller.stop_turn().await });
        let seq = sent_seq(&transport, 0, stop_seq).await;
        channel.push(ConversationChannelEvent::Stopped { seq });
        assert_eq!(
            stop.await.unwrap(),
            StopTurnOutcome::Stopped {
                handed_back: Some(String::from("fix it"))
            }
        );
        session.close().await;
    }

    #[tokio::test]
    async fn stop_keeps_the_message_once_the_answer_began_or_when_the_agent_does_not_hand_back() {
        // The answer begins between pressing Stop and the Host daemon's confirmation.
        let user = || message("u1", MessageKindDomain::User, "fix the build");
        for (agent, answer) in [("claude-code", true), ("codex", false)] {
            let (transport, channel, session) = open_working(agent, vec![user()]).await;
            let caller = session.clone();
            let stop = tokio::spawn(async move { caller.stop_turn().await });
            let seq = sent_seq(&transport, 0, stop_seq).await;
            if answer {
                channel.push(ConversationChannelEvent::Entries {
                    entries: vec![message("a1", MessageKindDomain::Assistant, "On it")],
                });
            }
            channel.push(ConversationChannelEvent::Stopped { seq });
            assert_eq!(
                stop.await.unwrap(),
                StopTurnOutcome::Stopped { handed_back: None },
                "{agent}"
            );
            assert!(session.snapshot().rows.iter().any(|row| row.id == "u1"));
            session.close().await;
        }
    }

    fn suggestion_seq(command: &ConversationChannelCommand) -> Option<u64> {
        match command {
            ConversationChannelCommand::ReadSuggestion { seq, .. } => Some(*seq),
            _ => None,
        }
    }

    fn read_suggestion(session: &ConversationSession) -> tokio::task::JoinHandle<Option<String>> {
        let caller = session.clone();
        tokio::spawn(async move { caller.read_suggestion().await })
    }

    fn suggestion(seq: u64, text: Option<&str>) -> ConversationChannelEvent {
        ConversationChannelEvent::Suggestion {
            seq,
            text: text.map(str::to_owned),
        }
    }

    #[tokio::test]
    async fn each_suggestion_read_gets_the_reply_with_its_own_sequence_number() {
        let (transport, channel, session) = open_working("claude-code", vec![]).await;
        let first = read_suggestion(&session);
        let first_seq = sent_seq(&transport, 0, suggestion_seq).await;
        let second = read_suggestion(&session);
        let second_seq = sent_seq(&transport, 1, suggestion_seq).await;

        channel.push(suggestion(second_seq, Some("run the tests")));
        assert_eq!(second.await.unwrap().as_deref(), Some("run the tests"));
        assert!(!first.is_finished());
        channel.push(suggestion(first_seq, None));
        assert_eq!(first.await.unwrap(), None);
        session.close().await;
    }

    #[tokio::test]
    async fn a_reopened_channel_does_not_bring_back_an_old_suggestion() {
        let (transport, channel, session) = open_working("claude-code", vec![]).await;
        let reopened = transport.enqueue_channel();
        let before = read_suggestion(&session);
        let old_seq = sent_seq(&transport, 0, suggestion_seq).await;
        channel.push_err("host daemon exited");
        assert_eq!(before.await.unwrap(), None);

        reopened.push(opened(vec![]));
        wait_for(&session, |s| {
            s.reopen_count == 1 && s.status == ConversationStatus::Connected
        })
        .await;
        let after = read_suggestion(&session);
        let new_seq = sent_seq(&transport, 1, suggestion_seq).await;
        reopened.push(suggestion(old_seq, Some("run the tests")));
        reopened.push(suggestion(new_seq, Some("commit it")));
        assert_eq!(after.await.unwrap().as_deref(), Some("commit it"));
        session.close().await;
    }

    #[tokio::test]
    async fn only_claude_code_is_asked_for_a_suggestion() {
        for (agent, asked) in [
            ("claude-code", true),
            ("codex", false),
            ("antigravity", false),
        ] {
            let (transport, _channel, session) = open_working(agent, vec![]).await;
            assert_eq!(session.snapshot().suggests_next_message, asked, "{agent}");
            if !asked {
                assert_eq!(session.read_suggestion().await, None, "{agent}");
                let sent = transport.sent_commands.lock().unwrap();
                assert_eq!(sent.iter().find_map(suggestion_seq), None, "{agent}");
            }
            session.close().await;
            assert_eq!(session.read_suggestion().await, None, "{agent}");
        }
    }

    #[tokio::test]
    async fn no_suggestion_is_read_while_the_channel_reconnects() {
        let transport = Arc::new(FakeTransport::new());
        let session = open_session(&transport);
        assert_eq!(session.read_suggestion().await, None);
        session.close().await;
    }

    #[tokio::test]
    async fn limits_are_read_for_the_agent_the_inbox_names_and_no_other() {
        let transport = Arc::new(FakeTransport::new());
        let _channel = transport.enqueue_channel();
        let session = open_session(&transport);
        // The name on screen is a guess until the Inbox answers, so nothing is read for it.
        assert_eq!(session.read_agent_limits().await.unwrap(), None);
        assert!(transport.limit_reads.lock().unwrap().is_empty());

        tokio::time::timeout(Duration::from_secs(3), async {
            while transport.inbox_txs.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("inbox stream opened");
        transport.push_inbox(&working("codex"));
        wait_for(&session, |s| s.limits_agent == Some(LimitsAgent::Codex)).await;
        let limits = session.read_agent_limits().await.unwrap().expect("limits");
        assert_eq!(limits.agent, LimitsAgent::Codex);

        transport.push_inbox(&working("opencode"));
        wait_for(&session, |s| s.limits_agent.is_none()).await;
        assert_eq!(session.read_agent_limits().await.unwrap(), None);
        assert_eq!(
            *transport.limit_reads.lock().unwrap(),
            [(String::from("core-1"), LimitsAgent::Codex)]
        );
        session.close().await;
    }

    fn image_slices(transport: &FakeTransport) -> Vec<ImageSlice> {
        transport
            .sent_commands
            .lock()
            .unwrap()
            .iter()
            .filter_map(|command| match command {
                ConversationChannelCommand::Image { slice, .. } => Some(slice.clone()),
                _ => None,
            })
            .collect()
    }

    fn last_slice_seq(command: &ConversationChannelCommand) -> Option<u64> {
        match command {
            ConversationChannelCommand::Image { slice, .. } if slice.last => Some(slice.seq),
            _ => None,
        }
    }

    fn first_slice_seq(command: &ConversationChannelCommand) -> Option<u64> {
        match command {
            ConversationChannelCommand::Image { slice, .. } if slice.offset == 0 => Some(slice.seq),
            _ => None,
        }
    }

    fn cancel_seq(command: &ConversationChannelCommand) -> Option<u64> {
        match command {
            ConversationChannelCommand::CancelImage { seq, .. } => Some(*seq),
            _ => None,
        }
    }

    fn upload(
        session: &ConversationSession,
        id: &str,
        bytes: Vec<u8>,
    ) -> tokio::task::JoinHandle<UploadImageOutcome> {
        let session = session.clone();
        let id = id.to_owned();
        tokio::spawn(async move {
            session
                .upload_image(id, String::from("image/png"), bytes)
                .await
        })
    }

    #[tokio::test]
    async fn an_image_goes_out_in_slices_and_comes_back_as_its_saved_path() {
        let (transport, channel, session) = open_working("claude-code", vec![]).await;
        // 70,000 bytes over 32 KiB slices: 32,768 + 32,768 + 4,464.
        let bytes: Vec<u8> = (0..=u8::MAX).cycle().take(70_000).collect();
        let task = upload(&session, "img-1", bytes.clone());
        let seq = sent_seq(&transport, 0, last_slice_seq).await;

        let slices = image_slices(&transport);
        let shape: Vec<_> = slices
            .iter()
            .map(|s| (s.offset, s.data.len(), s.total, s.last))
            .collect();
        assert_eq!(
            shape,
            [
                (0, 32_768, 70_000, false),
                (32_768, 32_768, 70_000, false),
                (65_536, 4_464, 70_000, true),
            ]
        );
        assert!(
            slices
                .iter()
                .all(|s| s.seq == seq && s.media_type == "image/png")
        );
        assert_eq!(
            slices.into_iter().flat_map(|s| s.data).collect::<Vec<u8>>(),
            bytes
        );

        channel.push(ConversationChannelEvent::ImageSaved {
            seq,
            path: String::from("'/tmp/sigo-chat.png'"),
        });
        assert_eq!(
            serde_json::to_string(&task.await.unwrap()).unwrap(),
            r#"{"status":"uploaded","path":"'/tmp/sigo-chat.png'"}"#
        );
        session.close().await;
    }

    #[tokio::test]
    async fn an_image_the_host_refuses_reports_each_typed_failure_with_the_shared_copy() {
        let (transport, channel, session) = open_working("claude-code", vec![]).await;
        // Copy from `CHAT_IMAGE_FAILURE_COPY` in contexts/conversations/src/headless/chat-status.ts.
        let cases = [
            (
                ImageFailureKind::Forbidden,
                r#"{"status":"failed","reason":"forbidden","title":"The image was not attached","message":"This device can view this terminal but not type into it."}"#,
            ),
            (
                ImageFailureKind::Invalid,
                r#"{"status":"failed","reason":"invalid","title":"The image was not attached","message":"Only PNG, JPEG, GIF or WebP images up to 8 MiB can be attached."}"#,
            ),
            (
                ImageFailureKind::Unavailable,
                r#"{"status":"failed","reason":"unavailable","title":"The image was not attached","message":"This terminal cannot take images right now."}"#,
            ),
            (
                ImageFailureKind::NotOpen,
                r#"{"status":"failed","reason":"not_open","title":"The image was not attached","message":"Chat is not connected yet. Try again in a moment."}"#,
            ),
            (
                ImageFailureKind::Failed,
                r#"{"status":"failed","reason":"failed","title":"The image was not attached","message":"The image did not upload. Try again."}"#,
            ),
        ];
        for (nth, (reason, json)) in cases.into_iter().enumerate() {
            let task = upload(&session, "img", vec![1; 10]);
            let seq = sent_seq(&transport, nth, last_slice_seq).await;
            channel.push(ConversationChannelEvent::ImageFailed { seq, reason });
            assert_eq!(serde_json::to_string(&task.await.unwrap()).unwrap(), json);
        }
        session.close().await;
    }

    #[tokio::test]
    async fn an_image_the_host_would_refuse_never_reaches_the_channel() {
        let (transport, _channel, session) = open_working("claude-code", vec![]).await;
        let invalid = UploadImageOutcome::Failed(ImageFailureKind::Invalid.into());
        for (media_type, size) in [
            ("image/png", 0),
            ("image/png", 8 * 1024 * 1024 + 1),
            ("image/tiff", 10),
        ] {
            let outcome = session
                .upload_image(String::from("img"), media_type.to_owned(), vec![0; size])
                .await;
            assert_eq!(outcome, invalid, "{media_type} of {size} bytes");
        }
        assert_eq!(image_slices(&transport), vec![]);
        session.close().await;
    }

    #[tokio::test]
    async fn stop_goes_out_ahead_of_the_rest_of_a_large_image() {
        let (transport, _channel, session) = open_working("claude-code", vec![]).await;
        transport.slice_permits.forget_permits(usize::MAX);
        let image = upload(&session, "img-1", vec![1; 8 * 1024 * 1024]);
        // The first slice is on its way when the user presses Stop.
        transport.slice_permits.add_permits(1);
        sent_seq(&transport, 0, first_slice_seq).await;
        let caller = session.clone();
        let stop = tokio::spawn(async move { caller.stop_turn().await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        transport.slice_permits.add_permits(1_000);
        sent_seq(&transport, 0, last_slice_seq).await;

        let sent = transport.sent_commands.lock().unwrap().clone();
        let before_stop = sent
            .iter()
            .take_while(|command| stop_seq(command).is_none())
            .filter(|command| matches!(command, ConversationChannelCommand::Image { .. }))
            .count();
        // At most the slice being written when Stop was pressed follows the first; 256 in all.
        assert!(before_stop <= 2, "{before_stop} slices before Stop");
        assert_eq!(image_slices(&transport).len(), 256);
        session.close().await;
        assert_eq!(
            image.await.unwrap(),
            UploadImageOutcome::Failed(ImageFailureKind::Failed.into())
        );
        assert_eq!(
            stop.await.unwrap(),
            StopTurnOutcome::Failed(StopFailureKind::Unknown.into())
        );
    }

    #[tokio::test]
    async fn a_cancelled_image_sends_no_more_slices_and_later_ones_still_upload() {
        let (transport, channel, session) = open_working("claude-code", vec![]).await;
        transport.slice_permits.forget_permits(usize::MAX);
        let removed = upload(&session, "img-1", vec![1; 200_000]);
        transport.slice_permits.add_permits(1);
        let seq = sent_seq(&transport, 0, first_slice_seq).await;
        session.cancel_image(String::from("img-1"));
        transport.slice_permits.add_permits(1_000);
        assert_eq!(removed.await.unwrap(), UploadImageOutcome::Cancelled);
        assert_eq!(sent_seq(&transport, 0, cancel_seq).await, seq);

        let kept = upload(&session, "img-2", vec![2; 10]);
        let next = sent_seq(&transport, 0, last_slice_seq).await;
        assert_ne!(next, seq);
        assert!(
            image_slices(&transport)
                .iter()
                .filter(|s| s.seq == seq)
                .count()
                <= 2
        );
        channel.push(ConversationChannelEvent::ImageSaved {
            seq: next,
            path: String::from("'/tmp/b.png'"),
        });
        assert_eq!(
            kept.await.unwrap(),
            UploadImageOutcome::Uploaded {
                path: String::from("'/tmp/b.png'")
            }
        );
        session.close().await;
    }

    #[tokio::test]
    async fn the_fifth_image_waits_until_the_host_answers_one() {
        let (transport, channel, session) = open_working("claude-code", vec![]).await;
        let mut tasks = Vec::new();
        for n in 1..=5 {
            tasks.push(upload(&session, &format!("img-{n}"), vec![n; 10]));
        }
        let first = sent_seq(&transport, 0, last_slice_seq).await;
        sent_seq(&transport, 3, last_slice_seq).await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(image_slices(&transport).len(), 4);
        channel.push(ConversationChannelEvent::ImageSaved {
            seq: first,
            path: String::from("'/tmp/a.png'"),
        });
        sent_seq(&transport, 4, last_slice_seq).await;
        session.close().await;
        for task in tasks {
            task.await.unwrap();
        }
    }

    #[tokio::test]
    async fn uploads_end_when_the_channel_or_the_conversation_goes_away() {
        type End = fn(&FakeTransport, &FakeChannelScript, &ConversationSession);
        let ends: [(&str, End); 5] = [
            ("channel lost", |_, channel, _| {
                channel.push_err("host daemon exited");
            }),
            ("channel ended", |_, channel, _| {
                channel.push(ConversationChannelEvent::End {
                    reason: String::from("shutdown"),
                });
            }),
            ("environment reconnected", |transport, _, _| {
                transport.bump_connection_generation(2);
            }),
            ("conversation unavailable", |_, channel, _| {
                channel.push(ConversationChannelEvent::Unavailable {
                    reason: UnavailableReason::UnreadableTranscript,
                });
            }),
            ("user pressed Try again", |_, _, session| session.retry()),
        ];
        for (name, end) in ends {
            let (transport, channel, session) = open_working("claude-code", vec![]).await;
            let saving = upload(&session, "img-1", vec![1; 10]);
            sent_seq(&transport, 0, last_slice_seq).await;
            end(&transport, &channel, &session);
            let outcome = tokio::time::timeout(Duration::from_secs(5), saving).await;
            assert_eq!(
                outcome.expect(name).unwrap(),
                UploadImageOutcome::Failed(ImageFailureKind::Failed.into()),
                "{name}"
            );
            session.close().await;
            assert_eq!(
                upload(&session, "img-2", vec![1; 10]).await.unwrap(),
                UploadImageOutcome::Failed(ImageFailureKind::NotOpen.into())
            );
        }
    }

    #[tokio::test]
    async fn closing_does_not_wait_for_a_stalled_slice() {
        let (transport, _channel, session) = open_working("claude-code", vec![]).await;
        transport.slice_permits.forget_permits(usize::MAX);
        let image = upload(&session, "img-1", vec![1; 10]);
        tokio::time::sleep(Duration::from_millis(50)).await;
        tokio::time::timeout(Duration::from_secs(5), session.close())
            .await
            .expect("close finishes");
        assert_eq!(
            image.await.unwrap(),
            UploadImageOutcome::Failed(ImageFailureKind::Failed.into())
        );
    }
}
