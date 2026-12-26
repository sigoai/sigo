use super::{
    ActiveInfo, CompleteOpen, CoreId, EnvironmentId, FilesRootTarget, PaneId, Phase,
    PlacementPhase, ProjectedTerminalInfo, ScratchCore, ScratchKey, ScratchSession,
    ScratchTerminalInfo, ShellExitOutcome, TerminalId,
};

impl ScratchCore {
    pub(crate) fn find_session_by_root(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        root: &str,
    ) -> Option<ScratchSession> {
        self.sessions
            .get(&ScratchKey {
                environment_id: environment_id.to_owned(),
                core_id: core_id.to_owned(),
                root: root.to_owned(),
            })
            .cloned()
    }

    pub(crate) fn find_session_for_target(
        &self,
        target: &FilesRootTarget,
    ) -> Option<ScratchSession> {
        let index_key = (
            target.environment_id.clone(),
            target.core_id.clone(),
            target.target_key(),
        );
        if let Some(key) = self.target_index.get(&index_key)
            && let Some(session) = self.sessions.get(key)
        {
            return Some(session.clone());
        }
        let root_hint = target.root_path_hint.trim();
        if !root_hint.is_empty() {
            return self.find_session_by_root(&target.environment_id, &target.core_id, root_hint);
        }
        None
    }

    pub(crate) fn remove_session(&mut self, key: &ScratchKey) -> Option<ScratchSession> {
        let removed = self.sessions.remove(key);
        self.target_index.retain(|_, value| value != key);
        removed
    }

    pub(crate) fn invalidate_session_pane(
        &mut self,
        pane_id: &PaneId,
        terminal_id: Option<&TerminalId>,
    ) {
        let keys: Vec<ScratchKey> = self
            .sessions
            .iter()
            .filter(|(_, s)| &s.pane_id == pane_id || Some(&s.terminal_id) == terminal_id)
            .map(|(k, _)| k.clone())
            .collect();
        for key in keys {
            self.remove_session(&key);
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "state transition carries resolved terminal identity and target metadata"
    )]
    pub(crate) fn complete_open(
        &mut self,
        generation: u64,
        info: &ScratchTerminalInfo,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        target: &FilesRootTarget,
        pane_id: PaneId,
        foreground_busy: bool,
    ) -> CompleteOpen {
        if self.generation != generation
            || !matches!(self.phase, Phase::Opening { generation: g } if g == generation)
        {
            return CompleteOpen::Stale;
        }
        let key = ScratchKey {
            environment_id: environment_id.to_owned(),
            core_id: core_id.to_owned(),
            root: info.root.clone(),
        };
        let previous = self.sessions.get(&key).cloned();
        let previous_pane = previous
            .as_ref()
            .filter(|old| old.pane_id != pane_id)
            .map(|old| old.pane_id.clone());
        if let Some(old_pane) = &previous_pane {
            self.invalidate_session_pane(old_pane, None);
        }
        let session = ScratchSession {
            environment_id: environment_id.to_owned(),
            core_id: core_id.to_owned(),
            root_path: info.root.clone(),
            name: info.name.clone(),
            pane_id: pane_id.clone(),
            terminal_id: info.terminal_id.clone(),
            space_id: target.space_id.clone(),
            source: target.source.clone(),
            target_key: target.target_key(),
            foreground_busy,
            terminal_live: true,
        };
        self.sessions.insert(key.clone(), session);
        self.target_index.insert(
            (
                environment_id.to_owned(),
                core_id.to_owned(),
                target.target_key(),
            ),
            key,
        );
        let resolved_target = target.clone().with_hint(&info.root, &info.name);
        self.retained_target = Some(resolved_target.clone());
        self.root_available = true;
        self.active = Some(ActiveInfo {
            environment_id: environment_id.to_owned(),
            core_id: core_id.to_owned(),
            pane_id: Some(pane_id),
            terminal_id: Some(info.terminal_id.clone()),
            root: info.root.clone(),
            name: info.name.clone(),
            space_id: target.space_id.clone(),
            source: target.source.clone(),
            target_key: target.target_key(),
        });
        self.active_target = Some(resolved_target);
        self.phase = Phase::Ready { generation };
        self.error.clear();
        self.recovery_action.clear();
        self.focus_target = String::from("scratch-input");
        self.pending_input_bytes = 0;
        let flush: Vec<String> = self.pending_input.drain(..).collect();
        self.pending_input_bytes = 0;
        CompleteOpen::Applied {
            flush,
            previous_pane,
        }
    }

