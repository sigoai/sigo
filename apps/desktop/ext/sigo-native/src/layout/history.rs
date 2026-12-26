//! Per-target Reopen Closed history and last Space persistence.

use super::{
    CLOSED_HISTORY_FILE, CLOSED_HISTORY_VERSION, ConnectedCoreHandle, LAST_SPACES_FILE, SpaceId,
};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_layout_client::{ClosedEntry, ClosedHistoryStore};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// Preserve Reopen Closed history in a private file across Desktop restarts (DP-060).
pub(super) struct FileClosedHistoryStore {
    pub(super) path: PathBuf,
}

#[derive(Serialize, Deserialize)]
struct ClosedHistoryFile<T> {
    version: u32,
    entries: T,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum StoredClosedHistory {
    Versioned(ClosedHistoryFile<Vec<ClosedEntry>>),
    Unversioned(Vec<ClosedEntry>),
}

impl FileClosedHistoryStore {
    pub(super) fn new(handle: &ConnectedCoreHandle) -> Self {
        let state_dir = if handle.location.is_machine() {
            let id = Sha256::digest(handle.core_id.as_str().as_bytes());
            handle
                .state_dir
                .join("machine-layouts")
                .join(URL_SAFE_NO_PAD.encode(id))
        } else {
            handle.state_dir.clone()
        };
        Self {
            path: state_dir.join(CLOSED_HISTORY_FILE),
        }
    }
}

impl ClosedHistoryStore for FileClosedHistoryStore {
    fn load(&self) -> Vec<ClosedEntry> {
        let Ok(raw) = std::fs::read_to_string(&self.path) else {
            return Vec::new();
        };
        match serde_json::from_str(&raw) {
            Ok(StoredClosedHistory::Versioned(file)) if file.version == CLOSED_HISTORY_VERSION => {
                file.entries
            }
            Ok(StoredClosedHistory::Unversioned(entries)) => entries,
            _ => Vec::new(),
        }
    }

    fn save(&self, entries: &[ClosedEntry]) {
        let Some(parent) = self.path.parent() else {
            return;
        };
        let result = (|| -> std::io::Result<()> {
            std::fs::create_dir_all(parent)?;
            let bytes = serde_json::to_vec(&ClosedHistoryFile {
                version: CLOSED_HISTORY_VERSION,
                entries,
            })?;
            sigo_platform::private_file::write_private_file(&self.path, &bytes)
        })();
        if let Err(error) = result {
            tracing::warn!(%error, "could not save Reopen Closed history");
        }
    }
}

/// Where the last Space of a target is kept: its core ID, after its Computer when that is another
/// one, because core IDs repeat across Computers.
pub(super) fn last_space_key(handle: &ConnectedCoreHandle) -> String {
    if handle.origin.is_local() {
        handle.core_id.to_string()
    } else {
        format!("{}/{}", handle.environment_id, handle.core_id)
    }
}

/// The Space last in front on each target; empty when the file cannot be read.
pub(super) fn load_last_spaces(state_dir: &Path) -> BTreeMap<String, SpaceId> {
    std::fs::read_to_string(state_dir.join(LAST_SPACES_FILE))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub(super) fn save_last_space(state_dir: &Path, key: &str, space_id: &SpaceId) {
    let mut spaces = load_last_spaces(state_dir);
    if spaces.insert(key.to_owned(), space_id.to_owned()).as_ref() == Some(space_id) {
        return;
    }
    let saved = std::fs::create_dir_all(state_dir)
        .and_then(|()| serde_json::to_string(&spaces).map_err(std::io::Error::from))
        .and_then(|json| std::fs::write(state_dir.join(LAST_SPACES_FILE), json));
    if let Err(error) = saved {
        tracing::warn!(%error, "could not save the last used Space");
    }
}
