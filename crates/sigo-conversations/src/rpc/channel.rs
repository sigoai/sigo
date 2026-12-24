//! Bidirectional `ConversationsService/Channel` handler and coordinator.

use std::collections::HashMap;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use herdr_client::types::AgentStatusState;
use sigo_protocol::conversations::v1::{
    AnswerFailedEvent, AnswerFailureReason, AnsweredEvent, ChannelEndReason, ChannelErrorCode,
    ChannelRequest, ChannelResponse, CommandsEvent, ConfigEvent, ConfigFailedEvent,
    ConfigFailureReason, ConfigSetEvent, ConversationEntry, EndEvent, EntriesEvent, ErrorEvent,
    ImageFailureReason, NeedsTerminalEvent, NeedsTerminalReason, OlderEvent, OpenedEvent,
    PermissionEntry, SendFailedEvent, SendFailureReason, SentEvent, StopFailedEvent,
    StopFailureReason, StoppedEvent, SuggestionEvent, UnavailableReason, channel_request,
    channel_response, conversation_entry,
};
use sigo_protocol::terminals::v1::{InboxQuickReplyInput, InboxQuickReplyInputKind, TerminalRef};
use sigo_rpc::{RequestStream, ResponseSink, RpcContext, Trailer};
use sigo_types::sync::MutexExt;
use sigo_types::time::UnixMs;
use tokio::sync::{mpsc, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::adapter::{
    AnswerContext, ChatAdapter, FeedEvent, OpenQuestion, ScreenState, StopAction,
    permission_entry_allows_key,
};
use crate::budget::{FRAME_ENTRIES_BUDGET, chunk_within_budget};
use crate::claude::format_unix_ms_iso;
use crate::images::{ChatImageUploads, SaveImageFn, terminal_image_extension};
use crate::ports::{ConversationCaller, Conversations};
use crate::rpc::open::{
    InternalEvent, OpenTaskConfig, OpeningHandle, run_open_subscription, send_unavailable,
};
use crate::rpc::terminal::{caller_may_control, read_terminal_suggestion};
use crate::{
    CONVERSATIONS_MAX_SUBSCRIPTIONS, CONVERSATIONS_OLDER_PAGE_COUNT, is_valid_answer_keys,
    is_valid_conversation_message_text,
};
use sigo_types::time::{Clock, SystemClock};

const SCREEN_MONITOR_POLL_INTERVAL: Duration = Duration::from_millis(300);
const STOPPED_RETURNED_DRAFT_CLEAR_LINES_MAX: usize = 64;

struct ActiveFeed {
    adapter: Arc<dyn ChatAdapter>,
    feed: crate::adapter::OpenFeed,
}

/// Core bidirectional `ConversationsService/Channel` handler.
pub(crate) async fn handle_conversations_channel(
    service: Conversations,
    mut req: RequestStream<ChannelRequest>,
    resp: ResponseSink<ChannelResponse>,
    ctx: RpcContext,
    caller: ConversationCaller,
) -> Result<(), Trailer> {
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<ChannelResponse>();
    let (in_tx, in_rx) = mpsc::unbounded_channel::<ChannelRequest>();
    let (writer_closed_tx, mut writer_closed_rx) = watch::channel(false);
    let tasks = TaskTracker::new();
    let cancel = CancellationToken::new();

    // Dedicated sequential reader task: `MuxStream::recv()` is not cancel-safe across `select!`.
    let reader = tasks.spawn(async move {
        while let Ok(Some(msg)) = req.recv().await {
            if in_tx.send(msg).is_err() {
                break;
            }
        }
    });

    let coord_service = service;
    let coord_caller = caller.clone();
    let coord_ctx = ctx.clone();
    let coord_out_tx = out_tx.clone();
    let coord_tasks = tasks.clone();
    let coord_cancel = cancel.clone();

    let coordinator = tasks.spawn(async move {
        run_channel_coordinator(
            in_rx,
            coord_ctx,
            coord_service,
            coord_caller,
            &mut writer_closed_rx,
            coord_out_tx,
            coord_tasks,
            coord_cancel,
        )
        .await;
    });
    drop(out_tx);

    // Sequential writer loop: `resp.send(...)` is NEVER cancelled inside `tokio::select!`.
    while let Some(message) = out_rx.recv().await {
        if resp.send(&message).await.is_err() {
            let _ = writer_closed_tx.send(true);
            break;
        }
    }

    let _ = writer_closed_tx.send(true);
    let _ = coordinator.await;
    reader.abort();
    cancel.cancel();
    tasks.close();
    let _ = tokio::time::timeout(Duration::from_millis(500), tasks.wait()).await;
    Ok(())
}

enum SendError {
    Reason(SendFailureReason),
    HasDraft(String),
}

fn update_last_unanswered_user(
    mut current: Option<String>,
    entries: &[ConversationEntry],
) -> Option<String> {
    for entry in entries {
        match entry.kind.as_ref() {
            Some(conversation_entry::Kind::Message(m)) => {
                current = Some(m.text.clone());
            }
            Some(_) => {
                current = None;
            }
            None => {}
        }
    }
    current
}

fn draft_matches_returned(returned: &str, terminal_draft: &str) -> bool {
    let returned = returned.trim();
    let terminal_draft = terminal_draft.trim();
    if returned.is_empty() || terminal_draft.is_empty() {
        return false;
    }
    if returned == terminal_draft {
        return true;
    }
    let mut a = returned.split_whitespace();
    let mut b = terminal_draft.split_whitespace();
    loop {
        match (a.next(), b.next()) {
            (Some(x), Some(y)) if x == y => {}
            (None, None) => return true,
            _ => return false,
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
async fn send_chat_message_to_terminal(
    service: &Conversations,
    caller: &ConversationCaller,
    sub_id: u64,
    reference: &TerminalRef,
    adapter: Option<Arc<dyn ChatAdapter>>,
    internal_tx: &mpsc::UnboundedSender<InternalEvent>,
    stopped_returned_draft_by_sub: &Arc<StdMutex<HashMap<u64, String>>>,
    last_sent_text_by_sub: &Arc<StdMutex<HashMap<u64, String>>>,
    text: String,
    replace_draft: bool,
) -> Result<(), SendError> {
    if !caller_may_control(service, caller) {
        return Err(SendError::Reason(SendFailureReason::Forbidden));
    }
    let adapter = match adapter {
        Some(adapter) => Some(adapter),
        None => match service.terminal.resolve_terminal_facts(reference).await {
            Some(facts) => facts
                .app
                .as_deref()
                .and_then(|app| service.chat_adapters.get(app)),
            None => None,
        },
    };
    let mut clear_draft_lines: Option<usize> = None;
    if let Some(ref adapter) = adapter
        && adapter.checks_screen_before_send()
    {
        let screen_text = service
            .terminal
            .read_terminal_text(reference)
            .await
            .ok_or(SendError::Reason(SendFailureReason::Unavailable))?;
        match adapter.detect_screen(&screen_text) {
            ScreenState::Ready => {
                let _ = internal_tx.send(InternalEvent::ScreenState {
                    id: sub_id,
                    state: ScreenState::Ready,
                    blocked_at_ms: None,
                });
                match adapter.read_input_draft(&screen_text) {
                    Some(draft) if !draft.trim().is_empty() => {
                        let matched_returned = {
                            let mut guard = stopped_returned_draft_by_sub.lock_unpoisoned();
                            let matches = guard
                                .get(&sub_id)
                                .is_some_and(|returned| draft_matches_returned(returned, &draft));
                            if matches {
                                guard.remove(&sub_id);
                            }
                            matches
                        };
                        if matched_returned || replace_draft {
                            if !matched_returned {
                                stopped_returned_draft_by_sub
                                    .lock_unpoisoned()
                                    .remove(&sub_id);
                            }
                            clear_draft_lines = Some(
                                draft
                                    .lines()
                                    .count()
                                    .clamp(1, STOPPED_RETURNED_DRAFT_CLEAR_LINES_MAX),
                            );
                        } else {
                            return Err(SendError::HasDraft(draft));
                        }
                    }
                    _ => {
                        stopped_returned_draft_by_sub
                            .lock_unpoisoned()
                            .remove(&sub_id);
                    }
                }
            }
            ScreenState::NeedsTerminal { reason } => {
                let _ = internal_tx.send(InternalEvent::ScreenState {
                    id: sub_id,
                    state: ScreenState::NeedsTerminal { reason },
                    blocked_at_ms: None,
                });
                return Err(SendError::Reason(SendFailureReason::Blocked));
            }
            ScreenState::RecognizedPrompt => {
                return Err(SendError::Reason(SendFailureReason::Blocked));
            }
            ScreenState::PendingPermission(entry) => {
                let _ = internal_tx.send(InternalEvent::ScreenState {
                    id: sub_id,
                    state: ScreenState::PendingPermission(entry),
                    blocked_at_ms: None,
                });
                return Err(SendError::Reason(SendFailureReason::Blocked));
            }
        }
    }
    let sent_text = text.clone();
    match service
        .terminal
        .send_chat_message(reference, text, clear_draft_lines)
        .await
    {
        Ok(()) => {
            last_sent_text_by_sub
                .lock_unpoisoned()
                .insert(sub_id, sent_text);
            service
                .inbox
                .credit_chat_handler(reference, service.access.holder(caller.session_id()));
            Ok(())
        }
        Err(reason) => Err(SendError::Reason(reason)),
    }
}

async fn stop_agent_turn_in_terminal(
    service: &Conversations,
    caller: &ConversationCaller,
    reference: &TerminalRef,
    action: StopAction,
) -> Result<(), StopFailureReason> {
    if !caller_may_control(service, caller) {
        return Err(StopFailureReason::Forbidden);
    }
    match action {
        StopAction::Interrupt => service.terminal.stop_turn(reference).await,
        StopAction::Keys(keys) => service.terminal.send_stop_keys(reference, keys).await,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ScreenPermissionFingerprint {
    question: String,
    command: Option<String>,
    options: Vec<(String, String)>,
    escape: Option<String>,
}

impl ScreenPermissionFingerprint {
    fn from_entry(entry: &PermissionEntry) -> Self {
        Self {
            question: entry.question.clone(),
            command: entry.command.clone(),
            options: entry
                .options
                .iter()
                .map(|o| (o.key.clone(), o.text.clone()))
                .collect(),
            escape: entry.escape.clone(),
        }
    }

    /// The name that clients give this question in `ReplyInbox`: `promptIdentity` in
    /// `contexts/conversations/src/display/chat-permission.ts`, for a question read from a screen. Both
    /// sides test the same example.
    fn question_name(&self) -> String {
        let lines = self.command.as_ref().map(|command| {
            command
                .split('\n')
                .enumerate()
                .map(|(index, line)| format!("{}{line}", if index == 0 { "$ " } else { "  " }))
                .collect::<Vec<_>>()
        });
        let options: Vec<_> = self
            .options
            .iter()
            .map(|(key, text)| (key.as_str(), text.as_str()))
            .chain(self.escape.as_deref().map(|text| ("esc", text)))
            .map(|(key, text)| serde_json::json!({ "key": key, "text": text }))
            .collect();
        serde_json::json!([lines, self.question, options, null]).to_string()
    }
}

#[derive(Debug, Clone)]
struct ActiveScreenPermission {
    entry_id: String,
    fingerprint: ScreenPermissionFingerprint,
    allowed_keys: Vec<String>,
    detected_at_ms: u64,
    answered: bool,
}

fn allowed_keys_for_permission(entry: &PermissionEntry) -> Vec<String> {
    let mut keys: Vec<String> = entry.options.iter().map(|o| o.key.clone()).collect();
    if !keys.iter().any(|k| k == "enter") {
        keys.push("enter".to_owned());
    }
    if entry.escape.is_some() && !keys.iter().any(|k| k == "esc") {
        keys.push("esc".to_owned());
    }
    keys
}

struct ScreenMonitorHandle {
    cancel: CancellationToken,
}

impl ScreenMonitorHandle {
    fn stop(self) {
        self.cancel.cancel();
    }
}

async fn run_screen_monitor(
    id: u64,
    reference: TerminalRef,
    adapter: Arc<dyn ChatAdapter>,
    service: Conversations,
    internal_tx: mpsc::UnboundedSender<InternalEvent>,
    cancel: CancellationToken,
) {
    let mut ticker = tokio::time::interval(SCREEN_MONITOR_POLL_INTERVAL);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            () = cancel.cancelled() => return,
            _ = ticker.tick() => {}
        }
        if cancel.is_cancelled() {
            return;
        }
        if service
            .terminal
            .live_core_session(&reference)
            .await
            .is_none()
        {
            continue;
        }
        let Some(screen_text) = service.terminal.read_terminal_text(&reference).await else {
            continue;
        };
        if cancel.is_cancelled() {
            return;
        }
        let mut screen_state = adapter.detect_screen(&screen_text);
        let terminal_status = if matches!(
            screen_state,
            ScreenState::PendingPermission(_)
                | ScreenState::NeedsTerminal {
                    reason: NeedsTerminalReason::UnrecognizedPrompt
                }
        ) {
            service.terminal.terminal_status(&reference).await
        } else {
            None
        };
        // While an agent is actively mid-turn (thinking/streaming/running tools), its TUI may
        // temporarily hide the prompt box or display a working spinner ("esc to cancel"). Never
        // flash a generic "unrecognized prompt" banner during normal Working activity; explicit
        // dialogs (trust, update, picker, sign-in, permission boxes) still surface immediately.
        if matches!(
            screen_state,
            ScreenState::NeedsTerminal {
                reason: NeedsTerminalReason::UnrecognizedPrompt
            }
        ) && terminal_status
            .as_ref()
            .and_then(|term| term.state.as_ref())
            .is_some_and(|s| *s == AgentStatusState::Working)
        {
            screen_state = ScreenState::Ready;
        }
        let blocked_at_ms = if matches!(screen_state, ScreenState::PendingPermission(_)) {
            terminal_status
                .filter(|term| {
                    term.state
                        .as_ref()
                        .is_some_and(|s| *s == AgentStatusState::Blocked)
                })
                .and_then(|term| term.status_ms)
        } else {
            None
        };
        if cancel.is_cancelled() {
            return;
        }
        if internal_tx
            .send(InternalEvent::ScreenState {
                id,
                state: screen_state,
                blocked_at_ms,
            })
            .is_err()
        {
            return;
        }
    }
}

fn publish_needs_terminal(
    needs_terminal_by_sub: &mut HashMap<u64, Option<NeedsTerminalReason>>,
    out_tx: &mpsc::UnboundedSender<ChannelResponse>,
    id: u64,
    next: Option<NeedsTerminalReason>,
) {
    let prev = needs_terminal_by_sub.get(&id).copied().flatten();
    if prev == next {
        return;
    }
    needs_terminal_by_sub.insert(id, next);
    let _ = out_tx.send(ChannelResponse {
        id,
        payload: Some(channel_response::Payload::NeedsTerminal(
            NeedsTerminalEvent {
                active: next.is_some(),
                reason: next.map(|r| r as i32),
            },
        )),
    });
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
async fn run_channel_coordinator(
    mut in_rx: mpsc::UnboundedReceiver<ChannelRequest>,
    ctx: RpcContext,
    service: Conversations,
    caller: ConversationCaller,
    writer_closed_rx: &mut watch::Receiver<bool>,
    out_tx: mpsc::UnboundedSender<ChannelResponse>,
    tasks: TaskTracker,
    cancel: CancellationToken,
) {
    let (internal_tx, mut internal_rx) = mpsc::unbounded_channel::<InternalEvent>();
    let mut openings: HashMap<u64, OpeningHandle> = HashMap::new();
    let mut not_started_adapters: HashMap<u64, Arc<dyn ChatAdapter>> = HashMap::new();
    let mut feeds: HashMap<u64, ActiveFeed> = HashMap::new();
    let mut references: HashMap<u64, TerminalRef> = HashMap::new();
    let mut screen_monitors: HashMap<u64, ScreenMonitorHandle> = HashMap::new();
    let mut needs_terminal_by_sub: HashMap<u64, Option<NeedsTerminalReason>> = HashMap::new();
    let asked_by_sub: Arc<StdMutex<HashMap<u64, OpenQuestion>>> =
        Arc::new(StdMutex::new(HashMap::new()));
    let screen_permissions_by_sub: Arc<StdMutex<HashMap<u64, ActiveScreenPermission>>> =
        Arc::new(StdMutex::new(HashMap::new()));
    let mut next_screen_permission_id: u64 = 0;
    let last_unanswered_user_by_sub: Arc<StdMutex<HashMap<u64, String>>> =
        Arc::new(StdMutex::new(HashMap::new()));
    let last_sent_text_by_sub: Arc<StdMutex<HashMap<u64, String>>> =
        Arc::new(StdMutex::new(HashMap::new()));
    let stopped_returned_draft_by_sub: Arc<StdMutex<HashMap<u64, String>>> =
        Arc::new(StdMutex::new(HashMap::new()));

    let save_service = service.clone();
    let save_caller = caller.clone();
    let save_fn: SaveImageFn = Arc::new(move |reference, media_type, bytes, cancel_rx| {
        let service = save_service.clone();
        let caller = save_caller.clone();
        Box::pin(async move {
            if !caller_may_control(&service, &caller) {
                return Err(ImageFailureReason::Forbidden);
            }
            if terminal_image_extension(&media_type).is_none() {
                return Err(ImageFailureReason::Invalid);
            }
            service
                .terminal
                .save_terminal_image(&reference, &media_type, &bytes, cancel_rx)
                .await
        })
    });
    let mut uploads = ChatImageUploads::new(out_tx.clone(), Some(save_fn));

    loop {
        tokio::select! {
            biased;
            () = ctx.cancelled() => {
                if ctx.is_revoked() {
                    let _ = out_tx.send(ChannelResponse {
                        id: 0,
                        payload: Some(channel_response::Payload::End(EndEvent {
                            reason: ChannelEndReason::AccessRevoked as i32,
                        })),
                    });
                }
                break;
            }
            _ = writer_closed_rx.wait_for(|&v| v) => break,
            Some(internal) = internal_rx.recv() => {
                match internal {
                    InternalEvent::NotStarted { id, adapter } => {
                        if openings.contains_key(&id) {
                            not_started_adapters.insert(id, Arc::clone(&adapter));
                            if !screen_monitors.contains_key(&id)
                                && adapter.checks_screen_before_send()
                                && let Some(reference) = references.get(&id).cloned()
                            {
                                let token = cancel.child_token();
                                let monitor_token = token.clone();
                                tasks.spawn(run_screen_monitor(
                                    id,
                                    reference,
                                    adapter,
                                    service.clone(),
                                    internal_tx.clone(),
                                    monitor_token,
                                ));
                                screen_monitors.insert(id, ScreenMonitorHandle { cancel: token });
                            }
                        }
                    }
                    InternalEvent::OpenFinished { id } => {
                        openings.remove(&id);
                        not_started_adapters.remove(&id);
                        if !feeds.contains_key(&id) {
                            references.remove(&id);
                            if let Some(monitor) = screen_monitors.remove(&id) {
                                monitor.stop();
                            }
                            needs_terminal_by_sub.remove(&id);
                            screen_permissions_by_sub.lock_unpoisoned().remove(&id);
                            last_unanswered_user_by_sub.lock_unpoisoned().remove(&id);
                            last_sent_text_by_sub.lock_unpoisoned().remove(&id);
                            stopped_returned_draft_by_sub.lock_unpoisoned().remove(&id);
                        }
                    }
                    InternalEvent::FeedOpened { id, adapter, mut feed } => {
                        not_started_adapters.remove(&id);
                        if openings.remove(&id).is_none() {
                            feed.stop();
                            continue;
                        }
                        let initial_config = std::mem::take(&mut feed.initial_config);
                        let config_follows = !initial_config.is_empty();
                        let initial_entries = std::mem::take(&mut feed.initial_entries);
                        {
                            let mut guard = asked_by_sub.lock_unpoisoned();
                            if let Some(q) = adapter.detect_open_question(None, &initial_entries) {
                                guard.insert(id, q);
                            } else {
                                guard.remove(&id);
                            }
                        }
                        {
                            let mut guard = last_unanswered_user_by_sub.lock_unpoisoned();
                            if let Some(text) = update_last_unanswered_user(None, &initial_entries) {
                                guard.insert(id, text);
                            } else {
                                guard.remove(&id);
                            }
                        }
                        #[expect(
                            deprecated,
                            reason = "sets retired `refuses_images` (ADR-0086)"
                        )]
                        let opened = OpenedEvent {
                            conversation_id: feed.conversation_id.clone(),
                            entries: initial_entries,
                            more: feed.initial_more,
                            refuses_images: false,
                            cursor: None,
                            from: None,
                            config_follows,
                        };
                        let monitor_adapter = Arc::clone(&adapter);
                        feeds.insert(id, ActiveFeed { adapter, feed });
                        let _ = out_tx.send(ChannelResponse {
                            id,
                            payload: Some(channel_response::Payload::Opened(opened)),
                        });
                        if config_follows {
                            let _ = out_tx.send(ChannelResponse {
                                id,
                                payload: Some(channel_response::Payload::Config(ConfigEvent {
                                    options: initial_config,
                                })),
                            });
                        }
                        if let Some(Some(reason)) = needs_terminal_by_sub.get(&id).copied() {
                            let _ = out_tx.send(ChannelResponse {
                                id,
                                payload: Some(channel_response::Payload::NeedsTerminal(
                                    NeedsTerminalEvent {
                                        active: true,
                                        reason: Some(reason as i32),
                                    },
                                )),
                            });
                        }
                        if !screen_monitors.contains_key(&id)
                            && monitor_adapter.checks_screen_before_send()
                            && let Some(reference) = references.get(&id).cloned()
                        {
                            let token = cancel.child_token();
                            let monitor_token = token.clone();
                            tasks.spawn(run_screen_monitor(
                                id,
                                reference,
                                monitor_adapter,
                                service.clone(),
                                internal_tx.clone(),
                                monitor_token,
                            ));
                            screen_monitors.insert(id, ScreenMonitorHandle { cancel: token });
                        }
                    }
                    InternalEvent::ScreenState {
                        id,
                        state: screen_state,
                        blocked_at_ms,
                    } => {
                        if feeds.contains_key(&id) || openings.contains_key(&id) {
                            match screen_state {
                                ScreenState::NeedsTerminal { reason } => {
                                    publish_needs_terminal(
                                        &mut needs_terminal_by_sub,
                                        &out_tx,
                                        id,
                                        Some(reason),
                                    );
                                    screen_permissions_by_sub.lock_unpoisoned().remove(&id);
                                }
                                ScreenState::Ready | ScreenState::RecognizedPrompt => {
                                    publish_needs_terminal(
                                        &mut needs_terminal_by_sub,
                                        &out_tx,
                                        id,
                                        None,
                                    );
                                    screen_permissions_by_sub.lock_unpoisoned().remove(&id);
                                }
                                ScreenState::PendingPermission(mut entry) => {
                                    publish_needs_terminal(
                                        &mut needs_terminal_by_sub,
                                        &out_tx,
                                        id,
                                        None,
                                    );
                                    if feeds.contains_key(&id) {
                                        let fingerprint =
                                            ScreenPermissionFingerprint::from_entry(&entry);
                                        let already_active = screen_permissions_by_sub
                                            .lock_unpoisoned()
                                            .get(&id)
                                            .is_some_and(|cur| cur.fingerprint == fingerprint);
                                        if !already_active {
                                            next_screen_permission_id =
                                                next_screen_permission_id.saturating_add(1);
                                            let entry_id = format!(
                                                "screen-permission-{next_screen_permission_id}"
                                            );
                                            let now_ms = u64::try_from(SystemClock.now().0)
                                                .unwrap_or(0);
                                            let at_ms = blocked_at_ms
                                                .and_then(|v| i64::try_from(v).ok())
                                                .unwrap_or_else(|| SystemClock.now().0);
                                            entry.id.clone_from(&entry_id);
                                            entry.tool_use_id.clone_from(&entry_id);
                                            entry.at = Some(format_unix_ms_iso(at_ms));
                                            let allowed_keys =
                                                allowed_keys_for_permission(&entry);
                                            screen_permissions_by_sub
                                                .lock_unpoisoned()
                                                .insert(
                                                    id,
                                                    ActiveScreenPermission {
                                                        entry_id,
                                                        fingerprint,
                                                        allowed_keys,
                                                        detected_at_ms: now_ms,
                                                        answered: false,
                                                    },
                                                );
                                            let conv_entry = ConversationEntry {
                                                kind: Some(conversation_entry::Kind::Permission(
                                                    *entry,
                                                )),
                                            };
                                            let _ = out_tx.send(ChannelResponse {
                                                id,
                                                payload: Some(channel_response::Payload::Entries(
                                                    EntriesEvent {
                                                        entries: vec![conv_entry],
                                                        cursor: None,
                                                        from: None,
                                                    },
                                                )),
                                            });
                                        }
                                    }
                                }
                            }
                        }
                    }
                    InternalEvent::Feed { id, event } => {
                        let Some(active) = feeds.get_mut(&id) else {
                            continue;
                        };
                        let adapter = Arc::clone(&active.adapter);
                        match event {
                            FeedEvent::Entries(entries) => {
                                {
                                    let mut guard = asked_by_sub.lock_unpoisoned();
                                    let prev = guard.remove(&id);
                                    if let Some(next) = adapter.detect_open_question(prev, &entries) {
                                        guard.insert(id, next);
                                    }
                                }
                                let cleared_user = {
                                    let mut guard = last_unanswered_user_by_sub.lock_unpoisoned();
                                    let prev = guard.remove(&id);
                                    if let Some(next) = update_last_unanswered_user(prev, &entries) {
                                        guard.insert(id, next);
                                        false
                                    } else {
                                        true
                                    }
                                };
                                if cleared_user {
                                    last_sent_text_by_sub.lock_unpoisoned().remove(&id);
                                }
                                for chunk in chunk_within_budget(&entries, FRAME_ENTRIES_BUDGET) {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::Entries(
                                            EntriesEvent {
                                                entries: chunk,
                                                cursor: None,
                                                from: None,
                                            },
                                        )),
                                    });
                                }
                            }
                            FeedEvent::Config(options) => {
                                let _ = out_tx.send(ChannelResponse {
                                    id,
                                    payload: Some(channel_response::Payload::Config(ConfigEvent {
                                        options,
                                    })),
                                });
                            }
                            FeedEvent::Reopened {
                                conversation_id,
                                history,
                                latest_count,
                                initial_config,
                            } => {
                                let (entries, more) =
                                    active.feed.reopen(conversation_id.clone(), history, latest_count);
                                {
                                    let mut guard = asked_by_sub.lock_unpoisoned();
                                    if let Some(q) = adapter.detect_open_question(None, &entries) {
                                        guard.insert(id, q);
                                    } else {
                                        guard.remove(&id);
                                    }
                                }
                                let config_follows = !initial_config.is_empty();
                                screen_permissions_by_sub.lock_unpoisoned().remove(&id);
                                {
                                    let mut guard = last_unanswered_user_by_sub.lock_unpoisoned();
                                    if let Some(text) = update_last_unanswered_user(None, &entries) {
                                        guard.insert(id, text);
                                    } else {
                                        guard.remove(&id);
                                    }
                                }
                                last_sent_text_by_sub.lock_unpoisoned().remove(&id);
                                stopped_returned_draft_by_sub.lock_unpoisoned().remove(&id);
                                #[expect(
                                    deprecated,
                                    reason = "sets retired `refuses_images` (ADR-0086)"
                                )]
                                let opened = OpenedEvent {
                                    conversation_id,
                                    entries,
                                    more,
                                    refuses_images: false,
                                    cursor: None,
                                    from: None,
                                    config_follows,
                                };
                                let _ = out_tx.send(ChannelResponse {
                                    id,
                                    payload: Some(channel_response::Payload::Opened(opened)),
                                });
                                if config_follows {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::Config(
                                            ConfigEvent {
                                                options: initial_config,
                                            },
                                        )),
                                    });
                                }
                            }
                            FeedEvent::Unreadable => {
                                if let Some(mut active) = feeds.remove(&id) {
                                    active.feed.stop();
                                }
                                if let Some(monitor) = screen_monitors.remove(&id) {
                                    monitor.stop();
                                }
                                needs_terminal_by_sub.remove(&id);
                                asked_by_sub.lock_unpoisoned().remove(&id);
                                screen_permissions_by_sub.lock_unpoisoned().remove(&id);
                                last_unanswered_user_by_sub.lock_unpoisoned().remove(&id);
                                last_sent_text_by_sub.lock_unpoisoned().remove(&id);
                                stopped_returned_draft_by_sub.lock_unpoisoned().remove(&id);
                                references.remove(&id);
                                uploads.drop_subscription(id);
                                send_unavailable(&out_tx, id, UnavailableReason::UnreadableTranscript);
                            }
                        }
                    }
                }
            }
            incoming = in_rx.recv() => {
                match incoming {
                    Some(msg) => {
                        if msg.id == 0 {
                            let _ = out_tx.send(ChannelResponse {
                                id: 0,
                                payload: Some(channel_response::Payload::End(EndEvent {
                                    reason: ChannelEndReason::ProtocolError as i32,
                                })),
                            });
                            break;
                        }
                        let Some(payload) = msg.payload else {
                            let _ = out_tx.send(ChannelResponse {
                                id: 0,
                                payload: Some(channel_response::Payload::End(EndEvent {
                                    reason: ChannelEndReason::ProtocolError as i32,
                                })),
                            });
                            break;
                        };
                        let id = msg.id;
                        match payload {
                            channel_request::Payload::Open(open_req) => {
                                if openings.contains_key(&id)
                                    || feeds.contains_key(&id)
                                    || openings.len() + feeds.len()
                                        >= CONVERSATIONS_MAX_SUBSCRIPTIONS
                                {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::Error(
                                            ErrorEvent {
                                                code: ChannelErrorCode::LimitExceeded as i32,
                                            },
                                        )),
                                    });
                                    continue;
                                }
                                let Some(reference) = open_req.reference else {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::Error(
                                            ErrorEvent {
                                                code: ChannelErrorCode::InvalidRequest as i32,
                                            },
                                        )),
                                    });
                                    continue;
                                };
                                references.insert(id, reference.clone());
                                let (cancel_tx, cancel_rx) = watch::channel(false);
                                let cfg = OpenTaskConfig {
                                    id,
                                    reference,
                                    service: service.clone(),
                                    out_tx: out_tx.clone(),
                                    internal_tx: internal_tx.clone(),
                                    cancel_rx,
                                    tasks: tasks.clone(),
                                    channel_cancel: cancel.clone(),
                                };
                                let task = tasks.spawn(run_open_subscription(cfg));
                                openings.insert(id, OpeningHandle { cancel_tx, task });
                            }
                            channel_request::Payload::Close(_) => {
                                if let Some(handle) = openings.remove(&id) {
                                    handle.stop();
                                }
                                not_started_adapters.remove(&id);
                                if let Some(mut active) = feeds.remove(&id) {
                                    active.feed.stop();
                                }
                                if let Some(monitor) = screen_monitors.remove(&id) {
                                    monitor.stop();
                                }
                                needs_terminal_by_sub.remove(&id);
                                asked_by_sub.lock_unpoisoned().remove(&id);
                                screen_permissions_by_sub.lock_unpoisoned().remove(&id);
                                last_unanswered_user_by_sub.lock_unpoisoned().remove(&id);
                                last_sent_text_by_sub.lock_unpoisoned().remove(&id);
                                stopped_returned_draft_by_sub.lock_unpoisoned().remove(&id);
                                references.remove(&id);
                                uploads.drop_subscription(id);
                            }
                            channel_request::Payload::Send(send_req) => {
                                let seq = send_req.seq;
                                if !is_valid_conversation_message_text(&send_req.text) {
                                    let _ = out_tx.send(ChannelResponse {
                                        id: 0,
                                        payload: Some(channel_response::Payload::End(EndEvent {
                                            reason: ChannelEndReason::ProtocolError as i32,
                                        })),
                                    });
                                    break;
                                }
                                let Some(reference) = references.get(&id).cloned() else {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::SendFailed(
                                            SendFailedEvent {
                                                seq,
                                                reason: SendFailureReason::NotOpen as i32,
                                                draft: None,
                                            },
                                        )),
                                    });
                                    continue;
                                };
                                let known_adapter = feeds
                                    .get(&id)
                                    .map(|active| Arc::clone(&active.adapter));
                                let svc = service.clone();
                                let cl = caller.clone();
                                let tx = out_tx.clone();
                                let int_tx = internal_tx.clone();
                                let stopped_map = Arc::clone(&stopped_returned_draft_by_sub);
                                let last_sent_map = Arc::clone(&last_sent_text_by_sub);
                                let replace_draft = send_req.replace_draft;
                                tasks.spawn(async move {
                                    let outcome = send_chat_message_to_terminal(
                                        &svc,
                                        &cl,
                                        id,
                                        &reference,
                                        known_adapter,
                                        &int_tx,
                                        &stopped_map,
                                        &last_sent_map,
                                        send_req.text,
                                        replace_draft,
                                    )
                                    .await;
                                    let payload = match outcome {
                                        Ok(()) => channel_response::Payload::Sent(SentEvent { seq }),
                                        Err(SendError::Reason(reason)) => {
                                            channel_response::Payload::SendFailed(SendFailedEvent {
                                                seq,
                                                reason: reason as i32,
                                                draft: None,
                                            })
                                        }
                                        Err(SendError::HasDraft(draft)) => {
                                            channel_response::Payload::SendFailed(SendFailedEvent {
                                                seq,
                                                reason: SendFailureReason::HasDraft as i32,
                                                draft: Some(draft),
                                            })
                                        }
                                    };
                                    let _ = tx.send(ChannelResponse {
                                        id,
                                        payload: Some(payload),
                                    });
                                });
                            }
                            channel_request::Payload::Stop(stop_req) => {
                                let seq = stop_req.seq;
                                let Some(reference) = references.get(&id).cloned() else {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::StopFailed(
                                            StopFailedEvent {
                                                seq,
                                                reason: StopFailureReason::NotOpen as i32,
                                            },
                                        )),
                                    });
                                    continue;
                                };
                                let known_adapter = feeds
                                    .get(&id)
                                    .map(|active| Arc::clone(&active.adapter));
                                let svc = service.clone();
                                let cl = caller.clone();
                                let tx = out_tx.clone();
                                let unanswered_map = Arc::clone(&last_unanswered_user_by_sub);
                                let last_sent_map = Arc::clone(&last_sent_text_by_sub);
                                let stopped_map = Arc::clone(&stopped_returned_draft_by_sub);
                                tasks.spawn(async move {
                                    let adapter = match known_adapter {
                                        Some(adapter) => Some(adapter),
                                        None => match svc.terminal.resolve_terminal_facts(&reference).await {
                                            Some(facts) => facts
                                                .app
                                                .as_deref()
                                                .and_then(|app| svc.chat_adapters.get(app)),
                                            None => None,
                                        },
                                    };
                                    let action = adapter
                                        .as_ref()
                                        .map_or(StopAction::Interrupt, |a| a.stop_action());
                                    let hands_back =
                                        adapter.as_ref().is_some_and(|a| a.hands_back());
                                    let outcome = stop_agent_turn_in_terminal(
                                        &svc, &cl, &reference, action,
                                    )
                                    .await;
                                    let payload = match outcome {
                                        Ok(()) => {
                                            if hands_back {
                                                let returned = unanswered_map
                                                    .lock_unpoisoned()
                                                    .get(&id)
                                                    .cloned()
                                                    .or_else(|| {
                                                        last_sent_map
                                                            .lock_unpoisoned()
                                                            .get(&id)
                                                            .cloned()
                                                    });
                                                if let Some(text) = returned {
                                                    stopped_map
                                                        .lock_unpoisoned()
                                                        .insert(id, text);
                                                }
                                            }
                                            channel_response::Payload::Stopped(StoppedEvent { seq })
                                        }
                                        Err(reason) => channel_response::Payload::StopFailed(
                                            StopFailedEvent {
                                                seq,
                                                reason: reason as i32,
                                            },
                                        ),
                                    };
                                    let _ = tx.send(ChannelResponse {
                                        id,
                                        payload: Some(payload),
                                    });
                                });
                            }
                            channel_request::Payload::Commands(cmd_req) => {
                                let seq = cmd_req.seq;
                                let reference = references.get(&id).cloned();
                                let svc = service.clone();
                                let paths = service.config.adapter_paths();
                                let tx = out_tx.clone();
                                tasks.spawn(async move {
                                    let commands = match reference {
                                        Some(ref r) => match svc.terminal.resolve_terminal_facts(r).await {
                                            Some(facts) if !facts.remote_machine => {
                                                match facts
                                                    .app
                                                    .as_deref()
                                                    .and_then(|app| svc.chat_adapters.get(app))
                                                {
                                                    Some(adapter) => {
                                                        adapter.commands(&facts, &paths).await
                                                    }
                                                    None => Vec::new(),
                                                }
                                            }
                                            _ => Vec::new(),
                                        },
                                        None => Vec::new(),
                                    };
                                    let _ = tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::Commands(
                                            CommandsEvent { seq, commands },
                                        )),
                                    });
                                });
                            }
                            channel_request::Payload::SetConfig(cfg_req) => {
                                let seq = cfg_req.seq;
                                let adapter = feeds
                                    .get(&id)
                                    .map(|active| Arc::clone(&active.adapter))
                                    .or_else(|| not_started_adapters.get(&id).cloned());
                                let (Some(reference), Some(adapter)) =
                                    (references.get(&id).cloned(), adapter)
                                else {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::ConfigFailed(
                                            ConfigFailedEvent {
                                                seq,
                                                reason: ConfigFailureReason::NotOpen as i32,
                                            },
                                        )),
                                    });
                                    continue;
                                };
                                if !adapter.supports_config() {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::ConfigFailed(
                                            ConfigFailedEvent {
                                                seq,
                                                reason: ConfigFailureReason::Unavailable as i32,
                                            },
                                        )),
                                    });
                                    continue;
                                }
                                let svc = service.clone();
                                let cl = caller.clone();
                                let tx = out_tx.clone();
                                let int_tx = internal_tx.clone();
                                tasks.spawn(async move {
                                    let outcome = if !caller_may_control(&svc, &cl) {
                                        Err(ConfigFailureReason::Forbidden)
                                    } else if let Some(session) =
                                        svc.terminal.live_core_session(&reference).await
                                    {
                                        let screen_ok = if adapter.checks_screen_before_send() {
                                            match svc.terminal.read_terminal_text(&reference).await {
                                                Some(screen_text) => {
                                                    match adapter.detect_screen(&screen_text) {
                                                        ScreenState::Ready => {
                                                            let _ = int_tx.send(
                                                                InternalEvent::ScreenState {
                                                                    id,
                                                                    state: ScreenState::Ready,
                                                                    blocked_at_ms: None,
                                                                },
                                                            );
                                                            if adapter
                                                                .read_input_draft(&screen_text)
                                                                .is_some_and(|draft| {
                                                                    !draft.trim().is_empty()
                                                                })
                                                            {
                                                                Err(ConfigFailureReason::Unavailable)
                                                            } else {
                                                                Ok(())
                                                            }
                                                        }
                                                        ScreenState::NeedsTerminal { reason } => {
                                                            let _ = int_tx.send(
                                                                InternalEvent::ScreenState {
                                                                    id,
                                                                    state: ScreenState::NeedsTerminal {
                                                                        reason,
                                                                    },
                                                                    blocked_at_ms: None,
                                                                },
                                                            );
                                                            Err(ConfigFailureReason::Unavailable)
                                                        }
                                                        ScreenState::RecognizedPrompt => {
                                                            Err(ConfigFailureReason::Unavailable)
                                                        }
                                                        ScreenState::PendingPermission(entry) => {
                                                            let _ = int_tx.send(
                                                                InternalEvent::ScreenState {
                                                                    id,
                                                                    state:
                                                                        ScreenState::PendingPermission(
                                                                            entry,
                                                                        ),
                                                                    blocked_at_ms: None,
                                                                },
                                                            );
                                                            Err(ConfigFailureReason::Unavailable)
                                                        }
                                                    }
                                                }
                                                None => Err(ConfigFailureReason::Unavailable),
                                            }
                                        } else {
                                            Ok(())
                                        };
                                        match screen_ok {
                                            Ok(()) => {
                                                adapter
                                                    .set_config(
                                                        &session,
                                                        &reference.terminal_id,
                                                        &cfg_req.config_id,
                                                        &cfg_req.value,
                                                    )
                                                    .await
                                            }
                                            Err(err) => Err(err),
                                        }
                                    } else {
                                        Err(ConfigFailureReason::Unavailable)
                                    };
                                    let payload = match outcome {
                                        Ok(()) => {
                                            channel_response::Payload::ConfigSet(ConfigSetEvent {
                                                seq,
                                            })
                                        }
                                        Err(reason) => channel_response::Payload::ConfigFailed(
                                            ConfigFailedEvent {
                                                seq,
                                                reason: reason as i32,
                                            },
                                        ),
                                    };
                                    let _ = tx.send(ChannelResponse {
                                        id,
                                        payload: Some(payload),
                                    });
                                });
                            }
                            channel_request::Payload::Image(slice) => {
                                uploads.receive(id, &slice, references.get(&id).cloned());
                            }
                            channel_request::Payload::ImageCancel(cancel) => {
                                uploads.cancel(id, cancel.seq);
                            }
                            channel_request::Payload::Older(older_req) => {
                                let (entries, more) = feeds
                                    .get_mut(&id).map_or_else(|| (Vec::new(), false), |active| active.feed.older(CONVERSATIONS_OLDER_PAGE_COUNT));
                                let _ = out_tx.send(ChannelResponse {
                                    id,
                                    payload: Some(channel_response::Payload::Older(OlderEvent {
                                        seq: older_req.seq,
                                        entries,
                                        more,
                                    })),
                                });
                            }
                            channel_request::Payload::Suggestion(sugg_req) => {
                                let seq = sugg_req.seq;
                                let target = feeds.get(&id).and_then(|active| {
                                    references
                                        .get(&id)
                                        .cloned()
                                        .map(|r| (r, Arc::clone(&active.adapter)))
                                });
                                let svc = service.clone();
                                let tx = out_tx.clone();
                                tasks.spawn(async move {
                                    let text = match target {
                                        Some((ref r, ref adapter)) => {
                                            read_terminal_suggestion(&svc.terminal, r, adapter).await
                                        }
                                        None => None,
                                    };
                                    let _ = tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::Suggestion(
                                            SuggestionEvent { seq, text },
                                        )),
                                    });
                                });
                            }
                            channel_request::Payload::Answer(answer_req) => {
                                enum ScreenAnswerClaim {
                                    Claimed(ActiveScreenPermission),
                                    Stale,
                                    NotScreenPermission,
                                }

                                let seq = answer_req.seq;
                                if answer_req.entry.is_empty()
                                    || answer_req.entry.len() > 256
                                    || !is_valid_answer_keys(&answer_req.keys)
                                {
                                    let _ = out_tx.send(ChannelResponse {
                                        id: 0,
                                        payload: Some(channel_response::Payload::End(EndEvent {
                                            reason: ChannelEndReason::ProtocolError as i32,
                                        })),
                                    });
                                    break;
                                }
                                let Some(reference) = references.get(&id).cloned() else {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::AnswerFailed(
                                            AnswerFailedEvent {
                                                seq,
                                                reason: AnswerFailureReason::NotOpen as i32,
                                            },
                                        )),
                                    });
                                    continue;
                                };
                                if !caller_may_control(&service, &caller) {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::AnswerFailed(
                                            AnswerFailedEvent {
                                                seq,
                                                reason: AnswerFailureReason::Forbidden as i32,
                                            },
                                        )),
                                    });
                                    continue;
                                }
                                // First check whether `answer_req.entry` matches an active
                                // screen-detected permission prompt (ADR-0086, SIGO-1036).
                                let screen_claim = {
                                    let mut guard = screen_permissions_by_sub.lock_unpoisoned();
                                    if let Some(perm) = guard.get_mut(&id)
                                        && perm.entry_id == answer_req.entry
                                    {
                                        let key_allowed = matches!(
                                            answer_req.keys.as_slice(),
                                            [key] if perm.allowed_keys.iter().any(|k| k == key)
                                        );
                                        if perm.answered || !key_allowed {
                                            ScreenAnswerClaim::Stale
                                        } else {
                                            perm.answered = true;
                                            ScreenAnswerClaim::Claimed(perm.clone())
                                        }
                                    } else {
                                        ScreenAnswerClaim::NotScreenPermission
                                    }
                                };
                                match screen_claim {
                                    ScreenAnswerClaim::Claimed(perm) => {
                                        let Some(adapter) = feeds
                                            .get(&id)
                                            .map(|active| Arc::clone(&active.adapter))
                                        else {
                                            let _ = out_tx.send(ChannelResponse {
                                                id,
                                                payload: Some(
                                                    channel_response::Payload::AnswerFailed(
                                                        AnswerFailedEvent {
                                                            seq,
                                                            reason: AnswerFailureReason::Stale
                                                                as i32,
                                                        },
                                                    ),
                                                ),
                                            });
                                            continue;
                                        };
                                        let svc = service.clone();
                                        let cl = caller.clone();
                                        let tx = out_tx.clone();
                                        let int_tx = internal_tx.clone();
                                        let perms_map = Arc::clone(&screen_permissions_by_sub);
                                        let keys = answer_req.keys;
                                        tasks.spawn(async move {
                                            let outcome = answer_screen_permission(
                                                &svc,
                                                &cl,
                                                id,
                                                &reference,
                                                &adapter,
                                                &perm,
                                                &keys,
                                                &perms_map,
                                                &int_tx,
                                            )
                                            .await;
                                            let payload = match outcome {
                                                Ok(()) => channel_response::Payload::Answered(
                                                    AnsweredEvent { seq },
                                                ),
                                                Err(reason) => {
                                                    channel_response::Payload::AnswerFailed(
                                                        AnswerFailedEvent {
                                                            seq,
                                                            reason: reason as i32,
                                                        },
                                                    )
                                                }
                                            };
                                            let _ = tx.send(ChannelResponse {
                                                id,
                                                payload: Some(payload),
                                            });
                                        });
                                        continue;
                                    }
                                    ScreenAnswerClaim::Stale => {
                                        let _ = out_tx.send(ChannelResponse {
                                            id,
                                            payload: Some(
                                                channel_response::Payload::AnswerFailed(
                                                    AnswerFailedEvent {
                                                        seq,
                                                        reason: AnswerFailureReason::Stale as i32,
                                                    },
                                                ),
                                            ),
                                        });
                                        continue;
                                    }
                                    ScreenAnswerClaim::NotScreenPermission => {}
                                }
                                let current_asked = asked_by_sub
                                    .lock_unpoisoned()
                                    .get(&id)
                                    .cloned();
                                let Some((asked, adapter)) = current_asked
                                    .filter(|a| a.entry_id == answer_req.entry)
                                    .and_then(|a| {
                                        feeds
                                            .get(&id)
                                            .map(|active| (a, Arc::clone(&active.adapter)))
                                    })
                                else {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::AnswerFailed(
                                            AnswerFailedEvent {
                                                seq,
                                                reason: AnswerFailureReason::Stale as i32,
                                            },
                                        )),
                                    });
                                    continue;
                                };
                                let svc = service.clone();
                                let cl = caller.clone();
                                let tx = out_tx.clone();
                                let int_tx = internal_tx.clone();
                                let asked_map = Arc::clone(&asked_by_sub);
                                let entry = answer_req.entry;
                                let keys = answer_req.keys;
                                tasks.spawn(async move {
                                    let outcome = answer_open_question(
                                        &svc,
                                        &cl,
                                        id,
                                        &reference,
                                        &adapter,
                                        &entry,
                                        &keys,
                                        asked.at_ms,
                                        &asked_map,
                                        &int_tx,
                                    )
                                    .await;
                                    let payload = match outcome {
                                        Ok(()) => channel_response::Payload::Answered(
                                            AnsweredEvent { seq },
                                        ),
                                        Err(reason) => channel_response::Payload::AnswerFailed(
                                            AnswerFailedEvent {
                                                seq,
                                                reason: reason as i32,
                                            },
                                        ),
                                    };
                                    let _ = tx.send(ChannelResponse {
                                        id,
                                        payload: Some(payload),
                                    });
                                });
                            }
                        }
                    }
                    None => break,
                }
            }
        }
    }

    // Teardown: stop every active watcher, opening poller, screen monitor, and in-flight upload (0 idle wakeups).
    for (_, handle) in openings.drain() {
        handle.stop();
    }
    not_started_adapters.clear();
    for (_, mut active) in feeds.drain() {
        active.feed.stop();
    }
    for (_, monitor) in screen_monitors.drain() {
        monitor.stop();
    }
    needs_terminal_by_sub.clear();
    asked_by_sub.lock_unpoisoned().clear();
    screen_permissions_by_sub.lock_unpoisoned().clear();
    uploads.close_all();
    references.clear();
    cancel.cancel();
    tasks.close();
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
async fn answer_open_question(
    service: &Conversations,
    caller: &ConversationCaller,
    sub_id: u64,
    reference: &TerminalRef,
    adapter: &Arc<dyn ChatAdapter>,
    entry: &str,
    keys: &[String],
    since_ms: Option<u64>,
    asked_by_sub: &Arc<StdMutex<HashMap<u64, OpenQuestion>>>,
    internal_tx: &mpsc::UnboundedSender<InternalEvent>,
) -> Result<(), AnswerFailureReason> {
    if !caller_may_control(service, caller) {
        return Err(AnswerFailureReason::Forbidden);
    }
    if reference.environment_id != service.terminal.environment_id() {
        return Err(AnswerFailureReason::Unavailable);
    }
    let holder = service.access.holder(caller.session_id());
    let Ok(claim) = service.inbox.claim_answer_handler(
        reference,
        holder.clone(),
        since_ms.map(|ms| UnixMs(i64::try_from(ms).unwrap_or(i64::MAX))),
    ) else {
        return Err(AnswerFailureReason::Stale);
    };
    let Some(session) = service.terminal.live_core_session(reference).await else {
        service.inbox.restore_answer_handler(reference, claim);
        return Err(AnswerFailureReason::Unavailable);
    };
    if adapter.checks_screen_before_send() {
        let Some(screen_text) = service.terminal.read_terminal_text(reference).await else {
            service.inbox.restore_answer_handler(reference, claim);
            return Err(AnswerFailureReason::Unavailable);
        };
        match adapter.detect_screen(&screen_text) {
            ScreenState::PendingPermission(live_entry)
                if adapter.screen_only_permissions()
                    && keys
                        .iter()
                        .all(|key| permission_entry_allows_key(&live_entry, key)) => {}
            other if adapter.screen_only_permissions() => {
                let _ = internal_tx.send(InternalEvent::ScreenState {
                    id: sub_id,
                    state: other,
                    blocked_at_ms: None,
                });
                service.inbox.restore_answer_handler(reference, claim);
                return Err(AnswerFailureReason::Stale);
            }
            ScreenState::NeedsTerminal { reason } => {
                let _ = internal_tx.send(InternalEvent::ScreenState {
                    id: sub_id,
                    state: ScreenState::NeedsTerminal { reason },
                    blocked_at_ms: None,
                });
                service.inbox.restore_answer_handler(reference, claim);
                return Err(AnswerFailureReason::Stale);
            }
            ScreenState::Ready
            | ScreenState::RecognizedPrompt
            | ScreenState::PendingPermission(_) => {}
        }
    }
    let check_service = service.clone();
    let check_ref = reference.clone();
    let check_asked = Arc::clone(asked_by_sub);
    let check_entry = entry.to_owned();
    let still_open = Box::new(move || -> crate::adapter::BoxFuture<'static, bool> {
        let service = check_service.clone();
        let reference = check_ref.clone();
        let asked_map = Arc::clone(&check_asked);
        let entry = check_entry.clone();
        Box::pin(async move {
            let still_asked = asked_map
                .lock_unpoisoned()
                .get(&sub_id)
                .is_some_and(|a| a.entry_id == entry);
            still_asked
                && service
                    .terminal
                    .resolve_terminal_facts(&reference)
                    .await
                    .is_some_and(|f| f.working())
        })
    });
    let outcome = adapter
        .answer(AnswerContext {
            session: &session,
            terminal_address: &reference.terminal_id,
            entry_id: entry,
            keys,
            still_open,
        })
        .await;
    if outcome.pressed > 0 {
        service.inbox.credit_chat_handler(reference, holder);
    } else {
        service.inbox.restore_answer_handler(reference, claim);
    }
    outcome.result
}

