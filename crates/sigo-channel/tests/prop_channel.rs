//! Property tests for Secure channel codecs and the Noise transport (ADR-0085 section 2, P0 item 2).
//!
//! Properties of private items live in `src/handshake/prop_tests.rs` and `src/session/prop_tests.rs`.

use std::collections::{HashSet, VecDeque};
use std::io::Write;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use flate2::Compression;
use flate2::write::DeflateEncoder;
use proptest::collection::vec;
use proptest::prelude::*;
use proptest::sample::{Index, select};
use sigo_channel::carrier::{CarrierCloser, CarrierParts, CarrierReceiver, CarrierSender};
use sigo_channel::compression::{decompress_message, try_compress_message};
use sigo_channel::crypto::{AwsLcCryptoProvider, AwsLcDeviceSigner, CryptoProvider, DeviceSigner};
use sigo_channel::device_signature::{
    der_to_device_signature, device_signature_to_der, is_low_s_device_signature,
    normalize_device_signature,
};
use sigo_channel::error::{DeviceSignatureError, HandshakeError, MuxError};
use sigo_channel::handshake::{
    DeviceAdmission, EnvironmentKey, InitiatorConfig, KeySelection, ResponderConfig,
    ResponderKeySelector, StaticEnvironmentKey, negotiate_initiator, negotiate_responder,
};
use sigo_channel::mux_frames::{StreamOptions, StreamPriority, decode_open, encode_open};
use sigo_channel::noise::{CipherState, HandshakeState};
use sigo_channel::transport::{NoiseReceiver, NoiseSender, REKEY, RekeyConfig};
use sigo_types::BoxFuture;
use sigo_types::secret::SecretKey32;
use sigo_types::test_support::PropTier;

// --- Device signatures ---

const ORDER: &str = "ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551";
const HALF_ORDER: &str = "7fffffff800000007fffffffffffffffde737d56d38bcf4279dce5617e3192a8";

fn scalar_from_hex(text: &str) -> [u8; 32] {
    hex::decode(text).unwrap().try_into().unwrap()
}

/// `a + b` as a 33-byte big-endian number.
fn add(a: &[u8], b: &[u8]) -> Vec<u8> {
    let mut sum = vec![0; 33];
    let mut carry = 0;
    for index in (0..32).rev() {
        let digit = u16::from(a[index]) + u16::from(b[index]) + carry;
        sum[index + 1] = digit.to_be_bytes()[1];
        carry = digit >> 8;
    }
    sum[0] = carry.to_be_bytes()[1];
    sum
}

fn small_scalar(value: u8) -> [u8; 32] {
    let mut scalar = [0; 32];
    scalar[31] = value;
    scalar
}

/// `scalar + delta` for the values next to each range limit.
fn near(scalar: &str, delta: i8) -> [u8; 32] {
    let mut out = scalar_from_hex(scalar);
    out[31] = out[31].checked_add_signed(delta).unwrap();
    out
}

fn scalar() -> impl Strategy<Value = [u8; 32]> {
    let limit = select(vec![
        small_scalar(0),
        small_scalar(1),
        near(HALF_ORDER, -1),
        near(HALF_ORDER, 0),
        near(HALF_ORDER, 1),
        near(ORDER, -1),
        near(ORDER, 0),
        near(ORDER, 1),
        [0xff; 32],
    ]);
    // Leading zero bytes change the DER length.
    let short = (any::<[u8; 32]>(), 0_usize..32).prop_map(|(mut bytes, zeros)| {
        bytes[..zeros].fill(0);
        bytes
    });
    prop_oneof![2 => limit, 3 => short, 3 => any::<[u8; 32]>()]
}

fn signature() -> impl Strategy<Value = Vec<u8>> {
    (scalar(), scalar()).prop_map(|(r, s)| [r, s].concat())
}

fn valid_signature() -> impl Strategy<Value = Vec<u8>> {
    signature().prop_filter("scalars in range", |signature| {
        let order = scalar_from_hex(ORDER);
        let in_range = |scalar: &[u8]| scalar > &[0; 32][..] && scalar < &order[..];
        in_range(&signature[..32]) && in_range(&signature[32..])
    })
}

#[derive(Debug, Clone)]
enum Damage {
    Set(Index, u8),
    Insert(Index, u8),
    Remove(Index),
    Truncate(Index),
}

