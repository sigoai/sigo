//! Owner-scope `AgentService` RPC handlers and Quick reply validation.

use sigo_types::id::{CoreId, TerminalId};
use std::time::Duration;

use crate::handler::ReplyInput;
use crate::marks::InboxEntryIdentity;
use herdr_client::session::CoreRpcCallOptions;
use herdr_client::types::{
    InterruptOutcome, InterruptResult, KeysResult, METHOD_TERMINAL_INTERRUPT, METHOD_TERMINAL_KEYS,
    METHOD_TERMINAL_SEND, SendResult, TerminalInterruptParams, TerminalKeysParams,
    TerminalSendParams,
};
use sigo_protocol::terminals::v1::{
    ListAgentsResponse, ReplyAgentRequest, ReplyAgentResponse, ReplyInputKind, StopAgentRequest,
    StopAgentResponse, WaitAgentEventKind, WaitAgentRequest, WaitAgentResponse,
};
use sigo_rpc::{ResponseSink, RpcContext, StatusCode, TerminalOwnerCall, Trailer};
use sigo_types::error::{DomainError, ErrorKind, codes};
use sigo_types::sync::MutexExt;

use crate::approvals::{
    ApprovalExecutionOutcome, OperationAdmissionError, OperationApprovalFacts, OperationApprovals,
};
use crate::inbox::{
    AgentState, InboxEntry, InboxRequest, InboxResolution, ProjectedInbox, TerminalReference,
};
use crate::proto::entry_to_proto;

use super::AgentProjectionManager;

/// Maximum wait timeout allowed for `AgentService/WaitAgent` (1 hour, matching TS `MAX_AGENT_WAIT_MS`).
pub const MAX_AGENT_WAIT_MS: u64 = 60 * 60 * 1000;

/// Maximum buffered state updates during a `WaitAgent` stream before overflow abort.
const MAX_WAIT_BACKLOG: usize = 64;

/// Maximum text length accepted by Quick reply (`contexts/terminals/src/quick-reply.ts`).
pub const MAX_QUICK_REPLY_TEXT: usize = 1_000;

/// Allowlisted keys for Quick reply (`contexts/terminals/src/quick-reply.ts`).
pub const QUICK_REPLY_KEYS: &[&str] =
    &["1", "2", "3", "4", "5", "6", "7", "8", "9", "enter", "esc"];

/// Maximum keys one Quick reply sequence may press (`QUICK_REPLY_MAX_KEYS`, decision 0141).
pub const QUICK_REPLY_MAX_KEYS: usize = 48;

/// Allowlisted keys for Quick reply key sequences (`QUICK_REPLY_KEYS + ["tab"]`).
pub const QUICK_REPLY_SEQUENCE_KEYS: &[&str] = &[
    "1", "2", "3", "4", "5", "6", "7", "8", "9", "enter", "esc", "tab",
];

/// Pause between keys of an answer sequence (`ANSWER_KEY_PAUSE_MS`, 250 ms).
pub const ANSWER_KEY_PAUSE_MS: u64 = 250;

/// Timeout for write RPCs (`reply`, `stop`) wrapping `INPUT_TIMEOUT_MS` (10 s).
const WRITE_TIMEOUT: Duration = Duration::from_secs(12);

/// Core RPC timeout for `terminal.send`, `terminal.keys`, and `terminal.interrupt`
/// (`packages/hc-rpc/src/methods.ts: INPUT_TIMEOUT_MS = 10_000`).
const CORE_INPUT_TIMEOUT: Duration = Duration::from_secs(10);

/// Seconds `herdr-core` watches a stopped program before answering `still_working`
/// (`packages/hc-rpc/src/methods.ts: INTERRUPT_WATCH_SECONDS = 5`).
const INTERRUPT_WATCH_SECONDS: f64 = 5.0;

/// Bounded takeover/reply handler history size.
const MAX_HANDLER_RECORDS: usize = 512;

