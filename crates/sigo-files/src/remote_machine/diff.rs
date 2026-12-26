//! Remote diffs and working-tree changes.

use crate::RootHandle;
use sigo_protocol::files::v1::{
    FilesChangeEntry, FilesChangeStatus, FilesChangesSnapshot, FilesChangesSummary,
    FilesChangesUnavailableReason, FilesDiffStatus, FilesFileDiffMeta, FilesFileKind,
    FilesRootKind,
};
use std::collections::BTreeMap;
use std::time::Duration;

use tokio::sync::watch;

use super::exec::{exec_hardened_remote_git, exec_on_machine, read_core_file_on_machine};
use super::{
    ConnectedRemoteMachine, CoreFileReadFailure, RemotePlatform, SNIFF_BYTES, check_cancelled,
    join_remote_path, verify_posix_path_inside_root,
};
use crate::classification::{FILES_TEXT_MAX_LINES, byte_prefix, classify_file_bytes};
use crate::diff::{
    FILES_DIFF_MAX_BYTES, FILES_DIFF_MAX_PAYLOAD_BYTES, LocalFileDiffResult, parse_unified_diff,
    synthesize_untracked_diff,
};
use crate::error::FilesError;
use crate::git_changes::{
    FILES_CHANGES_MAX_ENTRIES, GIT_EMPTY_TREE_HASH, is_unborn_head_stderr, parse_diff_numstat,
    parse_porcelain_v2_status,
};
use crate::local_source::ResolvedLocalRoot;
use crate::paths::{is_sensitive_file_path, validate_relative_path};

fn map_change_status_to_diff(status: FilesChangeStatus) -> FilesDiffStatus {
    match status {
        FilesChangeStatus::Added => FilesDiffStatus::Added,
        FilesChangeStatus::Deleted => FilesDiffStatus::Deleted,
        FilesChangeStatus::Modified | FilesChangeStatus::Unspecified => FilesDiffStatus::Modified,
    }
}

struct DiffMetaSpec<'a> {
    root: &'a RootHandle,
    path: &'a str,
    status: FilesDiffStatus,
    added: u64,
    removed: u64,
    binary: bool,
    oversized: bool,
    untracked: bool,
    revision: u64,
}

fn build_diff_meta(spec: &DiffMetaSpec<'_>) -> FilesFileDiffMeta {
    FilesFileDiffMeta {
        root: spec.root.as_str().to_owned(),
        path: spec.path.to_owned(),
        status: spec.status as i32,
        added: spec.added,
        removed: spec.removed,
        binary: spec.binary,
        oversized: spec.oversized,
        untracked: spec.untracked,
        sensitive: is_sensitive_file_path(spec.path),
        revision: spec.revision,
    }
}

/// Parameters for [`compute_remote_file_diff`].
pub(crate) struct RemoteFileDiffRequest<'a> {
    pub root: &'a ResolvedLocalRoot,
    pub platform: RemotePlatform,
    pub root_handle: &'a RootHandle,
    pub revision: u64,
    pub relative_path: &'a str,
    pub timeout_secs: u32,
}

