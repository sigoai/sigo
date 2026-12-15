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
use sigo_channel::error::{HandshakeError, MuxError, RpcError};
use sigo_channel::handshake::{EarlyIntent, EnvironmentKey, InitiatorConfig};
use sigo_channel::limits::POINT_SIZE;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::rpc::{
    OpenHeader, RpcCallOptions, RpcClient, RpcServer, StatusCode, Trailer, encode_open_header,
};
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions};
use sigo_protocol::access::v1::{
    ApprovalState, DeviceLabel, GetApprovalStatusRequest, GetApprovalStatusResponse,
    ListDevicesRequest, ListDevicesResponse, RedeemGrantOutcome, RedeemGrantRequest,
    RedeemGrantResponse,
};
use sigo_protocol::environment::v1::call_remote_workbench_request::Operation as WorkbenchOp;
use sigo_protocol::environment::v1::{
    CallRemoteWorkbenchRequest, CallRemoteWorkbenchResponse, ConnectRemoteComputerRequest,
    ConnectRemoteComputerResponse, GetRemoteStatusRequest, GetRemoteStatusResponse,
    GetRemoteWorkbenchCatalogRequest, GetRemoteWorkbenchCatalogResponse, ListRemoteDevicesRequest,
    ListRemoteDevicesResponse, ReadRemoteWorkbenchScreenRequest, ReadRemoteWorkbenchScreenResponse,
    RemoteComputerOutcome, RemoteComputerTarget, RemoteTerminalAttachInit,
    RemoteTerminalAttachReply, RemoteWorkbenchCatalog, RemoteWorkbenchPane, RemoteWorkbenchScreen,
    RemoteWorkbenchSpace, RemoteWorkbenchTab, RemoteWorkbenchTarget, RemoteWorkbenchTerminal,
    RemoteWorkbenchTerminalRef,
};
use sigo_protocol::terminals::v1::{GetCatalogResponse, ReadScreenRequest, WorkbenchTerminalRef};
use sigo_protocol::{
    DOMAIN_CODE_DEVICE_REVOKED, DOMAIN_CODE_INVALID_REQUEST, DOMAIN_CODE_SESSION_REQUIRED,
    METHOD_DEVICE_ACCESS_GET_APPROVAL_STATUS, METHOD_DEVICE_ACCESS_LIST_DEVICES,
    METHOD_DEVICE_ACCESS_REDEEM_GRANT, METHOD_REMOTE_COMPUTER_CONNECT,
    METHOD_REMOTE_COMPUTER_LIST_DEVICES, METHOD_REMOTE_COMPUTER_TARGET_CATALOG,
    METHOD_REMOTE_COMPUTER_TARGET_SCREEN, METHOD_REMOTE_COMPUTER_TARGET_STATUS,
    METHOD_REMOTE_COMPUTER_TARGET_TERMINAL_RECORDS, METHOD_REMOTE_COMPUTER_WORKBENCH,
    SUPPORTED_PROTOCOL_VERSIONS,
};
use sigo_records::records::{RecordDecoder, UpstreamRecord};
use sigo_service_client::environments::AccountEnvironment;
use sigo_service_client::relay::RelayDataChannel;
use sigo_service_client::signing::{
    CHANNEL_KEY_PROTOCOL_VERSION, ChannelKeyCertificate, EnvironmentSigner,
    channel_key_certificate_message, random_token_b64u,
};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use tokio::sync::Mutex as AsyncMutex;

use crate::access::SessionCaller;
use crate::access::grant::verification_code;
use crate::health::now_unix_ms;
use crate::relay_link::{LinkedEnvironmentSnapshot, read_environment_snapshot};
use crate::relay_responder::relay_data_channel_to_carrier;
use crate::rpc_server::DaemonRpcState;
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
        self.pending
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().cloned())
    }

    fn set_pending(&self, next: Option<(String, i64)>) {
        if let Ok(mut guard) = self.pending.lock() {
            *guard = next;
        }
    }

    fn open_target_terminal_records_stream(&self) -> Result<MuxStream, MuxError> {
        let header = OpenHeader {
            method: METHOD_REMOTE_COMPUTER_TARGET_TERMINAL_RECORDS.to_owned(),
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
}

fn manager_registry() -> &'static StdMutex<HashMap<PathBuf, RemoteComputerManager>> {
    static REGISTRY: OnceLock<StdMutex<HashMap<PathBuf, RemoteComputerManager>>> = OnceLock::new();
    REGISTRY.get_or_init(|| StdMutex::new(HashMap::new()))
}

