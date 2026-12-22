//! Read-only completion queries over a private `workspace-replica.sqlite` snapshot.

use std::fs::{self, Metadata};
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};
use serde::Deserialize;
use url::Url;

use crate::types::REPLICA_DATABASE_FILE;

const MAX_CANDIDATES: usize = 100;

/// One task completion candidate (`value` is the `KEY-NUMBER` selector, `label` the title).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompletionTaskCandidate {
    pub value: String,
    pub label: String,
}

fn same_file_snapshot(a: &Metadata, b: &Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        a.ino() == b.ino()
            && a.len() == b.len()
            && a.mtime() == b.mtime()
            && a.mtime_nsec() == b.mtime_nsec()
    }
    #[cfg(not(unix))]
    {
        a.len() == b.len() && a.modified().ok() == b.modified().ok()
    }
}

fn is_owned_by_current_uid(meta: &Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        meta.uid() == sigo_platform::host::real_user_id()
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        true
    }
}

fn is_private_dir(meta: &Metadata) -> bool {
    if !meta.is_dir() || !is_owned_by_current_uid(meta) {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        (meta.permissions().mode() & 0o077) == 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn read_cached_replica<T>(
    state: &Path,
    read: impl FnOnce(&Connection) -> rusqlite::Result<T>,
) -> Result<Option<T>, ()> {
    let path = state.join(REPLICA_DATABASE_FILE);
    let Ok(info) = fs::symlink_metadata(&path) else {
        return Ok(None);
    };
    let Ok(parent) = fs::symlink_metadata(state) else {
        return Err(());
    };
    if !is_private_dir(&parent) || !info.is_file() || !is_owned_by_current_uid(&info) {
        return Err(());
    }
    read_sqlite_snapshot(&path, &info, read).map(Some).ok_or(())
}

fn read_sqlite_snapshot<T>(
    path: &Path,
    initial: &Metadata,
    read: impl FnOnce(&Connection) -> rusqlite::Result<T>,
) -> Option<T> {
    let mut wal_os = path.as_os_str().to_os_string();
    wal_os.push("-wal");
    let wal_path = PathBuf::from(wal_os);
    let has_wal = wal_path.exists();

    let conn = if has_wal {
        Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .ok()?
    } else {
        let mut uri = Url::from_file_path(path).ok()?;
        uri.set_query(Some("immutable=1"));
        Connection::open_with_flags(
            uri.as_str(),
            OpenFlags::SQLITE_OPEN_READ_ONLY
                | OpenFlags::SQLITE_OPEN_URI
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .ok()?
    };
    let _ = conn.busy_timeout(Duration::ZERO);
    let value = read(&conn).ok()?;
    drop(conn);

    if !has_wal {
        let current = fs::symlink_metadata(path).ok()?;
        if !same_file_snapshot(initial, &current) || wal_path.exists() {
            return None;
        }
    }
    Some(value)
}

/// Returns `true` when the replica has revoked the receipt for the active scope. Fails closed
/// when the replica exists but cannot be read safely, and returns `false` when absent.
pub fn completion_receipt_revoked(
    state_dir: &Path,
    scope_key: Option<String>,
    receipt_id: &str,
) -> bool {
    if !state_dir.join(REPLICA_DATABASE_FILE).exists() {
        return false;
    }
    let Some(scope_id) = scope_key else {
        return true;
    };
    let result = read_cached_replica(state_dir, |conn| {
        let found: bool = conn
            .query_row(
                "SELECT 1 FROM replica_revoked_receipts WHERE scope_id = ?1 AND receipt_id = ?2",
                rusqlite::params![scope_id, receipt_id],
                |_| Ok(true),
            )
            .unwrap_or(false);
        Ok(found)
    });
    match result {
        Ok(Some(revoked)) => revoked,
        Ok(None) => false,
        Err(()) => true,
    }
}

#[derive(Deserialize)]
struct WorkspaceEntityRow<'a> {
    #[serde(default)]
    key: Option<std::borrow::Cow<'a, str>>,
    #[serde(default)]
    name: Option<std::borrow::Cow<'a, str>>,
}

#[derive(Deserialize)]
struct TaskEntityRow<'a> {
    #[serde(default)]
    title: Option<std::borrow::Cow<'a, str>>,
    #[serde(
        rename = "deletedAt",
        default,
        deserialize_with = "deserialize_deleted_at_is_null"
    )]
    deleted_at_is_null: bool,
}

