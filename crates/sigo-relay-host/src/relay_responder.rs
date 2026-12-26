//! Relay v2 Noise NK + mux responder and `/api/channel/local` loopback channel handler (ADR-0072).
//!
//! The responder loads channel keys lazily only when a
//! Computer is linked and serving Relay tunnels — never on local daemon startup or `hello`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::relay_channel_keys::load_or_rotate_channel_keys;
use serde::Deserialize;
use sigo_channel::carrier::{CarrierCloser, CarrierParts, CarrierReceiver, CarrierSender};
use sigo_channel::error::MuxError;
use sigo_channel::handshake::{
    DeviceAdmission, KeySelection, PeerAdmission, ResponderConfig, ResponderKeySelector,
};
use sigo_channel::limits::POINT_SIZE;
use sigo_channel::session::{KeepaliveConfig, MuxSession, SessionOptions};
mod rpc;
use rpc::{decode_early_inbox_request, is_inbox_stream};
use sigo_rpc::decode_open_header;
use sigo_service_client::{EnvironmentSigner, random_token_b64u};
use sigo_service_client::{
    RELAY_V2_MAX_FRAME, RelayDataChannel, RelayDataCloser, RelayDataReceiver, RelayDataSender,
};
use sigo_types::BoxFuture;
use sigo_types::id::EnvironmentId;
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use sigo_access::{
    APPROVAL_LIFETIME_MS, DeviceTrust, RelayDeviceContext, SessionCaller, identify_channel_device,
    is_valid_token,
};

use crate::RelayHost;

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
struct EnrollmentIntentPayload {
    commitment: String,
}

const CHANNEL_ENROLLMENT_INTENT: &str = "access.enroll";

/// Terminates one Noise NK + mux Secure channel responder session over a Relay carrier bound to
/// `session_token` (`daemon_token -> relay_subsystem_token -> session_token -> rpc_call_token`).
///
/// Device revocation cancels `session_token` immediately so every active RPC call and early-push
/// stream on this session terminates cleanly and drains its [`TaskTracker`] before exit.
pub async fn accept_relay_channel_with_token(
    carrier: CarrierParts,
    router: Arc<RelayHost>,
    environment_id: EnvironmentId,
    identity: Arc<EnvironmentSigner>,
    session_token: CancellationToken,
) {
    let rpc_state = Arc::clone(&router);
    let key_set =
        match load_or_rotate_channel_keys(&rpc_state.store, &environment_id, &identity).await {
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
    let early_inbox_intent = Arc::new(Mutex::new(None));
    let verify_access = rpc_state.access.clone();
    let verify_revoked = Arc::clone(&known_revoked);
    let verify_device = Box::new(move |pub_key: &[u8; POINT_SIZE]| -> DeviceAdmission {
        let Ok(device_id) = identify_channel_device(pub_key) else {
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
                && is_inbox_stream(&early.operation)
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
    let Ok(device_id) = identify_channel_device(&peer_device.public_key) else {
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
    rpc_state.dispatch.attach(Arc::clone(&relay_ctx)).await;

    let session_tracker = TaskTracker::new();
    if peer_device.admission == PeerAdmission::Trusted
        && relay_ctx.is_active_trusted(&rpc_state.access)
        && let Some(resume_cursor) = early_inbox_intent.lock_unpoisoned().take()
    {
        // ADR-0066: push initial Inbox snapshot/resume on server-initiated even stream ID 2
        // immediately after Flight 2 (before waiting for initiator AUTH_ACK).
        rpc_state.dispatch.subscribe_inbox(
            &session,
            resume_cursor,
            &session_tracker,
            session_token.clone(),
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

/// Runs the Relay Noise NK mux stream dispatcher with strict `SessionCaller::Relay` isolation,
/// `session_token -> rpc_call_token` cancellation, and live `AccessRevocationWatch` linkage.
async fn serve_relay_mux_session(
    session: MuxSession,
    router: Arc<RelayHost>,
    relay_ctx: Arc<RelayDeviceContext>,
    mut logout_rx: watch::Receiver<bool>,
    mut revocation_rx_rx: watch::Receiver<Option<watch::Receiver<bool>>>,
    session_token: CancellationToken,
    session_tracker: TaskTracker,
) {
    let rpc_state = Arc::clone(&router);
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
                        router.dispatch.dispatch(mux_stream, (*caller).clone(), call_parent).await;
                    });
                } else {
                    mux_stream.reset();
                }
            }
        }
    }

    if logged_out {
        // Admission has already closed. Wait only for the terminating call, not for unrelated
        // long-lived subscriptions. A disconnect or daemon shutdown must still stop the wait.
        if let Some(reply) = relay_ctx.closing_reply() {
            tokio::select! {
                biased;
                () = session_token.cancelled() => {}
                _ = session.closed() => {}
                () = reply.wait() => {}
            }
        }
        session_token.cancel();
        session.close("device logged out");
        session_tracker.close();
        session_tracker.wait().await;
    } else if close_reason == Some("device revoked") {
        // Revoke immediately. A self-sign-out owns one terminal reply; other device revocations
        // only need the existing bounded grace period to send AccessRevoked to active readers.
        session_token.cancel();
        session_tracker.close();
        if let Some(reply) = relay_ctx.closing_reply() {
            tokio::select! {
                _ = session.closed() => {}
                () = reply.wait() => {}
            }
        } else {
            let _ = tokio::time::timeout(Duration::from_millis(250), session_tracker.wait()).await;
        }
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
