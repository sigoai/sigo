//! Quick reply preview and verified reply handlers for `InboxService`.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use herdr_client::session::CoreRpcCallOptions;
use herdr_client::types::{
    KeysResult, METHOD_TERMINAL_KEYS, METHOD_TERMINAL_SEND, SendResult, TerminalKeysParams,
    TerminalReadParams, TerminalSendParams,
};
use sigo_protocol::terminals::v1::{
    InboxPermissionOption as ProtoInboxPermissionOption,
    InboxPermissionPrompt as ProtoInboxPermissionPrompt, InboxQuickReplyInputKind,
    InboxRequestStatus, PreviewInboxRequest, PreviewInboxResponse, ReplyInboxRequest,
    ReplyInboxResponse,
};
use sigo_rpc::{RpcContext, StatusCode, Trailer};
use sigo_types::error::codes;

use crate::handler::InboxHandlerRecord;
use crate::inbox::{InboxPermissionPrompt, InboxResolution};
use crate::ports::InboxScreenState;
use crate::projection::{
    ANSWER_KEY_PAUSE_MS, is_valid_quick_reply_key, is_valid_quick_reply_keys,
    is_valid_quick_reply_text,
};
use crate::proto::{agent_summary_of, request_from_proto, resolution_to_stale_status};

use super::{AnsweredRequest, InboxService};

const QUICK_REPLY_TIMEOUT: Duration = Duration::from_secs(15);
const CORE_INPUT_TIMEOUT: Duration = Duration::from_secs(10);
const QUICK_REPLY_TAIL_LINES: usize = 12;

fn permission_prompt_to_proto(prompt: &InboxPermissionPrompt) -> ProtoInboxPermissionPrompt {
    ProtoInboxPermissionPrompt {
        question: prompt.question.clone(),
        command: prompt.command.clone(),
        options: prompt
            .options
            .iter()
            .map(|opt| ProtoInboxPermissionOption {
                key: opt.key.clone(),
                text: opt.text.clone(),
            })
            .collect(),
        escape: prompt.escape.clone(),
    }
}

