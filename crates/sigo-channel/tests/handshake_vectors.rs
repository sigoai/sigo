use sigo_types::BoxFuture;
use sigo_types::secret::SecretKey32;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use sigo_channel::carrier::{
    CarrierCloser, CarrierParts, CarrierReceiver, CarrierSender, memory_carrier_pair,
};
use sigo_channel::crypto::{AwsLcCryptoProvider, AwsLcDeviceSigner, CryptoProvider, DeviceSigner};
use sigo_channel::error::{HandshakeError, MuxError};
use sigo_channel::handshake::{
    DeviceAdmission, EarlyIntent, EnvironmentKey, InitiatorConfig, KeySelection, ResponderConfig,
    ResponderKeySelector, StaticEnvironmentKey, negotiate_initiator, negotiate_responder,
};
use sigo_channel::limits::{MAX_SECURE_CHANNEL_FRAME, POINT_SIZE};
use sigo_channel::noise::HandshakeState;
use sigo_channel::transport::RekeyConfig;
use tokio::sync::mpsc;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HandshakeVectors {
    keys: VectorKeys,
    cases: Vec<HandshakeCase>,
    errors: Vec<HandshakeErrorVector>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VectorKeys {
    responder_static: KeyFixture,
    initiator_ephemeral: KeyFixture,
    responder_ephemeral: KeyFixture,
    device: KeyFixture,
}

#[derive(Deserialize)]
struct KeyFixture {
    scalar: String,
    point: String,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct HandshakeCase {
    name: String,
    environment_id: String,
    certified_key_preface: bool,
    early_data: Option<EarlyDataFixture>,
    reply: String,
    rekey_after_frames: usize,
    signature_input: String,
    flight1: String,
    flight2: String,
    records: Vec<RecordFixture>,
}

#[derive(Deserialize, Clone)]
struct EarlyDataFixture {
    operation: String,
    payload: String,
}

#[derive(Deserialize, Clone)]
struct RecordFixture {
    direction: String,
    kind: String,
    plaintext: String,
    ciphertext: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HandshakeErrorVector {
    name: String,
    stage: String,
    base: String,
    flight1: Option<String>,
    flight2: Option<String>,
    responder_environment_id: Option<String>,
    admission: Option<String>,
    response: Option<String>,
    certificate: Option<String>,
    early_data: Option<EarlyDataFixture>,
    i2r: Option<Vec<String>>,
    delivered: Option<Vec<String>>,
    error: String,
}

fn decode_32(hex_str: &str) -> [u8; 32] {
    hex::decode(hex_str)
        .expect("decode 32-byte hex")
        .try_into()
        .expect("32 bytes")
}

fn decode_65(hex_str: &str) -> [u8; 65] {
    hex::decode(hex_str)
        .expect("decode 65-byte hex")
        .try_into()
        .expect("65 bytes")
}

fn load_vectors() -> HandshakeVectors {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../packages/golden-vectors/vectors/secure-channel/handshake.json"
    );
    let raw = std::fs::read_to_string(path).expect("read handshake.json");
    serde_json::from_str(&raw).expect("parse handshake.json")
}

/// CryptoProvider delegating all crypto to `AwsLcCryptoProvider` while serving deterministic
/// ephemeral scalars for golden vector replay.
struct DeterministicCryptoProvider {
    inner: AwsLcCryptoProvider,
    ephemerals: Mutex<VecDeque<[u8; 32]>>,
}

impl DeterministicCryptoProvider {
    fn new(ephemerals: Vec<[u8; 32]>) -> Self {
        Self {
            inner: AwsLcCryptoProvider,
            ephemerals: Mutex::new(ephemerals.into()),
        }
    }
}

impl CryptoProvider for DeterministicCryptoProvider {
    type EphemeralKey = [u8; 32];

    fn generate_ephemeral_p256(
        &self,
    ) -> Result<(Self::EphemeralKey, [u8; POINT_SIZE]), HandshakeError> {
        let scalar = self
            .ephemerals
            .lock()
            .unwrap()
            .pop_front()
            .expect("missing deterministic ephemeral scalar");
        let point = self.inner.public_point_from_scalar(&scalar)?;
        Ok((scalar, point))
    }

    fn ecdh_p256_ephemeral(
        &self,
        secret: &Self::EphemeralKey,
        peer_public: &[u8; POINT_SIZE],
    ) -> Result<SecretKey32, HandshakeError> {
        self.inner.ecdh_p256_static(secret, peer_public)
    }

    fn ecdh_p256_static(
        &self,
        static_scalar: &[u8; 32],
        peer_public: &[u8; POINT_SIZE],
    ) -> Result<SecretKey32, HandshakeError> {
        self.inner.ecdh_p256_static(static_scalar, peer_public)
    }

    fn public_point_from_scalar(
        &self,
        scalar: &[u8; 32],
    ) -> Result<[u8; POINT_SIZE], HandshakeError> {
        self.inner.public_point_from_scalar(scalar)
    }

    fn sha256(&self, parts: &[&[u8]]) -> [u8; 32] {
        self.inner.sha256(parts)
    }

    fn hkdf_sha256_64(
        &self,
        salt: &[u8; 32],
        ikm: &[u8],
    ) -> Result<(SecretKey32, SecretKey32), HandshakeError> {
        self.inner.hkdf_sha256_64(salt, ikm)
    }

    fn aes_256_gcm_seal(
        &self,
        key: &[u8; 32],
        nonce: &[u8; 12],
        aad: &[u8],
        plaintext: &[u8],
    ) -> Result<Vec<u8>, HandshakeError> {
        self.inner.aes_256_gcm_seal(key, nonce, aad, plaintext)
    }

    fn aes_256_gcm_open(
        &self,
        key: &[u8; 32],
        nonce: &[u8; 12],
        aad: &[u8],
        ciphertext: &[u8],
    ) -> Result<Vec<u8>, HandshakeError> {
        self.inner.aes_256_gcm_open(key, nonce, aad, ciphertext)
    }

    fn verify_ecdsa_p256_low_s(
        &self,
        public_point: &[u8; POINT_SIZE],
        message: &[u8],
        signature: &[u8],
    ) -> Result<(), HandshakeError> {
        self.inner
            .verify_ecdsa_p256_low_s(public_point, message, signature)
    }

    fn sign_ecdsa_p256_low_s(
        &self,
        private_scalar: &[u8; 32],
        message: &[u8],
    ) -> Result<[u8; 64], HandshakeError> {
        self.inner.sign_ecdsa_p256_low_s(private_scalar, message)
    }
}

/// Scripted carrier allowing tests to inspect sent frames and inject incoming frames on demand.
struct ScriptedTx {
    sent_tx: mpsc::UnboundedSender<Vec<u8>>,
    closer: CarrierCloser,
}

impl CarrierSender for ScriptedTx {
    fn max_frame_size(&self) -> usize {
        MAX_SECURE_CHANNEL_FRAME
    }

    fn send(&mut self, frame: Vec<u8>) -> BoxFuture<'_, Result<(), MuxError>> {
        Box::pin(async move {
            if let Some(reason) = self.closer.closed_reason() {
                return Err(MuxError::SessionClosed(reason));
            }
            self.sent_tx
                .send(frame)
                .map_err(|_| MuxError::SessionClosed("scripted carrier dropped".into()))
        })
    }
}

struct ScriptedRx {
    deliver_rx: mpsc::UnboundedReceiver<Vec<u8>>,
    closer: CarrierCloser,
}

impl CarrierReceiver for ScriptedRx {
    fn recv(&mut self) -> BoxFuture<'_, Result<Vec<u8>, MuxError>> {
        Box::pin(async move {
            if let Some(reason) = self.closer.closed_reason() {
                return Err(MuxError::SessionClosed(reason));
            }
            tokio::select! {
                maybe = self.deliver_rx.recv() => maybe.ok_or_else(|| {
                    MuxError::SessionClosed(
                        self.closer.closed_reason().unwrap_or_else(|| "Carrier closed.".into())
                    )
                }),
                reason = self.closer.closed() => Err(MuxError::SessionClosed(reason)),
            }
        })
    }
}

