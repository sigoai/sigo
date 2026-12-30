//! Streaming Files RPC handlers: read file, watch, watch changes, read diff, and search.

use std::sync::Arc;

use prost::Message;
use sigo_protocol::files::v1::{
    FilesDiffHunk, ReadDiffHunksFrame, ReadDiffMetaFrame, ReadDiffRequest, ReadDiffResponse,
    ReadFileChunkFrame, ReadFileMetaFrame, ReadFileRequest, ReadFileResponse, SearchRequest,
    SearchResponse, WatchChangesEventFrame, WatchChangesReadyFrame, WatchChangesRequest,
    WatchChangesResponse, WatchEventFrame, WatchReadyFrame, WatchRequest, WatchResponse,
    read_diff_response, read_file_response, watch_changes_response, watch_response,
};
use sigo_rpc::{ResponseSink, RpcContext, Trailer};
use tokio::sync::watch;

use super::{SessionSlots, cancelled_trailer, revoked_trailer};
use crate::classification::{FILES_CHUNK_BYTES, FILES_IMAGE_MAX_BYTES};
use crate::config::WorkbenchCall;
use crate::diff::FILES_DIFF_DEADLINE;
use crate::error::FilesError;
use crate::git_changes::FILES_MAX_ACTIVE_CHANGES;
use crate::local_source::LocalFileBody;
use crate::manager::{FILES_FILE_READ_DEADLINE, FilesManager};
use crate::search::FILES_SEARCH_DEADLINE;
use crate::watch::FILES_MAX_ACTIVE_WATCHES;
use crate::{FilesOperationId, FilesSession};

pub(super) async fn handle_read_file_stream<C: WorkbenchCall>(
    req: ReadFileRequest,
    resp: ResponseSink<ReadFileResponse>,
    caller: &C,
    manager: &FilesManager,
) -> Result<(), Trailer> {
    let ctx = caller.rpc_context();
    if ctx.is_cancelled() {
        return Err(cancelled_trailer(ctx));
    }
    caller.record_activity();

    let root = req.root.parse().map_err(FilesError::into_trailer)?;
    let max_bytes = if req.has_max_bytes {
        if req.max_bytes == 0 || req.max_bytes > FILES_IMAGE_MAX_BYTES {
            return Err(FilesError::invalid_request("max_bytes is out of bounds.").into_trailer());
        }
        Some(req.max_bytes)
    } else {
        None
    };
    let purpose = req.purpose().into();

    let (op_tx, mut op_rx, _op_guard) = manager.register_operation(FilesOperationId::from_wire(
        &req.operation_id,
        caller.session_id(),
    ));
    let deadline_at = crate::numeric::instant_in(FILES_FILE_READ_DEADLINE);

    let prepared = {
        let mut prep_cancel = op_rx.clone();
        let prep_fut =
            manager.prepare_read_file(&root, &req.path, max_bytes, purpose, &mut prep_cancel);
        tokio::select! {
            res = prep_fut => res.map_err(FilesError::into_trailer)?,
            () = tokio::time::sleep_until(deadline_at) => {
                let _ = op_tx.send(true);
                return Err(FilesError::timeout("Operation timed out.").into_trailer());
            }
            () = ctx.cancelled() => {
                let _ = op_tx.send(true);
                return Err(cancelled_trailer(ctx));
            }
            _ = op_rx.wait_for(|&c| c) => {
                return Err(FilesError::cancelled().into_trailer());
            }
        }
    };

    let is_empty = matches!(prepared.body, LocalFileBody::Empty);
    let meta_frame = ReadFileResponse {
        frame: Some(read_file_response::Frame::Meta(ReadFileMetaFrame {
            meta: Some(prepared.meta.into()),
            done: is_empty,
            partial: prepared.partial,
        })),
    };
    if send_guarded(&resp, &meta_frame, ctx, &mut op_rx, Some(deadline_at)).await? {
        return Ok(());
    }

    match prepared.body {
        LocalFileBody::Empty => Ok(()),
        LocalFileBody::Buffered(bytes) => {
            let total_len = bytes.len();
            let mut offset = 0usize;
            for (seq, chunk) in (0u64..).zip(bytes.chunks(FILES_CHUNK_BYTES)) {
                if ctx.is_cancelled() {
                    return Err(cancelled_trailer(ctx));
                }
                if *op_rx.borrow() {
                    return Err(FilesError::cancelled().into_trailer());
                }
                let end = offset.saturating_add(chunk.len());
                let done = end == total_len;
                let chunk_msg = ReadFileResponse {
                    frame: Some(read_file_response::Frame::Chunk(ReadFileChunkFrame {
                        seq,
                        offset: offset as u64,
                        data: chunk.to_vec(),
                        done,
                    })),
                };
                if send_guarded(&resp, &chunk_msg, ctx, &mut op_rx, Some(deadline_at)).await? {
                    return Ok(());
                }
                offset = end;
            }
            Ok(())
        }
        LocalFileBody::Stream { mut rx, cancel_tx } => {
            // Peek one chunk ahead so we can accurately mark `done = true` on the final chunk.
            let mut seq = 0u64;
            let mut offset = 0u64;
            let mut current = match recv_chunk_guarded(&mut rx, ctx, &mut op_rx, deadline_at).await
            {
                Ok(v) => v,
                Err(err) => {
                    let _ = cancel_tx.send(true);
                    return Err(err);
                }
            };
            while let Some(chunk_bytes) = current {
                let next = match recv_chunk_guarded(&mut rx, ctx, &mut op_rx, deadline_at).await {
                    Ok(v) => v,
                    Err(err) => {
                        let _ = cancel_tx.send(true);
                        return Err(err);
                    }
                };
                let done = next.is_none();
                let chunk_len = chunk_bytes.len() as u64;
                let chunk_msg = ReadFileResponse {
                    frame: Some(read_file_response::Frame::Chunk(ReadFileChunkFrame {
                        seq,
                        offset,
                        data: chunk_bytes,
                        done,
                    })),
                };
                if let Err(err) =
                    send_guarded(&resp, &chunk_msg, ctx, &mut op_rx, Some(deadline_at)).await
                {
                    let _ = cancel_tx.send(true);
                    return Err(err);
                }
                offset = offset.saturating_add(chunk_len);
                seq = seq.saturating_add(1);
                current = next;
            }
            Ok(())
        }
    }
}

