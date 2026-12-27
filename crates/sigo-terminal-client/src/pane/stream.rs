use super::{
    CaptureScope, ControlHolder, ControlOwner, GridSize, LaneSender, Ordering, PaneCore,
    ResumeDisposition, TakeResult, Terminal, TerminalEvent, TerminalGrid, TerminalPane,
    TerminalResumeCursor, UnmountReason, forget_own_pty_size, map_control_holders,
    map_control_owner, map_take_result, map_unmount_reason, read_input_modes,
};

impl TerminalPane {
    pub(crate) fn on_resume_started(&self, cursor: TerminalResumeCursor, snapshot: bool) {
        let mut core = self
            .core
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let disposition = core.resume.on_resume_started(cursor, snapshot);
        if disposition == ResumeDisposition::ResetForFreshSnapshot {
            let grid = core.vt_grid;
            if let Ok(mut fresh_vt) = Terminal::new(grid.cols, grid.rows, core.scrollback_config) {
                core.vt_modes = read_input_modes(&mut fresh_vt);
                core.vt = fresh_vt;
                core.scrollback.note_trimmed(false);
                {
                    let PaneCore { vt, scrollback, .. } = &mut *core;
                    let _ = scrollback.sync(vt);
                }
                core.next_capture = CaptureScope::Full;
            }
        }
        self.publish_view_model_locked(&core);
    }

    pub(crate) fn reattach_and_remount(&self, new_tx: LaneSender) {
        self.pending_redraw_token.store(0, Ordering::Release);
        {
            let mut core = self.lock_core();
            *self
                .upstream_tx
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = new_tx;
            forget_own_pty_size(&mut core);
            let actions = core.machine.transition(TerminalEvent::Remount);
            self.refuse_waiting_uploads_locked(&mut core);
            core.unmounted_reason = None;
            core.next_capture = CaptureScope::Full;
            self.publish_view_model_locked(&core);
            self.dispatch_locked(&core, actions);
        }
    }

    pub(crate) fn on_mounted(&self) {
        {
            let mut core = self.lock_core();
            let actions = core.machine.transition(TerminalEvent::MountedAck);
            self.publish_view_model_locked(&core);
            self.dispatch_locked(&core, actions);
        }
    }

    /// The PTY has a size this pane did not ask for after its resize `seq`. Never resizes it back:
    /// that waits for the user (ADR-0016).
    pub(crate) fn on_pty_moved(&self, seq: u32, grid: GridSize) {
        let mut core = self.lock_core();
        let actions = core
            .machine
            .transition(TerminalEvent::PtyMoved { seq, grid });
        self.dispatch_locked(&core, actions);
    }

    /// The PTY has this size from here on in the output.
    pub(crate) fn on_pty_size(&self, grid: GridSize) {
        {
            let mut core = self.lock_core();
            core.pty_grid = Some(grid);
            if !self.fit_vt_locked(&mut core) {
                return;
            }
            self.publish_view_model_locked(&core);
        }
        self.mark_dirty_and_wake();
    }

    /// Sizes the local VT: to the pane's own grid while it holds control, else to the PTY's, so an
    /// observed screen is drawn as the program laid it out. Returns whether the size changed.
    pub(super) fn fit_vt_locked(&self, core: &mut PaneCore) -> bool {
        let own = core.machine.grid();
        let target = if core.machine.is_controlled() {
            own
        } else {
            core.pty_grid.or(own)
        };
        match target {
            Some(grid) if grid != core.vt_grid => {
                self.resize_vt_locked(core, grid);
                true
            }
            _ => false,
        }
    }

    pub(super) fn resize_vt_locked(&self, core: &mut PaneCore, grid: GridSize) {
        let (width, height) = core.vt_cell.map_or((0, 0), |cell| {
            (u32::from(cell.width), u32::from(cell.height))
        });
        let _ = core.vt.resize(grid.cols, grid.rows, width, height);
        if core.vt_grid != grid {
            // The new size replaces the one that a redraw still has to restore.
            self.pending_redraw_token.store(0, Ordering::Release);
        }
        core.vt_grid = grid;
        let PaneCore { vt, scrollback, .. } = core;
        let _ = scrollback.sync(vt);
        core.next_capture = CaptureScope::Full;
    }

    pub(crate) fn on_control(
        &self,
        epoch: u32,
        take_id: u32,
        take: TakeResult,
        grid: Option<TerminalGrid>,
        owner: ControlOwner,
        viewers: &[ControlHolder],
    ) {
        if !matches!(owner, ControlOwner::SelfOwned) {
            self.pending_redraw_token.store(0, Ordering::Release);
        }
        let take_outcome = map_take_result(take);
        let lease_owner = map_control_owner(owner);
        let mapped_viewers = map_control_holders(viewers);
        let changed = {
            let mut core = self.lock_core();
            let before = core.machine.state().phase();
            let actions = core.machine.transition(TerminalEvent::ControlUpdate {
                epoch,
                take_id,
                take: take_outcome,
                grid: grid.map(|grid| GridSize::new(grid.cols, grid.rows)),
                owner: lease_owner,
            });
            let _ = core.machine.transition(TerminalEvent::ViewersUpdated {
                viewers: mapped_viewers,
            });
            let refitted = self.fit_vt_locked(&mut core);
            self.publish_view_model_locked(&core);
            self.dispatch_locked(&core, actions);
            self.send_waiting_uploads_locked(&mut core);
            if core.machine.is_observing() {
                self.refuse_waiting_uploads_locked(&mut core);
            }
            refitted || core.machine.state().phase() != before
        };
        if changed {
            self.mark_dirty_and_wake();
        }
    }

    pub(crate) fn on_unmounted(&self, reason: UnmountReason) {
        self.pending_redraw_token.store(0, Ordering::Release);
        let mut core = self.lock_core();
        core.unmounted_reason = Some(reason);
        forget_own_pty_size(&mut core);
        let _ = core.machine.transition(TerminalEvent::Unmounted {
            cause: map_unmount_reason(reason),
        });
        self.refuse_waiting_uploads_locked(&mut core);
        self.publish_view_model_locked(&core);
    }

    pub(crate) fn on_stream_reset(&self) {
        let mut core = self.lock_core();
        let _ = core.machine.transition(TerminalEvent::StreamReset);
        self.refuse_waiting_uploads_locked(&mut core);
        self.publish_view_model_locked(&core);
    }

    pub(crate) fn send_unmount(&self) {
        {
            let mut core = self.lock_core();
            let actions = core.machine.transition(TerminalEvent::UnmountRequested);
            self.publish_view_model_locked(&core);
            self.dispatch_locked(&core, actions);
        }
    }
}
