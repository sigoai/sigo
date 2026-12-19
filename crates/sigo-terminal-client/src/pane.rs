//! Single-pane VT, key encoding, and control-lease driver for `sigo-terminal-client`.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_records::records::{
    ControlHolder, ControlOwner, MAX_TERMINAL_IMAGE_BYTES, PasteResult, TERMINAL_IMAGE_CHUNK_BYTES,
    TakeResult, TerminalGrid, TerminalImageType, TerminalResumeCursor, UnmountReason,
    UpstreamRecord,
};
use sigo_terminal_machine::{
    CellSize, GridSize, LeaseOwner, TakeOutcome, TerminalAction, TerminalEvent, TerminalMachine,
};
use sigo_vt::{
    KeyEncoder, KeyInput, OptionAsAlt, RenderState, ScrollbackConfig, Terminal,
    TerminalEvent as VtEvent,
};
use tokio::sync::{mpsc, oneshot, watch};

use crate::resume::{PaneResumeState, ResumeDisposition};
use crate::types::{
    PaneGridText, TerminalAddress, TerminalClientError, TerminalPaneConfig, TerminalViewModel,
    WakeSink,
};

struct PaneCore {
    vt: Terminal,
    scrollback: ScrollbackConfig,
    key_encoder: KeyEncoder,
    machine: TerminalMachine,
    resume: PaneResumeState,
    auto_take: bool,
    title: String,
    bell_count: u64,
    synchronized_output: bool,
    unmounted_reason: Option<UnmountReason>,
    needs_full_render: bool,
}

/// Thread-safe handle for one mounted terminal pane.
///
/// Owns `sigo-vt::Terminal`, `sigo-vt::KeyEncoder`, and `sigo-terminal-machine::TerminalMachine`.
/// Output bytes are fed straight into `sigo-vt` and rendered via [`Self::with_render_state`] —
/// terminal bytes never cross into JS.
pub struct TerminalPane {
    pane_id: String,
    mount_id: u32,
    address: TerminalAddress,
    upstream_tx: Mutex<mpsc::UnboundedSender<UpstreamRecord>>,
    core: Mutex<PaneCore>,
    wake_sink: Mutex<Option<Arc<dyn WakeSink>>>,
    visible: AtomicBool,
    focused: AtomicBool,
    input_gated: AtomicBool,
    pending_key_echo: AtomicBool,
    dirty_generation: AtomicU64,
    output_bytes: AtomicU64,
    input_bytes: AtomicU64,
    next_paste_id: AtomicU32,
    pending_pastes: Mutex<HashMap<u32, oneshot::Sender<PasteResult>>>,
    view_model_tx: watch::Sender<TerminalViewModel>,
}

impl TerminalPane {
    pub(crate) fn new(
        mount_id: u32,
        config: &TerminalPaneConfig,
        upstream_tx: mpsc::UnboundedSender<UpstreamRecord>,
    ) -> Result<Self, TerminalClientError> {
        let cols = config.cols.max(1);
        let rows = config.rows.max(1);
        let mut vt = Terminal::new(cols, rows, config.scrollback)?;
        if config.cell_width_px > 0 && config.cell_height_px > 0 {
            let _ = vt.resize(
                cols,
                rows,
                u32::from(config.cell_width_px),
                u32::from(config.cell_height_px),
            );
        }
        let key_encoder = KeyEncoder::new()?;
        let mut machine = TerminalMachine::new();
        let _ = machine.transition(TerminalEvent::FocusChanged {
            focused: config.focused,
        });
        let cell = (config.cell_width_px > 0 && config.cell_height_px > 0).then_some(CellSize {
            width: config.cell_width_px,
            height: config.cell_height_px,
        });
        let actions = machine.transition(TerminalEvent::MountRequested {
            grid: GridSize::new(cols, rows),
            cell,
            // Keep upstream visibility active on mount so `sigo-vt` stays continuously fed even
            // when a tab or window starts hidden (ADR-0087 section 4). Local GPU rendering is
            // gated independently by `self.visible`.
            visible: true,
            auto_take: config.auto_take,
        });

        let initial_vm = TerminalViewModel {
            pane_id: config.pane_id.clone(),
            terminal_id: config.address.terminal_id.clone(),
            title: String::new(),
            cols,
            rows,
            visible: config.visible,
            focused: config.focused,
            control_state: machine.state().label(),
            other_holder: None,
            synchronized_output: false,
            bell_count: 0,
            output_bytes: 0,
            input_bytes: 0,
            resumed_count: 0,
            input_gated: false,
            unmounted_reason: None,
        };
        let (view_model_tx, _) = watch::channel(initial_vm);

        let pane = Self {
            pane_id: config.pane_id.clone(),
            mount_id,
            address: config.address.clone(),
            upstream_tx: Mutex::new(upstream_tx),
            core: Mutex::new(PaneCore {
                vt,
                scrollback: config.scrollback,
                key_encoder,
                machine,
                resume: PaneResumeState::default(),
                auto_take: config.auto_take,
                title: String::new(),
                bell_count: 0,
                synchronized_output: false,
                unmounted_reason: None,
                needs_full_render: true,
            }),
            wake_sink: Mutex::new(None),
            visible: AtomicBool::new(config.visible),
            focused: AtomicBool::new(config.focused),
            input_gated: AtomicBool::new(false),
            pending_key_echo: AtomicBool::new(false),
            dirty_generation: AtomicU64::new(1),
            output_bytes: AtomicU64::new(0),
            input_bytes: AtomicU64::new(0),
            next_paste_id: AtomicU32::new(1),
            pending_pastes: Mutex::new(HashMap::new()),
            view_model_tx,
        };
        pane.dispatch_actions(actions);
        Ok(pane)
    }

