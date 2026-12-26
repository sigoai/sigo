//! Prepare state machine, link revalidation, and peer error classification.

use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sigo_channel::limits::POINT_SIZE;
use sigo_protocol::environment::v1::{
    GetRemoteStatusRequest, PeerEnvironmentTarget, PeerEnvironmentTargetServiceClient,
};
use sigo_protocol::{SUPPORTED_PROTOCOL_VERSIONS, negotiate_hello};
use sigo_relay_initiator::{
    ApprovalPollOutcome, DESKTOP_WORKBENCH_ORIGIN, InitiatorOutcome, InitiatorTarget,
    ServiceBootstrapGrantProvider, WebsocketRelayCarrierOpener, connect_and_enroll,
    poll_approval_status, sanitize_computer_label,
};
use sigo_rpc::{RpcCallOptions, RpcError, StatusCode, Trailer};
use sigo_service_client::environments::EnvironmentLinkStatusRequest;
use sigo_service_client::signing::EnvironmentSigner;
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::error::codes;
use sigo_types::id::EnvironmentId;
use tokio::sync::{mpsc, oneshot};

use crate::actor::PoolCommand;
use crate::config::Config;
use crate::peer::{CachedRemotePeer, PeerLockKey, PeerScopeKey, PrepareOutcome, ReadyRemotePeer};
use crate::ports::{LinkedEnvironment, PeerIdentityPort};

pub(crate) fn is_valid_target(target: &PeerEnvironmentTarget) -> bool {
    !target.service_origin.is_empty()
        && target.service_origin.len() <= 512
        && !target.environment_id.is_empty()
        && !target.generation.is_empty()
        && !target.bearer.is_empty()
        && target.bearer.len() <= 2048
        && target.bearer.bytes().all(|b| (0x21..=0x7e).contains(&b))
}

pub(crate) async fn link_still_current(
    identity: &dyn PeerIdentityPort,
    expected: &LinkedEnvironment,
) -> bool {
    let Some(current) = identity.linked_environment().await else {
        return false;
    };
    current.unlinked_at.is_none()
        && current.service_origin == expected.service_origin
        && current.account_id == expected.account_id
        && current.linked_at == expected.linked_at
}

/// Whether the other Computer answered that it does not accept this one.
fn refuses_device(err: &RpcError) -> bool {
    matches!(err, RpcError::Status { status, domain_code, .. }
        if domain_code != codes::REMOTE_WRITE_DISABLED
            && (*status == StatusCode::Unauthenticated as i32
                || *status == StatusCode::PermissionDenied as i32
                || domain_code == codes::SESSION_REQUIRED
                || domain_code == codes::DEVICE_REVOKED))
}

/// Whether a failed call says that the trust behind its Secure channel is gone. No other answer
/// ends the channel (ADR-0095).
pub(crate) fn refuses_trust(err: &RpcError) -> bool {
    refuses_device(err)
        || matches!(err, RpcError::Status { domain_code, .. } if domain_code == codes::LINK_CHANGED)
}

pub(crate) fn map_remote_call_rpc_error(err: &RpcError) -> &'static str {
    match err {
        RpcError::Status { domain_code, .. } if domain_code == codes::REMOTE_WRITE_DISABLED => {
            "remote_write_disabled"
        }
        _ if refuses_device(err) => "device_revoked",
        RpcError::Status { status, .. } if *status == StatusCode::Unimplemented as i32 => {
            "update_daemon"
        }
        _ => "failed",
    }
}

/// Returns a structured peer error code for an in-flight write RPC failure if the target explicitly
/// refused before executing (`remote_write_disabled`, `device_revoked`, `update_daemon`), or `None`
/// when the transport dropped/timed out and the write outcome is unknown.
pub(crate) fn classify_inflight_write_error(err: &RpcError) -> Option<&'static str> {
    match map_remote_call_rpc_error(err) {
        "failed" => None,
        specific => Some(specific),
    }
}