fn deserialize_deleted_at_is_null<'de, D>(deserializer: D) -> Result<bool, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(Option::<serde::de::IgnoredAny>::deserialize(deserializer)?.is_none())
}

fn format_i64_bytes(mut value: i64, buf: &mut [u8; 24]) -> &[u8] {
    let mut i = buf.len();
    if value == 0 {
        i -= 1;
        buf[i] = b'0';
        return &buf[i..];
    }
    let negative = value < 0;
    while value != 0 {
        i -= 1;
        #[expect(
            clippy::cast_possible_truncation,
            reason = "a remainder of 10 is below 10"
        )]
        let digit = (value % 10).unsigned_abs() as u8;
        buf[i] = b'0' + digit;
        value /= 10;
    }
    if negative {
        i -= 1;
        buf[i] = b'-';
    }
    &buf[i..]
}

fn key_number_matches_prefix(ws_key_lower: &str, number: i64, prefix_lower: &str) -> bool {
    if prefix_lower.is_empty() {
        return true;
    }
    let key_bytes = ws_key_lower.as_bytes();
    let prefix_bytes = prefix_lower.as_bytes();
    if prefix_bytes.len() <= key_bytes.len() {
        return key_bytes.starts_with(prefix_bytes);
    }
    if !prefix_bytes.starts_with(key_bytes) || prefix_bytes[key_bytes.len()] != b'-' {
        return false;
    }
    let num_prefix = &prefix_bytes[key_bytes.len() + 1..];
    if num_prefix.is_empty() {
        return true;
    }
    let mut buf = [0u8; 24];
    format_i64_bytes(number, &mut buf).starts_with(num_prefix)
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    let first = needle[0];
    let last_start = haystack.len().checked_sub(needle.len())?;
    let mut i = 0;
    while i <= last_start {
        let rel = haystack[i..=last_start].iter().position(|&b| b == first)?;
        let pos = i + rel;
        if &haystack[pos..pos + needle.len()] == needle {
            return Some(pos);
        }
        i = pos + 1;
    }
    None
}

fn raw_json_may_match_ascii_title_prefix(data: &[u8], prefix_lower: &[u8]) -> bool {
    // Fall back to full JSON parsing if any escape sequence exists (such as \uXXXX).
    if data.contains(&b'\\') {
        return true;
    }
    const NEEDLE: &[u8] = b"\"title\"";
    let mut offset = 0;
    while offset + NEEDLE.len() < data.len() {
        let Some(pos) = find_subslice(&data[offset..], NEEDLE) else {
            return false;
        };
        let mut i = offset + pos + NEEDLE.len();
        while i < data.len() && matches!(data[i], b' ' | b'\t' | b'\r' | b'\n') {
            i += 1;
        }
        if i < data.len() && data[i] == b':' {
            i += 1;
            while i < data.len() && matches!(data[i], b' ' | b'\t' | b'\r' | b'\n') {
                i += 1;
            }
            if i < data.len() && data[i] == b'"' {
                let start = i + 1;
                if let Some(window) = data.get(start..start + prefix_lower.len())
                    && window.eq_ignore_ascii_case(prefix_lower)
                {
                    return true;
                }
            }
        }
        offset += pos + NEEDLE.len();
    }
    false
}

