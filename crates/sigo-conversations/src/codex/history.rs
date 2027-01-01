use std::fs::{self, File};
use std::io::{BufRead as _, BufReader, Read as _};
use std::path::{Path, PathBuf};

use super::transcript::{CodexLineParser, codex_session_meta};
use crate::log::Line;
use crate::model::Entry;

const MAX_BASE_DEPTH: usize = 8;

pub(super) fn read_first_line(path: &Path) -> Option<String> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    let _ = reader.read_line(&mut line).ok()?;
    Some(line.trim_end_matches(['\r', '\n']).to_owned())
}

fn find_file_with_suffix_recursive(dir: &Path, suffix: &str) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_file_with_suffix_recursive(&path, suffix) {
                return Some(found);
            }
        } else if path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.ends_with(suffix))
        {
            return Some(path);
        }
    }
    None
}

/// Rollouts live at `sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`.
pub(super) fn find_rollout(sessions: &Path, id: &str) -> Option<PathBuf> {
    find_file_with_suffix_recursive(sessions, &format!("-{id}.jsonl"))
}

/// Reads the paginated fork's parent base history recursively up to `MAX_BASE_DEPTH`.
pub(super) fn codex_base_history(transcript_path: &Path, depth: usize) -> Vec<Entry> {
    if depth >= MAX_BASE_DEPTH {
        return Vec::new();
    }
    let Some(head) = read_first_line(transcript_path) else {
        return Vec::new();
    };
    let Some(base) = codex_session_meta(&head).and_then(|m| m.base) else {
        return Vec::new();
    };
    let Some(sessions_dir) = transcript_path
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
        .and_then(Path::parent)
    else {
        return Vec::new();
    };
    let Some(parent_path) = find_rollout(sessions_dir, base.thread_id.as_str()) else {
        return Vec::new();
    };
    let mut entries = codex_base_history(&parent_path, depth + 1);
    let Ok(mut file) = File::open(&parent_path) else {
        return entries;
    };
    let mut buf = vec![0u8; base.end_byte_offset];
    let mut read_total = 0usize;
    while let Some(unread) = buf.get_mut(read_total..).filter(|rest| !rest.is_empty()) {
        match file.read(unread) {
            Ok(0) | Err(_) => break,
            Ok(n) => read_total += n,
        }
    }
    buf.truncate(read_total);
    let prefix = String::from_utf8_lossy(&buf);
    let mut parser = CodexLineParser::new();
    for line in prefix.split('\n') {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Line::Entries {
            entries: line_entries,
            ..
        } = parser.parse(trimmed)
        {
            entries.extend(line_entries);
        }
    }
    entries
}
