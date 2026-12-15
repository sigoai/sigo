//! Protobuf RPC handlers for `sigo.files.v1.FilesService` with `SessionCaller` authorization,
//! explicit + mux `RESET` cancellation, and immediate `AccessRevocationWatch` stream teardown.

use std::sync::Arc;
use std::time::Duration;

use prost::Message;
use sigo_channel::rpc::{
    RpcContext, RpcRequestReader, RpcResponseWriter, RpcServer, StatusCode, Trailer,
};
use sigo_protocol::files::v1::{
    CancelOperationRequest, CancelOperationResponse, FilesFileReadPurpose, FilesHelloRequest,
    FilesHelloResponse, FilesTerminalResolveMode, ListDirRequest, ListDirResponse,
    OpenRootForFileRequest, OpenRootForFileResponse, OpenRootForSpaceRequest,
    OpenRootForSpaceResponse, OpenRootRequest, OpenRootResponse, ReadFileChunkFrame,
    ReadFileMetaFrame, ReadFileRequest, ReadFileResponse, ResolveTerminalPathRequest,
    ResolveTerminalPathResponse, read_file_response,
};
use sigo_protocol::{
    DOMAIN_CODE_DEVICE_REVOKED, METHOD_FILES_CANCEL_OPERATION, METHOD_FILES_HELLO,
    METHOD_FILES_LIST_DIR, METHOD_FILES_OPEN_ROOT, METHOD_FILES_OPEN_ROOT_FOR_FILE,
    METHOD_FILES_OPEN_ROOT_FOR_SPACE, METHOD_FILES_READ_FILE, METHOD_FILES_RESOLVE_TERMINAL_PATH,
};
use tokio::sync::watch;

use crate::access::SessionCaller;
use crate::files::classification::{FILES_CHUNK_BYTES, FILES_IMAGE_MAX_BYTES};
use crate::files::local_source::LocalFileBody;
use crate::files::{
    FILES_CHANNEL_VERSION, FILES_DIR_LIST_DEADLINE, FILES_FILE_READ_DEADLINE,
    FILES_MAX_CONCURRENT_OPS, FILES_MAX_FRAME_BYTES, FILES_ROOT_OPEN_DEADLINE,
    FILES_TERMINAL_RESOLVE_DEADLINE, FilesError,
};
use crate::rpc_server::DaemonRpcState;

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

/// Runs a cancellable Files future with combined mux cancellation (`ctx`), explicit
/// `CancelOperation` trigger, `AccessRevocationWatch` immediate teardown, and server deadline.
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

    let outcome = tokio::select! {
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
    };
    outcome
}

