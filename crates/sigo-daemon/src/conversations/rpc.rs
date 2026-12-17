//! Bidirectional `ConversationsService/Channel` RPC handler (ADR-0012, ADR-0072, SIGO-845).
//!
//! Guarantees:
//! - Immediate revocation teardown: selects on `revocation_receiver()` from `SessionCaller::Relay`,
//!   emits `EndEvent { reason: AccessRevoked }`, and stops all open feeds immediately.
//! - `MuxStream::send` cancel-safety: `resp.send(...)` runs sequentially in its own loop and is
//!   NEVER dropped mid-message inside `tokio::select!`.
//! - Zero idle wakeups: transcript/session watchers are spawned ONLY while a client has an active
//!   subscription and are aborted immediately on `close`, revocation, or stream drop.

use std::collections::HashMap;
use std::path::PathBuf;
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
use sigo_protocol::conversations::v1::{
    AnswerFailedEvent, AnswerFailureReason, AnsweredEvent, CallerConversation, ChannelEndReason,
    ChannelErrorCode, ChannelRequest, ChannelResponse, CommandsEvent, ConfigEvent,
    ConfigFailedEvent, ConfigFailureReason, ConfigSetEvent, ConversationEntry,
    ConversationTerminalRef, EndEvent, EntriesEvent, ErrorEvent, GetCallerContextRequest,
    GetCallerContextResponse, ImageFailureReason, MessageKind, NotStartedEvent, OlderEvent,
    OpenedEvent, SendFailedEvent, SendFailureReason, SentEvent, StopFailedEvent, StopFailureReason,
    StoppedEvent, SuggestionEvent, UnavailableEvent, UnavailableReason, channel_request,
    channel_response, conversation_entry,
};
use sigo_protocol::{
    DOMAIN_CODE_PERMISSION_DENIED, METHOD_CONVERSATIONS_CHANNEL,
    METHOD_CONVERSATIONS_GET_CALLER_CONTEXT,
};
use sigo_rpc::{RpcContext, RpcRequestReader, RpcResponseWriter, RpcServer, StatusCode, Trailer};
use tokio::sync::{mpsc, watch};

use crate::access::SessionCaller;
use crate::agent_context::{AgentContext, CallerPane, classify_native_caller};
use crate::agents::inbox_service::resolve_caller_holder;
use crate::agents::projection::ANSWER_KEY_PAUSE_MS;
use crate::chat_bridge::bridge_agent_for_app;
use crate::conversations::bridge::{BridgeFeedHandle, connect_bridge_feed};
use crate::conversations::budget::{FRAME_ENTRIES_BUDGET, chunk_within_budget};
use crate::conversations::claude::{
    FeedEvent, OpenFeed, claude_suggestion, parse_iso_unix_ms, resolve_claude_conversation,
    start_claude_feed,
};
use crate::conversations::codex::{
    codex_report_path, resolve_codex_conversation, start_codex_feed,
};
use crate::conversations::commands::list_claude_commands;
use crate::conversations::hooks::claude_permission_path;
use crate::conversations::images::{
    ChatImageUploads, SaveImageFn, put_terminal_file, terminal_image_extension,
    terminal_image_path_argument,
};
use crate::conversations::{
    ANTIGRAVITY_APP, CLAUDE_CHAT_LABEL, CLAUDE_CODE_APP, CODEX_APP, CODEX_CHAT_LABEL,
    CONVERSATIONS_MAX_SUBSCRIPTIONS, CONVERSATIONS_OLDER_PAGE_COUNT,
    CONVERSATIONS_OPEN_LATEST_COUNT, is_valid_answer_keys, is_valid_conversation_message_text,
};
use crate::peer::{PeerCredentials, PeerOrigin};
use crate::relay_link::read_environment_snapshot;
use crate::rpc_server::DaemonRpcState;

const NOT_STARTED_POLL_INTERVAL: Duration = Duration::from_millis(1000);
const CORE_INPUT_TIMEOUT: Duration = Duration::from_secs(15);
const INTERRUPT_WATCH_SECONDS: f64 = 5.0;

