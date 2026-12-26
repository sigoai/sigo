//! Native `FilesService` client types, RPC codecs, and server-streaming ports for Desktop
//! (`OpenRootForSpace`, `OpenRootForFile`, `ListDir`, `Watch`, `WatchChanges`, `ReadFile`,
//! `ReadDiff`, `ResolveTerminalPath`, `Search`, `SetOpenFiles`, `CancelOperation`; ADR-0087,
//! SIGO-1112).
//!
//! Files access is exclusively native-client-side (`sigo.files.v1.FilesService` remains denied
//! on the Web surface carrier proxy). Generated `sigo_protocol` types are strictly private to
//! this module and never appear in the public API.

use sigo_types::id::{CoreId, EnvironmentId, FilesSessionId, OperationId, SpaceId, TerminalId};
use std::fmt::Write as _;

use prost::Message as _;
use serde::{Deserialize, Serialize};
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

use crate::EnvironmentClient;
use crate::error::{CallError, ChannelError, EnvironmentClientError};
use crate::transport::{BoxFuture, RpcResponseStreamPort};

pub(crate) const FILES_HELLO_PATH: &str = "/sigo.files.v1.FilesService/FilesHello";
pub(crate) const FILES_OPEN_ROOT_FOR_SPACE_PATH: &str =
    "/sigo.files.v1.FilesService/OpenRootForSpace";
pub(crate) const FILES_OPEN_ROOT_FOR_FILE_PATH: &str =
    "/sigo.files.v1.FilesService/OpenRootForFile";
pub(crate) const FILES_RESOLVE_TERMINAL_PATH: &str =
    "/sigo.files.v1.FilesService/ResolveTerminalPath";
pub(crate) const FILES_LIST_DIR_PATH: &str = "/sigo.files.v1.FilesService/ListDir";
pub(crate) const FILES_READ_FILE_PATH: &str = "/sigo.files.v1.FilesService/ReadFile";
pub(crate) const FILES_READ_DIFF_PATH: &str = "/sigo.files.v1.FilesService/ReadDiff";
pub(crate) const FILES_WATCH_PATH: &str = "/sigo.files.v1.FilesService/Watch";
pub(crate) const FILES_WATCH_CHANGES_PATH: &str = "/sigo.files.v1.FilesService/WatchChanges";
pub(crate) const FILES_SEARCH_PATH: &str = "/sigo.files.v1.FilesService/Search";
pub(crate) const FILES_SET_OPEN_FILES_PATH: &str = "/sigo.files.v1.FilesService/SetOpenFiles";
pub(crate) const FILES_CANCEL_OPERATION_PATH: &str = "/sigo.files.v1.FilesService/CancelOperation";

/// Root kind returned by `FilesService`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FilesRootKindInfo {
    #[default]
    Directory,
    Git,
}

/// Directory entry kind returned by `ListDir` or `Search`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FilesEntryKindInfo {
    #[default]
    File,
    Directory,
    Symlink,
}

/// File content kind returned by `ReadFile`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FilesFileKindInfo {
    #[default]
    Text,
    Image,
    Binary,
}

/// Purpose hint for `ReadFile`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FilesReadPurpose {
    #[default]
    Open,
    Prefetch,
}

/// Kind of terminal link target passed to `ResolveTerminalPath`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FilesTerminalTargetKind {
    #[default]
    Path,
    FileUri,
    Relative,
}

/// Resolution mode passed to `ResolveTerminalPath`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FilesTerminalResolveModeInfo {
    Check,
    #[default]
    Open,
}

/// Terminal path link target for `ResolveTerminalPath`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesTerminalTarget {
    pub kind: FilesTerminalTargetKind,
    pub value: String,
    pub raw_value: String,
    pub directory_uri: String,
}

/// Environment and core of the surface that starts a Files request.
///
/// Host refuses blank ids, and a Remote machine shares its Environment with the computer it is
/// reached through, so only `core_id` tells the two apart. Both ids are checked once, here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilesTarget {
    environment_id: EnvironmentId,
    core_id: CoreId,
}

impl FilesTarget {
    /// Rejects the local alias before addressing any Files surface.
    pub fn new(
        environment_id: EnvironmentId,
        core_id: CoreId,
    ) -> Result<Self, EnvironmentClientError> {
        if environment_id.as_str() == "local" {
            return Err(EnvironmentClientError::Channel(ChannelError::NotConnected));
        }
        Ok(Self {
            environment_id,
            core_id,
        })
    }

