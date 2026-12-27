//! Local `AttachTerminal` raw stream handshake and bidirectional records tunnel.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use sigo_channel::session::MuxStream;
use sigo_records::records::{
    DownstreamRecord, RecordDecoder, TakeResult, UpstreamRecord, encode_upstream,
};
use sigo_rpc::RpcContext;
use sigo_types::error::codes;
use sigo_types::peer::PeerCredentials;
use sigo_types::sync::MutexExt;
use tokio::sync::oneshot;

use crate::config::Config;
use crate::peer::{PrepareFailure, PrepareOutcome};
use crate::pool::PeerEnvironmentPool;
use crate::ports::{
    ApprovalAdmissionError, ApprovalExecutionOutcome, ApprovalFacts, ApprovalGatePort,
    ApprovalResponse, PeerIdentityPort,
};
use crate::prepare::is_valid_target;
use crate::rpc::{decode_attach, ready_reply, send_attach_reply};

use sigo_records::ATTACH_NOTICE_SENTINEL;

fn encode_attach_notice(payload: &serde_json::Value) -> Vec<u8> {
    let json = payload.to_string();
    let mut frame = Vec::with_capacity(ATTACH_NOTICE_SENTINEL.len() + json.len());
    frame.extend_from_slice(&ATTACH_NOTICE_SENTINEL);
    frame.extend_from_slice(json.as_bytes());
    frame
}

struct DeferredApprovalDropGuard {
    fired: bool,
    notify_tx: Option<oneshot::Sender<bool>>,
}

