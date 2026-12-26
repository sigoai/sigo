//! `ChatService`, and what is left of `ConversationsService` (ADR-0102).

use crate::record::NoRecord;
use sigo_protocol::chat::v1::{
    ChatDetail, ChatRefusal, ChatRefusalCode, ChatService, ChatServiceAnswerRequest,
    ChatServiceAnswerResponse, ChatServicePressRequest, ChatServicePressResponse,
    ChatServicePutImageRequest, ChatServicePutImageResponse, ChatServiceReadChoicesRequest,
    ChatServiceReadChoicesResponse, ChatServiceReadCommandsRequest,
    ChatServiceReadCommandsResponse, ChatServiceReadDetailRequest, ChatServiceReadDetailResponse,
    ChatServiceReadOlderRequest, ChatServiceReadOlderResponse, ChatServiceSendRequest,
    ChatServiceSendResponse, ChatServiceSetRequest, ChatServiceSetResponse, ChatServiceStopRequest,
    ChatServiceStopResponse, ChatServiceWatchRequest, ChatServiceWatchResponse, ChatStatus,
};
use sigo_protocol::conversations::v1::{
    CallerConversation, ConversationsService, GetCallerContextRequest, GetCallerContextResponse,
};
use sigo_protocol::runtime::v1::AttemptRecord;
use sigo_protocol::terminals::v1::TerminalRef;
use sigo_rpc::{
    ResponseSink, RpcAuthorizer, StatusCode, TerminalOwnerCall, Trailer, WorkbenchCall,
    run_to_completion,
};
use sigo_types::error::codes;

use crate::adapter::{AdapterPaths, TerminalFacts};
use crate::chats::{Chats, View};
use crate::images::valid_terminal_image;
use crate::ports::{NativeCallerInput, NativeCallerPane, TerminalPort};
use crate::updates::Follower;
use crate::words::now_ms;

/// Older rows come in pages of at most this many.
const MOST_ROWS: u32 = 500;

fn terminal(terminal: Option<TerminalRef>) -> Result<TerminalRef, Trailer> {
    terminal
        .filter(|terminal| !terminal.core_id.is_empty() && !terminal.terminal_id.is_empty())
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

fn forbidden() -> ChatRefusal {
    ChatRefusal {
        code: ChatRefusalCode::Forbidden as i32,
        text: "This device can view this terminal but not type into it.".to_owned(),
        draft: String::new(),
    }
}

impl Chats {
    fn may_type(&self, session_id: &str) -> Result<(), ChatRefusal> {
        if self.access.may_type(session_id) {
            Ok(())
        } else {
            Err(forbidden())
        }
    }

    /// Looks at the terminal now.
    pub async fn status(&self, terminal: &TerminalRef) -> ChatStatus {
        self.lease(terminal)
            .with(async |session| {
                session.refresh().await;
                session.snapshot().status
            })
            .await
    }

    /// What the agent did since `since`, a Unix time in milliseconds. An error says why it cannot be read.
    pub async fn record(
        &self,
        terminal: &TerminalRef,
        since: i64,
    ) -> Result<AttemptRecord, NoRecord> {
        self.lease(terminal)
            .with(async |session| session.record(since).await)
            .await
    }

    pub fn watch_status(&self, terminal: &TerminalRef) -> StatusWatch {
        StatusWatch {
            view: self.view(terminal, 0),
            last: None,
        }
    }

    /// Sends a message for the person or the Bot behind `session_id`.
    pub async fn send_message(
        &self,
        session_id: &str,
        terminal: &TerminalRef,
        request: &ChatServiceSendRequest,
    ) -> Result<(), ChatRefusal> {
        self.may_type(session_id)?;
        self.lease(terminal)
            .with(async |session| {
                session
                    .send(
                        &request.send_id,
                        &request.text,
                        &request.images,
                        request.replace_draft,
                    )
                    .await
            })
            .await?;
        self.inbox.typed(terminal, session_id);
        Ok(())
    }

    /// Answers for the person or the Bot behind `session_id`. With `replace_draft` off it refuses while somebody types
    /// another answer.
    pub async fn answer_request(
        &self,
        session_id: &str,
        terminal: &TerminalRef,
        request: &ChatServiceAnswerRequest,
        replace_draft: bool,
    ) -> Result<(), ChatRefusal> {
        self.may_type(session_id)?;
        let device = self.access.device_name(session_id);
        // A Quick reply to the same request waits, and then finds it gone.
        let _answering = self.inbox.answering(terminal, session_id).await;
        let ended = self
            .lease(terminal)
            .with(async |session| {
                session
                    .answer(
                        &request.request_id,
                        &request.answers,
                        &device,
                        replace_draft,
                    )
                    .await
            })
            .await?;
        let since = u64::try_from(ended.since).unwrap_or(0);
        self.inbox.answered(terminal, ended.turn, since, session_id);
        Ok(())
    }
}

/// What the agent in a terminal does, as it changes.
pub struct StatusWatch {
    view: View,
    last: Option<ChatStatus>,
}

impl StatusWatch {
    /// The next status that differs from the last one. `None` when Chat has ended.
    pub async fn next(&mut self) -> Option<ChatStatus> {
        loop {
            let now = self.view.shown.borrow_and_update().clone();
            if let Some(now) = now
                && self.last.as_ref() != Some(&now.status)
            {
                self.last = Some(now.status.clone());
                return self.last.clone();
            }
            self.view.shown.changed().await.ok()?;
        }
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
        environment_id: environment_id.clone(),
        terminal: None,
        conversation: None,
        account_id: input.account_id,
        service_origin: input.service_origin,
    };
    let Some(pane) = input.pane else {
        return (response, None);
    };
    let terminal = TerminalRef {
        environment_id,
        core_id: pane.core_id.as_str().to_owned(),
        terminal_id: pane.terminal_id.as_str().to_owned(),
    };
    response.conversation = caller_conversation(port, paths, &pane, &terminal).await;
    response.terminal = Some(terminal);
    (response, pane.created_at)
}

/// The conversation of the agent that `pane` runs, when that is still the same process.
pub async fn caller_conversation(
    port: &dyn TerminalPort,
    paths: &AdapterPaths,
    pane: &NativeCallerPane,
    terminal: &TerminalRef,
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
    tokio::task::spawn_blocking(move || facts.conversation_id(&paths))
        .await
        .ok()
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
                && let Some(update) = client.next(&now, self.access.may_type(&session_id))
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
            let read = match chats.may_type(&session_id) {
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
        let saved = if let Err(refusal) = self.may_type(&caller.session_id()) {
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
            let answered = chats
                .answer_request(&session_id, &terminal, &request, true)
                .await;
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
            let pressed = match chats.may_type(&session_id) {
                Ok(()) => {
                    chats
                        .lease(&terminal)
                        .with(async |session| session.press(&request.panel_id, input).await)
                        .await
                }
                Err(refusal) => Err(refusal),
            };
            if pressed.is_ok() {
                chats.inbox.typed(&terminal, &session_id);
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
            let stopped = match chats.may_type(&session_id) {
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
            let set = match chats.may_type(&session_id) {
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