    #[must_use]
    pub const fn environment_id(&self) -> &EnvironmentId {
        &self.environment_id
    }

    #[must_use]
    pub const fn core_id(&self) -> &CoreId {
        &self.core_id
    }
}

/// Terminal whose output holds a clicked path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilesTerminalSource {
    target: FilesTarget,
    terminal_id: TerminalId,
}

impl FilesTerminalSource {
    #[must_use]
    pub const fn new(target: FilesTarget, terminal_id: TerminalId) -> Self {
        Self {
            target,
            terminal_id,
        }
    }

    #[must_use]
    pub const fn target(&self) -> &FilesTarget {
        &self.target
    }

    #[must_use]
    pub const fn terminal_id(&self) -> &TerminalId {
        &self.terminal_id
    }
}

/// Response from `FilesService/FilesHello`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesHelloInfo {
    pub version: u32,
    pub max_frame_bytes: u32,
    pub max_concurrent_ops: u32,
}

/// Opened root descriptor returned by `OpenRootForSpace` / `OpenRootForFile` / `ResolveTerminalPath`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesRootInfo {
    pub handle: String,
    pub name: String,
    pub kind: FilesRootKindInfo,
    pub branch: Option<String>,
    pub is_machine_target: bool,
    pub root_path: Option<String>,
}

/// Response from `FilesService/OpenRootForFile`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenRootForFileInfo {
    pub root: FilesRootInfo,
    pub relative_path: String,
}

/// Response from `FilesService/ResolveTerminalPath`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveTerminalPathInfo {
    pub found: bool,
    pub root: Option<FilesRootInfo>,
    pub relative_path: String,
    pub matched_literal: bool,
}

/// One entry in a `ListDir` response.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesDirEntryInfo {
    pub name: String,
    pub path: String,
    pub kind: FilesEntryKindInfo,
    pub chain: Vec<String>,
    pub size: Option<u64>,
    pub ignored: bool,
}

/// Response from `FilesService/ListDir`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListDirInfo {
    pub root: String,
    pub path: String,
    pub entries: Vec<FilesDirEntryInfo>,
    pub truncated: bool,
}

/// Metadata frame from `FilesService/ReadFile`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesReadFileMetaInfo {
    pub root: String,
    pub path: String,
    pub size: u64,
    pub kind: FilesFileKindInfo,
    pub mime: String,
    pub line_count: Option<u64>,
    pub total_line_count: Option<u64>,
    pub truncated: bool,
    pub git_state: String,
    pub mtime_ms: i64,
    pub sensitive: bool,
}

/// Collected result from streaming `FilesService/ReadFile`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct FilesReadFileResult {
    pub meta: FilesReadFileMetaInfo,
    pub bytes: Vec<u8>,
    pub partial: bool,
}

/// Watch change event kind for a single file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FilesWatchEventKindInfo {
    Create,
    #[default]
    Update,
    Delete,
}

/// One file change inside a `Watch` event frame.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesWatchFileChangeInfo {
    pub path: String,
    pub kind: FilesWatchEventKindInfo,
}

/// Live agent write attribution inside a `Watch` event frame.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesAgentWriteInfo {
    pub path: String,
    pub agent_name: Option<String>,
    pub updated_at: u64,
    pub expires_at: u64,
}

/// Event yielded by `FilesService/Watch`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FilesWatchEvent {
    Ready {
        root: String,
    },
    Event {
        root: String,
        seq: u64,
        dirs: Vec<String>,
        files: Vec<FilesWatchFileChangeInfo>,
        git_meta_changed: bool,
        changes_changed: bool,
        branch: Option<Option<String>>,
        overflow: bool,
        agent_writes: Option<Vec<FilesAgentWriteInfo>>,
    },
}

/// Git working-tree change status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FilesChangeStatusInfo {
    Added,
    #[default]
    Modified,
    Deleted,
}

impl FilesChangeStatusInfo {
    #[must_use]
    pub const fn short_code(self) -> &'static str {
        match self {
            Self::Added => "A",
            Self::Modified => "M",
            Self::Deleted => "D",
        }
    }
}

/// One changed file in a `WatchChanges` snapshot.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesChangeEntryInfo {
    pub path: String,
    pub status: FilesChangeStatusInfo,
    pub untracked: bool,
    pub added: Option<u64>,
    pub removed: Option<u64>,
    pub binary: bool,
}

