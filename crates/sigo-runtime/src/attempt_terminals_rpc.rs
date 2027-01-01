//! The terminals of Attempts through the Host daemon's own socket (ADR-0104).

use std::path::PathBuf;
use std::time::Duration;

use sigo_bots::{
    AgentConversation, AgentLimits, AgentPanel, AgentPhase, AgentRecord, AgentRefusal, AgentStatus,
    AgentTerminal, AnsweredRequest, AttemptTerminalsPort, AttemptWorkPort, BotsTerminal,
    CommandOutcome, LendObstacle, LimitWindow, PermissionMode, RanCommand, RefusalCode,
    RequestAnswer, RequestFile, RequestOption, RequestQuestion, ShownRequest, ShownRequestKind,
    TerminalCallError, TerminalFacts,
};
use sigo_daemon_client::LocalDaemonClient;
use sigo_protocol::bots::v1::{
    AgentPermissionMode, CannotLendReason, LentTerminalRef, ReadAttemptWorkDetailResponse,
    ReadAttemptWorkResponse,
};
use sigo_protocol::chat::v1 as chat;
use sigo_protocol::chat::v1::chat_status::Phase;
use sigo_protocol::runtime::v1 as wire;
use sigo_protocol::runtime::v1::AttemptTerminalServiceClient;
use sigo_protocol::runtime::v1::attempt_terminal::Place;
use sigo_protocol::runtime::v1::read_attempt_record_response::Result as RecordResult;
use sigo_protocol::terminals::v1::{ComputerOwner, LocalTaskAssignee, local_task_assignee::Target};
use sigo_rpc::generated::Message as _;
use sigo_rpc::{RpcCallOptions, RpcError, StatusCode};
use sigo_types::BoxFuture;
use sigo_types::id::{ChatRequestId, ChatSendId, CliSessionId, IdError, TerminalRef};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const LOOK_TIMEOUT_MS: u64 = 5_000;
/// A long conversation takes a while to read back.
const RECORD_TIMEOUT_MS: u64 = 10_000;
/// Longer than the daemon waits for core and for the agent to react.
const TYPE_TIMEOUT_MS: u64 = 60_000;
/// A watcher that reads slowly holds the daemon back, which then leaves out what it missed.
const WATCH_BUFFER: usize = 1;

pub(crate) struct DaemonAttemptTerminals {
    pub state_dir: PathBuf,
    pub tracker: TaskTracker,
    pub stop: CancellationToken,
}

impl DaemonAttemptTerminals {
    // shortcut: every call opens a connection of its own; keep one open when a Bot looks often.
    async fn connect(
        &self,
    ) -> Result<(LocalDaemonClient, AttemptTerminalServiceClient), TerminalCallError> {
        let daemon = LocalDaemonClient::connect(&self.state_dir, CONNECT_TIMEOUT)
            .await
            .map_err(|error| TerminalCallError::Unavailable(error.to_string()))?;
        let service = AttemptTerminalServiceClient::new(daemon.rpc().clone());
        Ok((daemon, service))
    }
}

fn within(deadline_ms: u64) -> RpcCallOptions {
    RpcCallOptions {
        deadline_ms,
        ..RpcCallOptions::default()
    }
}

/// Of a call that changes nothing.
fn read_failure(error: RpcError) -> TerminalCallError {
    match error {
        RpcError::Status { status, .. } if status == StatusCode::NotFound as i32 => {
            TerminalCallError::Gone
        }
        other => TerminalCallError::Unavailable(other.to_string()),
    }
}

/// Of a call that types. Without an answer of the daemon the text may be in the terminal.
fn write_failure(error: RpcError) -> TerminalCallError {
    match error {
        RpcError::Status { status, .. }
            if [
                StatusCode::NotFound,
                StatusCode::Unavailable,
                StatusCode::PermissionDenied,
                StatusCode::InvalidArgument,
            ]
            .iter()
            .any(|known| *known as i32 == status) =>
        {
            read_failure(error)
        }
        _ => TerminalCallError::Unknown,
    }
}

