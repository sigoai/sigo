//! Native Scratch adapters for the session owner in sigo-scratch-client.

use crate::bindings::computer::snapshot::HostService;
pub use crate::bindings::scratch::snapshot::{OpenAsPaneOutcome, ScratchSnapshot};
use crate::bindings::scratch::snapshot::{ScratchPhase, ScratchPlacement};
use crate::daemon_supervisor::{ComputerController, ComputerSnapshot};
use crate::layout::{LayoutController, LayoutShellIntent};
use crate::runtime::{RuntimeSpawner, ShellRuntime};
use crate::state::{ShellError, SplitPlacementFailure};
use crate::web_surface::{WebSurfaceController, WebSurfacePresentation};
use crate::workbench::{ConnectedCoreHandle, WorkbenchManager};
use nsh_core::prelude::PropEnum;
use sigo_command_client::{Command as ShortcutCommand, Controller as Commands};
use sigo_environment_client::{EnvironmentClient, EnvironmentStreamEvent};
use sigo_layout_client::{LayoutSceneView, SplitDirection};
use sigo_scratch_client::{
    Action, Computer, Connection, Controller, Error, FocusAction, FocusReturn, Placement,
    PlacementFailure, Port, ScratchSnapshot as Snapshot,
};
pub use sigo_scratch_client::{
    GuardedPasteOutcome, SCRATCH_PANE_ID, is_scratch_pane_id, owns_scratch_focus,
};
use sigo_terminal_client::{ClipboardPayload, PasteOutcome, TerminalPane};
use sigo_types::{
    BoxFuture,
    id::{EnvironmentId, PaneId, TerminalId},
};
use std::sync::{Arc, OnceLock, RwLock};
use tokio::sync::watch;

impl From<Error> for ShellError {
    fn from(error: Error) -> Self {
        match error {
            Error::Workbench(message) => Self::Workbench(message),
            Error::InvalidIntent(message) => Self::InvalidIntent(message),
            Error::PaneNotFound(pane) => Self::PaneNotFound(pane),
            Error::Busy | Error::Stopped | Error::Desktop(_) => Self::Notice(error.to_string()),
        }
    }
}

#[derive(Clone)]
pub struct ScratchController {
    pub(crate) owner: Controller,
    port: Arc<NativePort>,
}

#[derive(Clone)]
struct NativePort {
    workbench: WorkbenchManager,
    layout: LayoutController,
    shortcuts: Commands,
    web_surface: WebSurfaceController,
    spawner: RuntimeSpawner,
}

impl ScratchController {
    #[must_use]
    pub fn new(
        workbench: WorkbenchManager,
        layout: LayoutController,
        shortcuts: Commands,
        web_surface: WebSurfaceController,
        spawner: RuntimeSpawner,
    ) -> Self {
        let port = Arc::new(NativePort {
            workbench,
            layout,
            shortcuts,
            web_surface,
            spawner,
        });
        let client_port: Arc<NativePort> = Arc::clone(&port);
        let (owner, run) = Controller::new(
            client_port,
            &crate::shortcuts::resolve_data_dir(),
            port.spawner.shutdown_token(),
        );
        port.spawner.spawn_tracked(run);
        Self { owner, port }
    }

    #[must_use]
    pub fn snapshot(&self) -> ScratchSnapshot {
        self.owner.snapshot().into()
    }

    pub fn subscribe(&self) -> watch::Receiver<Snapshot> {
        self.owner.subscribe()
    }

    pub async fn act(&self, action: Action) -> Result<ScratchSnapshot, ShellError> {
        Ok(self.owner.act(action).await?.into())
    }

    pub async fn toggle(&self) -> Result<ScratchSnapshot, ShellError> {
        self.act(Action::Toggle).await
    }

    pub async fn toggle_zoom(&self) -> Result<ScratchSnapshot, ShellError> {
        self.act(Action::ToggleZoom).await
    }

    pub async fn set_search_open(&self, open: bool) -> Result<ScratchSnapshot, ShellError> {
        self.act(Action::SetSearchOpen(open)).await
    }

