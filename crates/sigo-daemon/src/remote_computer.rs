//! Cross-Computer initiator (`RemoteComputerService`) and Trusted-device-only target
//! (`RemoteComputerTargetService`) handlers over Relay v2 + Noise NK (ADR-0063, ADR-0072).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use prost::Message;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use sigo_channel::crypto::{AwsLcCryptoProvider, CryptoProvider, DeviceSigner};
use sigo_channel::error::{HandshakeError, MuxError};
use sigo_channel::handshake::{EarlyIntent, EnvironmentKey, InitiatorConfig};
use sigo_channel::limits::POINT_SIZE;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions};
use sigo_protocol::access::v1::{
    ApprovalState, DeviceLabel, GetApprovalStatusRequest, GetApprovalStatusResponse,
    ListDevicesRequest, ListDevicesResponse, RedeemGrantOutcome, RedeemGrantRequest,
    RedeemGrantResponse,
};
use sigo_protocol::environment::v1::call_remote_workbench_request::Operation as WorkbenchOp;
use sigo_protocol::environment::v1::{
    ApplyRemoteUpdateRequest, ApplyRemoteUpdateResponse, CallRemoteWorkbenchRequest,
    CallRemoteWorkbenchResponse, ConnectRemoteComputerRequest, ConnectRemoteComputerResponse,
    ExecRemoteTerminalProgramRequest, ExecRemoteTerminalProgramResponse,
    ExecTargetTerminalProgramRequest, ExecTargetTerminalProgramResponse, GetRemoteStatusRequest,
    GetRemoteStatusResponse, GetRemoteWorkbenchCatalogRequest, GetRemoteWorkbenchCatalogResponse,
    ListRemoteAgentsRequest, ListRemoteAgentsResponse, ListRemoteDevicesRequest,
    ListRemoteDevicesResponse, ListTargetAgentsRequest, ListTargetAgentsResponse,
    ReadRemoteWorkbenchScreenRequest, ReadRemoteWorkbenchScreenResponse, RemoteAgentEntry,
    RemoteAgentRequest, RemoteAgentWaitEventKind, RemoteComputerOutcome, RemoteComputerTarget,
    RemoteTerminalAttachInit, RemoteTerminalAttachReply, RemoteWorkbenchCatalog,
    RemoteWorkbenchPane, RemoteWorkbenchScreen, RemoteWorkbenchSpace, RemoteWorkbenchTab,
    RemoteWorkbenchTarget, RemoteWorkbenchTerminal, RemoteWorkbenchTerminalRef,
    ReplyRemoteAgentRequest, ReplyRemoteAgentResponse, ReplyTargetAgentRequest,
    ReplyTargetAgentResponse, SendRemoteTerminalInputRequest, SendRemoteTerminalInputResponse,
    SendTargetTerminalInputRequest, SendTargetTerminalInputResponse, StopRemoteAgentRequest,
    StopRemoteAgentResponse, StopTargetAgentRequest, StopTargetAgentResponse,
    UpdateRemoteComputerRequest, UpdateRemoteComputerResponse, WaitRemoteAgentRequest,
    WaitRemoteAgentResponse, WaitTargetAgentRequest, WaitTargetAgentResponse,
};
use sigo_protocol::terminal::v1::{ExecProgramRequest, SendInputRequest, TerminalRef};
use sigo_protocol::terminals::v1::{
    AgentEntry, AgentRequest, AgentTerminalRef, GetCatalogResponse, ReadScreenRequest,
    ReplyAgentRequest, StopAgentRequest, WaitAgentRequest, WaitAgentResponse, WorkbenchTerminalRef,
};
use sigo_protocol::{
    DOMAIN_CODE_DEVICE_REVOKED, DOMAIN_CODE_INVALID_REQUEST, DOMAIN_CODE_LINK_CHANGED,
    DOMAIN_CODE_REMOTE_WRITE_DISABLED, DOMAIN_CODE_SESSION_REQUIRED,
    DOMAIN_CODE_UPDATE_UNAVAILABLE, METHOD_DEVICE_ACCESS_GET_APPROVAL_STATUS,
    METHOD_DEVICE_ACCESS_LIST_DEVICES, METHOD_DEVICE_ACCESS_REDEEM_GRANT,
    METHOD_REMOTE_COMPUTER_CONNECT, METHOD_REMOTE_COMPUTER_EXEC_TERMINAL_PROGRAM,
    METHOD_REMOTE_COMPUTER_LIST_AGENTS, METHOD_REMOTE_COMPUTER_LIST_DEVICES,
    METHOD_REMOTE_COMPUTER_REPLY_AGENT, METHOD_REMOTE_COMPUTER_SEND_TERMINAL_INPUT,
    METHOD_REMOTE_COMPUTER_STOP_AGENT, METHOD_REMOTE_COMPUTER_TARGET_APPLY_UPDATE,
    METHOD_REMOTE_COMPUTER_TARGET_CATALOG, METHOD_REMOTE_COMPUTER_TARGET_EXEC_TERMINAL_PROGRAM,
    METHOD_REMOTE_COMPUTER_TARGET_LIST_AGENTS, METHOD_REMOTE_COMPUTER_TARGET_REPLY_AGENT,
    METHOD_REMOTE_COMPUTER_TARGET_SCREEN, METHOD_REMOTE_COMPUTER_TARGET_SEND_TERMINAL_INPUT,
    METHOD_REMOTE_COMPUTER_TARGET_STATUS, METHOD_REMOTE_COMPUTER_TARGET_STOP_AGENT,
    METHOD_REMOTE_COMPUTER_TARGET_TERMINAL_RECORDS, METHOD_REMOTE_COMPUTER_TARGET_WAIT_AGENT,
    METHOD_REMOTE_COMPUTER_UPDATE, METHOD_REMOTE_COMPUTER_WAIT_AGENT,
    METHOD_REMOTE_COMPUTER_WORKBENCH, SUPPORTED_PROTOCOL_VERSIONS,
};
use sigo_records::records::{
    DownstreamRecord, MAX_TERMINAL_INPUT_CHUNK_BYTES, RecordDecoder, TakeResult, UpstreamRecord,
    encode_upstream,
};
use sigo_rpc::{
    OpenHeader, RpcCallOptions, RpcClient, RpcContext, RpcError, RpcServer, StatusCode, Trailer,
    encode_open_header, new_trace_id,
};
use sigo_service_client::environments::{AccountEnvironment, EnvironmentLinkStatusRequest};
use sigo_service_client::relay::RelayDataChannel;
use sigo_service_client::signing::{
    CHANNEL_KEY_PROTOCOL_VERSION, ChannelKeyCertificate, EnvironmentSigner,
    channel_key_certificate_message, random_token_b64u,
};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::{Mutex as AsyncMutex, oneshot};

use crate::access::SessionCaller;
use crate::access::grant::verification_code;
use crate::agents::inbox::{InboxRequest, TerminalReference};
use crate::agents::projection::MAX_AGENT_WAIT_MS;
use crate::operation_approvals::{
    ApprovalExecutionOutcome, OperationAdmissionError, OperationApprovalFacts,
};
use crate::peer::PeerCredentials;
use crate::relay_link::{LinkedEnvironmentSnapshot, read_environment_snapshot};
use crate::relay_responder::relay_data_channel_to_carrier;
use crate::rpc_server::DaemonRpcState;
use crate::updater::{REMOTE_RUNTIME_UPDATE_FEATURE, get_remote_updater};
use crate::workbench::{
    DOMAIN_CODE_CORE_UNAVAILABLE, DOMAIN_CODE_TERMINAL_UNAVAILABLE, handle_get_catalog_for_caller,
    handle_read_screen,
};

const DESKTOP_WORKBENCH_ORIGIN: &str = "sigo-local://workbench";
const CHANNEL_ENROLLMENT_INTENT: &str = "access.enroll";
const MAX_CACHED_PEERS: usize = 32;
const PREPARE_TIMEOUT: Duration = Duration::from_secs(14);
const RPC_TIMEOUT: Duration = Duration::from_secs(12);
const ATTACH_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(14);

type PeerScopeKey = (String, String, i64, String, String, String, String);

struct CachedRemotePeer {
    session: MuxSession,
    rpc: RpcClient,
    pending: StdMutex<Option<(String, i64)>>,
    closed: AtomicBool,
}

impl CachedRemotePeer {
    fn new(session: MuxSession, pending: Option<(String, i64)>) -> Self {
        let rpc = RpcClient::new(session.clone());
        Self {
            session,
            rpc,
            pending: StdMutex::new(pending),
            closed: AtomicBool::new(false),
        }
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }

    fn mark_closed(&self) {
        self.closed.store(true, Ordering::Release);
    }

    fn pending_snapshot(&self) -> Option<(String, i64)> {
        self.pending.lock_unpoisoned().clone()
    }

    fn set_pending(&self, next: Option<(String, i64)>) {
        *self.pending.lock_unpoisoned() = next;
    }

    fn open_target_terminal_records_stream(&self) -> Result<MuxStream, MuxError> {
        let header = OpenHeader {
            method: METHOD_REMOTE_COMPUTER_TARGET_TERMINAL_RECORDS.to_owned(),
            deadline_ms: 0,
            trace_id: new_trace_id(),
        };
        let metadata = encode_open_header(&header);
        self.session.open_stream(
            StreamOptions::new(StreamPriority::InteractiveTerminal)
                .with_compressible(false)
                .with_metadata(metadata),
        )
    }
}

fn manager_registry() -> &'static StdMutex<HashMap<PathBuf, RemoteComputerManager>> {
    static REGISTRY: OnceLock<StdMutex<HashMap<PathBuf, RemoteComputerManager>>> = OnceLock::new();
    REGISTRY.get_or_init(|| StdMutex::new(HashMap::new()))
}

/// Returns the per-`state_dir` `RemoteComputerManager` for this daemon instance.
pub fn manager_for_state_dir(state_dir: &Path) -> RemoteComputerManager {
    let mut guard = manager_registry().lock_unpoisoned();
    guard.entry(state_dir.to_path_buf()).or_default().clone()
}

/// Closes and removes all cached outbound peer sessions for `state_dir` on daemon shutdown.
pub async fn close_for_state_dir(state_dir: &Path) {
    let removed = {
        let mut guard = manager_registry().lock_unpoisoned();
        guard.remove(state_dir)
    };
    if let Some(mgr) = removed {
        mgr.close_all().await;
    }
}

type PeerLockMap = HashMap<(String, String), Arc<AsyncMutex<()>>>;

/// Manages cached outbound Noise NK Relay sessions to peer Computers for the local Host daemon.
///
/// Serializes per-`(service, target_id)` enrollment so repeated CLI commands while approval is
/// pending share one verification code and one pending approval row on the target Computer.
#[derive(Clone, Default)]
pub struct RemoteComputerManager {
    peers: Arc<AsyncMutex<HashMap<PeerScopeKey, Arc<CachedRemotePeer>>>>,
    locks: Arc<StdMutex<PeerLockMap>>,
}

impl RemoteComputerManager {
    pub fn new() -> Self {
        Self::default()
    }

    fn key_lock(&self, service: &str, computer_id: &str) -> Arc<AsyncMutex<()>> {
        let mut guard = self.locks.lock_unpoisoned();
        Arc::clone(
            guard
                .entry((service.to_owned(), computer_id.to_owned()))
                .or_insert_with(|| Arc::new(AsyncMutex::new(()))),
        )
    }

    async fn evict_peer(&self, scope: &PeerScopeKey, peer: &Arc<CachedRemotePeer>) {
        peer.mark_closed();
        peer.session.close("evicted");
        let mut guard = self.peers.lock().await;
        if let Some(existing) = guard.get(scope)
            && Arc::ptr_eq(existing, peer)
        {
            guard.remove(scope);
        }
    }

    /// Closes all cached outbound peer sessions on daemon shutdown.
    pub async fn close_all(&self) {
        let peers: Vec<Arc<CachedRemotePeer>> = {
            let mut guard = self.peers.lock().await;
            guard.drain().map(|(_, p)| p).collect()
        };
        for peer in peers {
            peer.session.close("daemon shutting down");
        }
    }
}

struct ReadyRemotePeer {
    scope: PeerScopeKey,
    peer: Arc<CachedRemotePeer>,
    status: GetRemoteStatusResponse,
    source_id: String,
    source_generation: String,
    target_generation: String,
}

enum PrepareOutcome {
    Ready(Box<ReadyRemotePeer>),
    Pending { code: String, expires_at_ms: i64 },
    Error(&'static str),
}

struct EnvironmentDeviceSigner {
    identity: Arc<EnvironmentSigner>,
    public_key: [u8; POINT_SIZE],
}

impl EnvironmentDeviceSigner {
    /// Returns `None` unless the identity has an uncompressed P-256 public key.
    fn new(identity: Arc<EnvironmentSigner>) -> Option<Self> {
        let public_key = identity.public_key_bytes().try_into().ok()?;
        Some(Self {
            identity,
            public_key,
        })
    }
}

impl DeviceSigner for EnvironmentDeviceSigner {
    fn public_key(&self) -> [u8; POINT_SIZE] {
        self.public_key
    }

    fn sign(&self, message: &[u8]) -> Result<Vec<u8>, HandshakeError> {
        self.identity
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

/// Why a peer Computer's channel key certificate was rejected.
#[derive(Debug, thiserror::Error)]
enum PeerCertificateError {
    #[error("invalid base64url key: {0}")]
    KeyEncoding(#[source] base64::DecodeError),

    #[error("P-256 public key must be 65 bytes")]
    KeyLength,

    #[error("P-256 public key must be uncompressed")]
    KeyCompressed,

    #[error("channel key certificate metadata mismatch")]
    MetadataMismatch,

    #[error("channel key certificate expired")]
    Expired,

    #[error("invalid certificate signature base64url: {0}")]
    SignatureEncoding(#[source] base64::DecodeError),

    #[error("invalid channel certificate signature: {0}")]
    Signature(#[source] HandshakeError),
}

fn decode_p256_point_b64u(raw: &str) -> Result<[u8; POINT_SIZE], PeerCertificateError> {
    let bytes = URL_SAFE_NO_PAD
        .decode(raw.as_bytes())
        .map_err(PeerCertificateError::KeyEncoding)?;
    let point: [u8; POINT_SIZE] = bytes
        .try_into()
        .map_err(|_| PeerCertificateError::KeyLength)?;
    if point[0] != 0x04 {
        return Err(PeerCertificateError::KeyCompressed);
    }
    Ok(point)
}

fn verify_channel_certificate(
    cert: &ChannelKeyCertificate,
    environment_id: &str,
    identity_pin_b64u: &str,
) -> Result<[u8; POINT_SIZE], PeerCertificateError> {
    if cert.environment_id != environment_id
        || cert.protocol_version != CHANNEL_KEY_PROTOCOL_VERSION
    {
        return Err(PeerCertificateError::MetadataMismatch);
    }
    if cert.not_after <= SystemClock.now().0 {
        return Err(PeerCertificateError::Expired);
    }
    let pin_point = decode_p256_point_b64u(identity_pin_b64u)?;
    let channel_point = decode_p256_point_b64u(&cert.public_key)?;
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(cert.signature.as_bytes())
        .map_err(PeerCertificateError::SignatureEncoding)?;
    let message = channel_key_certificate_message(
        &cert.environment_id,
        cert.protocol_version,
        &cert.public_key,
        cert.not_after,
    );
    AwsLcCryptoProvider
        .verify_ecdsa_p256_low_s(&pin_point, message.as_bytes(), &sig_bytes)
        .map_err(PeerCertificateError::Signature)?;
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

fn link_still_current(state_dir: &std::path::Path, expected: &LinkedEnvironmentSnapshot) -> bool {
    let Some(current) = read_environment_snapshot(state_dir).ok().flatten() else {
        return false;
    };
    current.unlinked_at.is_none()
        && current.service_origin == expected.service_origin
        && current.account_id == expected.account_id
        && current.linked_at == expected.linked_at
}

fn classify_relay_service_error(err: &ServiceError) -> &'static str {
    match err {
        ServiceError::WebSocket(msg) => classify_relay_close_reason(msg),
        ServiceError::Unauthorized => "sign_in_required",
        _ => "failed",
    }
}

fn classify_relay_close_reason(reason: &str) -> &'static str {
    if reason.contains("4406")
        || reason.contains("environment_update_required")
        || reason.contains("4426")
    {
        "update_daemon"
    } else {
        "computer_offline"
    }
}

fn is_valid_target(target: &RemoteComputerTarget) -> bool {
    !target.service_origin.is_empty()
        && target.service_origin.len() <= 512
        && !target.computer_id.is_empty()
        && !target.generation.is_empty()
        && !target.bearer.is_empty()
        && target.bearer.len() <= 2048
        && target.bearer.bytes().all(|b| (0x21..=0x7e).contains(&b))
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
) -> Result<(MuxSession, [u8; POINT_SIZE]), &'static str> {
    for attempt in 0..2 {
        let mut data_ch = RelayDataChannel::connect_client(
            relay_origin,
            target_id,
            account_jwt,
            DESKTOP_WORKBENCH_ORIGIN,
        )
        .await
        .map_err(|err| classify_relay_service_error(&err))?;

        data_ch
            .wait_paired(Some(timeout))
            .await
            .map_err(|err| classify_relay_service_error(&err))?;

        let carrier = relay_data_channel_to_carrier(data_ch).map_err(|_| "failed")?;

        let mut cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: target_id.to_owned(),
                public_key: static_key,
            },
            EnvironmentDeviceSigner::new(Arc::clone(&identity)).ok_or("failed")?,
        );
        cfg.request_certificate_refresh = true;
        cfg.early_data = early_data.clone();
        cfg.handshake_timeout = timeout;

        match MuxSession::open_initiator(carrier, cfg, SessionOptions::default()).await {
            Ok(session) => return Ok((session, static_key)),
            Err(MuxError::Transport(HandshakeError::ChannelKeyRefresh(cert_bytes)))
                if attempt == 0 =>
            {
                let refreshed: ChannelKeyCertificate =
                    serde_json::from_slice(&cert_bytes).map_err(|_| "computer_version_unknown")?;
                static_key = verify_channel_certificate(&refreshed, target_id, target_pin)
                    .map_err(|_| "computer_version_unknown")?;
            }
            Err(MuxError::SessionClosed(reason)) => {
                return Err(classify_relay_close_reason(&reason));
            }
            Err(_) => return Err("failed"),
        }
    }
    Err("failed")
}

#[allow(clippy::too_many_arguments)]
async fn connect_new_peer(
    client: &ServiceClient,
    bearer: &str,
    relay_origin: &ServiceOrigin,
    target_env: &AccountEnvironment,
    account_jwt: &str,
    identity: Arc<EnvironmentSigner>,
    source_name: &str,
    timeout: Duration,
) -> Result<Arc<CachedRemotePeer>, &'static str> {
    let Some(ref cert) = target_env.channel_key_certificate else {
        // Mirror TS `remote-computer-connect.ts`: probe Relay pairing before returning
        // `computer_version_unknown` so Relay can distinguish a legacy retired host (`4426` ->
        // `update_daemon`) or offline Computer (`4404` -> `computer_offline`).
        let mut data_ch = RelayDataChannel::connect_client(
            relay_origin,
            &target_env.id,
            account_jwt,
            DESKTOP_WORKBENCH_ORIGIN,
        )
        .await
        .map_err(|err| classify_relay_service_error(&err))?;
        data_ch
            .wait_paired(Some(timeout))
            .await
            .map_err(|err| classify_relay_service_error(&err))?;
        let (_, _, closer) = data_ch.split();
        closer.close("missing channel certificate");
        return Err("computer_version_unknown");
    };

