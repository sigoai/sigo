//! Bidirectional `ConversationsService/Channel` RPC handler (ADR-0072, ADR-0086, SIGO-1032).
//!
//! All agent-specific behavior (session resolution, transcript reading/tailing, pending question
//! detection, answer key delivery, commands, suggestions, stop actions, and settings) is
//! dispatched through [`ChatAdapterRegistry`] with zero agent-name branches in this module.
//!
//! Guarantees:
//! - Immediate revocation teardown: selects on `revocation_receiver()` from `SessionCaller::Relay`,
//!   emits `EndEvent { reason: AccessRevoked }`, and stops all open feeds immediately.
//! - `MuxStream::send` cancel-safety: `resp.send(...)` runs sequentially in its own loop and is
//!   NEVER dropped mid-message inside `tokio::select!`.
//! - Zero idle wakeups: transcript/session watchers are spawned ONLY while a client has an active
//!   subscription and are aborted immediately on `close`, revocation, or stream drop.

use std::collections::HashMap;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use herdr_client::error::CoreError;
use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::{
    AgentStatusState, CoreErrorKind, InterruptOutcome, InterruptResult, KeysResult,
    METHOD_TERMINAL_INTERRUPT, METHOD_TERMINAL_KEYS, METHOD_TERMINAL_SEND, SendResult,
    TerminalInterruptParams, TerminalKeysParams, TerminalReadParams, TerminalSendParams,
    TerminalState,
};
use prost::Message as _;
use sigo_channel::rpc::{
    RpcContext, RpcRequestReader, RpcResponseWriter, RpcServer, StatusCode, Trailer,
};
use sigo_protocol::conversations::v1::{
    AnswerFailedEvent, AnswerFailureReason, AnsweredEvent, CallerConversation, ChannelEndReason,
    ChannelErrorCode, ChannelRequest, ChannelResponse, CommandsEvent, ConfigEvent,
    ConfigFailedEvent, ConfigFailureReason, ConfigSetEvent, ConversationEntry,
    ConversationTerminalRef, EndEvent, EntriesEvent, ErrorEvent, GetCallerContextRequest,
    GetCallerContextResponse, ImageFailureReason, MessageKind, NeedsTerminalEvent,
    NeedsTerminalReason, NotStartedEvent, OlderEvent, OpenedEvent, PermissionEntry,
    SendFailedEvent, SendFailureReason, SentEvent, StopFailedEvent, StopFailureReason,
    StoppedEvent, SuggestionEvent, UnavailableEvent, UnavailableReason, channel_request,
    channel_response, conversation_entry,
};
use sigo_protocol::terminals::v1::{InboxQuickReplyInput, InboxQuickReplyInputKind};
use sigo_protocol::{
    DOMAIN_CODE_PERMISSION_DENIED, METHOD_CONVERSATIONS_CHANNEL,
    METHOD_CONVERSATIONS_GET_CALLER_CONTEXT,
};
use tokio::sync::{mpsc, watch};

use crate::access::SessionCaller;
use crate::agent_context::{AgentContext, CallerPane, classify_native_caller};
use crate::agents::inbox_service::resolve_caller_holder;
pub use crate::conversations::adapter::resolve_claude_home;
use crate::conversations::adapter::{
    AdapterPaths, AnswerContext, CORE_INPUT_TIMEOUT, ChatAdapter, FeedEvent, OpenFeed,
    OpenQuestion, ReadFeedRequest, ResolvedConversation, ResolvedWithAdapter, ScreenState,
    StopAction, TerminalFacts, permission_entry_allows_key,
};
use crate::conversations::budget::{FRAME_ENTRIES_BUDGET, chunk_within_budget};
use crate::conversations::claude::format_unix_ms_iso;
use crate::conversations::images::{
    ChatImageUploads, SaveImageFn, put_terminal_file, terminal_image_extension,
    terminal_image_path_argument,
};
use crate::conversations::{
    CONVERSATIONS_MAX_SUBSCRIPTIONS, CONVERSATIONS_OLDER_PAGE_COUNT,
    CONVERSATIONS_OPEN_LATEST_COUNT, is_valid_answer_keys, is_valid_conversation_message_text,
};
use crate::health::now_unix_ms;
use crate::peer::{PeerCredentials, PeerOrigin};
use crate::relay_link::read_environment_snapshot;
use crate::rpc_server::DaemonRpcState;

const NOT_STARTED_POLL_INTERVAL: Duration = Duration::from_millis(1000);
const SCREEN_MONITOR_POLL_INTERVAL: Duration = Duration::from_millis(300);
const INTERRUPT_WATCH_SECONDS: f64 = 5.0;

/// Registers `ConversationsService` handlers for a Local owner peer.
pub fn register_conversations_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    peer: PeerCredentials,
) {
    register_conversations_handlers_for_caller(server, state, SessionCaller::Local(peer));
}

/// Registers `ConversationsService` handlers for either a Local owner or a Relay device caller.
pub fn register_conversations_handlers_for_caller(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    register_caller_context(server, Arc::clone(&state), caller.clone());
    server.handle(
        METHOD_CONVERSATIONS_CHANNEL,
        Arc::new(move |req, resp, ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            Box::pin(
                async move { handle_conversations_channel(req, resp, ctx, state, caller).await },
            )
        }),
    );
}

fn register_caller_context(server: &RpcServer, state: Arc<DaemonRpcState>, caller: SessionCaller) {
    server.handle_unary_bytes(
        METHOD_CONVERSATIONS_GET_CALLER_CONTEXT,
        move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let peer = caller.require_owner_peer()?;
                if peer.origin != PeerOrigin::UnixSocket {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_PERMISSION_DENIED,
                        "Caller context requires a native Unix socket.",
                    ));
                }
                GetCallerContextRequest::decode(body.as_slice()).map_err(|_| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        "",
                        "Invalid caller context request.",
                    )
                })?;
                Ok(resolve_caller_context(&state, peer).await.encode_to_vec())
            }
        },
    );
}

pub(crate) async fn resolve_caller_context(
    state: &DaemonRpcState,
    peer: &PeerCredentials,
) -> GetCallerContextResponse {
    resolve_caller_context_with_pane_created(state, peer)
        .await
        .0
}

pub(crate) async fn resolve_caller_context_with_pane_created(
    state: &DaemonRpcState,
    peer: &PeerCredentials,
) -> (GetCallerContextResponse, Option<u64>) {
    let Some(link) = read_environment_snapshot(&state.state_dir)
        .ok()
        .flatten()
        .filter(|link| link.unlinked_at.is_none())
    else {
        return (GetCallerContextResponse::default(), None);
    };
    let environment_id = link.environment_id;
    let mut response = GetCallerContextResponse {
        environment_id: environment_id.clone(),
        terminal: None,
        conversation: None,
        account_id: Some(link.account_id),
        service_origin: Some(link.service_origin),
    };
    let mut pane_created_at = None;
    if let AgentContext::Agent(pane) =
        classify_native_caller(peer, &state.streams, &environment_id).await
    {
        let terminal = ConversationTerminalRef {
            environment_id,
            core_id: pane.terminal.core_id.clone(),
            address: pane.terminal.address.clone(),
        };
        response.conversation = caller_conversation(state, &pane, &terminal).await;
        response.terminal = Some(terminal);
        pane_created_at = pane.created_at;
    }
    (response, pane_created_at)
}

