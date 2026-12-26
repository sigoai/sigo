//! What the person chose for the frame around the panes: the sidebar, the Files rail, the folded
//! Computers and the hidden Bots (SIGO-1212).
//!
//! [`SidebarChromeController`] is the only owner. TSX reads its snapshot and sends intents, and the
//! choices stay on this device. A window that is too narrow hides the sidebar without telling this
//! controller, so it never changes what is stored.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use crate::binding_id::JsId;
use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_types::id::{BotId, EnvironmentId};
use tokio::sync::watch;

use crate::shortcuts::{resolve_data_dir, write_private_file};

const SIDEBAR_CHROME_FILE: &str = "desktop-sidebar-chrome.json";
const SIDEBAR_CHROME_VERSION: u32 = 1;

/// What the person did to a Computer row. No record means that the sidebar decides.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ComputerFold {
    Open,
    Closed,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarChrome {
    pub sidebar_collapsed: bool,
    pub files_rail_open: bool,
    /// By Environment ID.
    pub computers: BTreeMap<EnvironmentId, ComputerFold>,
    pub hidden_bot_ids: BTreeSet<BotId>,
}

#[derive(Serialize, Deserialize)]
struct StoredSidebarChrome {
    version: u32,
    #[serde(flatten)]
    chrome: SidebarChrome,
}

/// The fold a person chose for one Computer, as TSX reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ComputerFoldVm {
    pub environment_id: JsId<EnvironmentId>,
    pub open: bool,
}

/// Read-only view model of [`SidebarChrome`]. Hidden Bots are in the sidebar Bots slice.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarChromeSnapshot {
    pub sidebar_collapsed: bool,
    pub files_rail_open: bool,
    /// Only the Computers the person opened or folded.
    pub computer_folds: Vec<ComputerFoldVm>,
}

impl From<&SidebarChrome> for SidebarChromeSnapshot {
    fn from(chrome: &SidebarChrome) -> Self {
        Self {
            sidebar_collapsed: chrome.sidebar_collapsed,
            files_rail_open: chrome.files_rail_open,
            computer_folds: chrome
                .computers
                .iter()
                .map(|(environment_id, fold)| ComputerFoldVm {
                    environment_id: environment_id.clone().into(),
                    open: *fold == ComputerFold::Open,
                })
                .collect(),
        }
    }
}

#[derive(Clone)]
pub struct SidebarChromeController {
    path: Arc<PathBuf>,
    chrome: watch::Sender<SidebarChrome>,
    /// Held over a change and its write, so the file ends with the last change.
    write: Arc<Mutex<()>>,
}

impl SidebarChromeController {
    #[must_use]
    pub fn from_env() -> Self {
        Self::new(&resolve_data_dir())
    }

    #[must_use]
    pub fn new(data_dir: &Path) -> Self {
        let path = data_dir.join(SIDEBAR_CHROME_FILE);
        Self {
            chrome: watch::Sender::new(load(&path).unwrap_or_default()),
            path: Arc::new(path),
            write: Arc::new(Mutex::new(())),
        }
    }

    #[must_use]
    pub fn chrome(&self) -> SidebarChrome {
        self.chrome.borrow().clone()
    }

