//! Host-daemon port adapters for the extracted `sigo-conversations` Layer 3 domain crate.

use std::any::Any;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use herdr_client::error::CoreError;
use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::{
    CoreErrorKind, InterruptOutcome, InterruptResult, KeysResult, METHOD_TERMINAL_INTERRUPT,
    METHOD_TERMINAL_KEYS, METHOD_TERMINAL_SEND, SendResult,
};
use sigo_protocol::conversations::v1::{
    CallerConversation, GetCallerContextResponse, ImageFailureReason, SendFailureReason,
    StopFailureReason,
};
use sigo_protocol::terminals::v1::TerminalRef;
use sigo_types::error::codes;
use sigo_types::error::{DomainError, ErrorKind};
use sigo_types::id::EnvironmentId;
use sigo_types::time::UnixMs;

use sigo_access::AccessManager;
use sigo_conversations::{
    AnswerClaim, AnswerKeyFailure, CallerContextPort, ChatHandlerHolder, ConversationAccessPort,
    ConversationCatalog, ConversationsConfig, InboxSeenPort, NativeCallerInput, NativeCallerPane,
    PortFuture, TerminalFacts, TerminalInputPort, TerminalStatusSnapshot,
};

use crate::peer::{PeerCredentials, PeerOrigin};
use crate::relay_link::read_environment_snapshot;
use crate::streams::TerminalStreamManager;
use sigo_inbox::{AgentContext, CallerPane};
use sigo_inbox::{AnsweredRequest, InboxHandlerRecord, InboxService};

const CORE_INPUT_TIMEOUT: Duration = Duration::from_secs(15);
const INTERRUPT_WATCH_SECONDS: f64 = 5.0;
const CORE_FILE_CHUNK_BYTES: usize = 64 * 1024;
const CORE_PUT_TIMEOUT: Duration = Duration::from_secs(10);

/// Constructor-injected host dependencies of the Conversations ports.
#[derive(Clone)]
pub(crate) struct ConversationsDeps {
    pub state_dir: PathBuf,
    pub claude_home: PathBuf,
    pub streams: TerminalStreamManager,
    pub inbox: InboxService,
    pub access: AccessManager,
    pub allow_remote_writes: bool,
}

/// Cloneable bundle of the daemon fields needed by the Conversations ports.
#[derive(Clone)]
pub(crate) struct ConversationsPort {
    state_dir: PathBuf,
    claude_home: PathBuf,
    streams: TerminalStreamManager,
    inbox: InboxService,
    access: AccessManager,
    allow_remote_writes: bool,
}

impl ConversationsPort {
    pub(crate) fn new(state: &ConversationsDeps) -> Self {
        Self {
            state_dir: state.state_dir.clone(),
            claude_home: state.claude_home.clone(),
            streams: state.streams.clone(),
            inbox: state.inbox.clone(),
            access: state.access.clone(),
            allow_remote_writes: state.allow_remote_writes,
        }
    }

    pub(crate) fn config(&self) -> ConversationsConfig {
        let mut config = ConversationsConfig::new(
            self.claude_home.clone(),
            self.state_dir.join("codex-chat"),
            self.state_dir.join("chat-bridges"),
        );
        config.state_dir.clone_from(&self.state_dir);
        config
    }

    pub(crate) fn catalog_from_port(&self) -> ConversationCatalog {
        ConversationCatalog::new(self.config(), Arc::new(self.clone()))
    }

    async fn native_caller_input_for_peer(&self, peer: &PeerCredentials) -> NativeCallerInput {
        let is_native_unix = peer.origin == PeerOrigin::UnixSocket;
        let Some(link) = read_environment_snapshot(&self.state_dir)
            .ok()
            .flatten()
            .filter(|link| link.ended.is_none())
        else {
            return NativeCallerInput {
                is_native_unix,
                ..NativeCallerInput::default()
            };
        };
        let mut input = NativeCallerInput {
            is_native_unix,
            environment_id: Some(link.environment_id.clone()),
            account_id: Some(link.account_id.clone()),
            service_origin: Some(link.service_origin.clone()),
            pane: None,
        };
        if let AgentContext::Agent(pane) =
            crate::inbox_wiring::classify_caller(peer, &self.streams, &link.environment_id).await
        {
            input.pane = pane_snapshot(&link.environment_id, &pane);
        }
        input
    }