/// Registers all `sigo.files.v1.FilesService` handlers on `server` for either Local owner
/// or Trusted Relay device callers.
pub fn register_files_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    // FilesService/FilesHello
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_FILES_HELLO, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                let _req = FilesHelloRequest::decode(body.as_slice()).map_err(|err| {
                    FilesError::invalid_request(format!("Invalid FilesHelloRequest: {err}"))
                        .into_trailer()
                })?;
                if let Some(relay) = caller.relay_context() {
                    relay.record_activity(&state.access);
                }
                Ok(FilesHelloResponse {
                    version: FILES_CHANNEL_VERSION,
                    max_frame_bytes: FILES_MAX_FRAME_BYTES,
                    max_concurrent_ops: FILES_MAX_CONCURRENT_OPS,
                }
                .encode_to_vec())
            }
        });
    }

    // FilesService/OpenRoot
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_FILES_OPEN_ROOT, move |body, ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let req = OpenRootRequest::decode(body.as_slice()).map_err(|err| {
                    FilesError::invalid_request(format!("Invalid OpenRootRequest: {err}"))
                        .into_trailer()
                })?;
                let Some(reference) = req.reference else {
                    return Err(
                        FilesError::invalid_request("Missing terminal reference.").into_trailer()
                    );
                };
                let env_id = state.environment_id();
                let files = state.files.clone();
                let streams = state.streams.clone();
                let root = run_guarded(
                    &state,
                    &caller,
                    &ctx,
                    &req.operation_id,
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
                Ok(OpenRootResponse { root: Some(root) }.encode_to_vec())
            }
        });
    }

    // FilesService/OpenRootForFile
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_FILES_OPEN_ROOT_FOR_FILE, move |body, ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let req = OpenRootForFileRequest::decode(body.as_slice()).map_err(|err| {
                    FilesError::invalid_request(format!("Invalid OpenRootForFileRequest: {err}"))
                        .into_trailer()
                })?;
                let env_id = state.environment_id();
                if req.environment_id != env_id {
                    return Err(
                        FilesError::root_not_found("Target core could not be found.")
                            .into_trailer(),
                    );
                }
                let files = state.files.clone();
                let streams = state.streams.clone();
                let core_id = req.core_id;
                let path = req.path;
                let (root, relative_path) = run_guarded(
                    &state,
                    &caller,
                    &ctx,
                    &req.operation_id,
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
                }
                .encode_to_vec())
            }
        });
    }

    // FilesService/OpenRootForSpace
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_FILES_OPEN_ROOT_FOR_SPACE, move |body, ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let req = OpenRootForSpaceRequest::decode(body.as_slice()).map_err(|err| {
                    FilesError::invalid_request(format!("Invalid OpenRootForSpaceRequest: {err}"))
                        .into_trailer()
                })?;
                let env_id = state.environment_id();
                if req.environment_id != env_id {
                    return Err(
                        FilesError::root_not_found("Space folder could not be found.")
                            .into_trailer(),
                    );
                }
                let files = state.files.clone();
                let streams = state.streams.clone();
                let core_id = req.core_id;
                let space_id = req.space_id;
                let root = run_guarded(
                    &state,
                    &caller,
                    &ctx,
                    &req.operation_id,
                    FILES_ROOT_OPEN_DEADLINE,
                    move |mut cancel| {
                        Box::pin(async move {
                            files
                                .open_root_for_space(
                                    &streams,
                                    &env_id,
                                    &core_id,
                                    &space_id,
                                    &mut cancel,
                                )
                                .await
                        })
                    },
                )
                .await?;
                Ok(OpenRootForSpaceResponse { root: Some(root) }.encode_to_vec())
            }
        });
    }

    // FilesService/ResolveTerminalPath
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_FILES_RESOLVE_TERMINAL_PATH, move |body, ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let req = ResolveTerminalPathRequest::decode(body.as_slice()).map_err(|err| {
                    FilesError::invalid_request(format!(
                        "Invalid ResolveTerminalPathRequest: {err}"
                    ))
                    .into_trailer()
                })?;
                let Some(reference) = req.reference else {
                    return Err(
                        FilesError::invalid_request("Missing terminal reference.").into_trailer()
                    );
                };
                let Some(target) = req.target else {
                    return Err(
                        FilesError::invalid_request("Missing terminal path target.").into_trailer()
                    );
                };
                let mode = match FilesTerminalResolveMode::try_from(req.mode) {
                    Ok(FilesTerminalResolveMode::Check) => FilesTerminalResolveMode::Check,
                    _ => FilesTerminalResolveMode::Open,
                };
                let env_id = state.environment_id();
                let files = state.files.clone();
                let streams = state.streams.clone();
                let out = run_guarded(
                    &state,
                    &caller,
                    &ctx,
                    &req.operation_id,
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
                }
                .encode_to_vec())
            }
        });
    }

    // FilesService/ListDir
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_FILES_LIST_DIR, move |body, ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let req = ListDirRequest::decode(body.as_slice()).map_err(|err| {
                    FilesError::invalid_request(format!("Invalid ListDirRequest: {err}"))
                        .into_trailer()
                })?;
                if req.root.is_empty() || req.root.len() > 128 {
                    return Err(FilesError::invalid_request("Invalid root handle.").into_trailer());
                }
                let root_handle = req.root;
                let req_path = req.path;
                let files = state.files.clone();
                let root_for_resp = root_handle.clone();
                let (normalized_path, listed) = run_guarded(
                    &state,
                    &caller,
                    &ctx,
                    &req.operation_id,
                    FILES_DIR_LIST_DEADLINE,
                    move |mut cancel| {
                        Box::pin(async move {
                            files.list_dir(&root_handle, &req_path, &mut cancel).await
                        })
                    },
                )
                .await?;
                Ok(ListDirResponse {
                    root: root_for_resp,
                    path: normalized_path,
                    entries: listed.entries,
                    truncated: listed.truncated,
                }
                .encode_to_vec())
            }
        });
    }

    // FilesService/ReadFile (chunked server-streaming RPC with live revocation & cancel teardown)
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle(
            METHOD_FILES_READ_FILE,
            Arc::new(move |req, resp, ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                Box::pin(
                    async move { handle_read_file_stream(req, resp, ctx, state, caller).await },
                )
            }),
        );
    }

    // FilesService/CancelOperation
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_FILES_CANCEL_OPERATION, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                let req = CancelOperationRequest::decode(body.as_slice()).map_err(|err| {
                    FilesError::invalid_request(format!("Invalid CancelOperationRequest: {err}"))
                        .into_trailer()
                })?;
                let cancelled = state.files.cancel_operation(&req.operation_id);
                Ok(CancelOperationResponse { cancelled }.encode_to_vec())
            }
        });
    }
}

