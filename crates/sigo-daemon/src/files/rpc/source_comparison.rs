use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use herdr_client::layout::space_places;
use herdr_client::types::{TerminalListParams, TerminalState};
use prost::Message;
use sigo_channel::rpc::{RpcServer, Trailer};
use sigo_protocol::files::v1::{
    CompareSourcesRequest, CompareSourcesResponse, FilesDiffStatus, FilesFileDiffMeta,
    ReadSourceDiffRequest, ReadSourceDiffResponse, SourceChange as ProtoSourceChange,
    SourceChangeKind as ProtoSourceChangeKind, SourceComparisonOrigin,
};
use sigo_protocol::{METHOD_COMPARE_EXPLAINER_SOURCES, METHOD_READ_EXPLAINER_SOURCE_DIFF};
use tokio::sync::{Semaphore, watch};

use crate::access::SessionCaller;
use crate::explainer_sources::{
    SourceChangeKind, SourceError, SourceOrigin, compare_sources, read_source_diff,
    registered_checkout, validate_origin,
};
use crate::files::paths::is_sensitive_file_path;
use crate::files::{FILES_MAX_FRAME_BYTES, FilesError, FilesManager, terminal_effective_cwd};
use crate::rpc_server::DaemonRpcState;

use super::run_guarded;

const MAX_CORES: usize = 4;
const MAX_ROOTS: usize = 8;
const DEADLINE: Duration = Duration::from_secs(10);

pub(super) fn register(server: &RpcServer, state: Arc<DaemonRpcState>, caller: SessionCaller) {
    let limit = Arc::new(Semaphore::new(2));
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        let limit = Arc::clone(&limit);
        server.handle_unary_bytes(METHOD_COMPARE_EXPLAINER_SOURCES, move |body, ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            let limit = Arc::clone(&limit);
            async move {
                let request = decode::<CompareSourcesRequest>(&body)?;
                let origin = checked_origin(request.origin)?;
                let machine = Arc::clone(&state);
                run_guarded(
                    &state,
                    &caller,
                    &ctx,
                    &request.operation_id,
                    DEADLINE,
                    move |mut cancel| {
                        Box::pin(async move {
                            let _permit = limit.try_acquire().map_err(|_| {
                                FilesError::limit_exceeded("Source comparison is busy.")
                            })?;
                            let mut unavailable = SourceError::RepositoryUnavailable;
                            for checkout in checkouts(&machine, &origin, &mut cancel).await {
                                match compare_sources(&checkout, &origin, &mut cancel).await {
                                    Ok(result) => {
                                        return Ok(CompareSourcesResponse {
                                            target_commit: result.target_commit,
                                            branch: result.branch,
                                            total: result.total as u32,
                                            changes: result
                                                .changes
                                                .into_iter()
                                                .map(|file| {
                                                    let kind = match file.kind {
                                                        SourceChangeKind::Modified => {
                                                            ProtoSourceChangeKind::Modified
                                                        }
                                                        SourceChangeKind::Renamed => {
                                                            ProtoSourceChangeKind::Renamed
                                                        }
                                                        SourceChangeKind::Deleted => {
                                                            ProtoSourceChangeKind::Deleted
                                                        }
                                                        SourceChangeKind::TypeChanged => {
                                                            ProtoSourceChangeKind::TypeChanged
                                                        }
                                                    };
                                                    ProtoSourceChange {
                                                        path: file.path,
                                                        new_path: file.new_path,
                                                        kind: kind.into(),
                                                        added: file.added,
                                                        removed: file.removed,
                                                    }
                                                })
                                                .collect(),
                                        }
                                        .encode_to_vec());
                                    }
                                    Err(SourceError::RepositoryUnavailable) => {}
                                    Err(err) => unavailable = err,
                                }
                            }
                            Err(files_error(unavailable))
                        })
                    },
                )
                .await
            }
        });
    }
    server.handle_unary_bytes(METHOD_READ_EXPLAINER_SOURCE_DIFF, move |body, ctx| {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        let limit = Arc::clone(&limit);
        async move {
            let request = decode::<ReadSourceDiffRequest>(&body)?;
            let origin = checked_origin(request.origin)?;
            let machine = Arc::clone(&state);
            run_guarded(
                &state,
                &caller,
                &ctx,
                &request.operation_id,
                DEADLINE,
                move |mut cancel| {
                    Box::pin(async move {
                        let _permit = limit.try_acquire().map_err(|_| {
                            FilesError::limit_exceeded("Source comparison is busy.")
                        })?;
                        let mut unavailable = SourceError::RepositoryUnavailable;
                        for checkout in checkouts(&machine, &origin, &mut cancel).await {
                            match read_source_diff(
                                &checkout,
                                &origin,
                                &request.target_commit,
                                &request.path,
                                &mut cancel,
                            )
                            .await
                            {
                                Ok(diff) => {
                                    let meta = FilesFileDiffMeta {
                                        root: "explainer-source".into(),
                                        path: request.path.clone(),
                                        status: FilesDiffStatus::Modified.into(),
                                        added: diff.added,
                                        removed: diff.removed,
                                        binary: diff.binary,
                                        oversized: false,
                                        untracked: false,
                                        sensitive: is_sensitive_file_path(&request.path),
                                        revision: 0,
                                    };
                                    let response = ReadSourceDiffResponse {
                                        meta: Some(meta),
                                        hunks: diff.hunks,
                                    };
                                    if response.encoded_len() > FILES_MAX_FRAME_BYTES as usize {
                                        return Err(files_error(SourceError::TooLarge));
                                    }
                                    return Ok(response.encode_to_vec());
                                }
                                Err(SourceError::RepositoryUnavailable) => {}
                                Err(err) => unavailable = err,
                            }
                        }
                        Err(files_error(unavailable))
                    })
                },
            )
            .await
        }
    });
}

