//! Shared outbound Relay v2 + Noise NK handshake, channel-key refresh, device enrollment, and
//! approval-status polling (ADR-0066, ADR-0082, ADR-0087).

use sigo_types::id::EnvironmentId;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use sigo_channel::crypto::{AwsLcCryptoProvider, CryptoProvider, DeviceSigner};
use sigo_channel::error::{HandshakeError, MuxError};
use sigo_channel::handshake::{EarlyIntent, EnvironmentKey, InitiatorConfig};
use sigo_channel::limits::POINT_SIZE;
use sigo_channel::session::{MuxSession, SessionOptions};
use sigo_protocol::access::v1::{
    ApprovalState, DeviceLabel, GetApprovalStatusRequest, GetApprovalStatusResponse,
    RedeemGrantOutcome, RedeemGrantRequest, RedeemGrantResponse, device_access_service,
};
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError};
use sigo_service_client::signing::{
    CHANNEL_KEY_PROTOCOL_VERSION, ChannelKeyCertificate, DeviceKeyJwk, EnvironmentSigner,
    channel_key_certificate_message, random_token_b64u,
};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::BoxFuture;
use sigo_types::error::codes;
use sigo_types::secret::SecretString;
use sigo_types::time::{Clock, UnixMs};

use crate::carrier::RelayCarrierOpener;
use crate::error::RelayInitiatorError;

/// Default HTTP `Origin` header presented to Relay v2 client sockets.
pub const DESKTOP_WORKBENCH_ORIGIN: &str = "sigo-local://workbench";

/// Noise NK early-data intent operation used when enrolling an untrusted device via BootstrapGrant.
pub const CHANNEL_ENROLLMENT_INTENT: &str = "access.enroll";

const CODE_ALPHABET: &[u8; 32] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

/// Adapts an [`EnvironmentSigner`] into a [`DeviceSigner`] for Noise NK handshakes.
pub struct EnvironmentDeviceSigner {
    identity: Arc<EnvironmentSigner>,
    public_key: [u8; POINT_SIZE],
}

impl EnvironmentDeviceSigner {
    /// Wraps `identity` if its public key is a valid 65-byte uncompressed P-256 point.
    #[must_use]
    pub fn new(identity: Arc<EnvironmentSigner>) -> Option<Self> {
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

/// Decodes a base64url-encoded 65-byte uncompressed P-256 public key point.
pub fn decode_p256_point_b64u(raw: &str) -> Result<[u8; POINT_SIZE], RelayInitiatorError> {
    let bytes = URL_SAFE_NO_PAD
        .decode(raw.as_bytes())
        .map_err(RelayInitiatorError::KeyEncoding)?;
    let point: [u8; POINT_SIZE] = bytes
        .try_into()
        .map_err(|_| RelayInitiatorError::KeyLength)?;
    if point[0] != 0x04 {
        return Err(RelayInitiatorError::KeyCompressed);
    }
    Ok(point)
}

/// Verifies a signed [`ChannelKeyCertificate`] against the pinned Environment identity key.
pub fn verify_channel_certificate(
    cert: &ChannelKeyCertificate,
    environment_id: &EnvironmentId,
    identity_pin_b64u: &str,
    now: UnixMs,
) -> Result<[u8; POINT_SIZE], RelayInitiatorError> {
    if &cert.environment_id != environment_id
        || cert.protocol_version != CHANNEL_KEY_PROTOCOL_VERSION
    {
        return Err(RelayInitiatorError::MetadataMismatch);
    }
    if cert.not_after <= now.0 {
        return Err(RelayInitiatorError::Expired);
    }
    let pin_point = decode_p256_point_b64u(identity_pin_b64u)?;
    let channel_point = decode_p256_point_b64u(&cert.public_key)?;
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(cert.signature.as_bytes())
        .map_err(RelayInitiatorError::SignatureEncoding)?;
    let message = channel_key_certificate_message(
        &cert.environment_id,
        cert.protocol_version,
        &cert.public_key,
        cert.not_after,
    );
    AwsLcCryptoProvider
        .verify_ecdsa_p256_low_s(&pin_point, message.as_bytes(), &sig_bytes)
        .map_err(RelayInitiatorError::Signature)?;
    Ok(channel_point)
}

/// Computes the SHA-256 verification commitment sent in the `access.enroll` early-data intent.
#[must_use]
pub fn commitment_for(x: &str, y: &str, nonce: &str) -> String {
    let message = format!("Sigo verification commitment v1\n{x}\n{y}\n{nonce}");
    URL_SAFE_NO_PAD.encode(Sha256::digest(message.as_bytes()))
}

/// Derives the 8-character `XXXX-XXXX` verification code shown on both the pending device and
/// approving computer (`GLOSSARY.md`: Verification code).
#[must_use]
pub fn verification_code(
    environment_key_b64u: &str,
    device_key: &DeviceKeyJwk,
    challenge: &str,
    nonce: &str,
) -> String {
    let message = format!(
        "Sigo verification code v1\n{environment_key_b64u}\n{}\n{}\n{challenge}\n{nonce}",
        device_key.x, device_key.y
    );
    let digest: [u8; 32] = Sha256::digest(message.as_bytes()).into();
    let [b0, b1, b2, b3, b4, ..] = digest;
    format_verification_code([b0, b1, b2, b3, b4])
}

/// Formats 40 bits (the leading five bytes of a SHA-256 digest) into `XXXX-XXXX` using the Sigo
/// code alphabet.
#[must_use]
pub fn format_verification_code(prefix: [u8; 5]) -> String {
    let bits = prefix
        .iter()
        .fold(0_u64, |bits, &byte| (bits << 8) | u64::from(byte));
    let mut code = String::with_capacity(9);
    for idx in 0..8 {
        if idx == 4 {
            code.push('-');
        }
        #[expect(
            clippy::arithmetic_side_effects,
            reason = "idx < 8, so the shift stays in 0..=35 and cannot underflow"
        )]
        let shift = 35 - (idx * 5);
        // The 5-bit mask keeps the index inside the 32-symbol alphabet, so the fallback never shows.
        let symbol = CODE_ALPHABET
            .get(((bits >> shift) & 0x1f) as usize)
            .copied()
            .unwrap_or(b'?');
        code.push(char::from(symbol));
    }
    code
}

