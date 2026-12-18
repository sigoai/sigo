//! Unified diff parser shared by the daemon's Explainer source comparison.

use sigo_protocol::files::v1::{
    FilesDiffHunk, FilesDiffHunkLine, FilesDiffLineKind, FilesDiffStatus,
};

/// Files over 512 KiB do not provide a diff.
pub const FILES_DIFF_MAX_BYTES: u64 = 512 * 1024;
/// Maximum structured hunks permitted in one diff response.
pub const FILES_DIFF_MAX_HUNKS: usize = 10_000;

pub struct ParsedUnifiedDiff {
    pub hunks: Vec<FilesDiffHunk>,
    pub added: u64,
    pub removed: u64,
    pub binary: bool,
    #[allow(dead_code)]
    pub detected_status: Option<FilesDiffStatus>,
}

fn strip_trailing_cr(line: &str) -> &str {
    line.strip_suffix('\r').unwrap_or(line)
}

/// Parses `@@ -old_start(,old_lines)? +new_start(,new_lines)? @@...` without regex.
fn parse_hunk_header(line: &str) -> Option<(u64, u64, u64, u64)> {
    let rest = line.strip_prefix("@@ -")?;
    let space_idx = rest.find(' ')?;
    let old_part = &rest[..space_idx];
    let after_space = rest[space_idx + 1..].strip_prefix('+')?;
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
pub fn parse_unified_diff(stdout: &str) -> ParsedUnifiedDiff {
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
            new_cursor += 1;
            new_remaining -= 1;
            total_added += 1;
        } else if first == Some(b'-') && old_remaining > 0 {
            current_lines.push(FilesDiffHunkLine {
                kind: FilesDiffLineKind::Remove as i32,
                old_line: old_cursor,
                has_old_line: true,
                new_line: 0,
                has_new_line: false,
                text: line[1..].to_owned(),
            });
            old_cursor += 1;
            old_remaining -= 1;
            total_removed += 1;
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
            old_cursor += 1;
            new_cursor += 1;
            old_remaining -= 1;
            new_remaining -= 1;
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
