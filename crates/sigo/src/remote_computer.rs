//! Remote Computer Relay v2 + Noise NK initiator client and Cloud environment auto-wake
//! for CLI commands (`sigo computer connect`, `sigo terminal list/view/attach`, ADR-0063, ADR-0072).

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use sigo_channel::crypto::{AwsLcCryptoProvider, CryptoProvider, DeviceSigner};
use sigo_channel::error::{HandshakeError, MuxError, RpcError};
use sigo_channel::handshake::{EarlyIntent, EnvironmentKey, InitiatorConfig};
use sigo_channel::limits::POINT_SIZE;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::rpc::{OpenHeader, RpcCallOptions, RpcClient, encode_open_header};
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions};
use sigo_daemon::access::grant::verification_code;
use sigo_daemon::client::LocalDaemonClient;
use sigo_daemon::relay_responder::relay_data_channel_to_carrier;
use sigo_protocol::access::v1::{
    DeviceLabel, RedeemGrantOutcome, RedeemGrantRequest, RedeemGrantResponse,
};
use sigo_protocol::environment::v1::{HelloRequest, HelloResponse};
use sigo_protocol::terminals::v1::{
    GetCatalogRequest, GetCatalogResponse, ReadScreenRequest, ReadScreenResponse,
};
use sigo_protocol::{
    METHOD_DEVICE_ACCESS_REDEEM_GRANT, METHOD_ENVIRONMENT_HELLO, METHOD_TERMINAL_RECORDS,
    METHOD_WORKBENCH_GET_CATALOG, METHOD_WORKBENCH_READ_SCREEN, SUPPORTED_PROTOCOL_VERSIONS,
};
use sigo_service_client::relay::RelayDataChannel;
use sigo_service_client::signing::{
    CHANNEL_KEY_PROTOCOL_VERSION, ChannelKeyCertificate, EnvironmentSigner,
    channel_key_certificate_message, random_token_b64u,
};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};

use crate::codes::ErrorCode;
use crate::computer::{CatalogEntry, ComputerCatalog};
use crate::local_state::{
    load_or_create_relay_identity, now_unix_ms, read_environment_id_if_exists,
};
use crate::output::CliError;

const DESKTOP_WORKBENCH_ORIGIN: &str = "sigo-local://workbench";
const LOCAL_DAEMON_CHECK_TIMEOUT: Duration = Duration::from_secs(2);
const CHANNEL_ENROLLMENT_INTENT: &str = "access.enroll";

/// Classified failure while establishing a remote Computer Relay session.
#[derive(Debug)]
pub enum RemoteConnectError {
    /// The originating local Host daemon is offline or unreachable.
    /// Callers MUST NOT trigger Cloud environment wake on this error.
    LocalUnavailable(CliError),
    /// The remote Computer is offline on Relay (eligible for Cloud wake during attach).
    ComputerOffline(CliError),
    /// Transient remote connection failure (eligible for Cloud wake during attach).
    Unconfirmed(CliError),
    /// Policy, auth, approval, or link-generation error (MUST NOT trigger Cloud wake).
    Other(CliError),
}

impl RemoteConnectError {
    pub fn into_cli_error(self) -> CliError {
        match self {
            Self::LocalUnavailable(err)
            | Self::ComputerOffline(err)
            | Self::Unconfirmed(err)
            | Self::Other(err) => err,
        }
    }

    pub fn is_cloud_wake_eligible(&self) -> bool {
        matches!(self, Self::ComputerOffline(_) | Self::Unconfirmed(_))
    }
}

/// Authenticated Noise NK + mux session to a remote Computer over Relay v2.
pub struct RemotePeerSession {
    session: MuxSession,
    rpc: RpcClient,
}

impl RemotePeerSession {
    pub fn new(session: MuxSession) -> Self {
        let rpc = RpcClient::new(session.clone());
        Self { session, rpc }
    }