struct ScriptedHandle {
    sent_rx: mpsc::UnboundedReceiver<Vec<u8>>,
    deliver_tx: mpsc::UnboundedSender<Vec<u8>>,
    _closer: CarrierCloser,
}

impl ScriptedHandle {
    fn new() -> (CarrierParts, Self) {
        let (sent_tx, sent_rx) = mpsc::unbounded_channel();
        let (deliver_tx, deliver_rx) = mpsc::unbounded_channel();
        let closer = CarrierCloser::new();
        let parts = CarrierParts::new(
            MAX_SECURE_CHANNEL_FRAME,
            Box::new(ScriptedTx {
                sent_tx,
                closer: closer.clone(),
            }),
            Box::new(ScriptedRx {
                deliver_rx,
                closer: closer.clone(),
            }),
            closer.clone(),
        )
        .unwrap();
        (
            parts,
            Self {
                sent_rx,
                deliver_tx,
                _closer: closer,
            },
        )
    }

    async fn next_sent(&mut self) -> Vec<u8> {
        self.sent_rx.recv().await.expect("expected sent frame")
    }

    fn deliver(&self, frame: Vec<u8>) {
        self.deliver_tx.send(frame).expect("deliver frame");
    }
}

/// Fixed device signer that asserts the exact signatureInput and returns the captured RFC 6979 low-S signature.
struct FixedSignatureDeviceSigner {
    public_key: [u8; POINT_SIZE],
    expected_input: Vec<u8>,
    signature: [u8; 64],
}