pub(crate) fn classify_remote_update_rpc_error(err: &RpcError) -> &'static str {
    match err {
        RpcError::Status { domain_code, .. } if domain_code == codes::REMOTE_WRITE_DISABLED => {
            "remote_write_disabled"
        }
        RpcError::Status { domain_code, .. } if domain_code == codes::LINK_CHANGED => {
            "link_changed"
        }
        RpcError::Status {
            status,
            domain_code,
            ..
        } if domain_code == codes::UPDATE_UNAVAILABLE
            || *status == StatusCode::Unimplemented as i32
            || *status == StatusCode::NotFound as i32 =>
        {
            "update_unavailable"
        }
        _ if refuses_device(err) => "device_revoked",
        _ => "unconfirmed",
    }
}

async fn cache_get(
    tx: &mpsc::Sender<PoolCommand>,
    scope: &PeerScopeKey,
) -> Option<Arc<CachedRemotePeer>> {
    let (reply_tx, reply_rx) = oneshot::channel();
    tx.send(PoolCommand::CacheGet {
        scope: scope.clone(),
        reply: reply_tx,
    })
    .await
    .ok()?;
    reply_rx.await.ok().flatten()
}

async fn cache_insert(
    tx: &mpsc::Sender<PoolCommand>,
    scope: PeerScopeKey,
    peer: Arc<CachedRemotePeer>,
) -> bool {
    let (reply_tx, reply_rx) = oneshot::channel();
    if tx
        .send(PoolCommand::CacheInsert {
            scope,
            peer,
            reply: reply_tx,
        })
        .await
        .is_err()
    {
        return false;
    }
    reply_rx.await.unwrap_or(false)
}

async fn cache_evict(
    tx: &mpsc::Sender<PoolCommand>,
    scope: &PeerScopeKey,
    peer: &Arc<CachedRemotePeer>,
) {
    let _ = tx
        .send(PoolCommand::CacheEvict {
            scope: scope.clone(),
            peer: Arc::clone(peer),
        })
        .await;
}