    pub(crate) async fn resolve_caller_context(
        &self,
        peer: &PeerCredentials,
    ) -> (GetCallerContextResponse, Option<u64>) {
        let input = self.native_caller_input_for_peer(peer).await;
        self.catalog_from_port().resolve_caller_context(input).await
    }

    pub(crate) async fn caller_conversation(
        &self,
        pane: &CallerPane,
        terminal: &TerminalRef,
    ) -> Option<CallerConversation> {
        let snapshot = pane_snapshot(pane.terminal.environment_id.as_str(), pane)?;
        self.catalog_from_port()
            .caller_conversation(&snapshot, terminal)
            .await
    }

    async fn find_live_local_core_for_terminal(
        &self,
        reference: &TerminalRef,
    ) -> Option<CoreSession> {
        if reference.environment_id != self.environment_id()
            || reference.core_id.is_empty()
            || reference.terminal_id.is_empty()
            || reference.terminal_id.contains('/')
        {
            return None;
        }
        let (_, session) = self.streams.find_core_session(&reference.core_id).await?;
        let term = session.terminal_get(&reference.terminal_id).await.ok()?;
        if term.state != herdr_client::types::TerminalState::Live {
            return None;
        }
        Some(session)
    }

    async fn resolve_terminal_facts(&self, reference: &TerminalRef) -> Option<TerminalFacts> {
        if reference.environment_id != self.environment_id()
            || reference.core_id.is_empty()
            || reference.terminal_id.is_empty()
        {
            return None;
        }
        if reference.terminal_id.contains('/') {
            return Some(TerminalFacts::remote(None, None));
        }
        if let Some((_, session)) = self.streams.find_core_session(&reference.core_id).await {
            let term = session.terminal_get(&reference.terminal_id).await.ok()?;
            return Some(TerminalFacts::from_local_terminal(&term, false));
        }

        let cores = self.streams.list_core_sessions().await;
        for (_, _, session) in cores {
            let Ok(machines) = session.machine_list().await else {
                continue;
            };
            if let Some(machine) = machines
                .machines
                .into_iter()
                .find(|m| m.id == reference.core_id && !m.name.is_empty())
            {
                let routed = format!("{}/{}", machine.name, reference.terminal_id);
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
}

fn pane_snapshot(environment_id: &str, pane: &CallerPane) -> Option<NativeCallerPane> {
    Some(NativeCallerPane {
        environment_id: EnvironmentId::try_from(environment_id.to_owned()).ok()?,
        core_id: pane.terminal.core_id.clone(),
        terminal_id: pane.terminal.address.clone(),
        agent: pane.agent.clone(),
        foreground_pid: pane.foreground_pid,
        created_at: pane.created_at,
    })
}

impl TerminalInputPort for ConversationsPort {
    fn live_core_session<'a>(
        &'a self,
        reference: &'a TerminalRef,
    ) -> PortFuture<'a, Option<CoreSession>> {
        Box::pin(async move { self.find_live_local_core_for_terminal(reference).await })
    }

    fn environment_id(&self) -> String {
        read_environment_snapshot(&self.state_dir)
            .ok()
            .flatten()
            .map(|s| s.environment_id)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| self.streams.local_environment_id())
    }

