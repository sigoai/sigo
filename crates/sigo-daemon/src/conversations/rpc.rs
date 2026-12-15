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
use std::sync::Arc;
use std::time::Duration;

use herdr_client::error::CoreError;
use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::{
    CoreErrorKind, InterruptOutcome, InterruptResult, KeysResult, METHOD_TERMINAL_INTERRUPT,
    METHOD_TERMINAL_KEYS, METHOD_TERMINAL_SEND, SendResult, TerminalInterruptParams,
    TerminalKeysParams, TerminalReadParams, TerminalSendParams, TerminalState,
};
use sigo_channel::rpc::{RpcContext, RpcRequestReader, RpcResponseWriter, RpcServer, Trailer};
use sigo_protocol::METHOD_CONVERSATIONS_CHANNEL;
use sigo_protocol::conversations::v1::{
    ChannelEndReason, ChannelErrorCode, ChannelRequest, ChannelResponse, ConversationTerminalRef,
    EndEvent, EntriesEvent, ErrorEvent, ImageFailureReason, NotStartedEvent, OlderEvent,
    OpenedEvent, SendFailedEvent, SendFailureReason, SentEvent, StopFailedEvent, StopFailureReason,
    StoppedEvent, SuggestionEvent, UnavailableEvent, UnavailableReason, channel_request,
    channel_response,
};
use tokio::sync::{mpsc, watch};

use crate::access::SessionCaller;
use crate::conversations::budget::{FRAME_ENTRIES_BUDGET, chunk_within_budget};
use crate::conversations::claude::{
    FeedEvent, OpenFeed, claude_suggestion, resolve_claude_conversation, start_claude_feed,
};
use crate::conversations::codex::{
    codex_report_path, resolve_codex_conversation, start_codex_feed,
};
use crate::conversations::images::{
    ChatImageUploads, SaveImageFn, put_terminal_file, terminal_image_extension,
    terminal_image_path_argument,
};
use crate::conversations::{
    AGY_BRIDGE_APP, ANTIGRAVITY_APP, CLAUDE_CODE_APP, CODEX_APP, CODEX_CHAT_LABEL,
    CONVERSATIONS_MAX_SUBSCRIPTIONS, CONVERSATIONS_OLDER_PAGE_COUNT,
    CONVERSATIONS_OPEN_LATEST_COUNT, is_valid_conversation_message_text,
};
use crate::peer::PeerCredentials;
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
    pid: Option<u32>,
    remote_machine: bool,
    codex_chat: Option<String>,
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
            pid: None,
            remote_machine: true,
            codex_chat: None,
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
        return Some(TerminalFacts {
            app,
            pid,
            remote_machine: false,
            codex_chat,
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
            return Some(TerminalFacts {
                app,
                pid: None,
                remote_machine: true,
                codex_chat: None,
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
        Ok(_) => Ok(()),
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
    out_tx: mpsc::UnboundedSender<ChannelResponse>,
    internal_tx: mpsc::UnboundedSender<InternalEvent>,
    cancel_rx: watch::Receiver<bool>,
}

async fn run_open_subscription(mut cfg: OpenTaskConfig) {
    let mut told_not_started = false;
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
                        start_claude_feed(
                            cfg.claude_home.clone(),
                            conv,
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
            ANTIGRAVITY_APP | AGY_BRIDGE_APP => Err(UnavailableReason::NotLaunchedBySigo),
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
            Err(reason) if is_not_started_reason(reason) => {
                if !told_not_started {
                    told_not_started = true;
                    let _ = cfg.out_tx.send(ChannelResponse {
                        id: cfg.id,
                        payload: Some(channel_response::Payload::NotStarted(NotStartedEvent {})),
                    });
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
    let claude_home = resolve_claude_home();
    let codex_reports = state.state_dir.join("codex-chat");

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
    mut revocation_rx: Option<watch::Receiver<bool>>,
    writer_closed_rx: &mut watch::Receiver<bool>,
    out_tx: mpsc::UnboundedSender<ChannelResponse>,
) {
    let (internal_tx, mut internal_rx) = mpsc::unbounded_channel::<InternalEvent>();
    let mut openings: HashMap<u64, OpeningHandle> = HashMap::new();
    let mut feeds: HashMap<u64, OpenFeed> = HashMap::new();
    let mut references: HashMap<u64, ConversationTerminalRef> = HashMap::new();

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
                        let opened = OpenedEvent {
                            conversation_id: feed.conversation_id.clone(),
                            entries: std::mem::take(&mut feed.initial_entries),
                            more: feed.initial_more,
                            refuses_images: false,
                            cursor: None,
                            from: None,
                        };
                        feeds.insert(id, feed);
                        let _ = out_tx.send(ChannelResponse {
                            id,
                            payload: Some(channel_response::Payload::Opened(opened)),
                        });
                    }
                    InternalEvent::Feed { id, event } => {
                        if !feeds.contains_key(&id) {
                            continue;
                        }
                        match event {
                            FeedEvent::Entries(entries) => {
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
                            FeedEvent::Unreadable => {
                                if let Some(mut feed) = feeds.remove(&id) {
                                    feed.stop();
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
                                let st = Arc::clone(&state);
                                let cl = caller.clone();
                                let tx = out_tx.clone();
                                tokio::spawn(async move {
                                    let payload = match send_chat_message_to_terminal(
                                        &st,
                                        &cl,
                                        &reference,
                                        send_req.text,
                                    )
                                    .await
                                    {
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
                                let st = Arc::clone(&state);
                                let cl = caller.clone();
                                let tx = out_tx.clone();
                                tokio::spawn(async move {
                                    let payload = match stop_agent_turn_in_terminal(
                                        &st,
                                        &cl,
                                        &reference,
                                    )
                                    .await
                                    {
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
    uploads.close_all();
    references.clear();
}