    pub(crate) fn fail_open(&mut self, generation: u64, message: String, recovery: String) -> bool {
        if self.generation != generation
            || !matches!(self.phase, Phase::Opening { generation: g } if g == generation)
        {
            return false;
        }
        self.phase = Phase::Error {
            recovery: recovery.clone(),
        };
        self.error = message;
        self.recovery_action = recovery;
        self.pending_input.clear();
        self.pending_input_bytes = 0;
        self.pending_held_paste = None;
        self.search_open = false;
        self.focus_target = String::from("scratch-input");
        self.paste_generation = self.paste_generation.saturating_add(1);
        true
    }

    pub(crate) fn begin_recovery(&mut self) -> Option<(u64, Option<FilesRootTarget>)> {
        if !matches!(self.phase, Phase::CoreLost) {
            return None;
        }
        let generation = self.bump_generation();
        self.bump_open_as_pane_generation();
        self.phase = Phase::Opening { generation };
        self.error.clear();
        self.recovery_action.clear();
        self.pending_input.clear();
        self.pending_input_bytes = 0;
        self.pending_held_paste = None;
        self.search_open = false;
        self.focus_target = String::from("scratch-input");
        self.paste_generation = self.paste_generation.saturating_add(1);
        Some((generation, self.active_target.clone()))
    }

    pub(crate) fn retry(&mut self) -> Option<(u64, Option<FilesRootTarget>)> {
        if !self.connectivity.connected {
            return None;
        }
        match self.phase {
            Phase::CoreLost | Phase::Error { .. } => {
                let generation = self.bump_generation();
                self.bump_open_as_pane_generation();
                self.phase = Phase::Opening { generation };
                self.error.clear();
                self.recovery_action.clear();
                self.pending_input.clear();
                self.pending_input_bytes = 0;
                self.pending_held_paste = None;
                self.search_open = false;
                self.focus_target = String::from("scratch-input");
                self.paste_generation = self.paste_generation.saturating_add(1);
                Some((generation, self.active_target.clone()))
            }
            _ => None,
        }
    }

    pub(crate) fn apply_terminal_event(
        &mut self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        term: &ProjectedTerminalInfo,
    ) -> Option<ShellExitOutcome> {
        let is_live = term.state == "live";
        let cwd_key = (
            environment_id.to_owned(),
            core_id.to_owned(),
            term.terminal_id.clone(),
        );
        if is_live {
            if let Some(cwd) = term.cwd.as_deref().filter(|cwd| !cwd.trim().is_empty()) {
                self.terminal_cwds.insert(cwd_key, cwd.to_owned());
            }
        } else {
            self.terminal_cwds.remove(&cwd_key);
        }
        if let Some(scratch) = &term.scratch {
            if scratch.root.is_empty() {
                return None;
            }
            let busy = is_live && scratch.foreground_busy.unwrap_or(false);
            self.busy_roots.insert(
                (
                    environment_id.to_owned(),
                    core_id.to_owned(),
                    scratch.root.clone(),
                ),
                busy,
            );
            let key = ScratchKey {
                environment_id: environment_id.to_owned(),
                core_id: core_id.to_owned(),
                root: scratch.root.clone(),
            };
            if is_live {
                if let Some(session) = self.sessions.get_mut(&key)
                    && session.terminal_id == term.terminal_id
                {
                    session.foreground_busy = busy;
                }
                return None;
            }
            return self.handle_shell_gone(
                environment_id,
                core_id,
                &scratch.root,
                &term.terminal_id,
            );
        }
        if !is_live {
            return self.handle_removed_terminal(environment_id, core_id, &term.terminal_id);
        }
        // A live terminal without the Scratch label is an ordinary layout terminal: Host cleared the
        // label after `Open as pane`. A placement of this app settles by itself; one of another
        // device ends the cached Scratch session here.
        if self.placement == PlacementPhase::Placing {
            return None;
        }
        let mut outcome = self.forget_terminal(environment_id, core_id, &term.terminal_id)?;
        outcome.terminal_live = true;
        Some(outcome)
    }

