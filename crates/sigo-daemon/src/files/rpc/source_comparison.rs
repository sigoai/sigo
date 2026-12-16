use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use herdr_client::layout::space_places;
use herdr_client::types::{TerminalListParams, TerminalState};
use prost::Message;
use sigo_channel::rpc::{RpcServer, StatusCode, Trailer};
use sigo_protocol::files::v1::{
    AuthorizeFollowUpRequest, AuthorizeFollowUpResponse, CompareSourcesRequest,
    CompareSourcesResponse, FilesDiffStatus, FilesFileDiffMeta, ReadSourceDiffRequest,
    ReadSourceDiffResponse, SourceChange as ProtoSourceChange,
    SourceChangeKind as ProtoSourceChangeKind, SourceComparisonOrigin,
};
use sigo_protocol::{
    DOMAIN_CODE_DEVICE_REVOKED, DOMAIN_CODE_PERMISSION_DENIED,
    METHOD_AUTHORIZE_EXPLAINER_FOLLOW_UP, METHOD_COMPARE_EXPLAINER_SOURCES,
    METHOD_READ_EXPLAINER_SOURCE_DIFF,
};
use tokio::sync::{Semaphore, watch};

use crate::access::SessionCaller;
use crate::explainer_follow_ups::save_authorization;
use crate::explainer_sources::{
    SourceChangeKind, SourceError, SourceOrigin, compare_sources, read_source_diff,
    registered_checkout, registered_checkouts, validate_origin, verify_repository_checkout,
};
use crate::files::paths::is_sensitive_file_path;
use crate::files::{FILES_MAX_FRAME_BYTES, FilesError, FilesManager, terminal_effective_cwd};
use crate::relay_link::read_environment_snapshot;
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
        server.handle_unary_bytes(METHOD_AUTHORIZE_EXPLAINER_FOLLOW_UP, move |body, ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            let limit = Arc::clone(&limit);
            async move {
                let request = decode::<AuthorizeFollowUpRequest>(&body)?;
                let Some(relay) = caller.relay_context() else {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_PERMISSION_DENIED,
                        "Follow-up authorization requires a trusted remote device.",
                    ));
                };
                if !state.allow_remote_writes {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_PERMISSION_DENIED,
                        "Remote writes are disabled on this Computer.",
                    ));
                }
                validate_authorization_request(&request)?;
                let device_id = relay.device_id.clone();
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
                            let linked = read_environment_snapshot(&machine.state_dir)
                                .ok()
                                .flatten()
                                .filter(|link| link.unlinked_at.is_none());
                            if !linked.is_some_and(|link| link.account_id == request.account_id) {
                                return Err(FilesError {
                                    status: StatusCode::PermissionDenied,
                                    code: DOMAIN_CODE_PERMISSION_DENIED,
                                    message: "This Computer is not linked to that Account.".into(),
                                });
                            }
                            let candidates = authorization_checkouts(&machine, &mut cancel).await?;
                            let mut unavailable = SourceError::RepositoryUnavailable;
                            for (core_id, checkout) in candidates {
                                match verify_repository_checkout(
                                    &checkout,
                                    &request.repository_identity,
                                    &request.commit,
                                    &mut cancel,
                                )
                                .await
                                {
                                    Ok(canonical_root) => {
                                        if !machine.access.store().is_trusted(&device_id) {
                                            return Err(FilesError {
                                                status: StatusCode::Unauthenticated,
                                                code: DOMAIN_CODE_DEVICE_REVOKED,
                                                message: "Device was revoked.".into(),
                                            });
                                        }
                                        let capability = save_authorization(
                                            &machine.state_dir,
                                            &request.account_id,
                                            &device_id,
                                            &request.intent_digest,
                                            &request.repository_identity,
                                            &request.commit,
                                            &request.agent,
                                            canonical_root,
                                            core_id,
                                        )
                                        .map_err(|_| {
                                            FilesError::unavailable(
                                                "Could not persist follow-up authorization.",
                                            )
                                        })?
                                        .ok_or_else(|| FilesError {
                                            status: StatusCode::PermissionDenied,
                                            code: DOMAIN_CODE_PERMISSION_DENIED,
                                            message: "This Computer is not linked to that Account."
                                                .into(),
                                        })?;
                                        return Ok(AuthorizeFollowUpResponse { capability }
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

fn validate_authorization_request(request: &AuthorizeFollowUpRequest) -> Result<(), Trailer> {
    let valid_hex = |value: &str| {
        value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
    };
    let valid_digest = request.intent_digest.len() == 43
        && URL_SAFE_NO_PAD
            .decode(&request.intent_digest)
            .ok()
            .is_some_and(|bytes| bytes.len() == 32);
    if request.account_id.is_empty()
        || request.account_id.len() > 256
        || request.account_id.chars().any(char::is_control)
        || !valid_digest
        || request.repository_identity.len() != 64
        || !valid_hex(&request.repository_identity)
        || !matches!(request.commit.len(), 40 | 64)
        || !valid_hex(&request.commit)
        || !matches!(request.agent.as_str(), "claude-code" | "codex")
    {
        return Err(
            FilesError::invalid_request("Invalid follow-up authorization request.").into_trailer(),
        );
    }
    Ok(())
}

async fn authorization_checkouts(
    state: &DaemonRpcState,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Vec<(String, PathBuf)>, FilesError> {
    let mut cores = state.streams.live_core_sessions().await;
    cores.sort_by(|left, right| left.0.cmp(&right.0));
    let Some(default_core_id) = cores.first().map(|(core_id, _, _)| core_id.clone()) else {
        return Err(FilesError::unavailable(
            "No live core is available on this Computer.",
        ));
    };
    let mut seen = HashSet::new();
    let mut candidates = Vec::new();
    for (core_id, _, session) in cores.into_iter().take(MAX_CORES) {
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
        for path in space_cwds
            .into_iter()
            .chain(cwds.into_values())
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
        {
            if seen.insert(path.clone()) {
                candidates.push((core_id.clone(), path));
                if candidates.len() >= MAX_ROOTS {
                    return Ok(candidates);
                }
            }
        }
    }
    for path in registered_checkouts(&state.state_dir, MAX_ROOTS, cancel).await {
        if seen.insert(path.clone()) {
            candidates.push((default_core_id.clone(), path));
            if candidates.len() >= MAX_ROOTS {
                break;
            }
        }
    }
    Ok(candidates)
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
