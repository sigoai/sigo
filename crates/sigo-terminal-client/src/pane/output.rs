use super::{
    Arc, CaptureScope, Duration, FileUploadStatus, Ordering, PaneCore, PasteResult,
    SEARCH_REFRESH_MS, TerminalEvent, TerminalPane, UploadReceipt, VtEvent,
    shell_escape_posix_path,
};

impl TerminalPane {
    /// Feeds downstream PTY output bytes into `sigo-vt`, drains events/answers, and wakes the
    /// render thread ONLY if the pane is currently visible.
    pub(crate) fn on_output(&self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        self.output_bytes
            .fetch_add(bytes.len() as u64, Ordering::Relaxed);
        {
            let mut core = self.lock_core();
            core.resume.on_output_bytes(bytes.len());
            let scrollback_before = core.scrollback.snapshot();
            core.vt.feed(bytes);
            {
                let PaneCore { vt, scrollback, .. } = &mut *core;
                let _ = scrollback.sync(vt);
            }
            let events = core.vt.take_events();
            let mut vm_changed = false;
            for ev in events {
                match ev {
                    VtEvent::Bell => {
                        core.bell_count = core.bell_count.saturating_add(1);
                        vm_changed = true;
                    }
                    VtEvent::Title(title) => {
                        if core.title != title {
                            core.title = title;
                            vm_changed = true;
                        }
                    }
                    VtEvent::ClipboardWrite { data, .. } => {
                        core.clipboard_writes.push(data);
                    }
                }
            }
            let answers = core.vt.take_answers();
            let mut actions = Vec::new();
            for answer in answers {
                actions.extend(
                    core.machine
                        .transition(TerminalEvent::VtReply { data: answer }),
                );
            }
            let captured_flags = core.vt.capture(false).ok().map(|state| {
                (
                    state.cursor.password_input,
                    state.placements.len(),
                    state.input_modes(),
                    state.scrollback_trimmed,
                )
            });
            if let Some((pwd, kitty_count, vt_modes, trimmed)) = captured_flags {
                core.scrollback.note_trimmed(trimmed);
                self.note_vt_modes_locked(&mut core, vt_modes);
                if core.password_input != pwd {
                    core.password_input = pwd;
                    vm_changed = true;
                }
                if core.kitty_placement_count != kitty_count {
                    core.kitty_placement_count = kitty_count;
                    vm_changed = true;
                }
            }
            core.next_capture = CaptureScope::Full;
            // Output can move the viewport to or off either end without a scroll: a program
            // enters the alternate screen, or old rows are dropped. The row count alone changes
            // with every line, so it does not publish.
            let scrollback_after = core.scrollback.snapshot();
            vm_changed |= (
                scrollback_before.at_bottom,
                scrollback_before.history_boundary,
            ) != (
                scrollback_after.at_bottom,
                scrollback_after.history_boundary,
            );
            if vm_changed {
                self.publish_view_model_locked(&core);
            }
            self.dispatch_locked(&core, actions);
        }
        self.mark_dirty_and_wake();
    }

    /// Brings the matches of an open search up to date with new output, without moving the viewport.
    pub(crate) fn schedule_search_refresh(self: &Arc<Self>) {
        if !self.lock_core().search.is_active()
            || self.search_refresh_pending.swap(true, Ordering::AcqRel)
        {
            return;
        }
        let pane = Arc::downgrade(self);
        let shutdown = self.shutdown.clone();
        drop(self.tracker.spawn(async move {
            tokio::select! {
                () = shutdown.cancelled() => {}
                () = tokio::time::sleep(Duration::from_millis(SEARCH_REFRESH_MS)) => {
                    if let Some(pane) = pane.upgrade() {
                        pane.refresh_search();
                    }
                }
            }
        }));
    }

    fn refresh_search(&self) {
        self.search_refresh_pending.store(false, Ordering::Release);
        {
            let mut core = self.lock_core();
            let PaneCore { vt, search, .. } = &mut *core;
            if let Err(error) = search.refresh(vt) {
                tracing::warn!(%error, "terminal search did not refresh");
            }
            core.next_capture = CaptureScope::Full;
            self.publish_view_model_locked(&core);
        }
        self.mark_dirty_and_wake();
    }

    pub(crate) fn on_paste_result(&self, paste_id: u32, result: PasteResult) {
        self.settle_paste_locked(&mut self.lock_core(), paste_id, result);
    }

    pub(crate) fn on_file_uploaded(&self, paste_id: u32, status: FileUploadStatus) {
        let insert_path = {
            let mut core = self.lock_core();
            let should_insert = match &status {
                FileUploadStatus::Done { path } => {
                    if core.pending_file_insert_ids.remove(&paste_id) {
                        Some(shell_escape_posix_path(path))
                    } else {
                        None
                    }
                }
                FileUploadStatus::Rejected
                | FileUploadStatus::Failed
                | FileUploadStatus::Unsupported => {
                    core.pending_file_insert_ids.remove(&paste_id);
                    None
                }
                FileUploadStatus::Progress { .. } => None,
            };
            core.upload_receipts
                .push(UploadReceipt::File { paste_id, status });
            should_insert
        };
        if let Some(escaped_path) = insert_path {
            let _ = self.paste_text(&escaped_path);
        }
    }
}
