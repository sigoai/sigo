//! `ChatService`, and what is left of `ConversationsService` (ADR-0102).

use crate::ChatTerminal;
use sigo_protocol::chat::v1::{
    ChatService, ChatServiceAnswerRequest, ChatServiceAnswerResponse, ChatServicePressRequest,
    ChatServicePressResponse, ChatServicePutImageRequest, ChatServicePutImageResponse,
    ChatServiceReadChoicesRequest, ChatServiceReadChoicesResponse, ChatServiceReadCommandsRequest,
    ChatServiceReadCommandsResponse, ChatServiceReadDetailRequest, ChatServiceReadDetailResponse,
    ChatServiceReadOlderRequest, ChatServiceReadOlderResponse, ChatServiceReadPastDetailRequest,
    ChatServiceReadPastDetailResponse, ChatServiceReadPastRequest, ChatServiceReadPastResponse,
    ChatServiceSendRequest, ChatServiceSendResponse, ChatServiceSetRequest, ChatServiceSetResponse,
    ChatServiceStopRequest, ChatServiceStopResponse, ChatServiceWatchRequest,
    ChatServiceWatchResponse, PastConversation,
};
use sigo_protocol::conversations::v1::{
    ConversationsService, GetCallerContextRequest, GetCallerContextResponse,
};
use sigo_protocol::terminals::v1::TerminalRef as WireTerminal;
use sigo_rpc::{
    ResponseSink, RpcAuthorizer, StatusCode, TerminalOwnerCall, Trailer, WorkbenchCall,
    run_to_completion,
};
use sigo_types::error::codes;
use sigo_types::id::ChatRowId;

use crate::adapter::adapter;
use crate::chat::ChatQuestionAnswer;
use crate::chats::Chats;
use crate::reader::Reader;
use crate::service::caller_context;
use crate::session::Typist;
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

