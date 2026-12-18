//! Quick reply preview and verified reply handlers for `InboxService`.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use herdr_client::session::CoreRpcCallOptions;
use herdr_client::types::{
    KeysResult, METHOD_TERMINAL_KEYS, METHOD_TERMINAL_SEND, SendResult, TerminalKeysParams,
    TerminalReadParams, TerminalSendParams,
};
use sigo_protocol::terminals::v1::{
    InboxQuickReplyInputKind, InboxRequestStatus, PreviewInboxRequest, PreviewInboxResponse,
    ReplyInboxRequest, ReplyInboxResponse,
};
use sigo_rpc::{RpcContext, StatusCode, Trailer};
use sigo_types::error::codes;

use crate::handler::InboxHandlerRecord;
use crate::inbox::InboxResolution;
use crate::projection::{
    ANSWER_KEY_PAUSE_MS, is_valid_quick_reply_key, is_valid_quick_reply_keys,
    is_valid_quick_reply_text,
};
use crate::proto::{agent_summary_of, request_from_proto, resolution_to_stale_status};

use super::InboxService;

const QUICK_REPLY_TIMEOUT: Duration = Duration::from_secs(15);
const CORE_INPUT_TIMEOUT: Duration = Duration::from_secs(10);
const QUICK_REPLY_TAIL_LINES: usize = 12;

