//! Bots client subset for Desktop native sidebar, Inbox, and Command palette (`StreamBots`, `GetBotInbox`; ADR-0087, SIGO-1106).
//!
//! The writes are `mark_read` on a Bot task (SIGO-1203) and `DeleteBot`. Every other Bot write and
//! all conversations stay in the Web surface.
//! `sigo_protocol` types are strictly private to this module and never appear in the public API.

use prost::Message as _;
use serde::{Deserialize, Serialize};
use sigo_protocol::bots::v1::{
    BotInboxChange, DeleteBotRequest, GetBotInboxRequest, GetBotInboxResponse, LocalTaskInbox,
    LocalTaskWait, StreamBotsRequest, StreamBotsResponse, UpdateBotTaskRequest,
};
use sigo_types::error::codes;

use crate::EnvironmentClient;
use crate::error::{CallError, EnvironmentClientError};
use crate::transport::{BoxFuture, RpcResponseStreamPort};

pub(crate) const BOTS_STREAM_PATH: &str = "/sigo.bots.v1.BotsService/StreamBots";
pub(crate) const BOTS_GET_INBOX_PATH: &str = "/sigo.bots.v1.BotsService/GetBotInbox";
pub(crate) const BOTS_UPDATE_TASK_PATH: &str = "/sigo.bots.v1.BotsService/UpdateBotTask";
pub(crate) const BOTS_DELETE_PATH: &str = "/sigo.bots.v1.BotsService/DeleteBot";

/// Visual avatar seed and accent tone (`1..=5`) for a Bot dot-matrix avatar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotAvatarInfo {
    pub seed: u32,
    pub tone: u32,
}

/// Read-only summary of a Bot projected for the native Desktop sidebar and palette.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BotSummaryInfo {
    pub id: String,
    pub environment_id: String,
    pub name: String,
    pub preset: String,
    pub avatar: BotAvatarInfo,
    pub responsibility: String,
    pub runtime: String,
    pub agent_driver: String,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_activity_at: i64,
    pub last_message_preview: String,
    pub last_message_seq: u32,
    pub read_seq: u32,
    pub unread: bool,
    pub needs_you_count: u32,
    pub in_progress_count: u32,
    pub paused_at: Option<i64>,
}

/// Read-only Bot task Inbox entry parsed from `BotsService/GetBotInbox`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotInboxEntryInfo {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub environment_id: String,
    pub bot_id: String,
    pub bot_name: String,
    #[serde(default)]
    pub bot_avatar: BotAvatarInfo,
    pub task_id: String,
    #[serde(default)]
    pub task_number: u32,
    pub title: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub waiting_reason: Option<String>,
    #[serde(default)]
    pub inbox_group: String,
    #[serde(default)]
    pub unread: bool,
    #[serde(default)]
    pub since: i64,
    #[serde(default)]
    pub updated_at: i64,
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
    pub task_id: String,
    pub bot_id: String,
    pub title: String,
    pub waits_for: LocalTaskWaitKind,
    pub since: i64,
}

/// Response from `BotsService/GetBotInbox`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotInboxInfo {
    pub environment_id: String,
    pub revision: i64,
    pub entries: Vec<BotInboxEntryInfo>,
    #[serde(default)]
    pub local_tasks: Vec<LocalTaskInboxEntryInfo>,
}

/// What changed in the Bot Inbox since the previous event of one stream.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BotInboxChangeInfo {
    /// `entries` replace everything known before.
    pub reset: bool,
    pub entries: Vec<BotInboxEntryInfo>,
    pub removed_task_ids: Vec<String>,
    /// Every Local Task that waits, when that list changed.
    pub local_tasks: Option<Vec<LocalTaskInboxEntryInfo>>,
}

/// One event yielded by `BotsService/StreamBots`. The events of conversations carry no data here:
/// conversations stay in the Web surface.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BotsStreamEvent {
    pub kind: String,
    /// All Bots, on `snapshot` and `bots_updated`.
    pub bots: Option<Vec<BotSummaryInfo>>,
    /// Set on every `snapshot`, unless the Host daemon is too old to stream the Bot Inbox.
    pub inbox: Option<BotInboxChangeInfo>,
}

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
        inbox: frame.inbox.map(decode_bot_inbox_change).transpose()?,
    })
}

fn decode_bot_inbox_change(
    change: BotInboxChange,
) -> Result<BotInboxChangeInfo, EnvironmentClientError> {
    Ok(BotInboxChangeInfo {
        reset: change.reset,
        entries: decode_bot_inbox_entries(&change.entries_json)?,
        removed_task_ids: change.removed_task_ids,
        local_tasks: change.local_tasks.map(decode_local_tasks),
    })
}

/// Leaves out what a newer Host daemon asks and this client cannot name.
fn decode_local_tasks(inbox: LocalTaskInbox) -> Vec<LocalTaskInboxEntryInfo> {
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
            Some(LocalTaskInboxEntryInfo {
                task_id: entry.task_id,
                bot_id: entry.bot_id,
                title: entry.title,
                waits_for,
                since: entry.since,
            })
        })
        .collect()
}

fn decode_bot_inbox_entries(
    entries_json: &[String],
) -> Result<Vec<BotInboxEntryInfo>, EnvironmentClientError> {
    entries_json
        .iter()
        .map(|raw| {
            serde_json::from_str(raw).map_err(|err| {
                CallError::invalid_response(format!("invalid BotInboxEntryInfo JSON: {err}")).into()
            })
        })
        .collect()
}