fn damage() -> impl Strategy<Value = Damage> {
    prop_oneof![
        3 => (any::<Index>(), any::<u8>()).prop_map(|(at, byte)| Damage::Set(at, byte)),
        1 => (any::<Index>(), any::<u8>()).prop_map(|(at, byte)| Damage::Insert(at, byte)),
        1 => any::<Index>().prop_map(Damage::Remove),
        1 => any::<Index>().prop_map(Damage::Truncate),
    ]
}

fn apply(bytes: &mut Vec<u8>, damage: &Damage) {
    let len = bytes.len();
    if len == 0 {
        return;
    }
    match damage {
        Damage::Set(at, byte) => bytes[at.index(len)] = *byte,
        Damage::Insert(at, byte) => bytes.insert(at.index(len), *byte),
        Damage::Remove(at) => {
            bytes.remove(at.index(len));
        }
        Damage::Truncate(at) => bytes.truncate(at.index(len)),
    }
}

fn der_like() -> impl Strategy<Value = Vec<u8>> {
    let damaged = (valid_signature(), vec(damage(), 0..3)).prop_map(|(signature, damages)| {
        let mut der = device_signature_to_der(&signature).unwrap();
        for damage in &damages {
            apply(&mut der, damage);
        }
        der
    });
    prop_oneof![3 => damaged, 1 => vec(any::<u8>(), 0..80)]
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]

    #[test]
    fn prop_signature_normalization_is_idempotent_and_low_s(signature in signature()) {
        let order = scalar_from_hex(ORDER);
        let in_range = |scalar: &[u8]| scalar > &[0; 32][..] && scalar < &order[..];
        let (r, s) = signature.split_at(32);
        match normalize_device_signature(&signature) {
            Ok(normalized) => {
                prop_assert!(in_range(r) && in_range(s));
                prop_assert!(is_low_s_device_signature(&normalized));
                prop_assert_eq!(normalize_device_signature(&normalized), Ok(normalized));
                prop_assert_eq!(&normalized[..32], r);
                if is_low_s_device_signature(&signature) {
                    prop_assert_eq!(&normalized[32..], s);
                } else {
                    // The other valid S value is the negation modulo the group order.
                    prop_assert_eq!(&add(&normalized[32..], s)[1..], &order[..]);
                }
            }
            Err(error) => {
                prop_assert_eq!(error, DeviceSignatureError::OutOfRange);
                prop_assert!(!in_range(r) || !in_range(s));
                prop_assert!(!is_low_s_device_signature(&signature));
            }
        }
    }

    #[test]
    fn prop_signature_of_another_length_is_rejected(
        bytes in vec(any::<u8>(), 0..130).prop_filter("not 64 bytes", |bytes| bytes.len() != 64),
    ) {
        prop_assert!(!is_low_s_device_signature(&bytes));
        prop_assert_eq!(
            normalize_device_signature(&bytes),
            Err(DeviceSignatureError::InvalidLength)
        );
        prop_assert_eq!(
            device_signature_to_der(&bytes),
            Err(DeviceSignatureError::InvalidLength)
        );
    }

    #[test]
    fn prop_low_s_signature_roundtrips_through_der(signature in valid_signature()) {
        let low_s = normalize_device_signature(&signature).unwrap();
        let der = device_signature_to_der(&low_s).unwrap();
        prop_assert_eq!(der_to_device_signature(&der), Ok(low_s));
        // A high-S DER signature converts to the same canonical bytes.
        let der = device_signature_to_der(&signature).unwrap();
        prop_assert_eq!(der_to_device_signature(&der), Ok(low_s));
    }

    #[test]
    fn prop_der_decoder_accepts_only_the_minimal_encoding(der in der_like()) {
        if let Ok(signature) = der_to_device_signature(&der) {
            prop_assert!(is_low_s_device_signature(&signature));
            let canonical = device_signature_to_der(&signature).unwrap();
            // R is unchanged, so its INTEGER is identical even when S was normalized.
            let r_end = 4 + usize::from(der[3]);
            prop_assert_eq!(&canonical[2..r_end], &der[2..r_end]);
            prop_assert_eq!(der_to_device_signature(&canonical), Ok(signature));
        }
    }
}

// --- Mux OPEN frames ---

fn priority() -> impl Strategy<Value = StreamPriority> {
    select(vec![
        StreamPriority::Control,
        StreamPriority::InteractiveTerminal,
        StreamPriority::Metadata,
        StreamPriority::BackgroundTerminal,
        StreamPriority::Bulk,
    ])
}

