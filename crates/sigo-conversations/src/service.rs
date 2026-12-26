//! `ChatService`, and what is left of `ConversationsService` (ADR-0102).

use crate::ChatTerminal;
use sigo_protocol::chat::v1::{
    ChatDetail, ChatRefusal, ChatRefusalCode, ChatService, ChatServiceAnswerRequest,
    ChatServiceAnswerResponse, ChatServicePressRequest, ChatServicePressResponse,
    ChatServicePutImageRequest, ChatServicePutImageResponse, ChatServiceReadChoicesRequest,
    ChatServiceReadChoicesResponse, ChatServiceReadCommandsRequest,
    ChatServiceReadCommandsResponse, ChatServiceReadDetailRequest, ChatServiceReadDetailResponse,
    ChatServiceReadOlderRequest, ChatServiceReadOlderResponse, ChatServiceSendRequest,
    ChatServiceSendResponse, ChatServiceSetRequest, ChatServiceSetResponse, ChatServiceStopRequest,
    ChatServiceStopResponse, ChatServiceWatchRequest, ChatServiceWatchResponse,
};
use sigo_protocol::conversations::v1::{
    CallerConversation, ConversationsService, GetCallerContextRequest, GetCallerContextResponse,
};
use sigo_protocol::terminals::v1::TerminalRef as WireTerminal;
use sigo_rpc::{
    ResponseSink, RpcAuthorizer, StatusCode, TerminalOwnerCall, Trailer, WorkbenchCall,
    run_to_completion,
};
use sigo_types::error::codes;

use crate::adapter::{AdapterPaths, TerminalFacts};
use crate::chats::Chats;
use crate::images::valid_terminal_image;
use crate::ports::{NativeCallerInput, NativeCallerPane, TerminalPort};
use crate::updates::Follower;
use crate::words::now_ms;

/// Older rows come in pages of at most this many.
const MOST_ROWS: u32 = 500;

fn terminal(terminal: Option<WireTerminal>) -> Result<ChatTerminal, Trailer> {
    terminal
        .and_then(|terminal| ChatTerminal::try_from(terminal).ok())
        .ok_or_else(|| {
            Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_ARGUMENT,
                "A terminal is required.",
            )
        })
}

fn gone(what: &str) -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        codes::NOT_FOUND,
        format!("{what} is gone."),
    )
}

fn gone_request() -> ChatRefusal {
    ChatRefusal {
        code: ChatRefusalCode::Stale as i32,
        text: "This action is no longer available. Refresh the conversation.".to_owned(),
        draft: String::new(),
    }
}

fn forbidden() -> ChatRefusal {
    ChatRefusal {
        code: ChatRefusalCode::Forbidden as i32,
        text: "This device can view this terminal but not type into it.".to_owned(),
        draft: String::new(),
    }
}

impl Chats {
    async fn may_type(
        &self,
        session_id: &sigo_types::id::WorkbenchSession,
    ) -> Result<(), ChatRefusal> {
        if self.access.may_type(session_id).await {
            Ok(())
        } else {
            Err(forbidden())
        }
    }

    async fn send_message(
        &self,
        session_id: &sigo_types::id::WorkbenchSession,
        terminal: &ChatTerminal,
        request: &ChatServiceSendRequest,
    ) -> Result<(), ChatRefusal> {
        self.may_type(session_id).await?;
        let send_id = request.send_id.parse().map_err(|_| gone_request())?;
        self.lease(terminal)
            .with(async |session| {
                session
                    .send(
                        &send_id,
                        &request.text,
                        &request.images,
                        request.replace_draft,
                    )
                    .await
            })
            .await?;
        self.inbox.typed(terminal, session_id).await;
        Ok(())
    }

