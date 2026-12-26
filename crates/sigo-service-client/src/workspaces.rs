//! Workspace REST catalog, HTTP oRPC sync (`/v1/workspaces/:id/sync/rpc/*`),
//! and hibernating WebSocket sync ([`WORKSPACE_SYNC_PROTOCOL`]).

use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use futures_util::{SinkExt, StreamExt};
use http::{HeaderValue, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

use crate::ServiceClient;
use crate::connect_websocket;
use crate::error::{ServiceError, ServiceResult};
pub use crate::sync_contract::{
    WORKSPACE_SYNC_CONTRACT_HEADER, WORKSPACE_SYNC_CONTRACT_VERSION,
    WORKSPACE_SYNC_MISMATCH_CLOSE_CODE, WORKSPACE_SYNC_PROTOCOL, WORKSPACE_SYNC_REQUIRED_FIELDS,
};

pub const WORKSPACES_PATH: &str = "/v1/workspaces";
pub const TASKS_RESOLVE_PATH: &str = "/v1/workspaces/tasks/resolve";

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedTask {
    pub status: String,
    pub workspace_id: String,
    pub task_id: String,
    #[serde(default)]
    pub identifier: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceRole {
    Owner,
    Member,
    Guest,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub key: String,
    pub color: String,
    pub version: i64,
    pub role: WorkspaceRole,
    pub member_count: i64,
    pub members_can_invite: bool,
    pub can_invite: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CreateWorkspaceInput {
    pub name: String,
    pub key: String,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateWorkspaceInput {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub members_can_invite: Option<bool>,
    pub version: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceChangeOp {
    Upsert,
    Delete,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceChangeRecord {
    pub seq: i64,
    pub collection: String,
    pub op: WorkspaceChangeOp,
    pub entity_id: String,
    pub payload: Value,
    pub actor_account_id: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceSnapshotPhase {
    Open,
    Closed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorkspaceSnapshotCollection {
    pub collection: String,
    #[serde(default)]
    pub phase: Option<WorkspaceSnapshotPhase>,
    pub items: Vec<Value>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "mode", rename_all = "lowercase")]
pub enum WorkspacePullOutput {
    #[serde(rename_all = "camelCase")]
    Delta {
        seq: i64,
        workspace_key: String,
        role: WorkspaceRole,
        changes: Vec<WorkspaceChangeRecord>,
    },
    #[serde(rename_all = "camelCase")]
    Snapshot {
        seq: i64,
        workspace_key: String,
        role: WorkspaceRole,
        collections: Vec<WorkspaceSnapshotCollection>,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub enum StreamedPullHeader {
    Delta {
        seq: i64,
        workspace_key: String,
        role: WorkspaceRole,
        changes: Vec<WorkspaceChangeRecord>,
    },
    Snapshot {
        seq: i64,
        workspace_key: String,
        role: WorkspaceRole,
    },
}

/// Owns the response bytes until the replica writer can deserialize each row
/// directly into staging. No SQLite work runs inside the HTTP future.
pub struct StreamedPull(bytes::Bytes);

impl StreamedPull {
    pub fn parse(
        self,
        on_snapshot_item: impl FnMut(&str, Value) -> Result<(), SnapshotItemError>,
    ) -> ServiceResult<StreamedPullHeader> {
        parse_streamed_pull_envelope(&self.0, on_snapshot_item)
    }
}

/// Why a snapshot consumer stopped the stream.
#[derive(Debug, Error)]
#[error("{0}")]
pub struct SnapshotItemError(String);

impl From<String> for SnapshotItemError {
    fn from(reason: String) -> Self {
        Self(reason)
    }
}

impl From<&str> for SnapshotItemError {
    fn from(reason: &str) -> Self {
        Self(reason.to_owned())
    }
}

fn parse_streamed_pull_envelope<F>(
    bytes: &[u8],
    mut on_snapshot_item: F,
) -> ServiceResult<StreamedPullHeader>
where
    F: FnMut(&str, Value) -> Result<(), SnapshotItemError>,
{
    use serde::de::{self, DeserializeSeed, MapAccess, SeqAccess, Visitor};

    struct EnvelopeSeed<'a, F>(&'a mut F);
    impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> DeserializeSeed<'de>
        for EnvelopeSeed<'_, F>
    {
        type Value = StreamedPullHeader;
        fn deserialize<D: de::Deserializer<'de>>(
            self,
            deserializer: D,
        ) -> Result<Self::Value, D::Error> {
            struct EnvVisitor<'a, F>(&'a mut F);
            impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> Visitor<'de>
                for EnvVisitor<'_, F>
            {
                type Value = StreamedPullHeader;
                fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    f.write_str("oRPC pull response envelope")
                }
                fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                    let mut result = None;
                    while let Some(key) = map.next_key::<String>()? {
                        if key == "json" {
                            result = Some(map.next_value_seed(PullSeed(self.0))?);
                        } else {
                            let _: de::IgnoredAny = map.next_value()?;
                        }
                    }
                    result.ok_or_else(|| de::Error::missing_field("json"))
                }
            }
            deserializer.deserialize_map(EnvVisitor(self.0))
        }
    }

    struct PullSeed<'a, F>(&'a mut F);
    impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> DeserializeSeed<'de>
        for PullSeed<'_, F>
    {
        type Value = StreamedPullHeader;
        fn deserialize<D: de::Deserializer<'de>>(
            self,
            deserializer: D,
        ) -> Result<Self::Value, D::Error> {
            struct PullVisitor<'a, F>(&'a mut F);
            impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> Visitor<'de>
                for PullVisitor<'_, F>
            {
                type Value = StreamedPullHeader;
                fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    f.write_str("WorkspacePullOutput")
                }
                fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                    let mut mode: Option<String> = None;
                    let mut seq: Option<i64> = None;
                    let mut workspace_key: Option<String> = None;
                    let mut role: Option<WorkspaceRole> = None;
                    let mut changes: Option<Vec<WorkspaceChangeRecord>> = None;
                    while let Some(key) = map.next_key::<String>()? {
                        match key.as_str() {
                            "mode" => mode = Some(map.next_value()?),
                            "seq" => seq = Some(map.next_value()?),
                            "workspaceKey" => workspace_key = Some(map.next_value()?),
                            "role" => role = Some(map.next_value()?),
                            "changes" => changes = Some(map.next_value()?),
                            "collections" => {
                                map.next_value_seed(CollectionsSeqSeed(self.0))?;
                            }
                            _ => {
                                let _: de::IgnoredAny = map.next_value()?;
                            }
                        }
                    }
                    let mode = mode.ok_or_else(|| de::Error::missing_field("mode"))?;
                    let seq = seq.ok_or_else(|| de::Error::missing_field("seq"))?;
                    let workspace_key =
                        workspace_key.ok_or_else(|| de::Error::missing_field("workspaceKey"))?;
                    let role = role.ok_or_else(|| de::Error::missing_field("role"))?;
                    match mode.as_str() {
                        "snapshot" => Ok(StreamedPullHeader::Snapshot {
                            seq,
                            workspace_key,
                            role,
                        }),
                        "delta" => Ok(StreamedPullHeader::Delta {
                            seq,
                            workspace_key,
                            role,
                            changes: changes.unwrap_or_default(),
                        }),
                        other => Err(de::Error::custom(format!("unexpected pull mode {other}"))),
                    }
                }
            }
            deserializer.deserialize_map(PullVisitor(self.0))
        }
    }

    struct CollectionsSeqSeed<'a, F>(&'a mut F);
    impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> DeserializeSeed<'de>
        for CollectionsSeqSeed<'_, F>
    {
        type Value = ();
        fn deserialize<D: de::Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
            struct SeqVisitor<'a, F>(&'a mut F);
            impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> Visitor<'de>
                for SeqVisitor<'_, F>
            {
                type Value = ();
                fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    f.write_str("snapshot collections array")
                }
                fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
                    while seq.next_element_seed(OneCollectionSeed(self.0))?.is_some() {}
                    Ok(())
                }
            }
            deserializer.deserialize_seq(SeqVisitor(self.0))
        }
    }

    struct OneCollectionSeed<'a, F>(&'a mut F);
    impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> DeserializeSeed<'de>
        for OneCollectionSeed<'_, F>
    {
        type Value = ();
        fn deserialize<D: de::Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
            struct ColVisitor<'a, F>(&'a mut F);
            impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> Visitor<'de>
                for ColVisitor<'_, F>
            {
                type Value = ();
                fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    f.write_str("WorkspaceSnapshotCollection")
                }
                fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
                    let mut collection: Option<String> = None;
                    let mut deferred_items: Option<Vec<Value>> = None;
                    while let Some(key) = map.next_key::<String>()? {
                        match key.as_str() {
                            "collection" => {
                                let name: String = map.next_value()?;
                                if let Some(items) = deferred_items.take() {
                                    for item in items {
                                        (self.0)(&name, item).map_err(de::Error::custom)?;
                                    }
                                }
                                collection = Some(name);
                            }
                            "items" => {
                                if let Some(ref name) = collection {
                                    map.next_value_seed(ItemsSeqSeed {
                                        collection: name,
                                        callback: self.0,
                                    })?;
                                } else {
                                    deferred_items = Some(map.next_value()?);
                                }
                            }
                            _ => {
                                let _: de::IgnoredAny = map.next_value()?;
                            }
                        }
                    }
                    Ok(())
                }
            }
            deserializer.deserialize_map(ColVisitor(self.0))
        }
    }

    struct ItemsSeqSeed<'a, F> {
        collection: &'a str,
        callback: &'a mut F,
    }
    impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> DeserializeSeed<'de>
        for ItemsSeqSeed<'_, F>
    {
        type Value = ();
        fn deserialize<D: de::Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
            struct ItemsVisitor<'a, F> {
                collection: &'a str,
                callback: &'a mut F,
            }
            impl<'de, F: FnMut(&str, Value) -> Result<(), SnapshotItemError>> Visitor<'de>
                for ItemsVisitor<'_, F>
            {
                type Value = ();
                fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    f.write_str("snapshot items array")
                }
                fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
                    while let Some(item) = seq.next_element::<Value>()? {
                        (self.callback)(self.collection, item).map_err(de::Error::custom)?;
                    }
                    Ok(())
                }
            }
            deserializer.deserialize_seq(ItemsVisitor {
                collection: self.collection,
                callback: self.callback,
            })
        }
    }

    let mut de = serde_json::Deserializer::from_slice(bytes);
    EnvelopeSeed(&mut on_snapshot_item)
        .deserialize(&mut de)
        .map_err(|err| ServiceError::InvalidResponse(err.to_string()))
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceMutateInput {
    pub mutation_id: String,
    #[serde(rename = "type")]
    pub mutation_type: String,
    pub payload: Value,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceMutateOutput {
    pub mutation_id: String,
    pub seq: i64,
    pub result: Value,
    pub changes: Vec<WorkspaceChangeRecord>,
    pub deduplicated: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WorkspaceQueryInput {
    #[serde(rename = "type")]
    pub query_type: String,
    pub payload: Value,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct WorkspaceQueryOutput {
    pub result: Value,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WorkspaceSyncEvent {
    #[serde(rename_all = "camelCase")]
    SnapshotStart {
        seq: i64,
        workspace_key: String,
        total_count: i64,
    },
    SnapshotChunk {
        collection: String,
        #[serde(default)]
        phase: Option<WorkspaceSnapshotPhase>,
        items: Vec<Value>,
    },
    SnapshotEnd {
        seq: i64,
    },
    Delta {
        change: WorkspaceChangeRecord,
    },
    #[serde(rename_all = "camelCase")]
    CaughtUp {
        seq: i64,
        workspace_key: String,
        role: WorkspaceRole,
    },
    #[serde(rename_all = "camelCase")]
    RosterUpdated {
        workspace_key: String,
        role: WorkspaceRole,
    },
    /// An event type added after this build, which keeps the contract version (ADR-0090).
    #[serde(other)]
    Unknown,
}

#[derive(Serialize)]
struct OrpcEnvelope<T: Serialize> {
    json: T,
}

#[derive(Deserialize)]
struct OrpcResponseEnvelope<T> {
    json: T,
}

#[derive(Deserialize)]
struct OrpcErrorEnvelope {
    json: Option<OrpcErrorBody>,
}

#[derive(Deserialize)]
struct OrpcErrorBody {
    code: Option<String>,
    message: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PullInput {
    since_seq: i64,
}

#[derive(Serialize)]
struct DeleteWorkspaceBody {
    version: i64,
}

/// The refusal is tiny, so large snapshot frames are never parsed twice.
const MAX_UPGRADE_REQUIRED_BYTES: usize = 256;

/// Reads the required version from the Service's `upgrade_required` message.
fn parse_upgrade_required(text: &str) -> Option<u32> {
    #[derive(Deserialize)]
    #[serde(tag = "type", rename_all = "snake_case")]
    enum Refusal {
        #[serde(rename_all = "camelCase")]
        UpgradeRequired { required_version: u32 },
    }
    if text.len() > MAX_UPGRADE_REQUIRED_BYTES {
        return None;
    }
    let Refusal::UpgradeRequired { required_version } = serde_json::from_str(text).ok()?;
    Some(required_version)
}

/// Encodes an Account token for `Sec-WebSocket-Protocol` matching `encodeWebSocketSubprotocolToken`.
pub fn encode_ws_subprotocol_token(token: &str) -> String {
    let is_safe = !token.is_empty()
        && !token.starts_with("b64u.")
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    if is_safe {
        token.to_owned()
    } else {
        format!("b64u.{}", URL_SAFE_NO_PAD.encode(token.as_bytes()))
    }
}

async fn parse_orpc_mutate_response<T: for<'de> Deserialize<'de>>(
    response: reqwest::Response,
) -> ServiceResult<T> {
    let status = response.status().as_u16();
    if status == 401 {
        return Err(ServiceError::Unauthorized);
    }
    if status == 429 {
        return Err(ServiceError::RateLimited);
    }
    if !(200..300).contains(&status) {
        let parsed = response.json::<OrpcErrorEnvelope>().await.ok();
        let (code, message) = match parsed.and_then(|e| e.json) {
            Some(err) => (err.code, err.message),
            None => (None, None),
        };
        return Err(ServiceError::Status {
            status,
            code,
            message,
        });
    }
    let envelope: OrpcResponseEnvelope<T> = response
        .json()
        .await
        .map_err(|err| ServiceError::InvalidResponse(err.to_string()))?;
    Ok(envelope.json)
}

async fn parse_orpc_response<T: for<'de> Deserialize<'de>>(
    response: reqwest::Response,
) -> ServiceResult<T> {
    let status = response.status().as_u16();
    if status == 401 {
        return Err(ServiceError::Unauthorized);
    }
    if status == 429 {
        return Err(ServiceError::RateLimited);
    }
    if !(200..300).contains(&status) {
        let parsed = response.json::<OrpcErrorEnvelope>().await.ok();
        let (code, message) = match parsed.and_then(|e| e.json) {
            Some(err) => (err.code, err.message),
            None => (None, None),
        };
        if status == 404 {
            return Err(ServiceError::NotFound);
        }
        if status == 403 {
            return Err(ServiceError::Forbidden { code });
        }
        return Err(ServiceError::Status {
            status,
            code,
            message,
        });
    }
    let envelope: OrpcResponseEnvelope<T> = response
        .json()
        .await
        .map_err(|err| ServiceError::InvalidResponse(err.to_string()))?;
    Ok(envelope.json)
}

impl ServiceClient {
    pub async fn list_workspaces(&self, bearer: &str) -> ServiceResult<Vec<Workspace>> {
        let url = self.endpoint(WORKSPACES_PATH)?;
        let response = self.http().get(url).bearer_auth(bearer).send().await?;
        let status = response.status().as_u16();
        if status == 401 {
            return Err(ServiceError::Unauthorized);
        }
        if status == 429 {
            return Err(ServiceError::RateLimited);
        }
        if !(200..300).contains(&status) {
            return Err(ServiceError::Status {
                status,
                code: None,
                message: None,
            });
        }
        response
            .json::<Vec<Workspace>>()
            .await
            .map_err(|err| ServiceError::InvalidResponse(err.to_string()))
    }

    pub async fn get_workspace(
        &self,
        bearer: &str,
        workspace_id: &str,
    ) -> ServiceResult<Workspace> {
        let url = self.endpoint(&format!("{WORKSPACES_PATH}/{workspace_id}"))?;
        let response = self.http().get(url).bearer_auth(bearer).send().await?;
        let status = response.status().as_u16();
        if status == 401 {
            return Err(ServiceError::Unauthorized);
        }
        if status == 404 {
            return Err(ServiceError::NotFound);
        }
        if status == 429 {
            return Err(ServiceError::RateLimited);
        }
        if !(200..300).contains(&status) {
            return Err(ServiceError::Status {
                status,
                code: None,
                message: None,
            });
        }
        response
            .json::<Workspace>()
            .await
            .map_err(|err| ServiceError::InvalidResponse(err.to_string()))
    }

    pub async fn create_workspace(
        &self,
        bearer: &str,
        input: &CreateWorkspaceInput,
    ) -> ServiceResult<Workspace> {
        let url = self.endpoint(WORKSPACES_PATH)?;
        let response = self
            .http()
            .post(url)
            .bearer_auth(bearer)
            .json(input)
            .send()
            .await?;
        let status = response.status().as_u16();
        if status == 401 {
            return Err(ServiceError::Unauthorized);
        }
        if status == 429 {
            return Err(ServiceError::RateLimited);
        }
        if !(200..300).contains(&status) {
            return Err(ServiceError::Status {
                status,
                code: None,
                message: None,
            });
        }
        response
            .json::<Workspace>()
            .await
            .map_err(|err| ServiceError::InvalidResponse(err.to_string()))
    }

    pub async fn update_workspace(
        &self,
        bearer: &str,
        workspace_id: &str,
        input: &UpdateWorkspaceInput,
    ) -> ServiceResult<Workspace> {
        let url = self.endpoint(&format!("{WORKSPACES_PATH}/{workspace_id}"))?;
        let response = self
            .http()
            .put(url)
            .bearer_auth(bearer)
            .json(input)
            .send()
            .await?;
        let status = response.status().as_u16();
        if status == 401 {
            return Err(ServiceError::Unauthorized);
        }
        if status == 404 {
            return Err(ServiceError::NotFound);
        }
        if status == 429 {
            return Err(ServiceError::RateLimited);
        }
        if !(200..300).contains(&status) {
            return Err(ServiceError::Status {
                status,
                code: None,
                message: None,
            });
        }
        response
            .json::<Workspace>()
            .await
            .map_err(|err| ServiceError::InvalidResponse(err.to_string()))
    }

    pub async fn delete_workspace(
        &self,
        bearer: &str,
        workspace_id: &str,
        version: i64,
    ) -> ServiceResult<()> {
        let url = self.endpoint(&format!("{WORKSPACES_PATH}/{workspace_id}"))?;
        let response = self
            .http()
            .delete(url)
            .bearer_auth(bearer)
            .json(&DeleteWorkspaceBody { version })
            .send()
            .await?;
        let status = response.status().as_u16();
        if status == 401 {
            return Err(ServiceError::Unauthorized);
        }
        if status == 404 {
            return Err(ServiceError::NotFound);
        }
        if status == 429 {
            return Err(ServiceError::RateLimited);
        }
        if !(200..300).contains(&status) {
            return Err(ServiceError::Status {
                status,
                code: None,
                message: None,
            });
        }
        Ok(())
    }

    /// Posts one sync RPC call with this build's contract version, and recognizes its refusal.
    async fn send_sync_rpc<T: Serialize + Sync>(
        &self,
        bearer: &str,
        workspace_id: &str,
        operation: &str,
        input: &T,
    ) -> ServiceResult<reqwest::Response> {
        let url = self.endpoint(&format!(
            "{WORKSPACES_PATH}/{workspace_id}/sync/rpc/{operation}"
        ))?;
        let response = self
            .http()
            .post(url)
            .bearer_auth(bearer)
            .header(
                WORKSPACE_SYNC_CONTRACT_HEADER,
                WORKSPACE_SYNC_CONTRACT_VERSION,
            )
            .json(&OrpcEnvelope { json: input })
            .send()
            .await?;
        if response.status() != StatusCode::UPGRADE_REQUIRED {
            return Ok(response);
        }
        let required_version = response
            .text()
            .await
            .ok()
            .and_then(|body| parse_upgrade_required(&body));
        Err(ServiceError::SyncContractMismatch { required_version })
    }

    /// Calls `POST /v1/workspaces/:id/sync/rpc/pull` using the oRPC JSON envelope.
    pub async fn pull_workspace(
        &self,
        bearer: &str,
        workspace_id: &str,
        since_seq: i64,
    ) -> ServiceResult<WorkspacePullOutput> {
        let response = self
            .send_sync_rpc(bearer, workspace_id, "pull", &PullInput { since_seq })
            .await?;
        parse_orpc_response(response).await
    }

    /// Calls `POST /v1/workspaces/:id/sync/rpc/pull` and streams snapshot collection items directly
    /// into `on_snapshot_item` while deserializing, avoiding buffering thousands of `serde_json::Value`
    /// DOM objects simultaneously in memory.
    pub async fn pull_workspace_streaming(
        &self,
        bearer: &str,
        workspace_id: &str,
        since_seq: i64,
    ) -> ServiceResult<StreamedPull> {
        let response = self
            .send_sync_rpc(bearer, workspace_id, "pull", &PullInput { since_seq })
            .await?;
        let status = response.status().as_u16();
        if status == 401 {
            return Err(ServiceError::Unauthorized);
        }
        if status == 429 {
            return Err(ServiceError::RateLimited);
        }
        if !(200..300).contains(&status) {
            let parsed = response.json::<OrpcErrorEnvelope>().await.ok();
            let (code, message) = match parsed.and_then(|e| e.json) {
                Some(err) => (err.code, err.message),
                None => (None, None),
            };
            if status == 404 {
                return Err(ServiceError::NotFound);
            }
            if status == 403 {
                return Err(ServiceError::Forbidden { code });
            }
            return Err(ServiceError::Status {
                status,
                code,
                message,
            });
        }
        let body = response.bytes().await?;
        Ok(StreamedPull(body))
    }

    /// Calls `POST /v1/workspaces/:id/sync/rpc/mutate` using the oRPC JSON envelope.
    pub async fn mutate_workspace(
        &self,
        bearer: &str,
        workspace_id: &str,
        input: &WorkspaceMutateInput,
    ) -> ServiceResult<WorkspaceMutateOutput> {
        let response = self
            .send_sync_rpc(bearer, workspace_id, "mutate", input)
            .await?;
        parse_orpc_mutate_response(response).await
    }

    /// Resolves a Task identifier (`PAY-41` or former Workspace key) via `GET /v1/workspaces/tasks/resolve`.
    pub async fn resolve_task_by_identifier(
        &self,
        bearer: &str,
        identifier: &str,
        workspace_id: Option<&str>,
    ) -> ServiceResult<Option<ResolvedTask>> {
        let mut url = self.endpoint(TASKS_RESOLVE_PATH)?;
        {
            let mut pairs = url.query_pairs_mut();
            pairs.append_pair("identifier", identifier);
            if let Some(ws_id) = workspace_id {
                pairs.append_pair("workspaceId", ws_id);
            }
        }
        let response = self.http().get(url).bearer_auth(bearer).send().await?;
        let status = response.status().as_u16();
        if status == 404 {
            return Ok(None);
        }
        if status == 401 {
            return Err(ServiceError::Unauthorized);
        }
        if status == 429 {
            return Err(ServiceError::RateLimited);
        }
        if !(200..300).contains(&status) {
            return Err(ServiceError::Status {
                status,
                code: None,
                message: None,
            });
        }
        let resolved: ResolvedTask = response
            .json()
            .await
            .map_err(|err| ServiceError::InvalidResponse(err.to_string()))?;
        Ok(Some(resolved))
    }

    /// Calls `POST /v1/workspaces/:id/sync/rpc/query` using the oRPC JSON envelope.
    pub async fn query_workspace(
        &self,
        bearer: &str,
        workspace_id: &str,
        input: &WorkspaceQueryInput,
    ) -> ServiceResult<WorkspaceQueryOutput> {
        let response = self
            .send_sync_rpc(bearer, workspace_id, "query", input)
            .await?;
        parse_orpc_response(response).await
    }

    /// Opens a hibernating WebSocket sync stream (`GET /v1/workspaces/:id/sync`, [`WORKSPACE_SYNC_PROTOCOL`])
    /// and subscribes to the oRPC `sync` event iterator starting at `since_seq`.
    pub async fn connect_workspace_sync(
        &self,
        bearer: &str,
        workspace_id: &str,
        since_seq: i64,
    ) -> ServiceResult<WorkspaceSyncStream> {
        let path = format!("{WORKSPACES_PATH}/{workspace_id}/sync");
        let url = self.origin().ws_url(&path)?;
        let mut request = url
            .as_str()
            .into_client_request()
            .map_err(|err| ServiceError::WebSocket(err.to_string()))?;
        let subprotocol = format!(
            "{WORKSPACE_SYNC_PROTOCOL}, {}",
            encode_ws_subprotocol_token(bearer)
        );
        request.headers_mut().insert(
            "Sec-WebSocket-Protocol",
            HeaderValue::from_str(&subprotocol)
                .map_err(|err| ServiceError::WebSocket(err.to_string()))?,
        );
        request.headers_mut().insert(
            "Authorization",
            HeaderValue::from_str(&format!("Bearer {bearer}"))
                .map_err(|err| ServiceError::WebSocket(err.to_string()))?,
        );

        let (mut stream, response) =
            connect_websocket(request, false)?
                .await
                .map_err(|err| match err {
                    tokio_tungstenite::tungstenite::Error::Http(resp) => {
                        match resp.status().as_u16() {
                            401 => ServiceError::Unauthorized,
                            403 => ServiceError::Forbidden { code: None },
                            404 => ServiceError::NotFound,
                            status => ServiceError::Status {
                                status,
                                code: None,
                                message: Some("workspace sync upgrade rejected".to_owned()),
                            },
                        }
                    }
                    other => ServiceError::WebSocket(other.to_string()),
                })?;

        let negotiated = response
            .headers()
            .get("sec-websocket-protocol")
            .and_then(|v| v.to_str().ok());
        if negotiated != Some(WORKSPACE_SYNC_PROTOCOL) {
            return Err(ServiceError::Protocol(format!(
                "workspace sync did not negotiate {WORKSPACE_SYNC_PROTOCOL}"
            )));
        }

        // Send oRPC WebSocket REQUEST message (type 1 omitted) for `/sync`.
        let sync_request = serde_json::json!({
            "i": "1",
            "p": {
                "u": "/sync",
                "b": { "json": { "sinceSeq": since_seq } }
            }
        });
        stream
            .send(Message::Text(sync_request.to_string().into()))
            .await
            .map_err(|err| ServiceError::WebSocket(err.to_string()))?;

        Ok(WorkspaceSyncStream {
            stream,
            stream_id: "1".to_owned(),
            opened: false,
        })
    }
}

/// Streaming client for oRPC hibernating Workspace sync events over WebSocket.
pub struct WorkspaceSyncStream {
    stream: WebSocketStream<MaybeTlsStream<TcpStream>>,
    stream_id: String,
    opened: bool,
}

#[derive(Deserialize)]
struct OrpcPeerFrame {
    i: String,
    #[serde(default)]
    t: Option<u8>,
    #[serde(default)]
    p: Value,
}

#[derive(Deserialize)]
struct OrpcEventPayload {
    e: String,
    #[serde(default)]
    d: Option<OrpcEventData>,
}

#[derive(Deserialize)]
struct OrpcEventData {
    json: Value,
}

impl WorkspaceSyncStream {
    /// Reads the next `WorkspaceSyncEvent` emitted by the WorkspaceStore Durable Object.
    pub async fn next_event(&mut self) -> ServiceResult<Option<WorkspaceSyncEvent>> {
        while let Some(frame) = self.stream.next().await {
            match frame.map_err(|err| ServiceError::WebSocket(err.to_string()))? {
                Message::Text(text) => {
                    // Sent outside the RPC stream, before the socket closes.
                    if let Some(version) = parse_upgrade_required(&text) {
                        return Err(ServiceError::SyncContractMismatch {
                            required_version: Some(version),
                        });
                    }
                    let parsed: OrpcPeerFrame = serde_json::from_str(&text)
                        .map_err(|err| ServiceError::InvalidResponse(err.to_string()))?;
                    if parsed.i != self.stream_id {
                        continue;
                    }
                    match parsed.t {
                        // Type omitted or 2 -> RESPONSE header frame.
                        None | Some(2) => {
                            let status = parsed.p.get("s").and_then(Value::as_u64).unwrap_or(200);
                            if !(200..300).contains(&status) {
                                let err_code = parsed
                                    .p
                                    .pointer("/b/json/code")
                                    .and_then(Value::as_str)
                                    .map(ToOwned::to_owned);
                                if status == 401 || err_code.as_deref() == Some("UNAUTHORIZED") {
                                    return Err(ServiceError::Unauthorized);
                                }
                                if status == 403 || err_code.as_deref() == Some("FORBIDDEN") {
                                    return Err(ServiceError::Forbidden { code: err_code });
                                }
                                if status == 404 || err_code.as_deref() == Some("NOT_FOUND") {
                                    return Err(ServiceError::NotFound);
                                }
                                return Err(ServiceError::Status {
                                    status: u16::try_from(status).unwrap_or(0),
                                    code: err_code,
                                    message: Some("workspace sync stream rejected".to_owned()),
                                });
                            }
                            self.opened = true;
                        }
                        // Type 3 -> EVENT_ITERATOR frame.
                        Some(3) => {
                            let payload: OrpcEventPayload = serde_json::from_value(parsed.p)
                                .map_err(|err| ServiceError::InvalidResponse(err.to_string()))?;
                            match payload.e.as_str() {
                                "message" => {
                                    let data = payload.d.ok_or_else(|| {
                                        ServiceError::InvalidResponse(
                                            "missing event payload data".to_owned(),
                                        )
                                    })?;
                                    let event: WorkspaceSyncEvent =
                                        serde_json::from_value(data.json).map_err(|err| {
                                            ServiceError::InvalidResponse(err.to_string())
                                        })?;
                                    return Ok(Some(event));
                                }
                                "done" => return Ok(None),
                                "error" => {
                                    let err_code = payload
                                        .d
                                        .as_ref()
                                        .and_then(|d| d.json.get("code"))
                                        .and_then(Value::as_str)
                                        .map(ToOwned::to_owned);
                                    if err_code.as_deref() == Some("UNAUTHORIZED") {
                                        return Err(ServiceError::Unauthorized);
                                    }
                                    if err_code.as_deref() == Some("FORBIDDEN") {
                                        return Err(ServiceError::Forbidden { code: err_code });
                                    }
                                    if err_code.as_deref() == Some("NOT_FOUND") {
                                        return Err(ServiceError::NotFound);
                                    }
                                    return Err(ServiceError::Protocol(
                                        "workspace sync stream returned error event".to_owned(),
                                    ));
                                }
                                _ => {}
                            }
                        }
                        // Type 4 -> ABORT_SIGNAL.
                        Some(4) => return Ok(None),
                        Some(other) => {
                            return Err(ServiceError::Protocol(format!(
                                "unexpected oRPC peer message type {other}"
                            )));
                        }
                    }
                }
                Message::Ping(payload) => {
                    self.stream
                        .send(Message::Pong(payload))
                        .await
                        .map_err(|err| ServiceError::WebSocket(err.to_string()))?;
                }
                Message::Pong(_) | Message::Binary(_) | Message::Frame(_) => {}
                Message::Close(frame) => {
                    if let Some(frame) = frame {
                        let raw_code: u16 = frame.code.into();
                        if raw_code == 4403 {
                            return Err(ServiceError::Forbidden {
                                code: Some("REVOKED".to_owned()),
                            });
                        }
                        if raw_code == WORKSPACE_SYNC_MISMATCH_CLOSE_CODE {
                            return Err(ServiceError::SyncContractMismatch {
                                required_version: None,
                            });
                        }
                        if raw_code == 4404 {
                            return Err(ServiceError::NotFound);
                        }
                        let _ = CloseCode::from(raw_code);
                    }
                    return Ok(None);
                }
            }
        }
        Ok(None)
    }

    pub async fn close(mut self) -> ServiceResult<()> {
        // Cloudflare Hibernation WebSockets may not echo a Close frame; bound teardown to 100 ms.
        let _ = tokio::time::timeout(Duration::from_millis(100), async {
            let abort = serde_json::json!({ "i": self.stream_id, "t": 4 });
            let _ = self
                .stream
                .send(Message::Text(abort.to_string().into()))
                .await;
            let _ = self.stream.close(None).await;
        })
        .await;
        Ok(())
    }
}
