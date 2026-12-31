//! Protobuf RPC handlers for `sigo.files.v1.FilesService` with declarative `WorkbenchCtx`
//! authorization, explicit + mux `RESET` cancellation, and immediate `AccessRevocationWatch`
//! stream teardown.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::{FilesOperationId, FilesSession, RootHandle};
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
use sigo_types::BoxFuture;
use sigo_types::error::{IntoDomainError, codes};
use sigo_types::id::{EnvironmentId, TerminalRef};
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

impl FilesError {
    pub fn into_trailer(self) -> Trailer {
        self.into_domain_error().into()
    }
}

use streams::{
    handle_read_diff_stream, handle_read_file_stream, handle_search_stream,
    handle_watch_changes_stream, handle_watch_stream,
};

fn terminal_ref(
    reference: &sigo_protocol::terminals::v1::TerminalRef,
    environment_id: &EnvironmentId,
) -> Result<TerminalRef, Trailer> {
    let missing = || FilesError::terminal_not_found("Terminal could not be found.").into_trailer();
    if reference.environment_id != environment_id.as_str() {
        return Err(missing());
    }
    Ok(TerminalRef {
        core_id: reference.core_id.parse().map_err(|_| missing())?,
        terminal_id: reference.terminal_id.parse().map_err(|_| missing())?,
    })
}

/// Tracks active watch/changes subscriptions per client `session_id` on the global `Files` service.
#[derive(Default)]
struct SessionSlots {
    counts: Mutex<HashMap<FilesSession, usize>>,
}

struct SessionSlotGuard {
    slots: Arc<SessionSlots>,
    session_id: FilesSession,
}

