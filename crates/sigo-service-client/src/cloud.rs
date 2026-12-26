//! Cloud environment control-plane HTTP APIs (`CloudEnvironmentDO`, ADR-0030, ADR-0072).
//!
//! - Host daemon lifecycle reporting uses `Sigo-Environment` ECDSA-signed requests:
//!   `POST /v1/cloud/environments/:id/heartbeat` and `POST /v1/cloud/environments/:id/hibernate`.
//! - Client status/usage checks (`GET /v1/cloud/environments/:id`, `GET /v1/cloud/usage`) are
//!   strictly zero-wake reads and never boot a hibernated or quota-exhausted container.
//! - Explicit container wake (`POST /v1/cloud/environments/:id/wake`) passes an optional
//!   `linkGeneration` fence (`412 PreconditionFailed`) and distinguishes `402 QuotaExhausted`.

use reqwest::Method;
use serde::{Deserialize, Serialize};
use sigo_types::id::{
    AccountId, ArchivePageId, BotId, CloudContainerInstanceId, CloudSettlementId, EnvironmentId,
    SnapshotKeyId,
};

use crate::ServiceClient;
use crate::error::{ServiceError, ServiceResult};
use crate::runtime_relay::{RelayOperation, RuntimeRelayClient};
use crate::signing::EnvironmentSigner;

pub(crate) const CLOUD_ENVIRONMENTS_PATH: &str = "/v1/cloud/environments";
pub(crate) const CLOUD_USAGE_PATH: &str = "/v1/cloud/usage";

pub(crate) fn cloud_environment_path(environment_id: &EnvironmentId) -> String {
    format!("{CLOUD_ENVIRONMENTS_PATH}/{environment_id}")
}

pub(crate) fn cloud_environment_wake_path(environment_id: &EnvironmentId) -> String {
    format!("{CLOUD_ENVIRONMENTS_PATH}/{environment_id}/wake")
}

pub(crate) fn cloud_environment_heartbeat_path(environment_id: &EnvironmentId) -> String {
    format!("{CLOUD_ENVIRONMENTS_PATH}/{environment_id}/heartbeat")
}

pub(crate) fn cloud_environment_hibernate_path(environment_id: &EnvironmentId) -> String {
    format!("{CLOUD_ENVIRONMENTS_PATH}/{environment_id}/hibernate")
}

pub(crate) fn bot_presence_snapshot_path(environment_id: &EnvironmentId) -> String {
    format!("/v1/environments/{environment_id}/bot-presence")
}

pub(crate) fn bot_read_snapshot_path(environment_id: &EnvironmentId, bot_id: &BotId) -> String {
    format!("/v1/environments/{environment_id}/bots/{bot_id}/read-snapshot")
}

pub(crate) fn bot_read_archive_page_path(
    environment_id: &EnvironmentId,
    bot_id: &BotId,
    page_id: &ArchivePageId,
) -> String {
    format!("/v1/environments/{environment_id}/bots/{bot_id}/read-snapshot/pages/{page_id}")
}

pub(crate) fn bot_migration_snapshot_path(
    environment_id: &EnvironmentId,
    bot_id: &BotId,
) -> String {
    format!("/v1/environments/{environment_id}/bots/{bot_id}/migration-snapshot")
}

/// Lifecycle state reported by `CloudEnvironmentDO`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CloudEnvironmentState {
    Running,
    Hibernated,
    Waking,
}

/// Status snapshot returned by `GET /v1/cloud/environments/:id`, `/wake`, and `/hibernate`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudEnvironmentStatus {
    pub environment_id: EnvironmentId,
    pub account_id: AccountId,
    pub state: CloudEnvironmentState,
    pub container_instance_id: Option<CloudContainerInstanceId>,
    pub started_at: Option<i64>,
    pub hibernated_at: Option<i64>,
    pub last_heartbeat_at: Option<i64>,
    pub next_wake_at: Option<i64>,
    pub active_backup_key: Option<String>,
    pub quota_exhausted: bool,
}

/// Payload sent by the Cloud Host daemon on `POST /v1/cloud/environments/:id/heartbeat`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudHeartbeatRequest {
    pub runtime_seconds_delta: u64,
    pub settlement_id: CloudSettlementId,
    pub next_wake_at: Option<i64>,
}