fn unmark_screen_permission(
    screen_permissions: &Arc<StdMutex<HashMap<u64, ActiveScreenPermission>>>,
    sub_id: u64,
    entry_id: &str,
) {
    let mut guard = screen_permissions.lock_unpoisoned();
    if let Some(cur) = guard.get_mut(&sub_id)
        && cur.entry_id == entry_id
    {
        cur.answered = false;
    }
}

fn remove_screen_permission(
    screen_permissions: &Arc<StdMutex<HashMap<u64, ActiveScreenPermission>>>,
    sub_id: u64,
    entry_id: &str,
) {
    let mut guard = screen_permissions.lock_unpoisoned();
    if guard
        .get(&sub_id)
        .is_some_and(|cur| cur.entry_id == entry_id)
    {
        guard.remove(&sub_id);
    }
}

/// Answers a screen-detected permission prompt (ADR-0086, SIGO-1036).
///
/// Re-reads the live terminal screen immediately before pressing keys to confirm the exact same
/// permission prompt is still open; rejects with `Stale` and zero keys if it already closed or
/// changed.
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
async fn answer_screen_permission(
    service: &Conversations,
    caller: &ConversationCaller,
    sub_id: u64,
    reference: &TerminalRef,
    adapter: &Arc<dyn ChatAdapter>,
    perm: &ActiveScreenPermission,
    keys: &[String],
    screen_permissions: &Arc<StdMutex<HashMap<u64, ActiveScreenPermission>>>,
    internal_tx: &mpsc::UnboundedSender<InternalEvent>,
) -> Result<(), AnswerFailureReason> {
    if !caller_may_control(service, caller) {
        unmark_screen_permission(screen_permissions, sub_id, &perm.entry_id);
        return Err(AnswerFailureReason::Forbidden);
    }
    if reference.environment_id != service.terminal.environment_id() {
        unmark_screen_permission(screen_permissions, sub_id, &perm.entry_id);
        return Err(AnswerFailureReason::Unavailable);
    }
    let Some(chosen_key) = keys.first().filter(|_| keys.len() == 1).cloned() else {
        remove_screen_permission(screen_permissions, sub_id, &perm.entry_id);
        return Err(AnswerFailureReason::Stale);
    };
    let holder = service.access.holder(caller.session_id());
    let Ok(claim) = service.inbox.claim_answer_handler(
        reference,
        holder.clone(),
        Some(UnixMs(
            i64::try_from(perm.detected_at_ms).unwrap_or(i64::MAX),
        )),
    ) else {
        remove_screen_permission(screen_permissions, sub_id, &perm.entry_id);
        return Err(AnswerFailureReason::Stale);
    };
    let Some(session) = service.terminal.live_core_session(reference).await else {
        service.inbox.restore_answer_handler(reference, claim);
        unmark_screen_permission(screen_permissions, sub_id, &perm.entry_id);
        return Err(AnswerFailureReason::Unavailable);
    };
    let Some(screen_text) = service.terminal.read_terminal_text(reference).await else {
        service.inbox.restore_answer_handler(reference, claim);
        unmark_screen_permission(screen_permissions, sub_id, &perm.entry_id);
        return Err(AnswerFailureReason::Unavailable);
    };
    match adapter.detect_screen(&screen_text) {
        ScreenState::PendingPermission(live_entry)
            if ScreenPermissionFingerprint::from_entry(&live_entry) == perm.fingerprint
                && permission_entry_allows_key(&live_entry, &chosen_key) => {}
        other => {
            remove_screen_permission(screen_permissions, sub_id, &perm.entry_id);
            let _ = internal_tx.send(InternalEvent::ScreenState {
                id: sub_id,
                state: other,
                blocked_at_ms: None,
            });
            service.inbox.restore_answer_handler(reference, claim);
            return Err(AnswerFailureReason::Stale);
        }
    }
    let blocked_identity = service
        .terminal
        .terminal_status(reference)
        .await
        .and_then(|status| {
            let blocked = status.state == Some(AgentStatusState::Blocked);
            blocked
                .then_some(status.status_ms)
                .flatten()
                .map(|blocked_at| (status.turn, blocked_at))
        });
    let check_perms = Arc::clone(screen_permissions);
    let check_entry = perm.entry_id.clone();
    let still_open = Box::new(move || -> crate::adapter::BoxFuture<'static, bool> {
        let perms = Arc::clone(&check_perms);
        let entry_id = check_entry.clone();
        Box::pin(async move {
            perms
                .lock_unpoisoned()
                .get(&sub_id)
                .is_some_and(|cur| cur.entry_id == entry_id)
        })
    });
    let outcome = adapter
        .answer(AnswerContext {
            session: &session,
            terminal_address: &reference.terminal_id,
            entry_id: &perm.entry_id,
            keys,
            still_open,
        })
        .await;
    if outcome.pressed > 0 {
        service.inbox.credit_chat_handler(reference, holder.clone());
        if let Some((turn, blocked_at)) = blocked_identity {
            service.inbox.record_answered_request(
                reference,
                turn,
                blocked_at,
                perm.fingerprint.question_name(),
                holder,
                Some(InboxQuickReplyInput {
                    kind: InboxQuickReplyInputKind::Key as i32,
                    value: chosen_key,
                    keys: Vec::new(),
                }),
            );
        }
    } else {
        service.inbox.restore_answer_handler(reference, claim);
        if outcome.result == Err(AnswerFailureReason::Stale) {
            remove_screen_permission(screen_permissions, sub_id, &perm.entry_id);
        } else {
            unmark_screen_permission(screen_permissions, sub_id, &perm.entry_id);
        }
    }
    outcome.result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_question_read_from_a_screen_has_the_name_that_clients_give_it() {
        let asked = ScreenPermissionFingerprint {
            question: "Run this command?".to_owned(),
            command: Some("echo \"hi\"\nls".to_owned()),
            options: vec![("1".to_owned(), "Yes".to_owned())],
            escape: Some("Cancel".to_owned()),
        };
        // The same example as in contexts/conversations/src/display/chat-permission.test.ts.
        assert_eq!(
            asked.question_name(),
            r#"[["$ echo \"hi\"","  ls"],"Run this command?",[{"key":"1","text":"Yes"},{"key":"esc","text":"Cancel"}],null]"#
        );
        let bare = ScreenPermissionFingerprint {
            command: None,
            escape: None,
            ..asked
        };
        assert_eq!(
            bare.question_name(),
            r#"[null,"Run this command?",[{"key":"1","text":"Yes"}],null]"#
        );
    }
}