fn typed(refusal: Option<chat::ChatRefusal>) -> Result<(), TerminalCallError> {
    refusal.map_or(Ok(()), |refusal| {
        Err(TerminalCallError::Refused(AgentRefusal {
            code: refusal_code(refusal.code()),
            text: refusal.text,
        }))
    })
}

impl AttemptTerminalsPort for DaemonAttemptTerminals {
    fn watch(
        &self,
        terminal: BotsTerminal,
    ) -> BoxFuture<'_, Result<mpsc::Receiver<AgentStatus>, TerminalCallError>> {
        Box::pin(async move {
            let (daemon, service) = self.connect().await?;
            let request = wire::WatchAttemptRequest {
                terminal: Some(named(terminal)),
            };
            let mut statuses = service
                .watch_attempt(&request, RpcCallOptions::default())
                .await
                .map_err(read_failure)?;
            let (seen, watcher) = mpsc::channel(WATCH_BUFFER);
            let stop = self.stop.clone();
            self.tracker.spawn(async move {
                let relay = async {
                    while let Ok(Some(next)) = statuses.recv().await {
                        let Some(status) = next.status else {
                            continue;
                        };
                        let status = AgentStatus {
                            conversation: next.conversation.and_then(agent_conversation),
                            ..agent_status(status)
                        };
                        if seen.send(status).await.is_err() {
                            break;
                        }
                    }
                };
                tokio::select! {
                    () = relay => {}
                    () = seen.closed() => {}
                    () = stop.cancelled() => {}
                }
                daemon.close();
            });
            Ok(watcher)
        })
    }

    fn look(
        &self,
        terminal: BotsTerminal,
    ) -> BoxFuture<'_, Result<AgentStatus, TerminalCallError>> {
        Box::pin(async move {
            let (daemon, service) = self.connect().await?;
            let request = wire::LookAtAttemptRequest {
                terminal: Some(named(terminal)),
            };
            let looked = service
                .look_at_attempt(&request, within(LOOK_TIMEOUT_MS))
                .await;
            daemon.close();
            let status = looked.map_err(read_failure)?.status;
            Ok(agent_status(status.unwrap_or_default()))
        })
    }

    fn record(
        &self,
        terminal: BotsTerminal,
        since: i64,
    ) -> BoxFuture<'_, Result<AgentRecord, TerminalCallError>> {
        Box::pin(async move {
            let (daemon, service) = self.connect().await?;
            let request = wire::ReadAttemptRecordRequest {
                terminal: Some(named(terminal)),
                since,
            };
            let read = service
                .read_attempt_record(&request, within(RECORD_TIMEOUT_MS))
                .await;
            daemon.close();
            match read.map_err(read_failure)?.result {
                Some(RecordResult::Record(record)) => Ok(agent_record(record)),
                Some(RecordResult::Unreadable(why)) => Err(TerminalCallError::Unreadable(why)),
                None => Err(TerminalCallError::Unavailable(
                    "It sent no record".to_owned(),
                )),
            }
        })
    }

    fn send(
        &self,
        terminal: BotsTerminal,
        send: ChatSendId,
        text: String,
    ) -> BoxFuture<'_, Result<(), TerminalCallError>> {
        Box::pin(async move {
            let (daemon, service) = self.connect().await?;
            let request = wire::SendToAttemptRequest {
                terminal: Some(named(terminal)),
                send_id: send.into_inner(),
                text,
            };
            let sent = service
                .send_to_attempt(&request, within(TYPE_TIMEOUT_MS))
                .await;
            daemon.close();
            typed(sent.map_err(write_failure)?.refusal)
        })
    }

    fn answer(
        &self,
        terminal: BotsTerminal,
        request: ChatRequestId,
        answers: Vec<RequestAnswer>,
    ) -> BoxFuture<'_, Result<(), TerminalCallError>> {
        Box::pin(async move {
            let (daemon, service) = self.connect().await?;
            let request = wire::AnswerAttemptRequest {
                terminal: Some(named(terminal)),
                request_id: request.into_inner(),
                answers: answers.into_iter().map(question_answer).collect(),
            };
            let answered = service
                .answer_attempt(&request, within(TYPE_TIMEOUT_MS))
                .await;
            daemon.close();
            typed(answered.map_err(write_failure)?.refusal)
        })
    }

    fn examine(
        &self,
        terminal: TerminalRef,
    ) -> BoxFuture<'_, Result<TerminalFacts, TerminalCallError>> {
        Box::pin(async move {
            let (daemon, service) = self.connect().await?;
            let request = wire::ExamineTerminalRequest {
                terminal: Some(lent(terminal)),
            };
            let examined = service
                .examine_terminal(&request, within(RECORD_TIMEOUT_MS))
                .await;
            daemon.close();
            examined.map(facts).map_err(read_failure)
        })
    }

    fn agents(&self) -> BoxFuture<'_, Result<Vec<AgentTerminal>, TerminalCallError>> {
        Box::pin(async move {
            let (daemon, service) = self.connect().await?;
            let listed = service
                .list_agent_terminals(
                    &wire::ListAgentTerminalsRequest {},
                    within(RECORD_TIMEOUT_MS),
                )
                .await;
            daemon.close();
            let listed = listed.map_err(read_failure)?.terminals;
            Ok(listed.into_iter().filter_map(agent_terminal).collect())
        })
    }
}

