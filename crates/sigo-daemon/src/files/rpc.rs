//! Protobuf RPC handlers for `sigo.files.v1.FilesService` with declarative `WorkbenchCtx`
//! authorization, explicit + mux `RESET` cancellation, and immediate `AccessRevocationWatch`
//! stream teardown.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use prost::Message;
use sigo_protocol::DOMAIN_CODE_DEVICE_REVOKED;
use sigo_protocol::files::v1::{
    CancelOperationRequest, CancelOperationResponse, FilesDiffHunk, FilesFileReadPurpose,
    FilesHelloRequest, FilesHelloResponse, FilesService, FilesTerminalResolveMode, ListDirRequest,
    ListDirResponse, OpenRootForFileRequest, OpenRootForFileResponse, OpenRootForSpaceRequest,
    OpenRootForSpaceResponse, OpenRootRequest, OpenRootResponse, ReadDiffHunksFrame,
    ReadDiffMetaFrame, ReadDiffRequest, ReadDiffResponse, ReadFileChunkFrame, ReadFileMetaFrame,
    ReadFileRequest, ReadFileResponse, ResolveTerminalPathRequest, ResolveTerminalPathResponse,
    SearchRequest, SearchResponse, SetOpenFilesRequest, SetOpenFilesResponse, SetVisibilityRequest,
    SetVisibilityResponse, WatchChangesEventFrame, WatchChangesReadyFrame, WatchChangesRequest,
    WatchChangesResponse, WatchEventFrame, WatchReadyFrame, WatchRequest, WatchResponse,
    read_diff_response, read_file_response, watch_changes_response, watch_response,
};
use sigo_rpc::{ResponseSink, RpcContext, RpcServer, StatusCode, Trailer};
use sigo_types::sync::MutexExt;
use tokio::sync::watch;

use crate::access::SessionCaller;
use crate::files::classification::{FILES_CHUNK_BYTES, FILES_IMAGE_MAX_BYTES};
use crate::files::diff::FILES_DIFF_DEADLINE;
use crate::files::git_changes::FILES_MAX_ACTIVE_CHANGES;
use crate::files::local_source::LocalFileBody;
use crate::files::search::FILES_SEARCH_DEADLINE;
use crate::files::watch::FILES_MAX_ACTIVE_WATCHES;
use crate::files::{
    FILES_CHANNEL_VERSION, FILES_DIR_LIST_DEADLINE, FILES_FILE_READ_DEADLINE,
    FILES_MAX_CONCURRENT_OPS, FILES_MAX_FRAME_BYTES, FILES_ROOT_OPEN_DEADLINE,
    FILES_TERMINAL_RESOLVE_DEADLINE, FilesError,
};
use crate::rpc_auth::{DaemonAuthorizer, WorkbenchCtx};
use crate::rpc_server::DaemonRpcState;

mod source_comparison;

/// Registers the still-unmigrated `SourceComparisonService` handlers on `server`.
pub fn register_source_comparison_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    source_comparison::register(server, state, caller);
}

fn resolve_session_id(requested: &str, caller: &SessionCaller) -> String {
    if !requested.is_empty() {
        return requested.to_owned();
    }
    match caller {
        SessionCaller::Relay(relay) => format!("relay:{}", relay.device_id),
        SessionCaller::Local(_) => "local".to_owned(),
    }
}

/// Tracks active watch/changes subscriptions per client `session_id` on the global `Files` service.
#[derive(Default)]
struct SessionSlots {
    counts: Mutex<HashMap<String, usize>>,
}

struct SessionSlotGuard {
    slots: Arc<SessionSlots>,
    session_id: String,
}

impl SessionSlots {
    fn acquire(self: &Arc<Self>, session_id: &str, max: usize) -> Option<SessionSlotGuard> {
        let mut counts = self.counts.lock_unpoisoned();
        let entry = counts.entry(session_id.to_owned()).or_insert(0);
        if *entry >= max {
            return None;
        }
        *entry += 1;
        Some(SessionSlotGuard {
            slots: Arc::clone(self),
            session_id: session_id.to_owned(),
        })
    }
}

impl Drop for SessionSlotGuard {
    fn drop(&mut self) {
        let mut counts = self.slots.counts.lock_unpoisoned();
        if let Some(count) = counts.get_mut(&self.session_id) {
            if *count <= 1 {
                counts.remove(&self.session_id);
            } else {
                *count -= 1;
            }
        }
    }
}

fn revoked_trailer() -> Trailer {
    Trailer::error(
        StatusCode::Unauthenticated,
        DOMAIN_CODE_DEVICE_REVOKED,
        "Device was revoked.",
    )
}

async fn wait_revoked(rx: &mut Option<watch::Receiver<bool>>) {
    if let Some(rx) = rx {
        let _ = rx.wait_for(|&revoked| revoked).await;
    } else {
        std::future::pending::<()>().await;
    }
}

fn is_revoked_now(rx: &Option<watch::Receiver<bool>>) -> bool {
    rx.as_ref().is_some_and(|r| *r.borrow())
}

/// Runs a cancellable Files future for an already-authorized `WorkbenchCtx` caller with combined
/// mux cancellation (`ctx`), explicit `CancelOperation`, `AccessRevocationWatch` immediate
/// teardown, and server deadline.
async fn run_cancellable<T, F>(
    state: &DaemonRpcState,
    caller: &SessionCaller,
    ctx: &RpcContext,
    operation_id: &str,
    deadline: Duration,
    make_fut: F,
) -> Result<T, Trailer>
where
    F: FnOnce(
        watch::Receiver<bool>,
    )
        -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<T, FilesError>> + Send>>,
{
    let mut revocation_rx = caller
        .relay_context()
        .and_then(|relay| relay.revocation_receiver());
    if is_revoked_now(&revocation_rx) {
        return Err(revoked_trailer());
    }
    if let Some(relay) = caller.relay_context() {
        relay.record_activity(&state.access);
    }

    let (op_tx, op_rx, _guard) = state.files.register_operation(operation_id);
    let fut = make_fut(op_rx);
    tokio::pin!(fut);

    tokio::select! {
        res = tokio::time::timeout(deadline, &mut fut) => match res {
            Ok(Ok(val)) => Ok(val),
            Ok(Err(err)) => Err(err.into_trailer()),
            Err(_) => {
                let _ = op_tx.send(true);
                Err(FilesError::timeout("Operation timed out.").into_trailer())
            }
        },
        _ = ctx.cancelled() => {
            let _ = op_tx.send(true);
            Err(FilesError::cancelled().into_trailer())
        }
        _ = wait_revoked(&mut revocation_rx), if revocation_rx.is_some() => {
            let _ = op_tx.send(true);
            Err(revoked_trailer())
        }
    }
}

