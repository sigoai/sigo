//! Single-pane VT, input encoding, scrollback, selection, search, links, mouse reporting,
//! Kitty graphics, file upload, and control-lease driver for `sigo-terminal-client`.

use sigo_types::id::PaneId;
use std::collections::{HashMap, HashSet};
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use sigo_records::records::{
    ClientInstanceId, ControlHolder, ControlOwner, FileUploadStatus, MAX_TERMINAL_IMAGE_BYTES,
    PasteResult, TakeResult, TerminalGrid, TerminalImageType, TerminalResumeCursor, UnmountReason,
    UpstreamRecord,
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
use tokio::sync::{mpsc, oneshot, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::control::{
    PaneControlSnapshot, map_control_owner, map_take_result, map_unmount_reason,
    project_control_snapshot,
};
use crate::file_drop::{
    DEFAULT_FILE_UPLOAD_CHUNK_BYTES, build_file_upload_records, shell_escape_posix_path,
};
use crate::links::{DetectedLink, detect_link_at};
use crate::mouse::{MouseController, MouseRouteOutcome};
use crate::numeric::saturating_u16;
use crate::paste::{CtrlVDecision, ImageUpload, WaitingUpload, decide_ctrl_v};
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
    upstream_tx: Mutex<mpsc::UnboundedSender<UpstreamRecord>>,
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
        upstream_tx: mpsc::UnboundedSender<UpstreamRecord>,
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
            pane.dispatch_locked(&core, actions);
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

    /// Updates font family and size (`NT-08`, `DP-080`), waking the render thread so cell metrics,
    /// shared glyph atlas, and presize update immediately.
    pub fn set_font(&self, settings: TerminalFontSettings) {
        let normalized = TerminalFontSettings::normalized(settings.family, settings.size_px);
        let changed = {
            let mut core = self.lock_core();
            if core.font == normalized {
                false
            } else {
                core.font = normalized;
                core.next_capture = CaptureScope::Full;
                self.publish_view_model_locked(&core);
                true
            }
        };
        if changed {
            self.mark_dirty_and_wake();
        }
    }

    /// Returns current font settings for this pane.
    #[must_use]
    pub fn font(&self) -> TerminalFontSettings {
        self.lock_core().font.clone()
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
            self.input_bytes.fetch_add(len as u64, Ordering::Relaxed);
            self.pending_key_echo.store(true, Ordering::Release);
            let actions = core
                .machine
                .transition(TerminalEvent::UserInput { data: encoded });
            self.publish_view_model_locked(&core);
            self.dispatch_locked(&core, actions);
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

    fn send_input_bytes(&self, bytes: &[u8]) -> usize {
        if bytes.is_empty() || self.input_gated.load(Ordering::Acquire) {
            return 0;
        }
        self.input_bytes
            .fetch_add(bytes.len() as u64, Ordering::Relaxed);
        self.pending_key_echo.store(true, Ordering::Release);
        let snapped = {
            let mut core = self.lock_core();
            let snapped = self.snap_to_bottom_locked(&mut core);
            if snapped {
                core.next_capture = CaptureScope::Full;
            }
            let actions = core.machine.transition(TerminalEvent::UserInput {
                data: bytes.to_vec(),
            });
            self.publish_view_model_locked(&core);
            self.dispatch_locked(&core, actions);
            snapped
        };
        if snapped {
            self.mark_dirty_and_wake();
        }
        bytes.len()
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

    /// Uploads a binary image payload via `UpstreamRecord::Image` without blocking (`DP-089`, `DP-097`).
    /// Takes control first when `Observing`; the image waits for it.
    pub fn paste_image_now(
        &self,
        image_type: TerminalImageType,
        data: &[u8],
    ) -> Result<u32, TerminalClientError> {
        let bracketed = self.lock_core().vt_modes.modes.bracketed_paste();
        let paste_id = self.next_paste_id.fetch_add(1, Ordering::Relaxed);
        self.upload_image(ImageUpload {
            paste_id,
            image_type,
            bracketed,
            data: data.to_vec(),
        })?;
        Ok(paste_id)
    }

    fn upload_image(&self, image: ImageUpload) -> Result<(), TerminalClientError> {
        if image.data.is_empty() {
            return Err(TerminalClientError::InvalidPayload(String::from(
                "image data is empty",
            )));
        }
        if image.data.len() > MAX_TERMINAL_IMAGE_BYTES as usize {
            return Err(TerminalClientError::InvalidPayload(String::from(
                "image exceeds maximum protocol size",
            )));
        }
        self.upload_with_control(WaitingUpload::Image(image))
    }

    /// Takes control when `Observing`; the upload goes out once this pane has it.
    fn upload_with_control(&self, upload: WaitingUpload) -> Result<(), TerminalClientError> {
        let mut core = self.lock_core();
        let actions = core.machine.transition(TerminalEvent::TakeRequested);
        self.dispatch_locked(&core, actions);
        if *core.machine.state() == ControlState::Unmounted {
            return Err(TerminalClientError::StreamClosed);
        }
        core.waiting_uploads.push(upload);
        self.send_waiting_uploads_locked(&mut core);
        Ok(())
    }

    /// Sends the uploads that waited for control, once this pane has it.
    fn send_waiting_uploads_locked(&self, core: &mut PaneCore) {
        let Some(epoch) = core
            .machine
            .state()
            .epoch()
            .filter(|_| core.machine.is_controlled())
        else {
            return;
        };
        let tx = self
            .upstream_tx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        for upload in std::mem::take(&mut core.waiting_uploads) {
            let records = match upload {
                WaitingUpload::Image(image) => image.records(self.mount_id, || {
                    let actions = core.machine.transition(TerminalEvent::ImageChunkReady);
                    actions.into_iter().find_map(|action| match action {
                        TerminalAction::SendImageChunk { epoch, seq } => Some((epoch, seq)),
                        _ => None,
                    })
                }),
                WaitingUpload::File {
                    paste_id,
                    name,
                    data,
                } => build_file_upload_records(
                    self.mount_id,
                    paste_id,
                    epoch,
                    &name,
                    &data,
                    DEFAULT_FILE_UPLOAD_CHUNK_BYTES,
                ),
            };
            for record in records {
                let _ = tx.send(record);
            }
        }
    }

    /// Control did not come, or the stream ended: the uploads that waited are not sent.
    fn refuse_waiting_uploads_locked(&self, core: &mut PaneCore) {
        for upload in std::mem::take(&mut core.waiting_uploads) {
            match upload {
                WaitingUpload::Image(ImageUpload { paste_id, .. }) => {
                    self.settle_paste_locked(core, paste_id, PasteResult::Rejected);
                }
                WaitingUpload::File { paste_id, .. } => {
                    core.pending_file_insert_ids.remove(&paste_id);
                    core.upload_receipts.push(UploadReceipt::File {
                        paste_id,
                        status: FileUploadStatus::Rejected,
                    });
                }
            }
        }
    }

    fn settle_paste_locked(&self, core: &mut PaneCore, paste_id: u32, result: PasteResult) {
        self.on_paste(paste_id, result);
        core.upload_receipts
            .push(UploadReceipt::Paste { paste_id, result });
    }

    /// Uploads a file via `UpstreamRecord::FileUpload` (`DP-098`, `DP-099`, `DP-100`, `NT-09`).
    /// When `insert_path_on_done` is true, inserts the returned remote/staged POSIX path into the
    /// PTY once `DownstreamRecord::FileUploaded(Done { path })` arrives. Takes control first when
    /// `Observing`; the file waits for it.
    pub fn upload_file(
        &self,
        name: &str,
        data: &[u8],
        insert_path_on_done: bool,
    ) -> Result<u32, TerminalClientError> {
        if u32::try_from(data.len()).is_err() {
            return Err(TerminalClientError::InvalidPayload(String::from(
                "file exceeds maximum protocol size",
            )));
        }
        let paste_id = self.next_paste_id.fetch_add(1, Ordering::Relaxed);
        if insert_path_on_done {
            self.lock_core().pending_file_insert_ids.insert(paste_id);
        }
        self.upload_with_control(WaitingUpload::File {
            paste_id,
            name: name.to_owned(),
            data: data.to_vec(),
        })
        .inspect_err(|_| {
            self.lock_core().pending_file_insert_ids.remove(&paste_id);
        })?;
        Ok(paste_id)
    }

    /// Whether input was refused since the last call because too much waited for control.
    pub fn take_input_refusal(&self) -> bool {
        self.input_refused.swap(false, Ordering::AcqRel)
    }

    /// Drains recorded `DownstreamRecord::Paste` and `DownstreamRecord::FileUploaded` receipts.
    pub fn take_upload_receipts(&self) -> Vec<UploadReceipt> {
        std::mem::take(&mut self.lock_core().upload_receipts)
    }

    /// Drains OSC 52 clipboard write payloads emitted by the terminal program.
    pub fn take_clipboard_writes(&self) -> Vec<Vec<u8>> {
        std::mem::take(&mut self.lock_core().clipboard_writes)
    }

    /// Triggers one row-shrink and restore `SIGWINCH` cycle on a controlled PTY (`DP-082`).
    /// Returns `true` if the cycle was dispatched, `false` if not controlled or `rows <= 1`.
    pub fn trigger_redraw(&self) -> bool {
        let mut core = self.lock_core();
        let mut resizes = core
            .machine
            .transition(TerminalEvent::RedrawRequested)
            .into_iter()
            .filter_map(|action| self.upstream_record(&core, action));
        let (Some(shorter), Some(restored)) = (resizes.next(), resizes.next()) else {
            return false;
        };
        let UpstreamRecord::Resize { seq, .. } = shorter else {
            return false;
        };
        self.pending_redraw_token.store(seq, Ordering::Release);
        let upstream_tx = self
            .upstream_tx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        let _ = upstream_tx.send(shorter);
        drop(core);
        let pending = Arc::clone(&self.pending_redraw_token);
        let shutdown = self.shutdown.clone();
        drop(self.tracker.spawn(async move {
            tokio::select! {
                () = shutdown.cancelled() => {}
                () = tokio::time::sleep(Duration::from_millis(REDRAW_RESTORE_MS)) => {
                    if pending
                        .compare_exchange(seq, 0, Ordering::AcqRel, Ordering::Acquire)
                        .is_ok()
                    {
                        let _ = upstream_tx.send(restored);
                    }
                }
            }
        }));
        true
    }

    /// Handles one parsed wheel or trackpad event (`NT-01`, `DP-081`, `NT-06`) without touching
    /// the VT lock: local scrollback motion is applied with the next frame, and program-bound
    /// motion becomes pointer input that never takes control. Returns what the event did.
    pub fn handle_wheel(&self, input: &WheelInput, pointer: WheelPointer) -> WheelMotion {
        let (motion, bytes) = self.lock_wheel().handle(input, pointer);
        match motion {
            WheelMotion::Scroll { rows } => {
                self.pending_scroll.add(rows);
                self.mark_dirty_and_wake();
            }
            WheelMotion::Report { .. } | WheelMotion::CursorKeys { .. } => {
                self.send_pointer_bytes(&bytes);
            }
            WheelMotion::None => {}
        }
        motion
    }

    /// Applies wheel scrolling still waiting for a frame and returns the resulting snapshot. The
    /// render thread does this as part of every frame; automation calls it to observe a gesture.
    pub fn apply_pending_scroll(&self) -> ScrollbackSnapshot {
        let mut core = self.lock_core();
        self.apply_pending_scroll_locked(&mut core);
        core.scrollback.snapshot()
    }

    /// Scrolls viewport by signed integer rows (negative = up into scrollback, positive = down).
    pub fn scroll_by_rows(&self, delta_rows: isize) -> ScrollbackSnapshot {
        let snap = {
            let mut core = self.lock_core();
            let snap = self.navigate_locked(&mut core, |sb, vt| sb.scroll_by_rows(vt, delta_rows));
            core.next_capture = CaptureScope::Full;
            self.publish_view_model_locked(&core);
            snap
        };
        self.mark_dirty_and_wake();
        snap
    }

    /// Jumps to the oldest scrollback row.
    pub fn scroll_to_top(&self) -> ScrollbackSnapshot {
        let snap = {
            let mut core = self.lock_core();
            let snap = self.navigate_locked(&mut core, ScrollbackState::scroll_to_top);
            core.next_capture = CaptureScope::Full;
            self.publish_view_model_locked(&core);
            snap
        };
        self.mark_dirty_and_wake();
        snap
    }

    /// Snaps back to the live bottom ("Back to latest" pill or follow-bottom).
    pub fn scroll_to_bottom(&self) -> ScrollbackSnapshot {
        let snap = {
            let mut core = self.lock_core();
            let _ = self.snap_to_bottom_locked(&mut core);
            core.next_capture = CaptureScope::Full;
            self.publish_view_model_locked(&core);
            core.scrollback.snapshot()
        };
        self.mark_dirty_and_wake();
        snap
    }

    /// Returns the current scrollback snapshot.
    #[must_use]
    pub fn scrollback_snapshot(&self) -> ScrollbackSnapshot {
        self.lock_core().scrollback.snapshot()
    }

    /// Routes a pointer event through `MouseController` against live VT modes (`NT-06`).
    ///
    /// A press is user attention and takes control when Observing, whether the program or this
    /// client handles it (GLOSSARY "Take control"); hover, drag, and release never do.
    ///
    /// A left press that the program takes ends the local selection, so a later copy cannot repeat it.
    pub fn handle_mouse_event(&self, input: &MouseInput) -> MouseRouteOutcome {
        let outcome = {
            let mut core = self.lock_core();
            let modes = mouse_modes(core.vt_modes, core.vt_grid);
            core.mouse.handle_event(input, &modes)
        };
        let pressed = input.action == sigo_vt::MouseAction::Press;
        match &outcome {
            MouseRouteOutcome::ReportToPty(bytes) if pressed => {
                let _ = self.send_input_bytes(bytes);
            }
            MouseRouteOutcome::ReportToPty(bytes) => self.send_pointer_bytes(bytes),
            _ if pressed => self.request_take(),
            _ => {}
        }
        if pressed
            && input.button == Some(sigo_vt::MouseButton::Left)
            && outcome != MouseRouteOutcome::HandleLocally
        {
            self.clear_selection();
        }
        outcome
    }

    /// Handles a press at viewport cell `(col, row)` with granularity `mode` (`NT-02`). A word or line is
    /// selected at once; characters only once the pointer drags to another cell.
    pub fn begin_selection(&self, col: u16, row: u16, mode: SelectionMode) {
        {
            let mut core = self.lock_core();
            let sb = core.vt.scrollbar();
            let abs_row = sb.offset.saturating_add(u64::from(row));
            let pos = AbsCellPos { abs_row, col };
            match mode {
                SelectionMode::Word => {
                    let (start, end) = word_span(&mut VtRows::new(&mut core.vt), pos);
                    core.selection.begin_span(start, end, mode);
                }
                SelectionMode::Line => {
                    let last_col = core.vt_grid.cols.saturating_sub(1);
                    let (start, end) = line_span(&mut VtRows::new(&mut core.vt), abs_row, last_col);
                    core.selection.begin_span(start, end, mode);
                }
                SelectionMode::Char | SelectionMode::Rectangle => {
                    core.selection.begin(pos, mode);
                }
            }
            core.next_capture = CaptureScope::Full;
        }
        self.mark_dirty_and_wake();
    }

    /// Updates an active pointer drag selection to viewport cell `(col, row)`.
    pub fn update_selection(&self, col: u16, row: u16) {
        {
            let mut core = self.lock_core();
            if !core.selection.is_dragging() {
                return;
            }
            let sb = core.vt.scrollbar();
            let abs_row = sb.offset.saturating_add(u64::from(row));
            core.selection.update(AbsCellPos { abs_row, col });
            core.next_capture = CaptureScope::Full;
        }
        self.mark_dirty_and_wake();
    }

    /// Completes an active drag selection. Returns `false` when the user only clicked.
    pub fn finish_selection(&self) -> bool {
        self.lock_core().selection.finish()
    }

    /// Sets an explicit selection in viewport coordinates (used by tests & automation).
    pub fn select_viewport_range(
        &self,
        start_col: u16,
        start_row: u16,
        end_col: u16,
        end_row: u16,
        rectangle: bool,
    ) {
        {
            let mut core = self.lock_core();
            let sb = core.vt.scrollbar();
            let anchor = AbsCellPos {
                abs_row: sb.offset.saturating_add(u64::from(start_row)),
                col: start_col,
            };
            let focus = AbsCellPos {
                abs_row: sb.offset.saturating_add(u64::from(end_row)),
                col: end_col,
            };
            let mode = if rectangle {
                SelectionMode::Rectangle
            } else {
                SelectionMode::Char
            };
            core.selection.set_span(anchor, focus, mode);
            core.next_capture = CaptureScope::Full;
        }
        self.mark_dirty_and_wake();
    }

    /// Clears any active selection. Returns `true` if one existed.
    pub fn clear_selection(&self) -> bool {
        let cleared = {
            let mut core = self.lock_core();
            let cleared = core.selection.clear();
            if cleared {
                core.next_capture = CaptureScope::Full;
            }
            cleared
        };
        if cleared {
            self.mark_dirty_and_wake();
        }
        cleared
    }

    /// Returns `true` if a selection is currently active.
    #[must_use]
    pub fn has_selection(&self) -> bool {
        self.lock_core().selection.is_active()
    }

    /// Extracts the selected UTF-8 text across wrapped lines, CJK wide chars, and scrollback (`NT-02`).
    #[must_use]
    pub fn selected_text(&self) -> Option<String> {
        let mut core = self.lock_core();
        let range = core.selection.range()?;
        let text = extract_selection_text(&mut core.vt, range);
        core.next_capture = CaptureScope::Full;
        Some(text)
    }

    /// Opens in-pane terminal search (`Cmd+F`, `NT-04`, `DP-103`).
    pub fn open_search(&self) -> TerminalSearchSnapshot {
        let snap = {
            let mut core = self.lock_core();
            let snap = core.search.open();
            self.publish_view_model_locked(&core);
            snap
        };
        self.mark_dirty_and_wake();
        snap
    }

    /// Closes in-pane terminal search and clears highlights (`Esc`, `NT-04`, `DP-103`).
    pub fn close_search(&self) -> Result<TerminalSearchSnapshot, TerminalClientError> {
        let snap = {
            let mut core = self.lock_core();
            let snap = {
                let PaneCore { vt, search, .. } = &mut *core;
                search.close(vt)?
            };
            core.next_capture = CaptureScope::Full;
            self.publish_view_model_locked(&core);
            snap
        };
        self.mark_dirty_and_wake();
        Ok(snap)
    }

    /// Closes the search if it is open. Returns `false` when there is none, so the key that asked
    /// can go to the program.
    pub fn dismiss_search(&self) -> bool {
        if !self.search_snapshot().open {
            return false;
        }
        if let Err(error) = self.close_search() {
            tracing::warn!(%error, "terminal search did not clear");
        }
        true
    }

    /// Runs `sigo-vt` search across scrollback + viewport and scrolls the first match into view.
    pub fn set_search_query(
        &self,
        query: &str,
        case_sensitive: bool,
    ) -> Result<TerminalSearchSnapshot, TerminalClientError> {
        let snap = {
            let mut core = self.lock_core();
            let target_row = {
                let PaneCore { vt, search, .. } = &mut *core;
                search.update_query(vt, query, case_sensitive)?
            };
            if let Some(row) = target_row {
                let _ = self.navigate_locked(&mut core, |sb, vt| sb.scroll_to_row(vt, row));
            }
            core.next_capture = CaptureScope::Full;
            self.publish_view_model_locked(&core);
            core.search.snapshot()
        };
        self.mark_dirty_and_wake();
        Ok(snap)
    }

    /// Moves to the next search match and scrolls it into view.
    pub fn search_next(&self) -> TerminalSearchSnapshot {
        let snap = {
            let mut core = self.lock_core();
            if let Some(row) = core.search.next_match() {
                let _ = self.navigate_locked(&mut core, |sb, vt| sb.scroll_to_row(vt, row));
                core.next_capture = CaptureScope::Full;
            }
            self.publish_view_model_locked(&core);
            core.search.snapshot()
        };
        self.mark_dirty_and_wake();
        snap
    }

    /// Moves to the previous search match and scrolls it into view.
    pub fn search_prev(&self) -> TerminalSearchSnapshot {
        let snap = {
            let mut core = self.lock_core();
            if let Some(row) = core.search.prev_match() {
                let _ = self.navigate_locked(&mut core, |sb, vt| sb.scroll_to_row(vt, row));
                core.next_capture = CaptureScope::Full;
            }
            self.publish_view_model_locked(&core);
            core.search.snapshot()
        };
        self.mark_dirty_and_wake();
        snap
    }

    /// Returns the current search snapshot.
    #[must_use]
    pub fn search_snapshot(&self) -> TerminalSearchSnapshot {
        self.lock_core().search.snapshot()
    }

    /// Hit-tests `(col, row)` in the current viewport for OSC 8 links, URLs, or file paths (`NT-05`).
    #[must_use]
    pub fn link_at(&self, col: u16, row: u16) -> Option<DetectedLink> {
        let mut core = self.lock_core();
        let fallback_cwd = core.fallback_cwd.clone();
        let detected = core
            .vt
            .capture(true)
            .ok()
            .and_then(|state| detect_link_at(&state, col, row, fallback_cwd.as_deref()));
        core.next_capture = CaptureScope::Full;
        detected
    }

    /// Updates hovered link state at viewport cell `(col, row)` and wakes renderer if changed.
    pub fn hover_at(&self, col: u16, row: u16) -> Option<DetectedLink> {
        let (detected, changed) = {
            let mut core = self.lock_core();
            let fallback_cwd = core.fallback_cwd.clone();
            let detected = core
                .vt
                .capture(true)
                .ok()
                .and_then(|state| detect_link_at(&state, col, row, fallback_cwd.as_deref()));
            core.next_capture = CaptureScope::Full;
            let changed = core.hovered_link != detected;
            if changed {
                core.hovered_link.clone_from(&detected);
            }
            (detected, changed)
        };
        if changed {
            self.mark_dirty_and_wake();
        }
        detected
    }

    /// Clears the hovered link underline.
    pub fn clear_hover(&self) {
        let changed = {
            let mut core = self.lock_core();
            core.hovered_link.take().is_some()
        };
        if changed {
            self.mark_dirty_and_wake();
        }
    }

    /// Uploads an image over `UpstreamRecord::Image` chunks and waits for the Host daemon's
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
        let paste_id = self.next_paste_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending_pastes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(paste_id, tx);
        let forget = || {
            self.pending_pastes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(&paste_id);
        };
        self.upload_image(ImageUpload {
            paste_id,
            image_type,
            bracketed,
            data: bytes,
        })
        .inspect_err(|_| forget())?;

        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(result)) => Ok(result),
            Ok(Err(_)) => Err(TerminalClientError::StreamClosed),
            Err(_) => {
                forget();
                let mut core = self.lock_core();
                let before = core.waiting_uploads.len();
                core.waiting_uploads
                    .retain(|upload| upload.paste_id() != paste_id);
                Ok(if core.waiting_uploads.len() < before {
                    PasteResult::Rejected
                } else {
                    PasteResult::Failed
                })
            }
        }
    }

    pub(crate) fn on_paste(&self, paste_id: u32, result: PasteResult) {
        let waiter = self
            .pending_pastes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&paste_id);
        if let Some(tx) = waiter {
            let _ = tx.send(result);
        }
    }

    /// Reports the grid that fits the pane's viewport. The first one mounts the pane (ADR-0095). In
    /// control it resizes the PTY and the local VT; while Observing it only sizes the next take.
    pub fn resize(&self, cols: u16, rows: u16, cell_width_px: u16, cell_height_px: u16) {
        let grid = GridSize::new(cols, rows);
        let cell = (cell_width_px > 0 && cell_height_px > 0).then_some(CellSize {
            width: cell_width_px,
            height: cell_height_px,
        });
        {
            let mut core = self.lock_core();
            let recell = cell.is_some() && core.vt_cell != cell;
            if recell {
                core.vt_cell = cell;
            }
            let event = if core.machine.awaits_first_mount() {
                TerminalEvent::MountRequested {
                    grid,
                    cell,
                    visible: core.machine.is_visible(),
                }
            } else {
                TerminalEvent::GridResized { grid, cell }
            };
            let actions = core.machine.transition(event);
            if !self.fit_vt_locked(&mut core) && recell {
                let same = core.vt_grid;
                self.resize_vt_locked(&mut core, same);
            }
            self.publish_view_model_locked(&core);
            self.dispatch_locked(&core, actions);
        }
        self.mark_dirty_and_wake();
    }

    /// The grid that fits the pane's viewport, as last reported to [`Self::resize`].
    #[must_use]
    pub fn viewport_grid(&self) -> Option<GridSize> {
        self.lock_core().machine.grid()
    }

    /// Whether the pane waits for its first measured grid, which mounts it.
    #[must_use]
    pub fn awaits_first_mount(&self) -> bool {
        self.lock_core().machine.awaits_first_mount()
    }

    /// Reports the default colors core answers to programs (OSC 10/11/12), so light and dark
    /// appearance reaches programs such as Codex. Repeating the same colors sends nothing.
    pub fn set_default_colors(&self, colors: DefaultColors) {
        let mut core = self.lock_core();
        let actions = core
            .machine
            .transition(TerminalEvent::DefaultColorsChanged { colors });
        self.dispatch_locked(&core, actions);
    }

    /// Captures the current VT [`RenderState`] under lock for GPU scene building (`sigo-native`).
    pub fn with_render_state<R>(
        &self,
        force_full: bool,
        f: impl FnOnce(&RenderState<'_>) -> R,
    ) -> Result<R, TerminalClientError> {
        self.with_render_frame(force_full, |state, _extras| f(state))
    }

    /// Captures the current VT [`RenderState`] plus complete interactive [`PaneFrameExtras`]
    /// (selection, hovered link, search matches, sub-row scroll above-row, Kitty graphics uploads,
    /// font settings, password input flag) under one lock acquisition (`SIGO-1068`).
    pub fn with_render_frame<R>(
        &self,
        force_full: bool,
        f: impl FnOnce(&RenderState<'_>, &PaneFrameExtras) -> R,
    ) -> Result<R, TerminalClientError> {
        let mut core = self.lock_core();
        self.apply_pending_scroll_locked(&mut core);
        let sb_snap = {
            let PaneCore { vt, scrollback, .. } = &mut *core;
            scrollback.sync(vt)
        };
        let above_row = if sb_snap.sub_row > 0.0 && sb_snap.viewport_offset > 0 {
            let prev_idx = u32::try_from(sb_snap.viewport_offset - 1).ok();
            prev_idx.and_then(|idx| {
                core.vt
                    .read_history(idx, 1)
                    .ok()
                    .map(|chunk| AboveViewportRow {
                        cols: chunk.cols,
                        cells: chunk.cells.to_vec(),
                        extras: chunk.extras.to_vec(),
                    })
            })
        } else {
            None
        };

        let effective_full = force_full || core.next_capture == CaptureScope::Full;
        core.next_capture = CaptureScope::Dirty;

        // First capture to read placements and determine which Kitty image generations need upload.
        let (needed_images, had_kitty, placement_count) = {
            let PaneCore {
                vt,
                kitty_generations,
                ..
            } = &mut *core;
            let state = vt.capture(effective_full)?;
            let mut needed = Vec::new();
            for p in &state.placements {
                if kitty_generations.get(&p.image_id) != Some(&p.generation)
                    && !needed.iter().any(|(id, _)| *id == p.image_id)
                {
                    needed.push((p.image_id, p.generation));
                }
            }
            (
                needed,
                !kitty_generations.is_empty(),
                state.placements.len(),
            )
        };

        let mut kitty_uploads = Vec::with_capacity(needed_images.len());
        for (image_id, generation) in needed_images {
            if let Some(data) = core
                .vt
                .kitty_image(image_id, KITTY_MAX_SIDE, KITTY_MAX_BYTES)
            {
                core.kitty_generations.insert(image_id, generation);
                kitty_uploads.push(KittyImageUpload {
                    image_id,
                    generation,
                    data,
                });
            }
        }
        let kitty_cleared = had_kitty && placement_count == 0;
        if kitty_cleared {
            core.kitty_generations.clear();
        }

        // Capture final snapshot (if `kitty_image` ran, keep full flag so dirty rows are preserved).
        let (result, sync_out, password_input, vt_modes, trimmed) = {
            let PaneCore {
                vt,
                selection,
                search,
                font,
                hovered_link,
                ..
            } = &mut *core;
            let state = vt.capture(effective_full || !kitty_uploads.is_empty())?;
            let sync_out = state.modes.synchronized_output();
            let password_input = state.cursor.password_input;
            let alt_screen = state.screen.is_alternate();
            let vt_modes = state.input_modes();
            let trimmed = state.scrollback_trimmed;
            let selection_span =
                selection.viewport_span(sb_snap.viewport_offset, state.rows, state.cols);
            let (search_matches, active_search_match) =
                search.viewport_matches(sb_snap.viewport_offset, state.rows, state.cols);
            let kitty_scroll_offset = i32::try_from(sb_snap.rows_from_bottom).unwrap_or(i32::MAX);

            let extras = PaneFrameExtras {
                font: font.clone(),
                scrollback: sb_snap,
                selection: selection_span,
                hovered_link: hovered_link.clone(),
                search_matches,
                active_search_match,
                above_row,
                kitty_scroll_offset,
                kitty_uploads,
                kitty_cleared,
                password_input,
                alt_screen,
            };
            let result = f(&state, &extras);
            (result, sync_out, password_input, vt_modes, trimmed)
        };

        let mut vm_changed = false;
        // Reflow after a resize can drop rows without any output.
        core.scrollback.note_trimmed(trimmed);
        if core.scrollback.snapshot().history_boundary != sb_snap.history_boundary {
            vm_changed = true;
        }
        if core.synchronized_output != sync_out {
            core.synchronized_output = sync_out;
            vm_changed = true;
        }
        if core.password_input != password_input {
            core.password_input = password_input;
            vm_changed = true;
        }
        if core.kitty_placement_count != placement_count {
            core.kitty_placement_count = placement_count;
            vm_changed = true;
        }
        if vm_changed {
            self.publish_view_model_locked(&core);
        }
        self.note_vt_modes_locked(&mut core, vt_modes);
        self.pending_key_echo.store(false, Ordering::Release);
        Ok(result)
    }

    /// Extracts plain visible grid lines for the test-only automation seam (`pane.gridText`).
    pub fn grid_text(&self) -> Result<PaneGridText, TerminalClientError> {
        let mut core = self.lock_core();
        let state = core.vt.capture(true)?;
        let cols = state.cols;
        let rows = state.rows;
        let mut lines = Vec::with_capacity(usize::from(rows));
        for row in 0..rows {
            lines.push(state.row_text(row));
        }
        drop(state);
        core.next_capture = CaptureScope::Full;
        let text = lines.join("\n");
        Ok(PaneGridText {
            pane_id: self.pane_id.clone(),
            cols,
            rows,
            lines,
            text,
        })
    }

    /// Builds a macOS `NSAccessibility` snapshot directly from `sigo-vt` in Rust (`NT-11`, zero JS).
    pub fn accessibility_snapshot(&self) -> Result<PaneAccessibilitySnapshot, TerminalClientError> {
        let mut core = self.lock_core();
        let state = core.vt.capture(true)?;
        let rows = state.rows;
        let cursor_col = state.cursor.x;
        let cursor_row = state.cursor.y;
        let password_input = state.cursor.password_input;
        let mut visible_lines = Vec::with_capacity(usize::from(rows));
        for row in 0..rows {
            visible_lines.push(state.row_text(row));
        }
        drop(state);
        core.next_capture = CaptureScope::Full;

        let value = visible_lines.join("\n");
        let selected_text = core
            .selection
            .range()
            .map(|r| extract_selection_text(&mut core.vt, r))
            .unwrap_or_default();

        // Compute UTF-16 range for NSAccessibilitySelectedTextRange: selected substring if found,
        // otherwise zero-length insertion caret at cursor row/col.
        let selected_range_utf16 = if !selected_text.is_empty()
            && let Some(byte_pos) = value.find(&selected_text)
        {
            let start = value[..byte_pos].encode_utf16().count();
            let len = selected_text.encode_utf16().count();
            (start, len)
        } else {
            let mut offset = 0usize;
            for (idx, line) in visible_lines.iter().enumerate() {
                if idx == usize::from(cursor_row) {
                    let prefix_chars = usize::from(cursor_col);
                    let col_utf16: usize =
                        line.chars().take(prefix_chars).map(char::len_utf16).sum();
                    offset += col_utf16;
                    break;
                }
                offset += line.encode_utf16().count() + 1;
            }
            (offset, 0)
        };

        let label = if core.title.trim().is_empty() {
            String::from("Terminal screen")
        } else {
            core.title.clone()
        };

        Ok(PaneAccessibilitySnapshot {
            pane_id: self.pane_id.clone(),
            label,
            role_description: "Terminal screen",
            visible_lines,
            value,
            cursor_col,
            cursor_row,
            selected_text,
            selected_range_utf16,
            keyboard_access: core.keyboard_access.label(),
            password_input,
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

    pub(crate) fn reattach_and_remount(&self, new_tx: mpsc::UnboundedSender<UpstreamRecord>) {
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
    fn fit_vt_locked(&self, core: &mut PaneCore) -> bool {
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

    fn resize_vt_locked(&self, core: &mut PaneCore, grid: GridSize) {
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
            let _ = self.send_text(&escaped_path);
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

    /// Sends pointer-derived report bytes (wheel, hover, drag, release). Unlike typed input it never
    /// takes control, never snaps scrollback, and is not a keystroke awaiting echo.
    fn send_pointer_bytes(&self, bytes: &[u8]) {
        if bytes.is_empty() || self.input_gated.load(Ordering::Acquire) {
            return;
        }
        let mut core = self.lock_core();
        let actions = core.machine.transition(TerminalEvent::PointerInput {
            data: bytes.to_vec(),
        });
        if !actions.is_empty() {
            self.input_bytes
                .fetch_add(bytes.len() as u64, Ordering::Relaxed);
        }
        self.dispatch_locked(&core, actions);
    }

    /// Snaps scrollback to the live bottom, discarding wheel motion not yet applied.
    fn snap_to_bottom_locked(&self, core: &mut PaneCore) -> bool {
        self.navigate_locked(core, ScrollbackState::snap_to_bottom)
    }

    /// Runs an explicit scrollback navigation. Wheel motion not yet applied is discarded so it
    /// cannot move the viewport away from where the user just asked to go.
    fn navigate_locked<R>(
        &self,
        core: &mut PaneCore,
        navigate: impl FnOnce(&mut ScrollbackState, &mut Terminal) -> R,
    ) -> R {
        self.pending_scroll.clear();
        let PaneCore { vt, scrollback, .. } = core;
        navigate(scrollback, vt)
    }

    fn apply_pending_scroll_locked(&self, core: &mut PaneCore) {
        let rows = self.pending_scroll.take();
        if rows == 0.0 {
            return;
        }
        let before = core.scrollback.snapshot();
        let after = {
            let PaneCore { vt, scrollback, .. } = &mut *core;
            scrollback.scroll_by(vt, rows)
        };
        if after == before {
            return;
        }
        core.next_capture = CaptureScope::Full;
        if (after.rows_from_bottom, after.at_bottom) != (before.rows_from_bottom, before.at_bottom)
        {
            self.publish_view_model_locked(core);
        }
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
    fn dispatch_locked(&self, core: &PaneCore, actions: Vec<TerminalAction>) {
        let tx = self
            .upstream_tx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        for action in actions {
            if let Some(record) = self.upstream_record(core, action) {
                let _ = tx.send(record);
            }
        }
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
