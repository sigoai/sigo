//! Workbench ownership for local and remote terminal sessions.

mod catalog;
mod commands;
mod connection;
mod panes;
mod streams;
#[cfg(test)]
mod tests;

pub use catalog::{ActiveCatalog, computer_label, computer_offline};
pub use commands::PaneAction;
use connection::LocalState;
pub use panes::MountPane;
use sigo_environment_client::{
    ConnectedCoreHandle, EnvironmentClient, EnvironmentClientError, EnvironmentConnectionSnapshot,
    WindowDemand, WindowForeground,
};
use sigo_terminal_client::{
    InteractionError, TerminalClientError, TerminalInteractionController, TerminalPane,
};
use sigo_types::id::{PaneId, TerminalId};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use streams::Streams;
use tokio::sync::watch;

#[derive(Debug, thiserror::Error)]
pub enum WorkbenchError {
    #[error("Computer offline")]
    Offline,
    #[error("connection cancelled")]
    Cancelled,
    #[error("local environment not connected")]
    Disconnected,
    #[error("workbench window is closed")]
    Closed,
    #[error("The active computer changed.")]
    TargetChanged,
    #[error("pane not mounted: {0}")]
    PaneNotFound(PaneId),
    #[error("no local herdr-core target available")]
    NoCore,
    #[error("no terminals found in local core catalog")]
    NoTerminal,
    #[error("no ready local core target to create terminal")]
    NoCreationTarget,
    #[error("layout edit conflict at version {0}")]
    Conflict(u64),
    #[error("layout edit rejected: {0}")]
    Rejected(String),
    #[error("Try creating the terminal again.")]
    InvalidCreation,
    #[error("Refresh the workbench and open the terminal again.")]
    InvalidPane,
    #[error("{0}")]
    Notice(String),
    #[error("{message}")]
    ComputerOffline {
        message: String,
        #[source]
        source: Box<EnvironmentClientError>,
    },
    #[error(transparent)]
    Environment(Box<EnvironmentClientError>),
    #[error(transparent)]
    Terminal(Box<TerminalClientError>),
    #[error(transparent)]
    Recovery(#[from] Arc<TerminalClientError>),
    #[error(transparent)]
    Interaction(Box<InteractionError>),
}

impl From<EnvironmentClientError> for WorkbenchError {
    fn from(error: EnvironmentClientError) -> Self {
        Self::Environment(Box::new(error))
    }
}

impl From<TerminalClientError> for WorkbenchError {
    fn from(error: TerminalClientError) -> Self {
        Self::Terminal(Box::new(error))
    }
}

impl From<InteractionError> for WorkbenchError {
    fn from(error: InteractionError) -> Self {
        Self::Interaction(Box::new(error))
    }
}

/// A consistent observation of the mounted terminals, used by the native signal adapter.
pub struct WorkbenchObservation {
    pub environment: Option<EnvironmentConnectionSnapshot>,
    pub panes: Vec<Arc<TerminalPane>>,
}

struct Inner {
    local: Mutex<LocalState>,
    connect_lock: tokio::sync::Mutex<()>,
    environment_tx: watch::Sender<Option<EnvironmentClient>>,
    front: Mutex<Front>,
    connected_core_tx: watch::Sender<Option<ConnectedCoreHandle>>,
    superseded_tx: watch::Sender<bool>,
    connection_epoch: AtomicU64,
    interactions: TerminalInteractionController,
    window_demand: WindowDemand,
    layout_input: crate::layout::input::LayoutInput,
    window_foreground: WindowForeground,
    stream_lock: tokio::sync::Mutex<()>,
    is_overlay: fn(&PaneId) -> bool,
}

/// The front target and its catalog change together. Session replacement clears its pane order.
#[derive(Default)]
struct Front {
    catalog: Option<ActiveCatalog>,
    streams: Streams,
}

#[derive(Clone)]
pub struct Workbench {
    inner: Arc<Inner>,
}

impl Workbench {
    #[must_use]
    pub fn new(
        state_dir: PathBuf,
        interactions: TerminalInteractionController,
        window_open: bool,
        is_overlay: fn(&PaneId) -> bool,
    ) -> Self {
        let window_demand = WindowDemand::new(window_open);
        Self {
            inner: Arc::new(Inner {
                local: Mutex::new(LocalState::new(state_dir)),
                connect_lock: tokio::sync::Mutex::new(()),
                environment_tx: watch::channel(None).0,
                front: Mutex::new(Front::default()),
                connected_core_tx: watch::channel(None).0,
                superseded_tx: watch::channel(false).0,
                connection_epoch: AtomicU64::new(0),
                interactions,
                layout_input: crate::layout::input::LayoutInput::new(
                    window_demand.clone(),
                    is_overlay,
                ),
                window_demand,
                window_foreground: WindowForeground::new(),
                stream_lock: tokio::sync::Mutex::new(()),
                is_overlay,
            }),
        }
    }