    pub(crate) fn handle_removed_terminal(
        &mut self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        terminal_id: &TerminalId,
    ) -> Option<ShellExitOutcome> {
        self.terminal_cwds.remove(&(
            environment_id.to_owned(),
            core_id.to_owned(),
            terminal_id.to_owned(),
        ));
        self.forget_terminal(environment_id, core_id, terminal_id)
    }

    /// The terminal is no longer the Scratch of its root.
    pub(crate) fn forget_terminal(
        &mut self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        terminal_id: &TerminalId,
    ) -> Option<ShellExitOutcome> {
        let session = self
            .sessions
            .values()
            .find(|s| {
                &s.environment_id == environment_id
                    && &s.core_id == core_id
                    && &s.terminal_id == terminal_id
            })
            .cloned();
        let active_match = self.active.as_ref().is_some_and(|a| {
            &a.environment_id == environment_id
                && &a.core_id == core_id
                && a.terminal_id.as_ref() == Some(terminal_id)
        });
        if let Some(session) = session {
            self.remove_session(&session.key());
            if active_match
                || self
                    .active
                    .as_ref()
                    .is_some_and(|a| a.root == session.root_path && &a.core_id == core_id)
            {
                return Some(self.clear_active_after_exit(
                    environment_id,
                    core_id,
                    terminal_id,
                    Some(session.pane_id),
                ));
            }
            return None;
        }
        active_match
            .then(|| self.clear_active_after_exit(environment_id, core_id, terminal_id, None))
    }

    pub(crate) fn handle_shell_gone(
        &mut self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        root: &str,
        terminal_id: &TerminalId,
    ) -> Option<ShellExitOutcome> {
        let key = ScratchKey {
            environment_id: environment_id.to_owned(),
            core_id: core_id.to_owned(),
            root: root.to_owned(),
        };
        let removed = self.remove_session(&key);
        self.terminal_cwds.remove(&(
            environment_id.to_owned(),
            core_id.to_owned(),
            terminal_id.to_owned(),
        ));
        self.busy_roots.insert(
            (
                environment_id.to_owned(),
                core_id.to_owned(),
                root.to_owned(),
            ),
            false,
        );
        let active_match = self.active.as_ref().is_some_and(|a| {
            &a.environment_id == environment_id
                && &a.core_id == core_id
                && (a.root == root || a.terminal_id.as_ref() == Some(terminal_id))
        });
        active_match.then(|| {
            self.clear_active_after_exit(
                environment_id,
                core_id,
                terminal_id,
                removed.map(|session| session.pane_id),
            )
        })
    }

    pub(crate) fn clear_active_after_exit(
        &mut self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        terminal_id: &TerminalId,
        pane: Option<PaneId>,
    ) -> ShellExitOutcome {
        let was_open = self.phase.is_shown();
        let pane_to_unmount = self.active_pane_id().or(pane);
        self.finish_exit_state();
        let restore_focus = self.return_focus.take().filter(|_| was_open);
        ShellExitOutcome {
            was_open,
            restore_focus,
            pane_to_unmount,
            terminal_id: terminal_id.clone(),
            environment_id: environment_id.clone(),
            core_id: core_id.clone(),
            terminal_live: false,
        }
    }

