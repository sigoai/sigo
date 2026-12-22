//! Protobuf RPC handlers for `sigo.files.v1.FilesService` with declarative `WorkbenchCtx`
//! authorization, explicit + mux `RESET` cancellation, and immediate `AccessRevocationWatch`
//! stream teardown.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_protocol::files::v1::{
    CancelOperationRequest, CancelOperationResponse, FilesHelloRequest, FilesHelloResponse,
    FilesService, FilesTerminalResolveMode, ListDirRequest, ListDirResponse,
    OpenRootForFileRequest, OpenRootForFileResponse, OpenRootForSpaceRequest,
    OpenRootForSpaceResponse, OpenRootRequest, OpenRootResponse, ReadDiffRequest, ReadDiffResponse,
    ReadFileRequest, ReadFileResponse, ResolveTerminalPathRequest, ResolveTerminalPathResponse,
    SearchRequest, SearchResponse, SetOpenFilesRequest, SetOpenFilesResponse, SetVisibilityRequest,
    SetVisibilityResponse, WatchChangesRequest, WatchChangesResponse, WatchRequest, WatchResponse,
};
use sigo_rpc::{ResponseSink, RpcContext, StatusCode, Trailer};
use sigo_types::error::codes;
use sigo_types::sync::MutexExt;
use tokio::sync::watch;

use sigo_rpc::RpcAuthorizer;

use crate::config::WorkbenchCall;
use crate::error::FilesError;
use crate::manager::{
    FILES_CHANNEL_VERSION, FILES_DIR_LIST_DEADLINE, FILES_MAX_CONCURRENT_OPS,
    FILES_MAX_FRAME_BYTES, FILES_ROOT_OPEN_DEADLINE, FILES_TERMINAL_RESOLVE_DEADLINE, FilesManager,
};

mod streams;

use streams::{
    handle_read_diff_stream, handle_read_file_stream, handle_search_stream,
    handle_watch_changes_stream, handle_watch_stream,
};

fn resolve_session_id<C: WorkbenchCall>(requested: &str, caller: &C) -> String {
    if !requested.is_empty() {
        return requested.to_owned();
    }
    caller.session_id()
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
        *entry = entry.saturating_add(1);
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
                *count = count.saturating_sub(1);
            }
        }
    }
}

fn revoked_trailer() -> Trailer {
    Trailer::error(
        StatusCode::Unauthenticated,
        codes::DEVICE_REVOKED,
        "Device was revoked.",
    )
}

fn cancelled_trailer(ctx: &RpcContext) -> Trailer {
    if ctx.is_revoked() {
        revoked_trailer()
    } else {
        FilesError::cancelled().into_trailer()
    }
}

/// Runs a cancellable Files future for an already-authorized `WorkbenchCtx` caller with combined
/// mux cancellation (`ctx`, including automatic device revocation), explicit `CancelOperation`,
/// and server deadline.
pub(crate) async fn run_cancellable<C, T, F>(
    manager: &FilesManager,
    caller: &C,
    operation_id: &str,
    deadline: Duration,
    make_fut: F,
) -> Result<T, Trailer>
where
    C: WorkbenchCall,
    F: FnOnce(
        watch::Receiver<bool>,
    ) -> std::pin::Pin<Box<dyn Future<Output = Result<T, FilesError>> + Send>>,
{
    let ctx = caller.rpc_context();
    if ctx.is_cancelled() {
        return Err(cancelled_trailer(ctx));
    }
    caller.record_activity();

    let (op_tx, op_rx, _guard) = manager.register_operation(operation_id);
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
        () = ctx.cancelled() => {
            let _ = op_tx.send(true);
            Err(cancelled_trailer(ctx))
        }
    }
}

/// Generated `sigo.files.v1.FilesService` implementation mounted on `DaemonRouter`.
pub struct Files {
    manager: FilesManager,
    active_watches: Arc<SessionSlots>,
    active_changes: Arc<SessionSlots>,
}

impl Files {
    pub fn new(manager: FilesManager) -> Self {
        Self {
            manager,
            active_watches: Arc::new(SessionSlots::default()),
            active_changes: Arc::new(SessionSlots::default()),
        }
    }
}