impl DeviceSigner for FixedSignatureDeviceSigner {
    fn public_key(&self) -> [u8; POINT_SIZE] {
        self.public_key
    }

    fn sign(&self, message: &[u8]) -> Result<Vec<u8>, HandshakeError> {
        assert_eq!(
            message,
            self.expected_input.as_slice(),
            "signatureInput mismatch"
        );
        Ok(self.signature.to_vec())
    }
}

fn extract_flight1_signature(keys: &VectorKeys, case: &HandshakeCase) -> [u8; 64] {
    let provider = Arc::new(AwsLcCryptoProvider);
    let rs_scalar = decode_32(&keys.responder_static.scalar);
    let rs_pub = decode_65(&keys.responder_static.point);
    let flight1 = hex::decode(&case.flight1).unwrap();
    let frame = if case.certified_key_preface {
        &flight1[1 + POINT_SIZE..]
    } else {
        &flight1[..]
    };
    let mut state = HandshakeState::create(
        Arc::clone(&provider),
        &case
            .environment_id
            .parse::<sigo_types::id::EnvironmentId>()
            .unwrap(),
        &rs_pub,
    )
    .unwrap();
    let ie_pub: [u8; POINT_SIZE] = frame[..POINT_SIZE].try_into().unwrap();
    state.mix_hash(&ie_pub);
    let es = provider.ecdh_p256_static(&rs_scalar, &ie_pub).unwrap();
    state.mix_key(es.expose_secret()).unwrap();
    let plaintext = state.decrypt_and_hash(&frame[POINT_SIZE..]).unwrap();
    plaintext[POINT_SIZE..POINT_SIZE + 64].try_into().unwrap()
}