fn stream_options() -> impl Strategy<Value = StreamOptions> {
    let metadata = prop_oneof![
        4 => vec(any::<u8>(), 0..64),
        1 => (1020_usize..1030).prop_map(|len| vec![0x7b; len]),
    ];
    (priority(), any::<bool>(), metadata).prop_map(|(priority, compressible, metadata)| {
        StreamOptions::new(priority)
            .with_compressible(compressible)
            .with_metadata(metadata)
    })
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]

    #[test]
    fn prop_open_roundtrips_and_rejects_compressed_terminals(
        options in stream_options(),
        frame_size in prop_oneof![64_usize..128, 1_000_usize..1_100, Just(65_536_usize)],
    ) {
        let terminal = matches!(
            options.priority,
            StreamPriority::InteractiveTerminal | StreamPriority::BackgroundTerminal
        );
        // The mux header takes 5 bytes of the frame, then priority and flags take 2.
        let fits = options.metadata.len() <= 1024 && options.metadata.len() + 7 <= frame_size;
        match encode_open(&options, frame_size) {
            Ok(payload) => {
                prop_assert!(fits && !(terminal && options.compressible));
                prop_assert_eq!(decode_open(&payload), Ok(options));
            }
            Err(error) => {
                prop_assert_eq!(error, MuxError::InvalidOpen);
                prop_assert!(!fits || (terminal && options.compressible));
            }
        }
    }

    #[test]
    fn prop_open_decoder_accepts_only_canonical_payloads(
        payload in prop_oneof![
            3 => (0_u8..7, 0_u8..4, vec(any::<u8>(), 0..32))
                .prop_map(|(priority, flags, rest)| [vec![priority, flags], rest].concat()),
            1 => vec(any::<u8>(), 0..1_040),
        ],
    ) {
        if let Ok(options) = decode_open(&payload) {
            prop_assert!(!(matches!(payload[0], 1 | 3) && options.compressible));
            prop_assert_eq!(encode_open(&options, 65_536), Ok(payload));
        }
    }
}

// --- Compression ---

const MAX_PROPERTY_MESSAGE: usize = 256 * 1024;

/// Deterministic bytes with `alphabet` distinct values: 1 compresses best, 256 not at all.
#[derive(Debug, Clone)]
struct Pattern {
    seed: u64,
    alphabet: u16,
    len: usize,
}

impl Pattern {
    fn bytes(&self) -> Vec<u8> {
        let mut state = self.seed | 1;
        (0..self.len)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                u8::try_from((state >> 32) % u64::from(self.alphabet)).unwrap()
            })
            .collect()
    }
}

fn message(len: impl Strategy<Value = usize>) -> impl Strategy<Value = Pattern> {
    (any::<u64>(), select(vec![1_u16, 2, 16, 250, 256]), len).prop_map(|(seed, alphabet, len)| {
        Pattern {
            seed,
            alphabet,
            len,
        }
    })
}

fn message_len() -> impl Strategy<Value = usize> {
    prop_oneof![
        2 => 0_usize..1_024,
        2 => 1_020_usize..1_030,
        3 => 1_024_usize..16_384,
        1 => 0..=MAX_PROPERTY_MESSAGE,
        1 => Just(MAX_PROPERTY_MESSAGE),
    ]
}

fn deflate(source: &[u8]) -> Vec<u8> {
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(source).unwrap();
    encoder.finish().unwrap()
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]

    #[test]
    fn prop_compression_roundtrips_and_must_shrink(pattern in message(message_len())) {
        let message = pattern.bytes();
        match try_compress_message(&message) {
            Some(wire) => {
                prop_assert!(message.len() >= 1_024);
                prop_assert!(wire.len() < message.len());
                prop_assert_eq!(decompress_message(&wire, message.len()), Ok(message));
            }
            // Sixteen distinct values need half a byte each, so such a message always shrinks.
            None => prop_assert!(message.len() < 1_024 || pattern.alphabet > 16),
        }
    }

    #[test]
    fn prop_truncated_compressed_message_is_rejected(
        pattern in message(1_024_usize..8_192),
        cut in any::<Index>(),
        last_byte_only in any::<bool>(),
    ) {
        let message = pattern.bytes();
        let wire = deflate(&message);
        let keep = if last_byte_only { wire.len() - 1 } else { cut.index(wire.len()) };
        prop_assert_eq!(
            decompress_message(&wire[..keep], message.len()),
            Err(MuxError::InvalidDecompressedSize)
        );
    }

    #[test]
    fn prop_compressed_message_of_another_length_is_rejected(
        pattern in message(0_usize..8_192),
        declared in prop_oneof![0_usize..10_000, Just(64 * 1024 * 1024)],
        off_by_one in any::<Option<bool>>(),
    ) {
        let message = pattern.bytes();
        let declared = match off_by_one {
            Some(true) => message.len() + 1,
            Some(false) => message.len().saturating_sub(1),
            None => declared,
        };
        prop_assume!(declared != message.len());
        prop_assert_eq!(
            decompress_message(&deflate(&message), declared),
            Err(MuxError::InvalidDecompressedSize)
        );
    }

    #[test]
    fn prop_arbitrary_deflate_input_never_panics(
        wire in vec(any::<u8>(), 0..512),
        declared in 0_usize..100_000,
    ) {
        match decompress_message(&wire, declared) {
            Ok(message) => prop_assert_eq!(message.len(), declared),
            Err(error) => prop_assert_eq!(error, MuxError::InvalidDecompressedSize),
        }
    }
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Sim))]

    #[test]
    fn prop_decompression_bomb_is_rejected(
        byte in any::<u8>(),
        size in 1_usize << 20..8 << 20,
        declared in 1_024_usize..65_536,
    ) {
        let wire = deflate(&vec![byte; size]);
        prop_assert!(wire.len() < size / 100);
        prop_assert_eq!(
            decompress_message(&wire, declared),
            Err(MuxError::InvalidDecompressedSize)
        );
    }
}

