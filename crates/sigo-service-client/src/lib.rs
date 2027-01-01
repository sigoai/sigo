mod account;
mod attachments;
mod cli_sign_in;
mod cloud;
mod desktop_sign_in;
mod documents;
mod environment_origin;
mod environments;
mod error;
mod explainer_delivery;
mod explainers;
mod origin;
mod pat;
mod push;
mod relay;
mod runtime_relay;
mod signing;
mod sync_contract;
mod webhooks;
mod workspaces;

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use reqwest::redirect::Policy;
use sigo_types::BoxFuture;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::{self, handshake::client::Response};
use tokio_tungstenite::{
    Connector, MaybeTlsStream, WebSocketStream, connect_async_tls_with_config,
};
use url::Url;

pub use crate::error::{ServiceError, ServiceResult};
pub use crate::origin::{DEFAULT_SERVICE_ORIGIN, ServiceOrigin};
pub use account::{
    AccountProvider, AccountSession, AccountUser, AddDeviceLogin, DeleteUserOutcome, DeviceCode,
    DeviceReviewStatus, DeviceTokenPoll, SERVICE_METADATA_PATH, SERVICE_METADATA_VERSION,
    ServiceSigningKey, SessionInfo, format_user_code,
};
pub use attachments::{WORKSPACE_ATTACHMENT_MAX_BYTES, WorkspaceAttachment};
pub use cli_sign_in::{CliSignInError, CliSignInRequest, CliSignInResult, CliSignInSession};
pub use cloud::{
    BotMigrationSnapshotUpload, BotPresenceSnapshotUpload, BotReadArchivePageUpload,
    BotReadSnapshotUpload, CloudEnvironmentState, CloudEnvironmentSummary, CloudHeartbeatRequest,
    CloudHibernateRequest, CloudUsageSummary, CloudWakeOutcome,
};
pub use desktop_sign_in::{DesktopSignInAction, DesktopSignInRequest, DesktopSignInResult};
pub use documents::{
    ConflictChoice, DocumentBlockConflict, DocumentConflictDecision, DocumentEditErrorCode,
    SaveDocumentEditInput, SaveDocumentEditResult,
};
pub use environment_origin::{
    EnvironmentOrigin, MAX_ORIGIN_LABEL, ReportedEnvironmentOrigin, derive_host_key,
    environment_link_message,
};
pub use environments::{
    AccountEnvironment, AccountEnvironments, ActiveComputer, EnvironmentLinkOutcome,
    EnvironmentLinkRequest, EnvironmentLinkStatusRequest, EnvironmentTakenReason,
};
pub use error::DETAIL_REQUIRED_VERSION;
pub use explainer_delivery::{
    AnchorLocation, FollowUpClaim, FollowUpCommentMessageQuote, FollowUpCommentQuote,
    FollowUpFailure, FollowUpIntent, FollowUpJob, FollowUpLaunch, FollowUpOutcome,
    FollowUpResponder, FollowUpTerminal,
};
pub use explainers::{
    ExplainerConversation, ExplainerOrigin, ExplainerPublication, ExplainerPublishWarning,
    ExplainerRepository, ExplainerTerminal, MAX_EXPLAINER_HTML_BYTES, PublishExplainer,
};
pub use pat::{
    CreatePersonalAccessTokenRequest, CreatedPersonalAccessToken,
    PERSONAL_ACCESS_TOKEN_EXPIRATION_DAYS, PERSONAL_ACCESS_TOKEN_LIMIT,
    PERSONAL_ACCESS_TOKEN_LIMIT_REACHED_CODE, PersonalAccessTokenError, PersonalAccessTokenSummary,
    generate_personal_access_token, is_personal_access_token_bearer, parse_personal_access_token,
    personal_access_token_expiry_warning,
};
pub use push::{
    DEFAULT_EXPO_ORIGIN, GatewayHttpReply, HttpMethod, PushError, PushHttpClient,
    push_credential_path, push_gateway_path, validate_expo_origin, validate_gateway_origin,
};
pub use relay::{
    MAX_RELAY_CHANNELS, MAX_RELAY_LATENCY_MS, RELAY_V2_DIAL_LIMIT, RELAY_V2_DIAL_TIMEOUT_MS,
    RELAY_V2_MAX_FRAME, RELAY_V2_POOL_SIZE, RelayControlEvent, RelayDataChannel, RelayDataCloser,
    RelayDataReceiver, RelayDataSender, RelayHostConnection, is_relay_id,
};
pub use runtime_relay::{
    RelayIdentity, RelayOperation, RuntimeRelay, RuntimeRelayClient, bot_link, decision_link,
    sign_relay_request,
};
pub use signing::{
    CHANNEL_KEY_CERTIFICATE_LIFETIME_MS, CHANNEL_KEY_PROTOCOL_VERSION, ChannelKeyCertificate,
    DeviceKeyJwk, EnvironmentSigner, channel_key_certificate_message, normalize_p256_low_s,
    random_token_b64u, verify_ed25519_b64u,
};
pub use webhooks::{
    RELAY_WEBHOOK_ACK, RELAY_WEBHOOK_DELIVER, RELAY_WEBHOOK_DRAIN, RegisterWebhookRouteRequest,
    SealedWebhookBoxJson, SealedWebhookDeliveryJson,
};
pub use workspaces::{
    CreateWorkspaceInput, GUEST_REFUSAL_MESSAGE, RecoveryTimeline, SnapshotItemError, StreamedPull,
    StreamedPullHeader, UpdateWorkspaceInput, WORKSPACE_GUEST_MUTATIONS,
    WORKSPACE_SYNC_CONTRACT_HEADER, WORKSPACE_SYNC_CONTRACT_VERSION,
    WORKSPACE_SYNC_MISMATCH_CLOSE_CODE, WORKSPACE_SYNC_PROTOCOL, WORKSPACE_SYNC_REQUIRED_FIELDS,
    Workspace, WorkspaceChangeOp, WorkspaceChangeRecord, WorkspaceMember, WorkspaceMutateInput,
    WorkspacePullOutput, WorkspaceQueryInput, WorkspaceRecoveryStatus, WorkspaceRole,
    WorkspaceSnapshotCollection, WorkspaceSyncEvent, WorkspaceVerification,
};

