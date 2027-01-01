use super::{
    CaptureScope, ControlState, CtrlVDecision, KeyInput, KeyboardAccessMode, LineEdit,
    MAX_PENDING_TEXT_BYTES, OptionAsAlt, Ordering, PaneCore, PendingTextSubmission, TerminalEvent,
    TerminalPane, decide_ctrl_v, encode_text_paste,
};

impl TerminalPane {
    /// Updates the macOS `OptionAsAlt` policy (`DP-102`).
    pub fn set_option_as_alt(&self, mode: OptionAsAlt) {
        self.lock_core().option_as_alt = mode;
    }

    /// Returns the active macOS `OptionAsAlt` policy.
    #[must_use]
    pub fn option_as_alt(&self) -> OptionAsAlt {
        self.lock_core().option_as_alt
    }

    /// Updates terminal keyboard access mode (`DP-101`: `Shift+Escape` -> `Output`, `Enter` -> `Input`).
    pub fn set_keyboard_access(&self, mode: KeyboardAccessMode) {
        let mut core = self.lock_core();
        if core.keyboard_access != mode {
            core.keyboard_access = mode;
            self.publish_view_model_locked(&core);
        }
    }

    /// Returns the active keyboard access mode.
    #[must_use]
    pub fn keyboard_access(&self) -> KeyboardAccessMode {
        self.lock_core().keyboard_access
    }

    /// Returns `true` when the VT reports a password prompt (no-echo input, `NT-10`).
    #[must_use]
    pub fn is_password_input(&self) -> bool {
        self.lock_core().password_input
    }

    /// Evaluates the `Ctrl+V` paste-key policy (`DP-085..087`, `DP-089`).
    #[must_use]
    pub fn decide_ctrl_v(&self, composing_ime: bool) -> CtrlVDecision {
        let core = self.lock_core();
        decide_ctrl_v(core.is_remote_machine, composing_ime)
    }

    /// Encodes a native keyboard event via `sigo-vt::KeyEncoder` against this terminal's live
    /// modes, snaps scrollback to bottom (`NT-01`), clears selection, and sends bytes upstream.
    pub fn send_key(&self, input: &KeyInput<'_>, option_as_alt: OptionAsAlt) -> usize {
        if self.input_gated.load(Ordering::Acquire) {
            return 0;
        }
        let (encoded, snapped) = {
            let mut core = self.lock_core();
            let encoded = {
                let PaneCore {
                    vt, key_encoder, ..
                } = &mut *core;
                key_encoder.encode_for_terminal(input, vt, option_as_alt)
            };
            if encoded.is_empty() {
                return 0;
            }
            let snapped = self.snap_to_bottom_locked(&mut core);
            let _ = core.selection.clear();
            if snapped {
                core.next_capture = CaptureScope::Full;
            }
            let len = encoded.len();
            if !self.submit_input_locked(&mut core, encoded) {
                return 0;
            }
            (len, snapped)
        };
        self.record_typed();
        if snapped {
            self.mark_dirty_and_wake();
        }
        encoded
    }

    /// Encodes a native key using this pane's configured `OptionAsAlt` setting (`DP-102`).
    pub fn send_key_with_pane_option(&self, input: &KeyInput<'_>) -> usize {
        let opt = self.option_as_alt();
        self.send_key(input, opt)
    }

    /// Sends a line-editing shortcut: readline bytes while the program keeps the legacy
    /// keyboard protocol, or the encoded key once it negotiated Kitty keyboard flags.
    pub fn send_edit_key(&self, edit: LineEdit, input: &KeyInput<'_>) -> usize {
        let kitty_flags = self.lock_core().vt_modes.kitty_flags;
        match edit.legacy_bytes(kitty_flags) {
            Some(bytes) => self.send_raw_bytes(bytes),
            None => self.send_key_with_pane_option(input),
        }
    }

    /// Sends UTF-8 text bytes directly to the terminal (committed IME text and automation).
    pub fn send_text(&self, text: &str) -> usize {
        self.send_raw_bytes(text.as_bytes())
    }