    fn resolve_terminal_facts<'a>(
        &'a self,
        reference: &'a TerminalRef,
    ) -> PortFuture<'a, Option<TerminalFacts>> {
        Box::pin(async move { ConversationsPort::resolve_terminal_facts(self, reference).await })
    }

    fn read_terminal_text<'a>(
        &'a self,
        reference: &'a TerminalRef,
    ) -> PortFuture<'a, Option<String>> {
        Box::pin(async move {
            let (_, session) = self.streams.find_core_session(&reference.core_id).await?;
            let read = session
                .terminal_read(herdr_client::types::TerminalReadParams {
                    caller: None,
                    lines: Some(0),
                    terminal: reference.terminal_id.clone(),
                })
                .await
                .ok()?;
            Some(read.text)
        })
    }

    fn send_chat_message<'a>(
        &'a self,
        reference: &'a TerminalRef,
        text: String,
        clear_lines: Option<usize>,
    ) -> PortFuture<'a, Result<Option<bool>, SendFailureReason>> {
        Box::pin(async move {
            let Some(session) = self.find_live_local_core_for_terminal(reference).await else {
                return Err(SendFailureReason::Unavailable);
            };
            let opts = CoreRpcCallOptions {
                timeout: Some(CORE_INPUT_TIMEOUT),
                write: true,
            };
            // Only clear the agent's input line when replacing a confirmed user draft or a
            // Stop-returned message (ADR-0086, SIGO-1037, revised decision 0119 §8).
            if let Some(lines) = clear_lines.filter(|&lines| lines > 0) {
                let clear_keys = vec!["ctrl+u".to_owned(); lines];
                if let Err(err) = session
                    .call_typed::<_, KeysResult>(
                        METHOD_TERMINAL_KEYS,
                        &herdr_client::types::TerminalKeysParams {
                            caller: None,
                            keys: clear_keys,
                            terminal: reference.terminal_id.clone(),
                        },
                        opts.clone(),
                    )
                    .await
                {
                    return Err(map_send_core_error(&err));
                }
            }
            match session
                .call_typed::<_, SendResult>(
                    METHOD_TERMINAL_SEND,
                    &herdr_client::types::TerminalSendParams {
                        caller: None,
                        condition: None,
                        force: Some(false),
                        terminal: reference.terminal_id.clone(),
                        text,
                        timeout: None,
                        wait: Some(false),
                    },
                    opts,
                )
                .await
            {
                Ok(sent) => Ok(sent.started),
                Err(err) => Err(map_send_core_error(&err)),
            }
        })
    }

    fn stop_turn<'a>(
        &'a self,
        reference: &'a TerminalRef,
    ) -> PortFuture<'a, Result<(), StopFailureReason>> {
        Box::pin(async move {
            let Some(session) = self.find_live_local_core_for_terminal(reference).await else {
                return Err(StopFailureReason::Unavailable);
            };
            let opts = CoreRpcCallOptions {
                timeout: Some(CORE_INPUT_TIMEOUT),
                write: true,
            };
            match session
                .call_typed::<_, InterruptResult>(
                    METHOD_TERMINAL_INTERRUPT,
                    &herdr_client::types::TerminalInterruptParams {
                        terminal: reference.terminal_id.clone(),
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
        })
    }

    fn send_stop_keys<'a>(
        &'a self,
        reference: &'a TerminalRef,
        keys: Vec<String>,
    ) -> PortFuture<'a, Result<(), StopFailureReason>> {
        Box::pin(async move {
            let Some(session) = self.find_live_local_core_for_terminal(reference).await else {
                return Err(StopFailureReason::Unavailable);
            };
            let opts = CoreRpcCallOptions {
                timeout: Some(CORE_INPUT_TIMEOUT),
                write: true,
            };
            match session
                .call_typed::<_, KeysResult>(
                    METHOD_TERMINAL_KEYS,
                    &herdr_client::types::TerminalKeysParams {
                        caller: None,
                        keys,
                        terminal: reference.terminal_id.clone(),
                    },
                    opts,
                )
                .await
            {
                Ok(_) => Ok(()),
                Err(err) if err.is_write_outcome_unknown() => Err(StopFailureReason::Unknown),
                Err(_) => Err(StopFailureReason::Unavailable),
            }
        })
    }

    fn terminal_status<'a>(
        &'a self,
        reference: &'a TerminalRef,
    ) -> PortFuture<'a, Option<TerminalStatusSnapshot>> {
        Box::pin(async move {
            let session = self.find_live_local_core_for_terminal(reference).await?;
            let term = session.terminal_get(&reference.terminal_id).await.ok()?;
            Some(TerminalStatusSnapshot {
                state: term.status.as_ref().map(|status| status.state.clone()),
                status_ms: term.status_ms,
                turn: term.turn,
            })
        })
    }

    fn press_answer_key<'a>(
        &'a self,
        reference: &'a TerminalRef,
        key: &'a str,
    ) -> PortFuture<'a, Result<(), AnswerKeyFailure>> {
        Box::pin(async move {
            let Some(session) = self.find_live_local_core_for_terminal(reference).await else {
                return Err(AnswerKeyFailure::Unavailable);
            };
            let opts = CoreRpcCallOptions {
                timeout: Some(CORE_INPUT_TIMEOUT),
                write: true,
            };
            match session
                .call_typed::<_, KeysResult>(
                    METHOD_TERMINAL_KEYS,
                    &herdr_client::types::TerminalKeysParams {
                        caller: None,
                        keys: vec![key.to_owned()],
                        terminal: reference.terminal_id.clone(),
                    },
                    opts,
                )
                .await
            {
                Ok(_) => Ok(()),
                Err(err) if err.is_write_outcome_unknown() => Err(AnswerKeyFailure::Unknown),
                Err(_) => Err(AnswerKeyFailure::Unavailable),
            }
        })
    }

    fn save_terminal_image<'a>(
        &'a self,
        reference: &'a TerminalRef,
        media_type: &'a str,
        bytes: &'a [u8],
        cancel_rx: tokio::sync::watch::Receiver<bool>,
    ) -> PortFuture<'a, Result<String, ImageFailureReason>> {
        Box::pin(async move {
            let Some(session) = self.find_live_local_core_for_terminal(reference).await else {
                return Err(ImageFailureReason::Unavailable);
            };
            let Some(ext) = sigo_conversations::terminal_image_extension(media_type) else {
                return Err(ImageFailureReason::Invalid);
            };
            let name = format!("sigo-chat.{ext}");
            let mut cancel_rx = cancel_rx;
            let (path, foreground) = put_terminal_file(
                &session,
                &reference.terminal_id,
                &name,
                bytes,
                &mut cancel_rx,
            )
            .await?;
            sigo_conversations::terminal_image_path_argument(&path, foreground.as_deref())
                .ok_or(ImageFailureReason::Failed)
        })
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