    pub async fn close(&self) -> Result<ScratchSnapshot, ShellError> {
        self.act(Action::Close).await
    }

    pub async fn open_as_pane(&self) -> Result<OpenAsPaneOutcome, ShellError> {
        Ok(self.owner.open_as_pane().await?.into())
    }

    pub async fn toggle_and_wait(&self) -> Result<ScratchSnapshot, ShellError> {
        self.open_and_wait(Action::Toggle).await
    }

    pub(crate) async fn open_and_wait(
        &self,
        action: Action,
    ) -> Result<ScratchSnapshot, ShellError> {
        let initial = self.act(action).await?;
        if initial.phase == ScratchPhase::Opening {
            return Ok(self.owner.wait_for_settled(initial.generation).await.into());
        }
        Ok(initial)
    }

    pub async fn observe_environment_event(
        &self,
        env: &EnvironmentClient,
        event: &EnvironmentStreamEvent,
    ) {
        if let Some(environment_id) = env.snapshot().environment_id {
            self.owner.event(environment_id, event.clone()).await;
        }
    }

    async fn on_connectivity_changed(
        &self,
        computer: &ComputerSnapshot,
        connection: Option<ConnectedCoreHandle>,
    ) {
        let computer = Computer {
            input_allowed: computer.input_allowed,
            offline: computer.service == HostService::TurnedOff,
            core_phase: computer.core_phase.js_name().to_owned(),
        };
        self.owner
            .connection(computer, connection.map(connection_info))
            .await;
    }

    /// Starts layout-scene and connectivity watchers (root retain/switch, core loss/recovery).
    pub fn start_watchers(&self, runtime: &ShellRuntime, computer: &ComputerController) {
        let shortcuts = self.port.shortcuts.clone();
        let mut menu = self.subscribe();
        let menu_shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            let mut previous = None;
            loop {
                let current = {
                    let snapshot = menu.borrow_and_update();
                    (
                        snapshot.open,
                        snapshot.availability.can_open,
                        snapshot.availability.foreground_busy,
                    )
                };
                if previous != Some(current) {
                    previous = Some(current);
                    if let Err(error) = shortcuts
                        .apply(ShortcutCommand::ScratchMenu {
                            open: current.0,
                            can_open: current.1,
                            foreground_busy: current.2,
                        })
                        .await
                    {
                        tracing::warn!(%error, "failed to publish Scratch menu state");
                    }
                }
                tokio::select! {
                    () = menu_shutdown.cancelled() => break,
                    changed = menu.changed() => if changed.is_err() { break; }
                }
            }
        });
        let scene_this = self.clone();
        let mut scene_rx = self.port.layout.subscribe_scene();
        let scene_shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            let initial = scene_rx.borrow_and_update().clone();
            if let Some(scene) = initial {
                scene_this.owner.scene(scene).await;
            }
            loop {
                tokio::select! {
                    () = scene_shutdown.cancelled() => break,
                    res = scene_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                        let scene = scene_rx.borrow_and_update().clone();
                        if let Some(scene) = scene {
                            scene_this.owner.scene(scene).await;
                        }
                    }
                }
            }
        });

        let this = self.clone();
        let mut core_rx = self.port.workbench.subscribe_connected_core();
        let mut computer_rx = computer.subscribe();
        let shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            let initial_computer = computer_rx.borrow_and_update().clone().into();
            let initial_core = core_rx.borrow_and_update().clone();
            this.on_connectivity_changed(&initial_computer, initial_core)
                .await;
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    res = core_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                        let core_handle = core_rx.borrow_and_update().clone();
                        let comp = computer_rx.borrow().clone().into();
                        this.on_connectivity_changed(&comp, core_handle).await;
                    }
                    res = computer_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                        let comp = computer_rx.borrow_and_update().clone().into();
                        let core_handle = core_rx.borrow().clone();
                        this.on_connectivity_changed(&comp, core_handle).await;
                    }
                }
            }
        });
    }

    /// Triggers `Open as pane` from the native `Cmd+Enter` shortcut while Scratch owns focus.
    #[cfg(target_os = "macos")]
    pub(crate) fn request_open_as_pane_from_shortcut(&self) {
        let snap = self.snapshot();
        if !snap.open
            || snap.phase != ScratchPhase::Ready
            || snap.placement == ScratchPlacement::Placing
            || !owns_scratch_focus(&snap.focus_target)
        {
            return;
        }
        let this = self.clone();
        self.port.spawner.spawn_tracked(async move {
            let _ = this.open_as_pane().await;
        });
    }

    #[cfg(target_os = "macos")]
    fn capture_target(
        &self,
        source_pane_id: Option<&PaneId>,
    ) -> Option<sigo_scratch_client::CaptureTarget> {
        let snap = self.snapshot();
        if !snap.open {
            return None;
        }
        let claim = match snap.phase {
            ScratchPhase::Opening => true,
            ScratchPhase::Ready => {
                snap.focus_target == "scratch-input" && source_pane_id != snap.pane_id.as_ref()
            }
            ScratchPhase::Error | ScratchPhase::CoreLost => snap.focus_target == "scratch-input",
            _ => false,
        };
        claim.then_some(sigo_scratch_client::CaptureTarget {
            generation: snap.generation,
            paste_generation: snap.paste_generation,
        })
    }

    #[cfg(target_os = "macos")]
    fn handle_native_text(&self, source_pane_id: Option<&PaneId>, text: &str) -> bool {
        let Some(target) = self.capture_target(source_pane_id) else {
            return false;
        };
        let _ = self.owner.native_input(target, text.to_owned());
        true
    }
}

