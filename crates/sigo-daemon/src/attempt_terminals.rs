//! What a Bot reads and types in the terminals of its Attempts, for the Runtime (ADR-0104).

use std::collections::BTreeMap;
use std::sync::Arc;

use herdr_client::error::CoreError;
use herdr_client::labels::{SIGO_BOT_ATTEMPT_LABEL, SIGO_BOT_LABEL};
use herdr_client::types::{CoreErrorKind, TerminalListParams, TerminalState};
use sigo_conversations::{Chats, TerminalPort as _};
use sigo_protocol::bots::v1::{CannotLendReason, LentTerminalRef};
use sigo_protocol::chat::v1::chat_status::Phase;
use sigo_protocol::chat::v1::{
    ChatServiceAnswerRequest, ChatServiceSendRequest, ChatStatus, ChatUnavailableReason,
};
use sigo_protocol::runtime::v1::read_attempt_record_response::Result as RecordResult;
use sigo_protocol::runtime::v1::{
    AgentTerminal, AnswerAttemptRequest, AnswerAttemptResponse, AttemptTerminal,
    AttemptTerminalService, ExamineTerminalRequest, ExamineTerminalResponse,
    ListAgentTerminalsRequest, ListAgentTerminalsResponse, LookAtAttemptRequest,
    LookAtAttemptResponse, ReadAttemptRecordRequest, ReadAttemptRecordResponse,
    SendToAttemptRequest, SendToAttemptResponse, WatchAttemptRequest, WatchAttemptResponse,
};
use sigo_protocol::terminals::v1::TerminalRef;
use sigo_rpc::{LocalOwnerCall, ResponseSink, RpcAuthorizer, StatusCode, Trailer};
use sigo_types::error::codes;

use crate::conversations_port::{ConversationsPort, bot_session};
use crate::peer::{PeerCredentials, PeerOrigin};
use crate::runtime_supervisor::RuntimeSupervisor;

pub(crate) struct AttemptTerminals {
    chats: Chats,
    port: Arc<ConversationsPort>,
    runtime: RuntimeSupervisor,
}

impl AttemptTerminals {
    pub(crate) fn new(
        chats: Chats,
        port: Arc<ConversationsPort>,
        runtime: RuntimeSupervisor,
    ) -> Self {
        Self {
            chats,
            port,
            runtime,
        }
    }

    /// Lets in only the Runtime this daemon started. Agents and Bots run as the same user.
    fn check_runtime(&self, caller: &impl LocalOwnerCall) -> Result<(), Trailer> {
        let peer = caller.local_peer();
        let is_runtime = peer.downcast_ref::<PeerCredentials>().is_some_and(|peer| {
            peer.origin == PeerOrigin::UnixSocket && Some(peer.pid) == self.runtime.active_pid()
        });
        if is_runtime {
            return Ok(());
        }
        Err(Trailer::error(
            StatusCode::PermissionDenied,
            codes::PERMISSION_DENIED,
            "Only the Runtime of this Host daemon can use the terminals of Attempts.",
        ))
    }