    let initial_static_key =
        verify_channel_certificate(cert, &target_env.id, &target_env.public_key)
            .map_err(|_| "computer_version_unknown")?;

    let (session, resolved_static_key) = open_noise_with_refresh(
        relay_origin,
        &target_env.id,
        &target_env.public_key,
        initial_static_key,
        account_jwt,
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
        "trusted" => Ok(Arc::new(CachedRemotePeer::new(session, None))),
        "revoked" => {
            session.close("revoked");
            Err("device_revoked")
        }
        _ => {
            session.close("enrolling");
            enroll_new_peer(
                client,
                bearer,
                relay_origin,
                target_env,
                resolved_static_key,
                account_jwt,
                identity,
                source_name,
                timeout,
            )
            .await
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn enroll_new_peer(
    client: &ServiceClient,
    bearer: &str,
    relay_origin: &ServiceOrigin,
    target_env: &AccountEnvironment,
    static_key: [u8; POINT_SIZE],
    account_jwt: &str,
    identity: Arc<EnvironmentSigner>,
    source_name: &str,
    timeout: Duration,
) -> Result<Arc<CachedRemotePeer>, &'static str> {
    let device_jwk = identity.public_jwk();
    let nonce = random_token_b64u().map_err(|_| "failed")?;
    let commitment = commitment_for(&device_jwk.x, &device_jwk.y, &nonce);
    let intent_payload = serde_json::to_vec(&serde_json::json!({ "commitment": commitment }))
        .map_err(|_| "failed")?;

    let (session, _) = open_noise_with_refresh(
        relay_origin,
        &target_env.id,
        &target_env.public_key,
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
        return Ok(Arc::new(CachedRemotePeer::new(session, None)));
    }
    if reply.status == "revoked" {
        session.close("revoked");
        return Err("device_revoked");
    }
    let Some(challenge) = reply.challenge else {
        session.close("missing challenge");
        return Err("failed");
    };

    let grant = client
        .request_bootstrap_grant(bearer, &target_env.id, &device_jwk)
        .await
        .map_err(|err| {
            session.close("grant failed");
            match err {
                ServiceError::Unauthorized => "sign_in_required",
                ServiceError::NotFound | ServiceError::PreconditionFailed => "link_changed",
                _ => "failed",
            }
        })?;

    let rpc = RpcClient::new(session.clone());
    let req = RedeemGrantRequest {
        grant: grant.expose_secret().to_owned(),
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
                RpcError::Status { domain_code, .. }
                    if domain_code == DOMAIN_CODE_DEVICE_REVOKED =>
                {
                    "device_revoked"
                }
                _ => "failed",
            }
        })?;

    match RedeemGrantOutcome::try_from(resp.outcome) {
        Ok(RedeemGrantOutcome::Trusted) => Ok(Arc::new(CachedRemotePeer::new(session, None))),
        Ok(RedeemGrantOutcome::Pending) => {
            let code = verification_code(&target_env.public_key, &device_jwk, &challenge, &nonce);
            Ok(Arc::new(CachedRemotePeer::new(
                session,
                Some((code, resp.pending_expires_at_ms)),
            )))
        }
        _ => {
            session.close("unexpected grant reply");
            Err("failed")
        }
    }
}

async fn prepare_peer(
    state: &DaemonRpcState,
    target: &RemoteComputerTarget,
    timeout: Duration,
) -> PrepareOutcome {
    if !is_valid_target(target) {
        return PrepareOutcome::Error("failed");
    }
    let remote_computers = manager_for_state_dir(&state.state_dir);
    let lock = remote_computers.key_lock(&target.service_origin, &target.computer_id);
    let _guard = lock.lock().await;

    let Some(link) = read_environment_snapshot(&state.state_dir).ok().flatten() else {
        return PrepareOutcome::Error("account_mismatch");
    };
    if link.unlinked_at.is_some()
        || link.service_origin != target.service_origin
        || link.environment_id == target.computer_id
    {
        return PrepareOutcome::Error("account_mismatch");
    }
    let Some(ref pkcs8) = link.identity_pkcs8 else {
        return PrepareOutcome::Error("failed");
    };
    let Ok(identity) = EnvironmentSigner::from_pkcs8(pkcs8.expose_secret()).map(Arc::new) else {
        return PrepareOutcome::Error("failed");
    };

    let Ok(service_origin) = ServiceOrigin::parse(&link.service_origin) else {
        return PrepareOutcome::Error("failed");
    };
    let Ok(client) = ServiceClient::with_timeout(service_origin, timeout) else {
        return PrepareOutcome::Error("failed");
    };

    match client.get_session(&target.bearer).await {
        Ok(Some(session)) => {
            if session.user.id != link.account_id {
                return PrepareOutcome::Error("account_mismatch");
            }
        }
        Ok(None) | Err(ServiceError::Unauthorized) => {
            return PrepareOutcome::Error("sign_in_required");
        }
        Err(_) => return PrepareOutcome::Error("failed"),
    }

    let envs = match client.list_environments(&target.bearer).await {
        Ok(envs) => envs,
        Err(ServiceError::Unauthorized) => return PrepareOutcome::Error("sign_in_required"),
        Err(_) => return PrepareOutcome::Error("failed"),
    };
    let meta = match client.discover().await {
        Ok(meta) => meta,
        Err(_) => return PrepareOutcome::Error("failed"),
    };
    let Ok(relay_origin) = meta.relay_origin() else {
        return PrepareOutcome::Error("failed");
    };
    let account_jwt = match client.mint_account_token(&target.bearer).await {
        Ok(tok) => tok,
        Err(ServiceError::Unauthorized) => return PrepareOutcome::Error("sign_in_required"),
        Err(_) => return PrepareOutcome::Error("failed"),
    };

    let Some(source_env) = envs
        .environments
        .iter()
        .find(|e| e.id == link.environment_id)
    else {
        return PrepareOutcome::Error("link_changed");
    };
    let Some(ref source_gen) = source_env.generation else {
        return PrepareOutcome::Error("link_changed");
    };
    if source_env.public_key != identity.public_key_b64u() {
        return PrepareOutcome::Error("link_changed");
    }
    let Some(target_env) = envs
        .environments
        .iter()
        .find(|e| e.id == target.computer_id)
    else {
        return PrepareOutcome::Error("link_changed");
    };
    if target_env.generation.as_deref() != Some(target.generation.as_str()) {
        return PrepareOutcome::Error("link_changed");
    }
    if !link_still_current(&state.state_dir, &link) {
        return PrepareOutcome::Error("link_changed");
    }

    let scope: PeerScopeKey = (
        link.service_origin.clone(),
        link.account_id.clone(),
        link.linked_at,
        source_gen.clone(),
        target_env.id.clone(),
        target.generation.clone(),
        target_env.public_key.clone(),
    );
    let source_name = sanitize_computer_label(&source_env.name);

    // Retry once if a previously cached peer closed (e.g. target restarted or revoked).
    for attempt in 0..2 {
        let (peer, was_cached) = {
            let mut guard = remote_computers.peers.lock().await;
            if let Some(existing) = guard.get(&scope)
                && !existing.is_closed()
            {
                (Arc::clone(existing), true)
            } else {
                guard.remove(&scope);
                if guard.len() >= MAX_CACHED_PEERS {
                    return PrepareOutcome::Error("failed");
                }
                drop(guard);
                let connected = match connect_new_peer(
                    &client,
                    &target.bearer,
                    &relay_origin,
                    target_env,
                    account_jwt.expose_secret(),
                    Arc::clone(&identity),
                    &source_name,
                    timeout,
                )
                .await
                {
                    Ok(p) => p,
                    Err(code) => return PrepareOutcome::Error(code),
                };
                let mut guard = remote_computers.peers.lock().await;
                guard.insert(scope.clone(), Arc::clone(&connected));
                let cleanup_peers = Arc::clone(&remote_computers.peers);
                let cleanup_scope = scope.clone();
                let cleanup_peer = Arc::clone(&connected);
                tokio::spawn(async move {
                    cleanup_peer.session.closed().await;
                    cleanup_peer.mark_closed();
                    let mut g = cleanup_peers.lock().await;
                    if let Some(cur) = g.get(&cleanup_scope)
                        && Arc::ptr_eq(cur, &cleanup_peer)
                    {
                        g.remove(&cleanup_scope);
                    }
                });
                (connected, false)
            }
        };

        if let Some((code, _expires)) = peer.pending_snapshot() {
            let opts = RpcCallOptions {
                deadline_ms: timeout.as_millis() as u64,
                ..Default::default()
            };
            match peer
                .rpc
                .unary::<GetApprovalStatusRequest, GetApprovalStatusResponse>(
                    METHOD_DEVICE_ACCESS_GET_APPROVAL_STATUS,
                    &GetApprovalStatusRequest {},
                    opts,
                )
                .await
            {
                Ok(resp) => match ApprovalState::try_from(resp.state) {
                    Ok(ApprovalState::Pending) => {
                        peer.set_pending(Some((code.clone(), resp.expires_at_ms)));
                        return PrepareOutcome::Pending {
                            code,
                            expires_at_ms: resp.expires_at_ms,
                        };
                    }
                    Ok(ApprovalState::Approved) => {
                        peer.set_pending(None);
                    }
                    Ok(ApprovalState::Denied) => {
                        remote_computers.evict_peer(&scope, &peer).await;
                        return PrepareOutcome::Error("device_revoked");
                    }
                    _ => {
                        remote_computers.evict_peer(&scope, &peer).await;
                        return PrepareOutcome::Error("failed");
                    }
                },
                Err(_) => {
                    remote_computers.evict_peer(&scope, &peer).await;
                    if was_cached && attempt == 0 {
                        continue;
                    }
                    return PrepareOutcome::Error("failed");
                }
            }
        }

        if !link_still_current(&state.state_dir, &link) {
            remote_computers.evict_peer(&scope, &peer).await;
            return PrepareOutcome::Error("link_changed");
        }

        let opts = RpcCallOptions {
            deadline_ms: timeout.as_millis() as u64,
            ..Default::default()
        };
        match peer
            .rpc
            .unary::<GetRemoteStatusRequest, GetRemoteStatusResponse>(
                METHOD_REMOTE_COMPUTER_TARGET_STATUS,
                &GetRemoteStatusRequest {},
                opts,
            )
            .await
        {
            Ok(status) => {
                return PrepareOutcome::Ready(Box::new(ReadyRemotePeer {
                    scope,
                    peer,
                    status,
                    source_id: source_env.id.clone(),
                    source_generation: source_gen.clone(),
                    target_generation: target.generation.clone(),
                }));
            }
            Err(RpcError::Status { status, .. }) if status == StatusCode::Unimplemented as i32 => {
                remote_computers.evict_peer(&scope, &peer).await;
                return PrepareOutcome::Error("update_daemon");
            }
            Err(RpcError::Status {
                status,
                domain_code,
                ..
            }) if status == StatusCode::Unauthenticated as i32
                || status == StatusCode::PermissionDenied as i32
                || domain_code == DOMAIN_CODE_SESSION_REQUIRED
                || domain_code == DOMAIN_CODE_DEVICE_REVOKED =>
            {
                remote_computers.evict_peer(&scope, &peer).await;
                return PrepareOutcome::Error("device_revoked");
            }
            Err(_) => {
                remote_computers.evict_peer(&scope, &peer).await;
                if was_cached && attempt == 0 {
                    continue;
                }
                return PrepareOutcome::Error("computer_offline");
            }
        }
    }

    PrepareOutcome::Error("failed")
}

fn catalog_to_remote(resp: GetCatalogResponse) -> RemoteWorkbenchCatalog {
    RemoteWorkbenchCatalog {
        environment_id: resp.environment_id,
        name: resp.name,
        targets: resp
            .targets
            .into_iter()
            .map(|t| RemoteWorkbenchTarget {
                id: t.id,
                name: t.name,
                socket_path: t.socket_path,
                status: t.status,
                spaces: t
                    .spaces
                    .into_iter()
                    .map(|s| RemoteWorkbenchSpace {
                        id: s.id,
                        name: s.name,
                        checkout_directory: s.checkout_directory,
                        tabs: s
                            .tabs
                            .into_iter()
                            .map(|tab| RemoteWorkbenchTab {
                                id: tab.id,
                                name: tab.name,
                                panes: tab
                                    .panes
                                    .into_iter()
                                    .map(|p| RemoteWorkbenchPane {
                                        id: p.id,
                                        name: p.name,
                                        terminal_address: p.terminal_address,
                                    })
                                    .collect(),
                            })
                            .collect(),
                    })
                    .collect(),
                terminals: t
                    .terminals
                    .into_iter()
                    .map(|term| RemoteWorkbenchTerminal {
                        address: term.address,
                        name: term.name,
                        title: term.title,
                        state: term.state,
                    })
                    .collect(),
            })
            .collect(),
    }
}

fn remote_write_disabled_trailer() -> Trailer {
    Trailer::error(
        StatusCode::PermissionDenied,
        DOMAIN_CODE_REMOTE_WRITE_DISABLED,
        "Cross-Computer writes are disabled on this Computer.",
    )
}

fn agent_ref_to_remote(r: AgentTerminalRef) -> RemoteWorkbenchTerminalRef {
    RemoteWorkbenchTerminalRef {
        environment_id: r.environment_id,
        core_id: r.core_id,
        address: r.address,
    }
}

fn remote_ref_to_agent(r: RemoteWorkbenchTerminalRef) -> AgentTerminalRef {
    AgentTerminalRef {
        environment_id: r.environment_id,
        core_id: r.core_id,
        address: r.address,
    }
}

fn remote_ref_to_terminal(r: RemoteWorkbenchTerminalRef) -> TerminalRef {
    TerminalRef {
        environment_id: r.environment_id,
        core_id: r.core_id,
        address: r.address,
    }
}

fn agent_request_to_remote(req: AgentRequest) -> RemoteAgentRequest {
    RemoteAgentRequest {
        reference: req.reference.map(agent_ref_to_remote),
        created_at: req.created_at,
        turn: req.turn,
        blocked_at: req.blocked_at,
    }
}

fn remote_request_to_agent(req: RemoteAgentRequest) -> AgentRequest {
    AgentRequest {
        reference: req.reference.map(remote_ref_to_agent),
        created_at: req.created_at,
        turn: req.turn,
        blocked_at: req.blocked_at,
    }
}

fn agent_entry_to_remote(entry: AgentEntry) -> RemoteAgentEntry {
    RemoteAgentEntry {
        reference: entry.reference.map(agent_ref_to_remote),
        has_created_at: entry.has_created_at,
        created_at: entry.created_at,
        group: entry.group,
        state: entry.state,
        title: entry.title,
        agent: entry.agent,
        kind: entry.kind,
        has_message: entry.has_message,
        message: entry.message,
        has_progress: entry.has_progress,
        progress: entry.progress,
        has_since: entry.has_since,
        since: entry.since,
        turn: entry.turn,
        parent: entry.parent.map(agent_ref_to_remote),
        detached: entry.detached,
        cwd: entry.cwd,
        request: entry.request.map(agent_request_to_remote),
        pinned: entry.pinned,
    }
}

fn wait_agent_resp_to_target(resp: WaitAgentResponse) -> WaitTargetAgentResponse {
    WaitTargetAgentResponse {
        kind: resp.kind,
        entry: resp.entry.map(agent_entry_to_remote),
        error_code: resp.error_code,
    }
}

fn map_remote_call_rpc_error(err: &RpcError) -> &'static str {
    match err {
        RpcError::Status { domain_code, .. }
            if domain_code == DOMAIN_CODE_REMOTE_WRITE_DISABLED =>
        {
            "remote_write_disabled"
        }
        RpcError::Status {
            status,
            domain_code,
            ..
        } if *status == StatusCode::Unauthenticated as i32
            || *status == StatusCode::PermissionDenied as i32
            || domain_code == DOMAIN_CODE_SESSION_REQUIRED
            || domain_code == DOMAIN_CODE_DEVICE_REVOKED =>
        {
            "device_revoked"
        }
        RpcError::Status { status, .. } if *status == StatusCode::Unimplemented as i32 => {
            "update_daemon"
        }
        _ => "failed",
    }
}

/// Returns a structured peer error code for an in-flight write RPC failure if the target explicitly
/// refused before executing (`remote_write_disabled`, `device_revoked`, `update_daemon`), or `None`
/// when the transport dropped/timed out and the write outcome is unknown.
fn classify_inflight_write_error(err: &RpcError) -> Option<&'static str> {
    match map_remote_call_rpc_error(err) {
        "failed" => None,
        specific => Some(specific),
    }
}

fn classify_remote_update_rpc_error(err: &RpcError) -> (&'static str, bool) {
    match err {
        RpcError::Status { domain_code, .. }
            if domain_code == DOMAIN_CODE_REMOTE_WRITE_DISABLED =>
        {
            ("remote_write_disabled", false)
        }
        RpcError::Status { domain_code, .. } if domain_code == DOMAIN_CODE_LINK_CHANGED => {
            ("link_changed", true)
        }
        RpcError::Status {
            status,
            domain_code,
            ..
        } if domain_code == DOMAIN_CODE_UPDATE_UNAVAILABLE
            || *status == StatusCode::Unimplemented as i32
            || *status == StatusCode::NotFound as i32 =>
        {
            ("update_unavailable", false)
        }
        RpcError::Status {
            status,
            domain_code,
            ..
        } if *status == StatusCode::Unauthenticated as i32
            || *status == StatusCode::PermissionDenied as i32
            || domain_code == DOMAIN_CODE_SESSION_REQUIRED
            || domain_code == DOMAIN_CODE_DEVICE_REVOKED =>
        {
            ("device_revoked", true)
        }
        _ => ("unconfirmed", true),
    }
}