async fn recv_chunk_guarded(
    rx: &mut tokio::sync::mpsc::Receiver<Result<Vec<u8>, FilesError>>,
    ctx: &RpcContext,
    op_rx: &mut watch::Receiver<bool>,
    deadline_at: tokio::time::Instant,
) -> Result<Option<Vec<u8>>, Trailer> {
    if ctx.is_cancelled() {
        return Err(cancelled_trailer(ctx));
    }
    if *op_rx.borrow() {
        return Err(FilesError::cancelled().into_trailer());
    }
    tokio::select! {
        biased;
        () = ctx.cancelled() => Err(cancelled_trailer(ctx)),
        _ = op_rx.wait_for(|&c| c) => Err(FilesError::cancelled().into_trailer()),
        () = tokio::time::sleep_until(deadline_at) => {
            Err(FilesError::timeout("Operation timed out.").into_trailer())
        }
        item = rx.recv() => match item {
            Some(Ok(bytes)) => Ok(Some(bytes)),
            Some(Err(err)) => Err(err.into_trailer()),
            None => Ok(None),
        }
    }
}

/// Sends one typed response message after verifying cancellation and optional deadline.
/// Never drops `resp.send` mid-flight because `MuxStream` keeps `outgoing = Some(..)` until the
/// frame drains (dropping mid-send would prevent the final error trailer from being written).
/// Returns `Ok(true)` if the peer closed/cancelled cleanly on send.
async fn send_guarded<T: Message>(
    resp: &ResponseSink<T>,
    msg: &T,
    ctx: &RpcContext,
    op_rx: &mut watch::Receiver<bool>,
    deadline_at: Option<tokio::time::Instant>,
) -> Result<bool, Trailer> {
    if ctx.is_cancelled() {
        return Err(cancelled_trailer(ctx));
    }
    if *op_rx.borrow() {
        return Err(FilesError::cancelled().into_trailer());
    }
    if deadline_at.is_some_and(|d| tokio::time::Instant::now() >= d) {
        return Err(FilesError::timeout("Operation timed out.").into_trailer());
    }
    match resp.send(msg).await {
        Ok(()) => Ok(false),
        Err(_) => {
            if ctx.is_revoked() {
                Err(revoked_trailer())
            } else {
                Ok(true)
            }
        }
    }
}

