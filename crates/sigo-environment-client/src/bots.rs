//! Bots client subset for Desktop native sidebar, Inbox, and Command palette (`StreamBots`, `GetBotInbox`; ADR-0087, SIGO-1106).
//!
//! The only write is `DeleteBot`. Every other Bot write and all conversations stay in the Web surface.
//! `sigo_protocol` types are strictly private to this module and never appear in the public API.

use prost::Message as _;
use serde::{Deserialize, Serialize};
use sigo_protocol::bots::v1::{
    DeleteBotRequest, GetBotInboxRequest, GetBotInboxResponse, GetBotRequest, GetBotResponse,
    ListLocalTasksRequest, ListLocalTasksResponse, LocalTask, LocalTaskInbox, LocalTaskWait,
    StreamBotsRequest, StreamBotsResponse, open_task_decision::Decision,
};
use sigo_types::BoxFuture;
use sigo_types::error::codes;
use sigo_types::id::{BotId, EnvironmentId, TaskId};

use crate::EnvironmentClient;
use crate::error::{CallError, EnvironmentClientError};
use crate::transport::RpcResponseStreamPort;

pub(crate) const BOTS_STREAM_PATH: &str = "/sigo.bots.v1.BotsService/StreamBots";
pub(crate) const TASKS_GET_INBOX_PATH: &str =
    sigo_protocol::tasks::v1::tasks_service::methods::GET_BOT_INBOX;
const TASKS_LIST_PATH: &str = sigo_protocol::tasks::v1::tasks_service::methods::LIST_LOCAL_TASKS;
const BOTS_GET_PATH: &str = "/sigo.bots.v1.BotsService/GetBot";
pub(crate) const BOTS_DELETE_PATH: &str = "/sigo.bots.v1.BotsService/DeleteBot";

/// Visual avatar seed and accent tone (`1..=5`) for a Bot dot-matrix avatar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotAvatarInfo {
    pub seed: u32,
    pub tone: u32,
}

/// Read-only summary of a Bot projected for the native Desktop sidebar and palette.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotSummaryInfo {
    pub id: BotId,
    #[serde(default)]
    pub environment_id: Option<EnvironmentId>,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub preset: String,
    #[serde(default)]
    pub avatar: BotAvatarInfo,
    #[serde(default)]
    pub responsibility: String,
    #[serde(default)]
    pub runtime: String,
    #[serde(default)]
    pub agent_driver: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub last_activity_at: i64,
    #[serde(default)]
    pub last_message_preview: String,
    #[serde(default)]
    pub last_message_seq: u32,
    #[serde(default)]
    pub read_seq: u32,
    #[serde(default)]
    pub unread: bool,
    #[serde(default)]
    pub needs_you_count: u32,
    #[serde(default)]
    pub in_progress_count: u32,
    #[serde(default)]
    pub paused_at: Option<i64>,
}

/// What a Local Task asks its owner.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LocalTaskWaitKind {
    Review,
    Failure,
    KeptWorktree,
    /// An agent asks something that its Bot did not answer.
    Question,
    /// A guardrail stopped an agent.
    Guardrail,
}

/// A Local Task that waits for its owner.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalTaskInboxEntryInfo {
    pub task_id: TaskId,
    /// `None` when the computer owner supervises the Task.
    pub bot_id: Option<BotId>,
    pub title: String,
    pub waits_for: LocalTaskWaitKind,
    pub since: i64,
}

/// One thing that a Local Task asks, as its Task tells it apart from the others.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskDecisionInfo {
    pub kind: LocalTaskWaitKind,
    /// Names it within the Task: `r<revision>`, `request:<id>` or `failure:<attempt>`.
    pub id: String,
    pub since: i64,
    /// Asked in a Lent terminal, so the row of that terminal has it.
    pub lent: bool,
    /// The words of the agent that asks, only ever shown as text. Empty when none does.
    pub text: String,
}

