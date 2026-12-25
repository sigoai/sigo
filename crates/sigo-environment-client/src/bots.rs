//! Bots client subset for Desktop native sidebar, Inbox, and Command palette (`ListBots`,
//! `StreamBots`, `GetBotInbox`; ADR-0087, SIGO-1106).
//!
//! The writes are `mark_read` on a Bot task (SIGO-1203) and `DeleteBot`. Every other Bot write and
//! all conversations stay in the Web surface.
//! `sigo_protocol` types are strictly private to this module and never appear in the public API.

use prost::Message as _;
use serde::{Deserialize, Serialize};
use sigo_protocol::bots::v1::{
    BotSummary as ProtoBotSummary, DeleteBotRequest, GetBotInboxRequest, GetBotInboxResponse,
    ListBotsRequest, ListBotsResponse, StreamBotsRequest, StreamBotsResponse, UpdateBotTaskRequest,
};
use sigo_types::error::codes;

use crate::EnvironmentClient;
use crate::error::{CallError, EnvironmentClientError};
use crate::transport::{BoxFuture, RpcResponseStreamPort};

pub(crate) const BOTS_LIST_PATH: &str = "/sigo.bots.v1.BotsService/ListBots";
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
#[serde(rename_all = "camelCase")]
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

/// Response from `BotsService/ListBots`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotsListInfo {
    pub environment_id: String,
    pub revision: i64,
    pub bots: Vec<BotSummaryInfo>,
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

/// Response from `BotsService/GetBotInbox`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotInboxInfo {
    pub environment_id: String,
    pub revision: i64,
    pub entries: Vec<BotInboxEntryInfo>,
}

/// One event yielded by `BotsService/StreamBots`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotsStreamEvent {
    pub kind: String,
    pub revision: i64,
    pub protocol_version: u32,
    pub event_json: String,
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
                    Ok(Some(BotsStreamEvent {
                        kind: frame.kind,
                        revision: frame.revision,
                        protocol_version: frame.protocol_version,
                        event_json: frame.event_json,
                    }))
                }
                None => Ok(None),
            }
        })
    }

    fn cancel(&self) {
        self.inner.cancel();
    }
}

pub(crate) fn encode_list_bots_request() -> Vec<u8> {
    ListBotsRequest {}.encode_to_vec()
}

pub(crate) fn decode_list_bots_response(
    bytes: &[u8],
) -> Result<BotsListInfo, EnvironmentClientError> {
    let resp = ListBotsResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid ListBotsResponse: {err}"
        )))
    })?;
    Ok(BotsListInfo {
        environment_id: resp.environment_id,
        revision: resp.revision,
        bots: resp.bots.into_iter().map(map_bot_summary).collect(),
    })
}

pub(crate) fn encode_stream_bots_request(bot_id: Option<&str>) -> Vec<u8> {
    StreamBotsRequest {
        bot_id: bot_id.unwrap_or_default().to_owned(),
        protocol_version: 0,
    }
    .encode_to_vec()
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
    let mut entries = Vec::with_capacity(resp.entries_json.len());
    for raw in resp.entries_json {
        let entry = serde_json::from_str::<BotInboxEntryInfo>(&raw).map_err(|err| {
            EnvironmentClientError::Call(CallError::invalid_response(format!(
                "invalid BotInboxEntryInfo JSON: {err}"
            )))
        })?;
        entries.push(entry);
    }
    Ok(BotInboxInfo {
        environment_id: resp.environment_id,
        revision: resp.revision,
        entries,
    })
}

fn map_bot_summary(bot: ProtoBotSummary) -> BotSummaryInfo {
    let avatar = bot
        .avatar
        .map_or(BotAvatarInfo { seed: 1, tone: 1 }, |a| BotAvatarInfo {
            seed: a.seed,
            tone: a.tone,
        });
    BotSummaryInfo {
        id: bot.id,
        environment_id: bot.environment_id,
        name: bot.name,
        preset: bot.preset,
        avatar,
        responsibility: bot.responsibility,
        runtime: bot.runtime,
        agent_driver: bot.agent_driver,
        status: bot.status,
        created_at: bot.created_at,
        updated_at: bot.updated_at,
        last_activity_at: bot.last_activity_at,
        last_message_preview: bot.last_message_preview,
        last_message_seq: bot.last_message_seq,
        read_seq: bot.read_seq,
        unread: bot.unread,
        needs_you_count: bot.needs_you_count,
        in_progress_count: bot.in_progress_count,
        paused_at: bot.has_paused_at.then_some(bot.paused_at),
    }
}

impl EnvironmentClient {
    /// Executes `BotsService/ListBots` (read-only; retries once after silent reconnect on drop).
    pub async fn list_bots(&self) -> Result<BotsListInfo, EnvironmentClientError> {
        let req = encode_list_bots_request();
        let bytes = self.unary_rpc_bytes(BOTS_LIST_PATH, req, true).await?;
        decode_list_bots_response(&bytes)
    }

    /// Opens a `BotsService/StreamBots` read-only server stream.
    pub async fn stream_bots(
        &self,
        bot_id: Option<&str>,
    ) -> Result<Box<dyn BotsStreamPort>, EnvironmentClientError> {
        let req = encode_stream_bots_request(bot_id);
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
    use sigo_protocol::bots::v1::BotAvatar;
    use sigo_types::error::ErrorKind;

    #[test]
    fn decodes_list_bots_response_preserving_fields_and_paused_at() {
        let raw = ListBotsResponse {
            environment_id: "env-1".into(),
            revision: 7,
            bots: vec![
                ProtoBotSummary {
                    id: "bot-1".into(),
                    environment_id: "env-1".into(),
                    name: "Iris".into(),
                    preset: "engineering".into(),
                    avatar: Some(BotAvatar { seed: 1, tone: 2 }),
                    responsibility: "Review PRs".into(),
                    runtime: "cloud".into(),
                    agent_driver: "claude".into(),
                    status: "active".into(),
                    created_at: 100,
                    updated_at: 200,
                    last_activity_at: 250,
                    last_message_preview: "#43 guardrail awaiting approval".into(),
                    last_message_seq: 12,
                    read_seq: 10,
                    unread: true,
                    needs_you_count: 2,
                    in_progress_count: 1,
                    has_paused_at: false,
                    paused_at: 0,
                    ..Default::default()
                },
                ProtoBotSummary {
                    id: "bot-2".into(),
                    environment_id: "env-1".into(),
                    name: "Dependency check".into(),
                    status: "paused".into(),
                    has_paused_at: true,
                    paused_at: 1_700_000_000_000,
                    ..Default::default()
                },
            ],
        }
        .encode_to_vec();

        let decoded = decode_list_bots_response(&raw).unwrap();
        assert_eq!(decoded.environment_id, "env-1");
        assert_eq!(decoded.revision, 7);
        assert_eq!(decoded.bots.len(), 2);
        assert_eq!(decoded.bots[0].name, "Iris");
        assert_eq!(decoded.bots[0].avatar, BotAvatarInfo { seed: 1, tone: 2 });
        assert!(decoded.bots[0].unread);
        assert_eq!(decoded.bots[0].needs_you_count, 2);
        assert_eq!(decoded.bots[0].paused_at, None);
        assert_eq!(decoded.bots[1].paused_at, Some(1_700_000_000_000));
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
        }
        .encode_to_vec();
        assert!(decode_get_bot_inbox_response(&raw).is_err());
    }
}