impl Drop for DeferredApprovalDropGuard {
    fn drop(&mut self) {
        if !self.fired
            && let Some(tx) = self.notify_tx.take()
        {
            let _ = tx.send(false);
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub(crate) async fn handle_attach_stream(
    config: &Config,
    pool: &PeerEnvironmentPool,
    identity: Arc<dyn PeerIdentityPort>,
    approval: Arc<dyn ApprovalGatePort>,
    client_stream: Arc<MuxStream>,
    caller_identity: PeerCredentials,
    ctx: RpcContext,
    handshake_timeout: Duration,
) {
    let _ = identity;
    let Some((remote_stream, writable, target_label)) =
        prepare_attach(config, pool, &client_stream, &ctx, handshake_timeout).await
    else {
        return;
    };

    let remote_arc = Arc::new(remote_stream);
    let admitted = Arc::new(AtomicBool::new(false));
    let closed = Arc::new(AtomicBool::new(false));
    let pending_take: PendingAttachTake = Arc::new(StdMutex::new(None));

    let mut up_task = spawn_upstream(
        config,
        Upstream {
            client: Arc::clone(&client_stream),
            remote: Arc::clone(&remote_arc),
            admitted: Arc::clone(&admitted),
            closed: Arc::clone(&closed),
            pending_take: Arc::clone(&pending_take),
            approval,
            caller: caller_identity,
            writable,
            target_label,
        },
    );

    let down_client = Arc::clone(&client_stream);
    let down_remote = Arc::clone(&remote_arc);
    let down_admitted = Arc::clone(&admitted);
    let down_closed = Arc::clone(&closed);
    let down_pending_take = Arc::clone(&pending_take);
    let mut down_task = config.tasks.spawn(async move {
        let mut decoder = RecordDecoder::downstream();
        while let Ok(Some(bytes)) = down_remote.recv().await {
            if let Ok(records) = decoder.push(&bytes) {
                for rec in records {
                    if let DownstreamRecord::Control { take_id, take, .. } = rec
                        && take_id != 0
                    {
                        let resolved = {
                            let mut guard = down_pending_take.lock_unpoisoned();
                            if guard.as_ref().is_some_and(|(id, _)| *id == take_id) {
                                guard.take().map(|(_, tx)| tx)
                            } else {
                                None
                            }
                        };
                        if let Some(tx) = resolved {
                            let taken = take == TakeResult::Taken;
                            if taken {
                                down_admitted.store(true, Ordering::Release);
                            }
                            let _ = tx.send(taken);
                        }
                    }
                }
            }
            if down_client.send(bytes).await.is_err() {
                break;
            }
        }
        down_closed.store(true, Ordering::Release);
        cancel_pending_take(&down_pending_take);
        down_client.close();
    });

    tokio::select! {
        () = ctx.cancelled() => {
            closed.store(true, Ordering::Release);
            up_task.abort();
            down_task.abort();
            cancel_pending_take(&pending_take);
        }
        () = async {
            let _ = tokio::join!(&mut up_task, &mut down_task);
        } => {}
    }
    client_stream.close();
    remote_arc.close();
}

type PendingAttachTake = Arc<StdMutex<Option<(u32, oneshot::Sender<bool>)>>>;

fn cancel_pending_take(pending_take: &PendingAttachTake) {
    if let Some((_, tx)) = pending_take.lock_unpoisoned().take() {
        let _ = tx.send(false);
    }
}

async fn prepare_attach(
    config: &Config,
    pool: &PeerEnvironmentPool,
    client_stream: &MuxStream,
    ctx: &RpcContext,
    handshake_timeout: Duration,
) -> Option<(MuxStream, bool, String)> {
    let init_bytes = tokio::select! {
        biased;
        () = ctx.cancelled() => {
            client_stream.reset();
            return None;
        }
        res = tokio::time::timeout(handshake_timeout, client_stream.recv()) => {
            if let Ok(Ok(Some(bytes))) = res { bytes } else {
                client_stream.reset();
                return None;
            }
        }
    };
    let Ok(init) = decode_attach(&init_bytes) else {
        client_stream.reset();
        return None;
    };
    let Some((target, target_label)) = init else {
        send_attach_reply(client_stream, PrepareOutcome::Error(PrepareFailure::Failed)).await;
        return None;
    };
    let ready = if is_valid_target(&target) {
        pool.prepare(target, handshake_timeout).await
    } else {
        PrepareOutcome::Error(PrepareFailure::Failed)
    };
    let ready = match ready {
        PrepareOutcome::Ready(r) => r,
        other => {
            send_attach_reply(client_stream, other).await;
            return None;
        }
    };

    let Ok(remote_stream) = ready.peer.open_target_terminal_records_stream() else {
        send_attach_reply(
            client_stream,
            PrepareOutcome::Error(PrepareFailure::Offline),
        )
        .await;
        return None;
    };

    let writable = config.allow_remote_writes && ready.status.allow_remote_writes;
    if client_stream.send(ready_reply(writable)).await.is_err() {
        remote_stream.reset();
        return None;
    }

    Some((remote_stream, writable, target_label))
}

struct Upstream {
    client: Arc<MuxStream>,
    remote: Arc<MuxStream>,
    admitted: Arc<AtomicBool>,
    closed: Arc<AtomicBool>,
    pending_take: PendingAttachTake,
    approval: Arc<dyn ApprovalGatePort>,
    caller: PeerCredentials,
    writable: bool,
    target_label: String,
}

fn spawn_upstream(config: &Config, upstream: Upstream) -> tokio::task::JoinHandle<()> {
    let Upstream {
        client: up_client,
        remote: up_remote,
        admitted: up_admitted,
        closed: up_closed,
        pending_take: up_pending_take,
        approval: up_approval,
        caller: up_caller,
        writable,
        target_label,
    } = upstream;
    let reject_tasks = config.tasks.clone();
    config.tasks.spawn(async move {
        let mut decoder = RecordDecoder::upstream();
        while let Ok(Some(bytes)) = up_client.recv().await {
            let Ok(records) = decoder.push(&bytes) else {
                break;
            };
            let mut should_close = false;
            for rec in records {
                match rec {
                    UpstreamRecord::Take { take_id, .. } => {
                        if !writable {
                            let _ = up_client
                                .send(encode_attach_notice(&serde_json::json!({
                                    "kind": "error",
                                    "code": codes::REMOTE_WRITE_DISABLED,
                                })))
                                .await;
                            should_close = true;
                            break;
                        }
                        let Ok(encoded) = encode_upstream(&rec) else {
                            should_close = true;
                            break;
                        };
                        if up_admitted.load(Ordering::Acquire) {
                            if up_remote.send(encoded).await.is_err() {
                                should_close = true;
                                break;
                            }
                            continue;
                        }
                        let facts = ApprovalFacts {
                            action: "Take control of Terminal".to_owned(),
                            target: target_label.clone(),
                        };
                        let immediate_remote = Arc::clone(&up_remote);
                        let immediate_admitted = Arc::clone(&up_admitted);
                        let immediate_bytes = encoded.clone();

                        let deferred_remote = Arc::clone(&up_remote);
                        let deferred_closed = Arc::clone(&up_closed);
                        let deferred_pending = Arc::clone(&up_pending_take);
                        let (decision_tx, decision_rx) = oneshot::channel::<bool>();
                        let mut drop_guard = DeferredApprovalDropGuard {
                            fired: false,
                            notify_tx: Some(decision_tx),
                        };

                        let admit_res = up_approval
                            .admit(
                                up_caller.clone(),
                                facts,
                                Box::new(move || {
                                    Box::pin(async move {
                                        immediate_admitted.store(true, Ordering::Release);
                                        let sent =
                                            immediate_remote.send(immediate_bytes).await.is_ok();
                                        ApprovalResponse::AttachTake(sent)
                                    })
                                }),
                                Box::new(move || {
                                    Box::pin(async move {
                                        drop_guard.fired = true;
                                        if let Some(tx) = drop_guard.notify_tx.take() {
                                            let _ = tx.send(true);
                                        }
                                        if deferred_closed.load(Ordering::Acquire) {
                                            return ApprovalExecutionOutcome::Unavailable;
                                        }
                                        let (take_tx, take_rx) = oneshot::channel::<bool>();
                                        {
                                            let mut guard = deferred_pending.lock_unpoisoned();
                                            *guard = Some((take_id, take_tx));
                                        }
                                        if deferred_remote.send(encoded).await.is_err() {
                                            let mut guard = deferred_pending.lock_unpoisoned();
                                            if guard.as_ref().is_some_and(|(id, _)| *id == take_id)
                                            {
                                                *guard = None;
                                            }
                                            return ApprovalExecutionOutcome::Unavailable;
                                        }
                                        if let Ok(Ok(true)) =
                                            tokio::time::timeout(Duration::from_secs(8), take_rx)
                                                .await
                                        {
                                            ApprovalExecutionOutcome::Succeeded
                                        } else {
                                            let mut guard = deferred_pending.lock_unpoisoned();
                                            if guard.as_ref().is_some_and(|(id, _)| *id == take_id)
                                            {
                                                *guard = None;
                                            }
                                            ApprovalExecutionOutcome::Unavailable
                                        }
                                    })
                                }),
                            )
                            .await;

                        match admit_res {
                            Ok(ApprovalResponse::AttachTake(true)) => {}
                            Ok(ApprovalResponse::AttachTake(false) | _) => {
                                should_close = true;
                                break;
                            }
                            Err(ApprovalAdmissionError::ApprovalRequired { request_id }) => {
                                if up_client
                                    .send(encode_attach_notice(&serde_json::json!({
                                        "kind": "approval_required",
                                        "requestId": request_id,
                                    })))
                                    .await
                                    .is_err()
                                {
                                    should_close = true;
                                    break;
                                }
                                let reject_client = Arc::clone(&up_client);
                                let reject_closed = Arc::clone(&up_closed);
                                reject_tasks.spawn(async move {
                                    if matches!(decision_rx.await, Ok(false))
                                        && !reject_closed.load(Ordering::Acquire)
                                    {
                                        let _ = reject_client
                                            .send(encode_attach_notice(&serde_json::json!({
                                                "kind": "approval_rejected",
                                            })))
                                            .await;
                                    }
                                });
                            }
                            Err(ApprovalAdmissionError::CallerIdentityUnavailable) => {
                                let _ = up_client
                                    .send(encode_attach_notice(&serde_json::json!({
                                        "kind": "error",
                                        "code": "caller_identity_unavailable",
                                    })))
                                    .await;
                                should_close = true;
                                break;
                            }
                            Err(ApprovalAdmissionError::ApprovalUnavailable) => {
                                let _ = up_client
                                    .send(encode_attach_notice(&serde_json::json!({
                                        "kind": "error",
                                        "code": "approval_unavailable",
                                    })))
                                    .await;
                                should_close = true;
                                break;
                            }
                        }
                    }
                    UpstreamRecord::Input { .. } | UpstreamRecord::Resize { .. } => {
                        if !writable || !up_admitted.load(Ordering::Acquire) {
                            should_close = true;
                            break;
                        }
                        let Ok(encoded) = encode_upstream(&rec) else {
                            should_close = true;
                            break;
                        };
                        if up_remote.send(encoded).await.is_err() {
                            should_close = true;
                            break;
                        }
                    }
                    other => {
                        let Ok(encoded) = encode_upstream(&other) else {
                            should_close = true;
                            break;
                        };
                        if up_remote.send(encoded).await.is_err() {
                            should_close = true;
                            break;
                        }
                    }
                }
            }
            if should_close {
                break;
            }
        }
        up_closed.store(true, Ordering::Release);
        up_remote.close();
    })
}