pub(super) async fn handle_watch_stream<C: WorkbenchCall>(
    req: WatchRequest,
    resp: ResponseSink<WatchResponse>,
    caller: &C,
    manager: &FilesManager,
    active_watches: &Arc<SessionSlots>,
) -> Result<(), Trailer> {
    let ctx = caller.rpc_context();
    if ctx.is_cancelled() {
        return Err(cancelled_trailer(ctx));
    }
    caller.record_activity();

    let root = req.root.parse().map_err(FilesError::into_trailer)?;

    let session_id = FilesSession::for_call(&req.session_id, caller.session_id());
    let _slot = active_watches
        .acquire(&session_id, FILES_MAX_ACTIVE_WATCHES)
        .ok_or_else(|| {
            FilesError::limit_exceeded("Too many active Files watch subscriptions.").into_trailer()
        })?;

    let (op_tx, mut op_rx, _op_guard) = manager.register_operation(FilesOperationId::from_wire(
        &req.operation_id,
        caller.session_id(),
    ));
    let mut start_cancel = op_rx.clone();
    let (managed, mut watch_sub, mut agent_sub) = {
        let start_fut = manager.watch_root(&root, session_id, &mut start_cancel);
        tokio::select! {
            res = start_fut => res.map_err(FilesError::into_trailer)?,
            () = ctx.cancelled() => {
                let _ = op_tx.send(true);
                return Err(cancelled_trailer(ctx));
            }
            _ = op_rx.wait_for(|&c| c) => {
                return Err(FilesError::cancelled().into_trailer());
            }
        }
    };

    // Acknowledge readiness before streaming events (matches TS `watch.ok`).
    let ready_frame = WatchResponse {
        frame: Some(watch_response::Frame::Ready(WatchReadyFrame {
            root: req.root.clone(),
        })),
    };
    if send_guarded(&resp, &ready_frame, ctx, &mut op_rx, None).await? {
        return Ok(());
    }

    let mut seq = 0u64;
    let scoped = managed.scoped_file_path.clone();

    // Deliver any currently active local agent writes immediately after ready.
    if !managed.is_remote_machine {
        let initial_writes: Vec<_> = manager
            .agent_write_tracker()
            .get_active_writes(&managed.resolved.root_path)
            .into_iter()
            .filter(|w| scoped.as_deref().is_none_or(|s| w.path == s))
            .collect();
        if !initial_writes.is_empty() {
            seq = seq.saturating_add(1);
            let frame = WatchResponse {
                frame: Some(watch_response::Frame::Event(WatchEventFrame {
                    root: req.root.clone(),
                    seq,
                    dirs: Vec::new(),
                    files: Vec::new(),
                    git_meta_changed: false,
                    changes_changed: false,
                    branch: String::new(),
                    has_branch: false,
                    branch_present: false,
                    overflow: false,
                    agent_writes: initial_writes.into_iter().map(Into::into).collect(),
                    has_agent_writes: true,
                })),
            };
            if send_guarded(&resp, &frame, ctx, &mut op_rx, None).await? {
                return Ok(());
            }
        }
    }

    loop {
        let next_frame: Option<WatchResponse> = tokio::select! {
            biased;
            () = ctx.cancelled() => {
                return if ctx.is_revoked() {
                    Err(revoked_trailer())
                } else {
                    Ok(())
                };
            }
            _ = op_rx.wait_for(|&c| c) => return Ok(()),
            maybe_notice = watch_sub.recv() => {
                let Some(notice) = maybe_notice else { return Ok(()) };
                let (dirs, files, git_meta_changed, changes_changed, branch_opt) =
                    if let Some(ref scoped_path) = scoped {
                        let filtered: Vec<_> = notice
                            .files
                            .into_iter()
                            .filter(|item| item.path == *scoped_path)
                            .collect();
                        if filtered.is_empty() && !notice.overflow {
                            continue;
                        }
                        (Vec::new(), filtered, false, false, None)
                    } else {
                        (
                            notice.dirs,
                            notice.files,
                            notice.git_meta_changed,
                            notice.changes_changed,
                            notice.branch,
                        )
                    };
                seq = seq.saturating_add(1);
                let (branch_present, has_branch, branch) = match branch_opt {
                    Some(Some(b)) => (true, true, b),
                    Some(None) => (true, false, String::new()),
                    None => (false, false, String::new()),
                };
                Some(WatchResponse {
                    frame: Some(watch_response::Frame::Event(WatchEventFrame {
                        root: req.root.clone(),
                        seq,
                        dirs,
                        files: files.into_iter().map(Into::into).collect(),
                        git_meta_changed,
                        changes_changed,
                        branch,
                        has_branch,
                        branch_present,
                        overflow: notice.overflow,
                        agent_writes: Vec::new(),
                        has_agent_writes: false,
                    })),
                })
            }
            maybe_writes = async {
                match agent_sub.as_mut() {
                    Some(sub) => sub.recv().await,
                    None => std::future::pending().await,
                }
            }, if agent_sub.is_some() => {
                let Some(writes) = maybe_writes else { return Ok(()) };
                let filtered: Vec<_> = if let Some(ref scoped_path) = scoped {
                    writes.into_iter().filter(|w| w.path == *scoped_path).collect()
                } else {
                    writes
                };
                seq = seq.saturating_add(1);
                Some(WatchResponse {
                    frame: Some(watch_response::Frame::Event(WatchEventFrame {
                        root: req.root.clone(),
                        seq,
                        dirs: Vec::new(),
                        files: Vec::new(),
                        git_meta_changed: false,
                        changes_changed: false,
                        branch: String::new(),
                        has_branch: false,
                        branch_present: false,
                        overflow: false,
                        agent_writes: filtered.into_iter().map(Into::into).collect(),
                        has_agent_writes: true,
                    })),
                })
            }
        };

        if let Some(frame) = next_frame
            && send_guarded(&resp, &frame, ctx, &mut op_rx, None).await?
        {
            return Ok(());
        }
    }
}

