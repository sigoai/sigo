//! Local filesystem + hardened read-only Git source for Files (ADR-0038, SIGO-420, SIGO-421).

use crate::RootHandle;
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use sigo_host_core::git_support::{GitRunOutcome, run_readonly_git_full};
use sigo_protocol::files::v1::{
    FilesDirEntry, FilesEntryKind, FilesFileKind, FilesFileReadMeta, FilesFileReadPurpose,
    FilesRootKind,
};
use tokio::sync::{mpsc, watch};
use tokio_util::task::TaskTracker;

use crate::classification::{
    FILES_CHUNK_BYTES, FILES_TEXT_MAX_BYTES, FILES_TEXT_MAX_LINES, byte_prefix,
    classify_file_bytes, count_text_lines,
};
use crate::error::FilesError;
use crate::paths::{is_inside_root, is_sensitive_file_path, validate_relative_path};

/// Maximum directory entries returned per `dir.list` response (ADR-0038).
pub(crate) const FILES_DIR_LIST_MAX_ENTRIES: usize = 5_000;
/// Maximum single-child directory chain depth compacted on the server (ADR-0038).
pub(crate) const FILES_DIR_LIST_MAX_CHAIN_DEPTH: usize = 10;
/// Sniff window for magic-byte / NUL classification.
const SNIFF_BYTES: usize = 8 * 1024;
/// Hard memory ceiling when collecting the first 2,000 lines of a > 512 KiB text file.
const OVERSIZED_PREVIEW_MAX_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct ResolvedLocalRoot {
    pub root_path: PathBuf,
    pub name: String,
    pub kind: FilesRootKind,
    pub branch: Option<String>,
}

#[derive(Debug, Clone)]
pub struct LocalDirListResult {
    pub entries: Vec<FilesDirEntry>,
    pub truncated: bool,
}

pub enum LocalFileBody {
    Empty,
    Buffered(Vec<u8>),
    Stream {
        rx: mpsc::Receiver<Result<Vec<u8>, FilesError>>,
        cancel_tx: watch::Sender<bool>,
    },
}

pub struct LocalFileReadPrepared {
    pub meta: FilesFileReadMeta,
    pub partial: bool,
    pub body: LocalFileBody,
}

fn map_io_error(err: &io::Error, dir_context: bool) -> FilesError {
    match err.kind() {
        io::ErrorKind::NotFound => FilesError::not_found(if dir_context {
            "Path not found."
        } else {
            "File not found."
        }),
        io::ErrorKind::NotADirectory => FilesError::not_directory("Path is not a directory."),
        io::ErrorKind::IsADirectory => FilesError::not_file("Path is a directory."),
        io::ErrorKind::PermissionDenied => FilesError::unavailable("Permission denied."),
        _ => FilesError::internal_error(err.to_string()),
    }
}

fn check_cancelled(cancel: &watch::Receiver<bool>) -> Result<(), FilesError> {
    if *cancel.borrow() {
        return Err(FilesError::cancelled());
    }
    Ok(())
}