#[derive(Clone, Copy)]
enum QuickReply<'a> {
    Key(&'a str),
    Text(&'a str),
    Keys(&'a [String]),
}

impl InboxService {
    /// Handles `InboxService/PreviewInbox` (ADR-0007 quick reply verification + trailing lines).
    pub async fn preview_inbox(
        &self,
        req: PreviewInboxRequest,
    ) -> Result<PreviewInboxResponse, Trailer> {
        let Some(proto_request) = req.request else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Missing Inbox request.",
            ));
        };
        let Some(request) = request_from_proto(proto_request) else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Invalid Inbox request.",
            ));
        };
        if request.reference.environment_id.to_string() != self.agents.local_environment_id() {
            return Ok(PreviewInboxResponse {
                status: InboxRequestStatus::TerminalUnavailable as i32,
                tail: Vec::new(),
                agent: None,
                handler: None,
                permission: None,
            });
        }

        let Some((projected, sessions)) =
            tokio::time::timeout(QUICK_REPLY_TIMEOUT, self.agents.read_inbox_fresh())
                .await
                .map_err(|_| {
                    Trailer::error(
                        StatusCode::Unavailable,
                        codes::CORE_UNAVAILABLE,
                        "Timed out reading Inbox from herdr-core.",
                    )
                })?
        else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        };

        let resolution = projected.resolve_request(&request);
        if resolution == InboxResolution::CoreUnavailable {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "Target herdr-core instance is unavailable.",
            ));
        }
        if let Some(stale_status) = resolution_to_stale_status(&resolution) {
            return Ok(PreviewInboxResponse {
                status: stale_status as i32,
                tail: Vec::new(),
                agent: agent_summary_of(&projected, &request.reference),
                handler: self.handler_since(
                    request.reference.core_id.as_ref(),
                    request.reference.address.as_ref(),
                    request.blocked_at,
                ),
                permission: None,
            });
        }

        let tail = if let Some(session) = sessions.get(request.reference.core_id.as_ref()) {
            match tokio::time::timeout(
                QUICK_REPLY_TIMEOUT,
                session.terminal_read(TerminalReadParams {
                    caller: None,
                    lines: Some(0),
                    terminal: request.reference.address.to_string(),
                }),
            )
            .await
            {
                Ok(Ok(res)) => {
                    let mut lines: Vec<String> = res
                        .text
                        .split('\n')
                        .map(|line| line.trim_end().to_owned())
                        .filter(|line| !line.is_empty())
                        .collect();
                    if lines.len() > QUICK_REPLY_TAIL_LINES {
                        lines.drain(0..lines.len() - QUICK_REPLY_TAIL_LINES);
                    }
                    lines
                }
                _ => Vec::new(),
            }
        } else {
            Vec::new()
        };

        Ok(PreviewInboxResponse {
            status: InboxRequestStatus::Current as i32,
            tail,
            agent: agent_summary_of(&projected, &request.reference),
            handler: None,
            permission: None,
        })
    }

    /// Handles `InboxService/ReplyInbox` (ADR-0007 verified quick reply delivery).
    pub async fn reply_inbox(
        &self,
        req: ReplyInboxRequest,
        session_id: &str,
        _ctx: &RpcContext,
    ) -> Result<ReplyInboxResponse, Trailer> {
        let holder = self.access.holder(session_id);
        let Some(proto_request) = req.request else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Missing Inbox request.",
            ));
        };
        let Some(request) = request_from_proto(proto_request) else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Invalid Inbox request.",
            ));
        };
        let Some(input) = req.input else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Missing quick reply input.",
            ));
        };
        let input_kind = InboxQuickReplyInputKind::try_from(input.kind)
            .unwrap_or(InboxQuickReplyInputKind::Unspecified);
        let reply = match input_kind {
            InboxQuickReplyInputKind::Key => {
                if !is_valid_quick_reply_key(&input.value) {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        codes::INVALID_REQUEST,
                        "Key is not in quick reply allowlist.",
                    ));
                }
                QuickReply::Key(&input.value)
            }
            InboxQuickReplyInputKind::Text => {
                if !is_valid_quick_reply_text(&input.value) {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        codes::INVALID_REQUEST,
                        "Text failed quick reply validation.",
                    ));
                }
                QuickReply::Text(&input.value)
            }
            InboxQuickReplyInputKind::Keys => {
                if !is_valid_quick_reply_keys(&input.keys) {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        codes::INVALID_REQUEST,
                        "Key sequence failed quick reply validation.",
                    ));
                }
                QuickReply::Keys(&input.keys)
            }
            InboxQuickReplyInputKind::Unspecified => {
                return Err(Trailer::error(
                    StatusCode::InvalidArgument,
                    codes::INVALID_REQUEST,
                    "Unknown quick reply input kind.",
                ));
            }
        };

        if request.reference.environment_id.to_string() != self.agents.local_environment_id() {
            return Ok(ReplyInboxResponse {
                status: InboxRequestStatus::TerminalUnavailable as i32,
                agent: None,
                handler: None,
            });
        }

        // Record that this device is replying before sending input so the push loop will not send
        // "Handled elsewhere" back to the replying device when the request transitions to handled.
        self.notifications.record_replied(session_id, &request);

        let Some((projected, sessions)) =
            tokio::time::timeout(QUICK_REPLY_TIMEOUT, self.agents.read_inbox_fresh())
                .await
                .map_err(|_| {
                    Trailer::error(
                        StatusCode::Unavailable,
                        codes::CORE_UNAVAILABLE,
                        "Timed out reading Inbox from herdr-core.",
                    )
                })?
        else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        };

        let resolution = projected.resolve_request(&request);
        if resolution == InboxResolution::CoreUnavailable {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "Target herdr-core instance is unavailable.",
            ));
        }
        if let Some(stale_status) = resolution_to_stale_status(&resolution) {
            return Ok(ReplyInboxResponse {
                status: stale_status as i32,
                agent: agent_summary_of(&projected, &request.reference),
                handler: self.handler_since(
                    request.reference.core_id.as_ref(),
                    request.reference.address.as_ref(),
                    request.blocked_at,
                ),
            });
        }

        if !self.access.is_authorized_workbench(session_id, _ctx) {
            return Err(Trailer::error(
                StatusCode::Unauthenticated,
                codes::SESSION_REQUIRED,
                "Trusted device session required.",
            ));
        }

        // Record that this device is replying before sending input so the push loop will not send
        // "Handled elsewhere" back to the replying device when the request transitions to handled.
        self.notifications.record_replied(session_id, &request);

        let Some(session) = sessions.get(request.reference.core_id.as_ref()) else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "Target herdr-core instance is unavailable.",
            ));
        };

        let recorded_input = match reply {
            QuickReply::Keys(_) => None,
            QuickReply::Key(_) | QuickReply::Text(_) => Some(input.clone()),
        };
        let previous_handler = self.record_handler(
            request.reference.core_id.as_ref(),
            request.reference.address.as_ref(),
            InboxHandlerRecord {
                holder,
                at: self.config.now_ms(),
                input: recorded_input,
            },
        );

        let input_opts = CoreRpcCallOptions {
            timeout: Some(CORE_INPUT_TIMEOUT),
            write: true,
        };
        let pressed = AtomicUsize::new(0);
        let send_timeout = match reply {
            QuickReply::Keys(keys) => {
                QUICK_REPLY_TIMEOUT + Duration::from_millis(ANSWER_KEY_PAUSE_MS * keys.len() as u64)
            }
            QuickReply::Key(_) | QuickReply::Text(_) => QUICK_REPLY_TIMEOUT,
        };
        let send_fut = async {
            match reply {
                QuickReply::Key(key) => session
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
                QuickReply::Text(text) => session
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
                QuickReply::Keys(keys) => {
                    for (idx, key) in keys.iter().enumerate() {
                        if idx > 0 {
                            tokio::time::sleep(Duration::from_millis(ANSWER_KEY_PAUSE_MS)).await;
                        }
                        session
                            .call_typed::<_, KeysResult>(
                                METHOD_TERMINAL_KEYS,
                                &TerminalKeysParams {
                                    caller: None,
                                    keys: vec![key.clone()],
                                    terminal: request.reference.address.to_string(),
                                },
                                input_opts.clone(),
                            )
                            .await?;
                        pressed.fetch_add(1, Ordering::Relaxed);
                    }
                    Ok(())
                }
            }
        };

        let send_res = tokio::time::timeout(send_timeout, send_fut).await;
        match send_res {
            Err(_) => {
                return Err(Trailer::error(
                    StatusCode::DeadlineExceeded,
                    codes::OUTCOME_UNKNOWN,
                    "Quick reply send timed out; outcome unknown.",
                ));
            }
            Ok(Err(err))
                if err.is_write_outcome_unknown() || pressed.load(Ordering::Relaxed) > 0 =>
            {
                return Err(Trailer::error(
                    StatusCode::DeadlineExceeded,
                    codes::OUTCOME_UNKNOWN,
                    "Quick reply write outcome is unknown.",
                ));
            }
            Ok(Err(_)) => {
                self.restore_handler(
                    request.reference.core_id.as_ref(),
                    request.reference.address.as_ref(),
                    previous_handler,
                );
                if let Ok(Some((after, _))) =
                    tokio::time::timeout(QUICK_REPLY_TIMEOUT, self.agents.read_inbox_fresh()).await
                    && let Some(stale_status) =
                        resolution_to_stale_status(&after.resolve_request(&request))
                {
                    return Ok(ReplyInboxResponse {
                        status: stale_status as i32,
                        agent: agent_summary_of(&after, &request.reference),
                        handler: self.handler_since(
                            request.reference.core_id.as_ref(),
                            request.reference.address.as_ref(),
                            request.blocked_at,
                        ),
                    });
                }
                return Err(Trailer::error(
                    StatusCode::Unavailable,
                    codes::CORE_UNAVAILABLE,
                    "Failed to send quick reply to herdr-core.",
                ));
            }
            Ok(Ok(())) => {}
        }

        if !self.access.is_authorized_workbench(session_id, _ctx) {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::SESSION_ENDED,
                "Session ended after quick reply was sent.",
            ));
        }

        let after_agent = tokio::time::timeout(QUICK_REPLY_TIMEOUT, self.agents.read_inbox_fresh())
            .await
            .ok()
            .flatten()
            .and_then(|(after, _)| agent_summary_of(&after, &request.reference));

        Ok(ReplyInboxResponse {
            status: InboxRequestStatus::Sent as i32,
            agent: after_agent,
            handler: None,
        })
    }
}