fn connection_info(handle: ConnectedCoreHandle) -> Connection {
    Connection {
        env: handle.env,
        environment_id: handle.environment_id,
        core_id: handle.core_id,
        epoch: handle.epoch,
    }
}

impl Port for NativePort {
    fn connection(&self) -> Option<Connection> {
        self.workbench.connected_core().map(connection_info)
    }

    fn environment_id(&self) -> Option<EnvironmentId> {
        self.connection()
            .map(|handle| handle.environment_id)
            .or_else(|| {
                self.workbench
                    .store_snapshot()
                    .ok()?
                    .connection
                    .environment_id
                    .into_option()
            })
    }

    fn scene(&self) -> Option<LayoutSceneView> {
        self.layout.current_scene()
    }

    fn page_in_front(&self) -> bool {
        self.web_surface.snapshot().presentation == WebSurfacePresentation::Page
    }

    fn return_focus(&self) -> Option<FocusReturn> {
        let web = self.web_surface.snapshot();
        match web.presentation {
            WebSurfacePresentation::Page => {
                return Some(FocusReturn::Web {
                    tab_id: web.active_tab_id.into_option(),
                    route: web.active_route,
                });
            }
            WebSurfacePresentation::Peek => {
                return Some(FocusReturn::Web {
                    tab_id: web.peek_tab_id.into_option(),
                    route: web.peek_route,
                });
            }
            WebSurfacePresentation::Workbench => {}
        }
        let pane_id = self.layout.snapshot().focused_pane_id.into_option()?;
        Some(FocusReturn::Pane { pane_id })
    }

    fn suspend_web_focus(&self) {
        self.web_surface.suspend_web_focus_for_native();
    }

    fn focus(&self, action: FocusAction, state: watch::Receiver<Snapshot>) {
        match action {
            FocusAction::Capture(generation) => {
                #[cfg(target_os = "macos")]
                let _ = crate::appkit::pane::focus_scratch_capture_if_current(generation);
                #[cfg(not(target_os = "macos"))]
                let _ = generation;
            }
            FocusAction::FocusPane(generation, pane) => {
                let token = self.web_surface.begin_focus_generation();
                let web = self.web_surface.clone();
                self.spawner.spawn_tracked(async move {
                    if state.borrow().generation == generation {
                        let _ = web.focus_pane_guarded(token, Some(pane)).await;
                    }
                });
            }
            FocusAction::Restore(generation, restore) => {
                self.restore_focus(generation, restore, state);
            }
            FocusAction::ReturnToWorkbench => {
                let token = self.web_surface.begin_focus_generation();
                self.web_surface.emit_web_focus_state_guarded(true, token);
            }
        }
    }

