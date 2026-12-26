use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use herdr_client::layout::space_places;
use herdr_client::types::{TerminalListParams, TerminalState};
use prost::Message;
use sigo_protocol::files::v1::{
    AuthorizeFollowUpRequest, AuthorizeFollowUpResponse, CompareSourcesRequest,
    CompareSourcesResponse, FilesDiffHunk, FilesDiffHunkLine, FilesDiffLineKind, FilesDiffStatus,
    FilesFileDiffMeta, FollowUpResponderKind, ProbeFollowUpResponderRequest,
    ProbeFollowUpResponderResponse, ReadSourceDiffRequest, ReadSourceDiffResponse,
    SourceChange as ProtoSourceChange, SourceChangeKind as ProtoSourceChangeKind,
    SourceComparisonOrigin, SourceComparisonService,
};
use sigo_rpc::Trailer;
use sigo_service_client::explainer_delivery::FollowUpResponder;
use sigo_types::BoxFuture;
use sigo_types::error::codes;
use tokio::sync::{Semaphore, watch};

use crate::explainer_follow_ups::ExplainerDeps;
use crate::explainer_follow_ups::{probe_responder, save_authorization};
use crate::source_registry::{registered_checkout, registered_checkouts};
use sigo_access::SessionCaller;
use sigo_access::{DaemonAuthorizer, TrustedRelayCtx, WorkbenchCtx};
use sigo_explainer_capture::explainer_sources::{
    DiffHunk, DiffLineKind, SourceChangeKind, SourceError, SourceOrigin, compare_sources,
    read_source_diff, validate_origin, verify_repository_checkout,
};
use sigo_files::{FilesError, is_sensitive_file_path};
use sigo_types::error::ErrorKind;

const FILES_MAX_FRAME_BYTES: u32 = 1024 * 1024;

fn terminal_effective_cwd(term: &herdr_client::types::Terminal) -> Option<String> {
    if let Some(ref fg) = term.foreground
        && !fg.cwd.is_empty()
    {
        return Some(fg.cwd.clone());
    }
    if !term.cwd.is_empty() {
        return Some(term.cwd.clone());
    }
    None
}

async fn read_layout_value(
    session: &herdr_client::session::CoreSession,
    machine_name: Option<&str>,
) -> Option<serde_json::Value> {
    use herdr_client::session::CoreRpcCallOptions;
    use herdr_client::types::{DocGetParams, DocGetResult, METHOD_DOC_GET};
    for doc_name in ["herdr-app", "herdr.layout"] {
        let params = DocGetParams {
            name: doc_name.to_owned(),
            on: machine_name.map(ToOwned::to_owned),
        };
        let res: Result<DocGetResult, _> = session
            .call_typed(METHOD_DOC_GET, &params, CoreRpcCallOptions::default())
            .await;
        if let Ok(doc) = res {
            return Some(doc.value);
        }
    }
    None
}

async fn run_cancellable<T, F>(
    state: &ExplainerDeps,
    caller: &SessionCaller,
    ctx: &sigo_rpc::RpcContext,
    operation: Option<sigo_files::FilesOperationId>,
    deadline: Duration,
    make_fut: F,
) -> Result<T, Trailer>
where
    F: FnOnce(watch::Receiver<bool>) -> BoxFuture<'static, Result<T, FilesError>>,
{
    if ctx.is_cancelled() {
        return Err(FilesError::cancelled().into_trailer());
    }
    if let Some(relay) = caller.relay_context() {
        relay.record_activity(&state.host.access);
    }
    let (op_tx, op_rx, _guard) = state.host.files.register_operation(operation);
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
            Err(FilesError::cancelled().into_trailer())
        }
    }
}

const MAX_CORES: usize = 4;
const MAX_ROOTS: usize = 8;
const DEADLINE: Duration = Duration::from_secs(10);

/// Generated `sigo.files.v1.SourceComparisonService` implementation mounted on `DaemonRouter`
/// (ADR-0081).
pub(crate) struct SourceComparison {
    state: Arc<ExplainerDeps>,
    limit: Arc<Semaphore>,
}