    /// Stable UI pane identifier.
    #[must_use]
    pub fn pane_id(&self) -> &str {
        &self.pane_id
    }

    /// Protocol mount identifier on its `TerminalRecords` stream.
    #[must_use]
    pub const fn mount_id(&self) -> u32 {
        self.mount_id
    }

    /// Target terminal address.
    #[must_use]
    pub fn address(&self) -> &TerminalAddress {
        &self.address
    }

    /// Whether this pane is currently visible.
    #[must_use]
    pub fn is_visible(&self) -> bool {
        self.visible.load(Ordering::Acquire)
    }

    /// Whether this pane currently holds keyboard focus.
    #[must_use]
    pub fn is_focused(&self) -> bool {
        self.focused.load(Ordering::Acquire)
    }

    /// Returns `true` when a keystroke echo is awaited (used for Gate 8 immediate echo wake).
    #[must_use]
    pub fn has_pending_key_echo(&self) -> bool {
        self.pending_key_echo.load(Ordering::Acquire)
    }

    /// Returns the active rev-7 resume cursor for this pane, if one has been negotiated.
    #[must_use]
    pub fn resume_cursor(&self) -> Option<TerminalResumeCursor> {
        self.core
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .resume
            .cursor()
    }

    /// Gates or ungates user input delivery (e.g. while local core or Host daemon is disconnected,
    /// DP-001 / DP-024). While gated, keys are dropped without leaking to the PTY.
    pub fn set_input_gated(&self, gated: bool) {
        let prev = self.input_gated.swap(gated, Ordering::AcqRel);
        if prev == gated {
            return;
        }
        let core = self
            .core
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        self.publish_view_model_locked(&core);
    }

    /// Whether user input is currently gated.
    #[must_use]
    pub fn is_input_gated(&self) -> bool {
        self.input_gated.load(Ordering::Acquire)
    }

    /// Monotonic counter incremented whenever VT content or visibility requires redraw.
    #[must_use]
    pub fn dirty_generation(&self) -> u64 {
        self.dirty_generation.load(Ordering::Acquire)
    }

    /// Returns the latest pure view-model snapshot (zero terminal bytes).
    #[must_use]
    pub fn view_model(&self) -> TerminalViewModel {
        self.view_model_tx.borrow().clone()
    }

    /// Subscribes to view-model snapshot updates.
    #[must_use]
    pub fn subscribe_view_model(&self) -> watch::Receiver<TerminalViewModel> {
        self.view_model_tx.subscribe()
    }

    /// Attaches or clears the render-thread wake callback (`sigo-native` owns the render thread).
    pub fn set_wake_sink(&self, sink: Option<Arc<dyn WakeSink>>) {
        let mut guard = self
            .wake_sink
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = sink;
        let should_wake = guard.is_some() && self.visible.load(Ordering::Acquire);
        drop(guard);
        if should_wake {
            self.notify_render_if_visible();
        }
    }

