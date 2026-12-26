//! Safe workbench layout controller bridging `sigo-layout-client`, `WorkbenchManager`,
//! `ShellRuntime`, and acyclic NSH view-model signals (ADR-0087, SIGO-1053).
//!
//! Zero `unsafe` code and zero `sigo-protocol` types appear here.

use crate::binding_id::{JsId, OptionalJsId};
use crate::bindings::labels::ResolvedScheme;
pub use crate::bindings::layout::snapshot::{
    AgentAvailabilityVm, LayoutShellSnapshot, PaneChromeVm, PaneSplitVm, PeekHelperVm,
    PeekSnapshotVm, PeekTerminalVm, SpaceSummaryVm, StageDividerRectVm, StagePaneRectVm,
    TabSummaryVm, UndoToastVm, WorktreeEntryVm, WorktreePickerVm,
};
use sigo_types::id::{
    CoreId, EnvironmentId, PaneId, SpaceId, SplitChildId, SplitId, TabId, TerminalId,
};
use std::collections::{BTreeMap, HashSet};
#[cfg(test)]
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::Duration;

use sigo_environment_client::{
    AgentAvailabilityInfo, AgentPresetAvailabilityInfo, EnvironmentClient,
};
#[cfg(target_os = "macos")]
use sigo_layout_client::DividerDragSession;
use sigo_layout_client::{
    AgentState, ClosedHistoryStore, LayoutClient, LayoutClientConfig, LayoutIntent, LayoutModel,
    LayoutSceneView, PeekControlMode, SolvedLayoutGeometry, SplitChildSize, SplitDirection,
    SplitNode, StageSize, ThemeMode, presize_grid_from_rect, solve_layout_geometry_with_overrides,
};
use sigo_terminal_client::ControlPhase;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

#[cfg(target_os = "macos")]
use crate::appkit::pane::viewport::PaneViewport;
use crate::runtime::{RuntimeSpawner, ShellRuntime};
use crate::state::ShellError;
use crate::workbench::{ActiveCatalog, ConnectedCoreHandle, WorkbenchManager};
#[cfg(test)]
use sigo_shell_client::pane_to_close;
use sigo_shell_client::{LayoutActionError, LayoutEffect, PaneAttention, terminal_launch};
pub use sigo_shell_client::{LayoutShellIntent, LayoutTarget};

/// Reserved mounted pane ID for the active Terminal Peek overlay.
pub const PEEK_PANE_ID: &str = "__sigo_peek__";

#[cfg(target_os = "macos")]
mod pending_input;

#[cfg(target_os = "macos")]
fn current_input_binding<'a>(
    view: &'a LayoutSceneView,
    pane_id: &PaneId,
    environment_id: Option<&'a EnvironmentId>,
) -> Option<(&'a EnvironmentId, &'a CoreId, &'a TerminalId)> {
    Some((
        environment_id?,
        &view.core_id,
        view.model.locate_pane(pane_id)?.2.terminal_id()?,
    ))
}

mod actions;
mod closing;
mod history;
use history::{FileClosedHistoryStore, last_space_key, load_last_spaces, save_last_space};
mod file_actions;
mod pane_resize;
mod row_actions;
mod targets;
mod worktree_picker;

pub use closing::CloseQuestionVm;
pub use pane_resize::{PaneResizeDividerVm, PaneResizeVm};
pub use row_actions::WorktreeStateVm;
use row_actions::target_of;
pub(crate) use targets::refusal;

const CLOSED_HISTORY_FILE: &str = "closed-history.json";
const CLOSED_HISTORY_VERSION: u32 = 2;
const LAST_SPACES_FILE: &str = "last-spaces.json";
const INPUT_REFUSED: &str =
    "Your last input was not sent. Too much was waiting for control of the terminal. Try again.";
const METADATA_COALESCE_INTERVAL: Duration = Duration::from_millis(50);

impl Default for AgentAvailabilityVm {
    fn default() -> Self {
        Self {
            claude: String::from("unspecified"),
            codex: String::from("unspecified"),
            opencode: String::from("unspecified"),
            antigravity: String::from("unspecified"),
        }
    }
}

fn map_preset_availability(state: AgentPresetAvailabilityInfo) -> String {
    match state {
        AgentPresetAvailabilityInfo::Available => String::from("available"),
        AgentPresetAvailabilityInfo::Missing => String::from("missing"),
        AgentPresetAvailabilityInfo::Unspecified => String::from("unspecified"),
    }
}

impl From<AgentAvailabilityInfo> for AgentAvailabilityVm {
    fn from(info: AgentAvailabilityInfo) -> Self {
        Self {
            claude: map_preset_availability(info.claude),
            codex: map_preset_availability(info.codex),
            opencode: map_preset_availability(info.opencode),
            antigravity: map_preset_availability(info.antigravity),
        }
    }
}

impl Default for LayoutShellSnapshot {
    fn default() -> Self {
        Self {
            connected: false,
            environment_id: OptionalJsId::default(),
            core_id: OptionalJsId::default(),
            version: 0,
            window_title: String::from("Sigo"),
            theme: ResolvedScheme::Dark,
            full_screen: false,
            sidebar_toggle_x: 84,
            search_icon_x: 12,
            sidebar_toggle_aligned_with_search: false,
            active_space_id: OptionalJsId::default(),
            active_tab_id: OptionalJsId::default(),
            focused_pane_id: OptionalJsId::default(),
            waiting_pane_ids: Vec::new(),
            pending_input_recovery_ids: Vec::new(),
            closing_pane_ids: Vec::new(),
            pane_edit_frame: 0,
            pane_edit_notice: String::new(),
            pane_edit_notice_id: 0,
            zoomed_pane_id: OptionalJsId::default(),
            focus_directions: Vec::new(),
            spaces: Vec::new(),
            tabs: Vec::new(),
            panes: Vec::new(),
            stage_panes: Vec::new(),
            stage_dividers: Vec::new(),
            stage_gap: sigo_layout_client::PANE_GAP,
            pane_resize: PaneResizeVm::default(),
            peek: PeekSnapshotVm::default(),
            undo_toast: UndoToastVm::default(),
            close_question: None,
            closing_terminal_ids: Vec::new(),
            worktree_picker: WorktreePickerVm::default(),
            closed_history_len: 0,
            edit_write_count: 0,
            live_resize_present_count: 0,
            last_copied_terminal_id: OptionalJsId::default(),
        }
    }
}

/// The room that the frame and title of a pane take from its place in the layout, in points.
#[cfg(target_os = "macos")]
#[derive(Clone, Copy, Debug, PartialEq)]
struct MeasuredPane {
    solo: bool,
    viewport: PaneViewport,
    frame: (f64, f64),
}

/// Everything the grids of the panes out of sight follow from.
#[cfg(target_os = "macos")]
#[derive(Clone, Debug, PartialEq)]
struct HiddenPaneSizing {
    core_id: CoreId,
    version: u64,
    visible: Vec<PaneId>,
    stage: StageSize,
    measured: Vec<MeasuredPane>,
}

#[cfg(target_os = "macos")]
impl HiddenPaneSizing {
    /// The measured pane that is framed like one that is, or is not, alone in its Tab. A notice in
    /// a pane takes room from its terminal for a while, so the one with the most room counts.
    fn sample(&self, solo: bool) -> Option<&MeasuredPane> {
        self.measured.iter().min_by(|a, b| {
            (a.solo != solo)
                .cmp(&(b.solo != solo))
                .then(a.frame.1.total_cmp(&b.frame.1))
        })
    }
}

#[cfg(target_os = "macos")]
pub(crate) struct NativeDividerDrag {
    preview: DividerDragSession,
    root: SplitNode,
    stage_size: StageSize,
    extent: f64,
    version: u64,
    core_id: CoreId,
}

#[cfg(target_os = "macos")]
impl NativeDividerDrag {
    pub(crate) fn update(&mut self, delta_points: f64) -> SolvedLayoutGeometry {
        self.preview.apply_delta(delta_points / self.extent);
        solve_layout_geometry_with_overrides(
            &self.root,
            self.stage_size,
            None,
            &[(&self.preview.split_id, &self.preview.preview_weights)],
        )
    }
}

struct LayoutControllerInner {
    workbench: WorkbenchManager,
    computers: OnceLock<crate::computers::ComputersManager>,
    sessions: sigo_layout_client::LayoutSessions,
    reconcile_lock: tokio::sync::Mutex<()>,
    spawner: OnceLock<RuntimeSpawner>,
    snapshot_tx: watch::Sender<LayoutShellSnapshot>,
    scene_tx: watch::Sender<Option<LayoutSceneView>>,
    live_resize_presents: AtomicU64,
    clipboard: Mutex<Option<TerminalId>>,
    /// Tracks mounted layout pane IDs managed by this controller (`pane_id -> terminal_id`).
    mounted_layout_panes: Mutex<BTreeMap<PaneId, TerminalId>>,
    #[cfg(target_os = "macos")]
    hidden_pane_sizing: Mutex<Option<HiddenPaneSizing>>,
    pane_edit_notice: Mutex<(u32, String)>,
    #[cfg(target_os = "macos")]
    pending_input: Mutex<pending_input::PendingInput>,
    /// Coalesced per-pane custom agent state overrides (when catalog reports attention/active/done/error).
    agent_states: RwLock<BTreeMap<TerminalId, AgentState>>,
    /// Active Worktree picker dialog state (`DP-078`).
    worktree_picker: Mutex<sigo_layout_client::WorktreePicker>,
    sidebar: OnceLock<sigo_shell_client::SliceReceiver<sigo_shell_client::SidebarSpacesSlice>>,
    sidebar_inbox: OnceLock<sigo_shell_client::SliceReceiver<sigo_shell_client::SidebarInboxSlice>>,
    close_questions: Mutex<sigo_shell_client::CloseQuestions>,
    worktree_paths: Mutex<BTreeMap<(LayoutTarget, SpaceId), String>>,
}

