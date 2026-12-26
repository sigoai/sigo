//! Files wire projections. Presence bits and default values belong to the protocol.

use sigo_protocol::files::v1 as wire;

use crate::model::{
    AgentWrite, ChangeEntry, ChangeStatus, ChangesSnapshot, ChangesUnavailableReason, DiffHunk,
    DiffHunkLine, DiffLineKind, DiffStatus, DirEntry, EntryKind, FileDiffMeta, FileKind,
    FileReadMeta, ReadPurpose, RootInfo, RootKind, SearchChunk, TerminalPathTarget,
    TerminalPathTargetKind, TerminalResolveMode, WatchEventKind, WatchFileChange,
};

impl From<wire::FilesTerminalPathTarget> for TerminalPathTarget {
    fn from(target: wire::FilesTerminalPathTarget) -> Self {
        use wire::FilesTerminalPathTargetKind as Kind;
        let kind = match target.kind() {
            Kind::Path => TerminalPathTargetKind::Path,
            Kind::FileUri => TerminalPathTargetKind::FileUri,
            Kind::Relative => TerminalPathTargetKind::Relative,
            Kind::Unspecified => TerminalPathTargetKind::Unspecified,
        };
        Self {
            kind,
            value: target.value,
            raw_value: target.raw_value,
            directory_uri: target.directory_uri,
        }
    }
}

impl From<wire::FilesFileReadPurpose> for ReadPurpose {
    fn from(purpose: wire::FilesFileReadPurpose) -> Self {
        match purpose {
            wire::FilesFileReadPurpose::Prefetch => Self::Prefetch,
            wire::FilesFileReadPurpose::Open | wire::FilesFileReadPurpose::Unspecified => {
                Self::Open
            }
        }
    }
}

impl From<wire::FilesTerminalResolveMode> for TerminalResolveMode {
    fn from(mode: wire::FilesTerminalResolveMode) -> Self {
        match mode {
            wire::FilesTerminalResolveMode::Check => Self::Check,
            wire::FilesTerminalResolveMode::Open | wire::FilesTerminalResolveMode::Unspecified => {
                Self::Open
            }
        }
    }
}

impl From<RootInfo> for wire::FilesRootInfo {
    fn from(root: RootInfo) -> Self {
        Self {
            handle: root.handle.as_str().to_owned(),
            name: root.name,
            kind: match root.kind {
                RootKind::Git => wire::FilesRootKind::Git,
                RootKind::Directory => wire::FilesRootKind::Directory,
            } as i32,
            has_branch: root.branch.is_some(),
            branch: root.branch.unwrap_or_default(),
            is_machine_target: root.is_machine_target,
            revision: root.revision,
            has_root_path: !root.root_path.is_empty(),
            root_path: root.root_path,
        }
    }
}

fn entry_kind(kind: EntryKind) -> i32 {
    (match kind {
        EntryKind::Dir => wire::FilesEntryKind::Dir,
        EntryKind::File => wire::FilesEntryKind::File,
        EntryKind::Symlink => wire::FilesEntryKind::Symlink,
    }) as i32
}

impl From<DirEntry> for wire::FilesDirEntry {
    fn from(entry: DirEntry) -> Self {
        Self {
            name: entry.name,
            path: entry.path,
            kind: entry_kind(entry.kind),
            chain: entry.chain,
            size: 0,
            has_size: false,
            ignored: entry.ignored,
            has_ignored: entry.ignored,
        }
    }
}

impl From<FileReadMeta> for wire::FilesFileReadMeta {
    fn from(meta: FileReadMeta) -> Self {
        Self {
            root: meta.root.as_str().to_owned(),
            path: meta.path,
            size: meta.size,
            kind: match meta.kind {
                FileKind::Text => wire::FilesFileKind::Text,
                FileKind::Image => wire::FilesFileKind::Image,
                FileKind::Binary => wire::FilesFileKind::Binary,
            } as i32,
            mime: meta.mime,
            line_count: meta.line_count.unwrap_or_default(),
            has_line_count: meta.line_count.is_some(),
            total_line_count: meta.total_line_count.unwrap_or_default(),
            has_total_line_count: meta.total_line_count.is_some(),
            truncated: meta.truncated,
            git_state: String::new(),
            revision: meta.revision,
            mtime_ms: meta.mtime_ms,
            sensitive: meta.sensitive,
        }
    }
}

impl From<WatchFileChange> for wire::FilesWatchFileChange {
    fn from(change: WatchFileChange) -> Self {
        Self {
            path: change.path,
            kind: match change.kind {
                WatchEventKind::Create => wire::FilesWatchEventKind::Create,
                WatchEventKind::Update => wire::FilesWatchEventKind::Update,
                WatchEventKind::Delete => wire::FilesWatchEventKind::Delete,
            } as i32,
        }
    }
}

