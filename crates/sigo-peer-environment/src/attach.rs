//! Local `AttachTerminal` raw stream handshake and bidirectional rev-7 records tunnel.

use std::any::Any;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use prost::Message;
use sigo_channel::session::MuxStream;
use sigo_protocol::environment::v1::{
    PeerEnvironmentOutcome, RemoteTerminalAttachInit, RemoteTerminalAttachReply,
};
use sigo_records::records::{
    DownstreamRecord, RecordDecoder, TakeResult, UpstreamRecord, encode_upstream,
};
use sigo_rpc::RpcContext;
use sigo_types::error::codes;
use sigo_types::sync::MutexExt;
use tokio::sync::oneshot;

use crate::config::Config;
use crate::peer::PrepareOutcome;
use crate::pool::PeerEnvironmentPool;
use crate::ports::{
    ApprovalAdmissionError, ApprovalExecutionOutcome, ApprovalFacts, ApprovalGatePort,
    ApprovalResponse, PeerIdentityPort,
};
use crate::prepare::is_valid_target;

/// 4-byte zero sentinel prefixing JSON control notices from daemon to CLI on the
/// `AttachTerminal` stream. Valid rev-7 binary terminal records always have `length >= 1`,
/// so `[0, 0, 0, 0]` is collision-free and requires no proto changes.
pub const ATTACH_NOTICE_SENTINEL: [u8; 4] = [0, 0, 0, 0];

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

async fn send_attach_reply(
    stream: &MuxStream,
    outcome: PeerEnvironmentOutcome,
    writable: bool,
    verification_code: String,
    pending_expires_at_ms: i64,
    error_code: String,
) {
    let _ = stream
        .send(
            RemoteTerminalAttachReply {
                outcome: outcome as i32,
                writable,
                verification_code,
                pending_expires_at_ms,
                error_code,
            }
            .encode_to_vec(),
        )
        .await;
    stream.close();
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn handle_attach_stream(
    config: &Config,
    pool: &PeerEnvironmentPool,
    identity: Arc<dyn PeerIdentityPort>,
    approval: Arc<dyn ApprovalGatePort>,
    client_stream: Arc<MuxStream>,
    caller_identity: Arc<dyn Any + Send + Sync>,
    ctx: RpcContext,
    handshake_timeout: Duration,
) {
    let init_bytes = tokio::select! {
        biased;
        () = ctx.cancelled() => {
            client_stream.reset();
            return;
        }
        res = tokio::time::timeout(handshake_timeout, client_stream.recv()) => {
            match res {
                Ok(Ok(Some(bytes))) => bytes,
                _ => {
                    client_stream.reset();
                    return;
                }
            }
        }
    };
    let Ok(init) = RemoteTerminalAttachInit::decode(init_bytes.as_slice()) else {
        client_stream.reset();
        return;
    };
    let Some(target) = init.target else {
        send_attach_reply(
            &client_stream,
            PeerEnvironmentOutcome::Error,
            false,
            String::new(),
            0,
            "failed".to_owned(),
        )
        .await;
        return;
    };
    let target_label = format!(
        "{} / {} / {}",
        init.environment_id, init.core_id, init.terminal_id
    );

    let ready = if !is_valid_target(&target) {
        PrepareOutcome::Error("failed")
    } else {
        pool.prepare(target.clone(), handshake_timeout).await
    };
    let ready = match ready {
        PrepareOutcome::Ready(r) => r,
        PrepareOutcome::Pending {
            code,
            expires_at_ms,
        } => {
            send_attach_reply(
                &client_stream,
                PeerEnvironmentOutcome::Pending,
                false,
                code,
                expires_at_ms,
                String::new(),
            )
            .await;
            return;
        }
        PrepareOutcome::Error(code) => {
            send_attach_reply(
                &client_stream,
                PeerEnvironmentOutcome::Error,
                false,
                String::new(),
                0,
                code.to_owned(),
            )
            .await;
            return;
        }
    };

    let Ok(remote_stream) = ready.peer.open_target_terminal_records_stream() else {
        pool.evict(ready.scope, Arc::clone(&ready.peer)).await;
        send_attach_reply(
            &client_stream,
            PeerEnvironmentOutcome::Error,
            false,
            String::new(),
            0,
            "computer_offline".to_owned(),
        )
        .await;
        return;
    };

    let _ = identity;
    let writable = config.allow_remote_writes && ready.status.allow_remote_writes;
    let reply = RemoteTerminalAttachReply {
        outcome: PeerEnvironmentOutcome::Ready as i32,
        writable,
        verification_code: String::new(),
        pending_expires_at_ms: 0,
        error_code: String::new(),
    };
    if client_stream.send(reply.encode_to_vec()).await.is_err() {
        remote_stream.reset();
        return;
    }

    let client_arc = client_stream;
    let remote_arc = Arc::new(remote_stream);
    let admitted = Arc::new(AtomicBool::new(false));
    let closed = Arc::new(AtomicBool::new(false));
    type PendingAttachTake = Arc<StdMutex<Option<(u32, oneshot::Sender<bool>)>>>;
    let pending_take: PendingAttachTake = Arc::new(StdMutex::new(None));

    let tasks = config.tasks.clone();
    let up_client = Arc::clone(&client_arc);
    let up_remote = Arc::clone(&remote_arc);
    let up_admitted = Arc::clone(&admitted);
    let up_closed = Arc::clone(&closed);
    let up_pending_take = Arc::clone(&pending_take);
    let up_approval = Arc::clone(&approval);
    let up_caller = Arc::clone(&caller_identity);
    let reject_tasks = config.tasks.clone();
    let up_task = tasks.spawn(async move {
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
                                Arc::clone(&up_caller),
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
                                        match tokio::time::timeout(Duration::from_secs(8), take_rx)
                                            .await
                                        {
                                            Ok(Ok(true)) => ApprovalExecutionOutcome::Succeeded,
                                            _ => {
                                                let mut guard = deferred_pending.lock_unpoisoned();
                                                if guard
                                                    .as_ref()
                                                    .is_some_and(|(id, _)| *id == take_id)
                                                {
                                                    *guard = None;
                                                }
                                                ApprovalExecutionOutcome::Unavailable
                                            }
                                        }
                                    })
                                }),
                            )
                            .await;

                        match admit_res {
                            Ok(ApprovalResponse::AttachTake(true)) => {}
                            Ok(ApprovalResponse::AttachTake(false)) | Ok(_) => {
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
    });

    let down_client = Arc::clone(&client_arc);
    let down_remote = Arc::clone(&remote_arc);
    let down_admitted = Arc::clone(&admitted);
    let down_closed = Arc::clone(&closed);
    let down_pending_take = Arc::clone(&pending_take);
    let down_task = config.tasks.spawn(async move {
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
        if let Some((_, tx)) = down_pending_take.lock_unpoisoned().take() {
            let _ = tx.send(false);
        }
        down_client.close();
    });

    let mut up_task = up_task;
    let mut down_task = down_task;
    tokio::select! {
        () = ctx.cancelled() => {
            closed.store(true, Ordering::Release);
            up_task.abort();
            down_task.abort();
            if let Some((_, tx)) = pending_take.lock_unpoisoned().take() {
                let _ = tx.send(false);
            }
        }
        _ = async {
            let _ = tokio::join!(&mut up_task, &mut down_task);
        } => {}
    }
    client_arc.close();
    remote_arc.close();
}
