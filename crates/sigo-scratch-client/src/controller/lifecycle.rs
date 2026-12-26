use super::{
    CompleteOpen, Completion, Connection, CoreId, EnvironmentId, Error, FilesRootTarget,
    FilesRootTargetKind, FocusAction, FocusReturn, LayoutSceneView, Owner, PaneId, Phase,
    ScratchCore, ScratchPhase, ScratchSession, ScratchSnapshot, ScratchSummonTarget,
    ScratchTerminalInfo, SpaceId, fallback_retained, resolve_target_from_scene, save_sheet_height,
    scratch_pane_id_for_root, target_root_hint, workspace_space_target,
};

impl Owner {
    pub(super) fn connected(&self) -> Option<Connection> {
        self.port.connection()
    }

    pub(super) fn resolve_target(
        &self,
        retained: Option<&FilesRootTarget>,
    ) -> Option<FilesRootTarget> {
        let connection = self.connected()?;
        let env = &connection.environment_id;
        let core = &connection.core_id;
        if self.port.page_in_front()
            && let Some(target) = fallback_retained(retained, env, core)
        {
            return Some(target);
        }
        match self.port.scene() {
            Some(scene) => resolve_target_from_scene(&scene, env, core, retained),
            None => fallback_retained(retained, env, core),
        }
    }

    /// Returns a target copy carrying a locally derivable canonical root hint when possible.
    pub(super) fn target_with_local_root_hint(
        &self,
        mut target: FilesRootTarget,
        scene: Option<&LayoutSceneView>,
    ) -> FilesRootTarget {
        if target.root_path_hint.trim().is_empty() {
            let hint = target_root_hint(&target, scene, &self.core.terminal_cwds);
            if let Some(hint) = hint {
                target.root_path_hint = hint;
            }
        }
        target
    }

    /// Looks up a live cached session for `target` by exact target key or canonical root, so the
    /// same root reopened from another surface (terminal, file, empty tab/Space, retained root)
    /// reuses the retained session without a Host summon.
    pub(super) fn cached_session_for_target(
        &self,
        target: &FilesRootTarget,
        scene: Option<&LayoutSceneView>,
    ) -> Option<ScratchSession> {
        let lookup = self.target_with_local_root_hint(target.clone(), scene);
        self.core.find_session_for_target(&lookup)
    }

    /// Requests opening or hiding Scratch; returns immediately with the visible phase (`opening`
    /// or `ready`/`hidden`) without awaiting Host resolution (`Decision 0113`, `SIGO-1189`).
    pub(super) fn toggle(&mut self) -> Result<ScratchSnapshot, Error> {
        let snap = self.snapshot();
        if snap.open || snap.phase == ScratchPhase::NeedsSpace {
            return Ok(self.close());
        }
        self.request_open(None, false)
    }

