//! Files domain values shared by local and remote readers and subscriptions.

use crate::RootHandle;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RootKind {
    Git,
    Directory,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RootInfo {
    pub handle: RootHandle,
    pub name: String,
    pub kind: RootKind,
    pub branch: Option<String>,
    pub is_machine_target: bool,
    pub revision: u64,
    pub root_path: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryKind {
    Dir,
    File,
    Symlink,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub kind: EntryKind,
    pub chain: Vec<String>,
    pub ignored: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileKind {
    Text,
    Image,
    Binary,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReadPurpose {
    Open,
    Prefetch,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileReadMeta {
    pub root: RootHandle,
    pub path: String,
    pub size: u64,
    pub kind: FileKind,
    pub mime: String,
    pub line_count: Option<u64>,
    pub total_line_count: Option<u64>,
    pub truncated: bool,
    pub revision: u64,
    pub mtime_ms: i64,
    pub sensitive: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerminalPathTargetKind {
    Path,
    FileUri,
    Relative,
    Unspecified,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalPathTarget {
    pub kind: TerminalPathTargetKind,
    pub value: String,
    pub raw_value: String,
    pub directory_uri: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerminalResolveMode {
    Check,
    Open,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WatchEventKind {
    Create,
    Update,
    Delete,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchFileChange {
    pub path: String,
    pub kind: WatchEventKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentWrite {
    pub path: String,
    pub agent_name: Option<String>,
    pub updated_at: u64,
    pub expires_at: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChangeStatus {
    Added,
    Modified,
    Deleted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChangesUnavailableReason {
    Timeout,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChangeEntry {
    pub path: String,
    pub status: ChangeStatus,
    pub untracked: bool,
    pub added: Option<u64>,
    pub removed: Option<u64>,
    pub binary: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChangesSummary {
    pub file_count: u64,
    pub added: u64,
    pub removed: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChangesSnapshot {
    pub root: RootHandle,
    pub is_git_repo: bool,
    pub entries: Vec<ChangeEntry>,
    pub summary: ChangesSummary,
    pub truncated: bool,
    pub unavailable_reason: Option<ChangesUnavailableReason>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiffStatus {
    Added,
    Modified,
    Deleted,
    Untracked,
    Unchanged,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiffLineKind {
    Context,
    Add,
    Remove,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiffHunkLine {
    pub kind: DiffLineKind,
    pub old_line: Option<u64>,
    pub new_line: Option<u64>,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiffHunk {
    pub header: String,
    pub old_start: u64,
    pub old_lines: u64,
    pub new_start: u64,
    pub new_lines: u64,
    pub lines: Vec<DiffHunkLine>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileDiffMeta {
    pub root: RootHandle,
    pub path: String,
    pub status: DiffStatus,
    pub added: u64,
    pub removed: u64,
    pub binary: bool,
    pub oversized: bool,
    pub sensitive: bool,
    pub revision: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchMatchSpan {
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchEntry {
    pub path: String,
    pub kind: EntryKind,
    pub matches: Vec<SearchMatchSpan>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchChunk {
    pub root: RootHandle,
    pub seq: u64,
    pub entries: Vec<SearchEntry>,
    pub ancestors: Vec<String>,
    pub done: bool,
    pub total_matches: u64,
    pub truncated: bool,
    pub index_truncated: bool,
}
