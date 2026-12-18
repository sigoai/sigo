//! Outbound Relay v2 + Noise NK handshake, channel-key refresh, and enrollment.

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
    DeviceLabel, RedeemGrantOutcome, RedeemGrantRequest, RedeemGrantResponse, device_access_service,
};
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError};
use sigo_service_client::environments::AccountEnvironment;
use sigo_service_client::relay::RelayDataChannel;
use sigo_service_client::signing::{
    CHANNEL_KEY_PROTOCOL_VERSION, ChannelKeyCertificate, DeviceKeyJwk, EnvironmentSigner,
    channel_key_certificate_message, random_token_b64u,
};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::error::codes;
use sigo_types::time::{Clock, UnixMs};

use crate::peer::{
    CachedRemotePeer, DESKTOP_WORKBENCH_ORIGIN, classify_relay_close_reason,
    classify_relay_service_error,
};

const CODE_ALPHABET: &[u8; 32] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

struct EnvironmentDeviceSigner {
    identity: Arc<EnvironmentSigner>,
    public_key: [u8; POINT_SIZE],
}

impl EnvironmentDeviceSigner {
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

fn decode_p256_point_b64u(
    raw: &str,
) -> Result<[u8; POINT_SIZE], crate::error::PeerEnvironmentError> {
    use crate::error::PeerEnvironmentError;
    let bytes = URL_SAFE_NO_PAD
        .decode(raw.as_bytes())
        .map_err(PeerEnvironmentError::KeyEncoding)?;
    let point: [u8; POINT_SIZE] = bytes
        .try_into()
        .map_err(|_| PeerEnvironmentError::KeyLength)?;
    if point[0] != 0x04 {
        return Err(PeerEnvironmentError::KeyCompressed);
    }
    Ok(point)
}

fn verify_channel_certificate(
    cert: &ChannelKeyCertificate,
    environment_id: &str,
    identity_pin_b64u: &str,
    now: UnixMs,
) -> Result<[u8; POINT_SIZE], crate::error::PeerEnvironmentError> {
    use crate::error::PeerEnvironmentError;
    if cert.environment_id != environment_id
        || cert.protocol_version != CHANNEL_KEY_PROTOCOL_VERSION
    {
        return Err(PeerEnvironmentError::MetadataMismatch);
    }
    if cert.not_after <= now.0 {
        return Err(PeerEnvironmentError::Expired);
    }
    let pin_point = decode_p256_point_b64u(identity_pin_b64u)?;
    let channel_point = decode_p256_point_b64u(&cert.public_key)?;
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(cert.signature.as_bytes())
        .map_err(PeerEnvironmentError::SignatureEncoding)?;
    let message = channel_key_certificate_message(
        &cert.environment_id,
        cert.protocol_version,
        &cert.public_key,
        cert.not_after,
    );
    AwsLcCryptoProvider
        .verify_ecdsa_p256_low_s(&pin_point, message.as_bytes(), &sig_bytes)
        .map_err(PeerEnvironmentError::Signature)?;
    Ok(channel_point)
}

fn commitment_for(x: &str, y: &str, nonce: &str) -> String {
    let message = format!("Sigo verification commitment v1\n{x}\n{y}\n{nonce}");
    URL_SAFE_NO_PAD.encode(Sha256::digest(message.as_bytes()))
}

fn verification_code(
    environment_key_b64u: &str,
    device_key: &DeviceKeyJwk,
    challenge: &str,
    nonce: &str,
) -> String {
    let message = format!(
        "Sigo verification code v1\n{environment_key_b64u}\n{}\n{}\n{challenge}\n{nonce}",
        device_key.x, device_key.y
    );
    let digest = Sha256::digest(message.as_bytes());
    format_verification_code(&digest)
}

fn format_verification_code(digest: &[u8]) -> String {
    let mut bits: u64 = 0;
    for &byte in &digest[..5] {
        bits = (bits << 8) | u64::from(byte);
    }
    let mut code = String::with_capacity(9);
    for idx in 0..8 {
        if idx == 4 {
            code.push('-');
        }
        let shift = 35 - (idx * 5);
        code.push(char::from(CODE_ALPHABET[((bits >> shift) & 0x1f) as usize]));
    }
    code
}

pub(crate) fn sanitize_computer_label(name: &str) -> String {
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
    clock: &dyn Clock,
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

        let carrier =
            crate::carrier::relay_data_channel_to_carrier(data_ch).map_err(|_| "failed")?;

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
                static_key =
                    verify_channel_certificate(&refreshed, target_id, target_pin, clock.now())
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
pub(crate) async fn connect_new_peer(
    client: &ServiceClient,
    bearer: &str,
    relay_origin: &ServiceOrigin,
    target_env: &AccountEnvironment,
    account_jwt: &str,
    identity: Arc<EnvironmentSigner>,
    source_name: &str,
    timeout: Duration,
    clock: &dyn Clock,
) -> Result<Arc<CachedRemotePeer>, &'static str> {
    let Some(ref cert) = target_env.channel_key_certificate else {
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
        verify_channel_certificate(cert, &target_env.id, &target_env.public_key, clock.now())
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
        clock,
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
                clock,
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
    clock: &dyn Clock,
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
            operation: crate::peer::CHANNEL_ENROLLMENT_INTENT.to_owned(),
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
        .unary(device_access_service::methods::REDEEM_GRANT, &req, opts)
        .await
        .map_err(|err| {
            session.close("redeem failed");
            match err {
                RpcError::Status { domain_code, .. } if domain_code == codes::DEVICE_REVOKED => {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verification_code_maps_five_bit_groups_in_order() {
        assert_eq!(
            format_verification_code(&[0x00, 0x44, 0x32, 0x14, 0xc7]),
            "2345-6789"
        );
    }
}
