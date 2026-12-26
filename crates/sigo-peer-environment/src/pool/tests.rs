//! What a failed call does to the Secure channel that it shares with attached terminals.

use sigo_types::BoxFuture;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::limits::MAX_SECURE_CHANNEL_FRAME;
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions, SessionRole};
use sigo_protocol::METHOD_PEER_ENVIRONMENT_TARGET_TERMINAL_RECORDS;
use sigo_protocol::environment::v1::{
    GetRemoteStatusResponse, ListTargetAgentsRequest, PeerEnvironmentTargetServiceClient,
};
use sigo_rpc::{
    RpcCallOptions, RpcError, StatusCode, Trailer, decode_open_header, encode_trailer_frame,
};
use sigo_types::error::codes;
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use super::PeerEnvironmentPool;
use crate::actor::PoolCommand;
use crate::config::Config;
use crate::peer::{CachedRemotePeer, PeerScopeKey, ReadyRemotePeer};
use crate::ports::{LinkedEnvironment, PeerIdentityPort};

struct NoIdentity;

impl PeerIdentityPort for NoIdentity {
    fn linked_environment(&self) -> BoxFuture<'_, Option<LinkedEnvironment>> {
        Box::pin(async move { None })
    }

    fn environment_public_key_b64u(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move { None })
    }

    fn local_environment_id(&self) -> BoxFuture<'_, sigo_types::id::EnvironmentId> {
        Box::pin(async move { "env-local".parse().unwrap() })
    }
}

/// Another Computer: it echoes terminal records, answers `Ping`, and treats every other call as
/// `answer` says. `None` leaves the call without an answer. Cancelling `gone` silences it.
fn other_computer(
    session: MuxSession,
    answer: Option<Trailer>,
    gone: CancellationToken,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        while let Some(stream) = session.accept_stream().await {
            let method = decode_open_header(&stream.options().metadata)
                .unwrap()
                .method;
            let answer = answer.clone();
            let gone = gone.clone();
            tokio::spawn(async move {
                if method == METHOD_PEER_ENVIRONMENT_TARGET_TERMINAL_RECORDS {
                    while let Ok(Some(bytes)) = stream.recv().await {
                        let _ = stream.send(bytes).await;
                    }
                    return;
                }
                let answer = if method.ends_with("/Ping") {
                    Some(Trailer::error(StatusCode::Unimplemented, "", "no ping"))
                } else {
                    answer
                };
                match answer {
                    Some(trailer) if !gone.is_cancelled() => {
                        stream.send(encode_trailer_frame(&trailer)).await.unwrap();
                        stream.close();
                        let _ = stream.recv().await;
                    }
                    _ => std::future::pending().await,
                }
            });
        }
    })
}

struct Attached {
    pool: PeerEnvironmentPool,
    ready: ReadyRemotePeer,
    terminal: MuxStream,
    gone: CancellationToken,
}

async fn attach(answer: Option<Trailer>) -> Attached {
    let (ours, theirs) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    let session = MuxSession::open_local(ours, SessionRole::Initiator, SessionOptions::default());
    let remote = MuxSession::open_local(theirs, SessionRole::Responder, SessionOptions::default());
    let gone = CancellationToken::new();
    other_computer(remote, answer, gone.clone());

    let config = Config::new(PathBuf::new(), TaskTracker::new());
    let pool = PeerEnvironmentPool::start(&config, Arc::new(NoIdentity));
    let scope: PeerScopeKey = (
        "https://service.test".to_owned(),
        "account".parse().unwrap(),
        1,
        "source-generation".to_owned(),
        "env-remote".parse().unwrap(),
        "target-generation".to_owned(),
        "target-key".to_owned(),
    );
    let peer = Arc::new(CachedRemotePeer::new(session, None));
    let (reply, inserted) = oneshot::channel();
    pool.tx
        .send(PoolCommand::CacheInsert {
            scope: scope.clone(),
            peer: Arc::clone(&peer),
            reply,
        })
        .await
        .unwrap();
    assert!(inserted.await.unwrap());
    let terminal = peer.open_target_terminal_records_stream().unwrap();
    Attached {
        pool,
        ready: ReadyRemotePeer {
            scope,
            peer,
            status: GetRemoteStatusResponse::default(),
            source_id: "env-local".parse().unwrap(),
            source_generation: "source-generation".to_owned(),
            target_generation: "target-generation".to_owned(),
        },
        terminal,
        gone,
    }
}