pub(super) async fn handle_watch_changes_stream<C: WorkbenchCall>(
    req: WatchChangesRequest,
    resp: ResponseSink<WatchChangesResponse>,
    caller: &C,
    manager: &FilesManager,
    active_changes: &Arc<SessionSlots>,
) -> Result<(), Trailer> {
    let ctx = caller.rpc_context();
    if ctx.is_cancelled() {
        return Err(cancelled_trailer(ctx));
    }
    caller.record_activity();

    let root = req.root.parse().map_err(FilesError::into_trailer)?;

    let session_id = FilesSession::for_call(&req.session_id, caller.session_id());
    let _slot = active_changes
        .acquire(&session_id, FILES_MAX_ACTIVE_CHANGES)
        .ok_or_else(|| {
            FilesError::limit_exceeded("Too many active Files change subscriptions.").into_trailer()
        })?;

    let (_op_tx, mut op_rx, _op_guard) = manager.register_operation(FilesOperationId::from_wire(
        &req.operation_id,
        caller.session_id(),
    ));
    let (_managed, mut sub) = manager
        .watch_changes(&root, session_id)
        .map_err(FilesError::into_trailer)?;

    let ready_frame = WatchChangesResponse {
        frame: Some(watch_changes_response::Frame::Ready(
            WatchChangesReadyFrame {
                root: req.root.clone(),
            },
        )),
    };
    if send_guarded(&resp, &ready_frame, ctx, &mut op_rx, None).await? {
        return Ok(());
    }

    let mut seq = 0u64;
    loop {
        let snapshot = tokio::select! {
            biased;
            () = ctx.cancelled() => {
                return if ctx.is_revoked() {
                    Err(revoked_trailer())
                } else {
                    Ok(())
                };
            }
            _ = op_rx.wait_for(|&c| c) => return Ok(()),
            maybe_snap = sub.recv() => {
                let Some(snap) = maybe_snap else { return Ok(()) };
                snap
            }
        };
        seq = seq.saturating_add(1);
        let frame = WatchChangesResponse {
            frame: Some(watch_changes_response::Frame::Event(
                WatchChangesEventFrame {
                    root: req.root.clone(),
                    seq,
                    snapshot: Some(snapshot.into()),
                },
            )),
        };
        if send_guarded(&resp, &frame, ctx, &mut op_rx, None).await? {
            return Ok(());
        }
    }
}

/// Target maximum encoded bytes per streamed `ReadDiffHunksFrame` (stays well under 1 MiB mux frame).
const DIFF_CHUNK_TARGET_BYTES: usize = 256 * 1024;