    async fn answer_request(
        &self,
        session_id: &sigo_types::id::WorkbenchSession,
        terminal: &ChatTerminal,
        request: &ChatServiceAnswerRequest,
    ) -> Result<(), ChatRefusal> {
        self.may_type(session_id).await?;
        let device = self.access.device_name(session_id).await;
        // A Quick reply to the same request waits, and then finds it gone.
        let _answering = self.inbox.answering(terminal, session_id).await;
        let ended = self
            .lease(terminal)
            .with(async |session| {
                session
                    .answer(
                        &request.request_id.parse().map_err(|_| gone_request())?,
                        &request.answers,
                        &device,
                    )
                    .await
            })
            .await?;
        let since = u64::try_from(ended.since).unwrap_or(0);
        self.inbox
            .answered(terminal, ended.turn, since, session_id)
            .await;
        Ok(())
    }
}

/// Who called, for the `sigo` CLI and Explainers, and when the caller's pane was made.
pub async fn caller_context(
    port: &dyn TerminalPort,
    paths: &AdapterPaths,
    input: NativeCallerInput,
) -> (GetCallerContextResponse, Option<u64>) {
    let Some(environment_id) = input.environment_id else {
        return (GetCallerContextResponse::default(), None);
    };
    let mut response = GetCallerContextResponse {
        environment_id: environment_id.to_string(),
        terminal: None,
        conversation: None,
        account_id: input.account_id.map(sigo_types::id::AccountId::into_inner),
        service_origin: input.service_origin,
    };
    let Some(pane) = input.pane else {
        return (response, None);
    };
    let terminal = ChatTerminal {
        environment_id,
        core_id: pane.core_id.clone(),
        terminal_id: pane.terminal_id.clone(),
    };
    response.conversation = caller_conversation(port, paths, &pane, &terminal).await;
    response.terminal = Some(terminal.into());
    (response, pane.created_at)
}

/// The conversation of the agent that `pane` runs, when that is still the same process.
pub async fn caller_conversation(
    port: &dyn TerminalPort,
    paths: &AdapterPaths,
    pane: &NativeCallerPane,
    terminal: &ChatTerminal,
) -> Option<CallerConversation> {
    let facts = port.facts(terminal).await?;
    let agent = facts.app.clone()?;
    if facts.remote_machine
        || pane.agent.as_ref() != Some(&agent)
        || pane.foreground_pid != facts.pid
    {
        return None;
    }
    let id = conversation_id(facts, paths.clone()).await?;
    Some(CallerConversation { agent, id })
}

/// The conversation id of a local agent terminal.
pub async fn conversation_id(facts: TerminalFacts, paths: AdapterPaths) -> Option<String> {
    crate::worker::run(&tokio_util::sync::CancellationToken::new(), move |stops| {
        facts.conversation_id(&paths, stops)
    })
    .await
    .flatten()
}

