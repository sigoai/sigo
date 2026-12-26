//! Desktop view ownership and preferences (ADR-0086 and ADR-0102).
//!
//! Synchronous NSH commands use the same bounded worker pattern as the Web surface.

use crate::{ChatConnect, ChatTarget, ChatTerminal, ChatTerminals, ChatWatch};
use serde::{Deserialize, Serialize};
use sigo_platform::{private_file::write_private_file, worker::OwnedWorker};
use sigo_types::id::{CoreId, EnvironmentId, IdError, PaneId, TerminalId};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, mpsc};
use tokio::{runtime::Handle, sync::watch};
use tokio_util::sync::CancellationToken;

/// An open view can be selected by its generated key or the pane where it is shown.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatViewId(Arc<str>);

impl AsRef<str> for ChatViewId {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

impl std::str::FromStr for ChatViewId {
    type Err = IdError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        if value.is_empty() {
            return Err(IdError::Empty {
                id_type: "ChatViewId",
            });
        }
        if value.len() > 256 {
            return Err(IdError::TooLong {
                id_type: "ChatViewId",
                max_bytes: 256,
            });
        }
        if value.chars().any(char::is_control) {
            return Err(IdError::InvalidFormat {
                id_type: "ChatViewId",
            });
        }
        Ok(Self(Arc::from(value)))
    }
}

/// A partial selection may inherit missing addresses from the mounted pane.
pub struct ChatSelection {
    pub environment_id: Option<EnvironmentId>,
    pub core_id: Option<CoreId>,
    pub terminal_id: Option<TerminalId>,
}

pub trait ChatViewPort: ChatConnect {
    fn mounted(&self, pane_id: &PaneId) -> Option<ChatTarget>;
    fn computer_name(&self) -> Option<String>;
    fn set_pane_drawn(&self, pane: &PaneId, drawn: bool);
}

#[derive(Debug, thiserror::Error)]
pub enum ChatViewError {
    #[error("Refresh the workbench and select this terminal again.")]
    MissingPane,
    #[error("The Chat view is no longer open. Select the pane and open Chat again.")]
    Closed,
    #[error("unsupported pane view mode '{0}' (expected 'terminal' or 'chat')")]
    InvalidMode(String),
    #[error("Chat is busy. Try again.")]
    Busy,
}

impl ChatSelection {
    fn resolve(self, mounted: Option<&ChatTarget>) -> Result<ChatTarget, ChatViewError> {
        Ok(ChatTarget {
            environment_id: self
                .environment_id
                .or_else(|| mounted.map(|at| at.environment_id.clone()))
                .ok_or(ChatViewError::MissingPane)?,
            core_id: self
                .core_id
                .or_else(|| mounted.map(|at| at.core_id.clone()))
                .ok_or(ChatViewError::MissingPane)?,
            terminal_id: self
                .terminal_id
                .or_else(|| mounted.map(|at| at.terminal_id.clone()))
                .ok_or(ChatViewError::MissingPane)?,
        })
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ViewMode {
    #[default]
    Terminal,
    Chat,
}

impl ViewMode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Terminal => "terminal",
            Self::Chat => "chat",
        }
    }
}

impl std::str::FromStr for ViewMode {
    type Err = ChatViewError;

    fn from_str(raw: &str) -> Result<Self, Self::Err> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "chat" => Ok(Self::Chat),
            "terminal" => Ok(Self::Terminal),
            other => Err(ChatViewError::InvalidMode(other.to_owned())),
        }
    }
}

#[derive(Clone, Default, PartialEq, Eq)]
pub struct ViewModes {
    pub pane_modes: BTreeMap<PaneId, ViewMode>,
    pub terminal_prefs: BTreeMap<TerminalId, ViewMode>,
}

impl ViewModes {
    pub fn for_terminal(&self, id: &TerminalId) -> (ViewMode, bool) {
        self.terminal_prefs
            .get(id)
            .copied()
            .map_or((ViewMode::Terminal, false), |mode| (mode, true))
    }

    pub fn for_pane(&self, pane: &PaneId, terminal: Option<&TerminalId>) -> ViewMode {
        self.pane_modes
            .get(pane)
            .copied()
            .or_else(|| terminal.and_then(|id| self.terminal_prefs.get(id).copied()))
            .unwrap_or_default()
    }
}

#[derive(Default, Serialize, Deserialize)]
struct PersistedViewPrefs {
    terminals: BTreeMap<TerminalId, ViewMode>,
}

fn load_prefs(path: &Path) -> BTreeMap<TerminalId, ViewMode> {
    std::fs::read(path)
        .ok()
        .and_then(|raw| serde_json::from_slice::<PersistedViewPrefs>(&raw).ok())
        .unwrap_or_default()
        .terminals
}

fn save_prefs(path: &Path, terminals: &BTreeMap<TerminalId, ViewMode>) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let payload = PersistedViewPrefs {
        terminals: terminals.clone(),
    };
    if let Ok(bytes) = serde_json::to_vec_pretty(&payload)
        && let Err(error) = write_private_file(path, &bytes)
    {
        tracing::warn!(%error, "could not save Chat view preferences");
    }
}