/// The open decisions of one Local Task (`TasksService/ListLocalTasks`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalTaskDecisionsInfo {
    pub task_id: TaskId,
    /// How many are open, also those that this client cannot describe.
    pub open: usize,
    pub decisions: Vec<TaskDecisionInfo>,
}

/// What a Bot works on now: the Task whose work began last.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotWorkInfo {
    pub title: String,
    pub since: i64,
}

/// The Local Tasks of one Bot, as far as its row needs them.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BotTasksInfo {
    /// Those with an open decision.
    pub asking: Vec<LocalTaskDecisionsInfo>,
    pub work: Option<BotWorkInfo>,
}

/// A question of a Bot itself in its conversation (`BotsService/GetBot`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotCardAskInfo {
    pub id: String,
    pub since: i64,
    /// What it asks, in one line.
    pub text: String,
}

/// The Bot that a Computer without one offers. It exists once somebody writes to it (ADR-0118).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FirstBotInfo {
    pub name: String,
    pub avatar: BotAvatarInfo,
}

/// Response from `TasksService/GetBotInbox`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotInboxInfo {
    pub environment_id: EnvironmentId,
    pub revision: i64,
    pub local_tasks: Vec<LocalTaskInboxEntryInfo>,
}

/// One event yielded by `BotsService/StreamBots`. The events of conversations carry no data here:
/// conversations stay in the Web surface.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BotsStreamEvent {
    pub kind: String,
    /// All Bots, on `snapshot` and `bots_updated`.
    pub bots: Option<Vec<BotSummaryInfo>>,
    /// Said together with `bots`, while there is none.
    pub first_bot: Option<FirstBotInfo>,
    /// Every Local Task that waits, when that list changed. Set on every `snapshot`, unless the
    /// Host daemon is too old to stream it.
    pub inbox: Option<Vec<LocalTaskInboxEntryInfo>>,
}

/// Shell projections receive either these RPC events or scripted events from a test feed.
/// Server-streaming port for `BotsService/StreamBots`.
pub trait BotsStreamPort: Send {
    /// Receives the next Bots stream event, or `None` on clean EOF.
    fn recv(&mut self) -> BoxFuture<'_, Result<Option<BotsStreamEvent>, EnvironmentClientError>>;

    /// Cancels the stream cleanly.
    fn cancel(&self);
}

pub(crate) struct RpcBotsStream {
    inner: Box<dyn RpcResponseStreamPort>,
}

impl RpcBotsStream {
    pub(crate) fn new(inner: Box<dyn RpcResponseStreamPort>) -> Self {
        Self { inner }
    }
}

impl BotsStreamPort for RpcBotsStream {
    fn recv(&mut self) -> BoxFuture<'_, Result<Option<BotsStreamEvent>, EnvironmentClientError>> {
        Box::pin(async move {
            match self.inner.recv().await? {
                Some(bytes) => {
                    let frame = StreamBotsResponse::decode(bytes.as_slice()).map_err(|err| {
                        EnvironmentClientError::Call(CallError::invalid_response(format!(
                            "invalid StreamBotsResponse frame: {err}"
                        )))
                    })?;
                    decode_bots_stream_event(frame).map(Some)
                }
                None => Ok(None),
            }
        })
    }

    fn cancel(&self) {
        self.inner.cancel();
    }
}

pub(crate) fn encode_stream_all_bots_request() -> Vec<u8> {
    StreamBotsRequest {
        include_inbox: true,
        protocol_version: sigo_protocol::BOT_CONVERSATION_PROTOCOL_VERSION,
        ..Default::default()
    }
    .encode_to_vec()
}