/// Authorizes and runs a cancellable Files future for legacy unmigrated `SourceComparisonService`.
async fn run_guarded<T, F>(
    state: &DaemonRpcState,
    caller: &SessionCaller,
    ctx: &RpcContext,
    operation_id: &str,
    deadline: Duration,
    make_fut: F,
) -> Result<T, Trailer>
where
    F: FnOnce(
        watch::Receiver<bool>,
    )
        -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<T, FilesError>> + Send>>,
{
    caller.require_workbench_access(&state.access)?;
    run_cancellable(state, caller, ctx, operation_id, deadline, make_fut).await
}

/// Generated `sigo.files.v1.FilesService` implementation mounted on `DaemonRouter`.
pub struct Files {
    state: Arc<DaemonRpcState>,
    active_watches: Arc<SessionSlots>,
    active_changes: Arc<SessionSlots>,
}

impl Files {
    pub fn new(state: Arc<DaemonRpcState>) -> Self {
        Self {
            state,
            active_watches: Arc::new(SessionSlots::default()),
            active_changes: Arc::new(SessionSlots::default()),
        }
    }
}

impl FilesService<DaemonAuthorizer> for Files {
    async fn files_hello(
        &self,
        caller: WorkbenchCtx,
        _request: FilesHelloRequest,
    ) -> Result<FilesHelloResponse, Trailer> {
        if let Some(relay) = caller.caller().relay_context() {
            relay.record_activity(&self.state.access);
        }
        Ok(FilesHelloResponse {
            version: FILES_CHANNEL_VERSION,
            max_frame_bytes: FILES_MAX_FRAME_BYTES,
            max_concurrent_ops: FILES_MAX_CONCURRENT_OPS,
        })
    }

    async fn open_root(
        &self,
        caller: WorkbenchCtx,
        request: OpenRootRequest,
    ) -> Result<OpenRootResponse, Trailer> {
        let Some(reference) = request.reference else {
            return Err(FilesError::invalid_request("Missing terminal reference.").into_trailer());
        };
        let env_id = self.state.environment_id();
        let files = self.state.files.clone();
        let streams = self.state.streams.clone();
        let root = run_cancellable(
            &self.state,
            caller.caller(),
            caller.call(),
            &request.operation_id,
            FILES_ROOT_OPEN_DEADLINE,
            move |mut cancel| {
                Box::pin(async move {
                    files
                        .open_root(&streams, &env_id, &reference, &mut cancel)
                        .await
                })
            },
        )
        .await?;
        Ok(OpenRootResponse { root: Some(root) })
    }

    async fn open_root_for_file(
        &self,
        caller: WorkbenchCtx,
        request: OpenRootForFileRequest,
    ) -> Result<OpenRootForFileResponse, Trailer> {
        let env_id = self.state.environment_id();
        if request.environment_id != env_id {
            return Err(
                FilesError::root_not_found("Target core could not be found.").into_trailer(),
            );
        }
        let files = self.state.files.clone();
        let streams = self.state.streams.clone();
        let core_id = request.core_id;
        let path = request.path;
        let (root, relative_path) = run_cancellable(
            &self.state,
            caller.caller(),
            caller.call(),
            &request.operation_id,
            FILES_ROOT_OPEN_DEADLINE,
            move |mut cancel| {
                Box::pin(async move {
                    files
                        .open_root_for_file(&streams, &env_id, &core_id, &path, &mut cancel)
                        .await
                })
            },
        )
        .await?;
        Ok(OpenRootForFileResponse {
            root: Some(root),
            relative_path,
        })
    }

    async fn open_root_for_space(
        &self,
        caller: WorkbenchCtx,
        request: OpenRootForSpaceRequest,
    ) -> Result<OpenRootForSpaceResponse, Trailer> {
        let env_id = self.state.environment_id();
        if request.environment_id != env_id {
            return Err(
                FilesError::root_not_found("Space folder could not be found.").into_trailer(),
            );
        }
        let files = self.state.files.clone();
        let streams = self.state.streams.clone();
        let core_id = request.core_id;
        let space_id = request.space_id;
        let root = run_cancellable(
            &self.state,
            caller.caller(),
            caller.call(),
            &request.operation_id,
            FILES_ROOT_OPEN_DEADLINE,
            move |mut cancel| {
                Box::pin(async move {
                    files
                        .open_root_for_space(&streams, &env_id, &core_id, &space_id, &mut cancel)
                        .await
                })
            },
        )
        .await?;
        Ok(OpenRootForSpaceResponse { root: Some(root) })
    }

    async fn resolve_terminal_path(
        &self,
        caller: WorkbenchCtx,
        request: ResolveTerminalPathRequest,
    ) -> Result<ResolveTerminalPathResponse, Trailer> {
        let Some(reference) = request.reference else {
            return Err(FilesError::invalid_request("Missing terminal reference.").into_trailer());
        };
        let Some(target) = request.target else {
            return Err(FilesError::invalid_request("Missing terminal path target.").into_trailer());
        };
        let mode = match FilesTerminalResolveMode::try_from(request.mode) {
            Ok(FilesTerminalResolveMode::Check) => FilesTerminalResolveMode::Check,
            _ => FilesTerminalResolveMode::Open,
        };
        let env_id = self.state.environment_id();
        let files = self.state.files.clone();
        let streams = self.state.streams.clone();
        let out = run_cancellable(
            &self.state,
            caller.caller(),
            caller.call(),
            &request.operation_id,
            FILES_TERMINAL_RESOLVE_DEADLINE,
            move |mut cancel| {
                Box::pin(async move {
                    files
                        .resolve_terminal_path(
                            &streams,
                            &env_id,
                            &reference,
                            &target,
                            mode,
                            &mut cancel,
                        )
                        .await
                })
            },
        )
        .await?;
        Ok(ResolveTerminalPathResponse {
            found: out.found,
            root: out.root,
            relative_path: out.relative_path.unwrap_or_default(),
            matched_literal: out.matched_literal,
        })
    }

    async fn list_dir(
        &self,
        caller: WorkbenchCtx,
        request: ListDirRequest,
    ) -> Result<ListDirResponse, Trailer> {
        if request.root.is_empty() || request.root.len() > 128 {
            return Err(FilesError::invalid_request("Invalid root handle.").into_trailer());
        }
        let root_handle = request.root;
        let req_path = request.path;
        let files = self.state.files.clone();
        let streams = self.state.streams.clone();
        let root_for_resp = root_handle.clone();
        let (normalized_path, listed) = run_cancellable(
            &self.state,
            caller.caller(),
            caller.call(),
            &request.operation_id,
            FILES_DIR_LIST_DEADLINE,
            move |mut cancel| {
                Box::pin(async move {
                    files
                        .list_dir(&streams, &root_handle, &req_path, &mut cancel)
                        .await
                })
            },
        )
        .await?;
        Ok(ListDirResponse {
            root: root_for_resp,
            path: normalized_path,
            entries: listed.entries,
            truncated: listed.truncated,
        })
    }