pub(crate) fn encode_get_bot_inbox_request() -> Vec<u8> {
    GetBotInboxRequest {}.encode_to_vec()
}

pub(crate) fn encode_mark_bot_task_read_request(bot_id: &str, task_id: &str) -> Vec<u8> {
    UpdateBotTaskRequest {
        bot_id: bot_id.to_owned(),
        task_id: task_id.to_owned(),
        action: String::from("mark_read"),
        ..Default::default()
    }
    .encode_to_vec()
}

pub(crate) fn encode_delete_bot_request(bot_id: &str) -> Vec<u8> {
    DeleteBotRequest {
        bot_id: bot_id.to_owned(),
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
        environment_id: resp.environment_id,
        revision: resp.revision,
        entries: decode_bot_inbox_entries(&resp.entries_json)?,
        local_tasks: resp.local_tasks.map(decode_local_tasks).unwrap_or_default(),
    })
}

impl EnvironmentClient {
    /// Opens a read-only `BotsService/StreamBots` stream of all Bots and of the Bot Inbox.
    pub async fn stream_all_bots(&self) -> Result<Box<dyn BotsStreamPort>, EnvironmentClientError> {
        let req = encode_stream_all_bots_request();
        let stream = self.open_server_stream_bytes(BOTS_STREAM_PATH, req).await?;
        Ok(Box::new(RpcBotsStream::new(stream)))
    }

    /// Executes `BotsService/GetBotInbox` (read-only; retries once after silent reconnect on drop).
    pub async fn get_bot_inbox(&self) -> Result<BotInboxInfo, EnvironmentClientError> {
        let req = encode_get_bot_inbox_request();
        let bytes = self.unary_rpc_bytes(BOTS_GET_INBOX_PATH, req, true).await?;
        decode_get_bot_inbox_response(&bytes)
    }

    /// Marks a Bot task read through `BotsService/UpdateBotTask`. Marking twice changes nothing,
    /// so the call retries once after a silent reconnect.
    pub async fn mark_bot_task_read(
        &self,
        bot_id: &str,
        task_id: &str,
    ) -> Result<(), EnvironmentClientError> {
        let req = encode_mark_bot_task_read_request(bot_id, task_id);
        self.unary_rpc_bytes(BOTS_UPDATE_TASK_PATH, req, true)
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_protocol::bots::v1::LocalTaskInboxEntry;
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
        let entry = serde_json::json!({
            "botId": "bot-1", "botName": "Iris", "taskId": "task-43", "title": "Approve",
        });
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
                entries_json: vec![entry.to_string()],
                removed_task_ids: Vec::new(),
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
        let inbox = event.inbox.unwrap();
        assert!(inbox.reset);
        assert_eq!(inbox.entries[0].task_id, "task-43");
        // What a newer Host daemon asks is left out: this client cannot name it.
        assert_eq!(
            inbox.local_tasks,
            Some(vec![LocalTaskInboxEntryInfo {
                task_id: "local-1".into(),
                bot_id: "bot-1".into(),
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
    fn decodes_get_bot_inbox_response_entries() {
        let entry_json = serde_json::json!({
            "kind": "bot_task",
            "environmentId": "env-1",
            "botId": "bot-1",
            "botName": "Iris",
            "botAvatar": { "seed": 1, "tone": 1 },
            "taskId": "task-43",
            "taskNumber": 43,
            "title": "Guardrail awaiting approval",
            "status": "waiting_for_you",
            "waitingReason": "approval",
            "inboxGroup": "needs_you",
            "unread": true,
            "since": 1_700_000_000_000_i64,
            "updatedAt": 1_700_000_005_000_i64
        })
        .to_string();

        let raw = GetBotInboxResponse {
            environment_id: "env-1".into(),
            revision: 9,
            entries_json: vec![entry_json],
            local_tasks: None,
        }
        .encode_to_vec();

        let decoded = decode_get_bot_inbox_response(&raw).unwrap();
        assert_eq!(decoded.environment_id, "env-1");
        assert_eq!(decoded.revision, 9);
        assert_eq!(decoded.entries.len(), 1);
        assert_eq!(decoded.entries[0].bot_id, "bot-1");
        assert_eq!(decoded.entries[0].task_id, "task-43");
        assert_eq!(decoded.entries[0].inbox_group, "needs_you");
        assert!(decoded.entries[0].unread);
    }

    #[test]
    fn mark_read_changes_nothing_else_on_the_task() {
        let raw = encode_mark_bot_task_read_request("bot-1", "task-43");
        let request = UpdateBotTaskRequest::decode(raw.as_slice()).unwrap();
        assert_eq!(
            request,
            UpdateBotTaskRequest {
                bot_id: "bot-1".into(),
                task_id: "task-43".into(),
                action: "mark_read".into(),
                status: String::new(),
                has_criteria: false,
                criteria_json: Vec::new(),
            }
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
    fn rejects_invalid_bot_inbox_json() {
        let raw = GetBotInboxResponse {
            environment_id: "env-1".into(),
            revision: 1,
            entries_json: vec!["{not-json".into()],
            local_tasks: None,
        }
        .encode_to_vec();
        assert!(decode_get_bot_inbox_response(&raw).is_err());
    }
}