    pub(crate) fn finish_exit_state(&mut self) {
        self.bump_generation();
        self.bump_open_as_pane_generation();
        self.phase = Phase::Hidden;
        self.active = None;
        self.pending_input.clear();
        self.pending_input_bytes = 0;
        self.pending_held_paste = None;
        self.search_open = false;
        self.error.clear();
        self.recovery_action.clear();
        self.apply_focus_locked("main-pane");
    }

    pub(crate) fn begin_open_as_pane(
        &mut self,
    ) -> Option<(u64, TerminalId, PaneId, FilesRootTarget)> {
        if self.placement == PlacementPhase::Placing {
            return None;
        }
        let (terminal_id, pane_id) = self.active_terminal_and_pane()?;
        let target = self.active_target.clone()?;
        self.open_as_pane_generation = self.open_as_pane_generation.saturating_add(1);
        self.placement = PlacementPhase::Placing;
        self.error.clear();
        self.recovery_action.clear();
        Some((self.open_as_pane_generation, terminal_id, pane_id, target))
    }

    pub(crate) fn settle_open_as_pane_success(
        &mut self,
        token: u64,
        terminal_id: &TerminalId,
        pane_id: &PaneId,
    ) -> bool {
        if token != self.open_as_pane_generation
            || self.placement == PlacementPhase::Idle
            || !matches!(self.phase, Phase::Ready { .. })
        {
            return false;
        }
        let Some(active) = self.active.as_ref() else {
            return false;
        };
        if active.terminal_id.as_ref() != Some(terminal_id)
            || active.pane_id.as_ref() != Some(pane_id)
        {
            return false;
        }
        let key = active.key();
        if let Some(key) = key {
            self.remove_session(&key);
        }
        self.invalidate_session_pane(pane_id, Some(terminal_id));
        self.bump_generation();
        self.placement = PlacementPhase::Idle;
        self.phase = Phase::Hidden;
        self.active = None;
        self.search_open = false;
        self.error.clear();
        self.recovery_action.clear();
        self.apply_focus_locked("main-pane");
        self.pending_input.clear();
        self.pending_input_bytes = 0;
        self.return_focus = None;
        true
    }

    pub(crate) fn settle_open_as_pane_failure(&mut self, token: u64, message: String) -> bool {
        if token != self.open_as_pane_generation || self.placement == PlacementPhase::Idle {
            return false;
        }
        self.placement = PlacementPhase::Idle;
        if matches!(self.phase, Phase::Ready { .. }) {
            self.error = message;
            self.recovery_action = String::from("retry_open_as_pane");
        }
        true
    }

    pub(crate) fn clear_placement_error(&mut self) {
        if matches!(self.phase, Phase::Ready { .. }) {
            self.error.clear();
            self.recovery_action.clear();
        }
    }

    pub(crate) fn open_as_pane_success_after_stale(
        &mut self,
        terminal_id: &TerminalId,
        pane_id: &PaneId,
    ) {
        self.invalidate_session_pane(pane_id, Some(terminal_id));
        if self.active.as_ref().is_some_and(|a| {
            a.terminal_id.as_ref() == Some(terminal_id) || a.pane_id.as_ref() == Some(pane_id)
        }) {
            self.active = None;
            self.active_target = None;
            if self.phase.is_shown() {
                self.phase = Phase::Hidden;
            }
        }
        if self.placement == PlacementPhase::Placing {
            self.placement = PlacementPhase::Idle;
        }
    }

    #[cfg(test)]
    pub(crate) fn shell_exit_state_for_test(
        &mut self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        root: &str,
        terminal_id: &TerminalId,
    ) {
        let _ = self.handle_shell_gone(environment_id, core_id, root, terminal_id);
    }
}