    async fn read_file(
        &self,
        caller: WorkbenchCtx,
        request: ReadFileRequest,
        responses: ResponseSink<ReadFileResponse>,
    ) -> Result<(), Trailer> {
        handle_read_file_stream(request, responses, &caller, &self.state).await
    }

    async fn cancel_operation(
        &self,
        _caller: WorkbenchCtx,
        request: CancelOperationRequest,
    ) -> Result<CancelOperationResponse, Trailer> {
        let cancelled = self.state.files.cancel_operation(&request.operation_id);
        Ok(CancelOperationResponse { cancelled })
    }

    async fn watch(
        &self,
        caller: WorkbenchCtx,
        request: WatchRequest,
        responses: ResponseSink<WatchResponse>,
    ) -> Result<(), Trailer> {
        handle_watch_stream(
            request,
            responses,
            &caller,
            &self.state,
            &self.active_watches,
        )
        .await
    }

    async fn watch_changes(
        &self,
        caller: WorkbenchCtx,
        request: WatchChangesRequest,
        responses: ResponseSink<WatchChangesResponse>,
    ) -> Result<(), Trailer> {
        handle_watch_changes_stream(
            request,
            responses,
            &caller,
            &self.state,
            &self.active_changes,
        )
        .await
    }

    async fn read_diff(
        &self,
        caller: WorkbenchCtx,
        request: ReadDiffRequest,
        responses: ResponseSink<ReadDiffResponse>,
    ) -> Result<(), Trailer> {
        handle_read_diff_stream(request, responses, &caller, &self.state).await
    }

    async fn set_visibility(
        &self,
        caller: WorkbenchCtx,
        request: SetVisibilityRequest,
    ) -> Result<SetVisibilityResponse, Trailer> {
        if let Some(relay) = caller.caller().relay_context() {
            relay.record_activity(&self.state.access);
        }
        let sid = resolve_session_id(&request.session_id, caller.caller());
        self.state.files.set_visibility(&sid, request.visible);
        Ok(SetVisibilityResponse {})
    }

    async fn set_open_files(
        &self,
        caller: WorkbenchCtx,
        request: SetOpenFilesRequest,
    ) -> Result<SetOpenFilesResponse, Trailer> {
        if request.root.is_empty() || request.root.len() > 128 {
            return Err(FilesError::invalid_request("Invalid root handle.").into_trailer());
        }
        if let Some(relay) = caller.caller().relay_context() {
            relay.record_activity(&self.state.access);
        }
        let sid = resolve_session_id(&request.session_id, caller.caller());
        self.state
            .files
            .set_open_files(&sid, &request.root, request.paths)
            .map_err(FilesError::into_trailer)?;
        Ok(SetOpenFilesResponse {})
    }

    async fn search(
        &self,
        caller: WorkbenchCtx,
        request: SearchRequest,
        responses: ResponseSink<SearchResponse>,
    ) -> Result<(), Trailer> {
        handle_search_stream(request, responses, &caller, &self.state).await
    }
}