pub enum AgentEvent {
    Agent(InboxEntry),
    Done(InboxEntry),
    Error(String),
}

pub struct AgentReplyResult {
    pub status: String,
    pub error_code: String,
    pub agent: Option<InboxEntry>,
}

pub struct AgentStopResult {
    pub stopped: bool,
    pub error_code: String,
}

/// A reply whose input already passed validation.
#[derive(Clone, Copy)]
enum AgentReply<'a> {
    Key(&'a str),
    Text(&'a str),
}

/// Validates a Quick reply text string against `contexts/terminals/src/quick-reply.ts` rules:
/// non-empty, trimmed non-empty, <= 1000 UTF-16 units, and free of C0/C1/DEL/line/bidi controls.
pub fn is_valid_quick_reply_text(text: &str) -> bool {
    if text.is_empty() || text.encode_utf16().count() > MAX_QUICK_REPLY_TEXT {
        return false;
    }
    if text.trim().is_empty() {
        return false;
    }
    !text.chars().any(is_forbidden_reply_char)
}

fn is_forbidden_reply_char(ch: char) -> bool {
    matches!(
        ch,
        '\u{0000}'..='\u{001f}'
            | '\u{007f}'..='\u{009f}'
            | '\u{061c}'
            | '\u{200e}'
            | '\u{200f}'
            | '\u{2028}'..='\u{202e}'
            | '\u{2066}'..='\u{2069}'
    )
}

/// Validates a Quick reply key name against the allowlist (`1`..`9`, `enter`, `esc`).
pub fn is_valid_quick_reply_key(key: &str) -> bool {
    QUICK_REPLY_KEYS.contains(&key)
}

/// Validates a Quick reply key sequence (`1..=48` allowlisted sequence keys including `tab`).
pub fn is_valid_quick_reply_keys(keys: &[String]) -> bool {
    !keys.is_empty()
        && keys.len() <= QUICK_REPLY_MAX_KEYS
        && keys
            .iter()
            .all(|key| QUICK_REPLY_SEQUENCE_KEYS.contains(&key.as_str()))
}
impl AgentProjectionManager {
    fn handler_since(&self, core_id: &CoreId, address: &TerminalId, blocked_at: u64) -> bool {
        let key = format!("{core_id}\0{address}");
        self.inner
            .handlers
            .lock_unpoisoned()
            .get(&key)
            .is_some_and(|&at| at >= blocked_at)
    }

    fn record_handler(&self, core_id: &CoreId, address: &TerminalId, at: u64) -> Option<u64> {
        let key = format!("{core_id}\0{address}");
        let mut guard = self.inner.handlers.lock_unpoisoned();
        if guard.len() >= MAX_HANDLER_RECORDS
            && !guard.contains_key(&key)
            && let Some(oldest_key) = guard
                .iter()
                .min_by_key(|&(_, &ts)| ts)
                .map(|(k, _)| k.clone())
        {
            guard.remove(&oldest_key);
        }
        guard.insert(key, at)
    }

    fn restore_handler(&self, core_id: &CoreId, address: &TerminalId, previous: Option<u64>) {
        let key = format!("{core_id}\0{address}");
        let mut guard = self.inner.handlers.lock_unpoisoned();
        match previous {
            Some(ts) => {
                guard.insert(key, ts);
            }
            None => {
                guard.remove(&key);
            }
        }
    }

    pub async fn list_agents_native(&self) -> Result<Vec<InboxEntry>, DomainError> {
        let projected = self.ensure_projected().await.ok_or_else(|| {
            DomainError::new(
                ErrorKind::Unavailable,
                codes::CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            )
        })?;
        Ok(projected
            .inbox
            .entries
            .iter()
            .filter(|entry| entry.state.is_some())
            .cloned()
            .collect())
    }

    pub async fn list_agents(&self) -> ListAgentsResponse {
        match self.list_agents_native().await {
            Ok(entries) => ListAgentsResponse {
                entries: entries.iter().map(entry_to_proto).collect(),
                error_code: String::new(),
            },
            Err(error) => ListAgentsResponse {
                entries: Vec::new(),
                error_code: error.code.into_owned(),
            },
        }
    }

    async fn wait_agent(
        &self,
        req: WaitAgentRequest,
        sink: ResponseSink<WaitAgentResponse>,
        ctx: &RpcContext,
    ) -> Result<(), Trailer> {
        let reference = req.reference.ok_or_else(|| {
            Trailer::error(
                StatusCode::InvalidArgument,
                "",
                "Missing agent terminal reference.",
            )
        })?;
        let target = crate::proto::ref_from_proto(reference).ok_or_else(|| {
            Trailer::error(
                StatusCode::InvalidArgument,
                "",
                "Invalid agent terminal reference.",
            )
        })?;
        self.wait_agent_native(
            target,
            req.has_created_at.then_some(req.created_at),
            req.timeout_ms,
            ctx,
            |event| {
                let sink = sink.clone();
                async move {
                    let (kind, entry, error_code) = match event {
                        AgentEvent::Agent(entry) => (
                            WaitAgentEventKind::Agent,
                            Some(entry_to_proto(&entry)),
                            String::new(),
                        ),
                        AgentEvent::Done(entry) => (
                            WaitAgentEventKind::Done,
                            Some(entry_to_proto(&entry)),
                            String::new(),
                        ),
                        AgentEvent::Error(code) => (WaitAgentEventKind::Error, None, code),
                    };
                    sink.send(&WaitAgentResponse {
                        kind: kind as i32,
                        entry,
                        error_code,
                    })
                    .await
                    .map_err(|_| DomainError::new(ErrorKind::Cancelled, "", "Agent stream ended."))
                }
            },
        )
        .await
        .map_err(Into::into)
    }

    /// Streams `WaitAgent` state transitions until `Done`, error, timeout, or cancellation
    /// (including automatic Relay device revocation via `ctx.cancelled()`).
    pub async fn wait_agent_native<F, Fut>(
        &self,
        target: TerminalReference,
        expected_created_at: Option<u64>,
        timeout_ms: u64,
        ctx: &RpcContext,
        emit: F,
    ) -> Result<(), DomainError>
    where
        F: Fn(AgentEvent) -> Fut,
        Fut: Future<Output = Result<(), DomainError>>,
    {
        if ctx.is_cancelled() {
            return if ctx.is_revoked() {
                Err(DomainError::new(
                    ErrorKind::Unauthenticated,
                    codes::DEVICE_REVOKED,
                    "Device access was revoked.",
                ))
            } else {
                Ok(())
            };
        }
        self.ensure_started();
        if timeout_ms == 0 || timeout_ms > MAX_AGENT_WAIT_MS {
            return Err(DomainError::new(
                ErrorKind::InvalidArgument,
                "",
                "timeout_ms must be between 1 and 3600000.",
            ));
        }

        let local_env_id = self.local_environment_id().await;

        if target.environment_id != local_env_id {
            let msg = AgentEvent::Error("agent_gone".to_owned());
            let _ = emit(msg).await;
            return Ok(());
        }

        let mut version_rx = self.inner.version_tx.subscribe();
        let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
        let mut previous: Option<(Option<AgentState>, u64, Option<u64>)> = None;
        let mut emitted_count = 0usize;

        // Wait briefly for the first projection snapshot if none has published yet.
        if self.current().is_none() {
            let _ = tokio::time::timeout(Duration::from_millis(300), version_rx.changed()).await;
        }

        loop {
            if ctx.is_cancelled() {
                return if ctx.is_revoked() {
                    Err(DomainError::new(
                        ErrorKind::Unauthenticated,
                        codes::DEVICE_REVOKED,
                        "Device access was revoked.",
                    ))
                } else {
                    Ok(())
                };
            }

            let event = match self.current() {
                None => Some(AgentEvent::Error("core_unavailable".to_owned())),
                Some(projected) => {
                    if projected.resolve_reference(&target) == InboxResolution::CoreUnavailable {
                        Some(AgentEvent::Error("core_unavailable".to_owned()))
                    } else {
                        match projected
                            .inbox
                            .entries
                            .iter()
                            .find(|entry| entry.reference == target)
                        {
                            None => Some(AgentEvent::Error("agent_gone".to_owned())),
                            Some(entry) if entry.created_at != expected_created_at => {
                                Some(AgentEvent::Error("agent_gone".to_owned()))
                            }
                            Some(entry) if entry.state == Some(AgentState::Done) => {
                                Some(AgentEvent::Done(entry.clone()))
                            }
                            Some(entry) => {
                                let signature = (entry.state, entry.turn, entry.since);
                                if previous.as_ref() == Some(&signature) {
                                    None
                                } else {
                                    previous = Some(signature);
                                    Some(AgentEvent::Agent(entry.clone()))
                                }
                            }
                        }
                    }
                }
            };

            if let Some(resp) = event {
                let is_terminal = !matches!(resp, AgentEvent::Agent(_));
                if !is_terminal {
                    emitted_count += 1;
                    if emitted_count > MAX_WAIT_BACKLOG {
                        return Err(DomainError::new(
                            ErrorKind::Internal,
                            "",
                            "Agent stream backlog exceeded its limit.",
                        ));
                    }
                }
                if emit(resp).await.is_err() {
                    return Ok(());
                }
                if is_terminal {
                    return Ok(());
                }
            }

            tokio::select! {
                changed = version_rx.changed() => {
                    if changed.is_err() {
                        return Ok(());
                    }
                }
                () = tokio::time::sleep_until(deadline) => {
                    let msg = AgentEvent::Error("wait_timeout".to_owned());
                    let _ = emit(msg).await;
                    return Ok(());
                }
                () = ctx.cancelled() => {
                    return if ctx.is_revoked() {
                        Err(DomainError::new(
                            ErrorKind::Unauthenticated,
                            codes::DEVICE_REVOKED,
                            "Device access was revoked.",
                        ))
                    } else {
                        Ok(())
                    };
                }
            }
        }
    }

    /// Handles `AgentService/ReplyAgent` RPC (owner scope).
    pub async fn reply_agent_native(
        &self,
        request: InboxRequest,
        input: ReplyInput,
    ) -> AgentReplyResult {
        match tokio::time::timeout(WRITE_TIMEOUT, self.reply_agent_inner(request, input)).await {
            Ok(resp) => resp,
            Err(_) => AgentReplyResult {
                status: String::new(),
                error_code: "outcome_unknown".to_owned(),
                agent: None,
            },
        }
    }

    async fn reply_agent_inner(
        &self,
        inbox_request: InboxRequest,
        input: ReplyInput,
    ) -> AgentReplyResult {
        let reference = &inbox_request.reference;
        let reply = match &input {
            ReplyInput::Key(value) => {
                if !is_valid_quick_reply_key(value) {
                    return AgentReplyResult {
                        status: String::new(),
                        error_code: "invalid_input".to_owned(),
                        agent: None,
                    };
                }
                AgentReply::Key(value)
            }
            ReplyInput::Text(value) => {
                if !is_valid_quick_reply_text(value) {
                    return AgentReplyResult {
                        status: String::new(),
                        error_code: "invalid_input".to_owned(),
                        agent: None,
                    };
                }
                AgentReply::Text(value)
            }
            ReplyInput::Keys(_) => {
                return AgentReplyResult {
                    status: String::new(),
                    error_code: "invalid_input".to_owned(),
                    agent: None,
                };
            }
        };

        if reference.environment_id != self.local_environment_id().await {
            return AgentReplyResult {
                status: String::new(),
                error_code: "agent_gone".to_owned(),
                agent: None,
            };
        }

        let dedup_key = format!(
            "{}\0{}\0{}\0{}\0{}",
            reference.core_id,
            reference.address,
            inbox_request.created_at,
            inbox_request.turn,
            inbox_request.blocked_at
        );

        let already_handled = self.handler_since(
            &reference.core_id,
            &reference.address,
            inbox_request.blocked_at,
        );
        {
            let mut in_flight = self.inner.in_flight_replies.lock().await;
            if already_handled || !in_flight.insert(dedup_key.clone()) {
                let agent = self.current().and_then(|p| find_entry(&p, reference));
                return AgentReplyResult {
                    status: "handled".to_owned(),
                    error_code: String::new(),
                    agent,
                };
            }
        }

        let result = self.execute_verified_reply(&inbox_request, reply).await;

        self.inner.in_flight_replies.lock().await.remove(&dedup_key);
        result
    }

    async fn execute_verified_reply(
        &self,
        request: &InboxRequest,
        reply: AgentReply<'_>,
    ) -> AgentReplyResult {
        let Some((projected, sessions)) = self.read_inbox_fresh().await else {
            return AgentReplyResult {
                status: String::new(),
                error_code: "core_unavailable".to_owned(),
                agent: None,
            };
        };

        match projected.resolve_request(request) {
            InboxResolution::CoreUnavailable => {
                return AgentReplyResult {
                    status: String::new(),
                    error_code: "core_unavailable".to_owned(),
                    agent: None,
                };
            }
            InboxResolution::Handled => {
                return stale_reply_response("handled", &projected, &request.reference);
            }
            InboxResolution::Superseded => {
                return stale_reply_response("superseded", &projected, &request.reference);
            }
            InboxResolution::Unverifiable => {
                return stale_reply_response("unverifiable", &projected, &request.reference);
            }
            InboxResolution::TerminalUnavailable => {
                return stale_reply_response(
                    "terminal_unavailable",
                    &projected,
                    &request.reference,
                );
            }
            InboxResolution::Current(_) => {}
        }

        let Some(session) = sessions.get(request.reference.core_id.as_str()) else {
            return AgentReplyResult {
                status: String::new(),
                error_code: "core_unavailable".to_owned(),
                agent: None,
            };
        };

        let previous_handler = self.record_handler(
            &request.reference.core_id,
            &request.reference.address,
            self.inner.config.now_ms(),
        );

        let input_opts = CoreRpcCallOptions {
            timeout: Some(CORE_INPUT_TIMEOUT),
            write: true,
        };
        let send_res = match reply {
            AgentReply::Key(key) => session
                .call_typed::<_, KeysResult>(
                    METHOD_TERMINAL_KEYS,
                    &TerminalKeysParams {
                        caller: None,
                        keys: vec![key.to_owned()],
                        terminal: request.reference.address.to_string(),
                    },
                    input_opts,
                )
                .await
                .map(|_| ()),
            AgentReply::Text(text) => session
                .call_typed::<_, SendResult>(
                    METHOD_TERMINAL_SEND,
                    &TerminalSendParams {
                        caller: None,
                        force: Some(true),
                        condition: None,
                        terminal: request.reference.address.to_string(),
                        text: text.to_owned(),
                        timeout: None,
                        wait: Some(false),
                    },
                    input_opts,
                )
                .await
                .map(|_| ()),
        };

        if let Err(err) = send_res {
            tracing::warn!(error = %err, "agent reply send to core failed");
            if err.is_write_outcome_unknown() {
                return AgentReplyResult {
                    status: String::new(),
                    error_code: "outcome_unknown".to_owned(),
                    agent: None,
                };
            }
            self.restore_handler(
                &request.reference.core_id,
                &request.reference.address,
                previous_handler,
            );
            if let Some((after, _)) = self.read_inbox_fresh().await {
                return match after.resolve_request(request) {
                    InboxResolution::CoreUnavailable | InboxResolution::Current(_) => {
                        AgentReplyResult {
                            status: String::new(),
                            error_code: "core_unavailable".to_owned(),
                            agent: None,
                        }
                    }
                    InboxResolution::Handled => {
                        stale_reply_response("handled", &after, &request.reference)
                    }
                    InboxResolution::Superseded => {
                        stale_reply_response("superseded", &after, &request.reference)
                    }
                    InboxResolution::Unverifiable => {
                        stale_reply_response("unverifiable", &after, &request.reference)
                    }
                    InboxResolution::TerminalUnavailable => {
                        stale_reply_response("terminal_unavailable", &after, &request.reference)
                    }
                };
            }
            return AgentReplyResult {
                status: String::new(),
                error_code: "core_unavailable".to_owned(),
                agent: None,
            };
        }

        let after_agent = self
            .read_inbox_fresh()
            .await
            .and_then(|(after, _)| find_entry(&after, &request.reference));

        AgentReplyResult {
            status: "sent".to_owned(),
            error_code: String::new(),
            agent: after_agent,
        }
    }

    /// Handles `AgentService/StopAgent` RPC (owner scope).
    pub async fn stop_agent_native(&self, req: InboxEntryIdentity) -> AgentStopResult {
        match tokio::time::timeout(WRITE_TIMEOUT, self.stop_agent_inner(req)).await {
            Ok(resp) => resp,
            Err(_) => AgentStopResult {
                stopped: false,
                error_code: "outcome_unknown".to_owned(),
            },
        }
    }

    async fn stop_agent_inner(&self, req: InboxEntryIdentity) -> AgentStopResult {
        let reference = req.reference;
        if reference.environment_id != self.local_environment_id().await {
            return AgentStopResult {
                stopped: false,
                error_code: "agent_gone".to_owned(),
            };
        }

        let Some((projected, sessions)) = self.read_inbox_fresh().await else {
            return AgentStopResult {
                stopped: false,
                error_code: "core_unavailable".to_owned(),
            };
        };
        if projected.resolve_reference(&reference) == InboxResolution::CoreUnavailable {
            return AgentStopResult {
                stopped: false,
                error_code: "core_unavailable".to_owned(),
            };
        }

        let expected_created_at = req.created_at;
        let expected_since = req.since;
        let expected_state = req.state;

        let Some(entry) = find_entry(&projected, &reference) else {
            return AgentStopResult {
                stopped: false,
                error_code: "agent_gone".to_owned(),
            };
        };
        if entry.created_at != expected_created_at {
            return AgentStopResult {
                stopped: false,
                error_code: "agent_gone".to_owned(),
            };
        }
        if entry.state != expected_state
            || entry.turn != req.turn
            || entry.since != expected_since
            || !matches!(entry.state, Some(AgentState::Working | AgentState::Blocked))
        {
            return AgentStopResult {
                stopped: false,
                error_code: "agent_changed".to_owned(),
            };
        }

        let Some(session) = sessions.get(reference.core_id.as_str()) else {
            return AgentStopResult {
                stopped: false,
                error_code: "core_unavailable".to_owned(),
            };
        };

        match session
            .call_typed::<_, InterruptResult>(
                METHOD_TERMINAL_INTERRUPT,
                &TerminalInterruptParams {
                    terminal: reference.address.to_string(),
                    timeout: Some(INTERRUPT_WATCH_SECONDS),
                },
                CoreRpcCallOptions {
                    timeout: Some(CORE_INPUT_TIMEOUT),
                    write: true,
                },
            )
            .await
        {
            Ok(result) => {
                let _ = self.record_handler(
                    &reference.core_id,
                    &reference.address,
                    self.inner.config.now_ms(),
                );
                if result.outcome == InterruptOutcome::Stopped {
                    AgentStopResult {
                        stopped: true,
                        error_code: String::new(),
                    }
                } else {
                    AgentStopResult {
                        stopped: false,
                        error_code: "not_stopped".to_owned(),
                    }
                }
            }
            Err(err) if err.is_write_outcome_unknown() => AgentStopResult {
                stopped: false,
                error_code: "outcome_unknown".to_owned(),
            },
            Err(_) => AgentStopResult {
                stopped: false,
                error_code: "core_unavailable".to_owned(),
            },
        }
    }
}

fn find_entry(projected: &ProjectedInbox, reference: &TerminalReference) -> Option<InboxEntry> {
    projected
        .inbox
        .entries
        .iter()
        .find(|entry| entry.reference == *reference)
        .cloned()
}

fn stale_reply_response(
    status: &str,
    projected: &ProjectedInbox,
    reference: &TerminalReference,
) -> AgentReplyResult {
    AgentReplyResult {
        status: status.to_owned(),
        error_code: String::new(),
        agent: find_entry(projected, reference),
    }
}

impl AgentProjectionManager {
    pub async fn reply_agent(&self, req: ReplyAgentRequest) -> ReplyAgentResponse {
        let request = req.request.and_then(crate::proto::request_from_proto);
        let input = match ReplyInputKind::try_from(req.input_kind) {
            Ok(ReplyInputKind::Key) => Some(ReplyInput::Key(req.input_value)),
            Ok(ReplyInputKind::Text) => Some(ReplyInput::Text(req.input_value)),
            Ok(ReplyInputKind::Unspecified) | Err(_) => None,
        };
        let (Some(request), Some(input)) = (request, input) else {
            return ReplyAgentResponse {
                status: String::new(),
                error_code: "invalid_input".to_owned(),
                agent: None,
            };
        };
        let result = self.reply_agent_native(request, input).await;
        ReplyAgentResponse {
            status: result.status,
            error_code: result.error_code,
            agent: result.agent.as_ref().map(entry_to_proto),
        }
    }

    pub async fn stop_agent(&self, req: StopAgentRequest) -> StopAgentResponse {
        let Some(reference) = req.reference.and_then(crate::proto::ref_from_proto) else {
            return StopAgentResponse {
                stopped: false,
                error_code: "agent_gone".to_owned(),
            };
        };
        let result = self
            .stop_agent_native(InboxEntryIdentity {
                reference,
                created_at: req.has_created_at.then_some(req.created_at),
                turn: req.turn,
                state: AgentState::from_proto(req.state),
                since: req.has_since.then_some(req.since),
            })
            .await;
        StopAgentResponse {
            stopped: result.stopped,
            error_code: result.error_code,
        }
    }
}

/// Generated `sigo.terminals.v1.AgentService` wrapper with injected approval gate.
pub struct AgentRpcService {
    agents: AgentProjectionManager,
    approvals: OperationApprovals,
    allow_remote_writes: bool,
}

impl AgentRpcService {
    pub fn new(
        agents: AgentProjectionManager,
        approvals: OperationApprovals,
        allow_remote_writes: bool,
    ) -> Self {
        Self {
            agents,
            approvals,
            allow_remote_writes,
        }
    }
}

impl<A> sigo_protocol::terminals::v1::AgentService<A> for AgentRpcService
where
    A: sigo_rpc::RpcAuthorizer,
    A::LocalOwnerCtx: TerminalOwnerCall,
{
    async fn list_agents(
        &self,
        _caller: A::LocalOwnerCtx,
        _request: sigo_protocol::terminals::v1::ListAgentsRequest,
    ) -> Result<ListAgentsResponse, Trailer> {
        Ok(self.agents.list_agents().await)
    }

    async fn wait_agent(
        &self,
        caller: A::LocalOwnerCtx,
        request: WaitAgentRequest,
        responses: ResponseSink<WaitAgentResponse>,
    ) -> Result<(), Trailer> {
        let Some(ctx) = caller.owner_rpc_context() else {
            return Err(Trailer::error(
                StatusCode::Internal,
                "",
                "Missing owner RPC context.",
            ));
        };
        self.agents.wait_agent(request, responses, ctx).await
    }

    async fn reply_agent(
        &self,
        caller: A::LocalOwnerCtx,
        request: ReplyAgentRequest,
    ) -> Result<ReplyAgentResponse, Trailer> {
        let is_machine = match request.request.as_ref().and_then(|r| r.reference.as_ref()) {
            Some(r) => match (r.core_id.parse(), r.terminal_id.parse()) {
                (Ok(core), Ok(terminal)) => {
                    self.agents.core().is_machine_target(&core, &terminal).await
                }
                _ => false,
            },
            None => false,
        };
        if is_machine {
            if !self.allow_remote_writes {
                return Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    codes::REMOTE_WRITE_DISABLED,
                    "Cross-Computer writes are disabled by the Computer service.",
                ));
            }
            let target_label = request
                .request
                .as_ref()
                .and_then(|r| r.reference.as_ref())
                .map_or_else(
                    || "Agent".to_owned(),
                    |r| format!("{} / {} / {}", r.environment_id, r.core_id, r.terminal_id),
                );
            let facts = OperationApprovalFacts {
                action: "Reply to agent".to_owned(),
                target: target_label,
            };
            let peer = caller.terminal_peer();
            let agents_immediate = self.agents.clone();
            let immediate_req = request.clone();
            let agents_deferred = self.agents.clone();
            let deferred_req = request;
            self.approvals
                .admit(
                    &peer,
                    facts,
                    move || async move { agents_immediate.reply_agent(immediate_req).await },
                    move || async move {
                        let res: ReplyAgentResponse =
                            agents_deferred.reply_agent(deferred_req).await;
                        if res.status == "sent" {
                            ApprovalExecutionOutcome::Succeeded
                        } else if res.error_code == codes::OUTCOME_UNKNOWN {
                            ApprovalExecutionOutcome::OutcomeUnknown
                        } else {
                            ApprovalExecutionOutcome::Unavailable
                        }
                    },
                )
                .await
                .map_err(OperationAdmissionError::into_trailer)
        } else {
            Ok(self.agents.reply_agent(request).await)
        }
    }

    async fn stop_agent(
        &self,
        caller: A::LocalOwnerCtx,
        request: StopAgentRequest,
    ) -> Result<StopAgentResponse, Trailer> {
        let is_machine = match request.reference.as_ref() {
            Some(r) => match (r.core_id.parse(), r.terminal_id.parse()) {
                (Ok(core), Ok(terminal)) => {
                    self.agents.core().is_machine_target(&core, &terminal).await
                }
                _ => false,
            },
            None => false,
        };
        if is_machine {
            if !self.allow_remote_writes {
                return Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    codes::REMOTE_WRITE_DISABLED,
                    "Cross-Computer writes are disabled by the Computer service.",
                ));
            }
            let target_label = request.reference.as_ref().map_or_else(
                || "Agent".to_owned(),
                |r| format!("{} / {} / {}", r.environment_id, r.core_id, r.terminal_id),
            );
            let facts = OperationApprovalFacts {
                action: "Stop agent".to_owned(),
                target: target_label,
            };
            let peer = caller.terminal_peer();
            let agents_immediate = self.agents.clone();
            let immediate_req = request.clone();
            let agents_deferred = self.agents.clone();
            let deferred_req = request;
            self.approvals
                .admit(
                    &peer,
                    facts,
                    move || async move { agents_immediate.stop_agent(immediate_req).await },
                    move || async move {
                        let res: StopAgentResponse = agents_deferred.stop_agent(deferred_req).await;
                        if res.stopped {
                            ApprovalExecutionOutcome::Succeeded
                        } else if res.error_code == codes::OUTCOME_UNKNOWN {
                            ApprovalExecutionOutcome::OutcomeUnknown
                        } else {
                            ApprovalExecutionOutcome::Unavailable
                        }
                    },
                )
                .await
                .map_err(OperationAdmissionError::into_trailer)
        } else {
            Ok(self.agents.stop_agent(request).await)
        }
    }
}
