//! What the Host daemon serves to the Bots of this computer: the terminals of their Attempts, in the messages of
//! Chat (ADR-0104). A Bot goes through the same checks and keys as a person, but it never replaces what a person
//! typed.

use std::collections::BTreeMap;
use std::sync::Arc;

use herdr_client::error::CoreError;
use herdr_client::labels::{SIGO_BOT_ATTEMPT_LABEL, SIGO_BOT_LABEL};
use herdr_client::types::{CoreErrorKind, TerminalListParams, TerminalState};
use sigo_protocol::bots::v1::{AgentPermissionMode, CannotLendReason, LentTerminalRef};
use sigo_protocol::chat::v1 as wire;
use sigo_protocol::chat::v1::chat_status::Phase;
use sigo_protocol::chat::v1::{ChatStatus as WireStatus, ChatUnavailableReason};
use sigo_protocol::runtime::v1 as runtime;
use sigo_protocol::runtime::v1::attempt_terminal::Place;
use sigo_protocol::runtime::v1::read_attempt_record_response::Result as RecordResult;
use sigo_protocol::runtime::v1::{
    AgentTerminal, AnswerAttemptRequest, AnswerAttemptResponse, AttemptTerminal,
    AttemptTerminalService, ExamineTerminalRequest, ExamineTerminalResponse,
    ListAgentTerminalsRequest, ListAgentTerminalsResponse, LookAtAttemptRequest,
    LookAtAttemptResponse, ReadAttemptRecordRequest, ReadAttemptRecordResponse,
    ReadPastDetailRequest, ReadPastDetailResponse, ReadPastRequest, ReadPastResponse,
    SendToAttemptRequest, SendToAttemptResponse, WatchAttemptRequest, WatchAttemptResponse,
};
use sigo_protocol::terminals::v1::local_task_assignee::Target;
use sigo_rpc::{LocalOwnerCall, ResponseSink, RpcAuthorizer, StatusCode, Trailer};
use sigo_types::error::codes;
use sigo_types::id::{
    ChatRequestId, ChatRowId, ChatSendId, CliSessionId, IdError, WorkbenchSession,
};
use sigo_types::peer::PeerOrigin;

use crate::ChatTerminal;
use crate::adapter::adapter;
use crate::chat::{ChatQuestionAnswer, ChatStatus};
use crate::chats::{Chats, View};
use crate::lending::{NotLendable, PermissionMode, examine};
use crate::ports::AttemptPort;
use crate::reader::Reader;
use crate::record::{AttemptCommand, AttemptRecord, CommandOutcome, NoRecord};
use crate::session::Typist;
use crate::updates::Snapshot;

/// The live terminal of an Attempt.
struct Found {
    terminal: ChatTerminal,
    /// The Assignee for whom the Runtime types.
    assignee: WorkbenchSession,
    /// The conversation that was lent. A Bot terminal has only the agent that the Bot started.
    only: Option<CliSessionId>,
}

/// The terminals of Attempts, for the Runtime.
pub struct AttemptTerminals {
    chats: Chats,
    port: Arc<dyn AttemptPort>,
}

impl AttemptTerminals {
    pub fn new(chats: Chats, port: Arc<dyn AttemptPort>) -> Self {
        Self { chats, port }
    }

    /// Lets in only the Runtime this daemon started. Agents and Bots run as the same user.
    fn check_runtime(&self, caller: &impl LocalOwnerCall) -> Result<(), Trailer> {
        let peer = caller.local_peer();
        let is_runtime =
            peer.origin == PeerOrigin::UnixSocket && Some(peer.pid) == self.port.runtime_pid();
        if is_runtime {
            return Ok(());
        }
        Err(Trailer::error(
            StatusCode::PermissionDenied,
            codes::PERMISSION_DENIED,
            "Only the Runtime of this Host daemon can use the terminals of Attempts.",
        ))
    }

