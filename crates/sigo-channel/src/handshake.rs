use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use sigo_types::id::EnvironmentId;
use sigo_types::secret::SecretKey32;

use crate::carrier::{CarrierCloser, CarrierParts, CarrierReceiver, CarrierSender};
use crate::crypto::{CryptoProvider, DeviceSigner, split_p256_point, validate_p256_point};
use crate::device_signature::normalize_device_signature;
use crate::error::{HandshakeError, MuxError};
use crate::limits::{
    AUTHENTICATION_TIMEOUT, CERTIFIED_KEY_PREFACE, DEVICE_SIGNATURE_SIZE, MAX_CERTIFICATE_BYTES,
    MAX_EARLY_OPERATION_LEN, MAX_EARLY_PAYLOAD, MAX_HANDSHAKE_PAYLOAD, POINT_SIZE, TAG_SIZE,
};
use crate::noise::{HandshakeState, encode_ascii8, read_ascii};
use crate::transport::{NoiseReceiver, NoiseSender, RekeyConfig};

const INTENT_OFFSET: usize = POINT_SIZE + DEVICE_SIGNATURE_SIZE;

/// Certified Environment static public key known to the initiator.
#[derive(Debug, Clone)]
pub struct EnvironmentKey {
    pub environment_id: EnvironmentId,
    pub public_key: [u8; POINT_SIZE],
}

/// Environment static ECDH key pair held by the responder (Host daemon).
#[derive(Debug, Clone)]
pub struct StaticEnvironmentKey {
    pub environment_id: EnvironmentId,
    pub public_key: [u8; POINT_SIZE],
    pub private_scalar: SecretKey32,
}

/// Optional early-data intent sent inside Flight 1.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EarlyIntent {
    pub operation: String,
    pub payload: Vec<u8>,
}

/// Verified early-data request delivered to a responder handler.
/// Always marked `replayable: true` because Flight 1 is replayable before `AUTH_ACK`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EarlyRequest {
    pub operation: String,
    pub payload: Vec<u8>,
    pub device_public_key: [u8; POINT_SIZE],
    pub replayable: bool,
}

/// Device admission verdict returned by responder trust verification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceAdmission {
    Trusted,
    Untrusted,
    Reject,
}

/// Accepted peer device identity on a responder session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerDevice {
    pub public_key: [u8; POINT_SIZE],
    pub admission: PeerAdmission,
}

/// Non-rejected admission level stored on an established session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PeerAdmission {
    Trusted,
    Untrusted,
}

/// Key selection outcome for a Host daemon responder using the `0x02` certified key preface.
#[derive(Debug, Clone)]
pub enum KeySelection {
    EnvironmentKey(StaticEnvironmentKey),
    RefreshCertificate(Vec<u8>),
}

pub type SelectEnvironmentKeyFn = Box<dyn Fn(&[u8; POINT_SIZE]) -> KeySelection + Send + Sync>;

/// Responder key configuration: either a fixed static key or a certified key preface selector.
pub enum ResponderKeySelector {
    Static(StaticEnvironmentKey),
    Select(SelectEnvironmentKeyFn),
}

/// Configuration for `negotiate_initiator`.
pub struct InitiatorConfig<D: DeviceSigner> {
    pub environment_key: EnvironmentKey,
    pub device: D,
    pub early_data: Option<EarlyIntent>,
    pub request_certificate_refresh: bool,
    pub rekey: RekeyConfig,
    pub handshake_timeout: Duration,
}

impl<D: DeviceSigner> InitiatorConfig<D> {
    pub fn new(environment_key: EnvironmentKey, device: D) -> Self {
        Self {
            environment_key,
            device,
            early_data: None,
            request_certificate_refresh: false,
            rekey: RekeyConfig::default(),
            handshake_timeout: AUTHENTICATION_TIMEOUT,
        }
    }
}

pub type VerifyDeviceFn = Box<dyn Fn(&[u8; POINT_SIZE]) -> DeviceAdmission + Send + Sync>;
pub type EarlyOperationHandler = Box<dyn Fn(EarlyRequest) -> Option<Vec<u8>> + Send + Sync>;
pub type ReplyToDeviceFn = Box<
    dyn Fn(&[u8; POINT_SIZE], PeerAdmission, Option<&EarlyIntent>) -> Option<Vec<u8>> + Send + Sync,
>;

/// Configuration for `negotiate_responder`.
pub struct ResponderConfig {
    pub key_selector: ResponderKeySelector,
    pub verify_device: VerifyDeviceFn,
    pub early_operations: HashMap<String, EarlyOperationHandler>,
    pub reply_to_device: Option<ReplyToDeviceFn>,
    pub rekey: RekeyConfig,
    pub handshake_timeout: Duration,
}

