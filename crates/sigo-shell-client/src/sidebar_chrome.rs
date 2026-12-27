//! What the person chose for the frame around the panes: the sidebar, the Files rail, the Computers
//! it lists, what is folded in it and the hidden Bots (SIGO-1212, Decision 0212).
//!
//! [`SidebarChromeController`] is the only owner. TSX reads its snapshot and sends intents, and the
//! choices stay on this device. A window that is too narrow hides the sidebar without telling this
//! controller, so it never changes what is stored.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use sigo_types::id::{BotId, CoreId, EnvironmentId};
use tokio::sync::{mpsc, oneshot, watch};

use sigo_platform::worker::OwnedWorker;

use crate::slices::ComputerFilter;

const SIDEBAR_CHROME_FILE: &str = "desktop-sidebar-chrome.json";
const SIDEBAR_CHROME_VERSION: u32 = 2;

/// What the person did to the row of a Computer or a Remote machine. No record means that the
/// sidebar decides.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Fold {
    Open,
    Closed,
}

impl Fold {
    #[must_use]
    pub const fn from_open(open: bool) -> Self {
        if open { Self::Open } else { Self::Closed }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarChrome {
    pub sidebar_collapsed: bool,
    pub files_rail_open: bool,
    pub computer_filter: ComputerFilter,
    /// By Environment ID.
    pub computers: BTreeMap<EnvironmentId, Fold>,
    /// By Environment ID, then by the core ID of the Remote machine there.
    pub machines: BTreeMap<EnvironmentId, BTreeMap<CoreId, Fold>>,
    pub hidden_bot_ids: BTreeSet<BotId>,
}

#[derive(Serialize)]
struct StoredSidebarChrome<'a> {
    version: u32,
    #[serde(flatten)]
    chrome: &'a SidebarChrome,
}

#[derive(Deserialize)]
struct StoredVersion {
    version: u32,
}

/// Version 1 had no filter, and Remote machines did not fold.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SidebarChromeV1 {
    sidebar_collapsed: bool,
    files_rail_open: bool,
    computers: BTreeMap<EnvironmentId, Fold>,
    hidden_bot_ids: BTreeSet<BotId>,
}

impl From<SidebarChromeV1> for SidebarChrome {
    fn from(v1: SidebarChromeV1) -> Self {
        Self {
            sidebar_collapsed: v1.sidebar_collapsed,
            files_rail_open: v1.files_rail_open,
            computers: v1.computers,
            hidden_bot_ids: v1.hidden_bot_ids,
            ..Self::default()
        }
    }
}

enum Change {
    ToggleSidebar,
    FilesRail(bool),
    Fold(EnvironmentId, Fold),
    FoldMachine(EnvironmentId, CoreId, Fold),
    Show(ComputerFilter, EnvironmentId),
    ShowAll,
    Hide(BotId),
    ShowHidden,
}

impl Change {
    fn apply(self, chrome: &mut SidebarChrome) {
        match self {
            Self::ToggleSidebar => chrome.sidebar_collapsed = !chrome.sidebar_collapsed,
            Self::FilesRail(open) => chrome.files_rail_open = open,
            Self::Fold(id, fold) => {
                chrome.computers.insert(id, fold);
            }
            Self::FoldMachine(id, machine, fold) => {
                chrome.machines.entry(id).or_default().insert(machine, fold);
            }
            Self::Show(filter, id) => {
                chrome.computer_filter = filter;
                if chrome.computers.get(&id) == Some(&Fold::Closed) {
                    chrome.computers.remove(&id);
                }
            }
            Self::ShowAll => chrome.computer_filter = ComputerFilter::All,
            Self::Hide(id) => {
                chrome.hidden_bot_ids.insert(id);
            }
            Self::ShowHidden => chrome.hidden_bot_ids.clear(),
        }
    }
}

#[derive(Clone)]
pub struct SidebarChromeController {
    commands: mpsc::Sender<(Change, oneshot::Sender<()>)>,
    chrome: watch::Receiver<SidebarChrome>,
}

impl SidebarChromeController {
    /// The composition root runs the returned owner on its tracked runtime.
    pub fn new(data_dir: &Path) -> (Self, impl Future<Output = ()> + Send + 'static) {
        let path = Arc::new(data_dir.join(SIDEBAR_CHROME_FILE));
        let mut current = load(&path).unwrap_or_default();
        let (published, chrome) = watch::channel(current.clone());
        let (commands, mut queue) = mpsc::channel::<(Change, oneshot::Sender<()>)>(32);
        let owner = async move {
            let storage = OwnedWorker::new("sidebar-chrome", 1);
            while let Some((change, reply)) = queue.recv().await {
                let mut next = current.clone();
                change.apply(&mut next);
                if next != current {
                    let file = Arc::clone(&path);
                    let value = next.clone();
                    // A choice that could not be stored still holds until the app quits.
                    if let Err(error) = storage
                        .run(move || save(&file, &value))
                        .await
                        .and_then(std::convert::identity)
                    {
                        tracing::warn!(%error, "failed to store the sidebar layout");
                    }
                    current = next;
                    published.send_replace(current.clone());
                }
                let _ = reply.send(());
            }
        };
        (Self { commands, chrome }, owner)
    }