impl SourceComparison {
    pub(crate) fn new(state: Arc<ExplainerDeps>) -> Self {
        Self {
            state,
            limit: Arc::new(Semaphore::new(2)),
        }
    }
}

impl SourceComparisonService<DaemonAuthorizer> for SourceComparison {
    async fn authorize_follow_up(
        &self,
        caller: TrustedRelayCtx,
        request: AuthorizeFollowUpRequest,
    ) -> Result<AuthorizeFollowUpResponse, Trailer> {
        validate_authorization_request(&request)?;
        let relay = Arc::clone(caller.device());
        let session_caller = SessionCaller::Relay(Arc::clone(&relay));
        let device_id = relay.device_id.clone();
        let machine = Arc::clone(&self.state);
        let limit = Arc::clone(&self.limit);
        run_cancellable(
            &self.state,
            &session_caller,
            caller.call(),
            sigo_files::FilesOperationId::from_wire(&request.operation_id),
            DEADLINE,
            move |mut cancel| {
                Box::pin(async move {
                    let _permit = limit
                        .try_acquire()
                        .map_err(|_| FilesError::limit_exceeded("Source comparison is busy."))?;
                    let linked = machine
                        .host
                        .environment
                        .read_link_snapshot()
                        .await
                        .ok()
                        .flatten()
                        .filter(|link| link.ended.is_none());
                    if linked.is_none_or(|link| link.account_id.as_str() != request.account_id) {
                        return Err(FilesError::new(
                            ErrorKind::PermissionDenied,
                            codes::PERMISSION_DENIED,
                            "This Computer is not linked to that Account.",
                        ));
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
                                if !relay.is_active_trusted(&machine.host.access) {
                                    return Err(FilesError::new(
                                        ErrorKind::Unauthenticated,
                                        codes::DEVICE_REVOKED,
                                        "Device was revoked.",
                                    ));
                                }
                                let capability = save_authorization(
                                    &machine.host.environment,
                                    &request.account_id.parse().map_err(|_| {
                                        FilesError::unavailable("Invalid account ID.")
                                    })?,
                                    &device_id,
                                    &request.intent_digest,
                                    &request.repository_identity,
                                    &request.commit,
                                    &request.agent,
                                    canonical_root,
                                    core_id,
                                )
                                .await
                                .map_err(|_| {
                                    FilesError::unavailable(
                                        "Could not persist follow-up authorization.",
                                    )
                                })?
                                .ok_or_else(|| {
                                    FilesError::new(
                                        ErrorKind::PermissionDenied,
                                        codes::PERMISSION_DENIED,
                                        "This Computer is not linked to that Account.",
                                    )
                                })?;
                                machine.wake_follow_ups();
                                return Ok(AuthorizeFollowUpResponse { capability });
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

    async fn probe_follow_up_responder(
        &self,
        caller: WorkbenchCtx,
        request: ProbeFollowUpResponderRequest,
    ) -> Result<ProbeFollowUpResponderResponse, Trailer> {
        if request.core_id.is_empty()
            || request.core_id.len() > 256
            || request.terminal_id.is_empty()
            || request.terminal_id.len() > 256
            || request.terminal_id.contains('/')
            || !matches!(request.agent.as_str(), "claude-code" | "codex")
            || request.conversation_id.is_empty()
            || request.conversation_id.len() > 256
        {
            return Err(
                FilesError::invalid_request("Invalid follow-up responder probe request.")
                    .into_trailer(),
            );
        }
        let machine = Arc::clone(&self.state);
        let limit = Arc::clone(&self.limit);
        run_cancellable(
            &self.state,
            caller.caller(),
            caller.call(),
            sigo_files::FilesOperationId::from_wire(&request.operation_id),
            DEADLINE,
            move |_cancel| {
                Box::pin(async move {
                    let _permit = limit
                        .try_acquire()
                        .map_err(|_| FilesError::limit_exceeded("Source comparison is busy."))?;
                    let (responder, busy) = probe_responder(
                        &machine,
                        &request
                            .core_id
                            .parse()
                            .map_err(|_| FilesError::unavailable("Invalid core ID."))?,
                        &request.terminal_id,
                        &request.agent,
                        &request
                            .conversation_id
                            .parse()
                            .map_err(|_| FilesError::unavailable("Invalid conversation ID."))?,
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
                    })
                })
            },
        )
        .await
    }

    async fn compare_sources(
        &self,
        caller: WorkbenchCtx,
        request: CompareSourcesRequest,
    ) -> Result<CompareSourcesResponse, Trailer> {
        let origin = checked_origin(request.origin)?;
        let machine = Arc::clone(&self.state);
        let limit = Arc::clone(&self.limit);
        run_cancellable(
            &self.state,
            caller.caller(),
            caller.call(),
            sigo_files::FilesOperationId::from_wire(&request.operation_id),
            DEADLINE,
            move |mut cancel| {
                Box::pin(async move {
                    let _permit = limit
                        .try_acquire()
                        .map_err(|_| FilesError::limit_exceeded("Source comparison is busy."))?;
                    let mut unavailable = SourceError::RepositoryUnavailable;
                    for checkout in checkouts(&machine, &origin, &mut cancel).await {
                        match compare_sources(&checkout, &origin, &mut cancel).await {
                            Ok(result) => {
                                return Ok(CompareSourcesResponse {
                                    target_commit: result.target_commit,
                                    branch: result.branch,
                                    total: u32::try_from(result.total).unwrap_or(u32::MAX),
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
                                });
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

    async fn read_source_diff(
        &self,
        caller: WorkbenchCtx,
        request: ReadSourceDiffRequest,
    ) -> Result<ReadSourceDiffResponse, Trailer> {
        let origin = checked_origin(request.origin)?;
        let machine = Arc::clone(&self.state);
        let limit = Arc::clone(&self.limit);
        run_cancellable(
            &self.state,
            caller.caller(),
            caller.call(),
            sigo_files::FilesOperationId::from_wire(&request.operation_id),
            DEADLINE,
            move |mut cancel| {
                Box::pin(async move {
                    let _permit = limit
                        .try_acquire()
                        .map_err(|_| FilesError::limit_exceeded("Source comparison is busy."))?;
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
                                    hunks: diff.hunks.into_iter().map(wire_hunk).collect(),
                                };
                                if response.encoded_len() > FILES_MAX_FRAME_BYTES as usize {
                                    return Err(files_error(SourceError::TooLarge));
                                }
                                return Ok(response);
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
            .is_ok_and(|bytes| bytes.len() == 32);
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
    default_core_id: &sigo_types::id::CoreId,
    registered: Vec<PathBuf>,
    live_core_paths: Vec<(sigo_types::id::CoreId, BTreeSet<PathBuf>)>,
) -> Vec<(sigo_types::id::CoreId, PathBuf)> {
    let mut seen = HashSet::new();
    let mut candidates = Vec::new();
    let mut live_by_path: BTreeMap<PathBuf, sigo_types::id::CoreId> = BTreeMap::new();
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
                .unwrap_or_else(|| default_core_id.clone());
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
    state: &ExplainerDeps,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Vec<(sigo_types::id::CoreId, PathBuf)>, FilesError> {
    let mut cores = state.host.streams.live_core_sessions().await;
    cores.sort_by(|left, right| left.0.cmp(&right.0));
    let Some(default_core_id) = cores.first().map(|(core_id, _, _)| core_id.clone()) else {
        return Err(FilesError::unavailable(
            "No live core is available on this Computer.",
        ));
    };
    let registered =
        registered_checkouts(state.host.environment.state_dir(), MAX_ROOTS, cancel).await;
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
        let layout = read_layout_value(&session, None).await;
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

fn wire_hunk(hunk: DiffHunk) -> FilesDiffHunk {
    FilesDiffHunk {
        header: hunk.header,
        old_start: hunk.old_start,
        old_lines: hunk.old_lines,
        new_start: hunk.new_start,
        new_lines: hunk.new_lines,
        lines: hunk
            .lines
            .into_iter()
            .map(|line| FilesDiffHunkLine {
                kind: match line.kind {
                    DiffLineKind::Add => FilesDiffLineKind::Add,
                    DiffLineKind::Remove => FilesDiffLineKind::Remove,
                    DiffLineKind::Context => FilesDiffLineKind::Context,
                }
                .into(),
                old_line: line.old_line.unwrap_or_default(),
                has_old_line: line.old_line.is_some(),
                new_line: line.new_line.unwrap_or_default(),
                has_new_line: line.new_line.is_some(),
                text: line.text,
            })
            .collect(),
    }
}

fn files_error(err: SourceError) -> FilesError {
    match err {
        SourceError::InvalidSourceFiles => FilesError::invalid_request(err.to_string()),
        SourceError::Cancelled => FilesError::cancelled(),
        SourceError::TooLarge => FilesError::limit_exceeded(err.to_string()),
        SourceError::RepositoryUnavailable => FilesError::root_not_found(err.to_string()),
        SourceError::BaselineUnavailable => FilesError::not_found(err.to_string()),
        SourceError::DefaultBranchUnavailable => FilesError::new(
            ErrorKind::Unavailable,
            "source_default_branch_unavailable",
            err.to_string(),
        ),
        SourceError::Unavailable => FilesError::unavailable(err.to_string()),
    }
    .with_source(err)
}

async fn checkouts(
    state: &ExplainerDeps,
    origin: &SourceOrigin,
    cancel: &mut watch::Receiver<bool>,
) -> Vec<PathBuf> {
    let local_root = registered_checkout(state.host.environment.state_dir(), origin, cancel).await;
    if origin.identity.is_none() {
        return local_root.into_iter().collect();
    }
    let mut roots = BTreeSet::new();
    // A registered root takes priority over current Space folders and terminal working directories.
    let mut cores = state.host.streams.live_core_sessions().await;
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
        let layout = read_layout_value(&session, None).await;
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

    #[test]
    fn source_diff_marks_bare_and_mixed_case_secret_suffixes_sensitive() {
        for path in [".pem", "certs/.key", ".p12", "X.PEM", "a/Server.Key"] {
            assert!(is_sensitive_file_path(path), "expected sensitive: {path:?}");
        }
        assert!(!is_sensitive_file_path("src/key.ts"));
    }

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
            &"core-a".parse().unwrap(),
            vec![
                PathBuf::from("/tmp/registered-closed"),
                PathBuf::from("/tmp/registered-open"),
            ],
            vec![
                ("core-a".parse().unwrap(), live_a),
                ("core-b".parse().unwrap(), live_b),
            ],
        );

        assert_eq!(merged.len(), MAX_ROOTS);
        assert_eq!(
            merged[0],
            (
                "core-a".parse().unwrap(),
                PathBuf::from("/tmp/registered-closed")
            )
        );
        assert_eq!(
            merged[1],
            (
                "core-b".parse().unwrap(),
                PathBuf::from("/tmp/registered-open")
            )
        );
        assert_eq!(
            merged[2..],
            [
                (
                    "core-a".parse().unwrap(),
                    PathBuf::from("/tmp/unrelated-00")
                ),
                (
                    "core-a".parse().unwrap(),
                    PathBuf::from("/tmp/unrelated-01")
                ),
                (
                    "core-a".parse().unwrap(),
                    PathBuf::from("/tmp/unrelated-02")
                ),
                (
                    "core-a".parse().unwrap(),
                    PathBuf::from("/tmp/unrelated-03")
                ),
                (
                    "core-a".parse().unwrap(),
                    PathBuf::from("/tmp/unrelated-04")
                ),
                (
                    "core-a".parse().unwrap(),
                    PathBuf::from("/tmp/unrelated-05")
                ),
            ]
        );
    }
}