fn permission_entry_allows_key(
    entry: &sigo_protocol::conversations::v1::PermissionEntry,
    key: &str,
) -> bool {
    if key == "enter" {
        return true;
    }
    if key == "esc" {
        return entry.escape.is_some();
    }
    entry.options.iter().any(|opt| opt.key == key)
}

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

        let screen_only_app = projected
            .inbox
            .entries
            .iter()
            .find(|entry| entry.reference == request.reference)
            .and_then(|entry| entry.agent.as_deref())
            .filter(|app| self.screen.screen_only_permissions(app))
            .map(ToOwned::to_owned);

        let (tail, permission) = if let Some(session) =
            sessions.get(request.reference.core_id.as_ref())
        {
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
                    let parsed_permission = screen_only_app.as_deref().and_then(|app| {
                        match self.screen.detect_screen(app, &res.text) {
                            InboxScreenState::PendingPermission(perm) => {
                                Some(permission_prompt_to_proto(
                                    &super::screen_permission_to_inbox_prompt(&perm),
                                ))
                            }
                            _ => None,
                        }
                    });
                    if screen_only_app.is_some() {
                        self.note_screen_read();
                    }
                    let mut lines: Vec<String> = res
                        .text
                        .split('\n')
                        .map(|line| line.trim_end().to_owned())
                        .filter(|line| !line.is_empty())
                        .collect();
                    if lines.len() > QUICK_REPLY_TAIL_LINES {
                        lines.drain(0..lines.len() - QUICK_REPLY_TAIL_LINES);
                    }
                    (lines, parsed_permission)
                }
                _ => (Vec::new(), None),
            }
        } else {
            (Vec::new(), None)
        };

        Ok(PreviewInboxResponse {
            status: InboxRequestStatus::Current as i32,
            tail,
            agent: agent_summary_of(&projected, &request.reference),
            handler: None,
            permission,
        })
    }

    /// Handles `InboxService/ReplyInbox` (ADR-0007 verified quick reply delivery).
    pub async fn reply_inbox(
        &self,
        req: ReplyInboxRequest,
        session_id: &str,
        ctx: &RpcContext,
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

        if !self.access.is_authorized_workbench(session_id, ctx) {
            return Err(Trailer::error(
                StatusCode::Unauthenticated,
                codes::SESSION_REQUIRED,
                "Trusted device session required.",
            ));
        }

        // Serialize concurrent replies targeting the same terminal so the first answer wins and
        // any losing racer sees the request already handled without sending duplicate keys.
        let reply_lock = self.terminal_lock(
            request.reference.core_id.as_ref(),
            request.reference.address.as_ref(),
        );
        let _reply_guard = reply_lock.lock().await;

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

        if !self.access.is_authorized_workbench(session_id, ctx) {
            return Err(Trailer::error(
                StatusCode::Unauthenticated,
                codes::SESSION_REQUIRED,
                "Trusted device session required.",
            ));
        }

        let Some(session) = sessions.get(request.reference.core_id.as_ref()) else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "Target herdr-core instance is unavailable.",
            ));
        };

        // Blind-typing screen guard for ALL registered Chat adapters (ADR-0086, SIGO-1035, SIGO-1036):
        // re-read the terminal screen immediately before sending input so keys never land on an
        // update prompt, trust dialog, picker, sign-in flow, or closed screen-only permission box.
        let screen_app = projected
            .inbox
            .entries
            .iter()
            .find(|entry| entry.reference == request.reference)
            .and_then(|entry| entry.agent.as_deref())
            .filter(|app| self.screen.checks_screen_before_send(app))
            .map(ToOwned::to_owned);
        // Screen-verified adapters answer one prompt once; plain terminals may keep sending Quick replies
        // to the same current blocked request.
        if screen_app.is_some()
            && let Some(existing_handler) = self.answered_request_handler(
                request.reference.core_id.as_ref(),
                request.reference.address.as_ref(),
                request.turn,
                request.blocked_at,
                &req.question,
            )
        {
            return Ok(ReplyInboxResponse {
                status: InboxRequestStatus::Handled as i32,
                agent: agent_summary_of(&projected, &request.reference),
                handler: Some(existing_handler),
            });
        }
        if let Some(app) = screen_app {
            let screen_text = match tokio::time::timeout(
                QUICK_REPLY_TIMEOUT,
                session.terminal_read(TerminalReadParams {
                    caller: None,
                    lines: Some(0),
                    terminal: request.reference.address.to_string(),
                }),
            )
            .await
            {
                Ok(Ok(read)) => read.text,
                _ => {
                    return Err(Trailer::error(
                        StatusCode::Unavailable,
                        codes::CORE_UNAVAILABLE,
                        "Failed to read terminal screen from herdr-core.",
                    ));
                }
            };
            // Only the adapters that read permissions from the screen can name the question on it, and there an answer
            // to another question stops here. The others (Claude Code, Codex) tell from the screen that some prompt is
            // open, not which one: its name comes from the conversation, which can lag behind the screen. Comparing
            // with that would refuse answers that are right, so they keep the plain screen guard.
            let state = self.screen.detect_screen(&app, &screen_text);
            let reject_status = if self.screen.screen_only_permissions(&app) {
                match state {
                    InboxScreenState::PendingPermission(live_perm)
                        if !req.question.is_empty()
                            && self.screen.question_name(&live_perm) != req.question =>
                    {
                        Some(InboxRequestStatus::Superseded)
                    }
                    InboxScreenState::PendingPermission(live_perm) => {
                        let key_ok = match reply {
                            QuickReply::Key(key) => permission_entry_allows_key(&live_perm, key),
                            QuickReply::Keys(keys) => keys
                                .iter()
                                .all(|key| permission_entry_allows_key(&live_perm, key)),
                            QuickReply::Text(_) => false,
                        };
                        if key_ok {
                            None
                        } else {
                            Some(InboxRequestStatus::Unverifiable)
                        }
                    }
                    InboxScreenState::Ready => Some(InboxRequestStatus::Handled),
                    InboxScreenState::RecognizedPrompt | InboxScreenState::NeedsTerminal => {
                        Some(InboxRequestStatus::Unverifiable)
                    }
                }
            } else if matches!(state, InboxScreenState::NeedsTerminal) {
                Some(InboxRequestStatus::Unverifiable)
            } else {
                None
            };
            if let Some(status) = reject_status {
                self.note_screen_read();
                return Ok(ReplyInboxResponse {
                    status: status as i32,
                    agent: agent_summary_of(&projected, &request.reference),
                    handler: self.handler_since(
                        request.reference.core_id.as_ref(),
                        request.reference.address.as_ref(),
                        request.blocked_at,
                    ),
                });
            }
        }

        let recorded_input = match reply {
            QuickReply::Keys(_) => None,
            QuickReply::Key(_) | QuickReply::Text(_) => Some(input.clone()),
        };
        let previous_handler = self.record_handler(
            request.reference.core_id.as_ref(),
            request.reference.address.as_ref(),
            InboxHandlerRecord {
                holder: holder.clone(),
                at: self.config.now_ms(),
                input: recorded_input.clone(),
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
            Ok(Ok(())) => {
                self.record_answered_request(
                    request.reference.core_id.as_ref(),
                    request.reference.address.as_ref(),
                    AnsweredRequest {
                        turn: request.turn,
                        blocked_at: request.blocked_at,
                        question: req.question.clone(),
                    },
                    holder,
                    recorded_input,
                );
            }
        }

        if !self.access.is_authorized_workbench(session_id, ctx) {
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