/// Reply returned by `CloudEnvironmentDO` for a keepalive heartbeat.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudHeartbeatResponse {
    #[serde(default)]
    pub warning80: bool,
    #[serde(default)]
    pub quota_exhausted: bool,
    #[serde(default)]
    pub status: Option<CloudEnvironmentStatus>,
}

/// Payload sent by the Cloud Host daemon on `POST /v1/cloud/environments/:id/hibernate`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudHibernateRequest {
    pub next_wake_at: Option<i64>,
    pub runtime_seconds_delta: u64,
    pub settlement_id: CloudSettlementId,
}

/// Payload sent on `POST /v1/cloud/environments/:id/wake`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudWakeRequest<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link_generation: Option<&'a str>,
}

/// Outcome of requesting a Cloud environment wake.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CloudWakeOutcome {
    Awake(CloudEnvironmentStatus),
    QuotaExhausted,
}

/// Summary row for a Cloud environment returned inside `GET /v1/cloud/usage`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudEnvironmentSummary {
    pub environment_id: EnvironmentId,
    pub name: String,
    pub state: CloudEnvironmentState,
    pub active_backup_key: Option<String>,
    pub updated_at: i64,
}

/// Zero-wake account daily Cloud runtime usage summary (`GET /v1/cloud/usage`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudUsageSummary {
    pub account_id: AccountId,
    pub day: String,
    pub plan: String,
    pub limit_seconds: u64,
    pub used_seconds: u64,
    pub remaining_seconds: u64,
    pub usage_ratio: f64,
    pub warning80: bool,
    pub exhausted: bool,
    pub resets_at: String,
    pub environments: Vec<CloudEnvironmentSummary>,
}

/// Payload sent on `PUT /v1/environments/:id/bot-presence`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotPresenceSnapshotUpload {
    pub snapshot_seq: i64,
    pub key_id: SnapshotKeyId,
    /// SHA-256 of the token that a device presents to read snapshots of this Environment.
    pub read_token_hash: String,
    pub ciphertext: String,
    pub updated_at: i64,
}

/// Payload sent on `PUT /v1/environments/:id/bots/:botId/read-snapshot`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotReadSnapshotUpload {
    pub snapshot_seq: i64,
    pub content_hash: String,
    pub ciphertext: String,
    pub updated_at: i64,
}

/// Payload sent on `PUT /v1/environments/:id/bots/:botId/read-snapshot/pages/:pageId`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotReadArchivePageUpload {
    pub content_hash: String,
    pub ciphertext: String,
    pub updated_at: i64,
}

/// Payload sent on `PUT /v1/environments/:id/bots/:botId/migration-snapshot`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotMigrationSnapshotUpload {
    pub snapshot_seq: i64,
    pub content_hash: String,
    pub ciphertext: String,
    pub updated_at: i64,
}

#[derive(Deserialize)]
struct CloudErrorBody {
    #[serde(default)]
    error: Option<String>,
}

fn map_error_status(status: u16, code: Option<String>) -> ServiceError {
    match status {
        401 => ServiceError::Unauthorized,
        403 => ServiceError::Forbidden { code },
        404 => ServiceError::NotFound,
        412 => ServiceError::PreconditionFailed,
        429 => ServiceError::RateLimited,
        _ => ServiceError::Status {
            status,
            code,
            message: None,
        },
    }
}