    fn active_pane(&self) -> Option<PaneId> {
        self.valid_or_focused_pane(None).or_else(|| {
            self.workbench
                .store_snapshot()
                .ok()?
                .panes
                .first()
                .map(|pane| pane.pane_id.as_ref().clone())
        })
    }

    fn visible_overlays(&self) -> Vec<PaneId> {
        self.workbench
            .store_snapshot()
            .map(|snapshot| {
                snapshot
                    .panes
                    .into_iter()
                    .filter(|pane| pane.visible && is_scratch_pane_id(pane.pane_id.as_ref()))
                    .map(|pane| pane.pane_id.into_inner())
                    .collect()
            })
            .unwrap_or_default()
    }

    fn terminal(&self, pane: &PaneId) -> Option<Arc<TerminalPane>> {
        self.workbench.terminal_pane(pane)
    }

    fn show_overlay(&self, pane: &PaneId) {
        let _ = self.workbench.set_pane_visibility_quiet(pane, true);
        self.workbench.focus_pane_if_present(pane);
        self.workbench.attend_pane(pane);
    }

    fn hide_overlay(&self, pane: &PaneId) {
        let _ = self.workbench.set_pane_visibility_quiet(pane, false);
    }

    fn unmount(&self, pane: &PaneId) {
        self.workbench.unmount_pane_if_present(pane);
    }

    fn sync(&self) {
        let _ = self.workbench.sync_snapshot();
    }

    fn mount(&self, pane: PaneId, terminal: TerminalId) -> BoxFuture<'static, Result<(), Error>> {
        let workbench = self.workbench.clone();
        Box::pin(async move {
            workbench
                .mount_overlay_pane(pane, terminal, false)
                .await
                .map_err(|error| Error::Desktop(Box::new(error)))
        })
    }

    fn split(
        &self,
        placement: &Placement,
        terminal_id: TerminalId,
        title: String,
    ) -> BoxFuture<'static, Result<PaneId, PlacementFailure>> {
        let layout = self.layout.clone();
        let intent = LayoutShellIntent::SplitPane {
            space_id: Some(placement.space_id.clone()),
            tab_id: Some(placement.tab_id.clone()),
            pane_id: Some(placement.pane_id.clone()),
            terminal: terminal_id.clone(),
            direction: SplitDirection::Right,
            title: Some(title),
        };
        Box::pin(async move {
            let updated = layout
                .dispatch_intent_async(intent)
                .await
                .map_err(|error| placement_failure(&error))?;
            let new_pane = updated
                .focused_pane_id
                .into_option()
                .filter(|id| {
                    !is_scratch_pane_id(id)
                        && updated.panes.iter().any(|p| {
                            p.pane_id.as_ref() == id && p.terminal_id.as_ref() == Some(&terminal_id)
                        })
                })
                .or_else(|| {
                    updated
                        .panes
                        .iter()
                        .find(|p| {
                            !is_scratch_pane_id(p.pane_id.as_ref())
                                && p.terminal_id.as_ref() == Some(&terminal_id)
                        })
                        .map(|p| p.pane_id.as_ref().clone())
                });
            new_pane.ok_or(PlacementFailure::PaneMissing)
        })
    }

    fn reveal(
        &self,
        placement: Placement,
        pane_id: PaneId,
        token: u64,
        current: watch::Receiver<u64>,
    ) -> BoxFuture<'static, ()> {
        let layout = self.layout.clone();
        let web = self.web_surface.clone();
        Box::pin(async move {
            let is_current = || *current.borrow() == token;
            if !is_current() {
                return;
            }
            let space_id = &placement.space_id;
            let tab_id = &placement.tab_id;
            let focus_token = web.begin_focus_generation();
            if web.snapshot().presentation != WebSurfacePresentation::Workbench {
                web.hide();
            }
            let snap = layout.snapshot();
            if snap.active_space_id.as_ref() != Some(space_id) && is_current() {
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::SelectSpace {
                        target: None,
                        space_id: space_id.to_owned(),
                    })
                    .await;
            }
            let snap = layout.snapshot();
            if snap.active_tab_id.as_ref() != Some(tab_id) && is_current() {
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::SelectTab {
                        space_id: Some(space_id.to_owned()),
                        tab_id: tab_id.to_owned(),
                        restored: false,
                    })
                    .await;
            }
            if is_current() {
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::FocusPane {
                        pane_id: pane_id.clone(),
                    })
                    .await;
            }
            if is_current() {
                let _ = web
                    .focus_pane_guarded(focus_token, Some(pane_id.clone()))
                    .await;
                web.emit_web_focus_state_guarded(true, focus_token);
            }
        })
    }

    fn clipboard(&self) -> ClipboardPayload {
        self.workbench.interactions().read_clipboard()
    }

    fn paste(&self, pane: &TerminalPane, text: Option<String>) -> Result<PasteOutcome, Error> {
        if let Some(text) = text {
            self.workbench
                .interactions()
                .set_test_clipboard(ClipboardPayload::Text(text));
        }
        self.workbench
            .paste_into_pane(pane)
            .map_err(|error| Error::Desktop(Box::new(error)))
    }
}