pub(crate) async fn prepare_peer(
    config: &Config,
    identity: &dyn PeerIdentityPort,
    tx: &mpsc::Sender<PoolCommand>,
    target: &PeerEnvironmentTarget,
    environment: &EnvironmentId,
    timeout: Duration,
) -> PrepareOutcome {
    if !is_valid_target(target) {
        return PrepareOutcome::Error("failed");
    }
    let Some(link) = identity.linked_environment().await else {
        return PrepareOutcome::Error("account_mismatch");
    };
    if link.unlinked_at.is_some()
        || link.service_origin != target.service_origin
        || &link.environment_id == environment
    {
        return PrepareOutcome::Error("account_mismatch");
    }
    let Some(ref pkcs8) = link.identity_pkcs8 else {
        return PrepareOutcome::Error("failed");
    };
    let Ok(identity_signer) = EnvironmentSigner::from_pkcs8(pkcs8.expose_secret()).map(Arc::new)
    else {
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
            if session.user.id != link.account_id.as_str() {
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
    let Ok(meta) = client.discover().await else {
        return PrepareOutcome::Error("failed");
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
        .find(|e| e.id == link.environment_id.as_str())
    else {
        return PrepareOutcome::Error("link_changed");
    };
    let Some(ref source_gen) = source_env.generation else {
        return PrepareOutcome::Error("link_changed");
    };
    if source_env.public_key != identity_signer.public_key_b64u() {
        return PrepareOutcome::Error("link_changed");
    }
    let Some(target_env) = envs
        .environments
        .iter()
        .find(|e| e.id == environment.as_str())
    else {
        return PrepareOutcome::Error("link_changed");
    };
    if target_env.generation.as_deref() != Some(target.generation.as_str()) {
        return PrepareOutcome::Error("link_changed");
    }
    if !link_still_current(identity, &link).await {
        return PrepareOutcome::Error("link_changed");
    }

    let scope: PeerScopeKey = (
        link.service_origin.clone(),
        link.account_id.clone(),
        link.linked_at.0,
        source_gen.clone(),
        environment.clone(),
        target.generation.clone(),
        target_env.public_key.clone(),
    );
    let source_name = sanitize_computer_label(&source_env.name);

    for attempt in 0..2 {
        let (peer, was_cached) = if let Some(existing) = cache_get(tx, &scope).await {
            (existing, true)
        } else {
            let grant_provider = ServiceBootstrapGrantProvider::new(&client, &target.bearer);
            let initiator_target = InitiatorTarget {
                environment_id: target_env.id.clone(),
                public_key: target_env.public_key.clone(),
                channel_key_certificate: target_env.channel_key_certificate.clone(),
                device_name: source_name.clone(),
                device_kind: "computer".to_owned(),
            };
            let connected = match connect_and_enroll(
                &WebsocketRelayCarrierOpener,
                &grant_provider,
                &relay_origin,
                &initiator_target,
                account_jwt.expose_secret(),
                DESKTOP_WORKBENCH_ORIGIN,
                Arc::clone(&identity_signer),
                timeout,
                config.clock.as_ref(),
            )
            .await
            {
                Ok(InitiatorOutcome::Trusted { session, .. }) => {
                    Arc::new(CachedRemotePeer::new(session, None))
                }
                Ok(InitiatorOutcome::PendingApproval {
                    session,
                    verification_code,
                    expires_at_ms,
                }) => Arc::new(CachedRemotePeer::new(
                    session,
                    Some((verification_code, expires_at_ms)),
                )),
                Err(err) => return PrepareOutcome::Error(err.wire_code()),
            };
            if !cache_insert(tx, scope.clone(), Arc::clone(&connected)).await {
                connected.close("pool full");
                return PrepareOutcome::Error("failed");
            }
            (connected, false)
        };

        if let Some((code, _expires)) = peer.pending_snapshot() {
            match poll_approval_status(&peer.rpc, timeout).await {
                Ok(ApprovalPollOutcome::Pending { expires_at_ms }) => {
                    peer.set_pending(Some((code.clone(), expires_at_ms)));
                    return PrepareOutcome::Pending {
                        code,
                        expires_at_ms,
                    };
                }
                Ok(ApprovalPollOutcome::Approved) => {
                    peer.set_pending(None);
                }
                Ok(ApprovalPollOutcome::Denied) => {
                    cache_evict(tx, &scope, &peer).await;
                    return PrepareOutcome::Error("device_revoked");
                }
                // An expired or lost request is replaced by a new one with a new code.
                Ok(ApprovalPollOutcome::Expired) | Err(_) => {
                    cache_evict(tx, &scope, &peer).await;
                    if was_cached && attempt == 0 {
                        continue;
                    }
                    return PrepareOutcome::Error("failed");
                }
            }
        }

        if !link_still_current(identity, &link).await {
            cache_evict(tx, &scope, &peer).await;
            return PrepareOutcome::Error("link_changed");
        }

        let opts = RpcCallOptions {
            deadline_ms: u64::try_from(timeout.as_millis()).unwrap_or(u64::MAX),
            ..Default::default()
        };
        match PeerEnvironmentTargetServiceClient::new(peer.rpc.clone())
            .get_remote_status(
                &GetRemoteStatusRequest {
                    protocol_version: newest_protocol(),
                },
                opts,
            )
            .await
        {
            Ok(status) => {
                return PrepareOutcome::Ready(Box::new(ReadyRemotePeer {
                    scope,
                    peer,
                    status,
                    source_id: link.environment_id.clone(),
                    source_generation: source_gen.clone(),
                    target_generation: target.generation.clone(),
                }));
            }
            Err(err) => {
                let ended = refuses_trust(&err) || peer.ended_under(&err).await;
                if ended {
                    cache_evict(tx, &scope, &peer).await;
                }
                if let Some(code) = status_refusal(&err) {
                    return PrepareOutcome::Error(code);
                }
                if ended && was_cached && attempt == 0 {
                    continue;
                }
                return PrepareOutcome::Error("computer_offline");
            }
        }
    }

    PrepareOutcome::Error("failed")
}

pub(crate) async fn run_prepare(
    config: Config,
    identity: Arc<dyn PeerIdentityPort>,
    tx: mpsc::Sender<PoolCommand>,
    key: PeerLockKey,
    target: PeerEnvironmentTarget,
    timeout: Duration,
) -> PrepareOutcome {
    prepare_peer(&config, identity.as_ref(), &tx, &target, &key.1, timeout).await
}

/// Revalidates both enrolled Environment identities against the Account link on Service.
pub(crate) async fn check_remote_computer_link(
    identity: &dyn PeerIdentityPort,
    target_generation: &str,
    source_environment_id: &EnvironmentId,
    source_generation: &str,
    source_public_key: &[u8; POINT_SIZE],
) -> Result<LinkedEnvironment, Trailer> {
    let link_changed_err = || {
        Trailer::error(
            StatusCode::FailedPrecondition,
            codes::LINK_CHANGED,
            "The Computer's account link changed.",
        )
    };

    let Some(link) = identity
        .linked_environment()
        .await
        .filter(|s| s.unlinked_at.is_none())
    else {
        return Err(link_changed_err());
    };
    if source_environment_id == &link.environment_id {
        return Err(link_changed_err());
    }
    let Some(local_public_key) = identity.environment_public_key_b64u().await else {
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
        environment_id: link.environment_id.as_str().to_owned(),
        account_id: link.account_id.as_str().to_owned(),
        include_active: Some(true),
        public_key: Some(local_public_key),
    };
    let src_req = EnvironmentLinkStatusRequest {
        environment_id: source_environment_id.to_string(),
        account_id: link.account_id.as_str().to_owned(),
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

    if dest_ok && src_ok && link_still_current(identity, &link).await {
        Ok(link)
    } else {
        Err(link_changed_err())
    }
}

/// Why the other Computer refused `GetRemoteStatus`, or `None` when it could not be reached.
fn status_refusal(err: &RpcError) -> Option<&'static str> {
    let RpcError::Status {
        status,
        domain_code,
        ..
    } = err
    else {
        return None;
    };
    if domain_code == codes::UPDATE_CLIENT {
        Some(codes::UPDATE_CLIENT)
    } else if *status == StatusCode::Unimplemented as i32 {
        Some(codes::UPDATE_DAEMON)
    } else if refuses_device(err) {
        Some(codes::DEVICE_REVOKED)
    } else {
        None
    }
}

/// The newest Environment protocol version this build speaks.
pub(crate) fn newest_protocol() -> u32 {
    SUPPORTED_PROTOCOL_VERSIONS
        .iter()
        .copied()
        .max()
        .unwrap_or(0)
}

/// Whether a Computer that answers at `protocol_version` can work with this one: `update_client`
/// when this computer is the older one, `update_daemon` when the other is.
pub(crate) fn check_protocol(protocol_version: u32) -> Result<(), &'static str> {
    negotiate_hello(SUPPORTED_PROTOCOL_VERSIONS, &[], &[protocol_version], &[]).map(|_| ())
}

#[cfg(test)]
mod tests {
    use sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS;

    use sigo_rpc::{RpcError, StatusCode};

    use super::{check_protocol, status_refusal};

    #[test]
    fn a_refused_status_says_which_side_needs_what() {
        let refused = |status: StatusCode, code: &str| {
            status_refusal(&RpcError::Status {
                status: status as i32,
                domain_code: code.to_owned(),
                message: String::new(),
                details: std::collections::HashMap::new(),
            })
        };
        assert_eq!(
            refused(StatusCode::FailedPrecondition, "update_client"),
            Some("update_client")
        );
        assert_eq!(
            refused(StatusCode::Unimplemented, ""),
            Some("update_daemon")
        );
        assert_eq!(
            refused(StatusCode::Unauthenticated, "session_required"),
            Some("device_revoked")
        );
        assert_eq!(refused(StatusCode::Unavailable, ""), None);
    }

    #[test]
    fn a_computer_on_another_protocol_needs_an_update_on_the_older_side() {
        let ours = SUPPORTED_PROTOCOL_VERSIONS[0];
        assert_eq!(check_protocol(ours), Ok(()));
        assert_eq!(check_protocol(ours - 1), Err("update_daemon"));
        assert_eq!(check_protocol(ours + 1), Err("update_client"));
    }
}
