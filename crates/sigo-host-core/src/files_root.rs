//! Canonical local Files root rule shared by Files, the Workbench Scratch terminal, and other
//! host projections (`Decision 0113`).
//!
//! A Files root is the canonical working directory of a live terminal (or the parent directory of
//! a File pane), resolved to its enclosing Git worktree top level through a hardened read-only
//! `git rev-parse --show-toplevel`, or that canonical directory when outside a repository.

use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::sync::watch;

use crate::git_support::{GitRunOutcome, build_hardened_readonly_git_args, run_readonly_git_full};

const GIT_TOPLEVEL_MAX_BYTES: usize = 64 * 1024;

/// Canonical local Files root path and short display name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedFilesRootPath {
    pub root_path: PathBuf,
    pub name: String,
    pub is_git: bool,
}

fn path_basename(path: &Path) -> String {
    path.file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

/// Resolves `cwd` through the single canonical Files root rule.
///
/// Returns `Ok(None)` when the canonical path is not a directory. Cancellation and Git timeouts
/// are reported as `io::ErrorKind::Interrupted` / `io::ErrorKind::TimedOut`.
pub async fn resolve_local_root_path(
    cwd: &str,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> io::Result<Option<ResolvedFilesRootPath>> {
    if *cancel.borrow() {
        return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
    }
    let cwd_owned = cwd.to_owned();
    let real_cwd = tokio::task::spawn_blocking(move || std::fs::canonicalize(&cwd_owned))
        .await
        .map_err(io::Error::other)??;
    let real_cwd_meta = {
        let path = real_cwd.clone();
        tokio::task::spawn_blocking(move || std::fs::metadata(path))
            .await
            .map_err(io::Error::other)??
    };
    if !real_cwd_meta.is_dir() {
        return Ok(None);
    }

    let args = build_hardened_readonly_git_args(&["rev-parse", "--show-toplevel"])
        .map_err(io::Error::other)?;
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    match run_readonly_git_full(
        &arg_refs,
        &real_cwd,
        None,
        GIT_TOPLEVEL_MAX_BYTES,
        timeout,
        cancel,
    )
    .await
    {
        GitRunOutcome::Success { stdout, .. } => {
            let trimmed = String::from_utf8_lossy(&stdout).trim().to_owned();
            if !trimmed.is_empty() {
                let root_path = tokio::task::spawn_blocking(move || std::fs::canonicalize(trimmed))
                    .await
                    .map_err(io::Error::other)??;
                let name = path_basename(&root_path);
                return Ok(Some(ResolvedFilesRootPath {
                    root_path,
                    name,
                    is_git: true,
                }));
            }
        }
        GitRunOutcome::Cancelled => {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
        }
        GitRunOutcome::Timeout => {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "Git root resolution timed out",
            ));
        }
        GitRunOutcome::Failed { .. }
        | GitRunOutcome::MaxBufferExceeded
        | GitRunOutcome::SpawnFailed => {}
    }

    let name = path_basename(&real_cwd);
    Ok(Some(ResolvedFilesRootPath {
        root_path: real_cwd,
        name,
        is_git: false,
    }))
}
