//! Owner-scope `AgentService` RPC handlers and Quick reply validation.

use std::sync::Arc;
use std::time::Duration;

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
use sigo_types::error::codes;
use sigo_types::sync::MutexExt;

use crate::agent_context::CallerPeer;
use crate::approvals::{
    ApprovalExecutionOutcome, OperationAdmissionError, OperationApprovalFacts, OperationApprovals,
};
use crate::inbox::{
    AgentState, InboxEntry, InboxRequest, InboxResolution, ProjectedInbox, TerminalReference,
};
use crate::ports::CallerIdentityPort;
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
    fn handler_since(&self, core_id: &str, address: &str, blocked_at: u64) -> bool {
        let key = format!("{core_id}\0{address}");
        self.inner
            .handlers
            .lock_unpoisoned()
            .get(&key)
            .is_some_and(|&at| at >= blocked_at)
    }

    fn record_handler(&self, core_id: &str, address: &str, at: u64) -> Option<u64> {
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

    fn restore_handler(&self, core_id: &str, address: &str, previous: Option<u64>) {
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

    /// Handles `AgentService/ListAgents` RPC (owner scope).
    pub async fn list_agents(&self) -> ListAgentsResponse {
        let Some(projected) = self.ensure_projected().await else {
            return ListAgentsResponse {
                entries: Vec::new(),
                error_code: "core_unavailable".to_owned(),
            };
        };
        let entries = projected
            .inbox
            .entries
            .iter()
            .filter(|entry| entry.state.is_some())
            .map(entry_to_proto)
            .collect();
        ListAgentsResponse {
            entries,
            error_code: String::new(),
        }
    }

    /// Handles `AgentService/WaitAgent` server-streaming RPC (owner scope).
    pub async fn wait_agent(
        &self,
        req: WaitAgentRequest,
        sink: ResponseSink<WaitAgentResponse>,
        ctx: &RpcContext,
    ) -> Result<(), Trailer> {
        self.wait_agent_mapped(req, sink, ctx, |resp| resp).await
    }

    /// Streams `WaitAgent` state transitions until `Done`, error, timeout, or cancellation
    /// (including automatic Relay device revocation via `ctx.cancelled()`).
    pub async fn wait_agent_mapped<M, F>(
        &self,
        req: WaitAgentRequest,
        writer: ResponseSink<M>,
        ctx: &RpcContext,
        map_response: F,
    ) -> Result<(), Trailer>
    where
        M: prost::Message,
        F: Fn(WaitAgentResponse) -> M,
    {
        if ctx.is_cancelled() {
            return if ctx.is_revoked() {
                Err(Trailer::error(
                    StatusCode::Unauthenticated,
                    sigo_types::error::codes::DEVICE_REVOKED,
                    "Device access was revoked.",
                ))
            } else {
                Ok(())
            };
        }
        self.ensure_started();
        let Some(pref) = req.reference else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                "",
                "Missing agent terminal reference.",
            ));
        };
        let timeout_ms = req.timeout_ms;
        if timeout_ms == 0 || timeout_ms > MAX_AGENT_WAIT_MS {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                "",
                "timeout_ms must be between 1 and 3600000.",
            ));
        }

        let Some(target) =
            TerminalReference::try_new(pref.environment_id, pref.core_id, pref.terminal_id)
        else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                "",
                "Invalid agent terminal reference.",
            ));
        };
        let expected_created_at = req.has_created_at.then_some(req.created_at);
        let local_env_id = self.local_environment_id();

        if target.environment_id.to_string() != local_env_id {
            let msg = map_response(WaitAgentResponse {
                kind: WaitAgentEventKind::Error as i32,
                entry: None,
                error_code: "agent_gone".to_owned(),
            });
            let _ = writer.send(&msg).await;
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
                    Err(Trailer::error(
                        StatusCode::Unauthenticated,
                        sigo_types::error::codes::DEVICE_REVOKED,
                        "Device access was revoked.",
                    ))
                } else {
                    Ok(())
                };
            }

            let event = match self.current() {
                None => Some(WaitAgentResponse {
                    kind: WaitAgentEventKind::Error as i32,
                    entry: None,
                    error_code: "core_unavailable".to_owned(),
                }),
                Some(projected) => {
                    if projected.resolve_reference(&target) == InboxResolution::CoreUnavailable {
                        Some(WaitAgentResponse {
                            kind: WaitAgentEventKind::Error as i32,
                            entry: None,
                            error_code: "core_unavailable".to_owned(),
                        })
                    } else {
                        match projected
                            .inbox
                            .entries
                            .iter()
                            .find(|entry| entry.reference == target)
                        {
                            None => Some(WaitAgentResponse {
                                kind: WaitAgentEventKind::Error as i32,
                                entry: None,
                                error_code: "agent_gone".to_owned(),
                            }),
                            Some(entry) if entry.created_at != expected_created_at => {
                                Some(WaitAgentResponse {
                                    kind: WaitAgentEventKind::Error as i32,
                                    entry: None,
                                    error_code: "agent_gone".to_owned(),
                                })
                            }
                            Some(entry) if entry.state == Some(AgentState::Done) => {
                                Some(WaitAgentResponse {
                                    kind: WaitAgentEventKind::Done as i32,
                                    entry: Some(entry_to_proto(entry)),
                                    error_code: String::new(),
                                })
                            }
                            Some(entry) => {
                                let signature = (entry.state, entry.turn, entry.since);
                                if previous.as_ref() != Some(&signature) {
                                    previous = Some(signature);
                                    Some(WaitAgentResponse {
                                        kind: WaitAgentEventKind::Agent as i32,
                                        entry: Some(entry_to_proto(entry)),
                                        error_code: String::new(),
                                    })
                                } else {
                                    None
                                }
                            }
                        }
                    }
                }
            };

            if let Some(resp) = event {
                let is_terminal = resp.kind != WaitAgentEventKind::Agent as i32;
                if !is_terminal {
                    emitted_count += 1;
                    if emitted_count > MAX_WAIT_BACKLOG {
                        return Err(Trailer::error(
                            StatusCode::Internal,
                            "",
                            "Agent stream backlog exceeded its limit.",
                        ));
                    }
                }
                let mapped = map_response(resp);
                if writer.send(&mapped).await.is_err() {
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
                _ = tokio::time::sleep_until(deadline) => {
                    let msg = map_response(WaitAgentResponse {
                        kind: WaitAgentEventKind::Error as i32,
                        entry: None,
                        error_code: "wait_timeout".to_owned(),
                    });
                    let _ = writer.send(&msg).await;
                    return Ok(());
                }
                _ = ctx.cancelled() => {
                    return if ctx.is_revoked() {
                        Err(Trailer::error(
                            StatusCode::Unauthenticated,
                            sigo_types::error::codes::DEVICE_REVOKED,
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
    pub async fn reply_agent(&self, req: ReplyAgentRequest) -> ReplyAgentResponse {
        match tokio::time::timeout(WRITE_TIMEOUT, self.reply_agent_inner(req)).await {
            Ok(resp) => resp,
            Err(_) => ReplyAgentResponse {
                status: String::new(),
                error_code: "outcome_unknown".to_owned(),
                agent: None,
            },
        }
    }

    async fn reply_agent_inner(&self, req: ReplyAgentRequest) -> ReplyAgentResponse {
        let Some(proto_request) = req.request else {
            return ReplyAgentResponse {
                status: String::new(),
                error_code: "invalid_input".to_owned(),
                agent: None,
            };
        };
        let Some(pref) = proto_request.reference else {
            return ReplyAgentResponse {
                status: String::new(),
                error_code: "invalid_input".to_owned(),
                agent: None,
            };
        };
        let input_kind =
            ReplyInputKind::try_from(req.input_kind).unwrap_or(ReplyInputKind::Unspecified);
        let reply = match input_kind {
            ReplyInputKind::Key => {
                if !is_valid_quick_reply_key(&req.input_value) {
                    return ReplyAgentResponse {
                        status: String::new(),
                        error_code: "invalid_input".to_owned(),
                        agent: None,
                    };
                }
                AgentReply::Key(&req.input_value)
            }
            ReplyInputKind::Text => {
                if !is_valid_quick_reply_text(&req.input_value) {
                    return ReplyAgentResponse {
                        status: String::new(),
                        error_code: "invalid_input".to_owned(),
                        agent: None,
                    };
                }
                AgentReply::Text(&req.input_value)
            }
            ReplyInputKind::Unspecified => {
                return ReplyAgentResponse {
                    status: String::new(),
                    error_code: "invalid_input".to_owned(),
                    agent: None,
                };
            }
        };

        let Some(reference) =
            TerminalReference::try_new(pref.environment_id, pref.core_id, pref.terminal_id)
        else {
            return ReplyAgentResponse {
                status: String::new(),
                error_code: "invalid_input".to_owned(),
                agent: None,
            };
        };
        if reference.environment_id.to_string() != self.local_environment_id() {
            return ReplyAgentResponse {
                status: String::new(),
                error_code: "agent_gone".to_owned(),
                agent: None,
            };
        }

        let inbox_request = InboxRequest {
            reference: reference.clone(),
            created_at: proto_request.created_at,
            turn: proto_request.turn,
            blocked_at: proto_request.blocked_at,
        };
        let dedup_key = format!(
            "{}\0{}\0{}\0{}\0{}",
            reference.core_id,
            reference.address,
            inbox_request.created_at,
            inbox_request.turn,
            inbox_request.blocked_at
        );

        let already_handled = self.handler_since(
            reference.core_id.as_str(),
            reference.address.as_str(),
            inbox_request.blocked_at,
        );
        {
            let mut in_flight = self.inner.in_flight_replies.lock().await;
            if already_handled || !in_flight.insert(dedup_key.clone()) {
                let agent = self
                    .current()
                    .and_then(|p| find_entry(&p, &reference))
                    .map(|e| entry_to_proto(&e));
                return ReplyAgentResponse {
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
    ) -> ReplyAgentResponse {
        let Some((projected, sessions)) = self.read_inbox_fresh().await else {
            return ReplyAgentResponse {
                status: String::new(),
                error_code: "core_unavailable".to_owned(),
                agent: None,
            };
        };

        match projected.resolve_request(request) {
            InboxResolution::CoreUnavailable => {
                return ReplyAgentResponse {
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
            return ReplyAgentResponse {
                status: String::new(),
                error_code: "core_unavailable".to_owned(),
                agent: None,
            };
        };

        let previous_handler = self.record_handler(
            request.reference.core_id.as_str(),
            request.reference.address.as_str(),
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
                return ReplyAgentResponse {
                    status: String::new(),
                    error_code: "outcome_unknown".to_owned(),
                    agent: None,
                };
            }
            self.restore_handler(
                request.reference.core_id.as_str(),
                request.reference.address.as_str(),
                previous_handler,
            );
            if let Some((after, _)) = self.read_inbox_fresh().await {
                return match after.resolve_request(request) {
                    InboxResolution::CoreUnavailable | InboxResolution::Current(_) => {
                        ReplyAgentResponse {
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
            return ReplyAgentResponse {
                status: String::new(),
                error_code: "core_unavailable".to_owned(),
                agent: None,
            };
        }

        let after_agent = self
            .read_inbox_fresh()
            .await
            .and_then(|(after, _)| find_entry(&after, &request.reference))
            .map(|e| entry_to_proto(&e));

        ReplyAgentResponse {
            status: "sent".to_owned(),
            error_code: String::new(),
            agent: after_agent,
        }
    }

    /// Handles `AgentService/StopAgent` RPC (owner scope).
    pub async fn stop_agent(&self, req: StopAgentRequest) -> StopAgentResponse {
        match tokio::time::timeout(WRITE_TIMEOUT, self.stop_agent_inner(req)).await {
            Ok(resp) => resp,
            Err(_) => StopAgentResponse {
                stopped: false,
                error_code: "outcome_unknown".to_owned(),
            },
        }
    }

    async fn stop_agent_inner(&self, req: StopAgentRequest) -> StopAgentResponse {
        let Some(pref) = req.reference else {
            return StopAgentResponse {
                stopped: false,
                error_code: "agent_gone".to_owned(),
            };
        };
        let Some(reference) =
            TerminalReference::try_new(pref.environment_id, pref.core_id, pref.terminal_id)
        else {
            return StopAgentResponse {
                stopped: false,
                error_code: "agent_gone".to_owned(),
            };
        };
        if reference.environment_id.to_string() != self.local_environment_id() {
            return StopAgentResponse {
                stopped: false,
                error_code: "agent_gone".to_owned(),
            };
        }

        let Some((projected, sessions)) = self.read_inbox_fresh().await else {
            return StopAgentResponse {
                stopped: false,
                error_code: "core_unavailable".to_owned(),
            };
        };
        if projected.resolve_reference(&reference) == InboxResolution::CoreUnavailable {
            return StopAgentResponse {
                stopped: false,
                error_code: "core_unavailable".to_owned(),
            };
        }

        let expected_created_at = req.has_created_at.then_some(req.created_at);
        let expected_since = req.has_since.then_some(req.since);
        let expected_state = AgentState::from_proto(req.state);

        let Some(entry) = find_entry(&projected, &reference) else {
            return StopAgentResponse {
                stopped: false,
                error_code: "agent_gone".to_owned(),
            };
        };
        if entry.created_at != expected_created_at {
            return StopAgentResponse {
                stopped: false,
                error_code: "agent_gone".to_owned(),
            };
        }
        if entry.state != expected_state
            || entry.turn != req.turn
            || entry.since != expected_since
            || !matches!(entry.state, Some(AgentState::Working | AgentState::Blocked))
        {
            return StopAgentResponse {
                stopped: false,
                error_code: "agent_changed".to_owned(),
            };
        }

        let Some(session) = sessions.get(reference.core_id.as_str()) else {
            return StopAgentResponse {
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
                    reference.core_id.as_str(),
                    reference.address.as_str(),
                    self.inner.config.now_ms(),
                );
                if result.outcome == InterruptOutcome::Stopped {
                    StopAgentResponse {
                        stopped: true,
                        error_code: String::new(),
                    }
                } else {
                    StopAgentResponse {
                        stopped: false,
                        error_code: "not_stopped".to_owned(),
                    }
                }
            }
            Err(err) if err.is_write_outcome_unknown() => StopAgentResponse {
                stopped: false,
                error_code: "outcome_unknown".to_owned(),
            },
            Err(_) => StopAgentResponse {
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
) -> ReplyAgentResponse {
    ReplyAgentResponse {
        status: status.to_owned(),
        error_code: String::new(),
        agent: find_entry(projected, reference).map(|e| entry_to_proto(&e)),
    }
}

/// Generated `sigo.terminals.v1.AgentService` wrapper with injected approval and identity ports.
pub struct AgentRpcService {
    agents: AgentProjectionManager,
    approvals: OperationApprovals,
    identity: Arc<dyn CallerIdentityPort>,
    allow_remote_writes: bool,
}

impl AgentRpcService {
    pub fn new(
        agents: AgentProjectionManager,
        approvals: OperationApprovals,
        identity: Arc<dyn CallerIdentityPort>,
        allow_remote_writes: bool,
    ) -> Self {
        Self {
            agents,
            approvals,
            identity,
            allow_remote_writes,
        }
    }

    fn peer_of(&self, caller: &impl TerminalOwnerCall) -> Result<CallerPeer, Trailer> {
        self.identity
            .identify(caller.terminal_peer())
            .ok_or_else(|| OperationAdmissionError::CallerIdentityUnavailable.into_trailer())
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
    ) -> Result<sigo_protocol::terminals::v1::ListAgentsResponse, Trailer> {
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
            Some(r) => {
                self.agents
                    .core()
                    .is_machine_target(&r.core_id, &r.terminal_id)
                    .await
            }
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
                .map(|r| format!("{} / {} / {}", r.environment_id, r.core_id, r.terminal_id))
                .unwrap_or_else(|| "Agent".to_owned());
            let facts = OperationApprovalFacts {
                action: "Reply to agent".to_owned(),
                target: target_label,
            };
            let peer = self.peer_of(&caller)?;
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
                .map_err(|err| err.into_trailer())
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
            Some(r) => {
                self.agents
                    .core()
                    .is_machine_target(&r.core_id, &r.terminal_id)
                    .await
            }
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
                .reference
                .as_ref()
                .map(|r| format!("{} / {} / {}", r.environment_id, r.core_id, r.terminal_id))
                .unwrap_or_else(|| "Agent".to_owned());
            let facts = OperationApprovalFacts {
                action: "Stop agent".to_owned(),
                target: target_label,
            };
            let peer = self.peer_of(&caller)?;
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
                .map_err(|err| err.into_trailer())
        } else {
            Ok(self.agents.stop_agent(request).await)
        }
    }
}