impl ServiceClient {
    /// Zero-wake read of a Cloud environment's current lifecycle status
    /// (`GET /v1/cloud/environments/:id`).
    pub async fn fetch_cloud_environment_status(
        &self,
        bearer: &str,
        environment_id: &EnvironmentId,
    ) -> ServiceResult<CloudEnvironmentStatus> {
        let url = self.endpoint(&cloud_environment_path(environment_id))?;
        let response = self.http().get(url).bearer_auth(bearer).send().await?;
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            let code = response
                .json::<CloudErrorBody>()
                .await
                .ok()
                .and_then(|b| b.error);
            return Err(map_error_status(status, code));
        }
        response
            .json::<CloudEnvironmentStatus>()
            .await
            .map_err(ServiceError::invalid_http_response)
    }

    /// Zero-wake read of the signed-in account's daily Cloud runtime quota and environments
    /// (`GET /v1/cloud/usage`).
    pub async fn fetch_cloud_usage(&self, bearer: &str) -> ServiceResult<CloudUsageSummary> {
        let url = self.endpoint(CLOUD_USAGE_PATH)?;
        let response = self.http().get(url).bearer_auth(bearer).send().await?;
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            let code = response
                .json::<CloudErrorBody>()
                .await
                .ok()
                .and_then(|b| b.error);
            return Err(map_error_status(status, code));
        }
        response
            .json::<CloudUsageSummary>()
            .await
            .map_err(ServiceError::invalid_http_response)
    }

    /// Requests wake-up for a Hibernated Cloud environment (`POST /v1/cloud/environments/:id/wake`).
    ///
    /// Returns:
    /// - `Ok(CloudWakeOutcome::Awake(status))` on HTTP 200
    /// - `Ok(CloudWakeOutcome::QuotaExhausted)` on HTTP 402
    /// - `Err(ServiceError::PreconditionFailed)` on HTTP 412 (`link_changed`)
    pub async fn wake_cloud_environment(
        &self,
        bearer: &str,
        environment_id: &EnvironmentId,
        reason: Option<&str>,
        link_generation: Option<&str>,
    ) -> ServiceResult<CloudWakeOutcome> {
        let url = self.endpoint(&cloud_environment_wake_path(environment_id))?;
        let response = self
            .http()
            .post(url)
            .bearer_auth(bearer)
            .json(&CloudWakeRequest {
                reason,
                link_generation,
            })
            .send()
            .await?;
        let status = response.status().as_u16();
        if status == 402 {
            return Ok(CloudWakeOutcome::QuotaExhausted);
        }
        if !(200..300).contains(&status) {
            let code = response
                .json::<CloudErrorBody>()
                .await
                .ok()
                .and_then(|b| b.error);
            return Err(map_error_status(status, code));
        }
        let parsed = response
            .json::<CloudEnvironmentStatus>()
            .await
            .map_err(ServiceError::invalid_http_response)?;
        Ok(CloudWakeOutcome::Awake(parsed))
    }

    /// Reports a signed Cloud Host daemon keepalive heartbeat (`POST /v1/cloud/environments/:id/heartbeat`).
    pub async fn report_cloud_heartbeat(
        &self,
        signer: &EnvironmentSigner,
        environment_id: &EnvironmentId,
        request: &CloudHeartbeatRequest,
    ) -> ServiceResult<CloudHeartbeatResponse> {
        let body = serde_json::to_vec(request).map_err(|err| ServiceError::ProtocolJson {
            context: "encode heartbeat failed: ",
            source: err,
        })?;
        let path = cloud_environment_heartbeat_path(environment_id);
        let response = self
            .signed_environment_request(signer, Method::POST, &path, body)
            .await?;
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            let code = response
                .json::<CloudErrorBody>()
                .await
                .ok()
                .and_then(|b| b.error);
            return Err(map_error_status(status, code));
        }
        let parsed = response
            .json::<CloudHeartbeatResponse>()
            .await
            .unwrap_or_default();
        Ok(parsed)
    }

    /// Reports a signed Cloud Host daemon hibernation (`POST /v1/cloud/environments/:id/hibernate`).
    pub async fn report_cloud_hibernate(
        &self,
        signer: &EnvironmentSigner,
        environment_id: &EnvironmentId,
        request: &CloudHibernateRequest,
    ) -> ServiceResult<Option<CloudEnvironmentStatus>> {
        let body = serde_json::to_vec(request).map_err(|err| ServiceError::ProtocolJson {
            context: "encode hibernate failed: ",
            source: err,
        })?;
        let path = cloud_environment_hibernate_path(environment_id);
        let response = self
            .signed_environment_request(signer, Method::POST, &path, body)
            .await?;
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            let code = response
                .json::<CloudErrorBody>()
                .await
                .ok()
                .and_then(|b| b.error);
            return Err(map_error_status(status, code));
        }
        Ok(response.json::<CloudEnvironmentStatus>().await.ok())
    }
}