fn build_responder_config(
    keys: &VectorKeys,
    case: &HandshakeCase,
    env_id_override: Option<&str>,
    admission: DeviceAdmission,
) -> ResponderConfig {
    let rs_scalar = decode_32(&keys.responder_static.scalar);
    let rs_pub = decode_65(&keys.responder_static.point);
    let env_key = StaticEnvironmentKey {
        environment_id: env_id_override
            .unwrap_or(&case.environment_id)
            .parse()
            .unwrap(),
        public_key: rs_pub,
        private_scalar: rs_scalar.into(),
    };
    let selector = if case.certified_key_preface {
        let expected_point = rs_pub;
        ResponderKeySelector::Select(Box::new(move |point| {
            if *point == expected_point {
                KeySelection::EnvironmentKey(env_key.clone())
            } else {
                KeySelection::RefreshCertificate(br#"{"replacement":true}"#.to_vec())
            }
        }))
    } else {
        ResponderKeySelector::Static(env_key)
    };
    let mut cfg = ResponderConfig::new(selector, Box::new(move |_| admission));
    cfg.rekey = RekeyConfig::with_frames(case.rekey_after_frames).unwrap();
    if let Some(early) = &case.early_data {
        let reply = hex::decode(&case.reply).unwrap();
        cfg.early_operations.insert(
            early.operation.clone(),
            Box::new(move |req| {
                assert!(req.replayable);
                if reply.is_empty() {
                    None
                } else {
                    Some(reply.clone())
                }
            }),
        );
    }
    cfg
}

#[tokio::test]
async fn replays_all_handshake_golden_cases_byte_for_byte() {
    let vectors = load_vectors();
    let provider_ref = AwsLcCryptoProvider;

    // Verify all 4 key fixtures match aws-lc-rs scalar->point derivation.
    for fixture in [
        &vectors.keys.responder_static,
        &vectors.keys.initiator_ephemeral,
        &vectors.keys.responder_ephemeral,
        &vectors.keys.device,
    ] {
        let scalar = decode_32(&fixture.scalar);
        let expected_point = decode_65(&fixture.point);
        assert_eq!(
            provider_ref.public_point_from_scalar(&scalar).unwrap(),
            expected_point
        );
    }

    assert_eq!(vectors.cases.len(), 4);
    for case in &vectors.cases {
        let rs_pub = decode_65(&vectors.keys.responder_static.point);
        let ie_scalar = decode_32(&vectors.keys.initiator_ephemeral.scalar);
        let re_scalar = decode_32(&vectors.keys.responder_ephemeral.scalar);
        let dev_pub = decode_65(&vectors.keys.device.point);
        let expected_sig = extract_flight1_signature(&vectors.keys, case);

        let init_provider = Arc::new(DeterministicCryptoProvider::new(vec![ie_scalar]));
        let resp_provider = Arc::new(DeterministicCryptoProvider::new(vec![re_scalar]));

        let (init_carrier, mut init_io) = ScriptedHandle::new();
        let (resp_carrier, mut resp_io) = ScriptedHandle::new();

        let signer = FixedSignatureDeviceSigner {
            public_key: dev_pub,
            expected_input: hex::decode(&case.signature_input).unwrap(),
            signature: expected_sig,
        };
        let mut init_cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: case.environment_id.parse().unwrap(),
                public_key: rs_pub,
            },
            signer,
        );
        init_cfg.request_certificate_refresh = case.certified_key_preface;
        init_cfg.rekey = RekeyConfig::with_frames(case.rekey_after_frames).unwrap();
        init_cfg.early_data = case.early_data.as_ref().map(|e| EarlyIntent {
            operation: e.operation.clone(),
            payload: hex::decode(&e.payload).unwrap(),
        });

        let resp_cfg = build_responder_config(&vectors.keys, case, None, DeviceAdmission::Trusted);

        let init_task = tokio::spawn(negotiate_initiator(init_provider, init_carrier, init_cfg));
        let flight1 = init_io.next_sent().await;
        assert_eq!(
            hex::encode(&flight1),
            case.flight1,
            "flight1 mismatch in case {}",
            case.name
        );

        let resp_task = tokio::spawn(negotiate_responder(resp_provider, resp_carrier, resp_cfg));
        resp_io.deliver(flight1);
        let flight2 = resp_io.next_sent().await;
        assert_eq!(
            hex::encode(&flight2),
            case.flight2,
            "flight2 mismatch in case {}",
            case.name
        );

        init_io.deliver(flight2);

        let mut initiator = init_task.await.unwrap().expect("initiator handshake");
        let mut responder = resp_task.await.unwrap().expect("responder handshake");
        assert_eq!(
            hex::encode(&initiator.reply),
            case.reply,
            "reply mismatch in case {}",
            case.name
        );
        assert_eq!(responder.peer_device.as_ref().unwrap().public_key, dev_pub);

        for (idx, record) in case.records.iter().enumerate() {
            let expected_pt = hex::decode(&record.plaintext).unwrap();
            let expected_ct = hex::decode(&record.ciphertext).unwrap();
            let from_initiator = record.direction == "i2r";

            if record.kind == "rekey" {
                let rotated = if from_initiator {
                    initiator
                        .sender
                        .rotate_if_due(&mut *initiator.carrier_tx)
                        .await
                        .unwrap()
                } else {
                    responder
                        .sender
                        .rotate_if_due(&mut *responder.carrier_tx)
                        .await
                        .unwrap()
                };
                assert!(rotated, "expected rekey at step {idx} in {}", case.name);
            } else if from_initiator {
                initiator
                    .sender
                    .send(&mut *initiator.carrier_tx, &expected_pt)
                    .await
                    .unwrap();
            } else {
                responder
                    .sender
                    .send(&mut *responder.carrier_tx, &expected_pt)
                    .await
                    .unwrap();
            }

            let actual_ct = if from_initiator {
                init_io.next_sent().await
            } else {
                resp_io.next_sent().await
            };
            assert_eq!(
                actual_ct, expected_ct,
                "ciphertext mismatch at step {idx} in {}",
                case.name
            );

            if from_initiator {
                resp_io.deliver(actual_ct);
            } else {
                init_io.deliver(actual_ct);
            }

            if record.kind != "rekey" {
                let opened = if from_initiator {
                    responder
                        .receiver
                        .next(&mut *responder.carrier_rx)
                        .await
                        .unwrap()
                } else {
                    initiator
                        .receiver
                        .next(&mut *initiator.carrier_rx)
                        .await
                        .unwrap()
                };
                assert_eq!(
                    opened, expected_pt,
                    "decrypted plaintext mismatch at step {idx} in {}",
                    case.name
                );
            }
        }
    }
}