    async fn find(
        &self,
        caller: &impl LocalOwnerCall,
        terminal: Option<AttemptTerminal>,
    ) -> Result<Found, Trailer> {
        self.check_runtime(caller)?;
        let AttemptTerminal { assignee, place } = terminal.ok_or_else(nameless)?;
        let (bot_id, assignee) = match assignee.and_then(|assignee| assignee.target) {
            Some(Target::Bot(bot)) => {
                let id = bot.id.parse::<sigo_types::id::BotId>().map_err(invalid)?;
                (Some(id), WorkbenchSession::Bot(bot.name))
            }
            Some(Target::Person(_)) => (None, WorkbenchSession::Local),
            None => return Err(nameless()),
        };
        // One names its terminal by the address, the other by the labels, and neither stands in for
        // the other: a label on a Lent terminal or an address of a Bot terminal proves nothing.
        let attempt_id = match place {
            Some(Place::Lent(lent)) => {
                // Without its conversation nothing tells the lent agent from the next one there.
                let only: CliSessionId = lent.conversation_id.parse().map_err(|_| gone())?;
                let terminal = lent.terminal.ok_or_else(nameless)?;
                return Ok(Found {
                    terminal: self.find_lent(terminal).await?,
                    assignee,
                    only: Some(only),
                });
            }
            Some(Place::AttemptId(id)) if !id.is_empty() => id,
            _ => return Err(nameless()),
        };
        // The first Attempt labels the terminal for its lifetime. A person taking over has no
        // Bot ID, but the Runtime still needs to read the same terminal and its evidence.
        let mut labels = BTreeMap::from([(SIGO_BOT_ATTEMPT_LABEL.to_owned(), attempt_id)]);
        if let Some(id) = bot_id {
            labels.insert(SIGO_BOT_LABEL.to_owned(), id.into_inner());
        }
        let mut unknown = false;
        for (core_id, session) in self.port.cores().await {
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
                let terminal = ChatTerminal {
                    environment_id: self.chats.host.port.environment_id().await,
                    core_id,
                    terminal_id: live.address.parse().map_err(invalid)?,
                };
                return Ok(Found {
                    terminal,
                    assignee,
                    only: None,
                });
            }
        }
        if unknown {
            return Err(no_answer());
        }
        Err(gone())
    }

    /// A Lent terminal that still lives. That it is lent, the Runtime alone knows, and it is the
    /// only caller.
    async fn find_lent(&self, lent: LentTerminalRef) -> Result<ChatTerminal, Trailer> {
        let terminal = self.named(lent).await?;
        let session = self
            .port
            .core(&terminal.core_id)
            .await
            .ok_or_else(no_answer)?;
        match session.terminal_get(terminal.terminal_id.as_str()).await {
            Ok(found) if found.state == TerminalState::Live => Ok(terminal),
            Ok(_) => Err(gone()),
            Err(CoreError::Rpc(error)) if error.kind == CoreErrorKind::NotFound => Err(gone()),
            Err(_) => Err(no_answer()),
        }
    }

    /// The terminal of this computer that the Runtime names.
    async fn named(&self, terminal: LentTerminalRef) -> Result<ChatTerminal, Trailer> {
        Ok(ChatTerminal {
            environment_id: self.chats.host.port.environment_id().await,
            core_id: terminal.core_id.parse().map_err(invalid)?,
            terminal_id: terminal.terminal_id.parse().map_err(invalid)?,
        })
    }

    /// What `Agents` calls a terminal. Empty when it does not list it.
    async fn title_of(&self, terminal: &ChatTerminal) -> String {
        let agents = self.port.agents().await;
        agents
            .into_iter()
            .find(|(agent, _)| {
                agent.core_id == terminal.core_id && agent.terminal_id == terminal.terminal_id
            })
            .map(|(_, title)| title)
            .unwrap_or_default()
    }

    async fn examine(&self, terminal: &ChatTerminal, title: String) -> ExamineTerminalResponse {
        let facts = self
            .chats
            .host
            .port
            .facts(terminal)
            .await
            .unwrap_or_default();
        let started_by_bot = facts.labels.contains_key(SIGO_BOT_LABEL);
        let directory = facts.cwd.to_string_lossy().into_owned();
        let examined = examine(facts, self.chats.host.paths.clone()).await;
        let reason = if started_by_bot {
            Some(CannotLendReason::StartedByBot)
        } else {
            examined.reason.map(cannot_lend)
        };
        ExamineTerminalResponse {
            reason: reason.map(Into::into),
            title,
            agent_name: examined.agent_name.to_owned(),
            directory,
            machine_name: self.port.machine_of(terminal).await.unwrap_or_default(),
            permission_mode: permission_mode(examined.mode).into(),
            conversation_id: examined
                .conversation
                .map_or_else(String::new, CliSessionId::into_inner),
        }
    }
}

