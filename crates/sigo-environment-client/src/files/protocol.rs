//! Private FilesService wire adapters and response streams.

use crate::error::{CallError, EnvironmentClientError};
use crate::transport::{BoxFuture, RpcResponseStreamPort};
use prost::Message as _;
use sigo_protocol::files::v1::{
    CancelOperationRequest, CancelOperationResponse, FilesAgentWrite, FilesChangeEntry,
    FilesChangeStatus, FilesChangesSnapshot, FilesChangesUnavailableReason, FilesDiffHunk,
    FilesDiffHunkLine, FilesDiffLineKind, FilesDiffStatus, FilesDirEntry, FilesEntryKind,
    FilesFileDiffMeta, FilesFileKind, FilesFileReadMeta, FilesFileReadPurpose, FilesHelloRequest,
    FilesHelloResponse, FilesRootInfo as ProtoFilesRootInfo, FilesRootKind, FilesSearchEntry,
    FilesTerminalPathTarget, FilesTerminalPathTargetKind, FilesTerminalResolveMode,
    FilesWatchEventKind, FilesWatchFileChange, ListDirRequest, ListDirResponse,
    OpenRootForFileRequest, OpenRootForFileResponse, OpenRootForSpaceRequest,
    OpenRootForSpaceResponse, ReadDiffRequest, ReadDiffResponse, ReadFileRequest, ReadFileResponse,
    ResolveTerminalPathRequest, ResolveTerminalPathResponse, SearchRequest, SearchResponse,
    SetOpenFilesRequest, SetOpenFilesResponse, WatchChangesRequest, WatchChangesResponse,
    WatchRequest, WatchResponse, read_diff_response, read_file_response, watch_changes_response,
    watch_response,
};
use sigo_protocol::terminals::v1::TerminalRef;
use sigo_types::id::{FilesSessionId, OperationId, SpaceId};

use super::{
    FilesAgentWriteInfo, FilesChangeEntryInfo, FilesChangeStatusInfo, FilesChangesSnapshotInfo,
    FilesDiffBodyInfo, FilesDiffHunkInfo, FilesDiffHunkLineInfo, FilesDiffLineKindInfo,
    FilesDiffMetaInfo, FilesDiffStatusInfo, FilesDirEntryInfo, FilesEntryKindInfo,
    FilesFileKindInfo, FilesHelloInfo, FilesReadDiffResult, FilesReadFileMetaInfo,
    FilesReadFileResult, FilesReadPurpose, FilesRootInfo, FilesRootKindInfo, FilesSearchBatchInfo,
    FilesSearchEntryInfo, FilesSearchMatchSpanInfo, FilesSearchStreamPort, FilesTarget,
    FilesTerminalResolveModeInfo, FilesTerminalSource, FilesTerminalTarget,
    FilesTerminalTargetKind, FilesWatchChangesEvent, FilesWatchChangesStreamPort, FilesWatchEvent,
    FilesWatchEventKindInfo, FilesWatchFileChangeInfo, FilesWatchStreamPort, ListDirInfo,
    OpenRootForFileInfo, ResolveTerminalPathInfo,
};

pub(crate) struct RpcFilesWatchStream {
    inner: Box<dyn RpcResponseStreamPort>,
}

impl RpcFilesWatchStream {
    pub(crate) fn new(inner: Box<dyn RpcResponseStreamPort>) -> Self {
        Self { inner }
    }
}

impl FilesWatchStreamPort for RpcFilesWatchStream {
    fn recv(&mut self) -> BoxFuture<'_, Result<Option<FilesWatchEvent>, EnvironmentClientError>> {
        Box::pin(async move {
            match self.inner.recv().await? {
                Some(bytes) => decode_watch_response(&bytes).map(Some),
                None => Ok(None),
            }
        })
    }

    fn cancel(&self) {
        self.inner.cancel();
    }
}

pub(crate) struct RpcFilesWatchChangesStream {
    inner: Box<dyn RpcResponseStreamPort>,
}

impl RpcFilesWatchChangesStream {
    pub(crate) fn new(inner: Box<dyn RpcResponseStreamPort>) -> Self {
        Self { inner }
    }
}