/// Strips control characters and clamps a computer display label to 64 chars.
#[must_use]
pub fn sanitize_computer_label(name: &str) -> String {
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

/// Classifies a `ServiceError` from Relay WebSocket connection/pairing.
#[must_use]
pub fn classify_relay_service_error(err: &ServiceError) -> RelayInitiatorError {
    match err {
        ServiceError::WebSocket(msg) => classify_relay_close_reason(msg),
        ServiceError::WebSocketTransport(_)
        | ServiceError::RelayTransport(_)
        | ServiceError::WebSocketHeader(_)
        | ServiceError::RelayChannelClosed(_)
        | ServiceError::RelayPairTimeout(_) => {
            RelayInitiatorError::ComputerOffline(err.to_string())
        }
        ServiceError::Unauthorized => RelayInitiatorError::SignInRequired,
        other => RelayInitiatorError::Failed(other.to_string()),
    }
}

/// Classifies a Relay WebSocket close reason into `UpdateDaemon` vs `ComputerOffline`.
#[must_use]
pub fn classify_relay_close_reason(reason: &str) -> RelayInitiatorError {
    if reason.contains("4406")
        || reason.contains("environment_update_required")
        || reason.contains("4426")
    {
        RelayInitiatorError::UpdateDaemon(reason.to_owned())
    } else {
        RelayInitiatorError::ComputerOffline(reason.to_owned())
    }
}

/// Port providing a short-lived BootstrapGrant JWT for device enrollment.
pub trait BootstrapGrantProvider: Send + Sync {
    /// Requests a 60-second BootstrapGrant JWT bound to `environment_id` and `device_key`.
    fn request_bootstrap_grant<'a>(
        &'a self,
        environment_id: &'a EnvironmentId,
        device_key: &'a DeviceKeyJwk,
    ) -> BoxFuture<'a, Result<SecretString, RelayInitiatorError>>;
}

/// Production [`BootstrapGrantProvider`] calling `ServiceClient::request_bootstrap_grant`.
pub struct ServiceBootstrapGrantProvider<'a> {
    client: &'a ServiceClient,
    bearer: &'a str,
}

impl<'a> ServiceBootstrapGrantProvider<'a> {
    /// Creates a grant provider backed by `client` and an Account session bearer.
    #[must_use]
    pub const fn new(client: &'a ServiceClient, bearer: &'a str) -> Self {
        Self { client, bearer }
    }
}

impl BootstrapGrantProvider for ServiceBootstrapGrantProvider<'_> {
    fn request_bootstrap_grant<'a>(
        &'a self,
        environment_id: &'a EnvironmentId,
        device_key: &'a DeviceKeyJwk,
    ) -> BoxFuture<'a, Result<SecretString, RelayInitiatorError>> {
        Box::pin(async move {
            self.client
                .request_bootstrap_grant(self.bearer, environment_id, device_key)
                .await
                .map_err(|err| match err {
                    ServiceError::Unauthorized => RelayInitiatorError::SignInRequired,
                    ServiceError::NotFound | ServiceError::PreconditionFailed => {
                        RelayInitiatorError::LinkChanged
                    }
                    other => RelayInitiatorError::Failed(other.to_string()),
                })
        })
    }
}

/// Target Environment metadata and device label presented during Noise NK initiation/enrollment.
#[derive(Debug, Clone)]
pub struct InitiatorTarget {
    pub environment_id: EnvironmentId,
    pub public_key: String,
    pub channel_key_certificate: Option<ChannelKeyCertificate>,
    pub device_name: String,
    pub device_kind: String,
}

/// Result of [`connect_and_enroll`].
pub enum InitiatorOutcome {
    /// Device is trusted; the returned `MuxSession` is ready for authenticated RPC and streams.
    Trusted {
        session: MuxSession,
        static_key: [u8; POINT_SIZE],
    },
    /// Remote computer has new-device approval enabled; `session` stays open to poll
    /// [`poll_approval_status`] until approved, denied, or expired.
    PendingApproval {
        session: MuxSession,
        verification_code: String,
        expires_at_ms: i64,
    },
}

/// Outcome of polling `DeviceAccessService/GetApprovalStatus` on a pending enrollment session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalPollOutcome {
    Pending { expires_at_ms: i64 },
    Approved,
    Denied,
    Expired,
}

