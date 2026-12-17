//! Relay v2 Noise NK + mux responder and `/api/channel/local` loopback channel handler (ADR-0072).
//!
//! All `aws-lc-rs` crypto operations live in this module and are invoked lazily only when a
//! Computer is linked and serving Relay tunnels — never on local daemon startup or `hello`.

use sigo_types::secret::{SecretBytes, SecretKey32};
use std::fmt::Write as _;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as BASE64_STANDARD, URL_SAFE_NO_PAD};
use rusqlite::{Connection, params};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use sigo_channel::carrier::{
    BoxFuture, CarrierCloser, CarrierParts, CarrierReceiver, CarrierSender,
};
use sigo_channel::crypto::{AwsLcCryptoProvider, CryptoProvider};
use sigo_channel::error::{HandshakeError, MuxError};
use sigo_channel::handshake::{
    DeviceAdmission, KeySelection, PeerAdmission, ResponderConfig, ResponderKeySelector,
    StaticEnvironmentKey,
};
use sigo_channel::limits::POINT_SIZE;
use sigo_channel::session::{KeepaliveConfig, MuxSession, MuxStream, SessionOptions, SessionRole};
use sigo_protocol::terminals::v1::InboxCursor;
use sigo_protocol::{
    DOMAIN_CODE_PERMISSION_DENIED, DOMAIN_CODE_SESSION_REQUIRED, METHOD_BOTS_OPEN_LIVE_PREVIEW,
    METHOD_BOTS_WAKE_LIVE_PREVIEW, METHOD_INBOX_STREAM,
    METHOD_REMOTE_COMPUTER_TARGET_TERMINAL_RECORDS, METHOD_TERMINAL_RECORDS, is_runtime_method,
};
use sigo_records::records::ControlHolder;
use sigo_rpc::{RpcServer, StatusCode, Trailer, decode_open_header, encode_trailer_frame};
use sigo_service_client::relay::{
    RELAY_V2_MAX_FRAME, RelayDataChannel, RelayDataCloser, RelayDataReceiver, RelayDataSender,
};
use sigo_service_client::signing::{
    CHANNEL_KEY_CERTIFICATE_LIFETIME_MS, ChannelKeyCertificate, EnvironmentSigner,
    random_token_b64u,
};
use sigo_store::open_query_only_existing;
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, watch};

use crate::access::grant::{APPROVAL_LIFETIME_MS, is_valid_token};
use crate::access::store::StoredDeviceTrust;
use crate::access::{RelayDeviceContext, SessionCaller};
use crate::agents::inbox_service::{register_inbox_handlers, register_inbox_handlers_for_caller};
use crate::conversations::register_conversations_handlers_for_caller;
use crate::environment_store::EnvironmentStoreError;
use crate::files::rpc::register_files_handlers;
use crate::layout::{register_layout_handlers, register_layout_handlers_for_caller};
use crate::live_preview::register_live_preview_rpc_handlers;
use crate::notifications::rpc::register_notifications_handlers;
use crate::peer::PeerCredentials;
use crate::remote_computer::{
    register_remote_computer_handlers, register_remote_computer_target_handlers,
};
use crate::rpc_router::DaemonRouter;
use crate::rpc_server::{
    register_computer_handlers, register_environment_handlers,
    register_environment_handlers_for_caller, register_terminal_handlers,
    register_terminal_handlers_for_caller, register_workbench_handlers_for_caller,
    register_workspace_replica_handlers_for_caller,
};
use crate::terminal_directory::{
    register_terminal_directory_handlers, register_terminal_directory_handlers_for_caller,
};
use crate::worktree::register_worktree_handlers_for_caller;

/// Caller kind recorded in RPC tracing spans.
const RELAY_CALLER: &str = SessionCaller::RELAY_KIND;

const ENVIRONMENT_DB_FILE: &str = "environment.sqlite";
const ACCESS_DB_FILE: &str = "access.sqlite";
pub const CHANNEL_KEY_ROTATE_BEFORE_MS: i64 = 86_400_000;
pub const CHANNEL_PING_PATH: &str = "/api/channel/ping";
pub const LOCAL_CHANNEL_PATH: &str = "/api/channel/local";
pub const LOCAL_CHANNEL_PROTOCOL: &str = "sigo-local-channel-v2";
pub const LOCAL_CHANNEL_FRAME_BYTES: usize = 65_536;
const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const PING_READ_TIMEOUT: Duration = Duration::from_secs(10);

/// ASN.1 DER SubjectPublicKeyInfo header for an uncompressed 65-byte P-256 public point.
const P256_SPKI_HEADER: [u8; 26] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
    0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];

/// Loaded static P-256 channel key pair and its Environment-signed certificate.
#[derive(Debug, Clone)]
pub struct EnvironmentChannelKey {
    pub static_key: StaticEnvironmentKey,
    pub certificate: ChannelKeyCertificate,
}

/// Active current (and optional previous) certified channel keys for Noise NK responder termination.
#[derive(Debug, Clone)]
pub struct ChannelKeySet {
    pub current: EnvironmentChannelKey,
    pub previous: Option<EnvironmentChannelKey>,
}

/// Trust state of a remote channel device key against local `access.sqlite`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChannelDeviceTrust {
    Trusted,
    Untrusted,
    Revoked,
}