impl Chats {
    /// Reads a conversation without its terminal, away from the threads that serve requests.
    async fn read_past<T: Send + 'static>(
        &self,
        conversation: Option<PastConversation>,
        read: impl FnOnce(&mut Reader) -> Option<T> + Send + 'static,
    ) -> Result<T, Trailer> {
        let missing = || gone("This conversation");
        let PastConversation { agent, id } = conversation.ok_or_else(missing)?;
        let adapter = adapter(&agent).ok_or_else(missing)?;
        let id = id.parse().map_err(|_| missing())?;
        let paths = self.host.paths.clone();
        self.host
            .readers
            .read(move |_| read(&mut Reader::past(adapter, paths, id)?))
            .await
            .flatten()
            .ok_or_else(missing)
    }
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
                        update: Some(update.into()),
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
        let conversation = request.conversation.parse().map_err(|_| gone("This row"))?;
        let before = request.before.parse().map_err(|_| gone("This row"))?;
        let (rows, older) = lease
            .with(async |session| session.read_older(&conversation, &before, count).await)
            .await
            .ok_or_else(|| gone("This row"))?;
        Ok(ChatServiceReadOlderResponse {
            rows: rows.into_iter().map(Into::into).collect(),
            older,
        })
    }

    async fn read_detail(
        &self,
        _caller: A::WorkbenchCtx,
        request: ChatServiceReadDetailRequest,
    ) -> Result<ChatServiceReadDetailResponse, Trailer> {
        let lease = self.lease(&terminal(request.terminal)?);
        let conversation = request.conversation.parse().map_err(|_| gone("This row"))?;
        let id = request.id.parse().map_err(|_| gone("This row"))?;
        let detail = lease
            .with(async |session| session.read_detail(&conversation, &id).await)
            .await;
        Ok(ChatServiceReadDetailResponse {
            detail: Some(detail.ok_or_else(|| gone("This row"))?.into()),
        })
    }

    async fn read_past(
        &self,
        _caller: A::WorkbenchCtx,
        request: ChatServiceReadPastRequest,
    ) -> Result<ChatServiceReadPastResponse, Trailer> {
        let count = usize::try_from(request.rows.clamp(1, MOST_ROWS)).unwrap_or(1);
        let before: Option<ChatRowId> = (!request.before.is_empty())
            .then(|| request.before.parse())
            .transpose()
            .map_err(|_| gone("This row"))?;
        let (rows, older) = Self::read_past(self, request.conversation, move |reader| {
            reader.past_rows(before.as_ref(), count)
        })
        .await?;
        Ok(ChatServiceReadPastResponse {
            rows: rows.into_iter().map(Into::into).collect(),
            older,
        })
    }

    async fn read_past_detail(
        &self,
        _caller: A::WorkbenchCtx,
        request: ChatServiceReadPastDetailRequest,
    ) -> Result<ChatServiceReadPastDetailResponse, Trailer> {
        let id: ChatRowId = request.id.parse().map_err(|_| gone("This row"))?;
        let detail = Self::read_past(self, request.conversation, move |reader| {
            reader.past_detail(&id)
        })
        .await?;
        Ok(ChatServiceReadPastDetailResponse {
            detail: Some(detail.into()),
        })
    }

    async fn read_commands(
        &self,
        _caller: A::WorkbenchCtx,
        request: ChatServiceReadCommandsRequest,
    ) -> Result<ChatServiceReadCommandsResponse, Trailer> {
        let terminal = terminal(request.terminal)?;
        Ok(match self.host.read_commands(&terminal).await {
            Ok(commands) => ChatServiceReadCommandsResponse {
                commands: commands.into_iter().map(Into::into).collect(),
                problem: None,
            },
            Err(problem) => ChatServiceReadCommandsResponse {
                commands: Vec::new(),
                problem: Some(problem.into()),
            },
        })
    }

    async fn read_choices(
        &self,
        caller: A::WorkbenchCtx,
        request: ChatServiceReadChoicesRequest,
    ) -> Result<ChatServiceReadChoicesResponse, Trailer> {
        let (chats, session_id) = (self.clone(), caller.session_id());
        run_to_completion(async move {
            let terminal = terminal(request.terminal)?;
            let read = chats
                .read_choices(&session_id, &terminal, &request.setting)
                .await;
            Ok(match read {
                Ok((choices, more)) => ChatServiceReadChoicesResponse {
                    choices: choices.into_iter().map(Into::into).collect(),
                    more_command: more.to_owned(),
                    refusal: None,
                },
                Err(refusal) => ChatServiceReadChoicesResponse {
                    refusal: Some(refusal.into()),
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
            let terminal = terminal(request.terminal)?;
            let sent = chats
                .send_message(
                    &session_id,
                    &terminal,
                    request.send_id.parse(),
                    &request.text,
                    &request.images,
                    Typist::Person {
                        replace_draft: request.replace_draft,
                    },
                )
                .await;
            Ok(ChatServiceSendResponse {
                refusal: sent.err().map(Into::into),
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
        let saved = self
            .put_image(
                &caller.session_id(),
                &terminal,
                &request.media_type,
                &request.data,
            )
            .await;
        Ok(match saved {
            Ok(path) => ChatServicePutImageResponse {
                path,
                refusal: None,
            },
            Err(refusal) => ChatServicePutImageResponse {
                path: String::new(),
                refusal: Some(refusal.into()),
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
            let terminal = terminal(request.terminal)?;
            let answers = request
                .answers
                .into_iter()
                .map(ChatQuestionAnswer::try_from)
                .collect();
            let answered = chats
                .answer_request(
                    &session_id,
                    &terminal,
                    request.request_id.parse(),
                    answers,
                    Typist::Person {
                        replace_draft: true,
                    },
                )
                .await;
            Ok(ChatServiceAnswerResponse {
                refusal: answered.err().map(Into::into),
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
            let pressed = chats
                .press(
                    &session_id,
                    &terminal,
                    request.panel_id.parse(),
                    input.into(),
                )
                .await;
            Ok(ChatServicePressResponse {
                refusal: pressed.err().map(Into::into),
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
            let stopped = chats.stop(&session_id, &terminal).await;
            Ok(ChatServiceStopResponse {
                refusal: stopped.err().map(Into::into),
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
            let set = chats
                .set(&session_id, &terminal, &request.setting, &request.choice)
                .await;
            Ok(ChatServiceSetResponse {
                refusal: set.err().map(Into::into),
            })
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
        Ok(context.into())
    }
}