// --- Noise transport ---

/// Real AES-256-GCM that records the key and nonce of every seal.
#[derive(Default)]
struct RecordingProvider {
    seals: Mutex<Vec<([u8; 32], [u8; 12])>>,
}

impl CryptoProvider for RecordingProvider {
    type EphemeralKey = ();

    fn generate_ephemeral_p256(&self) -> Result<((), [u8; 65]), HandshakeError> {
        panic!("the transport only seals and opens")
    }

    fn ecdh_p256_ephemeral(&self, (): &(), _: &[u8; 65]) -> Result<SecretKey32, HandshakeError> {
        panic!("the transport only seals and opens")
    }

    fn ecdh_p256_static(&self, _: &[u8; 32], _: &[u8; 65]) -> Result<SecretKey32, HandshakeError> {
        panic!("the transport only seals and opens")
    }

    fn public_point_from_scalar(&self, _: &[u8; 32]) -> Result<[u8; 65], HandshakeError> {
        panic!("the transport only seals and opens")
    }

    fn sha256(&self, _: &[&[u8]]) -> [u8; 32] {
        panic!("the transport only seals and opens")
    }

    fn hkdf_sha256_64(
        &self,
        _: &[u8; 32],
        _: &[u8],
    ) -> Result<(SecretKey32, SecretKey32), HandshakeError> {
        panic!("the transport only seals and opens")
    }

    fn aes_256_gcm_seal(
        &self,
        key: &[u8; 32],
        nonce: &[u8; 12],
        aad: &[u8],
        plaintext: &[u8],
    ) -> Result<Vec<u8>, HandshakeError> {
        self.seals.lock().unwrap().push((*key, *nonce));
        AwsLcCryptoProvider.aes_256_gcm_seal(key, nonce, aad, plaintext)
    }

    fn aes_256_gcm_open(
        &self,
        key: &[u8; 32],
        nonce: &[u8; 12],
        aad: &[u8],
        ciphertext: &[u8],
    ) -> Result<Vec<u8>, HandshakeError> {
        AwsLcCryptoProvider.aes_256_gcm_open(key, nonce, aad, ciphertext)
    }

    fn verify_ecdsa_p256_low_s(
        &self,
        _: &[u8; 65],
        _: &[u8],
        _: &[u8],
    ) -> Result<(), HandshakeError> {
        panic!("the transport only seals and opens")
    }

    fn sign_ecdsa_p256_low_s(&self, _: &[u8; 32], _: &[u8]) -> Result<[u8; 64], HandshakeError> {
        panic!("the transport only seals and opens")
    }
}

/// Records in flight. An empty queue reads as a closed carrier.
#[derive(Default)]
struct Wire(VecDeque<Vec<u8>>);

impl CarrierSender for Wire {
    fn max_frame_size(&self) -> usize {
        65_536
    }

    fn send(&mut self, frame: Vec<u8>) -> BoxFuture<'_, Result<(), MuxError>> {
        self.0.push_back(frame);
        Box::pin(async { Ok(()) })
    }
}

impl CarrierReceiver for Wire {
    fn recv(&mut self) -> BoxFuture<'_, Result<Vec<u8>, MuxError>> {
        let next = self.0.pop_front().ok_or_else(wire_empty);
        Box::pin(async { next })
    }
}