/// Working-tree changes snapshot from `WatchChanges`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesChangesSnapshotInfo {
    pub root: String,
    pub is_git_repo: bool,
    pub entries: Vec<FilesChangeEntryInfo>,
    pub file_count: u64,
    pub added: u64,
    pub removed: u64,
    pub truncated: bool,
    pub unavailable: bool,
    pub unavailable_reason: Option<String>,
}

/// Event yielded by `FilesService/WatchChanges`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FilesWatchChangesEvent {
    Ready {
        root: String,
    },
    Snapshot {
        root: String,
        seq: u64,
        snapshot: FilesChangesSnapshotInfo,
    },
}

/// Diff status returned by `ReadDiff`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FilesDiffStatusInfo {
    Added,
    #[default]
    Modified,
    Deleted,
    Untracked,
    Unchanged,
}

/// Diff hunk line kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FilesDiffLineKindInfo {
    #[default]
    Context,
    Add,
    Remove,
}

/// One line in a structured diff hunk.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesDiffHunkLineInfo {
    pub kind: FilesDiffLineKindInfo,
    pub old_line: Option<u64>,
    pub new_line: Option<u64>,
    pub text: String,
}

/// One structured diff hunk from `ReadDiff`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesDiffHunkInfo {
    pub header: String,
    pub old_start: u64,
    pub old_lines: u64,
    pub new_start: u64,
    pub new_lines: u64,
    pub lines: Vec<FilesDiffHunkLineInfo>,
}

/// What a `ReadDiff` response carries instead of, or as, text hunks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FilesDiffBodyInfo {
    /// Text hunks follow.
    #[default]
    Text,
    /// Binary content; no hunks.
    Binary,
    /// Diff exceeds the size limit; no hunks.
    Oversized,
}

/// Metadata frame from `FilesService/ReadDiff`. `status` is `Untracked` for untracked files.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesDiffMetaInfo {
    pub root: String,
    pub path: String,
    pub status: FilesDiffStatusInfo,
    pub added: u64,
    pub removed: u64,
    pub body: FilesDiffBodyInfo,
    pub sensitive: bool,
}

/// Collected result from streaming `FilesService/ReadDiff`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct FilesReadDiffResult {
    pub meta: FilesDiffMetaInfo,
    pub hunks: Vec<FilesDiffHunkInfo>,
}

impl FilesReadDiffResult {
    /// Formats structured diff hunks into a standard unified diff patch consumable by NSH `DiffView`.
    #[must_use]
    pub fn to_unified_patch(&self) -> String {
        if self.hunks.is_empty() {
            return String::new();
        }
        let mut out = String::new();
        let path = &self.meta.path;
        // Writing to a `String` cannot fail.
        let _ = write!(out, "--- a/{path}\n+++ b/{path}\n");
        for hunk in &self.hunks {
            if hunk.header.is_empty() {
                let _ = writeln!(
                    out,
                    "@@ -{},{} +{},{} @@",
                    hunk.old_start, hunk.old_lines, hunk.new_start, hunk.new_lines
                );
            } else {
                out.push_str(&hunk.header);
                if !hunk.header.ends_with('\n') {
                    out.push('\n');
                }
            }
            for line in &hunk.lines {
                let prefix = match line.kind {
                    FilesDiffLineKindInfo::Context => ' ',
                    FilesDiffLineKindInfo::Add => '+',
                    FilesDiffLineKindInfo::Remove => '-',
                };
                out.push(prefix);
                out.push_str(&line.text);
                if !line.text.ends_with('\n') {
                    out.push('\n');
                }
            }
        }
        out
    }
}

/// Highlight span for a path search match.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesSearchMatchSpanInfo {
    pub start: u32,
    pub end: u32,
}

/// One path search hit yielded by `FilesService/Search`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesSearchEntryInfo {
    pub path: String,
    pub kind: FilesEntryKindInfo,
    pub matches: Vec<FilesSearchMatchSpanInfo>,
}

/// One streaming response frame from `FilesService/Search`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesSearchBatchInfo {
    pub root: String,
    pub seq: u64,
    pub entries: Vec<FilesSearchEntryInfo>,
    pub ancestors: Vec<String>,
    pub done: bool,
    pub total_matches: u64,
    pub truncated: bool,
    pub index_truncated: bool,
}