impl FilesWatchChangesStreamPort for RpcFilesWatchChangesStream {
    fn recv(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<FilesWatchChangesEvent>, EnvironmentClientError>> {
        Box::pin(async move {
            match self.inner.recv().await? {
                Some(bytes) => decode_watch_changes_response(&bytes).map(Some),
                None => Ok(None),
            }
        })
    }

    fn cancel(&self) {
        self.inner.cancel();
    }
}

pub(crate) struct RpcFilesSearchStream {
    inner: Box<dyn RpcResponseStreamPort>,
}

impl RpcFilesSearchStream {
    pub(crate) fn new(inner: Box<dyn RpcResponseStreamPort>) -> Self {
        Self { inner }
    }
}

impl FilesSearchStreamPort for RpcFilesSearchStream {
    fn recv(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<FilesSearchBatchInfo>, EnvironmentClientError>> {
        Box::pin(async move {
            match self.inner.recv().await? {
                Some(bytes) => decode_search_response(&bytes).map(Some),
                None => Ok(None),
            }
        })
    }

    fn cancel(&self) {
        self.inner.cancel();
    }
}

// ---- Request encoders ----

pub(crate) fn encode_files_hello_request() -> Vec<u8> {
    FilesHelloRequest {}.encode_to_vec()
}

pub(crate) fn encode_open_root_for_space_request(
    target: &FilesTarget,
    space_id: &SpaceId,
    operation_id: &OperationId,
) -> Vec<u8> {
    OpenRootForSpaceRequest {
        environment_id: target.environment_id().to_string(),
        core_id: target.core_id().to_string(),
        space_id: space_id.to_string(),
        operation_id: operation_id.to_string(),
    }
    .encode_to_vec()
}

pub(crate) fn encode_open_root_for_file_request(
    target: &FilesTarget,
    path: &str,
    operation_id: &OperationId,
) -> Vec<u8> {
    OpenRootForFileRequest {
        environment_id: target.environment_id().to_string(),
        core_id: target.core_id().to_string(),
        path: path.to_owned(),
        operation_id: operation_id.to_string(),
    }
    .encode_to_vec()
}

pub(crate) fn encode_resolve_terminal_path_request(
    source: &FilesTerminalSource,
    target: &FilesTerminalTarget,
    mode: FilesTerminalResolveModeInfo,
    operation_id: &OperationId,
) -> Vec<u8> {
    let kind = match target.kind {
        FilesTerminalTargetKind::Path => FilesTerminalPathTargetKind::Path as i32,
        FilesTerminalTargetKind::FileUri => FilesTerminalPathTargetKind::FileUri as i32,
        FilesTerminalTargetKind::Relative => FilesTerminalPathTargetKind::Relative as i32,
    };
    let proto_mode = match mode {
        FilesTerminalResolveModeInfo::Check => FilesTerminalResolveMode::Check as i32,
        FilesTerminalResolveModeInfo::Open => FilesTerminalResolveMode::Open as i32,
    };
    ResolveTerminalPathRequest {
        reference: Some(TerminalRef {
            environment_id: source.target().environment_id().to_string(),
            core_id: source.target().core_id().to_string(),
            terminal_id: source.terminal_id().to_string(),
        }),
        target: Some(FilesTerminalPathTarget {
            kind,
            value: target.value.clone(),
            raw_value: target.raw_value.clone(),
            directory_uri: target.directory_uri.clone(),
        }),
        mode: proto_mode,
        operation_id: operation_id.to_string(),
    }
    .encode_to_vec()
}

pub(crate) fn encode_list_dir_request(
    root: &str,
    path: &str,
    operation_id: &OperationId,
) -> Vec<u8> {
    ListDirRequest {
        root: root.to_owned(),
        path: path.to_owned(),
        operation_id: operation_id.to_string(),
    }
    .encode_to_vec()
}

pub(crate) fn encode_read_file_request(
    root: &str,
    path: &str,
    max_bytes: Option<u64>,
    purpose: FilesReadPurpose,
    operation_id: &OperationId,
) -> Vec<u8> {
    let proto_purpose = match purpose {
        FilesReadPurpose::Open => FilesFileReadPurpose::Open as i32,
        FilesReadPurpose::Prefetch => FilesFileReadPurpose::Prefetch as i32,
    };
    ReadFileRequest {
        root: root.to_owned(),
        path: path.to_owned(),
        max_bytes: max_bytes.unwrap_or(0),
        has_max_bytes: max_bytes.is_some(),
        purpose: proto_purpose,
        operation_id: operation_id.to_string(),
    }
    .encode_to_vec()
}

pub(crate) fn encode_read_diff_request(
    root: &str,
    path: &str,
    operation_id: &OperationId,
) -> Vec<u8> {
    ReadDiffRequest {
        root: root.to_owned(),
        path: path.to_owned(),
        operation_id: operation_id.to_string(),
    }
    .encode_to_vec()
}

pub(crate) fn encode_watch_request(
    root: &str,
    operation_id: &OperationId,
    session_id: &FilesSessionId,
) -> Vec<u8> {
    WatchRequest {
        root: root.to_owned(),
        operation_id: operation_id.to_string(),
        session_id: session_id.to_string(),
    }
    .encode_to_vec()
}

pub(crate) fn encode_watch_changes_request(
    root: &str,
    operation_id: &OperationId,
    session_id: &FilesSessionId,
) -> Vec<u8> {
    WatchChangesRequest {
        root: root.to_owned(),
        operation_id: operation_id.to_string(),
        session_id: session_id.to_string(),
    }
    .encode_to_vec()
}

pub(crate) fn encode_search_request(
    root: &str,
    query: &str,
    limit: Option<u32>,
    operation_id: &OperationId,
) -> Vec<u8> {
    SearchRequest {
        root: root.to_owned(),
        query: query.to_owned(),
        limit: limit.unwrap_or(0),
        has_limit: limit.is_some(),
        operation_id: operation_id.to_string(),
    }
    .encode_to_vec()
}

pub(crate) fn encode_set_open_files_request(
    session_id: &FilesSessionId,
    root: &str,
    paths: &[String],
) -> Vec<u8> {
    SetOpenFilesRequest {
        session_id: session_id.to_string(),
        root: root.to_owned(),
        paths: paths.to_vec(),
    }
    .encode_to_vec()
}

pub(crate) fn encode_cancel_operation_request(operation_id: &OperationId) -> Vec<u8> {
    CancelOperationRequest {
        operation_id: operation_id.to_string(),
    }
    .encode_to_vec()
}

// ---- Response decoders & stream collectors ----

pub(crate) fn decode_files_hello_response(
    bytes: &[u8],
) -> Result<FilesHelloInfo, EnvironmentClientError> {
    let resp = FilesHelloResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid FilesHelloResponse: {err}"
        )))
    })?;
    Ok(FilesHelloInfo {
        version: resp.version,
        max_frame_bytes: resp.max_frame_bytes,
        max_concurrent_ops: resp.max_concurrent_ops,
    })
}