const DEFAULT_TIMEOUT: Duration = Duration::from_secs(10);
// Stay below common 5s HTTP/1.1 server keep-alive timeouts (e.g., Node/Miniflare defaults, matching
// undici's < 5s idle TTL) so 5s polling loops like RFC 8628 device authorization do not write
// non-idempotent POSTs onto a socket the server is closing at t = 5s.
const DEFAULT_POOL_IDLE_TIMEOUT: Duration = Duration::from_secs(3);

fn rustls_client_config() -> ServiceResult<Arc<rustls::ClientConfig>> {
    static CONFIG: OnceLock<Result<Arc<rustls::ClientConfig>, rustls::Error>> = OnceLock::new();
    let config = CONFIG.get_or_init(|| {
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let mut root_store = rustls::RootCertStore::empty();
        root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let config = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_root_certificates(root_store)
            .with_no_client_auth();
        Ok(Arc::new(config))
    });
    Ok(config.clone()?)
}

type WebSocketConnection = (WebSocketStream<MaybeTlsStream<TcpStream>>, Response);

/// Opens a WebSocket with this crate's TLS roots. The TLS handshake future is boxed because it is
/// larger than the workspace `large_futures` limit. Its type is erased, or every crate that connects
/// would compile the handshake again.
pub(crate) fn connect_websocket(
    request: http::Request<()>,
    disable_nagle: bool,
) -> ServiceResult<BoxFuture<'static, Result<WebSocketConnection, tungstenite::Error>>> {
    let connector = Connector::Rustls(rustls_client_config()?);
    Ok(Box::pin(connect_async_tls_with_config(
        request,
        None,
        disable_nagle,
        Some(connector),
    )))
}

/// HTTP and WebSocket client for a single Sigo Service origin.
///
/// All HTTP requests disable automatic redirects and use `rustls` backed by `aws-lc-rs`.
#[derive(Clone)]
pub struct ServiceClient {
    origin: ServiceOrigin,
    http: reqwest::Client,
}

impl std::fmt::Debug for ServiceClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ServiceClient")
            .field("origin", &self.origin)
            .finish_non_exhaustive()
    }
}

impl ServiceClient {
    pub fn new(origin: ServiceOrigin) -> ServiceResult<Self> {
        Self::with_timeout(origin, DEFAULT_TIMEOUT)
    }

    pub fn with_timeout(origin: ServiceOrigin, timeout: Duration) -> ServiceResult<Self> {
        Self::with_timeouts(origin, timeout, DEFAULT_POOL_IDLE_TIMEOUT)
    }

    fn with_timeouts(
        origin: ServiceOrigin,
        timeout: Duration,
        pool_idle_timeout: Duration,
    ) -> ServiceResult<Self> {
        let tls_config = (*rustls_client_config()?).clone();
        let http = reqwest::Client::builder()
            .redirect(Policy::none())
            .timeout(timeout)
            .pool_idle_timeout(pool_idle_timeout)
            .use_preconfigured_tls(tls_config)
            .build()
            .map_err(ServiceError::Http)?;
        Ok(Self { origin, http })
    }

    pub fn origin(&self) -> &ServiceOrigin {
        &self.origin
    }

    pub(crate) fn http(&self) -> &reqwest::Client {
        &self.http
    }

    pub(crate) fn endpoint(&self, path: &str) -> ServiceResult<Url> {
        self.origin.join(path)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use crate::account::DeviceTokenPoll;

    #[tokio::test]
    async fn idle_pool_evicts_before_server_keep_alive_close() {
        assert!(DEFAULT_POOL_IDLE_TIMEOUT < Duration::from_secs(5));

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let accepted = Arc::new(AtomicUsize::new(0));
        let accepted_server = Arc::clone(&accepted);

        let server = tokio::spawn(async move {
            for _ in 0..2 {
                let (mut socket, _) = listener.accept().await.unwrap();
                accepted_server.fetch_add(1, Ordering::SeqCst);
                let mut buf = [0u8; 2048];
                let _ = socket.read(&mut buf).await.unwrap();
                let body = r#"{"error":"authorization_pending"}"#;
                let response = format!(
                    "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n{}",
                    body.len(),
                    body
                );
                socket.write_all(response.as_bytes()).await.unwrap();
                // Simulate a server keep-alive timeout closing the idle socket shortly after the response.
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(80)).await;
                    drop(socket);
                });
            }
        });

        let origin = ServiceOrigin::parse(&format!("http://{addr}")).unwrap();
        let client =
            ServiceClient::with_timeouts(origin, DEFAULT_TIMEOUT, Duration::from_millis(40))
                .unwrap();

        assert!(matches!(
            client.poll_device_token("dev-code").await.unwrap(),
            DeviceTokenPoll::AuthorizationPending
        ));
        // Wait past both client idle eviction (40ms) and server keep-alive close (80ms).
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(matches!(
            client.poll_device_token("dev-code").await.unwrap(),
            DeviceTokenPoll::AuthorizationPending
        ));

        server.await.unwrap();
        assert_eq!(accepted.load(Ordering::SeqCst), 2);
    }
}
