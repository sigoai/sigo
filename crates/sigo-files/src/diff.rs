//! Server-side unified diff computation and strict parsing relative to HEAD
//! (ADR-0038, ADR-0039, SIGO-428, SIGO-858).
//!
//! Runs hardened `git --no-optional-locks diff --no-ext-diff --no-textconv --no-color -U3 HEAD -- <path>`,
//! synthesizes untracked text files as a single all-added hunk, enforces the 512 KiB diff ceiling
//! and binary suppression, and parses unified diffs strictly on the server into `FilesDiffHunk`s.

use crate::RootHandle;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::Path;
use std::time::Duration;

use sigo_host_core::git_support::{GitRunOutcome, run_readonly_git_full};
use sigo_protocol::files::v1::{
    FilesChangeStatus, FilesDiffHunk, FilesDiffHunkLine, FilesDiffLineKind, FilesDiffStatus,
    FilesFileDiffMeta, FilesFileKind, FilesRootKind,
};
use tokio::sync::watch;

use crate::classification::{FILES_TEXT_MAX_BYTES, byte_prefix, classify_file_bytes};
use crate::error::FilesError;
use crate::git_changes::{GIT_EMPTY_TREE_HASH, is_unborn_head_stderr, parse_porcelain_v2_status};
use crate::local_source::ResolvedLocalRoot;
use crate::paths::{is_inside_root, is_sensitive_file_path, validate_relative_path};