#[tokio::test]
async fn replays_all_handshake_error_golden_vectors() {
    let vectors = load_vectors();
    assert_eq!(vectors.errors.len(), 15);

    for err_vec in &vectors.errors {
        let base = vectors
            .cases
            .iter()
            .find(|c| c.name == err_vec.base)
            .unwrap_or_else(|| panic!("missing base case {}", err_vec.base));

        let rs_pub = decode_65(&vectors.keys.responder_static.point);
        let ie_scalar = decode_32(&vectors.keys.initiator_ephemeral.scalar);
        let re_scalar = decode_32(&vectors.keys.responder_ephemeral.scalar);
        let dev_pub = decode_65(&vectors.keys.device.point);

        match err_vec.stage.as_str() {
            "responder-flight1" => {
                let admission = match err_vec.admission.as_deref() {
                    Some("reject") => DeviceAdmission::Reject,
                    Some("untrusted") => DeviceAdmission::Untrusted,
                    _ => DeviceAdmission::Trusted,
                };
                let resp_cfg = build_responder_config(
                    &vectors.keys,
                    base,
                    err_vec.responder_environment_id.as_deref(),
                    admission,
                );
                let resp_provider = Arc::new(DeterministicCryptoProvider::new(vec![re_scalar]));
                let (resp_carrier, mut resp_io) = ScriptedHandle::new();
                let f1 = hex::decode(err_vec.flight1.as_ref().unwrap()).unwrap();
                resp_io.deliver(f1);
                let err = negotiate_responder(resp_provider, resp_carrier, resp_cfg)
                    .await
                    .err()
                    .unwrap_or_else(|| panic!("expected responder error for {}", err_vec.name));
                assert_eq!(
                    err.code(),
                    err_vec.error,
                    "error code mismatch for {}",
                    err_vec.name
                );

                // For certificate-refresh, also verify responder wire response AND initiator handling!
                if let Some(expected_resp_hex) = &err_vec.response {
                    let wire_resp = resp_io.next_sent().await;
                    assert_eq!(
                        hex::encode(&wire_resp),
                        *expected_resp_hex,
                        "refresh response mismatch for {}",
                        err_vec.name
                    );
                    let expected_cert = hex::decode(err_vec.certificate.as_ref().unwrap()).unwrap();
                    let init_provider = Arc::new(DeterministicCryptoProvider::new(vec![ie_scalar]));
                    let (init_carrier, mut init_io) = ScriptedHandle::new();
                    let signer =
                        AwsLcDeviceSigner::from_scalar(&decode_32(&vectors.keys.device.scalar))
                            .unwrap();
                    let mut init_cfg = InitiatorConfig::new(
                        EnvironmentKey {
                            environment_id: base.environment_id.parse().unwrap(),
                            public_key: rs_pub,
                        },
                        signer,
                    );
                    init_cfg.request_certificate_refresh = true;
                    let init_task =
                        tokio::spawn(negotiate_initiator(init_provider, init_carrier, init_cfg));
                    let _ = init_io.next_sent().await;
                    init_io.deliver(wire_resp);
                    let init_err = init_task.await.unwrap().err().unwrap();
                    assert_eq!(init_err, HandshakeError::ChannelKeyRefresh(expected_cert));
                }
            }
            "initiator-flight2" => {
                let expected_sig = extract_flight1_signature(&vectors.keys, base);
                let init_provider = Arc::new(DeterministicCryptoProvider::new(vec![ie_scalar]));
                let (init_carrier, mut init_io) = ScriptedHandle::new();
                let signer = FixedSignatureDeviceSigner {
                    public_key: dev_pub,
                    expected_input: hex::decode(&base.signature_input).unwrap(),
                    signature: expected_sig,
                };
                let mut init_cfg = InitiatorConfig::new(
                    EnvironmentKey {
                        environment_id: base.environment_id.parse().unwrap(),
                        public_key: rs_pub,
                    },
                    signer,
                );
                init_cfg.early_data = base.early_data.as_ref().map(|e| EarlyIntent {
                    operation: e.operation.clone(),
                    payload: hex::decode(&e.payload).unwrap(),
                });
                let init_task =
                    tokio::spawn(negotiate_initiator(init_provider, init_carrier, init_cfg));
                let _ = init_io.next_sent().await;
                init_io.deliver(hex::decode(err_vec.flight2.as_ref().unwrap()).unwrap());
                let err = init_task
                    .await
                    .unwrap()
                    .err()
                    .unwrap_or_else(|| panic!("expected initiator error for {}", err_vec.name));
                assert_eq!(
                    err.code(),
                    err_vec.error,
                    "error code mismatch for {}",
                    err_vec.name
                );
            }
            "initiator-input" => {
                let init_provider = Arc::new(DeterministicCryptoProvider::new(vec![ie_scalar]));
                let (init_carrier, _init_io) = ScriptedHandle::new();
                let signer =
                    AwsLcDeviceSigner::from_scalar(&decode_32(&vectors.keys.device.scalar))
                        .unwrap();
                let mut init_cfg = InitiatorConfig::new(
                    EnvironmentKey {
                        environment_id: base.environment_id.parse().unwrap(),
                        public_key: rs_pub,
                    },
                    signer,
                );
                init_cfg.early_data = err_vec.early_data.as_ref().map(|e| EarlyIntent {
                    operation: e.operation.clone(),
                    payload: hex::decode(&e.payload).unwrap(),
                });
                let err = negotiate_initiator(init_provider, init_carrier, init_cfg)
                    .await
                    .err()
                    .unwrap_or_else(|| panic!("expected input error for {}", err_vec.name));
                assert_eq!(
                    err.code(),
                    err_vec.error,
                    "error code mismatch for {}",
                    err_vec.name
                );
            }
            "responder-transport" => {
                let resp_cfg =
                    build_responder_config(&vectors.keys, base, None, DeviceAdmission::Trusted);
                let resp_provider = Arc::new(DeterministicCryptoProvider::new(vec![re_scalar]));
                let (resp_carrier, mut resp_io) = ScriptedHandle::new();
                resp_io.deliver(hex::decode(&base.flight1).unwrap());
                let mut responder = negotiate_responder(resp_provider, resp_carrier, resp_cfg)
                    .await
                    .expect("base responder handshake");
                let _ = resp_io.next_sent().await; // flight2

                for frame_hex in err_vec.i2r.as_ref().unwrap() {
                    resp_io.deliver(hex::decode(frame_hex).unwrap());
                }
                let expected_delivered = err_vec.delivered.as_ref().unwrap();
                for expected_hex in expected_delivered {
                    let pt = responder
                        .receiver
                        .next(&mut *responder.carrier_rx)
                        .await
                        .expect("expected valid record before error");
                    assert_eq!(hex::encode(&pt), *expected_hex);
                }
                let err = responder
                    .receiver
                    .next(&mut *responder.carrier_rx)
                    .await
                    .err()
                    .unwrap_or_else(|| panic!("expected transport error for {}", err_vec.name));
                assert_eq!(
                    err.code(),
                    err_vec.error,
                    "transport error code mismatch for {}",
                    err_vec.name
                );
            }
            other => panic!("unexpected error stage `{other}`"),
        }
    }
}

