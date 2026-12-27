//! Single-pane VT, input encoding, scrollback, selection, search, links, mouse reporting,
//! Kitty graphics, file upload, and control-lease driver for `sigo-terminal-client`.

mod frame;
mod input;
mod output;
mod stream;
mod uploads;
mod viewport;

use sigo_types::id::PaneId;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::{ptr, time::Duration};

use crate::session::LaneSender;
use sigo_records::records::{
    ClientInstanceId, ControlHolder, ControlOwner, FileUploadStatus, PasteResult, TakeResult,
    TerminalGrid, TerminalResumeCursor, UnmountReason, UpstreamRecord,
};
use sigo_terminal_input::selection::{line_span, word_span};
use sigo_terminal_input::{LineEdit, encode_text_paste};
use sigo_terminal_machine::{
    CellSize, ControlPhase, ControlState, DefaultColors, GridSize, TerminalAction, TerminalEvent,
    TerminalMachine, ViewerPresence,
};
use sigo_vt::{
    InputModes, KeyEncoder, KeyInput, MouseInput, MouseModes, OptionAsAlt, RenderState,
    ScrollbackConfig, Terminal, TerminalEvent as VtEvent,
};
use tokio::sync::{oneshot, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::control::{
    PaneControlSnapshot, map_control_owner, map_take_result, map_unmount_reason,
    project_control_snapshot,
};
use crate::file_drop::shell_escape_posix_path;
use crate::links::{DetectedLink, detect_link_at};
use crate::mouse::{MouseController, MouseRouteOutcome};
use crate::numeric::saturating_u16;
use crate::paste::{CtrlVDecision, WaitingUpload, decide_ctrl_v};
use crate::presence::map_control_holders;
use crate::resume::{PaneResumeState, ResumeDisposition};
use crate::scrollback::{ScrollbackSnapshot, ScrollbackState};
use crate::search::{SearchController, TerminalSearchSnapshot};
use crate::selection::{AbsCellPos, SelectionMode, SelectionState, VtRows, extract_selection_text};
use crate::types::{
    AboveViewportRow, KeyboardAccessMode, KittyImageUpload, PaneAccessibilitySnapshot,
    PaneFrameExtras, PaneGridText, TerminalAddress, TerminalClientError, TerminalFontSettings,
    TerminalPaneConfig, TerminalViewModel, UploadReceipt, WakeSink,
};
use crate::wheel::{WheelContext, WheelInput, WheelMotion, WheelPointer, WheelState};

const KITTY_MAX_SIDE: u32 = 4096;
const KITTY_MAX_BYTES: u32 = 16 << 20;
const REDRAW_RESTORE_MS: u64 = 100;
/// A search reads the whole history, so output refreshes it at most this often.
const SEARCH_REFRESH_MS: u64 = 200;
/// Local VT size until the layout measures the pane or the PTY's size arrives. Never sent to the
/// Host daemon.
const UNMEASURED_VT_GRID: GridSize = GridSize::new(80, 24);

/// Maximum buffered text that can be submitted as a single terminal input record.
pub const MAX_PENDING_TEXT_BYTES: usize = sigo_terminal_machine::MAX_INPUT_CHUNK_BYTES;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PendingTextSubmission {
    NotReady,
    Secure,
    Disconnected,
    /// Offered to the live stream exactly once. The PTY has not acknowledged it yet.
    Submitted,
}

struct PaneCore {
    vt: Terminal,
    scrollback_config: ScrollbackConfig,
    key_encoder: KeyEncoder,
    mouse: MouseController,
    machine: TerminalMachine,
    scrollback: ScrollbackState,
    selection: SelectionState,
    search: SearchController,
    hovered_link: Option<DetectedLink>,
    font: TerminalFontSettings,
    option_as_alt: OptionAsAlt,
    keyboard_access: KeyboardAccessMode,
    is_remote_machine: bool,
    fallback_cwd: Option<String>,
    resume: PaneResumeState,
    /// Size of the local VT: this pane's own grid while it holds control, else the PTY's.
    vt_grid: GridSize,
    /// Cell size of the local VT in device pixels.
    vt_cell: Option<CellSize>,
    /// The PTY's size at this point of the output, or `None` before the Host daemon reports it.
    pty_grid: Option<GridSize>,
    title: String,
    bell_count: u64,
    synchronized_output: bool,
    password_input: bool,
    /// Input-relevant VT modes from the latest capture. Modes change only when output is fed, so
    /// pointer and paste input read this instead of capturing the screen again.
    vt_modes: InputModes,
    unmounted_reason: Option<UnmountReason>,
    /// Scope of the next capture: the renderer repacks every row after a reset, resize or scroll.
    next_capture: CaptureScope,
    kitty_generations: HashMap<u32, u32>,
    kitty_placement_count: usize,
    pending_file_insert_ids: HashSet<u32>,
    /// Uploads that wait for control. Without it they are refused, and never sent later.
    waiting_uploads: Vec<WaitingUpload>,
    upload_receipts: Vec<UploadReceipt>,
    clipboard_writes: Vec<Vec<u8>>,
}

/// How much of the grid the next [`TerminalPane::with_render_frame`] capture repacks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CaptureScope {
    /// Only rows the VT marked dirty since the previous capture.
    Dirty,
    /// Every row (after a reset, resize, scroll, overlay or font change).
    Full,
}