/// Computes the canonical 64-char hex device fingerprint matching TS `identifyChannelDevice`
/// (`SHA-256(SPKI_DER(point))`).
pub fn identify_channel_device(point: &[u8; POINT_SIZE]) -> String {
    let mut spki = [0u8; 26 + POINT_SIZE];
    spki[..26].copy_from_slice(&P256_SPKI_HEADER);
    spki[26..].copy_from_slice(point);
    let digest = Sha256::digest(spki);
    let mut hex = String::with_capacity(64);
    for byte in digest {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

/// Checks `access.sqlite` (read-only, non-mutating) for whether `device_id` is trusted or revoked.
pub fn check_device_trust(state_dir: &Path, device_id: &str) -> ChannelDeviceTrust {
    let db_path = state_dir.join(ACCESS_DB_FILE);
    if !db_path.exists() {
        return ChannelDeviceTrust::Untrusted;
    }
    let Ok(conn) = open_query_only_existing(&db_path, -1024, Duration::from_millis(500)) else {
        return ChannelDeviceTrust::Untrusted;
    };
    let is_revoked: bool = conn
        .query_row(
            "SELECT 1 FROM revoked_devices WHERE id = ?1",
            params![device_id],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if is_revoked {
        return ChannelDeviceTrust::Revoked;
    }
    let is_trusted: bool = conn
        .query_row(
            "SELECT 1 FROM devices WHERE id = ?1",
            params![device_id],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if is_trusted {
        ChannelDeviceTrust::Trusted
    } else {
        ChannelDeviceTrust::Untrusted
    }
}

/// Why this Computer's channel keys could not be loaded or rotated.
#[derive(Debug, thiserror::Error)]
pub enum ChannelKeyError {
    #[error(transparent)]
    Store(#[from] EnvironmentStoreError),

    /// The stored private key is not a P-256 PKCS#8 document.
    #[error("{0}")]
    Pkcs8(&'static str),

    #[error("invalid channel cert JSON: {0}")]
    Certificate(#[source] serde_json::Error),

    #[error("invalid channel key base64url: {0}")]
    PublicKeyEncoding(#[source] base64::DecodeError),

    #[error("channel public key must be 65 bytes")]
    PublicKeyLength,

    #[error("failed to derive channel public key: {0}")]
    DerivePublicKey(#[source] HandshakeError),

    #[error("channel private scalar does not match certificate public key")]
    KeyMismatch,

    #[error("missing environment channel key")]
    Missing,
}

/// Extracts the 32-byte big-endian P-256 private scalar from RFC 5958 PKCS#8 DER
/// (compatible with both `aws-lc-rs` and Node WebCrypto PKCS#8 exports).
pub fn extract_p256_scalar_from_pkcs8(pkcs8_der: &[u8]) -> Result<SecretKey32, ChannelKeyError> {
    let (tag, outer, rest) = read_der_tlv(pkcs8_der)?;
    if tag != 0x30 || !rest.is_empty() {
        return Err(ChannelKeyError::Pkcs8(
            "PKCS#8 outer structure must be a DER SEQUENCE",
        ));
    }
    // version INTEGER (0)
    let (v_tag, _v_val, after_ver) = read_der_tlv(outer)?;
    if v_tag != 0x02 {
        return Err(ChannelKeyError::Pkcs8("PKCS#8 missing version INTEGER"));
    }
    // privateKeyAlgorithm SEQUENCE
    let (alg_tag, _alg_val, after_alg) = read_der_tlv(after_ver)?;
    if alg_tag != 0x30 {
        return Err(ChannelKeyError::Pkcs8(
            "PKCS#8 missing AlgorithmIdentifier SEQUENCE",
        ));
    }
    // privateKey OCTET STRING (wrapping RFC 5915 ECPrivateKey SEQUENCE)
    let (pk_tag, pk_val, _trailing) = read_der_tlv(after_alg)?;
    if pk_tag != 0x04 {
        return Err(ChannelKeyError::Pkcs8(
            "PKCS#8 missing privateKey OCTET STRING",
        ));
    }
    let (ec_tag, ec_inner, _) = read_der_tlv(pk_val)?;
    if ec_tag != 0x30 {
        return Err(ChannelKeyError::Pkcs8(
            "ECPrivateKey must be a DER SEQUENCE",
        ));
    }
    // ECPrivateKey.version INTEGER (1)
    let (ec_ver_tag, _ec_ver, after_ec_ver) = read_der_tlv(ec_inner)?;
    if ec_ver_tag != 0x02 {
        return Err(ChannelKeyError::Pkcs8(
            "ECPrivateKey missing version INTEGER",
        ));
    }
    // ECPrivateKey.privateKey OCTET STRING (up to 32 bytes, left-padded if leading zero stripped)
    let (scalar_tag, scalar_bytes, _) = read_der_tlv(after_ec_ver)?;
    if scalar_tag != 0x04 || scalar_bytes.is_empty() || scalar_bytes.len() > 32 {
        return Err(ChannelKeyError::Pkcs8(
            "ECPrivateKey scalar must be a 1..=32-byte OCTET STRING",
        ));
    }
    SecretKey32::try_init(|scalar| {
        scalar[32 - scalar_bytes.len()..].copy_from_slice(scalar_bytes);
        Ok(())
    })
}

fn read_der_tlv(input: &[u8]) -> Result<(u8, &[u8], &[u8]), ChannelKeyError> {
    let (&tag, rest) = input
        .split_first()
        .ok_or(ChannelKeyError::Pkcs8("truncated DER tag"))?;
    let (&first_len, rest) = rest
        .split_first()
        .ok_or(ChannelKeyError::Pkcs8("truncated DER length"))?;
    let (len, rest) = if first_len < 0x80 {
        (usize::from(first_len), rest)
    } else {
        let num_bytes = usize::from(first_len & 0x7f);
        if num_bytes == 0 || num_bytes > 4 || rest.len() < num_bytes {
            return Err(ChannelKeyError::Pkcs8("unsupported DER length encoding"));
        }
        let mut len = 0usize;
        for &b in &rest[..num_bytes] {
            len = (len << 8) | usize::from(b);
        }
        (len, &rest[num_bytes..])
    };
    if rest.len() < len {
        return Err(ChannelKeyError::Pkcs8("truncated DER value"));
    }
    Ok((tag, &rest[..len], &rest[len..]))
}

fn restore_channel_key(
    environment_id: &str,
    secret_pkcs8: &[u8],
    cert_json: &str,
) -> Result<EnvironmentChannelKey, ChannelKeyError> {
    let certificate: ChannelKeyCertificate =
        serde_json::from_str(cert_json).map_err(ChannelKeyError::Certificate)?;
    let decoded = URL_SAFE_NO_PAD
        .decode(&certificate.public_key)
        .map_err(ChannelKeyError::PublicKeyEncoding)?;
    let public_key: [u8; POINT_SIZE] = decoded
        .try_into()
        .map_err(|_| ChannelKeyError::PublicKeyLength)?;
    let private_scalar = extract_p256_scalar_from_pkcs8(secret_pkcs8)?;
    let derived_pub = AwsLcCryptoProvider
        .public_point_from_scalar(private_scalar.expose_secret())
        .map_err(ChannelKeyError::DerivePublicKey)?;
    if derived_pub != public_key {
        return Err(ChannelKeyError::KeyMismatch);
    }
    Ok(EnvironmentChannelKey {
        static_key: StaticEnvironmentKey {
            environment_id: environment_id.to_owned(),
            public_key,
            private_scalar,
        },
        certificate,
    })
}

/// Loads (and rotates if missing or expiring within 24 hours) the `[current, previous]`
/// static channel keys from `environment.sqlite`.
pub fn load_or_rotate_channel_keys(
    state_dir: &Path,
    environment_id: &str,
    identity: &EnvironmentSigner,
) -> Result<ChannelKeySet, ChannelKeyError> {
    let db_path = state_dir.join(ENVIRONMENT_DB_FILE);
    let conn = Connection::open(&db_path).map_err(EnvironmentStoreError::Open)?;
    let _ = conn.busy_timeout(Duration::from_secs(5));
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS relay_channel_keys (
            identity_pin TEXT NOT NULL,
            not_after INTEGER NOT NULL,
            secret BLOB NOT NULL,
            certificate TEXT NOT NULL,
            PRIMARY KEY (identity_pin, not_after)
        );",
    )
    .map_err(EnvironmentStoreError::from)?;

    let now = SystemClock.now().0;
    let pin = identity.public_key_b64u();
    let rotate_at = now + CHANNEL_KEY_ROTATE_BEFORE_MS;
    let _ = conn.execute(
        "DELETE FROM relay_channel_keys WHERE not_after <= ?1",
        params![now],
    );

    let read_top_two =
        |conn: &Connection| -> Result<Vec<(i64, SecretBytes, String)>, rusqlite::Error> {
            let mut stmt = conn.prepare(
                "SELECT not_after, secret, certificate FROM relay_channel_keys
                 WHERE identity_pin = ?1 AND not_after > ?2
                 ORDER BY not_after DESC LIMIT 2",
            )?;
            let rows = stmt.query_map(params![pin, now], |row| {
                Ok((row.get(0)?, SecretBytes::new(row.get(1)?), row.get(2)?))
            })?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            Ok(out)
        };

    let existing = read_top_two(&conn).map_err(EnvironmentStoreError::from)?;
    let newest_not_after = existing.first().map(|r| r.0).unwrap_or(0);
    if newest_not_after <= rotate_at {
        let channel_key = EnvironmentSigner::generate().map_err(EnvironmentStoreError::from)?;
        let cert = ChannelKeyCertificate::sign(
            identity,
            environment_id,
            channel_key.public_key_b64u(),
            now + CHANNEL_KEY_CERTIFICATE_LIFETIME_MS,
        )
        .map_err(EnvironmentStoreError::from)?;
        let cert_json = serde_json::to_string(&cert).map_err(EnvironmentStoreError::from)?;
        conn.execute(
            "INSERT INTO relay_channel_keys (identity_pin, not_after, secret, certificate)
             SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (
                 SELECT 1 FROM relay_channel_keys WHERE identity_pin = ?1 AND not_after > ?5
             )",
            params![
                pin,
                cert.not_after,
                channel_key.pkcs8_der().expose_secret(),
                cert_json,
                rotate_at
            ],
        )
        .map_err(EnvironmentStoreError::from)?;
    }

    let rows = read_top_two(&conn).map_err(EnvironmentStoreError::from)?;
    let first = rows.first().ok_or(ChannelKeyError::Missing)?;
    let current = restore_channel_key(environment_id, first.1.expose_secret(), &first.2)?;
    let previous = rows
        .get(1)
        .and_then(|row| restore_channel_key(environment_id, row.1.expose_secret(), &row.2).ok());

    Ok(ChannelKeySet { current, previous })
}

struct RelayCarrierSender {
    tx: RelayDataSender,
    closer: CarrierCloser,
}

impl CarrierSender for RelayCarrierSender {
    fn max_frame_size(&self) -> usize {
        RELAY_V2_MAX_FRAME
    }

    fn send<'a>(&'a mut self, frame: Vec<u8>) -> BoxFuture<'a, Result<(), MuxError>> {
        Box::pin(async move {
            if let Some(reason) = self.closer.closed_reason() {
                return Err(MuxError::SessionClosed(reason));
            }
            self.tx.send(frame).await.map_err(|err| {
                let msg = err.to_string();
                self.closer.close(msg.clone());
                MuxError::SessionClosed(msg)
            })
        })
    }
}

struct RelayCarrierReceiver {
    rx: RelayDataReceiver,
    closer: CarrierCloser,
}

impl CarrierReceiver for RelayCarrierReceiver {
    fn recv<'a>(&'a mut self) -> BoxFuture<'a, Result<Vec<u8>, MuxError>> {
        Box::pin(async move {
            if let Some(reason) = self.closer.closed_reason() {
                return Err(MuxError::SessionClosed(reason));
            }
            tokio::select! {
                maybe = self.rx.recv() => maybe.ok_or_else(|| {
                    MuxError::SessionClosed(
                        self.closer
                            .closed_reason()
                            .unwrap_or_else(|| "Relay data carrier closed.".to_owned()),
                    )
                }),
                reason = self.closer.closed() => Err(MuxError::SessionClosed(reason)),
            }
        })
    }
}

/// Adapts a paired `RelayDataChannel` into a `sigo_channel::carrier::CarrierParts`.
pub fn relay_data_channel_to_carrier(channel: RelayDataChannel) -> Result<CarrierParts, MuxError> {
    let (tx, rx, relay_closer): (RelayDataSender, RelayDataReceiver, RelayDataCloser) =
        channel.split();
    let closer = CarrierCloser::with_callback(move |reason| {
        relay_closer.close(reason);
    });
    CarrierParts::new(
        RELAY_V2_MAX_FRAME,
        Box::new(RelayCarrierSender {
            tx,
            closer: closer.clone(),
        }),
        Box::new(RelayCarrierReceiver {
            rx,
            closer: closer.clone(),
        }),
        closer,
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChannelRouteMetadata {
    path: String,
    #[serde(default)]
    method: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EnrollmentIntentPayload {
    commitment: String,
}

const CHANNEL_ENROLLMENT_INTENT: &str = "access.enroll";
const EARLY_INBOX_TOPIC_PATH: &str = "/api/channel/topics/inbox";
const EARLY_INBOX_STREAM_PATH: &str = "/api/inbox/stream";

#[derive(Deserialize)]
struct EarlyInboxPayload {
    #[serde(default)]
    cursor: Option<EarlyTopicCursorPayload>,
    #[serde(default)]
    resume: Option<EarlyResumePayload>,
}

#[derive(Deserialize)]
struct EarlyTopicCursorPayload {
    #[serde(default)]
    generation: Option<String>,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    seq: u64,
}

#[derive(Deserialize)]
struct EarlyResumePayload {
    #[serde(default)]
    cursor: Option<EarlyTopicCursorPayload>,
}

fn is_early_inbox_operation(operation: &str) -> bool {
    matches!(
        operation,
        EARLY_INBOX_TOPIC_PATH | EARLY_INBOX_STREAM_PATH | METHOD_INBOX_STREAM
    )
}

fn parse_early_inbox_cursor(payload: &[u8]) -> Option<InboxCursor> {
    if payload.is_empty() {
        return None;
    }
    let parsed: EarlyInboxPayload = serde_json::from_slice(payload).ok()?;
    let cursor = parsed
        .cursor
        .or_else(|| parsed.resume.and_then(|r| r.cursor))?;
    let id = cursor.generation.or(cursor.id)?;
    if id.is_empty() || cursor.seq == 0 {
        return None;
    }
    Some(InboxCursor {
        id,
        seq: cursor.seq,
    })
}

/// Terminates one Noise NK + mux Secure channel responder session over a Relay carrier.
///
/// Supports:
/// - `0x02` certified channel-key selection & refresh certificate replies;
/// - Device trust classification against `access.sqlite` (`trusted`, `untrusted`, `revoked`);
/// - Flight 1 `access.enroll` commitment/challenge negotiation for BootstrapGrant enrollment;
/// - Immediate session and stream teardown via `AccessRevocationWatch` when a device is revoked;
/// - `/api/channel/ping` JSON channel route (`204`);
/// - Protobuf RPC streams (`DeviceAccessService/*`, `OwnerAccessService/*` [rejected `owner_only`],
///   `EnvironmentService/Hello`, `EnvironmentStreamService/StreamEnvironment`, `TerminalService/ListCatalog`,
///   and Runtime services for trusted devices).
pub async fn accept_relay_channel(
    carrier: CarrierParts,
    router: Arc<DaemonRouter>,
    environment_id: String,
    identity: Arc<EnvironmentSigner>,
    mut disconnect_rx: watch::Receiver<bool>,
) {
    let rpc_state = Arc::clone(router.state());
    let key_set =
        match load_or_rotate_channel_keys(&rpc_state.state_dir, &environment_id, &identity) {
            Ok(set) => set,
            Err(err) => {
                tracing::warn!(error = %err, "failed to load channel keys for Relay responder");
                carrier.closer.close("channel key unavailable");
                return;
            }
        };

    let current_cert_json = match serde_json::to_vec(&key_set.current.certificate) {
        Ok(bytes) => bytes,
        Err(_) => {
            carrier.closer.close("channel certificate encode error");
            return;
        }
    };

    let selector_keys = key_set.clone();
    let select_fn = Box::new(move |selector: &[u8; POINT_SIZE]| -> KeySelection {
        let now = SystemClock.now().0;
        let candidates =
            std::iter::once(&selector_keys.current).chain(selector_keys.previous.iter());
        for candidate in candidates {
            if &candidate.static_key.public_key == selector && candidate.certificate.not_after > now
            {
                return KeySelection::EnvironmentKey(candidate.static_key.clone());
            }
        }
        KeySelection::RefreshCertificate(current_cert_json.clone())
    });

    let known_revoked = Arc::new(AtomicBool::new(false));
    let enroll_handshake: Arc<Mutex<Option<(String, String)>>> = Arc::new(Mutex::new(None));
    let early_inbox_intent: Arc<Mutex<Option<Option<InboxCursor>>>> = Arc::new(Mutex::new(None));
    let verify_access = rpc_state.access.clone();
    let verify_revoked = Arc::clone(&known_revoked);
    let verify_device = Box::new(move |pub_key: &[u8; POINT_SIZE]| -> DeviceAdmission {
        let device_id = identify_channel_device(pub_key);
        match verify_access.check_device_trust(&device_id) {
            StoredDeviceTrust::Trusted => DeviceAdmission::Trusted,
            StoredDeviceTrust::Revoked => {
                verify_revoked.store(true, Ordering::SeqCst);
                DeviceAdmission::Untrusted
            }
            StoredDeviceTrust::Untrusted => DeviceAdmission::Untrusted,
        }
    });

    let reply_revoked = Arc::clone(&known_revoked);
    let reply_enroll = Arc::clone(&enroll_handshake);
    let reply_early_inbox = Arc::clone(&early_inbox_intent);
    let mut config = ResponderConfig::new(ResponderKeySelector::Select(select_fn), verify_device);
    config.reply_to_device = Some(Box::new(move |_pub_key, admission, intent| {
        if reply_revoked.load(Ordering::SeqCst) {
            return Some(br#"{"status":"revoked"}"#.to_vec());
        }
        if admission == PeerAdmission::Trusted {
            if let Some(early) = intent
                && is_early_inbox_operation(&early.operation)
            {
                *reply_early_inbox.lock_unpoisoned() =
                    Some(parse_early_inbox_cursor(&early.payload));
            }
            return Some(br#"{"status":"trusted"}"#.to_vec());
        }
        if let Some(early) = intent
            && early.operation == CHANNEL_ENROLLMENT_INTENT
            && let Ok(parsed) = serde_json::from_slice::<EnrollmentIntentPayload>(&early.payload)
            && is_valid_token(&parsed.commitment)
            && let Ok(challenge) = random_token_b64u()
        {
            *reply_enroll.lock_unpoisoned() = Some((parsed.commitment, challenge.clone()));
            return Some(
                format!("{{\"status\":\"untrusted\",\"challenge\":\"{challenge}\"}}").into_bytes(),
            );
        }
        Some(br#"{"status":"untrusted"}"#.to_vec())
    }));

    let options = SessionOptions {
        keepalive: Some(KeepaliveConfig::passive_default()),
        ..Default::default()
    };

    let session = tokio::select! {
        res = MuxSession::accept_responder(carrier, config, options) => match res {
            Ok(session) => session,
            Err(err) => {
                tracing::debug!(error = %err, "Relay Noise NK responder handshake ended");
                return;
            }
        },
        _ = disconnect_rx.wait_for(|&v| v) => return,
    };

    if known_revoked.load(Ordering::SeqCst) {
        let _ = tokio::select! {
            res = session.authenticated() => res.is_ok(),
            _ = disconnect_rx.wait_for(|&v| v) => false,
        };
        session.close("device revoked");
        return;
    }

    let Some(peer_device) = session.peer_device() else {
        session.close("missing peer device");
        return;
    };
    let device_id = identify_channel_device(&peer_device.public_key);
    let initial_watch = if peer_device.admission == PeerAdmission::Trusted {
        let watch = rpc_state.access.watch_device(&device_id);
        let enrollment = rpc_state.access.store().device_enrollment(&device_id);
        match (watch.is_revoked(), enrollment) {
            (false, Some(added_at)) => Some((watch, added_at)),
            _ => {
                session.close("device revoked");
                return;
            }
        }
    } else {
        None
    };

    let (commitment, challenge) = enroll_handshake
        .lock_unpoisoned()
        .take()
        .map_or((None, None), |(c, ch)| (Some(c), Some(ch)));

    let (relay_ctx, logout_rx, revocation_rx_rx) = RelayDeviceContext::new(
        device_id,
        peer_device.public_key,
        identity.public_key_b64u().to_owned(),
        challenge,
        commitment,
        initial_watch,
    );

    let server = Arc::new(RpcServer::new(session.clone()));
    let (early_close_tx, early_close_rx) = watch::channel(false);
    let early_task = if peer_device.admission == PeerAdmission::Trusted
        && relay_ctx.is_active_trusted(&rpc_state.access)
        && let Some(resume_cursor) = early_inbox_intent.lock_unpoisoned().take()
    {
        // ADR-0066: push initial Inbox snapshot/resume on server-initiated even stream ID 2
        // immediately after Flight 2 (before waiting for initiator AUTH_ACK).
        rpc_state.inbox.spawn_early_subscribe_with_cursor(
            &server,
            resume_cursor,
            early_close_rx,
            true,
            true,
        )
    } else {
        None
    };

    let mut pre_auth_rev_rx = relay_ctx.revocation_receiver();
    let auth_ok = tokio::select! {
        res = session.authenticated() => res.is_ok(),
        _ = disconnect_rx.wait_for(|&v| v) => {
            let _ = early_close_tx.send(true);
            session.close("relay disconnected");
            false
        }
        _ = async {
            if let Some(ref mut rx) = pre_auth_rev_rx {
                let _ = rx.wait_for(|&revoked| revoked).await;
            } else {
                std::future::pending::<()>().await;
            }
        }, if pre_auth_rev_rx.is_some() => {
            let _ = early_close_tx.send(true);
            session.close("device revoked");
            false
        }
    };
    if !auth_ok {
        let _ = early_close_tx.send(true);
        if let Some(handle) = early_task {
            handle.abort();
        }
        return;
    }

    relay_ctx.record_activity(&rpc_state.access);

    serve_relay_mux_session(
        session,
        server,
        router,
        relay_ctx,
        logout_rx,
        revocation_rx_rx,
        disconnect_rx,
        early_close_tx,
        early_task,
    )
    .await;
}

/// Runs the Relay Noise NK mux stream dispatcher with strict `SessionCaller::Relay` isolation
/// and live `AccessRevocationWatch` session teardown.
#[allow(clippy::too_many_arguments)]
async fn serve_relay_mux_session(
    session: MuxSession,
    server: Arc<RpcServer>,
    router: Arc<DaemonRouter>,
    relay_ctx: Arc<RelayDeviceContext>,
    mut logout_rx: watch::Receiver<bool>,
    mut revocation_rx_rx: watch::Receiver<Option<watch::Receiver<bool>>>,
    mut disconnect_rx: watch::Receiver<bool>,
    early_close_tx: watch::Sender<bool>,
    early_task: Option<tokio::task::JoinHandle<()>>,
) {
    let rpc_state = Arc::clone(router.state());
    let caller = SessionCaller::Relay(Arc::clone(&relay_ctx));
    let dispatch_caller = Arc::new(caller.clone());
    register_conversations_handlers_for_caller(&server, Arc::clone(&rpc_state), caller.clone());
    register_environment_handlers_for_caller(&server, Arc::clone(&rpc_state), caller.clone());
    register_files_handlers(&server, Arc::clone(&rpc_state), caller.clone());
    register_inbox_handlers_for_caller(&server, Arc::clone(&rpc_state), caller.clone());
    crate::explainer_outbox::register_explainer_outbox_handlers(
        &server,
        Arc::clone(&rpc_state),
        caller.clone(),
    );
    register_notifications_handlers(&server, Arc::clone(&rpc_state), caller.clone());
    register_layout_handlers_for_caller(&server, Arc::clone(&rpc_state), caller.clone());
    register_terminal_directory_handlers_for_caller(
        &server,
        Arc::clone(&rpc_state),
        caller.clone(),
    );
    register_worktree_handlers_for_caller(&server, Arc::clone(&rpc_state), caller.clone());
    register_workspace_replica_handlers_for_caller(&server, Arc::clone(&rpc_state), caller.clone());
    register_workbench_handlers_for_caller(&server, Arc::clone(&rpc_state), caller.clone());
    register_remote_computer_handlers(&server, Arc::clone(&rpc_state), caller.clone());
    register_remote_computer_target_handlers(&server, Arc::clone(&rpc_state), caller.clone());
    register_live_preview_rpc_handlers(&server, Arc::clone(&rpc_state), caller.clone());
    register_terminal_handlers_for_caller(&server, Arc::clone(&rpc_state), caller);
    // ComputerService is Local-owner-only; pass non-owner credentials so Relay callers are refused.
    register_computer_handlers(
        &server,
        Arc::clone(&rpc_state),
        PeerCredentials::non_owner(),
    );

    let dispatch_session = session.clone();
    let dispatch_server = Arc::clone(&server);
    let dispatch_state = Arc::clone(&rpc_state);
    let dispatch_relay = Arc::clone(&relay_ctx);
    let dispatch = tokio::spawn(async move {
        while let Some(mux_stream) = dispatch_session.accept_stream().await {
            if is_channel_ping_route(&mux_stream.options().metadata) {
                tokio::spawn(handle_channel_ping_stream(mux_stream));
                continue;
            }
            if let Ok(hdr) = decode_open_header(&mux_stream.options().metadata) {
                if hdr.method == METHOD_TERMINAL_RECORDS {
                    if !dispatch_relay.is_active_trusted(&dispatch_state.access) {
                        mux_stream.reset();
                        continue;
                    }
                    let streams = dispatch_state.streams.clone();
                    let revocation = dispatch_relay.revocation_receiver();
                    let store = dispatch_state.access.store();
                    let enrollment = store
                        .device_enrollment(&dispatch_relay.device_id)
                        .flatten()
                        .unwrap_or(0);
                    let device_name = store
                        .list_devices()
                        .into_iter()
                        .find(|d| d.id == dispatch_relay.device_id)
                        .and_then(|d| d.name);
                    let resume_scope = format!("device:{}:{enrollment}", dispatch_relay.device_id);
                    tokio::spawn(async move {
                        streams
                            .handle_records_stream_scoped(
                                mux_stream,
                                ControlHolder::Device { name: device_name },
                                resume_scope,
                                revocation,
                            )
                            .await;
                    });
                    continue;
                }
                if hdr.method == METHOD_REMOTE_COMPUTER_TARGET_TERMINAL_RECORDS {
                    if !dispatch_relay.is_active_trusted(&dispatch_state.access) {
                        mux_stream.reset();
                        continue;
                    }
                    let streams = dispatch_state.streams.clone();
                    let revocation = dispatch_relay.revocation_receiver();
                    let allow_control = dispatch_state.allow_remote_writes;
                    let store = dispatch_state.access.store();
                    let enrollment = store
                        .device_enrollment(&dispatch_relay.device_id)
                        .flatten()
                        .unwrap_or(0);
                    let resume_scope = format!("device:{}:{enrollment}", dispatch_relay.device_id);
                    tokio::spawn(async move {
                        streams
                            .handle_records_stream_scoped_with_control(
                                mux_stream,
                                ControlHolder::Computer,
                                resume_scope,
                                revocation,
                                allow_control,
                            )
                            .await;
                    });
                    continue;
                }
                if is_runtime_method(&hdr.method)
                    && hdr.method != METHOD_BOTS_OPEN_LIVE_PREVIEW
                    && hdr.method != METHOD_BOTS_WAKE_LIVE_PREVIEW
                {
                    if !dispatch_relay.is_active_trusted(&dispatch_state.access) {
                        tokio::spawn(async move {
                            let trailer = Trailer::error(
                                StatusCode::Unauthenticated,
                                DOMAIN_CODE_SESSION_REQUIRED,
                                "Trusted device session required to call Runtime procedures.",
                            );
                            if !mux_stream.is_cancelled() {
                                let _ = mux_stream.send(encode_trailer_frame(&trailer)).await;
                                mux_stream.close();
                            }
                        });
                        continue;
                    }
                    let runtime = dispatch_state.runtime.clone();
                    tokio::spawn(async move {
                        runtime
                            .forward_rpc_stream(mux_stream, hdr, RELAY_CALLER)
                            .await;
                    });
                    continue;
                }
                let (router, caller, server) = (
                    Arc::clone(&router),
                    Arc::clone(&dispatch_caller),
                    Arc::clone(&dispatch_server),
                );
                tokio::spawn(async move {
                    router.dispatch_stream(mux_stream, &caller, &server).await;
                });
                continue;
            }
            mux_stream.reset();
        }
    });

    let mut active_revocation_rx = revocation_rx_rx.borrow().clone();
    let untrusted_deadline =
        tokio::time::Instant::now() + Duration::from_millis(APPROVAL_LIFETIME_MS as u64);
    let mut logged_out = false;

    loop {
        if active_revocation_rx.as_ref().is_some_and(|rx| *rx.borrow()) {
            session.close("device revoked");
            break;
        }
        let is_trusted_now = active_revocation_rx.is_some();
        tokio::select! {
            _ = session.closed() => break,
            _ = disconnect_rx.wait_for(|&v| v) => {
                session.close("daemon disconnecting channel");
                break;
            }
            _ = logout_rx.wait_for(|&v| v) => {
                logged_out = true;
                break;
            }
            revoked_now = async {
                if let Some(ref mut rx) = active_revocation_rx {
                    rx.wait_for(|&revoked| revoked).await.is_ok()
                } else {
                    std::future::pending::<bool>().await
                }
            }, if active_revocation_rx.is_some() => {
                if revoked_now {
                    session.close("device revoked");
                    break;
                }
                // Watch sender dropped without revoking (e.g. graceful logout); let `logout_rx`
                // flush the Logout response before tearing down the mux session.
                active_revocation_rx = None;
            }
            changed = revocation_rx_rx.changed() => {
                if changed.is_ok() {
                    active_revocation_rx = revocation_rx_rx.borrow().clone();
                }
            }
            _ = tokio::time::sleep_until(untrusted_deadline), if !is_trusted_now => {
                session.close("untrusted channel expired");
                break;
            }
        }
    }

    if logged_out {
        // Allow the Logout unary response frame and trailer to flush before closing;
        // `RelayDeviceContext::logged_out` already rejects all subsequent RPCs synchronously.
        tokio::time::sleep(Duration::from_millis(50)).await;
        session.close("device logged out");
    }

    let _ = early_close_tx.send(true);
    if let Some(handle) = early_task {
        handle.abort();
    }
    dispatch.abort();
    relay_ctx.record_activity(&rpc_state.access);
}

/// Shared mux stream dispatcher for Relay Noise NK sessions and `/api/channel/local` plaintext sessions.
///
/// Uses a dedicated spawned task per stream (never cancelling `MuxStream::recv()` in `tokio::select!`).
pub async fn serve_mux_session(
    session: MuxSession,
    router: Arc<DaemonRouter>,
    peer: PeerCredentials,
    mut disconnect_rx: watch::Receiver<bool>,
) {
    let rpc_state = Arc::clone(router.state());
    let caller_kind = peer.origin.caller_kind();
    let server = Arc::new(RpcServer::new(session.clone()));
    register_conversations_handlers_for_caller(
        &server,
        Arc::clone(&rpc_state),
        SessionCaller::Local(peer.clone()),
    );
    register_environment_handlers(&server, Arc::clone(&rpc_state), peer.clone());
    register_files_handlers(
        &server,
        Arc::clone(&rpc_state),
        SessionCaller::Local(peer.clone()),
    );
    register_layout_handlers(&server, Arc::clone(&rpc_state), peer.clone());
    register_terminal_directory_handlers(&server, Arc::clone(&rpc_state), peer.clone());
    register_terminal_handlers(&server, Arc::clone(&rpc_state), peer.clone());
    register_inbox_handlers(&server, Arc::clone(&rpc_state), peer.clone());
    register_notifications_handlers(
        &server,
        Arc::clone(&rpc_state),
        SessionCaller::Local(peer.clone()),
    );
    register_computer_handlers(&server, Arc::clone(&rpc_state), peer.clone());
    register_remote_computer_handlers(
        &server,
        Arc::clone(&rpc_state),
        SessionCaller::Local(peer.clone()),
    );
    register_remote_computer_target_handlers(
        &server,
        Arc::clone(&rpc_state),
        SessionCaller::Local(peer.clone()),
    );
    register_live_preview_rpc_handlers(
        &server,
        Arc::clone(&rpc_state),
        SessionCaller::Local(peer.clone()),
    );

    let dispatch_session = session.clone();
    let dispatch_server = Arc::clone(&server);
    let dispatch_state = Arc::clone(&rpc_state);
    let dispatch_caller = Arc::new(SessionCaller::Local(peer.clone()));
    let dispatch_peer = peer;
    let dispatch = tokio::spawn(async move {
        while let Some(mux_stream) = dispatch_session.accept_stream().await {
            if is_channel_ping_route(&mux_stream.options().metadata) {
                tokio::spawn(handle_channel_ping_stream(mux_stream));
                continue;
            }
            if let Ok(hdr) = decode_open_header(&mux_stream.options().metadata) {
                if hdr.method == METHOD_TERMINAL_RECORDS {
                    if !dispatch_peer.is_local_owner {
                        mux_stream.reset();
                        continue;
                    }
                    let streams = dispatch_state.streams.clone();
                    tokio::spawn(async move {
                        streams.handle_records_stream(mux_stream).await;
                    });
                    continue;
                }
                if is_runtime_method(&hdr.method)
                    && hdr.method != METHOD_BOTS_OPEN_LIVE_PREVIEW
                    && hdr.method != METHOD_BOTS_WAKE_LIVE_PREVIEW
                {
                    if !dispatch_peer.is_local_owner {
                        tokio::spawn(async move {
                            let trailer = Trailer::error(
                                StatusCode::PermissionDenied,
                                DOMAIN_CODE_PERMISSION_DENIED,
                                "Only the local owner or a trusted device may call Runtime procedures.",
                            );
                            if !mux_stream.is_cancelled() {
                                let _ = mux_stream.send(encode_trailer_frame(&trailer)).await;
                                mux_stream.close();
                            }
                        });
                        continue;
                    }
                    let runtime = dispatch_state.runtime.clone();
                    tokio::spawn(async move {
                        runtime
                            .forward_rpc_stream(mux_stream, hdr, caller_kind)
                            .await;
                    });
                    continue;
                }
                let (router, caller, server) = (
                    Arc::clone(&router),
                    Arc::clone(&dispatch_caller),
                    Arc::clone(&dispatch_server),
                );
                tokio::spawn(async move {
                    router.dispatch_stream(mux_stream, &caller, &server).await;
                });
                continue;
            }
            mux_stream.reset();
        }
    });

    tokio::select! {
        _ = session.closed() => {}
        _ = disconnect_rx.wait_for(|&v| v) => {
            session.close("daemon disconnecting channel");
        }
    }
    dispatch.abort();
}

fn is_channel_ping_route(metadata: &[u8]) -> bool {
    let Ok(route) = serde_json::from_slice::<ChannelRouteMetadata>(metadata) else {
        return false;
    };
    route.path == CHANNEL_PING_PATH && route.method.as_deref().unwrap_or("POST") == "POST"
}

async fn handle_channel_ping_stream(stream: MuxStream) {
    // Dedicated reader task so `stream.recv()` is never dropped mid-flight.
    let read_res = tokio::time::timeout(PING_READ_TIMEOUT, async {
        let first = stream.recv().await?;
        let Some(_body) = first else {
            return Ok::<bool, MuxError>(false);
        };
        let eof = stream.recv().await?;
        Ok(eof.is_none())
    })
    .await;

    let valid = matches!(read_res, Ok(Ok(true)));
    if !valid {
        stream.reset();
        return;
    }
    if stream
        .send(br#"{"status":204,"headers":{}}"#.to_vec())
        .await
        .is_err()
    {
        stream.reset();
        return;
    }
    stream.close();
}

/// Upgrades a loopback HTTP WebSocket request on `/api/channel/local` (subprotocol
/// `sigo-local-channel-v2`) into a plaintext `MuxSession::open_local` supporting `/api/channel/ping`
/// and Local owner Protobuf RPCs (`Hello`, `Status`, `Diagnostics`, `TerminalService`, `ComputerService`).
pub async fn handle_local_channel_upgrade(
    mut stream: TcpStream,
    raw_request: &str,
    expected_host: &str,
    expected_secret: &str,
    router: Arc<DaemonRouter>,
    shutdown: watch::Receiver<bool>,
) -> std::io::Result<()> {
    let mut lines = raw_request.lines();
    let request_line = lines.next().unwrap_or("");
    let target = request_line.split_whitespace().nth(1).unwrap_or("");

    let mut ws_key: Option<String> = None;
    let mut has_protocol = false;
    let mut origin_ok = true;
    let mut authorized = query_token_matches(target, expected_secret);

    for line in lines {
        if line.is_empty() {
            break;
        }
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        let val = value.trim();
        if name.eq_ignore_ascii_case("sec-websocket-key") {
            ws_key = Some(val.to_owned());
        } else if name.eq_ignore_ascii_case("sec-websocket-protocol") {
            if val.split(',').any(|p| p.trim() == LOCAL_CHANNEL_PROTOCOL) {
                has_protocol = true;
            }
        } else if name.eq_ignore_ascii_case("origin") {
            let expected_ip = format!("http://{expected_host}");
            let expected_localhost = expected_host
                .strip_prefix("127.0.0.1:")
                .map(|port| format!("http://localhost:{port}"));
            origin_ok = val == expected_ip || expected_localhost.as_deref() == Some(val);
        } else if name.eq_ignore_ascii_case("authorization") {
            if let Some(token) = val.strip_prefix("Bearer ")
                && constant_time_eq(token.trim().as_bytes(), expected_secret.as_bytes())
            {
                authorized = true;
            }
        } else if name.eq_ignore_ascii_case("cookie") {
            for cookie in val.split(';') {
                if let Some((ck, cv)) = cookie.trim().split_once('=')
                    && (ck == "sigo_local_session" || ck == "sigo_owner")
                    && constant_time_eq(cv.trim().as_bytes(), expected_secret.as_bytes())
                {
                    authorized = true;
                }
            }
        }
    }

    if !origin_ok {
        return write_http_error(&mut stream, "403 Forbidden", b"Invalid Origin.").await;
    }
    if !authorized {
        return write_http_error(
            &mut stream,
            "401 Unauthorized",
            b"Local owner session required.",
        )
        .await;
    }
    let Some(ws_key) = ws_key.filter(|k| !k.is_empty()) else {
        return write_http_error(
            &mut stream,
            "400 Bad Request",
            b"Missing Sec-WebSocket-Key.",
        )
        .await;
    };
    if !has_protocol {
        return write_http_error(
            &mut stream,
            "426 Upgrade Required",
            b"Missing sigo-local-channel-v2 subprotocol.",
        )
        .await;
    }

    let accept = websocket_accept_key(&ws_key);
    let response = format!(
        "HTTP/1.1 101 Switching Protocols\r\n\
         Upgrade: websocket\r\n\
         Connection: Upgrade\r\n\
         Sec-WebSocket-Accept: {accept}\r\n\
         Sec-WebSocket-Protocol: {LOCAL_CHANNEL_PROTOCOL}\r\n\r\n"
    );
    stream.write_all(response.as_bytes()).await?;
    stream.flush().await?;

    let Ok(carrier) = local_ws_carrier(stream) else {
        return Ok(());
    };
    let session =
        MuxSession::open_local(carrier, SessionRole::Responder, SessionOptions::default());
    let local_owner = PeerCredentials::loopback_owner(0);
    serve_mux_session(session, router, local_owner, shutdown).await;
    Ok(())
}

fn query_token_matches(target: &str, expected_secret: &str) -> bool {
    let Some((_, query)) = target.split_once('?') else {
        return false;
    };
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=')
            && k == "token"
            && constant_time_eq(v.as_bytes(), expected_secret.as_bytes())
        {
            return true;
        }
    }
    false
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

async fn write_http_error(
    stream: &mut TcpStream,
    status: &str,
    body: &[u8],
) -> std::io::Result<()> {
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes()).await?;
    stream.write_all(body).await?;
    stream.flush().await
}

/// Pure-Rust RFC 3174 SHA-1 used solely for the RFC 6455 `Sec-WebSocket-Accept` handshake header.
fn websocket_accept_key(client_key: &str) -> String {
    let mut input = Vec::with_capacity(client_key.len() + WS_GUID.len());
    input.extend_from_slice(client_key.as_bytes());
    input.extend_from_slice(WS_GUID.as_bytes());
    let digest = sha1_digest(&input);
    BASE64_STANDARD.encode(digest)
}

fn sha1_digest(data: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    let bit_len = (data.len() as u64) * 8;
    let mut padded = data.to_vec();
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.as_chunks::<64>().0 {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, &word) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDCu32),
                _ => (b ^ c ^ d, 0xCA62C1D6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }

    let mut out = [0u8; 20];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

/// Minimal RFC 6455 binary WebSocket frame carrier for `/api/channel/local` (server-side: masked inbound, unmasked outbound).
fn local_ws_carrier(stream: TcpStream) -> Result<CarrierParts, MuxError> {
    let (mut reader, mut writer) = stream.into_split();
    let closer = CarrierCloser::new();
    let (out_tx, mut out_rx) = mpsc::channel::<Vec<u8>>(64);
    let (in_tx, in_rx) = mpsc::channel::<Vec<u8>>(64);

    // Writer task (server sends unmasked binary/pong/close frames).
    let w_closer = closer.clone();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                maybe = out_rx.recv() => {
                    let Some(frame) = maybe else {
                        break;
                    };
                    if writer.write_all(&frame).await.is_err() || writer.flush().await.is_err() {
                        w_closer.close("local websocket write failed");
                        break;
                    }
                }
                _ = w_closer.closed() => {
                    let _ = writer.write_all(&[0x88, 0x00]).await;
                    let _ = writer.flush().await;
                    break;
                }
            }
        }
    });

    // Reader task (client-to-server frames MUST be masked per RFC 6455 §5.1).
    let r_closer = closer.clone();
    let pong_tx = out_tx.clone();
    tokio::spawn(async move {
        let mut fragmented: Option<Vec<u8>> = None;
        loop {
            let mut hdr = [0u8; 2];
            if reader.read_exact(&mut hdr).await.is_err() {
                r_closer.close("local websocket closed");
                break;
            }
            let fin = (hdr[0] & 0x80) != 0;
            let opcode = hdr[0] & 0x0f;
            let masked = (hdr[1] & 0x80) != 0;
            let len_code = hdr[1] & 0x7f;
            if !masked {
                r_closer.close("unmasked client websocket frame");
                break;
            }
            let payload_len: usize = match len_code {
                0..=125 => usize::from(len_code),
                126 => {
                    let mut ext = [0u8; 2];
                    if reader.read_exact(&mut ext).await.is_err() {
                        r_closer.close("truncated websocket frame length");
                        break;
                    }
                    usize::from(u16::from_be_bytes(ext))
                }
                // 127; the 7-bit mask above leaves no larger value.
                _ => {
                    let mut ext = [0u8; 8];
                    if reader.read_exact(&mut ext).await.is_err() {
                        r_closer.close("truncated websocket frame length");
                        break;
                    }
                    let wide = u64::from_be_bytes(ext);
                    match usize::try_from(wide) {
                        Ok(v) => v,
                        Err(_) => {
                            r_closer.close("websocket frame length overflow");
                            break;
                        }
                    }
                }
            };
            if payload_len > LOCAL_CHANNEL_FRAME_BYTES {
                r_closer.close("local websocket frame exceeds limit");
                break;
            }
            let mut mask = [0u8; 4];
            if reader.read_exact(&mut mask).await.is_err() {
                r_closer.close("truncated websocket mask");
                break;
            }
            let mut payload = vec![0u8; payload_len];
            if reader.read_exact(&mut payload).await.is_err() {
                r_closer.close("truncated websocket payload");
                break;
            }
            for (i, byte) in payload.iter_mut().enumerate() {
                *byte ^= mask[i % 4];
            }

            match opcode {
                0x8 => {
                    r_closer.close("local websocket closed by peer");
                    break;
                }
                0x9 => {
                    let pong = encode_ws_server_frame(0xA, &payload);
                    let _ = pong_tx.try_send(pong);
                }
                0xA => {}
                0x2 => {
                    if fin {
                        if in_tx.send(payload).await.is_err() {
                            break;
                        }
                    } else {
                        fragmented = Some(payload);
                    }
                }
                0x0 => {
                    let Some(ref mut buf) = fragmented else {
                        r_closer.close("unexpected websocket continuation");
                        break;
                    };
                    if buf.len().saturating_add(payload.len()) > LOCAL_CHANNEL_FRAME_BYTES {
                        r_closer.close("local websocket message exceeds limit");
                        break;
                    }
                    buf.extend_from_slice(&payload);
                    if fin {
                        let complete = fragmented.take().unwrap_or_default();
                        if in_tx.send(complete).await.is_err() {
                            break;
                        }
                    }
                }
                _ => {
                    r_closer.close("unsupported websocket opcode");
                    break;
                }
            }
        }
    });

    struct LocalWsSender {
        tx: mpsc::Sender<Vec<u8>>,
        closer: CarrierCloser,
    }
    impl CarrierSender for LocalWsSender {
        fn max_frame_size(&self) -> usize {
            LOCAL_CHANNEL_FRAME_BYTES
        }
        fn send<'a>(&'a mut self, frame: Vec<u8>) -> BoxFuture<'a, Result<(), MuxError>> {
            Box::pin(async move {
                if let Some(reason) = self.closer.closed_reason() {
                    return Err(MuxError::SessionClosed(reason));
                }
                if frame.is_empty() || frame.len() > LOCAL_CHANNEL_FRAME_BYTES {
                    return Err(MuxError::InvalidCarrierFrame);
                }
                let encoded = encode_ws_server_frame(0x2, &frame);
                self.tx.send(encoded).await.map_err(|_| {
                    MuxError::SessionClosed(
                        self.closer
                            .closed_reason()
                            .unwrap_or_else(|| "local websocket closed".to_owned()),
                    )
                })
            })
        }
    }

    struct LocalWsReceiver {
        rx: mpsc::Receiver<Vec<u8>>,
        closer: CarrierCloser,
    }
    impl CarrierReceiver for LocalWsReceiver {
        fn recv<'a>(&'a mut self) -> BoxFuture<'a, Result<Vec<u8>, MuxError>> {
            Box::pin(async move {
                if let Some(reason) = self.closer.closed_reason() {
                    return Err(MuxError::SessionClosed(reason));
                }
                tokio::select! {
                    maybe = self.rx.recv() => maybe.ok_or_else(|| {
                        MuxError::SessionClosed(
                            self.closer
                                .closed_reason()
                                .unwrap_or_else(|| "local websocket closed".to_owned()),
                        )
                    }),
                    reason = self.closer.closed() => Err(MuxError::SessionClosed(reason)),
                }
            })
        }
    }

    CarrierParts::new(
        LOCAL_CHANNEL_FRAME_BYTES,
        Box::new(LocalWsSender {
            tx: out_tx,
            closer: closer.clone(),
        }),
        Box::new(LocalWsReceiver {
            rx: in_rx,
            closer: closer.clone(),
        }),
        closer,
    )
}

fn encode_ws_server_frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 10);
    out.push(0x80 | (opcode & 0x0f));
    if payload.len() < 126 {
        out.push(payload.len() as u8);
    } else if payload.len() <= u16::MAX as usize {
        out.push(126);
        out.extend_from_slice(&(payload.len() as u16).to_be_bytes());
    } else {
        out.push(127);
        out.extend_from_slice(&(payload.len() as u64).to_be_bytes());
    }
    out.extend_from_slice(payload);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    use sigo_channel::carrier::memory_carrier_pair;
    use sigo_channel::crypto::{AwsLcDeviceSigner, DeviceSigner};
    use sigo_channel::handshake::{EnvironmentKey, InitiatorConfig};
    use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
    use sigo_protocol::environment::v1::{
        HelloRequest, HelloResponse, StatusRequest, StatusResponse,
    };
    use sigo_protocol::{
        DOMAIN_CODE_OWNER_ONLY, METHOD_ENVIRONMENT_HELLO, METHOD_ENVIRONMENT_STATUS,
    };
    use sigo_rpc::RpcClient;
    use uuid::Uuid;

    use crate::core_probe::CoreConfig;
    use crate::paths::ensure_private_socket_dir;
    use crate::relay_link::RelayState;
    use crate::rpc_server::DaemonRpcState;
    use crate::streams::TerminalStreamManager;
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

    #[test]
    fn extracts_p256_scalar_from_pkcs8_and_derives_matching_point() {
        let signer = EnvironmentSigner::generate().unwrap();
        let scalar = extract_p256_scalar_from_pkcs8(signer.pkcs8_der().expose_secret()).unwrap();
        let derived = AwsLcCryptoProvider
            .public_point_from_scalar(scalar.expose_secret())
            .unwrap();
        assert_eq!(derived.as_slice(), signer.public_key_bytes());
    }

    #[test]
    fn websocket_accept_key_matches_rfc6455_vector() {
        // RFC 6455 §1.3 test vector
        assert_eq!(
            websocket_accept_key("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }

    #[tokio::test]
    async fn noise_nk_responder_serves_hello_and_ping_and_rejects_untrusted_privileged_rpcs() {
        let state_dir = temp_state_dir("sigo-relay-resp");
        let env_id = Uuid::new_v4().to_string();
        let identity = Arc::new(EnvironmentSigner::generate().unwrap());
        let keys = load_or_rotate_channel_keys(&state_dir, &env_id, &identity).unwrap();

        let core_config = CoreConfig {
            source: sigo_protocol::environment::v1::CoreSourceKind::Scanned,
            sockets: vec![],
        };
        let streams = TerminalStreamManager::new(state_dir.clone(), core_config.clone());
        let agents = crate::agents::projection::AgentProjectionManager::new(
            state_dir.clone(),
            core_config.clone(),
            streams.clone(),
        );
        let marks = crate::agents::inbox_store::InboxMarksStore::new(
            &state_dir,
            env_id.clone(),
            SupervisionRegistry::new(),
        );
        let inbox = crate::agents::inbox_service::InboxService::new(agents.clone(), marks.clone());
        let access_mgr = crate::access::AccessManager::new(state_dir.clone());
        let notifications = crate::notifications::NotificationsManager::new(
            state_dir.clone(),
            agents.clone(),
            marks,
            access_mgr.clone(),
            streams.clone(),
            crate::notifications::handoff::DesktopHandoffTracker::new(
                env_id.clone(),
                agents.clone(),
                streams.clone(),
            ),
        );
        let layout = crate::layout::LayoutManager::new(streams.clone(), agents.clone());
        let terminal_directory = crate::terminal_directory::TerminalDirectoryManager::new(
            streams.clone(),
            layout.clone(),
        );
        let worktree = crate::worktree::WorktreeManager::new(
            state_dir.clone(),
            streams.clone(),
            agents.clone(),
            layout.clone(),
        );
        let rpc_state = Arc::new(DaemonRpcState {
            state_dir: state_dir.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 1,
            started_at_ms: 1000,
            features: vec!["diagnostics".to_owned()],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            core_config,
            relay_state: RelayState::new(),
            supervision: SupervisionRegistry::new(),
            access: access_mgr,
            files: crate::files::FilesManager::new(),
            streams: streams.clone(),
            agents,
            inbox,
            operation_approvals: crate::operation_approvals::OperationApprovals::new(
                state_dir.to_path_buf(),
                streams,
                tokio::sync::watch::channel(false).1,
            ),
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica: crate::workspace_replica::WorkspaceReplicaManager::new(
                state_dir.clone(),
                None,
            ),
            runtime: crate::runtime_supervisor::RuntimeSupervisor::new(
                crate::runtime_supervisor::RuntimeSupervisorConfig::from_env(
                    state_dir.clone(),
                    env_id.clone(),
                ),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes: false,
            claude_home: crate::conversations::rpc::resolve_claude_home(),
        });

        let (client_carrier, server_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        let (disc_tx, disc_rx) = watch::channel(false);
        let responder_task = tokio::spawn(accept_relay_channel(
            server_carrier,
            DaemonRouter::new(Arc::clone(&rpc_state)),
            env_id.clone(),
            Arc::clone(&identity),
            disc_rx,
        ));

        let device = AwsLcDeviceSigner::generate().unwrap();
        let mut init_cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: env_id.clone(),
                public_key: keys.current.static_key.public_key,
            },
            device,
        );
        init_cfg.request_certificate_refresh = true;
        let client_session =
            MuxSession::open_initiator(client_carrier, init_cfg, SessionOptions::default())
                .await
                .unwrap();

        // Reply indicates untrusted because access.sqlite does not list this device yet.
        assert_eq!(client_session.reply(), br#"{"status":"untrusted"}"#);

        // 1. `/api/channel/ping` works on the Noise NK mux session.
        let ping_stream = client_session
            .open_stream(
                StreamOptions::new(StreamPriority::Control)
                    .with_metadata(br#"{"path":"/api/channel/ping"}"#.to_vec()),
            )
            .unwrap();
        ping_stream.send(b"{}".to_vec()).await.unwrap();
        ping_stream.close();
        let ping_reply = ping_stream.recv().await.unwrap().unwrap();
        assert_eq!(ping_reply, br#"{"status":204,"headers":{}}"#);
        assert!(ping_stream.recv().await.unwrap().is_none());

        // 2. `EnvironmentService/Hello` works over Noise NK mux.
        let rpc = RpcClient::new(client_session.clone());
        let hello: HelloResponse = rpc
            .unary(
                METHOD_ENVIRONMENT_HELLO,
                &HelloRequest {
                    protocol_versions: vec![1],
                    app_version: "0.1.0".to_owned(),
                    features: vec!["diagnostics".to_owned()],
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(hello.protocol_version, 1);

        // 3. Privileged RPC (`Status`) is rejected for untrusted device.
        let status_err = rpc
            .unary::<StatusRequest, StatusResponse>(
                METHOD_ENVIRONMENT_STATUS,
                &StatusRequest {},
                Default::default(),
            )
            .await
            .unwrap_err();
        match status_err {
            sigo_rpc::RpcError::Status {
                status,
                domain_code,
                ..
            } => {
                assert_eq!(status, sigo_rpc::StatusCode::PermissionDenied as i32);
                assert_eq!(domain_code, DOMAIN_CODE_OWNER_ONLY);
            }
            other => panic!("expected PermissionDenied, got {other:?}"),
        }

        let _ = disc_tx.send(true);
        let _ = responder_task.await;
        let _ = fs::remove_dir_all(&state_dir);
    }

    #[tokio::test]
    async fn live_revocation_immediately_tears_down_active_relay_session_and_rejects_reconnect() {
        let state_dir = temp_state_dir("sigo-relay-revoke");
        let env_id = Uuid::new_v4().to_string();
        let identity = Arc::new(EnvironmentSigner::generate().unwrap());
        let keys = load_or_rotate_channel_keys(&state_dir, &env_id, &identity).unwrap();
        let access = crate::access::AccessManager::new(state_dir.clone());

        let device = AwsLcDeviceSigner::generate().unwrap();
        let device_id = identify_channel_device(&device.public_key());
        // Pre-trust the device via an AddDevice ticket.
        let (ticket, _) = access.store().issue_ticket().unwrap();
        assert_eq!(
            access.redeem_channel_ticket(&device_id, &ticket, None),
            crate::access::store::TicketRedemptionOutcome::Trusted
        );

        let core_config = CoreConfig {
            source: sigo_protocol::environment::v1::CoreSourceKind::Scanned,
            sockets: vec![],
        };
        let streams = TerminalStreamManager::new(state_dir.clone(), core_config.clone());
        let agents = crate::agents::projection::AgentProjectionManager::new(
            state_dir.clone(),
            core_config.clone(),
            streams.clone(),
        );
        let marks = crate::agents::inbox_store::InboxMarksStore::new(
            &state_dir,
            env_id.clone(),
            SupervisionRegistry::new(),
        );
        let inbox = crate::agents::inbox_service::InboxService::new(agents.clone(), marks.clone());
        let notifications = crate::notifications::NotificationsManager::new(
            state_dir.clone(),
            agents.clone(),
            marks,
            access.clone(),
            streams.clone(),
            crate::notifications::handoff::DesktopHandoffTracker::new(
                env_id.clone(),
                agents.clone(),
                streams.clone(),
            ),
        );
        let layout = crate::layout::LayoutManager::new(streams.clone(), agents.clone());
        let terminal_directory = crate::terminal_directory::TerminalDirectoryManager::new(
            streams.clone(),
            layout.clone(),
        );
        let worktree = crate::worktree::WorktreeManager::new(
            state_dir.clone(),
            streams.clone(),
            agents.clone(),
            layout.clone(),
        );
        let rpc_state = Arc::new(DaemonRpcState {
            state_dir: state_dir.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 1,
            started_at_ms: 1000,
            features: vec!["access".to_owned()],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            core_config,
            relay_state: RelayState::new(),
            supervision: SupervisionRegistry::new(),
            access: access.clone(),
            files: crate::files::FilesManager::new(),
            streams: streams.clone(),
            agents,
            inbox,
            operation_approvals: crate::operation_approvals::OperationApprovals::new(
                state_dir.to_path_buf(),
                streams,
                tokio::sync::watch::channel(false).1,
            ),
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica: crate::workspace_replica::WorkspaceReplicaManager::new(
                state_dir.clone(),
                None,
            ),
            runtime: crate::runtime_supervisor::RuntimeSupervisor::new(
                crate::runtime_supervisor::RuntimeSupervisorConfig::from_env(
                    state_dir.clone(),
                    env_id.clone(),
                ),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes: false,
            claude_home: crate::conversations::rpc::resolve_claude_home(),
        });

        let (client_carrier, server_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        let (disc_tx, disc_rx) = watch::channel(false);
        let responder_task = tokio::spawn(accept_relay_channel(
            server_carrier,
            DaemonRouter::new(Arc::clone(&rpc_state)),
            env_id.clone(),
            Arc::clone(&identity),
            disc_rx.clone(),
        ));

        let mut init_cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: env_id.clone(),
                public_key: keys.current.static_key.public_key,
            },
            device,
        );
        init_cfg.request_certificate_refresh = true;
        let client_session =
            MuxSession::open_initiator(client_carrier, init_cfg, SessionOptions::default())
                .await
                .unwrap();
        assert_eq!(client_session.reply(), br#"{"status":"trusted"}"#);

        // Verify DeviceAccessService/ListDevices works and reports device online, while OwnerAccessService returns owner_only.
        let rpc = RpcClient::new(client_session.clone());
        let listed: sigo_protocol::access::v1::ListDevicesResponse = rpc
            .unary(
                sigo_protocol::METHOD_DEVICE_ACCESS_LIST_DEVICES,
                &sigo_protocol::access::v1::ListDevicesRequest {},
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(listed.current_device_id, device_id);
        assert_eq!(listed.devices.len(), 1);
        assert!(listed.devices[0].online);

        let owner_err = rpc
            .unary::<
                sigo_protocol::access::v1::ListOwnerDevicesRequest,
                sigo_protocol::access::v1::ListOwnerDevicesResponse,
            >(
                sigo_protocol::METHOD_OWNER_ACCESS_LIST_DEVICES,
                &sigo_protocol::access::v1::ListOwnerDevicesRequest {},
                Default::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            owner_err,
            sigo_rpc::RpcError::Status { domain_code, .. }
            if domain_code == DOMAIN_CODE_OWNER_ONLY
        ));

        // Revoking the device immediately tears down the live mux session!
        assert!(access.revoke_known_device(&device_id).unwrap());
        tokio::time::timeout(Duration::from_secs(1), client_session.closed())
            .await
            .expect("active Noise NK session must close immediately on revocation");
        let _ = tokio::time::timeout(Duration::from_secs(1), responder_task)
            .await
            .expect("responder task must exit immediately on revocation");

        let _ = disc_tx.send(true);
        let _ = fs::remove_dir_all(&state_dir);
    }

    #[tokio::test]
    async fn serve_mux_session_exposes_owner_access_and_rejects_device_access() {
        let state_dir = temp_state_dir("sigo-local-mux-access");
        let env_id = Uuid::new_v4().to_string();
        let access = crate::access::AccessManager::new(state_dir.clone());
        let core_config = CoreConfig {
            source: sigo_protocol::environment::v1::CoreSourceKind::Scanned,
            sockets: vec![],
        };
        let streams = TerminalStreamManager::new(state_dir.clone(), core_config.clone());
        let agents = crate::agents::projection::AgentProjectionManager::new(
            state_dir.clone(),
            core_config.clone(),
            streams.clone(),
        );
        let marks = crate::agents::inbox_store::InboxMarksStore::new(
            &state_dir,
            env_id.clone(),
            SupervisionRegistry::new(),
        );
        let inbox = crate::agents::inbox_service::InboxService::new(agents.clone(), marks.clone());
        let notifications = crate::notifications::NotificationsManager::new(
            state_dir.clone(),
            agents.clone(),
            marks,
            access.clone(),
            streams.clone(),
            crate::notifications::handoff::DesktopHandoffTracker::new(
                env_id.clone(),
                agents.clone(),
                streams.clone(),
            ),
        );
        let layout = crate::layout::LayoutManager::new(streams.clone(), agents.clone());
        let terminal_directory = crate::terminal_directory::TerminalDirectoryManager::new(
            streams.clone(),
            layout.clone(),
        );
        let worktree = crate::worktree::WorktreeManager::new(
            state_dir.clone(),
            streams.clone(),
            agents.clone(),
            layout.clone(),
        );
        let rpc_state = Arc::new(DaemonRpcState {
            state_dir: state_dir.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 1,
            started_at_ms: 1000,
            features: vec!["access".to_owned()],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            core_config,
            relay_state: RelayState::new(),
            supervision: SupervisionRegistry::new(),
            access: access.clone(),
            files: crate::files::FilesManager::new(),
            streams: streams.clone(),
            agents,
            inbox,
            operation_approvals: crate::operation_approvals::OperationApprovals::new(
                state_dir.to_path_buf(),
                streams,
                tokio::sync::watch::channel(false).1,
            ),
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica: crate::workspace_replica::WorkspaceReplicaManager::new(
                state_dir.clone(),
                None,
            ),
            runtime: crate::runtime_supervisor::RuntimeSupervisor::new(
                crate::runtime_supervisor::RuntimeSupervisorConfig::from_env(
                    state_dir.clone(),
                    env_id,
                ),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes: false,
            claude_home: crate::conversations::rpc::resolve_claude_home(),
        });

        let (client_carrier, server_carrier) = memory_carrier_pair(LOCAL_CHANNEL_FRAME_BYTES);
        let (disc_tx, disc_rx) = watch::channel(false);
        let server_session = MuxSession::open_local(
            server_carrier,
            SessionRole::Responder,
            SessionOptions::default(),
        );
        let client_session = MuxSession::open_local(
            client_carrier,
            SessionRole::Initiator,
            SessionOptions::default(),
        );
        let owner_peer = PeerCredentials::loopback_owner(0);
        let server_task = tokio::spawn(serve_mux_session(
            server_session,
            DaemonRouter::new(Arc::clone(&rpc_state)),
            owner_peer,
            disc_rx,
        ));

        let rpc = RpcClient::new(client_session.clone());
        let listed: sigo_protocol::access::v1::ListOwnerDevicesResponse = rpc
            .unary(
                sigo_protocol::METHOD_OWNER_ACCESS_LIST_DEVICES,
                &sigo_protocol::access::v1::ListOwnerDevicesRequest {},
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(listed.policy, "trust");

        let set_policy: sigo_protocol::access::v1::SetOwnerPolicyResponse = rpc
            .unary(
                sigo_protocol::METHOD_OWNER_ACCESS_SET_POLICY,
                &sigo_protocol::access::v1::SetOwnerPolicyRequest {
                    policy: "approve".to_owned(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(set_policy.policy, "approve");

        let device_err = rpc
            .unary::<
                sigo_protocol::access::v1::ListDevicesRequest,
                sigo_protocol::access::v1::ListDevicesResponse,
            >(
                sigo_protocol::METHOD_DEVICE_ACCESS_LIST_DEVICES,
                &sigo_protocol::access::v1::ListDevicesRequest {},
                Default::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            device_err,
            sigo_rpc::RpcError::Status {
                status,
                domain_code,
                ..
            } if status == sigo_rpc::StatusCode::PermissionDenied as i32
                && domain_code == sigo_protocol::DOMAIN_CODE_DEVICE_ONLY
        ));

        let _ = disc_tx.send(true);
        let _ = server_task.await;
        let _ = fs::remove_dir_all(&state_dir);
    }

    #[test]
    fn parses_early_inbox_cursor_from_topic_or_resume_payloads() {
        assert!(parse_early_inbox_cursor(b"{}").is_none());
        assert_eq!(
            parse_early_inbox_cursor(br#"{"cursor":{"generation":"gen-1","seq":7}}"#),
            Some(InboxCursor {
                id: "gen-1".to_owned(),
                seq: 7
            })
        );
        assert_eq!(
            parse_early_inbox_cursor(br#"{"resume":{"cursor":{"id":"gen-2","seq":3}}}"#),
            Some(InboxCursor {
                id: "gen-2".to_owned(),
                seq: 3
            })
        );
        assert!(parse_early_inbox_cursor(br#"{"cursor":{"generation":"","seq":1}}"#).is_none());
        assert!(
            parse_early_inbox_cursor(br#"{"cursor":{"generation":"gen-1","seq":0}}"#).is_none()
        );
    }

    #[tokio::test]
    async fn trusted_device_receives_early_inbox_stream_id_2_and_untrusted_receives_none() {
        let state_dir = temp_state_dir("sigo-relay-early-inbox");
        let env_id = Uuid::new_v4().to_string();
        let identity = Arc::new(EnvironmentSigner::generate().unwrap());
        let keys = load_or_rotate_channel_keys(&state_dir, &env_id, &identity).unwrap();
        let access = crate::access::AccessManager::new(state_dir.clone());

        let trusted_device = AwsLcDeviceSigner::generate().unwrap();
        let trusted_id = identify_channel_device(&trusted_device.public_key());
        let (ticket, _) = access.store().issue_ticket().unwrap();
        assert_eq!(
            access.redeem_channel_ticket(&trusted_id, &ticket, None),
            crate::access::store::TicketRedemptionOutcome::Trusted
        );

        let core_config = CoreConfig {
            source: sigo_protocol::environment::v1::CoreSourceKind::Explicit,
            sockets: vec![],
        };
        let streams = TerminalStreamManager::new(state_dir.clone(), core_config.clone());
        let agents = crate::agents::projection::AgentProjectionManager::new(
            state_dir.clone(),
            core_config.clone(),
            streams.clone(),
        );
        let marks = crate::agents::inbox_store::InboxMarksStore::new(
            &state_dir,
            env_id.clone(),
            SupervisionRegistry::new(),
        );
        let inbox = crate::agents::inbox_service::InboxService::new(agents.clone(), marks.clone());
        let notifications = crate::notifications::NotificationsManager::new(
            state_dir.clone(),
            agents.clone(),
            marks,
            access.clone(),
            streams.clone(),
            crate::notifications::handoff::DesktopHandoffTracker::new(
                env_id.clone(),
                agents.clone(),
                streams.clone(),
            ),
        );
        let layout = crate::layout::LayoutManager::new(streams.clone(), agents.clone());
        let terminal_directory = crate::terminal_directory::TerminalDirectoryManager::new(
            streams.clone(),
            layout.clone(),
        );
        let worktree = crate::worktree::WorktreeManager::new(
            state_dir.clone(),
            streams.clone(),
            agents.clone(),
            layout.clone(),
        );
        let rpc_state = Arc::new(DaemonRpcState {
            state_dir: state_dir.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 1,
            started_at_ms: 1000,
            features: vec!["access".to_owned()],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            core_config,
            relay_state: RelayState::new(),
            supervision: SupervisionRegistry::new(),
            access: access.clone(),
            files: crate::files::FilesManager::new(),
            streams: streams.clone(),
            agents,
            inbox,
            operation_approvals: crate::operation_approvals::OperationApprovals::new(
                state_dir.to_path_buf(),
                streams,
                tokio::sync::watch::channel(false).1,
            ),
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica: crate::workspace_replica::WorkspaceReplicaManager::new(
                state_dir.clone(),
                None,
            ),
            runtime: crate::runtime_supervisor::RuntimeSupervisor::new(
                crate::runtime_supervisor::RuntimeSupervisorConfig::from_env(
                    state_dir.clone(),
                    env_id.clone(),
                ),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes: false,
            claude_home: crate::conversations::rpc::resolve_claude_home(),
        });

        // 1. Trusted device sends Flight 1 early inbox subscribe -> immediately receives even stream ID 2.
        let (client_carrier, server_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        let (disc_tx, disc_rx) = watch::channel(false);
        let responder_task = tokio::spawn(accept_relay_channel(
            server_carrier,
            DaemonRouter::new(Arc::clone(&rpc_state)),
            env_id.clone(),
            Arc::clone(&identity),
            disc_rx,
        ));

        let mut init_cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: env_id.clone(),
                public_key: keys.current.static_key.public_key,
            },
            trusted_device,
        );
        init_cfg.request_certificate_refresh = true;
        init_cfg.early_data = Some(sigo_channel::handshake::EarlyIntent {
            operation: EARLY_INBOX_TOPIC_PATH.to_owned(),
            payload: br#"{}"#.to_vec(),
        });
        let client_session =
            MuxSession::open_initiator(client_carrier, init_cfg, SessionOptions::default())
                .await
                .unwrap();
        assert_eq!(client_session.reply(), br#"{"status":"trusted"}"#);

        let rpc = RpcClient::new(client_session.clone());
        let early_stream = tokio::time::timeout(Duration::from_secs(3), rpc.accept_server_stream())
            .await
            .expect("trusted device must receive early inbox push stream")
            .expect("early stream must exist");
        assert_eq!(early_stream.stream_id(), 2);
        assert_eq!(early_stream.header().method, METHOD_INBOX_STREAM);
        assert_eq!(early_stream.header().trace_id, "early-subscribe");

        let _ = disc_tx.send(true);
        let _ = responder_task.await;

        // 2. Untrusted device sending the same Flight 1 early intent MUST NOT receive any server stream.
        let untrusted_device = AwsLcDeviceSigner::generate().unwrap();
        let (u_client_carrier, u_server_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        let (u_disc_tx, u_disc_rx) = watch::channel(false);
        let u_responder = tokio::spawn(accept_relay_channel(
            u_server_carrier,
            DaemonRouter::new(Arc::clone(&rpc_state)),
            env_id.clone(),
            Arc::clone(&identity),
            u_disc_rx,
        ));
        let mut u_cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: env_id,
                public_key: keys.current.static_key.public_key,
            },
            untrusted_device,
        );
        u_cfg.request_certificate_refresh = true;
        u_cfg.early_data = Some(sigo_channel::handshake::EarlyIntent {
            operation: EARLY_INBOX_TOPIC_PATH.to_owned(),
            payload: br#"{}"#.to_vec(),
        });
        let u_session =
            MuxSession::open_initiator(u_client_carrier, u_cfg, SessionOptions::default())
                .await
                .unwrap();
        assert_eq!(u_session.reply(), br#"{"status":"untrusted"}"#);
        let u_rpc = RpcClient::new(u_session);
        let no_stream =
            tokio::time::timeout(Duration::from_millis(200), u_rpc.accept_server_stream()).await;
        assert!(
            no_stream.is_err(),
            "untrusted device must never receive an early inbox stream"
        );

        let _ = u_disc_tx.send(true);
        let _ = u_responder.await;
        let _ = fs::remove_dir_all(&state_dir);
    }
}
