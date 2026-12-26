//! Remote file read preparation.

use crate::RootHandle;
use std::time::Duration;

use sigo_protocol::files::v1::{FilesFileKind, FilesFileReadMeta, FilesFileReadPurpose};
use tokio::sync::watch;

use super::exec::{exec_on_machine, read_core_file_on_machine};
use super::{
    ConnectedRemoteMachine, CoreFileReadFailure, OVERSIZED_PREVIEW_MAX_BYTES, RemoteFileReadResult,
    RemotePlatform, SNIFF_BYTES, check_cancelled, has_image_extension, join_remote_path,
    verify_posix_path_inside_root,
};
use crate::classification::{
    FILES_IMAGE_MAX_BYTES, FILES_TEXT_MAX_BYTES, FILES_TEXT_MAX_LINES, byte_prefix,
    classify_file_bytes, count_text_lines,
};
use crate::error::FilesError;
use crate::local_source::{LocalFileBody, LocalFileReadPrepared, ResolvedLocalRoot};
use crate::paths::{is_sensitive_file_path, validate_relative_path};

fn trim_preview_budget(bytes: &[u8]) -> Vec<u8> {
    byte_prefix(bytes, OVERSIZED_PREVIEW_MAX_BYTES).to_vec()
}

/// Parameters for [`prepare_remote_file_read`].
pub(crate) struct RemoteFileReadRequest<'a> {
    pub root: &'a ResolvedLocalRoot,
    pub platform: RemotePlatform,
    pub root_handle: &'a RootHandle,
    pub revision: u64,
    pub relative_path: &'a str,
    pub max_bytes: Option<u64>,
    pub purpose: FilesFileReadPurpose,
    pub timeout_secs: u32,
}

struct RemoteTextReplyArgs<'a> {
    platform: RemotePlatform,
    root_handle: &'a RootHandle,
    revision: u64,
    checked: &'a str,
    abs_path: &'a str,
    first_read: RemoteFileReadResult,
    max_bytes: Option<u64>,
    purpose: FilesFileReadPurpose,
    sensitive: bool,
    timeout: Duration,
}

struct RemoteBinaryReplyArgs<'a> {
    root_str: &'a str,
    platform: RemotePlatform,
    root_handle: &'a RootHandle,
    revision: u64,
    checked: &'a str,
    abs_path: &'a str,
    max_bytes: Option<u64>,
    sensitive: bool,
    timeout_secs: u32,
}

/// Reads a file on a remote `hc machine` via core `file.read` (text) and POSIX argv `cat` (images).
pub(crate) async fn prepare_remote_file_read(
    machine: &ConnectedRemoteMachine,
    req: RemoteFileReadRequest<'_>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<LocalFileReadPrepared, FilesError> {
    let RemoteFileReadRequest {
        root,
        platform,
        root_handle,
        revision,
        relative_path,
        max_bytes,
        purpose,
        timeout_secs,
    } = req;
    check_cancelled(cancel)?;
    let checked = validate_relative_path(relative_path).map_err(FilesError::invalid_path)?;
    if checked.is_empty() {
        return Err(FilesError::not_file("Path is a directory."));
    }
    let sensitive = is_sensitive_file_path(checked);
    if purpose == FilesFileReadPurpose::Prefetch && sensitive {
        return Err(FilesError::sensitive_prefetch_denied());
    }

    let root_str = root.root_path.to_string_lossy().into_owned();
    let abs_path = join_remote_path(&root_str, checked);

    if platform == RemotePlatform::Posix {
        verify_posix_path_inside_root(machine, &root_str, &abs_path, timeout_secs, cancel).await?;
    }

    let timeout = Duration::from_secs(u64::from(timeout_secs.max(1)));
    match read_core_file_on_machine(
        machine,
        &abs_path,
        Some(1),
        Some(FILES_TEXT_MAX_LINES),
        timeout,
        cancel,
    )
    .await
    {
        Ok(first_read) => {
            prepare_remote_text_reply(
                machine,
                RemoteTextReplyArgs {
                    platform,
                    root_handle,
                    revision,
                    checked,
                    abs_path: &abs_path,
                    first_read,
                    max_bytes,
                    purpose,
                    sensitive,
                    timeout,
                },
                cancel,
            )
            .await
        }
        Err(CoreFileReadFailure::NotText) => {
            prepare_remote_binary_or_image(
                machine,
                RemoteBinaryReplyArgs {
                    root_str: &root_str,
                    platform,
                    root_handle,
                    revision,
                    checked,
                    abs_path: &abs_path,
                    max_bytes,
                    sensitive,
                    timeout_secs,
                },
                cancel,
            )
            .await
        }
        Err(CoreFileReadFailure::Error(err)) => Err(err),
    }
}