static NEXT_MOUNT_KEY: AtomicU32 = AtomicU32::new(1);

/// Thread-safe handle for one mounted terminal pane.
///
/// Owns `sigo-vt::Terminal`, `KeyEncoder`, `MouseController`, `ScrollbackState`, `SelectionState`,
/// `SearchController`, and `TerminalMachine`. Terminal bytes never cross into JS.
pub struct TerminalPane {
    pane_id: PaneId,
    mount_id: u32,
    mount_key: u32,
    address: TerminalAddress,
    upstream_tx: Mutex<LaneSender>,
    input_refused: AtomicBool,
    tracker: TaskTracker,
    shutdown: CancellationToken,
    pending_redraw_token: Arc<AtomicU32>,
    core: Mutex<PaneCore>,
    wake_sink: Mutex<Option<Arc<dyn WakeSink>>>,
    drawn: AtomicBool,
    focused: AtomicBool,
    input_gated: AtomicBool,
    pending_key_echo: AtomicBool,
    search_refresh_pending: AtomicBool,
    /// Main-thread wheel routing and accumulation. Never held together with a wait on `core`.
    wheel: Mutex<WheelState>,
    /// Local scrollback rows requested by the wheel, applied once per rendered frame.
    pending_scroll: PendingScroll,
    dirty_generation: AtomicU64,
    output_bytes: AtomicU64,
    input_bytes: AtomicU64,
    next_paste_id: AtomicU32,
    pending_pastes: Mutex<HashMap<u32, oneshot::Sender<PasteResult>>>,
    view_model_tx: watch::Sender<TerminalViewModel>,
    typed_tx: watch::Sender<u64>,
}

/// This process, to the Host daemons it connects to: a pane that returns resumes control only as
/// the client that held it (ADR-0095).
fn this_client() -> ClientInstanceId {
    static CLIENT: OnceLock<ClientInstanceId> = OnceLock::new();
    *CLIENT.get_or_init(|| ClientInstanceId(uuid::Uuid::new_v4().into_bytes()))
}