impl ResponderConfig {
    pub fn new(key_selector: ResponderKeySelector, verify_device: VerifyDeviceFn) -> Self {
        Self {
            key_selector,
            verify_device,
            early_operations: HashMap::new(),
            reply_to_device: None,
            rekey: RekeyConfig::default(),
            handshake_timeout: AUTHENTICATION_TIMEOUT,
        }
    }
}

/// Output of a completed Noise NK handshake, ready to hand off to `MuxSession` or direct transport tests.
pub struct NegotiatedChannel<P: CryptoProvider> {
    pub max_frame_size: usize,
    pub carrier_tx: Box<dyn CarrierSender>,
    pub carrier_rx: Box<dyn CarrierReceiver>,
    pub closer: CarrierCloser,
    pub sender: NoiseSender<P>,
    pub receiver: NoiseReceiver<P>,
    pub reply: Vec<u8>,
    pub peer_device: Option<PeerDevice>,
}

fn encode_early(intent: Option<&EarlyIntent>) -> Result<Vec<u8>, HandshakeError> {
    let Some(intent) = intent else {
        return Ok(vec![0x00]);
    };
    if intent.payload.len() > MAX_EARLY_PAYLOAD {
        return Err(HandshakeError::EarlyIntentTooLarge);
    }
    let op = encode_ascii8(&intent.operation, MAX_EARLY_OPERATION_LEN)?;
    let mut out = Vec::with_capacity(crate::numeric::capacity(&[op.len(), intent.payload.len()]));
    out.extend_from_slice(&op);
    out.extend_from_slice(&intent.payload);
    Ok(out)
}

fn decode_early(encoded: &[u8]) -> Result<Option<EarlyIntent>, HandshakeError> {
    let Some((&len, rest)) = encoded.split_first() else {
        return Err(HandshakeError::InvalidEarlyIntent);
    };
    let len = usize::from(len);
    if len == 0 && rest.is_empty() {
        return Ok(None);
    }
    if len == 0 || len > MAX_EARLY_OPERATION_LEN {
        return Err(HandshakeError::InvalidEarlyIntent);
    }
    let (operation, payload) = rest
        .split_at_checked(len)
        .ok_or(HandshakeError::InvalidEarlyIntent)?;
    if payload.len() > MAX_EARLY_PAYLOAD {
        return Err(HandshakeError::InvalidEarlyIntent);
    }
    let operation = read_ascii(operation)?;
    Ok(Some(EarlyIntent {
        operation,
        payload: payload.to_vec(),
    }))
}

fn validate_flight(frame: &[u8], min_payload: usize) -> Result<(), HandshakeError> {
    const MAX_LEN: usize = POINT_SIZE + TAG_SIZE + MAX_HANDSHAKE_PAYLOAD;
    let min_len = crate::numeric::capacity(&[POINT_SIZE, TAG_SIZE, min_payload]);
    if frame.len() < min_len || frame.len() > MAX_LEN {
        return Err(HandshakeError::InvalidFlightLength);
    }
    Ok(())
}

fn map_carrier_err(err: MuxError) -> HandshakeError {
    match err {
        MuxError::Transport(he) => he,
        other => HandshakeError::CarrierClosed(other.to_string()),
    }
}

/// Runs the Noise NK initiator handshake over `carrier`.
pub async fn negotiate_initiator<P, D>(
    provider: Arc<P>,
    carrier: CarrierParts,
    config: InitiatorConfig<D>,
) -> Result<NegotiatedChannel<P>, HandshakeError>
where
    P: CryptoProvider,
    D: DeviceSigner,
{
    let closer = carrier.closer.clone();
    let timeout = config.handshake_timeout;
    let result = tokio::time::timeout(
        timeout,
        negotiate_initiator_inner(provider, carrier, config),
    )
    .await;

    match result {
        Ok(Ok(channel)) => Ok(channel),
        Ok(Err(err)) => {
            closer.close(err.to_string());
            Err(err)
        }
        Err(_) => {
            closer.close("Secure channel handshake timed out.");
            Err(HandshakeError::Timeout)
        }
    }
}