/// Process-wide layout controller coordinating `LayoutClient`, `WorkbenchManager`, native
/// `sigo.divider` drags, `CATransaction` resize telemetry, and TSX view-model signals.
#[derive(Clone)]
pub struct LayoutController {
    inner: Arc<LayoutControllerInner>,
}

impl LayoutController {
    /// Creates a new layout controller bound to `workbench`.
    #[must_use]
    pub fn new(workbench: WorkbenchManager) -> Self {
        let (snapshot_tx, _) = watch::channel(LayoutShellSnapshot::default());
        let (scene_tx, _) = watch::channel(None);
        Self {
            inner: Arc::new(LayoutControllerInner {
                sessions: sigo_layout_client::LayoutSessions::new(workbench.window_demand()),
                workbench,
                computers: OnceLock::new(),
                reconcile_lock: tokio::sync::Mutex::new(()),
                spawner: OnceLock::new(),
                snapshot_tx,
                scene_tx,
                live_resize_presents: AtomicU64::new(0),
                clipboard: Mutex::new(None),
                mounted_layout_panes: Mutex::new(BTreeMap::new()),
                #[cfg(target_os = "macos")]
                hidden_pane_sizing: Mutex::new(None),
                pane_edit_notice: Mutex::default(),
                #[cfg(target_os = "macos")]
                pending_input: Mutex::default(),
                agent_states: RwLock::new(BTreeMap::new()),
                worktree_picker: Mutex::default(),
                sidebar: OnceLock::new(),
                sidebar_inbox: OnceLock::new(),
                close_questions: Mutex::default(),
                worktree_paths: Mutex::default(),
            }),
        }
    }

    /// Applies persisted shell theme before any window/client attaches so typed startup
    /// projections (layout snapshot and window chrome) are correct without a WebView.
    pub(crate) fn apply_persisted_theme(&self, theme: ThemeMode) {
        self.inner.sessions.set_theme(theme);
        let mut next = self.snapshot();
        next.theme = theme.into();
        let _ = self.inner.snapshot_tx.send_replace(next);
    }