pub(crate) fn decode_open_root_for_space_response(
    bytes: &[u8],
) -> Result<FilesRootInfo, EnvironmentClientError> {
    let resp = OpenRootForSpaceResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid OpenRootForSpaceResponse: {err}"
        )))
    })?;
    let root = resp.root.ok_or_else(|| {
        EnvironmentClientError::Call(CallError::invalid_response(
            "OpenRootForSpaceResponse missing root",
        ))
    })?;
    Ok(map_root_info(root))
}

pub(crate) fn decode_open_root_for_file_response(
    bytes: &[u8],
) -> Result<OpenRootForFileInfo, EnvironmentClientError> {
    let resp = OpenRootForFileResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid OpenRootForFileResponse: {err}"
        )))
    })?;
    let root = resp.root.ok_or_else(|| {
        EnvironmentClientError::Call(CallError::invalid_response(
            "OpenRootForFileResponse missing root",
        ))
    })?;
    Ok(OpenRootForFileInfo {
        root: map_root_info(root),
        relative_path: resp.relative_path,
    })
}

pub(crate) fn decode_resolve_terminal_path_response(
    bytes: &[u8],
) -> Result<ResolveTerminalPathInfo, EnvironmentClientError> {
    let resp = ResolveTerminalPathResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid ResolveTerminalPathResponse: {err}"
        )))
    })?;
    Ok(ResolveTerminalPathInfo {
        found: resp.found,
        root: resp.root.map(map_root_info),
        relative_path: resp.relative_path,
        matched_literal: resp.matched_literal,
    })
}

pub(crate) fn decode_list_dir_response(
    bytes: &[u8],
) -> Result<ListDirInfo, EnvironmentClientError> {
    let resp = ListDirResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid ListDirResponse: {err}"
        )))
    })?;
    Ok(ListDirInfo {
        root: resp.root,
        path: resp.path,
        entries: resp.entries.into_iter().map(map_dir_entry).collect(),
        truncated: resp.truncated,
    })
}