    pub async fn hello(
        &self,
        app_version: &str,
        features: Vec<String>,
        timeout: Duration,
    ) -> Result<HelloResponse, RpcError> {
        let req = HelloRequest {
            protocol_versions: SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
            app_version: app_version.to_owned(),
            features,
        };
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis() as u64,
            ..Default::default()
        };
        self.rpc.unary(METHOD_ENVIRONMENT_HELLO, &req, opts).await
    }

    pub async fn get_workbench_catalog(
        &self,
        timeout: Duration,
    ) -> Result<GetCatalogResponse, RpcError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis() as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_WORKBENCH_GET_CATALOG, &GetCatalogRequest {}, opts)
            .await
    }

    pub async fn read_workbench_screen(
        &self,
        req: &ReadScreenRequest,
        timeout: Duration,
    ) -> Result<ReadScreenResponse, RpcError> {
        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis() as u64,
            ..Default::default()
        };
        self.rpc
            .unary(METHOD_WORKBENCH_READ_SCREEN, req, opts)
            .await
    }

    pub fn open_terminal_records_stream(&self) -> Result<MuxStream, MuxError> {
        let header = OpenHeader {
            method: METHOD_TERMINAL_RECORDS.to_owned(),
            deadline_ms: 0,
            trace_id: String::new(),
        };
        let metadata = encode_open_header(&header);
        self.session.open_stream(
            StreamOptions::new(StreamPriority::InteractiveTerminal)
                .with_compressible(false)
                .with_metadata(metadata),
        )
    }

    pub fn close(&self) {
        self.session.close("cli done");
    }
}

struct EnvironmentDeviceSigner(Arc<EnvironmentSigner>);

impl DeviceSigner for EnvironmentDeviceSigner {
    fn public_key(&self) -> [u8; POINT_SIZE] {
        self.0
            .public_key_bytes()
            .try_into()
            .expect("P-256 uncompressed point is 65 bytes")
    }

    fn sign(&self, message: &[u8]) -> Result<Vec<u8>, HandshakeError> {
        self.0
            .sign_raw(message)
            .map(|sig| sig.to_vec())
            .map_err(|err| HandshakeError::Crypto(err.to_string()))
    }
}

#[derive(Deserialize)]
struct ResponderReplyPayload {
    status: String,
    #[serde(default)]
    challenge: Option<String>,
}

fn decode_p256_point_b64u(raw: &str) -> Result<[u8; POINT_SIZE], String> {
    let bytes = URL_SAFE_NO_PAD
        .decode(raw.as_bytes())
        .map_err(|err| format!("invalid base64url key: {err}"))?;
    let point: [u8; POINT_SIZE] = bytes
        .try_into()
        .map_err(|_| "P-256 public key must be 65 bytes".to_owned())?;
    if point[0] != 0x04 {
        return Err("P-256 public key must be uncompressed".to_owned());
    }
    Ok(point)
}

fn verify_channel_certificate(
    cert: &ChannelKeyCertificate,
    environment_id: &str,
    identity_pin_b64u: &str,
) -> Result<[u8; POINT_SIZE], String> {
    if cert.environment_id != environment_id
        || cert.protocol_version != CHANNEL_KEY_PROTOCOL_VERSION
    {
        return Err("channel key certificate metadata mismatch".to_owned());
    }
    if cert.not_after <= now_unix_ms() {
        return Err("channel key certificate expired".to_owned());
    }
    let pin_point = decode_p256_point_b64u(identity_pin_b64u)?;
    let channel_point = decode_p256_point_b64u(&cert.public_key)?;
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(cert.signature.as_bytes())
        .map_err(|err| format!("invalid certificate signature base64url: {err}"))?;
    let message = channel_key_certificate_message(
        &cert.environment_id,
        cert.protocol_version,
        &cert.public_key,
        cert.not_after,
    );
    AwsLcCryptoProvider
        .verify_ecdsa_p256_low_s(&pin_point, message.as_bytes(), &sig_bytes)
        .map_err(|err| format!("invalid channel certificate signature: {err}"))?;
    Ok(channel_point)
}

fn commitment_for(x: &str, y: &str, nonce: &str) -> String {
    let message = format!("Sigo verification commitment v1\n{x}\n{y}\n{nonce}");
    URL_SAFE_NO_PAD.encode(Sha256::digest(message.as_bytes()))
}

fn sanitize_computer_label(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "Computer".to_owned()
    } else {
        trimmed.chars().take(64).collect()
    }
}

fn computer_offline_error() -> CliError {
    CliError::new(
        ErrorCode::ComputerOffline,
        "The selected Computer is offline.",
        "sigo computer list",
    )
}

fn unconfirmed_error() -> CliError {
    CliError::new(
        ErrorCode::Failed,
        "Could not confirm access to the selected Computer.",
        "sigo computer list",
    )
}

fn local_daemon_unavailable_error() -> CliError {
    CliError::new(
        ErrorCode::ComputerOffline,
        "Could not confirm the request with the local Computer service.",
        "sigo status",
    )
}