    /// Updates local presentation visibility (tab switch, window occlusion/minimize).
    ///
    /// While hidden, `feed_output` keeps feeding `sigo-vt` without waking the render thread (0 GPU
    /// renders, 0 drawables per ADR-0087 section 4). Transitioning `false -> true` forces a full
    /// render and wakes the render thread immediately so the first frame displays current VT state.
    pub fn set_visible(&self, visible: bool) {
        let prev = self.visible.swap(visible, Ordering::AcqRel);
        if prev == visible {
            return;
        }
        {
            let mut core = self
                .core
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if visible && !prev {
                core.needs_full_render = true;
            }
            self.publish_view_model_locked(&core);
        }
        if visible && !prev {
            self.dirty_generation.fetch_add(1, Ordering::AcqRel);
            self.notify_render_if_visible();
        }
    }

    /// Updates upstream protocol visibility (`UpstreamRecord::Visibility`) for bandwidth/attention
    /// management on remote streams.
    pub fn set_upstream_visible(&self, visible: bool) {
        let actions = {
            let mut core = self
                .core
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let actions = core
                .machine
                .transition(TerminalEvent::VisibilityChanged { visible });
            self.publish_view_model_locked(&core);
            actions
        };
        self.dispatch_actions(actions);
    }

    /// Updates keyboard focus state (drives Gate 7 focus QoS in `sigo-native`).
    pub fn set_focused(&self, focused: bool) {
        let prev = self.focused.swap(focused, Ordering::AcqRel);
        if prev == focused {
            return;
        }
        {
            let mut core = self
                .core
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let _ = core
                .machine
                .transition(TerminalEvent::FocusChanged { focused });
            self.publish_view_model_locked(&core);
        }
        if self.visible.load(Ordering::Acquire) {
            self.dirty_generation.fetch_add(1, Ordering::AcqRel);
            self.notify_render_if_visible();
        }
    }

    /// Explicitly requests write control (`Take`) if currently `Observing`.
    pub fn request_take(&self) {
        let actions = {
            let mut core = self
                .core
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let actions = core.machine.transition(TerminalEvent::TakeRequested);
            self.publish_view_model_locked(&core);
            actions
        };
        self.dispatch_actions(actions);
    }

    /// Encodes a native keyboard event via `sigo-vt::KeyEncoder` against this terminal's live
    /// modes and sends it upstream (taking control if currently `Observing`).
    pub fn send_key(&self, input: &KeyInput<'_>, option_as_alt: OptionAsAlt) -> usize {
        if self.input_gated.load(Ordering::Acquire) {
            return 0;
        }
        let (encoded, actions) = {
            let mut core = self
                .core
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let encoded = {
                let PaneCore {
                    vt, key_encoder, ..
                } = &mut *core;
                key_encoder.encode_for_terminal(input, vt, option_as_alt)
            };
            if encoded.is_empty() {
                return 0;
            }
            let len = encoded.len();
            self.input_bytes.fetch_add(len as u64, Ordering::Relaxed);
            self.pending_key_echo.store(true, Ordering::Release);
            let actions = core
                .machine
                .transition(TerminalEvent::UserInput { data: encoded });
            self.publish_view_model_locked(&core);
            (len, actions)
        };
        self.dispatch_actions(actions);
        encoded
    }

    /// Sends UTF-8 text bytes directly to the terminal (used for committed IME text and automation).
    pub fn send_text(&self, text: &str) -> usize {
        self.send_raw_bytes(text.as_bytes())
    }

    /// Sends raw encoded input bytes to the terminal.
    pub fn send_raw_bytes(&self, bytes: &[u8]) -> usize {
        if bytes.is_empty() || self.input_gated.load(Ordering::Acquire) {
            return 0;
        }
        self.input_bytes
            .fetch_add(bytes.len() as u64, Ordering::Relaxed);
        self.pending_key_echo.store(true, Ordering::Release);
        let actions = {
            let mut core = self
                .core
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let actions = core.machine.transition(TerminalEvent::UserInput {
                data: bytes.to_vec(),
            });
            self.publish_view_model_locked(&core);
            actions
        };
        self.dispatch_actions(actions);
        bytes.len()
    }