async fn handle_read_file_stream(
    req: ReadFileRequest,
    resp: ResponseSink<ReadFileResponse>,
    caller: &WorkbenchCtx,
    state: &DaemonRpcState,
) -> Result<(), Trailer> {
    let ctx = caller.call();
    let mut revocation_rx = caller
        .caller()
        .relay_context()
        .and_then(|relay| relay.revocation_receiver());
    if is_revoked_now(&revocation_rx) {
        return Err(revoked_trailer());
    }
    if let Some(relay) = caller.caller().relay_context() {
        relay.record_activity(&state.access);
    }

    if req.root.is_empty() || req.root.len() > 128 {
        return Err(FilesError::invalid_request("Invalid root handle.").into_trailer());
    }
    let max_bytes = if req.has_max_bytes {
        if req.max_bytes == 0 || req.max_bytes > FILES_IMAGE_MAX_BYTES {
            return Err(FilesError::invalid_request("max_bytes is out of bounds.").into_trailer());
        }
        Some(req.max_bytes)
    } else {
        None
    };
    let purpose = match FilesFileReadPurpose::try_from(req.purpose) {
        Ok(FilesFileReadPurpose::Prefetch) => FilesFileReadPurpose::Prefetch,
        _ => FilesFileReadPurpose::Open,
    };

    let (op_tx, mut op_rx, _op_guard) = state.files.register_operation(&req.operation_id);
    let deadline_at = tokio::time::Instant::now() + FILES_FILE_READ_DEADLINE;

    let prepared = {
        let mut prep_cancel = op_rx.clone();
        let prep_fut = state.files.prepare_read_file(
            &state.streams,
            &req.root,
            &req.path,
            max_bytes,
            purpose,
            &mut prep_cancel,
        );
        tokio::select! {
            res = prep_fut => res.map_err(FilesError::into_trailer)?,
            _ = tokio::time::sleep_until(deadline_at) => {
                let _ = op_tx.send(true);
                return Err(FilesError::timeout("Operation timed out.").into_trailer());
            }
            _ = ctx.cancelled() => {
                let _ = op_tx.send(true);
                return Err(FilesError::cancelled().into_trailer());
            }
            _ = op_rx.wait_for(|&c| c) => {
                return Err(FilesError::cancelled().into_trailer());
            }
            _ = wait_revoked(&mut revocation_rx), if revocation_rx.is_some() => {
                let _ = op_tx.send(true);
                return Err(revoked_trailer());
            }
        }
    };

    let is_empty = matches!(prepared.body, LocalFileBody::Empty);
    let meta_frame = ReadFileResponse {
        frame: Some(read_file_response::Frame::Meta(ReadFileMetaFrame {
            meta: Some(prepared.meta),
            done: is_empty,
            partial: prepared.partial,
        })),
    };
    if send_guarded(
        &resp,
        &meta_frame,
        ctx,
        &mut op_rx,
        &mut revocation_rx,
        Some(deadline_at),
    )
    .await?
    {
        return Ok(());
    }

    match prepared.body {
        LocalFileBody::Empty => Ok(()),
        LocalFileBody::Buffered(bytes) => {
            let total_len = bytes.len();
            let mut offset = 0usize;
            let mut seq = 0u64;
            while offset < total_len {
                if is_revoked_now(&revocation_rx) {
                    return Err(revoked_trailer());
                }
                if *op_rx.borrow() || ctx.is_cancelled() {
                    return Err(FilesError::cancelled().into_trailer());
                }
                let end = (offset + FILES_CHUNK_BYTES).min(total_len);
                let done = end == total_len;
                let chunk_msg = ReadFileResponse {
                    frame: Some(read_file_response::Frame::Chunk(ReadFileChunkFrame {
                        seq,
                        offset: offset as u64,
                        data: bytes[offset..end].to_vec(),
                        done,
                    })),
                };
                if send_guarded(
                    &resp,
                    &chunk_msg,
                    ctx,
                    &mut op_rx,
                    &mut revocation_rx,
                    Some(deadline_at),
                )
                .await?
                {
                    return Ok(());
                }
                offset = end;
                seq += 1;
            }
            Ok(())
        }
        LocalFileBody::Stream { mut rx, cancel_tx } => {
            // Peek one chunk ahead so we can accurately mark `done = true` on the final chunk.
            let mut seq = 0u64;
            let mut offset = 0u64;
            let mut current =
                match recv_chunk_guarded(&mut rx, ctx, &mut op_rx, &mut revocation_rx, deadline_at)
                    .await
                {
                    Ok(v) => v,
                    Err(err) => {
                        let _ = cancel_tx.send(true);
                        return Err(err);
                    }
                };
            while let Some(chunk_bytes) = current {
                let next = match recv_chunk_guarded(
                    &mut rx,
                    ctx,
                    &mut op_rx,
                    &mut revocation_rx,
                    deadline_at,
                )
                .await
                {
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
                if let Err(err) = send_guarded(
                    &resp,
                    &chunk_msg,
                    ctx,
                    &mut op_rx,
                    &mut revocation_rx,
                    Some(deadline_at),
                )
                .await
                {
                    let _ = cancel_tx.send(true);
                    return Err(err);
                }
                offset += chunk_len;
                seq += 1;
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
    revocation_rx: &mut Option<watch::Receiver<bool>>,
    deadline_at: tokio::time::Instant,
) -> Result<Option<Vec<u8>>, Trailer> {
    if is_revoked_now(revocation_rx) {
        return Err(revoked_trailer());
    }
    if *op_rx.borrow() || ctx.is_cancelled() {
        return Err(FilesError::cancelled().into_trailer());
    }
    tokio::select! {
        biased;
        _ = wait_revoked(revocation_rx), if revocation_rx.is_some() => Err(revoked_trailer()),
        _ = ctx.cancelled() => Err(FilesError::cancelled().into_trailer()),
        _ = op_rx.wait_for(|&c| c) => Err(FilesError::cancelled().into_trailer()),
        _ = tokio::time::sleep_until(deadline_at) => {
            Err(FilesError::timeout("Operation timed out.").into_trailer())
        }
        item = rx.recv() => match item {
            Some(Ok(bytes)) => Ok(Some(bytes)),
            Some(Err(err)) => Err(err.into_trailer()),
            None => Ok(None),
        }
    }
}

/// Sends one typed response message after verifying revocation, cancellation, and optional deadline.
/// Never drops `resp.send` mid-flight because `MuxStream` keeps `outgoing = Some(..)` until the
/// frame drains (dropping mid-send would prevent the final error trailer from being written).
/// Returns `Ok(true)` if the peer closed/cancelled cleanly on send.
async fn send_guarded<T: Message>(
    resp: &ResponseSink<T>,
    msg: &T,
    ctx: &RpcContext,
    op_rx: &mut watch::Receiver<bool>,
    revocation_rx: &mut Option<watch::Receiver<bool>>,
    deadline_at: Option<tokio::time::Instant>,
) -> Result<bool, Trailer> {
    if is_revoked_now(revocation_rx) {
        return Err(revoked_trailer());
    }
    if *op_rx.borrow() || ctx.is_cancelled() {
        return Err(FilesError::cancelled().into_trailer());
    }
    if deadline_at.is_some_and(|d| tokio::time::Instant::now() >= d) {
        return Err(FilesError::timeout("Operation timed out.").into_trailer());
    }
    match resp.send(msg).await {
        Ok(()) => Ok(false),
        Err(_) => {
            if is_revoked_now(revocation_rx) {
                Err(revoked_trailer())
            } else {
                Ok(true)
            }
        }
    }
}

async fn handle_watch_stream(
    req: WatchRequest,
    resp: ResponseSink<WatchResponse>,
    caller: &WorkbenchCtx,
    state: &DaemonRpcState,
    active_watches: &Arc<SessionSlots>,
) -> Result<(), Trailer> {
    let ctx = caller.call();
    let mut revocation_rx = caller
        .caller()
        .relay_context()
        .and_then(|relay| relay.revocation_receiver());
    if is_revoked_now(&revocation_rx) {
        return Err(revoked_trailer());
    }
    if let Some(relay) = caller.caller().relay_context() {
        relay.record_activity(&state.access);
    }

    if req.root.is_empty() || req.root.len() > 128 {
        return Err(FilesError::invalid_request("Invalid root handle.").into_trailer());
    }

    let session_id = resolve_session_id(&req.session_id, caller.caller());
    let _slot = active_watches
        .acquire(&session_id, FILES_MAX_ACTIVE_WATCHES)
        .ok_or_else(|| {
            FilesError::limit_exceeded("Too many active Files watch subscriptions.").into_trailer()
        })?;

    let (op_tx, mut op_rx, _op_guard) = state.files.register_operation(&req.operation_id);
    let mut start_cancel = op_rx.clone();
    let (managed, mut watch_sub, mut agent_sub) = {
        let start_fut = state.files.watch_root(
            &req.root,
            session_id,
            &state.streams,
            &state.agents,
            &mut start_cancel,
        );
        tokio::select! {
            res = start_fut => res.map_err(FilesError::into_trailer)?,
            _ = ctx.cancelled() => {
                let _ = op_tx.send(true);
                return Err(FilesError::cancelled().into_trailer());
            }
            _ = op_rx.wait_for(|&c| c) => {
                return Err(FilesError::cancelled().into_trailer());
            }
            _ = wait_revoked(&mut revocation_rx), if revocation_rx.is_some() => {
                let _ = op_tx.send(true);
                return Err(revoked_trailer());
            }
        }
    };

    // Acknowledge readiness before streaming events (matches TS `watch.ok`).
    let ready_frame = WatchResponse {
        frame: Some(watch_response::Frame::Ready(WatchReadyFrame {
            root: req.root.clone(),
        })),
    };
    if send_guarded(
        &resp,
        &ready_frame,
        ctx,
        &mut op_rx,
        &mut revocation_rx,
        None,
    )
    .await?
    {
        return Ok(());
    }

    let mut seq = 0u64;
    let scoped = managed.scoped_file_path.clone();

    // Deliver any currently active local agent writes immediately after ready.
    if !managed.is_remote_machine {
        let initial_writes: Vec<_> = state
            .files
            .agent_write_tracker()
            .get_active_writes(&managed.resolved.root_path)
            .into_iter()
            .filter(|w| scoped.as_deref().is_none_or(|s| w.path == s))
            .collect();
        if !initial_writes.is_empty() {
            seq += 1;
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
                    agent_writes: initial_writes,
                    has_agent_writes: true,
                })),
            };
            if send_guarded(&resp, &frame, ctx, &mut op_rx, &mut revocation_rx, None).await? {
                return Ok(());
            }
        }
    }

    loop {
        let next_frame: Option<WatchResponse> = tokio::select! {
            biased;
            _ = wait_revoked(&mut revocation_rx), if revocation_rx.is_some() => {
                return Err(revoked_trailer());
            }
            _ = ctx.cancelled() => return Ok(()),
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
                seq += 1;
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
                        files,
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
                seq += 1;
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
                        agent_writes: filtered,
                        has_agent_writes: true,
                    })),
                })
            }
        };

        if let Some(frame) = next_frame
            && send_guarded(&resp, &frame, ctx, &mut op_rx, &mut revocation_rx, None).await?
        {
            return Ok(());
        }
    }
}