impl AttemptWorkPort for DaemonAttemptTerminals {
    fn rows(
        &self,
        conversation: AgentConversation,
        before: String,
        rows: u32,
    ) -> BoxFuture<'_, Result<ReadAttemptWorkResponse, TerminalCallError>> {
        Box::pin(async move {
            let (daemon, service) = self.connect().await?;
            let request = wire::ReadPastRequest {
                conversation: Some(past(conversation)),
                before,
                rows,
            };
            let read = service.read_past(&request, within(RECORD_TIMEOUT_MS)).await;
            daemon.close();
            let wire::ReadPastResponse { rows, older } = read.map_err(read_failure)?;
            Ok(ReadAttemptWorkResponse { rows, older })
        })
    }

    fn detail(
        &self,
        conversation: AgentConversation,
        id: String,
    ) -> BoxFuture<'_, Result<ReadAttemptWorkDetailResponse, TerminalCallError>> {
        Box::pin(async move {
            let (daemon, service) = self.connect().await?;
            let request = wire::ReadPastDetailRequest {
                conversation: Some(past(conversation)),
                id,
            };
            let read = service
                .read_past_detail(&request, within(RECORD_TIMEOUT_MS))
                .await;
            daemon.close();
            let detail = read.map_err(read_failure)?.detail;
            Ok(ReadAttemptWorkDetailResponse { detail })
        })
    }
}

fn past(conversation: AgentConversation) -> chat::PastConversation {
    chat::PastConversation {
        agent: conversation.agent,
        id: conversation.id.into_inner(),
    }
}

fn lent(terminal: TerminalRef) -> LentTerminalRef {
    LentTerminalRef {
        core_id: terminal.core_id.into_inner(),
        terminal_id: terminal.terminal_id.into_inner(),
    }
}

fn named(terminal: BotsTerminal) -> wire::AttemptTerminal {
    let place = match terminal.terminal {
        sigo_bots::AttemptTerminal::Bot(own) => Place::AttemptId(own.label().as_str().to_owned()),
        sigo_bots::AttemptTerminal::Lent(its) => Place::Lent(wire::LentAgent {
            terminal: Some(lent(its.0)),
            // The Host daemon calls a Lent terminal without one gone.
            conversation_id: terminal
                .conversation
                .map_or_else(String::new, CliSessionId::into_inner),
        }),
    };
    wire::AttemptTerminal {
        assignee: Some(match terminal.assignee {
            sigo_bots::TerminalAssignee::Person => LocalTaskAssignee {
                target: Some(Target::Person(ComputerOwner::default())),
            },
            sigo_bots::TerminalAssignee::Bot { id, name } => {
                LocalTaskAssignee::bot(id.into_inner(), name)
            }
        }),
        place: Some(place),
    }
}