impl From<AgentWrite> for wire::FilesAgentWrite {
    fn from(write: AgentWrite) -> Self {
        Self {
            path: write.path,
            has_agent_name: write.agent_name.is_some(),
            agent_name: write.agent_name.unwrap_or_default(),
            updated_at: write.updated_at,
            expires_at: write.expires_at,
        }
    }
}

impl From<ChangeEntry> for wire::FilesChangeEntry {
    fn from(entry: ChangeEntry) -> Self {
        Self {
            path: entry.path,
            status: match entry.status {
                ChangeStatus::Added => wire::FilesChangeStatus::Added,
                ChangeStatus::Modified => wire::FilesChangeStatus::Modified,
                ChangeStatus::Deleted => wire::FilesChangeStatus::Deleted,
            } as i32,
            untracked: entry.untracked,
            added: entry.added.unwrap_or_default(),
            has_added: entry.added.is_some(),
            removed: entry.removed.unwrap_or_default(),
            has_removed: entry.removed.is_some(),
            binary: entry.binary,
        }
    }
}

impl From<ChangesSnapshot> for wire::FilesChangesSnapshot {
    fn from(snapshot: ChangesSnapshot) -> Self {
        Self {
            root: snapshot.root.as_str().to_owned(),
            is_git_repo: snapshot.is_git_repo,
            entries: snapshot.entries.into_iter().map(Into::into).collect(),
            summary: Some(wire::FilesChangesSummary {
                file_count: snapshot.summary.file_count,
                added: snapshot.summary.added,
                removed: snapshot.summary.removed,
            }),
            truncated: snapshot.truncated,
            unavailable: snapshot.unavailable_reason.is_some(),
            unavailable_reason: match snapshot.unavailable_reason {
                Some(ChangesUnavailableReason::Timeout) => {
                    wire::FilesChangesUnavailableReason::Timeout
                }
                Some(ChangesUnavailableReason::Failed) => {
                    wire::FilesChangesUnavailableReason::Failed
                }
                None => wire::FilesChangesUnavailableReason::Unspecified,
            } as i32,
        }
    }
}

impl From<DiffHunkLine> for wire::FilesDiffHunkLine {
    fn from(line: DiffHunkLine) -> Self {
        Self {
            kind: match line.kind {
                DiffLineKind::Context => wire::FilesDiffLineKind::Context,
                DiffLineKind::Add => wire::FilesDiffLineKind::Add,
                DiffLineKind::Remove => wire::FilesDiffLineKind::Remove,
            } as i32,
            old_line: line.old_line.unwrap_or_default(),
            has_old_line: line.old_line.is_some(),
            new_line: line.new_line.unwrap_or_default(),
            has_new_line: line.new_line.is_some(),
            text: line.text,
        }
    }
}

impl From<DiffHunk> for wire::FilesDiffHunk {
    fn from(hunk: DiffHunk) -> Self {
        Self {
            header: hunk.header,
            old_start: hunk.old_start,
            old_lines: hunk.old_lines,
            new_start: hunk.new_start,
            new_lines: hunk.new_lines,
            lines: hunk.lines.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<FileDiffMeta> for wire::FilesFileDiffMeta {
    fn from(meta: FileDiffMeta) -> Self {
        Self {
            root: meta.root.as_str().to_owned(),
            path: meta.path,
            status: match meta.status {
                DiffStatus::Added => wire::FilesDiffStatus::Added,
                DiffStatus::Modified => wire::FilesDiffStatus::Modified,
                DiffStatus::Deleted => wire::FilesDiffStatus::Deleted,
                DiffStatus::Untracked => wire::FilesDiffStatus::Untracked,
                DiffStatus::Unchanged => wire::FilesDiffStatus::Unchanged,
            } as i32,
            added: meta.added,
            removed: meta.removed,
            binary: meta.binary,
            oversized: meta.oversized,
            untracked: meta.status == DiffStatus::Untracked,
            sensitive: meta.sensitive,
            revision: meta.revision,
        }
    }
}

impl From<SearchChunk> for wire::SearchResponse {
    fn from(chunk: SearchChunk) -> Self {
        Self {
            root: chunk.root.as_str().to_owned(),
            seq: chunk.seq,
            entries: chunk
                .entries
                .into_iter()
                .map(|entry| wire::FilesSearchEntry {
                    path: entry.path,
                    kind: entry_kind(entry.kind),
                    matches: entry
                        .matches
                        .into_iter()
                        .map(|span| wire::FilesSearchMatchSpan {
                            start: span.start,
                            end: span.end,
                        })
                        .collect(),
                })
                .collect(),
            ancestors: chunk.ancestors,
            done: chunk.done,
            total_matches: chunk.total_matches,
            truncated: chunk.truncated,
            index_truncated: chunk.index_truncated,
        }
    }
}
