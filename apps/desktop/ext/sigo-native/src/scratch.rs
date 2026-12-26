//! Native Scratch terminal sheet model and controller (`Decision 0113`, `DP-091`, `DP-112`,
//! `SIGO-1189`).
//!
//! Ownership:
//! - Host (`sigo-workbench`) resolves the canonical Files root and finds/creates/reuses one
//!   Scratch terminal per `(core_id, root)` across trusted devices.
//! - `herdr-core` owns terminal sessions, PTYs, labels, and lifecycle.
//! - This module owns the desktop sheet intent, phases, generations, per-root session cache,
//!   focus handoff, input gating, geometry contract, shell-exit observation, and `Open as pane`.
//!
//! Every open, hide, root switch, core loss, retry, and placement attempt advances a generation
//! so stale async results can never reopen the sheet, move focus, or route input to an old target.

use crate::binding_id::OptionalJsId;
use crate::bindings::scratch::snapshot::ScratchPhase;
pub use crate::bindings::scratch::snapshot::{OpenAsPaneOutcome, ScratchSnapshot};
use crate::numeric::f32_from_u32;
use sigo_types::id::{CoreId, EnvironmentId, PaneId, SpaceId, TabId, TerminalId};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sigo_environment_client::{
    EnvironmentClient, EnvironmentStreamEvent, ScratchSummonTarget, ScratchTerminalInfo,
};
use sigo_layout_client::{LayoutSceneView, SplitDirection};
use tokio::sync::watch;

use crate::bindings::computer::snapshot::HostService;
use crate::daemon_supervisor::{ComputerController, ComputerSnapshot};
use crate::files_root::{
    FilesRootTarget, FilesRootTargetKind, resolve_files_root_target, resolve_target_from_scene,
    target_root_hint, workspace_space_target,
};
use crate::layout::{LayoutController, LayoutShellIntent};
use crate::runtime::{RuntimeSpawner, ShellRuntime};
use crate::shortcuts::ShortcutsController;
use crate::state::{ShellError, SplitPlacementFailure};
use crate::terminal_interactions::{ClipboardPayload, PasteOutcome};
use crate::web_surface::{WebSurfaceController, WebSurfacePresentation};
use crate::workbench::{ConnectedCoreHandle, WorkbenchManager};
use sigo_scratch_client::{
    CompleteOpen, FocusReturn, PendingHeldPaste, Phase, PlacementPhase, SCRATCH_SHEET_FILE,
    ScratchCore, ScratchSession, ShellExitOutcome, is_paste_enabled_for_focus, load_sheet_height,
    save_sheet_height,
};
pub use sigo_scratch_client::{SCRATCH_PANE_ID, is_scratch_pane_id, owns_scratch_focus, scratch_pane_id_for_root};
/// Outcome of a focus-guarded paste attempt (`DP-091`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuardedPasteOutcome {
    pub target: String,
    pub status: String,
    pub bytes_sent: usize,
    pub generation_at_start: u64,
    pub generation_at_commit: u64,
    pub paste: Option<PasteOutcome>,
}

impl OpenAsPaneOutcome {
    fn failure(
        space_id: Option<&SpaceId>,
        tab_id: Option<&TabId>,
        terminal_id: Option<&TerminalId>,
        error: String,
    ) -> Self {
        Self {
            ok: false,
            space_id: space_id.cloned().into(),
            tab_id: tab_id.cloned().into(),
            pane_id: OptionalJsId::default(),
            terminal_id: terminal_id.cloned().into(),
            error,
            recovery_action: String::from("retry_open_as_pane"),
        }
    }
}
struct ScratchInner {
    core: ScratchCore,
    last_menu_state: (bool, bool, bool),
    pending_space_picker_focus: Option<(u64, FocusReturn)>,
}

/// Thread-safe controller managing the Scratch sheet, per-root session cache, input guards, and
/// stale request invalidation (`DP-091`, `DP-112`, `SIGO-1189`).
#[derive(Clone)]
pub struct ScratchController {
    inner: Arc<Mutex<ScratchInner>>,
    workbench: WorkbenchManager,
    layout: LayoutController,
    shortcuts: ShortcutsController,
    web_surface: WebSurfaceController,
    spawner: RuntimeSpawner,
    snapshot_tx: watch::Sender<ScratchSnapshot>,
    sheet_store_path: PathBuf,
}

impl ScratchController {
    #[must_use]
    pub fn new(
        workbench: WorkbenchManager,
        layout: LayoutController,
        shortcuts: ShortcutsController,
        web_surface: WebSurfaceController,
        spawner: RuntimeSpawner,
    ) -> Self {
        let sheet_store_path = crate::shortcuts::resolve_data_dir().join(SCRATCH_SHEET_FILE);
        let mut core = ScratchCore::default();
        if let Some(height) = load_sheet_height(&sheet_store_path) {
            core.height_px = height;
            core.geometry.height_user_set = true;
            core.recompute_geometry();
        }
        let initial = ScratchSnapshot::from(core.snapshot());
        let last_menu_state = (initial.open, initial.can_open, initial.foreground_busy);
        let (snapshot_tx, _) = watch::channel(initial);
        Self {
            inner: Arc::new(Mutex::new(ScratchInner {
                core,
                last_menu_state,
                pending_space_picker_focus: None,
            })),
            workbench,
            layout,
            shortcuts,
            web_surface,
            spawner,
            snapshot_tx,
            sheet_store_path,
        }
    }