    /// Uploads an image over rev-7 `UpstreamRecord::Image` chunks and waits for the Host daemon's
    /// `DownstreamRecord::Paste` completion (`DP-090`). Takes control first if currently `Observing`.
    pub async fn paste_image(
        &self,
        image_type: TerminalImageType,
        bytes: Vec<u8>,
        bracketed: bool,
        timeout: Duration,
    ) -> Result<PasteResult, TerminalClientError> {
        if bytes.is_empty() || bytes.len() > MAX_TERMINAL_IMAGE_BYTES as usize {
            return Ok(PasteResult::Invalid);
        }
        let mut epoch = {
            let core = self
                .core
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            core.machine.state().epoch()
        };
        if epoch.is_none() {
            self.request_take();
            let mut rx = self.subscribe_view_model();
            let deadline = tokio::time::Instant::now() + timeout;
            loop {
                epoch = {
                    let core = self
                        .core
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    core.machine.state().epoch()
                };
                if epoch.is_some() {
                    break;
                }
                let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
                if remaining.is_zero() {
                    return Ok(PasteResult::Rejected);
                }
                if tokio::time::timeout(remaining, rx.changed()).await.is_err() {
                    return Ok(PasteResult::Rejected);
                }
            }
        }
        let Some(active_epoch) = epoch else {
            return Ok(PasteResult::Rejected);
        };

        let paste_id = self.next_paste_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending_pastes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(paste_id, tx);

        let total = bytes.len() as u32;
        let mut offset = 0usize;
        let mut chunk_seq = 1u32;
        while offset < bytes.len() {
            let end = (offset + TERMINAL_IMAGE_CHUNK_BYTES).min(bytes.len());
            let last = end == bytes.len();
            let record = UpstreamRecord::Image {
                mount_id: self.mount_id,
                paste_id,
                epoch: active_epoch,
                seq: chunk_seq,
                image_type,
                total,
                offset: offset as u32,
                last,
                bracketed,
                data: bytes[offset..end].to_vec(),
            };
            let send_failed = self
                .upstream_tx
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .send(record)
                .is_err();
            if send_failed {
                self.pending_pastes
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .remove(&paste_id);
                return Err(TerminalClientError::StreamClosed);
            }
            offset = end;
            chunk_seq = chunk_seq.saturating_add(1);
        }

        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(result)) => Ok(result),
            Ok(Err(_)) => Err(TerminalClientError::StreamClosed),
            Err(_) => {
                self.pending_pastes
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .remove(&paste_id);
                Ok(PasteResult::Failed)
            }
        }
    }

    pub(crate) fn on_paste(&self, paste_id: u32, result: PasteResult) {
        let waiter = self
            .pending_pastes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&paste_id);
        if let Some(tx) = waiter {
            let _ = tx.send(result);
        }
    }

    /// Resizes the local VT grid and sends `Resize` + `Cell` upstream (presize-aware).
    pub fn resize(&self, cols: u16, rows: u16, cell_width_px: u16, cell_height_px: u16) {
        let cols = cols.max(1);
        let rows = rows.max(1);
        let cell = (cell_width_px > 0 && cell_height_px > 0).then_some(CellSize {
            width: cell_width_px,
            height: cell_height_px,
        });
        let actions = {
            let mut core = self
                .core
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let _ = core.vt.resize(
                cols,
                rows,
                u32::from(cell_width_px),
                u32::from(cell_height_px),
            );
            core.needs_full_render = true;
            let actions = core.machine.transition(TerminalEvent::GridResized {
                grid: GridSize::new(cols, rows),
                cell,
            });
            self.publish_view_model_locked(&core);
            actions
        };
        self.dispatch_actions(actions);
        self.dirty_generation.fetch_add(1, Ordering::AcqRel);
        self.notify_render_if_visible();
    }

    /// Captures the current VT [`RenderState`] under lock for GPU scene building (`sigo-native`).
    pub fn with_render_state<R>(
        &self,
        force_full: bool,
        f: impl FnOnce(&RenderState<'_>) -> R,
    ) -> Result<R, TerminalClientError> {
        let mut core = self
            .core
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let effective_full = force_full || core.needs_full_render;
        core.needs_full_render = false;
        let state = core.vt.capture(effective_full)?;
        let sync_out = state.modes.synchronized_output();
        let result = f(&state);
        drop(state);
        if core.synchronized_output != sync_out {
            core.synchronized_output = sync_out;
            self.publish_view_model_locked(&core);
        }
        self.pending_key_echo.store(false, Ordering::Release);
        Ok(result)
    }

    /// Extracts plain visible grid lines for the test-only automation seam (`pane.gridText`).
    ///
    /// Marks `needs_full_render = true` so calling `capture` for readback never causes the GPU
    /// render thread to skip dirty rows.
    pub fn grid_text(&self) -> Result<PaneGridText, TerminalClientError> {
        let mut core = self
            .core
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let state = core.vt.capture(false)?;
        let cols = state.cols;
        let rows = state.rows;
        let mut lines = Vec::with_capacity(usize::from(rows));
        for row in 0..rows {
            lines.push(state.row_text(row));
        }
        drop(state);
        core.needs_full_render = true;
        let text = lines.join("\n");
        Ok(PaneGridText {
            pane_id: self.pane_id.clone(),
            cols,
            rows,
            lines,
            text,
        })
    }

    /// Feeds downstream PTY output bytes into `sigo-vt`, drains events/answers, and wakes the
    /// render thread ONLY if the pane is currently visible.
    pub(crate) fn on_output(&self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        self.output_bytes
            .fetch_add(bytes.len() as u64, Ordering::Relaxed);
        let reply_actions = {
            let mut core = self
                .core
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            core.resume.on_output_bytes(bytes.len());
            core.vt.feed(bytes);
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
                    VtEvent::ClipboardWrite { .. } => {}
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
            if vm_changed {
                self.publish_view_model_locked(&core);
            }
            actions
        };
        if !reply_actions.is_empty() {
            self.dispatch_actions(reply_actions);
        }
        self.dirty_generation.fetch_add(1, Ordering::AcqRel);
        self.notify_render_if_visible();
    }

    pub(crate) fn on_resume_started(&self, cursor: TerminalResumeCursor, snapshot: bool) {
        let mut core = self
            .core
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let disposition = core.resume.on_resume_started(cursor, snapshot);
        if disposition == ResumeDisposition::ResetForFreshSnapshot {
            let grid = core.machine.grid();
            if let Ok(fresh_vt) = Terminal::new(grid.cols, grid.rows, core.scrollback) {
                core.vt = fresh_vt;
                core.needs_full_render = true;
            }
        }
        self.publish_view_model_locked(&core);
    }

    pub(crate) fn reattach_and_remount(&self, new_tx: mpsc::UnboundedSender<UpstreamRecord>) {
        *self
            .upstream_tx
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = new_tx;
        let actions = {
            let mut core = self
                .core
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let grid = core.machine.grid();
            let auto_take = core.auto_take;
            let _ = core.machine.transition(TerminalEvent::StreamReset);
            let actions = core.machine.transition(TerminalEvent::MountRequested {
                grid,
                cell: None,
                visible: true,
                auto_take,
            });
            core.unmounted_reason = None;
            core.needs_full_render = true;
            self.publish_view_model_locked(&core);
            actions
        };
        self.dispatch_actions(actions);
    }

    pub(crate) fn on_mounted(&self) {
        let actions = {
            let mut core = self
                .core
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let actions = core.machine.transition(TerminalEvent::MountedAck);
            self.publish_view_model_locked(&core);
            actions
        };
        self.dispatch_actions(actions);
    }

    pub(crate) fn on_control(
        &self,
        epoch: u32,
        take_id: u32,
        take: TakeResult,
        owner: ControlOwner,
    ) {
        let take_outcome = match take {
            TakeResult::None => TakeOutcome::None,
            TakeResult::Taken => TakeOutcome::Taken,
            TakeResult::Conflict => TakeOutcome::Conflict,
            TakeResult::Unavailable => TakeOutcome::Unavailable,
        };
        let lease_owner = match owner {
            ControlOwner::None => LeaseOwner::None,
            ControlOwner::SelfOwned => LeaseOwner::SelfOwned,
            ControlOwner::Other(ControlHolder::Computer) => LeaseOwner::Other {
                holder: Some(String::from("This computer")),
            },
            ControlOwner::Other(ControlHolder::Device { name }) => {
                LeaseOwner::Other { holder: name }
            }
        };
        let actions = {
            let mut core = self
                .core
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let actions = core.machine.transition(TerminalEvent::ControlUpdate {
                epoch,
                take_id,
                take: take_outcome,
                owner: lease_owner,
            });
            self.publish_view_model_locked(&core);
            actions
        };
        self.dispatch_actions(actions);
    }

    pub(crate) fn on_unmounted(&self, reason: UnmountReason) {
        let mut core = self
            .core
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        core.unmounted_reason = Some(reason);
        let _ = core.machine.transition(TerminalEvent::Unmounted);
        self.publish_view_model_locked(&core);
    }

    pub(crate) fn on_stream_reset(&self) {
        let mut core = self
            .core
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let _ = core.machine.transition(TerminalEvent::StreamReset);
        self.publish_view_model_locked(&core);
    }

    pub(crate) fn send_unmount(&self) {
        let actions = {
            let mut core = self
                .core
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let actions = core.machine.transition(TerminalEvent::UnmountRequested);
            self.publish_view_model_locked(&core);
            actions
        };
        self.dispatch_actions(actions);
    }

    fn notify_render_if_visible(&self) {
        if !self.visible.load(Ordering::Acquire) {
            return;
        }
        let sink = self
            .wake_sink
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        if let Some(sink) = sink {
            sink.wake();
        }
    }

    fn dispatch_actions(&self, actions: Vec<TerminalAction>) {
        let tx = self
            .upstream_tx
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        for action in actions {
            let record = match action {
                TerminalAction::SendMount {
                    visible,
                    initial_grid,
                } => {
                    let mode = self
                        .core
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .resume
                        .mount_mode(
                            true,
                            TerminalGrid {
                                cols: initial_grid.cols,
                                rows: initial_grid.rows,
                            },
                        );
                    UpstreamRecord::Mount {
                        mount_id: self.mount_id,
                        visible,
                        screen_only: false,
                        reference: self.address.to_record_reference(),
                        mode,
                    }
                }
                TerminalAction::SendVisibility { visible } => UpstreamRecord::Visibility {
                    mount_id: self.mount_id,
                    visible,
                },
                TerminalAction::SendTake {
                    take_id,
                    grid,
                    resume,
                } => UpstreamRecord::Take {
                    mount_id: self.mount_id,
                    take_id,
                    cols: grid.cols,
                    rows: grid.rows,
                    resume,
                },
                TerminalAction::SendResize { epoch, grid } => UpstreamRecord::Resize {
                    mount_id: self.mount_id,
                    epoch,
                    cols: grid.cols,
                    rows: grid.rows,
                },
                TerminalAction::SendCell { cell } => UpstreamRecord::Cell {
                    mount_id: self.mount_id,
                    width: cell.width,
                    height: cell.height,
                },
                TerminalAction::SendInput { epoch, seq, data } => UpstreamRecord::Input {
                    mount_id: self.mount_id,
                    epoch,
                    seq,
                    data,
                    trace: false,
                },
                TerminalAction::SendReply { epoch, seq, data } => UpstreamRecord::Reply {
                    mount_id: self.mount_id,
                    epoch,
                    seq,
                    data,
                },
                TerminalAction::SendUnmount => UpstreamRecord::Unmount {
                    mount_id: self.mount_id,
                },
            };
            let _ = tx.send(record);
        }
    }

    fn publish_view_model_locked(&self, core: &PaneCore) {
        let grid = core.machine.grid();
        let other_holder = match core.machine.state() {
            sigo_terminal_machine::ControlState::Observing { other_holder } => other_holder.clone(),
            _ => None,
        };
        let vm = TerminalViewModel {
            pane_id: self.pane_id.clone(),
            terminal_id: self.address.terminal_id.clone(),
            title: core.title.clone(),
            cols: grid.cols,
            rows: grid.rows,
            visible: self.visible.load(Ordering::Acquire),
            focused: self.focused.load(Ordering::Acquire),
            control_state: core.machine.state().label(),
            other_holder,
            synchronized_output: core.synchronized_output,
            bell_count: core.bell_count,
            output_bytes: self.output_bytes.load(Ordering::Relaxed),
            input_bytes: self.input_bytes.load(Ordering::Relaxed),
            resumed_count: core.resume.resumed_count(),
            input_gated: self.input_gated.load(Ordering::Acquire),
            unmounted_reason: core.unmounted_reason,
        };
        let _ = self.view_model_tx.send_replace(vm);
    }
}