impl Chats {
    /// Reads a conversation without its terminal, away from the threads that serve requests.
    async fn read_past<T: Send + 'static>(
        &self,
        conversation: Option<wire::PastConversation>,
        read: impl FnOnce(&mut Reader) -> Option<T> + Send + 'static,
    ) -> Result<T, Trailer> {
        let wire::PastConversation { agent, id } = conversation.ok_or_else(not_kept)?;
        let adapter = adapter(&agent).ok_or_else(not_kept)?;
        let id = id.parse().map_err(|_| not_kept())?;
        let paths = self.host.paths.clone();
        self.host
            .readers
            .read(move |_| read(&mut Reader::past(adapter, paths, id)?))
            .await
            .flatten()
            .ok_or_else(not_kept)
    }
}

/// Older rows come in pages of at most this many.
const MOST_ROWS: u32 = 500;

fn not_kept() -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        codes::NOT_FOUND,
        "The agent does not keep this conversation any more.",
    )
}

fn nameless() -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        codes::INVALID_ARGUMENT,
        "Name the Task Assignee and either the Attempt or the terminal.",
    )
}

fn cannot_lend(why: NotLendable) -> CannotLendReason {
    match why {
        NotLendable::RemoteMachine => CannotLendReason::RemoteMachine,
        NotLendable::NoAgent => CannotLendReason::NoAgent,
        NotLendable::NoConversation => CannotLendReason::NoConversation,
        NotLendable::ConversationUnknown => CannotLendReason::ConversationUnknown,
        NotLendable::AgentTooNew => CannotLendReason::AgentTooNew,
    }
}

fn permission_mode(mode: PermissionMode) -> AgentPermissionMode {
    match mode {
        PermissionMode::Asks => AgentPermissionMode::Asks,
        PermissionMode::MayActWithoutAsking => AgentPermissionMode::MayActWithoutAsking,
        PermissionMode::DoesNotAsk => AgentPermissionMode::DoesNotAsk,
        PermissionMode::Unknown => AgentPermissionMode::Unknown,
    }
}