impl RuntimeRelayClient<'_> {
    async fn signed_put_json<T: Serialize>(
        &self,
        operation: RelayOperation,
        payload: &T,
    ) -> ServiceResult<bool> {
        let body = serde_json::to_vec(payload).map_err(|err| ServiceError::ProtocolJson {
            context: "encode snapshot upload failed: ",
            source: err,
        })?;
        let response = self.send(operation, body).await?;
        let status = response.status().as_u16();
        if (200..300).contains(&status) {
            return Ok(true);
        }
        if status == 409 {
            return Ok(false);
        }
        let code = response
            .json::<CloudErrorBody>()
            .await
            .ok()
            .and_then(|b| b.error);
        Err(map_error_status(status, code))
    }

    /// Uploads an E2E-encrypted Bot presence snapshot (`PUT /v1/environments/:id/bot-presence`).
    pub async fn put_bot_presence_snapshot(
        &self,
        upload: &BotPresenceSnapshotUpload,
    ) -> ServiceResult<bool> {
        self.signed_put_json(RelayOperation::Presence, upload).await
    }

    /// Uploads an E2E-encrypted Bot read snapshot (`PUT /v1/environments/:id/bots/:botId/read-snapshot`).
    pub async fn put_bot_read_snapshot(
        &self,
        bot_id: &BotId,
        upload: &BotReadSnapshotUpload,
    ) -> ServiceResult<bool> {
        self.signed_put_json(RelayOperation::Read(bot_id.clone()), upload)
            .await
    }

    /// Uploads an E2E-encrypted Bot cold-archive page
    /// (`PUT /v1/environments/:id/bots/:botId/read-snapshot/pages/:pageId`).
    pub async fn put_bot_read_archive_page(
        &self,
        bot_id: &BotId,
        page_id: &ArchivePageId,
        upload: &BotReadArchivePageUpload,
    ) -> ServiceResult<bool> {
        self.signed_put_json(
            RelayOperation::ArchivePage(bot_id.clone(), page_id.clone()),
            upload,
        )
        .await
    }

    /// Uploads an E2E-encrypted Bot migration snapshot
    /// (`PUT /v1/environments/:id/bots/:botId/migration-snapshot`).
    pub async fn put_bot_migration_snapshot(
        &self,
        bot_id: &BotId,
        upload: &BotMigrationSnapshotUpload,
    ) -> ServiceResult<bool> {
        self.signed_put_json(RelayOperation::Migration(bot_id.clone()), upload)
            .await
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use crate::ServiceOrigin;
    use crate::runtime_relay::{RelayIdentity, RuntimeRelay, sign_relay_request};

    #[derive(Clone)]
    struct CapturedRequest {
        method: String,
        path: String,
        auth: Option<String>,
        body: String,
    }

    async fn spawn_mock_server(
        status: u16,
        response_body: &'static str,
    ) -> (ServiceOrigin, Arc<Mutex<Vec<CapturedRequest>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let captured = Arc::new(Mutex::new(Vec::new()));
        let store = Arc::clone(&captured);

        tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                let store = Arc::clone(&store);
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 4096];
                    let header_end;
                    loop {
                        let Ok(n) = sock.read(&mut tmp).await else {
                            return;
                        };
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            header_end = pos + 4;
                            break;
                        }
                    }
                    let header_text = String::from_utf8_lossy(&buf[..header_end]).to_string();
                    let mut lines = header_text.split("\r\n");
                    let req_line = lines.next().unwrap_or("");
                    let mut parts = req_line.split_whitespace();
                    let method = parts.next().unwrap_or("").to_owned();
                    let path = parts.next().unwrap_or("").to_owned();
                    let mut content_len = 0usize;
                    let mut auth = None;
                    for line in lines {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.eq_ignore_ascii_case("content-length") {
                                content_len = v.trim().parse().unwrap_or(0);
                            } else if k.eq_ignore_ascii_case("authorization") {
                                auth = Some(v.trim().to_owned());
                            }
                        }
                    }
                    while buf.len() < header_end + content_len {
                        let Ok(n) = sock.read(&mut tmp).await else {
                            break;
                        };
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                    }
                    let body = String::from_utf8_lossy(
                        &buf[header_end..header_end.saturating_add(content_len).min(buf.len())],
                    )
                    .to_string();
                    store.lock().unwrap().push(CapturedRequest {
                        method,
                        path,
                        auth,
                        body,
                    });
                    let reply = format!(
                        "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response_body}",
                        response_body.len()
                    );
                    let _ = sock.write_all(reply.as_bytes()).await;
                    let _ = sock.shutdown().await;
                });
            }
        });

        let origin = ServiceOrigin::parse(&format!("http://127.0.0.1:{port}")).unwrap();
        (origin, captured)
    }

    struct Host {
        identity: RelayIdentity,
        signer: EnvironmentSigner,
    }

    impl RuntimeRelay for Host {
        fn linked_identity(
            &self,
        ) -> sigo_types::BoxFuture<'_, ServiceResult<Option<RelayIdentity>>> {
            Box::pin(async { Ok(Some(self.identity.clone())) })
        }

        fn authorize(
            &self,
            identity: RelayIdentity,
            operation: RelayOperation,
            digest: [u8; 32],
        ) -> sigo_types::BoxFuture<'_, ServiceResult<sigo_types::secret::SecretString>> {
            Box::pin(async move {
                if identity != self.identity {
                    return Err(ServiceError::Unauthorized);
                }
                sign_relay_request(&self.signer, &identity.environment_id, &operation, digest)
            })
        }
    }

    #[tokio::test]
    async fn runtime_relay_signs_the_exact_request_sent_to_the_linked_service() {
        use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED, UnparsedPublicKey};
        use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
        use sha2::{Digest, Sha256};

        let (origin, captured) =
            spawn_mock_server(200, r#"{"queuedCount":0,"deliveries":[]}"#).await;
        let host = Host {
            identity: RelayIdentity {
                environment_id: "env-1".parse().unwrap(),
                service_origin: origin,
            },
            signer: EnvironmentSigner::generate().unwrap(),
        };
        let client = RuntimeRelayClient::linked(&host, std::time::Duration::from_secs(5))
            .await
            .unwrap()
            .unwrap();
        let upload = BotPresenceSnapshotUpload {
            snapshot_seq: 1,
            key_id: "key-1".parse().unwrap(),
            read_token_hash: "hash".into(),
            ciphertext: "sealed".into(),
            updated_at: 1,
        };
        assert!(client.put_bot_presence_snapshot(&upload).await.unwrap());
        let bot = "bot-1".parse().unwrap();
        let read = BotReadSnapshotUpload {
            snapshot_seq: 1,
            content_hash: "hash".into(),
            ciphertext: "sealed".into(),
            updated_at: 1,
        };
        let page = BotReadArchivePageUpload {
            content_hash: "hash".into(),
            ciphertext: "sealed".into(),
            updated_at: 1,
        };
        let migration = BotMigrationSnapshotUpload {
            snapshot_seq: 1,
            content_hash: "hash".into(),
            ciphertext: "sealed".into(),
            updated_at: 1,
        };
        assert!(client.put_bot_read_snapshot(&bot, &read).await.unwrap());
        assert!(
            client
                .put_bot_read_archive_page(&bot, &"page-1".parse().unwrap(), &page)
                .await
                .unwrap()
        );
        assert!(
            client
                .put_bot_migration_snapshot(&bot, &migration)
                .await
                .unwrap()
        );
        let route = crate::webhooks::RegisterWebhookRouteRequest {
            route_id: "route-1".parse().unwrap(),
            bot_id: bot,
            environment_id: host.identity.environment_id.clone(),
            ingress_public_key: "public".into(),
            token_hash: "hash".into(),
        };
        assert!(client.register_webhook_route(&route).await.unwrap());
        assert_eq!(client.list_pending_webhooks().await.unwrap().deliveries, []);
        assert!(
            client
                .ack_webhook_delivery(&"delivery-1".parse().unwrap())
                .await
                .unwrap()
        );

        let expected = [
            ("PUT", "/v1/environments/env-1/bot-presence"),
            ("PUT", "/v1/environments/env-1/bots/bot-1/read-snapshot"),
            (
                "PUT",
                "/v1/environments/env-1/bots/bot-1/read-snapshot/pages/page-1",
            ),
            (
                "PUT",
                "/v1/environments/env-1/bots/bot-1/migration-snapshot",
            ),
            ("POST", "/v1/webhooks/routes"),
            ("GET", "/v1/environments/env-1/webhooks"),
            ("POST", "/v1/environments/env-1/webhooks/delivery-1/ack"),
        ];
        let requests = captured.lock().unwrap();
        assert_eq!(requests.len(), expected.len());
        for (request, (method, path)) in requests.iter().zip(expected) {
            assert_eq!(request.method, method);
            assert_eq!(request.path, path);
            let (timestamp, signature) = request
                .auth
                .as_deref()
                .unwrap()
                .strip_prefix("Sigo-Environment ")
                .unwrap()
                .split_once('.')
                .unwrap();
            let digest = URL_SAFE_NO_PAD.encode(Sha256::digest(request.body.as_bytes()));
            let message = format!(
                "Sigo environment request v1\0{}\0{}\0{timestamp}\0{digest}",
                request.method, request.path
            );
            UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, host.signer.public_key_bytes())
                .verify(
                    message.as_bytes(),
                    &URL_SAFE_NO_PAD.decode(signature).unwrap(),
                )
                .unwrap();
        }
    }

    #[tokio::test]
    async fn signed_heartbeat_and_hibernate_encode_fields_and_parse_replies() {
        let signer = EnvironmentSigner::generate().unwrap();
        let (origin, captured) =
            spawn_mock_server(200, r#"{"warning80":true,"quotaExhausted":true}"#).await;
        let client = ServiceClient::new(origin).unwrap();

        let hb = client
            .report_cloud_heartbeat(
                &signer,
                &EnvironmentId::from_static("11111111-1111-4111-8111-111111111111"),
                &CloudHeartbeatRequest {
                    runtime_seconds_delta: 45,
                    settlement_id: CloudSettlementId::from_static("hb-test-123456"),
                    next_wake_at: Some(1_800_000_000_000),
                },
            )
            .await
            .unwrap();
        assert!(hb.warning80);
        assert!(hb.quota_exhausted);

        {
            let reqs = captured.lock().unwrap();
            assert_eq!(reqs.len(), 1);
            assert_eq!(reqs[0].method, "POST");
            assert_eq!(
                reqs[0].path,
                "/v1/cloud/environments/11111111-1111-4111-8111-111111111111/heartbeat"
            );
            assert!(
                reqs[0]
                    .auth
                    .as_deref()
                    .is_some_and(|h| h.starts_with("Sigo-Environment "))
            );
            let json: serde_json::Value = serde_json::from_str(&reqs[0].body).unwrap();
            assert_eq!(json["runtimeSecondsDelta"], 45);
            assert_eq!(json["settlementId"], "hb-test-123456");
            assert_eq!(json["nextWakeAt"], 1_800_000_000_000i64);
        }

        let hib = client
            .report_cloud_hibernate(
                &signer,
                &EnvironmentId::from_static("11111111-1111-4111-8111-111111111111"),
                &CloudHibernateRequest {
                    next_wake_at: None,
                    runtime_seconds_delta: 12,
                    settlement_id: CloudSettlementId::from_static("hib-test-123456"),
                },
            )
            .await
            .unwrap();
        assert!(hib.is_none());
        let reqs = captured.lock().unwrap();
        let hib_json: serde_json::Value = serde_json::from_str(&reqs[1].body).unwrap();
        assert_eq!(hib_json["runtimeSecondsDelta"], 12);
        assert!(
            hib_json
                .get("nextWakeAt")
                .is_some_and(serde_json::Value::is_null)
        );
    }

    #[tokio::test]
    async fn wake_distinguishes_200_402_and_412_and_status_is_read_only() {
        let env_id = &EnvironmentId::from_static("22222222-2222-4222-8222-222222222222");
        let (origin_402, _) = spawn_mock_server(402, r#"{"error":"quota_exhausted"}"#).await;
        let client_402 = ServiceClient::new(origin_402).unwrap();
        let outcome = client_402
            .wake_cloud_environment("tok", env_id, Some("terminal_attach"), Some("gen-1"))
            .await
            .unwrap();
        assert_eq!(outcome, CloudWakeOutcome::QuotaExhausted);

        let (origin_412, _) = spawn_mock_server(412, r#"{"error":"link_changed"}"#).await;
        let client_412 = ServiceClient::new(origin_412).unwrap();
        let err = client_412
            .wake_cloud_environment("tok", env_id, Some("terminal_attach"), Some("stale"))
            .await
            .unwrap_err();
        assert!(matches!(err, ServiceError::PreconditionFailed));

        let status_json = r#"{"environmentId":"22222222-2222-4222-8222-222222222222","accountId":"acc-1","state":"hibernated","containerInstanceId":null,"startedAt":null,"hibernatedAt":1700000000000,"lastHeartbeatAt":null,"nextWakeAt":1700003600000,"activeBackupKey":"backups/b1","quotaExhausted":true}"#;
        let (origin_200, captured) = spawn_mock_server(200, status_json).await;
        let client_200 = ServiceClient::new(origin_200).unwrap();
        let status = client_200
            .fetch_cloud_environment_status("tok", env_id)
            .await
            .unwrap();
        assert_eq!(status.state, CloudEnvironmentState::Hibernated);
        assert!(status.quota_exhausted);
        assert_eq!(status.next_wake_at, Some(1_700_003_600_000));
        assert_eq!(captured.lock().unwrap()[0].method, "GET");
    }
}