/// Resolves the Claude home directory (`SIGO_CLAUDE_HOME` override or `$HOME/.claude`).
pub fn resolve_claude_home() -> PathBuf {
    if let Some(override_dir) = std::env::var_os("SIGO_CLAUDE_HOME")
        && !override_dir.is_empty()
    {
        return PathBuf::from(override_dir);
    }
    if let Some(home) = std::env::var_os("HOME")
        && !home.is_empty()
    {
        return PathBuf::from(home).join(".claude");
    }
    PathBuf::from(".claude")
}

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
    let agent = facts.app?;
    if facts.remote_machine
        || pane.agent.as_ref() != Some(&agent)
        || pane.foreground_pid != facts.pid
    {
        return None;
    }
    let id = match agent.as_str() {
        CLAUDE_CODE_APP => {
            let pid = facts.pid?;
            let claude_home = state.claude_home.clone();
            tokio::task::spawn_blocking(move || {
                resolve_claude_conversation(&claude_home, Some(pid))
            })
            .await
            .ok()?
            .ok()?
            .session_id
        }
        CODEX_APP => {
            let path = codex_report_path(
                &state.state_dir.join("codex-chat"),
                facts.codex_chat.as_deref()?,
            )?;
            tokio::task::spawn_blocking(move || resolve_codex_conversation(&path))
                .await
                .ok()?
                .ok()?
                .session_id
        }
        _ => return None,
    };
    Some(CallerConversation { agent, id })
}

fn caller_may_control(state: &DaemonRpcState, caller: &SessionCaller) -> bool {
    match caller {
        SessionCaller::Local(peer) => peer.is_local_owner,
        SessionCaller::Relay(ctx) => {
            state.allow_remote_writes && ctx.is_active_trusted(&state.access)
        }
    }
}

#[derive(Debug, Clone)]
struct TerminalFacts {
    app: Option<String>,
    state: Option<AgentStatusState>,
    pid: Option<u32>,
    remote_machine: bool,
    codex_chat: Option<String>,
    claude_chat: Option<String>,
}

#[derive(Debug, Clone)]
struct AskedQuestion {
    entry: String,
    at_ms: Option<u64>,
}

fn update_open_question(
    mut current: Option<AskedQuestion>,
    entries: &[ConversationEntry],
) -> Option<AskedQuestion> {
    for entry in entries {
        if let Some(conversation_entry::Kind::Message(m)) = entry.kind.as_ref() {
            if m.kind == MessageKind::Assistant as i32 && m.ask.is_some() {
                let at_ms =
                    m.at.as_deref()
                        .and_then(parse_iso_unix_ms)
                        .and_then(|ms| u64::try_from(ms).ok());
                current = Some(AskedQuestion {
                    entry: m.id.clone(),
                    at_ms,
                });
            } else if m.kind == MessageKind::User as i32
                || m.kind == MessageKind::NewConversation as i32
            {
                current = None;
            }
        }
    }
    current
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
        return Some(TerminalFacts {
            app: None,
            state: None,
            pid: None,
            remote_machine: true,
            codex_chat: None,
            claude_chat: None,
        });
    }
    if let Some((_, session)) = state.streams.find_core_session(&reference.core_id).await {
        let term = session.terminal_get(&reference.address).await.ok()?;
        let app = term
            .status
            .as_ref()
            .and_then(|s| s.app.as_deref())
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let term_state = term.status.as_ref().map(|s| s.state.clone());
        let pid = term
            .foreground
            .as_ref()
            .and_then(|fg| u32::try_from(fg.pid).ok())
            .filter(|&p| p > 0);
        let codex_chat = term
            .labels
            .get(CODEX_CHAT_LABEL)
            .filter(|s| !s.is_empty())
            .cloned();
        let claude_chat = term
            .labels
            .get(CLAUDE_CHAT_LABEL)
            .filter(|s| !s.is_empty())
            .cloned();
        return Some(TerminalFacts {
            app,
            state: term_state,
            pid,
            remote_machine: false,
            codex_chat,
            claude_chat,
        });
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
            return Some(TerminalFacts {
                app,
                state: term_state,
                pid: None,
                remote_machine: true,
                codex_chat: None,
                claude_chat: None,
            });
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

async fn send_chat_message_to_terminal(
    state: &DaemonRpcState,
    caller: &SessionCaller,
    reference: &ConversationTerminalRef,
    text: String,
) -> Result<(), SendFailureReason> {
    if !caller_may_control(state, caller) {
        return Err(SendFailureReason::Forbidden);
    }
    let Some(session) = find_live_local_core_for_terminal(state, reference).await else {
        return Err(SendFailureReason::Unavailable);
    };
    let opts = CoreRpcCallOptions {
        timeout: Some(CORE_INPUT_TIMEOUT),
        write: true,
    };
    // Clear any draft text left in the agent's own input box before pasting the new message (decision 0119 §8).
    let clear_keys = vec!["ctrl+u".to_owned(); 64];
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
        return Err(map_send_core_error(&err));
    }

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
            let holder = resolve_caller_holder(caller, &state.access);
            state
                .inbox
                .credit_chat_handler(&reference.core_id, &reference.address, holder);
            Ok(())
        }
        Err(err) => Err(map_send_core_error(&err)),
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