async fn handle_watch_changes_stream(
    req: WatchChangesRequest,
    resp: ResponseSink<WatchChangesResponse>,
    caller: &WorkbenchCtx,
    state: &DaemonRpcState,
    active_changes: &Arc<SessionSlots>,
) -> Result<(), Trailer> {
    let ctx = caller.call();
    let mut revocation_rx = caller
        .caller()
        .relay_context()
        .and_then(|relay| relay.revocation_receiver());
    if is_revoked_now(&revocation_rx) {
        return Err(revoked_trailer());
    }
    if let Some(relay) = caller.caller().relay_context() {
        relay.record_activity(&state.access);
    }

    if req.root.is_empty() || req.root.len() > 128 {
        return Err(FilesError::invalid_request("Invalid root handle.").into_trailer());
    }

    let session_id = resolve_session_id(&req.session_id, caller.caller());
    let _slot = active_changes
        .acquire(&session_id, FILES_MAX_ACTIVE_CHANGES)
        .ok_or_else(|| {
            FilesError::limit_exceeded("Too many active Files change subscriptions.").into_trailer()
        })?;

    let (_op_tx, mut op_rx, _op_guard) = state.files.register_operation(&req.operation_id);
    let (_managed, mut sub) = state
        .files
        .watch_changes(&req.root, session_id, &state.streams)
        .map_err(FilesError::into_trailer)?;

    let ready_frame = WatchChangesResponse {
        frame: Some(watch_changes_response::Frame::Ready(
            WatchChangesReadyFrame {
                root: req.root.clone(),
            },
        )),
    };
    if send_guarded(
        &resp,
        &ready_frame,
        ctx,
        &mut op_rx,
        &mut revocation_rx,
        None,
    )
    .await?
    {
        return Ok(());
    }

    let mut seq = 0u64;
    loop {
        let snapshot = tokio::select! {
            biased;
            _ = wait_revoked(&mut revocation_rx), if revocation_rx.is_some() => {
                return Err(revoked_trailer());
            }
            _ = ctx.cancelled() => return Ok(()),
            _ = op_rx.wait_for(|&c| c) => return Ok(()),
            maybe_snap = sub.recv() => {
                let Some(snap) = maybe_snap else { return Ok(()) };
                snap
            }
        };
        seq += 1;
        let frame = WatchChangesResponse {
            frame: Some(watch_changes_response::Frame::Event(
                WatchChangesEventFrame {
                    root: req.root.clone(),
                    seq,
                    snapshot: Some(snapshot),
                },
            )),
        };
        if send_guarded(&resp, &frame, ctx, &mut op_rx, &mut revocation_rx, None).await? {
            return Ok(());
        }
    }
}

/// Target maximum encoded bytes per streamed `ReadDiffHunksFrame` (stays well under 1 MiB mux frame).
const DIFF_CHUNK_TARGET_BYTES: usize = 256 * 1024;

async fn handle_read_diff_stream(
    req: ReadDiffRequest,
    resp: ResponseSink<ReadDiffResponse>,
    caller: &WorkbenchCtx,
    state: &DaemonRpcState,
) -> Result<(), Trailer> {
    let ctx = caller.call();
    let mut revocation_rx = caller
        .caller()
        .relay_context()
        .and_then(|relay| relay.revocation_receiver());
    if is_revoked_now(&revocation_rx) {
        return Err(revoked_trailer());
    }
    if let Some(relay) = caller.caller().relay_context() {
        relay.record_activity(&state.access);
    }

    if req.root.is_empty() || req.root.len() > 128 {
        return Err(FilesError::invalid_request("Invalid root handle.").into_trailer());
    }

    let (op_tx, mut op_rx, _op_guard) = state.files.register_operation(&req.operation_id);
    let deadline_at = tokio::time::Instant::now() + FILES_DIFF_DEADLINE;

    let mut diff_cancel = op_rx.clone();
    let result = {
        let diff_fut =
            state
                .files
                .read_diff(&state.streams, &req.root, &req.path, &mut diff_cancel);
        tokio::select! {
            res = diff_fut => res.map_err(FilesError::into_trailer)?,
            _ = tokio::time::sleep_until(deadline_at) => {
                let _ = op_tx.send(true);
                return Err(FilesError::timeout("Git diff timed out.").into_trailer());
            }
            _ = ctx.cancelled() => {
                let _ = op_tx.send(true);
                return Err(FilesError::cancelled().into_trailer());
            }
            _ = op_rx.wait_for(|&c| c) => {
                return Err(FilesError::cancelled().into_trailer());
            }
            _ = wait_revoked(&mut revocation_rx), if revocation_rx.is_some() => {
                let _ = op_tx.send(true);
                return Err(revoked_trailer());
            }
        }
    };

    let done_with_meta = result.hunks.is_empty();
    let meta_frame = ReadDiffResponse {
        frame: Some(read_diff_response::Frame::Meta(ReadDiffMetaFrame {
            meta: Some(result.meta),
            done: done_with_meta,
        })),
    };
    if send_guarded(
        &resp,
        &meta_frame,
        ctx,
        &mut op_rx,
        &mut revocation_rx,
        Some(deadline_at),
    )
    .await?
    {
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
        let hunk_size = hunk.encoded_len();
        if !current_batch.is_empty() && current_bytes + hunk_size > DIFF_CHUNK_TARGET_BYTES {
            batches.push(std::mem::take(&mut current_batch));
            current_bytes = 0;
        }
        current_bytes += hunk_size;
        current_batch.push(hunk);
    }
    if !current_batch.is_empty() {
        batches.push(current_batch);
    }

    let total_batches = batches.len();
    for (idx, hunks) in batches.into_iter().enumerate() {
        let done = idx + 1 == total_batches;
        let chunk_frame = ReadDiffResponse {
            frame: Some(read_diff_response::Frame::Hunks(ReadDiffHunksFrame {
                seq: idx as u64,
                hunks,
                done,
            })),
        };
        if send_guarded(
            &resp,
            &chunk_frame,
            ctx,
            &mut op_rx,
            &mut revocation_rx,
            Some(deadline_at),
        )
        .await?
        {
            return Ok(());
        }
    }

    Ok(())
}