fn cipher(key: [u8; 32]) -> CipherState<AwsLcCryptoProvider> {
    CipherState::new(Arc::new(AwsLcCryptoProvider), SecretKey32::new(key))
}

fn wire_empty() -> MuxError {
    MuxError::SessionClosed("wire is empty".into())
}

fn block_on<T>(future: impl Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .start_paused(true)
        .build()
        .unwrap()
        .block_on(future)
}

/// An application record. The mux never sends one that starts with the REKEY type byte.
fn app_record() -> impl Strategy<Value = Vec<u8>> {
    vec(any::<u8>(), 0..64).prop_filter("not a REKEY record", |record| {
        record.first() != Some(&REKEY)
    })
}

#[derive(Debug, Clone)]
enum TransportOp {
    Send(Vec<u8>),
    /// Let the key reach its maximum age.
    Age,
    /// Read everything in flight.
    Drain,
}

fn transport_op() -> impl Strategy<Value = TransportOp> {
    prop_oneof![
        8 => app_record().prop_map(TransportOp::Send),
        1 => Just(TransportOp::Age),
        2 => Just(TransportOp::Drain),
    ]
}

#[derive(Debug, Clone)]
enum PeerRecord {
    App(Vec<u8>),
    Rekey,
    /// A REKEY type byte followed by extra data.
    OversizeRekey(Vec<u8>),
}

fn peer_record() -> impl Strategy<Value = PeerRecord> {
    prop_oneof![
        6 => app_record().prop_map(PeerRecord::App),
        3 => Just(PeerRecord::Rekey),
        1 => vec(any::<u8>(), 1..4).prop_map(PeerRecord::OversizeRekey),
    ]
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]

    #[test]
    fn prop_rekey_schedule_preserves_records_and_never_reuses_a_nonce(
        key in any::<[u8; 32]>(),
        rekey_after_frames in 1_usize..12,
        ops in vec(transport_op(), 0..80),
    ) {
        const MAX_AGE: Duration = Duration::from_secs(60);
        block_on(async {
            let provider = Arc::new(RecordingProvider::default());
            let config = RekeyConfig { rekey_after_frames, rekey_interval: MAX_AGE };
            let recorded = CipherState::new(Arc::clone(&provider), SecretKey32::new(key));
            let mut sender = NoiseSender::new(recorded, 65_536, config);
            let mut receiver = NoiseReceiver::new(cipher(key));
            let mut wire = Wire::default();
            let mut in_flight = VecDeque::new();
            // Oracle: records under the current key, and whether that key is too old.
            let (mut used, mut aged, mut rekeys, mut sent) = (0, false, 0_usize, 0_usize);

            for op in ops.into_iter().chain([TransportOp::Drain]) {
                match op {
                    TransportOp::Send(record) => {
                        let due = used >= rekey_after_frames || (used > 0 && aged);
                        prop_assert_eq!(sender.rotate_if_due(&mut wire).await, Ok(due));
                        if due {
                            (used, aged) = (0, false);
                            rekeys += 1;
                        }
                        sender.send(&mut wire, &record).await.unwrap();
                        used += 1;
                        sent += 1;
                        in_flight.push_back(record);
                    }
                    TransportOp::Age => {
                        tokio::time::advance(MAX_AGE).await;
                        aged = true;
                    }
                    TransportOp::Drain => {
                        while let Some(expected) = in_flight.pop_front() {
                            prop_assert_eq!(receiver.next(&mut wire).await, Ok(expected));
                        }
                        prop_assert_eq!(receiver.next(&mut wire).await, Err(wire_empty()));
                    }
                }
            }

            let seals = provider.seals.lock().unwrap();
            prop_assert_eq!(seals.iter().collect::<HashSet<_>>().len(), seals.len());
            // Noise Rekey() seals zeros under the reserved all-ones counter.
            let reserved = u64::MAX;
            let counters: Vec<u64> = seals
                .iter()
                .map(|(_, nonce)| u64::from_be_bytes(nonce[4..].try_into().unwrap()))
                .collect();
            prop_assert_eq!(counters.iter().filter(|&&counter| counter == reserved).count(), rekeys);
            let records: Vec<u64> =
                counters.into_iter().filter(|&counter| counter != reserved).collect();
            prop_assert_eq!(records, (0..(sent + rekeys) as u64).collect::<Vec<_>>());
            Ok(())
        })?;
    }

    #[test]
    fn prop_receiver_rejects_rekey_without_records(
        key in any::<[u8; 32]>(),
        records in vec(peer_record(), 0..40),
    ) {
        block_on(async {
            let mut peer = cipher(key);
            let mut receiver = NoiseReceiver::new(cipher(key));
            let mut wire = Wire::default();
            let mut used = 0;
            for record in records {
                let expected = match record {
                    PeerRecord::App(record) => {
                        wire.0.push_back(peer.seal(&record, &[]).unwrap());
                        used += 1;
                        Ok(record)
                    }
                    PeerRecord::Rekey => {
                        wire.0.push_back(peer.seal(&[REKEY], &[]).unwrap());
                        peer.rekey().unwrap();
                        if used > 0 { Err(wire_empty()) } else { Err(HandshakeError::InvalidRekey.into()) }
                    }
                    PeerRecord::OversizeRekey(extra) => {
                        wire.0.push_back(peer.seal(&[vec![REKEY], extra].concat(), &[]).unwrap());
                        Err(HandshakeError::InvalidRekey.into())
                    }
                };
                let rejected = expected == Err(HandshakeError::InvalidRekey.into());
                if expected == Err(wire_empty()) {
                    used = 0;
                }
                prop_assert_eq!(receiver.next(&mut wire).await, expected);
                if rejected {
                    break;
                }
            }
            Ok(())
        })?;
    }
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Sim))]

    #[test]
    fn prop_receiver_enforces_the_record_limit_per_key(
        key in any::<[u8; 32]>(),
        before_rekey in 0_usize..8,
        missing in 0_usize..3,
    ) {
        const LIMIT: usize = 4_096;
        block_on(async {
            let mut peer = cipher(key);
            let mut receiver = NoiseReceiver::new(cipher(key));
            let mut wire = Wire::default();
            for _ in 0..before_rekey {
                wire.0.push_back(peer.seal(&[0x11], &[]).unwrap());
                prop_assert_eq!(receiver.next(&mut wire).await, Ok(vec![0x11]));
            }
            if before_rekey > 0 {
                wire.0.push_back(peer.seal(&[REKEY], &[]).unwrap());
                peer.rekey().unwrap();
            }
            for _ in 0..LIMIT - missing {
                wire.0.push_back(peer.seal(&[0x11], &[]).unwrap());
                prop_assert_eq!(receiver.next(&mut wire).await, Ok(vec![0x11]));
            }
            if missing > 0 {
                // A rekey below the limit starts a new allowance.
                wire.0.push_back(peer.seal(&[REKEY], &[]).unwrap());
                peer.rekey().unwrap();
                wire.0.push_back(peer.seal(&[0x11], &[]).unwrap());
                prop_assert_eq!(receiver.next(&mut wire).await, Ok(vec![0x11]));
            } else {
                wire.0.push_back(peer.seal(&[0x11], &[]).unwrap());
                prop_assert_eq!(
                    receiver.next(&mut wire).await,
                    Err(HandshakeError::RekeyLimitExceeded.into())
                );
            }
            Ok(())
        })?;
    }
}