fn decode<T: Message + Default>(body: &[u8]) -> Result<T, Trailer> {
    if body.len() > 256 * 1024 {
        return Err(FilesError::limit_exceeded("Source request is too large.").into_trailer());
    }
    T::decode(body)
        .map_err(|_| FilesError::invalid_request("Invalid source request.").into_trailer())
}

fn checked_origin(origin: Option<SourceComparisonOrigin>) -> Result<SourceOrigin, Trailer> {
    let origin = origin
        .ok_or_else(|| FilesError::invalid_request("Missing source origin.").into_trailer())?;
    let origin = SourceOrigin {
        root: origin.root,
        commit: origin.commit,
        identity: origin.identity,
        source_files: origin.source_files,
    };
    validate_origin(&origin).map_err(|err| files_error(err).into_trailer())?;
    Ok(origin)
}

fn files_error(err: SourceError) -> FilesError {
    match err {
        SourceError::InvalidSourceFiles => FilesError::invalid_request(err.to_string()),
        SourceError::Cancelled => FilesError::cancelled(),
        SourceError::TooLarge => FilesError::limit_exceeded(err.to_string()),
        SourceError::RepositoryUnavailable => FilesError::root_not_found(err.to_string()),
        SourceError::BaselineUnavailable => FilesError::not_found(err.to_string()),
        SourceError::DefaultBranchUnavailable => FilesError {
            code: "source_default_branch_unavailable",
            ..FilesError::unavailable(err.to_string())
        },
        SourceError::Unavailable => FilesError::unavailable(err.to_string()),
    }
}

async fn checkouts(
    state: &DaemonRpcState,
    origin: &SourceOrigin,
    cancel: &mut watch::Receiver<bool>,
) -> Vec<PathBuf> {
    let local_root = registered_checkout(&state.state_dir, origin, cancel).await;
    if origin.identity.is_none() {
        return local_root.into_iter().collect();
    }
    let mut roots = BTreeSet::new();
    // A registered root takes priority over current Space folders and terminal working directories.
    let mut cores = state.streams.live_core_sessions().await;
    cores.sort_by(|left, right| left.0.cmp(&right.0));
    for (_, _, session) in cores.into_iter().take(MAX_CORES) {
        let Ok(list) = session
            .terminal_list(TerminalListParams {
                all: Some(true),
                labels: None,
            })
            .await
        else {
            continue;
        };
        let cwds: HashMap<_, _> = list
            .terminals
            .iter()
            .filter_map(|terminal| {
                if terminal.state != TerminalState::Live || terminal.address.contains('/') {
                    return None;
                }
                Some((terminal.address.clone(), terminal_effective_cwd(terminal)?))
            })
            .collect();
        let layout = FilesManager::read_layout_value(&session, None).await;
        let space_cwds: Vec<_> = space_places(layout.as_ref(), &cwds).into_values().collect();
        roots.extend(
            space_cwds
                .into_iter()
                .chain(cwds.into_values())
                .map(PathBuf::from)
                .filter(|path| path.is_absolute()),
        );
        if roots.len() >= MAX_ROOTS {
            break;
        }
    }
    if let Some(root) = &local_root {
        roots.remove(root);
    }
    local_root
        .into_iter()
        .chain(roots)
        .take(MAX_ROOTS)
        .collect()
}