pub(super) async fn handle_read_diff_stream<C: WorkbenchCall>(
    req: ReadDiffRequest,
    resp: ResponseSink<ReadDiffResponse>,
    caller: &C,
    manager: &FilesManager,
) -> Result<(), Trailer> {
    let ctx = caller.rpc_context();
    if ctx.is_cancelled() {
        return Err(cancelled_trailer(ctx));
    }
    caller.record_activity();

    let root = req.root.parse().map_err(FilesError::into_trailer)?;

    let (op_tx, mut op_rx, _op_guard) = manager.register_operation(FilesOperationId::from_wire(
        &req.operation_id,
        caller.session_id(),
    ));
    let deadline_at = crate::numeric::instant_in(FILES_DIFF_DEADLINE);

    let mut diff_cancel = op_rx.clone();
    let result = {
        let diff_fut = manager.read_diff(&root, &req.path, &mut diff_cancel);
        tokio::select! {
            res = diff_fut => res.map_err(FilesError::into_trailer)?,
            () = tokio::time::sleep_until(deadline_at) => {
                let _ = op_tx.send(true);
                return Err(FilesError::timeout("Git diff timed out.").into_trailer());
            }
            () = ctx.cancelled() => {
                let _ = op_tx.send(true);
                return Err(cancelled_trailer(ctx));
            }
            _ = op_rx.wait_for(|&c| c) => {
                return Err(FilesError::cancelled().into_trailer());
            }
        }
    };

    let done_with_meta = result.hunks.is_empty();
    let meta_frame = ReadDiffResponse {
        frame: Some(read_diff_response::Frame::Meta(ReadDiffMetaFrame {
            meta: Some(result.meta.into()),
            done: done_with_meta,
        })),
    };
    if send_guarded(&resp, &meta_frame, ctx, &mut op_rx, Some(deadline_at)).await? {
        return Ok(());
    }

    if done_with_meta {
        return Ok(());
    }

    // Batch hunks into bounded frames so even multi-megabyte diffs never exceed the mux frame cap.
    let mut batches: Vec<Vec<FilesDiffHunk>> = Vec::new();
    let mut current_batch: Vec<FilesDiffHunk> = Vec::new();
    let mut current_bytes = 0usize;
    for hunk in result.hunks {
        let hunk = FilesDiffHunk::from(hunk);
        let hunk_size = hunk.encoded_len();
        if !current_batch.is_empty()
            && current_bytes.saturating_add(hunk_size) > DIFF_CHUNK_TARGET_BYTES
        {
            batches.push(std::mem::take(&mut current_batch));
            current_bytes = 0;
        }
        current_bytes = current_bytes.saturating_add(hunk_size);
        current_batch.push(hunk);
    }
    if !current_batch.is_empty() {
        batches.push(current_batch);
    }

    let total_batches = batches.len();
    for (idx, hunks) in batches.into_iter().enumerate() {
        let done = idx.saturating_add(1) == total_batches;
        let chunk_frame = ReadDiffResponse {
            frame: Some(read_diff_response::Frame::Hunks(ReadDiffHunksFrame {
                seq: idx as u64,
                hunks,
                done,
            })),
        };
        if send_guarded(&resp, &chunk_frame, ctx, &mut op_rx, Some(deadline_at)).await? {
            return Ok(());
        }
    }

    Ok(())
}

pub(super) async fn handle_search_stream<C: WorkbenchCall>(
    req: SearchRequest,
    resp: ResponseSink<SearchResponse>,
    caller: &C,
    manager: &FilesManager,
) -> Result<(), Trailer> {
    let ctx = caller.rpc_context();
    if ctx.is_cancelled() {
        return Err(cancelled_trailer(ctx));
    }
    caller.record_activity();

    let root = req.root.parse().map_err(FilesError::into_trailer)?;
    let limit = req.has_limit.then_some(req.limit);

    let (op_tx, mut op_rx, _op_guard) = manager.register_operation(FilesOperationId::from_wire(
        &req.operation_id,
        caller.session_id(),
    ));
    let deadline_at = crate::numeric::instant_in(FILES_SEARCH_DEADLINE);

    let mut search_cancel = op_rx.clone();
    let chunks = {
        let search_fut = manager.search(&root, &req.query, limit, &mut search_cancel);
        tokio::select! {
            res = search_fut => res.map_err(FilesError::into_trailer)?,
            () = tokio::time::sleep_until(deadline_at) => {
                let _ = op_tx.send(true);
                return Err(FilesError::timeout("Search timed out.").into_trailer());
            }
            () = ctx.cancelled() => {
                let _ = op_tx.send(true);
                return Err(cancelled_trailer(ctx));
            }
            _ = op_rx.wait_for(|&c| c) => {
                return Err(FilesError::cancelled().into_trailer());
            }
        }
    };

    for chunk in chunks {
        if send_guarded(&resp, &chunk.into(), ctx, &mut op_rx, Some(deadline_at)).await? {
            return Ok(());
        }
    }

    Ok(())
}
