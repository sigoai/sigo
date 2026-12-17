//! Host-daemon port adapters for the extracted `sigo-conversations` Layer 3 domain crate.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use herdr_client::error::CoreError;
use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::{
    AgentStatusState, CoreErrorKind, InterruptOutcome, InterruptResult, KeysResult,
    METHOD_TERMINAL_INTERRUPT, METHOD_TERMINAL_KEYS, METHOD_TERMINAL_SEND, SendResult,
};
use sigo_protocol::conversations::v1::{
    CallerConversation, GetCallerContextResponse, ImageFailureReason, SendFailureReason,
    StopFailureReason,
};
use sigo_protocol::terminals::v1::TerminalRef;
use sigo_records::records::ControlHolder;
use sigo_types::error::codes;
use sigo_types::error::{DomainError, ErrorKind};
use sigo_types::id::{CoreId, EnvironmentId, TerminalId};
use sigo_types::time::UnixMs;

use sigo_conversations::{
    AnswerClaim, AnswerKeyFailure, CLAUDE_CHAT_LABEL, CODEX_CHAT_LABEL, ChatHandlerHolder,
    ConversationCaller, ConversationCallerOps, ConversationCatalog, ConversationsConfig,
    ConversationsLocalOwnerContext, ConversationsWorkbenchContext, InboxSeenPort,
    NativeCallerInput, NativeCallerPane, PortFuture, TerminalFacts, TerminalInputPort,
};

use crate::access::{AccessManager, SessionCaller};
use crate::agent_context::{AgentContext, CallerPane, classify_native_caller};
use crate::agents::inbox_service::{InboxHandlerRecord, InboxService};
use crate::peer::{PeerCredentials, PeerOrigin};
use crate::relay_link::read_environment_snapshot;
use crate::rpc_auth::{LocalOwnerCtx, WorkbenchCtx};
use crate::rpc_server::DaemonRpcState;
use crate::streams::TerminalStreamManager;

const CORE_INPUT_TIMEOUT: Duration = Duration::from_secs(15);
const INTERRUPT_WATCH_SECONDS: f64 = 5.0;
const CORE_FILE_CHUNK_BYTES: usize = 64 * 1024;
const CORE_PUT_TIMEOUT: Duration = Duration::from_secs(10);

/// Cloneable bundle of the daemon fields needed by the Conversations ports.
#[derive(Clone)]
pub(crate) struct ConversationsPort {
    state_dir: PathBuf,
    claude_home: PathBuf,
    streams: TerminalStreamManager,
    inbox: InboxService,
}

impl ConversationsPort {
    pub(crate) fn new(state: &DaemonRpcState) -> Self {
        Self {
            state_dir: state.state_dir.clone(),
            claude_home: state.claude_home.clone(),
            streams: state.streams.clone(),
            inbox: state.inbox.clone(),
        }
    }

    pub(crate) fn config(&self) -> ConversationsConfig {
        ConversationsConfig {
            claude_home: self.claude_home.clone(),
            codex_reports_dir: self.state_dir.join("codex-chat"),
            bridges_dir: self.state_dir.join("chat-bridges"),
        }
    }

    pub(crate) fn catalog_from_port(&self) -> ConversationCatalog {
        ConversationCatalog::new(self.config(), Arc::new(self.clone()))
    }

    pub(crate) async fn native_caller_input(&self, peer: &PeerCredentials) -> NativeCallerInput {
        let is_native_unix = peer.origin == PeerOrigin::UnixSocket;
        let Some(link) = read_environment_snapshot(&self.state_dir)
            .ok()
            .flatten()
            .filter(|link| link.unlinked_at.is_none())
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
            classify_native_caller(peer, &self.streams, &link.environment_id).await
        {
            input.pane = pane_snapshot(&link.environment_id, &pane);
        }
        input
    }

    pub(crate) async fn resolve_caller_context(
        &self,
        peer: &PeerCredentials,
    ) -> (GetCallerContextResponse, Option<u64>) {
        let input = self.native_caller_input(peer).await;
        self.catalog_from_port().resolve_caller_context(input).await
    }

    pub(crate) async fn caller_conversation(
        &self,
        pane: &CallerPane,
        terminal: &TerminalRef,
    ) -> Option<CallerConversation> {
        let snapshot = pane_snapshot(&pane.terminal.environment_id, pane)?;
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
            return Some(TerminalFacts {
                remote_machine: true,
                ..TerminalFacts::default()
            });
        }
        if let Some((_, session)) = self.streams.find_core_session(&reference.core_id).await {
            let term = session.terminal_get(&reference.terminal_id).await.ok()?;
            let app = term
                .status
                .as_ref()
                .and_then(|s| s.app.as_deref())
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let working = term
                .status
                .as_ref()
                .is_some_and(|s| s.state == AgentStatusState::Working);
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
                working,
                pid,
                remote_machine: false,
                codex_chat,
                claude_chat,
            });
        }

        // Check if `core_id` names a remote machine hosted through a local core.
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
                let working = term
                    .status
                    .as_ref()
                    .is_some_and(|s| s.state == AgentStatusState::Working);
                return Some(TerminalFacts {
                    app,
                    working,
                    pid: None,
                    remote_machine: true,
                    codex_chat: None,
                    claude_chat: None,
                });
            }
        }
        None
    }
}