fn decode_bots_stream_event(
    frame: StreamBotsResponse,
) -> Result<BotsStreamEvent, EnvironmentClientError> {
    #[derive(Default, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct WithBots {
        bots: Option<Vec<BotSummaryInfo>>,
        first_bot: Option<FirstBotInfo>,
    }
    let WithBots { bots, first_bot } = if matches!(frame.kind.as_str(), "snapshot" | "bots_updated")
    {
        let event = serde_json::from_str::<WithBots>(&frame.event_json).map_err(|err| {
            CallError::invalid_response(format!("invalid StreamBots event JSON: {err}"))
        })?;
        if event.bots.is_none() {
            return Err(CallError::invalid_response("a StreamBots event without its Bots").into());
        }
        event
    } else {
        WithBots::default()
    };
    Ok(BotsStreamEvent {
        kind: frame.kind,
        bots,
        first_bot,
        inbox: frame
            .inbox
            .and_then(|change| change.local_tasks)
            .map(decode_local_tasks)
            .transpose()?,
    })
}

/// Leaves out what a newer Host daemon asks and this client cannot name.
fn decode_local_tasks(
    inbox: LocalTaskInbox,
) -> Result<Vec<LocalTaskInboxEntryInfo>, EnvironmentClientError> {
    inbox
        .entries
        .into_iter()
        .filter_map(|entry| {
            let waits_for = match entry.waits_for() {
                LocalTaskWait::Unspecified => return None,
                LocalTaskWait::Review => LocalTaskWaitKind::Review,
                LocalTaskWait::Failure => LocalTaskWaitKind::Failure,
                LocalTaskWait::KeptWorktree => LocalTaskWaitKind::KeptWorktree,
                LocalTaskWait::Question => LocalTaskWaitKind::Question,
                LocalTaskWait::Guardrail => LocalTaskWaitKind::Guardrail,
            };
            Some((entry, waits_for))
        })
        .map(|(entry, waits_for)| {
            Ok(LocalTaskInboxEntryInfo {
                task_id: entry.task_id.parse()?,
                bot_id: (!entry.bot_id.is_empty())
                    .then(|| entry.bot_id.parse())
                    .transpose()?,
                title: entry.title,
                waits_for,
                since: entry.since,
            })
        })
        .collect()
}

fn decode_task_decisions(task: &LocalTask) -> Result<LocalTaskDecisionsInfo, CallError> {
    let decisions = task
        .open_decisions
        .iter()
        .filter_map(|open| open.decision.as_ref())
        .filter_map(|decision| describe_decision(task, decision))
        .collect();
    Ok(LocalTaskDecisionsInfo {
        task_id: task
            .id
            .parse()
            .map_err(|err| CallError::invalid_response(format!("invalid Task ID: {err}")))?,
        open: task.open_decisions.len(),
        decisions,
    })
}

fn decode_bot_tasks(tasks: &[LocalTask]) -> Result<BotTasksInfo, CallError> {
    let asking = tasks
        .iter()
        .filter(|task| !task.open_decisions.is_empty())
        .map(decode_task_decisions)
        .collect::<Result<_, _>>()?;
    let under_way = tasks.iter().flat_map(|task| {
        let running = task
            .attempts
            .iter()
            .filter(|attempt| attempt.ended_at.is_none());
        running.map(move |attempt| BotWorkInfo {
            title: task.title.clone(),
            since: attempt.started_at.unwrap_or(attempt.created_at),
        })
    });
    Ok(BotTasksInfo {
        asking,
        work: under_way.max_by_key(|work| work.since),
    })
}

/// `None` for a decision about something that the Task does not have (any more).
fn describe_decision(task: &LocalTask, decision: &Decision) -> Option<TaskDecisionInfo> {
    let attempt = |id: &str| task.attempts.iter().find(|attempt| attempt.id == id);
    let request = |id: &str, kind| {
        let request = task
            .agent_requests
            .iter()
            .find(|request| request.id == id)?;
        Some(TaskDecisionInfo {
            kind,
            id: format!("request:{id}"),
            since: request.asked_at,
            text: request
                .questions
                .first()
                .map(|question| &question.text)
                .filter(|text| !text.is_empty())
                .unwrap_or(&request.about)
                .clone(),
            lent: attempt(&request.attempt_id).is_some_and(|by| by.lent_terminal.is_some()),
        })
    };
    match decision {
        Decision::QuestionRequestId(id) => request(id, LocalTaskWaitKind::Question),
        Decision::GuardrailRequestId(id) => request(id, LocalTaskWaitKind::Guardrail),
        Decision::FailedAttemptId(id) => {
            let failed = attempt(id)?;
            Some(TaskDecisionInfo {
                kind: LocalTaskWaitKind::Failure,
                id: format!("failure:{id}"),
                since: failed.ended_at.unwrap_or(failed.created_at),
                lent: false,
                text: String::new(),
            })
        }
        Decision::ReviewRevision(number) => {
            let revision = task.revisions.iter().find(|it| it.number == *number)?;
            Some(TaskDecisionInfo {
                kind: LocalTaskWaitKind::Review,
                id: format!("r{number}"),
                since: revision.presented_at,
                lent: false,
                text: String::new(),
            })
        }
    }
}