fn invalid(_: IdError) -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        codes::INVALID_ARGUMENT,
        "Name a terminal of this computer.",
    )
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
fn of_live(status: WireStatus) -> Result<WireStatus, Trailer> {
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
        let found = self.find(&caller, request.terminal).await?;
        let mut watch = self.chats.watch_status(&found.terminal, found.only);
        loop {
            let status = tokio::select! {
                () = caller.rpc_context().cancelled() => return Ok(()),
                status = watch.next() => status,
            };
            let Some(status) = status else {
                return Ok(());
            };
            let (status, conversation) = status;
            let status = Some(of_live(status)?);
            responses
                .send(&WatchAttemptResponse {
                    status,
                    conversation,
                })
                .await?;
        }
    }

    async fn look_at_attempt(
        &self,
        caller: A::LocalOwnerCtx,
        request: LookAtAttemptRequest,
    ) -> Result<LookAtAttemptResponse, Trailer> {
        let found = self.find(&caller, request.terminal).await?;
        let status = self.chats.status(&found.terminal, found.only.as_ref());
        let status = Some(of_live(status.await)?);
        Ok(LookAtAttemptResponse { status })
    }

    async fn read_attempt_record(
        &self,
        caller: A::LocalOwnerCtx,
        request: ReadAttemptRecordRequest,
    ) -> Result<ReadAttemptRecordResponse, Trailer> {
        let found = self.find(&caller, request.terminal).await?;
        let record = self
            .chats
            .record(&found.terminal, found.only.as_ref(), request.since);
        let result = match record.await {
            Ok(record) => RecordResult::Record(record),
            Err(why) => RecordResult::Unreadable(why.0),
        };
        Ok(ReadAttemptRecordResponse {
            result: Some(result),
        })
    }

    async fn read_past(
        &self,
        caller: A::LocalOwnerCtx,
        request: ReadPastRequest,
    ) -> Result<ReadPastResponse, Trailer> {
        self.check_runtime(&caller)?;
        let count = usize::try_from(request.rows.clamp(1, MOST_ROWS)).unwrap_or(1);
        let before: Option<ChatRowId> = (!request.before.is_empty())
            .then(|| request.before.parse())
            .transpose()
            .map_err(|_| not_kept())?;
        let read = move |reader: &mut Reader| reader.past_rows(before.as_ref(), count);
        let (rows, older) = self.chats.read_past(request.conversation, read).await?;
        Ok(ReadPastResponse {
            rows: rows.into_iter().map(Into::into).collect(),
            older,
        })
    }

    async fn read_past_detail(
        &self,
        caller: A::LocalOwnerCtx,
        request: ReadPastDetailRequest,
    ) -> Result<ReadPastDetailResponse, Trailer> {
        self.check_runtime(&caller)?;
        let id: ChatRowId = request.id.parse().map_err(|_| not_kept())?;
        let read = move |reader: &mut Reader| reader.past_detail(&id);
        let detail = self.chats.read_past(request.conversation, read).await?;
        Ok(ReadPastDetailResponse {
            detail: Some(detail.into()),
        })
    }

    async fn send_to_attempt(
        &self,
        caller: A::LocalOwnerCtx,
        request: SendToAttemptRequest,
    ) -> Result<SendToAttemptResponse, Trailer> {
        let found = self.find(&caller, request.terminal).await?;
        let send_id = request.send_id.parse();
        let sent = self
            .chats
            .send_for_assignee(
                &found.assignee,
                &found.terminal,
                found.only.as_ref(),
                send_id,
                &request.text,
            )
            .await;
        Ok(SendToAttemptResponse {
            refusal: sent.err(),
        })
    }

    async fn answer_attempt(
        &self,
        caller: A::LocalOwnerCtx,
        request: AnswerAttemptRequest,
    ) -> Result<AnswerAttemptResponse, Trailer> {
        let found = self.find(&caller, request.terminal).await?;
        let request_id = request.request_id.parse();
        let answered = self
            .chats
            .answer_for_assignee(
                &found.assignee,
                &found.terminal,
                found.only.as_ref(),
                request_id,
                request.answers,
            )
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
        let terminal = self.named(request.terminal.unwrap_or_default()).await?;
        let title = self.title_of(&terminal).await;
        Ok(self.examine(&terminal, title).await)
    }

    async fn list_agent_terminals(
        &self,
        caller: A::LocalOwnerCtx,
        _request: ListAgentTerminalsRequest,
    ) -> Result<ListAgentTerminalsResponse, Trailer> {
        self.check_runtime(&caller)?;
        let mut terminals = Vec::new();
        for (terminal, title) in self.port.agents().await {
            terminals.push(AgentTerminal {
                facts: Some(self.examine(&terminal, title).await),
                terminal: Some(LentTerminalRef {
                    core_id: terminal.core_id.into_inner(),
                    terminal_id: terminal.terminal_id.into_inner(),
                }),
            });
        }
        Ok(ListAgentTerminalsResponse { terminals })
    }
}

impl Chats {
    /// Looks at the terminal now. With `only`, as in every call here, another conversation in the
    /// terminal counts as no agent.
    async fn status(
        &self,
        terminal: &ChatTerminal,
        only: Option<&CliSessionId>,
    ) -> wire::ChatStatus {
        self.lease(terminal)
            .with(async |session| {
                session.refresh().await;
                session.snapshot().status_in(only)
            })
            .await
            .into()
    }