async fn handle_read_file_stream(
    req_reader: RpcRequestReader,
    resp: RpcResponseWriter,
    ctx: RpcContext,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) -> Result<(), Trailer> {
    caller.require_workbench_access(&state.access)?;
    let mut revocation_rx = caller
        .relay_context()
        .and_then(|relay| relay.revocation_receiver());
    if is_revoked_now(&revocation_rx) {
        return Err(revoked_trailer());
    }
    if let Some(relay) = caller.relay_context() {
        relay.record_activity(&state.access);
    }

    let Some(first) = req_reader
        .recv_bytes()
        .await
        .map_err(|err| FilesError::internal_error(err.to_string()).into_trailer())?
    else {
        return Err(FilesError::invalid_request("Missing ReadFileRequest message.").into_trailer());
    };
    let req = ReadFileRequest::decode(first.as_slice()).map_err(|err| {
        FilesError::invalid_request(format!("Invalid ReadFileRequest: {err}")).into_trailer()
    })?;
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
        let prep_cancel = op_rx.clone();
        let prep_fut =
            state
                .files
                .prepare_read_file(&req.root, &req.path, max_bytes, purpose, &prep_cancel);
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
        &ctx,
        &mut op_rx,
        &mut revocation_rx,
        deadline_at,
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
                    &ctx,
                    &mut op_rx,
                    &mut revocation_rx,
                    deadline_at,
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
            let mut current = match recv_chunk_guarded(
                &mut rx,
                &ctx,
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
            while let Some(chunk_bytes) = current {
                let next = match recv_chunk_guarded(
                    &mut rx,
                    &ctx,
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
                    &ctx,
                    &mut op_rx,
                    &mut revocation_rx,
                    deadline_at,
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

/// Sends one response message after verifying revocation, cancellation, and deadline.
/// Never drops `resp.send` mid-flight because `MuxStream` keeps `outgoing = Some(..)` until the
/// frame drains (dropping mid-send would prevent the final error trailer from being written).
/// Returns `Ok(true)` if the peer closed/cancelled cleanly on send.
async fn send_guarded(
    resp: &RpcResponseWriter,
    msg: &ReadFileResponse,
    ctx: &RpcContext,
    op_rx: &mut watch::Receiver<bool>,
    revocation_rx: &mut Option<watch::Receiver<bool>>,
    deadline_at: tokio::time::Instant,
) -> Result<bool, Trailer> {
    if is_revoked_now(revocation_rx) {
        return Err(revoked_trailer());
    }
    if *op_rx.borrow() || ctx.is_cancelled() {
        return Err(FilesError::cancelled().into_trailer());
    }
    if tokio::time::Instant::now() >= deadline_at {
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

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::Arc;

    use sigo_channel::error::RpcError;
    use sigo_channel::rpc::{RpcClient, RpcServer, StatusCode};
    use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
    use sigo_protocol::environment::v1::CoreSourceKind;
    use sigo_protocol::files::v1::{
        FilesFileKind, FilesRootKind, ListDirRequest, ListDirResponse, ReadFileRequest,
        ReadFileResponse, read_file_response,
    };
    use sigo_protocol::{
        DOMAIN_CODE_DEVICE_REVOKED, DOMAIN_CODE_FILES_INVALID_PATH, DOMAIN_CODE_FILES_OUTSIDE_ROOT,
        DOMAIN_CODE_SESSION_REQUIRED, METHOD_FILES_LIST_DIR, METHOD_FILES_READ_FILE,
    };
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
    use crate::runtime_supervisor::{RuntimeSupervisor, RuntimeSupervisorConfig};
    use crate::streams::TerminalStreamManager;
    use crate::supervisor::SupervisionRegistry;
    use crate::workspace_replica::WorkspaceReplicaManager;

    fn make_test_rpc_state(state_dir: &Path) -> Arc<DaemonRpcState> {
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
        let inbox = crate::agents::inbox_service::InboxService::new(
            agents.clone(),
            crate::agents::inbox_store::InboxMarksStore::new(
                state_dir,
                "env-test".to_owned(),
                SupervisionRegistry::new(),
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
            access: AccessManager::new(state_dir.to_path_buf()),
            files: crate::files::FilesManager::new(),
            streams,
            agents,
            inbox,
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

        let server = RpcServer::new(server_session);
        register_files_handlers(
            &server,
            Arc::clone(&state),
            SessionCaller::Relay(Arc::clone(&relay_ctx)),
        );
        let dispatch = server.spawn_dispatch();

        let client = RpcClient::new(client_session);
        let mut stream = client
            .server_stream_bytes(
                METHOD_FILES_READ_FILE,
                ReadFileRequest {
                    root: root_info.handle.clone(),
                    path: "large.png".to_owned(),
                    max_bytes: 0,
                    has_max_bytes: false,
                    purpose: FilesFileReadPurpose::Open as i32,
                    operation_id: "op-revoke-1".to_owned(),
                }
                .encode_to_vec(),
                Default::default(),
            )
            .await
            .unwrap();

        // Read the first meta frame to confirm streaming is actively in-flight.
        let first = stream
            .recv_response::<ReadFileResponse>()
            .await
            .unwrap()
            .expect("meta frame");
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
            match stream.recv_response::<ReadFileResponse>().await {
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
            .unary::<ListDirRequest, ListDirResponse>(
                METHOD_FILES_LIST_DIR,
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
        let server = RpcServer::new(server_session);
        register_files_handlers(
            &server,
            Arc::clone(&state),
            SessionCaller::Local(PeerCredentials {
                uid: 1000,
                pid: 1,
                start_time_us: 1,
                is_local_owner: true,
            }),
        );
        let dispatch = server.spawn_dispatch();
        let client = RpcClient::new(client_session);

        // Traversal rejected with invalid_path.
        let err = client
            .unary::<ListDirRequest, ListDirResponse>(
                METHOD_FILES_LIST_DIR,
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
                .unary::<ListDirRequest, ListDirResponse>(
                    METHOD_FILES_LIST_DIR,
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
}