/// The daemon counts the options of a question from 1.
fn question_answer(answer: RequestAnswer) -> chat::ChatQuestionAnswer {
    chat::ChatQuestionAnswer {
        question_id: answer.question.into_inner(),
        option_ids: answer
            .options
            .into_iter()
            .map(|place| place.saturating_add(1).to_string())
            .collect(),
        text: answer.text,
    }
}

fn agent_status(mut status: chat::ChatStatus) -> AgentStatus {
    let limits = status.limits.take().map(agent_limits);
    let everything_else = status.encode_to_vec();
    AgentStatus {
        limits,
        conversation: None,
        everything_else,
        answered: status.answered.and_then(|answered| {
            Some(AnsweredRequest {
                request: answered.request_id.parse().ok()?,
                device: answered.device,
            })
        }),
        // Without its ID nothing on the screen can be answered.
        phase: status
            .phase
            .and_then(|phase| agent_phase(phase).ok())
            .unwrap_or_default(),
    }
}

fn agent_conversation(open: chat::PastConversation) -> Option<AgentConversation> {
    Some(AgentConversation {
        id: open.id.parse().ok()?,
        agent: open.agent,
    })
}

fn agent_phase(phase: Phase) -> Result<AgentPhase, IdError> {
    Ok(match phase {
        Phase::NotStarted(_) => AgentPhase::NotStarted,
        Phase::Idle(idle) => AgentPhase::Idle {
            unsent_text: idle.unsent_text,
        },
        Phase::Working(working) => AgentPhase::Working { line: working.line },
        Phase::Asking(asking) => match asking.request {
            Some(request) => AgentPhase::Asking(shown_request(request)?),
            None => AgentPhase::Unknown,
        },
        Phase::Panel(panel) => AgentPhase::Panel(agent_panel(panel)?),
        Phase::Unavailable(why) => AgentPhase::Unavailable {
            no_agent: why.reason() == chat::ChatUnavailableReason::NoAgent,
            text: why.text,
        },
    })
}

fn agent_limits(limits: chat::ChatLimits) -> AgentLimits {
    AgentLimits {
        groups: limits
            .groups
            .into_iter()
            .map(|group| {
                group
                    .windows
                    .into_iter()
                    .map(|window| LimitWindow {
                        used_percent: window.used_percent,
                        resets_at: window.resets_at,
                    })
                    .collect()
            })
            .collect(),
        line: limits.line,
        used_up: limits.used_up,
        own: limits.own,
    }
}

fn shown_request(request: chat::ChatRequest) -> Result<ShownRequest, IdError> {
    Ok(ShownRequest {
        kind: match request.kind() {
            chat::ChatRequestKind::Question => ShownRequestKind::Question,
            chat::ChatRequestKind::Permission => ShownRequestKind::Permission,
            chat::ChatRequestKind::List | chat::ChatRequestKind::Unspecified => {
                ShownRequestKind::List
            }
        },
        request: request.id.parse()?,
        about: request.about,
        command: request.command,
        files: request.files.into_iter().map(request_file).collect(),
        questions: request
            .questions
            .into_iter()
            .map(|question| {
                Ok(RequestQuestion {
                    question: question.id.parse()?,
                    text: question.text,
                    several: question.several,
                    options: question
                        .options
                        .into_iter()
                        .map(|option| RequestOption {
                            label: option.label,
                            description: option.description,
                        })
                        .collect(),
                    own_words: question.own_words,
                })
            })
            .collect::<Result<_, IdError>>()?,
    })
}