/// Files over 512 KiB do not provide a diff (ADR-0038, Decision 0038, Decision 0081).
pub(crate) const FILES_DIFF_MAX_BYTES: u64 = FILES_TEXT_MAX_BYTES;
/// Server-side deadline for computing a file diff (ADR-0038).
pub(crate) const FILES_DIFF_DEADLINE: Duration = Duration::from_secs(10);
/// Hard cap on raw `git diff` stdout (2 MiB, matching TS `DIFF_MAX_BUFFER_BYTES`).
const DIFF_MAX_BUFFER_BYTES: usize = 2 * 1024 * 1024;
/// Maximum structured hunks permitted in one diff response.
pub(crate) const FILES_DIFF_MAX_HUNKS: usize = 10_000;
/// Hard upper bound on structured diff payload size (4 MiB).
pub(crate) const FILES_DIFF_MAX_PAYLOAD_BYTES: usize = 4 * 1024 * 1024;
/// Sniff window for binary/image classification.
const SNIFF_BYTES: usize = 8 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ParsedUnifiedDiff {
    pub hunks: Vec<FilesDiffHunk>,
    pub added: u64,
    pub removed: u64,
    pub binary: bool,
    pub detected_status: Option<FilesDiffStatus>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SynthesizedUntrackedDiff {
    pub hunks: Vec<FilesDiffHunk>,
    pub added: u64,
    pub removed: u64,
}

#[derive(Debug, Clone)]
pub struct LocalFileDiffResult {
    pub meta: FilesFileDiffMeta,
    pub hunks: Vec<FilesDiffHunk>,
}

fn strip_trailing_cr(line: &str) -> &str {
    line.strip_suffix('\r').unwrap_or(line)
}

/// Parses `@@ -old_start(,old_lines)? +new_start(,new_lines)? @@...` without regex.
fn parse_hunk_header(line: &str) -> Option<(u64, u64, u64, u64)> {
    let rest = line.strip_prefix("@@ -")?;
    let space_idx = rest.find(' ')?;
    let old_part = &rest[..space_idx];
    let after_space = rest[space_idx.saturating_add(1)..].strip_prefix('+')?;
    let end_idx = after_space.find(" @@")?;
    let new_part = &after_space[..end_idx];

    let parse_range = |part: &str| -> Option<(u64, u64)> {
        if let Some((start_s, count_s)) = part.split_once(',') {
            if start_s.is_empty() || count_s.is_empty() {
                return None;
            }
            Some((start_s.parse::<u64>().ok()?, count_s.parse::<u64>().ok()?))
        } else {
            if part.is_empty() {
                return None;
            }
            Some((part.parse::<u64>().ok()?, 1))
        }
    };

    let (old_start, old_lines) = parse_range(old_part)?;
    let (new_start, new_lines) = parse_range(new_part)?;
    Some((old_start, old_lines, new_start, new_lines))
}

/// Parses raw unified diff output into structured `FilesDiffHunk` values with 1-based line numbers.
pub(crate) fn parse_unified_diff(stdout: &str) -> ParsedUnifiedDiff {
    if stdout.is_empty() {
        return ParsedUnifiedDiff {
            hunks: Vec::new(),
            added: 0,
            removed: 0,
            binary: false,
            detected_status: None,
        };
    }

    let normalized = stdout.strip_suffix('\n').unwrap_or(stdout);
    let mut hunks: Vec<FilesDiffHunk> = Vec::new();
    let mut total_added = 0u64;
    let mut total_removed = 0u64;
    let mut detected_status: Option<FilesDiffStatus> = None;

    let mut current_header: Option<String> = None;
    let mut current_old_start = 0u64;
    let mut current_old_lines = 0u64;
    let mut current_new_start = 0u64;
    let mut current_new_lines = 0u64;
    let mut current_lines: Vec<FilesDiffHunkLine> = Vec::new();
    let mut old_cursor = 0u64;
    let mut new_cursor = 0u64;
    let mut old_remaining = 0u64;
    let mut new_remaining = 0u64;

    let flush_hunk = |hunks: &mut Vec<FilesDiffHunk>,
                      header: &mut Option<String>,
                      old_start: u64,
                      old_lines: u64,
                      new_start: u64,
                      new_lines: u64,
                      lines: &mut Vec<FilesDiffHunkLine>| {
        if let Some(hdr) = header.take() {
            hunks.push(FilesDiffHunk {
                header: hdr,
                old_start,
                old_lines,
                new_start,
                new_lines,
                lines: std::mem::take(lines),
            });
        }
    };

    for raw_line in normalized.split('\n') {
        let line = strip_trailing_cr(raw_line);

        if current_header.is_none() || (old_remaining == 0 && new_remaining == 0) {
            if line.starts_with("Binary files ") && line.ends_with(" differ") {
                return ParsedUnifiedDiff {
                    hunks: Vec::new(),
                    added: 0,
                    removed: 0,
                    binary: true,
                    detected_status: None,
                };
            }
            if line == "GIT binary patch" {
                return ParsedUnifiedDiff {
                    hunks: Vec::new(),
                    added: 0,
                    removed: 0,
                    binary: true,
                    detected_status: None,
                };
            }
            if line.starts_with("new file mode ") {
                detected_status = Some(FilesDiffStatus::Added);
                continue;
            }
            if line.starts_with("deleted file mode ") {
                detected_status = Some(FilesDiffStatus::Deleted);
                continue;
            }
        }

        if let Some((os, ol, ns, nl)) = parse_hunk_header(line) {
            flush_hunk(
                &mut hunks,
                &mut current_header,
                current_old_start,
                current_old_lines,
                current_new_start,
                current_new_lines,
                &mut current_lines,
            );
            current_header = Some(line.to_owned());
            current_old_start = os;
            current_old_lines = ol;
            current_new_start = ns;
            current_new_lines = nl;
            old_cursor = os;
            new_cursor = ns;
            old_remaining = ol;
            new_remaining = nl;
            continue;
        }

        if current_header.is_none() {
            continue;
        }

        if line.starts_with('\\') {
            // `\ No newline at end of file` metadata marker; skip without advancing cursors.
            continue;
        }

        if old_remaining == 0 && new_remaining == 0 {
            flush_hunk(
                &mut hunks,
                &mut current_header,
                current_old_start,
                current_old_lines,
                current_new_start,
                current_new_lines,
                &mut current_lines,
            );
            continue;
        }

        let first = line.as_bytes().first().copied();
        if first == Some(b'+') && new_remaining > 0 {
            current_lines.push(FilesDiffHunkLine {
                kind: FilesDiffLineKind::Add as i32,
                old_line: 0,
                has_old_line: false,
                new_line: new_cursor,
                has_new_line: true,
                text: line[1..].to_owned(),
            });
            new_cursor = new_cursor.saturating_add(1);
            new_remaining = new_remaining.saturating_sub(1);
            total_added = total_added.saturating_add(1);
        } else if first == Some(b'-') && old_remaining > 0 {
            current_lines.push(FilesDiffHunkLine {
                kind: FilesDiffLineKind::Remove as i32,
                old_line: old_cursor,
                has_old_line: true,
                new_line: 0,
                has_new_line: false,
                text: line[1..].to_owned(),
            });
            old_cursor = old_cursor.saturating_add(1);
            old_remaining = old_remaining.saturating_sub(1);
            total_removed = total_removed.saturating_add(1);
        } else if (first == Some(b' ') || line.is_empty()) && old_remaining > 0 && new_remaining > 0
        {
            let text = if first == Some(b' ') {
                line[1..].to_owned()
            } else {
                String::new()
            };
            current_lines.push(FilesDiffHunkLine {
                kind: FilesDiffLineKind::Context as i32,
                old_line: old_cursor,
                has_old_line: true,
                new_line: new_cursor,
                has_new_line: true,
                text,
            });
            old_cursor = old_cursor.saturating_add(1);
            new_cursor = new_cursor.saturating_add(1);
            old_remaining = old_remaining.saturating_sub(1);
            new_remaining = new_remaining.saturating_sub(1);
        } else {
            flush_hunk(
                &mut hunks,
                &mut current_header,
                current_old_start,
                current_old_lines,
                current_new_start,
                current_new_lines,
                &mut current_lines,
            );
        }
    }

    flush_hunk(
        &mut hunks,
        &mut current_header,
        current_old_start,
        current_old_lines,
        current_new_start,
        current_new_lines,
        &mut current_lines,
    );

    ParsedUnifiedDiff {
        hunks,
        added: total_added,
        removed: total_removed,
        binary: false,
        detected_status,
    }
}

/// Synthesizes one all-added diff hunk for an untracked text file.
pub(crate) fn synthesize_untracked_diff(text: &str) -> SynthesizedUntrackedDiff {
    if text.is_empty() {
        return SynthesizedUntrackedDiff {
            hunks: Vec::new(),
            added: 0,
            removed: 0,
        };
    }
    let normalized = text.replace("\r\n", "\n");
    let trimmed = normalized.strip_suffix('\n').unwrap_or(&normalized);
    let lines: Vec<FilesDiffHunkLine> = trimmed
        .split('\n')
        .enumerate()
        .map(|(index, line_text)| FilesDiffHunkLine {
            kind: FilesDiffLineKind::Add as i32,
            old_line: 0,
            has_old_line: false,
            new_line: (index as u64).saturating_add(1),
            has_new_line: true,
            text: line_text.to_owned(),
        })
        .collect();
    if lines.is_empty() {
        return SynthesizedUntrackedDiff {
            hunks: Vec::new(),
            added: 0,
            removed: 0,
        };
    }
    let count = lines.len() as u64;
    SynthesizedUntrackedDiff {
        added: count,
        removed: 0,
        hunks: vec![FilesDiffHunk {
            header: format!("@@ -0,0 +1,{count} @@"),
            old_start: 0,
            old_lines: 0,
            new_start: 1,
            new_lines: count,
            lines,
        }],
    }
}

fn estimate_removed_bytes(hunks: &[FilesDiffHunk]) -> u64 {
    let mut bytes = 0u64;
    for hunk in hunks {
        for line in &hunk.lines {
            if line.kind == FilesDiffLineKind::Remove as i32 {
                bytes = bytes.saturating_add((line.text.len() as u64).saturating_add(1));
            }
        }
    }
    bytes
}

fn estimate_hunks_payload_bytes(hunks: &[FilesDiffHunk]) -> usize {
    let mut total = 0usize;
    for hunk in hunks {
        total = total.saturating_add(hunk.header.len().saturating_add(32));
        for line in &hunk.lines {
            total = total.saturating_add(line.text.len().saturating_add(24));
        }
    }
    total
}

fn verify_missing_ancestor_inside_root(
    root_real: &Path,
    candidate: &Path,
) -> Result<(), FilesError> {
    let mut cursor = candidate.parent();
    while let Some(dir) = cursor {
        if dir.as_os_str().len() < root_real.as_os_str().len() {
            break;
        }
        match fs::canonicalize(dir) {
            Ok(real_ancestor) => {
                if !is_inside_root(root_real, &real_ancestor) {
                    return Err(FilesError::outside_root(
                        "Target path escapes the Files root.",
                    ));
                }
                return Ok(());
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                cursor = dir.parent();
            }
            Err(_) => return Ok(()),
        }
    }
    Ok(())
}

fn read_head_bytes(path: &Path) -> Result<Vec<u8>, FilesError> {
    let file = File::open(path).map_err(|e| match e.kind() {
        io::ErrorKind::NotFound => FilesError::not_found("File not found."),
        io::ErrorKind::PermissionDenied => FilesError::unavailable("Permission denied."),
        _ => FilesError::internal_error(e.to_string()),
    })?;
    let mut buf = Vec::with_capacity(SNIFF_BYTES);
    file.take(SNIFF_BYTES as u64)
        .read_to_end(&mut buf)
        .map_err(|e| FilesError::internal_error(e.to_string()))?;
    Ok(buf)
}

fn map_change_status_to_diff(status: FilesChangeStatus) -> FilesDiffStatus {
    match status {
        FilesChangeStatus::Added => FilesDiffStatus::Added,
        FilesChangeStatus::Deleted => FilesDiffStatus::Deleted,
        FilesChangeStatus::Modified | FilesChangeStatus::Unspecified => FilesDiffStatus::Modified,
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
fn build_diff_meta(
    root: &RootHandle,
    path: &str,
    status: FilesDiffStatus,
    added: u64,
    removed: u64,
    binary: bool,
    oversized: bool,
    untracked: bool,
    revision: u64,
) -> FilesFileDiffMeta {
    FilesFileDiffMeta {
        root: root.as_str().to_owned(),
        path: path.to_owned(),
        status: status as i32,
        added,
        removed,
        binary,
        oversized,
        untracked,
        sensitive: is_sensitive_file_path(path),
        revision,
    }
}

async fn run_hardened_file_diff(
    root_path: &Path,
    relative_path: &str,
    deadline: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(bool, String), FilesError> {
    let args = [
        "--no-optional-locks",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "-U3",
        "HEAD",
        "--",
        relative_path,
    ];
    match run_readonly_git_full(
        &args,
        root_path,
        None,
        DIFF_MAX_BUFFER_BYTES,
        deadline,
        cancel,
    )
    .await
    {
        GitRunOutcome::Success { stdout, .. } => {
            Ok((false, String::from_utf8_lossy(&stdout).into_owned()))
        }
        GitRunOutcome::Timeout => Err(FilesError::timeout("Git diff timed out.")),
        GitRunOutcome::Cancelled => Err(FilesError::cancelled()),
        GitRunOutcome::MaxBufferExceeded => Ok((true, String::new())),
        GitRunOutcome::Failed { stderr, .. } if is_unborn_head_stderr(&stderr) => {
            let empty_args = [
                "--no-optional-locks",
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "-U3",
                GIT_EMPTY_TREE_HASH,
                "--",
                relative_path,
            ];
            match run_readonly_git_full(
                &empty_args,
                root_path,
                None,
                DIFF_MAX_BUFFER_BYTES,
                deadline,
                cancel,
            )
            .await
            {
                GitRunOutcome::Success { stdout, .. } => {
                    Ok((false, String::from_utf8_lossy(&stdout).into_owned()))
                }
                GitRunOutcome::Timeout => Err(FilesError::timeout("Git diff timed out.")),
                GitRunOutcome::Cancelled => Err(FilesError::cancelled()),
                GitRunOutcome::MaxBufferExceeded => Ok((true, String::new())),
                GitRunOutcome::Failed { .. } | GitRunOutcome::SpawnFailed => {
                    Err(FilesError::unavailable("Could not compute Git diff."))
                }
            }
        }
        GitRunOutcome::Failed { .. } | GitRunOutcome::SpawnFailed => {
            Err(FilesError::unavailable("Could not compute Git diff."))
        }
    }
}

async fn inspect_target(
    scans: &crate::scans::Scans,
    root_real: std::path::PathBuf,
    rel_owned: String,
) -> Result<Option<(std::path::PathBuf, u64)>, FilesError> {
    scans
        .run(
            move || -> Result<Option<(std::path::PathBuf, u64)>, FilesError> {
                let candidate = root_real.join(&rel_owned);
                if !is_inside_root(&root_real, &candidate) {
                    return Err(FilesError::outside_root(
                        "Target path escapes the Files root.",
                    ));
                }
                match fs::symlink_metadata(&candidate) {
                    Ok(_) => {
                        let real_target =
                            fs::canonicalize(&candidate).map_err(|e| match e.kind() {
                                io::ErrorKind::NotFound => FilesError::not_found("File not found."),
                                io::ErrorKind::PermissionDenied => {
                                    FilesError::unavailable("Permission denied.")
                                }
                                _ => FilesError::internal_error(e.to_string()),
                            })?;
                        if !is_inside_root(&root_real, &real_target) {
                            return Err(FilesError::outside_root(
                                "Target realpath escapes the Files root.",
                            ));
                        }
                        let meta = fs::metadata(&real_target).map_err(|e| match e.kind() {
                            io::ErrorKind::NotFound => FilesError::not_found("File not found."),
                            io::ErrorKind::PermissionDenied => {
                                FilesError::unavailable("Permission denied.")
                            }
                            _ => FilesError::internal_error(e.to_string()),
                        })?;
                        if meta.is_dir() {
                            return Err(FilesError::not_file("Path is a directory."));
                        }
                        if meta.is_file() {
                            Ok(Some((real_target, meta.len())))
                        } else {
                            Ok(None)
                        }
                    }
                    Err(err) if err.kind() == io::ErrorKind::NotFound => {
                        verify_missing_ancestor_inside_root(&root_real, &candidate)?;
                        Ok(None)
                    }
                    Err(err) if err.kind() == io::ErrorKind::PermissionDenied => {
                        Err(FilesError::unavailable("Permission denied."))
                    }
                    Err(_) => Err(FilesError::internal_error("Failed to inspect target file.")),
                }
            },
        )
        .await
        .ok_or_else(|| FilesError::internal_error("Failed to inspect target file."))?
}

/// Computes a structured unified diff relative to HEAD for a local Git worktree file.
pub(crate) async fn compute_local_file_diff(
    scans: &crate::scans::Scans,
    root: &ResolvedLocalRoot,
    root_handle: &RootHandle,
    revision: u64,
    relative_path: &str,
    deadline: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> Result<LocalFileDiffResult, FilesError> {
    if *cancel.borrow() {
        return Err(FilesError::cancelled());
    }
    if root.kind != FilesRootKind::Git {
        return Err(FilesError::unavailable(
            "Diff is only available inside a Git repository.",
        ));
    }
    let checked = validate_relative_path(relative_path).map_err(FilesError::invalid_path)?;
    if checked.is_empty() {
        return Err(FilesError::not_file("Path is a directory."));
    }

    let root_real = root.root_path.clone();
    let rel_owned = checked.to_owned();
    let local_file = inspect_target(scans, root_real, rel_owned).await?;

    let status_args = [
        "--no-optional-locks",
        "status",
        "--porcelain=v2",
        "-z",
        "--untracked-files=all",
        "--no-renames",
        "--",
        checked,
    ];
    let status_stdout = match run_readonly_git_full(
        &status_args,
        &root.root_path,
        None,
        2 * 1024 * 1024,
        deadline,
        cancel,
    )
    .await
    {
        GitRunOutcome::Success { stdout, .. } => stdout,
        GitRunOutcome::Timeout => return Err(FilesError::timeout("Git status timed out.")),
        GitRunOutcome::Cancelled => return Err(FilesError::cancelled()),
        GitRunOutcome::Failed { .. }
        | GitRunOutcome::MaxBufferExceeded
        | GitRunOutcome::SpawnFailed => {
            return Err(FilesError::unavailable("Could not inspect Git status."));
        }
    };

    let parsed_entries = parse_porcelain_v2_status(&status_stdout);
    let status_entry = parsed_entries.into_iter().find(|e| e.path == checked);

    // Case 1: Untracked file -> synthesize all-added hunk on the server.
    if let Some(ref entry) = status_entry
        && entry.untracked
    {
        let Some((real_path, size)) = local_file else {
            return Err(FilesError::not_found("File not found."));
        };
        if size > FILES_DIFF_MAX_BYTES {
            let sample = scans
                .run(move || read_head_bytes(&real_path))
                .await
                .ok_or_else(|| FilesError::internal_error("Failed to sniff untracked file."))??;
            let classified = classify_file_bytes(&sample, size);
            let is_binary = classified.kind != FilesFileKind::Text;
            return Ok(LocalFileDiffResult {
                meta: build_diff_meta(
                    root_handle,
                    checked,
                    FilesDiffStatus::Untracked,
                    0,
                    0,
                    is_binary,
                    !is_binary,
                    true,
                    revision,
                ),
                hunks: Vec::new(),
            });
        }

        let bytes = scans
            .run(move || {
                fs::read(&real_path).map_err(|e| match e.kind() {
                    io::ErrorKind::NotFound => FilesError::not_found("File not found."),
                    io::ErrorKind::PermissionDenied => {
                        FilesError::unavailable("Permission denied.")
                    }
                    _ => FilesError::internal_error(e.to_string()),
                })
            })
            .await
            .ok_or_else(|| FilesError::internal_error("Failed to read untracked file."))??;

        let classified = classify_file_bytes(byte_prefix(&bytes, SNIFF_BYTES), bytes.len() as u64);
        if classified.kind != FilesFileKind::Text {
            return Ok(LocalFileDiffResult {
                meta: build_diff_meta(
                    root_handle,
                    checked,
                    FilesDiffStatus::Untracked,
                    0,
                    0,
                    true,
                    false,
                    true,
                    revision,
                ),
                hunks: Vec::new(),
            });
        }
        let text = String::from_utf8_lossy(&bytes);
        let synthesized = synthesize_untracked_diff(&text);
        return Ok(LocalFileDiffResult {
            meta: build_diff_meta(
                root_handle,
                checked,
                FilesDiffStatus::Untracked,
                synthesized.added,
                synthesized.removed,
                false,
                false,
                true,
                revision,
            ),
            hunks: synthesized.hunks,
        });
    }

    // Case 2: Neither on disk nor present in Git working-tree status.
    if status_entry.is_none() && local_file.is_none() {
        return Err(FilesError::not_found("File not found."));
    }

    let fallback_status = status_entry
        .as_ref()
        .map_or(FilesDiffStatus::Unchanged, |e| {
            map_change_status_to_diff(e.status)
        });

    // Case 3: Existing working-tree file exceeds 512 KiB -> skip running `git diff`.
    if let Some((real_path, size)) = local_file
        && size > FILES_DIFF_MAX_BYTES
    {
        let sample = scans
            .run(move || read_head_bytes(&real_path))
            .await
            .ok_or_else(|| FilesError::internal_error("Failed to sniff file."))??;
        let classified = classify_file_bytes(&sample, size);
        let is_binary = classified.kind != FilesFileKind::Text;
        return Ok(LocalFileDiffResult {
            meta: build_diff_meta(
                root_handle,
                checked,
                fallback_status,
                0,
                0,
                is_binary,
                !is_binary,
                false,
                revision,
            ),
            hunks: Vec::new(),
        });
    }

    // Case 4: Tracked / staged / deleted / unchanged file -> run hardened `git diff` against HEAD.
    let (oversized_raw, diff_stdout) =
        run_hardened_file_diff(&root.root_path, checked, deadline, cancel).await?;
    if oversized_raw {
        let status = if fallback_status == FilesDiffStatus::Unchanged {
            FilesDiffStatus::Modified
        } else {
            fallback_status
        };
        return Ok(LocalFileDiffResult {
            meta: build_diff_meta(
                root_handle,
                checked,
                status,
                0,
                0,
                false,
                true,
                false,
                revision,
            ),
            hunks: Vec::new(),
        });
    }

    let parsed = parse_unified_diff(&diff_stdout);
    let resolved_status = status_entry
        .as_ref()
        .map(|e| map_change_status_to_diff(e.status))
        .or(parsed.detected_status)
        .unwrap_or(if !parsed.hunks.is_empty() || parsed.binary {
            FilesDiffStatus::Modified
        } else {
            FilesDiffStatus::Unchanged
        });

    if parsed.binary {
        return Ok(LocalFileDiffResult {
            meta: build_diff_meta(
                root_handle,
                checked,
                resolved_status,
                0,
                0,
                true,
                false,
                false,
                revision,
            ),
            hunks: Vec::new(),
        });
    }

    let too_large = (resolved_status == FilesDiffStatus::Deleted
        && estimate_removed_bytes(&parsed.hunks) > FILES_DIFF_MAX_BYTES)
        || parsed.hunks.len() > FILES_DIFF_MAX_HUNKS
        || estimate_hunks_payload_bytes(&parsed.hunks) > FILES_DIFF_MAX_PAYLOAD_BYTES;
    if too_large {
        return Ok(LocalFileDiffResult {
            meta: build_diff_meta(
                root_handle,
                checked,
                resolved_status,
                0,
                0,
                false,
                true,
                false,
                revision,
            ),
            hunks: Vec::new(),
        });
    }

    Ok(LocalFileDiffResult {
        meta: build_diff_meta(
            root_handle,
            checked,
            resolved_status,
            parsed.added,
            parsed.removed,
            false,
            false,
            false,
            revision,
        ),
        hunks: parsed.hunks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_unified_diff_hunks_line_numbers_and_binary_markers() {
        let raw = "\
diff --git a/src/lib.rs b/src/lib.rs
index 111..222 100644
--- a/src/lib.rs
+++ b/src/lib.rs
@@ -1,3 +1,4 @@ fn main()
 fn main() {
-    old();
+    new_one();
+    new_two();
 }
\\ No newline at end of file
";
        let parsed = parse_unified_diff(raw);
        assert!(!parsed.binary);
        assert_eq!(parsed.added, 2);
        assert_eq!(parsed.removed, 1);
        assert_eq!(parsed.hunks.len(), 1);
        let h = &parsed.hunks[0];
        assert_eq!(h.old_start, 1);
        assert_eq!(h.old_lines, 3);
        assert_eq!(h.new_start, 1);
        assert_eq!(h.new_lines, 4);
        assert_eq!(h.lines.len(), 5);
        assert_eq!(h.lines[0].kind, FilesDiffLineKind::Context as i32);
        assert_eq!(h.lines[0].old_line, 1);
        assert_eq!(h.lines[0].new_line, 1);
        assert_eq!(h.lines[1].kind, FilesDiffLineKind::Remove as i32);
        assert_eq!(h.lines[1].old_line, 2);
        assert!(!h.lines[1].has_new_line);
        assert_eq!(h.lines[2].kind, FilesDiffLineKind::Add as i32);
        assert!(!h.lines[2].has_old_line);
        assert_eq!(h.lines[2].new_line, 2);
        assert_eq!(h.lines[3].new_line, 3);
        assert_eq!(h.lines[4].old_line, 3);
        assert_eq!(h.lines[4].new_line, 4);

        let bin = parse_unified_diff("Binary files a/img.png and b/img.png differ\n");
        assert!(bin.binary);
        assert_eq!(bin.hunks, Vec::<FilesDiffHunk>::new());
    }

    #[test]
    fn synthesizes_untracked_text_diff_with_crlf_normalization() {
        let syn = synthesize_untracked_diff("line1\r\nline2\r\n");
        assert_eq!(syn.added, 2);
        assert_eq!(syn.removed, 0);
        assert_eq!(syn.hunks.len(), 1);
        assert_eq!(syn.hunks[0].header, "@@ -0,0 +1,2 @@");
        assert_eq!(syn.hunks[0].lines[0].new_line, 1);
        assert_eq!(syn.hunks[0].lines[0].text, "line1");
        assert_eq!(syn.hunks[0].lines[1].new_line, 2);
        assert_eq!(syn.hunks[0].lines[1].text, "line2");
    }
}