    /// What the agent did since `since`, a Unix time in milliseconds. An error says why it cannot be read.
    async fn record(
        &self,
        terminal: &ChatTerminal,
        only: Option<&CliSessionId>,
        since: i64,
    ) -> Result<runtime::AttemptRecord, NoRecord> {
        self.lease(terminal)
            .with(async |session| session.record(since, only).await)
            .await
            .map(Into::into)
    }

    fn watch_status(&self, terminal: &ChatTerminal, only: Option<CliSessionId>) -> StatusWatch {
        StatusWatch {
            view: self.view(terminal, 0),
            only,
            last: None,
        }
    }

    /// Sends for the current Assignee without replacing a draft, including a correction after Take back.
    async fn send_for_assignee(
        &self,
        assignee: &WorkbenchSession,
        terminal: &ChatTerminal,
        only: Option<&CliSessionId>,
        send_id: Result<ChatSendId, IdError>,
        text: &str,
    ) -> Result<(), wire::ChatRefusal> {
        self.send_message(assignee, terminal, send_id, text, &[], Typist::Bot { only })
            .await
            .map_err(Into::into)
    }

    /// Answers for the current Assignee. It refuses while somebody types another answer.
    async fn answer_for_assignee(
        &self,
        assignee: &WorkbenchSession,
        terminal: &ChatTerminal,
        only: Option<&CliSessionId>,
        request_id: Result<ChatRequestId, IdError>,
        answers: Vec<wire::ChatQuestionAnswer>,
    ) -> Result<(), wire::ChatRefusal> {
        let answers = answers
            .into_iter()
            .map(ChatQuestionAnswer::try_from)
            .collect();
        self.answer_request(
            assignee,
            terminal,
            request_id,
            answers,
            Typist::Bot { only },
        )
        .await
        .map_err(Into::into)
    }
}

/// What the agent in a terminal does, as it changes.
struct StatusWatch {
    view: View,
    only: Option<CliSessionId>,
    last: Option<(ChatStatus, Option<wire::PastConversation>)>,
}

impl StatusWatch {
    /// The next status that differs from the last one, or the same in another conversation. `None` when Chat has ended.
    async fn next(&mut self) -> Option<(wire::ChatStatus, Option<wire::PastConversation>)> {
        loop {
            let now = self.view.shown.borrow_and_update().clone();
            let only = self.only.as_ref();
            let now = now.map(|now| (now.status_in(only), conversation_in(&now, only)));
            if let Some(now) = now
                && self.last.as_ref() != Some(&now)
            {
                self.last = Some(now.clone());
                return Some((now.0.into(), now.1));
            }
            self.view.shown.changed().await.ok()?;
        }
    }
}

/// The open conversation. With `only`, no other one is told.
fn conversation_in(now: &Snapshot, only: Option<&CliSessionId>) -> Option<wire::PastConversation> {
    let id = now.conversation.as_ref()?;
    only.is_none_or(|only| only == id)
        .then(|| wire::PastConversation {
            agent: now.agent.clone(),
            id: id.to_string(),
        })
}

impl From<AttemptRecord> for runtime::AttemptRecord {
    fn from(value: AttemptRecord) -> Self {
        Self {
            commands: value.commands.into_iter().map(Into::into).collect(),
            commands_left_out: value.commands_left_out,
            messages: value.messages,
            last_words: value.last_words,
            cut_off: value.cut_off,
        }
    }
}

impl From<AttemptCommand> for runtime::AttemptCommand {
    fn from(value: AttemptCommand) -> Self {
        Self {
            command: value.command,
            outcome: match value.outcome {
                CommandOutcome::Done => runtime::AttemptCommandOutcome::Done,
                CommandOutcome::Failed => runtime::AttemptCommandOutcome::Failed,
                CommandOutcome::Interrupted => runtime::AttemptCommandOutcome::Interrupted,
                CommandOutcome::Unfinished => runtime::AttemptCommandOutcome::Unfinished,
            }
            .into(),
            exit_code: value.exit_code,
            output: value.output,
            output_cut: value.output_cut,
            started_at: value.started_at,
        }
    }
}