/// Server-streaming port for `FilesService/Watch`.
pub trait FilesWatchStreamPort: Send {
    fn recv(&mut self) -> BoxFuture<'_, Result<Option<FilesWatchEvent>, EnvironmentClientError>>;
    fn cancel(&self);
}

/// Server-streaming port for `FilesService/WatchChanges`.
pub trait FilesWatchChangesStreamPort: Send {
    fn recv(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<FilesWatchChangesEvent>, EnvironmentClientError>>;
    fn cancel(&self);
}

/// Server-streaming port for `FilesService/Search`.
pub trait FilesSearchStreamPort: Send {
    fn recv(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<FilesSearchBatchInfo>, EnvironmentClientError>>;
    fn cancel(&self);
}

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
        environment_id: target.environment_id.to_string(),
        core_id: target.core_id.to_string(),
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
        environment_id: target.environment_id.to_string(),
        core_id: target.core_id.to_string(),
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
            environment_id: source.target.environment_id.to_string(),
            core_id: source.target.core_id.to_string(),
            terminal_id: source.terminal_id.to_string(),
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

impl EnvironmentClient {
    /// Executes `FilesService/FilesHello` (native Desktop client only; denied on Web carrier).
    pub async fn files_hello(&self) -> Result<FilesHelloInfo, EnvironmentClientError> {
        let req = encode_files_hello_request();
        let bytes = self.unary_rpc_bytes(FILES_HELLO_PATH, req, true).await?;
        decode_files_hello_response(&bytes)
    }

    /// Executes `FilesService/OpenRootForSpace` to resolve a Space's Git/directory root handle.
    pub async fn files_open_root_for_space(
        &self,
        target: &FilesTarget,
        space_id: &SpaceId,
        operation_id: &OperationId,
    ) -> Result<FilesRootInfo, EnvironmentClientError> {
        let req = encode_open_root_for_space_request(target, space_id, operation_id);
        let bytes = self
            .unary_rpc_bytes(FILES_OPEN_ROOT_FOR_SPACE_PATH, req, true)
            .await?;
        decode_open_root_for_space_response(&bytes)
    }

    /// Executes `FilesService/OpenRootForFile` to resolve a root handle and relative path for a file.
    pub async fn files_open_root_for_file(
        &self,
        target: &FilesTarget,
        path: &str,
        operation_id: &OperationId,
    ) -> Result<OpenRootForFileInfo, EnvironmentClientError> {
        let req = encode_open_root_for_file_request(target, path, operation_id);
        let bytes = self
            .unary_rpc_bytes(FILES_OPEN_ROOT_FOR_FILE_PATH, req, true)
            .await?;
        decode_open_root_for_file_response(&bytes)
    }

    /// Executes `FilesService/ResolveTerminalPath` against a terminal's active cell cwd.
    pub async fn files_resolve_terminal_path(
        &self,
        source: &FilesTerminalSource,
        target: &FilesTerminalTarget,
        mode: FilesTerminalResolveModeInfo,
        operation_id: &OperationId,
    ) -> Result<ResolveTerminalPathInfo, EnvironmentClientError> {
        let req = encode_resolve_terminal_path_request(source, target, mode, operation_id);
        let bytes = self
            .unary_rpc_bytes(FILES_RESOLVE_TERMINAL_PATH, req, true)
            .await?;
        decode_resolve_terminal_path_response(&bytes)
    }

    /// Executes `FilesService/ListDir` for lazy per-directory listing.
    pub async fn files_list_dir(
        &self,
        root: &str,
        path: &str,
        operation_id: &OperationId,
    ) -> Result<ListDirInfo, EnvironmentClientError> {
        let req = encode_list_dir_request(root, path, operation_id);
        let bytes = self.unary_rpc_bytes(FILES_LIST_DIR_PATH, req, true).await?;
        decode_list_dir_response(&bytes)
    }

    /// Streams and collects `FilesService/ReadFile` metadata and content chunks.
    pub async fn files_read_file(
        &self,
        root: &str,
        path: &str,
        max_bytes: Option<u64>,
        purpose: FilesReadPurpose,
        operation_id: &OperationId,
    ) -> Result<FilesReadFileResult, EnvironmentClientError> {
        let req = encode_read_file_request(root, path, max_bytes, purpose, operation_id);
        let mut stream = self
            .open_server_stream_bytes(FILES_READ_FILE_PATH, req)
            .await?;
        collect_read_file_stream(stream.as_mut()).await
    }

