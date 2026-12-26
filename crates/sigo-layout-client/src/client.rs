//! Single-owner `LayoutClient` actor driving `WorkbenchSceneMachine` against Host daemon
//! `LayoutService` (`ReadLayout`, `EditLayout`, `WatchLayout`) with CAS convergence and
//! structured concurrency (`TaskTracker` + `CancellationToken`, ADR-0082 & ADR-0087).

use crate::port::LayoutTransportPort;
use crate::proto_edge::EnvironmentLayoutTransport;
use crate::types::{
    ClosedHistoryStore, LayoutClientConfig, LayoutClientError, LayoutTopicCursor,
    MemoryClosedHistoryStore, SpaceRepositoryInfo,
};
use serde_json::Value;
use sigo_environment_client::EnvironmentClient;
use sigo_layout_machine::pending::PendingEdits;
use sigo_layout_machine::{
    CloseCoalescer, ClosedEntry, DividerDragSession, LayoutModel, PaneResizeSession,
    PaneResizeStop, PeekSession, SplitDirection, ThemeMode, UndoToastState, WindowChromeMetrics,
    WorkbenchSceneMachine,
};
use sigo_types::id::{CoreId, LayoutIntentId, PaneId, SpaceId, TabId, TerminalId};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use tokio::sync::{Mutex, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use uuid::Uuid;
use view::build_view;

mod closing;
mod creation;
mod edits;
mod geometry;
mod movement;
mod pending;
mod resize;
mod selection;
mod stream;
#[cfg(test)]
mod tests;
mod topic_view;
mod view;
pub use geometry::LayoutDividerDrag;

/// Acyclic observable workbench scene snapshot broadcast by [`LayoutClient`].
#[derive(Clone, Debug, PartialEq)]
pub struct LayoutSceneView {
    pub core_id: CoreId,
    pub version: u64,
    pub model: LayoutModel,
    pub places: BTreeMap<SpaceId, String>,
    pub home: Option<String>,
    pub pending_repositories: Vec<SpaceId>,
    pub repositories: BTreeMap<SpaceId, SpaceRepositoryInfo>,
    pub active_space_id: Option<SpaceId>,
    pub active_tab_id: Option<TabId>,
    pub focused_pane_id: Option<PaneId>,
    pub zoomed_pane_id: Option<PaneId>,
    pub waiting_pane_ids: Vec<PaneId>,
    pub closing_pane_ids: Vec<PaneId>,
    /// Orders native pane-edit frames against the NSH scene handoff.
    pub pane_edit_frame: u64,
    pub visible_pane_ids: Vec<PaneId>,
    pub peek: Option<PeekSession>,
    pub divider_drag: Option<DividerDragSession>,
    pub pane_resize: Option<PaneResizeSession>,
    pub pane_resize_stop: PaneResizeStop,
    /// Where the focus can move from the focused pane.
    pub focus_directions: Vec<SplitDirection>,
    pub undo_toast: Option<UndoToastState>,
    pub closed_history_len: usize,
    /// Terminals of closes, from the close on. No list shows them any more.
    pub closing_terminal_ids: Vec<TerminalId>,
    pub chrome: WindowChromeMetrics,
    pub theme: ThemeMode,
    pub window_title: String,
    /// Total committed `EditLayout` writes issued by this client (for coalescing / release-once assertions).
    pub edit_write_count: u64,
}

struct ClientState {
    machine: WorkbenchSceneMachine,
    places: BTreeMap<SpaceId, String>,
    home: Option<String>,
    pending_repositories: Vec<SpaceId>,
    repositories: BTreeMap<SpaceId, SpaceRepositoryInfo>,
    topic_view: Option<Value>,
    cursor: Option<LayoutTopicCursor>,
    coalescer: CloseCoalescer,
    pending: PendingEdits,
}

/// What a close needs to be undone and to say which Space went with it.
struct CapturedClose {
    entry: ClosedEntry,
    space_id: SpaceId,
    space_name: String,
}

static NEXT_PANE_EDIT_FRAME: AtomicU64 = AtomicU64::new(1);

type PaneEditPresenter = Box<dyn Fn(&LayoutSceneView) + Send + Sync>;
type TerminalTitle = Box<dyn Fn(&TerminalId) -> Option<String> + Send + Sync>;

struct ClientInner {
    core_id: CoreId,
    config: LayoutClientConfig,
    transport: Arc<dyn LayoutTransportPort>,
    history_store: Arc<dyn ClosedHistoryStore>,
    state: RwLock<ClientState>,
    edit_lock: Mutex<()>,
    edit_write_count: AtomicU64,
    view_tx: watch::Sender<LayoutSceneView>,
    pane_edit_presenter: std::sync::OnceLock<PaneEditPresenter>,
    terminal_title: std::sync::OnceLock<TerminalTitle>,
    tracker: TaskTracker,
    shutdown: CancellationToken,
}

/// Async handle projecting and editing a core's shared `herdr-app` layout through `LayoutService`.
#[derive(Clone)]
pub struct LayoutClient {
    inner: Arc<ClientInner>,
}

impl LayoutClient {
    /// Connects a `LayoutClient` backed by `EnvironmentClient` (production path).
    pub async fn connect_environment(
        env: EnvironmentClient,
        core_id: CoreId,
        history_store: Arc<dyn ClosedHistoryStore>,
        config: LayoutClientConfig,
    ) -> Result<Self, LayoutClientError> {
        let transport: Arc<dyn LayoutTransportPort> =
            Arc::new(EnvironmentLayoutTransport::new(env));
        Self::connect_with_ports(core_id, transport, history_store, config).await
    }

    /// Creates a `LayoutClient` with injected transport & history ports (S2 fake-port seam).
    pub async fn connect_with_ports(
        core_id: CoreId,
        transport: Arc<dyn LayoutTransportPort>,
        history_store: Arc<dyn ClosedHistoryStore>,
        config: LayoutClientConfig,
    ) -> Result<Self, LayoutClientError> {
        let mut machine = WorkbenchSceneMachine::new();
        machine.load_closed_history(history_store.load());

        let initial_state = ClientState {
            machine,
            places: BTreeMap::new(),
            home: None,
            pending_repositories: Vec::new(),
            repositories: BTreeMap::new(),
            topic_view: None,
            cursor: None,
            coalescer: CloseCoalescer::new(),
            pending: PendingEdits::default(),
        };
        let mut initial_view = build_view(&core_id, &initial_state, 0);
        initial_view.pane_edit_frame = NEXT_PANE_EDIT_FRAME.fetch_add(1, Ordering::Relaxed);
        let (view_tx, _) = watch::channel(initial_view);

        let inner = Arc::new(ClientInner {
            core_id,
            config,
            transport,
            history_store,
            state: RwLock::new(initial_state),
            edit_lock: Mutex::new(()),
            edit_write_count: AtomicU64::new(0),
            view_tx,
            pane_edit_presenter: std::sync::OnceLock::new(),
            terminal_title: std::sync::OnceLock::new(),
            tracker: TaskTracker::new(),
            shutdown: CancellationToken::new(),
        });

        let client = Self { inner };
        client.refresh().await?;
        client.spawn_watch_loop();
        Ok(client)
    }

    /// Creates an in-memory offline/standalone `LayoutClient` helper with default memory history store.
    pub async fn connect_with_transport(
        core_id: CoreId,
        transport: Arc<dyn LayoutTransportPort>,
        config: LayoutClientConfig,
    ) -> Result<Self, LayoutClientError> {
        Self::connect_with_ports(
            core_id,
            transport,
            Arc::new(MemoryClosedHistoryStore::default()),
            config,
        )
        .await
    }

    #[must_use]
    pub fn core_id(&self) -> &CoreId {
        &self.inner.core_id
    }

    /// Returns the latest observable scene view snapshot.
    #[must_use]
    pub fn snapshot(&self) -> LayoutSceneView {
        self.inner.view_tx.borrow().clone()
    }

    /// Reads the current scene while its publication is held stable.
    pub fn with_current_view<T>(&self, read: impl FnOnce(&LayoutSceneView) -> T) -> T {
        read(&self.inner.view_tx.borrow())
    }

    /// Subscribes to scene view updates.
    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<LayoutSceneView> {
        self.inner.view_tx.subscribe()
    }

    /// Dispatches ordered pane-edit scenes before returning to the edit transport.
    /// The presenter must be nonblocking and must not call back into this client.
    pub fn set_pane_edit_presenter(
        &self,
        presenter: impl Fn(&LayoutSceneView) + Send + Sync + 'static,
    ) {
        let _ = self.inner.pane_edit_presenter.set(Box::new(presenter));
    }

    /// Tells the notice of a close what the terminals are called on screen.
    pub fn set_terminal_title(
        &self,
        title_of: impl Fn(&TerminalId) -> Option<String> + Send + Sync + 'static,
    ) {
        let _ = self.inner.terminal_title.set(Box::new(title_of));
    }

    fn terminal_title(&self, terminal_id: &TerminalId) -> Option<String> {
        self.inner.terminal_title.get()?(terminal_id)
    }

    /// Returns the terminal ID currently eligible for `Copy terminal ID` (`DP-049`).
    #[must_use]
    pub fn active_copy_terminal_id(&self) -> Option<TerminalId> {
        self.inner
            .state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .machine
            .active_copy_terminal_id()
            .cloned()
    }

    /// Gracefully stops the background `WatchLayout` task.
    pub async fn shutdown(&self) {
        self.inner.shutdown.cancel();
        self.inner.tracker.close();
        self.inner.tracker.wait().await;
    }
}

#[expect(
    clippy::expect_used,
    reason = "a UUID is a valid opaque layout intent identifier"
)]
fn new_intent_id() -> LayoutIntentId {
    Uuid::new_v4()
        .to_string()
        .parse()
        .expect("valid layout intent UUID")
}