#[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
async fn prepare_remote_text_reply(
    machine: &ConnectedRemoteMachine,
    args: RemoteTextReplyArgs<'_>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<LocalFileReadPrepared, FilesError> {
    let RemoteTextReplyArgs {
        platform,
        root_handle,
        revision,
        checked,
        abs_path,
        first_read,
        max_bytes,
        purpose,
        sensitive,
        timeout,
    } = args;
    let first_bytes = first_read.text.as_bytes();
    if first_read.lines == 0 && first_bytes.is_empty() {
        return Ok(LocalFileReadPrepared {
            meta: FilesFileReadMeta {
                root: root_handle.as_str().to_owned(),
                path: checked.to_owned(),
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
                mtime_ms: 0,
                sensitive,
            },
            partial: false,
            body: LocalFileBody::Empty,
        });
    }

    let sniff = byte_prefix(first_bytes, SNIFF_BYTES);
    let classified = classify_file_bytes(sniff, first_bytes.len() as u64);
    let text_mime = if classified.mime == "application/xml" {
        "application/xml"
    } else {
        "text/plain"
    };

    // SVG files are valid UTF-8 text so core `file.read` succeeds; classify them as images.
    if classified.kind == FilesFileKind::Image && classified.mime == "image/svg+xml" {
        if platform == RemotePlatform::Windows {
            return Err(FilesError::remote_machine_unsupported());
        }
        let svg_bytes = if first_read.last < first_read.lines {
            match read_core_file_on_machine(machine, abs_path, None, None, timeout, cancel).await {
                Ok(full) => full.text.into_bytes(),
                Err(CoreFileReadFailure::Error(err)) => return Err(err),
                Err(CoreFileReadFailure::NotText) => first_bytes.to_vec(),
            }
        } else {
            first_bytes.to_vec()
        };
        if svg_bytes.len() as u64 > FILES_IMAGE_MAX_BYTES {
            return Ok(LocalFileReadPrepared {
                meta: FilesFileReadMeta {
                    root: root_handle.as_str().to_owned(),
                    path: checked.to_owned(),
                    size: svg_bytes.len() as u64,
                    kind: FilesFileKind::Binary as i32,
                    mime: "image/svg+xml".to_owned(),
                    line_count: 0,
                    has_line_count: false,
                    total_line_count: 0,
                    has_total_line_count: false,
                    truncated: false,
                    git_state: String::new(),
                    revision,
                    mtime_ms: 0,
                    sensitive,
                },
                partial: false,
                body: LocalFileBody::Empty,
            });
        }
        let total = svg_bytes.len();
        let limit = max_bytes.map_or(total, |m| total.min(saturating_usize(m)));
        let partial = max_bytes.is_some_and(|m| saturating_usize(m) < total);
        return Ok(LocalFileReadPrepared {
            meta: FilesFileReadMeta {
                root: root_handle.as_str().to_owned(),
                path: checked.to_owned(),
                size: total as u64,
                kind: FilesFileKind::Image as i32,
                mime: "image/svg+xml".to_owned(),
                line_count: 0,
                has_line_count: false,
                total_line_count: 0,
                has_total_line_count: false,
                truncated: false,
                git_state: String::new(),
                revision,
                mtime_ms: 0,
                sensitive,
            },
            partial,
            body: LocalFileBody::Buffered(byte_prefix(&svg_bytes, limit).to_vec()),
        });
    }

    // Case 1: entire file returned within 2,000 lines.
    if first_read.last >= first_read.lines {
        let total_size = first_bytes.len() as u64;
        if total_size <= FILES_TEXT_MAX_BYTES {
            let limit = max_bytes.map_or(first_bytes.len(), |m| {
                first_bytes.len().min(saturating_usize(m))
            });
            let partial = max_bytes.is_some_and(|m| m < total_size);
            let slice = byte_prefix(first_bytes, limit).to_vec();
            let line_count = count_text_lines(&slice);
            return Ok(LocalFileReadPrepared {
                meta: FilesFileReadMeta {
                    root: root_handle.as_str().to_owned(),
                    path: checked.to_owned(),
                    size: total_size,
                    kind: FilesFileKind::Text as i32,
                    mime: text_mime.to_owned(),
                    line_count,
                    has_line_count: true,
                    total_line_count: if partial { 0 } else { first_read.lines },
                    has_total_line_count: !partial,
                    truncated: false,
                    git_state: String::new(),
                    revision,
                    mtime_ms: 0,
                    sensitive,
                },
                partial,
                body: LocalFileBody::Buffered(slice),
            });
        }

        let is_prefetch_window = purpose == FilesFileReadPurpose::Prefetch && max_bytes.is_some();
        let preview = if let Some(m) = max_bytes.filter(|_| is_prefetch_window) {
            byte_prefix(first_bytes, saturating_usize(m)).to_vec()
        } else {
            trim_preview_budget(first_bytes)
        };
        let line_count = count_text_lines(&preview);
        return Ok(LocalFileReadPrepared {
            meta: FilesFileReadMeta {
                root: root_handle.as_str().to_owned(),
                path: checked.to_owned(),
                size: total_size,
                kind: FilesFileKind::Text as i32,
                mime: text_mime.to_owned(),
                line_count,
                has_line_count: true,
                total_line_count: if is_prefetch_window {
                    0
                } else {
                    first_read.lines
                },
                has_total_line_count: !is_prefetch_window,
                truncated: true,
                git_state: String::new(),
                revision,
                mtime_ms: 0,
                sensitive,
            },
            partial: is_prefetch_window,
            body: LocalFileBody::Buffered(preview),
        });
    }

    // Case 2: file has > 2,000 lines.
    if purpose == FilesFileReadPurpose::Prefetch
        && let Some(m) = max_bytes
    {
        let slice = byte_prefix(first_bytes, saturating_usize(m)).to_vec();
        let line_count = count_text_lines(&slice);
        return Ok(LocalFileReadPrepared {
            meta: FilesFileReadMeta {
                root: root_handle.as_str().to_owned(),
                path: checked.to_owned(),
                size: first_bytes.len() as u64,
                kind: FilesFileKind::Text as i32,
                mime: text_mime.to_owned(),
                line_count,
                has_line_count: true,
                total_line_count: 0,
                has_total_line_count: false,
                truncated: true,
                git_state: String::new(),
                revision,
                mtime_ms: 0,
                sensitive,
            },
            partial: true,
            body: LocalFileBody::Buffered(slice),
        });
    }

    if first_bytes.len() as u64 > FILES_TEXT_MAX_BYTES {
        let preview = trim_preview_budget(first_bytes);
        let line_count = count_text_lines(&preview);
        return Ok(LocalFileReadPrepared {
            meta: FilesFileReadMeta {
                root: root_handle.as_str().to_owned(),
                path: checked.to_owned(),
                size: first_bytes.len() as u64,
                kind: FilesFileKind::Text as i32,
                mime: text_mime.to_owned(),
                line_count,
                has_line_count: true,
                total_line_count: first_read.lines,
                has_total_line_count: true,
                truncated: true,
                git_state: String::new(),
                revision,
                mtime_ms: 0,
                sensitive,
            },
            partial: false,
            body: LocalFileBody::Buffered(preview),
        });
    }

    // First 2,000 lines fit within 512 KiB: check whether the full file is <= 512 KiB.
    let full_bytes =
        match read_core_file_on_machine(machine, abs_path, None, None, timeout, cancel).await {
            Ok(full) => Some(full.text.into_bytes()),
            Err(CoreFileReadFailure::Error(err))
                if err.code == sigo_types::error::codes::CANCELLED
                    || err.message.contains("disconnected") =>
            {
                return Err(err);
            }
            Err(_) => None,
        };

    if let Some(ref full) = full_bytes
        && full.len() as u64 <= FILES_TEXT_MAX_BYTES
    {
        return Ok(LocalFileReadPrepared {
            meta: FilesFileReadMeta {
                root: root_handle.as_str().to_owned(),
                path: checked.to_owned(),
                size: full.len() as u64,
                kind: FilesFileKind::Text as i32,
                mime: text_mime.to_owned(),
                line_count: first_read.lines,
                has_line_count: true,
                total_line_count: first_read.lines,
                has_total_line_count: true,
                truncated: false,
                git_state: String::new(),
                revision,
                mtime_ms: 0,
                sensitive,
            },
            partial: false,
            body: LocalFileBody::Buffered(full.clone()),
        });
    }

    let preview = trim_preview_budget(first_bytes);
    let line_count = count_text_lines(&preview);
    let size = full_bytes
        .as_ref()
        .map_or(first_bytes.len() as u64, |b| b.len() as u64);
    Ok(LocalFileReadPrepared {
        meta: FilesFileReadMeta {
            root: root_handle.as_str().to_owned(),
            path: checked.to_owned(),
            size,
            kind: FilesFileKind::Text as i32,
            mime: text_mime.to_owned(),
            line_count,
            has_line_count: true,
            total_line_count: first_read.lines,
            has_total_line_count: true,
            truncated: true,
            git_state: String::new(),
            revision,
            mtime_ms: 0,
            sensitive,
        },
        partial: false,
        body: LocalFileBody::Buffered(preview),
    })
}