/// Opens a Noise NK `MuxSession` over `carrier_opener`, retrying once when the responder returns a
/// freshly signed `ChannelKeyRefresh` certificate.
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub async fn open_noise_with_refresh(
    carrier_opener: &dyn RelayCarrierOpener,
    relay_origin: &ServiceOrigin,
    target_id: &EnvironmentId,
    target_pin: &str,
    mut static_key: [u8; POINT_SIZE],
    account_jwt: &str,
    origin_header: &str,
    identity: Arc<EnvironmentSigner>,
    early_data: Option<EarlyIntent>,
    timeout: Duration,
    clock: &dyn Clock,
) -> Result<(MuxSession, [u8; POINT_SIZE]), RelayInitiatorError> {
    for attempt in 0..2 {
        let carrier = carrier_opener
            .open_carrier(relay_origin, target_id, account_jwt, origin_header, timeout)
            .await?;

        let signer = EnvironmentDeviceSigner::new(Arc::clone(&identity))
            .ok_or(RelayInitiatorError::Signer)?;
        let mut cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: target_id.clone(),
                public_key: static_key,
            },
            signer,
        );
        cfg.request_certificate_refresh = true;
        cfg.early_data = early_data.clone();
        cfg.handshake_timeout = timeout;

        match MuxSession::open_initiator(carrier, cfg, SessionOptions::default()).await {
            Ok(session) => return Ok((session, static_key)),
            Err(MuxError::Transport(HandshakeError::ChannelKeyRefresh(cert_bytes)))
                if attempt == 0 =>
            {
                let refreshed: ChannelKeyCertificate = serde_json::from_slice(&cert_bytes)
                    .map_err(|_| RelayInitiatorError::ComputerVersionUnknown)?;
                static_key =
                    verify_channel_certificate(&refreshed, target_id, target_pin, clock.now())
                        .map_err(|_| RelayInitiatorError::ComputerVersionUnknown)?;
            }
            Err(MuxError::SessionClosed(reason)) => {
                return Err(classify_relay_close_reason(&reason));
            }
            Err(err) => return Err(RelayInitiatorError::Failed(err.to_string())),
        }
    }
    Err(RelayInitiatorError::Failed(
        "exhausted Noise NK channel-key refresh retries".to_owned(),
    ))
}