async fn negotiate_initiator_inner<P, D>(
    provider: Arc<P>,
    carrier: CarrierParts,
    config: InitiatorConfig<D>,
) -> Result<NegotiatedChannel<P>, HandshakeError>
where
    P: CryptoProvider,
    D: DeviceSigner,
{
    config.rekey.validate()?;
    let intent = encode_early(config.early_data.as_ref())?;
    let env_pub = validate_p256_point(&config.environment_key.public_key)?;
    let device_pub = validate_p256_point(&config.device.public_key())?;

    let mut state = HandshakeState::create(
        Arc::clone(&provider),
        &config.environment_key.environment_id,
        &env_pub,
    )?;
    let (ephemeral_secret, ephemeral_point) = provider.generate_ephemeral_p256()?;

    state.mix_hash(&ephemeral_point);
    let es = provider.ecdh_p256_ephemeral(&ephemeral_secret, &env_pub)?;
    state.mix_key(es.expose_secret())?;

    let sig_input = state.signature_input(&device_pub, &intent);
    let raw_sig = config.device.sign(&sig_input)?;
    if raw_sig.len() != DEVICE_SIGNATURE_SIZE {
        return Err(HandshakeError::InvalidDeviceSignatureLength);
    }
    // Always normalize to low-S before transmission (ADR-0072).
    let low_s_sig =
        normalize_device_signature(&raw_sig).map_err(|_| HandshakeError::InvalidDeviceProof)?;

    let mut plaintext =
        Vec::with_capacity(crate::numeric::capacity(&[INTENT_OFFSET, intent.len()]));
    plaintext.extend_from_slice(&device_pub);
    plaintext.extend_from_slice(&low_s_sig);
    plaintext.extend_from_slice(&intent);
    let encrypted = state.encrypt_and_hash(&plaintext)?;

    let preface = if config.request_certificate_refresh {
        1 + POINT_SIZE
    } else {
        0
    };
    let mut flight1 = Vec::with_capacity(crate::numeric::capacity(&[
        preface,
        POINT_SIZE,
        encrypted.len(),
    ]));
    if config.request_certificate_refresh {
        flight1.push(CERTIFIED_KEY_PREFACE);
        flight1.extend_from_slice(&env_pub);
    }
    flight1.extend_from_slice(&ephemeral_point);
    flight1.extend_from_slice(&encrypted);

    let CarrierParts {
        max_frame_size,
        mut sender,
        mut receiver,
        closer,
    } = carrier;

    sender.send(flight1).await.map_err(map_carrier_err)?;

    let frame = receiver.recv().await.map_err(map_carrier_err)?;
    if config.request_certificate_refresh
        && let Some((&CERTIFIED_KEY_PREFACE, certificate)) = frame.split_first()
    {
        if certificate.is_empty() || certificate.len() > MAX_CERTIFICATE_BYTES {
            return Err(HandshakeError::InvalidCertificateLength);
        }
        return Err(HandshakeError::ChannelKeyRefresh(certificate.to_vec()));
    }

    validate_flight(&frame, 0)?;
    let (remote_point, ciphertext) = split_p256_point(&frame)?;
    state.mix_hash(&remote_point);
    let ee = provider.ecdh_p256_ephemeral(&ephemeral_secret, &remote_point)?;
    state.mix_key(ee.expose_secret())?;
    let reply = state.decrypt_and_hash(ciphertext)?;
    let (outbound, inbound) = state.split()?;

    Ok(NegotiatedChannel {
        max_frame_size,
        carrier_tx: sender,
        carrier_rx: receiver,
        closer,
        sender: NoiseSender::new(outbound, max_frame_size, config.rekey),
        receiver: NoiseReceiver::new(inbound),
        reply,
        peer_device: None,
    })
}

/// Runs the Noise NK responder handshake over `carrier`.
pub async fn negotiate_responder<P>(
    provider: Arc<P>,
    carrier: CarrierParts,
    config: ResponderConfig,
) -> Result<NegotiatedChannel<P>, HandshakeError>
where
    P: CryptoProvider,
{
    let closer = carrier.closer.clone();
    let timeout = config.handshake_timeout;
    let result = tokio::time::timeout(
        timeout,
        negotiate_responder_inner(provider, carrier, config),
    )
    .await;

    match result {
        Ok(Ok(channel)) => Ok(channel),
        Ok(Err(err)) => {
            closer.close(err.to_string());
            Err(err)
        }
        Err(_) => {
            closer.close("Secure channel handshake timed out.");
            Err(HandshakeError::Timeout)
        }
    }
}

