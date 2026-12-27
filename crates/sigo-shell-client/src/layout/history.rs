//! Per-target Reopen Closed history and last Space persistence.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_environment_client::ConnectedCoreHandle;
use sigo_layout_client::{ClosedEntry, ClosedHistoryStore};
use sigo_types::id::SpaceId;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const CLOSED_HISTORY_FILE: &str = "closed-history.json";
const CLOSED_HISTORY_VERSION: u32 = 2;
const LAST_SPACES_FILE: &str = "last-spaces.json";

/// Preserve Reopen Closed history in a private file across Desktop restarts (DP-060).
pub struct FileClosedHistoryStore {
    path: PathBuf,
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
    pub fn new(handle: &ConnectedCoreHandle) -> Self {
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
pub fn last_space_key(handle: &ConnectedCoreHandle) -> String {
    if handle.origin.is_local() {
        handle.core_id.to_string()
    } else {
        format!("{}/{}", handle.environment_id, handle.core_id)
    }
}

/// The Space last in front on each target; empty when the file cannot be read.
pub fn load_last_spaces(state_dir: &Path) -> BTreeMap<String, SpaceId> {
    std::fs::read_to_string(state_dir.join(LAST_SPACES_FILE))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn save_last_space(state_dir: &Path, key: &str, space_id: &SpaceId) {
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

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_types::id::PaneId;

    #[test]
    fn closed_history_upgrades_unversioned_entries_and_persists_tab_focus() {
        let dir =
            std::env::temp_dir().join(format!("sigo-closed-history-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = FileClosedHistoryStore {
            path: dir.join(CLOSED_HISTORY_FILE),
        };
        std::fs::write(
            &store.path,
            r#"[{
            "id": "undo",
            "label": "Cargo",
            "isTab": true,
            "closedSpaceJson": "{}",
            "paneId": null,
            "spaceIndex": 0,
            "tabIndex": 1,
            "sharedTerminals": []
        }]"#,
        )
        .unwrap();
        let mut entries = store.load();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].focused_pane_id, None);
        entries[0].focused_pane_id = Some(PaneId::from_static("p-right"));
        store.save(&entries);
        assert_eq!(store.load(), entries);
        let saved = std::fs::read_to_string(&store.path).unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&saved).unwrap()["version"],
            2
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn last_space_is_kept_for_each_core_and_a_broken_file_is_ignored() {
        let dir = std::env::temp_dir().join(format!("sigo-last-spaces-{}", uuid::Uuid::new_v4()));
        assert!(load_last_spaces(&dir).is_empty());
        save_last_space(&dir, "core-a", &SpaceId::from_static("sp-1"));
        save_last_space(&dir, "core-b", &SpaceId::from_static("sp-9"));
        save_last_space(&dir, "core-a", &SpaceId::from_static("sp-2"));
        let spaces = load_last_spaces(&dir);
        assert_eq!(spaces["core-a"].as_str(), "sp-2");
        assert_eq!(spaces["core-b"].as_str(), "sp-9");
        std::fs::write(dir.join(LAST_SPACES_FILE), "{not json").unwrap();
        assert!(load_last_spaces(&dir).is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