// --- Handshake flights ---

const ENVIRONMENT_ID: &str = "prop-environment";
const ENVIRONMENT_SCALAR: [u8; 32] = [0x11; 32];
const DEVICE_SCALAR: [u8; 32] = [0x22; 32];

fn environment_key() -> StaticEnvironmentKey {
    StaticEnvironmentKey {
        environment_id: ENVIRONMENT_ID.parse().unwrap(),
        public_key: AwsLcCryptoProvider
            .public_point_from_scalar(&ENVIRONMENT_SCALAR)
            .unwrap(),
        private_scalar: SecretKey32::new(ENVIRONMENT_SCALAR),
    }
}

/// A carrier whose peer sends exactly one frame.
fn single_frame_carrier(frame: Vec<u8>) -> CarrierParts {
    let inbound = Wire(VecDeque::from([frame]));
    CarrierParts::new(
        65_536,
        Box::new(Wire::default()),
        Box::new(inbound),
        CarrierCloser::new(),
    )
    .unwrap()
}

fn respond(select_key: bool, flight: Vec<u8>) -> Result<(), HandshakeError> {
    let selector = if select_key {
        ResponderKeySelector::Select(Box::new(
            |_| KeySelection::EnvironmentKey(environment_key()),
        ))
    } else {
        ResponderKeySelector::Static(environment_key())
    };
    let config = ResponderConfig::new(selector, Box::new(|_| DeviceAdmission::Trusted));
    let carrier = single_frame_carrier(flight);
    block_on(negotiate_responder(
        Arc::new(AwsLcCryptoProvider),
        carrier,
        config,
    ))
    .map(drop)
}

