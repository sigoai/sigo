//! Bots client subset for Desktop native sidebar, Inbox, and Command palette (`StreamBots`, `GetBotInbox`; ADR-0087, SIGO-1106).
//!
//! The only write is `DeleteBot`. Every other Bot write and all conversations stay in the Web surface.
//! `sigo_protocol` types are strictly private to this module and never appear in the public API.

use prost::Message as _;
use serde::{Deserialize, Serialize};
use sigo_protocol::bots::v1::{
    DeleteBotRequest, GetBotInboxRequest, GetBotInboxResponse, LocalTaskInbox, LocalTaskWait,
    StreamBotsRequest, StreamBotsResponse,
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
    pub bot_id: BotId,
    pub title: String,
    pub waits_for: LocalTaskWaitKind,
    pub since: i64,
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
    #[derive(Deserialize)]
    struct WithBots {
        bots: Vec<BotSummaryInfo>,
    }
    let bots = if matches!(frame.kind.as_str(), "snapshot" | "bots_updated") {
        let event = serde_json::from_str::<WithBots>(&frame.event_json).map_err(|err| {
            CallError::invalid_response(format!("invalid StreamBots event JSON: {err}"))
        })?;
        Some(event.bots)
    } else {
        None
    };
    Ok(BotsStreamEvent {
        kind: frame.kind,
        bots,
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
                bot_id: entry.bot_id.parse()?,
                title: entry.title,
                waits_for,
                since: entry.since,
            })
        })
        .collect()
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
                bot_id: BotId::from_static("bot-1"),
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
}