/// The cards that work waits for. The same rules as `cardAsks` in `@sigo/bots/headless`.
fn decode_card_asks(response: &GetBotResponse) -> Result<Vec<BotCardAskInfo>, CallError> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Card {
        id: String,
        kind: String,
        status: String,
        created_at: i64,
        #[serde(default)]
        payload: Payload,
    }
    #[derive(Default, Deserialize)]
    struct Payload {
        #[serde(default)]
        title: String,
        #[serde(default)]
        cause: Option<String>,
    }
    let answering = !matches!(response.active_turn_json.trim(), "" | "null");
    let mut asks = Vec::new();
    for json in &response.decision_cards_json {
        let card: Card = serde_json::from_str(json).map_err(|err| {
            CallError::invalid_response(format!("invalid decision card JSON: {err}"))
        })?;
        let asks_now = match card.kind.as_str() {
            // A setting is an offer, and a result is looked at in its Review.
            "setting" | "delivery" => false,
            // The Bot answers again, so an older turn without an answer is no longer the next step.
            "error" => {
                !answering && matches!(card.payload.cause.as_deref(), Some("model" | "interrupted"))
            }
            _ => true,
        };
        if asks_now && card.status == "pending" {
            asks.push(BotCardAskInfo {
                id: card.id,
                since: card.created_at,
                text: card.payload.title,
            });
        }
    }
    Ok(asks)
}

pub(crate) fn encode_get_bot_inbox_request() -> Vec<u8> {
    GetBotInboxRequest {}.encode_to_vec()
}

pub(crate) fn encode_delete_bot_request(bot_id: &BotId) -> Vec<u8> {
    DeleteBotRequest {
        bot_id: bot_id.to_string(),
    }
    .encode_to_vec()
}

/// A Bot that is gone already counts as deleted.
pub(crate) fn deleted_bot(
    result: Result<Vec<u8>, EnvironmentClientError>,
) -> Result<(), EnvironmentClientError> {
    match result {
        Err(error) if error.domain_code() == Some(codes::BOT_NOT_FOUND) => Ok(()),
        other => other.map(|_| ()),
    }
}

pub(crate) fn decode_get_bot_inbox_response(
    bytes: &[u8],
) -> Result<BotInboxInfo, EnvironmentClientError> {
    let resp = GetBotInboxResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid GetBotInboxResponse: {err}"
        )))
    })?;
    Ok(BotInboxInfo {
        environment_id: resp.environment_id.parse()?,
        revision: resp.revision,
        local_tasks: resp
            .local_tasks
            .map(decode_local_tasks)
            .transpose()?
            .unwrap_or_default(),
    })
}

impl EnvironmentClient {
    /// Opens a read-only `BotsService/StreamBots` stream of all Bots and of the Bot Inbox.
    pub async fn stream_all_bots(&self) -> Result<Box<dyn BotsStreamPort>, EnvironmentClientError> {
        let req = encode_stream_all_bots_request();
        let stream = self.open_server_stream_bytes(BOTS_STREAM_PATH, req).await?;
        Ok(Box::new(RpcBotsStream::new(stream)))
    }