#[derive(Clone)]
pub struct ChatView {
    pub id: ChatViewId,
    pane_id: PaneId,
    pub chat: ChatTerminal,
    pub closed: CancellationToken,
}

impl ChatView {
    fn matches(&self, key: &ChatViewId) -> bool {
        self.id == *key || self.pane_id.as_str() == key.as_ref()
    }
}

struct OpenView {
    view: ChatView,
    _watch: ChatWatch,
}

impl Drop for OpenView {
    fn drop(&mut self) {
        self.view.closed.cancel();
    }
}

enum Command {
    Open {
        runtime: Handle,
        pane: PaneId,
        selection: ChatSelection,
        reply: mpsc::SyncSender<Result<ChatViewId, ChatViewError>>,
    },
    Mode {
        pane: PaneId,
        terminal: Option<TerminalId>,
        mode: ViewMode,
        reply: mpsc::SyncSender<ViewModes>,
    },
    Close(Option<ChatViewId>, mpsc::SyncSender<()>),
}

#[derive(Clone)]
pub struct ChatViews {
    commands: mpsc::SyncSender<Command>,
    open: watch::Receiver<Vec<ChatView>>,
    modes: watch::Receiver<ViewModes>,
    _owner: OwnedWorker,
}

impl ChatViews {
    pub fn new(state_dir: PathBuf, port: Arc<dyn ChatViewPort>) -> Self {
        let path = state_dir.join("chat-view-prefs.json");
        let initial = ViewModes {
            terminal_prefs: load_prefs(&path),
            ..ViewModes::default()
        };
        let (publish_modes, modes) = watch::channel(initial);
        let (publish_views, open) = watch::channel(Vec::new());
        let (commands, incoming) = mpsc::sync_channel(64);
        let owner = OwnedWorker::new("sigo-chat-views", 1);
        let state = Owner {
            port: Arc::clone(&port),
            terminals: ChatTerminals::new(port),
            open: Vec::new(),
            next_id: 1,
            path,
            publish_modes,
            publish_views,
        };
        if let Err(error) = owner.try_submit(move || state.run(incoming)) {
            tracing::warn!(%error, "could not start the Chat view owner");
        }
        Self {
            commands,
            open,
            modes,
            _owner: owner,
        }
    }

    pub fn modes(&self) -> ViewModes {
        self.modes.borrow().clone()
    }

    pub fn subscribe_modes(&self) -> watch::Receiver<ViewModes> {
        self.modes.clone()
    }

    pub fn view(&self, id: &ChatViewId) -> Result<ChatView, ChatViewError> {
        self.open
            .borrow()
            .iter()
            .rev()
            .find(|view| view.matches(id))
            .cloned()
            .ok_or(ChatViewError::Closed)
    }

    // A full queue rejects repeatable UI commands before accepting a new view or changing a mode.
    fn request<T>(
        &self,
        build: impl FnOnce(mpsc::SyncSender<T>) -> Command,
    ) -> Result<T, ChatViewError> {
        let (reply, response) = mpsc::sync_channel(1);
        self.commands
            .try_send(build(reply))
            .map_err(|_| ChatViewError::Busy)?;
        response.recv().map_err(|_| ChatViewError::Closed)
    }

    pub fn open(
        &self,
        runtime: &Handle,
        pane: &PaneId,
        selection: ChatSelection,
    ) -> Result<ChatViewId, ChatViewError> {
        self.request(|reply| Command::Open {
            runtime: runtime.clone(),
            pane: pane.clone(),
            selection,
            reply,
        })?
    }

    pub fn set_mode(
        &self,
        pane: &PaneId,
        terminal: Option<&TerminalId>,
        mode: ViewMode,
    ) -> Result<ViewModes, ChatViewError> {
        self.request(|reply| Command::Mode {
            pane: pane.clone(),
            terminal: terminal.cloned(),
            mode,
            reply,
        })
    }

    pub fn close(&self, id: &ChatViewId) {
        self.finish(Some(id.clone()));
    }

    pub fn shutdown(&self) {
        self.finish(None);
    }

    fn finish(&self, id: Option<ChatViewId>) {
        // Closing is mandatory even when the queue is full. The owner never waits on NSH.
        let (reply, response) = mpsc::sync_channel(1);
        if self.commands.send(Command::Close(id, reply)).is_ok() {
            let _ = response.recv();
        }
    }
}

struct Owner {
    port: Arc<dyn ChatViewPort>,
    terminals: ChatTerminals,
    open: Vec<OpenView>,
    next_id: u64,
    path: PathBuf,
    publish_modes: watch::Sender<ViewModes>,
    publish_views: watch::Sender<Vec<ChatView>>,
}