async fn negotiate_responder_inner<P>(
    provider: Arc<P>,
    carrier: CarrierParts,
    config: ResponderConfig,
) -> Result<NegotiatedChannel<P>, HandshakeError>
where
    P: CryptoProvider,
{
    config.rekey.validate()?;

    let CarrierParts {
        max_frame_size,
        mut sender,
        mut receiver,
        closer,
    } = carrier;

    let (environment_key, frame) = match &config.key_selector {
        ResponderKeySelector::Select(select_fn) => {
            let first = receiver.recv().await.map_err(map_carrier_err)?;
            let (selector, flight1) = match first.split_first() {
                Some((&CERTIFIED_KEY_PREFACE, rest))
                    if rest.first() == Some(&0x04) && rest.len() > POINT_SIZE =>
                {
                    split_p256_point(rest)?
                }
                _ => return Err(HandshakeError::InvalidCertifiedKeyPreface),
            };
            let flight1 = flight1.to_vec();
            validate_flight(&flight1, INTENT_OFFSET + 1)?;
            match select_fn(&selector) {
                KeySelection::EnvironmentKey(key) => (key, flight1),
                KeySelection::RefreshCertificate(cert) => {
                    if cert.is_empty() || cert.len() > MAX_CERTIFICATE_BYTES {
                        return Err(HandshakeError::InvalidCertificateLength);
                    }
                    let mut response =
                        Vec::with_capacity(crate::numeric::capacity(&[1, cert.len()]));
                    response.push(CERTIFIED_KEY_PREFACE);
                    response.extend_from_slice(&cert);
                    sender.send(response).await.map_err(map_carrier_err)?;
                    return Err(HandshakeError::ChannelKeyRefresh(cert));
                }
            }
        }
        ResponderKeySelector::Static(key) => {
            let flight1 = receiver.recv().await.map_err(map_carrier_err)?;
            validate_flight(&flight1, INTENT_OFFSET + 1)?;
            (key.clone(), flight1)
        }
    };

    let env_pub = validate_p256_point(&environment_key.public_key)?;
    let mut state = HandshakeState::create(
        Arc::clone(&provider),
        &environment_key.environment_id,
        &env_pub,
    )?;
    let (ephemeral_secret, ephemeral_point) = provider.generate_ephemeral_p256()?;

    let (remote_point, ciphertext) = split_p256_point(&frame)?;
    state.mix_hash(&remote_point);
    let es = provider.ecdh_p256_static(
        environment_key.private_scalar.expose_secret(),
        &remote_point,
    )?;
    state.mix_key(es.expose_secret())?;

    // Capture `h` before DecryptAndHash mutates it.
    let sig_prefix = state.signature_input(&[], &[]);
    let payload = state.decrypt_and_hash(ciphertext)?;
    if payload.len() < INTENT_OFFSET + 1 {
        return Err(HandshakeError::InvalidFlightLength);
    }

    let (device_pub, rest) = split_p256_point(&payload)?;
    let (signature, intent_bytes) = rest
        .split_at_checked(DEVICE_SIGNATURE_SIZE)
        .ok_or(HandshakeError::InvalidFlightLength)?;

    let mut signed_bytes = Vec::with_capacity(crate::numeric::capacity(&[
        sig_prefix.len(),
        POINT_SIZE,
        intent_bytes.len(),
    ]));
    signed_bytes.extend_from_slice(&sig_prefix);
    signed_bytes.extend_from_slice(&device_pub);
    signed_bytes.extend_from_slice(intent_bytes);
    provider.verify_ecdsa_p256_low_s(&device_pub, &signed_bytes, signature)?;

    let parsed_intent = decode_early(intent_bytes)?;
    let admission = match (config.verify_device)(&device_pub) {
        DeviceAdmission::Trusted => PeerAdmission::Trusted,
        DeviceAdmission::Untrusted => PeerAdmission::Untrusted,
        DeviceAdmission::Reject => return Err(HandshakeError::DeviceRejected),
    };

    let mut early_reply = None;
    if let Some(intent) = &parsed_intent
        && admission == PeerAdmission::Trusted
        && let Some(handler) = config.early_operations.get(&intent.operation)
    {
        early_reply = handler(EarlyRequest {
            operation: intent.operation.clone(),
            payload: intent.payload.clone(),
            device_public_key: device_pub,
            replayable: true,
        });
    }

    let reply = config
        .reply_to_device
        .as_ref()
        .and_then(|cb| cb(&device_pub, admission, parsed_intent.as_ref()))
        .or(early_reply)
        .unwrap_or_default();

    if reply.len() > MAX_HANDSHAKE_PAYLOAD {
        return Err(HandshakeError::ReplyTooLarge);
    }

    state.mix_hash(&ephemeral_point);
    let ee = provider.ecdh_p256_ephemeral(&ephemeral_secret, &remote_point)?;
    state.mix_key(ee.expose_secret())?;
    let encrypted = state.encrypt_and_hash(&reply)?;
    let (inbound, outbound) = state.split()?;

    let mut flight2 = Vec::with_capacity(crate::numeric::capacity(&[POINT_SIZE, encrypted.len()]));
    flight2.extend_from_slice(&ephemeral_point);
    flight2.extend_from_slice(&encrypted);
    sender.send(flight2).await.map_err(map_carrier_err)?;

    Ok(NegotiatedChannel {
        max_frame_size,
        carrier_tx: sender,
        carrier_rx: receiver,
        closer,
        sender: NoiseSender::new(outbound, max_frame_size, config.rekey),
        receiver: NoiseReceiver::new(inbound),
        reply: Vec::new(),
        peer_device: Some(PeerDevice {
            public_key: device_pub,
            admission,
        }),
    })
}

#[cfg(test)]
mod prop_tests;