    #[must_use]
    pub fn snapshot(&self) -> SidebarChromeSnapshot {
        SidebarChromeSnapshot::from(&*self.chrome.borrow())
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<SidebarChrome> {
        self.chrome.subscribe()
    }

    pub fn toggle_sidebar(&self) {
        self.change(|chrome| chrome.sidebar_collapsed = !chrome.sidebar_collapsed);
    }

    pub fn set_files_rail_open(&self, open: bool) {
        self.change(|chrome| chrome.files_rail_open = open);
    }

    pub fn set_computer_fold(&self, environment_id: &EnvironmentId, fold: ComputerFold) {
        self.change(|chrome| {
            chrome.computers.insert(environment_id.to_owned(), fold);
        });
    }

    pub fn hide_bot(&self, bot_id: &BotId) {
        self.change(|chrome| {
            chrome.hidden_bot_ids.insert(bot_id.to_owned());
        });
    }

    pub fn show_hidden_bots(&self) {
        self.change(|chrome| chrome.hidden_bot_ids.clear());
    }

    fn change(&self, change: impl FnOnce(&mut SidebarChrome)) {
        let _write = self.write.lock().unwrap_or_else(PoisonError::into_inner);
        let mut next = self.chrome();
        change(&mut next);
        if next == *self.chrome.borrow() {
            return;
        }
        // A choice that could not be stored still holds until the app quits.
        if let Err(error) = save(&self.path, &next) {
            tracing::warn!(%error, "failed to store the sidebar layout");
        }
        self.chrome.send_replace(next);
    }
}

fn load(path: &Path) -> Option<SidebarChrome> {
    let raw = std::fs::read_to_string(path).ok()?;
    let stored: StoredSidebarChrome = serde_json::from_str(&raw).ok()?;
    (stored.version == SIDEBAR_CHROME_VERSION).then_some(stored.chrome)
}

fn save(path: &Path, chrome: &SidebarChrome) -> std::io::Result<()> {
    let content = serde_json::to_string(&StoredSidebarChrome {
        version: SIDEBAR_CHROME_VERSION,
        chrome: chrome.clone(),
    })?;
    write_private_file(path, &format!("{content}\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("sigo-chrome-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn file(&self) -> PathBuf {
            self.0.join("desktop-sidebar-chrome.json")
        }

        fn loaded_from(&self, content: &str) -> SidebarChrome {
            std::fs::write(self.file(), content).unwrap();
            SidebarChromeController::new(&self.0).chrome()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    const V1: &str = r#"{"version":1,"sidebarCollapsed":true,"filesRailOpen":true,"computers":{"env-a":"closed","env-b":"open"},"hiddenBotIds":["bot-1"]}"#;

    #[test]
    fn a_v1_file_is_restored() {
        let chrome = TempDir::new().loaded_from(V1);
        assert!(chrome.sidebar_collapsed);
        assert!(chrome.files_rail_open);
        assert_eq!(
            chrome.computers,
            BTreeMap::from([
                ("env-a".parse().unwrap(), ComputerFold::Closed),
                ("env-b".parse().unwrap(), ComputerFold::Open),
            ])
        );
        assert_eq!(
            chrome.hidden_bot_ids,
            BTreeSet::from(["bot-1".parse().unwrap()])
        );
    }

    #[test]
    fn a_missing_corrupt_or_other_version_file_gives_the_defaults() {
        let dir = TempDir::new();
        let missing = SidebarChromeController::new(&dir.0).chrome();
        assert_eq!(missing, SidebarChrome::default());
        assert!(!missing.sidebar_collapsed && !missing.files_rail_open);

        for unusable in [
            "",
            "{\"version\":1,",
            r#"{"sidebarCollapsed":true}"#,
            &V1.replace("closed", "half"),
            &V1.replace("\"version\":1", "\"version\":2"),
        ] {
            assert_eq!(
                dir.loaded_from(unusable),
                SidebarChrome::default(),
                "{unusable}"
            );
        }
    }

    #[test]
    fn every_choice_survives_a_restart_in_a_private_file() {
        let dir = TempDir::new();
        let controller = SidebarChromeController::new(&dir.0);
        controller.toggle_sidebar();
        controller.set_files_rail_open(true);
        controller.set_computer_fold(&"env-a".parse().unwrap(), ComputerFold::Closed);
        controller.hide_bot(&"bot-1".parse().unwrap());
        controller.hide_bot(&"bot-2".parse().unwrap());

        let restarted = SidebarChromeController::new(&dir.0);
        let chrome = restarted.chrome();
        assert!(chrome.sidebar_collapsed && chrome.files_rail_open);
        assert_eq!(chrome.computers.get("env-a"), Some(&ComputerFold::Closed));
        assert_eq!(chrome.hidden_bot_ids.len(), 2);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.file()).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }

        restarted.show_hidden_bots();
        restarted.toggle_sidebar();
        let chrome = SidebarChromeController::new(&dir.0).chrome();
        assert!(chrome.hidden_bot_ids.is_empty() && !chrome.sidebar_collapsed);
    }

    #[test]
    fn an_unchanged_choice_is_neither_written_nor_published() {
        let dir = TempDir::new();
        let controller = SidebarChromeController::new(&dir.0);
        let changes = controller.subscribe();
        controller.set_files_rail_open(false);
        controller.show_hidden_bots();
        assert!(!changes.has_changed().unwrap());
        assert!(!dir.file().exists());
    }
}