/// Returns the per-`state_dir` `RemoteComputerManager` for this daemon instance.
pub fn manager_for_state_dir(state_dir: &Path) -> RemoteComputerManager {
    let mut guard = manager_registry()
        .lock()
        .expect("remote computer manager registry poisoned");
    guard.entry(state_dir.to_path_buf()).or_default().clone()
}

/// Closes and removes all cached outbound peer sessions for `state_dir` on daemon shutdown.
pub async fn close_for_state_dir(state_dir: &Path) {
    let removed = {
        let mut guard = manager_registry()
            .lock()
            .expect("remote computer manager registry poisoned");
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
        let mut guard = self.locks.lock().expect("remote computer locks poisoned");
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
}

enum PrepareOutcome {
    Ready(Box<ReadyRemotePeer>),
    Pending { code: String, expires_at_ms: i64 },
    Error(&'static str),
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
            EnvironmentDeviceSigner(Arc::clone(&identity)),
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
    let Ok(identity) = EnvironmentSigner::from_pkcs8(pkcs8).map(Arc::new) else {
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
                    &account_jwt,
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

fn map_remote_call_rpc_error(err: &RpcError) -> &'static str {
    match err {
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
}

/// Handles a local Unix socket raw mux stream (`METHOD_REMOTE_COMPUTER_ATTACH`) for remote
/// CLI `sigo terminal attach`: performs the `RemoteTerminalAttachInit` / `RemoteTerminalAttachReply`
/// handshake, then bridges rev-7 binary terminal records bidirectionally over the cached Relay
/// Noise NK session while enforcing both source and destination `allow_remote_writes` gates.
pub async fn handle_remote_attach_stream(client_stream: MuxStream, state: Arc<DaemonRpcState>) {
    let init_bytes =
        match tokio::time::timeout(ATTACH_HANDSHAKE_TIMEOUT, client_stream.recv()).await {
            Ok(Ok(Some(bytes))) => bytes,
            _ => {
                client_stream.reset();
                return;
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

    let client_arc = Arc::new(client_stream);
    let remote_arc = Arc::new(remote_stream);

    // Bridge upstream (CLI -> target) and downstream (target -> CLI) in dedicated tasks so
    // `MuxStream::recv()` is never cancelled mid-frame inside a `select!`.
    let up_client = Arc::clone(&client_arc);
    let up_remote = Arc::clone(&remote_arc);
    let up_task = tokio::spawn(async move {
        let mut decoder = RecordDecoder::upstream();
        while let Ok(Some(bytes)) = up_client.recv().await {
            if !writable {
                let Ok(records) = decoder.push(&bytes) else {
                    break;
                };
                let forbidden = records.iter().any(|rec| {
                    matches!(
                        rec,
                        UpstreamRecord::Take { .. }
                            | UpstreamRecord::Input { .. }
                            | UpstreamRecord::Resize { .. }
                    )
                });
                if forbidden {
                    break;
                }
            }
            if up_remote.send(bytes).await.is_err() {
                break;
            }
        }
        up_remote.close();
    });

    let down_client = Arc::clone(&client_arc);
    let down_remote = Arc::clone(&remote_arc);
    let down_task = tokio::spawn(async move {
        while let Ok(Some(bytes)) = down_remote.recv().await {
            if down_client.send(bytes).await.is_err() {
                break;
            }
        }
        down_client.close();
    });

    let _ = tokio::join!(up_task, down_task);
    client_arc.close();
    remote_arc.close();
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use sigo_channel::rpc::{RpcClient, RpcServer, StatusCode};
    use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
    use sigo_protocol::{DOMAIN_CODE_DEVICE_ONLY, DOMAIN_CODE_OWNER_ONLY};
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
            source: sigo_protocol::environment::v1::CoreSourceKind::Scanned,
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

        let owner = SessionCaller::Local(PeerCredentials {
            uid: 501,
            pid: 1,
            start_time_us: 1,
            is_local_owner: true,
        });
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
}