async fn handle_search_stream(
    req: SearchRequest,
    resp: ResponseSink<SearchResponse>,
    caller: &WorkbenchCtx,
    state: &DaemonRpcState,
) -> Result<(), Trailer> {
    let ctx = caller.call();
    let mut revocation_rx = caller
        .caller()
        .relay_context()
        .and_then(|relay| relay.revocation_receiver());
    if is_revoked_now(&revocation_rx) {
        return Err(revoked_trailer());
    }
    if let Some(relay) = caller.caller().relay_context() {
        relay.record_activity(&state.access);
    }

    if req.root.is_empty() || req.root.len() > 128 {
        return Err(FilesError::invalid_request("Invalid root handle.").into_trailer());
    }
    let limit = req.has_limit.then_some(req.limit);

    let (op_tx, mut op_rx, _op_guard) = state.files.register_operation(&req.operation_id);
    let deadline_at = tokio::time::Instant::now() + FILES_SEARCH_DEADLINE;

    let mut search_cancel = op_rx.clone();
    let chunks = {
        let search_fut = state
            .files
            .search(&req.root, &req.query, limit, &mut search_cancel);
        tokio::select! {
            res = search_fut => res.map_err(FilesError::into_trailer)?,
            _ = tokio::time::sleep_until(deadline_at) => {
                let _ = op_tx.send(true);
                return Err(FilesError::timeout("Search timed out.").into_trailer());
            }
            _ = ctx.cancelled() => {
                let _ = op_tx.send(true);
                return Err(FilesError::cancelled().into_trailer());
            }
            _ = op_rx.wait_for(|&c| c) => {
                return Err(FilesError::cancelled().into_trailer());
            }
            _ = wait_revoked(&mut revocation_rx), if revocation_rx.is_some() => {
                let _ = op_tx.send(true);
                return Err(revoked_trailer());
            }
        }
    };

    for chunk in chunks {
        if send_guarded(
            &resp,
            &chunk,
            ctx,
            &mut op_rx,
            &mut revocation_rx,
            Some(deadline_at),
        )
        .await?
        {
            return Ok(());
        }
    }

    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::Arc;

    use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
    use sigo_protocol::environment::v1::CoreSourceKind;
    use sigo_protocol::files::v1::{
        FilesFileKind, FilesRootKind, FilesServiceClient, ListDirRequest, ReadFileRequest,
        read_file_response,
    };
    use sigo_protocol::{
        DOMAIN_CODE_DEVICE_REVOKED, DOMAIN_CODE_FILES_INVALID_PATH, DOMAIN_CODE_FILES_OUTSIDE_ROOT,
        DOMAIN_CODE_SESSION_REQUIRED,
    };
    use sigo_rpc::{RpcClient, RpcError, RpcServer, StatusCode};
    use tokio::net::UnixStream;
    use uuid::Uuid;

    use super::*;
    use crate::access::{AccessManager, RelayDeviceContext, SessionCaller};
    use crate::agents::projection::AgentProjectionManager;
    use crate::core_probe::CoreConfig;
    use crate::files::local_source::ResolvedLocalRoot;
    use crate::paths::ensure_private_socket_dir;
    use crate::peer::PeerCredentials;
    use crate::relay_link::RelayState;
    use crate::rpc_router::DaemonRouter;
    use crate::runtime_supervisor::{RuntimeSupervisor, RuntimeSupervisorConfig};
    use crate::streams::TerminalStreamManager;
    use crate::supervisor::SupervisionRegistry;
    use crate::workspace_replica::WorkspaceReplicaManager;

    fn spawn_router_dispatch(
        session: MuxSession,
        state: Arc<DaemonRpcState>,
        caller: SessionCaller,
    ) -> tokio::task::JoinHandle<()> {
        let router = DaemonRouter::new(state);
        let server = Arc::new(RpcServer::new(session.clone()));
        let caller = Arc::new(caller);
        tokio::spawn(async move {
            while let Some(stream) = session.accept_stream().await {
                let (router, caller, server) = (
                    Arc::clone(&router),
                    Arc::clone(&caller),
                    Arc::clone(&server),
                );
                tokio::spawn(async move {
                    router.dispatch_stream(stream, &caller, &server).await;
                });
            }
        })
    }

    pub(crate) fn make_test_rpc_state(state_dir: &Path) -> Arc<DaemonRpcState> {
        let core_config = CoreConfig {
            source: CoreSourceKind::Scanned,
            sockets: vec![],
        };
        let streams = TerminalStreamManager::new(state_dir.to_path_buf(), core_config.clone());
        let agents = AgentProjectionManager::new(
            state_dir.to_path_buf(),
            core_config.clone(),
            streams.clone(),
        );
        let layout = crate::layout::LayoutManager::new(streams.clone(), agents.clone());
        let terminal_directory = crate::terminal_directory::TerminalDirectoryManager::new(
            streams.clone(),
            layout.clone(),
        );
        let marks = crate::agents::inbox_store::InboxMarksStore::new(
            state_dir,
            "env-test".to_owned(),
            SupervisionRegistry::new(),
        );
        let inbox = crate::agents::inbox_service::InboxService::new(agents.clone(), marks.clone());
        let access = AccessManager::new(state_dir.to_path_buf());
        let notifications = crate::notifications::NotificationsManager::new(
            state_dir.to_path_buf(),
            agents.clone(),
            marks,
            access.clone(),
            streams.clone(),
            crate::notifications::handoff::DesktopHandoffTracker::new(
                "env-test".to_owned(),
                agents.clone(),
                streams.clone(),
            ),
        );
        let worktree = crate::worktree::WorktreeManager::new(
            state_dir.to_path_buf(),
            streams.clone(),
            agents.clone(),
            layout.clone(),
        );
        Arc::new(DaemonRpcState {
            state_dir: state_dir.to_path_buf(),
            app_version: "0.1.0-test".to_owned(),
            host: "cli".to_owned(),
            pid: 1,
            started_at_ms: 1000,
            features: vec!["files".to_owned()],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            core_config,
            relay_state: RelayState::new(),
            supervision: SupervisionRegistry::new(),
            access,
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
            workspace_replica: WorkspaceReplicaManager::new(state_dir.to_path_buf(), None),
            runtime: RuntimeSupervisor::new(
                RuntimeSupervisorConfig::from_env(state_dir.to_path_buf(), "env-test".to_owned()),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes: false,
            claude_home: crate::conversations::rpc::resolve_claude_home(),
        })
    }

    #[tokio::test]
    async fn chunked_read_stream_tears_down_immediately_on_device_revocation() {
        let base = PathBuf::from("/tmp").join(format!("sigo-files-rev-{}", Uuid::new_v4()));
        let state_dir = base.join("state");
        let repo_dir = base.join("repo");
        ensure_private_socket_dir(&state_dir).unwrap();
        fs::create_dir_all(&repo_dir).unwrap();

        // Build a 1 MiB valid PNG so ReadFile streams 16+ chunks of 64 KiB.
        let mut png = vec![
            0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
        ];
        png.resize(1024 * 1024, 0x5a);
        fs::write(repo_dir.join("large.png"), &png).unwrap();

        let state = make_test_rpc_state(&state_dir);
        let real_repo = fs::canonicalize(&repo_dir).unwrap();
        let root_info = state.files.register_resolved_local_root(ResolvedLocalRoot {
            root_path: real_repo,
            name: "repo".to_owned(),
            kind: FilesRootKind::Directory,
            branch: None,
        });

        // Enroll a trusted device directly in AccessStore and bind a live DeviceSessionWatch.
        let device_id = "00112233445566778899aabbccddeeff";
        let (ticket, _) = state.access.store().issue_ticket().unwrap();
        state.access.redeem_channel_ticket(device_id, &ticket, None);
        let watch = state.access.watch_device(device_id);
        let added_at = state.access.store().device_enrollment(device_id).unwrap();
        let (relay_ctx, _logout_rx, _rev_rx_rx) = RelayDeviceContext::new(
            device_id.to_owned(),
            [7u8; sigo_channel::limits::POINT_SIZE],
            "env-key".to_owned(),
            None,
            None,
            Some((watch, added_at)),
        );

        let (server_sock, client_sock) = UnixStream::pair().unwrap();
        let server_session = MuxSession::open_local_unix(
            server_sock,
            SessionRole::Responder,
            SessionOptions::default(),
        )
        .unwrap();
        let client_session = MuxSession::open_local_unix(
            client_sock,
            SessionRole::Initiator,
            SessionOptions::default(),
        )
        .unwrap();

        let dispatch = spawn_router_dispatch(
            server_session,
            Arc::clone(&state),
            SessionCaller::Relay(Arc::clone(&relay_ctx)),
        );

        let client = FilesServiceClient::new(RpcClient::new(client_session));
        let mut stream = client
            .read_file(
                &ReadFileRequest {
                    root: root_info.handle.clone(),
                    path: "large.png".to_owned(),
                    max_bytes: 0,
                    has_max_bytes: false,
                    purpose: FilesFileReadPurpose::Open as i32,
                    operation_id: "op-revoke-1".to_owned(),
                },
                Default::default(),
            )
            .await
            .unwrap();

        // Read the first meta frame to confirm streaming is actively in-flight.
        let first = stream.recv().await.unwrap().expect("meta frame");
        match first.frame {
            Some(read_file_response::Frame::Meta(m)) => {
                assert_eq!(m.meta.unwrap().kind, FilesFileKind::Image as i32);
                assert!(!m.done);
            }
            other => panic!("expected Meta frame, got {other:?}"),
        }

        // Revoke the device mid-stream!
        assert!(state.access.revoke_device(device_id).unwrap());

        // Subsequent reads must tear down immediately (either `device_revoked` trailer or mux reset
        // if revoked while backpressured mid-send), never completing all 16 chunks cleanly.
        let mut saw_teardown = false;
        let mut chunks_after_revoke = 0usize;
        loop {
            match stream.recv().await {
                Ok(Some(_)) => {
                    chunks_after_revoke += 1;
                    // At most already-buffered chunks within the initial credit window.
                    assert!(
                        chunks_after_revoke < 16,
                        "stream failed to tear down on revoke"
                    );
                }
                Ok(None) => break,
                Err(RpcError::Status {
                    status,
                    domain_code,
                    ..
                }) => {
                    assert_eq!(status, StatusCode::Unauthenticated as i32);
                    assert_eq!(domain_code, DOMAIN_CODE_DEVICE_REVOKED);
                    saw_teardown = true;
                    break;
                }
                Err(RpcError::Mux(_)) => {
                    saw_teardown = true;
                    break;
                }
                Err(other) => panic!("unexpected rpc error: {other:?}"),
            }
        }
        assert!(
            saw_teardown,
            "expected stream to tear down immediately on device revocation"
        );

        // New RPCs on the revoked caller must immediately fail with session_required.
        let err = client
            .list_dir(
                &ListDirRequest {
                    root: root_info.handle,
                    path: String::new(),
                    operation_id: String::new(),
                },
                Default::default(),
            )
            .await
            .unwrap_err();
        match err {
            RpcError::Status {
                status,
                domain_code,
                ..
            } => {
                assert_eq!(status, StatusCode::Unauthenticated as i32);
                assert_eq!(domain_code, DOMAIN_CODE_SESSION_REQUIRED);
            }
            other => panic!("expected session_required after revoke, got {other:?}"),
        }

        dispatch.abort();
        let _ = fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn rpc_list_dir_rejects_traversal_and_outside_symlink() {
        let base = PathBuf::from("/tmp").join(format!("sigo-files-sec-{}", Uuid::new_v4()));
        let state_dir = base.join("state");
        let repo_dir = base.join("repo");
        let outside_dir = base.join("outside");
        ensure_private_socket_dir(&state_dir).unwrap();
        fs::create_dir_all(&repo_dir).unwrap();
        fs::create_dir_all(&outside_dir).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside_dir, repo_dir.join("escape")).unwrap();

        let state = make_test_rpc_state(&state_dir);
        let root_info = state.files.register_resolved_local_root(ResolvedLocalRoot {
            root_path: fs::canonicalize(&repo_dir).unwrap(),
            name: "repo".to_owned(),
            kind: FilesRootKind::Directory,
            branch: None,
        });

        let (server_sock, client_sock) = UnixStream::pair().unwrap();
        let server_session = MuxSession::open_local_unix(
            server_sock,
            SessionRole::Responder,
            SessionOptions::default(),
        )
        .unwrap();
        let client_session = MuxSession::open_local_unix(
            client_sock,
            SessionRole::Initiator,
            SessionOptions::default(),
        )
        .unwrap();
        let dispatch = spawn_router_dispatch(
            server_session,
            Arc::clone(&state),
            SessionCaller::Local(PeerCredentials {
                uid: 1000,
                pid: 1,
                start_time_us: 1,
                is_local_owner: true,
                origin: crate::peer::PeerOrigin::UnixSocket,
            }),
        );
        let client = FilesServiceClient::new(RpcClient::new(client_session));

        // Traversal rejected with invalid_path.
        let err = client
            .list_dir(
                &ListDirRequest {
                    root: root_info.handle.clone(),
                    path: "../outside".to_owned(),
                    operation_id: String::new(),
                },
                Default::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            err,
            RpcError::Status { ref domain_code, .. } if domain_code == DOMAIN_CODE_FILES_INVALID_PATH
        ));

        // Outside symlink rejected with outside_root.
        #[cfg(unix)]
        {
            let err = client
                .list_dir(
                    &ListDirRequest {
                        root: root_info.handle,
                        path: "escape".to_owned(),
                        operation_id: String::new(),
                    },
                    Default::default(),
                )
                .await
                .unwrap_err();
            assert!(matches!(
                err,
                RpcError::Status { ref domain_code, .. } if domain_code == DOMAIN_CODE_FILES_OUTSIDE_ROOT
            ));
        }

        dispatch.abort();
        let _ = fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn rpc_watch_changes_diff_and_revocation_teardown() {
        let base = PathBuf::from("/tmp").join(format!("sigo-files-wcd-{}", Uuid::new_v4()));
        let state_dir = base.join("state");
        let repo_dir = base.join("repo");
        ensure_private_socket_dir(&state_dir).unwrap();
        fs::create_dir_all(&repo_dir).unwrap();

        let git = |args: &[&str]| {
            let status = std::process::Command::new("git")
                .args(args)
                .current_dir(&repo_dir)
                .env("GIT_AUTHOR_NAME", "Sigo Test")
                .env("GIT_AUTHOR_EMAIL", "test@sigo.local")
                .env("GIT_COMMITTER_NAME", "Sigo Test")
                .env("GIT_COMMITTER_EMAIL", "test@sigo.local")
                .status()
                .unwrap();
            assert!(status.success(), "git {args:?} failed");
        };
        git(&["init", "-b", "main"]);
        fs::write(repo_dir.join("README.md"), "# Hello\nline 1\n").unwrap();
        git(&["add", "."]);
        git(&["commit", "-m", "init"]);

        // Create a modified file and an untracked file.
        fs::write(repo_dir.join("README.md"), "# Hello\nline 1\nline 2\n").unwrap();
        fs::write(repo_dir.join("new.txt"), "brand new\n").unwrap();

        let state = make_test_rpc_state(&state_dir);
        let real_repo = fs::canonicalize(&repo_dir).unwrap();
        let root_info = state.files.register_resolved_local_root(ResolvedLocalRoot {
            root_path: real_repo,
            name: "repo".to_owned(),
            kind: FilesRootKind::Git,
            branch: Some("main".to_owned()),
        });

        let device_id = "11223344556677889900aabbccddeeff";
        let (ticket, _) = state.access.store().issue_ticket().unwrap();
        state.access.redeem_channel_ticket(device_id, &ticket, None);
        let watch = state.access.watch_device(device_id);
        let added_at = state.access.store().device_enrollment(device_id).unwrap();
        let (relay_ctx, _logout_rx, _rev_rx_rx) = RelayDeviceContext::new(
            device_id.to_owned(),
            [7u8; sigo_channel::limits::POINT_SIZE],
            "env-key".to_owned(),
            None,
            None,
            Some((watch, added_at)),
        );

        let (server_sock, client_sock) = UnixStream::pair().unwrap();
        let server_session = MuxSession::open_local_unix(
            server_sock,
            SessionRole::Responder,
            SessionOptions::default(),
        )
        .unwrap();
        let client_session = MuxSession::open_local_unix(
            client_sock,
            SessionRole::Initiator,
            SessionOptions::default(),
        )
        .unwrap();
        let dispatch = spawn_router_dispatch(
            server_session,
            Arc::clone(&state),
            SessionCaller::Relay(Arc::clone(&relay_ctx)),
        );
        let client = FilesServiceClient::new(RpcClient::new(client_session));

        // 1. ReadDiff on modified README.md returns meta + structured hunks.
        let mut diff_stream = client
            .read_diff(
                &ReadDiffRequest {
                    root: root_info.handle.clone(),
                    path: "README.md".to_owned(),
                    operation_id: String::new(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        let first_diff = diff_stream.recv().await.unwrap().unwrap();
        let meta = match first_diff.frame {
            Some(read_diff_response::Frame::Meta(m)) => m.meta.unwrap(),
            other => panic!("expected diff meta, got {other:?}"),
        };
        assert_eq!(meta.added, 1);
        assert_eq!(meta.removed, 0);
        let second_diff = diff_stream.recv().await.unwrap().unwrap();
        let hunks = match second_diff.frame {
            Some(read_diff_response::Frame::Hunks(h)) => h.hunks,
            other => panic!("expected diff hunks, got {other:?}"),
        };
        assert_eq!(hunks.len(), 1);
        assert!(diff_stream.recv().await.unwrap().is_none());

        // 2. WatchChanges emits initial snapshot with README.md + new.txt and releases on drop.
        let mut chg_stream = client
            .watch_changes(
                &WatchChangesRequest {
                    root: root_info.handle.clone(),
                    operation_id: String::new(),
                    session_id: String::new(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        let chg_ready = chg_stream.recv().await.unwrap().unwrap();
        assert!(matches!(
            chg_ready.frame,
            Some(watch_changes_response::Frame::Ready(_))
        ));
        let chg_ev = tokio::time::timeout(Duration::from_secs(5), chg_stream.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let snap = match chg_ev.frame {
            Some(watch_changes_response::Frame::Event(e)) => e.snapshot.unwrap(),
            other => panic!("expected changes event, got {other:?}"),
        };
        assert!(snap.is_git_repo);
        assert_eq!(snap.entries.len(), 2);
        drop(chg_stream);

        // 3. Watch starts OS watcher, receives ready, and tears down immediately on device revocation.
        let mut watch_stream = client
            .watch(
                &WatchRequest {
                    root: root_info.handle.clone(),
                    operation_id: String::new(),
                    session_id: String::new(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        let w_ready = watch_stream.recv().await.unwrap().unwrap();
        assert!(matches!(
            w_ready.frame,
            Some(watch_response::Frame::Ready(_))
        ));
        assert_eq!(state.files.watcher().active_root_count(), 1);

        // 3b. Search streams matching entries and warms cache while watched.
        let mut search_stream = client
            .search(
                &SearchRequest {
                    root: root_info.handle.clone(),
                    query: "new".to_owned(),
                    limit: 0,
                    has_limit: false,
                    operation_id: String::new(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        let search_chunk = search_stream.recv().await.unwrap().unwrap();
        assert!(search_chunk.done);
        assert_eq!(search_chunk.total_matches, 1);
        assert_eq!(search_chunk.entries[0].path, "new.txt");
        assert!(search_stream.recv().await.unwrap().is_none());
        assert!(
            state.files.path_index().has_cached_index(
                &state
                    .files
                    .get_root(&root_info.handle)
                    .unwrap()
                    .resolved
                    .root_path
            )
        );

        // Revoke device -> stream fails immediately with device_revoked and watcher count drops to 0.
        assert!(state.access.revoke_device(device_id).unwrap());
        let err = tokio::time::timeout(Duration::from_secs(3), watch_stream.recv())
            .await
            .unwrap()
            .unwrap_err();
        assert!(matches!(
            err,
            RpcError::Status { ref domain_code, .. } if domain_code == DOMAIN_CODE_DEVICE_REVOKED
        ));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(state.files.watcher().active_root_count(), 0);
        assert_eq!(state.files.changes_tracker().active_root_count(), 0);
        assert!(
            !state.files.path_index().has_cached_index(
                &state
                    .files
                    .get_root(&root_info.handle)
                    .unwrap()
                    .resolved
                    .root_path
            )
        );

        dispatch.abort();
        let _ = fs::remove_dir_all(&base);
    }
}