impl NativePort {
    fn restore_focus(
        &self,
        hide_generation: u64,
        restore: FocusReturn,
        state: watch::Receiver<Snapshot>,
    ) {
        let focus_token = self.web_surface.begin_focus_generation();
        let this = self.clone();
        self.spawner.spawn_tracked(async move {
            if state.borrow().generation != hide_generation {
                return;
            }
            match restore {
                FocusReturn::Web { tab_id, route } => {
                    let ws = this.web_surface.snapshot();
                    let shown = match ws.presentation {
                        WebSurfacePresentation::Page => Some((ws.active_tab_id, ws.active_route)),
                        WebSurfacePresentation::Peek => Some((ws.peek_tab_id, ws.peek_route)),
                        WebSurfacePresentation::Workbench => None,
                    };
                    if let Some((active_id, active_route)) = shown {
                        let same_page = active_id.into_option() == tab_id
                            && (route.is_empty() || active_route == route);
                        let _ = this
                            .web_surface
                            .focus_web_guarded(focus_token, same_page)
                            .await;
                    } else {
                        let target = this.valid_or_focused_pane(None);
                        let _ = this
                            .web_surface
                            .focus_pane_guarded(focus_token, target)
                            .await;
                        this.web_surface
                            .emit_web_focus_state_guarded(true, focus_token);
                    }
                }
                FocusReturn::Pane { pane_id } => {
                    let ws = this.web_surface.snapshot();
                    if ws.presentation == WebSurfacePresentation::Workbench {
                        let target = this.valid_or_focused_pane(Some(pane_id));
                        let _ = this
                            .web_surface
                            .focus_pane_guarded(focus_token, target)
                            .await;
                        this.web_surface
                            .emit_web_focus_state_guarded(true, focus_token);
                    } else if ws.presentation.shows_web() {
                        // The user moved to a Workspace page while Scratch was open: hide returns
                        // focus to the current page, not the old Workbench pane.
                        let _ = this.web_surface.focus_web_guarded(focus_token, false).await;
                    }
                }
            }
        });
    }

    fn valid_or_focused_pane(&self, candidate: Option<PaneId>) -> Option<PaneId> {
        if let Some(scene) = self.layout.current_scene() {
            if let Some(candidate) = candidate.as_ref()
                && scene.model.locate_pane(candidate).is_some()
            {
                return Some(candidate.to_owned());
            }
            return scene.focused_pane_id;
        }
        candidate.or_else(|| self.layout.snapshot().focused_pane_id.into_option())
    }
}

fn placement_failure(error: &ShellError) -> PlacementFailure {
    match error {
        ShellError::SplitPlacement {
            kind: SplitPlacementFailure::TargetChanged,
            ..
        } => PlacementFailure::TargetChanged,
        ShellError::SplitPlacement {
            kind: SplitPlacementFailure::OutcomeUnconfirmed,
            ..
        } => PlacementFailure::Unconfirmed,
        _ => PlacementFailure::Rejected,
    }
}