    /// The live terminal of the Attempt, and who types there.
    async fn find(
        &self,
        caller: &impl LocalOwnerCall,
        terminal: Option<AttemptTerminal>,
    ) -> Result<(TerminalRef, String), Trailer> {
        self.check_runtime(caller)?;
        // One names its terminal by the address, the other by the labels, and neither stands in for
        // the other: a label on a Lent terminal or an address of a Bot terminal proves nothing.
        if let Some(AttemptTerminal {
            lent: Some(lent),
            bot_name,
            ..
        }) = terminal
        {
            return Ok((self.find_lent(lent).await?, bot_session(&bot_name)));
        }
        let wanted = terminal
            .filter(|it| !it.bot_id.is_empty() && !it.attempt_id.is_empty())
            .ok_or_else(|| {
                Trailer::error(
                    StatusCode::InvalidArgument,
                    codes::INVALID_ARGUMENT,
                    "Name the Bot and the Attempt.",
                )
            })?;
        let labels = BTreeMap::from([
            (SIGO_BOT_LABEL.to_owned(), wanted.bot_id),
            (SIGO_BOT_ATTEMPT_LABEL.to_owned(), wanted.attempt_id),
        ]);
        let mut unknown = false;
        for (core_id, _, session) in self.port.streams.list_core_sessions().await {
            let listed = session
                .terminal_list(TerminalListParams {
                    all: None,
                    labels: Some(labels.clone()),
                })
                .await;
            let Ok(listed) = listed else {
                unknown = true;
                continue;
            };
            let live = listed
                .terminals
                .into_iter()
                .find(|terminal| terminal.state == TerminalState::Live);
            if let Some(live) = live {
                let terminal = TerminalRef {
                    environment_id: self.port.environment_id(),
                    core_id,
                    terminal_id: live.address,
                };
                return Ok((terminal, bot_session(&wanted.bot_name)));
            }
        }
        if unknown {
            return Err(no_answer());
        }
        Err(gone())
    }

    /// A Lent terminal that still lives. That it is lent, the Runtime alone knows, and it is the
    /// only caller.
    async fn find_lent(&self, lent: LentTerminalRef) -> Result<TerminalRef, Trailer> {
        let (_, session) = self
            .port
            .streams
            .find_core_session(&lent.core_id)
            .await
            .ok_or_else(no_answer)?;
        match session.terminal_get(&lent.terminal_id).await {
            Ok(terminal) if terminal.state == TerminalState::Live => {}
            Ok(_) => return Err(gone()),
            Err(CoreError::Rpc(error)) if error.kind == CoreErrorKind::NotFound => {
                return Err(gone());
            }
            Err(_) => return Err(no_answer()),
        }
        Ok(TerminalRef {
            environment_id: self.port.environment_id(),
            core_id: lent.core_id,
            terminal_id: lent.terminal_id,
        })
    }

    async fn examine(&self, terminal: &TerminalRef, title: String) -> ExamineTerminalResponse {
        let facts = self.port.facts(terminal).await.unwrap_or_default();
        let started_by_bot = facts.labels.contains_key(SIGO_BOT_LABEL);
        let directory = facts.cwd.to_string_lossy().into_owned();
        let examined = sigo_conversations::examine(facts, self.port.paths()).await;
        let reason = if started_by_bot {
            Some(CannotLendReason::StartedByBot)
        } else {
            examined.reason
        };
        ExamineTerminalResponse {
            reason: reason.map(Into::into),
            title,
            agent_name: examined.agent_name.to_owned(),
            directory,
            machine_name: self.port.machine_of(terminal).await.unwrap_or_default(),
            permission_mode: examined.mode.into(),
        }
    }
}

fn no_answer() -> Trailer {
    Trailer::error(
        StatusCode::Unavailable,
        codes::UNAVAILABLE,
        "A core on this computer does not answer.",
    )
}

fn gone() -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        codes::NOT_FOUND,
        "The Attempt has no live terminal that can be reached.",
    )
}

/// Fails for a terminal that Chat finds no more. Its core may only be away, so the next call has to
/// find out whether it ended: a Lent terminal that is said to be gone ends its loan for good.
fn of_live(status: ChatStatus) -> Result<ChatStatus, Trailer> {
    match &status.phase {
        Some(Phase::Unavailable(why)) if why.reason() == ChatUnavailableReason::NoTerminal => {
            Err(no_answer())
        }
        _ => Ok(status),
    }
}