pub(crate) async fn caller_conversation(
    state: &DaemonRpcState,
    pane: &CallerPane,
    terminal: &ConversationTerminalRef,
) -> Option<CallerConversation> {
    let facts = resolve_terminal_facts(state, terminal).await?;
    let agent = facts.app.clone()?;
    if facts.remote_machine
        || pane.agent.as_ref() != Some(&agent)
        || pane.foreground_pid != facts.pid
    {
        return None;
    }
    let paths = AdapterPaths::for_state_dir(&state.state_dir);
    match state.chat_adapters.resolve(&facts, &paths).await {
        ResolvedConversation::Open(session) => Some(CallerConversation {
            agent,
            id: session.conversation_id,
        }),
        ResolvedConversation::NotStarted | ResolvedConversation::Unavailable(_) => None,
    }
}

fn caller_may_control(state: &DaemonRpcState, caller: &SessionCaller) -> bool {
    match caller {
        SessionCaller::Local(peer) => peer.is_local_owner,
        SessionCaller::Relay(ctx) => {
            state.allow_remote_writes && ctx.is_active_trusted(&state.access)
        }
    }
}

async fn resolve_terminal_facts(
    state: &DaemonRpcState,
    reference: &ConversationTerminalRef,
) -> Option<TerminalFacts> {
    if reference.environment_id != state.environment_id()
        || reference.core_id.is_empty()
        || reference.address.is_empty()
    {
        return None;
    }
    if reference.address.contains('/') {
        return Some(TerminalFacts::remote(None, None));
    }
    if let Some((_, session)) = state.streams.find_core_session(&reference.core_id).await {
        let term = session.terminal_get(&reference.address).await.ok()?;
        return Some(TerminalFacts::from_local_terminal(&term, false));
    }

    // Check if `core_id` names a remote machine hosted through a local core.
    let cores = state.streams.list_core_sessions().await;
    for (_, _, session) in cores {
        let Ok(machines) = session.machine_list().await else {
            continue;
        };
        if let Some(machine) = machines
            .machines
            .into_iter()
            .find(|m| m.id == reference.core_id && !m.name.is_empty())
        {
            let routed = format!("{}/{}", machine.name, reference.address);
            let term = session.terminal_get(&routed).await.ok()?;
            let app = term
                .status
                .as_ref()
                .and_then(|s| s.app.as_deref())
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let term_state = term.status.as_ref().map(|s| s.state.clone());
            return Some(TerminalFacts::remote(app, term_state));
        }
    }
    None
}