async fn read_terminal_suggestion(
    state: &DaemonRpcState,
    reference: &ConversationTerminalRef,
) -> Option<String> {
    let facts = resolve_terminal_facts(state, reference).await?;
    if facts.remote_machine || facts.app.as_deref() != Some(CLAUDE_CODE_APP) {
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
    claude_suggestion(&read.text)
}

enum InternalEvent {
    FeedOpened { id: u64, feed: OpenFeed },
    OpenFinished { id: u64 },
    Feed { id: u64, event: FeedEvent },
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
    claude_home: PathBuf,
    codex_reports: PathBuf,
    bridges_dir: PathBuf,
    out_tx: mpsc::UnboundedSender<ChannelResponse>,
    internal_tx: mpsc::UnboundedSender<InternalEvent>,
    cancel_rx: watch::Receiver<bool>,
}

async fn run_open_subscription(mut cfg: OpenTaskConfig) {
    let mut told: Option<&'static str> = None;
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
        if facts.remote_machine {
            send_unavailable(&cfg.out_tx, cfg.id, UnavailableReason::RemoteMachine);
            let _ = cfg
                .internal_tx
                .send(InternalEvent::OpenFinished { id: cfg.id });
            return;
        }
        let Some(app) = facts.app.as_deref() else {
            send_unavailable(&cfg.out_tx, cfg.id, UnavailableReason::NotAgentTerminal);
            let _ = cfg
                .internal_tx
                .send(InternalEvent::OpenFinished { id: cfg.id });
            return;
        };

        let resolved: Result<OpenFeed, UnavailableReason> = match app {
            CLAUDE_CODE_APP => {
                let ch = cfg.claude_home.clone();
                let pid = facts.pid;
                let res =
                    tokio::task::spawn_blocking(move || resolve_claude_conversation(&ch, pid))
                        .await
                        .unwrap_or(Err(UnavailableReason::InvalidSessionFile));
                match res {
                    Ok(conv) => {
                        let (ftx, mut frx) = mpsc::unbounded_channel();
                        let forward_tx = cfg.internal_tx.clone();
                        let sub_id = cfg.id;
                        tokio::spawn(async move {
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
                        let permission_path = facts
                            .claude_chat
                            .as_deref()
                            .and_then(|token| claude_permission_path(&cfg.codex_reports, token));
                        start_claude_feed(
                            cfg.claude_home.clone(),
                            conv,
                            permission_path,
                            CONVERSATIONS_OPEN_LATEST_COUNT,
                            NOT_STARTED_POLL_INTERVAL,
                            ftx,
                        )
                        .await
                        .map_err(|_| UnavailableReason::TranscriptNotFound)
                    }
                    Err(reason) => Err(reason),
                }
            }
            CODEX_APP => {
                let report_path = facts
                    .codex_chat
                    .as_deref()
                    .and_then(|token| codex_report_path(&cfg.codex_reports, token));
                let Some(report_path) = report_path else {
                    send_unavailable(&cfg.out_tx, cfg.id, UnavailableReason::NotLaunchedBySigo);
                    let _ = cfg
                        .internal_tx
                        .send(InternalEvent::OpenFinished { id: cfg.id });
                    return;
                };
                let rp = report_path.clone();
                let res = tokio::task::spawn_blocking(move || resolve_codex_conversation(&rp))
                    .await
                    .unwrap_or(Err(UnavailableReason::UnreadableTranscript));
                match res {
                    Ok(report) => {
                        let (ftx, mut frx) = mpsc::unbounded_channel();
                        let forward_tx = cfg.internal_tx.clone();
                        let sub_id = cfg.id;
                        tokio::spawn(async move {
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
                        start_codex_feed(
                            report_path,
                            report,
                            CONVERSATIONS_OPEN_LATEST_COUNT,
                            NOT_STARTED_POLL_INTERVAL,
                            ftx,
                        )
                        .await
                        .map_err(|_| UnavailableReason::TranscriptNotFound)
                    }
                    Err(reason) => Err(reason),
                }
            }
            ANTIGRAVITY_APP => Err(UnavailableReason::NotLaunchedBySigo),
            other if bridge_agent_for_app(Some(other)).is_some() => match facts.pid {
                Some(pid) => {
                    let socket_path = cfg.bridges_dir.join(format!("{pid}.sock"));
                    connect_bridge_feed(&socket_path, CONVERSATIONS_OPEN_LATEST_COUNT).await
                }
                None => Err(UnavailableReason::NotLaunchedBySigo),
            },
            _ => Err(UnavailableReason::UnsupportedAgent),
        };

        if *cfg.cancel_rx.borrow() {
            return;
        }

        match resolved {
            Ok(mut feed) => {
                if feed.unreadable {
                    feed.stop();
                    send_unavailable(&cfg.out_tx, cfg.id, UnavailableReason::UnreadableTranscript);
                    let _ = cfg
                        .internal_tx
                        .send(InternalEvent::OpenFinished { id: cfg.id });
                    return;
                }
                let _ = cfg
                    .internal_tx
                    .send(InternalEvent::FeedOpened { id: cfg.id, feed });
                return;
            }
            Err(reason)
                if is_not_started_reason(reason) || reason == UnavailableReason::AgentSignedOut =>
            {
                let signed_out = reason == UnavailableReason::AgentSignedOut;
                let waiting = if signed_out {
                    "agent_signed_out"
                } else {
                    "not_started"
                };
                if told != Some(waiting) {
                    told = Some(waiting);
                    if signed_out {
                        send_unavailable(&cfg.out_tx, cfg.id, UnavailableReason::AgentSignedOut);
                    } else {
                        let _ = cfg.out_tx.send(ChannelResponse {
                            id: cfg.id,
                            payload: Some(channel_response::Payload::NotStarted(NotStartedEvent {
                                config: Vec::new(),
                            })),
                        });
                    }
                }
                tokio::select! {
                    _ = cfg.cancel_rx.wait_for(|&v| v) => return,
                    _ = tokio::time::sleep(NOT_STARTED_POLL_INTERVAL) => {}
                }
            }
            Err(reason) => {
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
    let claude_home = state.claude_home.clone();
    let codex_reports = state.state_dir.join("codex-chat");
    let bridges_dir = state.state_dir.join("chat-bridges");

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
            claude_home,
            codex_reports,
            bridges_dir,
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
    claude_home: PathBuf,
    codex_reports: PathBuf,
    bridges_dir: PathBuf,
    mut revocation_rx: Option<watch::Receiver<bool>>,
    writer_closed_rx: &mut watch::Receiver<bool>,
    out_tx: mpsc::UnboundedSender<ChannelResponse>,
) {
    let (internal_tx, mut internal_rx) = mpsc::unbounded_channel::<InternalEvent>();
    let mut openings: HashMap<u64, OpeningHandle> = HashMap::new();
    let mut feeds: HashMap<u64, OpenFeed> = HashMap::new();
    let mut references: HashMap<u64, ConversationTerminalRef> = HashMap::new();
    let asked_by_sub: Arc<StdMutex<HashMap<u64, AskedQuestion>>> =
        Arc::new(StdMutex::new(HashMap::new()));
    let bridge_image_targets: Arc<
        StdMutex<HashMap<u64, (ConversationTerminalRef, BridgeFeedHandle)>>,
    > = Arc::new(StdMutex::new(HashMap::new()));

    let save_state = Arc::clone(&state);
    let save_caller = caller.clone();
    let save_bridges = Arc::clone(&bridge_image_targets);
    let save_fn: SaveImageFn = Arc::new(move |reference, media_type, bytes, mut cancel_rx| {
        let state = Arc::clone(&save_state);
        let caller = save_caller.clone();
        let bridges = Arc::clone(&save_bridges);
        Box::pin(async move {
            let matched_bridge = bridges.lock().ok().and_then(|map| {
                map.values()
                    .find(|(r, _)| {
                        r.environment_id == reference.environment_id
                            && r.core_id == reference.core_id
                            && r.address == reference.address
                    })
                    .map(|(_, h)| h.clone())
            });
            if let Some(handle) = matched_bridge {
                if handle.refuses_images() {
                    return Err(ImageFailureReason::Unavailable);
                }
                if !caller_may_control(&state, &caller) {
                    return Err(ImageFailureReason::Forbidden);
                }
                if terminal_image_extension(&media_type).is_none() {
                    return Err(ImageFailureReason::Invalid);
                }
                return handle.attach_image(media_type, &bytes).await;
            }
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
                    InternalEvent::OpenFinished { id } => {
                        openings.remove(&id);
                        if !feeds.contains_key(&id) {
                            references.remove(&id);
                        }
                    }
                    InternalEvent::FeedOpened { id, mut feed } => {
                        if openings.remove(&id).is_none() {
                            feed.stop();
                            continue;
                        }
                        let mut initial_config = Vec::new();
                        if let Some(handle) = feed.bridge.clone() {
                            let (ftx, mut frx) = mpsc::unbounded_channel();
                            let forward_tx = internal_tx.clone();
                            let forward_task = tokio::spawn(async move {
                                while let Some(ev) = frx.recv().await {
                                    if forward_tx
                                        .send(InternalEvent::Feed { id, event: ev })
                                        .is_err()
                                    {
                                        break;
                                    }
                                }
                            });
                            feed.handles.push(forward_task);
                            let (latest, more, history, from, cfg) =
                                handle.activate(CONVERSATIONS_OPEN_LATEST_COUNT, ftx);
                            feed.initial_entries = latest;
                            feed.initial_more = more;
                            feed.history = history;
                            feed.from = from;
                            initial_config = cfg;
                            if let Some(r) = references.get(&id).cloned()
                                && let Ok(mut guard) = bridge_image_targets.lock()
                            {
                                guard.insert(id, (r, handle));
                            }
                        }
                        let config_follows = !initial_config.is_empty();
                        let initial_entries = std::mem::take(&mut feed.initial_entries);
                        if let Ok(mut guard) = asked_by_sub.lock() {
                            if let Some(q) = update_open_question(None, &initial_entries) {
                                guard.insert(id, q);
                            } else {
                                guard.remove(&id);
                            }
                        }
                        let opened = OpenedEvent {
                            conversation_id: feed.conversation_id.clone(),
                            entries: initial_entries,
                            more: feed.initial_more,
                            refuses_images: feed.refuses_images,
                            cursor: None,
                            from: None,
                            config_follows,
                        };
                        feeds.insert(id, feed);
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
                    }
                    InternalEvent::Feed { id, event } => {
                        if !feeds.contains_key(&id) {
                            continue;
                        }
                        match event {
                            FeedEvent::Entries(entries) => {
                                if let Ok(mut guard) = asked_by_sub.lock() {
                                    let prev = guard.remove(&id);
                                    if let Some(next) = update_open_question(prev, &entries) {
                                        guard.insert(id, next);
                                    }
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
                            FeedEvent::Unreadable => {
                                if let Some(mut feed) = feeds.remove(&id) {
                                    feed.stop();
                                }
                                if let Ok(mut guard) = bridge_image_targets.lock() {
                                    guard.remove(&id);
                                }
                                if let Ok(mut guard) = asked_by_sub.lock() {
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
                                    claude_home: claude_home.clone(),
                                    codex_reports: codex_reports.clone(),
                                    bridges_dir: bridges_dir.clone(),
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
                                if let Some(mut feed) = feeds.remove(&id) {
                                    feed.stop();
                                }
                                if let Ok(mut guard) = bridge_image_targets.lock() {
                                    guard.remove(&id);
                                }
                                if let Ok(mut guard) = asked_by_sub.lock() {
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
                                            },
                                        )),
                                    });
                                    continue;
                                };
                                let bridge_handle = feeds.get(&id).and_then(|f| f.bridge.clone());
                                let st = Arc::clone(&state);
                                let cl = caller.clone();
                                let tx = out_tx.clone();
                                tokio::spawn(async move {
                                    let outcome = if let Some(handle) = bridge_handle {
                                        if !caller_may_control(&st, &cl) {
                                            Err(SendFailureReason::Forbidden)
                                        } else {
                                            handle.send_prompt(send_req.text).await
                                        }
                                    } else {
                                        send_chat_message_to_terminal(
                                            &st,
                                            &cl,
                                            &reference,
                                            send_req.text,
                                        )
                                        .await
                                    };
                                    let payload = match outcome {
                                        Ok(()) => channel_response::Payload::Sent(SentEvent { seq }),
                                        Err(reason) => channel_response::Payload::SendFailed(
                                            SendFailedEvent {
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
                                let bridge_handle = feeds.get(&id).and_then(|f| f.bridge.clone());
                                let st = Arc::clone(&state);
                                let cl = caller.clone();
                                let tx = out_tx.clone();
                                tokio::spawn(async move {
                                    let outcome = if let Some(handle) = bridge_handle {
                                        if !caller_may_control(&st, &cl) {
                                            Err(StopFailureReason::Forbidden)
                                        } else {
                                            handle.stop_turn().await
                                        }
                                    } else {
                                        stop_agent_turn_in_terminal(&st, &cl, &reference).await
                                    };
                                    let payload = match outcome {
                                        Ok(()) => {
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
                                if let Some(handle) = feeds.get(&id).and_then(|f| f.bridge.as_ref())
                                {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::Commands(
                                            CommandsEvent {
                                                seq,
                                                commands: handle.commands(),
                                            },
                                        )),
                                    });
                                    continue;
                                }
                                let reference = references.get(&id).cloned();
                                let st = Arc::clone(&state);
                                let ch = claude_home.clone();
                                let tx = out_tx.clone();
                                tokio::spawn(async move {
                                    let commands = match reference {
                                        Some(ref r) => {
                                            match resolve_terminal_facts(&st, r).await {
                                                Some(facts)
                                                    if !facts.remote_machine
                                                        && facts.app.as_deref()
                                                            == Some(CLAUDE_CODE_APP) =>
                                                {
                                                    let pid = facts.pid;
                                                    tokio::task::spawn_blocking(move || {
                                                        list_claude_commands(&ch, pid)
                                                    })
                                                    .await
                                                    .unwrap_or_default()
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
                                if !references.contains_key(&id) || !feeds.contains_key(&id) {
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
                                }
                                let Some(handle) = feeds.get(&id).and_then(|f| f.bridge.clone())
                                else {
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
                                };
                                if !caller_may_control(&state, &caller) {
                                    let _ = out_tx.send(ChannelResponse {
                                        id,
                                        payload: Some(channel_response::Payload::ConfigFailed(
                                            ConfigFailedEvent {
                                                seq,
                                                reason: ConfigFailureReason::Forbidden as i32,
                                            },
                                        )),
                                    });
                                    continue;
                                }
                                let tx = out_tx.clone();
                                tokio::spawn(async move {
                                    let payload = match handle
                                        .set_config(cfg_req.config_id, cfg_req.value)
                                        .await
                                    {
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
                                    .map(|f| f.older(CONVERSATIONS_OLDER_PAGE_COUNT))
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
                                let reference = if feeds.contains_key(&id) {
                                    references.get(&id).cloned()
                                } else {
                                    None
                                };
                                let st = Arc::clone(&state);
                                let tx = out_tx.clone();
                                tokio::spawn(async move {
                                    let text = match reference {
                                        Some(ref r) => read_terminal_suggestion(&st, r).await,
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
                                let current_asked = asked_by_sub
                                    .lock()
                                    .ok()
                                    .and_then(|g| g.get(&id).cloned());
                                let Some(asked) = current_asked
                                    .filter(|a| a.entry == answer_req.entry)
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
                                let asked_map = Arc::clone(&asked_by_sub);
                                let entry = answer_req.entry;
                                let keys = answer_req.keys;
                                tokio::spawn(async move {
                                    let outcome = answer_open_question(
                                        &st,
                                        &cl,
                                        id,
                                        &reference,
                                        &entry,
                                        &keys,
                                        asked.at_ms,
                                        &asked_map,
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

    // Teardown: stop every active watcher, opening poller, and in-flight upload (0 idle wakeups).
    for (_, handle) in openings.drain() {
        handle.stop();
    }
    for (_, mut feed) in feeds.drain() {
        feed.stop();
    }
    if let Ok(mut guard) = bridge_image_targets.lock() {
        guard.clear();
    }
    if let Ok(mut guard) = asked_by_sub.lock() {
        guard.clear();
    }
    uploads.close_all();
    references.clear();
}

#[allow(clippy::too_many_arguments)]
async fn answer_open_question(
    state: &DaemonRpcState,
    caller: &SessionCaller,
    sub_id: u64,
    reference: &ConversationTerminalRef,
    entry: &str,
    keys: &[String],
    since_ms: Option<u64>,
    asked_by_sub: &Arc<StdMutex<HashMap<u64, AskedQuestion>>>,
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

    let mut pressed = 0usize;
    let result = async {
        let Some(session) = find_live_local_core_for_terminal(state, reference).await else {
            return Err(AnswerFailureReason::Unavailable);
        };
        let opts = CoreRpcCallOptions {
            timeout: Some(CORE_INPUT_TIMEOUT),
            write: true,
        };
        for key in keys {
            if pressed > 0 {
                tokio::time::sleep(Duration::from_millis(ANSWER_KEY_PAUSE_MS)).await;
            }
            let still_asked = asked_by_sub
                .lock()
                .ok()
                .and_then(|g| g.get(&sub_id).map(|a| a.entry == entry))
                .unwrap_or(false);
            let still_working = still_asked
                && resolve_terminal_facts(state, reference)
                    .await
                    .and_then(|f| f.state)
                    == Some(AgentStatusState::Working);
            if !still_working {
                return Err(AnswerFailureReason::Stale);
            }
            match session
                .call_typed::<_, KeysResult>(
                    METHOD_TERMINAL_KEYS,
                    &TerminalKeysParams {
                        caller: None,
                        keys: vec![key.clone()],
                        terminal: reference.address.clone(),
                    },
                    opts.clone(),
                )
                .await
            {
                Ok(_) => pressed += 1,
                Err(err) if err.is_write_outcome_unknown() => {
                    return Err(AnswerFailureReason::Unknown);
                }
                Err(_) => return Err(AnswerFailureReason::Unavailable),
            }
        }
        Ok(())
    }
    .await;

    if pressed > 0 {
        state
            .inbox
            .credit_chat_handler(&reference.core_id, &reference.address, holder);
    } else {
        state
            .inbox
            .restore_handler(&reference.core_id, &reference.address, previous);
    }
    result
}
