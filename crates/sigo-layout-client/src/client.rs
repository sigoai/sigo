//! Single-owner `LayoutClient` actor driving `WorkbenchSceneMachine` against Host daemon
//! `LayoutService` (`ReadLayout`, `EditLayout`, `WatchLayout`) with CAS convergence and
//! structured concurrency (`TaskTracker` + `CancellationToken`, ADR-0082 & ADR-0087).

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};

use herdr_client::layout as core_layout;
use serde_json::{Map, Value};
use sigo_environment_client::EnvironmentClient;
use sigo_layout_machine::{
    AgentPreset, AgentState, CloseCoalescer, CloseDisposition, ClosedEntry,
    CreateTerminalPlacement, DividerDragSession, LayoutIntent, LayoutModel, MovePaneTarget,
    PaneContent, PaneResizeSave, PaneResizeSession, PaneResizeStop, PeekSession, PeekStackFrame,
    SplitChildSize, SplitDirection, TerminalLaunch, ThemeMode, UndoToastState,
    VersionedLayoutDocument, WindowChromeMetrics, WorkbenchSceneMachine, apply_topic_patch,
    capture_closed_entry,
};
use tokio::sync::{Mutex, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

use crate::naming::space_display_name;
use crate::port::LayoutTransportPort;
use crate::proto_edge::EnvironmentLayoutTransport;
use crate::types::{
    ClosedHistoryStore, LayoutClientConfig, LayoutClientError, LayoutEditResult, LayoutReadResult,
    LayoutTopicCursor, MemoryClosedHistoryStore, SpaceRepositoryInfo, parse_repositories_value,
};

/// Acyclic observable workbench scene snapshot broadcast by [`LayoutClient`].
#[derive(Clone, Debug, PartialEq)]
pub struct LayoutSceneView {
    pub core_id: String,
    pub version: u64,
    pub model: LayoutModel,
    pub places: BTreeMap<String, String>,
    pub home: Option<String>,
    pub pending_repositories: Vec<String>,
    pub repositories: BTreeMap<String, SpaceRepositoryInfo>,
    pub active_space_id: Option<String>,
    pub active_tab_id: Option<String>,
    pub focused_pane_id: Option<String>,
    pub zoomed_pane_id: Option<String>,
    pub waiting_pane_ids: Vec<String>,
    pub closing_pane_ids: Vec<String>,
    /// Orders native pane-edit frames against the NSH scene handoff.
    pub pane_edit_frame: u64,
    pub visible_pane_ids: Vec<String>,
    pub peek: Option<PeekSession>,
    pub divider_drag: Option<DividerDragSession>,
    pub pane_resize: Option<PaneResizeSession>,
    pub pane_resize_stop: PaneResizeStop,
    /// Where the focus can move from the focused pane.
    pub focus_directions: Vec<SplitDirection>,
    pub undo_toast: Option<UndoToastState>,
    pub closed_history_len: usize,
    /// Terminals of closes, from the close on. No list shows them any more.
    pub closing_terminal_ids: Vec<String>,
    pub chrome: WindowChromeMetrics,
    pub theme: ThemeMode,
    pub window_title: String,
    /// Total committed `EditLayout` writes issued by this client (for coalescing / release-once assertions).
    pub edit_write_count: u64,
}

/// An edit made for this focus revision never moves the focus: no real one gets this far.
const KEEP_FOCUS: u64 = u64::MAX;

struct ClientState {
    machine: WorkbenchSceneMachine,
    places: BTreeMap<String, String>,
    home: Option<String>,
    pending_repositories: Vec<String>,
    repositories: BTreeMap<String, SpaceRepositoryInfo>,
    topic_view: Option<Value>,
    cursor: Option<LayoutTopicCursor>,
    coalescer: CloseCoalescer,
    focus_revision: u64,
    pending_pane_edits: Vec<PendingPaneEdit>,
}

/// What a close needs to be undone and to say which Space went with it.
struct CapturedClose {
    entry: ClosedEntry,
    space_id: String,
    space_name: String,
}

static NEXT_PANE_EDIT_FRAME: AtomicU64 = AtomicU64::new(1);

type PaneEditPresenter = Box<dyn Fn(&LayoutSceneView) + Send + Sync>;
type TerminalTitle = Box<dyn Fn(&str) -> Option<String> + Send + Sync>;

struct ClientInner {
    core_id: String,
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

struct PendingPaneEdit {
    key: String,
    intent: LayoutIntent,
    focus_revision: u64,
    target_binding: Option<PaneContent>,
}

/// Clears the local projection even when the caller cancels its edit future.
struct PendingPaneEditGuard<'a>(&'a LayoutClient, String);

impl Drop for PendingPaneEditGuard<'_> {
    fn drop(&mut self) {
        let mut state = self
            .0
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !state
            .pending_pane_edits
            .iter()
            .any(|edit| edit.key == self.1)
        {
            return;
        }
        let mut invalidated = vec![self.1.clone()];
        let before = state.pending_pane_edits.len();
        state.pending_pane_edits.retain(|edit| {
            let rejected = invalidated.contains(&edit.key)
                || matches!(&edit.intent, LayoutIntent::CreateTerminal {
                    placement: CreateTerminalPlacement::SplitCurrentDirectory { pane_id, .. },
                    ..
                } if invalidated.contains(pane_id));
            // Descendants necessarily appear after their predecessor.
            if rejected {
                invalidated.push(edit.key.clone());
            }
            !rejected
        });
        if state.pending_pane_edits.len() != before {
            self.0.publish_locked(&state);
        }
    }
}

impl LayoutClient {
    /// Connects a `LayoutClient` backed by `EnvironmentClient` (production path).
    pub async fn connect_environment(
        env: EnvironmentClient,
        core_id: String,
        history_store: Arc<dyn ClosedHistoryStore>,
        config: LayoutClientConfig,
    ) -> Result<Self, LayoutClientError> {
        let transport: Arc<dyn LayoutTransportPort> =
            Arc::new(EnvironmentLayoutTransport::new(env));
        Self::connect_with_ports(core_id, transport, history_store, config).await
    }

