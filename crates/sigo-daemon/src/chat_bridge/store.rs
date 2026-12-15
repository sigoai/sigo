//! Conversation record persistence and atomic PID claim lock for the Chat bridge
//! (ADR-0012, SIGO-860; mirrors `contexts/conversations/src/server/bridge-conversation.ts`).

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Settings chosen from Chat in a conversation, keyed by setting id.
pub type ConfigChoices = BTreeMap<String, String>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedSession {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config: Option<ConfigChoices>,
}

/// Reads the conversation record created by an earlier bridge run in this terminal, if valid.
pub fn recorded_session(file: &Path) -> Option<RecordedSession> {
    let raw = fs::read_to_string(file).ok()?;
    let parsed: RecordedSession = serde_json::from_str(&raw).ok()?;
    if parsed.session_id.is_empty() || parsed.session_id.len() > 256 {
        return None;
    }
    if let Some(ref cfg) = parsed.config {
        for (k, v) in cfg {
            if k.is_empty() || k.len() > 128 || v.is_empty() || v.len() > 256 {
                return None;
            }
        }
    }
    Some(parsed)
}

/// Persists the conversation session id and chosen settings with owner-only permissions.
pub fn record_session(
    file: &Path,
    session_id: &str,
    config: Option<&ConfigChoices>,
) -> std::io::Result<()> {
    if let Some(parent) = file.parent() {
        create_private_dir(parent)?;
    }
    let payload = RecordedSession {
        session_id: session_id.to_owned(),
        config: config.cloned(),
    };
    let json = serde_json::to_string(&payload).map_err(std::io::Error::other)?;
    write_private_file(file, json.as_bytes())
}

fn lock_path(file: &Path) -> PathBuf {
    let mut os = file.as_os_str().to_os_string();
    os.push(".lock");
    PathBuf::from(os)
}

#[cfg(unix)]
fn is_pid_running(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    let Ok(raw_pid) = i32::try_from(pid) else {
        return false;
    };
    // SAFETY: `kill(pid, 0)` checks process existence without delivering a signal.
    let rc = unsafe { libc::kill(raw_pid, 0) };
    if rc == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(not(unix))]
fn is_pid_running(_pid: u32) -> bool {
    false
}

/// Atomically claims `file` for this bridge process using hard-link lock creation so two bridges
/// never open the same conversation simultaneously. Stale locks whose PID exited are reclaimed.
pub fn claim_conversation(file: &Path) -> std::io::Result<bool> {
    if let Some(parent) = file.parent() {
        create_private_dir(parent)?;
    }
    let lock = lock_path(file);
    let pid = std::process::id();
    let mut temp_os = lock.as_os_str().to_os_string();
    temp_os.push(format!(".{pid}"));
    let temp = PathBuf::from(temp_os);

    write_private_file(&temp, pid.to_string().as_bytes())?;
    let mut claimed = false;
    for _ in 0..2 {
        if fs::hard_link(&temp, &lock).is_ok() {
            claimed = true;
            break;
        }
        let holder = fs::read_to_string(&lock)
            .ok()
            .and_then(|s| s.trim().parse::<u32>().ok());
        if holder.is_some_and(is_pid_running) {
            break;
        }
        let _ = fs::remove_file(&lock);
    }
    let _ = fs::remove_file(&temp);
    Ok(claimed)
}

/// Releases this process's claim on `file` if it still owns the lock.
pub fn release_conversation(file: &Path) {
    let lock = lock_path(file);
    let pid_str = std::process::id().to_string();
    if fs::read_to_string(&lock).ok().as_deref() == Some(pid_str.as_str()) {
        let _ = fs::remove_file(&lock);
    }
}

fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        builder.mode(0o700);
    }
    builder.create(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

fn write_private_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    fs::write(path, bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn records_and_claims_conversation_atomically() {
        let dir = PathBuf::from("/tmp").join(format!("sigo-bridge-store-{}", Uuid::new_v4()));
        let file = dir.join("conversations").join("c1.json");
        assert!(claim_conversation(&file).unwrap());
        // Second claim from same live PID fails because the PID is running.
        assert!(!claim_conversation(&file).unwrap());

        let mut choices = ConfigChoices::new();
        choices.insert("mode".to_owned(), "plan".to_owned());
        record_session(&file, "sess-123", Some(&choices)).unwrap();
        let loaded = recorded_session(&file).unwrap();
        assert_eq!(loaded.session_id, "sess-123");
        assert_eq!(
            loaded.config.unwrap().get("mode").map(String::as_str),
            Some("plan")
        );

        release_conversation(&file);
        assert!(claim_conversation(&file).unwrap());
        release_conversation(&file);
        let _ = fs::remove_dir_all(&dir);
    }
}
