//! Relay v2 Noise NK + mux responder and `/api/channel/local` loopback channel handler (ADR-0072).
//!
//! All `aws-lc-rs` crypto operations live in this module and are invoked lazily only when a
//! Computer is linked and serving Relay tunnels — never on local daemon startup or `hello`.

use sigo_types::secret::SecretKey32;
use std::fmt::Write as _;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use prost::Message as _;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use sigo_channel::carrier::{CarrierCloser, CarrierParts, CarrierReceiver, CarrierSender};
use sigo_channel::crypto::{AwsLcCryptoProvider, CryptoProvider};
use sigo_channel::error::{HandshakeError, MuxError};
use sigo_channel::handshake::{
    DeviceAdmission, KeySelection, PeerAdmission, ResponderConfig, ResponderKeySelector,
    StaticEnvironmentKey,
};
use sigo_channel::limits::POINT_SIZE;
use sigo_channel::session::{KeepaliveConfig, MuxSession, SessionOptions};
use sigo_host_core::{EnvironmentStore, EnvironmentStoreError};
use sigo_protocol::terminals::v1::{InboxCursor, StreamInboxRequest, inbox_service};
use sigo_rpc::decode_open_header;
use sigo_service_client::relay::{
    RELAY_V2_MAX_FRAME, RelayDataChannel, RelayDataCloser, RelayDataReceiver, RelayDataSender,
};
use sigo_service_client::signing::{ChannelKeyCertificate, EnvironmentSigner, random_token_b64u};
use sigo_types::BoxFuture;
use sigo_types::id::DeviceId;
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use sigo_access::{
    APPROVAL_LIFETIME_MS, DeviceTrust, RelayDeviceContext, SessionAttachment, SessionCaller,
    is_valid_token,
};

#[cfg(test)]
use crate::peer::PeerCredentials;
use crate::rpc_router::DaemonRouter;

#[cfg(test)]
pub(crate) const LOCAL_CHANNEL_FRAME_BYTES: usize = 65_536;

/// ASN.1 DER SubjectPublicKeyInfo header for an uncompressed 65-byte P-256 public point.
const P256_SPKI_HEADER: [u8; 26] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
    0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];

/// Loaded static P-256 channel key pair and its Environment-signed certificate.
#[derive(Debug, Clone)]
pub(crate) struct EnvironmentChannelKey {
    pub static_key: StaticEnvironmentKey,
    pub certificate: ChannelKeyCertificate,
}

/// Active current (and optional previous) certified channel keys for Noise NK responder termination.
#[derive(Debug, Clone)]
pub(crate) struct ChannelKeySet {
    pub current: EnvironmentChannelKey,
    pub previous: Option<EnvironmentChannelKey>,
}