    /// Opens Scratch synchronously for the current Files root. Warm reopen reuses the cached live
    /// session without a Host summon; cold open shows the preparing sheet immediately.
    pub(super) fn request_open(
        &mut self,
        forced_target: Option<FilesRootTarget>,
        root_switch: bool,
    ) -> Result<ScratchSnapshot, Error> {
        let connected = self
            .connected()
            .ok_or_else(|| Error::Workbench(String::from("local core is not connected")))?;
        let environment_id = connected.environment_id.clone();
        let core_id = connected.core_id.clone();
        let return_focus = if root_switch {
            None
        } else {
            self.port.return_focus()
        };
        let retained = self.core.retained_target.clone();
        let target = match forced_target {
            Some(target) => Some(target),
            None => self.resolve_target(retained.as_ref()),
        };
        let Some(target) = target else {
            self.port.suspend_web_focus();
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

        let scene = self.port.scene();
        // Warm reopen check: cached session for this target (or its canonical root) whose mounted
        // pane still matches.
        let cached = self.cached_session_for_target(&target, scene.as_ref());
        let valid_cached = cached.and_then(|session| {
            let mounted_matches = self
                .port
                .terminal(&session.pane_id)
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
            let session = self.core.find_session_for_target(&target);
            self.port.suspend_web_focus();
            self.capture_focus_from_web(snap.generation);
            if let Some(session) = session {
                self.show_warm_session(snap.generation, &session);
            }
            return Ok(self.snapshot());
        }
        if snap.phase == ScratchPhase::Opening {
            let generation = snap.generation;
            self.port.suspend_web_focus();
            self.capture_focus_from_web(generation);
            self.spawn_summon(generation, target, connected, environment_id, core_id);
            return Ok(self.snapshot());
        }
        Ok(snap)
    }

    pub(super) fn show_warm_session(&self, generation: u64, session: &ScratchSession) {
        self.show_overlay(generation, &session.pane_id);
    }

    pub(super) fn spawn_summon(
        &mut self,
        generation: u64,
        target: FilesRootTarget,
        connected: Connection,
        environment_id: EnvironmentId,
        core_id: CoreId,
    ) {
        self.pending.spawn(async move {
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
            let result = connected
                .env
                .summon_scratch(summon_target)
                .await
                .map_err(|error| error.to_string());
            Completion::Summoned {
                generation,
                target,
                result,
            }
        });
    }

    pub(super) fn finish_summon(
        &mut self,
        generation: u64,
        target: FilesRootTarget,
        result: Result<ScratchTerminalInfo, String>,
    ) {
        if !self.is_opening_generation(generation) {
            return;
        }
        let info = match result {
            Ok(info) => info,
            Err(error) => {
                self.fail_open(generation, format!("Could not start the Scratch terminal. Check the connection and try again. ({error})"));
                return;
            }
        };
        let pane = scratch_pane_id_for_root(&target.environment_id, &target.core_id, &info.root);
        if let Some(existing) = self.port.terminal(&pane) {
            if existing.view_model().terminal_id == info.terminal_id {
                self.finish_mount(generation, &target, &info, &pane, Ok(()));
                return;
            }
            self.port.unmount(&pane);
        }
        let mounting = self.port.mount(pane.clone(), info.terminal_id.clone());
        self.pending.spawn(async move {
            Completion::Mounted {
                generation,
                target,
                info,
                pane,
                result: mounting.await,
            }
        });
    }

    pub(super) fn finish_mount(
        &mut self,
        generation: u64,
        target: &FilesRootTarget,
        info: &ScratchTerminalInfo,
        pane: &PaneId,
        result: Result<(), String>,
    ) {
        if let Err(error) = result {
            self.fail_open(generation, format!("Could not attach the Scratch terminal. Check the connection and try again. ({error})"));
            return;
        }
        if !self.is_opening_generation(generation) {
            if !self
                .core
                .sessions
                .values()
                .any(|session| session.pane_id == *pane)
                && self
                    .port
                    .terminal(pane)
                    .is_some_and(|terminal| terminal.view_model().terminal_id == info.terminal_id)
            {
                self.port.unmount(pane);
            }
            return;
        }
        let environment_id = &target.environment_id;
        let core_id = &target.core_id;
        let busy = self
            .core
            .busy_roots
            .get(&(environment_id.clone(), core_id.clone(), info.root.clone()))
            .copied()
            .unwrap_or(false);
        let (complete, _) = self.update_core(|core| {
            core.complete_open(
                generation,
                info,
                environment_id,
                core_id,
                target,
                pane.clone(),
                busy,
            )
        });
        if let CompleteOpen::Applied {
            flush,
            previous_pane,
        } = complete
        {
            if let Some(old) = previous_pane
                && old != *pane
            {
                self.port.unmount(&old);
            }
            self.show_overlay(generation, pane);
            self.flush_input(pane, &flush);
        }
    }

    fn show_overlay(&self, generation: u64, pane: &PaneId) {
        for other in self.port.visible_overlays() {
            if other != *pane {
                self.port.hide_overlay(&other);
            }
        }
        self.port.show_overlay(pane);
        self.focus_scratch_guarded(generation, pane);
        self.port.sync();
    }

    fn is_opening_generation(&self, generation: u64) -> bool {
        let snap = self.snapshot();
        snap.open && snap.phase == ScratchPhase::Opening && snap.generation == generation
    }

    pub(super) fn fail_open(&mut self, generation: u64, message: String) {
        let (applied, _) =
            self.update_core(|core| core.fail_open(generation, message, String::from("retry")));
        if applied {
            self.port.sync();
        }
    }

    fn flush_input(&self, pane_id: &PaneId, chunks: &[String]) {
        let Some(pane) = self.port.terminal(pane_id) else {
            return;
        };
        for chunk in chunks {
            let _ = pane.send_raw_bytes(chunk.as_bytes());
        }
    }

    fn focus_scratch_guarded(&self, generation: u64, pane_id: &PaneId) {
        self.port.focus(
            FocusAction::FocusPane(generation, pane_id.clone()),
            self.snapshots.subscribe(),
        );
    }

    pub(super) fn capture_focus_from_web(&self, generation: u64) {
        self.port
            .focus(FocusAction::Capture(generation), self.snapshots.subscribe());
    }

    pub(super) fn restore_focus(&self, generation: u64, restore: Option<FocusReturn>) {
        if let Some(restore) = restore {
            self.port.focus(
                FocusAction::Restore(generation, restore),
                self.snapshots.subscribe(),
            );
        }
    }

    /// Closes/hides the Scratch sheet without killing the underlying Scratch terminal; restores
    /// focus immediately at hide start to the still-valid previous owner (`Decision 0113`).
    pub(super) fn close(&mut self) -> ScratchSnapshot {
        let (outcome, snap) = self.update_core(ScratchCore::hide);
        if let Some(pane_id) = &outcome.pane_to_hide {
            self.port.hide_overlay(pane_id);
        }
        if outcome.was_open {
            if outcome.restore_focus.is_some() {
                self.restore_focus(outcome.generation, outcome.restore_focus);
            } else {
                self.port
                    .focus(FocusAction::ReturnToWorkbench, self.snapshots.subscribe());
            }
        }
        self.port.sync();
        snap
    }

    /// Retries the current failed or core-lost Scratch request with a fresh generation.
    pub(super) fn retry(&mut self) -> Result<ScratchSnapshot, Error> {
        let connected = self
            .connected()
            .ok_or_else(|| Error::Workbench(String::from("local core is not connected")))?;
        let environment_id = connected.environment_id.clone();
        let core_id = connected.core_id.clone();
        let retained = self.core.retained_target.clone();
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
    pub(super) fn open_for_space(&mut self, space_id: &SpaceId) -> Result<ScratchSnapshot, Error> {
        let connected = self
            .connected()
            .ok_or_else(|| Error::Workbench(String::from("local core is not connected")))?;
        let environment_id = connected.environment_id.clone();
        let target = workspace_space_target(&environment_id, &connected.core_id, space_id);
        self.request_open(Some(target), false)
    }

    /// Cancels the Workspace Space chooser (`needsSpace`) and schedules focus restoration to the
    /// page once the native dialog actually finishes closing (`SIGO-1191`).
    pub(super) fn cancel_space_picker(&mut self) -> ScratchSnapshot {
        let (restore, snap) = self.update_core(ScratchCore::cancel_needs_space);
        if let Some(restore) = restore {
            self.pending_space_picker_focus = Some((snap.generation, restore));
        }
        snap
    }

    /// Restores page focus after the Space chooser closed, without altering draft/selection/scroll.
    pub(super) fn restore_space_picker_focus(&mut self) -> ScratchSnapshot {
        let pending = self.pending_space_picker_focus.take();
        if let Some((generation, restore)) = pending {
            self.restore_focus(generation, Some(restore));
        }
        self.snapshot()
    }

    pub(super) fn dismiss_error(&mut self) -> ScratchSnapshot {
        let ((), snap) = self.update_core(ScratchCore::clear_placement_error);
        snap
    }

    /// Toggles the Scratch sheet zoomed state and returns the updated geometry contract.
    pub(super) fn set_zoomed(&mut self, zoomed: bool) -> ScratchSnapshot {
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
    pub(super) fn set_focus(&mut self, target: &str) -> Result<ScratchSnapshot, Error> {
        let (result, snap) = self.update_core(|core| {
            core.apply_focus_target(target)
                .map_err(Error::InvalidIntent)
        });
        result?;
        if target == "scratch-input" && snap.phase == ScratchPhase::Ready {
            self.focus_scratch_guarded(snap.generation, &snap.pane_id);
        } else if target == "main-pane"
            && snap.open
            && snap.phase == ScratchPhase::Ready
            && let Some(pane) = self.port.active_pane()
        {
            self.focus_scratch_guarded(snap.generation, &pane);
        }
        Ok(snap)
    }

    /// Opens or closes Scratch's in-pane terminal search (`DP-091`).
    pub(super) fn set_search_open(&mut self, open: bool) -> Result<ScratchSnapshot, Error> {
        let snap = self.snapshot();
        if open && (!snap.controls.search_command_enabled || snap.phase != ScratchPhase::Ready) {
            return Err(Error::InvalidIntent(String::from(
                "Search terminal is disabled for the current focus target.",
            )));
        }
        if let Some(pane) = self.port.terminal(&snap.pane_id) {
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
        self.port.sync();
        Ok(snap)
    }

    /// Sends UTF-8 text to the ready Scratch terminal, or queues it while `opening` so input aimed
    /// at Scratch never reaches the previously focused pane or editor (`SIGO-1189`).
    pub(super) fn send_input(&mut self, text: &str) -> Result<(), Error> {
        let snap = self.snapshot();
        match snap.phase {
            ScratchPhase::Opening => {
                self.update_core(|core| core.queue_input(text));
                Ok(())
            }
            ScratchPhase::Ready => {
                let pane = self
                    .port
                    .terminal(&snap.pane_id)
                    .ok_or_else(|| Error::PaneNotFound(snap.pane_id.as_str().to_owned()))?;
                let _ = pane.send_raw_bytes(text.as_bytes());
                Ok(())
            }
            ScratchPhase::Hidden | ScratchPhase::NeedsSpace => Err(Error::InvalidIntent(
                String::from("Scratch terminal is not open."),
            )),
            _ => Err(Error::InvalidIntent(String::from(
                "Scratch terminal is not ready.",
            ))),
        }
    }

    /// Exposes measured stage geometry so the default 40% sheet height and grid stay consistent
    /// with the sheet geometry contract (`SIGO-1190`). Never resizes layout panes/PTYs.
    pub(super) fn set_stage_geometry(&mut self, width: f64, height: f64) -> ScratchSnapshot {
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
    pub(super) fn set_sheet_height(&mut self, height_px: f64) -> ScratchSnapshot {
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
        save_sheet_height(
            &self.sheet_store_path,
            crate::numeric::f32_from_u32(snap.height_px),
        );
        snap
    }

    /// Reports the measured sheet outer size so the Scratch PTY grid matches it exactly.
    pub(super) fn set_sheet_size(&mut self, width_px: f64, height_px: f64) -> ScratchSnapshot {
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
            && let Some(pane) = self.port.terminal(pane_id)
        {
            let vm = pane.view_model();
            // This grid comes from nominal cell sizes; only a measured one mounts a pane.
            if !pane.awaits_first_mount() && (vm.cols != grid.0 || vm.rows != grid.1) {
                pane.resize(grid.0, grid.1, 0, 0);
                self.port.sync();
            }
        }
    }
}