impl Owner {
    fn run(mut self, incoming: mpsc::Receiver<Command>) {
        for command in incoming {
            match command {
                Command::Open {
                    runtime,
                    pane,
                    selection,
                    reply,
                } => {
                    let result = self.open(&runtime, pane, selection);
                    let _ = reply.send(result);
                }
                Command::Mode {
                    pane,
                    terminal,
                    mode,
                    reply,
                } => {
                    let modes = self.update_mode(pane, terminal, mode);
                    let _ = reply.send(modes);
                }
                Command::Close(id, reply) => {
                    self.open
                        .retain(|view| id.as_ref().is_some_and(|key| !view.view.matches(key)));
                    self.publish();
                    let _ = reply.send(());
                }
            }
        }
    }

    fn open(
        &mut self,
        runtime: &Handle,
        pane: PaneId,
        selection: ChatSelection,
    ) -> Result<ChatViewId, ChatViewError> {
        let target = selection.resolve(self.port.mounted(&pane).as_ref())?;
        let computer = self
            .port
            .computer_name()
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| "The computer".to_owned());
        let chat = self.terminals.open(target, computer);
        let id = ChatViewId(format!("chat-{}", self.next_id).into());
        self.next_id += 1;
        let watch = chat.watch(runtime);
        self.open.push(OpenView {
            view: ChatView {
                id: id.clone(),
                pane_id: pane,
                chat,
                closed: CancellationToken::new(),
            },
            _watch: watch,
        });
        self.publish();
        Ok(id)
    }

    fn publish(&self) {
        self.publish_views
            .send_replace(self.open.iter().map(|view| view.view.clone()).collect());
    }

    fn update_mode(&self, pane: PaneId, terminal: Option<TerminalId>, mode: ViewMode) -> ViewModes {
        let terminal =
            terminal.or_else(|| self.port.mounted(&pane).map(|target| target.terminal_id));
        let mut next = self.publish_modes.borrow().clone();
        // Keep the terminal mounted and only change surface visibility (ADR-0087 section 4).
        self.port.set_pane_drawn(&pane, mode == ViewMode::Terminal);
        next.pane_modes.insert(pane, mode);
        if let Some(id) = terminal {
            next.terminal_prefs.insert(id, mode);
            save_prefs(&self.path, &next.terminal_prefs);
        }
        self.publish_modes.send_if_modified(|current| {
            if *current == next {
                return false;
            }
            current.clone_from(&next);
            true
        });
        next
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ChatPort;
    use sigo_types::BoxFuture;

    struct Front;

    impl ChatConnect for Front {
        fn port(&self, _: &ChatTarget) -> Option<Arc<dyn ChatPort>> {
            None
        }
        fn changed(&self) -> BoxFuture<'static, ()> {
            Box::pin(std::future::pending())
        }
    }

    impl ChatViewPort for Front {
        fn mounted(&self, _: &PaneId) -> Option<ChatTarget> {
            Some(ChatTarget {
                environment_id: EnvironmentId::from_static("env"),
                core_id: CoreId::from_static("core"),
                terminal_id: TerminalId::from_static("t1"),
            })
        }

        fn computer_name(&self) -> Option<String> {
            None
        }

        fn set_pane_drawn(&self, _: &PaneId, _: bool) {}
    }

    #[test]
    fn defaults_to_terminal_and_persists_per_device_view_preference() {
        let dir =
            std::env::temp_dir().join(format!("sigo-chat-prefs-test-{}", uuid::Uuid::new_v4()));
        let pane = PaneId::from_static("pane");
        let terminal = TerminalId::from_static("t1");
        let views = ChatViews::new(dir.clone(), Arc::new(Front));
        assert_eq!(
            views.modes().for_terminal(&terminal),
            (ViewMode::Terminal, false)
        );
        assert!("invalid".parse::<ViewMode>().is_err());
        let changed = views.set_mode(&pane, None, ViewMode::Chat).unwrap();
        assert_eq!(changed.for_pane(&pane, None), ViewMode::Chat);
        let path = dir.join("chat-view-prefs.json");
        let raw = std::fs::read_to_string(&path).unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&raw).unwrap(),
            serde_json::json!({"terminals":{"t1":"chat"}})
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        drop(views);
        let restarted = ChatViews::new(dir.clone(), Arc::new(Front));
        assert_eq!(
            restarted.modes().for_terminal(&terminal),
            (ViewMode::Chat, true)
        );
        assert_eq!(
            restarted.modes().for_pane(&pane, Some(&terminal)),
            ViewMode::Chat
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_pane_resolves_its_latest_view_and_closes_only_the_requested_generation() {
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let views = ChatViews::new(path, Arc::new(Front));
        let pane = PaneId::from_static("pane");
        let selection = || ChatSelection {
            environment_id: None,
            core_id: None,
            terminal_id: None,
        };
        let handle = Handle::current();
        let first = views.open(&handle, &pane, selection()).unwrap();
        let second = views.open(&handle, &pane, selection()).unwrap();
        let latest = views.view(&"pane".parse().unwrap()).unwrap();
        assert_eq!(latest.id, second);
        views.close(&first);
        assert!(views.view(&first).is_err());
        assert!(!latest.closed.is_cancelled());
        views.close(&"pane".parse().unwrap());
        assert!(latest.closed.is_cancelled());
    }
}
