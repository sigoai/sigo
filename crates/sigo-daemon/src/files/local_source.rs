//! Local filesystem + hardened read-only Git source for Files (ADR-0038, SIGO-420, SIGO-421).

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, UNIX_EPOCH};

use sigo_protocol::files::v1::{
    FilesDirEntry, FilesEntryKind, FilesFileKind, FilesFileReadMeta, FilesFileReadPurpose,
    FilesRootKind,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::{mpsc, watch};

use crate::files::FilesError;
use crate::files::classification::{
    FILES_CHUNK_BYTES, FILES_TEXT_MAX_BYTES, FILES_TEXT_MAX_LINES, classify_file_bytes,
    count_text_lines,
};
use crate::files::paths::{is_inside_root, is_sensitive_file_path, validate_relative_path};

/// Maximum directory entries returned per `dir.list` response (ADR-0038).
pub const FILES_DIR_LIST_MAX_ENTRIES: usize = 5_000;
/// Maximum single-child directory chain depth compacted on the server (ADR-0038).
pub const FILES_DIR_LIST_MAX_CHAIN_DEPTH: usize = 10;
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

fn map_io_error(err: io::Error, dir_context: bool) -> FilesError {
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

/// Detailed outcome from running a hardened read-only Git subprocess.
#[derive(Debug)]
pub enum GitRunOutcome {
    Success { stdout: Vec<u8>, stderr: Vec<u8> },
    Failed { stderr: Vec<u8> },
    MaxBufferExceeded,
    Timeout,
    Cancelled,
    SpawnFailed,
}

const STDERR_CAP_BYTES: usize = 64 * 1024;

async fn read_capped<R: tokio::io::AsyncRead + Unpin>(
    mut reader: R,
    max_bytes: usize,
) -> Result<(Vec<u8>, bool), io::Error> {
    let mut out = Vec::new();
    let mut buf = vec![0u8; 8192];
    loop {
        let n = reader.read(&mut buf).await?;
        if n == 0 {
            return Ok((out, false));
        }
        if out.len().saturating_add(n) > max_bytes {
            return Ok((out, true));
        }
        out.extend_from_slice(&buf[..n]);
    }
}

/// Runs a hardened read-only Git command with `kill_on_drop(true)`, bounded stdout/stderr,
/// explicit cancellation, and deadline enforcement.
pub async fn run_readonly_git_full(
    args: &[&str],
    cwd: &Path,
    stdin_bytes: Option<&[u8]>,
    max_stdout_bytes: usize,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> GitRunOutcome {
    run_local_git_full(
        args,
        cwd,
        stdin_bytes,
        max_stdout_bytes,
        timeout,
        cancel,
        false,
    )
    .await
}

pub(crate) async fn run_local_git_full(
    args: &[&str],
    cwd: &Path,
    stdin_bytes: Option<&[u8]>,
    max_stdout_bytes: usize,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
    committed_data_only: bool,
) -> GitRunOutcome {
    if *cancel.borrow() {
        return GitRunOutcome::Cancelled;
    }
    let mut cmd = Command::new("git");
    if committed_data_only {
        // Ignore inherited repository redirects and prevent lazy object fetches.
        cmd.env_clear();
        if let Some(path) = std::env::var_os("PATH") {
            cmd.env("PATH", path);
        }
        cmd.env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_ATTR_NOSYSTEM", "1")
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_ALLOW_PROTOCOL", "")
            .env("GIT_NO_REPLACE_OBJECTS", "1")
            .env("GIT_LITERAL_PATHSPECS", "1")
            .env("LC_ALL", "C");
    }
    cmd.args(args)
        .current_dir(cwd)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .stdin(if stdin_bytes.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(_) => return GitRunOutcome::SpawnFailed,
    };

    if let Some(bytes) = stdin_bytes
        && let Some(mut stdin) = child.stdin.take()
    {
        let owned = bytes.to_vec();
        tokio::spawn(async move {
            let _ = stdin.write_all(&owned).await;
            let _ = stdin.shutdown().await;
        });
    }

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let run_fut = async {
        let stdout_fut = async {
            match stdout_pipe {
                Some(pipe) => match read_capped(pipe, max_stdout_bytes).await {
                    Ok((_, true)) => Err(true),
                    Ok((buf, false)) => Ok(buf),
                    Err(_) => Err(false),
                },
                None => Ok(Vec::new()),
            }
        };
        let stderr_fut = async {
            match stderr_pipe {
                Some(pipe) => Ok(read_capped(pipe, STDERR_CAP_BYTES)
                    .await
                    .map(|(b, _)| b)
                    .unwrap_or_default()),
                None => Ok(Vec::new()),
            }
        };
        let (stdout, stderr) = match tokio::try_join!(stdout_fut, stderr_fut) {
            Ok(pair) => pair,
            Err(true) => {
                let _ = child.start_kill();
                let _ = child.wait().await;
                return GitRunOutcome::MaxBufferExceeded;
            }
            Err(false) => {
                let _ = child.start_kill();
                let _ = child.wait().await;
                return GitRunOutcome::SpawnFailed;
            }
        };
        match child.wait().await {
            Ok(status) if status.success() => GitRunOutcome::Success { stdout, stderr },
            Ok(_) => GitRunOutcome::Failed { stderr },
            Err(_) => GitRunOutcome::SpawnFailed,
        }
    };

    tokio::select! {
        res = tokio::time::timeout(timeout, run_fut) => match res {
            Ok(outcome) => outcome,
            Err(_) => GitRunOutcome::Timeout,
        },
        _ = cancel.wait_for(|&c| c) => GitRunOutcome::Cancelled,
    }
}

/// Runs a hardened read-only Git command with `kill_on_drop(true)` and optional stdin.
pub async fn run_readonly_git(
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

/// Resolves a local working directory into its enclosing Git worktree root (or plain directory).
pub async fn resolve_local_root(
    cwd: &str,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> Result<ResolvedLocalRoot, FilesError> {
    check_cancelled(cancel)?;
    let cwd_owned = cwd.to_owned();
    let real_cwd = tokio::task::spawn_blocking(move || -> Result<PathBuf, FilesError> {
        let real = fs::canonicalize(&cwd_owned).map_err(|e| map_io_error(e, true))?;
        let meta = fs::metadata(&real).map_err(|e| map_io_error(e, true))?;
        if !meta.is_dir() {
            return Err(FilesError::not_directory(
                "Working directory is not a directory.",
            ));
        }
        Ok(real)
    })
    .await
    .map_err(|_| FilesError::internal_error("Failed to inspect working directory."))??;

    if let Some(stdout) = run_readonly_git(
        &["rev-parse", "--show-toplevel"],
        &real_cwd,
        None,
        timeout,
        cancel,
    )
    .await?
    {
        let trimmed = String::from_utf8_lossy(&stdout).trim().to_owned();
        if !trimmed.is_empty() {
            let root_real = tokio::task::spawn_blocking(move || {
                fs::canonicalize(&trimmed).map_err(|e| map_io_error(e, true))
            })
            .await
            .map_err(|_| FilesError::internal_error("Failed to resolve Git repository root."))??;

            let branch = match run_readonly_git(
                &["symbolic-ref", "--quiet", "--short", "HEAD"],
                &root_real,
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
            };
            let name = root_real
                .file_name()
                .and_then(|n| n.to_str())
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| root_real.to_string_lossy().into_owned());
            return Ok(ResolvedLocalRoot {
                root_path: root_real,
                name,
                kind: FilesRootKind::Git,
                branch,
            });
        }
    }

    let name = real_cwd
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| real_cwd.to_string_lossy().into_owned());
    Ok(ResolvedLocalRoot {
        root_path: real_cwd,
        name,
        kind: FilesRootKind::Directory,
        branch: None,
    })
}

#[derive(Debug, Clone)]
struct RawDirEntry {
    name: String,
    rel_path: String,
    kind: FilesEntryKind,
}

fn compare_raw_entries(left: &RawDirEntry, right: &RawDirEntry) -> std::cmp::Ordering {
    let left_dir = if left.kind == FilesEntryKind::Dir {
        0u8
    } else {
        1u8
    };
    let right_dir = if right.kind == FilesEntryKind::Dir {
        0u8
    } else {
        1u8
    };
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
                .map(|ft| ft.is_dir() && !ft.is_symlink())
                .unwrap_or(false);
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
pub async fn list_local_dir(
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

    let (bounded, truncated) =
        tokio::task::spawn_blocking(move || -> Result<(Vec<RawDirEntry>, bool), FilesError> {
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
            let _lstat = fs::symlink_metadata(&candidate).map_err(|e| map_io_error(e, true))?;
            let real_target = fs::canonicalize(&candidate).map_err(|e| map_io_error(e, true))?;
            if !is_inside_root(&root_real, &real_target) {
                return Err(FilesError::outside_root(
                    "Target realpath escapes the Files root.",
                ));
            }
            let meta = fs::metadata(&real_target).map_err(|e| map_io_error(e, true))?;
            if !meta.is_dir() {
                return Err(FilesError::not_directory("Target path is not a directory."));
            }

            let mut raw = Vec::new();
            let mut truncated = false;
            let read_dir = fs::read_dir(&real_target).map_err(|e| map_io_error(e, true))?;
            for entry_res in read_dir {
                check_cancelled(&cancel_blocking)?;
                let entry = entry_res.map_err(|e| map_io_error(e, true))?;
                let name = entry.file_name().to_string_lossy().into_owned();
                if name == ".git" {
                    continue;
                }
                let ft = entry.file_type().map_err(|e| map_io_error(e, true))?;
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
        .map_err(|_| FilesError::internal_error("Failed to list directory."))??;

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
    let entries = tokio::task::spawn_blocking(move || -> Result<Vec<FilesDirEntry>, FilesError> {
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
    .map_err(|_| FilesError::internal_error("Failed to compact directory entries."))??;

    Ok(LocalDirListResult { entries, truncated })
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
        let to_read = remaining.min(buf.len());
        let n = file
            .read(&mut buf[..to_read])
            .map_err(|e| map_io_error(e, false))?;
        if n == 0 {
            break;
        }
        out.extend_from_slice(&buf[..n]);
        remaining -= n;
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
        let n = file
            .read(&mut read_buf)
            .map_err(|e| map_io_error(e, false))?;
        if n == 0 {
            break;
        }
        total_bytes += n as u64;
        last_byte = Some(read_buf[n - 1]);

        let was_collecting = collecting;
        let mut slice_end = n;
        for (i, &b) in read_buf[..n].iter().enumerate() {
            if b == b'\n' {
                total_newlines += 1;
                if collecting {
                    preview_newlines += 1;
                    if preview_newlines == max_lines {
                        slice_end = i + 1;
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
                    preview.extend_from_slice(&read_buf[..take]);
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
        total_newlines + 1
    };
    Ok((preview, line_count, total_line_count))
}

fn spawn_streaming_file_reader(
    path: PathBuf,
    limit: u64,
    parent_cancel: watch::Receiver<bool>,
) -> (
    mpsc::Receiver<Result<Vec<u8>, FilesError>>,
    watch::Sender<bool>,
) {
    // Bounded channel (4 * 64 KiB = 256 KiB max buffered) keeps peak memory well under budget.
    let (tx, rx) = mpsc::channel(4);
    let (cancel_tx, cancel_rx) = watch::channel(false);

    tokio::task::spawn_blocking(move || {
        let mut file = match File::open(&path) {
            Ok(f) => f,
            Err(err) => {
                let _ = tx.blocking_send(Err(map_io_error(err, false)));
                return;
            }
        };
        let mut sent = 0u64;
        let mut buf = vec![0u8; FILES_CHUNK_BYTES];
        while sent < limit {
            if *parent_cancel.borrow() || *cancel_rx.borrow() {
                return;
            }
            let to_read = ((limit - sent) as usize).min(FILES_CHUNK_BYTES);
            match file.read(&mut buf[..to_read]) {
                Ok(0) => break,
                Ok(n) => {
                    sent += n as u64;
                    if tx.blocking_send(Ok(buf[..n].to_vec())).is_err() {
                        return;
                    }
                }
                Err(err) => {
                    let _ = tx.blocking_send(Err(map_io_error(err, false)));
                    return;
                }
            }
        }
    });

    (rx, cancel_tx)
}

/// Inspects, classifies, and prepares a local file read (enforcing path safety, realpath
/// confinement, sensitive-file prefetch denial, binary metadata-only, oversized text truncation,
/// and bounded 64 KiB chunked streaming).
pub async fn prepare_local_file_read(
    root: &ResolvedLocalRoot,
    root_handle: &str,
    revision: u64,
    relative_path: &str,
    max_bytes: Option<u64>,
    purpose: FilesFileReadPurpose,
    cancel: &watch::Receiver<bool>,
) -> Result<LocalFileReadPrepared, FilesError> {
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
    let root_handle_owned = root_handle.to_owned();
    let cancel_blocking = cancel.clone();

    enum PreparedSync {
        Empty(FilesFileReadMeta, bool),
        Buffered(FilesFileReadMeta, bool, Vec<u8>),
        Stream(FilesFileReadMeta, bool, PathBuf, u64),
    }

    let sync_result = tokio::task::spawn_blocking(move || -> Result<PreparedSync, FilesError> {
        check_cancelled(&cancel_blocking)?;
        let candidate = root_real.join(&rel_owned);
        if !is_inside_root(&root_real, &candidate) {
            return Err(FilesError::outside_root(
                "Target path escapes the Files root.",
            ));
        }
        let _lstat = fs::symlink_metadata(&candidate).map_err(|e| map_io_error(e, false))?;
        let real_target = fs::canonicalize(&candidate).map_err(|e| map_io_error(e, false))?;
        if !is_inside_root(&root_real, &real_target) {
            return Err(FilesError::outside_root(
                "Target realpath escapes the Files root.",
            ));
        }
        let info = fs::metadata(&real_target).map_err(|e| map_io_error(e, false))?;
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
            .map_or(0, |d| d.as_millis() as i64);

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

        let mut file = File::open(&real_target).map_err(|e| map_io_error(e, false))?;
        check_cancelled(&cancel_blocking)?;

        let sniff_size = (size as usize).min(SNIFF_BYTES);
        let mut sniff_buf = vec![0u8; sniff_size];
        let mut sniff_read = 0usize;
        while sniff_read < sniff_size {
            let n = file
                .read(&mut sniff_buf[sniff_read..])
                .map_err(|e| map_io_error(e, false))?;
            if n == 0 {
                break;
            }
            sniff_read += n;
        }
        let classified = classify_file_bytes(&sniff_buf[..sniff_read], size);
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
        let mut file = File::open(&real_target).map_err(|e| map_io_error(e, false))?;

        if size <= FILES_TEXT_MAX_BYTES {
            let limit = max_bytes.map_or(size, |m| size.min(m)) as usize;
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
            let limit = size.min(max_b) as usize;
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

        let (preview, line_count, total_line_count) =
            read_oversized_text_preview_sync(&mut file, FILES_TEXT_MAX_LINES, &cancel_blocking)?;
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
    .map_err(|_| FilesError::internal_error("Failed to read file."))??;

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
                let (rx, cancel_tx) = spawn_streaming_file_reader(path, limit, cancel.clone());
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

        let listed = list_local_dir(&root, "", Duration::from_secs(5), &mut cancel)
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
                &root,
                "links/outside-dir",
                Duration::from_secs(5),
                &mut cancel,
            )
            .await
            .unwrap_err();
            assert_eq!(err.code, "outside_root");

            let read_err = prepare_local_file_read(
                &root,
                "h1",
                1,
                "links/to-outside",
                None,
                FilesFileReadPurpose::Open,
                &cancel,
            )
            .await
            .err()
            .expect("must reject outside symlink");
            assert_eq!(read_err.code, "outside_root");
        }

        // Sensitive prefetch denied, explicit open allowed.
        let prefetch_err = prepare_local_file_read(
            &root,
            "h1",
            1,
            ".env",
            Some(64 * 1024),
            FilesFileReadPurpose::Prefetch,
            &cancel,
        )
        .await
        .err()
        .expect("must refuse sensitive prefetch");
        assert_eq!(prefetch_err.code, "sensitive_prefetch_denied");

        let open_env = prepare_local_file_read(
            &root,
            "h1",
            1,
            ".env",
            None,
            FilesFileReadPurpose::Open,
            &cancel,
        )
        .await
        .unwrap();
        assert!(open_env.meta.sensitive);

        let _ = fs::remove_dir_all(&base);
    }
}