/// Revalidates both enrolled Computer identities against the Account link on Service,
/// matching `apps/host-daemon/src/remote-computer-access.ts#checkRemoteComputerLink`.
async fn check_remote_computer_link(
    state: &DaemonRpcState,
    target_generation: &str,
    source_computer_id: &str,
    source_generation: &str,
    source_public_key: &[u8; POINT_SIZE],
) -> Result<LinkedEnvironmentSnapshot, Trailer> {
    let link_changed_err = || {
        Trailer::error(
            StatusCode::FailedPrecondition,
            DOMAIN_CODE_LINK_CHANGED,
            "The Computer's account link changed.",
        )
    };

    let Some(link) = read_environment_snapshot(&state.state_dir)
        .ok()
        .flatten()
        .filter(|s| s.unlinked_at.is_none())
    else {
        return Err(link_changed_err());
    };
    if source_computer_id == link.environment_id {
        return Err(link_changed_err());
    }
    let Some(local_public_key) = state.access.environment_public_key_b64u() else {
        return Err(link_changed_err());
    };
    let source_public_key_b64u = URL_SAFE_NO_PAD.encode(source_public_key);

    let Ok(service_origin) = ServiceOrigin::parse(&link.service_origin) else {
        return Err(link_changed_err());
    };
    let Ok(client) = ServiceClient::with_timeout(service_origin, Duration::from_secs(4)) else {
        return Err(link_changed_err());
    };

    let dest_req = EnvironmentLinkStatusRequest {
        environment_id: link.environment_id.clone(),
        account_id: link.account_id.clone(),
        include_active: Some(true),
        public_key: Some(local_public_key),
    };
    let src_req = EnvironmentLinkStatusRequest {
        environment_id: source_computer_id.to_owned(),
        account_id: link.account_id.clone(),
        include_active: Some(true),
        public_key: Some(source_public_key_b64u),
    };

    let (dest_res, src_res) = tokio::join!(
        client.environment_link_status(&dest_req),
        client.environment_link_status(&src_req),
    );
    let (Ok(dest), Ok(src)) = (dest_res, src_res) else {
        return Err(link_changed_err());
    };

    let dest_ok = dest.linked
        && dest.active == Some(true)
        && dest.key_matches == Some(true)
        && dest.generation.as_deref() == Some(target_generation);
    let src_ok = src.linked
        && src.active == Some(true)
        && src.key_matches == Some(true)
        && src.generation.as_deref() == Some(source_generation);

    if dest_ok && src_ok && link_still_current(&state.state_dir, &link) {
        Ok(link)
    } else {
        Err(link_changed_err())
    }
}