    /// Sends raw encoded input bytes to the terminal (snapping scrollback to bottom).
    pub fn send_raw_bytes(&self, bytes: &[u8]) -> usize {
        let sent = self.send_input_bytes(bytes);
        if sent > 0 {
            self.record_typed();
        }
        sent
    }

    pub(super) fn send_input_bytes(&self, bytes: &[u8]) -> usize {
        if bytes.is_empty() || self.input_gated.load(Ordering::Acquire) {
            return 0;
        }
        let snapped = {
            let mut core = self.lock_core();
            let snapped = self.snap_to_bottom_locked(&mut core);
            if snapped {
                core.next_capture = CaptureScope::Full;
            }
            if !self.submit_input_locked(&mut core, bytes.to_vec()) {
                return 0;
            }
            snapped
        };
        if snapped {
            self.mark_dirty_and_wake();
        }
        bytes.len()
    }

    // An unmeasured pane can still queue input, but an ended mount cannot. A refused
    // paste must not look like a successful send or leave an echo pending.
    fn submit_input_locked(&self, core: &mut PaneCore, data: Vec<u8>) -> bool {
        if matches!(core.machine.state(), ControlState::Unmounted)
            && !core.machine.awaits_first_mount()
        {
            return false;
        }
        let len = data.len();
        let actions = core.machine.transition(TerminalEvent::UserInput { data });
        let accepted = self.dispatch_locked(core, actions);
        if accepted {
            self.input_bytes.fetch_add(len as u64, Ordering::Relaxed);
            self.pending_key_echo.store(true, Ordering::Release);
        }
        // Published last, so that the view model counts this input.
        self.publish_view_model_locked(core);
        accepted
    }

    /// Submits one buffered ordinary-text record directly to a live, held lease. This
    /// deliberately bypasses the terminal machine's queue for input that may request control.
    pub fn submit_pending_text(&self, text: &str, secure_entry: bool) -> PendingTextSubmission {
        let mut core = self.lock_core();
        let tx = self
            .upstream_tx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if tx.is_closed() || core.unmounted_reason.is_some() {
            return PendingTextSubmission::Disconnected;
        }
        if self.is_input_gated() || !core.machine.is_controlled() {
            return PendingTextSubmission::NotReady;
        }
        if secure_entry || core.password_input {
            return PendingTextSubmission::Secure;
        }
        if text.is_empty() {
            return PendingTextSubmission::Submitted;
        }
        assert!(
            text.len() <= MAX_PENDING_TEXT_BYTES,
            "pending text must fit in one record"
        );
        let actions = core.machine.transition(TerminalEvent::UserInput {
            data: text.as_bytes().to_vec(),
        });
        // A held pane sends the input at once, after its own size if another viewer moved the PTY.
        for record in actions
            .into_iter()
            .filter_map(|a| self.upstream_record(&core, a))
        {
            if tx.send(record).is_err() {
                return PendingTextSubmission::Disconnected;
            }
        }
        let snapped = self.snap_to_bottom_locked(&mut core);
        self.input_bytes
            .fetch_add(text.len() as u64, Ordering::Relaxed);
        self.pending_key_echo.store(true, Ordering::Release);
        self.publish_view_model_locked(&core);
        drop(tx);
        drop(core);
        self.record_typed();
        if snapped {
            self.mark_dirty_and_wake();
        }
        PendingTextSubmission::Submitted
    }

    /// Pastes UTF-8 text with DEC 2004 bracketed-paste framing, taking control on `Observing` panes
    /// and snapping scrollback to bottom (`NT-03`, `DP-093..096`). Empty text is a silent no-op.
    pub fn paste_text(&self, text: &str) -> usize {
        if text.is_empty() {
            return 0;
        }
        let bracketed = self.lock_core().vt_modes.modes.bracketed_paste();
        let payload = encode_text_paste(text, bracketed);
        self.send_raw_bytes(&payload)
    }

    /// Whether input was refused since the last call because too much waited for control.
    pub fn take_input_refusal(&self) -> bool {
        self.input_refused.swap(false, Ordering::AcqRel)
    }
}