    /// Creates a `LayoutClient` with injected transport & history ports (S2 fake-port seam).
    pub async fn connect_with_ports(
        core_id: String,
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
            focus_revision: 0,
            pending_pane_edits: Vec::new(),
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
        core_id: String,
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
    pub fn core_id(&self) -> &str {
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
        title_of: impl Fn(&str) -> Option<String> + Send + Sync + 'static,
    ) {
        let _ = self.inner.terminal_title.set(Box::new(title_of));
    }

    fn terminal_title(&self, terminal_id: &str) -> Option<String> {
        self.inner.terminal_title.get()?(terminal_id)
    }

    /// Returns the terminal ID currently eligible for `Copy terminal ID` (`DP-049`).
    #[must_use]
    pub fn active_copy_terminal_id(&self) -> Option<String> {
        self.inner
            .state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .machine
            .active_copy_terminal_id()
            .map(str::to_owned)
    }

    /// Refreshes the layout snapshot via `LayoutService/ReadLayout`.
    pub async fn refresh(&self) -> Result<LayoutSceneView, LayoutClientError> {
        let _edit = self.inner.edit_lock.lock().await;
        self.refresh_locked().await
    }

    async fn refresh_locked(&self) -> Result<LayoutSceneView, LayoutClientError> {
        if self.inner.shutdown.is_cancelled() {
            return Err(LayoutClientError::Closed);
        }
        let read = self
            .inner
            .transport
            .read_layout(&self.inner.core_id)
            .await?;
        Ok(self.apply_layout_read(read))
    }

    fn apply_layout_read(&self, read: LayoutReadResult) -> LayoutSceneView {
        let mut guard = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.places = read.places;
        guard.home = read.home;
        guard.pending_repositories = read.pending_repositories;
        guard.repositories = read.repositories;
        if guard.topic_view.is_none() {
            guard.topic_view = Some(build_topic_view_value(
                &read.document,
                &guard.places,
                guard.home.as_deref(),
                &guard.repositories,
                &guard.pending_repositories,
            ));
        }
        if read.document.version >= guard.machine.document().version {
            guard.machine.apply_document(read.document);
        }
        self.publish_locked(&guard)
    }

    /// Applies an edit intent with automatic CAS version retry against concurrent writers.
    pub async fn edit_cas(
        &self,
        intent: LayoutIntent,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        self.edit(intent, None, || true).await
    }

    /// Applies an edit only to the document from which the user started the gesture.
    pub async fn edit_at_version(
        &self,
        version: u64,
        intent: LayoutIntent,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        self.edit(intent, Some(version), || true).await
    }

    /// Checks the ownership of an automatic shell collapse at the serialized write boundary.
    pub async fn collapse_finished_shell_if(
        &self,
        intent: LayoutIntent,
        before_dispatch: impl FnOnce() -> bool,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        if !matches!(intent, LayoutIntent::CollapseFinishedShell { .. }) {
            return Ok(self.obsolete_edit());
        }
        self.edit(intent, None, before_dispatch).await
    }

    async fn edit(
        &self,
        intent: LayoutIntent,
        version: Option<u64>,
        before_dispatch: impl FnOnce() -> bool,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let focus_revision = self.focus_revision();
        let _serial;
        let preview = if matches!(intent, LayoutIntent::CollapseFinishedShell { .. }) {
            let Some(preview) = self.preview_close(intent.clone()) else {
                return Ok(self.obsolete_edit());
            };
            Some(preview)
        } else {
            None
        };
        _serial = self.inner.edit_lock.lock().await;
        let preview_key = preview.as_ref().map(|preview| preview.1.as_str());
        if self.inner.shutdown.is_cancelled() {
            return Err(LayoutClientError::Closed);
        }
        if self.version_for_edit(preview_key).is_none() || !before_dispatch() {
            return Ok(self.obsolete_edit());
        }
        self.edit_locked(intent, version, preview_key, Some(focus_revision))
            .await
    }

    fn focus_revision(&self) -> u64 {
        self.inner
            .state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .focus_revision
    }

    async fn edit_locked(
        &self,
        intent: LayoutIntent,
        version: Option<u64>,
        preview_key: Option<&str>,
        focus_revision: Option<u64>,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        if self.inner.shutdown.is_cancelled() {
            return Err(LayoutClientError::Closed);
        }
        let max_attempts = if version.is_some() {
            1
        } else {
            self.inner.config.max_cas_retries.max(1)
        };
        let mut last_version = self.current_version();

        for _attempt in 0..max_attempts {
            let Some(expected_version) = self.version_for_edit(preview_key) else {
                return Ok(self.obsolete_edit());
            };
            if version.is_some_and(|version| version != expected_version) {
                return Err(LayoutClientError::ConflictExhausted {
                    attempts: 0,
                    latest_version: expected_version,
                });
            }
            let outcome = self
                .inner
                .transport
                .edit_layout(&self.inner.core_id, expected_version, intent.clone())
                .await?;
            match outcome {
                LayoutEditResult::Settled {
                    ref document,
                    obsolete,
                    ref created_tab_id,
                    ref created_pane_id,
                    ref focused_pane_id,
                    ref restored,
                    ..
                } => {
                    if !obsolete {
                        self.inner.edit_write_count.fetch_add(1, Ordering::Relaxed);
                    }
                    let mut guard = self
                        .inner
                        .state
                        .write()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    let settled = preview_key.and_then(|key| {
                        let index = guard
                            .pending_pane_edits
                            .iter()
                            .position(|edit| edit.key == key)?;
                        (!obsolete).then(|| guard.pending_pane_edits.remove(index))
                    });
                    let selection_changed = settled
                        .as_ref()
                        .map(|edit| edit.focus_revision)
                        .or(focus_revision)
                        .is_some_and(|revision| revision != guard.focus_revision);
                    let split_settled = settled.is_some_and(|edit| {
                        matches!(
                            edit.intent,
                            LayoutIntent::CreateTerminal { .. } | LayoutIntent::SplitPane { .. }
                        )
                    });
                    if document.version >= guard.machine.document().version {
                        guard.machine.apply_document(document.clone());
                    }
                    if obsolete
                        || is_close(&intent)
                        || matches!(intent, LayoutIntent::CloseTab { .. })
                        || selection_changed
                    {
                        let _ = self.publish_locked(&guard);
                        return Ok(outcome);
                    }
                    if let Some(restored_loc) = restored {
                        let target = match &intent {
                            LayoutIntent::RestoreClosed { entry } => {
                                entry.focused_pane_id.as_deref().filter(|id| {
                                    guard
                                        .machine
                                        .model()
                                        .tab(&restored_loc.space_id, &restored_loc.tab_id)
                                        .and_then(|tab| tab.root.find_pane(id))
                                        .is_some()
                                })
                            }
                            _ => None,
                        };
                        let _ = guard
                            .machine
                            .focus_pane(target.unwrap_or(&restored_loc.pane_id));
                    } else if let Some(pane_id) =
                        focused_pane_id.as_deref().or(created_pane_id.as_deref())
                    {
                        if guard.machine.focus_pane(pane_id) && split_settled {
                            guard.machine.clear_pane_zoom();
                        }
                    } else if let Some(tab_id) = created_tab_id.as_deref()
                        && let Some(space_id) = guard.machine.active_space_id().map(str::to_owned)
                    {
                        let _ = guard.machine.select_tab(&space_id, tab_id);
                    }
                    let _ = self.publish_locked(&guard);
                    return Ok(outcome);
                }
                LayoutEditResult::Conflict { latest } => {
                    last_version = latest.version;
                    let mut guard = self
                        .inner
                        .state
                        .write()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    if latest.version >= guard.machine.document().version {
                        guard.machine.apply_document(latest);
                        let _ = self.publish_locked(&guard);
                    }
                }
                LayoutEditResult::Rejected { code } => {
                    return Err(LayoutClientError::Rejected { code });
                }
            }
        }

        Err(LayoutClientError::ConflictExhausted {
            attempts: max_attempts,
            latest_version: last_version,
        })
    }

    /// Creates a new Space with an initial terminal (`Shell`, `Command`, or `AgentPreset`).
    pub async fn create_space(
        &self,
        name: Option<String>,
        folder: Option<String>,
        run: TerminalLaunch,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let intent = LayoutIntent::CreateTerminal {
            id: Uuid::new_v4().to_string(),
            placement: CreateTerminalPlacement::Space {
                name: name.clone(),
                folder,
            },
            run,
            worktree: None,
            new_worktree: None,
            name,
        };
        self.edit_cas(intent).await
    }

    /// Creates a new Tab inside the active Space (or `space_id` if given), optionally launching
    /// an agent preset (`DP-063`).
    pub async fn create_tab(
        &self,
        space_id: Option<String>,
        run: TerminalLaunch,
        name: Option<String>,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let target_space = space_id.or_else(|| self.snapshot().active_space_id);
        let placement = match target_space {
            Some(sid) => CreateTerminalPlacement::TabCurrentDirectory {
                space_id: sid,
                terminal: self.active_copy_terminal_id(),
            },
            None => CreateTerminalPlacement::Space {
                name: name.clone(),
                folder: None,
            },
        };
        let intent = LayoutIntent::CreateTerminal {
            id: Uuid::new_v4().to_string(),
            placement,
            run,
            worktree: None,
            new_worktree: None,
            name,
        };
        self.edit_cas(intent).await
    }

    /// Splits the named pane or the current terminal pane in the active tab.
    pub async fn create_split(
        &self,
        target_pane_id: Option<&str>,
        direction: SplitDirection,
        run: TerminalLaunch,
        name: Option<String>,
    ) -> Result<Option<LayoutEditResult>, LayoutClientError> {
        self.create_split_with_preview(target_pane_id, direction, run, name, |_| {})
            .await
    }

    /// Registers the stable pane ID before publishing the preview, so native input can
    /// belong to the edit from its first visible frame. The callback must not call this client.
    pub async fn create_split_with_preview(
        &self,
        target_pane_id: Option<&str>,
        direction: SplitDirection,
        run: TerminalLaunch,
        name: Option<String>,
        on_queued: impl FnOnce(&str),
    ) -> Result<Option<LayoutEditResult>, LayoutClientError> {
        // Drop the projection before releasing the writer, including on cancellation.
        let _serial;
        let (mut intent, preview, operation_id) = {
            let mut state = self
                .inner
                .state
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let (scene, waiting, _) = project_pending_pane_edits(&state);
            let scene = scene.as_ref().unwrap_or(&state.machine);
            let Some(pane_id) = target_pane_id.or_else(|| scene.focused_pane_id()) else {
                return Ok(None);
            };
            let Some((space, tab, pane)) = scene.model().locate_pane(pane_id) else {
                return Ok(None);
            };
            if scene.active_tab_id() != Some(&tab.id)
                || pane.terminal_id().is_none() && !waiting.iter().any(|id| id == pane_id)
            {
                return Ok(None);
            }
            let id = Uuid::new_v4().to_string();
            let key = core_layout::layout_ids(&id).pane_id;
            let intent = LayoutIntent::CreateTerminal {
                id: id.clone(),
                placement: CreateTerminalPlacement::SplitCurrentDirectory {
                    space_id: space.id.clone(),
                    tab_id: tab.id.clone(),
                    pane_id: pane.id.clone(),
                    direction,
                    terminal: pane.terminal_id().map(str::to_owned),
                },
                run,
                worktree: None,
                new_worktree: None,
                name,
            };
            on_queued(&key);
            let focus_revision = state.focus_revision;
            state.pending_pane_edits.push(PendingPaneEdit {
                key: key.clone(),
                intent: intent.clone(),
                focus_revision,
                target_binding: None,
            });
            self.publish_locked(&state);
            (intent, PendingPaneEditGuard(self, key), id)
        };
        _serial = self.inner.edit_lock.lock().await;
        if let LayoutIntent::CreateTerminal {
            placement:
                CreateTerminalPlacement::SplitCurrentDirectory {
                    space_id,
                    tab_id,
                    pane_id,
                    terminal,
                    ..
                },
            ..
        } = &mut intent
        {
            let state = self
                .inner
                .state
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let source = state
                .machine
                .model()
                .tab(space_id, tab_id)
                .and_then(|tab| tab.root.find_pane(pane_id))
                .and_then(|pane| pane.terminal_id());
            if !state
                .pending_pane_edits
                .iter()
                .any(|edit| edit.key == preview.1)
                || source.is_none()
                || terminal.as_deref().is_some_and(|id| source != Some(id))
            {
                return Err(split_target_changed());
            }
            *terminal = source.map(str::to_owned);
        }
        let outcome = match self.edit_locked(intent, None, Some(&preview.1), None).await {
            Err(error) if is_unconfirmed_edit(&error) => {
                // Keep this separate from a write receipt: pending input still requires
                // the normal confirmation path.
                if self.verify_split_placement(&operation_id, &preview.1).await {
                    return Err(LayoutClientError::SplitPlacementVerified);
                }
                return Err(error);
            }
            result => result?,
        };
        if matches!(outcome, LayoutEditResult::Settled { obsolete: true, .. }) {
            return Err(split_target_changed());
        }
        Ok(Some(outcome))
    }

    async fn verify_split_placement(&self, operation_id: &str, pane_id: &str) -> bool {
        let Ok(mut read) = self
            .inner
            .transport
            .read_create_placement(&self.inner.core_id, operation_id)
            .await
        else {
            return false;
        };
        let verified = read.verified_create_placement.take().filter(|proof| {
            proof.operation_id == operation_id
                && proof.pane_id == pane_id
                && read
                    .document
                    .model
                    .locate_pane(pane_id)
                    .and_then(|(_, _, pane)| pane.terminal_id())
                    == Some(proof.terminal_id.as_str())
        });
        let scene = self.apply_layout_read(read);
        verified.is_some_and(|proof| {
            scene
                .model
                .locate_pane(pane_id)
                .and_then(|(_, _, pane)| pane.terminal_id())
                == Some(proof.terminal_id.as_str())
        })
    }

    /// Starts an agent preset terminal from the Create menu (`DP-063`).
    pub async fn create_agent_tab(
        &self,
        space_id: Option<String>,
        preset: AgentPreset,
        prompt: String,
        name: Option<String>,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let placement = match space_id.or_else(|| self.snapshot().active_space_id) {
            // The host uses the folder of the Space when this terminal is not in it.
            Some(space_id) => CreateTerminalPlacement::TabCurrentDirectory {
                space_id,
                terminal: self.active_copy_terminal_id(),
            },
            None => CreateTerminalPlacement::Space {
                name: None,
                folder: None,
            },
        };
        self.edit_cas(LayoutIntent::CreateTerminal {
            id: Uuid::new_v4().to_string(),
            placement,
            run: TerminalLaunch::AgentPreset { preset, prompt },
            worktree: None,
            new_worktree: None,
            name: name.or_else(|| Some(preset.label().to_owned())),
        })
        .await
    }

    /// Places an existing `terminal` into a split next to `pane_id`.
    pub async fn split_existing_terminal(
        &self,
        target: (String, String, String),
        terminal: String,
        direction: SplitDirection,
        title: Option<String>,
        on_queued: impl FnOnce(&str),
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let _serial;
        let (space_id, tab_id, pane_id) = target;
        let id = Uuid::new_v4().to_string();
        let (intent, preview) = {
            let mut state = self
                .inner
                .state
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let Some(target) = state
                .machine
                .model()
                .tab(&space_id, &tab_id)
                .and_then(|tab| tab.root.find_pane(&pane_id))
                .map(|pane| pane.content.clone())
            else {
                return Err(split_target_changed());
            };
            let intent = LayoutIntent::SplitPane {
                id: id.clone(),
                space_id,
                tab_id,
                pane_id,
                terminal,
                direction,
                title,
            };
            let key = core_layout::layout_ids(&id).pane_id;
            on_queued(&key);
            let preview = self.queue_bound_preview(&mut state, intent.clone(), key, Some(target));
            (intent, preview)
        };
        _serial = self.inner.edit_lock.lock().await;
        let outcome = self
            .edit_locked(intent, None, Some(&preview.1), None)
            .await?;
        if matches!(outcome, LayoutEditResult::Settled { obsolete: true, .. }) {
            return Err(split_target_changed());
        }
        Ok(outcome)
    }

    /// Opens the file at an absolute `path` beside the pane `target` names, or focuses the pane of
    /// that Tab that already shows it (Decision 0081).
    pub async fn open_file_pane(
        &self,
        target: (String, String, String),
        path: String,
        direction: SplitDirection,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let (space_id, tab_id, pane_id) = target;
        let outcome = self
            .edit_cas(LayoutIntent::OpenFilePane {
                id: Uuid::new_v4().to_string(),
                space_id,
                tab_id,
                pane_id,
                path,
                direction,
            })
            .await?;
        if matches!(outcome, LayoutEditResult::Settled { obsolete: true, .. }) {
            return Err(split_target_changed());
        }
        Ok(outcome)
    }

    /// Closes a pane, recording a persisted `ClosedEntry` when `disposition == Keep` (`DP-060`).
    pub async fn close_pane(
        &self,
        space_id: String,
        tab_id: String,
        pane_id: String,
        disposition: CloseDisposition,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let _serial;
        let intent = LayoutIntent::ClosePane {
            space_id: space_id.clone(),
            tab_id: tab_id.clone(),
            pane_id: pane_id.clone(),
            disposition,
        };
        let preview = if disposition == CloseDisposition::Keep {
            let Some(preview) = self.preview_close(intent.clone()) else {
                return Ok(self.obsolete_edit());
            };
            Some(preview)
        } else {
            None
        };
        _serial = self.inner.edit_lock.lock().await;
        let captured = (disposition == CloseDisposition::Keep)
            .then(|| self.capture_entry(&space_id, &tab_id, Some(&pane_id)))
            .flatten();
        let outcome = self
            .edit_locked(
                intent,
                None,
                preview.as_ref().map(|preview| preview.1.as_str()),
                None,
            )
            .await?;
        if let LayoutEditResult::Settled {
            obsolete: false, ..
        } = &outcome
            && let Some(entry) = captured
        {
            self.record_closed_entry(entry);
        }
        Ok(outcome)
    }

    /// Closes a tab, recording a persisted `ClosedEntry` when `disposition == Keep` (`DP-060`).
    pub async fn close_tab(
        &self,
        space_id: String,
        tab_id: String,
        disposition: CloseDisposition,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let _serial = self.inner.edit_lock.lock().await;
        let captured = if disposition == CloseDisposition::Keep {
            self.capture_entry(&space_id, &tab_id, None)
        } else {
            None
        };
        let outcome = self
            .edit_locked(
                LayoutIntent::CloseTab {
                    space_id,
                    tab_id,
                    disposition,
                },
                None,
                None,
                None,
            )
            .await?;
        if let LayoutEditResult::Settled {
            obsolete: false, ..
        } = &outcome
            && let Some(entry) = captured
        {
            self.record_closed_entry(entry);
        }
        Ok(outcome)
    }

    /// Closes every tab of a Space under one notice, whose undo brings the whole Space back. `is_agent` tells the notice which terminals are agents.
    ///
    /// When a tab does not close, the ones before it stay closed and can be undone.
    pub async fn close_space(
        &self,
        space_id: String,
        is_agent: impl Fn(&str) -> bool,
    ) -> Result<(), LayoutClientError> {
        let _serial = self.inner.edit_lock.lock().await;
        let tabs = {
            let guard = self
                .inner
                .state
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let Some(space) = guard.machine.model().space(&space_id) else {
                return Err(LayoutClientError::Domain {
                    code: String::from("space_not_found"),
                    message: String::from("This Space is no longer open."),
                });
            };
            let mut tabs: Vec<String> = space.tabs.iter().map(|tab| tab.id.clone()).collect();
            // The tab in front goes last, so nothing flashes by and an undo starts with it.
            let front = guard.machine.front_tab_in_space(&space_id);
            let front = tabs
                .iter()
                .position(|id| Some(id.as_str()) == front)
                .unwrap_or_default();
            if front < tabs.len() {
                let front = tabs.remove(front);
                tabs.push(front);
            }
            tabs
        };

        let mut closed = Vec::with_capacity(tabs.len());
        for tab_id in tabs {
            let captured = self.capture_entry(&space_id, &tab_id, None);
            let intent = LayoutIntent::CloseTab {
                space_id: space_id.clone(),
                tab_id,
                disposition: CloseDisposition::Keep,
            };
            match self.edit_locked(intent, None, None, None).await {
                Ok(LayoutEditResult::Settled {
                    obsolete: false, ..
                }) => closed.extend(captured),
                Ok(_) => {}
                Err(error) => {
                    for captured in closed {
                        self.record_closed_entry(captured);
                    }
                    return Err(error);
                }
            }
        }
        if let Some(name) = closed.first().map(|captured| captured.space_name.clone()) {
            let entries = closed.into_iter().map(|captured| captured.entry).collect();
            self.edit_closed_history(|machine| {
                machine.record_closed_space(entries, &name, is_agent);
            });
        }
        Ok(())
    }

    /// Enqueues a rapid pane/tab close into the coalescer (`DP-062`).
    pub fn queue_rapid_close(&self, intent: LayoutIntent) {
        let mut guard = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.coalescer.push(intent);
    }

    /// Drains and commits all queued rapid closes in minimal coalesced writes (`DP-062`).
    pub async fn flush_coalesced_closes(&self) -> Result<usize, LayoutClientError> {
        let drained = {
            let mut guard = self
                .inner
                .state
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let raw = guard.machine.document().raw.clone();
            guard.coalescer.drain_coalesced(raw.as_ref())
        };
        let mut writes = 0usize;
        for intent in drained {
            match intent {
                LayoutIntent::ClosePane {
                    space_id,
                    tab_id,
                    pane_id,
                    disposition,
                } => {
                    let _ = self
                        .close_pane(space_id, tab_id, pane_id, disposition)
                        .await?;
                    writes += 1;
                }
                LayoutIntent::CloseTab {
                    space_id,
                    tab_id,
                    disposition,
                } => {
                    let _ = self.close_tab(space_id, tab_id, disposition).await?;
                    writes += 1;
                }
                other => {
                    let _ = self.edit_cas(other).await?;
                    writes += 1;
                }
            }
        }
        Ok(writes)
    }

    /// Reopens the latest close (`⇧⌘T`, `DP-060`).
    pub async fn reopen_closed(&self) -> Result<Option<LayoutEditResult>, LayoutClientError> {
        let focus_revision = self.focus_revision();
        let _serial = self.inner.edit_lock.lock().await;
        let closed_space = self
            .inner
            .state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .machine
            .closed_space_len();
        let Some(tabs) = closed_space else {
            let Some((entry, outcome)) = self.restore_last(Some(focus_revision)).await? else {
                return Ok(None);
            };
            if let LayoutEditResult::Settled {
                obsolete,
                ref restored,
                ..
            } = outcome
            {
                let place = restored.as_ref().filter(|_| !obsolete);
                self.edit_closed_history(|machine| {
                    machine.record_restore_outcome(
                        &entry,
                        place.is_some(),
                        place.is_some_and(|place| place.moved),
                        place.map_or(0, |place| place.exited),
                    );
                });
            }
            return Ok(Some(outcome));
        };

        let (mut open, mut ended) = (0, 0);
        let mut first = None;
        // The tab that was in front closed last, so it comes back first and keeps the focus: no
        // focus revision equals `KEEP_FOCUS`, so the other tabs return behind it.
        let mut focus = focus_revision;
        for _ in 0..tabs {
            let Some((entry, outcome)) = self.restore_last(Some(focus)).await? else {
                break;
            };
            let total = entry.terminal_count();
            let shown = match &outcome {
                LayoutEditResult::Settled {
                    obsolete: false,
                    restored: Some(place),
                    ..
                } => {
                    focus = KEEP_FOCUS;
                    total.saturating_sub(usize::try_from(place.exited).unwrap_or(usize::MAX))
                }
                _ => 0,
            };
            open += shown;
            ended += total - shown;
            first.get_or_insert(outcome);
        }
        self.edit_closed_history(|machine| machine.record_space_restore_outcome(open, ended));
        Ok(first)
    }

    /// Puts the last closed entry back and takes it off the history once that is settled.
    async fn restore_last(
        &self,
        focus_revision: Option<u64>,
    ) -> Result<Option<(ClosedEntry, LayoutEditResult)>, LayoutClientError> {
        let entry = self
            .inner
            .state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .machine
            .closed_history()
            .last()
            .cloned();
        let Some(entry) = entry else {
            return Ok(None);
        };
        let outcome = self
            .edit_locked(
                LayoutIntent::RestoreClosed {
                    entry: entry.clone(),
                },
                None,
                None,
                focus_revision,
            )
            .await?;
        if matches!(outcome, LayoutEditResult::Settled { .. }) {
            self.edit_closed_history(|machine| {
                let _ = machine.pop_closed();
            });
        }
        Ok(Some((entry, outcome)))
    }

    /// Renames a Space or Tab.
    pub async fn rename_space_or_tab(
        &self,
        space_id: String,
        tab_id: Option<String>,
        name: String,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        self.edit_cas(LayoutIntent::Rename {
            space_id,
            tab_id,
            name,
        })
        .await
    }

    /// Renames a Pane without mutating the native window title (`DP-059`).
    pub async fn rename_pane(
        &self,
        space_id: String,
        tab_id: String,
        pane_id: String,
        name: String,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        self.edit_cas(LayoutIntent::RenamePane {
            space_id,
            tab_id,
            pane_id,
            name,
        })
        .await
    }

    /// Names a terminal wherever it is shown: its tab when it is alone there, else its pane. An
    /// empty name lets it follow its program again. Nothing else comes to the front.
    pub async fn rename_terminal(
        &self,
        terminal_id: &str,
        name: String,
    ) -> Result<(), LayoutClientError> {
        let place = self.with_current_view(|view| {
            let (space, tab, pane) = view.model.locate_terminal(terminal_id)?;
            let alone = tab.panes().len() == 1;
            let ids = (space.id.clone(), tab.id.clone(), pane.id.clone());
            Some((ids, alone, pane.title.is_some()))
        });
        let Some(((space_id, tab_id, pane_id), alone, titled)) = place else {
            return Err(LayoutClientError::Domain {
                code: String::from("terminal_not_found"),
                message: String::from("This terminal is in no tab."),
            });
        };
        let rename_pane = |name: String| LayoutIntent::RenamePane {
            space_id: space_id.clone(),
            tab_id: tab_id.clone(),
            pane_id: pane_id.clone(),
            name,
        };
        let mut edits = Vec::with_capacity(2);
        if alone {
            // A name from when it was in a split would hide the new one.
            edits.extend(titled.then(|| rename_pane(String::new())));
            edits.push(LayoutIntent::Rename {
                space_id: space_id.clone(),
                tab_id: Some(tab_id.clone()),
                name,
            });
        } else {
            edits.push(rename_pane(name));
        }
        let _serial = self.inner.edit_lock.lock().await;
        for edit in edits {
            self.edit_locked(edit, None, None, Some(KEEP_FOCUS)).await?;
        }
        Ok(())
    }

    /// Ends a program through the panes that show it, so its place goes with it. Returns `false`
    /// when no tab shows it.
    pub async fn end_terminal(&self, terminal_id: &str) -> Result<bool, LayoutClientError> {
        let places: Vec<(String, String, String)> = self.with_current_view(|view| {
            let tabs = view
                .model
                .spaces
                .iter()
                .flat_map(|space| space.tabs.iter().map(move |tab| (space, tab)));
            tabs.flat_map(|(space, tab)| {
                tab.panes()
                    .into_iter()
                    .filter(|pane| pane.terminal_id() == Some(terminal_id))
                    .map(|pane| (space.id.clone(), tab.id.clone(), pane.id.clone()))
                    .collect::<Vec<_>>()
            })
            .collect()
        });
        let placed = !places.is_empty();
        for (space_id, tab_id, pane_id) in places {
            match self
                .close_pane(space_id, tab_id, pane_id, CloseDisposition::End)
                .await?
            {
                LayoutEditResult::Settled {
                    release_failures, ..
                } if release_failures.is_empty() => {}
                _ => {
                    return Err(LayoutClientError::Domain {
                        code: String::from("outcome_unknown"),
                        message: String::from("The program did not end."),
                    });
                }
            }
        }
        Ok(placed)
    }

    /// Reorders a Tab inside a Space.
    pub async fn move_tab(
        &self,
        space_id: String,
        tab_id: String,
        index: usize,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        self.edit_cas(LayoutIntent::MoveTab {
            space_id,
            tab_id,
            index,
        })
        .await
    }

    /// Moves or swaps a pane inside a Tab.
    pub async fn move_pane(
        &self,
        space_id: String,
        tab_id: String,
        pane_id: String,
        target: MovePaneTarget,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        self.edit_cas(LayoutIntent::MovePane {
            id: Some(Uuid::new_v4().to_string()),
            space_id,
            tab_id,
            pane_id,
            target,
        })
        .await
    }

    /// Moves a pane into another existing Tab inside the same Space without terminating its
    /// terminal process or recording an undo-close toast (SIGO-1110).
    pub async fn move_pane_to_tab(
        &self,
        space_id: String,
        source_tab_id: String,
        pane_id: String,
        target_tab_id: String,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        if source_tab_id == target_tab_id {
            return Err(LayoutClientError::Domain {
                code: String::from("invalid_input"),
                message: String::from("target tab matches source tab"),
            });
        }
        let (terminal_id, pane_title, target_pane_id) = {
            let guard = self
                .inner
                .state
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let model = guard.machine.model();
            let space = model
                .space(&space_id)
                .ok_or_else(|| LayoutClientError::Domain {
                    code: String::from("invalid_input"),
                    message: String::from("unknown space"),
                })?;
            let src_tab = space
                .tabs
                .iter()
                .find(|t| t.id == source_tab_id)
                .ok_or_else(|| LayoutClientError::Domain {
                    code: String::from("invalid_input"),
                    message: String::from("unknown source tab"),
                })?;
            let mut src_panes = Vec::new();
            src_tab.root.collect_panes(&mut src_panes);
            if src_panes.len() < 2 {
                return Err(LayoutClientError::Domain {
                    code: String::from("invalid_input"),
                    message: String::from("cannot drag pane out of single-pane tab"),
                });
            }
            let src_pane = src_panes
                .into_iter()
                .find(|p| p.id == pane_id)
                .ok_or_else(|| LayoutClientError::Domain {
                    code: String::from("invalid_input"),
                    message: String::from("unknown pane"),
                })?;
            let terminal_id = src_pane
                .terminal_id()
                .ok_or_else(|| LayoutClientError::Domain {
                    code: String::from("invalid_input"),
                    message: String::from("pane has no terminal"),
                })?
                .to_owned();
            let pane_title = src_pane.title.clone();

            let dst_tab = space
                .tabs
                .iter()
                .find(|t| t.id == target_tab_id)
                .ok_or_else(|| LayoutClientError::Domain {
                    code: String::from("invalid_input"),
                    message: String::from("unknown target tab"),
                })?;
            let mut dst_panes = Vec::new();
            dst_tab.root.collect_panes(&mut dst_panes);
            let target_pane_id = dst_panes.first().map(|p| p.id.clone()).ok_or_else(|| {
                LayoutClientError::Domain {
                    code: String::from("invalid_input"),
                    message: String::from("target tab has no panes"),
                }
            })?;
            (terminal_id, pane_title, target_pane_id)
        };

        let _ = self
            .edit_cas(LayoutIntent::SplitPane {
                id: Uuid::new_v4().to_string(),
                space_id: space_id.clone(),
                tab_id: target_tab_id.clone(),
                pane_id: target_pane_id,
                terminal: terminal_id,
                direction: SplitDirection::Right,
                title: pane_title,
            })
            .await?;

        let outcome = self
            .edit_cas(LayoutIntent::ClosePane {
                space_id: space_id.clone(),
                tab_id: source_tab_id,
                pane_id,
                disposition: CloseDisposition::Keep,
            })
            .await?;

        self.select_tab(&space_id, &target_tab_id);
        Ok(outcome)
    }

    /// Detaches a pane from a multi-pane Tab into a new Tab in the same Space without terminating
    /// its terminal process or recording an undo-close toast (SIGO-1110).
    pub async fn detach_pane_to_new_tab(
        &self,
        space_id: String,
        source_tab_id: String,
        pane_id: String,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        let (space_index, tab_index, terminal_id, pane_title) = {
            let guard = self
                .inner
                .state
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let model = guard.machine.model();
            let (space_index, space) = model
                .spaces
                .iter()
                .enumerate()
                .find(|(_, s)| s.id == space_id)
                .ok_or_else(|| LayoutClientError::Domain {
                    code: String::from("invalid_input"),
                    message: String::from("unknown space"),
                })?;
            let src_tab = space
                .tabs
                .iter()
                .find(|t| t.id == source_tab_id)
                .ok_or_else(|| LayoutClientError::Domain {
                    code: String::from("invalid_input"),
                    message: String::from("unknown source tab"),
                })?;
            let mut src_panes = Vec::new();
            src_tab.root.collect_panes(&mut src_panes);
            if src_panes.len() < 2 {
                return Err(LayoutClientError::Domain {
                    code: String::from("invalid_input"),
                    message: String::from("cannot detach pane from single-pane tab"),
                });
            }
            let src_pane = src_panes
                .into_iter()
                .find(|p| p.id == pane_id)
                .ok_or_else(|| LayoutClientError::Domain {
                    code: String::from("invalid_input"),
                    message: String::from("unknown pane"),
                })?;
            let terminal_id = src_pane
                .terminal_id()
                .ok_or_else(|| LayoutClientError::Domain {
                    code: String::from("invalid_input"),
                    message: String::from("pane has no terminal"),
                })?
                .to_owned();
            (
                space_index,
                space.tabs.len(),
                terminal_id,
                src_pane.title.clone(),
            )
        };

        let detach_uuid = Uuid::new_v4().to_string();
        let new_tab_id = format!("t_{}", &detach_uuid[..8]);
        let new_pane_id = format!("p_{}", &detach_uuid[..8]);
        let mut block = Map::new();
        block.insert(String::from("id"), Value::String(new_pane_id.clone()));
        block.insert(String::from("type"), Value::String(String::from("block")));
        block.insert(String::from("weight"), Value::from(1.0));
        block.insert(
            String::from("content"),
            serde_json::json!({ "terminal": terminal_id }),
        );
        if let Some(ref title) = pane_title {
            block.insert(String::from("title"), Value::String(title.clone()));
        }
        let closed_space = serde_json::json!({
            "id": space_id,
            "tabs": [{
                "id": new_tab_id,
                "root": Value::Object(block),
            }],
        });
        let entry = ClosedEntry {
            id: detach_uuid,
            closed_space_json: closed_space.to_string(),
            pane_id: None,
            focused_pane_id: None,
            space_index,
            tab_index,
            shared_terminals: vec![terminal_id.clone()],
            label: pane_title
                .or_else(|| self.terminal_title(&terminal_id))
                .unwrap_or_else(|| String::from("pane")),
            is_tab: true,
        };

        let _ = self.edit_cas(LayoutIntent::RestoreClosed { entry }).await?;
        let outcome = self
            .edit_cas(LayoutIntent::ClosePane {
                space_id: space_id.clone(),
                tab_id: source_tab_id,
                pane_id,
                disposition: CloseDisposition::Keep,
            })
            .await?;

        self.select_tab(&space_id, &new_tab_id);
        Ok(outcome)
    }

    /// Persists explicit split weights via `LayoutService/EditLayout`.
    pub async fn resize_split(
        &self,
        space_id: String,
        tab_id: String,
        split_id: String,
        sizes: Vec<SplitChildSize>,
    ) -> Result<LayoutEditResult, LayoutClientError> {
        self.edit_cas(LayoutIntent::ResizeSplit {
            space_id,
            tab_id,
            split_id,
            sizes,
        })
        .await
    }

    /// Begins a live divider drag without issuing any RPC (`DP-052`, `DP-073`, `DP-074`).
    pub fn begin_divider_drag(
        &self,
        split_id: &str,
        divider_index: usize,
        writer_mode: bool,
    ) -> bool {
        let mut guard = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let ok = guard
            .machine
            .begin_divider_drag(split_id, divider_index, writer_mode);
        if ok {
            let _ = self.publish_locked(&guard);
        }
        ok
    }

    /// Updates live divider preview weights during drag (zero RPCs during drag).
    pub fn update_divider_drag(&self, delta_fraction: f64) -> Option<DividerDragSession> {
        let mut guard = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let drag = guard.machine.update_divider_drag(delta_fraction)?.clone();
        let _ = self.publish_locked(&guard);
        Some(drag)
    }

    /// Finishes the live divider drag and persists `ResizeSplit` **once** on release (`DP-074`).
    pub async fn finish_divider_drag(&self) -> Result<Option<LayoutEditResult>, LayoutClientError> {
        let intent = {
            let mut guard = self
                .inner
                .state
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let intent = guard.machine.finish_divider_drag();
            let _ = self.publish_locked(&guard);
            intent
        };
        match intent {
            Some(resize) => self.edit_cas(resize).await.map(Some),
            None => Ok(None),
        }
    }

    /// Starts keyboard Resize mode on `pane_id`, or on the focused pane (decision 0183).
    pub fn begin_pane_resize(&self, pane_id: Option<&str>, writer_mode: bool) -> bool {
        let mut started = false;
        self.mutate_scene(|m| started = m.begin_pane_resize(pane_id, writer_mode));
        started
    }

    /// Moves the divider of `direction`'s axis one step. Issues no RPC.
    pub fn step_pane_resize(&self, direction: SplitDirection) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.step_pane_resize(direction);
        })
    }

    /// Leaves Resize mode with every divider back where it was.
    pub fn cancel_pane_resize(&self) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.cancel_pane_resize();
        })
    }

    /// Stops taking keys and returns what [`Self::save_pane_resize`] has to send, once.
    #[must_use]
    pub fn begin_pane_resize_save(&self) -> Option<PaneResizeSave> {
        let mut save = None;
        self.mutate_scene(|m| save = m.begin_pane_resize_save());
        save
    }

    /// Saves the sizes against the version the mode started from, one edit per moved divider.
    pub async fn save_pane_resize(&self, save: PaneResizeSave) -> Result<(), LayoutClientError> {
        let mut version = save.version;
        let mut result = Ok(());
        for intent in save.intents {
            match self.edit_at_version(version, intent).await {
                Ok(LayoutEditResult::Settled { document, .. }) => version = document.version,
                Ok(_) => {}
                Err(error) => {
                    result = Err(error);
                    break;
                }
            }
        }
        let conflict = matches!(result, Err(LayoutClientError::ConflictExhausted { .. }));
        self.mutate_scene(|m| m.settle_pane_resize(!conflict));
        result
    }

    /// Local scene selection / navigation mutations (synchronous, zero RPCs).
    pub fn select_space(&self, space_id: &str) -> LayoutSceneView {
        let mut state = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if state.machine.select_space(space_id) {
            state.focus_revision += 1;
        }
        self.publish_locked(&state)
    }

    pub fn select_tab(&self, space_id: &str, tab_id: &str) -> LayoutSceneView {
        let mut state = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if state.machine.select_tab(space_id, tab_id) {
            state.focus_revision += 1;
        }
        self.publish_locked(&state)
    }

    pub fn step_tab(&self, delta: isize) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.step_tab(delta);
        })
    }

    pub fn focus_pane(&self, pane_id: &str) -> LayoutSceneView {
        let mut state = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let waiting = self.with_current_view(|view| {
            view.waiting_pane_ids.iter().any(|id| id == pane_id)
                && view.active_tab_id.as_deref().is_some_and(|tab| {
                    view.model
                        .locate_pane(pane_id)
                        .is_some_and(|(_, owner, _)| owner.id == tab)
                })
        });
        Self::apply_pane_focus(&mut state, pane_id, waiting);
        self.publish_locked(&state)
    }

    fn apply_pane_focus(state: &mut ClientState, pane_id: &str, waiting: bool) {
        if waiting {
            if let Some(pending) = state
                .pending_pane_edits
                .iter_mut()
                .find(|edit| edit.key == pane_id)
            {
                state.focus_revision += 1;
                pending.focus_revision = state.focus_revision;
            }
        } else if state.machine.focus_pane(pane_id) {
            state.focus_revision += 1;
        }
    }

    /// Records a pointer focus change from the visible native terminal surface.
    pub fn focus_visible_pane(&self, pane_id: &str) {
        let mut guard = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !guard
            .machine
            .visible_pane_ids()
            .iter()
            .any(|id| id == pane_id)
        {
            return;
        }
        guard.focus_revision += 1;
        let changed =
            guard.machine.focused_pane_id() != Some(pane_id) && guard.machine.focus_pane(pane_id);
        if changed || !guard.pending_pane_edits.is_empty() {
            self.publish_locked(&guard);
        }
    }

    pub fn focus_terminal(&self, terminal_id: &str) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.focus_terminal(terminal_id);
        })
    }

    pub fn focus_pane_direction(&self, direction: SplitDirection) -> LayoutSceneView {
        self.navigate_pane_focus(|scene| scene.focus_pane_direction(direction))
    }

    pub fn step_pane_focus(&self, delta: isize) -> LayoutSceneView {
        self.navigate_pane_focus(|scene| scene.step_pane_focus(delta))
    }

    fn navigate_pane_focus(
        &self,
        navigate: impl FnOnce(&mut WorkbenchSceneMachine) -> Option<String>,
    ) -> LayoutSceneView {
        let mut state = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let (projection, waiting, _) = project_pending_pane_edits(&state);
        if let Some(mut projected) = projection {
            if let Some(id) = navigate(&mut projected) {
                Self::apply_pane_focus(&mut state, &id, waiting.contains(&id));
            }
        } else if navigate(&mut state.machine).is_some() {
            state.focus_revision += 1;
        }
        self.publish_locked(&state)
    }

    pub fn toggle_zoom_focused_pane(&self) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.toggle_zoom_focused_pane();
        })
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub fn open_peek(
        &self,
        terminal_id: String,
        title: String,
        parent: Option<(String, String)>,
        status: AgentState,
        initial_cols: u16,
        initial_rows: u16,
        helpers: Vec<PeekStackFrame>,
    ) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.open_peek(
                terminal_id,
                title,
                parent,
                status,
                initial_cols,
                initial_rows,
                helpers,
            );
        })
    }

    pub fn mark_peek_frame_arrived(&self) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.mark_peek_frame_arrived();
        })
    }

    pub fn peek_take_control(&self) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.peek_take_control();
        })
    }

    pub fn peek_mark_exited(&self, exit_code: Option<i32>) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.peek_mark_exited(exit_code);
        })
    }

    pub fn peek_toggle_fit(&self) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.peek_toggle_fit();
        })
    }

    pub fn peek_toggle_menu(&self) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.peek_toggle_menu();
        })
    }

    pub fn peek_browse_helper(
        &self,
        helper_terminal_id: String,
        helper_title: String,
        helper_status: AgentState,
    ) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.peek_browse_helper(helper_terminal_id, helper_title, helper_status);
        })
    }

    pub fn peek_navigate_parent(&self) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.peek_navigate_parent();
        })
    }

    /// Pins the active Peek into the active tab as a split pane (`DP-065`).
    pub async fn pin_peek(
        &self,
        direction: SplitDirection,
    ) -> Result<Option<LayoutEditResult>, LayoutClientError> {
        let intent = {
            let mut guard = self
                .inner
                .state
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let intent = guard
                .machine
                .pin_peek_into_workbench(Uuid::new_v4().to_string(), direction);
            let _ = self.publish_locked(&guard);
            intent
        };
        match intent {
            Some(split) => self.edit_cas(split).await.map(Some),
            None => Ok(None),
        }
    }

    pub fn close_peek(&self) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.close_peek();
        })
    }

    pub fn set_full_screen(&self, full_screen: bool) -> LayoutSceneView {
        self.mutate_scene(|m| {
            let _ = m.set_full_screen(full_screen);
        })
    }

    pub fn set_theme(&self, theme: ThemeMode) -> LayoutSceneView {
        self.mutate_scene(|m| m.set_theme(theme))
    }

    /// Hides the Reopen Closed notice; with `Some(seq)` only if it is still that notice.
    ///
    /// The programs of closes that were not undone are to end then; see [`Self::start_ending`].
    pub fn dismiss_undo_toast(&self, seq: Option<u64>) -> LayoutSceneView {
        self.edit_closed_history(|machine| machine.dismiss_undo_toast(seq));
        self.snapshot()
    }

    /// Takes the terminals that closes left to end. Call [`Self::ending_failed`] for those that
    /// did not.
    #[must_use]
    pub fn start_ending(&self) -> Vec<String> {
        self.inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .machine
            .start_ending()
    }

    /// Puts `terminals` back on the lists, because ending them did not work.
    pub fn ending_failed(&self, terminals: &[String]) -> LayoutSceneView {
        self.mutate_scene(|machine| machine.ending_failed(terminals))
    }

    /// Gracefully stops the background `WatchLayout` task.
    pub async fn shutdown(&self) {
        self.inner.shutdown.cancel();
        self.inner.tracker.close();
        self.inner.tracker.wait().await;
    }

    fn current_version(&self) -> u64 {
        self.inner
            .state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .machine
            .document()
            .version
    }

    fn capture_entry(
        &self,
        space_id: &str,
        tab_id: &str,
        pane_id: Option<&str>,
    ) -> Option<CapturedClose> {
        let guard = self
            .inner
            .state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let raw = guard.machine.document().raw.as_ref()?;
        let mut entry = capture_closed_entry(
            raw,
            Uuid::new_v4().to_string(),
            space_id,
            tab_id,
            pane_id,
            |terminal_id| self.terminal_title(terminal_id),
        )?;
        if entry.is_tab {
            entry.focused_pane_id = guard.machine.focused_pane_in_tab(tab_id).map(str::to_owned);
        }
        let index = entry.space_index;
        let space = guard.machine.model().spaces.get(index)?;
        Some(CapturedClose {
            space_id: space_id.to_owned(),
            space_name: space_display_name(
                space,
                index,
                &guard.repositories,
                &guard.places,
                guard.home.as_deref(),
            ),
            entry,
        })
    }

    fn record_closed_entry(&self, closed: CapturedClose) {
        self.edit_closed_history(|machine| {
            machine.record_closed(closed.entry);
            if machine.model().space(&closed.space_id).is_none() {
                machine.note_space_closed(&closed.space_name);
            }
        });
    }

    fn edit_closed_history(&self, edit: impl FnOnce(&mut WorkbenchSceneMachine)) {
        let entries = {
            let mut guard = self
                .inner
                .state
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            edit(&mut guard.machine);
            let _ = self.publish_locked(&guard);
            guard.machine.closed_history().to_vec()
        };
        self.inner.history_store.save(&entries);
    }

    fn mutate_scene(&self, f: impl FnOnce(&mut WorkbenchSceneMachine)) -> LayoutSceneView {
        let mut guard = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let before = selection(&guard.machine);
        f(&mut guard.machine);
        if before != selection(&guard.machine) {
            guard.focus_revision += 1;
        }
        self.publish_locked(&guard)
    }

    fn preview_close(&self, intent: LayoutIntent) -> Option<PendingPaneEditGuard<'_>> {
        let mut state = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let (space_id, tab_id, pane_id) = bound_target(&intent)?;
        let pane = state
            .machine
            .model()
            .tab(space_id, tab_id)?
            .root
            .find_pane(pane_id)?;
        if matches!(&intent, LayoutIntent::CollapseFinishedShell { terminal, .. } if pane.terminal_id() != Some(terminal))
            || state.pending_pane_edits.iter().any(|edit| {
                is_close(&edit.intent)
                    && edit.matches_target(state.machine.model())
                    && bound_target(&edit.intent) == Some((space_id, tab_id, pane_id))
            })
        {
            return None;
        }
        let target_binding = Some(pane.content.clone());
        Some(self.queue_bound_preview(
            &mut state,
            intent,
            Uuid::new_v4().to_string(),
            target_binding,
        ))
    }

    fn queue_bound_preview(
        &self,
        state: &mut ClientState,
        intent: LayoutIntent,
        key: String,
        target_binding: Option<PaneContent>,
    ) -> PendingPaneEditGuard<'_> {
        state.pending_pane_edits.push(PendingPaneEdit {
            key: key.clone(),
            intent,
            focus_revision: state.focus_revision,
            target_binding,
        });
        self.publish_locked(state);
        PendingPaneEditGuard(self, key)
    }

    fn version_for_edit(&self, preview_key: Option<&str>) -> Option<u64> {
        let state = self
            .inner
            .state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(key) = preview_key {
            let edit = state
                .pending_pane_edits
                .iter()
                .find(|edit| edit.key == key)?;
            if !edit.matches_target(state.machine.model()) {
                return None;
            }
        }
        Some(state.machine.document().version)
    }

    fn obsolete_edit(&self) -> LayoutEditResult {
        let state = self
            .inner
            .state
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        LayoutEditResult::Settled {
            document: state.machine.document().clone(),
            obsolete: true,
            created_tab_id: None,
            created_pane_id: None,
            focused_pane_id: None,
            release_failures: Vec::new(),
            restored: None,
            needs_confirmation: false,
        }
    }

    fn publish_locked(&self, state: &ClientState) -> LayoutSceneView {
        let writes = self.inner.edit_write_count.load(Ordering::Relaxed);
        let mut view = build_view(&self.inner.core_id, state, writes);
        let (stage_changed, was_editing) = {
            let previous = self.inner.view_tx.borrow();
            let stage_changed = view.model != previous.model
                || view.waiting_pane_ids != previous.waiting_pane_ids
                || view.closing_pane_ids != previous.closing_pane_ids
                || view.visible_pane_ids != previous.visible_pane_ids
                || view.active_tab_id != previous.active_tab_id;
            view.pane_edit_frame = if stage_changed {
                NEXT_PANE_EDIT_FRAME.fetch_add(1, Ordering::Relaxed)
            } else {
                previous.pane_edit_frame
            };
            (stage_changed, previous.has_pane_edit())
        };
        self.inner.view_tx.send_replace(view.clone());
        if stage_changed
            && (view.has_pane_edit() || was_editing)
            && let Some(present) = self.inner.pane_edit_presenter.get()
        {
            present(&view);
        }
        view
    }

    fn spawn_watch_loop(&self) {
        let client = self.clone();
        let shutdown = self.inner.shutdown.clone();
        drop(self.inner.tracker.spawn(async move {
            loop {
                if shutdown.is_cancelled() {
                    break;
                }
                let cursor = client
                    .inner
                    .state
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .cursor
                    .clone();
                let stream_res = client
                    .inner
                    .transport
                    .watch_layout(vec![client.inner.core_id.clone()], cursor)
                    .await;
                let mut stream = match stream_res {
                    Ok(s) => s,
                    Err(err) => {
                        tracing::debug!(error = %err, "WatchLayout subscribe deferred");
                        tokio::select! {
                            () = shutdown.cancelled() => break,
                            () = tokio::time::sleep(client.inner.config.watch_retry_delay) => continue,
                        }
                    }
                };
                loop {
                    let frame = tokio::select! {
                        () = shutdown.cancelled() => {
                            stream.cancel();
                            return;
                        }
                        next = stream.next_frame() => next,
                    };
                    match frame {
                        Ok(Some(f)) => {
                            // A locally committed split must publish its layout and focus together,
                            // even when the Host broadcasts the document before replying.
                            let _edit = tokio::select! {
                                () = shutdown.cancelled() => {
                                    stream.cancel();
                                    return;
                                }
                                lock = client.inner.edit_lock.lock() => lock,
                            };
                            client.apply_watch_frame(f);
                        }
                        Ok(None) | Err(_) => break,
                    }
                }
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    () = tokio::time::sleep(client.inner.config.watch_retry_delay) => {}
                }
            }
        }));
    }

    fn apply_watch_frame(&self, frame: crate::types::LayoutWatchFrame) {
        let mut guard = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(cursor) = frame.cursor {
            guard.cursor = Some(cursor);
        }
        if frame.caught_up && frame.document.is_none() && frame.patch_json.is_none() {
            return;
        }
        if !frame.core_id.is_empty() && frame.core_id != self.inner.core_id {
            return;
        }
        if let Some(doc) = frame.document {
            guard.places = frame.places;
            if frame.home.is_some() {
                guard.home = frame.home;
            }
            guard.pending_repositories = frame.pending_repositories;
            guard.repositories = frame.repositories;
            guard.topic_view = Some(build_topic_view_value(
                &doc,
                &guard.places,
                guard.home.as_deref(),
                &guard.repositories,
                &guard.pending_repositories,
            ));
            if doc.version >= guard.machine.document().version {
                guard.machine.apply_document(doc);
                let _ = self.publish_locked(&guard);
            }
            return;
        }
        if let Some(patch_json) = frame.patch_json
            && let Some(mut view) = guard.topic_view.clone()
            && apply_topic_patch(&mut view, &patch_json).is_ok()
        {
            let version = view.get("version").and_then(Value::as_u64).unwrap_or(0);
            let raw_doc = view.get("value").cloned().filter(|v| !v.is_null());
            if let Ok(doc) = VersionedLayoutDocument::from_value(version, raw_doc) {
                guard.places = extract_places_from_topic_view(&view);
                guard.home = view
                    .get("home")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);
                guard.repositories = parse_repositories_value(view.get("repositories"));
                guard.pending_repositories = extract_pending_repositories_from_topic_view(&view);
                guard.topic_view = Some(view);
                if doc.version >= guard.machine.document().version {
                    guard.machine.apply_document(doc);
                    let _ = self.publish_locked(&guard);
                }
            }
        }
    }
}

