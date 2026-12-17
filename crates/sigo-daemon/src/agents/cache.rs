//! Atomic owner-only local agent completion & offline overview cache (`cli-cache/local-agents.json`).
//!
//! Matches `apps/host-daemon/src/cli-cache.ts` and `apps/host-daemon/src/cli-agent-cache.ts`.

use std::fs::{self, File, Metadata};
use std::io::{Read, Write};
use std::path::Path;

#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::agents::inbox::{AgentState, InboxEntry, InboxGroup};
use crate::paths::ensure_private_socket_dir;

pub const CLI_CACHE_DIR: &str = "cli-cache";
pub const LOCAL_AGENT_CACHE_FILE: &str = "local-agents.json";
pub const MAX_CACHED_NAMES: usize = 1_000;
pub const MAX_CACHE_BYTES: u64 = 2 * 1024 * 1024;
pub const MAX_CACHED_NAME_BYTES: usize = 512;
pub const MAX_TIMESTAMP: u64 = 8_640_000_000_000_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CachedLocalAgent {
    pub name: String,
    pub needs_you: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CachedLocalAgentsSnapshot {
    pub observed_at: u64,
    pub agents: Vec<CachedLocalAgent>,
}

/// Builds a `CachedLocalAgentsSnapshot` from projected Inbox entries matching `cli-agent-cache.ts`.
pub fn build_local_agents_snapshot(
    observed_at: u64,
    entries: &[InboxEntry],
) -> CachedLocalAgentsSnapshot {
    let agents = entries
        .iter()
        .filter(|entry| entry.state.is_some())
        .take(MAX_CACHED_NAMES)
        .filter(|entry| !entry.title.is_empty() && entry.title.len() <= MAX_CACHED_NAME_BYTES)
        .map(|entry| CachedLocalAgent {
            name: entry.title.clone(),
            needs_you: entry.state == Some(AgentState::Blocked)
                && entry.group == InboxGroup::Attention,
        })
        .collect();
    CachedLocalAgentsSnapshot {
        observed_at,
        agents,
    }
}

/// Atomically writes `<stateDir>/cli-cache/local-agents.json` with `0700`/`0600` owner-only
/// permissions (`write` temp + `rename`).
pub fn write_local_agents_cache(
    state_dir: &Path,
    observed_at: u64,
    entries: &[InboxEntry],
) -> std::io::Result<()> {
    ensure_private_socket_dir(state_dir).map_err(|err| {
        std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            format!("state directory is not private: {err}"),
        )
    })?;
    let cache_dir = state_dir.join(CLI_CACHE_DIR);
    ensure_private_socket_dir(&cache_dir).map_err(|err| {
        std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            format!("cli-cache directory is not private: {err}"),
        )
    })?;

    let snapshot = build_local_agents_snapshot(observed_at, entries);
    let bytes = serde_json::to_vec(&snapshot)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;
    if bytes.len() as u64 > MAX_CACHE_BYTES {
        return Ok(());
    }

    let tmp_path = cache_dir.join(Uuid::new_v4().to_string());
    let write_res = (|| -> std::io::Result<()> {
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            opts.mode(0o600);
        }
        let mut file = opts.open(&tmp_path)?;
        file.write_all(&bytes)?;
        file.flush()?;
        drop(file);
        fs::rename(&tmp_path, cache_dir.join(LOCAL_AGENT_CACHE_FILE))?;
        Ok(())
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    write_res
}