/// Computes the canonical 64-char hex device fingerprint matching TS `identifyChannelDevice`
/// (`SHA-256(SPKI_DER(point))`).
pub(crate) fn identify_channel_device(point: &[u8; POINT_SIZE]) -> String {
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

/// Why this Computer's channel keys could not be loaded or rotated.
#[derive(Debug, thiserror::Error)]
pub(crate) enum ChannelKeyError {
    #[error(transparent)]
    Store(#[from] EnvironmentStoreError),

    /// The stored private key is not a P-256 PKCS#8 document.
    #[error("{0}")]
    Pkcs8(&'static str),

    #[error("invalid channel key base64url: {0}")]
    PublicKeyEncoding(#[source] base64::DecodeError),

    #[error("channel public key must be 65 bytes")]
    PublicKeyLength,

    #[error("failed to derive channel public key: {0}")]
    DerivePublicKey(#[source] HandshakeError),

    #[error("channel private scalar does not match certificate public key")]
    KeyMismatch,
}

/// Extracts the 32-byte big-endian P-256 private scalar from RFC 5958 PKCS#8 DER
/// (compatible with both `aws-lc-rs` and Node WebCrypto PKCS#8 exports).
pub(crate) fn extract_p256_scalar_from_pkcs8(
    pkcs8_der: &[u8],
) -> Result<SecretKey32, ChannelKeyError> {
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
        // Left-pad: the checks above bound `scalar_bytes` to 1..=32 bytes.
        let start = scalar.len().saturating_sub(scalar_bytes.len());
        for (slot, &byte) in scalar.iter_mut().skip(start).zip(scalar_bytes) {
            *slot = byte;
        }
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
        let unsupported = ChannelKeyError::Pkcs8("unsupported DER length encoding");
        if num_bytes == 0 || num_bytes > 4 {
            return Err(unsupported);
        }
        let (len_bytes, rest) = rest.split_at_checked(num_bytes).ok_or(unsupported)?;
        let mut len = 0usize;
        for &b in len_bytes {
            len = (len << 8) | usize::from(b);
        }
        (len, rest)
    };
    let (value, rest) = rest
        .split_at_checked(len)
        .ok_or(ChannelKeyError::Pkcs8("truncated DER value"))?;
    Ok((tag, value, rest))
}

fn restore_channel_key(
    environment_id: &str,
    secret_pkcs8: &[u8],
    certificate: ChannelKeyCertificate,
) -> Result<EnvironmentChannelKey, ChannelKeyError> {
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
pub(crate) async fn load_or_rotate_channel_keys(
    state_dir: &Path,
    environment_id: &str,
    identity: &EnvironmentSigner,
) -> Result<ChannelKeySet, ChannelKeyError> {
    let pair = EnvironmentStore::new(state_dir)
        .load_or_rotate_channel_keys(environment_id, identity)
        .await?;
    let current = restore_channel_key(
        environment_id,
        pair.current.secret.expose_secret(),
        pair.current.certificate,
    )?;
    let previous = pair.previous.and_then(|row| {
        restore_channel_key(environment_id, row.secret.expose_secret(), row.certificate).ok()
    });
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

    fn send(&mut self, frame: Vec<u8>) -> BoxFuture<'_, Result<(), MuxError>> {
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
    fn recv(&mut self) -> BoxFuture<'_, Result<Vec<u8>, MuxError>> {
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
pub(crate) fn relay_data_channel_to_carrier(
    channel: RelayDataChannel,
) -> Result<CarrierParts, MuxError> {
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
struct EnrollmentIntentPayload {
    commitment: String,
}

const CHANNEL_ENROLLMENT_INTENT: &str = "access.enroll";

/// Decodes an early `StreamInbox` request and returns its usable resume cursor, if any.
fn decode_early_inbox_request(payload: &[u8]) -> Result<Option<InboxCursor>, prost::DecodeError> {
    let req = StreamInboxRequest::decode(payload)?;
    Ok(req
        .resume_cursor
        .filter(|cursor| !cursor.id.is_empty() && cursor.seq > 0))
}

/// Terminates one Noise NK + mux Secure channel responder session over a Relay carrier.
///
/// Supports:
/// - `0x02` certified channel-key selection & refresh certificate replies;
/// - Device trust classification against `access.sqlite` (`trusted`, `untrusted`, `revoked`);
/// - Flight 1 `access.enroll` commitment/challenge negotiation for BootstrapGrant enrollment;
/// - Flight 1 `InboxService/StreamInbox` early subscribe with Protobuf `StreamInboxRequest` payload;
/// - Immediate session and stream teardown via `AccessRevocationWatch` when a device is revoked;
/// - Protobuf RPC streams (`EnvironmentService/{Hello,Ping}`, `DeviceAccessService/*`,
///   `OwnerAccessService/*` [rejected `owner_only`], `EnvironmentStreamService/StreamEnvironment`,
///   `WorkbenchService/GetCatalog`, and Runtime services for trusted devices).
#[cfg(test)]
pub(crate) async fn accept_relay_channel(
    carrier: CarrierParts,
    router: Arc<DaemonRouter>,
    environment_id: String,
    identity: Arc<EnvironmentSigner>,
    mut disconnect_rx: watch::Receiver<bool>,
) {
    let session_token = CancellationToken::new();
    let mut accept = std::pin::pin!(accept_relay_channel_with_token(
        carrier,
        router,
        environment_id,
        identity,
        session_token.clone(),
    ));
    let mut disconnect_forwarded = false;
    loop {
        tokio::select! {
            () = &mut accept => break,
            _ = disconnect_rx.wait_for(|&v| v), if !disconnect_forwarded => {
                disconnect_forwarded = true;
                session_token.cancel();
            }
        }
    }
}

/// Terminates one Noise NK + mux Secure channel responder session over a Relay carrier bound to
/// `session_token` (`daemon_token -> relay_subsystem_token -> session_token -> rpc_call_token`).
///
/// Device revocation cancels `session_token` immediately so every active RPC call and early-push
/// stream on this session terminates cleanly and drains its [`TaskTracker`] before exit.
pub(crate) async fn accept_relay_channel_with_token(
    carrier: CarrierParts,
    router: Arc<DaemonRouter>,
    environment_id: String,
    identity: Arc<EnvironmentSigner>,
    session_token: CancellationToken,
) {
    let rpc_state = Arc::clone(router.host());
    let key_set =
        match load_or_rotate_channel_keys(&rpc_state.state_dir, &environment_id, &identity).await {
            Ok(set) => set,
            Err(err) => {
                tracing::warn!(error = %err, "failed to load channel keys for Relay responder");
                carrier.closer.close("channel key unavailable");
                return;
            }
        };

    let Ok(current_cert_json) = serde_json::to_vec(&key_set.current.certificate) else {
        carrier.closer.close("channel certificate encode error");
        return;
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
        let Ok(device_id) = DeviceId::try_from(identify_channel_device(pub_key)) else {
            return DeviceAdmission::Untrusted;
        };
        match verify_access.check_device_trust(&device_id) {
            DeviceTrust::Trusted => DeviceAdmission::Trusted,
            DeviceTrust::Revoked => {
                verify_revoked.store(true, Ordering::SeqCst);
                DeviceAdmission::Untrusted
            }
            DeviceTrust::Untrusted => DeviceAdmission::Untrusted,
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
                && early.operation == inbox_service::methods::STREAM_INBOX
                && let Ok(cursor) = decode_early_inbox_request(&early.payload)
            {
                *reply_early_inbox.lock_unpoisoned() = Some(cursor);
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
        biased;
        () = session_token.cancelled() => return,
        res = MuxSession::accept_responder(carrier, config, options) => match res {
            Ok(session) => session,
            Err(err) => {
                tracing::debug!(error = %err, "Relay Noise NK responder handshake ended");
                return;
            }
        },
    };

    if known_revoked.load(Ordering::SeqCst) {
        let _ = tokio::select! {
            biased;
            () = session_token.cancelled() => false,
            res = session.authenticated() => res.is_ok(),
        };
        session_token.cancel();
        session.close("device revoked");
        return;
    }

    let Some(peer_device) = session.peer_device() else {
        session_token.cancel();
        session.close("missing peer device");
        return;
    };
    let Ok(device_id) = DeviceId::try_from(identify_channel_device(&peer_device.public_key)) else {
        session_token.cancel();
        session.close("invalid device id");
        return;
    };
    let initial_watch = if peer_device.admission == PeerAdmission::Trusted {
        let watch = rpc_state.access.watch_device_async(&device_id).await;
        let enrollment = rpc_state.access.device_enrollment(&device_id).await;
        if let (Ok(watch), Some(added_at)) = (watch, enrollment)
            && !watch.is_revoked()
        {
            Some((watch, added_at))
        } else {
            session_token.cancel();
            session.close("device revoked");
            return;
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
    let scope = match rpc_state.explainer_outbox() {
        Some(outbox) => outbox.scope().await,
        None => None,
    };
    relay_ctx.set_session_attachment(scope.map(SessionAttachment::new));

    let session_tracker = TaskTracker::new();
    if peer_device.admission == PeerAdmission::Trusted
        && relay_ctx.is_active_trusted(&rpc_state.access)
        && let Some(resume_cursor) = early_inbox_intent.lock_unpoisoned().take()
    {
        // ADR-0066: push initial Inbox snapshot/resume on server-initiated even stream ID 2
        // immediately after Flight 2 (before waiting for initiator AUTH_ACK).
        let _ = rpc_state.inbox.spawn_early_subscribe_with_cursor(
            &session,
            resume_cursor,
            &session_tracker,
            session_token.clone(),
            true,
            true,
        );
    }

    let mut pre_auth_rev_rx = relay_ctx.revocation_receiver();
    let auth_ok = tokio::select! {
        biased;
        () = session_token.cancelled() => {
            session.close("relay disconnected");
            false
        }
        () = async {
            if let Some(ref mut rx) = pre_auth_rev_rx {
                let _ = rx.wait_for(|&revoked| revoked).await;
            } else {
                std::future::pending::<()>().await;
            }
        }, if pre_auth_rev_rx.is_some() => {
            session_token.cancel();
            session.close("device revoked");
            false
        }
        res = session.authenticated() => res.is_ok(),
    };
    if !auth_ok {
        session_token.cancel();
        session_tracker.close();
        session_tracker.wait().await;
        return;
    }

    relay_ctx.record_activity(&rpc_state.access);

    serve_relay_mux_session(
        session,
        router,
        relay_ctx,
        logout_rx,
        revocation_rx_rx,
        session_token,
        session_tracker,
    )
    .await;
}

/// Time for the last reply and its trailer to leave before the session closes.
const REPLY_FLUSH: Duration = Duration::from_millis(50);

/// Runs the Relay Noise NK mux stream dispatcher with strict `SessionCaller::Relay` isolation,
/// `session_token -> rpc_call_token` cancellation, and live `AccessRevocationWatch` linkage.
async fn serve_relay_mux_session(
    session: MuxSession,
    router: Arc<DaemonRouter>,
    relay_ctx: Arc<RelayDeviceContext>,
    mut logout_rx: watch::Receiver<bool>,
    mut revocation_rx_rx: watch::Receiver<Option<watch::Receiver<bool>>>,
    session_token: CancellationToken,
    session_tracker: TaskTracker,
) {
    let rpc_state = Arc::clone(router.host());
    let dispatch_caller = Arc::new(SessionCaller::Relay(Arc::clone(&relay_ctx)));

    let mut active_revocation_rx = revocation_rx_rx.borrow().clone();
    let untrusted_deadline =
        tokio::time::Instant::now() + Duration::from_millis(APPROVAL_LIFETIME_MS as u64);
    let mut logged_out = false;
    let mut close_reason: Option<&'static str> = None;

    loop {
        if active_revocation_rx.as_ref().is_some_and(|rx| *rx.borrow()) {
            session_token.cancel();
            close_reason = Some("device revoked");
            break;
        }
        let is_trusted_now = active_revocation_rx.is_some();
        tokio::select! {
            biased;
            () = session_token.cancelled() => {
                close_reason = Some("daemon disconnecting channel");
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
                    session_token.cancel();
                    close_reason = Some("device revoked");
                    break;
                }
                // Watch sender dropped without revoking (e.g. graceful logout); let `logout_rx`
                // flush the Logout response before tearing down the mux session.
                active_revocation_rx = None;
            }
            _ = logout_rx.wait_for(|&v| v) => {
                logged_out = true;
                break;
            }
            _ = session.closed() => break,
            changed = revocation_rx_rx.changed() => {
                if changed.is_ok() {
                    active_revocation_rx.clone_from(&revocation_rx_rx.borrow());
                }
            }
            () = tokio::time::sleep_until(untrusted_deadline), if !is_trusted_now => {
                session_token.cancel();
                close_reason = Some("untrusted channel expired");
                break;
            }
            accepted = session.accept_stream() => {
                let Some(mux_stream) = accepted else {
                    break;
                };
                if decode_open_header(&mux_stream.options().metadata).is_ok() {
                    let (router, caller, call_parent) = (
                        Arc::clone(&router),
                        Arc::clone(&dispatch_caller),
                        session_token.clone(),
                    );
                    session_tracker.spawn(async move {
                        router
                            .dispatch_stream_with_token(mux_stream, &caller, &call_parent)
                            .await;
                    });
                } else {
                    mux_stream.reset();
                }
            }
        }
    }

    if logged_out {
        // Allow the Logout unary response frame and trailer to flush before closing;
        // `RelayDeviceContext::logged_out` already rejects all subsequent RPCs synchronously.
        tokio::time::sleep(REPLY_FLUSH).await;
        session_token.cancel();
        session.close("device logged out");
        session_tracker.close();
        session_tracker.wait().await;
    } else if close_reason == Some("device revoked") {
        // Give active RPC/raw-stream handlers a brief window to emit `device_revoked` /
        // `AccessRevoked` before closing the outer mux session, then drain the tracker fully.
        session_token.cancel();
        session_tracker.close();
        let _ = tokio::time::timeout(Duration::from_millis(250), session_tracker.wait()).await;
        // A device that ends its own trust (sign-out) must still receive the reply.
        tokio::time::sleep(REPLY_FLUSH).await;
        session.close("device revoked");
        session_tracker.wait().await;
    } else {
        session_token.cancel();
        if let Some(reason) = close_reason {
            session.close(reason);
        }
        session_tracker.close();
        session_tracker.wait().await;
    }

    relay_ctx.record_activity(&rpc_state.access);
}

/// Shared mux stream dispatcher for Relay Noise NK sessions and `/api/channel/local` plaintext sessions.
///
/// Uses a dedicated tracked task per stream (never cancelling `MuxStream::recv()` in `tokio::select!`).
#[cfg(test)]
pub(crate) async fn serve_mux_session(
    session: MuxSession,
    router: Arc<DaemonRouter>,
    peer: PeerCredentials,
    mut disconnect_rx: watch::Receiver<bool>,
) {
    let session_token = CancellationToken::new();
    let mut serve = std::pin::pin!(serve_mux_session_with_token(
        session,
        router,
        peer,
        session_token.clone(),
    ));
    let mut disconnect_forwarded = false;
    loop {
        tokio::select! {
            () = &mut serve => break,
            _ = disconnect_rx.wait_for(|&v| v), if !disconnect_forwarded => {
                disconnect_forwarded = true;
                session_token.cancel();
            }
        }
    }
}

/// Variant of [`serve_mux_session`] bound to `session_token` (`subsystem_token -> session_token ->
/// rpc_call_token`) running every stream inside an owned [`TaskTracker`].
#[cfg(test)]
pub(crate) async fn serve_mux_session_with_token(
    session: MuxSession,
    router: Arc<DaemonRouter>,
    peer: PeerCredentials,
    session_token: CancellationToken,
) {
    let dispatch_caller = Arc::new(SessionCaller::Local(peer));
    let session_tracker = TaskTracker::new();
    let mut cancelled_by_token = false;

    loop {
        tokio::select! {
            biased;
            () = session_token.cancelled() => {
                cancelled_by_token = true;
                break;
            }
            _ = session.closed() => break,
            accepted = session.accept_stream() => {
                let Some(mux_stream) = accepted else {
                    break;
                };
                if decode_open_header(&mux_stream.options().metadata).is_ok() {
                    let (router, caller, call_parent) = (
                        Arc::clone(&router),
                        Arc::clone(&dispatch_caller),
                        session_token.clone(),
                    );
                    session_tracker.spawn(async move {
                        router
                            .dispatch_stream_with_token(mux_stream, &caller, &call_parent)
                            .await;
                    });
                } else {
                    mux_stream.reset();
                }
            }
        }
    }

    session_token.cancel();
    if cancelled_by_token {
        session.close("daemon disconnecting channel");
    }
    session_tracker.close();
    session_tracker.wait().await;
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
    use sigo_channel::session::SessionRole;
    use sigo_protocol::access::v1::{
        RedeemAddDeviceCodeRequest, RedeemAddDeviceCodeResponse, device_access_service,
        owner_access_service,
    };
    use sigo_protocol::environment::v1::{
        HelloRequest, HelloResponse, PingRequest, PingResponse, StatusRequest, StatusResponse,
        environment_service,
    };
    use sigo_rpc::{RpcCallOptions, RpcClient};
    use sigo_types::error::codes;
    use uuid::Uuid;

    use crate::access_ports::daemon_access;
    use crate::core_probe::CoreConfig;
    use crate::relay_link::RelayState;
    use crate::rpc_router::{DaemonRouter, DaemonWiring};
    use crate::streams::TerminalStreamManager;
    use sigo_access::{AccessPolicy, Config, DeviceId, OfflineAccess};
    use sigo_host_core::{SupervisionRegistry, ensure_private_socket_dir};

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

    #[tokio::test]
    async fn noise_nk_responder_serves_hello_and_ping_and_rejects_untrusted_privileged_rpcs() {
        let state_dir = temp_state_dir("sigo-relay-resp");
        let env_id = Uuid::new_v4().to_string();
        let identity = Arc::new(EnvironmentSigner::generate().unwrap());
        let keys = load_or_rotate_channel_keys(&state_dir, &env_id, &identity)
            .await
            .unwrap();

        let core_config = CoreConfig {
            source: sigo_protocol::environment::v1::CoreSourceKind::Scanned,
            sockets: vec![],
        };
        let streams = TerminalStreamManager::new(state_dir.clone(), core_config.clone());
        let access_mgr = daemon_access(state_dir.clone());
        let inbox_stack = crate::inbox_wiring::wire_inbox_default(
            env_id.clone(),
            &state_dir,
            &streams,
            SupervisionRegistry::new(),
            sigo_inbox::DEFAULT_SNOOZE_MS,
            access_mgr.clone(),
            watch::channel(false).1,
            TaskTracker::new(),
        );
        let agents = inbox_stack.agents;
        let inbox = inbox_stack.inbox;
        let notifications = inbox_stack.notifications;
        let operation_approvals = inbox_stack.operation_approvals;
        let wb_config = crate::workbench_wiring::workbench_config(
            &state_dir,
            &streams,
            &agents,
            TaskTracker::new(),
            false,
        );
        let (layout, terminal_directory, worktree) =
            crate::workbench_wiring::build_managers(wb_config, &streams);
        // The recovery command of a damaged store names the state directory.
        fs::write(state_dir.join("bots.sqlite"), b"not a database").unwrap();
        let supervision = SupervisionRegistry::new();
        crate::daemon::supervise_non_core_stores(&state_dir, &supervision).await;
        let access = access_mgr.clone();
        let rpc_state = Arc::new(DaemonWiring {
            state_dir: state_dir.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 1,
            started_at_ms: 1000,
            protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS,
            features: vec!["diagnostics".to_owned()],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            relay_state: RelayState::new(),
            supervision,
            access: access_mgr,
            files: crate::files_wiring::new_files_manager(
                &streams,
                &agents,
                "env-test",
                TaskTracker::new(),
            ),
            streams: streams.clone(),
            agents,
            inbox,
            operation_approvals,
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica: crate::new_workspace_replica_manager(&state_dir, None),
            runtime: crate::runtime_supervisor::RuntimeSupervisor::new(
                crate::runtime_supervisor::RuntimeSupervisorConfig::from_env(
                    state_dir.clone(),
                    env_id.clone(),
                ),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes: false,
            claude_home: sigo_conversations::resolve_claude_home(),
            explainer_outbox: Arc::new(std::sync::OnceLock::new()),
            follow_ups_wake: Arc::new(tokio::sync::Notify::new()),
        });

        let (client_carrier, server_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        let (disc_tx, disc_rx) = watch::channel(false);
        let responder_task = tokio::spawn(accept_relay_channel(
            server_carrier,
            DaemonRouter::new(&rpc_state),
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

        // 1. `EnvironmentService/Ping` works on the Noise NK mux session (even before trust).
        let rpc = RpcClient::new(client_session.clone());
        let _pong: PingResponse = rpc
            .unary(
                environment_service::methods::PING,
                &PingRequest {},
                RpcCallOptions::default(),
            )
            .await
            .unwrap();

        // 1b. Legacy JSON `/api/channel/ping` metadata is rejected (reset).
        let legacy_ping = client_session
            .open_stream(
                &StreamOptions::new(StreamPriority::Control)
                    .with_metadata(br#"{"path":"/api/channel/ping"}"#.to_vec()),
            )
            .unwrap();
        legacy_ping.send(b"{}".to_vec()).await.unwrap();
        legacy_ping.close();
        assert!(legacy_ping.recv().await.is_err());

        // 2. `EnvironmentService/Hello` works over Noise NK mux.
        let request = HelloRequest {
            protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
            app_version: "0.1.0".to_owned(),
            features: vec!["diagnostics".to_owned()],
        };
        let hello: HelloResponse = rpc
            .unary(
                environment_service::methods::HELLO,
                &request,
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        // Before trust it carries the negotiated protocol only.
        assert_eq!(
            hello,
            HelloResponse {
                protocol_version: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS[0],
                app_version: "0.1.0".to_owned(),
                features: vec!["diagnostics".to_owned()],
                daemon: None,
                degraded: vec![],
            }
        );

        // 3. Privileged RPC (`Status`) is rejected for untrusted device.
        let status_err = rpc
            .unary::<StatusRequest, StatusResponse>(
                environment_service::methods::STATUS,
                &StatusRequest {},
                RpcCallOptions::default(),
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
                assert_eq!(domain_code, codes::OWNER_ONLY);
            }
            other => panic!("expected PermissionDenied, got {other:?}"),
        }

        // 4. The same channel gets the full `Hello` once the device is trusted.
        OfflineAccess::new(Config::new(&state_dir))
            .set_policy(AccessPolicy::Trust)
            .unwrap();
        let redeemed: RedeemAddDeviceCodeResponse = rpc
            .unary(
                device_access_service::methods::REDEEM_ADD_DEVICE_CODE,
                &RedeemAddDeviceCodeRequest {
                    code: access.issue_add_device_code().await.unwrap().code,
                    device: None,
                    supports_approval: false,
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert!(redeemed.trusted);
        let hello: HelloResponse = rpc
            .unary(
                environment_service::methods::HELLO,
                &request,
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(hello.daemon.unwrap().pid, 1);
        assert_eq!(hello.degraded.len(), 1);

        let _ = disc_tx.send(true);
        let _ = responder_task.await;
        let _ = fs::remove_dir_all(&state_dir);
    }

    #[tokio::test]
    async fn live_revocation_immediately_tears_down_active_relay_session_and_rejects_reconnect() {
        let state_dir = temp_state_dir("sigo-relay-revoke");
        let env_id = Uuid::new_v4().to_string();
        let identity = Arc::new(EnvironmentSigner::generate().unwrap());
        let keys = load_or_rotate_channel_keys(&state_dir, &env_id, &identity)
            .await
            .unwrap();
        let access = daemon_access(state_dir.clone());

        let device = AwsLcDeviceSigner::generate().unwrap();
        let device_id: DeviceId = identify_channel_device(&device.public_key())
            .parse()
            .unwrap();
        crate::test_support::trust_device(&state_dir, &access, &device_id).await;

        let core_config = CoreConfig {
            source: sigo_protocol::environment::v1::CoreSourceKind::Scanned,
            sockets: vec![],
        };
        let streams = TerminalStreamManager::new(state_dir.clone(), core_config.clone());
        let inbox_stack = crate::inbox_wiring::wire_inbox_default(
            env_id.clone(),
            &state_dir,
            &streams,
            SupervisionRegistry::new(),
            sigo_inbox::DEFAULT_SNOOZE_MS,
            access.clone(),
            watch::channel(false).1,
            TaskTracker::new(),
        );
        let agents = inbox_stack.agents;
        let inbox = inbox_stack.inbox;
        let notifications = inbox_stack.notifications;
        let operation_approvals = inbox_stack.operation_approvals;
        let wb_config = crate::workbench_wiring::workbench_config(
            &state_dir,
            &streams,
            &agents,
            TaskTracker::new(),
            false,
        );
        let (layout, terminal_directory, worktree) =
            crate::workbench_wiring::build_managers(wb_config, &streams);
        let rpc_state = Arc::new(DaemonWiring {
            state_dir: state_dir.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 1,
            started_at_ms: 1000,
            protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS,
            features: vec!["access".to_owned()],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            relay_state: RelayState::new(),
            supervision: SupervisionRegistry::new(),
            access: access.clone(),
            files: crate::files_wiring::new_files_manager(
                &streams,
                &agents,
                "env-test",
                TaskTracker::new(),
            ),
            streams: streams.clone(),
            agents,
            inbox,
            operation_approvals,
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica: crate::new_workspace_replica_manager(&state_dir, None),
            runtime: crate::runtime_supervisor::RuntimeSupervisor::new(
                crate::runtime_supervisor::RuntimeSupervisorConfig::from_env(
                    state_dir.clone(),
                    env_id.clone(),
                ),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes: false,
            claude_home: sigo_conversations::resolve_claude_home(),
            explainer_outbox: Arc::new(std::sync::OnceLock::new()),
            follow_ups_wake: Arc::new(tokio::sync::Notify::new()),
        });

        let (client_carrier, server_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        let (disc_tx, disc_rx) = watch::channel(false);
        let responder_task = tokio::spawn(accept_relay_channel(
            server_carrier,
            DaemonRouter::new(&rpc_state),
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
                device_access_service::methods::LIST_DEVICES,
                &sigo_protocol::access::v1::ListDevicesRequest {},
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(listed.current_device_id, device_id.to_string());
        assert_eq!(listed.devices.len(), 1);
        assert!(listed.devices[0].online);

        let owner_err = rpc
            .unary::<
                sigo_protocol::access::v1::ListOwnerDevicesRequest,
                sigo_protocol::access::v1::ListOwnerDevicesResponse,
            >(
                owner_access_service::methods::LIST_OWNER_DEVICES,
                &sigo_protocol::access::v1::ListOwnerDevicesRequest {},
                RpcCallOptions::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            owner_err,
            sigo_rpc::RpcError::Status { domain_code, .. }
            if domain_code == codes::OWNER_ONLY
        ));

        // Signing out revokes the calling device: the reply arrives before the live session closes.
        let revoked: sigo_protocol::access::v1::RevokeDeviceResponse = rpc
            .unary(
                device_access_service::methods::REVOKE_DEVICE,
                &sigo_protocol::access::v1::RevokeDeviceRequest {
                    device_id: device_id.to_string(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert!(revoked.revoked);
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
        let access = daemon_access(state_dir.clone());
        let core_config = CoreConfig {
            source: sigo_protocol::environment::v1::CoreSourceKind::Scanned,
            sockets: vec![],
        };
        let streams = TerminalStreamManager::new(state_dir.clone(), core_config.clone());
        let inbox_stack = crate::inbox_wiring::wire_inbox_default(
            env_id.clone(),
            &state_dir,
            &streams,
            SupervisionRegistry::new(),
            sigo_inbox::DEFAULT_SNOOZE_MS,
            access.clone(),
            watch::channel(false).1,
            TaskTracker::new(),
        );
        let agents = inbox_stack.agents;
        let inbox = inbox_stack.inbox;
        let notifications = inbox_stack.notifications;
        let operation_approvals = inbox_stack.operation_approvals;
        let wb_config = crate::workbench_wiring::workbench_config(
            &state_dir,
            &streams,
            &agents,
            TaskTracker::new(),
            false,
        );
        let (layout, terminal_directory, worktree) =
            crate::workbench_wiring::build_managers(wb_config, &streams);
        let rpc_state = Arc::new(DaemonWiring {
            state_dir: state_dir.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 1,
            started_at_ms: 1000,
            protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS,
            features: vec!["access".to_owned()],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            relay_state: RelayState::new(),
            supervision: SupervisionRegistry::new(),
            access: access.clone(),
            files: crate::files_wiring::new_files_manager(
                &streams,
                &agents,
                "env-test",
                TaskTracker::new(),
            ),
            streams: streams.clone(),
            agents,
            inbox,
            operation_approvals,
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica: crate::new_workspace_replica_manager(&state_dir, None),
            runtime: crate::runtime_supervisor::RuntimeSupervisor::new(
                crate::runtime_supervisor::RuntimeSupervisorConfig::from_env(
                    state_dir.clone(),
                    env_id,
                ),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes: false,
            claude_home: sigo_conversations::resolve_claude_home(),
            explainer_outbox: Arc::new(std::sync::OnceLock::new()),
            follow_ups_wake: Arc::new(tokio::sync::Notify::new()),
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
        let owner_peer = PeerCredentials {
            uid: 0,
            pid: 1,
            start_time_us: 1,
            is_local_owner: true,
            origin: crate::peer::PeerOrigin::UnixSocket,
        };
        let server_task = tokio::spawn(serve_mux_session(
            server_session,
            DaemonRouter::new(&rpc_state),
            owner_peer,
            disc_rx,
        ));

        let rpc = RpcClient::new(client_session.clone());
        let listed: sigo_protocol::access::v1::ListOwnerDevicesResponse = rpc
            .unary(
                owner_access_service::methods::LIST_OWNER_DEVICES,
                &sigo_protocol::access::v1::ListOwnerDevicesRequest {},
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(listed.policy, "approve");

        let set_policy: sigo_protocol::access::v1::SetOwnerPolicyResponse = rpc
            .unary(
                owner_access_service::methods::SET_OWNER_POLICY,
                &sigo_protocol::access::v1::SetOwnerPolicyRequest {
                    policy: "approve".to_owned(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(set_policy.policy, "approve");

        let device_err = rpc
            .unary::<
                sigo_protocol::access::v1::ListDevicesRequest,
                sigo_protocol::access::v1::ListDevicesResponse,
            >(
                device_access_service::methods::LIST_DEVICES,
                &sigo_protocol::access::v1::ListDevicesRequest {},
                RpcCallOptions::default(),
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
                && domain_code == codes::DEVICE_ONLY
        ));

        let _ = disc_tx.send(true);
        let _ = server_task.await;
        let _ = fs::remove_dir_all(&state_dir);
    }

    #[test]
    fn decodes_early_inbox_request_from_protobuf_and_rejects_json() {
        assert_eq!(decode_early_inbox_request(&[]), Ok(None));
        let with_cursor = StreamInboxRequest {
            resume_cursor: Some(InboxCursor {
                id: "gen-1".to_owned(),
                seq: 7,
            }),
            enable_resume: true,
        }
        .encode_to_vec();
        assert_eq!(
            decode_early_inbox_request(&with_cursor),
            Ok(Some(InboxCursor {
                id: "gen-1".to_owned(),
                seq: 7
            }))
        );
        let empty_id = StreamInboxRequest {
            resume_cursor: Some(InboxCursor {
                id: String::new(),
                seq: 1,
            }),
            enable_resume: true,
        }
        .encode_to_vec();
        assert_eq!(decode_early_inbox_request(&empty_id), Ok(None));
        let zero_seq = StreamInboxRequest {
            resume_cursor: Some(InboxCursor {
                id: "gen-1".to_owned(),
                seq: 0,
            }),
            enable_resume: true,
        }
        .encode_to_vec();
        assert_eq!(decode_early_inbox_request(&zero_seq), Ok(None));
        // Legacy JSON payload is rejected.
        assert!(decode_early_inbox_request(br"{}").is_err());
        assert!(
            decode_early_inbox_request(br#"{"cursor":{"generation":"gen-1","seq":7}}"#).is_err()
        );
    }

    #[tokio::test]
    async fn trusted_device_receives_early_inbox_stream_id_2_and_untrusted_receives_none() {
        let state_dir = temp_state_dir("sigo-relay-early-inbox");
        let env_id = Uuid::new_v4().to_string();
        let identity = Arc::new(EnvironmentSigner::generate().unwrap());
        let keys = load_or_rotate_channel_keys(&state_dir, &env_id, &identity)
            .await
            .unwrap();
        let access = daemon_access(state_dir.clone());

        let trusted_device = AwsLcDeviceSigner::generate().unwrap();
        let trusted_id: DeviceId = identify_channel_device(&trusted_device.public_key())
            .parse()
            .unwrap();
        crate::test_support::trust_device(&state_dir, &access, &trusted_id).await;

        let core_config = CoreConfig {
            source: sigo_protocol::environment::v1::CoreSourceKind::Explicit,
            sockets: vec![],
        };
        let streams = TerminalStreamManager::new(state_dir.clone(), core_config.clone());
        let inbox_stack = crate::inbox_wiring::wire_inbox_default(
            env_id.clone(),
            &state_dir,
            &streams,
            SupervisionRegistry::new(),
            sigo_inbox::DEFAULT_SNOOZE_MS,
            access.clone(),
            watch::channel(false).1,
            TaskTracker::new(),
        );
        let agents = inbox_stack.agents;
        let inbox = inbox_stack.inbox;
        let notifications = inbox_stack.notifications;
        let operation_approvals = inbox_stack.operation_approvals;
        let wb_config = crate::workbench_wiring::workbench_config(
            &state_dir,
            &streams,
            &agents,
            TaskTracker::new(),
            false,
        );
        let (layout, terminal_directory, worktree) =
            crate::workbench_wiring::build_managers(wb_config, &streams);
        let rpc_state = Arc::new(DaemonWiring {
            state_dir: state_dir.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 1,
            started_at_ms: 1000,
            protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS,
            features: vec!["access".to_owned()],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            relay_state: RelayState::new(),
            supervision: SupervisionRegistry::new(),
            access: access.clone(),
            files: crate::files_wiring::new_files_manager(
                &streams,
                &agents,
                "env-test",
                TaskTracker::new(),
            ),
            streams: streams.clone(),
            agents,
            inbox,
            operation_approvals,
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica: crate::new_workspace_replica_manager(&state_dir, None),
            runtime: crate::runtime_supervisor::RuntimeSupervisor::new(
                crate::runtime_supervisor::RuntimeSupervisorConfig::from_env(
                    state_dir.clone(),
                    env_id.clone(),
                ),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes: false,
            claude_home: sigo_conversations::resolve_claude_home(),
            explainer_outbox: Arc::new(std::sync::OnceLock::new()),
            follow_ups_wake: Arc::new(tokio::sync::Notify::new()),
        });

        // 1. Trusted device sends Flight 1 early inbox subscribe -> immediately receives even stream ID 2.
        let (client_carrier, server_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        let (disc_tx, disc_rx) = watch::channel(false);
        let responder_task = tokio::spawn(accept_relay_channel(
            server_carrier,
            DaemonRouter::new(&rpc_state),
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
            operation: inbox_service::methods::STREAM_INBOX.to_owned(),
            payload: StreamInboxRequest::default().encode_to_vec(),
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
        assert_eq!(
            early_stream.header().method,
            inbox_service::methods::STREAM_INBOX
        );
        assert_eq!(early_stream.header().trace_id, "early-subscribe");

        let _ = disc_tx.send(true);
        let _ = responder_task.await;

        // 2. Untrusted device sending the same Flight 1 early intent MUST NOT receive any server stream.
        let untrusted_device = AwsLcDeviceSigner::generate().unwrap();
        let (u_client_carrier, u_server_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        let (u_disc_tx, u_disc_rx) = watch::channel(false);
        let u_responder = tokio::spawn(accept_relay_channel(
            u_server_carrier,
            DaemonRouter::new(&rpc_state),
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
            operation: inbox_service::methods::STREAM_INBOX.to_owned(),
            payload: StreamInboxRequest::default().encode_to_vec(),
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