    #[must_use]
    pub fn chrome(&self) -> SidebarChrome {
        self.chrome.borrow().clone()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<SidebarChrome> {
        self.chrome.clone()
    }

    pub async fn toggle_sidebar(&self) {
        self.change(Change::ToggleSidebar).await;
    }

    pub async fn set_files_rail_open(&self, open: bool) {
        self.change(Change::FilesRail(open)).await;
    }

    pub async fn set_computer_fold(&self, environment_id: &EnvironmentId, fold: Fold) {
        self.change(Change::Fold(environment_id.clone(), fold))
            .await;
    }

    pub async fn set_machine_fold(
        &self,
        environment_id: &EnvironmentId,
        machine_id: &CoreId,
        fold: Fold,
    ) {
        self.change(Change::FoldMachine(
            environment_id.clone(),
            machine_id.clone(),
            fold,
        ))
        .await;
    }

    /// Lists one Computer, `environment_id`, which is not left folded: nothing else is there to see.
    pub async fn show_computer(&self, filter: ComputerFilter, environment_id: &EnvironmentId) {
        self.change(Change::Show(filter, environment_id.clone()))
            .await;
    }

    pub async fn show_all_computers(&self) {
        self.change(Change::ShowAll).await;
    }

    pub async fn hide_bot(&self, bot_id: &BotId) {
        self.change(Change::Hide(bot_id.clone())).await;
    }

    pub async fn show_hidden_bots(&self) {
        self.change(Change::ShowHidden).await;
    }

    async fn change(&self, change: Change) {
        let (reply, done) = oneshot::channel();
        if self.commands.send((change, reply)).await.is_err() || done.await.is_err() {
            tracing::warn!("sidebar owner stopped before applying a change");
        }
    }
}

fn load(path: &Path) -> Option<SidebarChrome> {
    let raw = std::fs::read_to_string(path).ok()?;
    let StoredVersion { version } = serde_json::from_str(&raw).ok()?;
    match version {
        1 => serde_json::from_str::<SidebarChromeV1>(&raw)
            .ok()
            .map(Into::into),
        SIDEBAR_CHROME_VERSION => serde_json::from_str(&raw).ok(),
        _ => None,
    }
}

fn save(path: &Path, chrome: &SidebarChrome) -> std::io::Result<()> {
    let content = serde_json::to_string(&StoredSidebarChrome {
        version: SIDEBAR_CHROME_VERSION,
        chrome,
    })?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    sigo_platform::private_file::write_private_file(path, format!("{content}\n").as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct TempDir(PathBuf, tokio::task::JoinSet<()>);

    impl TempDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("sigo-chrome-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir, tokio::task::JoinSet::new())
        }

        fn controller(&mut self) -> SidebarChromeController {
            let (controller, owner) = SidebarChromeController::new(&self.0);
            self.1.spawn(owner);
            controller
        }

        fn file(&self) -> PathBuf {
            self.0.join("desktop-sidebar-chrome.json")
        }

        fn loaded_from(&self, content: &str) -> SidebarChrome {
            std::fs::write(self.file(), content).unwrap();
            SidebarChromeController::new(&self.0).0.chrome()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    const V1: &str = r#"{"version":1,"sidebarCollapsed":true,"filesRailOpen":true,"computers":{"env-a":"closed","env-b":"open"},"hiddenBotIds":["bot-1"]}"#;

    const V2: &str = r#"{"version":2,"sidebarCollapsed":false,"filesRailOpen":false,"computerFilter":{"computer":"env-b"},"computers":{},"machines":{"env-a":{"box":"open"}},"hiddenBotIds":[]}"#;

    #[test]
    fn a_v2_file_is_restored() {
        let chrome = TempDir::new().loaded_from(V2);
        assert_eq!(
            chrome.computer_filter,
            ComputerFilter::Computer("env-b".parse().unwrap())
        );
        assert_eq!(
            chrome.machines,
            BTreeMap::from([(
                "env-a".parse().unwrap(),
                BTreeMap::from([("box".parse().unwrap(), Fold::Open)])
            )])
        );
        for (stored, filter) in [
            ("\"this\"", ComputerFilter::This),
            ("\"all\"", ComputerFilter::All),
        ] {
            let file = V2.replace(r#"{"computer":"env-b"}"#, stored);
            assert_eq!(TempDir::new().loaded_from(&file).computer_filter, filter);
        }
    }

    #[tokio::test]
    async fn a_computer_that_is_shown_alone_is_not_left_folded() {
        let mut dir = TempDir::new();
        let controller = dir.controller();
        let (a, b) = ("env-a".parse().unwrap(), "env-b".parse().unwrap());
        controller.set_computer_fold(&a, Fold::Closed).await;
        controller.set_computer_fold(&b, Fold::Closed).await;
        controller
            .show_computer(ComputerFilter::Computer(b.clone()), &b)
            .await;
        assert_eq!(
            controller.chrome().computers,
            BTreeMap::from([(a, Fold::Closed)])
        );
        controller.show_all_computers().await;
        assert_eq!(controller.chrome().computer_filter, ComputerFilter::All);
    }

    #[test]
    fn a_v1_file_keeps_its_choices_and_lists_this_computer() {
        let chrome = TempDir::new().loaded_from(V1);
        assert!(chrome.sidebar_collapsed);
        assert!(chrome.files_rail_open);
        assert_eq!(chrome.computer_filter, ComputerFilter::This);
        assert!(chrome.machines.is_empty());
        assert_eq!(
            chrome.computers,
            BTreeMap::from([
                ("env-a".parse().unwrap(), Fold::Closed),
                ("env-b".parse().unwrap(), Fold::Open),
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
        let missing = SidebarChromeController::new(&dir.0).0.chrome();
        assert_eq!(missing, SidebarChrome::default());
        assert!(!missing.sidebar_collapsed && !missing.files_rail_open);

        for unusable in [
            "",
            "{\"version\":1,",
            r#"{"sidebarCollapsed":true}"#,
            &V1.replace("closed", "half"),
            // A file of version 2 names its filter.
            &V1.replace("\"version\":1", "\"version\":2"),
            &V2.replace("\"version\":2", "\"version\":3"),
        ] {
            assert_eq!(
                dir.loaded_from(unusable),
                SidebarChrome::default(),
                "{unusable}"
            );
        }
    }

    #[tokio::test]
    async fn every_choice_survives_a_restart_in_a_private_file() {
        let mut dir = TempDir::new();
        let controller = dir.controller();
        controller.toggle_sidebar().await;
        controller.set_files_rail_open(true).await;
        controller
            .set_computer_fold(&"env-a".parse().unwrap(), Fold::Closed)
            .await;
        controller
            .set_machine_fold(
                &"env-a".parse().unwrap(),
                &"box".parse().unwrap(),
                Fold::Open,
            )
            .await;
        let shown = "env-b".parse().unwrap();
        controller
            .show_computer(
                ComputerFilter::Computer(EnvironmentId::clone(&shown)),
                &shown,
            )
            .await;
        controller.hide_bot(&"bot-1".parse().unwrap()).await;
        controller.hide_bot(&"bot-2".parse().unwrap()).await;

        let restarted = dir.controller();
        let chrome = restarted.chrome();
        assert!(chrome.sidebar_collapsed && chrome.files_rail_open);
        assert_eq!(chrome.computers.get("env-a"), Some(&Fold::Closed));
        assert_eq!(chrome.machines["env-a"]["box"], Fold::Open);
        assert_eq!(chrome.computer_filter, ComputerFilter::Computer(shown));
        assert_eq!(chrome.hidden_bot_ids.len(), 2);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.file()).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }

        restarted.show_hidden_bots().await;
        restarted.toggle_sidebar().await;
        let chrome = SidebarChromeController::new(&dir.0).0.chrome();
        assert!(chrome.hidden_bot_ids.is_empty() && !chrome.sidebar_collapsed);
    }

    #[tokio::test]
    async fn an_unchanged_choice_is_neither_written_nor_published() {
        let mut dir = TempDir::new();
        let controller = dir.controller();
        let changes = controller.subscribe();
        controller.set_files_rail_open(false).await;
        controller.show_hidden_bots().await;
        assert!(!changes.has_changed().unwrap());
        assert!(!dir.file().exists());
    }
    #[tokio::test]
    async fn concurrent_sidebar_commands_are_serialized_and_survive_restart() {
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let (controller, task) = SidebarChromeController::new(&path);
        let mut owners = tokio::task::JoinSet::new();
        owners.spawn(task);
        let ((), ()) = tokio::join!(
            controller.toggle_sidebar(),
            controller.set_files_rail_open(true)
        );
        let snapshot = controller.chrome();
        assert!(snapshot.sidebar_collapsed && snapshot.files_rail_open);
        drop(controller);
        owners.join_next().await.unwrap().unwrap();
        let (restarted, _) = SidebarChromeController::new(&path);
        assert_eq!(restarted.chrome(), snapshot);
        std::fs::remove_dir_all(path).unwrap();
    }
}