    /// Streams and collects `FilesService/ReadDiff` metadata and structured hunks.
    pub async fn files_read_diff(
        &self,
        root: &str,
        path: &str,
        operation_id: &OperationId,
    ) -> Result<FilesReadDiffResult, EnvironmentClientError> {
        let req = encode_read_diff_request(root, path, operation_id);
        let mut stream = self
            .open_server_stream_bytes(FILES_READ_DIFF_PATH, req)
            .await?;
        collect_read_diff_stream(stream.as_mut()).await
    }

    /// Opens a `FilesService/Watch` server stream (on-demand while Files rail is open).
    pub async fn files_watch(
        &self,
        root: &str,
        operation_id: &OperationId,
        session_id: &FilesSessionId,
    ) -> Result<Box<dyn FilesWatchStreamPort>, EnvironmentClientError> {
        let req = encode_watch_request(root, operation_id, session_id);
        let stream = self.open_server_stream_bytes(FILES_WATCH_PATH, req).await?;
        Ok(Box::new(RpcFilesWatchStream::new(stream)))
    }

    /// Opens a `FilesService/WatchChanges` server stream (on-demand while Files rail is open).
    pub async fn files_watch_changes(
        &self,
        root: &str,
        operation_id: &OperationId,
        session_id: &FilesSessionId,
    ) -> Result<Box<dyn FilesWatchChangesStreamPort>, EnvironmentClientError> {
        let req = encode_watch_changes_request(root, operation_id, session_id);
        let stream = self
            .open_server_stream_bytes(FILES_WATCH_CHANGES_PATH, req)
            .await?;
        Ok(Box::new(RpcFilesWatchChangesStream::new(stream)))
    }

    /// Opens a `FilesService/Search` server stream.
    pub async fn files_search(
        &self,
        root: &str,
        query: &str,
        limit: Option<u32>,
        operation_id: &OperationId,
    ) -> Result<Box<dyn FilesSearchStreamPort>, EnvironmentClientError> {
        let req = encode_search_request(root, query, limit, operation_id);
        let stream = self
            .open_server_stream_bytes(FILES_SEARCH_PATH, req)
            .await?;
        Ok(Box::new(RpcFilesSearchStream::new(stream)))
    }

    /// Executes `FilesService/SetOpenFiles` to report open FilePeek/file-pane paths for watch priority.
    pub async fn files_set_open_files(
        &self,
        session_id: &FilesSessionId,
        root: &str,
        paths: &[String],
    ) -> Result<(), EnvironmentClientError> {
        let req = encode_set_open_files_request(session_id, root, paths);
        let bytes = self
            .unary_rpc_bytes(FILES_SET_OPEN_FILES_PATH, req, true)
            .await?;
        decode_set_open_files_response(&bytes)
    }

    /// Executes `FilesService/CancelOperation` to cancel an in-flight Files RPC.
    pub async fn files_cancel_operation(
        &self,
        operation_id: &OperationId,
    ) -> Result<bool, EnvironmentClientError> {
        let req = encode_cancel_operation_request(operation_id);
        let bytes = self
            .unary_rpc_bytes(FILES_CANCEL_OPERATION_PATH, req, false)
            .await?;
        decode_cancel_operation_response(&bytes)
    }

    // -----------------------------------------------------------------------
    // ModelAccessService (SIGO-1120)
    // -----------------------------------------------------------------------
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    use sigo_protocol::files::v1::{
        FilesChangesSummary, FilesSearchMatchSpan, ReadDiffHunksFrame, ReadDiffMetaFrame,
        ReadFileChunkFrame, ReadFileMetaFrame, WatchChangesEventFrame, WatchChangesReadyFrame,
        WatchEventFrame, WatchReadyFrame,
    };

    use super::*;

    struct FakeRpcStream {
        frames: VecDeque<Vec<u8>>,
        cancelled: Arc<AtomicBool>,
    }

    impl FakeRpcStream {
        fn new(frames: Vec<Vec<u8>>) -> (Self, Arc<AtomicBool>) {
            let cancelled = Arc::new(AtomicBool::new(false));
            (
                Self {
                    frames: frames.into(),
                    cancelled: Arc::clone(&cancelled),
                },
                cancelled,
            )
        }
    }