fn request_file(change: chat::ChatFileChange) -> RequestFile {
    RequestFile {
        path: change.path,
        added: change.added,
        removed: change.removed,
        lines: change
            .lines
            .into_iter()
            .map(|line| {
                let mark = match line.kind() {
                    chat::ChatLineKind::Added => '+',
                    chat::ChatLineKind::Removed => '-',
                    _ => ' ',
                };
                format!("{mark}{}", line.text)
            })
            .collect(),
    }
}

fn agent_panel(panel: chat::ChatPanel) -> Result<AgentPanel, IdError> {
    let lines = match panel.screen {
        Some(screen) if !panel.secret => screen
            .lines
            .into_iter()
            .map(|line| line.spans.into_iter().map(|span| span.text).collect())
            .collect(),
        _ => Vec::new(),
    };
    Ok(AgentPanel {
        panel: panel.id.parse()?,
        lines,
    })
}

fn refusal_code(code: chat::ChatRefusalCode) -> RefusalCode {
    match code {
        chat::ChatRefusalCode::Stale => RefusalCode::Stale,
        chat::ChatRefusalCode::Draft => RefusalCode::Draft,
        chat::ChatRefusalCode::Forbidden => RefusalCode::Forbidden,
        chat::ChatRefusalCode::Busy => RefusalCode::Busy,
        chat::ChatRefusalCode::NotSent => RefusalCode::NotSent,
        chat::ChatRefusalCode::NotConfirmed => RefusalCode::NotConfirmed,
        chat::ChatRefusalCode::FieldNotReadable => RefusalCode::FieldNotReadable,
        chat::ChatRefusalCode::Unspecified => RefusalCode::Unspecified,
    }
}

fn agent_record(record: wire::AttemptRecord) -> AgentRecord {
    AgentRecord {
        commands: record.commands.into_iter().map(ran_command).collect(),
        commands_left_out: record.commands_left_out,
        messages: record.messages,
        last_words: record.last_words,
        cut_off: record.cut_off,
    }
}

fn ran_command(command: wire::AttemptCommand) -> RanCommand {
    RanCommand {
        outcome: match command.outcome() {
            wire::AttemptCommandOutcome::Done => CommandOutcome::Done,
            wire::AttemptCommandOutcome::Failed => CommandOutcome::Failed,
            wire::AttemptCommandOutcome::Interrupted => CommandOutcome::Interrupted,
            wire::AttemptCommandOutcome::Unfinished | wire::AttemptCommandOutcome::Unspecified => {
                CommandOutcome::Unfinished
            }
        },
        command: command.command,
        exit_code: command.exit_code,
        output: command.output,
        output_cut: command.output_cut,
    }
}

fn agent_terminal(listed: wire::AgentTerminal) -> Option<AgentTerminal> {
    let terminal = listed.terminal?;
    Some(AgentTerminal {
        terminal: TerminalRef {
            core_id: terminal.core_id.parse().ok()?,
            terminal_id: terminal.terminal_id.parse().ok()?,
        },
        facts: facts(listed.facts?),
    })
}

fn facts(found: wire::ExamineTerminalResponse) -> TerminalFacts {
    let conversation: Option<CliSessionId> = found.conversation_id.parse().ok();
    // Without its conversation nothing could tell the lent agent from the next one there.
    let unnamed = conversation
        .is_none()
        .then_some(LendObstacle::ConversationUnknown);
    TerminalFacts {
        obstacle: found.reason.map(|_| obstacle(found.reason())).or(unnamed),
        conversation,
        permission_mode: match found.permission_mode() {
            AgentPermissionMode::Asks => PermissionMode::Asks,
            AgentPermissionMode::MayActWithoutAsking => PermissionMode::MayActWithoutAsking,
            AgentPermissionMode::DoesNotAsk => PermissionMode::DoesNotAsk,
            AgentPermissionMode::Unknown | AgentPermissionMode::Unspecified => {
                PermissionMode::Unknown
            }
        },
        title: found.title,
        agent_name: found.agent_name,
        directory: found.directory,
        machine_name: found.machine_name,
    }
}