async fn find_live_local_core_for_terminal(
    state: &DaemonRpcState,
    reference: &ConversationTerminalRef,
) -> Option<CoreSession> {
    if reference.environment_id != state.environment_id()
        || reference.core_id.is_empty()
        || reference.address.is_empty()
        || reference.address.contains('/')
    {
        return None;
    }
    let (_, session) = state.streams.find_core_session(&reference.core_id).await?;
    let term = session.terminal_get(&reference.address).await.ok()?;
    if term.state != TerminalState::Live {
        return None;
    }
    Some(session)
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
            Some(conversation_entry::Kind::Message(m)) if m.kind == MessageKind::User as i32 => {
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
            (Some(x), Some(y)) if x == y => continue,
            (None, None) => return true,
            _ => return false,
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn send_chat_message_to_terminal(
    state: &DaemonRpcState,
    caller: &SessionCaller,
    sub_id: u64,
    reference: &ConversationTerminalRef,
    adapter: Option<Arc<dyn ChatAdapter>>,
    internal_tx: &mpsc::UnboundedSender<InternalEvent>,
    stopped_returned_draft_by_sub: &Arc<StdMutex<HashMap<u64, String>>>,
    last_sent_text_by_sub: &Arc<StdMutex<HashMap<u64, String>>>,
    text: String,
    replace_draft: bool,
) -> Result<(), SendError> {
    if !caller_may_control(state, caller) {
        return Err(SendError::Reason(SendFailureReason::Forbidden));
    }
    let Some(session) = find_live_local_core_for_terminal(state, reference).await else {
        return Err(SendError::Reason(SendFailureReason::Unavailable));
    };
    let adapter = match adapter {
        Some(a) => Some(a),
        None => resolve_terminal_facts(state, reference)
            .await
            .and_then(|facts| {
                facts
                    .app
                    .as_deref()
                    .and_then(|app| state.chat_adapters.get(app))
            }),
    };
    let mut clear_draft_lines: Option<usize> = None;
    if let Some(ref adapter) = adapter
        && adapter.checks_screen_before_send()
    {
        let read = session
            .terminal_read(TerminalReadParams {
                caller: None,
                lines: Some(0),
                terminal: reference.address.clone(),
            })
            .await
            .map_err(|_| SendError::Reason(SendFailureReason::Unavailable))?;
        match adapter.detect_screen(&read.text) {
            ScreenState::Ready => {
                let _ = internal_tx.send(InternalEvent::ScreenState {
                    id: sub_id,
                    state: ScreenState::Ready,
                    blocked_at_ms: None,
                });
                match adapter.read_input_draft(&read.text) {
                    Some(draft) if !draft.trim().is_empty() => {
                        let matched_returned = stopped_returned_draft_by_sub
                            .lock()
                            .ok()
                            .is_some_and(|mut guard| {
                                let matches = guard.get(&sub_id).is_some_and(|returned| {
                                    draft_matches_returned(returned, &draft)
                                });
                                if matches {
                                    guard.remove(&sub_id);
                                }
                                matches
                            });
                        if matched_returned {
                            clear_draft_lines = Some(draft.lines().count().clamp(1, 64));
                        } else if replace_draft {
                            if let Ok(mut guard) = stopped_returned_draft_by_sub.lock() {
                                guard.remove(&sub_id);
                            }
                            clear_draft_lines = Some(draft.lines().count().clamp(1, 64));
                        } else {
                            return Err(SendError::HasDraft(draft));
                        }
                    }
                    _ => {
                        if let Ok(mut guard) = stopped_returned_draft_by_sub.lock() {
                            guard.remove(&sub_id);
                        }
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
    let opts = CoreRpcCallOptions {
        timeout: Some(CORE_INPUT_TIMEOUT),
        write: true,
    };
    // Only clear the agent's input line when replacing a confirmed user draft or a Stop-returned
    // message (ADR-0086, SIGO-1037, revised decision 0119 §8).
    if let Some(lines) = clear_draft_lines {
        let clear_keys = vec!["ctrl+u".to_owned(); lines];
        if let Err(err) = session
            .call_typed::<_, KeysResult>(
                METHOD_TERMINAL_KEYS,
                &TerminalKeysParams {
                    caller: None,
                    keys: clear_keys,
                    terminal: reference.address.clone(),
                },
                opts.clone(),
            )
            .await
        {
            return Err(SendError::Reason(map_send_core_error(&err)));
        }
    }

    let sent_text = text.clone();
    match session
        .call_typed::<_, SendResult>(
            METHOD_TERMINAL_SEND,
            &TerminalSendParams {
                caller: None,
                condition: None,
                force: Some(false),
                terminal: reference.address.clone(),
                text,
                timeout: None,
                wait: Some(false),
            },
            opts,
        )
        .await
    {
        Ok(_) => {
            if let Ok(mut guard) = last_sent_text_by_sub.lock() {
                guard.insert(sub_id, sent_text);
            }
            let holder = resolve_caller_holder(caller, &state.access);
            state
                .inbox
                .credit_chat_handler(&reference.core_id, &reference.address, holder);
            Ok(())
        }
        Err(err) => Err(SendError::Reason(map_send_core_error(&err))),
    }
}

fn map_send_core_error(err: &CoreError) -> SendFailureReason {
    if err.is_write_outcome_unknown() {
        return SendFailureReason::Unknown;
    }
    if let CoreError::Rpc(rpc) = err
        && rpc.kind == CoreErrorKind::Blocked
    {
        return SendFailureReason::Blocked;
    }
    SendFailureReason::Unavailable
}

async fn stop_agent_turn_in_terminal(
    state: &DaemonRpcState,
    caller: &SessionCaller,
    reference: &ConversationTerminalRef,
    action: StopAction,
) -> Result<(), StopFailureReason> {
    if !caller_may_control(state, caller) {
        return Err(StopFailureReason::Forbidden);
    }
    let Some(session) = find_live_local_core_for_terminal(state, reference).await else {
        return Err(StopFailureReason::Unavailable);
    };
    let opts = CoreRpcCallOptions {
        timeout: Some(CORE_INPUT_TIMEOUT),
        write: true,
    };
    match action {
        StopAction::Interrupt => {
            match session
                .call_typed::<_, InterruptResult>(
                    METHOD_TERMINAL_INTERRUPT,
                    &TerminalInterruptParams {
                        terminal: reference.address.clone(),
                        timeout: Some(INTERRUPT_WATCH_SECONDS),
                    },
                    opts,
                )
                .await
            {
                Ok(res) => {
                    if res.outcome == InterruptOutcome::Stopped {
                        Ok(())
                    } else {
                        Err(StopFailureReason::NotStopped)
                    }
                }
                Err(err) if err.is_write_outcome_unknown() => Err(StopFailureReason::Unknown),
                Err(_) => Err(StopFailureReason::Unavailable),
            }
        }
        StopAction::Keys(keys) => {
            match session
                .call_typed::<_, KeysResult>(
                    METHOD_TERMINAL_KEYS,
                    &TerminalKeysParams {
                        caller: None,
                        keys,
                        terminal: reference.address.clone(),
                    },
                    opts,
                )
                .await
            {
                Ok(_) => Ok(()),
                Err(err) if err.is_write_outcome_unknown() => Err(StopFailureReason::Unknown),
                Err(_) => Err(StopFailureReason::Unavailable),
            }
        }
    }
}

async fn read_terminal_suggestion(
    state: &DaemonRpcState,
    reference: &ConversationTerminalRef,
    adapter: &Arc<dyn ChatAdapter>,
) -> Option<String> {
    if !adapter.supports_suggestion() {
        return None;
    }
    let facts = resolve_terminal_facts(state, reference).await?;
    if facts.remote_machine {
        return None;
    }
    let (_, session) = state.streams.find_core_session(&reference.core_id).await?;
    let read = session
        .terminal_read(TerminalReadParams {
            caller: None,
            lines: Some(0),
            terminal: reference.address.clone(),
        })
        .await
        .ok()?;
    adapter.suggestion(&read.text)
}

struct ActiveFeed {
    adapter: Arc<dyn ChatAdapter>,
    feed: OpenFeed,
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

enum InternalEvent {
    NotStarted {
        id: u64,
        adapter: Arc<dyn ChatAdapter>,
    },
    FeedOpened {
        id: u64,
        adapter: Arc<dyn ChatAdapter>,
        feed: OpenFeed,
    },
    OpenFinished {
        id: u64,
    },
    Feed {
        id: u64,
        event: FeedEvent,
    },
    ScreenState {
        id: u64,
        state: ScreenState,
        blocked_at_ms: Option<u64>,
    },
}

struct ScreenMonitorHandle {
    cancel_tx: watch::Sender<bool>,
    task: tokio::task::JoinHandle<()>,
}

impl ScreenMonitorHandle {
    fn stop(self) {
        let _ = self.cancel_tx.send(true);
        self.task.abort();
    }
}

async fn run_screen_monitor(
    id: u64,
    reference: ConversationTerminalRef,
    adapter: Arc<dyn ChatAdapter>,
    state: Arc<DaemonRpcState>,
    internal_tx: mpsc::UnboundedSender<InternalEvent>,
    mut cancel_rx: watch::Receiver<bool>,
) {
    let mut ticker = tokio::time::interval(SCREEN_MONITOR_POLL_INTERVAL);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = cancel_rx.wait_for(|&v| v) => return,
            _ = ticker.tick() => {}
        }
        if *cancel_rx.borrow() {
            return;
        }
        let Some(session) = find_live_local_core_for_terminal(&state, &reference).await else {
            continue;
        };
        let Ok(read) = session
            .terminal_read(TerminalReadParams {
                caller: None,
                lines: Some(0),
                terminal: reference.address.clone(),
            })
            .await
        else {
            continue;
        };
        if *cancel_rx.borrow() {
            return;
        }
        let mut screen_state = adapter.detect_screen(&read.text);
        let terminal_status = if matches!(
            screen_state,
            ScreenState::PendingPermission(_)
                | ScreenState::NeedsTerminal {
                    reason: NeedsTerminalReason::UnrecognizedPrompt
                }
        ) {
            session.terminal_get(&reference.address).await.ok()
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
            .and_then(|term| term.status.as_ref())
            .is_some_and(|s| s.state == AgentStatusState::Working)
        {
            screen_state = ScreenState::Ready;
        }
        let blocked_at_ms = if matches!(screen_state, ScreenState::PendingPermission(_)) {
            terminal_status
                .filter(|term| {
                    term.status
                        .as_ref()
                        .is_some_and(|s| s.state == AgentStatusState::Blocked)
                })
                .and_then(|term| term.status_ms)
        } else {
            None
        };
        if *cancel_rx.borrow() {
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

fn is_not_started_reason(reason: UnavailableReason) -> bool {
    matches!(
        reason,
        UnavailableReason::NoSessionForPid | UnavailableReason::TranscriptNotFound
    )
}

struct OpenTaskConfig {
    id: u64,
    reference: ConversationTerminalRef,
    state: Arc<DaemonRpcState>,
    paths: AdapterPaths,
    out_tx: mpsc::UnboundedSender<ChannelResponse>,
    internal_tx: mpsc::UnboundedSender<InternalEvent>,
    cancel_rx: watch::Receiver<bool>,
}

async fn run_open_subscription(mut cfg: OpenTaskConfig) {
    let mut told_not_started = false;
    let mut last_not_started_config: Vec<sigo_protocol::conversations::v1::ConfigOption> =
        Vec::new();
    loop {
        if *cfg.cancel_rx.borrow() {
            return;
        }
        let Some(facts) = resolve_terminal_facts(&cfg.state, &cfg.reference).await else {
            let _ = cfg.out_tx.send(ChannelResponse {
                id: cfg.id,
                payload: Some(channel_response::Payload::Error(ErrorEvent {
                    code: ChannelErrorCode::TerminalNotFound as i32,
                })),
            });
            let _ = cfg
                .internal_tx
                .send(InternalEvent::OpenFinished { id: cfg.id });
            return;
        };
        if *cfg.cancel_rx.borrow() {
            return;
        }

        let outcome = cfg
            .state
            .chat_adapters
            .resolve_with_adapter(&facts, &cfg.paths)
            .await;

        if *cfg.cancel_rx.borrow() {
            return;
        }

        match outcome {
            ResolvedWithAdapter::Open { adapter, session } => {
                let (ftx, mut frx) = mpsc::unbounded_channel();
                let forward_tx = cfg.internal_tx.clone();
                let sub_id = cfg.id;
                let forward_handle = tokio::spawn(async move {
                    while let Some(ev) = frx.recv().await {
                        if forward_tx
                            .send(InternalEvent::Feed {
                                id: sub_id,
                                event: ev,
                            })
                            .is_err()
                        {
                            break;
                        }
                    }
                });

                let read_result = adapter
                    .read(ReadFeedRequest {
                        terminal: facts.clone(),
                        resolved: session,
                        paths: cfg.paths.clone(),
                        latest_count: CONVERSATIONS_OPEN_LATEST_COUNT,
                        poll_interval: NOT_STARTED_POLL_INTERVAL,
                        event_tx: ftx,
                    })
                    .await;

                if *cfg.cancel_rx.borrow() {
                    if let Ok(mut feed) = read_result {
                        feed.stop();
                    }
                    forward_handle.abort();
                    return;
                }

                match read_result {
                    Ok(mut feed) => {
                        if feed.unreadable {
                            feed.stop();
                            forward_handle.abort();
                            send_unavailable(
                                &cfg.out_tx,
                                cfg.id,
                                UnavailableReason::UnreadableTranscript,
                            );
                            let _ = cfg
                                .internal_tx
                                .send(InternalEvent::OpenFinished { id: cfg.id });
                            return;
                        }
                        let _ = cfg.internal_tx.send(InternalEvent::FeedOpened {
                            id: cfg.id,
                            adapter,
                            feed,
                        });
                        return;
                    }
                    Err(reason) if is_not_started_reason(reason) => {
                        forward_handle.abort();
                        let config = if adapter.supports_config() {
                            adapter.initial_config(&facts, &cfg.paths).await
                        } else {
                            Vec::new()
                        };
                        if !told_not_started {
                            told_not_started = true;
                            last_not_started_config = config.clone();
                            let _ = cfg.out_tx.send(ChannelResponse {
                                id: cfg.id,
                                payload: Some(channel_response::Payload::NotStarted(
                                    NotStartedEvent { config },
                                )),
                            });
                            let _ = cfg.internal_tx.send(InternalEvent::NotStarted {
                                id: cfg.id,
                                adapter: Arc::clone(&adapter),
                            });
                        } else if config != last_not_started_config {
                            last_not_started_config = config.clone();
                            let _ = cfg.out_tx.send(ChannelResponse {
                                id: cfg.id,
                                payload: Some(channel_response::Payload::Config(ConfigEvent {
                                    options: config,
                                })),
                            });
                        }
                        tokio::select! {
                            _ = cfg.cancel_rx.wait_for(|&v| v) => return,
                            _ = tokio::time::sleep(NOT_STARTED_POLL_INTERVAL) => {}
                        }
                    }
                    Err(reason) => {
                        forward_handle.abort();
                        send_unavailable(&cfg.out_tx, cfg.id, reason);
                        let _ = cfg
                            .internal_tx
                            .send(InternalEvent::OpenFinished { id: cfg.id });
                        return;
                    }
                }
            }
            ResolvedWithAdapter::NotStarted { adapter } => {
                let config = if adapter.supports_config() {
                    adapter.initial_config(&facts, &cfg.paths).await
                } else {
                    Vec::new()
                };
                if !told_not_started {
                    told_not_started = true;
                    last_not_started_config = config.clone();
                    let _ = cfg.out_tx.send(ChannelResponse {
                        id: cfg.id,
                        payload: Some(channel_response::Payload::NotStarted(NotStartedEvent {
                            config,
                        })),
                    });
                    let _ = cfg.internal_tx.send(InternalEvent::NotStarted {
                        id: cfg.id,
                        adapter,
                    });
                } else if config != last_not_started_config {
                    last_not_started_config = config.clone();
                    let _ = cfg.out_tx.send(ChannelResponse {
                        id: cfg.id,
                        payload: Some(channel_response::Payload::Config(ConfigEvent {
                            options: config,
                        })),
                    });
                }
                tokio::select! {
                    _ = cfg.cancel_rx.wait_for(|&v| v) => return,
                    _ = tokio::time::sleep(NOT_STARTED_POLL_INTERVAL) => {}
                }
            }
            ResolvedWithAdapter::Unavailable(reason) => {
                send_unavailable(&cfg.out_tx, cfg.id, reason);
                let _ = cfg
                    .internal_tx
                    .send(InternalEvent::OpenFinished { id: cfg.id });
                return;
            }
        }
    }
}

fn send_unavailable(
    out_tx: &mpsc::UnboundedSender<ChannelResponse>,
    id: u64,
    reason: UnavailableReason,
) {
    let _ = out_tx.send(ChannelResponse {
        id,
        payload: Some(channel_response::Payload::Unavailable(UnavailableEvent {
            reason: reason as i32,
        })),
    });
}

struct OpeningHandle {
    cancel_tx: watch::Sender<bool>,
    task: tokio::task::JoinHandle<()>,
}

impl OpeningHandle {
    fn stop(self) {
        let _ = self.cancel_tx.send(true);
        self.task.abort();
    }
}

/// Core bidirectional `ConversationsService/Channel` handler.
pub async fn handle_conversations_channel(
    req: RpcRequestReader,
    resp: RpcResponseWriter,
    ctx: RpcContext,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) -> Result<(), Trailer> {
    caller.require_workbench_access(&state.access)?;
    let revocation_rx = caller
        .relay_context()
        .and_then(|relay| relay.revocation_receiver());
    let paths = AdapterPaths::for_state_dir(&state.state_dir);

    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<ChannelResponse>();
    let (in_tx, in_rx) = mpsc::unbounded_channel::<ChannelRequest>();
    let (writer_closed_tx, mut writer_closed_rx) = watch::channel(false);

    // Dedicated sequential reader task: `MuxStream::recv()` is not cancel-safe across `select!`.
    let reader = tokio::spawn(async move {
        while let Ok(Some(msg)) = req.recv::<ChannelRequest>().await {
            if in_tx.send(msg).is_err() {
                break;
            }
        }
    });

    let coord_state = Arc::clone(&state);
    let coord_caller = caller.clone();
    let coord_ctx = ctx.clone();
    let coord_out_tx = out_tx.clone();

    let coordinator = tokio::spawn(async move {
        run_channel_coordinator(
            in_rx,
            coord_ctx,
            coord_state,
            coord_caller,
            paths,
            revocation_rx,
            &mut writer_closed_rx,
            coord_out_tx,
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
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn run_channel_coordinator(
    mut in_rx: mpsc::UnboundedReceiver<ChannelRequest>,
    ctx: RpcContext,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
    paths: AdapterPaths,
    mut revocation_rx: Option<watch::Receiver<bool>>,
    writer_closed_rx: &mut watch::Receiver<bool>,
    out_tx: mpsc::UnboundedSender<ChannelResponse>,
) {
    let (internal_tx, mut internal_rx) = mpsc::unbounded_channel::<InternalEvent>();
    let mut openings: HashMap<u64, OpeningHandle> = HashMap::new();
    let mut not_started_adapters: HashMap<u64, Arc<dyn ChatAdapter>> = HashMap::new();
    let mut feeds: HashMap<u64, ActiveFeed> = HashMap::new();
    let mut references: HashMap<u64, ConversationTerminalRef> = HashMap::new();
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

    let save_state = Arc::clone(&state);
    let save_caller = caller.clone();
    let save_fn: SaveImageFn = Arc::new(move |reference, media_type, bytes, mut cancel_rx| {
        let state = Arc::clone(&save_state);
        let caller = save_caller.clone();
        Box::pin(async move {
            if !caller_may_control(&state, &caller) {
                return Err(ImageFailureReason::Forbidden);
            }
            let Some(ext) = terminal_image_extension(&media_type) else {
                return Err(ImageFailureReason::Invalid);
            };
            let Some(session) = find_live_local_core_for_terminal(&state, &reference).await else {
                return Err(ImageFailureReason::Unavailable);
            };
            if !caller_may_control(&state, &caller) {
                return Err(ImageFailureReason::Forbidden);
            }
            let name = format!("sigo-chat.{ext}");
            let (path, foreground) =
                put_terminal_file(&session, &reference.address, &name, &bytes, &mut cancel_rx)
                    .await?;
            terminal_image_path_argument(&path, foreground.as_deref())
                .ok_or(ImageFailureReason::Failed)
        })
    });
    let mut uploads = ChatImageUploads::new(out_tx.clone(), Some(save_fn));

    loop {
        let revoked_fut = async {
            if let Some(ref mut rx) = revocation_rx {
                let _ = rx.wait_for(|&v| v).await;
            } else {
                std::future::pending::<()>().await;
            }
        };

        tokio::select! {
            biased;
            _ = revoked_fut => {
                let _ = out_tx.send(ChannelResponse {
                    id: 0,
                    payload: Some(channel_response::Payload::End(EndEvent {
                        reason: ChannelEndReason::AccessRevoked as i32,
                    })),
                });
                break;
            }
            _ = ctx.cancelled() => break,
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
                                let (cancel_tx, cancel_rx) = watch::channel(false);
                                let task = tokio::spawn(run_screen_monitor(
                                    id,
                                    reference,
                                    adapter,
                                    Arc::clone(&state),
                                    internal_tx.clone(),
                                    cancel_rx,
                                ));
                                screen_monitors
                                    .insert(id, ScreenMonitorHandle { cancel_tx, task });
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
                            if let Ok(mut guard) = screen_permissions_by_sub.lock() {
                                guard.remove(&id);
                            }
                            if let Ok(mut guard) = last_unanswered_user_by_sub.lock() {
                                guard.remove(&id);
                            }
                            if let Ok(mut guard) = last_sent_text_by_sub.lock() {
                                guard.remove(&id);
                            }
                            if let Ok(mut guard) = stopped_returned_draft_by_sub.lock() {
                                guard.remove(&id);
                            }
                        }
                    }
                    InternalEvent::FeedOpened { id, adapter, mut feed } => {
                        not_started_adapters.remove(&id);
                        if openings.remove(&id).is_none() {
                            feed.stop();
                            continue;
                        }
                        let initial_entries = std::mem::take(&mut feed.initial_entries);
                        let initial_config = std::mem::take(&mut feed.initial_config);
                        let config_follows = !initial_config.is_empty();
                        if let Ok(mut guard) = asked_by_sub.lock() {
                            if let Some(q) = adapter.detect_open_question(None, &initial_entries) {
                                guard.insert(id, q);
                            } else {
                                guard.remove(&id);
                            }
                        }
                        if let Ok(mut guard) = last_unanswered_user_by_sub.lock() {
                            if let Some(text) = update_last_unanswered_user(None, &initial_entries)
                            {
                                guard.insert(id, text);
                            } else {
                                guard.remove(&id);
                            }
                        }
                        #[allow(deprecated)] // `refuses_images` is retired on wire for buf FILE compatibility (ADR-0086).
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
                            let (cancel_tx, cancel_rx) = watch::channel(false);
                            let task = tokio::spawn(run_screen_monitor(
                                id,
                                reference,
                                monitor_adapter,
                                Arc::clone(&state),
                                internal_tx.clone(),
                                cancel_rx,
                            ));
                            screen_monitors.insert(id, ScreenMonitorHandle { cancel_tx, task });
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
                                    if let Ok(mut guard) = screen_permissions_by_sub.lock() {
                                        guard.remove(&id);
                                    }
                                }
                                ScreenState::Ready | ScreenState::RecognizedPrompt => {
                                    publish_needs_terminal(
                                        &mut needs_terminal_by_sub,
                                        &out_tx,
                                        id,
                                        None,
                                    );
                                    if let Ok(mut guard) = screen_permissions_by_sub.lock() {
                                        guard.remove(&id);
                                    }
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
                                            .lock()
                                            .ok()
                                            .is_some_and(|g| {
                                                g.get(&id).is_some_and(|cur| {
                                                    cur.fingerprint == fingerprint
                                                })
                                            });
                                        if !already_active {
                                            next_screen_permission_id =
                                                next_screen_permission_id.saturating_add(1);
                                            let entry_id = format!(
                                                "screen-permission-{next_screen_permission_id}"
                                            );
                                            let now_ms = u64::try_from(now_unix_ms()).unwrap_or(0);
                                            let at_ms = blocked_at_ms
                                                .and_then(|v| i64::try_from(v).ok())
                                                .unwrap_or_else(now_unix_ms);
                                            entry.id = entry_id.clone();
                                            entry.tool_use_id = entry_id.clone();
                                            entry.at = Some(format_unix_ms_iso(at_ms));
                                            let allowed_keys =
                                                allowed_keys_for_permission(&entry);
                                            if let Ok(mut guard) = screen_permissions_by_sub.lock()
                                            {
                                                guard.insert(
                                                    id,
                                                    ActiveScreenPermission {
                                                        entry_id,
                                                        fingerprint,
                                                        allowed_keys,
                                                        detected_at_ms: now_ms,
                                                        answered: false,
                                                    },
                                                );
                                            }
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
                                if let Ok(mut guard) = asked_by_sub.lock() {
                                    let prev = guard.remove(&id);
                                    if let Some(next) = adapter.detect_open_question(prev, &entries) {
                                        guard.insert(id, next);
                                    }
                                }
                                let cleared_user = if let Ok(mut guard) =
                                    last_unanswered_user_by_sub.lock()
                                {
                                    let prev = guard.remove(&id);
                                    if let Some(next) = update_last_unanswered_user(prev, &entries)
                                    {
                                        guard.insert(id, next);
                                        false
                                    } else {
                                        true
                                    }
                                } else {
                                    false
                                };
                                if cleared_user
                                    && let Ok(mut guard) = last_sent_text_by_sub.lock()
                                {
                                    guard.remove(&id);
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
                                if let Ok(mut guard) = asked_by_sub.lock() {
                                    if let Some(q) = adapter.detect_open_question(None, &entries) {
                                        guard.insert(id, q);
                                    } else {
                                        guard.remove(&id);
                                    }
                                }
                                let config_follows = !initial_config.is_empty();
                                if let Ok(mut guard) = screen_permissions_by_sub.lock() {
                                    guard.remove(&id);
                                }
                                if let Ok(mut guard) = last_unanswered_user_by_sub.lock() {
                                    if let Some(text) = update_last_unanswered_user(None, &entries)
                                    {
                                        guard.insert(id, text);
                                    } else {
                                        guard.remove(&id);
                                    }
                                }
                                if let Ok(mut guard) = last_sent_text_by_sub.lock() {
                                    guard.remove(&id);
                                }
                                if let Ok(mut guard) = stopped_returned_draft_by_sub.lock() {
                                    guard.remove(&id);
                                }
                                #[allow(deprecated)] // `refuses_images` is retired on wire for buf FILE compatibility (ADR-0086).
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
                                if let Ok(mut guard) = asked_by_sub.lock() {
                                    guard.remove(&id);
                                }
                                if let Ok(mut guard) = screen_permissions_by_sub.lock() {
                                    guard.remove(&id);
                                }
                                if let Ok(mut guard) = last_unanswered_user_by_sub.lock() {
                                    guard.remove(&id);
                                }
                                if let Ok(mut guard) = last_sent_text_by_sub.lock() {
                                    guard.remove(&id);
                                }
                                if let Ok(mut guard) = stopped_returned_draft_by_sub.lock() {
                                    guard.remove(&id);
                                }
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
                                    state: Arc::clone(&state),
                                    paths: paths.clone(),
                                    out_tx: out_tx.clone(),
                                    internal_tx: internal_tx.clone(),
                                    cancel_rx,
                                };
                                let task = tokio::spawn(run_open_subscription(cfg));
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
                                if let Ok(mut guard) = asked_by_sub.lock() {
                                    guard.remove(&id);
                                }
                                if let Ok(mut guard) = screen_permissions_by_sub.lock() {
                                    guard.remove(&id);
                                }
                                if let Ok(mut guard) = last_unanswered_user_by_sub.lock() {
                                    guard.remove(&id);
                                }
                                if let Ok(mut guard) = last_sent_text_by_sub.lock() {
                                    guard.remove(&id);
                                }
                                if let Ok(mut guard) = stopped_returned_draft_by_sub.lock() {
                                    guard.remove(&id);
                                }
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
                                let st = Arc::clone(&state);
                                let cl = caller.clone();
                                let tx = out_tx.clone();
                                let int_tx = internal_tx.clone();
                                let stopped_map = Arc::clone(&stopped_returned_draft_by_sub);
                                let last_sent_map = Arc::clone(&last_sent_text_by_sub);
                                let replace_draft = send_req.replace_draft;
                                tokio::spawn(async move {
                                    let outcome = send_chat_message_to_terminal(
                                        &st,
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
                                let st = Arc::clone(&state);
                                let cl = caller.clone();
                                let tx = out_tx.clone();
                                let unanswered_map = Arc::clone(&last_unanswered_user_by_sub);
                                let last_sent_map = Arc::clone(&last_sent_text_by_sub);
                                let stopped_map = Arc::clone(&stopped_returned_draft_by_sub);
                                tokio::spawn(async move {
                                    let adapter = match known_adapter {
                                        Some(adapter) => Some(adapter),
                                        None => resolve_terminal_facts(&st, &reference)
                                            .await
                                            .and_then(|facts| {
                                                facts
                                                    .app
                                                    .as_deref()
                                                    .and_then(|app| st.chat_adapters.get(app))
                                            }),
                                    };
                                    let action = adapter
                                        .as_ref()
                                        .map_or(StopAction::Interrupt, |a| a.stop_action());
                                    let hands_back =
                                        adapter.as_ref().is_some_and(|a| a.hands_back());
                                    let outcome = stop_agent_turn_in_terminal(
                                        &st, &cl, &reference, action,
                                    )
                                    .await;
                                    let payload = match outcome {
                                        Ok(()) => {
                                            if hands_back {
                                                let returned = unanswered_map
                                                    .lock()
                                                    .ok()
                                                    .and_then(|g| g.get(&id).cloned())
                                                    .or_else(|| {
                                                        last_sent_map
                                                            .lock()
                                                            .ok()
                                                            .and_then(|g| g.get(&id).cloned())
                                                    });
                                                if let Some(text) = returned
                                                    && let Ok(mut guard) = stopped_map.lock()
                                                {
                                                    guard.insert(id, text);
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
                                let st = Arc::clone(&state);
                                let adapter_paths = paths.clone();
                                let tx = out_tx.clone();
                                tokio::spawn(async move {
                                    let commands = match reference {
                                        Some(ref r) => {
                                            match resolve_terminal_facts(&st, r).await {
                                                Some(facts) if !facts.remote_machine => {
                                                    match facts
                                                        .app
                                                        .as_deref()
                                                        .and_then(|app| st.chat_adapters.get(app))
                                                    {
                                                        Some(adapter) => {
                                                            adapter
                                                                .commands(&facts, &adapter_paths)
                                                                .await
                                                        }
                                                        None => Vec::new(),
                                                    }
                                                }
                                                _ => Vec::new(),
                                            }
                                        }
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
                                let st = Arc::clone(&state);
                                let cl = caller.clone();
                                let tx = out_tx.clone();
                                let int_tx = internal_tx.clone();
                                tokio::spawn(async move {
                                    let outcome = if !caller_may_control(&st, &cl) {
                                        Err(ConfigFailureReason::Forbidden)
                                    } else if let Some(session) =
                                        find_live_local_core_for_terminal(&st, &reference).await
                                    {
                                        let screen_ok = if adapter.checks_screen_before_send() {
                                            match session
                                                .terminal_read(TerminalReadParams {
                                                    caller: None,
                                                    lines: Some(0),
                                                    terminal: reference.address.clone(),
                                                })
                                                .await
                                            {
                                                Ok(read) => match adapter.detect_screen(&read.text) {
                                                    ScreenState::Ready => {
                                                        let _ = int_tx.send(
                                                            InternalEvent::ScreenState {
                                                                id,
                                                                state: ScreenState::Ready,
                                                                blocked_at_ms: None,
                                                            },
                                                        );
                                                        if adapter
                                                            .read_input_draft(&read.text)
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
                                                },
                                                Err(_) => Err(ConfigFailureReason::Unavailable),
                                            }
                                        } else {
                                            Ok(())
                                        };
                                        match screen_ok {
                                            Ok(()) => {
                                                adapter
                                                    .set_config(
                                                        &session,
                                                        &reference.address,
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
                                uploads.receive(id, slice, references.get(&id).cloned());
                            }
                            channel_request::Payload::ImageCancel(cancel) => {
                                uploads.cancel(id, cancel.seq);
                            }
                            channel_request::Payload::Older(older_req) => {
                                let (entries, more) = feeds
                                    .get_mut(&id)
                                    .map(|active| active.feed.older(CONVERSATIONS_OLDER_PAGE_COUNT))
                                    .unwrap_or_else(|| (Vec::new(), false));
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
                                let st = Arc::clone(&state);
                                let tx = out_tx.clone();
                                tokio::spawn(async move {
                                    let text = match target {
                                        Some((ref r, ref adapter)) => {
                                            read_terminal_suggestion(&st, r, adapter).await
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
                                if !caller_may_control(&state, &caller) {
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
                                enum ScreenAnswerClaim {
                                    Claimed(ActiveScreenPermission),
                                    Stale,
                                    NotScreenPermission,
                                }
                                let screen_claim = {
                                    if let Ok(mut guard) = screen_permissions_by_sub.lock() {
                                        if let Some(perm) = guard.get_mut(&id)
                                            && perm.entry_id == answer_req.entry
                                        {
                                            let key_allowed = answer_req.keys.len() == 1
                                                && perm
                                                    .allowed_keys
                                                    .iter()
                                                    .any(|k| k == &answer_req.keys[0]);
                                            if perm.answered || !key_allowed {
                                                ScreenAnswerClaim::Stale
                                            } else {
                                                perm.answered = true;
                                                ScreenAnswerClaim::Claimed(perm.clone())
                                            }
                                        } else {
                                            ScreenAnswerClaim::NotScreenPermission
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
                                        let st = Arc::clone(&state);
                                        let cl = caller.clone();
                                        let tx = out_tx.clone();
                                        let int_tx = internal_tx.clone();
                                        let perms_map = Arc::clone(&screen_permissions_by_sub);
                                        let keys = answer_req.keys;
                                        tokio::spawn(async move {
                                            let outcome = answer_screen_permission(
                                                &st,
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
                                    .lock()
                                    .ok()
                                    .and_then(|g| g.get(&id).cloned());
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
                                let st = Arc::clone(&state);
                                let cl = caller.clone();
                                let tx = out_tx.clone();
                                let int_tx = internal_tx.clone();
                                let asked_map = Arc::clone(&asked_by_sub);
                                let entry = answer_req.entry;
                                let keys = answer_req.keys;
                                tokio::spawn(async move {
                                    let outcome = answer_open_question(
                                        &st,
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
    if let Ok(mut guard) = asked_by_sub.lock() {
        guard.clear();
    }
    if let Ok(mut guard) = screen_permissions_by_sub.lock() {
        guard.clear();
    }
    uploads.close_all();
    references.clear();
}

#[allow(clippy::too_many_arguments)]
async fn answer_open_question(
    state: &Arc<DaemonRpcState>,
    caller: &SessionCaller,
    sub_id: u64,
    reference: &ConversationTerminalRef,
    adapter: &Arc<dyn ChatAdapter>,
    entry: &str,
    keys: &[String],
    since_ms: Option<u64>,
    asked_by_sub: &Arc<StdMutex<HashMap<u64, OpenQuestion>>>,
    internal_tx: &mpsc::UnboundedSender<InternalEvent>,
) -> Result<(), AnswerFailureReason> {
    if !caller_may_control(state, caller) {
        return Err(AnswerFailureReason::Forbidden);
    }
    if reference.environment_id != state.environment_id() {
        return Err(AnswerFailureReason::Unavailable);
    }
    let holder = resolve_caller_holder(caller, &state.access);
    let Ok(previous) = state.inbox.try_claim_answer_handler(
        &reference.core_id,
        &reference.address,
        holder.clone(),
        since_ms,
    ) else {
        return Err(AnswerFailureReason::Stale);
    };

    let Some(session) = find_live_local_core_for_terminal(state, reference).await else {
        state
            .inbox
            .restore_handler(&reference.core_id, &reference.address, previous);
        return Err(AnswerFailureReason::Unavailable);
    };

    if adapter.checks_screen_before_send() {
        let read = match session
            .terminal_read(TerminalReadParams {
                caller: None,
                lines: Some(0),
                terminal: reference.address.clone(),
            })
            .await
        {
            Ok(read) => read,
            Err(_) => {
                state
                    .inbox
                    .restore_handler(&reference.core_id, &reference.address, previous);
                return Err(AnswerFailureReason::Unavailable);
            }
        };
        match adapter.detect_screen(&read.text) {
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
                state
                    .inbox
                    .restore_handler(&reference.core_id, &reference.address, previous);
                return Err(AnswerFailureReason::Stale);
            }
            ScreenState::NeedsTerminal { reason } => {
                let _ = internal_tx.send(InternalEvent::ScreenState {
                    id: sub_id,
                    state: ScreenState::NeedsTerminal { reason },
                    blocked_at_ms: None,
                });
                state
                    .inbox
                    .restore_handler(&reference.core_id, &reference.address, previous);
                return Err(AnswerFailureReason::Stale);
            }
            ScreenState::Ready
            | ScreenState::RecognizedPrompt
            | ScreenState::PendingPermission(_) => {}
        }
    }

    let check_state = Arc::clone(state);
    let check_ref = reference.clone();
    let check_asked = Arc::clone(asked_by_sub);
    let check_entry = entry.to_owned();
    let still_open = Box::new(move || {
        let state = Arc::clone(&check_state);
        let reference = check_ref.clone();
        let asked_map = Arc::clone(&check_asked);
        let entry = check_entry.clone();
        Box::pin(async move {
            let still_asked = asked_map
                .lock()
                .ok()
                .and_then(|g| g.get(&sub_id).map(|a| a.entry_id == entry))
                .unwrap_or(false);
            still_asked
                && resolve_terminal_facts(&state, &reference)
                    .await
                    .and_then(|f| f.state)
                    == Some(AgentStatusState::Working)
        }) as crate::conversations::adapter::BoxFuture<'static, bool>
    });

    let outcome = adapter
        .answer(AnswerContext {
            session: &session,
            terminal_address: &reference.address,
            entry_id: entry,
            keys,
            still_open,
        })
        .await;

    if outcome.pressed > 0 {
        state
            .inbox
            .credit_chat_handler(&reference.core_id, &reference.address, holder);
    } else {
        state
            .inbox
            .restore_handler(&reference.core_id, &reference.address, previous);
    }
    outcome.result
}

fn unmark_screen_permission(
    screen_permissions: &Arc<StdMutex<HashMap<u64, ActiveScreenPermission>>>,
    sub_id: u64,
    entry_id: &str,
) {
    if let Ok(mut guard) = screen_permissions.lock()
        && let Some(cur) = guard.get_mut(&sub_id)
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
    if let Ok(mut guard) = screen_permissions.lock()
        && guard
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
#[allow(clippy::too_many_arguments)]
async fn answer_screen_permission(
    state: &Arc<DaemonRpcState>,
    caller: &SessionCaller,
    sub_id: u64,
    reference: &ConversationTerminalRef,
    adapter: &Arc<dyn ChatAdapter>,
    perm: &ActiveScreenPermission,
    keys: &[String],
    screen_permissions: &Arc<StdMutex<HashMap<u64, ActiveScreenPermission>>>,
    internal_tx: &mpsc::UnboundedSender<InternalEvent>,
) -> Result<(), AnswerFailureReason> {
    if !caller_may_control(state, caller) {
        unmark_screen_permission(screen_permissions, sub_id, &perm.entry_id);
        return Err(AnswerFailureReason::Forbidden);
    }
    if reference.environment_id != state.environment_id() {
        unmark_screen_permission(screen_permissions, sub_id, &perm.entry_id);
        return Err(AnswerFailureReason::Unavailable);
    }
    let Some(chosen_key) = keys.first().filter(|_| keys.len() == 1) else {
        remove_screen_permission(screen_permissions, sub_id, &perm.entry_id);
        return Err(AnswerFailureReason::Stale);
    };

    let holder = resolve_caller_holder(caller, &state.access);
    let Ok(previous) = state.inbox.try_claim_answer_handler(
        &reference.core_id,
        &reference.address,
        holder.clone(),
        Some(perm.detected_at_ms),
    ) else {
        remove_screen_permission(screen_permissions, sub_id, &perm.entry_id);
        return Err(AnswerFailureReason::Stale);
    };

    let Some(session) = find_live_local_core_for_terminal(state, reference).await else {
        state
            .inbox
            .restore_handler(&reference.core_id, &reference.address, previous);
        unmark_screen_permission(screen_permissions, sub_id, &perm.entry_id);
        return Err(AnswerFailureReason::Unavailable);
    };

    let read = match session
        .terminal_read(TerminalReadParams {
            caller: None,
            lines: Some(0),
            terminal: reference.address.clone(),
        })
        .await
    {
        Ok(read) => read,
        Err(_) => {
            state
                .inbox
                .restore_handler(&reference.core_id, &reference.address, previous);
            unmark_screen_permission(screen_permissions, sub_id, &perm.entry_id);
            return Err(AnswerFailureReason::Unavailable);
        }
    };

    match adapter.detect_screen(&read.text) {
        ScreenState::PendingPermission(live_entry)
            if ScreenPermissionFingerprint::from_entry(&live_entry) == perm.fingerprint
                && permission_entry_allows_key(&live_entry, chosen_key) => {}
        other => {
            remove_screen_permission(screen_permissions, sub_id, &perm.entry_id);
            let _ = internal_tx.send(InternalEvent::ScreenState {
                id: sub_id,
                state: other,
                blocked_at_ms: None,
            });
            state
                .inbox
                .restore_handler(&reference.core_id, &reference.address, previous);
            return Err(AnswerFailureReason::Stale);
        }
    }

    let blocked_identity = session
        .terminal_get(&reference.address)
        .await
        .ok()
        .and_then(|term| {
            let blocked = term
                .status
                .as_ref()
                .is_some_and(|s| s.state == AgentStatusState::Blocked);
            blocked
                .then_some(term.status_ms)
                .flatten()
                .map(|blocked_at| (term.turn, blocked_at))
        });

    let check_perms = Arc::clone(screen_permissions);
    let check_entry = perm.entry_id.clone();
    let still_open = Box::new(move || {
        let perms = Arc::clone(&check_perms);
        let entry_id = check_entry.clone();
        Box::pin(async move {
            perms
                .lock()
                .ok()
                .and_then(|g| g.get(&sub_id).map(|cur| cur.entry_id == entry_id))
                .unwrap_or(false)
        }) as crate::conversations::adapter::BoxFuture<'static, bool>
    });

    let outcome = adapter
        .answer(AnswerContext {
            session: &session,
            terminal_address: &reference.address,
            entry_id: &perm.entry_id,
            keys,
            still_open,
        })
        .await;

    if outcome.pressed > 0 {
        state
            .inbox
            .credit_chat_handler(&reference.core_id, &reference.address, holder.clone());
        if let Some((turn, blocked_at)) = blocked_identity {
            state.inbox.record_answered_request(
                &reference.core_id,
                &reference.address,
                turn,
                blocked_at,
                holder,
                Some(InboxQuickReplyInput {
                    kind: InboxQuickReplyInputKind::Key as i32,
                    value: chosen_key.clone(),
                    keys: Vec::new(),
                }),
            );
        }
    } else {
        state
            .inbox
            .restore_handler(&reference.core_id, &reference.address, previous);
        if outcome.result == Err(AnswerFailureReason::Stale) {
            remove_screen_permission(screen_permissions, sub_id, &perm.entry_id);
        } else {
            unmark_screen_permission(screen_permissions, sub_id, &perm.entry_id);
        }
    }
    outcome.result
}