/// Connects to `target` over Relay v2 + Noise NK, refreshing stale channel certificates and
/// enrolling via `BootstrapGrantProvider` when the remote computer does not yet trust `identity`.
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub async fn connect_and_enroll(
    carrier_opener: &dyn RelayCarrierOpener,
    grant_provider: &dyn BootstrapGrantProvider,
    relay_origin: &ServiceOrigin,
    target: &InitiatorTarget,
    account_jwt: &str,
    origin_header: &str,
    identity: Arc<EnvironmentSigner>,
    timeout: Duration,
    clock: &dyn Clock,
) -> Result<InitiatorOutcome, RelayInitiatorError> {
    let Some(ref cert) = target.channel_key_certificate else {
        // Probe Relay pairing first so offline/outdated daemon surfaces the true Relay error
        // instead of masking it as an unknown channel certificate.
        let carrier = carrier_opener
            .open_carrier(
                relay_origin,
                &target.environment_id,
                account_jwt,
                origin_header,
                timeout,
            )
            .await?;
        carrier.closer.close("missing channel certificate");
        return Err(RelayInitiatorError::ComputerVersionUnknown);
    };

    let initial_static_key = verify_channel_certificate(
        cert,
        &target.environment_id,
        &target.public_key,
        clock.now(),
    )
    .map_err(|_| RelayInitiatorError::ComputerVersionUnknown)?;

    let (session, resolved_static_key) = open_noise_with_refresh(
        carrier_opener,
        relay_origin,
        &target.environment_id,
        &target.public_key,
        initial_static_key,
        account_jwt,
        origin_header,
        Arc::clone(&identity),
        None,
        timeout,
        clock,
    )
    .await?;

    let reply: ResponderReplyPayload =
        serde_json::from_slice(session.reply()).unwrap_or(ResponderReplyPayload {
            status: "untrusted".to_owned(),
            challenge: None,
        });

    match reply.status.as_str() {
        "trusted" => Ok(InitiatorOutcome::Trusted {
            session,
            static_key: resolved_static_key,
        }),
        "revoked" => {
            session.close("revoked");
            Err(RelayInitiatorError::DeviceRevoked)
        }
        _ => {
            session.close("enrolling");
            enroll_device(
                carrier_opener,
                grant_provider,
                relay_origin,
                target,
                resolved_static_key,
                account_jwt,
                origin_header,
                identity,
                timeout,
                clock,
            )
            .await
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
async fn enroll_device(
    carrier_opener: &dyn RelayCarrierOpener,
    grant_provider: &dyn BootstrapGrantProvider,
    relay_origin: &ServiceOrigin,
    target: &InitiatorTarget,
    static_key: [u8; POINT_SIZE],
    account_jwt: &str,
    origin_header: &str,
    identity: Arc<EnvironmentSigner>,
    timeout: Duration,
    clock: &dyn Clock,
) -> Result<InitiatorOutcome, RelayInitiatorError> {
    let device_jwk = identity.public_jwk();
    let nonce = random_token_b64u().map_err(|err| RelayInitiatorError::Failed(err.to_string()))?;
    let commitment = commitment_for(&device_jwk.x, &device_jwk.y, &nonce);
    let intent_payload = serde_json::to_vec(&serde_json::json!({ "commitment": commitment }))
        .map_err(|err| RelayInitiatorError::Failed(err.to_string()))?;

    let (session, resolved_static_key) = open_noise_with_refresh(
        carrier_opener,
        relay_origin,
        &target.environment_id,
        &target.public_key,
        static_key,
        account_jwt,
        origin_header,
        Arc::clone(&identity),
        Some(EarlyIntent {
            operation: CHANNEL_ENROLLMENT_INTENT.to_owned(),
            payload: intent_payload,
        }),
        timeout,
        clock,
    )
    .await?;

    let reply: ResponderReplyPayload =
        serde_json::from_slice(session.reply()).unwrap_or(ResponderReplyPayload {
            status: "untrusted".to_owned(),
            challenge: None,
        });
    if reply.status == "trusted" {
        return Ok(InitiatorOutcome::Trusted {
            session,
            static_key: resolved_static_key,
        });
    }
    if reply.status == "revoked" {
        session.close("revoked");
        return Err(RelayInitiatorError::DeviceRevoked);
    }
    let Some(challenge) = reply.challenge else {
        session.close("missing challenge");
        return Err(RelayInitiatorError::Failed(
            "enrollment responder omitted challenge".to_owned(),
        ));
    };

    let grant = match grant_provider
        .request_bootstrap_grant(&target.environment_id, &device_jwk)
        .await
    {
        Ok(grant) => grant,
        Err(err) => {
            session.close("grant failed");
            return Err(err);
        }
    };

    let rpc = RpcClient::new(session.clone());
    let req = RedeemGrantRequest {
        grant: grant.expose_secret().to_owned(),
        nonce: nonce.clone(),
        device: Some(DeviceLabel {
            name: sanitize_computer_label(&target.device_name),
            kind: target.device_kind.clone(),
        }),
    };
    let opts = RpcCallOptions {
        deadline_ms: u64::try_from(timeout.as_millis()).unwrap_or(u64::MAX),
        ..Default::default()
    };
    let resp: RedeemGrantResponse = rpc
        .unary(device_access_service::methods::REDEEM_GRANT, &req, opts)
        .await
        .map_err(|err| {
            session.close("redeem failed");
            match err {
                RpcError::Status { domain_code, .. } if domain_code == codes::DEVICE_REVOKED => {
                    RelayInitiatorError::DeviceRevoked
                }
                other => RelayInitiatorError::Failed(other.to_string()),
            }
        })?;

    match RedeemGrantOutcome::try_from(resp.outcome) {
        Ok(RedeemGrantOutcome::Trusted) => Ok(InitiatorOutcome::Trusted {
            session,
            static_key: resolved_static_key,
        }),
        Ok(RedeemGrantOutcome::Pending) => {
            let code = verification_code(&target.public_key, &device_jwk, &challenge, &nonce);
            Ok(InitiatorOutcome::PendingApproval {
                session,
                verification_code: code,
                expires_at_ms: resp.pending_expires_at_ms,
            })
        }
        _ => {
            session.close("unexpected grant reply");
            Err(RelayInitiatorError::Failed(
                "unexpected RedeemGrant outcome".to_owned(),
            ))
        }
    }
}

/// Polls `DeviceAccessService/GetApprovalStatus` on an open pending enrollment `RpcClient`.
pub async fn poll_approval_status(
    rpc: &RpcClient,
    timeout: Duration,
) -> Result<ApprovalPollOutcome, RelayInitiatorError> {
    let opts = RpcCallOptions {
        deadline_ms: u64::try_from(timeout.as_millis()).unwrap_or(u64::MAX),
        ..Default::default()
    };
    let resp: GetApprovalStatusResponse = rpc
        .unary(
            device_access_service::methods::GET_APPROVAL_STATUS,
            &GetApprovalStatusRequest {},
            opts,
        )
        .await
        .map_err(|err| RelayInitiatorError::Failed(err.to_string()))?;

    match ApprovalState::try_from(resp.state) {
        Ok(ApprovalState::Pending) => Ok(ApprovalPollOutcome::Pending {
            expires_at_ms: resp.expires_at_ms,
        }),
        Ok(ApprovalState::Approved) => Ok(ApprovalPollOutcome::Approved),
        Ok(ApprovalState::Denied | ApprovalState::Revoked) => Ok(ApprovalPollOutcome::Denied),
        Ok(ApprovalState::Expired) => Ok(ApprovalPollOutcome::Expired),
        _ => Err(RelayInitiatorError::Failed(
            "unexpected GetApprovalStatus state".to_owned(),
        )),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::Mutex;

    use sigo_channel::carrier::{CarrierParts, memory_carrier_pair};
    use sigo_channel::handshake::{
        DeviceAdmission, KeySelection, ResponderConfig, ResponderKeySelector, StaticEnvironmentKey,
    };
    use sigo_channel::limits::MAX_SECURE_CHANNEL_FRAME;
    use sigo_protocol::access::v1::{
        DeviceAccessService, DeviceAccessServiceServer, RedeemAddDeviceCodeRequest,
        RedeemAddDeviceCodeResponse,
    };
    use sigo_rpc::{RpcAuthorizer, RpcCapability, RpcContext, RpcRouter, StatusCode, Trailer};
    use sigo_types::time::FakeClock;

    use super::*;

    struct ScriptedCarrierOpener {
        carriers: Mutex<VecDeque<CarrierParts>>,
    }

    impl ScriptedCarrierOpener {
        fn new(carriers: Vec<CarrierParts>) -> Self {
            Self {
                carriers: Mutex::new(carriers.into()),
            }
        }
    }

    impl RelayCarrierOpener for ScriptedCarrierOpener {
        fn open_carrier<'a>(
            &'a self,
            _relay_origin: &'a ServiceOrigin,
            _target_environment_id: &'a EnvironmentId,
            _account_jwt: &'a str,
            _origin_header: &'a str,
            _timeout: Duration,
        ) -> BoxFuture<'a, Result<CarrierParts, RelayInitiatorError>> {
            let next = self.carriers.lock().unwrap().pop_front();
            Box::pin(async move {
                next.ok_or_else(|| {
                    RelayInitiatorError::ComputerOffline("no scripted carrier".to_owned())
                })
            })
        }
    }

    struct StaticGrantProvider(String);

    impl BootstrapGrantProvider for StaticGrantProvider {
        fn request_bootstrap_grant<'a>(
            &'a self,
            _environment_id: &'a EnvironmentId,
            _device_key: &'a DeviceKeyJwk,
        ) -> BoxFuture<'a, Result<SecretString, RelayInitiatorError>> {
            let grant = self.0.clone();
            Box::pin(async move { Ok(SecretString::new(grant)) })
        }
    }

    fn responder_config(
        env_id: &EnvironmentId,
        private_key: [u8; 32],
        public_key: [u8; POINT_SIZE],
        refresh_cert: Option<Vec<u8>>,
        admission: DeviceAdmission,
        reply: Vec<u8>,
    ) -> ResponderConfig {
        let static_key = StaticEnvironmentKey {
            environment_id: env_id.clone(),
            private_scalar: sigo_types::secret::SecretKey32::new(private_key),
            public_key,
        };
        let selector = match refresh_cert {
            Some(cert_bytes) => ResponderKeySelector::Select(Box::new(move |requested_pub| {
                if requested_pub == &static_key.public_key {
                    KeySelection::EnvironmentKey(static_key.clone())
                } else {
                    KeySelection::RefreshCertificate(cert_bytes.clone())
                }
            })),
            None => ResponderKeySelector::Static(static_key),
        };
        let mut cfg = ResponderConfig::new(selector, Box::new(move |_| admission));
        cfg.reply_to_device = Some(Box::new(move |_, _, _| Some(reply.clone())));
        cfg
    }

    #[derive(Clone)]
    struct DummyCaller;
    struct DummyCap;
    impl RpcCapability for DummyCap {
        fn revalidate(&self) -> Result<(), Trailer> {
            Ok(())
        }
    }

    #[derive(Clone)]
    struct DummyAuth;
    impl RpcAuthorizer for DummyAuth {
        type Caller = DummyCaller;
        type PublicCtx = DummyCap;
        type LocalOwnerCtx = DummyCap;
        type RelayDeviceCtx = DummyCap;
        type TrustedRelayCtx = DummyCap;
        type WorkbenchCtx = DummyCap;
        type RuntimeInternalCtx = DummyCap;

        fn caller_kind(&self, _: &Self::Caller) -> &'static str {
            "test"
        }
        fn authorize_public(&self, _: &Self::Caller, _: RpcContext) -> Result<DummyCap, Trailer> {
            Ok(DummyCap)
        }
        fn authorize_local_owner(
            &self,
            _: &Self::Caller,
            _: RpcContext,
        ) -> Result<DummyCap, Trailer> {
            Ok(DummyCap)
        }
        fn authorize_relay_device(
            &self,
            _: &Self::Caller,
            _: RpcContext,
        ) -> Result<DummyCap, Trailer> {
            Ok(DummyCap)
        }
        fn authorize_trusted_relay(
            &self,
            _: &Self::Caller,
            _: RpcContext,
        ) -> Result<DummyCap, Trailer> {
            Ok(DummyCap)
        }
        fn authorize_workbench(
            &self,
            _: &Self::Caller,
            _: RpcContext,
        ) -> Result<DummyCap, Trailer> {
            Ok(DummyCap)
        }
        fn authorize_runtime_internal(
            &self,
            _: &Self::Caller,
            _: RpcContext,
        ) -> Result<DummyCap, Trailer> {
            Ok(DummyCap)
        }
        fn authorize_remote_write(&self, _: &Self::Caller) -> Result<(), Trailer> {
            Ok(())
        }
    }

    #[derive(Clone)]
    struct FakeDeviceAccess {
        outcome: RedeemGrantOutcome,
        pending_expires_at_ms: i64,
        poll_state: Arc<Mutex<ApprovalState>>,
        seen_label: Arc<Mutex<Option<(String, String)>>>,
    }

    impl DeviceAccessService<DummyAuth> for FakeDeviceAccess {
        fn redeem_grant(
            &self,
            _caller: DummyCap,
            request: RedeemGrantRequest,
        ) -> impl Future<Output = Result<RedeemGrantResponse, Trailer>> + Send {
            if let Some(label) = request.device {
                *self.seen_label.lock().unwrap() = Some((label.name, label.kind));
            }
            std::future::ready(Ok(RedeemGrantResponse {
                outcome: self.outcome as i32,
                pending_expires_at_ms: self.pending_expires_at_ms,
            }))
        }

        fn redeem_add_device_code(
            &self,
            _caller: DummyCap,
            _request: RedeemAddDeviceCodeRequest,
        ) -> impl Future<Output = Result<RedeemAddDeviceCodeResponse, Trailer>> + Send {
            std::future::ready(Err(Trailer::error(
                StatusCode::Unimplemented,
                codes::FAILED,
                "unused",
            )))
        }

        fn get_approval_status(
            &self,
            _caller: DummyCap,
            _request: GetApprovalStatusRequest,
        ) -> impl Future<Output = Result<GetApprovalStatusResponse, Trailer>> + Send {
            std::future::ready({
                let state = *self.poll_state.lock().unwrap();
                Ok(GetApprovalStatusResponse {
                    state: state as i32,
                    expires_at_ms: self.pending_expires_at_ms,
                    ..Default::default()
                })
            })
        }

        fn list_devices(
            &self,
            _caller: DummyCap,
            _request: sigo_protocol::access::v1::ListDevicesRequest,
        ) -> impl Future<Output = Result<sigo_protocol::access::v1::ListDevicesResponse, Trailer>> + Send
        {
            std::future::ready(Err(Trailer::error(
                StatusCode::Unimplemented,
                codes::FAILED,
                "unused",
            )))
        }

        fn set_policy(
            &self,
            _caller: DummyCap,
            _request: sigo_protocol::access::v1::SetPolicyRequest,
        ) -> impl Future<Output = Result<sigo_protocol::access::v1::SetPolicyResponse, Trailer>> + Send
        {
            std::future::ready(Err(Trailer::error(
                StatusCode::Unimplemented,
                codes::FAILED,
                "unused",
            )))
        }

        fn approve_device(
            &self,
            _caller: DummyCap,
            _request: sigo_protocol::access::v1::ApproveDeviceRequest,
        ) -> impl Future<Output = Result<sigo_protocol::access::v1::ApproveDeviceResponse, Trailer>> + Send
        {
            std::future::ready(Err(Trailer::error(
                StatusCode::Unimplemented,
                codes::FAILED,
                "unused",
            )))
        }

        fn deny_device(
            &self,
            _caller: DummyCap,
            _request: sigo_protocol::access::v1::DenyDeviceRequest,
        ) -> impl Future<Output = Result<sigo_protocol::access::v1::DenyDeviceResponse, Trailer>> + Send
        {
            std::future::ready(Err(Trailer::error(
                StatusCode::Unimplemented,
                codes::FAILED,
                "unused",
            )))
        }

        fn confirm_device(
            &self,
            _caller: DummyCap,
            _request: sigo_protocol::access::v1::ConfirmDeviceRequest,
        ) -> impl Future<Output = Result<sigo_protocol::access::v1::ConfirmDeviceResponse, Trailer>> + Send
        {
            std::future::ready(Err(Trailer::error(
                StatusCode::Unimplemented,
                codes::FAILED,
                "unused",
            )))
        }

        fn revoke_device(
            &self,
            _caller: DummyCap,
            _request: sigo_protocol::access::v1::RevokeDeviceRequest,
        ) -> impl Future<Output = Result<sigo_protocol::access::v1::RevokeDeviceResponse, Trailer>> + Send
        {
            std::future::ready(Err(Trailer::error(
                StatusCode::Unimplemented,
                codes::FAILED,
                "unused",
            )))
        }

        fn logout(
            &self,
            _caller: DummyCap,
            _request: sigo_protocol::access::v1::LogoutRequest,
        ) -> impl Future<Output = Result<sigo_protocol::access::v1::LogoutResponse, Trailer>> + Send
        {
            std::future::ready(Err(Trailer::error(
                StatusCode::Unimplemented,
                codes::FAILED,
                "unused",
            )))
        }
    }

    fn make_cert(
        env_identity: &EnvironmentSigner,
        env_id: &EnvironmentId,
        channel_pub: &[u8; POINT_SIZE],
        not_after: i64,
    ) -> ChannelKeyCertificate {
        let pub_b64 = URL_SAFE_NO_PAD.encode(channel_pub);
        let msg = channel_key_certificate_message(
            env_id,
            CHANNEL_KEY_PROTOCOL_VERSION,
            &pub_b64,
            not_after,
        );
        let sig = env_identity.sign_raw(msg.as_bytes()).unwrap();
        ChannelKeyCertificate {
            environment_id: env_id.clone(),
            protocol_version: CHANNEL_KEY_PROTOCOL_VERSION,
            public_key: pub_b64,
            not_after,
            signature: URL_SAFE_NO_PAD.encode(sig),
        }
    }

    #[test]
    fn verification_code_maps_five_bit_groups_in_order() {
        assert_eq!(
            format_verification_code([0x00, 0x44, 0x32, 0x14, 0xc7]),
            "2345-6789"
        );
    }

    #[test]
    fn verification_code_reaches_both_ends_of_the_alphabet() {
        assert_eq!(format_verification_code([0; 5]), "2222-2222");
        assert_eq!(format_verification_code([0xff; 5]), "ZZZZ-ZZZZ");
    }

    #[test]
    fn malformed_p256_points_fail_with_the_error_that_names_the_defect() {
        let point = [&[0x04_u8][..], &[7; POINT_SIZE - 1]].concat();
        let encode = |bytes: &[u8]| URL_SAFE_NO_PAD.encode(bytes);
        // Empty, truncated and overlong keys report the length.
        for bytes in [
            &[][..],
            &point[..POINT_SIZE - 1],
            &[point.as_slice(), &[0]].concat(),
        ] {
            assert!(
                matches!(
                    decode_p256_point_b64u(&encode(bytes)),
                    Err(RelayInitiatorError::KeyLength)
                ),
                "{} bytes",
                bytes.len()
            );
        }
        assert!(matches!(
            decode_p256_point_b64u("not base64!"),
            Err(RelayInitiatorError::KeyEncoding(_))
        ));
        let compressed = [&[0x02_u8][..], &point[1..]].concat();
        assert!(matches!(
            decode_p256_point_b64u(&encode(&compressed)),
            Err(RelayInitiatorError::KeyCompressed)
        ));
        assert_eq!(
            decode_p256_point_b64u(&encode(&point)).ok(),
            Some(point.try_into().unwrap())
        );
    }

    #[test]
    fn classify_relay_close_maps_4406_and_legacy_reason_to_update_daemon() {
        assert_eq!(
            classify_relay_close_reason("relay closed (4406): environment_update_required")
                .wire_code(),
            "update_daemon"
        );
        assert_eq!(
            classify_relay_close_reason("environment_update_required").wire_code(),
            "update_daemon"
        );
        assert_eq!(
            classify_relay_close_reason("4426").wire_code(),
            "update_daemon"
        );
        assert_eq!(
            classify_relay_close_reason("relay closed (4404): environment_offline").wire_code(),
            "computer_offline"
        );
    }

    #[test]
    fn verify_channel_certificate_rejects_expired_and_mismatched_metadata() {
        let env_signer = EnvironmentSigner::generate().unwrap();
        let kp_pub = AwsLcCryptoProvider
            .public_point_from_scalar(&[7u8; 32])
            .unwrap();
        let env_id = EnvironmentId::from_static("env-1");
        let valid = make_cert(&env_signer, &env_id, &kp_pub, 20_000);
        assert_eq!(
            verify_channel_certificate(
                &valid,
                &env_id,
                env_signer.public_key_b64u(),
                UnixMs(10_000)
            )
            .unwrap(),
            kp_pub
        );
        assert!(matches!(
            verify_channel_certificate(
                &valid,
                &env_id,
                env_signer.public_key_b64u(),
                UnixMs(20_000)
            ),
            Err(RelayInitiatorError::Expired)
        ));
        assert!(matches!(
            verify_channel_certificate(
                &valid,
                &EnvironmentId::from_static("env-other"),
                env_signer.public_key_b64u(),
                UnixMs(10_000)
            ),
            Err(RelayInitiatorError::MetadataMismatch)
        ));
    }

    #[tokio::test]
    async fn memory_carrier_noise_nk_handles_trusted_revoked_and_pending_enrollment() {
        let env_signer = EnvironmentSigner::generate().unwrap();
        let device_signer = Arc::new(EnvironmentSigner::generate().unwrap());
        let env_id = EnvironmentId::from_static("env-remote-1");
        let relay_origin = ServiceOrigin::parse("https://relay.example.test").unwrap();
        let clock = FakeClock::new(UnixMs(10_000));

        // 1. Trusted path with channel-key refresh on attempt 0 -> retry with refreshed key succeeds.
        let old_pub = AwsLcCryptoProvider
            .public_point_from_scalar(&[7u8; 32])
            .unwrap();
        let fresh_priv = [9u8; 32];
        let fresh_pub = AwsLcCryptoProvider
            .public_point_from_scalar(&fresh_priv)
            .unwrap();
        let old_cert = make_cert(&env_signer, &env_id, &old_pub, 50_000);
        let fresh_cert = make_cert(&env_signer, &env_id, &fresh_pub, 60_000);
        let fresh_cert_json = serde_json::to_vec(&fresh_cert).unwrap();

        let (c1_init, c1_resp) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
        let (c2_init, c2_resp) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);

        let r1_task = tokio::spawn({
            let cert_bytes = fresh_cert_json.clone();
            let env_id = env_id.clone();
            async move {
                let cfg = responder_config(
                    &env_id,
                    fresh_priv,
                    fresh_pub,
                    Some(cert_bytes),
                    DeviceAdmission::Trusted,
                    br#"{"status":"trusted"}"#.to_vec(),
                );
                // Initiator uses old_pub -> responder emits ChannelKeyRefresh and exits handshake.
                let _ = MuxSession::accept_responder(c1_resp, cfg, SessionOptions::default()).await;
            }
        });
        let r2_task = tokio::spawn({
            let cert_bytes = fresh_cert_json.clone();
            let env_id = env_id.clone();
            async move {
                let cfg = responder_config(
                    &env_id,
                    fresh_priv,
                    fresh_pub,
                    Some(cert_bytes),
                    DeviceAdmission::Trusted,
                    br#"{"status":"trusted"}"#.to_vec(),
                );
                MuxSession::accept_responder(c2_resp, cfg, SessionOptions::default())
                    .await
                    .unwrap()
            }
        });

        let opener = ScriptedCarrierOpener::new(vec![c1_init, c2_init]);
        let grants = StaticGrantProvider("grant-unused".to_owned());
        let target = InitiatorTarget {
            environment_id: env_id.clone(),
            public_key: env_signer.public_key_b64u().to_owned(),
            channel_key_certificate: Some(old_cert),
            device_name: "Studio MacBook".to_owned(),
            device_kind: "computer".to_owned(),
        };
        let outcome = connect_and_enroll(
            &opener,
            &grants,
            &relay_origin,
            &target,
            "jwt-1",
            DESKTOP_WORKBENCH_ORIGIN,
            Arc::clone(&device_signer),
            Duration::from_secs(5),
            &clock,
        )
        .await
        .unwrap();
        let _ = r1_task.await;
        let resp_session = r2_task.await.unwrap();
        match outcome {
            InitiatorOutcome::Trusted {
                session,
                static_key,
            } => {
                assert_eq!(static_key, fresh_pub);
                session.close("done");
            }
            InitiatorOutcome::PendingApproval { .. } => panic!("expected trusted outcome"),
        }
        resp_session.close("done");

        // 2. Untrusted -> Enrollment -> PendingApproval -> poll Pending -> Approved.
        let (e1_init, e1_resp) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
        let (e2_init, e2_resp) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);

        let poll_state = Arc::new(Mutex::new(ApprovalState::Pending));
        let seen_label = Arc::new(Mutex::new(None));
        let access_svc = FakeDeviceAccess {
            outcome: RedeemGrantOutcome::Pending,
            pending_expires_at_ms: 99_000,
            poll_state: Arc::clone(&poll_state),
            seen_label: Arc::clone(&seen_label),
        };

        let e1_task = tokio::spawn({
            let cert_bytes = fresh_cert_json.clone();
            let env_id = env_id.clone();
            async move {
                let cfg = responder_config(
                    &env_id,
                    fresh_priv,
                    fresh_pub,
                    Some(cert_bytes),
                    DeviceAdmission::Untrusted,
                    br#"{"status":"untrusted"}"#.to_vec(),
                );
                let _ = MuxSession::accept_responder(e1_resp, cfg, SessionOptions::default()).await;
            }
        });
        let e2_task = tokio::spawn({
            let env_id = env_id.clone();
            let cert_bytes = fresh_cert_json;
            let svc = access_svc.clone();
            async move {
                let mut cfg = responder_config(
                    &env_id,
                    fresh_priv,
                    fresh_pub,
                    Some(cert_bytes),
                    DeviceAdmission::Untrusted,
                    br#"{"status":"untrusted","challenge":"chal-xyz"}"#.to_vec(),
                );
                cfg.early_operations.insert(
                    CHANNEL_ENROLLMENT_INTENT.to_owned(),
                    Box::new(|_| Some(Vec::new())),
                );
                let session = MuxSession::accept_responder(e2_resp, cfg, SessionOptions::default())
                    .await
                    .unwrap();
                let router = Arc::new(
                    RpcRouter::new(DummyAuth).with_service(DeviceAccessServiceServer::new(svc)),
                );
                while let Some(stream) = session.accept_stream().await {
                    let r = Arc::clone(&router);
                    tokio::spawn(async move {
                        r.dispatch_stream(stream, &DummyCaller).await;
                    });
                }
            }
        });

        let opener2 = ScriptedCarrierOpener::new(vec![e1_init, e2_init]);
        let grants2 = StaticGrantProvider("bootstrap-grant-jwt".to_owned());
        let target2 = InitiatorTarget {
            environment_id: env_id.clone(),
            public_key: env_signer.public_key_b64u().to_owned(),
            channel_key_certificate: Some(fresh_cert),
            device_name: "Studio MacBook".to_owned(),
            device_kind: "computer".to_owned(),
        };
        let pending = connect_and_enroll(
            &opener2,
            &grants2,
            &relay_origin,
            &target2,
            "jwt-2",
            DESKTOP_WORKBENCH_ORIGIN,
            Arc::clone(&device_signer),
            Duration::from_secs(5),
            &clock,
        )
        .await
        .unwrap();
        let _ = e1_task.await;
        match pending {
            InitiatorOutcome::PendingApproval {
                session,
                verification_code,
                expires_at_ms,
            } => {
                assert_eq!(verification_code.len(), 9);
                assert_eq!(&verification_code[4..5], "-");
                assert_eq!(expires_at_ms, 99_000);
                assert_eq!(
                    *seen_label.lock().unwrap(),
                    Some(("Studio MacBook".to_owned(), "computer".to_owned()))
                );
                let rpc = RpcClient::new(session.clone());
                assert_eq!(
                    poll_approval_status(&rpc, Duration::from_secs(5))
                        .await
                        .unwrap(),
                    ApprovalPollOutcome::Pending {
                        expires_at_ms: 99_000
                    }
                );
                *poll_state.lock().unwrap() = ApprovalState::Approved;
                assert_eq!(
                    poll_approval_status(&rpc, Duration::from_secs(5))
                        .await
                        .unwrap(),
                    ApprovalPollOutcome::Approved
                );
                session.close("done");
            }
            InitiatorOutcome::Trusted { .. } => panic!("expected pending approval"),
        }
        let _ = e2_task.await;
    }
}