    #[must_use]
    pub fn snapshot(&self) -> ScratchSnapshot {
        self.snapshot_tx.borrow().clone()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<ScratchSnapshot> {
        self.snapshot_tx.subscribe()
    }

    fn connected(&self) -> Option<ConnectedCoreHandle> {
        self.workbench.connected_core()
    }

    fn environment_id(&self) -> Option<EnvironmentId> {
        self.connected()
            .map(|handle| handle.environment_id)
            .or_else(|| {
                self.workbench
                    .store_snapshot()
                    .ok()
                    .and_then(|snapshot| snapshot.environment_id.into_option())
            })
    }

    fn return_focus_now(&self) -> Option<FocusReturn> {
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

    fn resolve_target(&self, core_retained: Option<&FilesRootTarget>) -> Option<FilesRootTarget> {
        let web = self.web_surface.snapshot();
        if web.presentation == WebSurfacePresentation::Page {
            let connected = self.connected();
            let environment_id = self.environment_id();
            if let (Some(core), Some(retained)) = (connected, core_retained)
                && Some(&retained.environment_id) == environment_id.as_ref()
                && retained.core_id == core.core_id
            {
                let mut target = retained.clone();
                target.source = String::from("retained");
                return Some(target);
            }
        }
        resolve_files_root_target(&self.workbench, &self.layout, core_retained)
    }

    /// Returns a target copy carrying a locally derivable canonical root hint when possible.
    fn target_with_local_root_hint(
        &self,
        mut target: FilesRootTarget,
        scene: Option<&LayoutSceneView>,
    ) -> FilesRootTarget {
        if target.root_path_hint.trim().is_empty() {
            let hint = self.inner.lock().map_or(None, |guard| {
                target_root_hint(&target, scene, &guard.core.terminal_cwds)
            });
            if let Some(hint) = hint {
                target.root_path_hint = hint;
            }
        }
        target
    }

    /// Looks up a live cached session for `target` by exact target key or canonical root, so the
    /// same root reopened from another surface (terminal, file, empty tab/Space, retained root)
    /// reuses the retained session without a Host summon.
    fn cached_session_for_target(
        &self,
        target: &FilesRootTarget,
        scene: Option<&LayoutSceneView>,
    ) -> Option<ScratchSession> {
        let lookup = self.target_with_local_root_hint(target.clone(), scene);
        let guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.core.find_session_for_target(&lookup)
    }

    fn commit<R>(&self, f: impl FnOnce(&mut ScratchInner) -> R) -> (R, ScratchSnapshot) {
        let mut publish = None;
        let mut menu_state = None;
        let (result, snap) = {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let before = guard.core.snapshot();
            let result = f(&mut guard);
            let after = guard.core.snapshot();
            if after != before {
                publish = Some(ScratchSnapshot::from(after.clone()));
                let state = (
                    after.open,
                    after.availability.can_open,
                    after.availability.foreground_busy,
                );
                if state != guard.last_menu_state {
                    guard.last_menu_state = state;
                    menu_state = Some(state);
                }
            }
            (result, after.into())
        };
        if let Some(snap) = publish {
            let _ = self.snapshot_tx.send_replace(snap);
        }
        if let Some((open, can_open, foreground_busy)) = menu_state {
            self.shortcuts
                .set_scratch_menu_state(open, can_open, foreground_busy);
        }
        (result, snap)
    }

    fn update_core<R>(&self, f: impl FnOnce(&mut ScratchCore) -> R) -> (R, ScratchSnapshot) {
        self.commit(|inner| f(&mut inner.core))
    }

    /// Requests opening or hiding Scratch; returns immediately with the visible phase (`opening`
    /// or `ready`/`hidden`) without awaiting Host resolution (`Decision 0113`, `SIGO-1189`).
    pub fn toggle(&self) -> Result<ScratchSnapshot, ShellError> {
        let snap = self.snapshot();
        if snap.open || snap.needs_space {
            return Ok(self.close());
        }
        self.open()
    }

    /// Opens Scratch synchronously for the current Files root. Warm reopen reuses the cached live
    /// session without a Host summon; cold open shows the preparing sheet immediately.
    pub fn open(&self) -> Result<ScratchSnapshot, ShellError> {
        self.request_open(None, false)
    }

    fn request_open(
        &self,
        forced_target: Option<FilesRootTarget>,
        root_switch: bool,
    ) -> Result<ScratchSnapshot, ShellError> {
        let connected = self
            .connected()
            .ok_or_else(|| ShellError::Workbench(String::from("local core is not connected")))?;
        let environment_id = connected.environment_id.clone();
        let core_id = connected.core_id.clone();
        let return_focus = if root_switch {
            None
        } else {
            self.return_focus_now()
        };
        let retained = self
            .inner
            .lock()
            .map_or(None, |guard| guard.core.retained_target.clone());
        let target = match forced_target {
            Some(target) => Some(target),
            None => self.resolve_target(retained.as_ref()),
        };
        let Some(target) = target else {
            self.web_surface.suspend_web_focus_for_native();
            let ((), snap) = self.update_core(|core| {
                core.apply_connectivity(
                    "",
                    Some(&environment_id),
                    Some(&core_id),
                    connected.epoch,
                    true,
                    "connected",
                    false,
                );
                core.refresh_root_available(None);
                core.begin_needs_space(return_focus);
            });
            self.capture_focus_from_web(snap.generation);
            return Ok(snap);
        };

        let scene = self.layout.current_scene();
        // Warm reopen check: cached session for this target (or its canonical root) whose mounted
        // pane still matches.
        let cached = self.cached_session_for_target(&target, scene.as_ref());
        let valid_cached = cached.and_then(|session| {
            let mounted_matches = self
                .workbench
                .terminal_pane(&session.pane_id)
                .is_some_and(|pane| pane.view_model().terminal_id == session.terminal_id);
            if mounted_matches && session.terminal_live {
                Some(session)
            } else {
                let _ = self.update_core(|core| {
                    let key = session.key();
                    core.remove_session(&key);
                });
                None
            }
        });

        let (_, snap) = self.update_core(|core| {
            core.apply_connectivity(
                "",
                Some(&environment_id),
                Some(&core_id),
                connected.epoch,
                true,
                "connected",
                true,
            );
            core.start_open(
                Some(target.clone()),
                valid_cached,
                return_focus,
                root_switch,
            )
        });
        if snap.phase == ScratchPhase::Ready {
            let session = {
                let guard = self
                    .inner
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                guard.core.find_session_for_target(&target)
            };
            let _ = self.web_surface.suspend_web_focus_for_native();
            self.capture_focus_from_web(snap.generation);
            if let Some(session) = session {
                self.show_warm_session(snap.generation, &session);
            }
            return Ok(self.snapshot());
        }
        if snap.phase == ScratchPhase::Opening {
            let generation = snap.generation;
            let _ = self.web_surface.suspend_web_focus_for_native();
            self.capture_focus_from_web(generation);
            self.spawn_summon(generation, target, connected, environment_id, core_id);
            return Ok(self.snapshot());
        }
        Ok(snap)
    }

    fn show_warm_session(&self, generation: u64, session: &ScratchSession) {
        for pane_id in self.visible_scratch_panes_except(&session.pane_id) {
            let _ = self.workbench.set_pane_visibility_quiet(&pane_id, false);
        }
        let _ = self
            .workbench
            .set_pane_visibility_quiet(&session.pane_id, true);
        self.workbench.focus_pane_if_present(&session.pane_id);
        self.workbench.attend_pane(&session.pane_id);
        self.focus_scratch_guarded(generation, &session.pane_id);
        let _ = self.workbench.sync_snapshot();
    }

    fn visible_scratch_panes_except(&self, keep: &PaneId) -> Vec<PaneId> {
        self.workbench
            .store_snapshot()
            .map(|s| {
                s.panes
                    .into_iter()
                    .filter(|p| {
                        p.visible
                            && p.pane_id.as_ref() != keep
                            && is_scratch_pane_id(p.pane_id.as_ref())
                    })
                    .map(|p| p.pane_id.into_inner())
                    .collect()
            })
            .unwrap_or_default()
    }

    fn spawn_summon(
        &self,
        generation: u64,
        target: FilesRootTarget,
        connected: ConnectedCoreHandle,
        environment_id: EnvironmentId,
        core_id: CoreId,
    ) {
        let this = self.clone();
        self.spawner.spawn_tracked(async move {
            let summon_target = match &target.kind {
                FilesRootTargetKind::Terminal { terminal_id } => ScratchSummonTarget::Terminal {
                    environment_id: environment_id.clone(),
                    core_id: core_id.clone(),
                    terminal_id: terminal_id.clone(),
                },
                FilesRootTargetKind::File { path } => ScratchSummonTarget::File {
                    environment_id: environment_id.clone(),
                    core_id: core_id.clone(),
                    path: path.clone(),
                },
                FilesRootTargetKind::Space { space_id } => ScratchSummonTarget::Space {
                    environment_id: environment_id.clone(),
                    core_id: core_id.clone(),
                    space_id: space_id.clone(),
                },
            };
            let result = connected.env.summon_scratch(summon_target).await;
            this.finish_summon(
                generation,
                &environment_id,
                &core_id,
                &target,
                result.map_err(|err| ShellError::Workbench(err.to_string())),
            )
            .await;
        });
    }

    async fn finish_summon(
        &self,
        generation: u64,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        target: &FilesRootTarget,
        result: Result<ScratchTerminalInfo, ShellError>,
    ) {
        match result {
            Ok(info) => {
                if !self.is_opening_generation(generation) {
                    return;
                }
                let pane_id = scratch_pane_id_for_root(environment_id, core_id, &info.root);
                let existing_matches = self
                    .workbench
                    .terminal_pane(&pane_id)
                    .is_some_and(|pane| pane.view_model().terminal_id == info.terminal_id);
                let mut newly_mounted = false;
                if !existing_matches {
                    if self.workbench.terminal_pane(&pane_id).is_some() {
                        self.workbench.unmount_pane_if_present(&pane_id);
                    }
                    if let Err(err) = self
                        .workbench
                        .mount_overlay_pane(pane_id.clone(), info.terminal_id.clone(), false)
                        .await
                    {
                        self.fail_open(
                            generation,
                            format!(
                                "Could not attach the Scratch terminal. Check the connection and try again. ({err})"
                            ),
                        );
                        return;
                    }
                    newly_mounted = true;
                }
                if !self.is_opening_generation(generation) {
                    if newly_mounted && !self.pane_is_cached(&pane_id) {
                        self.workbench.unmount_pane_if_present(&pane_id);
                    }
                    return;
                }
                let busy = self.inner.lock().is_ok_and(|guard| {
                    guard
                        .core
                        .busy_roots
                        .get(&(
                            environment_id.to_owned(),
                            core_id.to_owned(),
                            info.root.clone(),
                        ))
                        .copied()
                        .unwrap_or(false)
                });
                let (complete, _) = self.update_core(|core| {
                    core.complete_open(
                        generation,
                        &info,
                        environment_id,
                        core_id,
                        target,
                        pane_id.clone(),
                        busy,
                    )
                });
                match complete {
                    CompleteOpen::Stale => {
                        if newly_mounted && !self.pane_is_cached(&pane_id) {
                            self.workbench.unmount_pane_if_present(&pane_id);
                        }
                    }
                    CompleteOpen::Applied {
                        flush,
                        previous_pane,
                    } => {
                        if let Some(old) = previous_pane
                            && old != pane_id
                        {
                            self.workbench.unmount_pane_if_present(&old);
                        }
                        for other in self.visible_scratch_panes_except(&pane_id) {
                            let _ = self.workbench.set_pane_visibility_quiet(&other, false);
                        }
                        let _ = self.workbench.set_pane_visibility_quiet(&pane_id, true);
                        self.workbench.focus_pane_if_present(&pane_id);
                        self.workbench.attend_pane(&pane_id);
                        self.focus_scratch_guarded(generation, &pane_id);
                        self.flush_input(&pane_id, &flush);
                        let _ = self.workbench.sync_snapshot();
                    }
                }
            }
            Err(error) => {
                self.fail_open(
                    generation,
                    format!(
                        "Could not start the Scratch terminal. Check the connection and try again. ({error})"
                    ),
                );
            }
        }
    }

    fn pane_is_cached(&self, pane_id: &PaneId) -> bool {
        self.inner
            .lock()
            .is_ok_and(|guard| guard.core.sessions.values().any(|s| &s.pane_id == pane_id))
    }

    fn is_opening_generation(&self, generation: u64) -> bool {
        let snap = self.snapshot();
        snap.open && snap.phase == ScratchPhase::Opening && snap.generation == generation
    }

    fn fail_open(&self, generation: u64, message: String) {
        let (applied, _) =
            self.update_core(|core| core.fail_open(generation, message, String::from("retry")));
        if applied {
            let _ = self.workbench.sync_snapshot();
        }
    }

    fn flush_input(&self, pane_id: &PaneId, chunks: &[String]) {
        let Some(pane) = self.workbench.terminal_pane(pane_id) else {
            return;
        };
        for chunk in chunks {
            let _ = pane.send_raw_bytes(chunk.as_bytes());
        }
    }

    fn focus_scratch_guarded(&self, generation: u64, pane_id: &PaneId) {
        let focus_token = self.web_surface.begin_focus_generation();
        let this = self.clone();
        let pane = pane_id.to_owned();
        self.spawner.spawn_tracked(async move {
            let snap = this.snapshot();
            if snap.generation != generation || snap.phase != ScratchPhase::Ready {
                return;
            }
            let _ = this
                .web_surface
                .focus_pane_guarded(focus_token, Some(pane))
                .await;
        });
    }

    fn capture_focus_from_web(&self, generation: u64) {
        let snap = self.snapshot();
        if snap.generation == generation && (snap.open || snap.phase == ScratchPhase::NeedsSpace) {
            #[cfg(target_os = "macos")]
            let _ = crate::appkit::pane::focus_scratch_capture_if_current(generation);
        }
    }

    fn restore_focus(&self, hide_generation: u64, restore: Option<FocusReturn>) {
        self.restore_focus_with_policy(hide_generation, restore, true);
    }

    fn restore_focus_with_policy(
        &self,
        hide_generation: u64,
        restore: Option<FocusReturn>,
        allow_restore_caret: bool,
    ) {
        let Some(restore) = restore else {
            return;
        };
        let focus_token = self.web_surface.begin_focus_generation();
        let this = self.clone();
        self.spawner.spawn_tracked(async move {
            if this.snapshot().generation != hide_generation {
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
                        let same_page = allow_restore_caret
                            && active_id.into_option() == tab_id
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

    /// Closes/hides the Scratch sheet without killing the underlying Scratch terminal; restores
    /// focus immediately at hide start to the still-valid previous owner (`Decision 0113`).
    pub fn close(&self) -> ScratchSnapshot {
        let (outcome, snap) = self.update_core(ScratchCore::hide);
        if let Some(pane_id) = &outcome.pane_to_hide {
            let _ = self.workbench.set_pane_visibility_quiet(pane_id, false);
        }
        if outcome.was_open {
            if outcome.restore_focus.is_some() {
                self.restore_focus(outcome.generation, outcome.restore_focus);
            } else {
                let focus_token = self.web_surface.begin_focus_generation();
                self.web_surface
                    .emit_web_focus_state_guarded(true, focus_token);
            }
        }
        let _ = self.workbench.sync_snapshot();
        snap
    }

    /// Retries the current failed or core-lost Scratch request with a fresh generation.
    pub fn retry(&self) -> Result<ScratchSnapshot, ShellError> {
        let connected = self
            .connected()
            .ok_or_else(|| ShellError::Workbench(String::from("local core is not connected")))?;
        let environment_id = connected.environment_id.clone();
        let core_id = connected.core_id.clone();
        let retained = self
            .inner
            .lock()
            .map_or(None, |guard| guard.core.retained_target.clone());
        let resolved = self.resolve_target(retained.as_ref());
        let (attempt, snap) = self.update_core(|core| {
            core.connectivity.connected = true;
            core.connectivity.environment_id = Some(environment_id.clone());
            core.connectivity.core_id = Some(core_id.clone());
            core.connectivity.disabled_reason.clear();
            core.refresh_root_available(resolved.as_ref());
            core.retry()
        });
        if let Some((generation, target)) = attempt {
            let target = target.or(resolved).or_else(|| retained.clone());
            if let Some(target) = target {
                self.capture_focus_from_web(generation);
                self.spawn_summon(generation, target, connected, environment_id, core_id);
            } else {
                self.update_core(|core| {
                    core.fail_open(
                        generation,
                        String::from("No Files root is available. Choose a Space to open Scratch."),
                        String::from("choose_space"),
                    );
                });
            }
            return Ok(self.snapshot());
        }
        Ok(snap)
    }

    /// Opens Scratch for an explicitly chosen Workspace Space (`SIGO-1191` chooser binding).
    pub fn open_for_space(&self, space_id: &SpaceId) -> Result<ScratchSnapshot, ShellError> {
        let connected = self
            .connected()
            .ok_or_else(|| ShellError::Workbench(String::from("local core is not connected")))?;
        let environment_id = connected.environment_id.clone();
        let target = workspace_space_target(&environment_id, &connected.core_id, space_id);
        self.request_open(Some(target), false)
    }

    /// Cancels the Workspace Space chooser (`needsSpace`) and schedules focus restoration to the
    /// page once the native dialog actually finishes closing (`SIGO-1191`).
    pub fn cancel_space_picker(&self) -> ScratchSnapshot {
        let ((restore, _), snap) =
            self.update_core(|core| (core.cancel_needs_space(), core.snapshot()));
        if let Some(restore) = restore {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.pending_space_picker_focus = Some((snap.generation, restore));
        }
        snap
    }

    /// Restores page focus after the Space chooser closed, without altering draft/selection/scroll.
    pub fn restore_space_picker_focus(&self) -> ScratchSnapshot {
        let pending = {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.pending_space_picker_focus.take()
        };
        if let Some((generation, restore)) = pending {
            self.restore_focus(generation, Some(restore));
        }
        self.snapshot()
    }

    pub fn dismiss_error(&self) -> ScratchSnapshot {
        let ((), snap) = self.update_core(ScratchCore::clear_placement_error);
        snap
    }

    /// Toggles the Scratch sheet zoomed state and returns the updated geometry contract.
    pub fn toggle_zoom(&self) -> ScratchSnapshot {
        let zoomed = self.snapshot().zoomed;
        self.set_zoomed(!zoomed)
    }

    pub fn set_zoomed(&self, zoomed: bool) -> ScratchSnapshot {
        let ((grid, pane), _) = self.update_core(|core| {
            let grid = core.set_zoomed(zoomed);
            let pane = core
                .active_pane_id()
                .filter(|_| matches!(core.phase, Phase::Ready { .. }));
            (grid, pane)
        });
        self.resize_active_scratch_pane(pane.as_ref(), grid);
        self.snapshot()
    }

    /// Moves logical focus between `"main-pane"`, `"scratch-input"`, `"scratch-header"`,
    /// `"scratch-search"`, and `"sidebar"` (`DP-091`).
    pub fn set_focus(&self, target: &str) -> Result<ScratchSnapshot, ShellError> {
        let (_, snap) = self.update_core(|core| {
            core.apply_focus_target(target)
                .map_err(ShellError::InvalidIntent)
        });
        if target == "scratch-input"
            && snap.phase == ScratchPhase::Ready
            && let Some(pane_id) = snap.pane_id.as_ref()
        {
            self.focus_scratch_guarded(snap.generation, pane_id);
            self.workbench.focus_pane_if_present(pane_id);
        } else if target == "main-pane"
            && snap.open
            && snap.phase == ScratchPhase::Ready
            && let Some(pane) = self.valid_or_focused_pane(None)
        {
            let focus_token = self.web_surface.begin_focus_generation();
            let this = self.clone();
            let generation = snap.generation;
            self.spawner.spawn_tracked(async move {
                if this.snapshot().generation == generation {
                    let _ = this
                        .web_surface
                        .focus_pane_guarded(focus_token, Some(pane))
                        .await;
                }
            });
        }
        Ok(snap)
    }

    /// Opens or closes Scratch's in-pane terminal search (`DP-091`).
    pub fn set_search_open(&self, open: bool) -> Result<ScratchSnapshot, ShellError> {
        let snap = self.snapshot();
        if open && (!snap.search_command_enabled || snap.phase != ScratchPhase::Ready) {
            return Err(ShellError::InvalidIntent(String::from(
                "Search terminal is disabled for the current focus target.",
            )));
        }
        if let Some(pane) = snap
            .pane_id
            .as_ref()
            .and_then(|id| self.workbench.terminal_pane(id))
        {
            if open {
                let _ = pane.open_search();
            } else {
                let _ = pane.close_search();
            }
        }
        let ((), snap) = self.update_core(|core| {
            core.search_open = open;
            if open {
                core.apply_focus_locked("scratch-search");
            } else if core.phase.is_shown() {
                core.apply_focus_locked("scratch-input");
            } else {
                core.apply_focus_locked("main-pane");
            }
        });
        let _ = self.workbench.sync_snapshot();
        Ok(snap)
    }

    /// Sends UTF-8 text to the ready Scratch terminal, or queues it while `opening` so input aimed
    /// at Scratch never reaches the previously focused pane or editor (`SIGO-1189`).
    pub fn send_input(&self, text: &str) -> Result<(), ShellError> {
        let snap = self.snapshot();
        match snap.phase {
            ScratchPhase::Opening => {
                self.update_core(|core| core.queue_input(text));
                Ok(())
            }
            ScratchPhase::Ready => {
                let pane = snap
                    .pane_id
                    .as_ref()
                    .and_then(|id| self.workbench.terminal_pane(id))
                    .ok_or_else(|| ShellError::PaneNotFound(snap.pane_id.as_str().to_owned()))?;
                let _ = pane.send_raw_bytes(text.as_bytes());
                Ok(())
            }
            ScratchPhase::Hidden | ScratchPhase::NeedsSpace => Err(ShellError::InvalidIntent(
                String::from("Scratch terminal is not open."),
            )),
            _ => Err(ShellError::InvalidIntent(String::from(
                "Scratch terminal is not ready.",
            ))),
        }
    }

    /// Configures test-mode held async paste so `DP-091` can verify stale async pastes are
    /// discarded when focus changes mid-read.
    pub fn set_hold_paste(&self, hold: bool) {
        let _ = self.update_core(|core| {
            core.held_paste_enabled = hold;
            if !hold {
                core.pending_held_paste = None;
            }
        });
    }

    /// Returns whether a held async paste is currently awaiting resolution.
    #[must_use]
    pub fn has_pending_held_paste(&self) -> bool {
        self.inner
            .lock()
            .is_ok_and(|guard| guard.core.pending_held_paste.is_some())
    }

    /// Resolves a held async paste with `text` and discards it if focus/generation changed (`DP-091`).
    pub fn finish_held_paste(&self, text: String) -> Result<GuardedPasteOutcome, ShellError> {
        let (pending, current_gen, current_focus, current_generation, phase) = {
            let mut guard = self.inner.lock().map_err(|_| ShellError::StatePoisoned)?;
            let pending = guard.core.pending_held_paste.take().ok_or_else(|| {
                ShellError::InvalidIntent(String::from("no held paste is currently pending"))
            })?;
            (
                pending,
                guard.core.paste_generation,
                guard.core.focus_target.clone(),
                guard.core.generation,
                guard.core.phase.clone(),
            )
        };

        let scratch_invalid = pending.scratch_generation != current_generation
            || (is_scratch_target(&pending.target_pane_id)
                && (current_focus != "scratch-input" || !matches!(phase, Phase::Ready { .. })));
        if pending.generation != current_gen
            || scratch_invalid
            || !is_paste_enabled_for_focus(&current_focus, &phase)
        {
            return Ok(GuardedPasteOutcome {
                target: pending.target_pane_id.into_inner(),
                status: String::from("discarded_stale"),
                bytes_sent: 0,
                generation_at_start: pending.generation,
                generation_at_commit: current_gen,
                paste: None,
            });
        }

        let pane = self
            .workbench
            .terminal_pane(&pending.target_pane_id)
            .ok_or_else(|| ShellError::PaneNotFound(pending.target_pane_id.to_string()))?;
        self.workbench
            .interactions()
            .set_test_clipboard(ClipboardPayload::Text(text));
        let outcome = self.workbench.paste_into_pane(&pane)?;
        Ok(GuardedPasteOutcome {
            target: pending.target_pane_id.into_inner(),
            status: String::from("pasted"),
            bytes_sent: outcome.bytes_sent,
            generation_at_start: pending.generation,
            generation_at_commit: current_gen,
            paste: Some(outcome),
        })
    }

    /// Performs a focus-guarded paste (`Cmd+V` or Edit -> Paste) into whichever terminal owns
    /// focus. While `opening`, pastes aimed at Scratch are queued instead of falling through to
    /// the previous pane (`SIGO-1189`, `DP-091`).
    pub fn paste_active(&self) -> Result<GuardedPasteOutcome, ShellError> {
        let snap = self.snapshot();
        let paste_gen = snap.paste_generation;
        if snap.focus_target == "scratch-input" && snap.phase == ScratchPhase::Opening {
            let payload = self.workbench.interactions().read_clipboard();
            return match payload {
                ClipboardPayload::Text(text) => {
                    let bytes = text.len();
                    self.update_core(|core| core.queue_input(&text));
                    Ok(GuardedPasteOutcome {
                        target: snap.pane_id.as_str().to_owned(),
                        status: String::from("queued"),
                        bytes_sent: 0,
                        generation_at_start: paste_gen,
                        generation_at_commit: paste_gen,
                        paste: Some(PasteOutcome {
                            kind: String::from("text"),
                            bytes_sent: bytes,
                            paste_id: None,
                            alert: None,
                        }),
                    })
                }
                ClipboardPayload::Empty => Ok(GuardedPasteOutcome {
                    target: snap.pane_id.as_str().to_owned(),
                    status: String::from("empty"),
                    bytes_sent: 0,
                    generation_at_start: paste_gen,
                    generation_at_commit: paste_gen,
                    paste: Some(PasteOutcome {
                        kind: String::from("empty"),
                        bytes_sent: 0,
                        paste_id: None,
                        alert: None,
                    }),
                }),
                _ => Ok(GuardedPasteOutcome {
                    target: snap.pane_id.as_str().to_owned(),
                    status: String::from("discarded_unavailable"),
                    bytes_sent: 0,
                    generation_at_start: paste_gen,
                    generation_at_commit: paste_gen,
                    paste: None,
                }),
            };
        }

        let phase = self
            .inner
            .lock()
            .map_or(Phase::Hidden, |guard| guard.core.phase.clone());
        if !is_paste_enabled_for_focus(&snap.focus_target, &phase) {
            return Ok(GuardedPasteOutcome {
                target: snap.focus_target,
                status: String::from("ignored_disabled"),
                bytes_sent: 0,
                generation_at_start: paste_gen,
                generation_at_commit: paste_gen,
                paste: None,
            });
        }

        let target_pane_id = if snap.focus_target == "scratch-input" {
            snap.pane_id.into_option()
        } else {
            self.layout
                .snapshot()
                .focused_pane_id
                .into_option()
                .or_else(|| {
                    self.workbench
                        .store_snapshot()
                        .ok()?
                        .panes
                        .first()
                        .map(|p| p.pane_id.as_ref().clone())
                })
        }
        .ok_or_else(|| ShellError::PaneNotFound(String::from("active")))?;

        let hold_enabled = self
            .inner
            .lock()
            .is_ok_and(|guard| guard.core.held_paste_enabled);
        if hold_enabled {
            let _ = self.update_core(|core| {
                core.pending_held_paste = Some(PendingHeldPaste {
                    generation: paste_gen,
                    scratch_generation: snap.generation,
                    target_pane_id: target_pane_id.clone(),
                });
            });
            return Ok(GuardedPasteOutcome {
                target: target_pane_id.into_inner(),
                status: String::from("held"),
                bytes_sent: 0,
                generation_at_start: paste_gen,
                generation_at_commit: paste_gen,
                paste: None,
            });
        }

        let pane = self
            .workbench
            .terminal_pane(&target_pane_id)
            .ok_or_else(|| ShellError::PaneNotFound(target_pane_id.to_string()))?;
        let outcome = self.workbench.paste_into_pane(&pane)?;
        Ok(GuardedPasteOutcome {
            target: target_pane_id.into_inner(),
            status: String::from("pasted"),
            bytes_sent: outcome.bytes_sent,
            generation_at_start: paste_gen,
            generation_at_commit: paste_gen,
            paste: Some(outcome),
        })
    }

    /// Exposes measured stage geometry so the default 40% sheet height and grid stay consistent
    /// with the sheet geometry contract (`SIGO-1190`). Never resizes layout panes/PTYs.
    pub fn set_stage_geometry(&self, width: f64, height: f64) -> ScratchSnapshot {
        let ((grid, pane), _) = self.update_core(|core| {
            core.set_stage_geometry(width, height);
            let grid = core.current_grid();
            let pane = core
                .active_pane_id()
                .filter(|_| matches!(core.phase, Phase::Ready { .. }));
            (grid, pane)
        });
        self.resize_active_scratch_pane(pane.as_ref(), grid);
        self.snapshot()
    }

    /// Commits a dragged sheet height (points, bounded to the stage) and resizes only the
    /// Scratch PTY (`SIGO-1190` drag resize seam).
    pub fn set_sheet_height(&self, height_px: f64) -> ScratchSnapshot {
        let ((grid, pane), _) = self.update_core(|core| {
            core.set_sheet_height(height_px);
            let grid = core.current_grid();
            let pane = core
                .active_pane_id()
                .filter(|_| matches!(core.phase, Phase::Ready { .. }));
            (grid, pane)
        });
        self.resize_active_scratch_pane(pane.as_ref(), grid);
        let snap = self.snapshot();
        save_sheet_height(&self.sheet_store_path, f32_from_u32(snap.height_px));
        snap
    }

    /// Reports the measured sheet outer size so the Scratch PTY grid matches it exactly.
    pub fn set_sheet_size(&self, width_px: f64, height_px: f64) -> ScratchSnapshot {
        let ((grid, pane), _) = self.update_core(|core| {
            core.set_sheet_size(width_px, height_px);
            let grid = core.current_grid();
            let pane = core
                .active_pane_id()
                .filter(|_| matches!(core.phase, Phase::Ready { .. }));
            (grid, pane)
        });
        self.resize_active_scratch_pane(pane.as_ref(), grid);
        self.snapshot()
    }

    fn resize_active_scratch_pane(&self, pane: Option<&PaneId>, grid: (u16, u16)) {
        if let Some(pane_id) = pane
            && let Some(pane) = self.workbench.terminal_pane(pane_id)
        {
            let vm = pane.view_model();
            // This grid comes from nominal cell sizes; only a measured one mounts a pane.
            if !pane.awaits_first_mount() && (vm.cols != grid.0 || vm.rows != grid.1) {
                pane.resize(grid.0, grid.1, 0, 0);
                let _ = self.workbench.sync_snapshot();
            }
        }
    }

    /// Converts the current Scratch session into a normal layout pane via the existing layout
    /// edit path (`Decision 0113`, `SIGO-1189`; `SIGO-1191` wires Workspace UI).
    pub async fn open_as_pane(&self) -> Result<OpenAsPaneOutcome, ShellError> {
        let started = self.update_core(ScratchCore::begin_open_as_pane);
        let Some((token, terminal_id, pane_id, target)) = started.0 else {
            return Ok(OpenAsPaneOutcome::failure(
                None,
                None,
                None,
                String::from("Scratch is not ready to open as a pane."),
            ));
        };
        let placement = match self.placement_for_target(&target) {
            Ok(placement) => placement,
            Err(error) => {
                let message = error.message();
                self.update_core(|core| core.settle_open_as_pane_failure(token, message.clone()));
                return Ok(OpenAsPaneOutcome::failure(
                    Some(&target.space_id),
                    target.tab_id.as_ref(),
                    Some(&terminal_id),
                    message,
                ));
            }
        };
        let title = if target.name_hint.is_empty() {
            String::from("Scratch")
        } else {
            target.name_hint.clone()
        };
        let result = self
            .layout
            .dispatch_intent_async(LayoutShellIntent::SplitPane {
                space_id: Some(placement.space_id.clone()),
                tab_id: Some(placement.tab_id.clone()),
                pane_id: Some(placement.pane_id.clone()),
                terminal: terminal_id.clone(),
                direction: SplitDirection::Right,
                title: Some(title),
            })
            .await;
        match result {
            Ok(updated) => {
                let new_pane = updated
                    .focused_pane_id
                    .into_option()
                    .filter(|id| {
                        !is_scratch_pane_id(id)
                            && updated.panes.iter().any(|p| {
                                p.pane_id.as_ref() == id
                                    && p.terminal_id.as_ref() == Some(&terminal_id)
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
                let Some(new_pane) = new_pane else {
                    let message = String::from(
                        "The split was created, but the new pane could not be located. Check the layout and try again.",
                    );
                    self.update_core(|core| {
                        core.settle_open_as_pane_failure(token, message.clone())
                    });
                    return Ok(OpenAsPaneOutcome::failure(
                        Some(&placement.space_id),
                        Some(&placement.tab_id),
                        Some(&terminal_id),
                        message,
                    ));
                };
                let applied = self
                    .update_core(|core| {
                        core.settle_open_as_pane_success(token, &terminal_id, &pane_id)
                    })
                    .0;
                if !applied {
                    self.update_core(|core| {
                        core.open_as_pane_success_after_stale(&terminal_id, &pane_id);
                    });
                    if self.workbench.terminal_pane(&pane_id).is_some() {
                        self.workbench.unmount_pane_if_present(&pane_id);
                        let _ = self.workbench.sync_snapshot();
                    }
                    return Ok(OpenAsPaneOutcome::failure(
                        Some(&placement.space_id),
                        Some(&placement.tab_id),
                        Some(&terminal_id),
                        String::from("The Scratch request changed before placement finished."),
                    ));
                }
                if self.workbench.terminal_pane(&pane_id).is_some() {
                    self.workbench.unmount_pane_if_present(&pane_id);
                    let _ = self.workbench.sync_snapshot();
                }
                self.reveal_placed_pane(token, &placement.space_id, &placement.tab_id, &new_pane)
                    .await;
                Ok(OpenAsPaneOutcome {
                    ok: true,
                    space_id: placement.space_id.into(),
                    tab_id: placement.tab_id.into(),
                    pane_id: new_pane.into(),
                    terminal_id: terminal_id.into(),
                    error: String::new(),
                    recovery_action: String::new(),
                })
            }
            Err(error) => {
                let message = placement_error_message(&error);
                self.update_core(|core| core.settle_open_as_pane_failure(token, message.clone()));
                Ok(OpenAsPaneOutcome::failure(
                    Some(&placement.space_id),
                    Some(&placement.tab_id),
                    Some(&terminal_id),
                    message,
                ))
            }
        }
    }

    fn placement_for_target(&self, target: &FilesRootTarget) -> Result<Placement, PlacementError> {
        let scene = self.layout.current_scene().ok_or_else(|| {
            PlacementError::new("The Workbench layout is not ready. Reconnect and try again.")
        })?;
        let space_id = target.space_id.clone();
        let space = scene.model.space(&space_id).ok_or_else(|| {
            PlacementError::new(
                "Open the target Space in the Workbench, then try Open as pane again.",
            )
        })?;
        let tab = space
            .tabs
            .iter()
            .find(|t| Some(&t.id) == scene.active_tab_id.as_ref())
            .or_else(|| {
                space
                    .tabs
                    .iter()
                    .find(|t| Some(&t.id) == target.tab_id.as_ref())
            })
            .or_else(|| space.tabs.first())
            .ok_or_else(|| {
                PlacementError::new(
                    "The target Space has no Tab to split. Create a terminal or Tab first.",
                )
            })?;
        let panes = tab.panes();
        let pane_id = panes
            .iter()
            .find(|p| Some(&p.id) == scene.focused_pane_id.as_ref())
            .or_else(|| {
                panes
                    .iter()
                    .find(|p| Some(&p.id) == target.origin_pane_id.as_ref())
            })
            .or_else(|| panes.first())
            .map(|p| p.id.clone())
            .ok_or_else(|| {
                PlacementError::new("The target Tab has no pane to split. Create a terminal first.")
            })?;
        Ok(Placement {
            space_id,
            tab_id: tab.id.clone(),
            pane_id,
        })
    }

    async fn reveal_placed_pane(
        &self,
        token: u64,
        space_id: &SpaceId,
        tab_id: &TabId,
        pane_id: &PaneId,
    ) {
        let focus_token = self.web_surface.begin_focus_generation();
        let ws = self.web_surface.snapshot();
        if ws.presentation != WebSurfacePresentation::Workbench {
            self.web_surface.hide();
        }
        let is_current = || {
            self.inner
                .lock()
                .is_ok_and(|guard| guard.core.placement_token_current(token))
        };
        let layout = self.layout.clone();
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
                    pane_id: pane_id.to_owned(),
                })
                .await;
        }
        if is_current() {
            let _ = self
                .web_surface
                .focus_pane_guarded(focus_token, Some(pane_id.to_owned()))
                .await;
            self.web_surface
                .emit_web_focus_state_guarded(true, focus_token);
        }
    }

    /// Observes environment directory events to track hidden foreground activity and shell exits
    /// (`Decision 0113`, `SIGO-1189`).
    pub fn observe_environment_event(
        &self,
        env: &EnvironmentClient,
        event: &EnvironmentStreamEvent,
    ) {
        let Some(environment_id) = env.snapshot().environment_id else {
            return;
        };
        let mut unmount: Vec<(EnvironmentId, CoreId, TerminalId)> = Vec::new();
        let mut focus_restores: Vec<Option<FocusReturn>> = Vec::new();
        let mut hide_panes: Vec<PaneId> = Vec::new();
        let mut live_terminals: Vec<(CoreId, TerminalId)> = Vec::new();
        let mut snapshot_cores: Option<Vec<CoreId>> = None;

        let (restore_generation, _) = self.update_core(|core| {
            let record = |outcome: ShellExitOutcome,
                          unmount: &mut Vec<(EnvironmentId, CoreId, TerminalId)>,
                          focus_restores: &mut Vec<Option<FocusReturn>>,
                          hide_panes: &mut Vec<PaneId>| {
                if let Some(pane) = &outcome.pane_to_unmount {
                    hide_panes.push(pane.clone());
                    if !outcome.terminal_live {
                        unmount.push((
                            outcome.environment_id.clone(),
                            outcome.core_id.clone(),
                            outcome.terminal_id.clone(),
                        ));
                    }
                }
                if outcome.was_open {
                    focus_restores.push(outcome.restore_focus);
                }
            };
            match event {
                EnvironmentStreamEvent::Snapshot {
                    directory: Some(dir),
                    ..
                } => {
                    let mut seen_cores = Vec::new();
                    for core_snap in &dir.cores {
                        seen_cores.push(core_snap.core_id.clone());
                        for term in &core_snap.terminals {
                            if term.state == "live" {
                                live_terminals
                                    .push((core_snap.core_id.clone(), term.terminal_id.clone()));
                            }
                            if let Some(outcome) =
                                core.apply_terminal_event(&environment_id, &core_snap.core_id, term)
                            {
                                record(outcome, &mut unmount, &mut focus_restores, &mut hide_panes);
                            }
                        }
                    }
                    snapshot_cores = Some(seen_cores);
                }
                EnvironmentStreamEvent::Delta {
                    core_id,
                    upserts,
                    removes,
                    ..
                } => {
                    for term in upserts {
                        if let Some(outcome) =
                            core.apply_terminal_event(&environment_id, core_id, term)
                        {
                            record(outcome, &mut unmount, &mut focus_restores, &mut hide_panes);
                        }
                    }
                    for removed in removes {
                        if let Some(outcome) =
                            core.handle_removed_terminal(&environment_id, core_id, removed)
                        {
                            record(outcome, &mut unmount, &mut focus_restores, &mut hide_panes);
                        }
                    }
                }
                _ => {}
            }
            if let Some(cores) = snapshot_cores {
                let stale_sessions: Vec<ScratchSession> = core
                    .sessions
                    .values()
                    .filter(|session| {
                        session.environment_id == environment_id
                            && cores.contains(&session.core_id)
                            && !live_terminals.iter().any(|(cid, tid)| {
                                *cid == session.core_id && *tid == session.terminal_id
                            })
                    })
                    .cloned()
                    .collect();
                for session in stale_sessions {
                    if let Some(outcome) = core.handle_shell_gone(
                        &session.environment_id,
                        &session.core_id,
                        &session.root_path,
                        &session.terminal_id,
                    ) {
                        record(outcome, &mut unmount, &mut focus_restores, &mut hide_panes);
                    }
                }
            }
            core.generation
        });

        for pane_id in hide_panes {
            let _ = self.workbench.set_pane_visibility_quiet(&pane_id, false);
            self.workbench.unmount_pane_if_present(&pane_id);
        }
        for (env_id, core_id, terminal_id) in unmount {
            if let Some(connected) = self.connected()
                && connected.core_id == core_id
                && connected.env.snapshot().environment_id.as_ref() == Some(&env_id)
            {
                let env = connected.env.clone();
                let env_id_clone = env_id.clone();
                let core_id_clone = core_id.clone();
                let terminal_id_clone = terminal_id.clone();
                self.spawner.spawn_tracked(async move {
                    let _ = env
                        .remove_scratch(&env_id_clone, &core_id_clone, &terminal_id_clone)
                        .await;
                });
            }
        }
        for restore in focus_restores {
            self.restore_focus(restore_generation, restore);
        }
        let _ = self.workbench.sync_snapshot();
    }

    /// Starts layout-scene and connectivity watchers (root retain/switch, core loss/recovery).
    pub fn start_watchers(&self, runtime: &ShellRuntime, computer: &ComputerController) {
        let scene_this = self.clone();
        let mut scene_rx = self.layout.subscribe_scene();
        let scene_shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            if let Some(scene) = scene_rx.borrow_and_update().clone() {
                scene_this.on_scene_changed(&scene);
            }
            loop {
                tokio::select! {
                    () = scene_shutdown.cancelled() => break,
                    res = scene_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                        if let Some(scene) = scene_rx.borrow_and_update().clone() {
                            scene_this.on_scene_changed(&scene);
                        }
                    }
                }
            }
        });

        let this = self.clone();
        let mut core_rx = self.workbench.subscribe_connected_core();
        let mut computer_rx = computer.subscribe();
        let shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            let initial_computer = computer_rx.borrow_and_update().clone().into();
            let initial_core = core_rx.borrow_and_update().clone();
            this.on_connectivity_changed(&initial_computer, initial_core);
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    res = core_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                        let core_handle = core_rx.borrow_and_update().clone();
                        let comp = computer_rx.borrow().clone().into();
                        this.on_connectivity_changed(&comp, core_handle);
                    }
                    res = computer_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                        let comp = computer_rx.borrow_and_update().clone().into();
                        let core_handle = core_rx.borrow().clone();
                        this.on_connectivity_changed(&comp, core_handle);
                    }
                }
            }
        });
    }

    fn on_scene_changed(&self, scene: &LayoutSceneView) {
        // The retained Workbench Files root follows only the visible Workbench. While a Workspace
        // Web surface is in front, layout updates do not overwrite it, so Workspace navigation
        // keeps the root that was selected in the window's Workbench (`SIGO-1191`).
        if self.web_surface.snapshot().presentation == WebSurfacePresentation::Page {
            return;
        }
        // Layout edits caused by `Open as pane` itself must not switch the Scratch root or
        // invalidate its placement token while the split settles (`SIGO-1191`).
        if self
            .inner
            .lock()
            .is_ok_and(|guard| guard.core.placement == PlacementPhase::Placing)
        {
            return;
        }
        let Some(connected) = self.connected() else {
            return;
        };
        if scene.core_id != connected.core_id {
            return;
        }
        let current_retained = self
            .inner
            .lock()
            .map_or(None, |guard| guard.core.retained_target.clone());
        let resolved = resolve_target_from_scene(
            scene,
            &connected.environment_id,
            &connected.core_id,
            current_retained.as_ref(),
        );
        let snap = self.snapshot();
        let current_target_key = self.inner.lock().ok().and_then(|guard| {
            guard
                .core
                .active_target
                .as_ref()
                .map(FilesRootTarget::target_key)
        });
        if let Some(target) = resolved.filter(|t| t.source != "retained") {
            let target = self.target_with_local_root_hint(target, Some(scene));
            let should_switch = snap.open
                && matches!(
                    snap.phase,
                    ScratchPhase::Ready | ScratchPhase::Error | ScratchPhase::Opening
                )
                && snap.root_source != "workspace_space"
                && current_target_key.as_deref() != Some(target.target_key().as_str());
            if should_switch {
                self.switch_root_to(target);
                return;
            }
            self.update_core(|core| core.record_retained_target(&target));
        }
    }

    fn switch_root_to(&self, target: FilesRootTarget) {
        let old_pane = self.snapshot().pane_id;
        if let Some(id) = old_pane.as_ref()
            && is_scratch_pane_id(id)
        {
            let _ = self.workbench.set_pane_visibility_quiet(id, false);
        }
        let scene = self.layout.current_scene();
        let cached = self.cached_session_for_target(&target, scene.as_ref());
        let valid_cached = cached.and_then(|session| {
            self.workbench
                .terminal_pane(&session.pane_id)
                .is_some_and(|pane| pane.view_model().terminal_id == session.terminal_id)
                .then_some(session)
        });
        let (_, snap) = self.update_core(|core| {
            core.refresh_root_available(Some(&target));
            core.start_open(Some(target.clone()), valid_cached, None, true)
        });
        let _ = self.web_surface.suspend_web_focus_for_native();
        if snap.phase == ScratchPhase::Ready {
            let session = {
                let guard = self
                    .inner
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                guard.core.find_session_for_target(&target)
            };
            self.capture_focus_from_web(snap.generation);
            if let Some(session) = session {
                self.show_warm_session(snap.generation, &session);
            }
            return;
        }
        if let Some(connected) = self.connected() {
            let env_id = connected.environment_id.clone();
            let core_id = connected.core_id.clone();
            self.capture_focus_from_web(snap.generation);
            self.spawn_summon(snap.generation, target, connected, env_id, core_id);
        }
    }

    fn on_connectivity_changed(
        &self,
        computer: &ComputerSnapshot,
        connected: Option<ConnectedCoreHandle>,
    ) {
        let previous = {
            let guard = self
                .inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.core.connectivity.clone()
        };
        let env_id = connected
            .as_ref()
            .map_or_else(|| self.environment_id(), |h| Some(h.environment_id.clone()));
        let core_id = connected.as_ref().map(|h| h.core_id.clone());
        let epoch = connected.as_ref().map_or(0, |h| h.epoch);
        let input_allowed = computer.input_allowed;
        let is_connected = connected.is_some() && input_allowed;
        let disabled_reason = if is_connected {
            ""
        } else if computer.service == HostService::TurnedOff {
            "offline"
        } else {
            "core_lost"
        };

        if !is_connected {
            let (lost_open, _) = self.update_core(|core| {
                let had_live = core.phase.is_shown() || !core.sessions.is_empty();
                core.apply_connectivity(
                    disabled_reason,
                    env_id.as_ref(),
                    core_id.as_ref(),
                    epoch,
                    false,
                    computer.core_phase.js_name(),
                    core.retained_target.is_some(),
                );
                if had_live {
                    core.on_core_lost(disabled_reason);
                }
                core.phase.is_shown()
            });
            if lost_open {
                let generation = self.snapshot().generation;
                self.capture_focus_from_web(generation);
            }
            return;
        }

        let core_replaced = previous.epoch != 0 && epoch != previous.epoch;
        let same_core = previous.core_id == core_id && previous.environment_id == env_id;
        if core_replaced || (previous.epoch != 0 && !same_core && previous.connected) {
            let was_open = self
                .update_core(|core| {
                    core.apply_connectivity(
                        "",
                        env_id.as_ref(),
                        core_id.as_ref(),
                        epoch,
                        input_allowed,
                        computer.core_phase.js_name(),
                        core.retained_target.is_some(),
                    );
                    core.on_core_replaced()
                })
                .0;
            if was_open {
                self.update_core(|core| {
                    if core.phase.is_shown() {
                        core.on_core_lost("core_lost");
                    }
                });
                self.recover_after_connect(computer, connected);
            }
            return;
        }

        let retained = self
            .inner
            .lock()
            .map_or(None, |guard| guard.core.retained_target.clone());
        let resolved = connected
            .as_ref()
            .filter(|_| input_allowed)
            .map(|_| self.resolve_target(retained.as_ref()));
        let resolved_target = resolved.flatten();
        let root_available = resolved_target.is_some() || retained.is_some();
        let was_core_lost = self.snapshot().phase == ScratchPhase::CoreLost;
        let _ = self.update_core(|core| {
            if let Some(target) = resolved_target.as_ref()
                && target.source != "retained"
            {
                core.record_retained_target(target);
            }
            core.apply_connectivity(
                "",
                env_id.as_ref(),
                core_id.as_ref(),
                epoch,
                input_allowed,
                computer.core_phase.js_name(),
                root_available,
            );
        });
        if was_core_lost {
            self.recover_after_connect(computer, connected);
        }
    }

    fn recover_after_connect(
        &self,
        computer: &ComputerSnapshot,
        connected: Option<ConnectedCoreHandle>,
    ) {
        if !computer.input_allowed {
            return;
        }
        let Some(connected) = connected else {
            return;
        };
        let env_id = connected.environment_id.clone();
        let core_id = connected.core_id.clone();
        let retained = self
            .inner
            .lock()
            .map_or(None, |guard| guard.core.retained_target.clone());
        let resolved = self.resolve_target(retained.as_ref());
        let attempt = self.update_core(|core| {
            core.connectivity.connected = true;
            core.connectivity.environment_id = Some(env_id.clone());
            core.connectivity.core_id = Some(core_id.clone());
            core.connectivity.disabled_reason.clear();
            core.refresh_root_available(resolved.as_ref());
            core.begin_recovery()
        });
        if let Some((generation, target)) = attempt.0 {
            let target = target.or(resolved).or_else(|| retained.clone());
            if let Some(target) = target {
                self.capture_focus_from_web(generation);
                self.spawn_summon(generation, target, connected, env_id, core_id);
            } else {
                self.update_core(|core| {
                    core.fail_open(
                        generation,
                        String::from("No Files root is available. Choose a Space to open Scratch."),
                        String::from("choose_space"),
                    );
                });
            }
        }
    }

    /// Waits until the current request settles (`ready`, `hidden`, `error`, `core_lost`, or
    /// `needs_space`) for deterministic automation semantics.
    pub async fn wait_for_settled(&self) -> ScratchSnapshot {
        let mut rx = self.subscribe();
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let snap = rx.borrow_and_update().clone();
            if snap.phase != ScratchPhase::Opening {
                return snap;
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return snap;
            }
            match tokio::time::timeout(remaining.min(Duration::from_millis(200)), rx.changed())
                .await
            {
                Ok(Ok(())) | Err(_) => {}
                Ok(Err(_)) => return self.snapshot(),
            }
        }
    }

    /// Automation helper: toggle and wait for the deterministic settled phase.
    pub async fn toggle_and_wait(&self) -> Result<ScratchSnapshot, ShellError> {
        let snap = self.toggle()?;
        if snap.phase == ScratchPhase::Opening {
            Ok(self.wait_for_settled().await)
        } else {
            Ok(snap)
        }
    }

    /// Automation helper: open and wait for the deterministic settled phase.
    pub async fn open_and_wait(&self) -> Result<ScratchSnapshot, ShellError> {
        let snap = self.open()?;
        if snap.phase == ScratchPhase::Opening {
            Ok(self.wait_for_settled().await)
        } else {
            Ok(snap)
        }
    }

    /// Triggers `Open as pane` from the native `Cmd+Enter` shortcut while Scratch owns focus.
    #[cfg(target_os = "macos")]
    pub(crate) fn request_open_as_pane_from_shortcut(&self) {
        let snap = self.snapshot();
        if !snap.open
            || snap.phase != ScratchPhase::Ready
            || snap.open_as_pane_busy
            || !owns_scratch_focus(&snap.focus_target)
        {
            return;
        }
        let this = self.clone();
        self.spawner.spawn_tracked(async move {
            let _ = this.open_as_pane().await;
        });
    }

    #[cfg(target_os = "macos")]
    fn should_claim_native(&self, source_pane_id: Option<&PaneId>) -> bool {
        let snap = self.snapshot();
        if !snap.open {
            return false;
        }
        match snap.phase {
            ScratchPhase::Opening => true,
            ScratchPhase::Ready => {
                snap.focus_target == "scratch-input" && source_pane_id != snap.pane_id.as_ref()
            }
            ScratchPhase::Error | ScratchPhase::CoreLost => snap.focus_target == "scratch-input",
            _ => false,
        }
    }

    #[cfg(target_os = "macos")]
    fn handle_native_text(&self, source_pane_id: Option<&PaneId>, text: &str) -> bool {
        if !self.should_claim_native(source_pane_id) {
            return false;
        }
        let snap = self.snapshot();
        match snap.phase {
            ScratchPhase::Opening => {
                self.update_core(|core| core.queue_input(text));
            }
            ScratchPhase::Ready => {
                if let Some(pane) = snap
                    .pane_id
                    .as_ref()
                    .and_then(|id| self.workbench.terminal_pane(id))
                {
                    let _ = pane.send_raw_bytes(text.as_bytes());
                }
            }
            _ => {}
        }
        true
    }
}

