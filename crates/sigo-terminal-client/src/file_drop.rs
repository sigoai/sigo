//! File drop handling: POSIX shell-escaped local path insertion, macOS temporary screenshot
//! staging detection, and Remote machine `UpstreamRecord::FileUpload` chunking (SIGO-1068, NT-09,
//! DP-098, DP-099, DP-100).

use std::path::{Path, PathBuf};

use sigo_records::records::UpstreamRecord;

/// Default maximum chunk size for `UpstreamRecord::FileUpload` frames.
pub(crate) const DEFAULT_FILE_UPLOAD_CHUNK_BYTES: usize = 32 * 1024;

/// Action decided when one or more local files are dropped or pasted onto a terminal pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileDropPlan {
    /// Local terminal + non-temporary local paths: insert shell-escaped paths directly into PTY.
    InsertLocalPaths { paths: Vec<PathBuf>, text: String },
    /// Local macOS temporary screenshot or Remote machine target: upload via `UpstreamRecord::FileUpload`
    /// so the Host daemon stages/transfers the file and replies with the persistent POSIX path.
    UploadFiles { files: Vec<PathBuf> },
}

/// Decides whether dropped/pasted files can be inserted directly as shell-escaped local paths or
/// must be uploaded via `UpstreamRecord::FileUpload` (`DP-098`, `DP-099`, `DP-100`, `NT-09`).
#[must_use]
pub fn plan_file_drop(paths: &[PathBuf], is_remote_machine: bool) -> FileDropPlan {
    if is_remote_machine || paths.iter().any(|p| is_macos_temp_screenshot(p)) {
        return FileDropPlan::UploadFiles {
            files: paths.to_vec(),
        };
    }
    let text = format_shell_escaped_paths(paths);
    FileDropPlan::InsertLocalPaths {
        paths: paths.to_vec(),
        text,
    }
}

/// Detects macOS ephemeral screenshot paths (`screencaptureui` TemporaryItems) that vanish once
/// the floating thumbnail dismisses and therefore must be staged into core files (`DP-098`, `NT-09`).
#[must_use]
pub fn is_macos_temp_screenshot(path: &Path) -> bool {
    let raw = path.to_string_lossy();
    let lower = raw.to_ascii_lowercase();
    lower.contains("nsird_screencaptureui")
        || (lower.contains("/temporaryitems/") && lower.contains("screenshot"))
        || (lower.contains("/var/folders/")
            && lower.contains("/t/")
            && lower.contains("screencapture"))
}

/// Shell-escapes a POSIX path for safe insertion at a shell prompt (`NT-09`).
///
/// Unquoted when composed exclusively of safe POSIX filename characters; otherwise wrapped in
/// single quotes with embedded single quotes escaped as `'\''`.
#[must_use]
pub fn shell_escape_posix_path(path: &str) -> String {
    if path.is_empty() {
        return String::from("''");
    }
    let is_safe = path.bytes().all(|b| {
        b.is_ascii_alphanumeric() || matches!(b, b'/' | b'.' | b'_' | b'-' | b'@' | b'+' | b':')
    });
    if is_safe {
        return path.to_owned();
    }
    let mut out = String::with_capacity(path.len() + 2);
    out.push('\'');
    for ch in path.chars() {
        if ch == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

/// Formats multiple file paths as a space-separated shell-escaped string.
#[must_use]
pub(crate) fn format_shell_escaped_paths(paths: &[PathBuf]) -> String {
    paths
        .iter()
        .map(|p| shell_escape_posix_path(&p.to_string_lossy()))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Splits a file's bytes into ordered `UpstreamRecord::FileUpload` frames (`DP-098..100`).
#[must_use]
pub(crate) fn build_file_upload_records(
    mount_id: u32,
    paste_id: u32,
    epoch: u32,
    name: &str,
    data: &[u8],
    max_chunk_bytes: usize,
) -> Vec<UpstreamRecord> {
    let Ok(total) = u32::try_from(data.len()) else {
        return Vec::new();
    };
    let safe_name = sanitize_upload_name(name);
    if data.is_empty() {
        return vec![UpstreamRecord::FileUpload {
            mount_id,
            paste_id,
            epoch,
            total: 0,
            offset: 0,
            name: safe_name,
            data: Vec::new(),
        }];
    }
    let chunk_size = max_chunk_bytes.max(1024);
    let mut records = Vec::with_capacity(data.len().div_ceil(chunk_size));
    for (idx, chunk) in data.chunks(chunk_size).enumerate() {
        let offset = u32::try_from(idx * chunk_size).unwrap_or(total);
        records.push(UpstreamRecord::FileUpload {
            mount_id,
            paste_id,
            epoch,
            total,
            offset,
            name: if idx == 0 {
                safe_name.clone()
            } else {
                String::new()
            },
            data: chunk.to_vec(),
        });
    }
    records
}

fn sanitize_upload_name(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("upload.bin")
        .trim();
    if base.is_empty() {
        String::from("upload.bin")
    } else {
        base.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_posix_paths_and_detects_macos_temp_screenshots() {
        assert_eq!(shell_escape_posix_path("/tmp/foo.txt"), "/tmp/foo.txt");
        assert_eq!(
            shell_escape_posix_path("/tmp/my file's (1).png"),
            "'/tmp/my file'\\''s (1).png'"
        );

        let temp_shot = PathBuf::from(
            "/var/folders/xx/abc/T/TemporaryItems/NSIRD_screencaptureui_123/Screenshot.png",
        );
        assert!(is_macos_temp_screenshot(&temp_shot));
        assert!(!is_macos_temp_screenshot(Path::new(
            "/Users/dev/Desktop/photo.png"
        )));

        assert!(matches!(
            plan_file_drop(std::slice::from_ref(&temp_shot), false),
            FileDropPlan::UploadFiles { .. }
        ));
        assert!(matches!(
            plan_file_drop(&[PathBuf::from("/tmp/a b.txt")], false),
            FileDropPlan::InsertLocalPaths { ref text, .. } if text == "'/tmp/a b.txt'"
        ));
        assert!(matches!(
            plan_file_drop(&[PathBuf::from("/tmp/a.txt")], true),
            FileDropPlan::UploadFiles { .. }
        ));
    }

    #[test]
    fn builds_chunked_file_upload_records() {
        let data = vec![0xab; 2500];
        let recs = build_file_upload_records(3, 9, 2, "/tmp/demo.txt", &data, 1024);
        assert_eq!(recs.len(), 3);
        assert!(matches!(
            &recs[0],
            UpstreamRecord::FileUpload {
                mount_id: 3,
                paste_id: 9,
                epoch: 2,
                total: 2500,
                offset: 0,
                name,
                data,
            } if name == "demo.txt" && data.len() == 1024
        ));
        assert!(matches!(
            &recs[2],
            UpstreamRecord::FileUpload {
                offset: 2048,
                name,
                data,
                ..
            } if name.is_empty() && data.len() == 452
        ));
    }
}