impl<A> AttemptTerminalService<A> for AttemptTerminals
where
    A: RpcAuthorizer,
    A::LocalOwnerCtx: LocalOwnerCall,
{
    async fn watch_attempt(
        &self,
        caller: A::LocalOwnerCtx,
        request: WatchAttemptRequest,
        responses: ResponseSink<WatchAttemptResponse>,
    ) -> Result<(), Trailer> {
        let (terminal, _) = self.find(&caller, request.terminal).await?;
        let mut watch = self.chats.watch_status(&terminal);
        loop {
            let status = tokio::select! {
                () = caller.rpc_context().cancelled() => return Ok(()),
                status = watch.next() => status,
            };
            let Some(status) = status else {
                return Ok(());
            };
            let status = Some(of_live(status)?);
            responses.send(&WatchAttemptResponse { status }).await?;
        }
    }

    async fn look_at_attempt(
        &self,
        caller: A::LocalOwnerCtx,
        request: LookAtAttemptRequest,
    ) -> Result<LookAtAttemptResponse, Trailer> {
        let (terminal, _) = self.find(&caller, request.terminal).await?;
        let status = Some(of_live(self.chats.status(&terminal).await)?);
        Ok(LookAtAttemptResponse { status })
    }

    async fn read_attempt_record(
        &self,
        caller: A::LocalOwnerCtx,
        request: ReadAttemptRecordRequest,
    ) -> Result<ReadAttemptRecordResponse, Trailer> {
        let (terminal, _) = self.find(&caller, request.terminal).await?;
        let result = match self.chats.record(&terminal, request.since).await {
            Ok(record) => RecordResult::Record(record),
            Err(why) => RecordResult::Unreadable(why.0),
        };
        Ok(ReadAttemptRecordResponse {
            result: Some(result),
        })
    }

    async fn send_to_attempt(
        &self,
        caller: A::LocalOwnerCtx,
        request: SendToAttemptRequest,
    ) -> Result<SendToAttemptResponse, Trailer> {
        let (terminal, bot) = self.find(&caller, request.terminal).await?;
        let message = ChatServiceSendRequest {
            terminal: None,
            send_id: request.send_id,
            text: request.text,
            images: Vec::new(),
            replace_draft: false,
        };
        let sent = self.chats.send_message(&bot, &terminal, &message).await;
        Ok(SendToAttemptResponse {
            refusal: sent.err(),
        })
    }

    async fn answer_attempt(
        &self,
        caller: A::LocalOwnerCtx,
        request: AnswerAttemptRequest,
    ) -> Result<AnswerAttemptResponse, Trailer> {
        let (terminal, bot) = self.find(&caller, request.terminal).await?;
        let answer = ChatServiceAnswerRequest {
            terminal: None,
            request_id: request.request_id,
            answers: request.answers,
        };
        let answered = self
            .chats
            .answer_request(&bot, &terminal, &answer, false)
            .await;
        Ok(AnswerAttemptResponse {
            refusal: answered.err(),
        })
    }

    async fn examine_terminal(
        &self,
        caller: A::LocalOwnerCtx,
        request: ExamineTerminalRequest,
    ) -> Result<ExamineTerminalResponse, Trailer> {
        self.check_runtime(&caller)?;
        let named = request.terminal.unwrap_or_default();
        let terminal = TerminalRef {
            environment_id: self.port.environment_id(),
            core_id: named.core_id,
            terminal_id: named.terminal_id,
        };
        let title = self.port.agent_title(&terminal).await;
        Ok(self.examine(&terminal, title).await)
    }

    async fn list_agent_terminals(
        &self,
        caller: A::LocalOwnerCtx,
        _request: ListAgentTerminalsRequest,
    ) -> Result<ListAgentTerminalsResponse, Trailer> {
        self.check_runtime(&caller)?;
        let mut terminals = Vec::new();
        for (terminal, title) in self.port.agent_terminals().await {
            terminals.push(AgentTerminal {
                facts: Some(self.examine(&terminal, title).await),
                terminal: Some(LentTerminalRef {
                    core_id: terminal.core_id,
                    terminal_id: terminal.terminal_id,
                }),
            });
        }
        Ok(ListAgentTerminalsResponse { terminals })
    }
}