#[expect(
    clippy::struct_field_names,
    reason = "the three layout ids of one placement keep the names used by the layout document"
)]
struct Placement {
    space_id: SpaceId,
    tab_id: TabId,
    pane_id: PaneId,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PlacementError(String);

impl PlacementError {
    fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }

    fn message(&self) -> String {
        self.0.clone()
    }
}

fn is_scratch_target(pane_id: &PaneId) -> bool {
    is_scratch_pane_id(pane_id)
}

fn placement_error_message(error: &ShellError) -> String {
    match error {
        ShellError::SplitPlacement {
            kind: SplitPlacementFailure::TargetChanged,
            ..
        } => String::from(
            "The layout changed before Scratch could be placed. Select an open pane and try Open as pane again.",
        ),
        ShellError::SplitPlacement {
            kind: SplitPlacementFailure::OutcomeUnconfirmed,
            ..
        } => String::from(
            "The split could not be confirmed. Reconnect, check the layout, and try Open as pane again.",
        ),
        _ => String::from(
            "Could not open Scratch as a pane. Select an open pane in the target Space and try again.",
        ),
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
    global_capture().is_some_and(|c| c.should_claim_native(source_pane_id))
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
    if !controller.should_claim_native(source_pane_id) {
        return false;
    }
    let _ = controller.paste_active();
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
            && !snap.open_as_pane_busy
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn placement_errors_map_typed_failure_kinds_without_text_matching() {
        let target_changed = ShellError::SplitPlacement {
            kind: SplitPlacementFailure::TargetChanged,
            detail: "layout domain error (split_target_changed): rejected".into(),
        };
        assert_eq!(
            placement_error_message(&target_changed),
            "The layout changed before Scratch could be placed. Select an open pane and try Open as pane again."
        );
        let unconfirmed = ShellError::SplitPlacement {
            kind: SplitPlacementFailure::OutcomeUnconfirmed,
            detail: "layout transport error: disconnected".into(),
        };
        assert_eq!(
            placement_error_message(&unconfirmed),
            "The split could not be confirmed. Reconnect, check the layout, and try Open as pane again."
        );
        let rejected = ShellError::SplitPlacement {
            kind: SplitPlacementFailure::Rejected,
            detail: "layout edit rejected: no_tab".into(),
        };
        assert_eq!(
            placement_error_message(&rejected),
            "Could not open Scratch as a pane. Select an open pane in the target Space and try again."
        );
        // A non-placement error that happens to mention "target changed" stays generic.
        let unrelated = ShellError::Workbench(String::from("split_target_changed target changed"));
        assert_eq!(
            placement_error_message(&unrelated),
            "Could not open Scratch as a pane. Select an open pane in the target Space and try again."
        );
    }
}