    fn front(&self) -> MutexGuard<'_, Front> {
        self.inner
            .front
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn local(&self) -> MutexGuard<'_, LocalState> {
        self.inner
            .local
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[must_use]
    pub fn interactions(&self) -> &TerminalInteractionController {
        &self.inner.interactions
    }

    #[must_use]
    pub fn window_demand(&self) -> WindowDemand {
        self.inner.window_demand.clone()
    }

    #[must_use]
    pub fn layout_input(&self) -> &crate::layout::input::LayoutInput {
        &self.inner.layout_input
    }

    #[must_use]
    pub fn window_foreground(&self) -> WindowForeground {
        self.inner.window_foreground.clone()
    }

    #[must_use]
    pub fn observation(&self) -> WorkbenchObservation {
        let environment = self.local_environment().map(|env| env.snapshot());
        let front = self.front();
        let panes = front.streams.session().map_or_else(Vec::new, |session| {
            session
                .order
                .iter()
                .filter_map(|id| session.terminals.pane(id))
                .collect()
        });
        WorkbenchObservation { environment, panes }
    }

    #[must_use]
    pub fn subscribe_superseded(&self) -> watch::Receiver<bool> {
        self.inner.superseded_tx.subscribe()
    }

    pub fn observe_superseded(&self, superseded: bool) {
        self.inner
            .superseded_tx
            .send_if_modified(|known| std::mem::replace(known, superseded) != superseded);
    }

    #[must_use]
    pub fn subscribe_environment(&self) -> watch::Receiver<Option<EnvironmentClient>> {
        self.inner.environment_tx.subscribe()
    }

    #[must_use]
    pub fn subscribe_connected_core(&self) -> watch::Receiver<Option<ConnectedCoreHandle>> {
        self.inner.connected_core_tx.subscribe()
    }

    #[must_use]
    pub fn connected_core(&self) -> Option<ConnectedCoreHandle> {
        self.inner.connected_core_tx.borrow().clone()
    }

    #[must_use]
    pub fn local_environment(&self) -> Option<EnvironmentClient> {
        self.inner.environment_tx.borrow().clone()
    }

    pub fn require_env(&self) -> Result<EnvironmentClient, WorkbenchError> {
        self.local_environment().ok_or(WorkbenchError::Disconnected)
    }

    #[must_use]
    pub fn state_dir(&self) -> PathBuf {
        self.local().dir.clone()
    }

    fn next_epoch(&self) -> u64 {
        self.inner
            .connection_epoch
            .fetch_add(1, Ordering::AcqRel)
            .saturating_add(1)
    }

    #[must_use]
    pub fn catalog_terminals(&self) -> Vec<(TerminalId, String, String, bool)> {
        self.front()
            .catalog
            .as_ref()
            .map(|catalog| catalog.terminals.clone())
            .unwrap_or_default()
    }
}