/// Runs a hardened read-only Git command with `kill_on_drop(true)` and optional stdin.
pub(crate) async fn run_readonly_git(
    args: &[&str],
    cwd: &Path,
    stdin_bytes: Option<&[u8]>,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Option<Vec<u8>>, FilesError> {
    match run_readonly_git_full(args, cwd, stdin_bytes, 8 * 1024 * 1024, timeout, cancel).await {
        GitRunOutcome::Success { stdout, .. } => Ok(Some(stdout)),
        GitRunOutcome::Timeout => Err(FilesError::timeout("Git operation timed out.")),
        GitRunOutcome::Cancelled => Err(FilesError::cancelled()),
        GitRunOutcome::Failed { .. }
        | GitRunOutcome::MaxBufferExceeded
        | GitRunOutcome::SpawnFailed => Ok(None),
    }
}

/// Canonical Files root rule shared by Files and Scratch: canonical working directory, hardened
/// `git rev-parse --show-toplevel` when inside a repository, else that canonical directory.
#[derive(Debug, Clone)]
pub(crate) struct ResolvedLocalRootPath {
    pub root_path: PathBuf,
    pub name: String,
    pub kind: FilesRootKind,
}

/// Resolves the canonical Files root path for `cwd` without reading extra Git metadata.
pub(crate) async fn resolve_local_root_path(
    cwd: &str,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> Result<ResolvedLocalRootPath, FilesError> {
    let resolved = sigo_host_core::resolve_local_root_path(cwd, timeout, cancel)
        .await
        .map_err(|err| match err.kind() {
            io::ErrorKind::Interrupted => FilesError::cancelled(),
            io::ErrorKind::TimedOut => FilesError::timeout("Git operation timed out."),
            _ => map_io_error(&err, true),
        })?
        .ok_or_else(|| FilesError::not_directory("Working directory is not a directory."))?;
    Ok(ResolvedLocalRootPath {
        root_path: resolved.root_path,
        name: resolved.name,
        kind: if resolved.is_git {
            FilesRootKind::Git
        } else {
            FilesRootKind::Directory
        },
    })
}

/// Resolves a local working directory into its enclosing Git worktree root (or plain directory).
pub(crate) async fn resolve_local_root(
    cwd: &str,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> Result<ResolvedLocalRoot, FilesError> {
    let resolved = resolve_local_root_path(cwd, timeout, cancel).await?;
    let branch = if resolved.kind == FilesRootKind::Git {
        match run_readonly_git(
            &["symbolic-ref", "--quiet", "--short", "HEAD"],
            &resolved.root_path,
            None,
            timeout,
            cancel,
        )
        .await?
        {
            Some(out) => {
                let s = String::from_utf8_lossy(&out).trim().to_owned();
                (!s.is_empty()).then_some(s)
            }
            None => None,
        }
    } else {
        None
    };
    Ok(ResolvedLocalRoot {
        root_path: resolved.root_path,
        name: resolved.name,
        kind: resolved.kind,
        branch,
    })
}

#[derive(Debug, Clone)]
struct RawDirEntry {
    name: String,
    rel_path: String,
    kind: FilesEntryKind,
}

fn compare_raw_entries(left: &RawDirEntry, right: &RawDirEntry) -> std::cmp::Ordering {
    let left_dir = u8::from(left.kind != FilesEntryKind::Dir);
    let right_dir = u8::from(right.kind != FilesEntryKind::Dir);
    left_dir
        .cmp(&right_dir)
        .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
        .then_with(|| left.name.cmp(&right.name))
}

fn compact_single_child_chain_sync(
    root_real: &Path,
    parent_rel: &str,
    first_name: &str,
    max_depth: usize,
    cancel: &watch::Receiver<bool>,
) -> Result<(String, String, Vec<String>), FilesError> {
    let mut segments = vec![first_name.to_owned()];
    let mut current_rel = if parent_rel.is_empty() {
        first_name.to_owned()
    } else {
        format!("{parent_rel}/{first_name}")
    };

    while segments.len() < max_depth {
        check_cancelled(cancel)?;
        let current_abs = root_real.join(&current_rel);
        let Ok(current_real) = fs::canonicalize(&current_abs) else {
            break;
        };
        if !is_inside_root(root_real, &current_real) {
            break;
        }
        let Ok(read_dir) = fs::read_dir(&current_real) else {
            break;
        };
        let mut sole_child: Option<(String, bool)> = None;
        let mut multiple = false;
        for entry_res in read_dir {
            check_cancelled(cancel)?;
            let Ok(entry) = entry_res else {
                continue;
            };
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == ".git" {
                continue;
            }
            if sole_child.is_some() {
                multiple = true;
                break;
            }
            let is_real_dir = entry
                .file_type()
                .is_ok_and(|ft| ft.is_dir() && !ft.is_symlink());
            sole_child = Some((name, is_real_dir));
        }
        let Some((child_name, true)) = sole_child else {
            break;
        };
        if multiple {
            break;
        }
        let next_rel = format!("{current_rel}/{child_name}");
        let next_abs = root_real.join(&next_rel);
        let Ok(next_real) = fs::canonicalize(&next_abs) else {
            break;
        };
        if !is_inside_root(root_real, &next_real) {
            break;
        }
        segments.push(child_name);
        current_rel = next_rel;
    }

    if segments.len() > 1 {
        let name = segments.join("/");
        Ok((name, current_rel, segments))
    } else {
        Ok((first_name.to_owned(), current_rel, Vec::new()))
    }
}

/// Lists a directory inside `root`, enforcing symlink/realpath confinement, `.git` exclusion,
/// Git ignore marking, and single-child folder chain compaction (up to 10 levels).
pub(crate) async fn list_local_dir(
    scans: &crate::scans::Scans,
    root: &ResolvedLocalRoot,
    relative_path: &str,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> Result<LocalDirListResult, FilesError> {
    check_cancelled(cancel)?;
    let checked = validate_relative_path(relative_path).map_err(FilesError::invalid_path)?;
    let root_real = root.root_path.clone();
    let rel_owned = checked.to_owned();
    let cancel_blocking = cancel.clone();

    let (bounded, truncated) = scans
        .run(move || -> Result<(Vec<RawDirEntry>, bool), FilesError> {
            check_cancelled(&cancel_blocking)?;
            let candidate = if rel_owned.is_empty() {
                root_real.clone()
            } else {
                root_real.join(&rel_owned)
            };
            if !is_inside_root(&root_real, &candidate) {
                return Err(FilesError::outside_root(
                    "Target path escapes the Files root.",
                ));
            }
            let _lstat = fs::symlink_metadata(&candidate).map_err(|e| map_io_error(&e, true))?;
            let real_target = fs::canonicalize(&candidate).map_err(|e| map_io_error(&e, true))?;
            if !is_inside_root(&root_real, &real_target) {
                return Err(FilesError::outside_root(
                    "Target realpath escapes the Files root.",
                ));
            }
            let meta = fs::metadata(&real_target).map_err(|e| map_io_error(&e, true))?;
            if !meta.is_dir() {
                return Err(FilesError::not_directory("Target path is not a directory."));
            }

            let mut raw = Vec::new();
            let mut truncated = false;
            let read_dir = fs::read_dir(&real_target).map_err(|e| map_io_error(&e, true))?;
            for entry_res in read_dir {
                check_cancelled(&cancel_blocking)?;
                let entry = entry_res.map_err(|e| map_io_error(&e, true))?;
                let name = entry.file_name().to_string_lossy().into_owned();
                if name == ".git" {
                    continue;
                }
                let ft = entry.file_type().map_err(|e| map_io_error(&e, true))?;
                let kind = if ft.is_symlink() {
                    FilesEntryKind::Symlink
                } else if ft.is_dir() {
                    FilesEntryKind::Dir
                } else {
                    FilesEntryKind::File
                };
                let rel_path = if rel_owned.is_empty() {
                    name.clone()
                } else {
                    format!("{rel_owned}/{name}")
                };
                raw.push(RawDirEntry {
                    name,
                    rel_path,
                    kind,
                });
                if raw.len() > FILES_DIR_LIST_MAX_ENTRIES {
                    truncated = true;
                    break;
                }
            }
            if truncated {
                raw.truncate(FILES_DIR_LIST_MAX_ENTRIES);
            }
            raw.sort_by(compare_raw_entries);
            Ok((raw, truncated))
        })
        .await
        .ok_or_else(|| FilesError::internal_error("Failed to list directory."))??;

    let ignored: HashSet<String> = if root.kind == FilesRootKind::Git && !bounded.is_empty() {
        let mut stdin = Vec::new();
        for item in &bounded {
            stdin.extend_from_slice(item.rel_path.as_bytes());
            stdin.push(0);
        }
        match run_readonly_git(
            &["check-ignore", "-z", "--stdin"],
            &root.root_path,
            Some(&stdin),
            timeout,
            cancel,
        )
        .await?
        {
            Some(stdout) => stdout
                .split(|&b| b == 0)
                .filter(|s| !s.is_empty())
                .map(|s| String::from_utf8_lossy(s).into_owned())
                .collect(),
            None => HashSet::new(),
        }
    } else {
        HashSet::new()
    };

    let root_real = root.root_path.clone();
    let parent_rel = checked.to_owned();
    let cancel_compact = cancel.clone();
    let entries = scans
        .run(move || -> Result<Vec<FilesDirEntry>, FilesError> {
            let mut out = Vec::with_capacity(bounded.len());
            for item in bounded {
                check_cancelled(&cancel_compact)?;
                let is_ignored = ignored.contains(&item.rel_path);
                if item.kind == FilesEntryKind::Dir && !is_ignored {
                    let (name, path, chain) = compact_single_child_chain_sync(
                        &root_real,
                        &parent_rel,
                        &item.name,
                        FILES_DIR_LIST_MAX_CHAIN_DEPTH,
                        &cancel_compact,
                    )?;
                    out.push(FilesDirEntry {
                        name,
                        path,
                        kind: FilesEntryKind::Dir as i32,
                        chain,
                        size: 0,
                        has_size: false,
                        ignored: false,
                        has_ignored: false,
                    });
                } else {
                    out.push(FilesDirEntry {
                        name: item.name,
                        path: item.rel_path,
                        kind: item.kind as i32,
                        chain: Vec::new(),
                        size: 0,
                        has_size: false,
                        ignored: is_ignored,
                        has_ignored: is_ignored,
                    });
                }
            }
            Ok(out)
        })
        .await
        .ok_or_else(|| FilesError::internal_error("Failed to compact directory entries."))??;

    Ok(LocalDirListResult { entries, truncated })
}

/// Reads at most `max` bytes into `buf`, returning the filled prefix (empty at end of file).
fn read_at_most<'b>(reader: &mut impl Read, buf: &'b mut [u8], max: usize) -> io::Result<&'b [u8]> {
    let n = reader.by_ref().take(max as u64).read(buf)?;
    buf.get(..n)
        .ok_or_else(|| io::Error::other("read reported more bytes than the buffer holds"))
}

fn read_up_to_sync(
    file: &mut File,
    limit: usize,
    cancel: &watch::Receiver<bool>,
) -> Result<Vec<u8>, FilesError> {
    if limit == 0 {
        return Ok(Vec::new());
    }
    let mut out = Vec::with_capacity(limit.min(FILES_CHUNK_BYTES));
    let mut buf = vec![0u8; FILES_CHUNK_BYTES];
    let mut remaining = limit;
    while remaining > 0 {
        check_cancelled(cancel)?;
        let chunk = read_at_most(file, &mut buf, remaining).map_err(|e| map_io_error(&e, false))?;
        if chunk.is_empty() {
            break;
        }
        out.extend_from_slice(chunk);
        remaining = remaining.saturating_sub(chunk.len());
    }
    Ok(out)
}

fn read_oversized_text_preview_sync(
    file: &mut File,
    max_lines: u64,
    cancel: &watch::Receiver<bool>,
) -> Result<(Vec<u8>, u64, u64), FilesError> {
    let mut read_buf = vec![0u8; FILES_CHUNK_BYTES];
    let mut preview = Vec::new();
    let mut collecting = true;
    let mut preview_newlines = 0u64;
    let mut total_newlines = 0u64;
    let mut total_bytes = 0u64;
    let mut last_byte: Option<u8> = None;

    loop {
        check_cancelled(cancel)?;
        let chunk = read_at_most(file, &mut read_buf, FILES_CHUNK_BYTES)
            .map_err(|e| map_io_error(&e, false))?;
        if chunk.is_empty() {
            break;
        }
        total_bytes = total_bytes.saturating_add(chunk.len() as u64);
        last_byte = chunk.last().copied();

        let was_collecting = collecting;
        let mut slice_end = chunk.len();
        for (i, &b) in chunk.iter().enumerate() {
            if b == b'\n' {
                total_newlines = total_newlines.saturating_add(1);
                if collecting {
                    preview_newlines = preview_newlines.saturating_add(1);
                    if preview_newlines == max_lines {
                        slice_end = i.saturating_add(1);
                        collecting = false;
                    }
                }
            }
        }
        if was_collecting {
            let remaining_budget = OVERSIZED_PREVIEW_MAX_BYTES.saturating_sub(preview.len());
            if remaining_budget > 0 {
                let take = slice_end.min(remaining_budget);
                if take > 0 {
                    preview.extend_from_slice(byte_prefix(chunk, take));
                }
                if take < slice_end {
                    collecting = false;
                }
            } else {
                collecting = false;
            }
        }
    }

    let line_count = count_text_lines(&preview);
    let total_line_count = if total_bytes == 0 {
        0
    } else if last_byte == Some(b'\n') {
        total_newlines
    } else {
        total_newlines.saturating_add(1)
    };
    Ok((preview, line_count, total_line_count))
}

struct StreamReader {
    stop: tokio_util::sync::CancellationToken,
    thread: Option<std::thread::JoinHandle<()>>,
}
impl Drop for StreamReader {
    fn drop(&mut self) {
        self.stop.cancel();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
type FileStream = (
    mpsc::Receiver<Result<Vec<u8>, FilesError>>,
    watch::Sender<bool>,
);

fn spawn_streaming_file_reader(
    scans: &crate::scans::Scans,
    path: PathBuf,
    limit: u64,
    mut parent_cancel: watch::Receiver<bool>,
    tasks: &TaskTracker,
) -> Result<FileStream, FilesError> {
    // Every reader owns its thread so a slow client cannot stall directory scans or another
    // stream. The four slots bound buffered data to 256 KiB. Cancellation also interrupts a
    // send waiting for space, even if the receiver is still alive.
    let slot = scans.stream_slot()?;
    let (tx, rx) = mpsc::channel(4);
    let (cancel_tx, mut cancel_rx) = watch::channel(false);
    let (done, finished) = tokio::sync::oneshot::channel::<()>();
    let runtime = tokio::runtime::Handle::current();
    let stop = tokio_util::sync::CancellationToken::new();
    let stopping = stop.clone();
    #[expect(
        clippy::disallowed_methods,
        reason = "the tracked stream owns and joins its reader"
    )]
    let thread = std::thread::Builder::new()
        .name("sigo-file-reader".into())
        .spawn(move || {
            let _slot = slot;
            let _done = done;
            let mut send = |chunk| {
                runtime.block_on(async {
                    tokio::select! {
                        biased;
                        () = stopping.cancelled() => false,
                        _ = parent_cancel.wait_for(|cancelled| *cancelled) => false,
                        _ = cancel_rx.wait_for(|cancelled| *cancelled) => false,
                        result = tx.send(chunk) => result.is_ok(),
                    }
                })
            };
            let mut file = match File::open(&path) {
                Ok(f) => f,
                Err(err) => {
                    send(Err(map_io_error(&err, false)));
                    return;
                }
            };
            let mut sent = 0u64;
            let mut buf = vec![0u8; FILES_CHUNK_BYTES];
            while sent < limit {
                let to_read = usize::try_from(limit.saturating_sub(sent))
                    .map_or(FILES_CHUNK_BYTES, |left| left.min(FILES_CHUNK_BYTES));
                match read_at_most(&mut file, &mut buf, to_read) {
                    Ok([]) => break,
                    Ok(chunk) => {
                        sent = sent.saturating_add(chunk.len() as u64);
                        if !send(Ok(chunk.to_vec())) {
                            return;
                        }
                    }
                    Err(err) => {
                        send(Err(map_io_error(&err, false)));
                        return;
                    }
                }
            }
        })
        .map_err(|_| FilesError::internal_error("Failed to start file reader."))?;

    let reader = StreamReader {
        stop,
        thread: Some(thread),
    };
    tasks.spawn(async move {
        let _ = finished.await;
        drop(reader);
    });
    Ok((rx, cancel_tx))
}

/// Inspects, classifies, and prepares a local file read (enforcing path safety, realpath
/// confinement, sensitive-file prefetch denial, binary metadata-only, oversized text truncation,
/// and bounded 64 KiB chunked streaming).
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub(crate) async fn prepare_local_file_read(
    scans: &crate::scans::Scans,
    root: &ResolvedLocalRoot,
    root_handle: &RootHandle,
    revision: u64,
    relative_path: &str,
    max_bytes: Option<u64>,
    purpose: FilesFileReadPurpose,
    tasks: &TaskTracker,
    cancel: &watch::Receiver<bool>,
) -> Result<LocalFileReadPrepared, FilesError> {
    enum PreparedSync {
        Empty(FilesFileReadMeta, bool),
        Buffered(FilesFileReadMeta, bool, Vec<u8>),
        Stream(FilesFileReadMeta, bool, PathBuf, u64),
    }

    check_cancelled(cancel)?;
    let checked = validate_relative_path(relative_path).map_err(FilesError::invalid_path)?;
    if checked.is_empty() {
        return Err(FilesError::not_file("Path is a directory."));
    }
    let sensitive = is_sensitive_file_path(checked);
    if purpose == FilesFileReadPurpose::Prefetch && sensitive {
        return Err(FilesError::sensitive_prefetch_denied());
    }

    let root_real = root.root_path.clone();
    let rel_owned = checked.to_owned();
    let root_handle_owned = root_handle.as_str().to_owned();
    let cancel_blocking = cancel.clone();
    let read_tasks = tasks.clone();

    let sync_result = scans
        .run(move || -> Result<PreparedSync, FilesError> {
            check_cancelled(&cancel_blocking)?;
            let candidate = root_real.join(&rel_owned);
            if !is_inside_root(&root_real, &candidate) {
                return Err(FilesError::outside_root(
                    "Target path escapes the Files root.",
                ));
            }
            let _lstat = fs::symlink_metadata(&candidate).map_err(|e| map_io_error(&e, false))?;
            let real_target = fs::canonicalize(&candidate).map_err(|e| map_io_error(&e, false))?;
            if !is_inside_root(&root_real, &real_target) {
                return Err(FilesError::outside_root(
                    "Target realpath escapes the Files root.",
                ));
            }
            let info = fs::metadata(&real_target).map_err(|e| map_io_error(&e, false))?;
            if info.is_dir() {
                return Err(FilesError::not_file("Path is a directory."));
            }
            if !info.is_file() {
                return Err(FilesError::not_file("Path is not a regular file."));
            }

            let size = info.len();
            let mtime_ms = info
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));

            if size == 0 {
                return Ok(PreparedSync::Empty(
                    FilesFileReadMeta {
                        root: root_handle_owned,
                        path: rel_owned,
                        size: 0,
                        kind: FilesFileKind::Text as i32,
                        mime: "text/plain".to_owned(),
                        line_count: 0,
                        has_line_count: true,
                        total_line_count: 0,
                        has_total_line_count: true,
                        truncated: false,
                        git_state: String::new(),
                        revision,
                        mtime_ms,
                        sensitive,
                    },
                    false,
                ));
            }

            let mut file = File::open(&real_target).map_err(|e| map_io_error(&e, false))?;
            check_cancelled(&cancel_blocking)?;

            let sniff_size =
                usize::try_from(size).map_or(SNIFF_BYTES, |size| size.min(SNIFF_BYTES));
            let mut sniff_buf = Vec::with_capacity(sniff_size);
            (&mut file)
                .take(sniff_size as u64)
                .read_to_end(&mut sniff_buf)
                .map_err(|e| map_io_error(&e, false))?;
            let classified = classify_file_bytes(&sniff_buf, size);
            check_cancelled(&cancel_blocking)?;

            if classified.kind == FilesFileKind::Binary {
                return Ok(PreparedSync::Empty(
                    FilesFileReadMeta {
                        root: root_handle_owned,
                        path: rel_owned,
                        size,
                        kind: FilesFileKind::Binary as i32,
                        mime: classified.mime.to_owned(),
                        line_count: 0,
                        has_line_count: false,
                        total_line_count: 0,
                        has_total_line_count: false,
                        truncated: false,
                        git_state: String::new(),
                        revision,
                        mtime_ms,
                        sensitive,
                    },
                    false,
                ));
            }

            if classified.kind == FilesFileKind::Image {
                let limit = max_bytes.map_or(size, |m| size.min(m));
                let partial = max_bytes.is_some_and(|m| m < size);
                return Ok(PreparedSync::Stream(
                    FilesFileReadMeta {
                        root: root_handle_owned,
                        path: rel_owned,
                        size,
                        kind: FilesFileKind::Image as i32,
                        mime: classified.mime.to_owned(),
                        line_count: 0,
                        has_line_count: false,
                        total_line_count: 0,
                        has_total_line_count: false,
                        truncated: false,
                        git_state: String::new(),
                        revision,
                        mtime_ms,
                        sensitive,
                    },
                    partial,
                    real_target,
                    limit,
                ));
            }

            // Rewind to read text cleanly from offset 0.
            drop(file);
            let mut file = File::open(&real_target).map_err(|e| map_io_error(&e, false))?;

            if size <= FILES_TEXT_MAX_BYTES {
                let limit =
                    usize::try_from(max_bytes.map_or(size, |m| size.min(m))).unwrap_or(usize::MAX);
                let partial = max_bytes.is_some_and(|m| m < size);
                let content = read_up_to_sync(&mut file, limit, &cancel_blocking)?;
                let lines = count_text_lines(&content);
                return Ok(PreparedSync::Buffered(
                    FilesFileReadMeta {
                        root: root_handle_owned,
                        path: rel_owned,
                        size,
                        kind: FilesFileKind::Text as i32,
                        mime: classified.mime.to_owned(),
                        line_count: lines,
                        has_line_count: true,
                        total_line_count: if partial { 0 } else { lines },
                        has_total_line_count: !partial,
                        truncated: false,
                        git_state: String::new(),
                        revision,
                        mtime_ms,
                        sensitive,
                    },
                    partial,
                    content,
                ));
            }

            if purpose == FilesFileReadPurpose::Prefetch
                && let Some(max_b) = max_bytes
            {
                let limit = usize::try_from(size.min(max_b)).unwrap_or(usize::MAX);
                let content = read_up_to_sync(&mut file, limit, &cancel_blocking)?;
                let lines = count_text_lines(&content);
                return Ok(PreparedSync::Buffered(
                    FilesFileReadMeta {
                        root: root_handle_owned,
                        path: rel_owned,
                        size,
                        kind: FilesFileKind::Text as i32,
                        mime: classified.mime.to_owned(),
                        line_count: lines,
                        has_line_count: true,
                        total_line_count: 0,
                        has_total_line_count: false,
                        truncated: true,
                        git_state: String::new(),
                        revision,
                        mtime_ms,
                        sensitive,
                    },
                    true,
                    content,
                ));
            }

            let (preview, line_count, total_line_count) = read_oversized_text_preview_sync(
                &mut file,
                FILES_TEXT_MAX_LINES,
                &cancel_blocking,
            )?;
            Ok(PreparedSync::Buffered(
                FilesFileReadMeta {
                    root: root_handle_owned,
                    path: rel_owned,
                    size,
                    kind: FilesFileKind::Text as i32,
                    mime: classified.mime.to_owned(),
                    line_count,
                    has_line_count: true,
                    total_line_count,
                    has_total_line_count: true,
                    truncated: true,
                    git_state: String::new(),
                    revision,
                    mtime_ms,
                    sensitive,
                },
                false,
                preview,
            ))
        })
        .await
        .ok_or_else(|| FilesError::internal_error("Failed to read file."))??;

    Ok(match sync_result {
        PreparedSync::Empty(meta, partial) => LocalFileReadPrepared {
            meta,
            partial,
            body: LocalFileBody::Empty,
        },
        PreparedSync::Buffered(meta, partial, bytes) => LocalFileReadPrepared {
            meta,
            partial,
            body: if bytes.is_empty() {
                LocalFileBody::Empty
            } else {
                LocalFileBody::Buffered(bytes)
            },
        },
        PreparedSync::Stream(meta, partial, path, limit) => {
            if limit == 0 {
                LocalFileReadPrepared {
                    meta,
                    partial,
                    body: LocalFileBody::Empty,
                }
            } else {
                let (rx, cancel_tx) =
                    spawn_streaming_file_reader(scans, path, limit, cancel.clone(), &read_tasks)?;
                LocalFileReadPrepared {
                    meta,
                    partial,
                    body: LocalFileBody::Stream { rx, cancel_tx },
                }
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use std::process::Command as StdCommand;

    use uuid::Uuid;

    use super::*;

    fn temp_dir(prefix: &str) -> PathBuf {
        let dir = PathBuf::from("/tmp").join(format!("{prefix}-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn cancelling_a_stalled_stream_releases_the_reader_before_the_receiver_drops() {
        let path = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let bytes = 8 * FILES_CHUNK_BYTES;
        fs::write(&path, vec![0; bytes]).unwrap();
        let tasks = TaskTracker::new();
        let (parent, cancel) = watch::channel(false);
        let (rx, _stream) = spawn_streaming_file_reader(
            &crate::scans::Scans::default(),
            path.clone(),
            bytes as u64,
            cancel,
            &tasks,
        )
        .unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            while rx.len() < 4 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        parent.send_replace(true);
        tasks.close();
        tokio::time::timeout(Duration::from_secs(2), tasks.wait())
            .await
            .unwrap();
        assert_eq!(rx.len(), 4);
        fs::remove_file(path).unwrap();
    }

    #[tokio::test]
    async fn lists_git_repo_compacts_chains_marks_ignored_and_blocks_outside_symlink() {
        let base = temp_dir("sigo-files-local");
        let repo = base.join("repo");
        let outside = base.join("outside");
        fs::create_dir_all(repo.join("apps/web/src")).unwrap();
        fs::create_dir_all(repo.join("ignored-dir")).unwrap();
        fs::create_dir_all(repo.join("links")).unwrap();
        fs::create_dir_all(&outside).unwrap();

        fs::write(repo.join("apps/web/src/index.ts"), "export const x = 1;\n").unwrap();
        fs::write(repo.join(".gitignore"), "ignored-dir/\nruntime.log\n").unwrap();
        fs::write(repo.join("ignored-dir/a.txt"), "ignored\n").unwrap();
        fs::write(repo.join("runtime.log"), "log\n").unwrap();
        fs::write(repo.join(".env"), "DEMO=1\n").unwrap();
        fs::write(outside.join("secret.txt"), "top secret\n").unwrap();

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.join("secret.txt"), repo.join("links/to-outside"))
                .unwrap();
            std::os::unix::fs::symlink(&outside, repo.join("links/outside-dir")).unwrap();
        }

        let status = StdCommand::new("git")
            .args(["init", "-q", "-b", "main"])
            .current_dir(&repo)
            .status()
            .unwrap();
        assert!(status.success());

        let (_tx, mut cancel) = watch::channel(false);
        let root = resolve_local_root(
            repo.join("apps/web/src").to_str().unwrap(),
            Duration::from_secs(5),
            &mut cancel,
        )
        .await
        .unwrap();
        assert_eq!(root.kind, FilesRootKind::Git);
        assert_eq!(root.name, "repo");
        assert_eq!(root.branch.as_deref(), Some("main"));

        let listed = list_local_dir(
            &crate::scans::Scans::default(),
            &root,
            "",
            Duration::from_secs(5),
            &mut cancel,
        )
        .await
        .unwrap();
        assert!(!listed.truncated);
        assert!(!listed.entries.iter().any(|e| e.name == ".git"));
        let compacted = listed
            .entries
            .iter()
            .find(|e| e.path == "apps/web/src")
            .expect("compacted chain");
        assert_eq!(compacted.name, "apps/web/src");
        assert_eq!(compacted.chain, vec!["apps", "web", "src"]);

        assert!(
            listed
                .entries
                .iter()
                .find(|e| e.path == "ignored-dir")
                .is_some_and(|e| e.ignored)
        );
        assert!(
            listed
                .entries
                .iter()
                .find(|e| e.path == "runtime.log")
                .is_some_and(|e| e.ignored)
        );
        assert!(listed.entries.iter().any(|e| e.path == ".env"));

        #[cfg(unix)]
        {
            let err = list_local_dir(
                &crate::scans::Scans::default(),
                &root,
                "links/outside-dir",
                Duration::from_secs(5),
                &mut cancel,
            )
            .await
            .unwrap_err();
            assert_eq!(err.code, "outside_root");

            let read_err = prepare_local_file_read(
                &crate::scans::Scans::default(),
                &root,
                &"h1".parse().unwrap(),
                1,
                "links/to-outside",
                None,
                FilesFileReadPurpose::Open,
                &TaskTracker::new(),
                &cancel,
            )
            .await
            .err()
            .expect("must reject outside symlink");
            assert_eq!(read_err.code, "outside_root");
        }

        // Sensitive prefetch denied, explicit open allowed.
        let prefetch_err = prepare_local_file_read(
            &crate::scans::Scans::default(),
            &root,
            &"h1".parse().unwrap(),
            1,
            ".env",
            Some(64 * 1024),
            FilesFileReadPurpose::Prefetch,
            &TaskTracker::new(),
            &cancel,
        )
        .await
        .err()
        .expect("must refuse sensitive prefetch");
        assert_eq!(prefetch_err.code, "sensitive_prefetch_denied");

        let open_env = prepare_local_file_read(
            &crate::scans::Scans::default(),
            &root,
            &"h1".parse().unwrap(),
            1,
            ".env",
            None,
            FilesFileReadPurpose::Open,
            &TaskTracker::new(),
            &cancel,
        )
        .await
        .unwrap();
        assert!(open_env.meta.sensitive);

        let _ = fs::remove_dir_all(&base);
    }
}