/// Computes a structured unified diff relative to `HEAD` on a remote `hc machine` Git root.
#[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
pub(crate) async fn compute_remote_file_diff(
    machine: &ConnectedRemoteMachine,
    req: RemoteFileDiffRequest<'_>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<LocalFileDiffResult, FilesError> {
    let RemoteFileDiffRequest {
        root,
        platform,
        root_handle,
        revision,
        relative_path,
        timeout_secs,
    } = req;
    check_cancelled(cancel)?;
    if root.kind != FilesRootKind::Git {
        return Err(FilesError::unavailable(
            "Diff is only available inside a Git repository.",
        ));
    }
    let checked = validate_relative_path(relative_path).map_err(FilesError::invalid_path)?;
    if checked.is_empty() {
        return Err(FilesError::not_file("Path is a directory."));
    }

    let root_str = root.root_path.to_string_lossy().into_owned();
    let abs_path = join_remote_path(&root_str, checked);

    if platform == RemotePlatform::Posix {
        verify_posix_path_inside_root(machine, &root_str, &abs_path, timeout_secs, cancel).await?;
    }

    let status_res = exec_hardened_remote_git(
        machine,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=all",
            "--no-renames",
            "--",
            checked,
        ],
        &root_str,
        None,
        timeout_secs,
        cancel,
    )
    .await?;
    if status_res.code != Some(0) {
        return Err(FilesError::unavailable(
            "Could not inspect remote Git status.",
        ));
    }

    let status_entry = parse_porcelain_v2_status(&status_res.stdout)
        .into_iter()
        .find(|e| e.path == checked);

    let timeout = Duration::from_secs(u64::from(timeout_secs.max(1)));

    // Untracked remote file: read via core `file.read` and synthesize all-added hunk.
    if status_entry.as_ref().is_some_and(|e| e.untracked) {
        let first_read = match read_core_file_on_machine(
            machine,
            &abs_path,
            Some(1),
            Some(FILES_TEXT_MAX_LINES),
            timeout,
            cancel,
        )
        .await
        {
            Ok(r) => r,
            Err(CoreFileReadFailure::NotText) => {
                return Ok(LocalFileDiffResult {
                    meta: build_diff_meta(&DiffMetaSpec {
                        root: root_handle,
                        path: checked,
                        status: FilesDiffStatus::Untracked,
                        added: 0,
                        removed: 0,
                        binary: true,
                        oversized: false,
                        untracked: true,
                        revision,
                    }),
                    hunks: Vec::new(),
                });
            }
            Err(CoreFileReadFailure::Error(err)) => return Err(err),
        };

        let mut text = first_read.text;
        let mut byte_size = text.len() as u64;
        if byte_size > FILES_DIFF_MAX_BYTES {
            return Ok(LocalFileDiffResult {
                meta: build_diff_meta(&DiffMetaSpec {
                    root: root_handle,
                    path: checked,
                    status: FilesDiffStatus::Untracked,
                    added: 0,
                    removed: 0,
                    binary: false,
                    oversized: true,
                    untracked: true,
                    revision,
                }),
                hunks: Vec::new(),
            });
        }
        if first_read.last < first_read.lines {
            match read_core_file_on_machine(machine, &abs_path, None, None, timeout, cancel).await {
                Ok(full) => {
                    text = full.text;
                    byte_size = text.len() as u64;
                }
                Err(CoreFileReadFailure::Error(err))
                    if err.code == sigo_types::error::codes::CANCELLED
                        || err.message.contains("disconnected") =>
                {
                    return Err(err);
                }
                Err(_) => {
                    byte_size = FILES_DIFF_MAX_BYTES + 1;
                }
            }
            if byte_size > FILES_DIFF_MAX_BYTES {
                return Ok(LocalFileDiffResult {
                    meta: build_diff_meta(&DiffMetaSpec {
                        root: root_handle,
                        path: checked,
                        status: FilesDiffStatus::Untracked,
                        added: 0,
                        removed: 0,
                        binary: false,
                        oversized: true,
                        untracked: true,
                        revision,
                    }),
                    hunks: Vec::new(),
                });
            }
        }

        let raw_bytes = text.as_bytes();
        let sniff = byte_prefix(raw_bytes, SNIFF_BYTES);
        let classified = classify_file_bytes(sniff, raw_bytes.len() as u64);
        if classified.kind != FilesFileKind::Text {
            return Ok(LocalFileDiffResult {
                meta: build_diff_meta(&DiffMetaSpec {
                    root: root_handle,
                    path: checked,
                    status: FilesDiffStatus::Untracked,
                    added: 0,
                    removed: 0,
                    binary: true,
                    oversized: false,
                    untracked: true,
                    revision,
                }),
                hunks: Vec::new(),
            });
        }

        let synthesized = synthesize_untracked_diff(&text);
        return Ok(LocalFileDiffResult {
            meta: build_diff_meta(&DiffMetaSpec {
                root: root_handle,
                path: checked,
                status: FilesDiffStatus::Untracked,
                added: synthesized.added,
                removed: synthesized.removed,
                binary: false,
                oversized: false,
                untracked: true,
                revision,
            }),
            hunks: synthesized.hunks,
        });
    }

    let fallback_status = status_entry
        .as_ref()
        .map_or(FilesDiffStatus::Unchanged, |e| {
            map_change_status_to_diff(e.status)
        });

    // Best-effort POSIX size pre-check so >512 KiB modified files skip `git diff` cleanly.
    if platform == RemotePlatform::Posix && fallback_status != FilesDiffStatus::Deleted {
        let wc_argv = vec!["wc".to_owned(), "-c".to_owned(), abs_path.clone()];
        match exec_on_machine(
            machine,
            &wc_argv,
            Some(&root_str),
            false,
            None,
            timeout_secs,
            cancel,
        )
        .await
        {
            Ok(wc) if wc.code == Some(0) && !wc.timed_out && !wc.truncated => {
                let text = String::from_utf8_lossy(&wc.stdout);
                if let Some(size) = text
                    .split_whitespace()
                    .next()
                    .and_then(|tok| tok.parse::<u64>().ok())
                    && size > FILES_DIFF_MAX_BYTES
                {
                    let is_binary = matches!(
                        read_core_file_on_machine(
                            machine,
                            &abs_path,
                            Some(1),
                            Some(1),
                            timeout,
                            cancel,
                        )
                        .await,
                        Err(CoreFileReadFailure::NotText)
                    );
                    return Ok(LocalFileDiffResult {
                        meta: build_diff_meta(&DiffMetaSpec {
                            root: root_handle,
                            path: checked,
                            status: fallback_status,
                            added: 0,
                            removed: 0,
                            binary: is_binary,
                            oversized: !is_binary,
                            untracked: false,
                            revision,
                        }),
                        hunks: Vec::new(),
                    });
                }
            }
            Err(err)
                if err.code == sigo_types::error::codes::CANCELLED
                    || err.message.contains("disconnected") =>
            {
                return Err(err);
            }
            _ => {}
        }
    }

    // Run hardened `git diff` against HEAD (falling back to empty tree on unborn HEAD).
    let mut diff_res = exec_hardened_remote_git(
        machine,
        &[
            "--no-optional-locks",
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-renames",
            "-U3",
            "HEAD",
            "--",
            checked,
        ],
        &root_str,
        None,
        timeout_secs,
        cancel,
    )
    .await;

    if let Ok(ref res) = diff_res
        && res.code != Some(0)
        && is_unborn_head_stderr(&res.stderr)
    {
        diff_res = exec_hardened_remote_git(
            machine,
            &[
                "--no-optional-locks",
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--no-renames",
                "-U3",
                GIT_EMPTY_TREE_HASH,
                "--",
                checked,
            ],
            &root_str,
            None,
            timeout_secs,
            cancel,
        )
        .await;
    }

    let diff_out = match diff_res {
        Ok(res) if res.code == Some(0) => {
            if res.stdout.len() > FILES_DIFF_MAX_PAYLOAD_BYTES {
                return Ok(LocalFileDiffResult {
                    meta: build_diff_meta(&DiffMetaSpec {
                        root: root_handle,
                        path: checked,
                        status: if fallback_status == FilesDiffStatus::Unchanged {
                            FilesDiffStatus::Modified
                        } else {
                            fallback_status
                        },
                        added: 0,
                        removed: 0,
                        binary: false,
                        oversized: true,
                        untracked: false,
                        revision,
                    }),
                    hunks: Vec::new(),
                });
            }
            String::from_utf8_lossy(&res.stdout).into_owned()
        }
        Ok(_) => {
            return Err(FilesError::unavailable(
                "Could not compute remote Git diff.",
            ));
        }
        Err(err) => return Err(err),
    };

    let parsed = parse_unified_diff(&diff_out);
    let default_status = if !parsed.hunks.is_empty() || parsed.binary {
        FilesDiffStatus::Modified
    } else {
        FilesDiffStatus::Unchanged
    };
    let resolved_status = status_entry
        .as_ref()
        .map(|e| map_change_status_to_diff(e.status))
        .or(parsed.detected_status)
        .unwrap_or(default_status);

    if parsed.binary {
        return Ok(LocalFileDiffResult {
            meta: build_diff_meta(&DiffMetaSpec {
                root: root_handle,
                path: checked,
                status: resolved_status,
                added: 0,
                removed: 0,
                binary: true,
                oversized: false,
                untracked: false,
                revision,
            }),
            hunks: Vec::new(),
        });
    }

    Ok(LocalFileDiffResult {
        meta: build_diff_meta(&DiffMetaSpec {
            root: root_handle,
            path: checked,
            status: resolved_status,
            added: parsed.added,
            removed: parsed.removed,
            binary: false,
            oversized: false,
            untracked: false,
            revision,
        }),
        hunks: parsed.hunks,
    })
}