/// Reads matching task completion candidates from the cached replica without mutating it.
pub fn completion_task_candidates(
    state_dir: &Path,
    scope_id: &str,
    receipt_id: &str,
    prefix_lower: &str,
    workspace_filter: Option<&str>,
) -> Vec<CompletionTaskCandidate> {
    let workspace_lower = workspace_filter.map(str::to_lowercase);
    let prefix_ascii = prefix_lower.is_ascii();
    let result = read_cached_replica(state_dir, |conn| {
        let revoked: bool = conn
            .query_row(
                "SELECT 1 FROM replica_revoked_receipts WHERE scope_id = ?1 AND receipt_id = ?2 LIMIT 1",
                rusqlite::params![scope_id, receipt_id],
                |_| Ok(true),
            )
            .unwrap_or(false);
        if revoked {
            return Ok(Some(Vec::new()));
        }

        let mut workspaces: Vec<(String, String, String)> = Vec::new();
        {
            let mut stmt =
                conn.prepare("SELECT id, data FROM replica_workspaces WHERE scope_id = ?1")?;
            let mut rows = stmt.query(rusqlite::params![scope_id])?;
            while let Some(row) = rows.next()? {
                let id = row.get_ref(0)?.as_str()?;
                let data = row.get_ref(1)?.as_bytes()?;
                let Ok(parsed) = serde_json::from_slice::<WorkspaceEntityRow<'_>>(data) else {
                    continue;
                };
                let Some(key) = parsed.key else {
                    continue;
                };
                if key.is_empty() || key.len() > 32 {
                    continue;
                }
                let key_lower = key.to_lowercase();
                if let Some(ref filter) = workspace_lower {
                    let name_matches = parsed
                        .name
                        .as_deref()
                        .is_some_and(|name| name.to_lowercase() == *filter);
                    if id.to_lowercase() != *filter && key_lower != *filter && !name_matches {
                        continue;
                    }
                }
                workspaces.push((id.to_owned(), key.into_owned(), key_lower));
            }
        }

        if workspaces.is_empty() {
            return Ok(Some(Vec::new()));
        }
        workspaces.sort_by(|a, b| a.1.cmp(&b.1));

        let mut stmt = conn.prepare(
            "SELECT number, data
             FROM replica_entities
             WHERE scope_id = ?1
               AND workspace_id = ?2
               AND collection = 'tasks'
               AND number > 0
             ORDER BY number ASC",
        )?;

        let mut collected: Vec<(String, i64, String)> = Vec::new();
        'workspaces: for (workspace_id, key, key_lower) in &workspaces {
            let mut rows = stmt.query(rusqlite::params![scope_id, workspace_id])?;
            while let Some(row) = rows.next()? {
                let number = row.get_ref(0)?.as_i64()?;
                let data = row.get_ref(1)?.as_bytes()?;
                let key_matches = key_number_matches_prefix(key_lower, number, prefix_lower);
                if !key_matches
                    && prefix_ascii
                    && !raw_json_may_match_ascii_title_prefix(data, prefix_lower.as_bytes())
                {
                    continue;
                }
                let Ok(parsed) = serde_json::from_slice::<TaskEntityRow<'_>>(data) else {
                    continue;
                };
                if !parsed.deleted_at_is_null {
                    continue;
                }
                let Some(title) = parsed.title else {
                    continue;
                };
                if title.is_empty() || title.len() > 512 {
                    continue;
                }
                if !key_matches && !title.to_lowercase().starts_with(prefix_lower) {
                    continue;
                }
                collected.push((key.clone(), number, title.into_owned()));
                if collected.len() == MAX_CANDIDATES {
                    break 'workspaces;
                }
            }
        }
        Ok(Some(
            collected
                .into_iter()
                .map(|(key, number, title)| CompletionTaskCandidate {
                    value: format!("{key}-{number}"),
                    label: title,
                })
                .collect(),
        ))
    });
    match result {
        Ok(Some(Some(items))) => items,
        _ => Vec::new(),
    }
}