impl InboxSeenPort for ConversationsPort {
    fn credit_chat_handler(&self, reference: &TerminalRef, holder: ChatHandlerHolder) {
        self.inbox.credit_chat_handler(
            reference.core_id.as_str(),
            reference.terminal_id.as_str(),
            to_handler_holder(holder),
        );
    }

    fn claim_answer_handler(
        &self,
        reference: &TerminalRef,
        holder: ChatHandlerHolder,
        since_ms: Option<UnixMs>,
    ) -> Result<AnswerClaim, DomainError> {
        let since = since_ms.and_then(|ms| u64::try_from(ms.0).ok());
        self.inbox
            .try_claim_answer_handler(
                reference.core_id.as_str(),
                reference.terminal_id.as_str(),
                to_handler_holder(holder),
                since,
            )
            .map(AnswerClaim::new)
            .map_err(|_| {
                DomainError::new(
                    ErrorKind::Conflict,
                    codes::INVALID_REQUEST,
                    "Inbox answer claim is stale.",
                )
            })
    }

    fn restore_answer_handler(&self, reference: &TerminalRef, claim: AnswerClaim) {
        let previous: Option<InboxHandlerRecord> = claim
            .into_inner::<Option<InboxHandlerRecord>>()
            .unwrap_or(None);
        self.inbox.restore_handler(
            reference.core_id.as_str(),
            reference.terminal_id.as_str(),
            previous,
        );
    }