    /// Executes `TasksService/GetBotInbox` (read-only; retries once after silent reconnect on drop).
    pub async fn get_bot_inbox(&self) -> Result<BotInboxInfo, EnvironmentClientError> {
        let req = encode_get_bot_inbox_request();
        let bytes = self
            .unary_rpc_bytes(TASKS_GET_INBOX_PATH, req, true)
            .await?;
        decode_get_bot_inbox_response(&bytes)
    }

    /// What the Local Tasks of `bot_id` ask, and which of them is under way.
    pub async fn bot_tasks(&self, bot_id: &BotId) -> Result<BotTasksInfo, EnvironmentClientError> {
        let request = ListLocalTasksRequest {
            bot_id: bot_id.to_string(),
        };
        let bytes = self
            .unary_rpc_bytes(TASKS_LIST_PATH, request.encode_to_vec(), true)
            .await?;
        let response = ListLocalTasksResponse::decode(bytes.as_slice()).map_err(|err| {
            CallError::invalid_response(format!("invalid ListLocalTasksResponse: {err}"))
        })?;
        Ok(decode_bot_tasks(&response.tasks)?)
    }

    /// What `bot_id` itself asks in its conversation.
    pub async fn bot_card_asks(
        &self,
        bot_id: &BotId,
    ) -> Result<Vec<BotCardAskInfo>, EnvironmentClientError> {
        let request = GetBotRequest {
            bot_id: bot_id.to_string(),
            protocol_version: sigo_protocol::BOT_CONVERSATION_PROTOCOL_VERSION,
        };
        let bytes = self
            .unary_rpc_bytes(BOTS_GET_PATH, request.encode_to_vec(), true)
            .await?;
        let response = GetBotResponse::decode(bytes.as_slice())
            .map_err(|err| CallError::invalid_response(format!("invalid GetBotResponse: {err}")))?;
        Ok(decode_card_asks(&response)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_protocol::bots::v1::{BotInboxChange, LocalTaskInboxEntry};
    use sigo_types::error::ErrorKind;

    fn frame(event: &serde_json::Value, inbox: Option<BotInboxChange>) -> StreamBotsResponse {
        StreamBotsResponse {
            kind: event["kind"].as_str().unwrap().to_owned(),
            event_json: event.to_string(),
            inbox,
            ..Default::default()
        }
    }

    #[test]
    fn a_snapshot_event_carries_the_bots_and_the_inbox() {
        let event = decode_bots_stream_event(frame(
            &serde_json::json!({
                "kind": "snapshot",
                "bots": [
                    {
                        "id": "bot-1", "name": "Iris", "avatar": { "seed": 1, "tone": 2 },
                        "unread": true, "needsYouCount": 2, "pausedAt": null, "guardrails": [],
                    },
                    { "id": "bot-2", "name": "Checks", "pausedAt": 1_700_000_000_000_i64 },
                ],
            }),
            Some(BotInboxChange {
                reset: true,
                local_tasks: Some(LocalTaskInbox {
                    entries: vec![
                        LocalTaskInboxEntry {
                            task_id: "local-1".into(),
                            bot_id: "bot-1".into(),
                            title: "Fix the login page".into(),
                            waits_for: LocalTaskWait::Review.into(),
                            since: 7,
                        },
                        LocalTaskInboxEntry {
                            task_id: "local-2".into(),
                            waits_for: 99,
                            ..Default::default()
                        },
                    ],
                }),
            }),
        ))
        .unwrap();
        let bots = event.bots.unwrap();
        assert_eq!(bots[0].avatar, BotAvatarInfo { seed: 1, tone: 2 });
        assert!(bots[0].unread);
        assert_eq!(bots[0].needs_you_count, 2);
        assert_eq!(bots[0].paused_at, None);
        assert_eq!(bots[1].paused_at, Some(1_700_000_000_000));
        // What a newer Host daemon asks is left out: this client cannot name it.
        assert_eq!(
            event.inbox,
            Some(vec![LocalTaskInboxEntryInfo {
                task_id: TaskId::from_static("local-1"),
                bot_id: Some(BotId::from_static("bot-1")),
                title: "Fix the login page".into(),
                waits_for: LocalTaskWaitKind::Review,
                since: 7,
            }])
        );
    }

    #[test]
    fn an_event_of_an_older_or_newer_host_daemon_is_read_as_far_as_it_is_known() {
        let older = decode_bots_stream_event(frame(
            &serde_json::json!({ "kind": "bots_updated", "bots": [] }),
            None,
        ))
        .unwrap();
        assert_eq!(older.bots, Some(Vec::new()));
        assert_eq!(older.inbox, None);

        let newer =
            decode_bots_stream_event(frame(&serde_json::json!({ "kind": "something_new" }), None))
                .unwrap();
        assert_eq!(newer.bots, None);
    }

    #[test]
    fn decodes_the_local_tasks_of_a_bot_inbox_response() {
        let raw = GetBotInboxResponse {
            environment_id: "env-1".into(),
            revision: 9,
            local_tasks: Some(LocalTaskInbox {
                entries: vec![LocalTaskInboxEntry {
                    task_id: "local-1".into(),
                    bot_id: "bot-1".into(),
                    waits_for: LocalTaskWait::Guardrail.into(),
                    ..Default::default()
                }],
            }),
        }
        .encode_to_vec();

        let decoded = decode_get_bot_inbox_response(&raw).unwrap();
        assert_eq!(decoded.environment_id.as_str(), "env-1");
        assert_eq!(decoded.revision, 9);
        assert_eq!(decoded.local_tasks[0].task_id.as_str(), "local-1");
        assert_eq!(
            decoded.local_tasks[0].waits_for,
            LocalTaskWaitKind::Guardrail
        );
    }

    #[test]
    fn a_bot_that_is_gone_already_counts_as_deleted() {
        let refused = |code: &str| {
            deleted_bot(Err(CallError::domain(
                ErrorKind::NotFound,
                code.to_owned(),
                String::new(),
            )
            .into()))
        };
        assert!(deleted_bot(Ok(Vec::new())).is_ok());
        assert!(refused("bot_not_found").is_ok());
        assert!(refused("invalid_request").is_err());
        assert!(deleted_bot(Err(CallError::deadline().into())).is_err());
    }

    #[test]
    fn a_task_that_its_owner_supervises_has_no_bot_and_does_not_end_the_stream() {
        let entries = decode_local_tasks(LocalTaskInbox {
            entries: vec![LocalTaskInboxEntry {
                task_id: "local-1".into(),
                waits_for: LocalTaskWait::Question.into(),
                ..Default::default()
            }],
        })
        .unwrap();
        assert_eq!(entries[0].bot_id, None);
    }

    #[test]
    fn a_task_names_each_thing_it_asks_and_what_is_asked_in_a_lent_terminal() {
        use sigo_protocol::bots::v1::{
            AttemptRequest, LentTerminalRef, OpenTaskDecision, TaskAttempt, TaskDeliveryRevision,
        };
        let open = |decision| OpenTaskDecision {
            decision: Some(decision),
        };
        let request = |id: &str, attempt: &str, asked_at| AttemptRequest {
            about: format!("about {id}"),
            id: id.into(),
            attempt_id: attempt.into(),
            asked_at,
            ..Default::default()
        };
        let task = LocalTask {
            id: "k1".into(),
            attempts: vec![
                TaskAttempt {
                    id: "x1".into(),
                    created_at: 3,
                    ended_at: Some(4),
                    ..Default::default()
                },
                TaskAttempt {
                    id: "x2".into(),
                    lent_terminal: Some(LentTerminalRef::default()),
                    ..Default::default()
                },
            ],
            revisions: vec![TaskDeliveryRevision {
                number: 2,
                presented_at: 9,
                ..Default::default()
            }],
            agent_requests: vec![request("q1", "x1", 5), request("g1", "x2", 6)],
            open_decisions: vec![
                open(Decision::QuestionRequestId("q1".into())),
                open(Decision::GuardrailRequestId("g1".into())),
                open(Decision::FailedAttemptId("x1".into())),
                open(Decision::ReviewRevision(2)),
                open(Decision::ReviewRevision(7)),
            ],
            ..Default::default()
        };
        let read = decode_task_decisions(&task).unwrap();
        assert_eq!(read.open, 5);
        let named: Vec<_> = read
            .decisions
            .iter()
            .map(|it| (it.kind, it.id.as_str(), it.since, it.lent))
            .collect();
        assert_eq!(read.decisions[0].text, "about q1");
        assert_eq!(read.decisions[3].text, "");
        assert_eq!(
            named,
            [
                (LocalTaskWaitKind::Question, "request:q1", 5, false),
                (LocalTaskWaitKind::Guardrail, "request:g1", 6, true),
                (LocalTaskWaitKind::Failure, "failure:x1", 4, false),
                (LocalTaskWaitKind::Review, "r2", 9, false),
            ]
        );
    }

    #[test]
    fn a_bot_works_on_the_task_whose_work_began_last() {
        use sigo_protocol::bots::v1::TaskAttempt;
        let task = |title: &str, started_at, ended_at| LocalTask {
            id: title.into(),
            title: title.into(),
            attempts: vec![TaskAttempt {
                created_at: 1,
                started_at,
                ended_at,
                ..Default::default()
            }],
            ..Default::default()
        };
        let work = |tasks: &[LocalTask]| {
            let read = decode_bot_tasks(tasks).unwrap();
            read.work.map(|work| (work.title, work.since))
        };
        let ended = task("ended", Some(90), Some(95));
        assert_eq!(work(std::slice::from_ref(&ended)), None);
        let tasks = [
            task("first", Some(5), None),
            task("later", Some(8), None),
            ended,
        ];
        assert_eq!(work(&tasks), Some(("later".into(), 8)));
        // Its run is prepared and did not start yet.
        assert_eq!(
            work(&[task("prepared", None, None)]),
            Some(("prepared".into(), 1))
        );
    }

    #[test]
    fn a_computer_without_a_bot_offers_its_first_one() {
        let read = |event: serde_json::Value| decode_bots_stream_event(frame(&event, None));
        let first = read(serde_json::json!({
            "kind": "snapshot", "bots": [],
            "firstBot": { "name": "Nova", "avatar": { "seed": 4, "tone": 1 } },
        }))
        .unwrap()
        .first_bot
        .unwrap();
        assert_eq!((first.name.as_str(), first.avatar.seed), ("Nova", 4));
        assert!(read(serde_json::json!({ "kind": "snapshot" })).is_err());
    }

    #[test]
    fn a_bot_asks_with_its_pending_cards_and_not_with_what_it_offers() {
        let card = |id: &str, kind: &str, status: &str, cause: Option<&str>| {
            serde_json::json!({
                "id": id, "kind": kind, "status": status, "createdAt": 7,
                "payload": { "cause": cause, "title": format!("{id}?") },
            })
            .to_string()
        };
        let mut response = GetBotResponse {
            decision_cards_json: vec![
                card("ask", "question", "pending", None),
                card("old", "question", "answered", None),
                card("offer", "setting", "pending", None),
                card("result", "delivery", "pending", None),
                card("turn", "error", "pending", Some("model")),
                card("task", "error", "pending", Some("attempt")),
            ],
            ..Default::default()
        };
        let ids = |response: &GetBotResponse| -> Vec<String> {
            let asks = decode_card_asks(response).unwrap();
            asks.into_iter().map(|ask| ask.id).collect()
        };
        assert_eq!(ids(&response), ["ask", "turn"]);
        assert_eq!(decode_card_asks(&response).unwrap()[0].text, "ask?");
        response.active_turn_json = "null".into();
        assert_eq!(ids(&response), ["ask", "turn"]);
        response.active_turn_json = r#"{"id":"t"}"#.into();
        assert_eq!(ids(&response), ["ask"]);
    }
}