pub(crate) fn decode_set_open_files_response(bytes: &[u8]) -> Result<(), EnvironmentClientError> {
    SetOpenFilesResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid SetOpenFilesResponse: {err}"
        )))
    })?;
    Ok(())
}

pub(crate) fn decode_cancel_operation_response(
    bytes: &[u8],
) -> Result<bool, EnvironmentClientError> {
    let resp = CancelOperationResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid CancelOperationResponse: {err}"
        )))
    })?;
    Ok(resp.cancelled)
}

pub(crate) async fn collect_read_file_stream(
    stream: &mut dyn RpcResponseStreamPort,
) -> Result<FilesReadFileResult, EnvironmentClientError> {
    let mut meta: Option<FilesReadFileMetaInfo> = None;
    let mut bytes = Vec::new();
    let mut partial = false;
    while let Some(raw) = stream.recv().await? {
        let frame = ReadFileResponse::decode(raw.as_slice()).map_err(|err| {
            EnvironmentClientError::Call(CallError::invalid_response(format!(
                "invalid ReadFileResponse frame: {err}"
            )))
        })?;
        match frame.frame {
            Some(read_file_response::Frame::Meta(m)) => {
                if let Some(proto_meta) = m.meta {
                    meta = Some(map_read_file_meta(proto_meta));
                }
                partial |= m.partial;
                if m.done {
                    break;
                }
            }
            Some(read_file_response::Frame::Chunk(c)) => {
                bytes.extend_from_slice(&c.data);
                if c.done {
                    break;
                }
            }
            None => {}
        }
    }
    let meta = meta.ok_or_else(|| {
        EnvironmentClientError::Call(CallError::invalid_response(
            "ReadFile stream ended without metadata frame",
        ))
    })?;
    Ok(FilesReadFileResult {
        meta,
        bytes,
        partial,
    })
}

pub(crate) async fn collect_read_diff_stream(
    stream: &mut dyn RpcResponseStreamPort,
) -> Result<FilesReadDiffResult, EnvironmentClientError> {
    let mut meta: Option<FilesDiffMetaInfo> = None;
    let mut hunks = Vec::new();
    while let Some(raw) = stream.recv().await? {
        let frame = ReadDiffResponse::decode(raw.as_slice()).map_err(|err| {
            EnvironmentClientError::Call(CallError::invalid_response(format!(
                "invalid ReadDiffResponse frame: {err}"
            )))
        })?;
        match frame.frame {
            Some(read_diff_response::Frame::Meta(m)) => {
                if let Some(proto_meta) = m.meta {
                    meta = Some(map_diff_meta(proto_meta));
                }
                if m.done {
                    break;
                }
            }
            Some(read_diff_response::Frame::Hunks(h)) => {
                hunks.extend(h.hunks.into_iter().map(map_diff_hunk));
                if h.done {
                    break;
                }
            }
            None => {}
        }
    }
    let meta = meta.ok_or_else(|| {
        EnvironmentClientError::Call(CallError::invalid_response(
            "ReadDiff stream ended without metadata frame",
        ))
    })?;
    Ok(FilesReadDiffResult { meta, hunks })
}

pub(crate) fn decode_watch_response(
    bytes: &[u8],
) -> Result<FilesWatchEvent, EnvironmentClientError> {
    let frame = WatchResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid WatchResponse frame: {err}"
        )))
    })?;
    match frame.frame {
        Some(watch_response::Frame::Ready(ready)) => {
            Ok(FilesWatchEvent::Ready { root: ready.root })
        }
        Some(watch_response::Frame::Event(ev)) => {
            let branch = ev
                .has_branch
                .then(|| ev.branch_present.then_some(ev.branch));
            let agent_writes = ev
                .has_agent_writes
                .then(|| ev.agent_writes.into_iter().map(map_agent_write).collect());
            Ok(FilesWatchEvent::Event {
                root: ev.root,
                seq: ev.seq,
                dirs: ev.dirs,
                files: ev.files.into_iter().map(map_watch_file_change).collect(),
                git_meta_changed: ev.git_meta_changed,
                changes_changed: ev.changes_changed,
                branch,
                overflow: ev.overflow,
                agent_writes,
            })
        }
        None => Err(EnvironmentClientError::Call(CallError::invalid_response(
            "WatchResponse missing frame",
        ))),
    }
}

