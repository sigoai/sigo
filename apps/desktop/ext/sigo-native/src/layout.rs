//! Safe workbench layout controller bridging `sigo-layout-client`, `WorkbenchManager`,
//! `ShellRuntime`, and acyclic NSH view-model signals (ADR-0087, SIGO-1053).
//!
//! Zero `unsafe` code and zero `sigo-protocol` types appear here.

pub use crate::bindings::layout::snapshot::{
    AgentAvailabilityVm, LayoutShellSnapshot, PaneChromeVm, PaneSplitVm, PeekHelperVm,
    PeekSnapshotVm, PeekTerminalVm, SpaceSummaryVm, StageDividerRectVm, StagePaneRectVm,
    TabSummaryVm, UndoToastVm, WorktreeEntryVm, WorktreePickerVm,
};
use sigo_types::id::{CoreId, EnvironmentId, PaneId, SpaceId, TerminalId};
use std::collections::BTreeMap;
#[cfg(test)]
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::Duration;

use sigo_layout_client::{AgentState, LayoutClient, LayoutSceneView, StageSize, ThemeMode};
#[cfg(target_os = "macos")]
use sigo_layout_client::{
    DividerDragSession, SolvedLayoutGeometry, SplitNode, solve_layout_geometry_with_overrides,
};
use tokio::sync::watch;

#[cfg(target_os = "macos")]
use crate::appkit::pane::viewport::PaneViewport;
use crate::runtime::RuntimeSpawner;
use crate::state::ShellError;
use crate::workbench::{ConnectedCoreHandle, WorkbenchManager};
#[cfg(test)]
use sigo_shell_client::pane_to_close;
use sigo_shell_client::{LayoutActionError, LayoutEffect, PaneAttention, terminal_launch};
pub use sigo_shell_client::{LayoutShellIntent, LayoutTarget};

/// Reserved mounted pane ID for the active Terminal Peek overlay.
pub use sigo_shell_client::inbox_actions::PEEK_PANE_ID;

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
mod follow;
mod geometry;
mod history;
mod initial;
mod input;
mod projection;
mod reconcile;
#[cfg(test)]
use history::{FileClosedHistoryStore, load_last_spaces, save_last_space};
mod file_actions;
mod pane_resize;
mod row_actions;
mod targets;
mod worktree_picker;

pub use closing::CloseQuestionVm;
pub use pane_resize::{PaneResizeDividerVm, PaneResizeVm};
pub use row_actions::WorktreeStateVm;

pub(crate) use targets::refusal;

const CLOSED_HISTORY_FILE: &str = "closed-history.json";
const CLOSED_HISTORY_VERSION: u32 = 2;
const LAST_SPACES_FILE: &str = "last-spaces.json";
const INPUT_REFUSED: &str =
    "Your last input was not sent. Too much was waiting for control of the terminal. Try again.";
const METADATA_COALESCE_INTERVAL: Duration = Duration::from_millis(50);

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

    pub(super) fn current_stage_size(&self) -> StageSize {
        self.inner.sessions.stage()
    }

    pub(super) fn set_stage_size_internal(&self, width: f64, height: f64) -> bool {
        self.inner.sessions.resize(StageSize::new(width, height))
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
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bindings::labels::ResolvedScheme;
    use crate::state::ShellStore;
    use sigo_environment_client::{AgentAvailabilityInfo, AgentPresetAvailabilityInfo};
    use sigo_layout_client::{ClosedHistoryStore, SplitDirection};
    use sigo_types::id::TabId;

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