/// Flight 1 from a peer that follows Noise but controls the whole payload after the device key.
fn authentic_flight(intent: &[u8], signature: Option<Vec<u8>>) -> Vec<u8> {
    let crypto = Arc::new(AwsLcCryptoProvider);
    let device = AwsLcDeviceSigner::from_scalar(&DEVICE_SCALAR).unwrap();
    let responder = environment_key().public_key;
    let mut state = HandshakeState::create(
        Arc::clone(&crypto),
        &ENVIRONMENT_ID.parse().unwrap(),
        &responder,
    )
    .unwrap();
    let (secret, ephemeral) = crypto.generate_ephemeral_p256().unwrap();
    state.mix_hash(&ephemeral);
    let shared = crypto.ecdh_p256_ephemeral(&secret, &responder).unwrap();
    state.mix_key(shared.expose_secret()).unwrap();
    let signature = signature.unwrap_or_else(|| {
        device
            .sign(&state.signature_input(&device.public_key(), intent))
            .unwrap()
    });
    let payload = [&device.public_key()[..], &signature, intent].concat();
    [&ephemeral[..], &state.encrypt_and_hash(&payload).unwrap()].concat()
}

/// Bytes shaped like a flight: an optional preface, a real or invalid point, then any data.
fn flight_like() -> impl Strategy<Value = Vec<u8>> {
    let point = prop_oneof![
        Just(environment_key().public_key.to_vec()),
        vec(any::<u8>(), 64).prop_map(|rest| [vec![4], rest].concat()),
        vec(any::<u8>(), 0..66),
    ];
    let rest = prop_oneof![vec(any::<u8>(), 0..300), vec(any::<u8>(), 2_000..2_200)];
    (any::<bool>(), point, rest).prop_map(|(preface, point, rest)| {
        let prefix = if preface {
            [vec![2], point.clone()].concat()
        } else {
            Vec::new()
        };
        [prefix, point, rest].concat()
    })
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]

    #[test]
    fn prop_unauthenticated_flights_are_rejected(
        flight in flight_like(),
        select_key in any::<bool>(),
    ) {
        prop_assert!(respond(select_key, flight.clone()).is_err());
        let environment = EnvironmentKey {
            environment_id: ENVIRONMENT_ID.parse().unwrap(),
            public_key: environment_key().public_key,
        };
        let device = AwsLcDeviceSigner::from_scalar(&DEVICE_SCALAR).unwrap();
        let mut config = InitiatorConfig::new(environment, device);
        config.request_certificate_refresh = select_key;
        let carrier = single_frame_carrier(flight);
        let result = block_on(negotiate_initiator(Arc::new(AwsLcCryptoProvider), carrier, config));
        prop_assert!(result.is_err());
    }

    #[test]
    fn prop_authenticated_flight_is_accepted_only_with_a_valid_intent(
        intent in prop_oneof![
            2 => (1_u8..66, 0_usize..80, 0_usize..1_030)
                .prop_map(|(len, name, payload)| [vec![len], vec![b'a'; name], vec![0; payload]].concat()),
            1 => Just(vec![0]),
            1 => vec(any::<u8>(), 0..64),
        ],
    ) {
        let name_len = intent.first().map_or(0, |&len| usize::from(len));
        let name = intent.get(1..1 + name_len);
        let named = (1..=63).contains(&name_len)
            && name.is_some_and(|name| name.iter().all(u8::is_ascii_graphic))
            && intent.len() - 1 - name_len <= 1_024;
        let valid = intent == [0] || named;
        prop_assert_eq!(respond(false, authentic_flight(&intent, None)).is_ok(), valid);
    }

    #[test]
    fn prop_authenticated_flight_with_a_forged_signature_is_rejected(signature in signature()) {
        prop_assert_eq!(
            respond(false, authentic_flight(&[0], Some(signature))),
            Err(HandshakeError::InvalidDeviceProof)
        );
    }
}

// --- Malformed input boundaries (SIGO-1173) ---