    fn record_answered_request(
        &self,
        reference: &TerminalRef,
        turn: u64,
        blocked_at: u64,
        question: String,
        holder: ChatHandlerHolder,
        input: Option<sigo_protocol::terminals::v1::InboxQuickReplyInput>,
    ) {
        self.inbox.record_answered_request(
            reference.core_id.as_str(),
            reference.terminal_id.as_str(),
            AnsweredRequest {
                turn,
                blocked_at,
                question,
            },
            to_handler_holder(holder),
            input,
        );
    }
}

fn to_handler_holder(holder: ChatHandlerHolder) -> sigo_inbox::HandlerHolder {
    match holder {
        ChatHandlerHolder::Computer => sigo_inbox::HandlerHolder::Computer,
        ChatHandlerHolder::Device { name } => sigo_inbox::HandlerHolder::Device { name },
    }
}

pub(crate) fn catalog(state: &ConversationsDeps) -> ConversationCatalog {
    ConversationsPort::new(state).catalog_from_port()
}

pub(crate) async fn resolve_caller_context_with_pane_created(
    state: &ConversationsDeps,
    peer: &PeerCredentials,
) -> (GetCallerContextResponse, Option<u64>) {
    ConversationsPort::new(state)
        .resolve_caller_context(peer)
        .await
}

pub(crate) async fn caller_conversation(
    state: &ConversationsDeps,
    pane: &CallerPane,
    terminal: &TerminalRef,
) -> Option<CallerConversation> {
    ConversationsPort::new(state)
        .caller_conversation(pane, terminal)
        .await
}

impl ConversationAccessPort for ConversationsPort {
    fn may_control(&self, session_id: &str) -> bool {
        if session_id == "local" {
            return true;
        }
        let Some(raw) = session_id.strip_prefix("relay:") else {
            return false;
        };
        let Ok(device_id) = sigo_types::id::DeviceId::try_from(raw.to_owned()) else {
            return false;
        };
        self.allow_remote_writes && self.access.is_trusted(&device_id)
    }

    fn holder(&self, session_id: &str) -> ChatHandlerHolder {
        if let Some(raw) = session_id.strip_prefix("relay:") {
            let name = self
                .access
                .list_trusted_devices()
                .into_iter()
                .find(|device| device.id.as_str() == raw)
                .and_then(|device| device.name);
            ChatHandlerHolder::Device { name }
        } else {
            ChatHandlerHolder::Computer
        }
    }
}

impl CallerContextPort for ConversationsPort {
    fn native_caller_input(
        &self,
        peer: Arc<dyn Any + Send + Sync>,
    ) -> PortFuture<'_, NativeCallerInput> {
        Box::pin(async move {
            let Some(peer) = peer.downcast_ref::<PeerCredentials>() else {
                return NativeCallerInput::default();
            };
            self.native_caller_input_for_peer(peer).await
        })
    }
}

#[derive(serde::Deserialize)]
struct PutBeginReply {
    transfer: String,
}

#[derive(serde::Deserialize)]
struct PutChunkReply {
    bytes: usize,
}

#[derive(serde::Deserialize)]
struct PutFinishReply {
    bytes: usize,
    path: String,
}

