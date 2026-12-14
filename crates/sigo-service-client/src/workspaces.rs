//! Workspace REST catalog, HTTP oRPC sync (`/v1/workspaces/:id/sync/rpc/*`),
//! and hibernating WebSocket sync (`sigo-workspace-sync.v1`).

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use futures_util::{SinkExt, StreamExt};
use http::HeaderValue;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async_tls_with_config};

use crate::ServiceClient;
use crate::error::{ServiceError, ServiceResult};
use crate::ws_tls_connector;

pub const WORKSPACES_PATH: &str = "/v1/workspaces";
pub const WORKSPACE_SYNC_PROTOCOL: &str = "sigo-workspace-sync.v1";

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

    /// Calls `POST /v1/workspaces/:id/sync/rpc/pull` using the oRPC JSON envelope.
    pub async fn pull_workspace(
        &self,
        bearer: &str,
        workspace_id: &str,
        since_seq: i64,
    ) -> ServiceResult<WorkspacePullOutput> {
        let url = self.endpoint(&format!("{WORKSPACES_PATH}/{workspace_id}/sync/rpc/pull"))?;
        let response = self
            .http()
            .post(url)
            .bearer_auth(bearer)
            .json(&OrpcEnvelope {
                json: PullInput { since_seq },
            })
            .send()
            .await?;
        parse_orpc_response(response).await
    }

    /// Calls `POST /v1/workspaces/:id/sync/rpc/mutate` using the oRPC JSON envelope.
    pub async fn mutate_workspace(
        &self,
        bearer: &str,
        workspace_id: &str,
        input: &WorkspaceMutateInput,
    ) -> ServiceResult<WorkspaceMutateOutput> {
        let url = self.endpoint(&format!("{WORKSPACES_PATH}/{workspace_id}/sync/rpc/mutate"))?;
        let response = self
            .http()
            .post(url)
            .bearer_auth(bearer)
            .json(&OrpcEnvelope { json: input })
            .send()
            .await?;
        parse_orpc_response(response).await
    }

    /// Calls `POST /v1/workspaces/:id/sync/rpc/query` using the oRPC JSON envelope.
    pub async fn query_workspace(
        &self,
        bearer: &str,
        workspace_id: &str,
        input: &WorkspaceQueryInput,
    ) -> ServiceResult<WorkspaceQueryOutput> {
        let url = self.endpoint(&format!("{WORKSPACES_PATH}/{workspace_id}/sync/rpc/query"))?;
        let response = self
            .http()
            .post(url)
            .bearer_auth(bearer)
            .json(&OrpcEnvelope { json: input })
            .send()
            .await?;
        parse_orpc_response(response).await
    }

    /// Opens a hibernating WebSocket sync stream (`GET /v1/workspaces/:id/sync`, `sigo-workspace-sync.v1`)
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
            connect_async_tls_with_config(request, None, false, Some(ws_tls_connector()))
                .await
                .map_err(|err| ServiceError::WebSocket(err.to_string()))?;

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
                                return Err(ServiceError::Status {
                                    status: status as u16,
                                    code: None,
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
                Message::Pong(_) => {}
                Message::Close(_) => return Ok(None),
                Message::Binary(_) | Message::Frame(_) => {}
            }
        }
        Ok(None)
    }

    pub async fn close(mut self) -> ServiceResult<()> {
        let abort = serde_json::json!({ "i": self.stream_id, "t": 4 });
        let _ = self
            .stream
            .send(Message::Text(abort.to_string().into()))
            .await;
        self.stream
            .close(None)
            .await
            .map_err(|err| ServiceError::WebSocket(err.to_string()))
    }
}