/// Registers Local-owner-only `RemoteComputerService` handlers (`ConnectRemoteComputer`,
/// `ListRemoteDevices`, `CallRemoteWorkbench`). Refuses Relay callers with `owner_only`.
pub fn register_remote_computer_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    // RemoteComputerService/ConnectRemoteComputer
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_REMOTE_COMPUTER_CONNECT, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_owner_access()?;
                let req = ConnectRemoteComputerRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid ConnectRemoteComputerRequest: {err}"),
                    )
                })?;
                let Some(target) = req.target else {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Missing RemoteComputerTarget.",
                    ));
                };
                let resp = match prepare_peer(&state, &target, PREPARE_TIMEOUT).await {
                    PrepareOutcome::Ready(ready) => ConnectRemoteComputerResponse {
                        outcome: RemoteComputerOutcome::Connected as i32,
                        version: ready.status.app_version,
                        features: ready.status.features,
                        allow_remote_writes: ready.status.allow_remote_writes,
                        local_allow_remote_writes: state.allow_remote_writes,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: String::new(),
                    },
                    PrepareOutcome::Pending {
                        code,
                        expires_at_ms,
                    } => ConnectRemoteComputerResponse {
                        outcome: RemoteComputerOutcome::Pending as i32,
                        version: String::new(),
                        features: Vec::new(),
                        allow_remote_writes: false,
                        local_allow_remote_writes: state.allow_remote_writes,
                        verification_code: code,
                        pending_expires_at_ms: expires_at_ms,
                        error_code: String::new(),
                    },
                    PrepareOutcome::Error(code) => ConnectRemoteComputerResponse {
                        outcome: RemoteComputerOutcome::Error as i32,
                        version: String::new(),
                        features: Vec::new(),
                        allow_remote_writes: false,
                        local_allow_remote_writes: state.allow_remote_writes,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: code.to_owned(),
                    },
                };
                Ok(resp.encode_to_vec())
            }
        });
    }

    // RemoteComputerService/ListRemoteDevices
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_REMOTE_COMPUTER_LIST_DEVICES, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_owner_access()?;
                let req = ListRemoteDevicesRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid ListRemoteDevicesRequest: {err}"),
                    )
                })?;
                let Some(target) = req.target else {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Missing RemoteComputerTarget.",
                    ));
                };
                let resp = match prepare_peer(&state, &target, PREPARE_TIMEOUT).await {
                    PrepareOutcome::Ready(ready) => {
                        let opts = RpcCallOptions {
                            deadline_ms: RPC_TIMEOUT.as_millis() as u64,
                            ..Default::default()
                        };
                        match ready
                            .peer
                            .rpc
                            .unary::<ListDevicesRequest, ListDevicesResponse>(
                                METHOD_DEVICE_ACCESS_LIST_DEVICES,
                                &ListDevicesRequest {},
                                opts,
                            )
                            .await
                        {
                            Ok(list) => ListRemoteDevicesResponse {
                                outcome: RemoteComputerOutcome::Devices as i32,
                                current_device_id: list.current_device_id,
                                policy: list.policy,
                                devices: list.devices,
                                approvals: list.approvals,
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: String::new(),
                            },
                            Err(err) => {
                                let code = map_remote_call_rpc_error(&err);
                                manager_for_state_dir(&state.state_dir)
                                    .evict_peer(&ready.scope, &ready.peer)
                                    .await;
                                ListRemoteDevicesResponse {
                                    outcome: RemoteComputerOutcome::Error as i32,
                                    current_device_id: String::new(),
                                    policy: String::new(),
                                    devices: Vec::new(),
                                    approvals: Vec::new(),
                                    verification_code: String::new(),
                                    pending_expires_at_ms: 0,
                                    error_code: code.to_owned(),
                                }
                            }
                        }
                    }
                    PrepareOutcome::Pending {
                        code,
                        expires_at_ms,
                    } => ListRemoteDevicesResponse {
                        outcome: RemoteComputerOutcome::Pending as i32,
                        current_device_id: String::new(),
                        policy: String::new(),
                        devices: Vec::new(),
                        approvals: Vec::new(),
                        verification_code: code,
                        pending_expires_at_ms: expires_at_ms,
                        error_code: String::new(),
                    },
                    PrepareOutcome::Error(code) => ListRemoteDevicesResponse {
                        outcome: RemoteComputerOutcome::Error as i32,
                        current_device_id: String::new(),
                        policy: String::new(),
                        devices: Vec::new(),
                        approvals: Vec::new(),
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: code.to_owned(),
                    },
                };
                Ok(resp.encode_to_vec())
            }
        });
    }

    // RemoteComputerService/CallRemoteWorkbench
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_REMOTE_COMPUTER_WORKBENCH, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_owner_access()?;
                let req = CallRemoteWorkbenchRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid CallRemoteWorkbenchRequest: {err}"),
                    )
                })?;
                let Some(target) = req.target else {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Missing RemoteComputerTarget.",
                    ));
                };
                let Some(operation) = req.operation else {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Missing remote workbench operation.",
                    ));
                };
                let resp = match prepare_peer(&state, &target, PREPARE_TIMEOUT).await {
                    PrepareOutcome::Ready(ready) => {
                        let opts = RpcCallOptions {
                            deadline_ms: RPC_TIMEOUT.as_millis() as u64,
                            ..Default::default()
                        };
                        match operation {
                            WorkbenchOp::Catalog(_) => {
                                match ready
                                    .peer
                                    .rpc
                                    .unary::<
                                        GetRemoteWorkbenchCatalogRequest,
                                        GetRemoteWorkbenchCatalogResponse,
                                    >(
                                        METHOD_REMOTE_COMPUTER_TARGET_CATALOG,
                                        &GetRemoteWorkbenchCatalogRequest {},
                                        opts,
                                    )
                                    .await
                                {
                                    Ok(cat) => CallRemoteWorkbenchResponse {
                                        outcome: RemoteComputerOutcome::Catalog as i32,
                                        catalog: cat.catalog,
                                        screen: None,
                                        unavailable_reason: String::new(),
                                        verification_code: String::new(),
                                        pending_expires_at_ms: 0,
                                        error_code: String::new(),
                                    },
                                    Err(err) => {
                                        let code = map_remote_call_rpc_error(&err);
                                        manager_for_state_dir(&state.state_dir)
                                            .evict_peer(&ready.scope, &ready.peer)
                                            .await;
                                        CallRemoteWorkbenchResponse {
                                            outcome: RemoteComputerOutcome::Error as i32,
                                            catalog: None,
                                            screen: None,
                                            unavailable_reason: String::new(),
                                            verification_code: String::new(),
                                            pending_expires_at_ms: 0,
                                            error_code: code.to_owned(),
                                        }
                                    }
                                }
                            }
                            WorkbenchOp::Screen(query) => {
                                let screen_req = ReadRemoteWorkbenchScreenRequest {
                                    reference: query.reference,
                                    lines: query.lines,
                                };
                                match ready
                                    .peer
                                    .rpc
                                    .unary::<
                                        ReadRemoteWorkbenchScreenRequest,
                                        ReadRemoteWorkbenchScreenResponse,
                                    >(
                                        METHOD_REMOTE_COMPUTER_TARGET_SCREEN,
                                        &screen_req,
                                        opts,
                                    )
                                    .await
                                {
                                    Ok(screen) => CallRemoteWorkbenchResponse {
                                        outcome: RemoteComputerOutcome::Screen as i32,
                                        catalog: None,
                                        screen: Some(RemoteWorkbenchScreen { text: screen.text }),
                                        unavailable_reason: String::new(),
                                        verification_code: String::new(),
                                        pending_expires_at_ms: 0,
                                        error_code: String::new(),
                                    },
                                    Err(RpcError::Status {
                                        domain_code,
                                        status,
                                        ..
                                    }) if domain_code == DOMAIN_CODE_CORE_UNAVAILABLE
                                        || status == StatusCode::Unavailable as i32 =>
                                    {
                                        CallRemoteWorkbenchResponse {
                                            outcome: RemoteComputerOutcome::Unavailable as i32,
                                            catalog: None,
                                            screen: None,
                                            unavailable_reason: DOMAIN_CODE_CORE_UNAVAILABLE
                                                .to_owned(),
                                            verification_code: String::new(),
                                            pending_expires_at_ms: 0,
                                            error_code: String::new(),
                                        }
                                    }
                                    Err(RpcError::Status {
                                        domain_code,
                                        status,
                                        ..
                                    }) if domain_code == DOMAIN_CODE_TERMINAL_UNAVAILABLE
                                        || status == StatusCode::NotFound as i32 =>
                                    {
                                        CallRemoteWorkbenchResponse {
                                            outcome: RemoteComputerOutcome::Unavailable as i32,
                                            catalog: None,
                                            screen: None,
                                            unavailable_reason: DOMAIN_CODE_TERMINAL_UNAVAILABLE
                                                .to_owned(),
                                            verification_code: String::new(),
                                            pending_expires_at_ms: 0,
                                            error_code: String::new(),
                                        }
                                    }
                                    Err(err) => {
                                        let code = map_remote_call_rpc_error(&err);
                                        manager_for_state_dir(&state.state_dir)
                                            .evict_peer(&ready.scope, &ready.peer)
                                            .await;
                                        CallRemoteWorkbenchResponse {
                                            outcome: RemoteComputerOutcome::Error as i32,
                                            catalog: None,
                                            screen: None,
                                            unavailable_reason: String::new(),
                                            verification_code: String::new(),
                                            pending_expires_at_ms: 0,
                                            error_code: code.to_owned(),
                                        }
                                    }
                                }
                            }
                        }
                    }
                    PrepareOutcome::Pending {
                        code,
                        expires_at_ms,
                    } => CallRemoteWorkbenchResponse {
                        outcome: RemoteComputerOutcome::Pending as i32,
                        catalog: None,
                        screen: None,
                        unavailable_reason: String::new(),
                        verification_code: code,
                        pending_expires_at_ms: expires_at_ms,
                        error_code: String::new(),
                    },
                    PrepareOutcome::Error(code) => CallRemoteWorkbenchResponse {
                        outcome: RemoteComputerOutcome::Error as i32,
                        catalog: None,
                        screen: None,
                        unavailable_reason: String::new(),
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: code.to_owned(),
                    },
                };
                Ok(resp.encode_to_vec())
            }
        });
    }

    // RemoteComputerService/ListRemoteAgents
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_REMOTE_COMPUTER_LIST_AGENTS, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_owner_access()?;
                let req = ListRemoteAgentsRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid ListRemoteAgentsRequest: {err}"),
                    )
                })?;
                let Some(target) = req.target else {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Missing RemoteComputerTarget.",
                    ));
                };
                let resp = match prepare_peer(&state, &target, PREPARE_TIMEOUT).await {
                    PrepareOutcome::Ready(ready) => {
                        let opts = RpcCallOptions {
                            deadline_ms: RPC_TIMEOUT.as_millis() as u64,
                            ..Default::default()
                        };
                        match ready
                            .peer
                            .rpc
                            .unary::<ListTargetAgentsRequest, ListTargetAgentsResponse>(
                                METHOD_REMOTE_COMPUTER_TARGET_LIST_AGENTS,
                                &ListTargetAgentsRequest {},
                                opts,
                            )
                            .await
                        {
                            Ok(listed) => ListRemoteAgentsResponse {
                                outcome: RemoteComputerOutcome::Agents as i32,
                                entries: listed.entries,
                                agent_error_code: listed.error_code,
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: String::new(),
                            },
                            Err(err) => {
                                let code = map_remote_call_rpc_error(&err);
                                manager_for_state_dir(&state.state_dir)
                                    .evict_peer(&ready.scope, &ready.peer)
                                    .await;
                                ListRemoteAgentsResponse {
                                    outcome: RemoteComputerOutcome::Error as i32,
                                    entries: Vec::new(),
                                    agent_error_code: String::new(),
                                    verification_code: String::new(),
                                    pending_expires_at_ms: 0,
                                    error_code: code.to_owned(),
                                }
                            }
                        }
                    }
                    PrepareOutcome::Pending {
                        code,
                        expires_at_ms,
                    } => ListRemoteAgentsResponse {
                        outcome: RemoteComputerOutcome::Pending as i32,
                        entries: Vec::new(),
                        agent_error_code: String::new(),
                        verification_code: code,
                        pending_expires_at_ms: expires_at_ms,
                        error_code: String::new(),
                    },
                    PrepareOutcome::Error(code) => ListRemoteAgentsResponse {
                        outcome: RemoteComputerOutcome::Error as i32,
                        entries: Vec::new(),
                        agent_error_code: String::new(),
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: code.to_owned(),
                    },
                };
                Ok(resp.encode_to_vec())
            }
        });
    }

    // RemoteComputerService/WaitRemoteAgent (server-streaming)
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle(
            METHOD_REMOTE_COMPUTER_WAIT_AGENT,
            Arc::new(move |req_reader, resp_writer, ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                Box::pin(async move {
                    caller.require_owner_access()?;
                    let Some(body) = req_reader
                        .recv_bytes()
                        .await
                        .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))?
                    else {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "Missing WaitRemoteAgentRequest.",
                        ));
                    };
                    let req = WaitRemoteAgentRequest::decode(body.as_slice()).map_err(|err| {
                        Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            format!("Invalid WaitRemoteAgentRequest: {err}"),
                        )
                    })?;
                    let Some(target) = req.target else {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "Missing RemoteComputerTarget.",
                        ));
                    };
                    let Some(reference) = req.reference else {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "Missing agent terminal reference.",
                        ));
                    };
                    if req.timeout_ms == 0 || req.timeout_ms > MAX_AGENT_WAIT_MS {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "timeout_ms must be between 1 and 3600000.",
                        ));
                    }

                    let ready = match prepare_peer(&state, &target, PREPARE_TIMEOUT).await {
                        PrepareOutcome::Ready(ready) => ready,
                        PrepareOutcome::Pending {
                            code,
                            expires_at_ms,
                        } => {
                            let _ = resp_writer
                                .send(&WaitRemoteAgentResponse {
                                    outcome: RemoteComputerOutcome::Pending as i32,
                                    event_kind: 0,
                                    entry: None,
                                    agent_error_code: String::new(),
                                    verification_code: code,
                                    pending_expires_at_ms: expires_at_ms,
                                    error_code: String::new(),
                                })
                                .await;
                            return Ok(());
                        }
                        PrepareOutcome::Error(code) => {
                            let _ = resp_writer
                                .send(&WaitRemoteAgentResponse {
                                    outcome: RemoteComputerOutcome::Error as i32,
                                    event_kind: 0,
                                    entry: None,
                                    agent_error_code: String::new(),
                                    verification_code: String::new(),
                                    pending_expires_at_ms: 0,
                                    error_code: code.to_owned(),
                                })
                                .await;
                            return Ok(());
                        }
                    };

                    let target_req = WaitTargetAgentRequest {
                        reference: Some(reference),
                        has_created_at: req.has_created_at,
                        created_at: req.created_at,
                        timeout_ms: req.timeout_ms,
                    };
                    // Allow full wait timeout plus relay/network headroom (never cap at unary 12s).
                    let stream_opts = RpcCallOptions {
                        deadline_ms: req.timeout_ms.saturating_add(25_000),
                        ..Default::default()
                    };
                    let mut remote_stream = match ready
                        .peer
                        .rpc
                        .server_stream_bytes(
                            METHOD_REMOTE_COMPUTER_TARGET_WAIT_AGENT,
                            target_req.encode_to_vec(),
                            stream_opts,
                        )
                        .await
                    {
                        Ok(stream) => stream,
                        Err(err) => {
                            let code = map_remote_call_rpc_error(&err);
                            manager_for_state_dir(&state.state_dir)
                                .evict_peer(&ready.scope, &ready.peer)
                                .await;
                            let _ = resp_writer
                                .send(&WaitRemoteAgentResponse {
                                    outcome: RemoteComputerOutcome::Error as i32,
                                    event_kind: 0,
                                    entry: None,
                                    agent_error_code: String::new(),
                                    verification_code: String::new(),
                                    pending_expires_at_ms: 0,
                                    error_code: code.to_owned(),
                                })
                                .await;
                            return Ok(());
                        }
                    };

                    loop {
                        let next = tokio::select! {
                            msg = remote_stream.recv_response::<WaitTargetAgentResponse>() => msg,
                            _ = ctx.cancelled() => {
                                remote_stream.cancel();
                                return Ok(());
                            }
                        };
                        match next {
                            Ok(Some(ev)) => {
                                let is_terminal = ev.kind != RemoteAgentWaitEventKind::Agent as i32;
                                let out = WaitRemoteAgentResponse {
                                    outcome: RemoteComputerOutcome::AgentEvent as i32,
                                    event_kind: ev.kind,
                                    entry: ev.entry,
                                    agent_error_code: ev.error_code,
                                    verification_code: String::new(),
                                    pending_expires_at_ms: 0,
                                    error_code: String::new(),
                                };
                                if resp_writer.send(&out).await.is_err() {
                                    remote_stream.cancel();
                                    return Ok(());
                                }
                                if is_terminal {
                                    return Ok(());
                                }
                            }
                            Ok(None) => {
                                manager_for_state_dir(&state.state_dir)
                                    .evict_peer(&ready.scope, &ready.peer)
                                    .await;
                                let _ = resp_writer
                                    .send(&WaitRemoteAgentResponse {
                                        outcome: RemoteComputerOutcome::Error as i32,
                                        event_kind: 0,
                                        entry: None,
                                        agent_error_code: String::new(),
                                        verification_code: String::new(),
                                        pending_expires_at_ms: 0,
                                        error_code: "failed".to_owned(),
                                    })
                                    .await;
                                return Ok(());
                            }
                            Err(err) => {
                                let code = map_remote_call_rpc_error(&err);
                                manager_for_state_dir(&state.state_dir)
                                    .evict_peer(&ready.scope, &ready.peer)
                                    .await;
                                let _ = resp_writer
                                    .send(&WaitRemoteAgentResponse {
                                        outcome: RemoteComputerOutcome::Error as i32,
                                        event_kind: 0,
                                        entry: None,
                                        agent_error_code: String::new(),
                                        verification_code: String::new(),
                                        pending_expires_at_ms: 0,
                                        error_code: code.to_owned(),
                                    })
                                    .await;
                                return Ok(());
                            }
                        }
                    }
                })
            }),
        );
    }

    // RemoteComputerService/ReplyRemoteAgent
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_REMOTE_COMPUTER_REPLY_AGENT, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let peer = caller.require_owner_peer()?.clone();
                let req = ReplyRemoteAgentRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid ReplyRemoteAgentRequest: {err}"),
                    )
                })?;
                let Some(target) = req.target else {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Missing RemoteComputerTarget.",
                    ));
                };
                let Some(agent_req) = req.request else {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Missing RemoteAgentRequest.",
                    ));
                };
                if !state.allow_remote_writes {
                    return Ok(ReplyRemoteAgentResponse {
                        outcome: RemoteComputerOutcome::Error as i32,
                        status: String::new(),
                        agent: None,
                        agent_error_code: String::new(),
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: DOMAIN_CODE_REMOTE_WRITE_DISABLED.to_owned(),
                    }
                    .encode_to_vec());
                }
                let target_label = agent_req
                    .reference
                    .as_ref()
                    .map(|r| format!("{} / {} / {}", r.environment_id, r.core_id, r.address))
                    .unwrap_or_else(|| target.computer_id.clone());
                let facts = OperationApprovalFacts {
                    action: "Reply to agent".to_owned(),
                    target: target_label,
                };
                let input_kind = req.input_kind;
                let input_value = req.input_value;
                let immediate_state = Arc::clone(&state);
                let immediate_target = target.clone();
                let immediate_req = agent_req.clone();
                let immediate_value = input_value.clone();
                let deferred_state = Arc::clone(&state);
                let resp = state
                    .operation_approvals
                    .admit(
                        &peer,
                        facts,
                        move || async move {
                            execute_reply_remote_agent(
                                &immediate_state,
                                &immediate_target,
                                immediate_req,
                                input_kind,
                                immediate_value,
                            )
                            .await
                        },
                        move || async move {
                            let res = execute_reply_remote_agent(
                                &deferred_state,
                                &target,
                                agent_req,
                                input_kind,
                                input_value,
                            )
                            .await;
                            if res.status == "sent" {
                                ApprovalExecutionOutcome::Succeeded
                            } else if res.agent_error_code == "outcome_unknown" {
                                ApprovalExecutionOutcome::OutcomeUnknown
                            } else {
                                ApprovalExecutionOutcome::Unavailable
                            }
                        },
                    )
                    .await
                    .map_err(|err| err.into_trailer())?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    // RemoteComputerService/StopRemoteAgent
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_REMOTE_COMPUTER_STOP_AGENT, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let peer = caller.require_owner_peer()?.clone();
                let req = StopRemoteAgentRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid StopRemoteAgentRequest: {err}"),
                    )
                })?;
                let Some(target) = req.target.clone() else {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Missing RemoteComputerTarget.",
                    ));
                };
                let Some(reference) = req.reference.clone() else {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Missing agent terminal reference.",
                    ));
                };
                if !state.allow_remote_writes {
                    return Ok(StopRemoteAgentResponse {
                        outcome: RemoteComputerOutcome::Error as i32,
                        stopped: false,
                        agent_error_code: String::new(),
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: DOMAIN_CODE_REMOTE_WRITE_DISABLED.to_owned(),
                    }
                    .encode_to_vec());
                }
                let facts = OperationApprovalFacts {
                    action: "Stop agent".to_owned(),
                    target: format!(
                        "{} / {} / {}",
                        reference.environment_id, reference.core_id, reference.address
                    ),
                };
                let target_req = StopTargetAgentRequest {
                    reference: Some(reference),
                    has_created_at: req.has_created_at,
                    created_at: req.created_at,
                    turn: req.turn,
                    state: req.state,
                    has_since: req.has_since,
                    since: req.since,
                };
                let immediate_state = Arc::clone(&state);
                let immediate_target = target.clone();
                let immediate_req = target_req.clone();
                let deferred_state = Arc::clone(&state);
                let resp = state
                    .operation_approvals
                    .admit(
                        &peer,
                        facts,
                        move || async move {
                            execute_stop_remote_agent(
                                &immediate_state,
                                &immediate_target,
                                immediate_req,
                            )
                            .await
                        },
                        move || async move {
                            let res =
                                execute_stop_remote_agent(&deferred_state, &target, target_req)
                                    .await;
                            if res.stopped {
                                ApprovalExecutionOutcome::Succeeded
                            } else if res.agent_error_code == "outcome_unknown" {
                                ApprovalExecutionOutcome::OutcomeUnknown
                            } else {
                                ApprovalExecutionOutcome::Unavailable
                            }
                        },
                    )
                    .await
                    .map_err(|err| err.into_trailer())?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    // RemoteComputerService/SendRemoteTerminalInput
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(
            METHOD_REMOTE_COMPUTER_SEND_TERMINAL_INPUT,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                async move {
                    let peer = caller.require_owner_peer()?.clone();
                    let req =
                        SendRemoteTerminalInputRequest::decode(body.as_slice()).map_err(|err| {
                            Trailer::error(
                                StatusCode::InvalidArgument,
                                DOMAIN_CODE_INVALID_REQUEST,
                                format!("Invalid SendRemoteTerminalInputRequest: {err}"),
                            )
                        })?;
                    let Some(target) = req.target else {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "Missing RemoteComputerTarget.",
                        ));
                    };
                    let Some(reference) = req.reference else {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "Missing terminal reference.",
                        ));
                    };
                    if req.data.is_empty() || req.data.len() > MAX_TERMINAL_INPUT_CHUNK_BYTES {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "Input must be nonempty and within the terminal write limit.",
                        ));
                    }
                    if reference.environment_id != target.computer_id {
                        return Ok(SendRemoteTerminalInputResponse {
                            outcome: RemoteComputerOutcome::TerminalSent as i32,
                            accepted: false,
                            terminal_error_code: "terminal_unavailable".to_owned(),
                            verification_code: String::new(),
                            pending_expires_at_ms: 0,
                            error_code: String::new(),
                        }
                        .encode_to_vec());
                    }
                    if !state.allow_remote_writes {
                        return Ok(SendRemoteTerminalInputResponse {
                            outcome: RemoteComputerOutcome::Error as i32,
                            accepted: false,
                            terminal_error_code: String::new(),
                            verification_code: String::new(),
                            pending_expires_at_ms: 0,
                            error_code: DOMAIN_CODE_REMOTE_WRITE_DISABLED.to_owned(),
                        }
                        .encode_to_vec());
                    }
                    let facts = OperationApprovalFacts {
                        action: "terminal send".to_owned(),
                        target: format!(
                            "{}/{}/{}",
                            reference.environment_id, reference.core_id, reference.address
                        ),
                    };
                    let data = req.data;
                    let immediate_state = Arc::clone(&state);
                    let immediate_target = target.clone();
                    let immediate_ref = reference.clone();
                    let immediate_data = data.clone();
                    let deferred_state = Arc::clone(&state);
                    let resp = state
                        .operation_approvals
                        .admit(
                            &peer,
                            facts,
                            move || async move {
                                execute_send_remote_terminal_input(
                                    &immediate_state,
                                    &immediate_target,
                                    immediate_ref,
                                    immediate_data,
                                )
                                .await
                            },
                            move || async move {
                                let res = execute_send_remote_terminal_input(
                                    &deferred_state,
                                    &target,
                                    reference,
                                    data,
                                )
                                .await;
                                if res.accepted {
                                    ApprovalExecutionOutcome::Succeeded
                                } else if res.terminal_error_code == "outcome_unknown" {
                                    ApprovalExecutionOutcome::OutcomeUnknown
                                } else {
                                    ApprovalExecutionOutcome::Unavailable
                                }
                            },
                        )
                        .await
                        .map_err(|err| err.into_trailer())?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    // RemoteComputerService/ExecRemoteTerminalProgram
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(
            METHOD_REMOTE_COMPUTER_EXEC_TERMINAL_PROGRAM,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                async move {
                    let peer = caller.require_owner_peer()?.clone();
                    let req = ExecRemoteTerminalProgramRequest::decode(body.as_slice()).map_err(
                        |err| {
                            Trailer::error(
                                StatusCode::InvalidArgument,
                                DOMAIN_CODE_INVALID_REQUEST,
                                format!("Invalid ExecRemoteTerminalProgramRequest: {err}"),
                            )
                        },
                    )?;
                    let Some(target) = req.target else {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "Missing RemoteComputerTarget.",
                        ));
                    };
                    let Some(reference) = req.reference else {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "Missing terminal reference.",
                        ));
                    };
                    if req.argv.is_empty() {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "Program argv must be nonempty.",
                        ));
                    }
                    if reference.environment_id != target.computer_id {
                        return Ok(ExecRemoteTerminalProgramResponse {
                            outcome: RemoteComputerOutcome::TerminalExecuted as i32,
                            stdout: Vec::new(),
                            stderr: Vec::new(),
                            has_exit_code: false,
                            exit_code: 0,
                            timed_out: false,
                            truncated: false,
                            terminal_error_code: "terminal_unavailable".to_owned(),
                            verification_code: String::new(),
                            pending_expires_at_ms: 0,
                            error_code: String::new(),
                        }
                        .encode_to_vec());
                    }
                    if !state.allow_remote_writes {
                        return Ok(ExecRemoteTerminalProgramResponse {
                            outcome: RemoteComputerOutcome::Error as i32,
                            stdout: Vec::new(),
                            stderr: Vec::new(),
                            has_exit_code: false,
                            exit_code: 0,
                            timed_out: false,
                            truncated: false,
                            terminal_error_code: String::new(),
                            verification_code: String::new(),
                            pending_expires_at_ms: 0,
                            error_code: DOMAIN_CODE_REMOTE_WRITE_DISABLED.to_owned(),
                        }
                        .encode_to_vec());
                    }
                    let facts = OperationApprovalFacts {
                        action: "terminal exec".to_owned(),
                        target: format!(
                            "{}/{}/{}",
                            reference.environment_id, reference.core_id, reference.address
                        ),
                    };
                    let argv = req.argv;
                    let timeout_seconds = req.timeout_seconds;
                    let immediate_state = Arc::clone(&state);
                    let immediate_target = target.clone();
                    let immediate_ref = reference.clone();
                    let immediate_argv = argv.clone();
                    let deferred_state = Arc::clone(&state);
                    let resp = state
                        .operation_approvals
                        .admit(
                            &peer,
                            facts,
                            move || async move {
                                execute_exec_remote_terminal_program(
                                    &immediate_state,
                                    &immediate_target,
                                    immediate_ref,
                                    immediate_argv,
                                    timeout_seconds,
                                )
                                .await
                            },
                            move || async move {
                                let res = execute_exec_remote_terminal_program(
                                    &deferred_state,
                                    &target,
                                    reference,
                                    argv,
                                    timeout_seconds,
                                )
                                .await;
                                if res.outcome == RemoteComputerOutcome::TerminalExecuted as i32
                                    && res.terminal_error_code.is_empty()
                                {
                                    ApprovalExecutionOutcome::Succeeded
                                } else if res.terminal_error_code == "outcome_unknown" {
                                    ApprovalExecutionOutcome::OutcomeUnknown
                                } else {
                                    ApprovalExecutionOutcome::Unavailable
                                }
                            },
                        )
                        .await
                        .map_err(|err| err.into_trailer())?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    // RemoteComputerService/UpdateRemoteComputer
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_REMOTE_COMPUTER_UPDATE, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let peer = caller.require_owner_peer()?.clone();
                let req = UpdateRemoteComputerRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid UpdateRemoteComputerRequest: {err}"),
                    )
                })?;
                let Some(target) = req.target else {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Missing RemoteComputerTarget.",
                    ));
                };
                if !state.allow_remote_writes {
                    return Ok(UpdateRemoteComputerResponse {
                        outcome: RemoteComputerOutcome::Error as i32,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: DOMAIN_CODE_REMOTE_WRITE_DISABLED.to_owned(),
                    }
                    .encode_to_vec());
                }
                let facts = OperationApprovalFacts {
                    action: "Update Sigo".to_owned(),
                    target: target.computer_id.clone(),
                };
                let immediate_state = Arc::clone(&state);
                let immediate_target = target.clone();
                let deferred_state = Arc::clone(&state);
                let resp = state
                    .operation_approvals
                    .admit(
                        &peer,
                        facts,
                        move || async move {
                            execute_update_remote_computer(&immediate_state, &immediate_target)
                                .await
                        },
                        move || async move {
                            let res =
                                execute_update_remote_computer(&deferred_state, &target).await;
                            if res.outcome == RemoteComputerOutcome::UpdateStarted as i32 {
                                ApprovalExecutionOutcome::Succeeded
                            } else if res.error_code == "unconfirmed" {
                                ApprovalExecutionOutcome::OutcomeUnknown
                            } else {
                                ApprovalExecutionOutcome::Unavailable
                            }
                        },
                    )
                    .await
                    .map_err(|err| err.into_trailer())?;
                Ok(resp.encode_to_vec())
            }
        });
    }
}

async fn execute_update_remote_computer(
    state: &DaemonRpcState,
    target: &RemoteComputerTarget,
) -> UpdateRemoteComputerResponse {
    match prepare_peer(state, target, PREPARE_TIMEOUT).await {
        PrepareOutcome::Ready(ready) => {
            if !ready.status.allow_remote_writes {
                UpdateRemoteComputerResponse {
                    outcome: RemoteComputerOutcome::Error as i32,
                    verification_code: String::new(),
                    pending_expires_at_ms: 0,
                    error_code: DOMAIN_CODE_REMOTE_WRITE_DISABLED.to_owned(),
                }
            } else if !ready
                .status
                .features
                .iter()
                .any(|f| f == REMOTE_RUNTIME_UPDATE_FEATURE)
            {
                UpdateRemoteComputerResponse {
                    outcome: RemoteComputerOutcome::Error as i32,
                    verification_code: String::new(),
                    pending_expires_at_ms: 0,
                    error_code: DOMAIN_CODE_UPDATE_UNAVAILABLE.to_owned(),
                }
            } else {
                let target_req = ApplyRemoteUpdateRequest {
                    target_generation: ready.target_generation,
                    source_computer_id: ready.source_id,
                    source_generation: ready.source_generation,
                    admission: 1,
                };
                let opts = RpcCallOptions {
                    deadline_ms: RPC_TIMEOUT.as_millis() as u64,
                    ..Default::default()
                };
                match ready
                    .peer
                    .rpc
                    .unary::<ApplyRemoteUpdateRequest, ApplyRemoteUpdateResponse>(
                        METHOD_REMOTE_COMPUTER_TARGET_APPLY_UPDATE,
                        &target_req,
                        opts,
                    )
                    .await
                {
                    Ok(reply) if reply.started => UpdateRemoteComputerResponse {
                        outcome: RemoteComputerOutcome::UpdateStarted as i32,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: String::new(),
                    },
                    Ok(_) => UpdateRemoteComputerResponse {
                        outcome: RemoteComputerOutcome::Error as i32,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: "unconfirmed".to_owned(),
                    },
                    Err(err) => {
                        let (code, should_evict) = classify_remote_update_rpc_error(&err);
                        if should_evict {
                            manager_for_state_dir(&state.state_dir)
                                .evict_peer(&ready.scope, &ready.peer)
                                .await;
                        }
                        UpdateRemoteComputerResponse {
                            outcome: RemoteComputerOutcome::Error as i32,
                            verification_code: String::new(),
                            pending_expires_at_ms: 0,
                            error_code: code.to_owned(),
                        }
                    }
                }
            }
        }
        PrepareOutcome::Pending {
            code,
            expires_at_ms,
        } => UpdateRemoteComputerResponse {
            outcome: RemoteComputerOutcome::Pending as i32,
            verification_code: code,
            pending_expires_at_ms: expires_at_ms,
            error_code: String::new(),
        },
        PrepareOutcome::Error(code) => UpdateRemoteComputerResponse {
            outcome: RemoteComputerOutcome::Error as i32,
            verification_code: String::new(),
            pending_expires_at_ms: 0,
            error_code: code.to_owned(),
        },
    }
}