impl TerminalPane {
    pub(crate) fn new(
        mount_id: u32,
        config: &TerminalPaneConfig,
        upstream_tx: LaneSender,
        tracker: TaskTracker,
        shutdown: CancellationToken,
    ) -> Result<Self, TerminalClientError> {
        let vt_grid = config.grid.unwrap_or(UNMEASURED_VT_GRID);
        let GridSize { cols, rows } = vt_grid;
        let mut vt = Terminal::new(cols, rows, config.scrollback)?;
        if config.cell_width_px > 0 && config.cell_height_px > 0 {
            let _ = vt.resize(
                cols,
                rows,
                u32::from(config.cell_width_px),
                u32::from(config.cell_height_px),
            );
        }
        let vt_modes = read_input_modes(&mut vt);
        let key_encoder = KeyEncoder::new()?;
        let mouse = MouseController::new()?;
        let wheel = WheelState::new()?;
        let mut scrollback = ScrollbackState::default();
        let sb_snap = scrollback.sync(&mut vt);
        let mut machine = TerminalMachine::new();
        let _ = machine.transition(TerminalEvent::FocusChanged {
            focused: config.focused,
        });
        let _ = machine.transition(TerminalEvent::VisibilityChanged {
            visible: config.visible,
        });
        // Until `resize` reports a grid the pane only exists here (ADR-0095).
        let cell = (config.cell_width_px > 0 && config.cell_height_px > 0).then_some(CellSize {
            width: config.cell_width_px,
            height: config.cell_height_px,
        });
        let actions = config.grid.map_or_else(Vec::new, |grid| {
            machine.transition(TerminalEvent::MountRequested {
                grid,
                cell,
                visible: config.visible,
            })
        });
        let font =
            TerminalFontSettings::normalized(config.font.family.clone(), config.font.size_px);

        let initial_vm = TerminalViewModel {
            pane_id: config.pane_id.clone(),
            terminal_id: config.address.terminal_id.clone(),
            title: String::new(),
            cols,
            rows,
            drawn: config.visible,
            focused: config.focused,
            control_state: control_phase(&machine),
            other_holder: None,
            viewers: Vec::new(),
            viewer_presence_label: None,
            synchronized_output: false,
            bell_count: 0,
            output_bytes: 0,
            input_bytes: 0,
            resumed_count: 0,
            input_gated: false,
            unmounted_reason: None,
            scrollback_rows_from_bottom: sb_snap.rows_from_bottom,
            at_bottom: sb_snap.at_bottom,
            history_boundary: sb_snap.history_boundary,
            search: TerminalSearchSnapshot::default(),
            font_family: font.family.clone(),
            font_size_px: saturating_u16(font.size_px.round()),
            password_input: false,
            keyboard_access: KeyboardAccessMode::Input.label(),
            is_remote_machine: config.is_remote_machine,
            kitty_placement_count: 0,
        };
        let (view_model_tx, _) = watch::channel(initial_vm);

        let pane = Self {
            pane_id: config.pane_id.clone(),
            mount_id,
            mount_key: NEXT_MOUNT_KEY.fetch_add(1, Ordering::Relaxed),
            address: config.address.clone(),
            upstream_tx: Mutex::new(upstream_tx),
            input_refused: AtomicBool::new(false),
            tracker,
            shutdown,
            pending_redraw_token: Arc::new(AtomicU32::new(0)),
            core: Mutex::new(PaneCore {
                vt,
                scrollback_config: config.scrollback,
                key_encoder,
                mouse,
                machine,
                scrollback,
                selection: SelectionState::default(),
                search: SearchController::default(),
                hovered_link: None,
                font,
                option_as_alt: OptionAsAlt::True,
                keyboard_access: KeyboardAccessMode::Input,
                is_remote_machine: config.is_remote_machine,
                fallback_cwd: config.fallback_cwd.clone(),
                resume: PaneResumeState::default(),
                vt_grid,
                vt_cell: cell,
                pty_grid: None,
                title: String::new(),
                bell_count: 0,
                synchronized_output: false,
                password_input: false,
                vt_modes,
                unmounted_reason: None,
                next_capture: CaptureScope::Full,
                kitty_generations: HashMap::new(),
                kitty_placement_count: 0,
                pending_file_insert_ids: HashSet::new(),
                waiting_uploads: Vec::new(),
                upload_receipts: Vec::new(),
                clipboard_writes: Vec::new(),
            }),
            wake_sink: Mutex::new(None),
            drawn: AtomicBool::new(config.visible),
            focused: AtomicBool::new(config.focused),
            input_gated: AtomicBool::new(false),
            pending_key_echo: AtomicBool::new(false),
            search_refresh_pending: AtomicBool::new(false),
            wheel: Mutex::new(wheel),
            pending_scroll: PendingScroll::default(),
            dirty_generation: AtomicU64::new(1),
            output_bytes: AtomicU64::new(0),
            input_bytes: AtomicU64::new(0),
            next_paste_id: AtomicU32::new(1),
            pending_pastes: Mutex::new(HashMap::new()),
            view_model_tx,
            typed_tx: watch::Sender::new(0),
        };
        {
            let core = pane.lock_core();
            pane.sync_wheel_context_locked(&core);
            if !pane.dispatch_locked(&core, actions) {
                return Err(TerminalClientError::StreamClosed);
            }
        }
        Ok(pane)
    }