/// Reads and validates `<stateDir>/cli-cache/local-agents.json` synchronously without following
/// symlinks or trusting group/world-accessible paths.
pub fn read_local_agents_cache(state_dir: &Path) -> Option<CachedLocalAgentsSnapshot> {
    let cache_dir = state_dir.join(CLI_CACHE_DIR);
    let state_meta = fs::symlink_metadata(state_dir).ok()?;
    let cache_meta = fs::symlink_metadata(&cache_dir).ok()?;
    if !is_private_dir(&state_meta) || !is_private_dir(&cache_meta) {
        return None;
    }

    let path = cache_dir.join(LOCAL_AGENT_CACHE_FILE);
    let file = open_no_follow(&path)?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || !is_private_file(&meta) || meta.len() > MAX_CACHE_BYTES {
        return None;
    }

    let expected_len = usize::try_from(meta.len()).ok()?;
    let mut bytes = Vec::with_capacity(expected_len + 1);
    file.take(MAX_CACHE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() != expected_len {
        return None;
    }

    let parsed: CachedLocalAgentsSnapshot = serde_json::from_slice(&bytes).ok()?;
    if parsed.observed_at > MAX_TIMESTAMP || parsed.agents.len() > MAX_CACHED_NAMES {
        return None;
    }
    if parsed
        .agents
        .iter()
        .any(|a| a.name.is_empty() || a.name.len() > MAX_CACHED_NAME_BYTES)
    {
        return None;
    }
    Some(parsed)
}

fn open_no_follow(path: &Path) -> Option<File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    options.open(path).ok()
}

#[cfg(unix)]
fn current_uid() -> u32 {
    // SAFETY: `getuid` has no preconditions and always returns the process real UID.
    unsafe { libc::getuid() }
}

fn is_owned_by_current_uid(meta: &Metadata) -> bool {
    #[cfg(unix)]
    {
        meta.uid() == current_uid()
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
        (meta.permissions().mode() & 0o077) == 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn is_private_file(meta: &Metadata) -> bool {
    if !meta.is_file() || !is_owned_by_current_uid(meta) {
        return false;
    }
    #[cfg(unix)]
    {
        (meta.permissions().mode() & 0o077) == 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::agents::inbox::{InboxMark, TerminalReference};

    fn temp_dir(label: &str) -> PathBuf {
        let dir = PathBuf::from("/tmp").join(format!("sigo-cache-{label}-{}", Uuid::new_v4()));
        ensure_private_socket_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn roundtrips_cjk_local_agents_with_private_permissions() {
        let dir = temp_dir("cjk");
        let entries = vec![
            InboxEntry {
                reference: TerminalReference {
                    environment_id: "env-1".to_owned(),
                    core_id: "core-1".to_owned(),
                    address: "t1".to_owned(),
                },
                created_at: Some(1000),
                group: InboxGroup::Attention,
                state: Some(AgentState::Blocked),
                title: "审阅; $(false) / Codex.v2".to_owned(),
                agent: Some("claude-code".to_owned()),
                kind: Some("question".to_owned()),
                message: Some("继续吗？".to_owned()),
                progress: None,
                since: Some(2000),
                turn: 1,
                parent: None,
                detached: false,
                cwd: None,
                request: None,
                mark: InboxMark::default(),
                permission: None,
            },
            InboxEntry {
                reference: TerminalReference {
                    environment_id: "env-1".to_owned(),
                    core_id: "core-1".to_owned(),
                    address: "t2".to_owned(),
                },
                created_at: Some(1000),
                group: InboxGroup::Active,
                state: Some(AgentState::Working),
                title: "构建 🚀".to_owned(),
                agent: Some("codex".to_owned()),
                kind: None,
                message: None,
                progress: None,
                since: Some(3000),
                turn: 1,
                parent: None,
                detached: false,
                cwd: None,
                request: None,
                mark: InboxMark::default(),
                permission: None,
            },
        ];

        write_local_agents_cache(&dir, 1_700_000_000_000, &entries).unwrap();
        let read = read_local_agents_cache(&dir).expect("cache must be readable");
        assert_eq!(read.observed_at, 1_700_000_000_000);
        assert_eq!(
            read.agents,
            vec![
                CachedLocalAgent {
                    name: "审阅; $(false) / Codex.v2".to_owned(),
                    needs_you: true,
                },
                CachedLocalAgent {
                    name: "构建 🚀".to_owned(),
                    needs_you: false,
                },
            ]
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