async fn execute_reply_remote_agent(
    state: &DaemonRpcState,
    target: &RemoteComputerTarget,
    agent_req: RemoteAgentRequest,
    input_kind: i32,
    input_value: String,
) -> ReplyRemoteAgentResponse {
    match prepare_peer(state, target, PREPARE_TIMEOUT).await {
        PrepareOutcome::Ready(ready) => {
            if !ready.status.allow_remote_writes {
                ReplyRemoteAgentResponse {
                    outcome: RemoteComputerOutcome::Error as i32,
                    status: String::new(),
                    agent: None,
                    agent_error_code: String::new(),
                    verification_code: String::new(),
                    pending_expires_at_ms: 0,
                    error_code: DOMAIN_CODE_REMOTE_WRITE_DISABLED.to_owned(),
                }
            } else {
                let target_req = ReplyTargetAgentRequest {
                    request: Some(agent_req),
                    input_kind,
                    input_value,
                };
                let opts = RpcCallOptions {
                    deadline_ms: 20_000,
                    ..Default::default()
                };
                match ready
                    .peer
                    .rpc
                    .unary::<ReplyTargetAgentRequest, ReplyTargetAgentResponse>(
                        METHOD_REMOTE_COMPUTER_TARGET_REPLY_AGENT,
                        &target_req,
                        opts,
                    )
                    .await
                {
                    Ok(replied) => ReplyRemoteAgentResponse {
                        outcome: RemoteComputerOutcome::AgentReply as i32,
                        status: replied.status,
                        agent: replied.agent,
                        agent_error_code: replied.error_code,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: String::new(),
                    },
                    Err(err) => {
                        if let Some(code) = classify_inflight_write_error(&err) {
                            if code != DOMAIN_CODE_REMOTE_WRITE_DISABLED {
                                manager_for_state_dir(&state.state_dir)
                                    .evict_peer(&ready.scope, &ready.peer)
                                    .await;
                            }
                            ReplyRemoteAgentResponse {
                                outcome: RemoteComputerOutcome::Error as i32,
                                status: String::new(),
                                agent: None,
                                agent_error_code: String::new(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: code.to_owned(),
                            }
                        } else {
                            manager_for_state_dir(&state.state_dir)
                                .evict_peer(&ready.scope, &ready.peer)
                                .await;
                            ReplyRemoteAgentResponse {
                                outcome: RemoteComputerOutcome::AgentReply as i32,
                                status: String::new(),
                                agent: None,
                                agent_error_code: "outcome_unknown".to_owned(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: String::new(),
                            }
                        }
                    }
                }
            }
        }
        PrepareOutcome::Pending {
            code,
            expires_at_ms,
        } => ReplyRemoteAgentResponse {
            outcome: RemoteComputerOutcome::Pending as i32,
            status: String::new(),
            agent: None,
            agent_error_code: String::new(),
            verification_code: code,
            pending_expires_at_ms: expires_at_ms,
            error_code: String::new(),
        },
        PrepareOutcome::Error(code) => ReplyRemoteAgentResponse {
            outcome: RemoteComputerOutcome::Error as i32,
            status: String::new(),
            agent: None,
            agent_error_code: String::new(),
            verification_code: String::new(),
            pending_expires_at_ms: 0,
            error_code: code.to_owned(),
        },
    }
}

async fn execute_stop_remote_agent(
    state: &DaemonRpcState,
    target: &RemoteComputerTarget,
    target_req: StopTargetAgentRequest,
) -> StopRemoteAgentResponse {
    match prepare_peer(state, target, PREPARE_TIMEOUT).await {
        PrepareOutcome::Ready(ready) => {
            if !ready.status.allow_remote_writes {
                StopRemoteAgentResponse {
                    outcome: RemoteComputerOutcome::Error as i32,
                    stopped: false,
                    agent_error_code: String::new(),
                    verification_code: String::new(),
                    pending_expires_at_ms: 0,
                    error_code: DOMAIN_CODE_REMOTE_WRITE_DISABLED.to_owned(),
                }
            } else {
                let opts = RpcCallOptions {
                    deadline_ms: 20_000,
                    ..Default::default()
                };
                match ready
                    .peer
                    .rpc
                    .unary::<StopTargetAgentRequest, StopTargetAgentResponse>(
                        METHOD_REMOTE_COMPUTER_TARGET_STOP_AGENT,
                        &target_req,
                        opts,
                    )
                    .await
                {
                    Ok(stopped) => StopRemoteAgentResponse {
                        outcome: RemoteComputerOutcome::AgentStopped as i32,
                        stopped: stopped.stopped,
                        agent_error_code: stopped.error_code,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: String::new(),
                    },
                    Err(err) => {
                        if let Some(code) = classify_inflight_write_error(&err) {
                            if code != DOMAIN_CODE_REMOTE_WRITE_DISABLED {
                                manager_for_state_dir(&state.state_dir)
                                    .evict_peer(&ready.scope, &ready.peer)
                                    .await;
                            }
                            StopRemoteAgentResponse {
                                outcome: RemoteComputerOutcome::Error as i32,
                                stopped: false,
                                agent_error_code: String::new(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: code.to_owned(),
                            }
                        } else {
                            manager_for_state_dir(&state.state_dir)
                                .evict_peer(&ready.scope, &ready.peer)
                                .await;
                            StopRemoteAgentResponse {
                                outcome: RemoteComputerOutcome::AgentStopped as i32,
                                stopped: false,
                                agent_error_code: "outcome_unknown".to_owned(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: String::new(),
                            }
                        }
                    }
                }
            }
        }
        PrepareOutcome::Pending {
            code,
            expires_at_ms,
        } => StopRemoteAgentResponse {
            outcome: RemoteComputerOutcome::Pending as i32,
            stopped: false,
            agent_error_code: String::new(),
            verification_code: code,
            pending_expires_at_ms: expires_at_ms,
            error_code: String::new(),
        },
        PrepareOutcome::Error(code) => StopRemoteAgentResponse {
            outcome: RemoteComputerOutcome::Error as i32,
            stopped: false,
            agent_error_code: String::new(),
            verification_code: String::new(),
            pending_expires_at_ms: 0,
            error_code: code.to_owned(),
        },
    }
}

async fn execute_send_remote_terminal_input(
    state: &DaemonRpcState,
    target: &RemoteComputerTarget,
    reference: RemoteWorkbenchTerminalRef,
    data: Vec<u8>,
) -> SendRemoteTerminalInputResponse {
    match prepare_peer(state, target, PREPARE_TIMEOUT).await {
        PrepareOutcome::Ready(ready) => {
            if !ready.status.allow_remote_writes {
                SendRemoteTerminalInputResponse {
                    outcome: RemoteComputerOutcome::Error as i32,
                    accepted: false,
                    terminal_error_code: String::new(),
                    verification_code: String::new(),
                    pending_expires_at_ms: 0,
                    error_code: DOMAIN_CODE_REMOTE_WRITE_DISABLED.to_owned(),
                }
            } else {
                let target_req = SendTargetTerminalInputRequest {
                    reference: Some(reference),
                    data,
                };
                let opts = RpcCallOptions {
                    deadline_ms: 15_000,
                    ..Default::default()
                };
                match ready
                    .peer
                    .rpc
                    .unary::<SendTargetTerminalInputRequest, SendTargetTerminalInputResponse>(
                        METHOD_REMOTE_COMPUTER_TARGET_SEND_TERMINAL_INPUT,
                        &target_req,
                        opts,
                    )
                    .await
                {
                    Ok(sent) => SendRemoteTerminalInputResponse {
                        outcome: RemoteComputerOutcome::TerminalSent as i32,
                        accepted: sent.accepted,
                        terminal_error_code: sent.error_code,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: String::new(),
                    },
                    Err(err) => {
                        if let Some(code) = classify_inflight_write_error(&err) {
                            if code != DOMAIN_CODE_REMOTE_WRITE_DISABLED {
                                manager_for_state_dir(&state.state_dir)
                                    .evict_peer(&ready.scope, &ready.peer)
                                    .await;
                            }
                            SendRemoteTerminalInputResponse {
                                outcome: RemoteComputerOutcome::Error as i32,
                                accepted: false,
                                terminal_error_code: String::new(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: code.to_owned(),
                            }
                        } else {
                            manager_for_state_dir(&state.state_dir)
                                .evict_peer(&ready.scope, &ready.peer)
                                .await;
                            SendRemoteTerminalInputResponse {
                                outcome: RemoteComputerOutcome::TerminalSent as i32,
                                accepted: false,
                                terminal_error_code: "outcome_unknown".to_owned(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: String::new(),
                            }
                        }
                    }
                }
            }
        }
        PrepareOutcome::Pending {
            code,
            expires_at_ms,
        } => SendRemoteTerminalInputResponse {
            outcome: RemoteComputerOutcome::Pending as i32,
            accepted: false,
            terminal_error_code: String::new(),
            verification_code: code,
            pending_expires_at_ms: expires_at_ms,
            error_code: String::new(),
        },
        PrepareOutcome::Error(code) => SendRemoteTerminalInputResponse {
            outcome: RemoteComputerOutcome::Error as i32,
            accepted: false,
            terminal_error_code: String::new(),
            verification_code: String::new(),
            pending_expires_at_ms: 0,
            error_code: code.to_owned(),
        },
    }
}

async fn execute_exec_remote_terminal_program(
    state: &DaemonRpcState,
    target: &RemoteComputerTarget,
    reference: RemoteWorkbenchTerminalRef,
    argv: Vec<String>,
    timeout_seconds: u32,
) -> ExecRemoteTerminalProgramResponse {
    match prepare_peer(state, target, PREPARE_TIMEOUT).await {
        PrepareOutcome::Ready(ready) => {
            if !ready.status.allow_remote_writes {
                ExecRemoteTerminalProgramResponse {
                    outcome: RemoteComputerOutcome::Error as i32,
                    stdout: Vec::new(),
                    stderr: Vec::new(),
                    has_exit_code: false,
                    exit_code: 0,
                    timed_out: false,
                    truncated: false,
                    terminal_error_code: String::new(),
                    verification_code: String::new(),
                    pending_expires_at_ms: 0,
                    error_code: DOMAIN_CODE_REMOTE_WRITE_DISABLED.to_owned(),
                }
            } else {
                let timeout_secs = if timeout_seconds == 0 {
                    10
                } else {
                    timeout_seconds
                };
                let target_req = ExecTargetTerminalProgramRequest {
                    reference: Some(reference),
                    argv,
                    timeout_seconds: timeout_secs,
                };
                let opts = RpcCallOptions {
                    deadline_ms: u64::from(timeout_secs)
                        .saturating_add(12)
                        .saturating_mul(1_000),
                    ..Default::default()
                };
                match ready
                    .peer
                    .rpc
                    .unary::<ExecTargetTerminalProgramRequest, ExecTargetTerminalProgramResponse>(
                        METHOD_REMOTE_COMPUTER_TARGET_EXEC_TERMINAL_PROGRAM,
                        &target_req,
                        opts,
                    )
                    .await
                {
                    Ok(executed) => ExecRemoteTerminalProgramResponse {
                        outcome: RemoteComputerOutcome::TerminalExecuted as i32,
                        stdout: executed.stdout,
                        stderr: executed.stderr,
                        has_exit_code: executed.has_exit_code,
                        exit_code: executed.exit_code,
                        timed_out: executed.timed_out,
                        truncated: executed.truncated,
                        terminal_error_code: executed.error_code,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: String::new(),
                    },
                    Err(err) => {
                        if let Some(code) = classify_inflight_write_error(&err) {
                            if code != DOMAIN_CODE_REMOTE_WRITE_DISABLED {
                                manager_for_state_dir(&state.state_dir)
                                    .evict_peer(&ready.scope, &ready.peer)
                                    .await;
                            }
                            ExecRemoteTerminalProgramResponse {
                                outcome: RemoteComputerOutcome::Error as i32,
                                stdout: Vec::new(),
                                stderr: Vec::new(),
                                has_exit_code: false,
                                exit_code: 0,
                                timed_out: false,
                                truncated: false,
                                terminal_error_code: String::new(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: code.to_owned(),
                            }
                        } else {
                            manager_for_state_dir(&state.state_dir)
                                .evict_peer(&ready.scope, &ready.peer)
                                .await;
                            ExecRemoteTerminalProgramResponse {
                                outcome: RemoteComputerOutcome::TerminalExecuted as i32,
                                stdout: Vec::new(),
                                stderr: Vec::new(),
                                has_exit_code: false,
                                exit_code: 0,
                                timed_out: false,
                                truncated: false,
                                terminal_error_code: "outcome_unknown".to_owned(),
                                verification_code: String::new(),
                                pending_expires_at_ms: 0,
                                error_code: String::new(),
                            }
                        }
                    }
                }
            }
        }
        PrepareOutcome::Pending {
            code,
            expires_at_ms,
        } => ExecRemoteTerminalProgramResponse {
            outcome: RemoteComputerOutcome::Pending as i32,
            stdout: Vec::new(),
            stderr: Vec::new(),
            has_exit_code: false,
            exit_code: 0,
            timed_out: false,
            truncated: false,
            terminal_error_code: String::new(),
            verification_code: code,
            pending_expires_at_ms: expires_at_ms,
            error_code: String::new(),
        },
        PrepareOutcome::Error(code) => ExecRemoteTerminalProgramResponse {
            outcome: RemoteComputerOutcome::Error as i32,
            stdout: Vec::new(),
            stderr: Vec::new(),
            has_exit_code: false,
            exit_code: 0,
            timed_out: false,
            truncated: false,
            terminal_error_code: String::new(),
            verification_code: String::new(),
            pending_expires_at_ms: 0,
            error_code: code.to_owned(),
        },
    }
}

/// Registers Trusted-Relay-device-only `RemoteComputerTargetService` handlers (`GetRemoteStatus`,
/// `GetRemoteWorkbenchCatalog`, `ReadRemoteWorkbenchScreen`).
///
/// Strictly enforces `caller.require_trusted_relay_device(&state.access)?`:
/// - Local owner callers receive `PERMISSION_DENIED` with `domain_code = "device_only"`.
/// - Untrusted or revoked Relay devices receive `UNAUTHENTICATED` with `domain_code = "session_required"`.
pub fn register_remote_computer_target_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    // RemoteComputerTargetService/GetRemoteStatus
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_REMOTE_COMPUTER_TARGET_STATUS, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_trusted_relay_device(&state.access)?;
                let _req = GetRemoteStatusRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid GetRemoteStatusRequest: {err}"),
                    )
                })?;
                let resp = GetRemoteStatusResponse {
                    protocol_version: SUPPORTED_PROTOCOL_VERSIONS.first().copied().unwrap_or(1),
                    app_version: state.app_version.clone(),
                    features: state.features.clone(),
                    environment_id: state.environment_id(),
                    allow_remote_writes: state.allow_remote_writes,
                };
                Ok(resp.encode_to_vec())
            }
        });
    }

    // RemoteComputerTargetService/GetRemoteWorkbenchCatalog
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_REMOTE_COMPUTER_TARGET_CATALOG, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_trusted_relay_device(&state.access)?;
                let _req =
                    GetRemoteWorkbenchCatalogRequest::decode(body.as_slice()).map_err(|err| {
                        Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            format!("Invalid GetRemoteWorkbenchCatalogRequest: {err}"),
                        )
                    })?;
                let catalog = handle_get_catalog_for_caller(&state.streams, false).await;
                let resp = GetRemoteWorkbenchCatalogResponse {
                    catalog: Some(catalog_to_remote(catalog)),
                };
                Ok(resp.encode_to_vec())
            }
        });
    }

    // RemoteComputerTargetService/ReadRemoteWorkbenchScreen
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_REMOTE_COMPUTER_TARGET_SCREEN, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_trusted_relay_device(&state.access)?;
                let req =
                    ReadRemoteWorkbenchScreenRequest::decode(body.as_slice()).map_err(|err| {
                        Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            format!("Invalid ReadRemoteWorkbenchScreenRequest: {err}"),
                        )
                    })?;
                let reference =
                    req.reference
                        .map(|r: RemoteWorkbenchTerminalRef| WorkbenchTerminalRef {
                            environment_id: r.environment_id,
                            core_id: r.core_id,
                            address: r.address,
                        });
                let screen = handle_read_screen(
                    &state.streams,
                    ReadScreenRequest {
                        reference,
                        lines: req.lines,
                    },
                )
                .await?;
                Ok(ReadRemoteWorkbenchScreenResponse { text: screen.text }.encode_to_vec())
            }
        });
    }

    // RemoteComputerTargetService/ListTargetAgents
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(
            METHOD_REMOTE_COMPUTER_TARGET_LIST_AGENTS,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                async move {
                    caller.require_trusted_relay_device(&state.access)?;
                    let _req = ListTargetAgentsRequest::decode(body.as_slice()).map_err(|err| {
                        Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            format!("Invalid ListTargetAgentsRequest: {err}"),
                        )
                    })?;
                    let listed = state.agents.list_agents().await;
                    let resp = ListTargetAgentsResponse {
                        entries: listed
                            .entries
                            .into_iter()
                            .map(agent_entry_to_remote)
                            .collect(),
                        error_code: listed.error_code,
                    };
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    // RemoteComputerTargetService/WaitTargetAgent (server-streaming)
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle(
            METHOD_REMOTE_COMPUTER_TARGET_WAIT_AGENT,
            Arc::new(move |req_reader, resp_writer, ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                Box::pin(async move {
                    caller.require_trusted_relay_device(&state.access)?;
                    let Some(body) = req_reader
                        .recv_bytes()
                        .await
                        .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))?
                    else {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "Missing WaitTargetAgentRequest.",
                        ));
                    };
                    let req = WaitTargetAgentRequest::decode(body.as_slice()).map_err(|err| {
                        Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            format!("Invalid WaitTargetAgentRequest: {err}"),
                        )
                    })?;
                    let local_req = WaitAgentRequest {
                        reference: req.reference.map(remote_ref_to_agent),
                        has_created_at: req.has_created_at,
                        created_at: req.created_at,
                        timeout_ms: req.timeout_ms,
                    };
                    state
                        .agents
                        .wait_agent_mapped(
                            local_req,
                            sigo_rpc::ResponseSink::new(resp_writer),
                            &ctx,
                            wait_agent_resp_to_target,
                        )
                        .await
                })
            }),
        );
    }

    // RemoteComputerTargetService/ReplyTargetAgent
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(
            METHOD_REMOTE_COMPUTER_TARGET_REPLY_AGENT,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                async move {
                    caller.require_trusted_relay_device(&state.access)?;
                    if !state.allow_remote_writes {
                        return Err(remote_write_disabled_trailer());
                    }
                    let req = ReplyTargetAgentRequest::decode(body.as_slice()).map_err(|err| {
                        Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            format!("Invalid ReplyTargetAgentRequest: {err}"),
                        )
                    })?;
                    let inbox_request = req.request.as_ref().and_then(|r| {
                        let pref = r.reference.as_ref()?;
                        Some(InboxRequest {
                            reference: TerminalReference {
                                environment_id: pref.environment_id.clone(),
                                core_id: pref.core_id.clone(),
                                address: pref.address.clone(),
                            },
                            created_at: r.created_at,
                            turn: r.turn,
                            blocked_at: r.blocked_at,
                        })
                    });
                    let local_req = ReplyAgentRequest {
                        request: req.request.map(remote_request_to_agent),
                        input_kind: req.input_kind,
                        input_value: req.input_value,
                    };
                    let replied = state.agents.reply_agent(local_req).await;
                    if replied.status == "sent"
                        && let (Some(relay), Some(answered)) =
                            (caller.relay_context(), inbox_request.as_ref())
                    {
                        state
                            .notifications
                            .record_replied(&relay.device_id, answered);
                    }
                    let resp = ReplyTargetAgentResponse {
                        status: replied.status,
                        error_code: replied.error_code,
                        agent: replied.agent.map(agent_entry_to_remote),
                    };
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    // RemoteComputerTargetService/StopTargetAgent
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(
            METHOD_REMOTE_COMPUTER_TARGET_STOP_AGENT,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                async move {
                    caller.require_trusted_relay_device(&state.access)?;
                    if !state.allow_remote_writes {
                        return Err(remote_write_disabled_trailer());
                    }
                    let req = StopTargetAgentRequest::decode(body.as_slice()).map_err(|err| {
                        Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            format!("Invalid StopTargetAgentRequest: {err}"),
                        )
                    })?;
                    let local_req = StopAgentRequest {
                        reference: req.reference.map(remote_ref_to_agent),
                        has_created_at: req.has_created_at,
                        created_at: req.created_at,
                        turn: req.turn,
                        state: req.state,
                        has_since: req.has_since,
                        since: req.since,
                    };
                    let stopped = state.agents.stop_agent(local_req).await;
                    let resp = StopTargetAgentResponse {
                        stopped: stopped.stopped,
                        error_code: stopped.error_code,
                    };
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    // RemoteComputerTargetService/SendTargetTerminalInput
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(
            METHOD_REMOTE_COMPUTER_TARGET_SEND_TERMINAL_INPUT,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                async move {
                    caller.require_trusted_relay_device(&state.access)?;
                    if !state.allow_remote_writes {
                        return Err(remote_write_disabled_trailer());
                    }
                    let req =
                        SendTargetTerminalInputRequest::decode(body.as_slice()).map_err(|err| {
                            Trailer::error(
                                StatusCode::InvalidArgument,
                                DOMAIN_CODE_INVALID_REQUEST,
                                format!("Invalid SendTargetTerminalInputRequest: {err}"),
                            )
                        })?;
                    if req.data.is_empty() || req.data.len() > MAX_TERMINAL_INPUT_CHUNK_BYTES {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "Input must be nonempty and within the terminal write limit.",
                        ));
                    }
                    let local_req = SendInputRequest {
                        reference: req.reference.map(remote_ref_to_terminal),
                        data: req.data,
                    };
                    let sent = state.streams.send_input(local_req).await;
                    let resp = SendTargetTerminalInputResponse {
                        accepted: sent.accepted,
                        error_code: sent.error_code,
                    };
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    // RemoteComputerTargetService/ExecTargetTerminalProgram
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(
            METHOD_REMOTE_COMPUTER_TARGET_EXEC_TERMINAL_PROGRAM,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                async move {
                    caller.require_trusted_relay_device(&state.access)?;
                    if !state.allow_remote_writes {
                        return Err(remote_write_disabled_trailer());
                    }
                    let req = ExecTargetTerminalProgramRequest::decode(body.as_slice()).map_err(
                        |err| {
                            Trailer::error(
                                StatusCode::InvalidArgument,
                                DOMAIN_CODE_INVALID_REQUEST,
                                format!("Invalid ExecTargetTerminalProgramRequest: {err}"),
                            )
                        },
                    )?;
                    if req.argv.is_empty() {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "Program argv must be nonempty.",
                        ));
                    }
                    let local_req = ExecProgramRequest {
                        reference: req.reference.map(remote_ref_to_terminal),
                        argv: req.argv,
                        timeout_seconds: req.timeout_seconds,
                    };
                    let executed = state.streams.exec_program(local_req).await;
                    let resp = ExecTargetTerminalProgramResponse {
                        stdout: executed.stdout,
                        stderr: executed.stderr,
                        has_exit_code: executed.has_exit_code,
                        exit_code: executed.exit_code,
                        timed_out: executed.timed_out,
                        truncated: executed.truncated,
                        error_code: executed.error_code,
                    };
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    // RemoteComputerTargetService/ApplyRemoteUpdate
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(
            METHOD_REMOTE_COMPUTER_TARGET_APPLY_UPDATE,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                async move {
                    let relay_ctx = caller.require_trusted_relay_device(&state.access)?;
                    let req = ApplyRemoteUpdateRequest::decode(body.as_slice()).map_err(|err| {
                        Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            format!("Invalid ApplyRemoteUpdateRequest: {err}"),
                        )
                    })?;
                    if req.admission != 1
                        || req.target_generation.is_empty()
                        || req.source_computer_id.is_empty()
                        || req.source_generation.is_empty()
                    {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "Invalid ApplyRemoteUpdateRequest fields.",
                        ));
                    }
                    if !state.allow_remote_writes {
                        return Err(remote_write_disabled_trailer());
                    }
                    let Some((updater, in_flight)) = get_remote_updater(&state.state_dir) else {
                        return Err(Trailer::error(
                            StatusCode::FailedPrecondition,
                            DOMAIN_CODE_UPDATE_UNAVAILABLE,
                            "Remote signed updates are unavailable on this Computer.",
                        ));
                    };

                    let verified_link = check_remote_computer_link(
                        &state,
                        &req.target_generation,
                        &req.source_computer_id,
                        &req.source_generation,
                        &relay_ctx.public_key,
                    )
                    .await?;
                    if !link_still_current(&state.state_dir, &verified_link) {
                        return Err(Trailer::error(
                            StatusCode::FailedPrecondition,
                            DOMAIN_CODE_LINK_CHANGED,
                            "The Computer's account link changed.",
                        ));
                    }
                    if !relay_ctx.is_active_trusted(&state.access) {
                        return Err(Trailer::error(
                            StatusCode::Unauthenticated,
                            DOMAIN_CODE_SESSION_REQUIRED,
                            "Trusted device session required.",
                        ));
                    }

                    if in_flight
                        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                        .is_ok()
                    {
                        let listening_port = url::Url::parse(&state.workbench_origin)
                            .ok()
                            .and_then(|u| u.port())
                            .filter(|&p| p > 0);
                        tokio::spawn(async move {
                            let res = updater(listening_port).await;
                            if let Err(err) = res {
                                tracing::warn!(error = %err, "signed remote runtime update failed");
                            }
                            in_flight.store(false, Ordering::Release);
                        });
                    }

                    Ok(ApplyRemoteUpdateResponse { started: true }.encode_to_vec())
                }
            },
        );
    }
}