fn extract_places_from_topic_view(view: &Value) -> BTreeMap<String, String> {
    let mut places = BTreeMap::new();
    if let Some(obj) = view.get("places").and_then(Value::as_object) {
        for (k, v) in obj {
            if let Some(path) = v.as_str() {
                places.insert(k.clone(), path.to_owned());
            }
        }
    }
    places
}

fn extract_pending_repositories_from_topic_view(view: &Value) -> Vec<String> {
    view.get("pendingRepositories")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToOwned::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn build_topic_view_value(
    doc: &VersionedLayoutDocument,
    places: &BTreeMap<String, String>,
    home: Option<&str>,
    repositories: &BTreeMap<String, SpaceRepositoryInfo>,
    pending_repositories: &[String],
) -> Value {
    let mut obj = Map::new();
    obj.insert(String::from("version"), Value::from(doc.version));
    obj.insert(
        String::from("value"),
        doc.raw.clone().unwrap_or(Value::Null),
    );
    if !places.is_empty() {
        let mut p = Map::new();
        for (k, v) in places {
            p.insert(k.clone(), Value::String(v.clone()));
        }
        obj.insert(String::from("places"), Value::Object(p));
    }
    if let Some(h) = home {
        obj.insert(String::from("home"), Value::String(h.to_owned()));
    }
    if !repositories.is_empty() {
        let mut repos_obj = Map::new();
        for (k, repo) in repositories {
            if let Ok(val) = serde_json::to_value(repo) {
                repos_obj.insert(k.clone(), val);
            }
        }
        if !repos_obj.is_empty() {
            obj.insert(String::from("repositories"), Value::Object(repos_obj));
        }
    }
    if !pending_repositories.is_empty() {
        obj.insert(
            String::from("pendingRepositories"),
            Value::Array(
                pending_repositories
                    .iter()
                    .map(|id| Value::String(id.clone()))
                    .collect(),
            ),
        );
    }
    Value::Object(obj)
}

fn selection(scene: &WorkbenchSceneMachine) -> (Option<String>, Option<String>, Option<String>) {
    (
        scene.active_space_id().map(str::to_owned),
        scene.active_tab_id().map(str::to_owned),
        scene.focused_pane_id().map(str::to_owned),
    )
}

fn is_unconfirmed_edit(error: &LayoutClientError) -> bool {
    matches!(error, LayoutClientError::Transport(_))
        || matches!(error, LayoutClientError::Domain { code, .. } if code == "outcome_unknown")
}

fn split_target_changed() -> LayoutClientError {
    LayoutClientError::Rejected {
        code: String::from("split_target_changed"),
    }
}

impl LayoutSceneView {
    fn has_pane_edit(&self) -> bool {
        !self.waiting_pane_ids.is_empty() || !self.closing_pane_ids.is_empty()
    }
}

impl PendingPaneEdit {
    fn matches_target(&self, model: &LayoutModel) -> bool {
        self.target_binding.as_ref().is_none_or(|binding| {
            bound_target(&self.intent).is_some_and(|(space_id, tab_id, pane_id)| {
                model
                    .tab(space_id, tab_id)
                    .and_then(|tab| tab.root.find_pane(pane_id))
                    .is_some_and(|pane| &pane.content == binding)
            })
        })
    }
}

fn bound_target(intent: &LayoutIntent) -> Option<(&str, &str, &str)> {
    match intent {
        LayoutIntent::ClosePane {
            space_id,
            tab_id,
            pane_id,
            ..
        }
        | LayoutIntent::CollapseFinishedShell {
            space_id,
            tab_id,
            pane_id,
            ..
        }
        | LayoutIntent::SplitPane {
            space_id,
            tab_id,
            pane_id,
            ..
        } => Some((space_id, tab_id, pane_id)),
        _ => None,
    }
}

fn is_close(intent: &LayoutIntent) -> bool {
    matches!(
        intent,
        LayoutIntent::ClosePane { .. } | LayoutIntent::CollapseFinishedShell { .. }
    )
}

fn project_pending_pane_edits(
    state: &ClientState,
) -> (Option<WorkbenchSceneMachine>, Vec<String>, Vec<String>) {
    if state.pending_pane_edits.is_empty() {
        return (None, Vec::new(), Vec::new());
    }
    let mut projected = state.machine.clone();
    let mut waiting = Vec::new();
    let mut closing = Vec::new();
    for pending in &state.pending_pane_edits {
        if !pending.matches_target(projected.model()) {
            continue;
        }
        let document = projected.document();
        let Some(raw) = document.raw.as_ref() else {
            break;
        };
        let follow_focus = pending.focus_revision == state.focus_revision;
        let split = match &pending.intent {
            LayoutIntent::CreateTerminal {
                id,
                placement:
                    CreateTerminalPlacement::SplitCurrentDirectory {
                        space_id,
                        tab_id,
                        pane_id,
                        direction,
                        terminal,
                    },
                ..
            } => Some((
                id,
                space_id,
                tab_id,
                pane_id,
                direction,
                terminal.as_deref(),
            )),
            LayoutIntent::SplitPane {
                id,
                space_id,
                tab_id,
                pane_id,
                direction,
                ..
            } => Some((id, space_id, tab_id, pane_id, direction, None)),
            _ => None,
        };
        if let Some((id, space_id, tab_id, pane_id, direction, terminal)) = split {
            if document.model.locate_pane(&pending.key).is_some() {
                continue;
            }
            let placement = core_layout::CreateTerminalPlacement::SplitCurrentDirectory {
                space_id: space_id.clone(),
                tab_id: tab_id.clone(),
                pane_id: pane_id.clone(),
                direction: match direction {
                    SplitDirection::Right => core_layout::SplitDirection::Right,
                    SplitDirection::Down => core_layout::SplitDirection::Down,
                    SplitDirection::Left => core_layout::SplitDirection::Left,
                    SplitDirection::Up => core_layout::SplitDirection::Up,
                },
                terminal: terminal
                    .or_else(|| {
                        document
                            .model
                            .tab(space_id, tab_id)?
                            .root
                            .find_pane(pane_id)?
                            .terminal_id()
                    })
                    .map(str::to_owned),
            };
            if let Some((raw, _)) = core_layout::preview_terminal_split(raw, id, &placement)
                && let Ok(preview) =
                    VersionedLayoutDocument::from_value(document.version, Some(raw))
            {
                projected.apply_document(preview);
            }
            if projected.model().locate_pane(&pending.key).is_some() {
                if follow_focus {
                    projected.focus_pane(&pending.key);
                    projected.clear_pane_zoom();
                }
                waiting.push(pending.key.clone());
            }
            continue;
        }
        if is_close(&pending.intent)
            && let Some((space_id, tab_id, pane_id)) = bound_target(&pending.intent)
        {
            let result = core_layout::edit_layout_document(
                document.version,
                Some(raw),
                document.version,
                &core_layout::LayoutIntent::ClosePane {
                    space_id: space_id.to_owned(),
                    tab_id: tab_id.to_owned(),
                    pane_id: pane_id.to_owned(),
                    disposition: None,
                },
                None,
            );
            if let Some(raw) = result.after
                && let Ok(preview) =
                    VersionedLayoutDocument::from_value(document.version, Some(raw))
            {
                projected.apply_document(preview);
                closing.push(pane_id.to_owned());
            }
        }
    }
    (Some(projected), waiting, closing)
}

fn build_view(core_id: &str, state: &ClientState, edit_write_count: u64) -> LayoutSceneView {
    let (machine, waiting_pane_ids, closing_pane_ids) = project_pending_pane_edits(state);
    let machine = machine.as_ref().unwrap_or(&state.machine);
    LayoutSceneView {
        core_id: core_id.to_owned(),
        version: machine.document().version,
        model: machine.model().clone(),
        places: state.places.clone(),
        home: state.home.clone(),
        pending_repositories: state.pending_repositories.clone(),
        repositories: state.repositories.clone(),
        active_space_id: machine.active_space_id().map(str::to_owned),
        active_tab_id: machine.active_tab_id().map(str::to_owned),
        focused_pane_id: machine.focused_pane_id().map(str::to_owned),
        zoomed_pane_id: machine.zoomed_pane_id().map(str::to_owned),
        waiting_pane_ids,
        closing_pane_ids,
        pane_edit_frame: 0,
        visible_pane_ids: machine.visible_pane_ids(),
        peek: machine.peek().cloned(),
        divider_drag: machine.divider_drag().cloned(),
        pane_resize: machine.pane_resize().cloned(),
        pane_resize_stop: machine.pane_resize_stop().clone(),
        focus_directions: [
            SplitDirection::Left,
            SplitDirection::Right,
            SplitDirection::Up,
            SplitDirection::Down,
        ]
        .into_iter()
        .filter(|direction| machine.pane_toward(*direction).is_some())
        .collect(),
        undo_toast: machine.undo_toast().cloned(),
        closed_history_len: machine.closed_history().len(),
        closing_terminal_ids: machine.closing_terminals(),
        chrome: machine.chrome_metrics(),
        theme: machine.theme(),
        window_title: machine.window_title().to_owned(),
        edit_write_count,
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};

    use serde_json::json;
    use sigo_layout_machine::{PureEditOutcome, StartedTerminal, apply_layout_intent};
    use tokio::sync::{broadcast, oneshot};

    use super::*;
    use crate::port::{BoxFuture, LayoutWatchStreamPort};
    use crate::types::{LayoutReadResult, LayoutWatchFrame, RestoredLocation};

    struct EditBarrier {
        entered: oneshot::Sender<()>,
        resume: oneshot::Receiver<()>,
    }

    struct FakeLayoutServer {
        next_edit_barrier: std::sync::Mutex<Option<EditBarrier>>,
        version: std::sync::Mutex<u64>,
        doc: std::sync::Mutex<Option<Value>>,
        next_terminal: AtomicUsize,
        force_conflict_once: AtomicUsize,
        lose_reply_once: AtomicUsize,
        read_count: AtomicUsize,
        provide_create_proof: bool,
        last_edit: std::sync::Mutex<Option<LayoutIntent>>,
        watch_tx: broadcast::Sender<LayoutWatchFrame>,
    }

    impl FakeLayoutServer {
        fn new(initial: Value) -> Self {
            let (watch_tx, _) = broadcast::channel(32);
            Self {
                next_edit_barrier: std::sync::Mutex::new(None),
                version: std::sync::Mutex::new(1),
                doc: std::sync::Mutex::new(Some(initial)),
                next_terminal: AtomicUsize::new(10),
                force_conflict_once: AtomicUsize::new(0),
                lose_reply_once: AtomicUsize::new(0),
                read_count: AtomicUsize::new(0),
                provide_create_proof: false,
                last_edit: std::sync::Mutex::new(None),
                watch_tx,
            }
        }

        fn pause_next_edit(&self) -> (oneshot::Receiver<()>, oneshot::Sender<()>) {
            let (entered, on_entered) = oneshot::channel();
            let (resume, on_resume) = oneshot::channel();
            *self.next_edit_barrier.lock().unwrap() = Some(EditBarrier {
                entered,
                resume: on_resume,
            });
            (on_entered, resume)
        }

        fn inject_conflict_once(&self) {
            self.force_conflict_once.store(1, AtomicOrdering::Release);
        }

        fn snapshot(&self) -> VersionedLayoutDocument {
            let v = *self.version.lock().unwrap();
            let d = self.doc.lock().unwrap().clone();
            VersionedLayoutDocument::from_value(v, d).unwrap()
        }
    }

    struct FakeWatchStream {
        rx: broadcast::Receiver<LayoutWatchFrame>,
    }

    impl LayoutWatchStreamPort for FakeWatchStream {
        fn next_frame(
            &mut self,
        ) -> BoxFuture<'_, Result<Option<LayoutWatchFrame>, LayoutClientError>> {
            Box::pin(async move {
                match self.rx.recv().await {
                    Ok(frame) => Ok(Some(frame)),
                    Err(
                        broadcast::error::RecvError::Closed
                        | broadcast::error::RecvError::Lagged(_),
                    ) => Ok(None),
                }
            })
        }

        fn cancel(&self) {}
    }

    impl LayoutTransportPort for FakeLayoutServer {
        fn read_layout<'a>(
            &'a self,
            _core_id: &'a str,
        ) -> BoxFuture<'a, Result<LayoutReadResult, LayoutClientError>> {
            self.read_count.fetch_add(1, AtomicOrdering::Relaxed);
            let doc = self.snapshot();
            Box::pin(async move {
                Ok(LayoutReadResult {
                    verified_create_placement: None,
                    document: doc,
                    places: BTreeMap::new(),
                    home: Some(String::from("/tmp")),
                    pending_repositories: Vec::new(),
                    repositories: BTreeMap::new(),
                })
            })
        }

        fn read_create_placement<'a>(
            &'a self,
            core_id: &'a str,
            operation_id: &'a str,
        ) -> BoxFuture<'a, Result<LayoutReadResult, LayoutClientError>> {
            Box::pin(async move {
                let mut read = self.read_layout(core_id).await?;
                if self.provide_create_proof {
                    let pane_id = core_layout::layout_ids(operation_id).pane_id;
                    if let Some(terminal) = read
                        .document
                        .model
                        .locate_pane(&pane_id)
                        .and_then(|(_, _, pane)| pane.terminal_id())
                    {
                        read.verified_create_placement = Some(crate::VerifiedCreatePlacement {
                            operation_id: operation_id.to_owned(),
                            pane_id,
                            terminal_id: terminal.to_owned(),
                        });
                    }
                }
                Ok(read)
            })
        }

        fn edit_layout<'a>(
            &'a self,
            core_id: &'a str,
            expected_version: u64,
            intent: LayoutIntent,
        ) -> BoxFuture<'a, Result<LayoutEditResult, LayoutClientError>> {
            let core_id = core_id.to_owned();
            *self.last_edit.lock().unwrap() = Some(intent.clone());
            Box::pin(async move {
                let barrier = self.next_edit_barrier.lock().unwrap().take();
                if let Some(barrier) = barrier {
                    barrier.entered.send(()).unwrap();
                    if barrier.resume.await.is_err() {
                        return Ok(LayoutEditResult::Rejected {
                            code: String::from("edit_rejected"),
                        });
                    }
                }
                if self.force_conflict_once.swap(0, AtomicOrdering::AcqRel) == 1 {
                    let mut v = self.version.lock().unwrap();
                    *v += 1;
                    let latest =
                        VersionedLayoutDocument::from_value(*v, self.doc.lock().unwrap().clone())
                            .unwrap();
                    return Ok(LayoutEditResult::Conflict { latest });
                }

                let mut v = self.version.lock().unwrap();
                let mut d = self.doc.lock().unwrap();
                let started = matches!(intent, LayoutIntent::CreateTerminal { .. }).then(|| {
                    let n = self.next_terminal.fetch_add(1, AtomicOrdering::Relaxed);
                    StartedTerminal {
                        address: format!("t{n}"),
                        cwd: Some(String::from("/tmp")),
                    }
                });
                match apply_layout_intent(
                    *v,
                    d.as_ref(),
                    expected_version,
                    &intent,
                    started.as_ref(),
                ) {
                    PureEditOutcome::Conflict { .. } => {
                        let latest = VersionedLayoutDocument::from_value(*v, d.clone()).unwrap();
                        Ok(LayoutEditResult::Conflict { latest })
                    }
                    PureEditOutcome::Settled {
                        obsolete,
                        created_tab_id,
                        created_pane_id,
                        focused_pane_id,
                        after,
                        ..
                    } => {
                        if let Some(next_doc) = after {
                            *v += 1;
                            *d = Some(next_doc);
                        }
                        if self.lose_reply_once.swap(0, AtomicOrdering::AcqRel) == 1 {
                            return Err(LayoutClientError::Domain {
                                code: "outcome_unknown".into(),
                                message: "The split could not be confirmed.".into(),
                            });
                        }
                        let snap = VersionedLayoutDocument::from_value(*v, d.clone()).unwrap();
                        let restored = matches!(intent, LayoutIntent::RestoreClosed { .. })
                            .then(|| {
                                let pid = focused_pane_id.clone().unwrap_or_default();
                                snap.model
                                    .locate_pane(&pid)
                                    .map(|(sp, tb, p)| RestoredLocation {
                                        space_id: sp.id.clone(),
                                        tab_id: tb.id.clone(),
                                        pane_id: p.id.clone(),
                                        moved: false,
                                        already_open: false,
                                        exited: 0,
                                    })
                            })
                            .flatten();
                        let _ = self.watch_tx.send(LayoutWatchFrame {
                            core_id,
                            document: Some(snap.clone()),
                            places: BTreeMap::new(),
                            home: Some(String::from("/tmp")),
                            pending_repositories: Vec::new(),
                            repositories: BTreeMap::new(),
                            cursor: Some(LayoutTopicCursor {
                                generation: String::from("g1"),
                                seq: *v,
                            }),
                            caught_up: false,
                            patch_json: None,
                        });
                        Ok(LayoutEditResult::Settled {
                            document: snap,
                            obsolete,
                            created_tab_id,
                            created_pane_id,
                            focused_pane_id,
                            release_failures: Vec::new(),
                            restored,
                            needs_confirmation: false,
                        })
                    }
                }
            })
        }

        fn watch_layout(
            &self,
            _core_ids: Vec<String>,
            _resume_cursor: Option<LayoutTopicCursor>,
        ) -> BoxFuture<'_, Result<Box<dyn LayoutWatchStreamPort>, LayoutClientError>> {
            let rx = self.watch_tx.subscribe();
            Box::pin(async move {
                Ok::<Box<dyn LayoutWatchStreamPort>, _>(Box::new(FakeWatchStream { rx }))
            })
        }
    }

    fn seed() -> Value {
        json!({
            "spaces": [{
                "id": "sp-1",
                "name": "Local",
                "folder": "/tmp",
                "tabs": [{
                    "id": "tb-1",
                    "name": "Main",
                    "root": {
                        "id": "row-1",
                        "type": "row",
                        "children": [
                            { "id": "p-left", "type": "block", "content": { "terminal": "t1" } },
                            { "id": "p-right", "type": "block", "content": { "terminal": "t2" } }
                        ]
                    }
                }]
            }]
        })
    }

    #[tokio::test]
    async fn unconfirmed_split_reads_committed_layout_without_authorizing_input_or_replaying() {
        for provide_create_proof in [false, true] {
            check_unconfirmed_split_readback(provide_create_proof).await;
        }
    }

    async fn check_unconfirmed_split_readback(provide_create_proof: bool) {
        let mut fixture = FakeLayoutServer::new(seed());
        fixture.provide_create_proof = provide_create_proof;
        let server = Arc::new(fixture);
        let client = LayoutClient::connect_with_transport(
            "core-1".into(),
            Arc::<FakeLayoutServer>::clone(&server),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();
        server.lose_reply_once.store(1, AtomicOrdering::Release);
        let mut pane_id = String::new();
        let result = client
            .create_split_with_preview(
                Some("p-right"),
                SplitDirection::Down,
                TerminalLaunch::Shell,
                None,
                |id| pane_id = id.to_owned(),
            )
            .await;
        if provide_create_proof {
            assert!(matches!(
                result,
                Err(LayoutClientError::SplitPlacementVerified)
            ));
        } else {
            assert!(
                matches!(result, Err(LayoutClientError::Domain { code, .. }) if code == "outcome_unknown")
            );
        }
        let view = client.snapshot();
        assert_eq!(
            view.model.locate_pane(&pane_id).unwrap().2.terminal_id(),
            Some("t10")
        );
        assert_eq!(view.waiting_pane_ids, Vec::<String>::new());
        assert_eq!(server.read_count.load(AtomicOrdering::Relaxed), 2);
        assert_eq!(server.next_terminal.load(AtomicOrdering::Relaxed), 11);
        assert_eq!(server.snapshot().version, 2);
        client.shutdown().await;
    }

    #[tokio::test]
    async fn keyboard_navigation_uses_the_pending_split_and_preserves_later_focus() {
        let server = Arc::new(FakeLayoutServer::new(seed()));
        let client = LayoutClient::connect_with_transport(
            "core-1".into(),
            Arc::<FakeLayoutServer>::clone(&server),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();
        client.focus_pane("p-right");
        let (entered, resume) = server.pause_next_edit();
        let split_client = client.clone();
        let splitting = tokio::spawn(async move {
            split_client
                .create_split(None, SplitDirection::Right, TerminalLaunch::Shell, None)
                .await
        });
        entered.await.unwrap();
        let view = client.snapshot();
        let waiting = view.waiting_pane_ids[0].as_str();
        assert_eq!(view.focused_pane_id.as_deref(), Some(waiting));
        assert_eq!(view.focus_directions, [SplitDirection::Left]);
        assert_eq!(
            client
                .focus_pane_direction(SplitDirection::Left)
                .focused_pane_id
                .as_deref(),
            Some("p-right")
        );
        assert_eq!(
            client.step_pane_focus(1).focused_pane_id.as_deref(),
            Some(waiting)
        );
        assert_eq!(
            client.step_pane_focus(1).focused_pane_id.as_deref(),
            Some("p-left")
        );
        resume.send(()).unwrap();
        splitting.await.unwrap().unwrap();
        assert_eq!(client.snapshot().focused_pane_id.as_deref(), Some("p-left"));
        client.shutdown().await;
    }

    #[tokio::test]
    async fn automatic_close_is_unsent_if_the_active_tab_changes_while_the_writer_is_held() {
        let mut document = seed();
        document["spaces"][0]["tabs"].as_array_mut().unwrap().push(json!({
            "id": "other-tab",
            "root": {"id": "other-pane", "type": "block", "content": {"terminal": "other-terminal"}}
        }));
        let server = Arc::new(FakeLayoutServer::new(document));
        let client = LayoutClient::connect_with_transport(
            "core-1".into(),
            Arc::<FakeLayoutServer>::clone(&server),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();
        let (entered, resume) = server.pause_next_edit();
        let split_client = client.clone();
        let splitting = tokio::spawn(async move {
            split_client
                .create_split(
                    Some("p-left"),
                    SplitDirection::Right,
                    TerminalLaunch::Shell,
                    None,
                )
                .await
        });
        entered.await.unwrap();
        let mut scenes = client.subscribe();
        let collapse_client = client.clone();
        let collapsing = tokio::spawn(async move {
            collapse_client
                .collapse_finished_shell_if(
                    LayoutIntent::CollapseFinishedShell {
                        space_id: "sp-1".into(),
                        tab_id: "tb-1".into(),
                        pane_id: "p-right".into(),
                        terminal: "t2".into(),
                        created_ms: 10,
                        finished_ms: 20,
                    },
                    || collapse_client.snapshot().active_tab_id.as_deref() == Some("tb-1"),
                )
                .await
        });
        scenes
            .wait_for(|view| view.closing_pane_ids.iter().any(|id| id == "p-right"))
            .await
            .unwrap();
        client.select_tab("sp-1", "other-tab");
        resume.send(()).unwrap();
        splitting.await.unwrap().unwrap();
        assert!(matches!(
            collapsing.await.unwrap().unwrap(),
            LayoutEditResult::Settled { obsolete: true, .. }
        ));
        assert_eq!(server.snapshot().version, 2);
        assert!(server.snapshot().model.locate_pane("p-right").is_some());
        client.shutdown().await;
    }

    #[tokio::test]
    async fn native_presenter_delivers_independent_closes_during_held_existing_split() {
        let server = Arc::new(FakeLayoutServer::new(seed()));
        let client = LayoutClient::connect_with_transport(
            String::from("core-1"),
            Arc::<FakeLayoutServer>::clone(&server),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();
        let (present_tx, mut presented) = tokio::sync::mpsc::unbounded_channel();
        client.set_pane_edit_presenter(move |scene| {
            present_tx.send(scene.clone()).unwrap();
        });

        let (entered, resume) = server.pause_next_edit();
        let split_client = client.clone();
        let splitting = tokio::spawn(async move {
            split_client
                .split_existing_terminal(
                    ("sp-1".into(), "tb-1".into(), "p-right".into()),
                    "t3".into(),
                    SplitDirection::Down,
                    None,
                    |_| {},
                )
                .await
                .unwrap()
        });
        entered.await.unwrap();
        let first = presented.try_recv().unwrap();
        let [waiting] = first.waiting_pane_ids.as_slice() else {
            panic!("expected an existing-terminal split placeholder");
        };
        assert_eq!(first.focused_pane_id.as_ref(), Some(waiting));
        assert_eq!(first.visible_pane_ids.len(), 3);

        let close_client = client.clone();
        let closing = tokio::spawn(async move {
            close_client
                .close_pane(
                    "sp-1".into(),
                    "tb-1".into(),
                    "p-left".into(),
                    CloseDisposition::Keep,
                )
                .await
        });
        let second = tokio::time::timeout(std::time::Duration::from_secs(5), presented.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(second.closing_pane_ids, ["p-left"]);
        let collapse_client = client.clone();
        let collapsing = tokio::spawn(async move {
            collapse_client
                .edit_cas(LayoutIntent::CollapseFinishedShell {
                    space_id: "sp-1".into(),
                    tab_id: "tb-1".into(),
                    pane_id: "p-right".into(),
                    terminal: "t2".into(),
                    created_ms: 123,
                    finished_ms: 456,
                })
                .await
        });
        let third = tokio::time::timeout(std::time::Duration::from_secs(5), presented.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(third.closing_pane_ids, ["p-left", "p-right"]);
        assert_eq!(third.visible_pane_ids, std::slice::from_ref(waiting));
        assert_eq!(server.snapshot().version, 1);
        assert_eq!(third.closed_history_len, 0);

        resume.send(()).unwrap();
        splitting.await.unwrap();
        closing.await.unwrap().unwrap();
        collapsing.await.unwrap().unwrap();
        let confirmed = client.snapshot();
        assert_eq!(
            confirmed
                .model
                .locate_pane(waiting)
                .unwrap()
                .2
                .terminal_id(),
            Some("t3")
        );
        assert_eq!(confirmed.closed_history_len, 1);
        assert_eq!(confirmed.closing_pane_ids, Vec::<String>::new());
        client.shutdown().await;
    }

    #[tokio::test]
    async fn finished_shell_preview_withdraws_when_cas_rebinds_its_pane() {
        let server = Arc::new(FakeLayoutServer::new(seed()));
        let client = LayoutClient::connect_with_transport(
            String::from("core-1"),
            Arc::<FakeLayoutServer>::clone(&server),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();

        let (entered, resume) = server.pause_next_edit();
        let closing_client = client.clone();
        let closing = tokio::spawn(async move {
            closing_client
                .edit_cas(LayoutIntent::CollapseFinishedShell {
                    space_id: String::from("sp-1"),
                    tab_id: String::from("tb-1"),
                    pane_id: String::from("p-left"),
                    terminal: String::from("t1"),
                    created_ms: 123,
                    finished_ms: 456,
                })
                .await
        });
        entered.await.unwrap();
        let preview = client.snapshot();
        assert_eq!(preview.closing_pane_ids, ["p-left"]);
        assert_eq!(preview.visible_pane_ids, ["p-right"]);
        assert_eq!(preview.closed_history_len, 0);
        assert!(preview.undo_toast.is_none());

        {
            let mut document = server.doc.lock().unwrap();
            *document
                .as_mut()
                .unwrap()
                .pointer_mut("/spaces/0/tabs/0/root/children/0/content/terminal")
                .unwrap() = json!("t3");
        }
        *server.version.lock().unwrap() += 1;
        resume.send(()).unwrap();
        closing.await.unwrap().unwrap();
        let confirmed = client.snapshot();
        assert_eq!(confirmed.version, 2);
        assert_eq!(confirmed.visible_pane_ids, ["p-left", "p-right"]);
        assert_eq!(confirmed.closed_history_len, 0);
        assert!(confirmed.undo_toast.is_none());
        assert_eq!(confirmed.closing_pane_ids, Vec::<String>::new());
        assert_eq!(confirmed.edit_write_count, 0);
        client.shutdown().await;
    }

    #[tokio::test]
    async fn rejected_splits_restore_the_confirmed_scene() {
        let server = Arc::new(FakeLayoutServer::new(seed()));
        let client = LayoutClient::connect_with_transport(
            String::from("core-1"),
            Arc::<FakeLayoutServer>::clone(&server),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();

        let (entered, reject) = server.pause_next_edit();
        let opening_client = client.clone();
        let opening = tokio::spawn(async move {
            opening_client
                .create_split(None, SplitDirection::Right, TerminalLaunch::Shell, None)
                .await
        });
        entered.await.unwrap();
        assert_eq!(client.snapshot().waiting_pane_ids.len(), 1);
        assert_eq!(client.snapshot().visible_pane_ids.len(), 3);
        drop(reject);
        assert!(matches!(
            opening.await.unwrap(),
            Err(LayoutClientError::Rejected { .. })
        ));
        let restored = client.snapshot();
        assert_eq!(restored.version, 1);
        assert_eq!(restored.focused_pane_id.as_deref(), Some("p-left"));
        assert_eq!(restored.visible_pane_ids, ["p-left", "p-right"]);
        assert_eq!(restored.waiting_pane_ids, Vec::<String>::new());
        assert_eq!(server.next_terminal.load(AtomicOrdering::Relaxed), 10);
    }

    #[tokio::test]
    async fn kept_close_collapses_locally_and_records_undo_only_after_confirmation() {
        let server = Arc::new(FakeLayoutServer::new(seed()));
        let client = LayoutClient::connect_with_transport(
            String::from("core-1"),
            Arc::<FakeLayoutServer>::clone(&server),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();
        let (entered, confirm) = server.pause_next_edit();
        let closing_client = client.clone();
        let closing = tokio::spawn(async move {
            closing_client
                .close_pane(
                    String::from("sp-1"),
                    String::from("tb-1"),
                    String::from("p-left"),
                    CloseDisposition::Keep,
                )
                .await
        });
        entered.await.unwrap();
        let preview = client.snapshot();
        assert_eq!(preview.visible_pane_ids, ["p-right"]);
        assert_eq!(preview.closed_history_len, 0);
        assert_eq!(preview.version, 1);
        assert!(server.snapshot().model.locate_pane("p-left").is_some());
        confirm.send(()).unwrap();
        closing.await.unwrap().unwrap();
        let confirmed = client.snapshot();
        assert_eq!(confirmed.visible_pane_ids, ["p-right"]);
        assert_eq!(confirmed.closed_history_len, 1);
        assert_eq!(confirmed.closing_pane_ids, Vec::<String>::new());
        assert!(server.snapshot().model.locate_pane("p-left").is_none());
    }

    #[tokio::test]
    async fn reopen_waits_for_the_close_and_focuses_the_tabs_last_pane() {
        let server = Arc::new(FakeLayoutServer::new(seed()));
        let client = LayoutClient::connect_with_transport(
            String::from("core-1"),
            Arc::<FakeLayoutServer>::clone(&server),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();
        client.focus_pane("p-right");
        let (entered, confirm) = server.pause_next_edit();
        let closing_client = client.clone();
        let closing = tokio::spawn(async move {
            closing_client
                .close_tab(
                    String::from("sp-1"),
                    String::from("tb-1"),
                    CloseDisposition::Keep,
                )
                .await
        });
        entered.await.unwrap();
        let reopening = client.reopen_closed();
        tokio::pin!(reopening);
        tokio::select! {
            biased;
            _ = &mut reopening => panic!("reopen must wait for the in-flight close"),
            () = std::future::ready(()) => {}
        }
        confirm.send(()).unwrap();
        closing.await.unwrap().unwrap();
        assert!(reopening.await.unwrap().is_some());
        assert_eq!(
            client.snapshot().focused_pane_id.as_deref(),
            Some("p-right")
        );
        assert_eq!(client.snapshot().closed_history_len, 0);
    }

    #[tokio::test]
    async fn the_notice_calls_a_close_what_the_screen_calls_it() {
        let mut doc = seed_two_spaces();
        let tabs = doc["spaces"][1]["tabs"].as_array_mut().unwrap();
        tabs[1].as_object_mut().unwrap().remove("name");
        tabs[2].as_object_mut().unwrap().remove("name");
        let client = connect(&Arc::new(FakeLayoutServer::new(doc))).await;
        client.set_terminal_title(|id| (id == "t2").then(|| String::from("Fix login")));
        for (tab, text) in [
            ("tb-1", "Closed tb-1"),
            ("tb-2", "Closed Fix login"),
            ("tb-3", "Closed tab"),
        ] {
            client.dismiss_undo_toast(None);
            client
                .close_tab("sp-1".into(), tab.into(), CloseDisposition::Keep)
                .await
                .unwrap();
            assert_eq!(client.snapshot().undo_toast.unwrap().text, text);
        }
    }

    /// `sp-1` with three tabs, behind `sp-0`.
    fn seed_two_spaces() -> Value {
        let tab = |id: &str, pane: &str, terminal: &str| {
            json!({
                "id": id,
                "name": id,
                "root": { "id": pane, "type": "block", "content": { "terminal": terminal } }
            })
        };
        json!({
            "spaces": [
                { "id": "sp-0", "name": "First", "folder": "/tmp", "tabs": [tab("tb-0", "p0", "t0")] },
                { "id": "sp-1", "name": "sigo", "folder": "/tmp", "tabs": [
                    tab("tb-1", "p1", "t1"), tab("tb-2", "p2", "t2"), tab("tb-3", "p3", "t3")
                ] }
            ]
        })
    }

    async fn connect(server: &Arc<FakeLayoutServer>) -> LayoutClient {
        LayoutClient::connect_with_transport(
            String::from("core-1"),
            Arc::<FakeLayoutServer>::clone(server),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn a_new_agent_starts_in_the_folder_of_the_terminal_in_front_as_a_new_terminal_does() {
        let server = Arc::new(FakeLayoutServer::new(seed_two_spaces()));
        let client = connect(&server).await;
        let in_front = CreateTerminalPlacement::TabCurrentDirectory {
            space_id: String::from("sp-1"),
            terminal: Some(String::from("t2")),
        };
        let placed = || match server.last_edit.lock().unwrap().take() {
            Some(LayoutIntent::CreateTerminal { placement, .. }) => placement,
            other => panic!("no terminal was created: {other:?}"),
        };
        let space = || Some(String::from("sp-1"));

        client.select_tab("sp-1", "tb-2");
        client
            .create_agent_tab(space(), AgentPreset::Claude, String::new(), None)
            .await
            .unwrap();
        assert_eq!(placed(), in_front);

        client.select_tab("sp-1", "tb-2");
        client
            .create_tab(space(), TerminalLaunch::Shell, None)
            .await
            .unwrap();
        assert_eq!(placed(), in_front);
    }

    #[tokio::test]
    async fn a_closed_space_comes_back_whole_with_one_undo() {
        let server = Arc::new(FakeLayoutServer::new(seed_two_spaces()));
        let client = connect(&server).await;
        client.select_tab("sp-1", "tb-2");
        let before = server.snapshot().model.spaces;

        client
            .close_space(String::from("sp-1"), |id| id != "t3")
            .await
            .unwrap();
        let view = client.snapshot();
        assert!(view.model.space("sp-1").is_none());
        let toast = view.undo_toast.unwrap();
        assert_eq!(toast.variant, "space");
        assert_eq!(toast.text, "Closed sigo and its 2 agents");
        assert_eq!(toast.detail, None);
        let mut terminals = view.closing_terminal_ids;
        terminals.sort();
        assert_eq!(terminals, ["t1", "t2", "t3"]);

        client.reopen_closed().await.unwrap();
        let view = client.snapshot();
        assert_eq!(server.snapshot().model.spaces, before);
        assert_eq!(view.active_space_id.as_deref(), Some("sp-1"));
        assert_eq!(view.active_tab_id.as_deref(), Some("tb-2"));
        assert_eq!(view.undo_toast, None);
        assert_eq!(view.closed_history_len, 0);
        assert_eq!(view.closing_terminal_ids, [""; 0]);
        client.dismiss_undo_toast(None);
        assert!(client.start_ending().is_empty(), "what came back runs on");
    }

    #[tokio::test]
    async fn a_terminal_elsewhere_gets_its_name_and_ends_without_coming_to_the_front() {
        let mut seed = seed_two_spaces();
        seed["spaces"][1]["tabs"][0]["root"]["title"] = json!("Old name");
        let server = Arc::new(FakeLayoutServer::new(seed));
        let client = connect(&server).await;
        client.select_space("sp-0");
        let front = |view: &LayoutSceneView| {
            (
                view.active_space_id.clone(),
                view.active_tab_id.clone(),
                view.focused_pane_id.clone(),
            )
        };
        let before = front(&client.snapshot());

        client
            .rename_terminal("t1", String::from("Payments"))
            .await
            .unwrap();
        let view = client.snapshot();
        let (_, tab, pane) = view.model.locate_terminal("t1").unwrap();
        assert_eq!(tab.name.as_deref(), Some("Payments"));
        assert_eq!(pane.title, None, "the older name would hide the new one");
        assert_eq!(front(&view), before);

        assert!(client.end_terminal("t2").await.unwrap());
        let view = client.snapshot();
        assert!(view.model.locate_terminal("t2").is_none());
        assert_eq!(front(&view), before);
        assert_eq!(view.undo_toast, None, "an ended program cannot come back");

        assert!(!client.end_terminal("t2").await.unwrap());
        client
            .rename_terminal("t2", String::from("Gone"))
            .await
            .unwrap_err();
    }

    #[tokio::test]
    async fn without_its_notice_the_programs_of_a_closed_space_are_to_end() {
        let server = Arc::new(FakeLayoutServer::new(seed_two_spaces()));
        let client = connect(&server).await;
        client
            .close_space(String::from("sp-1"), |_| false)
            .await
            .unwrap();
        assert_eq!(
            client.snapshot().undo_toast.unwrap().text,
            "Closed sigo and its 3 terminals"
        );
        assert_eq!(client.start_ending(), [""; 0]);

        let view = client.dismiss_undo_toast(None);
        assert_eq!(view.closed_history_len, 0);
        let mut ending = client.start_ending();
        ending.sort();
        assert_eq!(ending, ["t1", "t2", "t3"]);
        assert_eq!(client.snapshot().closing_terminal_ids.len(), 3);
        let view = client.ending_failed(&ending);
        assert!(
            view.closing_terminal_ids.is_empty(),
            "they are listed again"
        );
        assert!(client.reopen_closed().await.unwrap().is_none());
    }

    #[tokio::test]
    async fn a_space_that_does_not_close_keeps_what_closed_undoable() {
        let server = Arc::new(FakeLayoutServer::new(seed_two_spaces()));
        let client = connect(&server).await;
        let (entered, resume) = server.pause_next_edit();
        let closing_client = client.clone();
        let closing = tokio::spawn(async move {
            closing_client
                .close_space(String::from("sp-1"), |_| true)
                .await
        });
        entered.await.unwrap();
        let (second, reject) = server.pause_next_edit();
        resume.send(()).unwrap();
        second.await.unwrap();
        drop(reject);
        assert!(closing.await.unwrap().is_err());
        let view = client.snapshot();
        assert_eq!(view.model.space("sp-1").unwrap().tabs.len(), 2);
        assert_eq!(view.closed_history_len, 1);
        assert!(view.undo_toast.unwrap().can_undo);
        client.reopen_closed().await.unwrap();
        assert_eq!(client.snapshot().model.space("sp-1").unwrap().tabs.len(), 3);
    }

    #[tokio::test]
    async fn closing_the_last_tab_says_that_its_space_closed_too() {
        let server = Arc::new(FakeLayoutServer::new(seed_two_spaces()));
        let client = connect(&server).await;
        let close = |space: &str, tab: &str| {
            client.close_tab(space.into(), tab.into(), CloseDisposition::Keep)
        };
        close("sp-1", "tb-1").await.unwrap();
        let view = client.snapshot();
        assert_eq!(view.undo_toast.unwrap().detail, None);
        assert_eq!(view.closing_terminal_ids, ["t1"]);
        client.dismiss_undo_toast(None);
        close("sp-0", "tb-0").await.unwrap();
        let toast = client.snapshot().undo_toast.unwrap();
        assert_eq!(toast.text, "Closed tb-0");
        assert_eq!(
            toast.detail.as_deref(),
            Some("It was the last tab, so First closed too.")
        );
    }

    #[tokio::test]
    async fn open_file_pane_splits_the_origin_and_focuses_the_pane_that_already_shows_the_file() {
        let server = Arc::new(FakeLayoutServer::new(seed()));
        let client = LayoutClient::connect_with_transport(
            String::from("core-1"),
            Arc::<FakeLayoutServer>::clone(&server),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();
        let target = |pane: &str| {
            (
                String::from("sp-1"),
                String::from("tb-1"),
                String::from(pane),
            )
        };
        let open = |pane: &str| {
            client.open_file_pane(
                target(pane),
                String::from("/tmp/notes.md"),
                SplitDirection::Right,
            )
        };
        let file_panes = || {
            server
                .snapshot()
                .model
                .tab("sp-1", "tb-1")
                .unwrap()
                .panes()
                .iter()
                .map(|pane| match &pane.content {
                    PaneContent::File { path } => path.clone(),
                    _ => pane.id.clone(),
                })
                .collect::<Vec<_>>()
        };

        client.focus_pane("p-left");
        open("p-left").await.unwrap();
        assert_eq!(file_panes(), ["p-left", "/tmp/notes.md", "p-right"]);
        let opened = client.snapshot().focused_pane_id.unwrap();

        client.focus_pane("p-right");
        open("p-right").await.unwrap();
        assert_eq!(file_panes(), ["p-left", "/tmp/notes.md", "p-right"]);
        assert_eq!(client.snapshot().focused_pane_id, Some(opened));

        // The pane can close on another device before the edit arrives.
        assert!(matches!(
            client
                .open_file_pane(
                    target("p-gone"),
                    String::from("/tmp/other.md"),
                    SplitDirection::Right,
                )
                .await,
            Err(LayoutClientError::Rejected { code }) if code == "split_target_changed"
        ));
    }

    #[tokio::test]
    async fn rejecting_a_split_prunes_only_its_dependent_requests() {
        let server = Arc::new(FakeLayoutServer::new(seed()));
        let client = LayoutClient::connect_with_transport(
            String::from("core-1"),
            Arc::<FakeLayoutServer>::clone(&server),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();

        let (started, reject) = server.pause_next_edit();
        let first_client = client.clone();
        let first = tokio::spawn(async move {
            first_client
                .create_split(None, SplitDirection::Down, TerminalLaunch::Shell, None)
                .await
        });
        started.await.unwrap();
        let dependent =
            client.create_split(None, SplitDirection::Right, TerminalLaunch::Shell, None);
        tokio::pin!(dependent);
        tokio::select! {
            biased;
            _ = &mut dependent => panic!("dependent must wait for its source"),
            () = std::future::ready(()) => {}
        }
        let independent = client.create_split(
            Some("p-right"),
            SplitDirection::Down,
            TerminalLaunch::Shell,
            None,
        );
        tokio::pin!(independent);
        tokio::select! {
            biased;
            _ = &mut independent => panic!("writer must remain serialized"),
            () = std::future::ready(()) => {}
        }
        let before = client.snapshot();
        assert_eq!(before.waiting_pane_ids.len(), 3);
        drop(reject);
        assert!(first.await.unwrap().is_err());
        assert_eq!(
            client.snapshot().waiting_pane_ids,
            &before.waiting_pane_ids[2..]
        );
        assert!(
            matches!(dependent.await, Err(LayoutClientError::Rejected { code }) if code == "split_target_changed")
        );
        assert!(independent.await.unwrap().is_some());
        let confirmed = client.snapshot();
        assert_eq!(confirmed.edit_write_count, 1);
        assert_eq!(confirmed.visible_pane_ids.len(), 3);
        assert_eq!(server.next_terminal.load(AtomicOrdering::Acquire), 11);
        assert!(
            before.waiting_pane_ids[..2]
                .iter()
                .all(|id| confirmed.model.locate_pane(id).is_none())
        );
    }

    #[tokio::test]
    async fn split_completion_respects_pane_tab_and_space_selection() {
        for (space, tab, pane) in [
            ("sp-1", "tb-1", "p-right"),
            ("sp-1", "tb-2", "p-other-tab"),
            ("sp-2", "tb-3", "p-other-space"),
        ] {
            let mut document = seed();
            document["spaces"][0]["tabs"].as_array_mut().unwrap().push(json!({
                "id": "tb-2",
                "root": { "id": "p-other-tab", "type": "block", "content": { "terminal": "t3" } }
            }));
            document["spaces"].as_array_mut().unwrap().push(json!({
                "id": "sp-2",
                "folder": "/tmp",
                "tabs": [{
                    "id": "tb-3",
                    "root": { "id": "p-other-space", "type": "block", "content": { "terminal": "t4" } }
                }]
            }));
            let server = Arc::new(FakeLayoutServer::new(document));
            let client = LayoutClient::connect_with_transport(
                String::from("core-1"),
                Arc::<FakeLayoutServer>::clone(&server),
                LayoutClientConfig::default(),
            )
            .await
            .unwrap();

            let (started, resume) = server.pause_next_edit();
            let split_client = client.clone();
            let split = tokio::spawn(async move {
                split_client
                    .create_split(None, SplitDirection::Down, TerminalLaunch::Shell, None)
                    .await
            });
            started.await.unwrap();
            let queued =
                client.create_split(None, SplitDirection::Right, TerminalLaunch::Shell, None);
            tokio::pin!(queued);
            tokio::select! {
                biased;
                _ = &mut queued => panic!("queued split ran ahead of the first"),
                () = std::future::ready(()) => {}
            }
            match pane {
                "p-right" => client.focus_visible_pane(pane),
                "p-other-tab" => {
                    client.select_tab(space, tab);
                }
                _ => {
                    client.select_space(space);
                }
            }
            resume.send(()).unwrap();
            assert!(split.await.unwrap().unwrap().is_some());
            assert!(queued.await.unwrap().is_some());

            let view = client.snapshot();
            assert_eq!(view.active_space_id.as_deref(), Some(space));
            assert_eq!(view.active_tab_id.as_deref(), Some(tab));
            assert_eq!(view.focused_pane_id.as_deref(), Some(pane));
            assert_eq!(view.model.tab("sp-1", "tb-1").unwrap().panes().len(), 4);
            assert_eq!(view.edit_write_count, 2);
        }
    }

    #[tokio::test]
    async fn a_queued_split_uses_the_pane_created_by_the_previous_edit() {
        let server = Arc::new(FakeLayoutServer::new(seed()));
        let client = LayoutClient::connect_with_transport(
            String::from("core-1"),
            Arc::<FakeLayoutServer>::clone(&server),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();

        let (started, resume) = server.pause_next_edit();
        let first_client = client.clone();
        let first = tokio::spawn(async move {
            first_client
                .create_split(None, SplitDirection::Down, TerminalLaunch::Shell, None)
                .await
        });
        started.await.unwrap();
        let preview = client.snapshot();
        let pending_id = preview
            .focused_pane_id
            .expect("split immediately focuses its new pane");
        let (_, _, pending) = preview.model.locate_pane(&pending_id).unwrap();
        assert_eq!(pending.terminal_id(), None);
        assert_eq!(preview.visible_pane_ids.len(), 3);
        assert_eq!(
            server
                .snapshot()
                .model
                .tab("sp-1", "tb-1")
                .unwrap()
                .panes()
                .len(),
            2
        );

        let second = client.create_split(None, SplitDirection::Right, TerminalLaunch::Shell, None);
        tokio::pin!(second);
        tokio::select! {
            biased;
            _ = &mut second => panic!("second split ran ahead of the first"),
            () = std::future::ready(()) => {}
        }
        assert_eq!(client.snapshot().visible_pane_ids.len(), 4);
        assert_ne!(
            client.snapshot().focused_pane_id.as_deref(),
            Some(pending_id.as_str())
        );
        resume.send(()).unwrap();
        first.await.unwrap().unwrap().unwrap();
        assert_eq!(
            client
                .snapshot()
                .model
                .locate_pane(&pending_id)
                .unwrap()
                .2
                .terminal_id(),
            Some("t10")
        );
        second.await.unwrap().unwrap();

        let view = client.snapshot();
        let (_, _, new_pane) = view
            .model
            .locate_pane(view.focused_pane_id.as_deref().unwrap())
            .unwrap();
        assert_eq!(new_pane.terminal_id(), Some("t11"));
        let tab = view.model.tab("sp-1", "tb-1").unwrap();
        let document = server.snapshot();
        let child = &document.raw.as_ref().unwrap()["spaces"][0]["tabs"][0]["root"]["children"][0];
        assert_eq!(
            child["children"][1]["children"][0]["content"]["terminal"],
            "t10"
        );
        assert_eq!(
            child["children"][1]["children"][1]["content"]["terminal"],
            "t11"
        );
        assert_eq!(tab.panes().len(), 4);
    }

    #[tokio::test]
    async fn isolated_divider_preview_does_not_publish_or_overwrite_a_concurrent_edit() {
        let server = Arc::new(FakeLayoutServer::new(seed()));
        let client = LayoutClient::connect_with_ports(
            String::from("core-1"),
            Arc::<FakeLayoutServer>::clone(&server),
            Arc::new(MemoryClosedHistoryStore::default()),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();

        let receiver = client.subscribe();
        let scene = client.snapshot();
        let tab = scene.model.tab("sp-1", "tb-1").unwrap();
        let mut drag =
            DividerDragSession::for_split("sp-1", "tb-1", &tab.root, "row-1", 0, true).unwrap();
        for step in [0.05, 0.1, 0.15, 0.2] {
            drag.apply_delta(step);
        }
        assert!(!receiver.has_changed().unwrap());
        assert_eq!(client.snapshot().edit_write_count, 0);

        server.inject_conflict_once();
        let intent = drag.into_resize_intent().unwrap();
        let error = client
            .edit_at_version(scene.version, intent.clone())
            .await
            .unwrap_err();
        assert!(matches!(
            error,
            LayoutClientError::ConflictExhausted {
                attempts: 1,
                latest_version: 2
            }
        ));
        assert_eq!(client.snapshot().edit_write_count, 0);

        let settled_version = client.snapshot().version;
        client
            .edit_at_version(settled_version, intent)
            .await
            .unwrap();
        assert_eq!(client.snapshot().edit_write_count, 1);
        client.shutdown().await;
    }

    #[tokio::test]
    async fn pane_resize_saves_once_and_never_over_another_device() {
        let server = Arc::new(FakeLayoutServer::new(seed()));
        let client = LayoutClient::connect_with_ports(
            String::from("core-1"),
            Arc::<FakeLayoutServer>::clone(&server),
            Arc::new(MemoryClosedHistoryStore::default()),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();
        let share = |client: &LayoutClient| {
            let view = client.snapshot();
            let tab = view.model.tab("sp-1", "tb-1").unwrap().clone();
            let sigo_layout_machine::SplitNode::Split { children, .. } = tab.root else {
                panic!("expected a split");
            };
            let total: f64 = children
                .iter()
                .map(sigo_layout_machine::SplitNode::weight)
                .sum();
            children[0].weight() / total
        };
        let before = share(&client);

        assert!(client.begin_pane_resize(None, true));
        client.step_pane_resize(SplitDirection::Right);
        client.step_pane_resize(SplitDirection::Right);
        assert_eq!(client.snapshot().edit_write_count, 0);
        let save = client.begin_pane_resize_save().unwrap();
        assert_eq!(client.begin_pane_resize_save(), None);
        client.save_pane_resize(save).await.unwrap();
        let view = client.snapshot();
        assert_eq!((view.edit_write_count, view.pane_resize), (1, None));
        assert_eq!(view.pane_resize_stop.count, 0);
        assert!((share(&client) - before - 0.1).abs() < 1e-6);

        // Escape sends nothing.
        assert!(client.begin_pane_resize(None, true));
        client.step_pane_resize(SplitDirection::Left);
        assert_eq!(client.cancel_pane_resize().pane_resize, None);
        assert_eq!(client.begin_pane_resize_save(), None);

        // Another device wrote first: its layout stays, and the mode reports why it ended.
        assert!(client.begin_pane_resize(None, true));
        client.step_pane_resize(SplitDirection::Left);
        server.inject_conflict_once();
        let save = client.begin_pane_resize_save().unwrap();
        assert!(matches!(
            client.save_pane_resize(save).await,
            Err(LayoutClientError::ConflictExhausted { .. })
        ));
        let view = client.snapshot();
        assert_eq!((view.edit_write_count, view.pane_resize), (1, None));
        assert_eq!(view.pane_resize_stop.count, 1);
        client.shutdown().await;
    }

    #[tokio::test]
    async fn fake_port_cas_retry_rename_drag_coalesce_and_reopen_persist() {
        let server = Arc::new(FakeLayoutServer::new(seed()));
        let history = Arc::new(MemoryClosedHistoryStore::default());
        let client = LayoutClient::connect_with_ports(
            String::from("core-1"),
            Arc::<FakeLayoutServer>::clone(&server),
            Arc::<MemoryClosedHistoryStore>::clone(&history),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();

        assert_eq!(client.snapshot().version, 1);
        assert_eq!(client.snapshot().focused_pane_id.as_deref(), Some("p-left"));

        // Inject a CAS conflict on rename: client automatically retries and converges cleanly.
        server.inject_conflict_once();
        let _ = client
            .rename_pane(
                String::from("sp-1"),
                String::from("tb-1"),
                String::from("p-left"),
                String::from("Build"),
            )
            .await
            .unwrap();
        assert_eq!(client.snapshot().version, 3);
        assert_eq!(client.snapshot().window_title, "Sigo");

        // Continuous divider drag emits 0 writes during drag and exactly 1 write on release (`DP-074`).
        let writes_before_drag = client.snapshot().edit_write_count;
        assert!(client.begin_divider_drag("row-1", 0, true));
        for step in [0.05, 0.1, 0.15, 0.2] {
            let _ = client.update_divider_drag(step);
        }
        assert_eq!(client.snapshot().edit_write_count, writes_before_drag);
        let _ = client.finish_divider_drag().await.unwrap();
        assert_eq!(client.snapshot().edit_write_count, writes_before_drag + 1);

        // Rapidly closing both panes coalesces into a single `CloseTab` write (`DP-062`).
        let writes_before_close = client.snapshot().edit_write_count;
        client.queue_rapid_close(LayoutIntent::ClosePane {
            space_id: String::from("sp-1"),
            tab_id: String::from("tb-1"),
            pane_id: String::from("p-left"),
            disposition: CloseDisposition::Keep,
        });
        client.queue_rapid_close(LayoutIntent::ClosePane {
            space_id: String::from("sp-1"),
            tab_id: String::from("tb-1"),
            pane_id: String::from("p-right"),
            disposition: CloseDisposition::Keep,
        });
        let flushed = client.flush_coalesced_closes().await.unwrap();
        assert_eq!(flushed, 1);
        assert_eq!(client.snapshot().edit_write_count, writes_before_close + 1);
        assert_eq!(
            client.snapshot().model.spaces,
            Vec::<sigo_layout_machine::SpaceModel>::new()
        );

        // Simulate app restart: new client hydrates closed history from store and restores closed tab (`DP-060`).
        client.shutdown().await;
        let reopened_client = LayoutClient::connect_with_ports(
            String::from("core-1"),
            server,
            history,
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();
        assert_eq!(reopened_client.snapshot().closed_history_len, 1);
        let _ = reopened_client.reopen_closed().await.unwrap();
        assert_eq!(reopened_client.snapshot().model.spaces.len(), 1);
        assert_eq!(
            reopened_client.snapshot().model.spaces[0].tabs[0]
                .panes()
                .len(),
            2
        );

        reopened_client.shutdown().await;
    }

    #[tokio::test]
    async fn watch_patch_frame_refreshes_places_home_and_repositories() {
        let server = Arc::new(FakeLayoutServer::new(seed()));
        let client = LayoutClient::connect_with_transport(
            String::from("core-1"),
            Arc::<FakeLayoutServer>::clone(&server),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();

        let mut rx = client.subscribe();
        assert_eq!(client.snapshot().home.as_deref(), Some("/tmp"));
        assert!(client.snapshot().places.is_empty());
        assert!(client.snapshot().repositories.is_empty());

        // Wait until the spawned watch loop has subscribed to the fake broadcast stream.
        for _ in 0..50 {
            if server.watch_tx.receiver_count() > 0 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert!(
            server.watch_tx.receiver_count() > 0,
            "watch loop subscribed"
        );

        // Emit a topic patch frame updating places, home, repositories, and pendingRepositories
        // (matching WatchLayout reconnect behavior when resume_cursor is supplied).
        let patch = json!([
            { "op": "set", "path": ["version"], "value": 2 },
            { "op": "set", "path": ["places"], "value": { "sp-1": "/Users/dev/sigo" } },
            { "op": "set", "path": ["home"], "value": "/Users/dev" },
            {
                "op": "set",
                "path": ["repositories"],
                "value": {
                    "sp-1": {
                        "commonDir": "/Users/dev/sigo/.git",
                        "branch": "main",
                        "head": "abc1234",
                        "behind": 0,
                        "worktrees": [
                            { "path": "/Users/dev/sigo", "branch": "main", "head": "abc1234" }
                        ],
                        "checkout": {
                            "path": "/Users/dev/sigo",
                            "branch": "main",
                            "head": "abc1234",
                            "behind": 0,
                            "linked": false
                        }
                    }
                }
            },
            { "op": "set", "path": ["pendingRepositories"], "value": ["sp-pending"] }
        ]);
        let _ = server.watch_tx.send(LayoutWatchFrame {
            core_id: String::from("core-1"),
            document: None,
            places: BTreeMap::new(),
            home: None,
            pending_repositories: Vec::new(),
            repositories: BTreeMap::new(),
            cursor: Some(LayoutTopicCursor {
                generation: String::from("g1"),
                seq: 2,
            }),
            caught_up: false,
            patch_json: Some(patch.to_string()),
        });

        tokio::time::timeout(std::time::Duration::from_secs(2), rx.changed())
            .await
            .expect("watch patch applied")
            .expect("watch channel open");

        let view = client.snapshot();
        assert_eq!(view.version, 2);
        assert_eq!(
            view.places.get("sp-1").map(String::as_str),
            Some("/Users/dev/sigo")
        );
        assert_eq!(view.home.as_deref(), Some("/Users/dev"));
        assert_eq!(view.pending_repositories, vec![String::from("sp-pending")]);
        let repo = view.repositories.get("sp-1").expect("sp-1 repo refreshed");
        assert_eq!(repo.common_dir, "/Users/dev/sigo/.git");
        assert_eq!(repo.checkout.branch.as_deref(), Some("main"));

        client.shutdown().await;
    }

    #[tokio::test]
    async fn move_pane_to_tab_and_detach_to_new_tab_preserve_terminals_without_undo_toast() {
        let doc = json!({
            "spaces": [{
                "id": "sp-1",
                "tabs": [
                    {
                        "id": "tab-1",
                        "root": {
                            "id": "g-1",
                            "type": "row",
                            "weight": 1.0,
                            "children": [
                                { "id": "p-1", "type": "block", "weight": 1.0, "content": { "terminal": "t-1" }, "title": "Claude" },
                                { "id": "p-2", "type": "block", "weight": 1.0, "content": { "terminal": "t-2" }, "title": "Codex" }
                            ]
                        }
                    },
                    {
                        "id": "tab-2",
                        "root": { "id": "p-3", "type": "block", "weight": 1.0, "content": { "terminal": "t-3" }, "title": "Shell" }
                    }
                ]
            }]
        });
        let server = Arc::new(FakeLayoutServer::new(doc));
        let client = LayoutClient::connect_with_transport(
            String::from("core-1"),
            server,
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();

        // Move p-2 from tab-1 into tab-2.
        let _ = client
            .move_pane_to_tab(
                String::from("sp-1"),
                String::from("tab-1"),
                String::from("p-2"),
                String::from("tab-2"),
            )
            .await
            .unwrap();
        let snap = client.snapshot();
        assert_eq!(snap.active_tab_id.as_deref(), Some("tab-2"));
        assert_eq!(snap.closed_history_len, 0);
        let tab1 = snap.model.spaces[0]
            .tabs
            .iter()
            .find(|t| t.id == "tab-1")
            .unwrap();
        let tab2 = snap.model.spaces[0]
            .tabs
            .iter()
            .find(|t| t.id == "tab-2")
            .unwrap();
        assert_eq!(tab1.panes().len(), 1);
        assert_eq!(tab2.panes().len(), 2);
        assert!(tab2.panes().iter().any(|p| p.terminal_id() == Some("t-2")));

        // Detach the moved pane from tab-2 into a brand new tab.
        let moved_pane_id = tab2
            .panes()
            .into_iter()
            .find(|p| p.terminal_id() == Some("t-2"))
            .unwrap()
            .id
            .clone();
        let _ = client
            .detach_pane_to_new_tab(String::from("sp-1"), String::from("tab-2"), moved_pane_id)
            .await
            .unwrap();
        let snap2 = client.snapshot();
        assert_eq!(snap2.model.spaces[0].tabs.len(), 3);
        assert_eq!(snap2.closed_history_len, 0);
        let detached_tab = &snap2.model.spaces[0].tabs[2];
        assert_eq!(detached_tab.panes().len(), 1);
        assert_eq!(detached_tab.panes()[0].terminal_id(), Some("t-2"));

        client.shutdown().await;
    }
}