impl<A: RpcAuthorizer> FilesService<A> for Files
where
    A::WorkbenchCtx: WorkbenchCall,
{
    fn files_hello(
        &self,
        caller: A::WorkbenchCtx,
        _request: FilesHelloRequest,
    ) -> impl Future<Output = Result<FilesHelloResponse, Trailer>> + Send {
        std::future::ready({
            caller.record_activity();
            Ok(FilesHelloResponse {
                version: FILES_CHANNEL_VERSION,
                max_frame_bytes: FILES_MAX_FRAME_BYTES,
                max_concurrent_ops: FILES_MAX_CONCURRENT_OPS,
            })
        })
    }

    async fn open_root(
        &self,
        caller: A::WorkbenchCtx,
        request: OpenRootRequest,
    ) -> Result<OpenRootResponse, Trailer> {
        let Some(reference) = request.reference else {
            return Err(FilesError::invalid_request("Missing terminal reference.").into_trailer());
        };
        let env_id = self.manager.environment_id().to_owned();
        let files = self.manager.clone();
        let root = run_cancellable(
            &self.manager,
            &caller,
            &request.operation_id,
            FILES_ROOT_OPEN_DEADLINE,
            move |mut cancel| {
                Box::pin(async move { files.open_root(&env_id, &reference, &mut cancel).await })
            },
        )
        .await?;
        Ok(OpenRootResponse { root: Some(root) })
    }

    async fn open_root_for_file(
        &self,
        caller: A::WorkbenchCtx,
        request: OpenRootForFileRequest,
    ) -> Result<OpenRootForFileResponse, Trailer> {
        let env_id = self.manager.environment_id().to_owned();
        if request.environment_id != env_id {
            return Err(
                FilesError::root_not_found("Target core could not be found.").into_trailer(),
            );
        }
        let files = self.manager.clone();
        let core_id = request.core_id;
        let path = request.path;
        let (root, relative_path) = run_cancellable(
            &self.manager,
            &caller,
            &request.operation_id,
            FILES_ROOT_OPEN_DEADLINE,
            move |mut cancel| {
                Box::pin(async move {
                    files
                        .open_root_for_file(&env_id, &core_id, &path, &mut cancel)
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
        caller: A::WorkbenchCtx,
        request: OpenRootForSpaceRequest,
    ) -> Result<OpenRootForSpaceResponse, Trailer> {
        let env_id = self.manager.environment_id().to_owned();
        if request.environment_id != env_id {
            return Err(
                FilesError::root_not_found("Space folder could not be found.").into_trailer(),
            );
        }
        let files = self.manager.clone();
        let core_id = request.core_id;
        let space_id = request.space_id;
        let root = run_cancellable(
            &self.manager,
            &caller,
            &request.operation_id,
            FILES_ROOT_OPEN_DEADLINE,
            move |mut cancel| {
                Box::pin(async move {
                    files
                        .open_root_for_space(&env_id, &core_id, &space_id, &mut cancel)
                        .await
                })
            },
        )
        .await?;
        Ok(OpenRootForSpaceResponse { root: Some(root) })
    }

    async fn resolve_terminal_path(
        &self,
        caller: A::WorkbenchCtx,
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
        let env_id = self.manager.environment_id().to_owned();
        let files = self.manager.clone();
        let out = run_cancellable(
            &self.manager,
            &caller,
            &request.operation_id,
            FILES_TERMINAL_RESOLVE_DEADLINE,
            move |mut cancel| {
                Box::pin(async move {
                    files
                        .resolve_terminal_path(&env_id, &reference, &target, mode, &mut cancel)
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
        caller: A::WorkbenchCtx,
        request: ListDirRequest,
    ) -> Result<ListDirResponse, Trailer> {
        if request.root.is_empty() || request.root.len() > 128 {
            return Err(FilesError::invalid_request("Invalid root handle.").into_trailer());
        }
        let root_handle = request.root;
        let req_path = request.path;
        let files = self.manager.clone();
        let root_for_resp = root_handle.clone();
        let (normalized_path, listed) = run_cancellable(
            &self.manager,
            &caller,
            &request.operation_id,
            FILES_DIR_LIST_DEADLINE,
            move |mut cancel| {
                Box::pin(async move { files.list_dir(&root_handle, &req_path, &mut cancel).await })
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
        caller: A::WorkbenchCtx,
        request: ReadFileRequest,
        responses: ResponseSink<ReadFileResponse>,
    ) -> Result<(), Trailer> {
        handle_read_file_stream(request, responses, &caller, &self.manager).await
    }

    fn cancel_operation(
        &self,
        _caller: A::WorkbenchCtx,
        request: CancelOperationRequest,
    ) -> impl Future<Output = Result<CancelOperationResponse, Trailer>> + Send {
        std::future::ready({
            let cancelled = self.manager.cancel_operation(&request.operation_id);
            Ok(CancelOperationResponse { cancelled })
        })
    }

    async fn watch(
        &self,
        caller: A::WorkbenchCtx,
        request: WatchRequest,
        responses: ResponseSink<WatchResponse>,
    ) -> Result<(), Trailer> {
        handle_watch_stream(
            request,
            responses,
            &caller,
            &self.manager,
            &self.active_watches,
        )
        .await
    }

    async fn watch_changes(
        &self,
        caller: A::WorkbenchCtx,
        request: WatchChangesRequest,
        responses: ResponseSink<WatchChangesResponse>,
    ) -> Result<(), Trailer> {
        handle_watch_changes_stream(
            request,
            responses,
            &caller,
            &self.manager,
            &self.active_changes,
        )
        .await
    }

    async fn read_diff(
        &self,
        caller: A::WorkbenchCtx,
        request: ReadDiffRequest,
        responses: ResponseSink<ReadDiffResponse>,
    ) -> Result<(), Trailer> {
        handle_read_diff_stream(request, responses, &caller, &self.manager).await
    }

    fn set_visibility(
        &self,
        caller: A::WorkbenchCtx,
        request: SetVisibilityRequest,
    ) -> impl Future<Output = Result<SetVisibilityResponse, Trailer>> + Send {
        std::future::ready({
            caller.record_activity();
            let sid = resolve_session_id(&request.session_id, &caller);
            self.manager.set_visibility(&sid, request.visible);
            Ok(SetVisibilityResponse {})
        })
    }

    fn set_open_files(
        &self,
        caller: A::WorkbenchCtx,
        request: SetOpenFilesRequest,
    ) -> impl Future<Output = Result<SetOpenFilesResponse, Trailer>> + Send {
        std::future::ready(if request.root.is_empty() || request.root.len() > 128 {
            Err(FilesError::invalid_request("Invalid root handle.").into_trailer())
        } else {
            caller.record_activity();
            let sid = resolve_session_id(&request.session_id, &caller);
            self.manager
                .set_open_files(&sid, &request.root, request.paths)
                .map(|()| SetOpenFilesResponse {})
                .map_err(FilesError::into_trailer)
        })
    }

    async fn search(
        &self,
        caller: A::WorkbenchCtx,
        request: SearchRequest,
        responses: ResponseSink<SearchResponse>,
    ) -> Result<(), Trailer> {
        handle_search_stream(request, responses, &caller, &self.manager).await
    }
}