/// Computes a remote Git working-tree changes snapshot for `RemoteFilesPoller`.
pub(crate) async fn compute_remote_working_tree_changes(
    machine: &ConnectedRemoteMachine,
    root_handle: &RootHandle,
    root_path: &str,
    timeout_secs: u32,
    cancel: &mut watch::Receiver<bool>,
) -> Result<FilesChangesSnapshot, FilesChangesUnavailableReason> {
    let status_res = match exec_hardened_remote_git(
        machine,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=all",
            "--no-renames",
        ],
        root_path,
        None,
        timeout_secs,
        cancel,
    )
    .await
    {
        Ok(r) if r.code == Some(0) => r,
        Err(err) if err.code == sigo_types::error::codes::TIMEOUT => {
            return Err(FilesChangesUnavailableReason::Timeout);
        }
        _ => return Err(FilesChangesUnavailableReason::Failed),
    };

    let mut numstat_res = exec_hardened_remote_git(
        machine,
        &["--no-optional-locks", "diff", "--numstat", "-z", "HEAD"],
        root_path,
        None,
        timeout_secs,
        cancel,
    )
    .await;

    if let Ok(ref res) = numstat_res
        && res.code != Some(0)
        && is_unborn_head_stderr(&res.stderr)
    {
        numstat_res = exec_hardened_remote_git(
            machine,
            &[
                "--no-optional-locks",
                "diff",
                "--numstat",
                "-z",
                GIT_EMPTY_TREE_HASH,
            ],
            root_path,
            None,
            timeout_secs,
            cancel,
        )
        .await;
    }

    let numstat_stdout = match numstat_res {
        Ok(r) if r.code == Some(0) => r.stdout,
        Err(err) if err.code == sigo_types::error::codes::TIMEOUT => {
            return Err(FilesChangesUnavailableReason::Timeout);
        }
        _ => return Err(FilesChangesUnavailableReason::Failed),
    };

    let status_entries = parse_porcelain_v2_status(&status_res.stdout);
    let numstats = parse_diff_numstat(&numstat_stdout);

    let mut by_path: BTreeMap<String, FilesChangeEntry> = BTreeMap::new();
    for item in status_entries {
        if item.untracked {
            by_path.insert(
                item.path.clone(),
                FilesChangeEntry {
                    path: item.path,
                    status: item.status as i32,
                    untracked: true,
                    added: 0,
                    has_added: false,
                    removed: 0,
                    has_removed: false,
                    binary: false,
                },
            );
            continue;
        }
        let stat = numstats.get(&item.path);
        let (added, has_added, removed, has_removed, binary) = match stat {
            Some(s) if s.binary => (0, false, 0, false, true),
            Some(s) => (
                s.added.unwrap_or(0),
                s.added.is_some(),
                s.removed.unwrap_or(0),
                s.removed.is_some(),
                false,
            ),
            None => (0, false, 0, false, false),
        };
        by_path.insert(
            item.path.clone(),
            FilesChangeEntry {
                path: item.path,
                status: item.status as i32,
                untracked: false,
                added,
                has_added,
                removed,
                has_removed,
                binary,
            },
        );
    }

    let total_entries = by_path.len();
    let truncated = total_entries > FILES_CHANGES_MAX_ENTRIES;
    let entries: Vec<FilesChangeEntry> = by_path
        .into_values()
        .take(FILES_CHANGES_MAX_ENTRIES)
        .collect();

    let mut sum_added = 0u64;
    let mut sum_removed = 0u64;
    for e in &entries {
        if e.has_added {
            sum_added = sum_added.saturating_add(e.added);
        }
        if e.has_removed {
            sum_removed = sum_removed.saturating_add(e.removed);
        }
    }

    Ok(FilesChangesSnapshot {
        root: root_handle.as_str().to_owned(),
        is_git_repo: true,
        entries,
        summary: Some(FilesChangesSummary {
            file_count: total_entries as u64,
            added: sum_added,
            removed: sum_removed,
        }),
        truncated,
        unavailable: false,
        unavailable_reason: FilesChangesUnavailableReason::Unspecified as i32,
    })
}