/// 4-byte zero sentinel prefixing JSON control notices from daemon to CLI on the
/// `AttachTerminal` stream. Valid rev-7 binary terminal records always have `length >= 1`,
/// so `[0, 0, 0, 0]` is collision-free and requires no proto changes.
pub const ATTACH_NOTICE_SENTINEL: [u8; 4] = [0, 0, 0, 0];

fn encode_attach_notice(payload: &serde_json::Value) -> Vec<u8> {
    let json = payload.to_string();
    let mut frame = Vec::with_capacity(ATTACH_NOTICE_SENTINEL.len() + json.len());
    frame.extend_from_slice(&ATTACH_NOTICE_SENTINEL);
    frame.extend_from_slice(json.as_bytes());
    frame
}

struct DeferredApprovalDropGuard {
    fired: bool,
    notify_tx: Option<oneshot::Sender<bool>>,
}

impl Drop for DeferredApprovalDropGuard {
    fn drop(&mut self) {
        if !self.fired
            && let Some(tx) = self.notify_tx.take()
        {
            let _ = tx.send(false);
        }
    }
}

/// Handles a local Unix socket raw mux stream (`METHOD_REMOTE_COMPUTER_ATTACH`) for remote
/// CLI `sigo terminal attach`: performs the `RemoteTerminalAttachInit` / `RemoteTerminalAttachReply`
/// handshake, then bridges rev-7 binary terminal records bidirectionally over the cached Relay
/// Noise NK session while enforcing both `allow_remote_writes` and Operation Approval gates.
pub async fn handle_remote_attach_stream(
    client_stream: Arc<MuxStream>,
    state: Arc<DaemonRpcState>,
    peer: PeerCredentials,
    ctx: RpcContext,
) {
    let init_bytes = tokio::select! {
        biased;
        () = ctx.cancelled() => {
            client_stream.reset();
            return;
        }
        res = tokio::time::timeout(ATTACH_HANDSHAKE_TIMEOUT, client_stream.recv()) => {
            match res {
                Ok(Ok(Some(bytes))) => bytes,
                _ => {
                    client_stream.reset();
                    return;
                }
            }
        }
    };
    let Ok(init) = RemoteTerminalAttachInit::decode(init_bytes.as_slice()) else {
        client_stream.reset();
        return;
    };
    let Some(target) = init.target else {
        let _ = client_stream
            .send(
                RemoteTerminalAttachReply {
                    outcome: RemoteComputerOutcome::Error as i32,
                    writable: false,
                    verification_code: String::new(),
                    pending_expires_at_ms: 0,
                    error_code: "failed".to_owned(),
                }
                .encode_to_vec(),
            )
            .await;
        client_stream.close();
        return;
    };
    let target_label = format!(
        "{} / {} / {}",
        init.environment_id, init.core_id, init.address
    );

    let ready = match prepare_peer(&state, &target, ATTACH_HANDSHAKE_TIMEOUT).await {
        PrepareOutcome::Ready(r) => r,
        PrepareOutcome::Pending {
            code,
            expires_at_ms,
        } => {
            let _ = client_stream
                .send(
                    RemoteTerminalAttachReply {
                        outcome: RemoteComputerOutcome::Pending as i32,
                        writable: false,
                        verification_code: code,
                        pending_expires_at_ms: expires_at_ms,
                        error_code: String::new(),
                    }
                    .encode_to_vec(),
                )
                .await;
            client_stream.close();
            return;
        }
        PrepareOutcome::Error(code) => {
            let _ = client_stream
                .send(
                    RemoteTerminalAttachReply {
                        outcome: RemoteComputerOutcome::Error as i32,
                        writable: false,
                        verification_code: String::new(),
                        pending_expires_at_ms: 0,
                        error_code: code.to_owned(),
                    }
                    .encode_to_vec(),
                )
                .await;
            client_stream.close();
            return;
        }
    };

    let Ok(remote_stream) = ready.peer.open_target_terminal_records_stream() else {
        manager_for_state_dir(&state.state_dir)
            .evict_peer(&ready.scope, &ready.peer)
            .await;
        let _ = client_stream
            .send(
                RemoteTerminalAttachReply {
                    outcome: RemoteComputerOutcome::Error as i32,
                    writable: false,
                    verification_code: String::new(),
                    pending_expires_at_ms: 0,
                    error_code: "computer_offline".to_owned(),
                }
                .encode_to_vec(),
            )
            .await;
        client_stream.close();
        return;
    };

    let writable = state.allow_remote_writes && ready.status.allow_remote_writes;
    let reply = RemoteTerminalAttachReply {
        outcome: RemoteComputerOutcome::Ready as i32,
        writable,
        verification_code: String::new(),
        pending_expires_at_ms: 0,
        error_code: String::new(),
    };
    if client_stream.send(reply.encode_to_vec()).await.is_err() {
        remote_stream.reset();
        return;
    }

    let client_arc = client_stream;
    let remote_arc = Arc::new(remote_stream);
    let admitted = Arc::new(AtomicBool::new(false));
    let closed = Arc::new(AtomicBool::new(false));
    type PendingAttachTake = Arc<StdMutex<Option<(u32, oneshot::Sender<bool>)>>>;
    let pending_take: PendingAttachTake = Arc::new(StdMutex::new(None));

    // Bridge upstream (CLI -> target) and downstream (target -> CLI) in dedicated tasks so
    // `MuxStream::recv()` is never cancelled mid-frame inside a `select!`.
    let up_client = Arc::clone(&client_arc);
    let up_remote = Arc::clone(&remote_arc);
    let up_admitted = Arc::clone(&admitted);
    let up_closed = Arc::clone(&closed);
    let up_pending_take = Arc::clone(&pending_take);
    let up_approvals = state.operation_approvals.clone();
    let up_task = tokio::spawn(async move {
        let mut decoder = RecordDecoder::upstream();
        while let Ok(Some(bytes)) = up_client.recv().await {
            let Ok(records) = decoder.push(&bytes) else {
                break;
            };
            let mut should_close = false;
            for rec in records {
                match rec {
                    UpstreamRecord::Take { take_id, .. } => {
                        if !writable {
                            let _ = up_client
                                .send(encode_attach_notice(&serde_json::json!({
                                    "kind": "error",
                                    "code": DOMAIN_CODE_REMOTE_WRITE_DISABLED,
                                })))
                                .await;
                            should_close = true;
                            break;
                        }
                        let Ok(encoded) = encode_upstream(&rec) else {
                            should_close = true;
                            break;
                        };
                        if up_admitted.load(Ordering::Acquire) {
                            if up_remote.send(encoded).await.is_err() {
                                should_close = true;
                                break;
                            }
                            continue;
                        }
                        let facts = OperationApprovalFacts {
                            action: "Take control of Terminal".to_owned(),
                            target: target_label.clone(),
                        };
                        let immediate_remote = Arc::clone(&up_remote);
                        let immediate_admitted = Arc::clone(&up_admitted);
                        let immediate_bytes = encoded.clone();

                        let deferred_remote = Arc::clone(&up_remote);
                        let deferred_closed = Arc::clone(&up_closed);
                        let deferred_pending = Arc::clone(&up_pending_take);
                        let (decision_tx, decision_rx) = oneshot::channel::<bool>();
                        let mut drop_guard = DeferredApprovalDropGuard {
                            fired: false,
                            notify_tx: Some(decision_tx),
                        };

                        let admit_res = up_approvals
                            .admit(
                                &peer,
                                facts,
                                move || async move {
                                    immediate_admitted.store(true, Ordering::Release);
                                    immediate_remote.send(immediate_bytes).await.is_ok()
                                },
                                move || async move {
                                    drop_guard.fired = true;
                                    if let Some(tx) = drop_guard.notify_tx.take() {
                                        let _ = tx.send(true);
                                    }
                                    if deferred_closed.load(Ordering::Acquire) {
                                        return ApprovalExecutionOutcome::Unavailable;
                                    }
                                    let (take_tx, take_rx) = oneshot::channel::<bool>();
                                    {
                                        let mut guard = deferred_pending.lock_unpoisoned();
                                        *guard = Some((take_id, take_tx));
                                    }
                                    if deferred_remote.send(encoded).await.is_err() {
                                        let mut guard = deferred_pending.lock_unpoisoned();
                                        if guard.as_ref().is_some_and(|(id, _)| *id == take_id) {
                                            *guard = None;
                                        }
                                        return ApprovalExecutionOutcome::Unavailable;
                                    }
                                    match tokio::time::timeout(Duration::from_secs(8), take_rx)
                                        .await
                                    {
                                        Ok(Ok(true)) => ApprovalExecutionOutcome::Succeeded,
                                        _ => {
                                            let mut guard = deferred_pending.lock_unpoisoned();
                                            if guard.as_ref().is_some_and(|(id, _)| *id == take_id)
                                            {
                                                *guard = None;
                                            }
                                            ApprovalExecutionOutcome::Unavailable
                                        }
                                    }
                                },
                            )
                            .await;

                        match admit_res {
                            Ok(true) => {}
                            Ok(false) => {
                                should_close = true;
                                break;
                            }
                            Err(OperationAdmissionError::ApprovalRequired { request_id }) => {
                                if up_client
                                    .send(encode_attach_notice(&serde_json::json!({
                                        "kind": "approval_required",
                                        "requestId": request_id,
                                    })))
                                    .await
                                    .is_err()
                                {
                                    should_close = true;
                                    break;
                                }
                                let reject_client = Arc::clone(&up_client);
                                let reject_closed = Arc::clone(&up_closed);
                                tokio::spawn(async move {
                                    if matches!(decision_rx.await, Ok(false))
                                        && !reject_closed.load(Ordering::Acquire)
                                    {
                                        let _ = reject_client
                                            .send(encode_attach_notice(&serde_json::json!({
                                                "kind": "approval_rejected",
                                            })))
                                            .await;
                                    }
                                });
                            }
                            Err(OperationAdmissionError::CallerIdentityUnavailable) => {
                                let _ = up_client
                                    .send(encode_attach_notice(&serde_json::json!({
                                        "kind": "error",
                                        "code": "caller_identity_unavailable",
                                    })))
                                    .await;
                                should_close = true;
                                break;
                            }
                            Err(OperationAdmissionError::ApprovalUnavailable) => {
                                let _ = up_client
                                    .send(encode_attach_notice(&serde_json::json!({
                                        "kind": "error",
                                        "code": "approval_unavailable",
                                    })))
                                    .await;
                                should_close = true;
                                break;
                            }
                        }
                    }
                    UpstreamRecord::Input { .. } | UpstreamRecord::Resize { .. } => {
                        if !writable || !up_admitted.load(Ordering::Acquire) {
                            should_close = true;
                            break;
                        }
                        let Ok(encoded) = encode_upstream(&rec) else {
                            should_close = true;
                            break;
                        };
                        if up_remote.send(encoded).await.is_err() {
                            should_close = true;
                            break;
                        }
                    }
                    other => {
                        let Ok(encoded) = encode_upstream(&other) else {
                            should_close = true;
                            break;
                        };
                        if up_remote.send(encoded).await.is_err() {
                            should_close = true;
                            break;
                        }
                    }
                }
            }
            if should_close {
                break;
            }
        }
        up_closed.store(true, Ordering::Release);
        up_remote.close();
    });

    let down_client = Arc::clone(&client_arc);
    let down_remote = Arc::clone(&remote_arc);
    let down_admitted = Arc::clone(&admitted);
    let down_closed = Arc::clone(&closed);
    let down_pending_take = Arc::clone(&pending_take);
    let down_task = tokio::spawn(async move {
        let mut decoder = RecordDecoder::downstream();
        while let Ok(Some(bytes)) = down_remote.recv().await {
            if let Ok(records) = decoder.push(&bytes) {
                for rec in records {
                    if let DownstreamRecord::Control { take_id, take, .. } = rec
                        && take_id != 0
                    {
                        let resolved = {
                            let mut guard = down_pending_take.lock_unpoisoned();
                            if guard.as_ref().is_some_and(|(id, _)| *id == take_id) {
                                guard.take().map(|(_, tx)| tx)
                            } else {
                                None
                            }
                        };
                        if let Some(tx) = resolved {
                            let taken = take == TakeResult::Taken;
                            if taken {
                                down_admitted.store(true, Ordering::Release);
                            }
                            let _ = tx.send(taken);
                        }
                    }
                }
            }
            if down_client.send(bytes).await.is_err() {
                break;
            }
        }
        down_closed.store(true, Ordering::Release);
        if let Some((_, tx)) = down_pending_take.lock_unpoisoned().take() {
            let _ = tx.send(false);
        }
        down_client.close();
    });

    let mut up_task = up_task;
    let mut down_task = down_task;
    tokio::select! {
        () = ctx.cancelled() => {
            closed.store(true, Ordering::Release);
            up_task.abort();
            down_task.abort();
            if let Some((_, tx)) = pending_take.lock_unpoisoned().take() {
                let _ = tx.send(false);
            }
        }
        _ = async {
            let _ = tokio::join!(&mut up_task, &mut down_task);
        } => {}
    }
    client_arc.close();
    remote_arc.close();
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
    use sigo_protocol::{DOMAIN_CODE_DEVICE_ONLY, DOMAIN_CODE_OWNER_ONLY};
    use sigo_rpc::{RpcClient, RpcServer, StatusCode};
    use tokio::net::UnixStream;
    use uuid::Uuid;

    use super::*;
    use crate::access::RelayDeviceContext;
    use crate::core_probe::CoreConfig;
    use crate::paths::ensure_private_socket_dir;
    use crate::peer::PeerCredentials;
    use crate::relay_link::RelayState;
    use crate::supervisor::SupervisionRegistry;

    fn temp_state_dir(prefix: &str) -> PathBuf {
        let dir = PathBuf::from("/tmp").join(format!(
            "{prefix}-{}-{}",
            std::process::id(),
            Uuid::new_v4()
        ));
        ensure_private_socket_dir(&dir).unwrap();
        dir
    }

    fn build_test_rpc_state(state_dir: &Path, allow_remote_writes: bool) -> Arc<DaemonRpcState> {
        let state_dir_buf = state_dir.to_path_buf();
        let core_config = CoreConfig {
            source: sigo_protocol::environment::v1::CoreSourceKind::Explicit,
            sockets: vec![],
        };
        let streams =
            crate::streams::TerminalStreamManager::new(state_dir_buf.clone(), core_config.clone());
        let agents = crate::agents::projection::AgentProjectionManager::new(
            state_dir_buf.clone(),
            core_config.clone(),
            streams.clone(),
        );
        let inbox = crate::agents::inbox_service::InboxService::new(
            agents.clone(),
            crate::agents::inbox_store::InboxMarksStore::new(
                state_dir,
                "env-test".to_owned(),
                SupervisionRegistry::new(),
            ),
        );
        let layout = crate::layout::LayoutManager::new(streams.clone(), agents.clone());
        let terminal_directory = crate::terminal_directory::TerminalDirectoryManager::new(
            streams.clone(),
            layout.clone(),
        );
        let worktree = crate::worktree::WorktreeManager::new(
            state_dir_buf.clone(),
            streams.clone(),
            agents.clone(),
            layout.clone(),
        );
        let access = crate::access::AccessManager::new(state_dir_buf.clone());
        let handoff = crate::notifications::handoff::DesktopHandoffTracker::new(
            "env-test".to_owned(),
            agents.clone(),
            streams.clone(),
        );
        let notifications = crate::notifications::NotificationsManager::new(
            state_dir_buf.clone(),
            agents.clone(),
            inbox.marks().clone(),
            access.clone(),
            streams.clone(),
            handoff,
        );
        let (_shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
        let operation_approvals = crate::operation_approvals::OperationApprovals::new(
            state_dir_buf.clone(),
            streams.clone(),
            shutdown_rx,
        );
        inbox.attach_operation_approvals(operation_approvals.clone());
        Arc::new(DaemonRpcState {
            state_dir: state_dir_buf.clone(),
            app_version: "1.2.3".to_owned(),
            host: "cli".to_owned(),
            pid: 42,
            started_at_ms: 1000,
            features: vec!["remote-computer".to_owned()],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            core_config,
            relay_state: RelayState::new(),
            supervision: SupervisionRegistry::new(),
            access,
            files: crate::files::FilesManager::new(),
            streams,
            agents,
            inbox,
            operation_approvals,
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica: crate::workspace_replica::WorkspaceReplicaManager::new(
                state_dir_buf.clone(),
                None,
            ),
            runtime: crate::runtime_supervisor::RuntimeSupervisor::new(
                crate::runtime_supervisor::RuntimeSupervisorConfig::from_env(
                    state_dir_buf,
                    "env-test".to_owned(),
                ),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes,
            claude_home: crate::conversations::rpc::resolve_claude_home(),
        })
    }

    #[tokio::test]
    async fn target_service_rejects_local_owner_with_device_only() {
        let state_dir = temp_state_dir("sigo-remote-device-only");
        let rpc_state = build_test_rpc_state(&state_dir, true);
        let (server_sock, client_sock) = UnixStream::pair().unwrap();
        let server_session = MuxSession::open_local_unix(
            server_sock,
            SessionRole::Responder,
            SessionOptions::default(),
        )
        .unwrap();
        let client_session = MuxSession::open_local_unix(
            client_sock,
            SessionRole::Initiator,
            SessionOptions::default(),
        )
        .unwrap();

        let owner = SessionCaller::Local(PeerCredentials::loopback_owner(501));
        let server = RpcServer::new(server_session);
        register_remote_computer_target_handlers(&server, rpc_state, owner);
        let dispatch = server.spawn_dispatch();
        let client = RpcClient::new(client_session);

        let status_err = client
            .unary::<GetRemoteStatusRequest, GetRemoteStatusResponse>(
                METHOD_REMOTE_COMPUTER_TARGET_STATUS,
                &GetRemoteStatusRequest {},
                Default::default(),
            )
            .await
            .unwrap_err();
        match status_err {
            RpcError::Status {
                status,
                domain_code,
                ..
            } => {
                assert_eq!(status, StatusCode::PermissionDenied as i32);
                assert_eq!(domain_code, DOMAIN_CODE_DEVICE_ONLY);
            }
            other => panic!("expected device_only, got {other:?}"),
        }

        let catalog_err = client
            .unary::<GetRemoteWorkbenchCatalogRequest, GetRemoteWorkbenchCatalogResponse>(
                METHOD_REMOTE_COMPUTER_TARGET_CATALOG,
                &GetRemoteWorkbenchCatalogRequest {},
                Default::default(),
            )
            .await
            .unwrap_err();
        match catalog_err {
            RpcError::Status {
                status,
                domain_code,
                ..
            } => {
                assert_eq!(status, StatusCode::PermissionDenied as i32);
                assert_eq!(domain_code, DOMAIN_CODE_DEVICE_ONLY);
            }
            other => panic!("expected device_only, got {other:?}"),
        }

        let screen_err = client
            .unary::<ReadRemoteWorkbenchScreenRequest, ReadRemoteWorkbenchScreenResponse>(
                METHOD_REMOTE_COMPUTER_TARGET_SCREEN,
                &ReadRemoteWorkbenchScreenRequest {
                    reference: None,
                    lines: 0,
                },
                Default::default(),
            )
            .await
            .unwrap_err();
        match screen_err {
            RpcError::Status {
                status,
                domain_code,
                ..
            } => {
                assert_eq!(status, StatusCode::PermissionDenied as i32);
                assert_eq!(domain_code, DOMAIN_CODE_DEVICE_ONLY);
            }
            other => panic!("expected device_only, got {other:?}"),
        }

        dispatch.abort();
        let _ = fs::remove_dir_all(&state_dir);
    }

    #[tokio::test]
    async fn target_service_accepts_trusted_relay_device_and_rejects_untrusted_and_initiator_rejects_relay()
     {
        let state_dir = temp_state_dir("sigo-remote-trusted");
        let rpc_state = build_test_rpc_state(&state_dir, false);
        let device_id = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

        // 1. Untrusted Relay device must receive `session_required`.
        {
            let (server_sock, client_sock) = UnixStream::pair().unwrap();
            let server_session = MuxSession::open_local_unix(
                server_sock,
                SessionRole::Responder,
                SessionOptions::default(),
            )
            .unwrap();
            let client_session = MuxSession::open_local_unix(
                client_sock,
                SessionRole::Initiator,
                SessionOptions::default(),
            )
            .unwrap();

            let (relay_ctx, _, _) = RelayDeviceContext::new(
                device_id.to_owned(),
                [0x04; POINT_SIZE],
                "env-key".to_owned(),
                None,
                None,
                None,
            );
            let caller = SessionCaller::Relay(relay_ctx);
            let server = RpcServer::new(server_session);
            register_remote_computer_handlers(&server, Arc::clone(&rpc_state), caller.clone());
            register_remote_computer_target_handlers(&server, Arc::clone(&rpc_state), caller);
            let dispatch = server.spawn_dispatch();
            let client = RpcClient::new(client_session);

            // Initiator service rejects Relay device with `owner_only`.
            let owner_err = client
                .unary::<ConnectRemoteComputerRequest, ConnectRemoteComputerResponse>(
                    METHOD_REMOTE_COMPUTER_CONNECT,
                    &ConnectRemoteComputerRequest { target: None },
                    Default::default(),
                )
                .await
                .unwrap_err();
            match owner_err {
                RpcError::Status {
                    status,
                    domain_code,
                    ..
                } => {
                    assert_eq!(status, StatusCode::PermissionDenied as i32);
                    assert_eq!(domain_code, DOMAIN_CODE_OWNER_ONLY);
                }
                other => panic!("expected owner_only, got {other:?}"),
            }

            // Target service rejects untrusted Relay device with `session_required`.
            let unauth_err = client
                .unary::<GetRemoteStatusRequest, GetRemoteStatusResponse>(
                    METHOD_REMOTE_COMPUTER_TARGET_STATUS,
                    &GetRemoteStatusRequest {},
                    Default::default(),
                )
                .await
                .unwrap_err();
            match unauth_err {
                RpcError::Status {
                    status,
                    domain_code,
                    ..
                } => {
                    assert_eq!(status, StatusCode::Unauthenticated as i32);
                    assert_eq!(domain_code, DOMAIN_CODE_SESSION_REQUIRED);
                }
                other => panic!("expected session_required, got {other:?}"),
            }

            dispatch.abort();
        }

        // 2. Trusted Relay device succeeds on `GetRemoteStatus` and `GetRemoteWorkbenchCatalog`.
        let (ticket, _expires_at) = rpc_state.access.store().issue_ticket().unwrap();
        let outcome = rpc_state
            .access
            .redeem_channel_ticket(device_id, &ticket, None);
        assert_eq!(
            outcome,
            crate::access::store::TicketRedemptionOutcome::Trusted
        );
        let watch = rpc_state.access.watch_device(device_id);
        let enrollment = rpc_state
            .access
            .store()
            .device_enrollment(device_id)
            .unwrap();

        let (server_sock, client_sock) = UnixStream::pair().unwrap();
        let server_session = MuxSession::open_local_unix(
            server_sock,
            SessionRole::Responder,
            SessionOptions::default(),
        )
        .unwrap();
        let client_session = MuxSession::open_local_unix(
            client_sock,
            SessionRole::Initiator,
            SessionOptions::default(),
        )
        .unwrap();

        let (relay_ctx, _, _) = RelayDeviceContext::new(
            device_id.to_owned(),
            [0x04; POINT_SIZE],
            "env-key".to_owned(),
            None,
            None,
            Some((watch, enrollment)),
        );
        let caller = SessionCaller::Relay(relay_ctx);
        let server = RpcServer::new(server_session);
        register_remote_computer_target_handlers(&server, Arc::clone(&rpc_state), caller);
        let dispatch = server.spawn_dispatch();
        let client = RpcClient::new(client_session);

        let status: GetRemoteStatusResponse = client
            .unary(
                METHOD_REMOTE_COMPUTER_TARGET_STATUS,
                &GetRemoteStatusRequest {},
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(status.app_version, "1.2.3");
        assert!(!status.allow_remote_writes);
        assert_eq!(status.protocol_version, 1);

        let catalog: GetRemoteWorkbenchCatalogResponse = client
            .unary(
                METHOD_REMOTE_COMPUTER_TARGET_CATALOG,
                &GetRemoteWorkbenchCatalogRequest {},
                Default::default(),
            )
            .await
            .unwrap();
        assert!(catalog.catalog.is_some());

        // Target read RPC `ListTargetAgents` succeeds even when `allow_remote_writes = false`.
        let agents: ListTargetAgentsResponse = client
            .unary(
                METHOD_REMOTE_COMPUTER_TARGET_LIST_AGENTS,
                &ListTargetAgentsRequest {},
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(agents.error_code, "core_unavailable");

        // All four target write RPCs MUST reject with `remote_write_disabled` when `allow_remote_writes = false`.
        let assert_write_disabled = |err: RpcError| match err {
            RpcError::Status {
                status,
                domain_code,
                ..
            } => {
                assert_eq!(status, StatusCode::PermissionDenied as i32);
                assert_eq!(domain_code, DOMAIN_CODE_REMOTE_WRITE_DISABLED);
            }
            other => panic!("expected remote_write_disabled, got {other:?}"),
        };

        assert_write_disabled(
            client
                .unary::<ReplyTargetAgentRequest, ReplyTargetAgentResponse>(
                    METHOD_REMOTE_COMPUTER_TARGET_REPLY_AGENT,
                    &ReplyTargetAgentRequest {
                        request: None,
                        input_kind: 0,
                        input_value: String::new(),
                    },
                    Default::default(),
                )
                .await
                .unwrap_err(),
        );
        assert_write_disabled(
            client
                .unary::<StopTargetAgentRequest, StopTargetAgentResponse>(
                    METHOD_REMOTE_COMPUTER_TARGET_STOP_AGENT,
                    &StopTargetAgentRequest {
                        reference: None,
                        has_created_at: false,
                        created_at: 0,
                        turn: 0,
                        state: 0,
                        has_since: false,
                        since: 0,
                    },
                    Default::default(),
                )
                .await
                .unwrap_err(),
        );
        assert_write_disabled(
            client
                .unary::<SendTargetTerminalInputRequest, SendTargetTerminalInputResponse>(
                    METHOD_REMOTE_COMPUTER_TARGET_SEND_TERMINAL_INPUT,
                    &SendTargetTerminalInputRequest {
                        reference: None,
                        data: b"hi".to_vec(),
                    },
                    Default::default(),
                )
                .await
                .unwrap_err(),
        );
        assert_write_disabled(
            client
                .unary::<ExecTargetTerminalProgramRequest, ExecTargetTerminalProgramResponse>(
                    METHOD_REMOTE_COMPUTER_TARGET_EXEC_TERMINAL_PROGRAM,
                    &ExecTargetTerminalProgramRequest {
                        reference: None,
                        argv: vec!["/bin/true".to_owned()],
                        timeout_seconds: 5,
                    },
                    Default::default(),
                )
                .await
                .unwrap_err(),
        );

        dispatch.abort();
        let _ = fs::remove_dir_all(&state_dir);
    }

    #[tokio::test]
    async fn target_agent_and_terminal_write_rpcs_reject_local_owner_with_device_only() {
        let state_dir = temp_state_dir("sigo-remote-agent-device-only");
        let rpc_state = build_test_rpc_state(&state_dir, true);
        let (server_sock, client_sock) = UnixStream::pair().unwrap();
        let server_session = MuxSession::open_local_unix(
            server_sock,
            SessionRole::Responder,
            SessionOptions::default(),
        )
        .unwrap();
        let client_session = MuxSession::open_local_unix(
            client_sock,
            SessionRole::Initiator,
            SessionOptions::default(),
        )
        .unwrap();

        let owner = SessionCaller::Local(PeerCredentials::loopback_owner(501));
        let server = RpcServer::new(server_session);
        register_remote_computer_target_handlers(&server, rpc_state, owner);
        let dispatch = server.spawn_dispatch();
        let client = RpcClient::new(client_session);

        let assert_device_only = |err: RpcError| match err {
            RpcError::Status {
                status,
                domain_code,
                ..
            } => {
                assert_eq!(status, StatusCode::PermissionDenied as i32);
                assert_eq!(domain_code, DOMAIN_CODE_DEVICE_ONLY);
            }
            other => panic!("expected device_only, got {other:?}"),
        };

        assert_device_only(
            client
                .unary::<ListTargetAgentsRequest, ListTargetAgentsResponse>(
                    METHOD_REMOTE_COMPUTER_TARGET_LIST_AGENTS,
                    &ListTargetAgentsRequest {},
                    Default::default(),
                )
                .await
                .unwrap_err(),
        );
        let mut wait_stream = client
            .server_stream_bytes(
                METHOD_REMOTE_COMPUTER_TARGET_WAIT_AGENT,
                WaitTargetAgentRequest {
                    reference: None,
                    has_created_at: false,
                    created_at: 0,
                    timeout_ms: 1000,
                }
                .encode_to_vec(),
                Default::default(),
            )
            .await
            .unwrap();
        assert_device_only(
            wait_stream
                .recv_response::<WaitTargetAgentResponse>()
                .await
                .unwrap_err(),
        );
        assert_device_only(
            client
                .unary::<ReplyTargetAgentRequest, ReplyTargetAgentResponse>(
                    METHOD_REMOTE_COMPUTER_TARGET_REPLY_AGENT,
                    &ReplyTargetAgentRequest {
                        request: None,
                        input_kind: 0,
                        input_value: String::new(),
                    },
                    Default::default(),
                )
                .await
                .unwrap_err(),
        );
        assert_device_only(
            client
                .unary::<StopTargetAgentRequest, StopTargetAgentResponse>(
                    METHOD_REMOTE_COMPUTER_TARGET_STOP_AGENT,
                    &StopTargetAgentRequest {
                        reference: None,
                        has_created_at: false,
                        created_at: 0,
                        turn: 0,
                        state: 0,
                        has_since: false,
                        since: 0,
                    },
                    Default::default(),
                )
                .await
                .unwrap_err(),
        );
        assert_device_only(
            client
                .unary::<SendTargetTerminalInputRequest, SendTargetTerminalInputResponse>(
                    METHOD_REMOTE_COMPUTER_TARGET_SEND_TERMINAL_INPUT,
                    &SendTargetTerminalInputRequest {
                        reference: None,
                        data: b"x".to_vec(),
                    },
                    Default::default(),
                )
                .await
                .unwrap_err(),
        );
        assert_device_only(
            client
                .unary::<ExecTargetTerminalProgramRequest, ExecTargetTerminalProgramResponse>(
                    METHOD_REMOTE_COMPUTER_TARGET_EXEC_TERMINAL_PROGRAM,
                    &ExecTargetTerminalProgramRequest {
                        reference: None,
                        argv: vec!["/bin/true".to_owned()],
                        timeout_seconds: 5,
                    },
                    Default::default(),
                )
                .await
                .unwrap_err(),
        );

        dispatch.abort();
        let _ = fs::remove_dir_all(&state_dir);
    }

    #[tokio::test]
    async fn initiator_write_rpcs_enforce_local_allow_remote_writes_gate() {
        let state_dir = temp_state_dir("sigo-remote-source-write-gate");
        let rpc_state = build_test_rpc_state(&state_dir, false);
        let (server_sock, client_sock) = UnixStream::pair().unwrap();
        let server_session = MuxSession::open_local_unix(
            server_sock,
            SessionRole::Responder,
            SessionOptions::default(),
        )
        .unwrap();
        let client_session = MuxSession::open_local_unix(
            client_sock,
            SessionRole::Initiator,
            SessionOptions::default(),
        )
        .unwrap();

        let owner = SessionCaller::Local(PeerCredentials::loopback_owner(501));
        let server = RpcServer::new(server_session);
        register_remote_computer_handlers(&server, rpc_state, owner);
        let dispatch = server.spawn_dispatch();
        let client = RpcClient::new(client_session);

        let target = RemoteComputerTarget {
            service_origin: "http://127.0.0.1:1".to_owned(),
            computer_id: "env-remote".to_owned(),
            generation: "gen-1".to_owned(),
            bearer: "tok".to_owned(),
        };
        let reference = RemoteWorkbenchTerminalRef {
            environment_id: "env-remote".to_owned(),
            core_id: "core-1".to_owned(),
            address: "t1".to_owned(),
        };

        let reply_resp: ReplyRemoteAgentResponse = client
            .unary(
                METHOD_REMOTE_COMPUTER_REPLY_AGENT,
                &ReplyRemoteAgentRequest {
                    target: Some(target.clone()),
                    request: Some(RemoteAgentRequest {
                        reference: Some(reference.clone()),
                        created_at: 1,
                        turn: 1,
                        blocked_at: 2,
                    }),
                    input_kind: 2,
                    input_value: "ok".to_owned(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(reply_resp.outcome, RemoteComputerOutcome::Error as i32);
        assert_eq!(reply_resp.error_code, DOMAIN_CODE_REMOTE_WRITE_DISABLED);

        let stop_resp: StopRemoteAgentResponse = client
            .unary(
                METHOD_REMOTE_COMPUTER_STOP_AGENT,
                &StopRemoteAgentRequest {
                    target: Some(target.clone()),
                    reference: Some(reference.clone()),
                    has_created_at: true,
                    created_at: 1,
                    turn: 1,
                    state: 2,
                    has_since: false,
                    since: 0,
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(stop_resp.outcome, RemoteComputerOutcome::Error as i32);
        assert_eq!(stop_resp.error_code, DOMAIN_CODE_REMOTE_WRITE_DISABLED);

        let send_resp: SendRemoteTerminalInputResponse = client
            .unary(
                METHOD_REMOTE_COMPUTER_SEND_TERMINAL_INPUT,
                &SendRemoteTerminalInputRequest {
                    target: Some(target.clone()),
                    reference: Some(reference.clone()),
                    data: b"hello".to_vec(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(send_resp.outcome, RemoteComputerOutcome::Error as i32);
        assert_eq!(send_resp.error_code, DOMAIN_CODE_REMOTE_WRITE_DISABLED);

        let exec_resp: ExecRemoteTerminalProgramResponse = client
            .unary(
                METHOD_REMOTE_COMPUTER_EXEC_TERMINAL_PROGRAM,
                &ExecRemoteTerminalProgramRequest {
                    target: Some(target),
                    reference: Some(reference),
                    argv: vec!["/bin/true".to_owned()],
                    timeout_seconds: 5,
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(exec_resp.outcome, RemoteComputerOutcome::Error as i32);
        assert_eq!(exec_resp.error_code, DOMAIN_CODE_REMOTE_WRITE_DISABLED);

        dispatch.abort();
        let _ = fs::remove_dir_all(&state_dir);
    }

    #[test]
    fn classify_relay_close_maps_4406_and_legacy_reason_to_update_daemon() {
        assert_eq!(
            classify_relay_close_reason("relay closed (4406): environment_update_required"),
            "update_daemon"
        );
        assert_eq!(
            classify_relay_close_reason("environment_update_required"),
            "update_daemon"
        );
        assert_eq!(classify_relay_close_reason("4426"), "update_daemon");
        assert_eq!(
            classify_relay_close_reason("relay closed (4404): environment_offline"),
            "computer_offline"
        );
    }

    #[tokio::test]
    async fn apply_remote_update_enforces_device_only_trust_write_gate_and_link_validation() {
        use std::sync::atomic::AtomicUsize;

        use rusqlite::{Connection, params};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let state_dir = temp_state_dir("sigo-remote-apply-update");
        let valid_req = ApplyRemoteUpdateRequest {
            target_generation: "gen-target".to_owned(),
            source_computer_id: "env-source".to_owned(),
            source_generation: "gen-source".to_owned(),
            admission: 1,
        };

        // 1. Local owner MUST receive `device_only`.
        {
            let rpc_state = build_test_rpc_state(&state_dir, true);
            let (server_sock, client_sock) = UnixStream::pair().unwrap();
            let server_session = MuxSession::open_local_unix(
                server_sock,
                SessionRole::Responder,
                SessionOptions::default(),
            )
            .unwrap();
            let client_session = MuxSession::open_local_unix(
                client_sock,
                SessionRole::Initiator,
                SessionOptions::default(),
            )
            .unwrap();
            let owner = SessionCaller::Local(PeerCredentials::loopback_owner(501));
            let server = RpcServer::new(server_session);
            register_remote_computer_target_handlers(&server, rpc_state, owner);
            let dispatch = server.spawn_dispatch();
            let client = RpcClient::new(client_session);

            let err = client
                .unary::<ApplyRemoteUpdateRequest, ApplyRemoteUpdateResponse>(
                    METHOD_REMOTE_COMPUTER_TARGET_APPLY_UPDATE,
                    &valid_req,
                    Default::default(),
                )
                .await
                .unwrap_err();
            assert!(matches!(
                err,
                RpcError::Status { status, ref domain_code, .. }
                    if status == StatusCode::PermissionDenied as i32
                        && domain_code == DOMAIN_CODE_DEVICE_ONLY
            ));
            dispatch.abort();
        }

        // 2. Initiator `UpdateRemoteComputer` rejects Relay caller with `owner_only` and local write gate off.
        {
            let rpc_state = build_test_rpc_state(&state_dir, false);
            let (server_sock, client_sock) = UnixStream::pair().unwrap();
            let server_session = MuxSession::open_local_unix(
                server_sock,
                SessionRole::Responder,
                SessionOptions::default(),
            )
            .unwrap();
            let client_session = MuxSession::open_local_unix(
                client_sock,
                SessionRole::Initiator,
                SessionOptions::default(),
            )
            .unwrap();
            let owner = SessionCaller::Local(PeerCredentials::loopback_owner(501));
            let server = RpcServer::new(server_session);
            register_remote_computer_handlers(&server, rpc_state, owner);
            let dispatch = server.spawn_dispatch();
            let client = RpcClient::new(client_session);

            let resp: UpdateRemoteComputerResponse = client
                .unary(
                    METHOD_REMOTE_COMPUTER_UPDATE,
                    &UpdateRemoteComputerRequest {
                        target: Some(RemoteComputerTarget {
                            service_origin: "http://127.0.0.1:1".to_owned(),
                            computer_id: "env-target".to_owned(),
                            generation: "gen-target".to_owned(),
                            bearer: "tok".to_owned(),
                        }),
                    },
                    Default::default(),
                )
                .await
                .unwrap();
            assert_eq!(resp.outcome, RemoteComputerOutcome::Error as i32);
            assert_eq!(resp.error_code, DOMAIN_CODE_REMOTE_WRITE_DISABLED);
            dispatch.abort();
        }

        // 3. Trusted Relay device checks: write gate, invalid admission, missing updater, link check, single-flight.
        let device_id = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
        let target_signer = EnvironmentSigner::generate().unwrap();
        let source_signer = EnvironmentSigner::generate().unwrap();
        let source_pub_bytes: [u8; POINT_SIZE] = source_signer
            .public_key_bytes()
            .try_into()
            .expect("65-byte point");

        // Start minimal local HTTP mock Service for `POST /v1/environment-link`.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let service_origin = format!("http://127.0.0.1:{}", addr.port());
        let expected_target_pub = target_signer.public_key_b64u().to_owned();
        let expected_source_pub = source_signer.public_key_b64u().to_owned();
        let mock_service = tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let target_pub = expected_target_pub.clone();
                let source_pub = expected_source_pub.clone();
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 2048];
                    let body_start = loop {
                        let n = sock.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            break pos + 4;
                        }
                    };
                    let headers = String::from_utf8_lossy(&buf[..body_start]);
                    let content_len: usize = headers
                        .lines()
                        .find_map(|line| {
                            let (name, val) = line.split_once(':')?;
                            if name.eq_ignore_ascii_case("content-length") {
                                val.trim().parse().ok()
                            } else {
                                None
                            }
                        })
                        .unwrap_or(0);
                    while buf.len() < body_start + content_len {
                        let n = sock.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                    }
                    let body = String::from_utf8_lossy(&buf[body_start..]);
                    let json: serde_json::Value =
                        serde_json::from_str(&body).unwrap_or(serde_json::Value::Null);
                    let env_id = json["environmentId"].as_str().unwrap_or("");
                    let pub_key = json["publicKey"].as_str().unwrap_or("");
                    let (etag, key_matches) = if env_id == "env-target" {
                        ("\"gen-target\"", pub_key == target_pub)
                    } else if env_id == "env-source" {
                        ("\"gen-source\"", pub_key == source_pub)
                    } else {
                        ("\"gen-other\"", false)
                    };
                    let resp_body =
                        format!("{{\"linked\":true,\"active\":true,\"keyMatches\":{key_matches}}}");
                    let http = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nETag: {etag}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                        resp_body.len()
                    );
                    let _ = sock.write_all(http.as_bytes()).await;
                });
            }
        });

        // Seed `environment.sqlite` with local environment identity & account link.
        {
            let conn = Connection::open(state_dir.join("environment.sqlite")).unwrap();
            conn.execute_batch(
                "CREATE TABLE environment (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), id TEXT NOT NULL);
                 CREATE TABLE relay_identity (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), secret BLOB NOT NULL, public TEXT NOT NULL);
                 CREATE TABLE account_link (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), service TEXT NOT NULL, account_id TEXT NOT NULL, account_name TEXT, linked_at INTEGER NOT NULL, unlinked_at INTEGER);",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO environment (singleton, id) VALUES (1, 'env-target')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO relay_identity (singleton, secret, public) VALUES (1, ?1, ?2)",
                params![
                    target_signer.pkcs8_der().expose_secret(),
                    target_signer.public_key_b64u()
                ],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO account_link (singleton, service, account_id, account_name, linked_at, unlinked_at) VALUES (1, ?1, 'acct-1', 'Tester', 1000, NULL)",
                params![service_origin],
            )
            .unwrap();
        }

        // Enroll trusted Relay device on target AccessStore.
        let rpc_state_disabled = build_test_rpc_state(&state_dir, false);
        let (ticket, _) = rpc_state_disabled.access.store().issue_ticket().unwrap();
        assert_eq!(
            rpc_state_disabled
                .access
                .redeem_channel_ticket(device_id, &ticket, None),
            crate::access::store::TicketRedemptionOutcome::Trusted
        );

        let open_trusted_client = |rpc_state: Arc<DaemonRpcState>| {
            let watch = rpc_state.access.watch_device(device_id);
            let enrollment = rpc_state
                .access
                .store()
                .device_enrollment(device_id)
                .unwrap();
            let (server_sock, client_sock) = UnixStream::pair().unwrap();
            let server_session = MuxSession::open_local_unix(
                server_sock,
                SessionRole::Responder,
                SessionOptions::default(),
            )
            .unwrap();
            let client_session = MuxSession::open_local_unix(
                client_sock,
                SessionRole::Initiator,
                SessionOptions::default(),
            )
            .unwrap();
            let (relay_ctx, _, _) = RelayDeviceContext::new(
                device_id.to_owned(),
                source_pub_bytes,
                target_signer.public_key_b64u().to_owned(),
                None,
                None,
                Some((watch, enrollment)),
            );
            let server = RpcServer::new(server_session);
            register_remote_computer_target_handlers(
                &server,
                rpc_state,
                SessionCaller::Relay(relay_ctx),
            );
            let dispatch = server.spawn_dispatch();
            (RpcClient::new(client_session), dispatch)
        };

        // 3a. Target `allow_remote_writes = false` -> `remote_write_disabled`.
        {
            let (client, dispatch) = open_trusted_client(rpc_state_disabled);
            let err = client
                .unary::<ApplyRemoteUpdateRequest, ApplyRemoteUpdateResponse>(
                    METHOD_REMOTE_COMPUTER_TARGET_APPLY_UPDATE,
                    &valid_req,
                    Default::default(),
                )
                .await
                .unwrap_err();
            assert!(matches!(
                err,
                RpcError::Status { status, ref domain_code, .. }
                    if status == StatusCode::PermissionDenied as i32
                        && domain_code == DOMAIN_CODE_REMOTE_WRITE_DISABLED
            ));
            dispatch.abort();
        }

        // 3b. Enabled write gate, invalid admission -> `invalid_request`; no updater -> `update_unavailable`.
        let rpc_state = build_test_rpc_state(&state_dir, true);
        let (client, dispatch) = open_trusted_client(rpc_state);

        let bad_admission = client
            .unary::<ApplyRemoteUpdateRequest, ApplyRemoteUpdateResponse>(
                METHOD_REMOTE_COMPUTER_TARGET_APPLY_UPDATE,
                &ApplyRemoteUpdateRequest {
                    admission: 2,
                    ..valid_req.clone()
                },
                Default::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            bad_admission,
            RpcError::Status { status, ref domain_code, .. }
                if status == StatusCode::InvalidArgument as i32
                    && domain_code == DOMAIN_CODE_INVALID_REQUEST
        ));

        let no_updater = client
            .unary::<ApplyRemoteUpdateRequest, ApplyRemoteUpdateResponse>(
                METHOD_REMOTE_COMPUTER_TARGET_APPLY_UPDATE,
                &valid_req,
                Default::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            no_updater,
            RpcError::Status { ref domain_code, .. }
                if domain_code == DOMAIN_CODE_UPDATE_UNAVAILABLE
        ));

        // 3c. Register updater: stale generation -> `link_changed`; valid request -> starts once!
        let runs = Arc::new(AtomicUsize::new(0));
        let (gate_tx, gate_rx) = tokio::sync::watch::channel(false);
        let runs_cb = Arc::clone(&runs);
        let _guard = crate::updater::register_remote_updater(
            &state_dir,
            Arc::new(move |_port| {
                let runs_cb = Arc::clone(&runs_cb);
                let mut gate_rx = gate_rx.clone();
                Box::pin(async move {
                    runs_cb.fetch_add(1, Ordering::SeqCst);
                    let _ = gate_rx.wait_for(|&done| done).await;
                    Ok(())
                })
            }),
        );

        let stale_gen = client
            .unary::<ApplyRemoteUpdateRequest, ApplyRemoteUpdateResponse>(
                METHOD_REMOTE_COMPUTER_TARGET_APPLY_UPDATE,
                &ApplyRemoteUpdateRequest {
                    target_generation: "stale-gen".to_owned(),
                    ..valid_req.clone()
                },
                Default::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            stale_gen,
            RpcError::Status { ref domain_code, .. }
                if domain_code == DOMAIN_CODE_LINK_CHANGED
        ));

        let started_1: ApplyRemoteUpdateResponse = client
            .unary(
                METHOD_REMOTE_COMPUTER_TARGET_APPLY_UPDATE,
                &valid_req,
                Default::default(),
            )
            .await
            .unwrap();
        assert!(started_1.started);

        // Concurrent second call deduplicates while first is in flight.
        let started_2: ApplyRemoteUpdateResponse = client
            .unary(
                METHOD_REMOTE_COMPUTER_TARGET_APPLY_UPDATE,
                &valid_req,
                Default::default(),
            )
            .await
            .unwrap();
        assert!(started_2.started);

        tokio::time::sleep(Duration::from_millis(40)).await;
        assert_eq!(runs.load(Ordering::SeqCst), 1);
        let _ = gate_tx.send(true);

        dispatch.abort();
        mock_service.abort();
        let _ = fs::remove_dir_all(&state_dir);
    }
}