pub(crate) fn decode_watch_changes_response(
    bytes: &[u8],
) -> Result<FilesWatchChangesEvent, EnvironmentClientError> {
    let frame = WatchChangesResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid WatchChangesResponse frame: {err}"
        )))
    })?;
    match frame.frame {
        Some(watch_changes_response::Frame::Ready(ready)) => {
            Ok(FilesWatchChangesEvent::Ready { root: ready.root })
        }
        Some(watch_changes_response::Frame::Event(ev)) => {
            let snapshot = ev.snapshot.map(map_changes_snapshot).unwrap_or_default();
            Ok(FilesWatchChangesEvent::Snapshot {
                root: ev.root,
                seq: ev.seq,
                snapshot,
            })
        }
        None => Err(EnvironmentClientError::Call(CallError::invalid_response(
            "WatchChangesResponse missing frame",
        ))),
    }
}

pub(crate) fn decode_search_response(
    bytes: &[u8],
) -> Result<FilesSearchBatchInfo, EnvironmentClientError> {
    let resp = SearchResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid SearchResponse frame: {err}"
        )))
    })?;
    Ok(FilesSearchBatchInfo {
        root: resp.root,
        seq: resp.seq,
        entries: resp.entries.into_iter().map(map_search_entry).collect(),
        ancestors: resp.ancestors,
        done: resp.done,
        total_matches: resp.total_matches,
        truncated: resp.truncated,
        index_truncated: resp.index_truncated,
    })
}

// ---- Private proto-to-domain mappers ----

fn map_root_info(root: ProtoFilesRootInfo) -> FilesRootInfo {
    let kind = match FilesRootKind::try_from(root.kind).ok() {
        Some(FilesRootKind::Git) => FilesRootKindInfo::Git,
        _ => FilesRootKindInfo::Directory,
    };
    FilesRootInfo {
        handle: root.handle,
        name: root.name,
        kind,
        branch: root.has_branch.then_some(root.branch),
        is_machine_target: root.is_machine_target,
        root_path: root.has_root_path.then_some(root.root_path),
    }
}

fn map_entry_kind(kind: i32) -> FilesEntryKindInfo {
    match FilesEntryKind::try_from(kind).ok() {
        Some(FilesEntryKind::Dir) => FilesEntryKindInfo::Directory,
        Some(FilesEntryKind::Symlink) => FilesEntryKindInfo::Symlink,
        _ => FilesEntryKindInfo::File,
    }
}

fn map_dir_entry(entry: FilesDirEntry) -> FilesDirEntryInfo {
    FilesDirEntryInfo {
        name: entry.name,
        path: entry.path,
        kind: map_entry_kind(entry.kind),
        chain: entry.chain,
        size: entry.has_size.then_some(entry.size),
        ignored: entry.has_ignored && entry.ignored,
    }
}

fn map_read_file_meta(meta: FilesFileReadMeta) -> FilesReadFileMetaInfo {
    let kind = match FilesFileKind::try_from(meta.kind).ok() {
        Some(FilesFileKind::Image) => FilesFileKindInfo::Image,
        Some(FilesFileKind::Binary) => FilesFileKindInfo::Binary,
        _ => FilesFileKindInfo::Text,
    };
    FilesReadFileMetaInfo {
        root: meta.root,
        path: meta.path,
        size: meta.size,
        kind,
        mime: meta.mime,
        line_count: meta.has_line_count.then_some(meta.line_count),
        total_line_count: meta.has_total_line_count.then_some(meta.total_line_count),
        truncated: meta.truncated,
        git_state: meta.git_state,
        mtime_ms: meta.mtime_ms,
        sensitive: meta.sensitive,
    }
}

fn map_watch_file_change(change: FilesWatchFileChange) -> FilesWatchFileChangeInfo {
    let kind = match FilesWatchEventKind::try_from(change.kind).ok() {
        Some(FilesWatchEventKind::Create) => FilesWatchEventKindInfo::Create,
        Some(FilesWatchEventKind::Delete) => FilesWatchEventKindInfo::Delete,
        _ => FilesWatchEventKindInfo::Update,
    };
    FilesWatchFileChangeInfo {
        path: change.path,
        kind,
    }
}