async fn prepare_remote_binary_or_image(
    machine: &ConnectedRemoteMachine,
    args: RemoteBinaryReplyArgs<'_>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<LocalFileReadPrepared, FilesError> {
    let RemoteBinaryReplyArgs {
        root_str,
        platform,
        root_handle,
        revision,
        checked,
        abs_path,
        max_bytes,
        sensitive,
        timeout_secs,
    } = args;
    if platform == RemotePlatform::Windows {
        if has_image_extension(checked) {
            return Err(FilesError::remote_machine_unsupported());
        }
        return Ok(LocalFileReadPrepared {
            meta: FilesFileReadMeta {
                root: root_handle.as_str().to_owned(),
                path: checked.to_owned(),
                size: 0,
                kind: FilesFileKind::Binary as i32,
                mime: "application/octet-stream".to_owned(),
                line_count: 0,
                has_line_count: false,
                total_line_count: 0,
                has_total_line_count: false,
                truncated: false,
                git_state: String::new(),
                revision,
                mtime_ms: 0,
                sensitive,
            },
            partial: false,
            body: LocalFileBody::Empty,
        });
    }

    // Strictly pass argv `["cat", abs_path]` with zero shell interpolation.
    let argv = vec!["cat".to_owned(), abs_path.to_owned()];
    let exec_res = exec_on_machine(
        machine,
        &argv,
        Some(root_str),
        false,
        None,
        timeout_secs,
        cancel,
    )
    .await?;
    if exec_res.timed_out {
        return Err(FilesError::timeout("Remote file read timed out."));
    }
    if exec_res.code != Some(0) {
        let stderr = String::from_utf8_lossy(&exec_res.stderr).to_ascii_lowercase();
        if stderr.contains("no such file")
            || stderr.contains("not found")
            || stderr.contains("enoent")
        {
            return Err(FilesError::not_found("File not found."));
        }
        if stderr.contains("is a directory") || stderr.contains("eisdir") {
            return Err(FilesError::not_file("Path is a directory."));
        }
        return Err(FilesError::unavailable("Could not read remote file."));
    }

    let raw_bytes = exec_res.stdout;
    let total_size = if exec_res.truncated {
        FILES_IMAGE_MAX_BYTES + 1
    } else {
        raw_bytes.len() as u64
    };
    let sniff = byte_prefix(&raw_bytes, SNIFF_BYTES);
    let classified = classify_file_bytes(sniff, total_size);

    if classified.kind == FilesFileKind::Image
        && !exec_res.truncated
        && (raw_bytes.len() as u64) <= FILES_IMAGE_MAX_BYTES
    {
        let total = raw_bytes.len();
        let limit = max_bytes.map_or(total, |m| total.min(saturating_usize(m)));
        let partial = max_bytes.is_some_and(|m| saturating_usize(m) < total);
        return Ok(LocalFileReadPrepared {
            meta: FilesFileReadMeta {
                root: root_handle.as_str().to_owned(),
                path: checked.to_owned(),
                size: total as u64,
                kind: FilesFileKind::Image as i32,
                mime: classified.mime.to_owned(),
                line_count: 0,
                has_line_count: false,
                total_line_count: 0,
                has_total_line_count: false,
                truncated: false,
                git_state: String::new(),
                revision,
                mtime_ms: 0,
                sensitive,
            },
            partial,
            body: LocalFileBody::Buffered(byte_prefix(&raw_bytes, limit).to_vec()),
        });
    }

    let mime = if classified.kind == FilesFileKind::Text {
        "application/octet-stream"
    } else {
        classified.mime
    };
    Ok(LocalFileReadPrepared {
        meta: FilesFileReadMeta {
            root: root_handle.as_str().to_owned(),
            path: checked.to_owned(),
            size: raw_bytes.len() as u64,
            kind: FilesFileKind::Binary as i32,
            mime: mime.to_owned(),
            line_count: 0,
            has_line_count: false,
            total_line_count: 0,
            has_total_line_count: false,
            truncated: false,
            git_state: String::new(),
            revision,
            mtime_ms: 0,
            sensitive,
        },
        partial: false,
        body: LocalFileBody::Empty,
    })
}

/// A `max_bytes` cap as `usize`; caps beyond the address space mean "no cap".
fn saturating_usize(bytes: u64) -> usize {
    usize::try_from(bytes).unwrap_or(usize::MAX)
}