    /// Stable UI pane identifier.
    #[must_use]
    pub fn pane_id(&self) -> &PaneId {
        &self.pane_id
    }

    /// Protocol mount identifier on its `TerminalRecords` stream.
    #[must_use]
    pub const fn mount_id(&self) -> u32 {
        self.mount_id
    }

    /// Differs for every pane that this process mounts, over all sessions. A reused pane or
    /// terminal id never hides that a surface shows a pane that was replaced.
    #[must_use]
    pub const fn mount_key(&self) -> u32 {
        self.mount_key
    }

    /// Target terminal address.
    #[must_use]
    pub fn address(&self) -> &TerminalAddress {
        &self.address
    }

    /// Whether the screen of this pane is drawn.
    #[must_use]
    pub fn is_drawn(&self) -> bool {
        self.drawn.load(Ordering::Acquire)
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

    /// Returns the active resume cursor for this pane, if one has been negotiated.
    #[must_use]
    pub fn resume_cursor(&self) -> Option<TerminalResumeCursor> {
        self.lock_core().resume.cursor()
    }

    /// Gates or ungates user input delivery (e.g. while local core or Host daemon is disconnected,
    /// DP-001 / DP-024). While gated, keys are dropped without leaking to the PTY.
    pub fn set_input_gated(&self, gated: bool) {
        let prev = self.input_gated.swap(gated, Ordering::AcqRel);
        if prev == gated {
            return;
        }
        let core = self.lock_core();
        self.publish_view_model_locked(&core);
    }

    /// Whether user input is currently gated.
    #[must_use]
    pub fn is_input_gated(&self) -> bool {
        self.input_gated.load(Ordering::Acquire)
    }

    /// Monotonic counter incremented whenever VT content or overlay state requires redraw.
    #[must_use]
    pub fn dirty_generation(&self) -> u64 {
        self.dirty_generation.load(Ordering::Acquire)
    }

    /// Total downstream PTY output bytes fed into `sigo-vt`.
    #[must_use]
    pub fn output_bytes(&self) -> u64 {
        self.output_bytes.load(Ordering::Acquire)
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

    /// Follows how often a person typed, pasted or committed text here. Mouse reports, terminal
    /// replies and output do not count.
    #[must_use]
    pub fn subscribe_typed(&self) -> watch::Receiver<u64> {
        self.typed_tx.subscribe()
    }

    fn record_typed(&self) {
        self.typed_tx.send_modify(|count| *count += 1);
    }

    /// Attaches the render-thread wake callback (`sigo-native` owns the render thread).
    pub fn set_wake_sink(&self, sink: Arc<dyn WakeSink>) {
        *self
            .wake_sink
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(sink);
        self.notify_render_if_drawn();
    }

    /// Detaches `sink` if it is still the attached one. A view that is replaced can be freed after
    /// the next view of the same pane attached; it must not silence that one.
    pub fn clear_wake_sink(&self, sink: &Arc<dyn WakeSink>) {
        let mut attached = self
            .wake_sink
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if attached
            .as_ref()
            .is_some_and(|current| ptr::addr_eq(Arc::as_ptr(current), Arc::as_ptr(sink)))
        {
            *attached = None;
        }
    }

    /// Whether the layout shows this pane (tab or Space switch, zoom, Peek). The Host daemon hears
    /// it too: a hidden pane keeps receiving output but holds no control (ADR-0095). Showing a pane
    /// is passive; it only resumes the control this pane had.
    pub fn set_visible(&self, visible: bool) {
        {
            let mut core = self.lock_core();
            let actions = core
                .machine
                .transition(TerminalEvent::VisibilityChanged { visible });
            self.dispatch_locked(&core, actions);
        }
        self.set_drawn(visible);
    }

    /// Whether the terminal screen is drawn. Chat or a notice can cover the screen of a pane that
    /// the layout shows; the pane keeps its control then, so a chat reply still reaches the program.
    pub fn set_drawn(&self, drawn: bool) {
        {
            let mut core = self.lock_core();
            if self.drawn.swap(drawn, Ordering::AcqRel) == drawn {
                return;
            }
            if drawn {
                core.next_capture = CaptureScope::Full;
            }
            self.publish_view_model_locked(&core);
        }
        if drawn {
            self.mark_dirty_and_wake();
        }
    }

    /// Updates keyboard focus state (drives Gate 7 focus QoS in `sigo-native`).
    pub fn set_focused(&self, focused: bool) {
        let prev = self.focused.swap(focused, Ordering::AcqRel);
        if prev == focused {
            return;
        }
        {
            let mut core = self.lock_core();
            if !focused {
                core.mouse.reset();
            }
            let _ = core
                .machine
                .transition(TerminalEvent::FocusChanged { focused });
            self.publish_view_model_locked(&core);
        }
        if self.drawn.load(Ordering::Acquire) {
            self.mark_dirty_and_wake();
        }
    }

    /// Explicitly requests write control (`Take`) if currently `Observing`.
    pub fn request_take(&self) {
        {
            let mut core = self.lock_core();
            let actions = core.machine.transition(TerminalEvent::TakeRequested);
            self.publish_view_model_locked(&core);
            self.dispatch_locked(&core, actions);
        }
    }

    /// Alias for [`Self::request_take`]: explicitly takes write control from `Observing`.
    pub fn take_control(&self) {
        self.request_take();
    }

    /// Returns the pure control-lease and `Observing` banner snapshot for this pane.
    #[must_use]
    pub fn control_snapshot(&self) -> PaneControlSnapshot {
        let core = self.lock_core();
        project_control_snapshot(&core.machine)
    }

    /// Returns other viewers currently observing this terminal (never includes self).
    #[must_use]
    pub fn viewers(&self) -> Vec<ViewerPresence> {
        self.lock_core().machine.viewers().to_vec()
    }

    /// Releases this pane's mount and viewer presence immediately upon leaving the terminal view
    /// (`DP-075`).
    pub fn leave_view(&self) {
        self.drawn.store(false, Ordering::Release);
        {
            let mut core = self.lock_core();
            let actions = core.machine.transition(TerminalEvent::LeaveView);
            self.publish_view_model_locked(&core);
            self.dispatch_locked(&core, actions);
        }
    }

    /// Updates the Remote machine target flag (`DP-087`, `DP-089`, `DP-099`, `DP-100`).
    pub fn set_remote_machine(&self, is_remote: bool) {
        let mut core = self.lock_core();
        core.is_remote_machine = is_remote;
        self.publish_view_model_locked(&core);
    }

    /// Returns whether this pane targets a Remote machine (`hc machine` alias).
    #[must_use]
    pub fn is_remote_machine(&self) -> bool {
        self.lock_core().is_remote_machine
    }

    /// Updates fallback CWD used for relative file-path links before OSC 7 arrives.
    pub fn set_fallback_cwd(&self, cwd: Option<String>) {
        self.lock_core().fallback_cwd = cwd;
    }

    /// Drains recorded `DownstreamRecord::Paste` and `DownstreamRecord::FileUploaded` receipts.
    pub fn take_upload_receipts(&self) -> Vec<UploadReceipt> {
        std::mem::take(&mut self.lock_core().upload_receipts)
    }

    /// Drains OSC 52 clipboard write payloads emitted by the terminal program.
    pub fn take_clipboard_writes(&self) -> Vec<Vec<u8>> {
        std::mem::take(&mut self.lock_core().clipboard_writes)
    }

    fn note_vt_modes_locked(&self, core: &mut PaneCore, vt_modes: InputModes) {
        if core.vt_modes != vt_modes {
            core.vt_modes = vt_modes;
            self.sync_wheel_context_locked(core);
        }
    }

    /// Publishes the modes and control state wheel routing reads without the VT lock.
    fn sync_wheel_context_locked(&self, core: &PaneCore) {
        let grid = core.vt_grid;
        let context = WheelContext {
            input: core.vt_modes,
            cols: grid.cols,
            rows: grid.rows,
            controlled: matches!(
                core.machine.state(),
                ControlState::Controlled { .. } | ControlState::Taking { .. }
            ),
        };
        self.lock_wheel().set_context(context);
    }

    fn lock_wheel(&self) -> std::sync::MutexGuard<'_, WheelState> {
        self.wheel
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn lock_core(&self) -> std::sync::MutexGuard<'_, PaneCore> {
        self.core
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn mark_dirty_and_wake(&self) {
        self.dirty_generation.fetch_add(1, Ordering::AcqRel);
        self.notify_render_if_drawn();
    }

    fn notify_render_if_drawn(&self) {
        if !self.drawn.load(Ordering::Acquire) {
            return;
        }
        let sink = self
            .wake_sink
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        if let Some(sink) = sink {
            sink.wake();
        }
    }

    /// Sends the machine's actions before the pane's lock is released, so records of two threads
    /// leave in the order the machine decided them. Sending never waits.
    fn dispatch_locked(&self, core: &PaneCore, actions: Vec<TerminalAction>) -> bool {
        let tx = self
            .upstream_tx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        if tx.is_closed() {
            return false;
        }
        for action in actions {
            if let Some(record) = self.upstream_record(core, action)
                && tx.send(record).is_err()
            {
                return false;
            }
        }
        true
    }

    /// The record for one action, or `None` for an outcome that only this client shows.
    fn upstream_record(&self, core: &PaneCore, action: TerminalAction) -> Option<UpstreamRecord> {
        Some(match action {
            TerminalAction::SendMount { grid, visible } => UpstreamRecord::Mount {
                mount_id: self.mount_id,
                client: this_client(),
                visible,
                screen_only: false,
                reference: self.address.to_record_reference(),
                grid: TerminalGrid {
                    cols: grid.cols,
                    rows: grid.rows,
                },
                mode: core.resume.mount_mode(),
            },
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
            TerminalAction::SendResize { epoch, seq, grid } => UpstreamRecord::Resize {
                mount_id: self.mount_id,
                epoch,
                seq,
                cols: grid.cols,
                rows: grid.rows,
            },
            TerminalAction::SendCell { cell } => UpstreamRecord::Cell {
                mount_id: self.mount_id,
                width: cell.width,
                height: cell.height,
            },
            TerminalAction::SendColors { colors } => UpstreamRecord::Colors {
                mount_id: self.mount_id,
                fg: colors.foreground,
                bg: colors.background,
                cursor: colors.cursor,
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
            // `send_waiting_uploads_locked` adds the bytes.
            TerminalAction::SendImageChunk { .. } => return None,
            TerminalAction::InputRefused => {
                self.input_refused.store(true, Ordering::Release);
                return None;
            }
            TerminalAction::SendUnmount => UpstreamRecord::Unmount {
                mount_id: self.mount_id,
            },
        })
    }

    fn publish_view_model_locked(&self, core: &PaneCore) {
        let grid = core.vt_grid;
        let other_holder = match core.machine.state() {
            ControlState::Observing { other_holder } => other_holder.clone(),
            _ => None,
        };
        let sb = core.scrollback.snapshot();
        let vm = TerminalViewModel {
            pane_id: self.pane_id.clone(),
            terminal_id: self.address.terminal_id.clone(),
            title: core.title.clone(),
            cols: grid.cols,
            rows: grid.rows,
            drawn: self.drawn.load(Ordering::Acquire),
            focused: self.focused.load(Ordering::Acquire),
            control_state: control_phase(&core.machine),
            other_holder,
            viewers: core.machine.viewers().to_vec(),
            viewer_presence_label: core.machine.viewer_presence_label(),
            synchronized_output: core.synchronized_output,
            bell_count: core.bell_count,
            output_bytes: self.output_bytes.load(Ordering::Relaxed),
            input_bytes: self.input_bytes.load(Ordering::Relaxed),
            resumed_count: core.resume.resumed_count(),
            input_gated: self.input_gated.load(Ordering::Acquire),
            unmounted_reason: core.unmounted_reason,
            scrollback_rows_from_bottom: sb.rows_from_bottom,
            at_bottom: sb.at_bottom,
            history_boundary: sb.history_boundary,
            search: core.search.snapshot(),
            font_family: core.font.family.clone(),
            font_size_px: saturating_u16(core.font.size_px.round()),
            password_input: core.password_input,
            keyboard_access: core.keyboard_access.label(),
            is_remote_machine: core.is_remote_machine,
            kitty_placement_count: core.kitty_placement_count,
        };
        let _ = self.view_model_tx.send_replace(vm);
        self.sync_wheel_context_locked(core);
    }
}

/// A pane that waits for its first measured grid is on its way, not disconnected.
fn control_phase(machine: &TerminalMachine) -> ControlPhase {
    if machine.awaits_first_mount() {
        ControlPhase::Mounting
    } else {
        machine.state().phase()
    }
}

/// A holder set the PTY's size, so without a mount its VT keeps following its own viewport.
fn forget_own_pty_size(core: &mut PaneCore) {
    if core.machine.is_controlled() {
        core.pty_grid = None;
    }
}

/// Reads modes from a terminal that has not been rendered yet (construction, fresh snapshot).
fn read_input_modes(vt: &mut Terminal) -> InputModes {
    vt.capture(true)
        .map(|state| state.input_modes())
        .unwrap_or_default()
}

fn mouse_modes(input: InputModes, grid: GridSize) -> MouseModes {
    MouseModes {
        tracking: input.modes.mouse_tracking(),
        format: input.modes.mouse_format(),
        cols: grid.cols,
        rows: grid.rows,
    }
}

/// Wheel rows handed from the main thread to the next rendered frame, summed lock-free.
#[derive(Debug, Default)]
struct PendingScroll(AtomicU64);

impl PendingScroll {
    fn add(&self, rows: f64) {
        let _ = self
            .0
            .try_update(Ordering::AcqRel, Ordering::Acquire, |bits| {
                Some((f64::from_bits(bits) + rows).to_bits())
            });
    }

    fn take(&self) -> f64 {
        f64::from_bits(self.0.swap(0.0_f64.to_bits(), Ordering::AcqRel))
    }

    fn clear(&self) {
        self.0.store(0.0_f64.to_bits(), Ordering::Release);
    }
}