// ---------------------------------------------------------------------------
// Native AppKit input capture hooks (`SIGO-1189` input isolation)
// ---------------------------------------------------------------------------

static GLOBAL_CAPTURE: OnceLock<RwLock<Option<ScratchController>>> = OnceLock::new();

fn capture_cell() -> &'static RwLock<Option<ScratchController>> {
    GLOBAL_CAPTURE.get_or_init(|| RwLock::new(None))
}

/// Installs the process-wide Scratch controller for native AppKit input capture.
pub(crate) fn install_global_capture(controller: ScratchController) {
    if let Ok(mut guard) = capture_cell().write() {
        *guard = Some(controller);
    }
}

#[cfg(target_os = "macos")]
fn global_capture() -> Option<ScratchController> {
    capture_cell().read().ok().and_then(|guard| guard.clone())
}

/// Returns whether keys/paste from `source_pane_id` (`None` for capture/web) are currently
/// aimed at Scratch and must not reach the previously focused pane or editor.
#[cfg(target_os = "macos")]
pub(crate) fn capture_should_claim(source_pane_id: Option<&PaneId>) -> bool {
    global_capture().is_some_and(|c| c.capture_target(source_pane_id).is_some())
}

/// Returns whether `generation` is still the active open Scratch or Space-chooser generation for
/// capture handoff.
#[cfg(target_os = "macos")]
pub(crate) fn capture_generation_current(generation: u64) -> bool {
    global_capture().is_some_and(|controller| {
        let snap = controller.snapshot();
        snap.generation == generation && (snap.open || snap.phase == ScratchPhase::NeedsSpace)
    })
}

/// Routes typed text or a CJK IME commit into Scratch while gated/opening (`SIGO-1189`).
#[cfg(target_os = "macos")]
pub(crate) fn capture_text(source_pane_id: Option<&PaneId>, text: &str) -> bool {
    global_capture().is_some_and(|c| c.handle_native_text(source_pane_id, text))
}

/// Routes paste into Scratch while `opening`/ready instead of pasting into the old pane.
#[cfg(target_os = "macos")]
pub(crate) fn capture_paste(source_pane_id: Option<&PaneId>) -> bool {
    let Some(controller) = global_capture() else {
        return false;
    };
    let Some(target) = controller.capture_target(source_pane_id) else {
        return false;
    };
    let owner = controller.owner.clone();
    controller.port.spawner.spawn_tracked(async move {
        let _ = owner.paste(Some(target)).await;
    });
    true
}

/// Returns whether a mounted Scratch overlay pane currently owns logical focus and should become
/// the AppKit first responder even though the underlying layout pane stays selected.
#[cfg(target_os = "macos")]
pub(crate) fn scratch_pane_should_focus(pane_id: &PaneId) -> bool {
    if !is_scratch_pane_id(pane_id) {
        return false;
    }
    global_capture().is_some_and(|c| {
        let snap = c.snapshot();
        snap.open && snap.phase == ScratchPhase::Ready && owns_scratch_focus(&snap.focus_target)
    })
}

/// Returns whether `Cmd+Enter` while Scratch owns focus should trigger `Open as pane`.
#[cfg(target_os = "macos")]
pub(crate) fn capture_should_open_as_pane(source_pane_id: Option<&PaneId>) -> bool {
    if source_pane_id.is_some_and(|id| !is_scratch_pane_id(id)) {
        return false;
    }
    global_capture().is_some_and(|c| {
        let snap = c.snapshot();
        snap.open
            && snap.phase == ScratchPhase::Ready
            && snap.placement == ScratchPlacement::Idle
            && owns_scratch_focus(&snap.focus_target)
    })
}

/// Starts `Open as pane` from the native shortcut path; errors remain on the sheet snapshot.
#[cfg(target_os = "macos")]
pub(crate) fn capture_open_as_pane() {
    if let Some(controller) = global_capture() {
        controller.request_open_as_pane_from_shortcut();
    }
}