    impl RpcResponseStreamPort for FakeRpcStream {
        fn recv(&mut self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
            Box::pin(async move { Ok(self.frames.pop_front()) })
        }

        fn cancel(&self) {
            self.cancelled.store(true, Ordering::Release);
        }
    }

    #[test]
    fn encodes_and_decodes_open_root_list_dir_and_resolve_terminal_path() {
        let root_resp = OpenRootForSpaceResponse {
            root: Some(ProtoFilesRootInfo {
                handle: "root-1".into(),
                name: "sigo".into(),
                kind: FilesRootKind::Git as i32,
                branch: "feat/sigo-1112".into(),
                has_branch: true,
                is_machine_target: false,
                revision: 4,
                root_path: "/Users/dev/sigo".into(),
                has_root_path: true,
            }),
        }
        .encode_to_vec();
        let root = decode_open_root_for_space_response(&root_resp).unwrap();
        assert_eq!(root.handle, "root-1");
        assert_eq!(root.kind, FilesRootKindInfo::Git);
        assert_eq!(root.branch.as_deref(), Some("feat/sigo-1112"));
        assert_eq!(root.root_path.as_deref(), Some("/Users/dev/sigo"));

        let list_resp = ListDirResponse {
            root: "root-1".into(),
            path: "apps".into(),
            entries: vec![
                FilesDirEntry {
                    name: "desktop".into(),
                    path: "apps/desktop".into(),
                    kind: FilesEntryKind::Dir as i32,
                    chain: vec!["desktop".into()],
                    size: 0,
                    has_size: false,
                    ignored: false,
                    has_ignored: true,
                },
                FilesDirEntry {
                    name: "README.md".into(),
                    path: "apps/README.md".into(),
                    kind: FilesEntryKind::File as i32,
                    chain: vec![],
                    size: 1024,
                    has_size: true,
                    ignored: false,
                    has_ignored: true,
                },
            ],
            truncated: false,
        }
        .encode_to_vec();
        let dir = decode_list_dir_response(&list_resp).unwrap();
        assert_eq!(dir.entries.len(), 2);
        assert_eq!(dir.entries[0].kind, FilesEntryKindInfo::Directory);
        assert_eq!(dir.entries[1].size, Some(1024));

        let resolve_req = encode_resolve_terminal_path_request(
            &FilesTerminalSource::new(
                FilesTarget::new(
                    EnvironmentId::from_static("env-1"),
                    CoreId::from_static("core-1"),
                )
                .unwrap(),
                TerminalId::from_static("term-1"),
            ),
            &FilesTerminalTarget {
                kind: FilesTerminalTargetKind::Relative,
                value: "src/lib.rs".into(),
                raw_value: "src/lib.rs:42".into(),
                directory_uri: "file:///Users/dev/sigo/crates/sigo-files".into(),
            },
            FilesTerminalResolveModeInfo::Open,
            &OperationId::from_static("op-1"),
        );
        let parsed_req = ResolveTerminalPathRequest::decode(resolve_req.as_slice()).unwrap();
        let reference = parsed_req.reference.unwrap();
        assert_eq!(
            (
                reference.environment_id.as_str(),
                reference.core_id.as_str(),
                reference.terminal_id.as_str()
            ),
            ("env-1", "core-1", "term-1")
        );
        assert_eq!(
            parsed_req.target.unwrap().directory_uri,
            "file:///Users/dev/sigo/crates/sigo-files"
        );

        let resolve_resp = ResolveTerminalPathResponse {
            found: true,
            root: Some(ProtoFilesRootInfo {
                handle: "root-1".into(),
                name: "sigo".into(),
                kind: FilesRootKind::Git as i32,
                has_root_path: true,
                root_path: "/Users/dev/sigo".into(),
                ..Default::default()
            }),
            relative_path: "crates/sigo-files/src/lib.rs".into(),
            matched_literal: false,
        }
        .encode_to_vec();
        let resolved = decode_resolve_terminal_path_response(&resolve_resp).unwrap();
        assert!(resolved.found);
        assert_eq!(resolved.relative_path, "crates/sigo-files/src/lib.rs");
    }

    #[test]
    fn files_target_rejects_blank_ids_before_any_request() {
        assert!("".parse::<EnvironmentId>().is_err());
        assert!("".parse::<CoreId>().is_err());
        assert!("".parse::<TerminalId>().is_err());
        assert!(matches!(
            FilesTarget::new(
                EnvironmentId::from_static("local"),
                CoreId::from_static("core-1")
            ),
            Err(EnvironmentClientError::Channel(ChannelError::NotConnected))
        ));
    }