fn pane_snapshot(environment_id: &str, pane: &CallerPane) -> Option<NativeCallerPane> {
    Some(NativeCallerPane {
        environment_id: EnvironmentId::try_from(environment_id.to_owned()).ok()?,
        core_id: CoreId::try_from(pane.terminal.core_id.clone()).ok()?,
        terminal_id: TerminalId::try_from(pane.terminal.address.clone()).ok()?,
        agent: pane.agent.clone(),
        foreground_pid: pane.foreground_pid,
        created_at: pane.created_at,
    })
}

impl TerminalInputPort for ConversationsPort {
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
    ) -> PortFuture<'a, Result<(), SendFailureReason>> {
        Box::pin(async move {
            let Some(session) = self.find_live_local_core_for_terminal(reference).await else {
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
                Ok(_) => Ok(()),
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
            &reference.core_id,
            &reference.terminal_id,
            to_control_holder(holder),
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
                &reference.core_id,
                &reference.terminal_id,
                to_control_holder(holder),
                since,
            )
            .map(AnswerClaim::new)
            .map_err(|()| {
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
        self.inbox
            .restore_handler(&reference.core_id, &reference.terminal_id, previous);
    }
}

fn to_control_holder(holder: ChatHandlerHolder) -> ControlHolder {
    match holder {
        ChatHandlerHolder::Computer => ControlHolder::Computer,
        ChatHandlerHolder::Device { name } => ControlHolder::Device { name },
    }
}

/// Caller authority wrapper for `ConversationsWorkbenchContext`.
struct DaemonConversationCaller {
    caller: SessionCaller,
    access: AccessManager,
    allow_remote_writes: bool,
}

impl ConversationCallerOps for DaemonConversationCaller {
    fn may_control(&self) -> bool {
        match &self.caller {
            SessionCaller::Local(peer) => peer.is_local_owner,
            SessionCaller::Relay(ctx) => {
                self.allow_remote_writes && ctx.is_active_trusted(&self.access)
            }
        }
    }

    fn holder(&self) -> ChatHandlerHolder {
        match &self.caller {
            SessionCaller::Local(_) => ChatHandlerHolder::Computer,
            SessionCaller::Relay(relay) => {
                let name = self
                    .access
                    .store()
                    .list_devices()
                    .into_iter()
                    .find(|device| device.id == relay.device_id)
                    .and_then(|device| device.name);
                ChatHandlerHolder::Device { name }
            }
        }
    }
}

pub(crate) fn conversation_caller(
    caller: SessionCaller,
    access: AccessManager,
    allow_remote_writes: bool,
) -> ConversationCaller {
    ConversationCaller::new(DaemonConversationCaller {
        caller,
        access,
        allow_remote_writes,
    })
}

pub(crate) fn catalog(state: &DaemonRpcState) -> ConversationCatalog {
    ConversationsPort::new(state).catalog_from_port()
}

pub(crate) async fn resolve_caller_context_with_pane_created(
    state: &DaemonRpcState,
    peer: &PeerCredentials,
) -> (GetCallerContextResponse, Option<u64>) {
    ConversationsPort::new(state)
        .resolve_caller_context(peer)
        .await
}

pub(crate) async fn caller_conversation(
    state: &DaemonRpcState,
    pane: &CallerPane,
    terminal: &TerminalRef,
) -> Option<CallerConversation> {
    ConversationsPort::new(state)
        .caller_conversation(pane, terminal)
        .await
}

impl ConversationsWorkbenchContext for WorkbenchCtx {
    fn rpc_context(&self) -> sigo_rpc::RpcContext {
        self.call().clone()
    }

    fn conversation_caller(&self) -> ConversationCaller {
        conversation_caller(
            self.caller().clone(),
            self.access().clone(),
            self.allow_remote_writes(),
        )
    }
}

impl ConversationsLocalOwnerContext for LocalOwnerCtx {
    fn native_caller_input<'a>(&'a self) -> PortFuture<'a, NativeCallerInput> {
        Box::pin(async move {
            self.conversation_context()
                .native_caller_input(self.peer())
                .await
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
            base64::engine::general_purpose::STANDARD.encode(&bytes[offset..end])
        };
        let chunk_params = serde_json::json!({
            "transfer": transfer,
            "offset": offset,
            "data": encoded,
        });
        let chunk_res: Result<PutChunkReply, _> = tokio::select! {
            biased;
            _ = async { let _ = cancel_rx.wait_for(|&v| v).await; } => {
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