/// Saves `bytes` next to a live terminal using `herdr-core`'s `terminal.put_*` RPCs.
/// Automatically calls `terminal.put_abort` if `cancel_rx` triggers mid-transfer or an error occurs.
async fn put_terminal_file(
    session: &CoreSession,
    address: &str,
    name: &str,
    bytes: &[u8],
    cancel_rx: &mut tokio::sync::watch::Receiver<bool>,
) -> Result<(String, Option<String>), ImageFailureReason> {
    if *cancel_rx.borrow() {
        return Err(ImageFailureReason::Failed);
    }
    let term = session
        .terminal_get(address)
        .await
        .map_err(|_| ImageFailureReason::Unavailable)?;
    if term.state != herdr_client::types::TerminalState::Live {
        return Err(ImageFailureReason::Unavailable);
    }
    let expected_pid = term.pid;
    let expected_created_ms = term.created_ms;

    let transfer = uuid::Uuid::new_v4().simple().to_string();
    let opts = CoreRpcCallOptions {
        timeout: Some(CORE_PUT_TIMEOUT),
        write: true,
    };
    let begin: PutBeginReply = session
        .call_typed(
            "terminal.put_begin",
            &serde_json::json!({
                "terminal": address,
                "name": name,
                "name": name,
                "bytes": bytes.len(),
                "transfer": transfer,
            }),
            opts.clone(),
        )
        .await
        .map_err(|_| ImageFailureReason::Failed)?;
    if begin.transfer != transfer {
        return Err(ImageFailureReason::Failed);
    }

    let mut offset = 0usize;
    while offset < bytes.len() {
        if *cancel_rx.borrow() {
            abort_core_transfer(session, &transfer).await;
            return Err(ImageFailureReason::Failed);
        }
        let end = (offset + CORE_FILE_CHUNK_BYTES).min(bytes.len());
        let encoded = {
            use base64::Engine as _;
            base64::engine::general_purpose::STANDARD
                .encode(bytes.get(offset..end).unwrap_or_default())
        };
        let chunk_params = serde_json::json!({
            "transfer": transfer,
            "offset": offset,
            "data": encoded,
        });
        let chunk_res: Result<PutChunkReply, _> = tokio::select! {
            biased;
            () = async { let _ = cancel_rx.wait_for(|&v| v).await; } => {
                abort_core_transfer(session, &transfer).await;
                return Err(ImageFailureReason::Failed);
            }
            res = session.call_typed(
                "terminal.put_chunk",
                &chunk_params,
                opts.clone(),
            ) => res,
        };
        let Ok(reply) = chunk_res else {
            abort_core_transfer(session, &transfer).await;
            return Err(ImageFailureReason::Failed);
        };
        if reply.bytes != end {
            abort_core_transfer(session, &transfer).await;
            return Err(ImageFailureReason::Failed);
        }
        offset = end;
    }

    if *cancel_rx.borrow() {
        abort_core_transfer(session, &transfer).await;
        return Err(ImageFailureReason::Failed);
    }

    // Re-check terminal identity before committing the file.
    let after = match session.terminal_get(address).await {
        Ok(t)
            if t.state == herdr_client::types::TerminalState::Live
                && t.pid == expected_pid
                && t.created_ms == expected_created_ms =>
        {
            t
        }
        _ => {
            abort_core_transfer(session, &transfer).await;
            return Err(ImageFailureReason::Unavailable);
        }
    };

    let finish: PutFinishReply = match session
        .call_typed::<_, PutFinishReply>(
            "terminal.put_finish",
            &serde_json::json!({ "transfer": transfer }),
            opts,
        )
        .await
    {
        Ok(r) if r.bytes == bytes.len() && !r.path.is_empty() => r,
        _ => {
            abort_core_transfer(session, &transfer).await;
            return Err(ImageFailureReason::Failed);
        }
    };

    if *cancel_rx.borrow() {
        // Cancelled right as finish completed: remove staged file so nothing leaks on disk.
        let _ = std::fs::remove_file(&finish.path);
        return Err(ImageFailureReason::Failed);
    }

    let foreground = after.foreground.and_then(|fg| {
        if fg.name.is_empty() {
            None
        } else {
            Some(fg.name)
        }
    });
    Ok((finish.path, foreground))
}

async fn abort_core_transfer(session: &CoreSession, transfer: &str) {
    let _: Result<serde_json::Value, _> = session
        .call_typed(
            "terminal.put_abort",
            &serde_json::json!({ "transfer": transfer }),
            CoreRpcCallOptions {
                timeout: Some(Duration::from_secs(2)),
                write: true,
            },
        )
        .await;
}