fn obstacle(reason: CannotLendReason) -> LendObstacle {
    match reason {
        CannotLendReason::NoConversation => LendObstacle::NoConversation,
        CannotLendReason::AgentTooNew => LendObstacle::AgentTooNew,
        CannotLendReason::RemoteMachine => LendObstacle::RemoteMachine,
        CannotLendReason::NoBotHere => LendObstacle::NoBotHere,
        CannotLendReason::AlreadyLent => LendObstacle::AlreadyLent,
        CannotLendReason::StartedByBot => LendObstacle::StartedByBot,
        CannotLendReason::NoAgent => LendObstacle::NoAgent,
        // A reason that this build does not know is no permission: nothing is sure about the agent.
        CannotLendReason::ConversationUnknown | CannotLendReason::Unspecified => {
            LendObstacle::ConversationUnknown
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_status_keeps_its_meaning_and_an_answer_names_the_options_of_the_daemon() {
        let request = chat::ChatRequest {
            id: "q1".to_owned(),
            questions: vec![chat::ChatQuestion {
                id: "color".to_owned(),
                ..chat::ChatQuestion::default()
            }],
            ..chat::ChatRequest::default()
        };
        let asking = |request| chat::ChatStatus {
            phase: Some(Phase::Asking(chat::ChatAsking {
                request: Some(request),
            })),
            ..chat::ChatStatus::default()
        };
        let plain = agent_status(asking(request.clone()));
        let AgentPhase::Asking(shown) = &plain.phase else {
            panic!("{plain:?}");
        };
        assert_eq!(shown.kind, ShownRequestKind::List);
        let limited = agent_status(chat::ChatStatus {
            limits: Some(chat::ChatLimits::default()),
            ..asking(request.clone())
        });
        assert_eq!(limited.everything_else, plain.everything_else);
        let nameless = agent_status(asking(chat::ChatRequest {
            id: String::new(),
            ..request
        }));
        assert_eq!(nameless.phase, AgentPhase::Unknown);
        // Nothing is typed for an agent of which nothing is known.
        let silent = agent_status(chat::ChatStatus::default());
        assert_eq!(silent.phase, AgentPhase::Unknown);

        let answer = question_answer(RequestAnswer {
            question: "color".parse().unwrap(),
            options: vec![0, 2],
            text: String::new(),
        });
        assert_eq!(answer.option_ids, ["1", "3"]);
    }

    #[test]
    fn an_agent_without_a_known_conversation_cannot_be_lent() {
        let facts = |conversation: &str| {
            facts(wire::ExamineTerminalResponse {
                conversation_id: conversation.to_owned(),
                ..wire::ExamineTerminalResponse::default()
            })
        };
        assert_eq!(facts("").obstacle, Some(LendObstacle::ConversationUnknown));
        let unknown = wire::ExamineTerminalResponse {
            conversation_id: "c1".to_owned(),
            reason: Some(99),
            ..wire::ExamineTerminalResponse::default()
        };
        assert_eq!(
            super::facts(unknown).obstacle,
            Some(LendObstacle::ConversationUnknown)
        );
        let known = facts("c1");
        assert_eq!(known.obstacle, None);
        assert_eq!(known.conversation, Some("c1".parse().unwrap()));
    }

    #[test]
    fn a_secret_on_a_panel_is_not_read() {
        let panel = |secret| chat::ChatPanel {
            id: "p1".to_owned(),
            screen: Some(chat::ChatScreen {
                lines: vec![chat::ChatScreenLine {
                    spans: vec![chat::ChatSpan {
                        text: "hunter2".to_owned(),
                        ..chat::ChatSpan::default()
                    }],
                }],
                ..chat::ChatScreen::default()
            }),
            secret,
            ..chat::ChatPanel::default()
        };
        assert_eq!(agent_panel(panel(false)).unwrap().lines, ["hunter2"]);
        assert_eq!(
            agent_panel(panel(true)).unwrap().lines,
            Vec::<String>::new()
        );
    }
}