fn device_revoked_error() -> CliError {
    CliError::new(
        ErrorCode::Failed,
        "This Computer's access was revoked or denied by the selected Computer.",
        "Restore this device on the selected Computer before reconnecting.",
    )
}

/// Checks that the originating local Host daemon is running before performing remote access
/// or spending Cloud runtime on a wake request.
pub async fn ensure_local_daemon_running(state_dir: &Path) -> Result<(), RemoteConnectError> {
    match LocalDaemonClient::connect(state_dir, LOCAL_DAEMON_CHECK_TIMEOUT).await {
        Ok(client) => {
            client.close();
            Ok(())
        }
        Err(_) => Err(RemoteConnectError::LocalUnavailable(
            local_daemon_unavailable_error(),
        )),
    }
}

/// Connects to a remote Computer over Relay v2 using this Computer's Environment identity key.
///
/// Enforces:
/// 1. Local originating daemon MUST be running (fails with `LocalUnavailable` otherwise).
/// 2. Local Computer must be linked to the same Sigo account and Service.
/// 3. Verifies target's signed `ChannelKeyCertificate` against its pinned `publicKey` (retrying
///    once on `ChannelKeyRefresh`).
/// 4. If untrusted on target, automatically requests a BootstrapGrant and redeems it over the
///    Noise NK channel; returns `ErrorCode::ApprovalRequired` (exit 6) with the SAS verification
///    code when target requires approval.
pub(crate) async fn connect_remote_peer(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    target: &CatalogEntry,
    timeout: Duration,
) -> Result<RemotePeerSession, RemoteConnectError> {
    ensure_local_daemon_running(state_dir).await?;

    let Some(ref link) = catalog.link else {
        return Err(RemoteConnectError::Other(CliError::new(
            ErrorCode::AccountMismatch,
            "Link this Computer to the account before connecting to another Computer.",
            "sigo computer link",
        )));
    };
    if link.unlinked_at.is_some() || link.service != catalog.service.as_str() {
        return Err(RemoteConnectError::Other(CliError::new(
            ErrorCode::AccountMismatch,
            "Both Computers must be linked to the same Sigo account and Service.",
            "sigo computer link",
        )));
    }
    let Some(local_id) = read_environment_id_if_exists(state_dir) else {
        return Err(RemoteConnectError::Other(CliError::new(
            ErrorCode::AccountMismatch,
            "Link this Computer to the account before connecting to another Computer.",
            "sigo computer link",
        )));
    };
    if target.computer.id == local_id {
        return Err(RemoteConnectError::Other(CliError::new(
            ErrorCode::Usage,
            "Select another Computer to connect over Relay.",
            "sigo computer list",
        )));
    }
    let identity = Arc::new(load_or_create_relay_identity(state_dir).map_err(|_| {
        RemoteConnectError::Other(CliError::new(
            ErrorCode::Failed,
            "Could not load this Computer's Relay identity key.",
            "sigo computer link",
        ))
    })?);

    let source_name = catalog
        .entries
        .iter()
        .find(|e| e.computer.local)
        .map(|e| sanitize_computer_label(&e.computer.name))
        .unwrap_or_else(|| "Computer".to_owned());

    let client = ServiceClient::with_timeout(catalog.service.clone(), timeout)
        .map_err(|_| RemoteConnectError::Unconfirmed(unconfirmed_error()))?;
    let meta = client
        .discover()
        .await
        .map_err(|_| RemoteConnectError::Unconfirmed(unconfirmed_error()))?;
    let relay_origin = meta
        .relay_origin()
        .map_err(|_| RemoteConnectError::Unconfirmed(unconfirmed_error()))?;
    let account_jwt =
        client
            .mint_account_token(&catalog.bearer)
            .await
            .map_err(|err| match err {
                ServiceError::Unauthorized => RemoteConnectError::Other(CliError::new(
                    ErrorCode::SignInRequired,
                    "Sign in to your Sigo account.",
                    "sigo login",
                )),
                _ => RemoteConnectError::Unconfirmed(unconfirmed_error()),
            })?;

    let cert = target.channel_key_certificate.as_ref().ok_or_else(|| {
        RemoteConnectError::Other(CliError::new(
            ErrorCode::Failed,
            "Could not verify the selected Computer's channel identity or version.",
            format!(
                "Wait for the Computer to finish connecting, then retry sigo computer connect {}.",
                target.computer.id
            ),
        ))
    })?;
    let initial_static_key = verify_channel_certificate(
        cert,
        &target.computer.id,
        &target.public_key,
    )
    .map_err(|_| {
        RemoteConnectError::Other(CliError::new(
            ErrorCode::Failed,
            "Could not verify the selected Computer's channel identity or version.",
            format!(
                "Wait for the Computer to finish connecting, then retry sigo computer connect {}.",
                target.computer.id
            ),
        ))
    })?;

    // First attempt: Noise NK handshake assuming already-trusted device.
    let (session, resolved_static_key) = open_noise_with_refresh(
        &relay_origin,
        &target.computer.id,
        &target.public_key,
        initial_static_key,
        &account_jwt,
        Arc::clone(&identity),
        None,
        timeout,
    )
    .await?;

    let reply: ResponderReplyPayload =
        serde_json::from_slice(session.reply()).unwrap_or(ResponderReplyPayload {
            status: "untrusted".to_owned(),
            challenge: None,
        });

    match reply.status.as_str() {
        "trusted" => Ok(RemotePeerSession::new(session)),
        "revoked" => {
            session.close("revoked");
            Err(RemoteConnectError::Other(device_revoked_error()))
        }
        _ => {
            session.close("enrolling");
            enroll_and_connect(
                &client,
                &catalog.bearer,
                &relay_origin,
                target,
                resolved_static_key,
                &account_jwt,
                identity,
                &source_name,
                timeout,
            )
            .await
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn open_noise_with_refresh(
    relay_origin: &ServiceOrigin,
    target_id: &str,
    target_pin: &str,
    mut static_key: [u8; POINT_SIZE],
    account_jwt: &str,
    identity: Arc<EnvironmentSigner>,
    early_data: Option<EarlyIntent>,
    timeout: Duration,
) -> Result<(MuxSession, [u8; POINT_SIZE]), RemoteConnectError> {
    for attempt in 0..2 {
        let mut data_ch = RelayDataChannel::connect_client(
            relay_origin,
            target_id,
            account_jwt,
            DESKTOP_WORKBENCH_ORIGIN,
        )
        .await
        .map_err(|err| classify_relay_error(&err))?;

        data_ch
            .wait_paired(Some(timeout))
            .await
            .map_err(|err| classify_relay_error(&err))?;

        let carrier = relay_data_channel_to_carrier(data_ch)
            .map_err(|_| RemoteConnectError::Unconfirmed(unconfirmed_error()))?;

        let mut cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: target_id.to_owned(),
                public_key: static_key,
            },
            EnvironmentDeviceSigner(Arc::clone(&identity)),
        );
        cfg.request_certificate_refresh = true;
        cfg.early_data = early_data.clone();
        cfg.handshake_timeout = timeout;

        let options = SessionOptions::default();

        match MuxSession::open_initiator(carrier, cfg, options).await {
            Ok(session) => return Ok((session, static_key)),
            Err(MuxError::Transport(HandshakeError::ChannelKeyRefresh(cert_bytes)))
                if attempt == 0 =>
            {
                let refreshed: ChannelKeyCertificate = serde_json::from_slice(&cert_bytes)
                    .map_err(|_| RemoteConnectError::Unconfirmed(unconfirmed_error()))?;
                static_key = verify_channel_certificate(&refreshed, target_id, target_pin)
                    .map_err(|_| RemoteConnectError::Unconfirmed(unconfirmed_error()))?;
            }
            Err(MuxError::SessionClosed(reason)) => {
                return Err(classify_close_reason(&reason));
            }
            Err(_) => return Err(RemoteConnectError::Unconfirmed(unconfirmed_error())),
        }
    }
    Err(RemoteConnectError::Unconfirmed(unconfirmed_error()))
}

#[allow(clippy::too_many_arguments)]
async fn enroll_and_connect(
    client: &ServiceClient,
    bearer: &str,
    relay_origin: &ServiceOrigin,
    target: &CatalogEntry,
    static_key: [u8; POINT_SIZE],
    account_jwt: &str,
    identity: Arc<EnvironmentSigner>,
    source_name: &str,
    timeout: Duration,
) -> Result<RemotePeerSession, RemoteConnectError> {
    let device_jwk = identity.public_jwk();
    let nonce =
        random_token_b64u().map_err(|_| RemoteConnectError::Unconfirmed(unconfirmed_error()))?;
    let commitment = commitment_for(&device_jwk.x, &device_jwk.y, &nonce);
    let intent_payload = serde_json::to_vec(&serde_json::json!({ "commitment": commitment }))
        .map_err(|_| RemoteConnectError::Unconfirmed(unconfirmed_error()))?;

    let (session, _) = open_noise_with_refresh(
        relay_origin,
        &target.computer.id,
        &target.public_key,
        static_key,
        account_jwt,
        Arc::clone(&identity),
        Some(EarlyIntent {
            operation: CHANNEL_ENROLLMENT_INTENT.to_owned(),
            payload: intent_payload,
        }),
        timeout,
    )
    .await?;

    let reply: ResponderReplyPayload =
        serde_json::from_slice(session.reply()).unwrap_or(ResponderReplyPayload {
            status: "untrusted".to_owned(),
            challenge: None,
        });
    if reply.status == "trusted" {
        return Ok(RemotePeerSession::new(session));
    }
    if reply.status == "revoked" {
        session.close("revoked");
        return Err(RemoteConnectError::Other(device_revoked_error()));
    }
    let Some(challenge) = reply.challenge else {
        session.close("missing challenge");
        return Err(RemoteConnectError::Unconfirmed(unconfirmed_error()));
    };

    let grant = client
        .request_bootstrap_grant(bearer, &target.computer.id, &device_jwk)
        .await
        .map_err(|err| {
            session.close("grant failed");
            match err {
                ServiceError::Unauthorized => RemoteConnectError::Other(CliError::new(
                    ErrorCode::SignInRequired,
                    "Sign in to your Sigo account.",
                    "sigo login",
                )),
                ServiceError::NotFound | ServiceError::PreconditionFailed => {
                    RemoteConnectError::Other(CliError::new(
                        ErrorCode::Failed,
                        "The Computer's account link changed before the operation completed.",
                        "Run sigo computer list and confirm the current link.",
                    ))
                }
                _ => RemoteConnectError::Unconfirmed(unconfirmed_error()),
            }
        })?;

    let rpc = RpcClient::new(session.clone());
    let req = RedeemGrantRequest {
        grant,
        nonce: nonce.clone(),
        device: Some(DeviceLabel {
            name: source_name.to_owned(),
            kind: "computer".to_owned(),
        }),
    };
    let opts = RpcCallOptions {
        deadline_ms: timeout.as_millis() as u64,
        ..Default::default()
    };
    let resp: RedeemGrantResponse = rpc
        .unary(METHOD_DEVICE_ACCESS_REDEEM_GRANT, &req, opts)
        .await
        .map_err(|err| {
            session.close("redeem failed");
            match err {
                RpcError::Status { domain_code, .. } if domain_code == "device_revoked" => {
                    RemoteConnectError::Other(device_revoked_error())
                }
                _ => RemoteConnectError::Unconfirmed(unconfirmed_error()),
            }
        })?;

    match RedeemGrantOutcome::try_from(resp.outcome) {
        Ok(RedeemGrantOutcome::Trusted) => Ok(RemotePeerSession::new(session)),
        Ok(RedeemGrantOutcome::Pending) => {
            let code = verification_code(&target.public_key, &device_jwk, &challenge, &nonce);
            session.close("approval required");
            Err(RemoteConnectError::Other(CliError::new(
                ErrorCode::ApprovalRequired,
                format!(
                    "Approve this Computer on the selected Computer. Verification code {code}."
                ),
                format!(
                    "In the selected Computer's Devices settings or sigo device list, check the verification code and approve this Computer. Then run sigo computer connect {}.",
                    target.computer.id
                ),
            )))
        }
        _ => {
            session.close("unexpected grant reply");
            Err(RemoteConnectError::Unconfirmed(unconfirmed_error()))
        }
    }
}

fn classify_relay_error(err: &ServiceError) -> RemoteConnectError {
    match err {
        ServiceError::WebSocket(msg) => classify_close_reason(msg),
        ServiceError::Unauthorized => RemoteConnectError::Other(CliError::new(
            ErrorCode::SignInRequired,
            "Sign in to your Sigo account.",
            "sigo login",
        )),
        _ => RemoteConnectError::Unconfirmed(unconfirmed_error()),
    }
}

fn classify_close_reason(reason: &str) -> RemoteConnectError {
    if reason.contains("4404") || reason.contains("offline") || reason.contains("timed out") {
        RemoteConnectError::ComputerOffline(computer_offline_error())
    } else if reason.contains("4426") {
        RemoteConnectError::Other(CliError::new(
            ErrorCode::Failed,
            "Update this computer. The selected Computer service is too old to connect.",
            "Run sigo update on that Computer and restart its Host daemon.",
        ))
    } else {
        RemoteConnectError::ComputerOffline(computer_offline_error())
    }
}