    #[tokio::test]
    async fn collects_streaming_read_file_and_read_diff() {
        let meta_frame = ReadFileResponse {
            frame: Some(read_file_response::Frame::Meta(ReadFileMetaFrame {
                meta: Some(FilesFileReadMeta {
                    root: "root-1".into(),
                    path: "src/main.rs".into(),
                    size: 13,
                    kind: FilesFileKind::Text as i32,
                    mime: "text/x-rust".into(),
                    line_count: 2,
                    has_line_count: true,
                    total_line_count: 2,
                    has_total_line_count: true,
                    truncated: false,
                    git_state: "modified".into(),
                    revision: 1,
                    mtime_ms: 1_700_000_000_000,
                    sensitive: false,
                }),
                done: false,
                partial: false,
            })),
        }
        .encode_to_vec();
        let chunk_1 = ReadFileResponse {
            frame: Some(read_file_response::Frame::Chunk(ReadFileChunkFrame {
                seq: 1,
                offset: 0,
                data: b"fn main() ".to_vec(),
                done: false,
            })),
        }
        .encode_to_vec();
        let chunk_2 = ReadFileResponse {
            frame: Some(read_file_response::Frame::Chunk(ReadFileChunkFrame {
                seq: 2,
                offset: 10,
                data: b"{}\n".to_vec(),
                done: true,
            })),
        }
        .encode_to_vec();

        let (mut stream, _) = FakeRpcStream::new(vec![meta_frame, chunk_1, chunk_2]);
        let file = collect_read_file_stream(&mut stream).await.unwrap();
        assert_eq!(file.meta.path, "src/main.rs");
        assert_eq!(file.meta.line_count, Some(2));
        assert_eq!(String::from_utf8(file.bytes).unwrap(), "fn main() {}\n");

        let diff_meta = ReadDiffResponse {
            frame: Some(read_diff_response::Frame::Meta(ReadDiffMetaFrame {
                meta: Some(FilesFileDiffMeta {
                    root: "root-1".into(),
                    path: "src/main.rs".into(),
                    status: FilesDiffStatus::Modified as i32,
                    added: 1,
                    removed: 1,
                    ..Default::default()
                }),
                done: false,
            })),
        }
        .encode_to_vec();
        let diff_hunks = ReadDiffResponse {
            frame: Some(read_diff_response::Frame::Hunks(ReadDiffHunksFrame {
                seq: 1,
                hunks: vec![FilesDiffHunk {
                    header: "@@ -1,1 +1,1 @@".into(),
                    old_start: 1,
                    old_lines: 1,
                    new_start: 1,
                    new_lines: 1,
                    lines: vec![
                        FilesDiffHunkLine {
                            kind: FilesDiffLineKind::Remove as i32,
                            old_line: 1,
                            has_old_line: true,
                            new_line: 0,
                            has_new_line: false,
                            text: "fn old() {}".into(),
                        },
                        FilesDiffHunkLine {
                            kind: FilesDiffLineKind::Add as i32,
                            old_line: 0,
                            has_old_line: false,
                            new_line: 1,
                            has_new_line: true,
                            text: "fn main() {}".into(),
                        },
                    ],
                }],
                done: true,
            })),
        }
        .encode_to_vec();

        let (mut diff_stream, _) = FakeRpcStream::new(vec![diff_meta, diff_hunks]);
        let diff = collect_read_diff_stream(&mut diff_stream).await.unwrap();
        assert_eq!(diff.meta.added, 1);
        assert_eq!(diff.meta.removed, 1);
        let patch = diff.to_unified_patch();
        assert!(patch.contains("--- a/src/main.rs"));
        assert!(patch.contains("-fn old() {}"));
        assert!(patch.contains("+fn main() {}"));
    }