    /// Starts observing `WorkbenchManager::subscribe_connected_core()` so `LayoutClient` attaches
    /// automatically as soon as the local Host daemon connects.
    pub fn start_auto_attach(&self, runtime: &ShellRuntime) {
        let controller = self.clone();
        let _ = self.inner.spawner.set(runtime.spawner());
        let shutdown = runtime.shutdown_token();
        let mut connected_rx = self.inner.workbench.subscribe_connected_core();
        let mut window_rx = self.inner.workbench.window_demand().subscribe();

        runtime.spawn_tracked(async move {
            let mut attached_handle: Option<ConnectedCoreHandle> = None;
            loop {
                if shutdown.is_cancelled() {
                    break;
                }
                if !*window_rx.borrow_and_update() {
                    controller.pause_window_work().await;
                    attached_handle = None;
                    tokio::select! {
                        () = shutdown.cancelled() => break,
                        changed = window_rx.changed() => {
                            if changed.is_err() {
                                break;
                            }
                        }
                    }
                    continue;
                }

                let next_handle = connected_rx.borrow_and_update().clone();
                match next_handle {
                    Some(handle) => {
                        let already_attached = attached_handle
                            .as_ref()
                            .is_some_and(|current| same_connected_core(current, &handle));
                        if !already_attached {
                            // Reopen must resume terminal streams before mounting/reconciling panes.
                            let _ = controller.inner.workbench.resume_window_work().await;
                            let _ = controller.attach_connected_core(handle.clone(), None).await;
                            attached_handle = Some(handle);
                        }
                    }
                    None => {
                        if attached_handle.is_some() {
                            controller.pause_window_work().await;
                            attached_handle = None;
                        }
                    }
                }

                tokio::select! {
                    () = shutdown.cancelled() => break,
                    changed = window_rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                    }
                    changed = connected_rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                    }
                }
            }
            controller.pause_window_work().await;
        });
    }

    pub(crate) fn observe_shell_completion(
        &self,
        env: &EnvironmentClient,
        event: &sigo_environment_client::EnvironmentStreamEvent,
        spawner: &RuntimeSpawner,
    ) {
        let in_use = |current: Option<EnvironmentClient>| {
            current.is_some_and(|current| current.same_client(env))
        };
        let front = self.inner.workbench.connected_core().map(|core| core.env);
        if !in_use(self.inner.workbench.active_environment()) && !in_use(front) {
            return;
        }
        self.inner.sessions.completions().ingest(env, event);
        if let Some(handle) = self.inner.workbench.connected_core()
            && handle.env.same_client(env)
        {
            self.collapse_retained_shells(&handle, spawner);
        }
    }

    fn collapse_retained_shells(&self, handle: &ConnectedCoreHandle, spawner: &RuntimeSpawner) {
        let Some(client) = self.client_for_target(handle) else {
            return;
        };
        let intents = client.with_current_view(|view| {
            self.inner
                .sessions
                .completions()
                .take_matches(&handle.env, view)
        });
        for intent in intents {
            let controller = self.clone();
            let client = client.clone();
            let handle = handle.clone();
            spawner.spawn_tracked(async move {
                let LayoutIntent::CollapseFinishedShell {
                    space_id, tab_id, ..
                } = &intent
                else {
                    return;
                };
                let result = client
                    .collapse_finished_shell_if(intent.clone(), || {
                        let selected_core = controller
                            .inner
                            .workbench
                            .connected_core()
                            .is_some_and(|connected| {
                                connected.core_id == handle.core_id
                                    && connected.env.same_client(&handle.env)
                            });
                        client.with_current_view(|view| {
                            let selected_tab = view.active_space_id.as_ref() == Some(space_id)
                                && view.active_tab_id.as_ref() == Some(tab_id);
                            controller.inner.sessions.completions().update_claim(
                                &handle.env,
                                &handle.core_id,
                                &intent,
                                selected_core && selected_tab,
                            )
                        })
                    })
                    .await;
                controller.inner.sessions.completions().update_claim(
                    &handle.env,
                    &handle.core_id,
                    &intent,
                    false,
                );
                if result.is_err() && controller.client_for_target(&handle).is_some() {
                    controller.record_pane_edit_notice(
                        "Could not close the exited shell. Close the pane to dismiss it.",
                    );
                    controller.reconcile_and_publish().await;
                }
            });
        }
    }

    fn watch_retained_shells(
        &self,
        handle: ConnectedCoreHandle,
        client: &LayoutClient,
        spawner: &RuntimeSpawner,
    ) {
        let controller = self.clone();
        let mut rx = client.subscribe();
        let spawner_for_actions = spawner.clone();
        let shutdown = spawner.shutdown_token();
        spawner.spawn_tracked(async move {
            loop {
                let _ = rx.borrow_and_update();
                controller.collapse_retained_shells(&handle, &spawner_for_actions);
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    changed = rx.changed() => {
                        if changed.is_err() || controller.client_for_target(&handle).is_none() {
                            break;
                        }
                    }
                }
            }
        });
    }

    /// Releases the window-only layout stream subscription and 50 ms metadata coalesce task.
    /// The last published layout snapshot stays resident for a prompt window reopen.
    pub async fn pause_window_work(&self) {
        if let Some(active) = self.inner.sessions.detach() {
            active.client.shutdown().await;
            self.inner
                .workbench
                .unmount_pane_if_present(&PaneId::from_static(PEEK_PANE_ID));
        }
        self.release_watch_hubs().await;
    }

    /// Reattaches the layout stream for the current connected core after window reopen.
    pub async fn resume_window_work(&self) {
        if !self.inner.workbench.window_demand().is_open() {
            return;
        }
        if let Some(handle) = self.inner.workbench.connected_core() {
            let _ = self.attach_connected_core(handle, None).await;
        }
    }

    /// Queries `WorktreeService/GetAgentAvailability` on the connected local core (`DP-063`, `SIGO-1107`).
    /// Returns all `"unspecified"` when no core is connected so the Create menu stays usable offline.
    pub async fn agent_availability(&self) -> Result<AgentAvailabilityVm, ShellError> {
        let Some(connected) = self.inner.workbench.connected_core() else {
            return Ok(AgentAvailabilityVm::default());
        };
        let info = connected
            .env
            .get_agent_availability(&connected.core_id)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        Ok(AgentAvailabilityVm::from(info))
    }

    /// Returns the workbench manager owning the shared window demand and terminal session.
    #[must_use]
    pub(crate) fn workbench(&self) -> &WorkbenchManager {
        &self.inner.workbench
    }

    pub fn snapshot(&self) -> LayoutShellSnapshot {
        let mut snap = self.inner.snapshot_tx.borrow().clone();
        snap.live_resize_present_count = self.inner.live_resize_presents.load(Ordering::Acquire);
        snap
    }

    /// Returns the latest raw layout scene view used by the shared Files root resolver (`Decision 0113`).
    #[must_use]
    pub fn current_scene(&self) -> Option<LayoutSceneView> {
        self.inner.scene_tx.borrow().clone()
    }

    /// Returns the measured stage size in points (`SIGO-1117`).
    #[must_use]
    pub fn stage_size(&self) -> StageSize {
        self.current_stage_size()
    }

    /// Keeps layout focus in sync when AppKit focuses a terminal through a pointer event.
    #[cfg(target_os = "macos")]
    pub(crate) fn focus_native_terminal(&self, pane_id: &PaneId) {
        if let Some(client) = self.current_client() {
            client.focus_visible_pane(pane_id);
        }
    }

    #[cfg(target_os = "macos")]
    fn pending_input(&self) -> std::sync::MutexGuard<'_, pending_input::PendingInput> {
        self.inner
            .pending_input
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn selected_pane(&self) -> Option<PaneId> {
        self.current_client()
            .and_then(|client| client.with_current_view(|view| view.focused_pane_id.clone()))
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn pending_text_owner(&self, responder_pane_id: &PaneId) -> Option<PaneId> {
        if responder_pane_id.as_str() == PEEK_PANE_ID {
            return None;
        }
        let focused = self.selected_pane()?;
        let input = self.pending_input();
        (input.waits(&focused) || &focused != responder_pane_id && input.contains(&focused))
            .then_some(focused)
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn blocks_pending_pane_input(&self, responder_pane_id: &PaneId) -> bool {
        if responder_pane_id.as_str() == PEEK_PANE_ID {
            return false;
        }
        let Some(client) = self.current_client() else {
            return false;
        };
        client.with_current_view(|view| {
            let input = self.pending_input();
            view.closing_pane_ids
                .iter()
                .any(|id| id == responder_pane_id)
                || view
                    .waiting_pane_ids
                    .iter()
                    .any(|id| id == responder_pane_id)
                || view
                    .focused_pane_id
                    .as_ref()
                    .is_some_and(|id| view.waiting_pane_ids.contains(id))
                || input.waits(responder_pane_id)
                || view.focused_pane_id.as_ref().is_some_and(|focused| {
                    input.waits(focused)
                        || focused != responder_pane_id
                            && (input.has_waiters() || input.contains(focused))
                })
        })
    }

    #[cfg(target_os = "macos")]
    fn secure_pending_input(&self) -> bool {
        let secure = self.inner.workbench.interactions().secure_input_snapshot();
        secure.manual_enabled
            || secure.password_prompt_active
            || secure.os_active()
            || secure.os_reported_enabled()
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn commit_pending_text(
        &self,
        id: &PaneId,
        text: &str,
        responder: &sigo_terminal_client::TerminalPane,
        secure_at_admission: bool,
    ) {
        let secure = secure_at_admission
            || responder.is_input_gated()
            || self.pending_text_is_secure(responder);
        if let Some(client) = self.current_client() {
            client.with_current_view(|view| {
                let mut input = self.pending_input();
                let environment_id = self.pending_input_environment(view);
                if input
                    .reconcile_binding(id, current_input_binding(view, id, environment_id.as_ref()))
                {
                    let pane = self.inner.workbench.terminal_pane(id);
                    input.commit(id, text, pane.as_deref(), secure);
                }
            });
        }
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn pending_text_is_secure(&self, pane: &sigo_terminal_client::TerminalPane) -> bool {
        pane.is_password_input() || self.secure_pending_input()
    }

    #[cfg(target_os = "macos")]
    fn pending_input_environment(&self, view: &LayoutSceneView) -> Option<EnvironmentId> {
        self.inner
            .workbench
            .connected_core()
            .filter(|handle| handle.core_id == view.core_id)
            .map(|handle| handle.environment_id)
    }

    #[cfg(target_os = "macos")]
    fn drain_pending_input(&self, view: &LayoutSceneView) {
        let mut input = self.pending_input();
        let secure = input.has_waiters() && self.secure_pending_input();
        let environment_id = self.pending_input_environment(view);
        for id in input.ids() {
            if input.reconcile_binding(
                &id,
                current_input_binding(view, &id, environment_id.as_ref()),
            ) && let Some(pane) = self.inner.workbench.terminal_pane(&id)
            {
                input.drain(&id, &pane, secure);
            }
        }
    }

    pub(crate) fn can_split_focused_terminal(&self) -> bool {
        let Some(client) = self.current_client() else {
            return false;
        };
        let scene = client.snapshot();
        scene
            .focused_pane_id
            .as_ref()
            .is_some_and(|id| scene.waiting_pane_ids.contains(id))
            || scene
                .focused_pane_id
                .as_ref()
                .and_then(|id| scene.model.locate_pane(id))
                .is_some_and(|(_, _, pane)| pane.terminal_id().is_some())
    }

    /// Subscribes to layout snapshot updates.
    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<LayoutShellSnapshot> {
        self.inner.snapshot_tx.subscribe()
    }

    /// Subscribes to raw `LayoutSceneView` updates for `sigo-shell-client` projection.
    #[must_use]
    pub fn subscribe_scene(&self) -> watch::Receiver<Option<LayoutSceneView>> {
        self.inner.scene_tx.subscribe()
    }

    /// Returns the latest clipboard text written by `CopyTerminalId` (`DP-049`).
    #[must_use]
    pub fn clipboard_text(&self) -> String {
        self.copied_terminal()
            .map_or_else(String::new, TerminalId::into_inner)
    }

    fn copied_terminal(&self) -> Option<TerminalId> {
        self.inner
            .clipboard
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Records a synchronized `CATransaction` live-resize presentation (`DP-052`, Gate 8) without
    /// publishing a snapshot to QuickJS (0 JS commits during live resize / divider drag).
    pub fn record_live_resize_present(&self) -> u64 {
        self.inner
            .live_resize_presents
            .fetch_add(1, Ordering::AcqRel)
            + 1
    }

    /// Updates macOS native full-screen alignment state from `NSWindow` notifications (`DP-050`).
    pub fn set_full_screen_from_window(&self, full_screen: bool) {
        if let Some(client) = self.current_client() {
            client.set_full_screen(full_screen);
        }
    }

    fn current_stage_size(&self) -> StageSize {
        self.inner.sessions.stage()
    }

    fn set_stage_size_internal(&self, width: f64, height: f64) -> bool {
        self.inner.sessions.resize(StageSize::new(width, height))
    }

    fn solve_active_geometry(&self, view: &LayoutSceneView) -> SolvedLayoutGeometry {
        let active_tab = view
            .active_space_id
            .as_ref()
            .zip(view.active_tab_id.as_ref())
            .and_then(|(space, tab)| view.model.tab(space, tab));
        let Some(tab) = active_tab else {
            return SolvedLayoutGeometry::default();
        };
        solve_layout_geometry_with_overrides(
            &tab.root,
            self.current_stage_size(),
            view.zoomed_pane_id.as_ref(),
            &live_weights(view),
        )
    }

    /// Captures the active split for an AppKit-only drag preview.
    #[cfg(target_os = "macos")]
    pub(crate) fn begin_native_divider_drag(
        &self,
        split_id: &SplitId,
        divider_index: usize,
        stage_size: StageSize,
    ) -> Option<NativeDividerDrag> {
        let view = self.current_client()?.snapshot();
        let space_id = view.active_space_id.as_ref()?;
        let tab_id = view.active_tab_id.as_ref()?;
        let tab = view.model.tab(space_id, tab_id)?;
        let preview = DividerDragSession::for_split(
            space_id,
            tab_id,
            &tab.root,
            split_id,
            divider_index,
            self.infer_writer_mode(&view),
        )?;
        let geometry = solve_layout_geometry_with_overrides(
            &tab.root,
            stage_size,
            view.zoomed_pane_id.as_ref(),
            &[],
        );
        let extent = geometry.divider(split_id, divider_index)?.container_extent;
        if extent <= 0.0 {
            return None;
        }
        let _ = self.set_stage_size_internal(stage_size.width, stage_size.height);
        Some(NativeDividerDrag {
            preview,
            root: tab.root.clone(),
            extent,
            stage_size,
            version: view.version,
            core_id: view.core_id,
        })
    }

    /// Persists the final preview against the version observed at pointer down.
    #[cfg(target_os = "macos")]
    pub(crate) async fn finish_native_divider_drag(&self, drag: &NativeDividerDrag) {
        let Some(client) = self.current_client() else {
            return;
        };
        if client.core_id() != &drag.core_id {
            return;
        }
        if let Some(intent) = drag.preview.into_resize_intent()
            && let Err(error) = client.edit_at_version(drag.version, intent).await
        {
            tracing::debug!(%error, "Divider resize did not commit");
        }
        let _ = self.publish_if_changed(&client.snapshot());
    }

    /// Gets the authoritative geometry at the point where AppKit hands back the viewport.
    #[cfg(target_os = "macos")]
    pub(crate) fn settled_divider_geometry(
        &self,
        drag: &NativeDividerDrag,
    ) -> Option<SolvedLayoutGeometry> {
        let view = self.current_client()?.snapshot();
        (view.core_id == drag.core_id
            && view.active_space_id.as_ref() == Some(&drag.preview.space_id)
            && view.active_tab_id.as_ref() == Some(&drag.preview.tab_id))
        .then(|| self.solve_active_geometry(&view))
    }

    /// Called directly from native AppKit `sigo.divider` on double-click — equalizes split weights.
    pub fn handle_native_divider_double_click(&self, split_id: SplitId, spawner: &RuntimeSpawner) {
        let controller = self.clone();
        spawner.spawn_tracked(async move {
            let _ = controller.equalize_split_async(&split_id).await;
        });
    }

    /// Dispatches a typed [`LayoutShellIntent`] asynchronously.
    pub async fn dispatch_intent_async(
        &self,
        intent: LayoutShellIntent,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        // The question is about the layout in front, so a Space of another target goes there first.
        if let LayoutShellIntent::CloseSpace {
            target: target @ Some(_),
            ..
        } = &intent
        {
            Box::pin(self.open_target(target.as_ref())).await?;
        }
        let Some(intent) = self.ask_before_closing(intent)? else {
            return Ok(match self.current_client() {
                Some(client) => self.publish_from_view(&client.snapshot()),
                None => self.snapshot(),
            });
        };
        let attention = PaneAttention::of(&intent);
        let focused_before = self.focused_pane();
        // Keep the bridge future small when callers dispatch through their own async commands.
        let outcome = Box::pin(self.apply_layout_intent(intent)).await;
        if outcome.is_ok()
            && let Some(focused) = self.focused_pane()
            && match attention {
                PaneAttention::Given => true,
                PaneAttention::IfFocusMoves => focused_before.as_ref() != Some(&focused),
                PaneAttention::None => false,
            }
        {
            self.inner.workbench.attend_pane(&focused);
        }
        if let Some((at, env, client)) = self.active_layout() {
            self.end_closed_programs(at, env, client);
        }
        outcome
    }

    /// The pane that has the keyboard, unless a Peek covers it.
    fn focused_pane(&self) -> Option<PaneId> {
        let view = self.current_client()?.snapshot();
        view.focused_pane_id
            .filter(|id| view.peek.is_none() && view.visible_pane_ids.contains(id))
    }

    async fn mount_peek(&self, terminal_id: TerminalId) {
        let pane = PaneId::from_static(PEEK_PANE_ID);
        let workbench = &self.inner.workbench;
        workbench.unmount_pane_if_present(&pane);
        let _ = workbench.mount_overlay_pane(pane, terminal_id, true).await;
    }

    async fn apply_layout_intent(
        &self,
        intent: LayoutShellIntent,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        if let LayoutShellIntent::SetStageSize { width, height } = intent {
            let changed = self.set_stage_size_internal(width, height);
            if changed {
                return Ok(self.reconcile_and_publish().await);
            }
            return Ok(self.snapshot());
        }
        if let LayoutShellIntent::SetTheme { theme } = intent {
            self.inner.sessions.set_theme(theme);
            if let Some(client) = self.current_client() {
                client.set_theme(theme);
                return Ok(self.reconcile_and_publish().await);
            }
            let mut next = self.snapshot();
            next.theme = theme.into();
            let _ = self.inner.snapshot_tx.send_replace(next.clone());
            return Ok(next);
        }
        if let LayoutShellIntent::CopyPendingInput { recovery_id } = &intent {
            #[cfg(target_os = "macos")]
            {
                let text = self.pending_input().recovery_text(recovery_id);
                if let Some(text) = text {
                    if !self
                        .inner
                        .workbench
                        .interactions()
                        .write_clipboard_text(&text)
                    {
                        return Err(ShellError::Workbench(String::from(
                            "Could not copy the unsent text. Try Copy again.",
                        )));
                    }
                    self.pending_input().discard(recovery_id);
                }
            }
            #[cfg(not(target_os = "macos"))]
            let _ = recovery_id;
            return Ok(self.reconcile_and_publish().await);
        }
        if let LayoutShellIntent::DiscardPendingInput { recovery_id } = &intent {
            #[cfg(target_os = "macos")]
            self.pending_input().discard(recovery_id);
            #[cfg(not(target_os = "macos"))]
            let _ = recovery_id;
            return Ok(self.reconcile_and_publish().await);
        }
        let intent = match intent {
            LayoutShellIntent::CreateSpace {
                name,
                folder,
                command,
                environment_id,
                machine_id,
            } => {
                return self
                    .create_space(
                        environment_id.as_ref(),
                        machine_id.as_ref(),
                        (name, folder, terminal_launch(command)),
                    )
                    .await;
            }
            LayoutShellIntent::RenameSpace {
                target,
                space_id,
                name,
            } => return self.rename_space(target, space_id, name).await,
            LayoutShellIntent::RenameTerminal {
                target,
                terminal_id,
                name,
            } => return self.rename_terminal(target, &terminal_id, name).await,
            other => other,
        };
        let client = match &intent {
            LayoutShellIntent::CreateTab { target, .. }
            | LayoutShellIntent::CloseSpace { target, .. }
            | LayoutShellIntent::SelectSpace { target, .. }
            | LayoutShellIntent::FocusTerminal { target, .. } => {
                self.open_target(target.as_ref()).await?
            }
            LayoutShellIntent::SelectRemoteMachine {
                environment_id,
                machine_id,
            } => {
                if let Err(error) = self
                    .select_layout_target(environment_id, Some(machine_id))
                    .await
                {
                    self.record_pane_edit_notice(
                        "Could not open the remote machine. Check its connection and select it again.",
                    );
                    self.reconcile_and_publish().await;
                    return Err(error);
                }
                return Ok(self.snapshot());
            }
            _ => self.ensure_client().await?,
        };
        let intent = match intent
            .apply_connected(&client)
            .await
            .map_err(|err| match err {
                LayoutActionError::CreateTab(error) => self.front_error(&error),
                other => ShellError::Workbench(other.to_string()),
            })? {
            LayoutEffect::Reconcile => return Ok(self.reconcile_and_publish().await),
            LayoutEffect::Publish => return Ok(self.publish_from_view(&client.snapshot())),
            LayoutEffect::Unchanged => return Ok(self.snapshot()),
            LayoutEffect::Presize => {
                let view = client.snapshot();
                if self.infer_writer_mode(&view) {
                    self.apply_solved_presize(&view, None, None);
                }
                return Ok(self.reconcile_and_publish().await);
            }
            LayoutEffect::Desktop(intent) => *intent,
        };
        match intent {
            LayoutShellIntent::EqualizeSplit { .. }
            | LayoutShellIntent::BeginDividerDrag { .. }
            | LayoutShellIntent::UpdateDividerDrag { .. }
            | LayoutShellIntent::FinishDividerDrag
            | LayoutShellIntent::BeginPaneResize { .. }
            | LayoutShellIntent::StepPaneResize { .. }
            | LayoutShellIntent::FinishPaneResize
            | LayoutShellIntent::CancelPaneResize => self.resize_intent(&client, intent).await,
            LayoutShellIntent::OpenPeek { .. }
            | LayoutShellIntent::PeekSendKey { .. }
            | LayoutShellIntent::PeekTakeControl
            | LayoutShellIntent::PeekBrowseHelper { .. }
            | LayoutShellIntent::PeekNavigateParent
            | LayoutShellIntent::PinPeek { .. }
            | LayoutShellIntent::ClosePeek
            | LayoutShellIntent::CopyTerminalId { .. } => self.peek_intent(&client, intent).await,
            LayoutShellIntent::OpenWorktreePicker { .. }
            | LayoutShellIntent::SetWorktreePickerMode { .. }
            | LayoutShellIntent::FilterWorktrees { .. }
            | LayoutShellIntent::CloseWorktreePicker
            | LayoutShellIntent::EnterWorktree { .. }
            | LayoutShellIntent::EnterWorktreeBranch { .. } => {
                self.worktree_intent(&client, intent).await
            }
            _ => self.terminal_intent(&client, intent).await,
        }
    }

    /// Gracefully shuts down the active `LayoutClient` without blocking the caller's thread.
    pub async fn shutdown_async(&self) {
        self.pause_window_work().await;
    }

    async fn finish_divider_drag_async(&self) -> Result<LayoutShellSnapshot, ShellError> {
        let client = self.ensure_client().await?;
        let should_resize_pty = client
            .snapshot()
            .divider_drag
            .as_ref()
            .is_some_and(|d| d.should_resize_pty() && d.dirty);
        let _ = client
            .finish_divider_drag()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let view = client.snapshot();
        if should_resize_pty {
            self.apply_solved_presize(&view, None, None);
        }
        Ok(self.reconcile_and_publish().await)
    }

    async fn equalize_split_async(
        &self,
        split_id: &SplitId,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let client = self.ensure_client().await?;
        let snap = client.snapshot();
        let sp = snap
            .active_space_id
            .clone()
            .ok_or_else(|| ShellError::Workbench(String::from("no active Space")))?;
        let tb = snap
            .active_tab_id
            .clone()
            .ok_or_else(|| ShellError::Workbench(String::from("no active Tab")))?;
        let child_ids = snap
            .model
            .space(&sp)
            .and_then(|space| space.tabs.iter().find(|t| t.id == tb))
            .and_then(|tab| find_split_child_ids(&tab.root, split_id))
            .unwrap_or_default();
        if child_ids.is_empty() {
            return Ok(self.snapshot());
        }
        let sizes: Vec<SplitChildSize> = child_ids
            .into_iter()
            .map(|id| SplitChildSize { id, weight: 1.0 })
            .collect();
        let _ = client
            .resize_split(sp, tb, split_id.to_owned(), sizes)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let view = client.snapshot();
        if self.infer_writer_mode(&view) {
            self.apply_solved_presize(&view, None, None);
        }
        Ok(self.publish_from_view(&view))
    }

    fn current_client(&self) -> Option<LayoutClient> {
        self.inner.sessions.client()
    }

    fn environment_of_layout(&self) -> Option<EnvironmentId> {
        self.inner
            .sessions
            .active()
            .map(|active| active.handle.environment_id)
    }

    fn client_for_target(&self, handle: &ConnectedCoreHandle) -> Option<LayoutClient> {
        self.inner.sessions.for_target(handle)
    }

    async fn ensure_client(&self) -> Result<LayoutClient, ShellError> {
        if let Some(existing) = self.current_client() {
            return Ok(existing);
        }
        let handle = self.inner.workbench.connected_core().ok_or_else(|| {
            ShellError::Workbench(String::from("layout client not connected to a core"))
        })?;
        self.attach_connected_core(handle, None).await
    }

    async fn attach_connected_core(
        &self,
        handle: ConnectedCoreHandle,
        catalog: Option<ActiveCatalog>,
    ) -> Result<LayoutClient, ShellError> {
        let _attach = self.inner.sessions.attach_guard().await;
        if !self.inner.workbench.window_demand().is_open() {
            return Err(ShellError::Workbench(String::from(
                "The workbench window is closed.",
            )));
        }
        let current = self.inner.workbench.connected_core();
        let target_is_current = current.as_ref().is_some_and(|current| {
            current.core_id == handle.core_id && current.env.same_client(&handle.env)
        });
        if let Some(client) = self.client_for_target(&handle) {
            return Ok(client);
        }
        if catalog.is_none() && !target_is_current {
            return Err(ShellError::Workbench(String::from(
                "The selected target changed.",
            )));
        }
        let spawner = self.inner.spawner.get().ok_or_else(|| {
            ShellError::Workbench(String::from("Desktop layout is starting. Try again."))
        })?;
        let store: Arc<dyn ClosedHistoryStore> = Arc::new(FileClosedHistoryStore::new(&handle));
        let hub = self.watch_hub(&handle.env).ok_or_else(|| {
            ShellError::Workbench(String::from("The workbench window is closed."))
        })?;
        let client = LayoutClient::connect_with_ports(
            handle.core_id.clone(),
            hub.transport(),
            store,
            LayoutClientConfig::default(),
        )
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))?;

        let preferred = self.inner.sessions.theme();
        client.set_theme(preferred);
        let names = Arc::downgrade(&self.inner);
        let at = target_of(&handle);
        client.set_terminal_title(move |terminal_id| {
            let inner = names.upgrade()?;
            LayoutController { inner }.title_on_screen(&at, terminal_id)
        });
        // The Space used last is in front again (decision 0179); one that is gone changes nothing.
        if let Some(space_id) = load_last_spaces(&handle.state_dir).get(&last_space_key(&handle)) {
            client.select_space(space_id);
        }
        let task_cancel = CancellationToken::new();
        #[cfg(target_os = "macos")]
        {
            let weak = Arc::downgrade(&self.inner);
            let active = task_cancel.clone();
            client.set_pane_edit_presenter(move |view| {
                if !active.is_cancelled()
                    && let Some(inner) = weak.upgrade()
                {
                    let controller = LayoutController { inner };
                    crate::appkit::pane_edit::present(
                        controller.solve_active_geometry(view),
                        view.waiting_pane_ids.clone(),
                        view.closing_pane_ids.clone(),
                        view.pane_edit_frame,
                        active.clone(),
                    );
                }
            });
        }
        let old = {
            let _reconcile = self.inner.reconcile_lock.lock().await;
            if let Some(catalog) = catalog {
                self.inner
                    .workbench
                    .activate_layout_target(handle.clone(), catalog);
            }
            self.inner
                .sessions
                .activate(handle.clone(), client.clone(), task_cancel.clone())
        };
        if let Some(old) = old {
            // Its notice goes with it. On the same core it only connected again.
            let left = target_of(&old.handle);
            if left != target_of(&handle) {
                old.client.dismiss_undo_toast(None);
                self.end_closed_programs(left, old.handle.env.clone(), old.client.clone());
            }
            old.client.shutdown().await;
            self.inner
                .workbench
                .unmount_pane_if_present(&PaneId::from_static(PEEK_PANE_ID));
        }

        self.watch_retained_shells(handle.clone(), &client, spawner);
        // Subscribe before reconciling so a concurrent focus change remains observable.
        let mut rx = client.subscribe();
        self.reconcile_and_publish().await;
        let controller = self.clone();
        let shutdown = spawner.shutdown_token();
        spawner.spawn_tracked(async move {
            let _work = controller
                .inner
                .workbench
                .window_demand()
                .work("layout.subscription");
            let mut coalesce_tick = tokio::time::interval(METADATA_COALESCE_INTERVAL);
            coalesce_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let mut last_space = None;
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    () = task_cancel.cancelled() => break,
                    changed = rx.changed() => {
                        if changed.is_err() || controller.client_for_target(&handle).is_none() {
                            break;
                        }
                        let _ = rx.borrow_and_update();
                        let front = controller.reconcile_and_publish().await;
                        if front.core_id.as_ref() == Some(&handle.core_id)
                            && let Some(space) = front.active_space_id.into_option()
                            && last_space.as_ref() != Some(&space)
                        {
                            save_last_space(&handle.state_dir, &last_space_key(&handle), &space);
                            last_space = Some(space);
                        }
                    }
                    _ = coalesce_tick.tick() => {
                        let Some(active_client) = controller.client_for_target(&handle) else {
                            break;
                        };
                        let current = active_client.snapshot();
                        #[cfg(target_os = "macos")]
                        active_client.with_current_view(|view| controller.drain_pending_input(view));
                        // Detect first frame arrival on active Peek automatically (covers both
                        // live PTY output chunks and initial VT snapshot delivery).
                        if let Some(peek) = &current.peek
                            && peek.loading
                            && let Some(pane) = controller.inner.workbench.terminal_pane(&PaneId::from_static(PEEK_PANE_ID))
                            && (pane.view_model().output_bytes > 0 || pane.dirty_generation() > 0)
                        {
                            active_client.mark_peek_frame_arrived();
                            continue;
                        }
                        // The first key in the Peek takes control inside the terminal client.
                        if let Some(peek) = &current.peek
                            && peek.control_mode == PeekControlMode::Observing
                            && controller
                                .inner
                                .workbench
                                .terminal_pane(&PaneId::from_static(PEEK_PANE_ID))
                                .is_some_and(|pane| pane.control_snapshot().is_controlled)
                        {
                            active_client.peek_take_control();
                            continue;
                        }
                        let _reconcile = controller.inner.reconcile_lock.lock().await;
                        active_client.with_current_view(|view| {
                            let is_published = controller.inner.scene_tx.borrow().as_ref() == Some(view);
                            if is_published {
                                controller.inner.workbench.sync_visible_pane_input(&view.visible_pane_ids);
                                if controller.inner.workbench.take_input_refusal(&view.visible_pane_ids) {
                                    controller.record_pane_edit_notice(INPUT_REFUSED);
                                }
                                #[cfg(target_os = "macos")]
                                controller.size_hidden_panes(view, false);
                                let _ = controller.publish_if_changed(view);
                            }
                        });
                    }
                }
            }
        });
        Ok(client)
    }

    fn record_pane_edit_notice(&self, message: &str) {
        let mut notice = self
            .inner
            .pane_edit_notice
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        notice.0 = notice.0.wrapping_add(1);
        message.clone_into(&mut notice.1);
    }

    async fn report_split_error(
        &self,
        error: sigo_layout_client::LayoutClientError,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        use crate::state::SplitPlacementFailure;
        use sigo_layout_client::LayoutClientError;
        let (kind, message) = match &error {
            LayoutClientError::Domain { code, message } if code == "outcome_unknown" => {
                (SplitPlacementFailure::OutcomeUnconfirmed, message.clone())
            }
            LayoutClientError::SplitPlacementVerified => (
                SplitPlacementFailure::Rejected,
                String::from("The split was found in the layout. Select its pane to continue."),
            ),
            LayoutClientError::Transport(_) => (
                SplitPlacementFailure::OutcomeUnconfirmed,
                String::from(
                    "The split could not be confirmed. Reconnect and check the current layout.",
                ),
            ),
            LayoutClientError::Rejected { code } if code == "split_target_changed" => (
                SplitPlacementFailure::TargetChanged,
                String::from("The split target changed. Select an open pane and try again."),
            ),
            _ => (
                SplitPlacementFailure::Rejected,
                String::from("Could not split the pane. Select an open terminal and try again."),
            ),
        };
        self.record_pane_edit_notice(&message);
        self.reconcile_and_publish().await;
        Err(ShellError::SplitPlacement {
            kind,
            detail: error.to_string(),
        })
    }

    async fn report_pane_edit_error(
        &self,
        error: sigo_layout_client::LayoutClientError,
        message: &str,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        self.record_pane_edit_notice(message);
        self.reconcile_and_publish().await;
        Err(ShellError::Workbench(error.to_string()))
    }

    /// Mounts and publishes only the latest scene. Mounting can yield while the user navigates.
    async fn reconcile_and_publish(&self) -> LayoutShellSnapshot {
        let reconcile = self.inner.reconcile_lock.lock().await;
        while let Some(client) = self.current_client() {
            let view = client.snapshot();
            self.reconcile_mounted_panes(&view).await;
            #[cfg(target_os = "macos")]
            self.size_hidden_panes(&view, true);
            #[cfg(target_os = "macos")]
            let mut uncovered = None;
            let published = client.with_current_view(|current| {
                if current != &view {
                    return None;
                }
                if current.peek.is_none()
                    && self
                        .inner
                        .workbench
                        .terminal_pane(&PaneId::from_static(PEEK_PANE_ID))
                        .is_some()
                {
                    self.inner
                        .workbench
                        .unmount_pane_if_present(&PaneId::from_static(PEEK_PANE_ID));
                    // A terminal that was not on screen takes the keyboard when it appears.
                    #[cfg(target_os = "macos")]
                    if let Some(shown) = self.inner.scene_tx.borrow().as_ref() {
                        uncovered = current
                            .focused_pane_id
                            .clone()
                            .filter(|id| shown.visible_pane_ids.contains(id));
                    }
                }
                #[cfg(target_os = "macos")]
                self.drain_pending_input(current);
                if let Some(pane_id) = &current.focused_pane_id {
                    self.inner.workbench.focus_pane_if_present(pane_id);
                }
                let _ = self.inner.workbench.sync_store_snapshot();
                let scene_changed = self.inner.scene_tx.borrow().as_ref() != Some(current);
                Some(if scene_changed {
                    self.publish_from_view(current)
                } else {
                    self.publish_if_changed(current)
                })
            });
            if let Some(snapshot) = published {
                drop(reconcile);
                // The Peek held the keyboard; the terminal below gets it back.
                #[cfg(target_os = "macos")]
                if let Some(pane_id) = uncovered {
                    crate::appkit::pane::focus_pane_by_id(Some(pane_id)).await;
                }
                return snapshot;
            }
        }
        self.snapshot()
    }

    /// Ensures every terminal pane present in the layout is mounted with its real layout `pane_id`,
    /// and hides panes in inactive tabs / non-zoomed siblings (0 GPU renders while VT keeps feeding).
    async fn reconcile_mounted_panes(&self, view: &LayoutSceneView) {
        let visible_set: HashSet<&PaneId> = view.visible_pane_ids.iter().collect();
        let focused_id = view.focused_pane_id.as_ref();

        // Collect all terminal panes in deterministic document order (`space -> tab -> pane`).
        let mut desired: Vec<(PaneId, TerminalId)> = Vec::new();
        let mut desired_ids: HashSet<PaneId> = HashSet::new();
        for space in &view.model.spaces {
            for tab in &space.tabs {
                for pane in tab.panes() {
                    if let Some(tid) = pane.terminal_id()
                        && desired_ids.insert(pane.id.clone())
                    {
                        desired.push((pane.id.clone(), tid.to_owned()));
                    }
                }
            }
        }

        // Unmount layout panes removed from the document.
        let removed: Vec<PaneId> = {
            let mounted = self
                .inner
                .mounted_layout_panes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            mounted
                .keys()
                .filter(|id| !desired_ids.contains(*id) && !view.closing_pane_ids.contains(*id))
                .cloned()
                .collect()
        };
        for id in removed {
            self.inner.workbench.unmount_pane_if_present(&id);
            self.inner
                .mounted_layout_panes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(&id);
        }

        // Mount visible panes first (focused before non-focused) so the active tab renders
        // immediately, then mount hidden background tabs.
        desired.sort_by_key(|(pane_id, _)| {
            let is_focused = focused_id == Some(pane_id);
            let is_visible = visible_set.contains(pane_id);
            match (is_focused, is_visible) {
                (true, true) => 0u8,
                (false, true) => 1u8,
                (true, false) => 2u8,
                (false, false) => 3u8,
            }
        });

        let Some(handle) = self
            .inner
            .workbench
            .connected_core()
            .filter(|handle| handle.core_id == view.core_id)
        else {
            return;
        };
        let environment_id = handle.environment_id.clone();

        // Mount newly added layout panes and synchronize visibility/focus on existing ones.
        for (pane_id, terminal_id) in &desired {
            let visible = visible_set.contains(pane_id);
            let already_mounted = self
                .inner
                .workbench
                .terminal_pane(pane_id)
                .is_some_and(|pane| {
                    let address = pane.address();
                    address.environment_id == environment_id
                        && address.core_id == view.core_id
                        && address.terminal_id == *terminal_id
                });
            if already_mounted {
                self.inner
                    .workbench
                    .set_pane_visibility_if_present(pane_id, visible);
            } else {
                self.inner.workbench.unmount_pane_if_present(pane_id);
                self.inner
                    .workbench
                    .unmount_fallback_panes_for_terminal(terminal_id);
                let _ = self
                    .inner
                    .workbench
                    .mount_layout_pane(
                        &environment_id,
                        &view.core_id,
                        pane_id.clone(),
                        terminal_id.clone(),
                        visible,
                    )
                    .await;
                self.inner
                    .mounted_layout_panes
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .insert(pane_id.clone(), terminal_id.clone());
            }
        }

        // Refresh catalog-derived agent state map.
        let mut states = self
            .inner
            .agent_states
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        states.clear();
        for (tid, _, state_str, _) in self.inner.workbench.catalog_terminals() {
            states.insert(tid, AgentState::from_catalog_state(&state_str));
        }
    }

    /// Gives every pane out of sight the grid it will have on screen, so it mounts, passively, and
    /// its first take already has the right size (ADR-0095). Its surface does not exist, so the
    /// measure comes from a pane on screen: same font, same frame, another place in the layout.
    /// Until one has been measured the panes out of sight stay unmounted.
    #[cfg(target_os = "macos")]
    fn size_hidden_panes(&self, view: &LayoutSceneView, remounted: bool) {
        let shown = self.solve_active_geometry(view);
        let solo = shown.panes.iter().filter(|pane| pane.visible).count() == 1;
        let measured: Vec<MeasuredPane> = shown
            .panes
            .iter()
            .filter(|pane| pane.visible)
            .filter_map(|pane| {
                let viewport = self
                    .inner
                    .workbench
                    .render_metrics(&pane.pane_id)
                    .viewport()?;
                let (width, height) = viewport.points();
                let frame = (pane.rect.width - width, pane.rect.height - height);
                Some(MeasuredPane {
                    solo,
                    viewport,
                    frame,
                })
            })
            .collect();
        let sizing = HiddenPaneSizing {
            core_id: view.core_id.clone(),
            version: view.version,
            visible: view.visible_pane_ids.clone(),
            stage: shown.stage,
            measured,
        };
        {
            let mut last = self
                .inner
                .hidden_pane_sizing
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if !remounted && last.as_ref() == Some(&sizing) {
                return;
            }
            *last = Some(sizing.clone());
        }
        let tabs = view.model.spaces.iter().flat_map(|space| &space.tabs);
        for tab in tabs {
            let solo = tab.panes().len() == 1;
            let Some(sample) = sizing.sample(solo) else {
                return;
            };
            let solved = solve_layout_geometry_with_overrides(&tab.root, sizing.stage, None, &[]);
            for placed in &solved.panes {
                if view.visible_pane_ids.contains(&placed.pane_id) {
                    continue;
                }
                let Some(pane) = self.inner.workbench.terminal_pane(&placed.pane_id) else {
                    continue;
                };
                let viewport = sample.viewport.with_points(
                    placed.rect.width - sample.frame.0,
                    placed.rect.height - sample.frame.1,
                );
                let grid = viewport.grid();
                if pane.viewport_grid() != Some(grid) {
                    let (cell_width, cell_height) = viewport.cell_px;
                    pane.resize(grid.cols, grid.rows, cell_width, cell_height);
                }
            }
        }
    }

    fn infer_writer_mode(&self, view: &LayoutSceneView) -> bool {
        let Some(fid) = view.focused_pane_id.as_ref() else {
            return true;
        };
        let Some(pane) = self.inner.workbench.terminal_pane(fid) else {
            return true;
        };
        pane.view_model().control_state != ControlPhase::Observing
    }

    fn apply_drag_presize(
        &self,
        view: &LayoutSceneView,
        total_cols: Option<u16>,
        total_rows: Option<u16>,
    ) {
        if view.divider_drag.is_none() {
            return;
        }
        self.apply_solved_presize(view, total_cols, total_rows);
    }

    fn apply_solved_presize(
        &self,
        view: &LayoutSceneView,
        total_cols: Option<u16>,
        total_rows: Option<u16>,
    ) {
        let solved = self.solve_active_geometry(view);
        if solved.panes.is_empty() || !solved.stage.is_valid() {
            return;
        }
        let fallback_cols = total_cols.unwrap_or(120).max(20);
        let fallback_rows = total_rows.unwrap_or(36).max(8);

        for pane_rect in &solved.panes {
            if !pane_rect.visible {
                continue;
            }
            if let Some(pane) = self.inner.workbench.terminal_pane(&pane_rect.pane_id)
                && !pane.awaits_first_mount()
            {
                let vm = pane.view_model();
                let (next_cols, next_rows) = presize_grid_from_rect(
                    pane_rect.rect,
                    solved.stage,
                    fallback_cols,
                    fallback_rows,
                );
                if next_cols != vm.cols || next_rows != vm.rows {
                    pane.resize(next_cols, next_rows, 0, 0);
                }
            }
        }
    }

    fn peek_snapshot(&self, view: &LayoutSceneView) -> PeekSnapshotVm {
        match &view.peek {
            Some(p) => {
                let live_peek = self
                    .inner
                    .workbench
                    .terminal_pane(&PaneId::from_static(PEEK_PANE_ID))
                    .filter(|pane| !pane.awaits_first_mount())
                    .map(|tp| tp.view_model());
                let (cols, rows) = match live_peek {
                    Some(vm) => (vm.cols, vm.rows),
                    None => (p.initial_cols, p.initial_rows),
                };
                PeekSnapshotVm {
                    open: true,
                    pane_id: PaneId::from_static(PEEK_PANE_ID).into(),
                    terminal_id: p.terminal_id.clone().into(),
                    title: p.title.clone(),
                    parent_terminal_id: p.parent_terminal_id.clone().into(),
                    parent_title: p.parent_title.clone().unwrap_or_default(),
                    agent_state: p.status.into(),
                    control_mode: p.control_mode.into(),
                    fit_mode: p.fit_mode.into(),
                    board_state: p.board_state().into(),
                    terminal: if p.loading {
                        PeekTerminalVm::Loading
                    } else if p.exited {
                        PeekTerminalVm::Exited {
                            exit_code: p.exit_code,
                        }
                    } else {
                        PeekTerminalVm::Ready
                    },
                    cols,
                    rows,
                    menu_open: p.menu_open,
                    depth: u32::try_from(p.back_stack.len()).unwrap_or(u32::MAX),
                    helpers: p
                        .helper_terminals
                        .iter()
                        .map(|h| PeekHelperVm {
                            terminal_id: h.terminal_id.clone().into(),
                            title: h.title.clone(),
                            agent_state: h.status.into(),
                        })
                        .collect(),
                }
            }
            None => PeekSnapshotVm::default(),
        }
    }

    fn build_snapshot(&self, view: &LayoutSceneView) -> LayoutShellSnapshot {
        let spaces: Vec<SpaceSummaryVm> = view
            .model
            .spaces
            .iter()
            .map(|s| SpaceSummaryVm {
                id: s.id.clone().into(),
                name: s
                    .name
                    .clone()
                    .filter(|n| !n.trim().is_empty())
                    .unwrap_or_else(|| s.id.to_string()),
                folder: s.folder.clone().unwrap_or_default(),
                tab_count: u32::try_from(s.tabs.len()).unwrap_or(u32::MAX),
                active: view.active_space_id.as_ref() == Some(&s.id),
            })
            .collect();

        let active_space = view
            .active_space_id
            .as_ref()
            .and_then(|id| view.model.space(id));

        let tabs: Vec<TabSummaryVm> = active_space
            .map(|space| {
                space
                    .tabs
                    .iter()
                    .map(|t| TabSummaryVm {
                        id: t.id.clone().into(),
                        name: t
                            .name
                            .clone()
                            .filter(|n| !n.trim().is_empty())
                            .unwrap_or_else(|| t.id.to_string()),
                        pane_count: u32::try_from(t.panes().len()).unwrap_or(u32::MAX),
                        available: t.is_available(),
                        active: view.active_tab_id.as_ref() == Some(&t.id),
                    })
                    .collect()
            })
            .unwrap_or_default();

        let active_tab = active_space.and_then(|space| {
            view.active_tab_id
                .as_ref()
                .and_then(|tid| space.tabs.iter().find(|t| &t.id == tid))
        });

        let agent_states = self
            .inner
            .agent_states
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let drag_viewer_lock = view
            .divider_drag
            .as_ref()
            .is_some_and(|d| !d.should_resize_pty());
        let visible_set: HashSet<&PaneId> = view.visible_pane_ids.iter().collect();

        let panes: Vec<PaneChromeVm> = active_tab
            .map(|tab| {
                let all_panes = tab.panes();
                let solo = all_panes.len() == 1;
                all_panes
                    .into_iter()
                    .map(|p| {
                        let tid = p.terminal_id();
                        let live_vm = self
                            .inner
                            .workbench
                            .terminal_pane(&p.id)
                            .map(|tp| tp.view_model());
                        let title = p
                            .title
                            .clone()
                            .filter(|t| !t.trim().is_empty())
                            .or_else(|| {
                                live_vm
                                    .as_ref()
                                    .map(|v| v.title.clone())
                                    .filter(|t| !t.trim().is_empty())
                            })
                            .unwrap_or_else(|| {
                                tid.map_or_else(|| p.id.to_string(), ToString::to_string)
                            });
                        let agent_state = tid
                            .and_then(|id| agent_states.get(id))
                            .copied()
                            .unwrap_or(AgentState::Idle)
                            .into();
                        let (cols, rows, control_state, exited) = match live_vm {
                            Some(vm) => (
                                vm.cols,
                                vm.rows,
                                vm.control_state.into(),
                                vm.unmounted_reason.is_some(),
                            ),
                            None => (80, 24, ControlPhase::Observing.into(), false),
                        };
                        PaneChromeVm {
                            pane_id: p.id.clone().into(),
                            terminal_id: tid.cloned().into(),
                            title,
                            agent_state,
                            control_state,
                            cols,
                            rows,
                            visible: visible_set.contains(&p.id),
                            focused: view.focused_pane_id.as_ref() == Some(&p.id),
                            exited,
                            split: PaneSplitVm {
                                zoomed: view.zoomed_pane_id.as_ref() == Some(&p.id),
                                solo,
                                fit_locked: drag_viewer_lock
                                    && control_state == ControlPhase::Observing.into(),
                            },
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();

        let solved = self.solve_active_geometry(view);

        let stage_panes: Vec<StagePaneRectVm> = solved
            .panes
            .iter()
            .map(|p| StagePaneRectVm {
                pane_id: p.pane_id.clone().into(),
                x: p.rect.x,
                y: p.rect.y,
                width: p.rect.width,
                height: p.rect.height,
                visible: p.visible,
                zoomed: p.zoomed,
            })
            .collect();

        let stage_dividers: Vec<StageDividerRectVm> = solved
            .dividers
            .iter()
            .map(|d| StageDividerRectVm {
                split_id: d.split_id.clone().into(),
                axis: d.axis.into(),
                divider_index: u32::try_from(d.divider_index).unwrap_or(u32::MAX),
                x: d.rect.x,
                y: d.rect.y,
                width: d.rect.width,
                height: d.rect.height,
                container_extent: d.container_extent,
            })
            .collect();

        let stage_gap = solved.gap;

        let peek = self.peek_snapshot(view);
        let undo_toast = match &view.undo_toast {
            Some(t) => UndoToastVm {
                visible: true,
                seq: t.seq,
                variant: t.variant.as_str().into(),
                text: t.text.clone(),
                detail: t.detail.clone().unwrap_or_default(),
                can_undo: t.can_undo,
            },
            None => UndoToastVm::default(),
        };

        let worktree_picker = self.worktree_picker().snapshot().into();

        let (pane_edit_notice_id, pane_edit_notice) = self
            .inner
            .pane_edit_notice
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        LayoutShellSnapshot {
            pane_edit_notice_id,
            pane_edit_notice,
            connected: true,
            environment_id: self.environment_of_layout().into(),
            core_id: view.core_id.clone().into(),
            version: view.version,
            window_title: view.window_title.clone(),
            theme: view.theme.into(),
            full_screen: view.chrome.full_screen,
            sidebar_toggle_x: view.chrome.sidebar_toggle_x,
            search_icon_x: view.chrome.search_icon_x,
            sidebar_toggle_aligned_with_search: view.chrome.sidebar_toggle_aligned_with_search,
            active_space_id: view.active_space_id.clone().into(),
            active_tab_id: view.active_tab_id.clone().into(),
            focused_pane_id: view.focused_pane_id.clone().into(),
            waiting_pane_ids: js_ids(&view.waiting_pane_ids),
            #[cfg(target_os = "macos")]
            pending_input_recovery_ids: self
                .pending_input()
                .recovery_ids()
                .into_iter()
                .map(Into::into)
                .collect(),
            #[cfg(not(target_os = "macos"))]
            pending_input_recovery_ids: Vec::new(),
            closing_pane_ids: js_ids(&view.closing_pane_ids),
            pane_edit_frame: view.pane_edit_frame,
            zoomed_pane_id: view.zoomed_pane_id.clone().into(),
            focus_directions: focus_direction_names(&view.focus_directions),
            spaces,
            tabs,
            panes,
            stage_panes,
            stage_dividers,
            stage_gap,
            pane_resize: PaneResizeVm::from_view(view),
            peek,
            undo_toast,
            close_question: self.close_question(),
            closing_terminal_ids: js_ids(&view.closing_terminal_ids),
            worktree_picker,
            closed_history_len: u32::try_from(view.closed_history_len).unwrap_or(u32::MAX),
            edit_write_count: view.edit_write_count,
            live_resize_present_count: self.inner.live_resize_presents.load(Ordering::Acquire),
            last_copied_terminal_id: self.copied_terminal().into(),
        }
    }

    fn publish_from_view(&self, view: &LayoutSceneView) -> LayoutShellSnapshot {
        self.publish_view(view, self.build_snapshot(view))
    }

    fn publish_view(
        &self,
        view: &LayoutSceneView,
        next: LayoutShellSnapshot,
    ) -> LayoutShellSnapshot {
        #[cfg(target_os = "macos")]
        crate::appkit::resize_keys::set_active(!next.pane_resize.pane_id.is_empty());
        let _ = self.inner.scene_tx.send_replace(Some(view.clone()));
        let _ = self.inner.snapshot_tx.send_replace(next.clone());
        next
    }

    fn publish_if_changed(&self, view: &LayoutSceneView) -> LayoutShellSnapshot {
        let current = self.snapshot();
        let candidate = self.build_snapshot(view);
        if candidate == current {
            return current;
        }
        self.publish_view(view, candidate)
    }
}

fn js_ids<T: Clone>(ids: &[T]) -> Vec<JsId<T>> {
    ids.iter().cloned().map(Into::into).collect()
}

/// Preview weights of the splits being resized by the mouse or the keyboard.
fn live_weights(view: &LayoutSceneView) -> Vec<(&SplitId, &[(SplitChildId, f64)])> {
    let mut live: Vec<_> = view
        .divider_drag
        .iter()
        .map(|drag| (&drag.split_id, drag.preview_weights.as_slice()))
        .collect();
    if let Some(resize) = &view.pane_resize {
        live.extend(resize.preview_weights());
    }
    live
}

fn find_split_child_ids(node: &SplitNode, target_split_id: &SplitId) -> Option<Vec<SplitChildId>> {
    match node {
        SplitNode::Split { id, children, .. } => {
            if id == target_split_id {
                return Some(children.iter().map(SplitNode::id).collect());
            }
            children
                .iter()
                .find_map(|c| find_split_child_ids(c, target_split_id))
        }
        SplitNode::Pane(_) | SplitNode::Unknown { .. } => None,
    }
}

/// Starts `command`, or the shell when there is none.
fn same_connected_core(a: &ConnectedCoreHandle, b: &ConnectedCoreHandle) -> bool {
    a.core_id == b.core_id && a.state_dir == b.state_dir && a.env.same_client(&b.env)
}

fn focus_direction_names(directions: &[SplitDirection]) -> Vec<String> {
    let name = |direction: &SplitDirection| match direction {
        SplitDirection::Left => "left",
        SplitDirection::Right => "right",
        SplitDirection::Up => "up",
        SplitDirection::Down => "down",
    };
    directions.iter().map(|one| name(one).to_owned()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::ShellStore;

    #[test]
    fn only_intents_that_turn_the_user_to_a_pane_give_it_attention() {
        let attention = |intent: serde_json::Value| {
            PaneAttention::of(&serde_json::from_value(intent).expect("a layout intent"))
        };
        let given = [
            serde_json::json!({ "type": "selectTab", "tabId": "tab" }),
            serde_json::json!({ "type": "focusPane", "paneId": "pane" }),
        ];
        for intent in given {
            assert_eq!(attention(intent), PaneAttention::Given);
        }
        // An update restarts Sigo and brings the Tab back; the user did not select it.
        assert_eq!(
            attention(serde_json::json!({ "type": "selectTab", "tabId": "tab", "restored": true })),
            PaneAttention::None
        );
        assert_eq!(
            attention(serde_json::json!({ "type": "closePane", "paneId": "pane" })),
            PaneAttention::IfFocusMoves
        );
        assert_eq!(
            attention(serde_json::json!({ "type": "setStageSize", "width": 800, "height": 600 })),
            PaneAttention::None
        );
    }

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

    fn intent(json: &str) -> LayoutShellIntent {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn file_intents_parse_with_and_without_their_optional_fields() {
        let opened = |direction| LayoutShellIntent::OpenFilePane {
            environment_id: EnvironmentId::from_static("env-1"),
            core_id: CoreId::from_static("core-1"),
            path: String::from("/repo/a.rs"),
            direction,
        };
        assert_eq!(
            intent(
                r#"{"type":"openFilePane","environmentId":"env-1","coreId":"core-1","path":"/repo/a.rs","direction":"down"}"#
            ),
            opened(Some(SplitDirection::Down))
        );
        assert_eq!(
            intent(
                r#"{"type":"openFilePane","environmentId":"env-1","coreId":"core-1","path":"/repo/a.rs"}"#
            ),
            opened(None)
        );
        assert_eq!(
            intent(r#"{"type":"insertFile","paneId":"p-1"}"#),
            LayoutShellIntent::InsertFile {
                pane_id: Some(PaneId::from_static("p-1"))
            }
        );
        assert_eq!(
            intent(r#"{"type":"insertFile"}"#),
            LayoutShellIntent::InsertFile { pane_id: None }
        );
    }

    /// A TSX caller drops the error of a failed dispatch, so an intent without a variant is a
    /// control that does nothing.
    #[test]
    fn every_layout_intent_sent_by_the_window_has_a_variant() {
        const CALLS: [&str; 3] = [
            "dispatchLayout({",
            " layout({",
            "SigoLayout.dispatch(JSON.stringify({",
        ];
        let mut sent = BTreeMap::<String, PathBuf>::new();
        let mut folders = vec![Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src")];
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    folders.push(path);
                } else if path
                    .extension()
                    .is_some_and(|ext| ext == "ts" || ext == "tsx")
                {
                    let source = std::fs::read_to_string(&path).unwrap();
                    for call in CALLS {
                        for (_, body) in source
                            .match_indices(call)
                            .map(|(at, found)| source.split_at(at + found.len()))
                        {
                            if let Some(name) = body
                                .trim_start()
                                .strip_prefix("type: \"")
                                .and_then(|rest| rest.split('"').next())
                            {
                                sent.insert(name.to_owned(), path.clone());
                            }
                        }
                    }
                }
            }
        }
        assert!(sent.contains_key("insertFile") && sent.contains_key("closePane"));
        sent.retain(|name, _| {
            serde_json::from_value::<LayoutShellIntent>(serde_json::json!({ "type": name }))
                .is_err_and(|err| err.to_string().contains("unknown variant"))
        });
        assert!(sent.is_empty(), "without a variant: {sent:?}");
    }

    #[test]
    fn a_close_finds_its_pane_anywhere_in_the_layout() {
        let model = sigo_layout_client::VersionedLayoutDocument::from_value(
            1,
            Some(serde_json::json!({ "spaces": [
                { "id": "sp-a", "name": "a", "tabs": [{ "id": "tb-a", "name": "a",
                    "root": { "id": "p-a", "type": "block", "content": { "terminal": "t1" } } }] },
                { "id": "sp-b", "name": "b", "tabs": [{ "id": "tb-b", "name": "b",
                    "root": { "id": "p-b", "type": "block", "content": { "terminal": "t2" } } }] },
            ] })),
        )
        .unwrap()
        .model;
        let id = |value: &str| Some(value.parse().unwrap());
        let ids = |space: &str, tab: &str, pane: &str| {
            (
                space.parse().unwrap(),
                tab.parse().unwrap(),
                pane.parse().unwrap(),
            )
        };
        let front = || {
            (
                Some(SpaceId::from_static("sp-a")),
                Some(TabId::from_static("tb-a")),
                id("p-a"),
            )
        };
        assert_eq!(
            pane_to_close(&model, (None, None, id("p-b")), front()).unwrap(),
            ids("sp-b", "tb-b", "p-b")
        );
        assert_eq!(
            pane_to_close(&model, (None, None, None), front()).unwrap(),
            ids("sp-a", "tb-a", "p-a")
        );
        assert!(pane_to_close(&model, (None, None, None), (None, None, None)).is_err());
    }

    #[test]
    fn copy_terminal_id_parses_with_and_without_a_terminal() {
        assert_eq!(
            intent(r#"{"type":"copyTerminalId","terminalId":"t9"}"#),
            LayoutShellIntent::CopyTerminalId {
                terminal_id: Some(TerminalId::from_static("t9"))
            }
        );
        assert_eq!(
            intent(r#"{"type":"copyTerminalId"}"#),
            LayoutShellIntent::CopyTerminalId { terminal_id: None }
        );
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

    #[test]
    fn default_layout_snapshot_uses_canonical_title_and_windowed_chrome_metrics() {
        let store = ShellStore::new();
        let wb = WorkbenchManager::new(store);
        let controller = LayoutController::new(wb);
        let snap = controller.snapshot();
        assert_eq!(snap.window_title, "Sigo");
        assert_eq!(snap.theme, ResolvedScheme::Dark);
        assert_eq!(snap.sidebar_toggle_x, 84);
        assert!(!snap.sidebar_toggle_aligned_with_search);
        assert!(!snap.peek.open);
    }

    #[test]
    fn apply_persisted_theme_updates_snapshot_before_webview_or_client_attach() {
        let store = ShellStore::new();
        let wb = WorkbenchManager::new(store);
        let controller = LayoutController::new(wb);
        let updates = controller.subscribe();
        controller.apply_persisted_theme(ThemeMode::Light);
        let snap = controller.snapshot();
        assert_eq!(snap.theme, ResolvedScheme::Light);
        assert!(updates.has_changed().unwrap());
        assert!(!snap.connected);
    }

    #[test]
    fn maps_agent_availability_presets_to_canonical_strings() {
        let vm = AgentAvailabilityVm::from(AgentAvailabilityInfo {
            claude: AgentPresetAvailabilityInfo::Available,
            codex: AgentPresetAvailabilityInfo::Missing,
            opencode: AgentPresetAvailabilityInfo::Unspecified,
            antigravity: AgentPresetAvailabilityInfo::Missing,
        });
        assert_eq!(vm.claude, "available");
        assert_eq!(vm.codex, "missing");
        assert_eq!(vm.opencode, "unspecified");
        assert_eq!(vm.antigravity, "missing");
    }

    #[test]
    fn parses_the_row_menu_intents_as_the_ui_sends_them() {
        let parse = |json| serde_json::from_str::<LayoutShellIntent>(json).expect(json);
        assert_eq!(
            parse(r#"{"type":"closeSpace","spaceId":"sp-1"}"#),
            LayoutShellIntent::CloseSpace {
                target: None,
                space_id: SpaceId::from_static("sp-1")
            }
        );
        assert_eq!(
            parse(
                r#"{"type":"renameTerminal","target":{"environmentId":"vps","coreId":"gpu"},"terminalId":"t1","name":""}"#
            ),
            LayoutShellIntent::RenameTerminal {
                target: Some(LayoutTarget {
                    environment_id: EnvironmentId::from_static("vps"),
                    core_id: CoreId::from_static("gpu"),
                }),
                terminal_id: TerminalId::from_static("t1"),
                name: String::new()
            }
        );
    }
}
