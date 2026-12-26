use super::{
    Completion, Computer, Connection, CoreId, EnvironmentId, EnvironmentStreamEvent,
    FilesRootTarget, FocusReturn, LayoutSceneView, Owner, PaneId, PlacementPhase, ScratchPhase,
    ScratchSession, ShellExitOutcome, TerminalId, is_scratch_pane_id, resolve_target_from_scene,
};

impl Owner {
    /// Observes environment directory events to track hidden foreground activity and shell exits
    /// (`Decision 0113`, `SIGO-1189`).
    pub(super) fn observe_environment_event(
        &mut self,
        environment_id: &EnvironmentId,
        event: &EnvironmentStreamEvent,
    ) {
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
                                core.apply_terminal_event(environment_id, &core_snap.core_id, term)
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
                            core.apply_terminal_event(environment_id, core_id, term)
                        {
                            record(outcome, &mut unmount, &mut focus_restores, &mut hide_panes);
                        }
                    }
                    for removed in removes {
                        if let Some(outcome) =
                            core.handle_removed_terminal(environment_id, core_id, removed)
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
                        session.environment_id == *environment_id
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
            self.port.hide_overlay(&pane_id);
            self.port.unmount(&pane_id);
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
                self.pending.spawn(async move {
                    let _ = env
                        .remove_scratch(&env_id_clone, &core_id_clone, &terminal_id_clone)
                        .await;
                    Completion::Finished
                });
            }
        }
        for restore in focus_restores {
            self.restore_focus(restore_generation, restore);
        }
        self.port.sync();
    }

    pub(super) fn on_scene_changed(&mut self, scene: &LayoutSceneView) {
        // The retained Workbench Files root follows only the visible Workbench. While a Workspace
        // Web surface is in front, layout updates do not overwrite it, so Workspace navigation
        // keeps the root that was selected in the window's Workbench (`SIGO-1191`).
        if self.port.page_in_front() {
            return;
        }
        // Layout edits caused by `Open as pane` itself must not switch the Scratch root or
        // invalidate its placement token while the split settles (`SIGO-1191`).
        if self.core.placement == PlacementPhase::Placing {
            return;
        }
        let Some(connected) = self.connected() else {
            return;
        };
        if scene.core_id != connected.core_id {
            return;
        }
        let current_retained = self.core.retained_target.clone();
        let resolved = resolve_target_from_scene(
            scene,
            &connected.environment_id,
            &connected.core_id,
            current_retained.as_ref(),
        );
        let snap = self.snapshot();
        let current_target_key = self
            .core
            .active_target
            .as_ref()
            .map(FilesRootTarget::target_key);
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

    pub(super) fn switch_root_to(&mut self, target: FilesRootTarget) {
        let old_pane = self.snapshot().pane_id;
        if is_scratch_pane_id(&old_pane) {
            self.port.hide_overlay(&old_pane);
        }
        let scene = self.port.scene();
        let cached = self.cached_session_for_target(&target, scene.as_ref());
        let valid_cached = cached.and_then(|session| {
            self.port
                .terminal(&session.pane_id)
                .is_some_and(|pane| pane.view_model().terminal_id == session.terminal_id)
                .then_some(session)
        });
        let (_, snap) = self.update_core(|core| {
            core.refresh_root_available(Some(&target));
            core.start_open(Some(target.clone()), valid_cached, None, true)
        });
        self.port.suspend_web_focus();
        if snap.phase == ScratchPhase::Ready {
            let session = self.core.find_session_for_target(&target);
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

    pub(super) fn on_connectivity_changed(
        &mut self,
        computer: &Computer,
        connected: Option<Connection>,
    ) {
        let previous = { self.core.connectivity.clone() };
        let env_id = connected.as_ref().map_or_else(
            || self.port.environment_id(),
            |h| Some(h.environment_id.clone()),
        );
        let core_id = connected.as_ref().map(|h| h.core_id.clone());
        let epoch = connected.as_ref().map_or(0, |h| h.epoch);
        let input_allowed = computer.input_allowed;
        let is_connected = connected.is_some() && input_allowed;
        let disabled_reason = if is_connected {
            ""
        } else if computer.offline {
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
                    &computer.core_phase,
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
                        &computer.core_phase,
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

        let retained = self.core.retained_target.clone();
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
                &computer.core_phase,
                root_available,
            );
        });
        if was_core_lost {
            self.recover_after_connect(computer, connected);
        }
    }

    pub(super) fn recover_after_connect(
        &mut self,
        computer: &Computer,
        connected: Option<Connection>,
    ) {
        if !computer.input_allowed {
            return;
        }
        let Some(connected) = connected else {
            return;
        };
        let env_id = connected.environment_id.clone();
        let core_id = connected.core_id.clone();
        let retained = self.core.retained_target.clone();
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
}