impl Attached {
    /// Lists the agents of the other Computer, and hands the failure to the pool as every caller
    /// does.
    async fn fail_a_call(&self) -> RpcError {
        let opts = RpcCallOptions {
            deadline_ms: 12_000,
            ..Default::default()
        };
        let err = PeerEnvironmentTargetServiceClient::new(self.ready.peer.rpc.clone())
            .list_target_agents(&ListTargetAgentsRequest {}, opts)
            .await
            .unwrap_err();
        self.pool.call_failed(&self.ready, &err).await;
        err
    }

    /// Whether the attached terminal still carries bytes once a silent Computer had its time.
    async fn terminal_works(&self) -> bool {
        tokio::time::sleep(Duration::from_secs(60)).await;
        if self.terminal.send(b"typed".to_vec()).await.is_err() {
            return false;
        }
        matches!(self.terminal.recv().await, Ok(Some(bytes)) if bytes == b"typed")
    }

    async fn is_cached(&self) -> bool {
        let (reply, found) = oneshot::channel();
        let scope = self.ready.scope.clone();
        self.pool
            .tx
            .send(PoolCommand::CacheGet { scope, reply })
            .await
            .unwrap();
        found.await.unwrap().is_some()
    }
}

#[tokio::test(start_paused = true)]
async fn an_attached_terminal_survives_a_call_that_times_out() {
    let attached = attach(None).await;
    assert!(matches!(
        attached.fail_a_call().await,
        RpcError::DeadlineExceeded
    ));
    assert!(attached.terminal_works().await);
    assert!(attached.is_cached().await);
}

#[tokio::test(start_paused = true)]
async fn an_attached_terminal_survives_a_call_that_fails() {
    for status in [
        StatusCode::Internal,
        StatusCode::Unavailable,
        StatusCode::Unimplemented,
        StatusCode::NotFound,
    ] {
        let attached = attach(Some(Trailer::error(status, "", "failed"))).await;
        attached.fail_a_call().await;
        assert!(attached.terminal_works().await, "{status:?}");
        assert!(attached.is_cached().await, "{status:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_refusal_of_trust_ends_the_channel_at_once() {
    for (status, code) in [
        (StatusCode::Unauthenticated, codes::SESSION_REQUIRED),
        (StatusCode::PermissionDenied, codes::DEVICE_REVOKED),
        (StatusCode::FailedPrecondition, codes::LINK_CHANGED),
    ] {
        let attached = attach(Some(Trailer::error(status, code, "refused"))).await;
        attached.fail_a_call().await;
        // The answer to this lookup comes after the eviction that was sent before it.
        assert!(!attached.is_cached().await, "{code}");
        assert!(attached.ready.peer.is_closed(), "{code}");
        assert!(!attached.terminal_works().await, "{code}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_disabled_write_is_no_refusal_of_trust() {
    let answer = Trailer::error(
        StatusCode::PermissionDenied,
        codes::REMOTE_WRITE_DISABLED,
        "disabled",
    );
    let attached = attach(Some(answer)).await;
    attached.fail_a_call().await;
    assert!(attached.terminal_works().await);
}

#[tokio::test(start_paused = true)]
async fn a_computer_that_answers_nothing_loses_its_channel() {
    let attached = attach(None).await;
    attached.gone.cancel();
    attached.fail_a_call().await;
    tokio::time::sleep(Duration::from_secs(10)).await;
    assert!(!attached.is_cached().await);
    assert!(attached.ready.peer.is_closed());
}
