use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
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
    CompareSourcesResponse, FilesDiffStatus, FilesFileDiffMeta, FollowUpResponderKind,
    ProbeFollowUpResponderRequest, ProbeFollowUpResponderResponse, ReadSourceDiffRequest,
    ReadSourceDiffResponse, SourceChange as ProtoSourceChange,
    SourceChangeKind as ProtoSourceChangeKind, SourceComparisonOrigin,
};
use sigo_protocol::{
    DOMAIN_CODE_DEVICE_REVOKED, DOMAIN_CODE_PERMISSION_DENIED,
    METHOD_AUTHORIZE_EXPLAINER_FOLLOW_UP, METHOD_COMPARE_EXPLAINER_SOURCES,
    METHOD_PROBE_EXPLAINER_FOLLOW_UP_RESPONDER, METHOD_READ_EXPLAINER_SOURCE_DIFF,
};
use sigo_service_client::explainer_delivery::FollowUpResponder;
use tokio::sync::{Semaphore, watch};

use crate::access::SessionCaller;
use crate::explainer_follow_ups::{probe_responder, save_authorization};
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
                let relay = caller.require_trusted_relay_device(&state.access)?.clone();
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
                                        if !relay.is_active_trusted(&machine.access) {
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
                                    Err(SourceError::Cancelled) => {
                                        return Err(files_error(SourceError::Cancelled));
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
        server.handle_unary_bytes(
            METHOD_PROBE_EXPLAINER_FOLLOW_UP_RESPONDER,
            move |body, ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                let limit = Arc::clone(&limit);
                async move {
                    let request = decode::<ProbeFollowUpResponderRequest>(&body)?;
                    caller.require_workbench_access(&state.access)?;
                    if request.core_id.is_empty()
                        || request.core_id.len() > 256
                        || request.terminal_address.is_empty()
                        || request.terminal_address.len() > 256
                        || request.terminal_address.contains('/')
                        || !matches!(request.agent.as_str(), "claude-code" | "codex")
                        || request.conversation_id.is_empty()
                        || request.conversation_id.len() > 256
                    {
                        return Err(FilesError::invalid_request(
                            "Invalid follow-up responder probe request.",
                        )
                        .into_trailer());
                    }
                    let machine = Arc::clone(&state);
                    run_guarded(
                        &state,
                        &caller,
                        &ctx,
                        &request.operation_id,
                        DEADLINE,
                        move |_cancel| {
                            Box::pin(async move {
                                let _permit = limit.try_acquire().map_err(|_| {
                                    FilesError::limit_exceeded("Source comparison is busy.")
                                })?;
                                let (responder, busy) = probe_responder(
                                    &machine,
                                    &request.core_id,
                                    &request.terminal_address,
                                    &request.agent,
                                    &request.conversation_id,
                                )
                                .await;
                                let kind = match responder {
                                    FollowUpResponder::OriginalConversation => {
                                        FollowUpResponderKind::OriginalConversation
                                    }
                                    FollowUpResponder::NewAgent => FollowUpResponderKind::NewAgent,
                                };
                                Ok(ProbeFollowUpResponderResponse {
                                    responder: kind.into(),
                                    busy,
                                }
                                .encode_to_vec())
                            })
                        },
                    )
                    .await
                }
            },
        );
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

fn merge_authorization_checkouts(
    default_core_id: &str,
    registered: Vec<PathBuf>,
    live_core_paths: Vec<(String, BTreeSet<PathBuf>)>,
) -> Vec<(String, PathBuf)> {
    let mut seen = HashSet::new();
    let mut candidates = Vec::new();
    let mut live_by_path: BTreeMap<PathBuf, String> = BTreeMap::new();
    for (core_id, paths) in live_core_paths {
        for path in paths {
            if path.is_absolute() {
                live_by_path.entry(path).or_insert_with(|| core_id.clone());
            }
        }
    }
    // Prioritize locally registered checkouts first so >= MAX_ROOTS open terminals or Spaces
    // cannot starve them, while keeping the live core owning the checkout when present.
    for path in registered {
        if path.is_absolute() && seen.insert(path.clone()) {
            let core_id = live_by_path
                .get(&path)
                .cloned()
                .unwrap_or_else(|| default_core_id.to_owned());
            candidates.push((core_id, path));
            if candidates.len() >= MAX_ROOTS {
                return candidates;
            }
        }
    }
    for (path, core_id) in live_by_path {
        if seen.insert(path.clone()) {
            candidates.push((core_id, path));
            if candidates.len() >= MAX_ROOTS {
                break;
            }
        }
    }
    candidates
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
    let registered = registered_checkouts(&state.state_dir, MAX_ROOTS, cancel).await;
    let mut live_core_paths = Vec::new();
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
        let paths: BTreeSet<PathBuf> = space_cwds
            .into_iter()
            .chain(cwds.into_values())
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .collect();
        live_core_paths.push((core_id, paths));
    }
    Ok(merge_authorization_checkouts(
        &default_core_id,
        registered,
        live_core_paths,
    ))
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    use sigo_channel::error::RpcError;
    use sigo_channel::rpc::RpcClient;
    use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
    use sigo_protocol::{DOMAIN_CODE_PERMISSION_DENIED, DOMAIN_CODE_SESSION_REQUIRED};
    use tokio::net::UnixStream;

    use crate::access::RelayDeviceContext;
    use crate::paths::ensure_private_socket_dir;

    #[test]
    fn merge_authorization_checkouts_prioritizes_registered_over_many_live_cwds_deterministically()
    {
        let mut live_a = BTreeSet::new();
        for idx in 0..10 {
            live_a.insert(PathBuf::from(format!("/tmp/unrelated-{idx:02}")));
        }
        let mut live_b = BTreeSet::new();
        live_b.insert(PathBuf::from("/tmp/registered-open"));
        live_b.insert(PathBuf::from("/tmp/unrelated-00"));

        let merged = merge_authorization_checkouts(
            "core-a",
            vec![
                PathBuf::from("/tmp/registered-closed"),
                PathBuf::from("/tmp/registered-open"),
            ],
            vec![("core-a".into(), live_a), ("core-b".into(), live_b)],
        );

        assert_eq!(merged.len(), MAX_ROOTS);
        assert_eq!(
            merged[0],
            ("core-a".into(), PathBuf::from("/tmp/registered-closed"))
        );
        assert_eq!(
            merged[1],
            ("core-b".into(), PathBuf::from("/tmp/registered-open"))
        );
        assert_eq!(
            merged[2..],
            [
                ("core-a".into(), PathBuf::from("/tmp/unrelated-00")),
                ("core-a".into(), PathBuf::from("/tmp/unrelated-01")),
                ("core-a".into(), PathBuf::from("/tmp/unrelated-02")),
                ("core-a".into(), PathBuf::from("/tmp/unrelated-03")),
                ("core-a".into(), PathBuf::from("/tmp/unrelated-04")),
                ("core-a".into(), PathBuf::from("/tmp/unrelated-05")),
            ]
        );
    }

    #[tokio::test]
    async fn authorize_follow_up_rejects_untrusted_relay_before_remote_write_gate_and_after_logout()
    {
        let base =
            PathBuf::from("/tmp").join(format!("sigo-auth-followup-{}", uuid::Uuid::new_v4()));
        let state_dir = base.join("state");
        ensure_private_socket_dir(&state_dir).unwrap();
        let state = super::super::tests::make_test_rpc_state(&state_dir);
        assert!(!state.allow_remote_writes);

        // 1. An untrusted/pending Relay device must get session_required (Unauthenticated),
        //    never probing allow_remote_writes (PermissionDenied).
        let (untrusted_ctx, _logout_rx, _rev_rx) = RelayDeviceContext::new(
            "pending-device".to_owned(),
            [9u8; sigo_channel::limits::POINT_SIZE],
            "env-key".to_owned(),
            None,
            None,
            None,
        );
        let (server_sock, client_sock) = UnixStream::pair().unwrap();
        let server = RpcServer::new(
            MuxSession::open_local_unix(
                server_sock,
                SessionRole::Responder,
                SessionOptions::default(),
            )
            .unwrap(),
        );
        register(
            &server,
            Arc::clone(&state),
            SessionCaller::Relay(Arc::clone(&untrusted_ctx)),
        );
        let dispatch = server.spawn_dispatch();
        let client = RpcClient::new(
            MuxSession::open_local_unix(
                client_sock,
                SessionRole::Initiator,
                SessionOptions::default(),
            )
            .unwrap(),
        );
        let request = AuthorizeFollowUpRequest {
            operation_id: "op-1".into(),
            account_id: "acct".into(),
            intent_digest: "A".repeat(43),
            repository_identity: "a".repeat(64),
            commit: "b".repeat(40),
            agent: "codex".into(),
        };
        let err = client
            .unary::<_, AuthorizeFollowUpResponse>(
                METHOD_AUTHORIZE_EXPLAINER_FOLLOW_UP,
                &request,
                Default::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            err,
            RpcError::Status { status, ref domain_code, .. }
                if status == StatusCode::Unauthenticated as i32
                    && domain_code == DOMAIN_CODE_SESSION_REQUIRED
        ));
        drop(client);
        dispatch.abort();

        // 2. A trusted Relay device gets PermissionDenied on allow_remote_writes = false,
        //    and after Logout it immediately drops back to session_required.
        let device_id = "trusted-device-1";
        let (ticket, _) = state.access.store().issue_ticket().unwrap();
        state.access.redeem_channel_ticket(device_id, &ticket, None);
        let watch = state.access.watch_device(device_id);
        let added_at = state.access.store().device_enrollment(device_id).unwrap();
        let (trusted_ctx, _logout_rx, _rev_rx) = RelayDeviceContext::new(
            device_id.to_owned(),
            [8u8; sigo_channel::limits::POINT_SIZE],
            "env-key".to_owned(),
            None,
            None,
            Some((watch, added_at)),
        );
        let (server_sock, client_sock) = UnixStream::pair().unwrap();
        let server = RpcServer::new(
            MuxSession::open_local_unix(
                server_sock,
                SessionRole::Responder,
                SessionOptions::default(),
            )
            .unwrap(),
        );
        register(
            &server,
            Arc::clone(&state),
            SessionCaller::Relay(Arc::clone(&trusted_ctx)),
        );
        let dispatch = server.spawn_dispatch();
        let client = RpcClient::new(
            MuxSession::open_local_unix(
                client_sock,
                SessionRole::Initiator,
                SessionOptions::default(),
            )
            .unwrap(),
        );
        let err = client
            .unary::<_, AuthorizeFollowUpResponse>(
                METHOD_AUTHORIZE_EXPLAINER_FOLLOW_UP,
                &request,
                Default::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            err,
            RpcError::Status { status, ref domain_code, .. }
                if status == StatusCode::PermissionDenied as i32
                    && domain_code == DOMAIN_CODE_PERMISSION_DENIED
        ));

        assert!(trusted_ctx.logout(&state.access));
        assert!(!trusted_ctx.is_active_trusted(&state.access));
        let err = client
            .unary::<_, AuthorizeFollowUpResponse>(
                METHOD_AUTHORIZE_EXPLAINER_FOLLOW_UP,
                &request,
                Default::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            err,
            RpcError::Status { status, ref domain_code, .. }
                if status == StatusCode::Unauthenticated as i32
                    && domain_code == DOMAIN_CODE_SESSION_REQUIRED
        ));

        drop(client);
        dispatch.abort();
        let _ = fs::remove_dir_all(&base);
    }
}