fn map_agent_write(write: FilesAgentWrite) -> FilesAgentWriteInfo {
    FilesAgentWriteInfo {
        path: write.path,
        agent_name: write.has_agent_name.then_some(write.agent_name),
        updated_at: write.updated_at,
        expires_at: write.expires_at,
    }
}

fn map_changes_snapshot(snap: FilesChangesSnapshot) -> FilesChangesSnapshotInfo {
    let summary = snap.summary.unwrap_or_default();
    let unavailable_reason =
        snap.unavailable.then(|| {
            match FilesChangesUnavailableReason::try_from(snap.unavailable_reason).ok() {
                Some(FilesChangesUnavailableReason::Timeout) => String::from("timeout"),
                Some(FilesChangesUnavailableReason::Failed) => String::from("failed"),
                _ => String::from("unavailable"),
            }
        });
    FilesChangesSnapshotInfo {
        root: snap.root,
        is_git_repo: snap.is_git_repo,
        entries: snap.entries.into_iter().map(map_change_entry).collect(),
        file_count: summary.file_count,
        added: summary.added,
        removed: summary.removed,
        truncated: snap.truncated,
        unavailable: snap.unavailable,
        unavailable_reason,
    }
}

fn map_change_entry(entry: FilesChangeEntry) -> FilesChangeEntryInfo {
    let status = match FilesChangeStatus::try_from(entry.status).ok() {
        Some(FilesChangeStatus::Added) => FilesChangeStatusInfo::Added,
        Some(FilesChangeStatus::Deleted) => FilesChangeStatusInfo::Deleted,
        _ => FilesChangeStatusInfo::Modified,
    };
    FilesChangeEntryInfo {
        path: entry.path,
        status,
        untracked: entry.untracked,
        added: entry.has_added.then_some(entry.added),
        removed: entry.has_removed.then_some(entry.removed),
        binary: entry.binary,
    }
}

fn map_diff_meta(meta: FilesFileDiffMeta) -> FilesDiffMetaInfo {
    let status = match FilesDiffStatus::try_from(meta.status).ok() {
        Some(FilesDiffStatus::Added) => FilesDiffStatusInfo::Added,
        Some(FilesDiffStatus::Deleted) => FilesDiffStatusInfo::Deleted,
        Some(FilesDiffStatus::Untracked) => FilesDiffStatusInfo::Untracked,
        Some(FilesDiffStatus::Unchanged) => FilesDiffStatusInfo::Unchanged,
        _ => FilesDiffStatusInfo::Modified,
    };
    FilesDiffMetaInfo {
        root: meta.root,
        path: meta.path,
        status,
        added: meta.added,
        removed: meta.removed,
        // The Host daemon never sets both flags; oversized wins if a peer ever does.
        body: if meta.oversized {
            FilesDiffBodyInfo::Oversized
        } else if meta.binary {
            FilesDiffBodyInfo::Binary
        } else {
            FilesDiffBodyInfo::Text
        },
        sensitive: meta.sensitive,
    }
}

fn map_diff_hunk(hunk: FilesDiffHunk) -> FilesDiffHunkInfo {
    FilesDiffHunkInfo {
        header: hunk.header,
        old_start: hunk.old_start,
        old_lines: hunk.old_lines,
        new_start: hunk.new_start,
        new_lines: hunk.new_lines,
        lines: hunk.lines.into_iter().map(map_diff_hunk_line).collect(),
    }
}

fn map_diff_hunk_line(line: FilesDiffHunkLine) -> FilesDiffHunkLineInfo {
    let kind = match FilesDiffLineKind::try_from(line.kind).ok() {
        Some(FilesDiffLineKind::Add) => FilesDiffLineKindInfo::Add,
        Some(FilesDiffLineKind::Remove) => FilesDiffLineKindInfo::Remove,
        _ => FilesDiffLineKindInfo::Context,
    };
    FilesDiffHunkLineInfo {
        kind,
        old_line: line.has_old_line.then_some(line.old_line),
        new_line: line.has_new_line.then_some(line.new_line),
        text: line.text,
    }
}

fn map_search_entry(entry: FilesSearchEntry) -> FilesSearchEntryInfo {
    FilesSearchEntryInfo {
        path: entry.path,
        kind: map_entry_kind(entry.kind),
        matches: entry
            .matches
            .into_iter()
            .map(|span| FilesSearchMatchSpanInfo {
                start: span.start,
                end: span.end,
            })
            .collect(),
    }
}