    #[tokio::test]
    async fn streams_watch_watch_changes_and_search_with_clean_cancellation() {
        let watch_ready = WatchResponse {
            frame: Some(watch_response::Frame::Ready(WatchReadyFrame {
                root: "root-1".into(),
            })),
        }
        .encode_to_vec();
        let watch_event = WatchResponse {
            frame: Some(watch_response::Frame::Event(WatchEventFrame {
                root: "root-1".into(),
                seq: 1,
                dirs: vec!["src".into()],
                files: vec![FilesWatchFileChange {
                    path: "src/lib.rs".into(),
                    kind: FilesWatchEventKind::Update as i32,
                }],
                git_meta_changed: false,
                changes_changed: true,
                branch: String::new(),
                has_branch: false,
                branch_present: false,
                overflow: false,
                agent_writes: vec![FilesAgentWrite {
                    path: "src/lib.rs".into(),
                    agent_name: "claude".into(),
                    has_agent_name: true,
                    updated_at: 100,
                    expires_at: 200,
                }],
                has_agent_writes: true,
            })),
        }
        .encode_to_vec();
        let (fake_watch, watch_cancelled) = FakeRpcStream::new(vec![watch_ready, watch_event]);
        let mut watch_stream = RpcFilesWatchStream::new(Box::new(fake_watch));
        assert!(matches!(
            watch_stream.recv().await.unwrap(),
            Some(FilesWatchEvent::Ready { .. })
        ));
        match watch_stream.recv().await.unwrap() {
            Some(FilesWatchEvent::Event {
                files,
                agent_writes,
                ..
            }) => {
                assert_eq!(files[0].path, "src/lib.rs");
                assert_eq!(
                    agent_writes.unwrap()[0].agent_name.as_deref(),
                    Some("claude")
                );
            }
            other => panic!("expected watch event, got {other:?}"),
        }
        watch_stream.cancel();
        assert!(watch_cancelled.load(Ordering::Acquire));

        let changes_ready = WatchChangesResponse {
            frame: Some(watch_changes_response::Frame::Ready(
                WatchChangesReadyFrame {
                    root: "root-1".into(),
                },
            )),
        }
        .encode_to_vec();
        let changes_event = WatchChangesResponse {
            frame: Some(watch_changes_response::Frame::Event(
                WatchChangesEventFrame {
                    root: "root-1".into(),
                    seq: 1,
                    snapshot: Some(FilesChangesSnapshot {
                        root: "root-1".into(),
                        is_git_repo: true,
                        entries: vec![FilesChangeEntry {
                            path: "src/lib.rs".into(),
                            status: FilesChangeStatus::Modified as i32,
                            untracked: false,
                            added: 18,
                            has_added: true,
                            removed: 4,
                            has_removed: true,
                            binary: false,
                        }],
                        summary: Some(FilesChangesSummary {
                            file_count: 1,
                            added: 18,
                            removed: 4,
                        }),
                        truncated: false,
                        unavailable: false,
                        unavailable_reason: 0,
                    }),
                },
            )),
        }
        .encode_to_vec();
        let (fake_changes, changes_cancelled) =
            FakeRpcStream::new(vec![changes_ready, changes_event]);
        let mut changes_stream = RpcFilesWatchChangesStream::new(Box::new(fake_changes));
        assert!(matches!(
            changes_stream.recv().await.unwrap(),
            Some(FilesWatchChangesEvent::Ready { .. })
        ));
        match changes_stream.recv().await.unwrap() {
            Some(FilesWatchChangesEvent::Snapshot { snapshot, .. }) => {
                assert!(snapshot.is_git_repo);
                assert_eq!(snapshot.file_count, 1);
                assert_eq!(snapshot.entries[0].added, Some(18));
            }
            other => panic!("expected changes snapshot, got {other:?}"),
        }
        changes_stream.cancel();
        assert!(changes_cancelled.load(Ordering::Acquire));

        let search_frame = SearchResponse {
            root: "root-1".into(),
            seq: 1,
            entries: vec![FilesSearchEntry {
                path: "apps/desktop/src/files/FilesRail.tsx".into(),
                kind: FilesEntryKind::File as i32,
                matches: vec![FilesSearchMatchSpan { start: 23, end: 28 }],
            }],
            ancestors: vec!["apps/desktop/src/files".into()],
            done: true,
            total_matches: 1,
            truncated: false,
            index_truncated: false,
        }
        .encode_to_vec();
        let (fake_search, _) = FakeRpcStream::new(vec![search_frame]);
        let mut search_stream = RpcFilesSearchStream::new(Box::new(fake_search));
        let batch = search_stream.recv().await.unwrap().unwrap();
        assert!(batch.done);
        assert_eq!(batch.entries[0].matches[0].start, 23);
    }
}