/// Every byte decoder rejects empty input, truncated input and out-of-range length fields with a
/// typed error instead of panicking.
#[test]
fn byte_decoders_reject_empty_truncated_and_overlong_input() {
    use sigo_channel::crypto::{split_p256_point, validate_p256_point};
    use sigo_channel::limits::{MAX_STREAM_METADATA, POINT_SIZE};

    let point = environment_key().public_key;
    assert_eq!(validate_p256_point(&[]), Err(HandshakeError::InvalidPoint));
    assert_eq!(
        validate_p256_point(&point[..POINT_SIZE - 1]),
        Err(HandshakeError::InvalidPoint)
    );
    assert_eq!(split_p256_point(&[0x04]), Err(HandshakeError::InvalidPoint));
    let with_tail = [&point[..], &[1, 2]].concat();
    assert_eq!(split_p256_point(&with_tail), Ok((point, &[1_u8, 2][..])));

    assert_eq!(decode_open(&[]), Err(MuxError::InvalidOpen));
    assert_eq!(decode_open(&[0]), Err(MuxError::InvalidOpen));
    let overlong = [vec![0, 0], vec![0; MAX_STREAM_METADATA + 1]].concat();
    assert_eq!(decode_open(&overlong), Err(MuxError::InvalidOpen));

    assert_eq!(
        normalize_device_signature(&[]),
        Err(DeviceSignatureError::InvalidLength)
    );
    assert_eq!(
        normalize_device_signature(&[1; 63]),
        Err(DeviceSignatureError::InvalidLength)
    );
    assert_eq!(
        device_signature_to_der(&[1; 65]),
        Err(DeviceSignatureError::InvalidLength)
    );
    assert!(!is_low_s_device_signature(&[]));

    let der_cases: [&[u8]; 6] = [
        // Empty input.
        &[],
        // A SEQUENCE whose length byte promises more than the input holds.
        &[0x30, 0x7f, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01],
        // An INTEGER whose length byte runs past the SEQUENCE.
        &[0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x05, 0x01],
        // An INTEGER length beyond the 33-byte scalar limit.
        &[0x30, 0x06, 0x02, 0x22, 0x01, 0x02, 0x01, 0x01],
        // A header with no INTEGER body.
        &[0x30, 0x06, 0x02],
        // A truncated second INTEGER header.
        &[0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01, 0x02],
    ];
    for der in der_cases {
        assert_eq!(
            der_to_device_signature(der),
            Err(DeviceSignatureError::InvalidEncoding),
            "{der:02x?}"
        );
    }
}

/// Truncated handshake flights end the handshake with the error naming the defect.
#[test]
fn truncated_handshake_flights_fail_with_typed_errors() {
    use sigo_channel::limits::{CERTIFIED_KEY_PREFACE, POINT_SIZE};

    let point = environment_key().public_key;
    assert_eq!(
        respond(false, Vec::new()),
        Err(HandshakeError::InvalidFlightLength)
    );
    assert_eq!(
        respond(false, point.to_vec()),
        Err(HandshakeError::InvalidFlightLength)
    );
    assert_eq!(
        respond(true, Vec::new()),
        Err(HandshakeError::InvalidCertifiedKeyPreface)
    );
    assert_eq!(
        respond(true, vec![CERTIFIED_KEY_PREFACE]),
        Err(HandshakeError::InvalidCertifiedKeyPreface)
    );
    let truncated_selector = [&[CERTIFIED_KEY_PREFACE][..], &point[..POINT_SIZE - 1]].concat();
    assert_eq!(
        respond(true, truncated_selector),
        Err(HandshakeError::InvalidCertifiedKeyPreface)
    );
    let selector_only = [&[CERTIFIED_KEY_PREFACE][..], &point[..]].concat();
    assert_eq!(
        respond(true, selector_only),
        Err(HandshakeError::InvalidCertifiedKeyPreface)
    );

    let initiate = |refresh: bool, flight: Vec<u8>| {
        let environment = EnvironmentKey {
            environment_id: ENVIRONMENT_ID.parse().unwrap(),
            public_key: point,
        };
        let device = AwsLcDeviceSigner::from_scalar(&DEVICE_SCALAR).unwrap();
        let mut config = InitiatorConfig::new(environment, device);
        config.request_certificate_refresh = refresh;
        let carrier = single_frame_carrier(flight);
        block_on(negotiate_initiator(
            Arc::new(AwsLcCryptoProvider),
            carrier,
            config,
        ))
        .map(drop)
    };
    assert_eq!(
        initiate(false, Vec::new()),
        Err(HandshakeError::InvalidFlightLength)
    );
    assert_eq!(
        initiate(false, point[..POINT_SIZE - 1].to_vec()),
        Err(HandshakeError::InvalidFlightLength)
    );
    assert_eq!(
        initiate(true, vec![CERTIFIED_KEY_PREFACE]),
        Err(HandshakeError::InvalidCertificateLength)
    );
}