impl SessionSlots {
    fn acquire(
        self: &Arc<Self>,
        session_id: &FilesSession,
        max: usize,
    ) -> Option<SessionSlotGuard> {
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
    operation_id: Option<FilesOperationId>,
    deadline: Duration,
    make_fut: F,
) -> Result<T, Trailer>
where
    C: WorkbenchCall,
    F: FnOnce(watch::Receiver<bool>) -> BoxFuture<'static, Result<T, FilesError>>,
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
        let reference = terminal_ref(&reference, self.manager.environment_id())?;
        let files = self.manager.clone();
        let root = run_cancellable(
            &self.manager,
            &caller,
            FilesOperationId::from_wire(&request.operation_id, caller.session_id()),
            FILES_ROOT_OPEN_DEADLINE,
            move |mut cancel| {
                Box::pin(async move { files.open_root(&reference, &mut cancel).await })
            },
        )
        .await?;
        Ok(OpenRootResponse {
            root: Some(root.into()),
        })
    }

    async fn open_root_for_file(
        &self,
        caller: A::WorkbenchCtx,
        request: OpenRootForFileRequest,
    ) -> Result<OpenRootForFileResponse, Trailer> {
        if request.environment_id != self.manager.environment_id().as_str() {
            return Err(
                FilesError::root_not_found("Target core could not be found.").into_trailer(),
            );
        }
        let files = self.manager.clone();
        let path = request.path;
        let core_id = request.core_id.parse().map_err(|_| {
            if !crate::paths::is_valid_absolute_path(&path) {
                return FilesError::invalid_path("Expected an absolute file path.").into_trailer();
            }
            FilesError::root_not_found("Target core could not be found.").into_trailer()
        })?;
        let (root, relative_path) = run_cancellable(
            &self.manager,
            &caller,
            FilesOperationId::from_wire(&request.operation_id, caller.session_id()),
            FILES_ROOT_OPEN_DEADLINE,
            move |mut cancel| {
                Box::pin(
                    async move { files.open_root_for_file(&core_id, &path, &mut cancel).await },
                )
            },
        )
        .await?;
        Ok(OpenRootForFileResponse {
            root: Some(root.into()),
            relative_path,
        })
    }

    async fn open_root_for_space(
        &self,
        caller: A::WorkbenchCtx,
        request: OpenRootForSpaceRequest,
    ) -> Result<OpenRootForSpaceResponse, Trailer> {
        if request.environment_id != self.manager.environment_id().as_str() {
            return Err(
                FilesError::root_not_found("Space folder could not be found.").into_trailer(),
            );
        }
        let files = self.manager.clone();
        let missing =
            || FilesError::root_not_found("Space folder could not be found.").into_trailer();
        let core_id = request.core_id.parse().map_err(|_| missing())?;
        let space_id = request.space_id.parse().map_err(|_| missing())?;
        let root = run_cancellable(
            &self.manager,
            &caller,
            FilesOperationId::from_wire(&request.operation_id, caller.session_id()),
            FILES_ROOT_OPEN_DEADLINE,
            move |mut cancel| {
                Box::pin(async move {
                    files
                        .open_root_for_space(&core_id, &space_id, &mut cancel)
                        .await
                })
            },
        )
        .await?;
        Ok(OpenRootForSpaceResponse {
            root: Some(root.into()),
        })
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
        let mode = FilesTerminalResolveMode::try_from(request.mode)
            .unwrap_or_default()
            .into();
        let target = target.into();
        let reference = terminal_ref(&reference, self.manager.environment_id())?;
        let files = self.manager.clone();
        let out = run_cancellable(
            &self.manager,
            &caller,
            FilesOperationId::from_wire(&request.operation_id, caller.session_id()),
            FILES_TERMINAL_RESOLVE_DEADLINE,
            move |mut cancel| {
                Box::pin(async move {
                    files
                        .resolve_terminal_path(&reference, &target, mode, &mut cancel)
                        .await
                })
            },
        )
        .await?;
        Ok(ResolveTerminalPathResponse {
            found: out.found,
            root: out.root.map(Into::into),
            relative_path: out.relative_path.unwrap_or_default(),
            matched_literal: out.matched_literal,
        })
    }

    async fn list_dir(
        &self,
        caller: A::WorkbenchCtx,
        request: ListDirRequest,
    ) -> Result<ListDirResponse, Trailer> {
        let root_handle: RootHandle = request.root.parse().map_err(FilesError::into_trailer)?;
        let req_path = request.path;
        let files = self.manager.clone();
        let root_for_resp = request.root;
        let (normalized_path, listed) = run_cancellable(
            &self.manager,
            &caller,
            FilesOperationId::from_wire(&request.operation_id, caller.session_id()),
            FILES_DIR_LIST_DEADLINE,
            move |mut cancel| {
                Box::pin(async move { files.list_dir(&root_handle, &req_path, &mut cancel).await })
            },
        )
        .await?;
        Ok(ListDirResponse {
            root: root_for_resp,
            path: normalized_path,
            entries: listed.entries.into_iter().map(Into::into).collect(),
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
        caller: A::WorkbenchCtx,
        request: CancelOperationRequest,
    ) -> impl Future<Output = Result<CancelOperationResponse, Trailer>> + Send {
        std::future::ready({
            let cancelled = FilesOperationId::from_wire(&request.operation_id, caller.session_id())
                .is_some_and(|id| self.manager.cancel_operation(&id));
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
            let sid = FilesSession::for_call(&request.session_id, caller.session_id());
            self.manager.set_visibility(&sid, request.visible);
            Ok(SetVisibilityResponse {})
        })
    }

    fn set_open_files(
        &self,
        caller: A::WorkbenchCtx,
        request: SetOpenFilesRequest,
    ) -> impl Future<Output = Result<SetOpenFilesResponse, Trailer>> + Send {
        std::future::ready(
            request
                .root
                .parse()
                .and_then(|root| {
                    caller.record_activity();
                    let sid = FilesSession::for_call(&request.session_id, caller.session_id());
                    self.manager
                        .set_open_files(&sid, &root, request.paths)
                        .map(|()| SetOpenFilesResponse {})
                })
                .map_err(FilesError::into_trailer),
        )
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