/// What types into the terminal runs to its end, also when the device that asked goes away: half of the keys would
/// leave the agent in the middle of a menu.
impl<A> ChatService<A> for Chats
where
    A: RpcAuthorizer,
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn watch(
        &self,
        caller: A::WorkbenchCtx,
        request: ChatServiceWatchRequest,
        responses: ResponseSink<ChatServiceWatchResponse>,
    ) -> Result<(), Trailer> {
        let mut view = self.view(&terminal(request.terminal)?, request.rows);
        let session_id = caller.session_id();
        let mut client = Follower::new(request.rows.min(MOST_ROWS));
        loop {
            let now = view.shown.borrow_and_update().clone();
            // shortcut: a device whose access changes is told with the next change; watch the grants once they can be
            // changed while a device is connected.
            if let Some(now) = now
                && let Some(update) = client.next(&now, self.access.may_type(&session_id).await)
            {
                responses
                    .send(&ChatServiceWatchResponse {
                        now: now_ms(),
                        update: Some(update),
                    })
                    .await?;
            }
            tokio::select! {
                () = caller.rpc_context().cancelled() => return Ok(()),
                changed = view.shown.changed() => if changed.is_err() {
                    return Ok(());
                },
            }
        }
    }

    async fn read_older(
        &self,
        _caller: A::WorkbenchCtx,
        request: ChatServiceReadOlderRequest,
    ) -> Result<ChatServiceReadOlderResponse, Trailer> {
        let lease = self.lease(&terminal(request.terminal)?);
        let count = usize::try_from(request.rows.clamp(1, MOST_ROWS)).unwrap_or(1);
        let (rows, older) = lease
            .with(async |session| {
                session
                    .read_older(&request.conversation, &request.before, count)
                    .await
            })
            .await
            .ok_or_else(|| gone("This row"))?;
        Ok(ChatServiceReadOlderResponse { rows, older })
    }

    async fn read_detail(
        &self,
        _caller: A::WorkbenchCtx,
        request: ChatServiceReadDetailRequest,
    ) -> Result<ChatServiceReadDetailResponse, Trailer> {
        let lease = self.lease(&terminal(request.terminal)?);
        let detail: Option<ChatDetail> = lease
            .with(async |session| {
                session
                    .read_detail(&request.conversation, &request.id)
                    .await
            })
            .await;
        Ok(ChatServiceReadDetailResponse {
            detail: Some(detail.ok_or_else(|| gone("This row"))?),
        })
    }

    async fn read_commands(
        &self,
        _caller: A::WorkbenchCtx,
        request: ChatServiceReadCommandsRequest,
    ) -> Result<ChatServiceReadCommandsResponse, Trailer> {
        let terminal = terminal(request.terminal)?;
        Ok(self.host.read_commands(&terminal).await)
    }

    async fn read_choices(
        &self,
        caller: A::WorkbenchCtx,
        request: ChatServiceReadChoicesRequest,
    ) -> Result<ChatServiceReadChoicesResponse, Trailer> {
        let (chats, session_id) = (self.clone(), caller.session_id());
        run_to_completion(async move {
            let lease = chats.lease(&terminal(request.terminal)?);
            // Some agents only show them after a command was typed.
            let read = match chats.may_type(&session_id).await {
                Ok(()) => {
                    lease
                        .with(async |session| session.read_choices(&request.setting).await)
                        .await
                }
                Err(refusal) => Err(refusal),
            };
            Ok(match read {
                Ok((choices, more)) => ChatServiceReadChoicesResponse {
                    choices,
                    more_command: more.to_owned(),
                    refusal: None,
                },
                Err(refusal) => ChatServiceReadChoicesResponse {
                    refusal: Some(refusal),
                    ..Default::default()
                },
            })
        })
        .await
    }

    async fn send(
        &self,
        caller: A::WorkbenchCtx,
        request: ChatServiceSendRequest,
    ) -> Result<ChatServiceSendResponse, Trailer> {
        let (chats, session_id) = (self.clone(), caller.session_id());
        run_to_completion(async move {
            let terminal = terminal(request.terminal.clone())?;
            let sent = chats.send_message(&session_id, &terminal, &request).await;
            Ok(ChatServiceSendResponse {
                refusal: sent.err(),
            })
        })
        .await
    }

    async fn put_image(
        &self,
        caller: A::WorkbenchCtx,
        request: ChatServicePutImageRequest,
    ) -> Result<ChatServicePutImageResponse, Trailer> {
        let terminal = terminal(request.terminal)?;
        let saved = if let Err(refusal) = self.may_type(&caller.session_id()).await {
            Err(refusal)
        } else if valid_terminal_image(&request.data, &request.media_type) {
            self.host
                .port
                .save_image(&terminal, &request.media_type, &request.data)
                .await
                .map_err(ChatRefusal::from)
        } else {
            Err(ChatRefusal {
                code: ChatRefusalCode::NotSent as i32,
                text: "Only PNG, JPEG, GIF or WebP images up to 8 MiB can be attached.".to_owned(),
                draft: String::new(),
            })
        };
        Ok(match saved {
            Ok(path) => ChatServicePutImageResponse {
                path,
                refusal: None,
            },
            Err(refusal) => ChatServicePutImageResponse {
                path: String::new(),
                refusal: Some(refusal),
            },
        })
    }

    async fn answer(
        &self,
        caller: A::WorkbenchCtx,
        request: ChatServiceAnswerRequest,
    ) -> Result<ChatServiceAnswerResponse, Trailer> {
        let (chats, session_id) = (self.clone(), caller.session_id());
        run_to_completion(async move {
            let terminal = terminal(request.terminal.clone())?;
            let answered = chats.answer_request(&session_id, &terminal, &request).await;
            Ok(ChatServiceAnswerResponse {
                refusal: answered.err(),
            })
        })
        .await
    }

    async fn press(
        &self,
        caller: A::WorkbenchCtx,
        request: ChatServicePressRequest,
    ) -> Result<ChatServicePressResponse, Trailer> {
        let terminal = terminal(request.terminal)?;
        let Some(input) = request.input else {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_ARGUMENT,
                "A key or text is required.",
            ));
        };
        let (chats, session_id) = (self.clone(), caller.session_id());
        run_to_completion(async move {
            let pressed = match chats.may_type(&session_id).await {
                Ok(()) => {
                    chats
                        .lease(&terminal)
                        .with(async |session| {
                            session
                                .press(
                                    &request.panel_id.parse().map_err(|_| gone_request())?,
                                    input,
                                )
                                .await
                        })
                        .await
                }
                Err(refusal) => Err(refusal),
            };
            if pressed.is_ok() {
                chats.inbox.typed(&terminal, &session_id).await;
            }
            Ok(ChatServicePressResponse {
                refusal: pressed.err(),
            })
        })
        .await
    }

    async fn stop(
        &self,
        caller: A::WorkbenchCtx,
        request: ChatServiceStopRequest,
    ) -> Result<ChatServiceStopResponse, Trailer> {
        let terminal = terminal(request.terminal)?;
        let (chats, session_id) = (self.clone(), caller.session_id());
        run_to_completion(async move {
            let stopped = match chats.may_type(&session_id).await {
                Ok(()) => {
                    chats
                        .lease(&terminal)
                        .with(async |session| session.stop().await)
                        .await
                }
                Err(refusal) => Err(refusal),
            };
            Ok(ChatServiceStopResponse {
                refusal: stopped.err(),
            })
        })
        .await
    }

    async fn set(
        &self,
        caller: A::WorkbenchCtx,
        request: ChatServiceSetRequest,
    ) -> Result<ChatServiceSetResponse, Trailer> {
        let terminal = terminal(request.terminal)?;
        let (chats, session_id) = (self.clone(), caller.session_id());
        run_to_completion(async move {
            let set = match chats.may_type(&session_id).await {
                Ok(()) => {
                    chats
                        .lease(&terminal)
                        .with(async |session| session.set(&request.setting, &request.choice).await)
                        .await
                }
                Err(refusal) => Err(refusal),
            };
            Ok(ChatServiceSetResponse { refusal: set.err() })
        })
        .await
    }
}

impl<A> ConversationsService<A> for Chats
where
    A: RpcAuthorizer,
    A::LocalOwnerCtx: TerminalOwnerCall,
{
    async fn get_caller_context(
        &self,
        caller: A::LocalOwnerCtx,
        _request: GetCallerContextRequest,
    ) -> Result<GetCallerContextResponse, Trailer> {
        let input = self
            .context
            .native_caller_input(caller.terminal_peer())
            .await;
        if !input.is_native_unix {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::PERMISSION_DENIED,
                "Caller context requires a native Unix socket.",
            ));
        }
        let (context, _) = caller_context(self.host.port.as_ref(), &self.host.paths, input).await;
        Ok(context)
    }
}