#[tokio::test]
async fn responder_rejects_high_s_device_proof_in_flight1() {
    const ORDER: [u8; 32] = [
        0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xff, 0xbc, 0xe6, 0xfa, 0xad, 0xa7, 0x17, 0x9e, 0x84, 0xf3, 0xb9, 0xca, 0xc2, 0xfc, 0x63,
        0x25, 0x51,
    ];

    let provider = Arc::new(AwsLcCryptoProvider);
    let mut rs_scalar = [0u8; 32];
    rs_scalar[31] = 1;
    let rs_pub = provider.public_point_from_scalar(&rs_scalar).unwrap();
    let mut dev_scalar = [0u8; 32];
    dev_scalar[31] = 4;
    let dev_pub = provider.public_point_from_scalar(&dev_scalar).unwrap();

    // Manually build a Flight 1 whose signature is cryptographically valid ECDSA P-256
    // EXCEPT its S scalar is flipped to high-S (`n - s`).
    let mut state = HandshakeState::create(
        Arc::clone(&provider),
        &"high-s-test".parse().unwrap(),
        &rs_pub,
    )
    .unwrap();
    let (e_priv, e_pub) = provider.generate_ephemeral_p256().unwrap();
    state.mix_hash(&e_pub);
    let es = provider.ecdh_p256_ephemeral(&e_priv, &rs_pub).unwrap();
    state.mix_key(es.expose_secret()).unwrap();
    let intent = vec![0x00];
    let sig_input = state.signature_input(&dev_pub, &intent);
    let low_s = provider
        .sign_ecdsa_p256_low_s(&dev_scalar, &sig_input)
        .unwrap();

    // Flip s -> n - s (strictly > n/2).
    let mut high_s = low_s;
    let mut borrow: u16 = 0;
    for i in (0..32).rev() {
        let lhs = u16::from(ORDER[i]);
        let rhs = u16::from(low_s[32 + i]) + borrow;
        if lhs >= rhs {
            high_s[32 + i] = u8::try_from(lhs - rhs).unwrap();
            borrow = 0;
        } else {
            high_s[32 + i] = u8::try_from(lhs + 256 - rhs).unwrap();
            borrow = 1;
        }
    }

    let mut pt = Vec::new();
    pt.extend_from_slice(&dev_pub);
    pt.extend_from_slice(&high_s);
    pt.extend_from_slice(&intent);
    let ct = state.encrypt_and_hash(&pt).unwrap();
    let mut flight1 = Vec::with_capacity(POINT_SIZE + ct.len());
    flight1.extend_from_slice(&e_pub);
    flight1.extend_from_slice(&ct);

    let (mut client_carrier, server_carrier) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    client_carrier.sender.send(flight1).await.unwrap();

    let resp_cfg = ResponderConfig::new(
        ResponderKeySelector::Static(StaticEnvironmentKey {
            environment_id: "high-s-test".parse().unwrap(),
            public_key: rs_pub,
            private_scalar: rs_scalar.into(),
        }),
        Box::new(|_| DeviceAdmission::Trusted),
    );
    let err = negotiate_responder(provider, server_carrier, resp_cfg)
        .await
        .err()
        .expect("high-S device proof MUST be rejected");
    assert_eq!(err, HandshakeError::InvalidDeviceProof);
}
