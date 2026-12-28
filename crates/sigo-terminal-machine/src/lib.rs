//! Sans-IO terminal control lease, attention, presize, and Observing state machine (ADR-0016, ADR-0087).
//!
//! Enforces protocol invariants without performing I/O:
//! - Opening or typing into an Observing pane requests `Take` with the pane's measured grid
//!   (presize); without a measured grid the take waits for one.
//! - A replaced records stream remounts passively: prior visibility and grid, and a guarded
//!   `Take { resume: true }` only when this pane held control (ADR-0095).
//! - A holder follows its viewport, except after another viewer moved the PTY: then its next user
//!   attention puts the size back (ADR-0016).
//! - Input and resize bytes are never sent with `epoch == 0`.
//! - While `Take` is in flight, input/resize are queued (bounded) and flushed in strict
//!   `Resize -> Cell -> Input` order once `Control::Taken` grants a non-zero epoch.
//! - Input, terminal replies and image chunks share one sequence. Only a pane in control numbers
//!   replies and image chunks (ADR-0027, ADR-0028).
//! - On control loss or stream reset, ambiguous/unconfirmed state is cleared rather than silently
//!   replayed (ADR-0016).

// Sans-IO by construction: import from `core` and `alloc`; I/O, threads and clocks belong to the
// client crate that drives this machine (ADR-0087 section 10, ADR-0097 section 8).
#![cfg_attr(not(test), no_std)]

extern crate alloc;

pub mod handoff;
pub mod presence;

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

pub use handoff::{
    FocusedTerminal, HANDOFF_DWELL_MS, HANDOFF_IDLE_MS, HANDOFF_TTL_MS, HandoffAction,
    HandoffEntry, HandoffEvent, HandoffMachine, HandoffPhase, HandoffTarget,
};
pub use presence::{PresenceRoster, ViewerPresence, format_viewers_label};

/// Canonical observing banner descriptor projected from [`ControlState::Observing`].
///
/// Uses canonical GLOSSARY terminology (`Observing` and `Take control` -- never `read-only` or `Run`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObservingBanner {
    /// Always `"Observing"`.
    pub label: &'static str,
    /// Human-readable holder detail (e.g. `"iPhone is in control"` or `"Type or click Take control"`).
    pub detail: String,
    /// Action button copy (always `"Take control"`).
    pub cta: &'static str,
}

/// Conservative max chunk size per `Input` / `Reply` record (wire limit is 64 KiB).
pub const MAX_INPUT_CHUNK_BYTES: usize = 60 * 1024;

/// Input bytes kept until a take is granted. When they are full, the newest input is refused.
pub const MAX_PENDING_INPUT_BYTES: usize = 1024 * 1024;

/// Grid dimensions in terminal columns and rows (clamped to >= 1x1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct GridSize {
    pub cols: u16,
    pub rows: u16,
}

impl GridSize {
    /// Constructs a normalized grid size clamped to at least 1x1.
    #[must_use]
    pub const fn new(cols: u16, rows: u16) -> Self {
        Self {
            cols: if cols == 0 { 1 } else { cols },
            rows: if rows == 0 { 1 } else { rows },
        }
    }
}

/// Device-pixel cell dimensions reported alongside resize for Kitty graphics / TIOCGWINSZ.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct CellSize {
    pub width: u16,
    pub height: u16,
}

/// Default colors (`0xRRGGBB`) the terminal reports to programs that query them (OSC 10/11/12).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct DefaultColors {
    pub foreground: u32,
    pub background: u32,
    pub cursor: u32,
}

/// Who currently holds write control of the terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LeaseOwner {
    /// No active writer holds the lease.
    None,
    /// This desktop mount owns the lease.
    SelfOwned,
    /// Another viewer (computer or named remote device) owns the lease.
    Other { holder: Option<String> },
}

/// Outcome of a `Take` control request reported by the Host daemon.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TakeOutcome {
    None,
    Taken,
    Conflict,
    Unavailable,
}

/// Why the Host daemon ended a mount.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnmountCause {
    /// The Host daemon stopped serving the terminal, as in a restart. The pane resumes control once
    /// it is served again (ADR-0095).
    ServiceLost,
    /// The terminal ended or this mount was closed on purpose: nothing is left to resume.
    Ended,
}

/// Canonical user-observable control state of a mounted terminal pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ControlState {
    /// Not yet mounted on a terminal records stream.
    Unmounted,
    /// Mount request sent, awaiting `Mounted` acknowledgement.
    Mounting,
    /// Mounted and viewing output without holding write control (`Observing`).
    Observing { other_holder: Option<String> },
    /// `Take` control request is in flight with presize grid dimensions. A `resume` take is a
    /// returning holder's guarded reconnect take; it never preempts (ADR-0095).
    Taking {
        take_id: u32,
        grid: GridSize,
        resume: bool,
    },
    /// This pane holds write control at `epoch` (always non-zero).
    Controlled { epoch: u32 },
}

/// Which [`ControlState`] a pane is in, without its data.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ControlPhase {
    Unmounted,
    Mounting,
    Observing,
    Taking,
    Controlled,
}

impl ControlPhase {
    /// Canonical user-facing status label.
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Unmounted => "Unmounted",
            Self::Mounting => "Mounting",
            Self::Observing => "Observing",
            Self::Taking => "Taking",
            Self::Controlled => "Controlled",
        }
    }
}

impl ControlState {
    #[must_use]
    pub const fn phase(&self) -> ControlPhase {
        match self {
            Self::Unmounted => ControlPhase::Unmounted,
            Self::Mounting => ControlPhase::Mounting,
            Self::Observing { .. } => ControlPhase::Observing,
            Self::Taking { .. } => ControlPhase::Taking,
            Self::Controlled { .. } => ControlPhase::Controlled,
        }
    }

    /// Returns the active write epoch when controlled, or `None` otherwise.
    #[must_use]
    pub const fn epoch(&self) -> Option<u32> {
        match self {
            Self::Controlled { epoch } => Some(*epoch),
            Self::Unmounted | Self::Mounting | Self::Observing { .. } | Self::Taking { .. } => None,
        }
    }
}

/// Events fed into [`TerminalMachine::transition`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TerminalEvent {
    /// Mount this pane on a terminal records stream. Mounting is passive: control waits for the
    /// user's attention (ADR-0095).
    MountRequested {
        /// Grid measured from the pane's viewport. A pane without one does not mount.
        grid: GridSize,
        cell: Option<CellSize>,
        visible: bool,
    },
    /// The records stream was replaced (a new connection generation). Mounts again with the
    /// pane's own visibility and grid; resumes control only if this pane held it (ADR-0095).
    Remount,
    /// Host daemon confirmed the mount (`DownstreamRecord::Mounted`).
    MountedAck,
    /// Pane visibility changed (tab switch, window occlusion/minimize).
    VisibilityChanged { visible: bool },
    /// Pane focus changed.
    FocusChanged { focused: bool },
    /// Application window attention state changed (foreground + focused per ADR-0016).
    AttentionChanged { active: bool },
    /// User explicitly requested write control (e.g., Take control action or focus takeover).
    TakeRequested,
    /// User typed bytes into the terminal: intentional input that takes control when Observing.
    UserInput { data: Vec<u8> },
    /// Pointer-derived report bytes (wheel, hover, drag, release). Never takes control: sent while
    /// Controlled, kept behind the input that started an in-flight take, dropped otherwise
    /// (GLOSSARY "Take control": scrolling and hovering leave ownership unchanged).
    PointerInput { data: Vec<u8> },
    /// Local VT parser produced a reply sequence (e.g., DA/DSR/Kitty response). Every viewer parses
    /// the same query, so only the one in control answers it, and never later (ADR-0028).
    VtReply { data: Vec<u8> },
    /// The next chunk of an image upload is ready. The client keeps its bytes and sends chunks one
    /// after another, so that typed input goes out between them (ADR-0027).
    ImageChunkReady,
    /// The pane's viewport was measured at a new grid and optional device-pixel cell size.
    /// Resizes the PTY only while this pane holds control.
    GridResized {
        grid: GridSize,
        cell: Option<CellSize>,
    },
    /// Terminal scheme or appearance changed the default colors programs should see.
    DefaultColorsChanged { colors: DefaultColors },
    /// The PTY has a size this pane did not ask for, or its own again (`DownstreamRecord::Moved`).
    /// `seq` is the last resize of this pane that it follows. It is never attention: another
    /// viewer's size stays until the user types or takes control (ADR-0016).
    PtyMoved { seq: u32, grid: GridSize },
    /// The user asked the program to draw its screen again: one row less, and the pane's size once
    /// the caller reports [`TerminalEvent::RedrawSettled`].
    RedrawRequested,
    /// The program had time to see the shorter size, which resize `seq` asked for.
    RedrawSettled { seq: u32 },
    /// Host daemon sent a `DownstreamRecord::Control` update.
    ControlUpdate {
        epoch: u32,
        take_id: u32,
        take: TakeOutcome,
        /// The PTY's actual grid, when the Host daemon states it: with every granted take, and
        /// when this holder's PTY moved without it asking (ADR-0095).
        grid: Option<GridSize>,
        owner: LeaseOwner,
    },
    /// Host daemon updated the list of other viewers observing this terminal (DP-075).
    ViewersUpdated { viewers: Vec<ViewerPresence> },
    /// Host daemon unmounted this pane.
    Unmounted { cause: UnmountCause },
    /// Underlying records stream disconnected or reset.
    StreamReset,
    /// Caller requested unmount.
    UnmountRequested,
    /// User left the terminal view; releases mount and viewer presence immediately (DP-075).
    LeaveView,
}

/// Commands emitted by [`TerminalMachine::transition`] for the Layer 3 client.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TerminalAction {
    /// Send `UpstreamRecord::Mount` with the grid measured last. It never resizes the PTY.
    SendMount { grid: GridSize, visible: bool },
    /// Send `UpstreamRecord::Visibility`.
    SendVisibility { visible: bool },
    /// Send `UpstreamRecord::Take`. The Host daemon answers `Taken` with the PTY's actual grid; a
    /// resume take never preempts and leaves a PTY it still holds untouched (ADR-0095).
    SendTake {
        take_id: u32,
        grid: GridSize,
        resume: bool,
    },
    /// Send `UpstreamRecord::Resize` (always with non-zero `epoch` and `seq`).
    SendResize {
        epoch: u32,
        seq: u32,
        grid: GridSize,
    },
    /// Send `UpstreamRecord::Cell` (non-zero device-pixel cell metrics).
    SendCell { cell: CellSize },
    /// Send `UpstreamRecord::Colors` (cached by the Host daemon until this mount holds control).
    SendColors { colors: DefaultColors },
    /// Send `UpstreamRecord::Input` (always with non-zero `epoch` and `seq`).
    SendInput { epoch: u32, seq: u32, data: Vec<u8> },
    /// Send `UpstreamRecord::Reply` (always with non-zero `epoch` and `seq`).
    SendReply { epoch: u32, seq: u32, data: Vec<u8> },
    /// Send the chunk that is ready as `UpstreamRecord::Image`. An upload that began in another
    /// epoch lost control on the way and is over.
    SendImageChunk { epoch: u32, seq: u32 },
    /// Tell the user that the input just given was not sent: too much waits for control already.
    /// Later input is refused too until the waiting input is sent or dropped, so that nothing
    /// arrives with a gap before it.
    InputRefused,
    /// Send `UpstreamRecord::Unmount`.
    SendUnmount,
}

/// Why a pane that is Observing takes control as soon as it can.
#[derive(Debug, Clone, Copy, Default)]
struct PendingTake {
    /// User attention (focusing the pane, typing, Take control) waits for this mount or for a
    /// measured grid. It ends with the stream, like the input typed with it.
    attention: bool,
    /// Survives a replaced records stream, and a take that was not answered before it.
    resume: Option<ResumeClaim>,
}

/// This pane held control when its records stream ended or it was hidden. It resumes once it is
/// visible, and gives the claim up once another viewer takes control.
#[derive(Debug, Clone, Copy)]
struct ResumeClaim {
    /// The cell metrics the PTY had.
    cell: Option<CellSize>,
}

/// The PTY's size while this pane holds control.
#[derive(Debug, Clone, Copy, Default)]
struct PtySize {
    /// How many resizes this pane sent since its last take.
    sent: u32,
    /// The size something else gave the PTY since then. The pane then stops following its layout
    /// until the user attends to it again (ADR-0016).
    moved: Option<GridSize>,
}

/// Input that waits for a take, oldest first.
#[derive(Debug, Clone, Default)]
struct PendingInput {
    chunks: Vec<Vec<u8>>,
    bytes: usize,
    /// Typed input did not fit, so nothing after it is accepted either.
    refusing: bool,
}

impl PendingInput {
    /// Whether `data` was kept. Input that waits is never dropped to make room.
    fn push(&mut self, data: Vec<u8>) -> bool {
        if self.refusing || self.bytes + data.len() > MAX_PENDING_INPUT_BYTES {
            return false;
        }
        self.bytes += data.len();
        self.chunks.push(data);
        true
    }
}

/// Whether the pane had its first mount. Before it, attention waits for the mount. After a lost
/// connection a click only asks the client to connect again.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Opening,
    Opened,
}

/// Pure sans-IO state machine for one mounted terminal pane.
///
/// Owns the mount state that must survive a replaced records stream (protocol visibility, the
/// measured grid, and the take intent), so reconnecting is one passive [`TerminalEvent::Remount`].
#[derive(Debug, Clone)]
pub struct TerminalMachine {
    state: ControlState,
    visible: bool,
    focused: bool,
    attention_active: bool,
    pending_take: PendingTake,
    grid: Option<GridSize>,
    cell: Option<CellSize>,
    default_colors: Option<DefaultColors>,
    viewers: Vec<ViewerPresence>,
    last_take_outcome: TakeOutcome,
    pty: PtySize,
    phase: Phase,
    pending_cell: Option<CellSize>,
    pending_inputs: PendingInput,
    next_take_id: u32,
    next_seq: u32,
}

impl Default for TerminalMachine {
    fn default() -> Self {
        Self::new()
    }
}

impl TerminalMachine {
    /// Creates an unmounted terminal machine with no measured grid.
    #[must_use]
    pub fn new() -> Self {
        Self {
            state: ControlState::Unmounted,
            visible: true,
            focused: false,
            attention_active: true,
            pending_take: PendingTake::default(),
            grid: None,
            cell: None,
            default_colors: None,
            viewers: Vec::new(),
            last_take_outcome: TakeOutcome::None,
            pty: PtySize::default(),
            phase: Phase::Opening,
            pending_cell: None,
            pending_inputs: PendingInput::default(),
            next_take_id: 1,
            next_seq: 1,
        }
    }

    /// Current control state.
    #[must_use]
    pub fn state(&self) -> &ControlState {
        &self.state
    }

    /// Returns `true` when the pane is currently in `Observing` mode.
    #[must_use]
    pub const fn is_observing(&self) -> bool {
        matches!(self.state, ControlState::Observing { .. })
    }

    /// Returns `true` when this pane holds write control with a valid non-zero epoch.
    #[must_use]
    pub const fn is_controlled(&self) -> bool {
        matches!(self.state, ControlState::Controlled { .. })
    }

    /// Returns the name of the other holder when `Observing`, if reported by the Host daemon.
    #[must_use]
    pub fn other_holder(&self) -> Option<&str> {
        match &self.state {
            ControlState::Observing { other_holder } => other_holder.as_deref(),
            _ => None,
        }
    }

    /// Projects the canonical `Observing` banner descriptor when observing, or `None` otherwise.
    #[must_use]
    pub fn observing_banner(&self) -> Option<ObservingBanner> {
        match &self.state {
            ControlState::Observing { other_holder } => {
                let detail = match other_holder.as_deref() {
                    Some(holder) if !holder.trim().is_empty() => {
                        format!("{} is in control", holder.trim())
                    }
                    _ => String::from("Type or click Take control"),
                };
                Some(ObservingBanner {
                    label: "Observing",
                    detail,
                    cta: "Take control",
                })
            }
            _ => None,
        }
    }

    /// Other viewers currently observing this terminal (never includes self).
    #[must_use]
    pub fn viewers(&self) -> &[ViewerPresence] {
        &self.viewers
    }

    /// Canonical observer presence label (e.g. `"iPhone is observing"`), or `None` if alone.
    #[must_use]
    pub fn viewer_presence_label(&self) -> Option<String> {
        format_viewers_label(&self.viewers)
    }

    /// Answer to this pane's most recent `Take`, kept across remounts; `None` before the first one.
    #[must_use]
    pub const fn last_take_outcome(&self) -> TakeOutcome {
        self.last_take_outcome
    }

    /// Whether the pane is open but was not mounted yet, because nothing measured it.
    #[must_use]
    pub fn awaits_first_mount(&self) -> bool {
        matches!(self.state, ControlState::Unmounted) && self.phase == Phase::Opening
    }

    /// Whether the desktop window currently holds user attention (ADR-0016).
    #[must_use]
    pub const fn attention_active(&self) -> bool {
        self.attention_active
    }

    /// Whether the pane is visible to the Host daemon (`UpstreamRecord::Visibility`).
    #[must_use]
    pub const fn is_visible(&self) -> bool {
        self.visible
    }

    /// Whether the pane currently holds keyboard focus.
    #[must_use]
    pub const fn is_focused(&self) -> bool {
        self.focused
    }

    /// Grid measured from the pane's viewport, or `None` until measured.
    #[must_use]
    pub const fn grid(&self) -> Option<GridSize> {
        self.grid
    }

    /// Transitions the state machine for `event` and returns protocol actions to emit.
    pub fn transition(&mut self, event: TerminalEvent) -> Vec<TerminalAction> {
        let mut actions = Vec::new();
        match event {
            TerminalEvent::MountRequested {
                grid,
                cell,
                visible,
            } => {
                let grid = GridSize::new(grid.cols, grid.rows);
                self.grid = Some(grid);
                if let Some(cell) = cell.filter(|c| c.width > 0 && c.height > 0) {
                    self.cell = Some(cell);
                }
                self.first_mount(grid, visible, &mut actions);
            }
            TerminalEvent::Remount => {
                let waiting = self.awaits_first_mount();
                self.end_stream();
                match self.grid {
                    Some(grid) if !waiting => self.mount(grid, &mut actions),
                    // A pane that was never measured still waits for its first mount.
                    _ => self.phase = Phase::Opening,
                }
            }
            TerminalEvent::MountedAck => {
                if matches!(self.state, ControlState::Mounting) {
                    self.state = ControlState::Observing { other_holder: None };
                    // Report before `Take` so core attaches this viewer with its colors.
                    if let Some(colors) = self.default_colors {
                        actions.push(TerminalAction::SendColors { colors });
                    }
                    self.claim(&mut actions);
                }
            }
            TerminalEvent::VisibilityChanged { visible } => {
                if self.visible != visible {
                    self.visible = visible;
                    if !matches!(self.state, ControlState::Unmounted) {
                        actions.push(TerminalAction::SendVisibility { visible });
                    }
                    // A holder that waited hidden resumes.
                    self.claim(&mut actions);
                }
            }
            TerminalEvent::FocusChanged { focused } => {
                self.focused = focused;
            }
            TerminalEvent::AttentionChanged { active } => {
                self.attention_active = active;
            }
            TerminalEvent::TakeRequested => match self.state {
                ControlState::Unmounted => {
                    self.pending_take.attention = self.phase == Phase::Opening;
                }
                // Before the mount is confirmed, the request waits for it.
                ControlState::Mounting | ControlState::Observing { .. } => {
                    self.pending_take.attention = true;
                    self.claim(&mut actions);
                }
                ControlState::Controlled { epoch } => self.reclaim_size(epoch, &mut actions),
                // The Host daemon can refuse a resume; the user's own request then takes control.
                ControlState::Taking { resume, .. } => self.pending_take.attention |= resume,
            },
            TerminalEvent::UserInput { data } => {
                if data.is_empty() {
                    return actions;
                }
                match self.state {
                    ControlState::Controlled { epoch } => {
                        self.reclaim_size(epoch, &mut actions);
                        self.push_input_chunks(epoch, &data, &mut actions);
                    }
                    ControlState::Mounting | ControlState::Observing { .. } => {
                        self.enqueue_typed(data, &mut actions);
                        self.pending_take.attention = true;
                        self.claim(&mut actions);
                    }
                    ControlState::Taking { resume, .. } => {
                        self.enqueue_typed(data, &mut actions);
                        self.pending_take.attention |= resume;
                    }
                    // Typed into a pane that opens: it waits for the mount like the attention.
                    ControlState::Unmounted if self.phase == Phase::Opening => {
                        self.enqueue_typed(data, &mut actions);
                        self.pending_take.attention = true;
                    }
                    ControlState::Unmounted => {}
                }
            }
            TerminalEvent::PointerInput { data } => {
                if data.is_empty() {
                    return actions;
                }
                match self.state {
                    ControlState::Controlled { epoch } => {
                        self.push_input_chunks(epoch, &data, &mut actions);
                    }
                    // A pointer report that does not fit is not worth a message to the user.
                    ControlState::Taking { .. } => {
                        let _ = self.pending_inputs.push(data);
                    }
                    ControlState::Mounting
                    | ControlState::Observing { .. }
                    | ControlState::Unmounted => {}
                }
            }
            TerminalEvent::VtReply { data } => {
                if let ControlState::Controlled { epoch } = self.state {
                    self.push_reply_chunks(epoch, &data, &mut actions);
                }
            }
            TerminalEvent::ImageChunkReady => {
                if let ControlState::Controlled { epoch } = self.state {
                    let seq = self.alloc_seq();
                    actions.push(TerminalAction::SendImageChunk { epoch, seq });
                }
            }
            TerminalEvent::GridResized { grid, cell } => {
                let normalized = GridSize::new(grid.cols, grid.rows);
                let valid_cell = cell.filter(|c| c.width > 0 && c.height > 0);
                let grid_changed = self.grid != Some(normalized);
                let cell_changed = valid_cell.is_some() && self.cell != valid_cell;
                self.grid = Some(normalized);
                if valid_cell.is_some() {
                    self.cell = valid_cell;
                }
                match self.state {
                    ControlState::Controlled { epoch } => {
                        if self.pty.moved == Some(normalized) {
                            // The layout reached the size the PTY has.
                            self.pty.moved = None;
                        } else if grid_changed && self.pty.moved.is_none() {
                            self.send_resize(epoch, normalized, &mut actions);
                        }
                        if cell_changed && let Some(cell_size) = self.cell {
                            actions.push(TerminalAction::SendCell { cell: cell_size });
                        }
                    }
                    ControlState::Mounting
                    | ControlState::Observing { .. }
                    | ControlState::Taking { .. } => {
                        if let Some(cell_size) = valid_cell {
                            self.pending_cell = Some(cell_size);
                        }
                        // Attention that waited for a measured grid takes control now.
                        self.claim(&mut actions);
                    }
                    ControlState::Unmounted => {}
                }
            }
            TerminalEvent::DefaultColorsChanged { colors } => {
                if self.default_colors != Some(colors) {
                    self.default_colors = Some(colors);
                    // Unmounted and mounting panes report on `MountedAck`.
                    if !matches!(self.state, ControlState::Unmounted | ControlState::Mounting) {
                        actions.push(TerminalAction::SendColors { colors });
                    }
                }
            }
            TerminalEvent::PtyMoved { seq, grid } => {
                // A later resize of this pane replaced a size that an older one follows.
                if self.is_controlled() && seq == self.pty.sent {
                    let grid = GridSize::new(grid.cols, grid.rows);
                    self.pty.moved = (self.grid != Some(grid)).then_some(grid);
                }
            }
            TerminalEvent::RedrawRequested => {
                if let (ControlState::Controlled { epoch }, Some(grid)) = (&self.state, self.grid)
                    && grid.rows > 1
                {
                    let epoch = *epoch;
                    let shorter = GridSize::new(grid.cols, grid.rows - 1);
                    self.send_resize(epoch, shorter, &mut actions);
                }
            }
            TerminalEvent::RedrawSettled { seq } => {
                // A later resize already gave the PTY the pane's size.
                if let (ControlState::Controlled { epoch }, Some(grid)) = (&self.state, self.grid)
                    && seq == self.pty.sent
                {
                    let epoch = *epoch;
                    self.send_resize(epoch, grid, &mut actions);
                }
            }
            TerminalEvent::ControlUpdate {
                epoch,
                take_id,
                take,
                grid: stated_grid,
                owner,
            } => {
                self.update_control(epoch, take_id, take, stated_grid, owner, &mut actions);
            }
            TerminalEvent::ViewersUpdated { viewers } => {
                if matches!(self.state, ControlState::Unmounted) {
                    self.viewers.clear();
                } else {
                    let mut deduped = Vec::with_capacity(viewers.len());
                    for v in viewers {
                        if !deduped.contains(&v) {
                            deduped.push(v);
                        }
                    }
                    self.viewers = deduped;
                }
            }
            TerminalEvent::Unmounted { cause } => match cause {
                UnmountCause::ServiceLost => self.end_stream(),
                UnmountCause::Ended => {
                    self.pending_take = PendingTake::default();
                    self.clear_mount();
                }
            },
            TerminalEvent::StreamReset => self.end_stream(),
            TerminalEvent::UnmountRequested | TerminalEvent::LeaveView => {
                self.pending_take = PendingTake::default();
                self.phase = Phase::Opened;
                self.pending_inputs = PendingInput::default();
                if !matches!(self.state, ControlState::Unmounted) {
                    self.clear_mount();
                    self.visible = false;
                    actions.push(TerminalAction::SendUnmount);
                }
            }
        }
        actions
    }

    /// Mounts with the attention and the input that waited for it.
    fn update_control(
        &mut self,
        epoch: u32,
        take_id: u32,
        take: TakeOutcome,
        stated_grid: Option<GridSize>,
        owner: LeaseOwner,
        actions: &mut Vec<TerminalAction>,
    ) {
        if matches!(self.state, ControlState::Unmounted) {
            return;
        }
        // Mounted is followed by an unsolicited control snapshot. It cannot
        // reject the Take that Mounted triggered or discard its queued input.
        if matches!(self.state, ControlState::Taking { .. })
            && take_id == 0
            && take == TakeOutcome::None
            && !matches!(owner, LeaseOwner::SelfOwned)
        {
            return;
        }
        if take != TakeOutcome::None {
            self.last_take_outcome = take;
            // The take was answered, so nothing is left to resume.
            self.pending_take.resume = None;
        }
        match owner {
            LeaseOwner::SelfOwned if epoch > 0 && take != TakeOutcome::Conflict => {
                self.pending_take.attention = false;
                self.state = ControlState::Controlled { epoch };
                // The PTY follows this pane's viewport while it holds control.
                if let (Some(stated), Some(grid)) = (stated_grid, self.grid)
                    && grid != stated
                {
                    self.send_resize(epoch, grid, actions);
                }
                if let Some(cell) = self.pending_cell.take() {
                    actions.push(TerminalAction::SendCell { cell });
                }
                for input in core::mem::take(&mut self.pending_inputs).chunks {
                    self.push_input_chunks(epoch, &input, actions);
                }
            }
            LeaseOwner::Other { holder } => {
                self.drop_unconfirmed_input();
                // Another viewer's size stays, even after it leaves (ADR-0016).
                self.pending_take.resume = None;
                self.state = ControlState::Observing {
                    other_holder: holder,
                };
                self.claim(actions);
            }
            LeaseOwner::None | LeaseOwner::SelfOwned => {
                self.drop_unconfirmed_input();
                // Nobody took over: the Host daemon suspended this hidden pane's lease.
                if self.is_controlled() {
                    self.pending_take.resume = Some(ResumeClaim { cell: self.cell });
                }
                self.state = ControlState::Observing { other_holder: None };
                self.claim(actions);
            }
        }
    }

    fn first_mount(&mut self, grid: GridSize, visible: bool, actions: &mut Vec<TerminalAction>) {
        self.visible = visible;
        self.pending_take.resume = None;
        let waiting = if self.awaits_first_mount() {
            core::mem::take(&mut self.pending_inputs)
        } else {
            PendingInput::default()
        };
        self.mount(grid, actions);
        self.pending_inputs = waiting;
    }

    /// Control was lost or refused: unconfirmed input is not replayed later, except when the user
    /// asked for control meanwhile and the next take delivers it.
    fn drop_unconfirmed_input(&mut self) {
        if !self.pending_take.attention {
            self.pending_inputs = PendingInput::default();
        }
    }

    /// Sends `Mount` with this pane's own visibility; control waits for `MountedAck`.
    fn mount(&mut self, grid: GridSize, actions: &mut Vec<TerminalAction>) {
        self.clear_mount();
        self.pending_cell = match self.pending_take.resume {
            // The PTY kept the cell metrics it had; report only a change.
            Some(ResumeClaim { cell }) => self.cell.filter(|c| Some(*c) != cell),
            None => self.cell,
        };
        self.state = ControlState::Mounting;
        actions.push(TerminalAction::SendMount {
            grid,
            visible: self.visible,
        });
    }

    /// The records stream ended without an unmount: a holder's lease waits for it in the Host
    /// daemon's Control grace, so remember to resume it. Attention ends with the input typed for
    /// it: a click never takes control from another device long after it was made.
    fn end_stream(&mut self) {
        self.pending_take.attention = false;
        // A take that was not answered keeps the claim it had before; its input is dropped below.
        if self.is_controlled() {
            self.pending_take.resume = Some(ResumeClaim { cell: self.cell });
        }
        self.clear_mount();
    }

    fn send_resize(&mut self, epoch: u32, grid: GridSize, actions: &mut Vec<TerminalAction>) {
        self.pty.sent = self.pty.sent.saturating_add(1);
        self.pty.moved = None;
        actions.push(TerminalAction::SendResize {
            epoch,
            seq: self.pty.sent,
            grid,
        });
    }

    /// User attention on a held pane puts the PTY back at the pane's size when it has another one.
    fn reclaim_size(&mut self, epoch: u32, actions: &mut Vec<TerminalAction>) {
        if self.pty.moved.is_some()
            && let Some(grid) = self.grid
        {
            self.send_resize(epoch, grid, actions);
        }
    }

    fn clear_mount(&mut self) {
        self.pty = PtySize::default();
        self.phase = Phase::Opened;
        self.pending_inputs = PendingInput::default();
        self.pending_cell = None;
        self.viewers.clear();
        self.state = ControlState::Unmounted;
    }

    /// Takes control while Observing, for attention or to resume. Both wait for a measured grid and
    /// for the pane to be visible, because a hidden mount never takes control (ADR-0095).
    fn claim(&mut self, actions: &mut Vec<TerminalAction>) {
        if !matches!(self.state, ControlState::Observing { .. }) {
            return;
        }
        let Some(grid) = self.grid else { return };
        let resume = !self.pending_take.attention;
        if !self.visible || (resume && self.pending_take.resume.is_none()) {
            return;
        }
        self.pending_take.attention = false;
        self.emit_take(grid, resume, actions);
    }

    fn emit_take(&mut self, grid: GridSize, resume: bool, actions: &mut Vec<TerminalAction>) {
        let take_id = self.alloc_take_id();
        self.pty = PtySize::default();
        self.state = ControlState::Taking {
            take_id,
            grid,
            resume,
        };
        actions.push(TerminalAction::SendTake {
            take_id,
            grid,
            resume,
        });
    }

    fn alloc_take_id(&mut self) -> u32 {
        let id = self.next_take_id.max(1);
        self.next_take_id = id.wrapping_add(1).max(1);
        id
    }

    fn alloc_seq(&mut self) -> u32 {
        let seq = self.next_seq.max(1);
        self.next_seq = seq.wrapping_add(1).max(1);
        seq
    }

    fn enqueue_typed(&mut self, data: Vec<u8>, actions: &mut Vec<TerminalAction>) {
        if !self.pending_inputs.push(data) {
            self.pending_inputs.refusing = true;
            actions.push(TerminalAction::InputRefused);
        }
    }

    fn push_input_chunks(&mut self, epoch: u32, data: &[u8], actions: &mut Vec<TerminalAction>) {
        for chunk in data.chunks(MAX_INPUT_CHUNK_BYTES) {
            let seq = self.alloc_seq();
            actions.push(TerminalAction::SendInput {
                epoch,
                seq,
                data: chunk.to_vec(),
            });
        }
    }

    fn push_reply_chunks(&mut self, epoch: u32, data: &[u8], actions: &mut Vec<TerminalAction>) {
        for chunk in data.chunks(MAX_INPUT_CHUNK_BYTES) {
            let seq = self.alloc_seq();
            actions.push(TerminalAction::SendReply {
                epoch,
                seq,
                data: chunk.to_vec(),
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    #[test]
    fn observing_input_triggers_presize_take_and_flushes_in_order() {
        let mut machine = TerminalMachine::new();
        let a1 = machine.transition(TerminalEvent::MountRequested {
            grid: GridSize::new(100, 32),
            cell: Some(CellSize {
                width: 16,
                height: 34,
            }),
            visible: true,
        });
        assert_eq!(
            a1,
            vec![TerminalAction::SendMount {
                grid: GridSize::new(100, 32),
                visible: true
            }]
        );

        let a2 = machine.transition(TerminalEvent::MountedAck);
        assert_eq!(a2, Vec::<TerminalAction>::new());
        assert_eq!(
            machine.state(),
            &ControlState::Observing { other_holder: None }
        );

        // Input while Observing triggers Take with current grid size.
        let a3 = machine.transition(TerminalEvent::UserInput {
            data: b"echo hi\r".to_vec(),
        });
        assert_eq!(
            a3,
            vec![TerminalAction::SendTake {
                take_id: 1,
                grid: GridSize::new(100, 32),
                resume: false,
            }]
        );

        // Resize while Take is in flight is coalesced until Control::Taken arrives.
        let a4 = machine.transition(TerminalEvent::GridResized {
            grid: GridSize::new(120, 40),
            cell: Some(CellSize {
                width: 18,
                height: 36,
            }),
        });
        assert_eq!(a4, Vec::<TerminalAction>::new());

        let a5 = machine.transition(TerminalEvent::VtReply {
            data: b"\x1b[?62;c".to_vec(),
        });
        assert_eq!(
            a5,
            Vec::<TerminalAction>::new(),
            "only a viewer in control answers"
        );

        let a6 = machine.transition(TerminalEvent::ControlUpdate {
            epoch: 7,
            take_id: 1,
            take: TakeOutcome::Taken,
            grid: Some(GridSize::new(100, 32)),
            owner: LeaseOwner::SelfOwned,
        });
        assert_eq!(
            a6,
            vec![
                TerminalAction::SendResize {
                    epoch: 7,
                    seq: 1,
                    grid: GridSize::new(120, 40),
                },
                TerminalAction::SendCell {
                    cell: CellSize {
                        width: 18,
                        height: 36,
                    },
                },
                TerminalAction::SendInput {
                    epoch: 7,
                    seq: 1,
                    data: b"echo hi\r".to_vec(),
                },
            ]
        );
        assert_eq!(machine.state(), &ControlState::Controlled { epoch: 7 });
    }

    #[test]
    fn image_chunks_and_keys_share_one_sequence_while_controlled() {
        let grid = GridSize::new(80, 24);
        let mut machine = TerminalMachine::new();
        let _ = machine.transition(TerminalEvent::MountRequested {
            grid,
            cell: None,
            visible: true,
        });
        let _ = machine.transition(TerminalEvent::TakeRequested);
        let _ = machine.transition(TerminalEvent::MountedAck);
        assert_eq!(
            machine.transition(TerminalEvent::ImageChunkReady),
            Vec::new(),
            "a chunk waits for control in the client"
        );
        let _ = machine.transition(TerminalEvent::ControlUpdate {
            epoch: 4,
            take_id: 1,
            take: TakeOutcome::Taken,
            grid: Some(grid),
            owner: LeaseOwner::SelfOwned,
        });
        let chunk = |seq| vec![TerminalAction::SendImageChunk { epoch: 4, seq }];
        assert_eq!(machine.transition(TerminalEvent::ImageChunkReady), chunk(1));
        assert_eq!(
            machine.transition(TerminalEvent::UserInput {
                data: b"a".to_vec()
            }),
            vec![TerminalAction::SendInput {
                epoch: 4,
                seq: 2,
                data: b"a".to_vec()
            }]
        );
        assert_eq!(machine.transition(TerminalEvent::ImageChunkReady), chunk(3));

        let _ = machine.transition(TerminalEvent::ControlUpdate {
            epoch: 5,
            take_id: 0,
            take: TakeOutcome::None,
            grid: None,
            owner: LeaseOwner::Other { holder: None },
        });
        assert_eq!(
            machine.transition(TerminalEvent::ImageChunkReady),
            Vec::new()
        );
    }

    #[test]
    fn pointer_input_never_takes_control_and_follows_held_control() {
        let grid = GridSize::new(80, 24);
        let mut machine = TerminalMachine::new();
        let _ = machine.transition(TerminalEvent::MountRequested {
            grid,
            cell: None,
            visible: true,
        });
        // Mounting: a wheel report is dropped, so the mount ack does not take control for it.
        assert_eq!(
            machine.transition(TerminalEvent::PointerInput {
                data: b"\x1b[<64;1;1M".to_vec(),
            }),
            Vec::<TerminalAction>::new()
        );
        assert_eq!(
            machine.transition(TerminalEvent::MountedAck),
            Vec::<TerminalAction>::new()
        );

        // Observing: scrolling and hovering leave ownership unchanged (GLOSSARY "Take control").
        assert_eq!(
            machine.transition(TerminalEvent::PointerInput {
                data: b"\x1b[<65;1;1M".to_vec(),
            }),
            Vec::<TerminalAction>::new()
        );
        assert_eq!(
            machine.state(),
            &ControlState::Observing { other_holder: None }
        );

        // Taking: pointer input after the press that took control stays ordered behind it.
        let _ = machine.transition(TerminalEvent::UserInput {
            data: b"\x1b[<0;2;2M".to_vec(),
        });
        assert_eq!(
            machine.transition(TerminalEvent::PointerInput {
                data: b"\x1b[<0;2;2m".to_vec(),
            }),
            Vec::<TerminalAction>::new()
        );
        let taken = machine.transition(TerminalEvent::ControlUpdate {
            epoch: 3,
            take_id: 1,
            take: TakeOutcome::Taken,
            grid: None,
            owner: LeaseOwner::SelfOwned,
        });
        assert_eq!(
            taken,
            vec![
                TerminalAction::SendInput {
                    epoch: 3,
                    seq: 1,
                    data: b"\x1b[<0;2;2M".to_vec(),
                },
                TerminalAction::SendInput {
                    epoch: 3,
                    seq: 2,
                    data: b"\x1b[<0;2;2m".to_vec(),
                },
            ]
        );

        // Controlled: pointer input is sent like any other input.
        assert_eq!(
            machine.transition(TerminalEvent::PointerInput {
                data: b"\x1b[<64;1;1M".to_vec(),
            }),
            vec![TerminalAction::SendInput {
                epoch: 3,
                seq: 3,
                data: b"\x1b[<64;1;1M".to_vec(),
            }]
        );
    }

    #[test]
    fn default_colors_precede_take_on_every_mount_and_report_only_changes() {
        let light = DefaultColors {
            foreground: 0x0027_272a,
            background: 0x00ff_ffff,
            cursor: 0x0027_272a,
        };
        let dark = DefaultColors {
            foreground: 0x00d4_d4d9,
            background: 0x001d_1d23,
            cursor: 0x00d4_d4d9,
        };
        let mount = || TerminalEvent::MountRequested {
            grid: GridSize::new(80, 24),
            cell: None,
            visible: true,
        };
        let take = |take_id| TerminalAction::SendTake {
            take_id,
            grid: GridSize::new(80, 24),
            resume: false,
        };
        let mut machine = TerminalMachine::new();
        let _ = machine.transition(mount());
        let _ = machine.transition(TerminalEvent::TakeRequested);
        let changed = |colors| TerminalEvent::DefaultColorsChanged { colors };
        assert_eq!(
            machine.transition(changed(light)),
            Vec::<TerminalAction>::new()
        );
        assert_eq!(
            machine.transition(TerminalEvent::MountedAck),
            vec![TerminalAction::SendColors { colors: light }, take(1)]
        );

        assert_eq!(
            machine.transition(changed(light)),
            Vec::<TerminalAction>::new()
        );
        assert_eq!(
            machine.transition(changed(dark)),
            vec![TerminalAction::SendColors { colors: dark }]
        );

        let _ = machine.transition(TerminalEvent::StreamReset);
        assert_eq!(
            machine.transition(changed(light)),
            Vec::<TerminalAction>::new()
        );
        let _ = machine.transition(mount());
        let _ = machine.transition(TerminalEvent::TakeRequested);
        assert_eq!(
            machine.transition(TerminalEvent::MountedAck),
            vec![TerminalAction::SendColors { colors: light }, take(2)]
        );
    }

    #[test]
    fn initial_control_snapshot_preserves_input_until_the_mount_take_is_answered() {
        let mut machine = TerminalMachine::new();
        let grid = GridSize::new(80, 24);
        machine.transition(TerminalEvent::MountRequested {
            grid,
            cell: None,
            visible: true,
        });
        let _ = machine.transition(TerminalEvent::TakeRequested);
        assert_eq!(
            machine.transition(TerminalEvent::MountedAck),
            vec![TerminalAction::SendTake {
                take_id: 1,
                grid,
                resume: false
            }]
        );
        machine.transition(TerminalEvent::UserInput {
            data: b"z".to_vec(),
        });
        assert_eq!(
            machine.transition(TerminalEvent::ControlUpdate {
                epoch: 0,
                take_id: 0,
                take: TakeOutcome::None,
                grid: None,
                owner: LeaseOwner::None,
            }),
            Vec::<TerminalAction>::new()
        );
        assert_eq!(
            machine.state(),
            &ControlState::Taking {
                take_id: 1,
                grid,
                resume: false
            }
        );
        assert_eq!(
            machine.transition(TerminalEvent::ControlUpdate {
                epoch: 1,
                take_id: 1,
                take: TakeOutcome::Taken,
                grid: Some(grid),
                owner: LeaseOwner::SelfOwned,
            }),
            vec![TerminalAction::SendInput {
                epoch: 1,
                seq: 1,
                data: b"z".to_vec()
            }]
        );
    }

    #[test]
    fn control_loss_drops_unconfirmed_queue_instead_of_replaying() {
        let mut machine = TerminalMachine::new();
        let _ = machine.transition(TerminalEvent::MountRequested {
            grid: GridSize::new(80, 24),
            cell: None,
            visible: true,
        });
        let _ = machine.transition(TerminalEvent::MountedAck);
        let _ = machine.transition(TerminalEvent::UserInput {
            data: b"rm -rf /\r".to_vec(),
        });
        // Another viewer won the race -> conflict drops queued input.
        let _ = machine.transition(TerminalEvent::ControlUpdate {
            epoch: 2,
            take_id: 1,
            take: TakeOutcome::Conflict,
            grid: None,
            owner: LeaseOwner::Other {
                holder: Some(String::from("iPhone")),
            },
        });
        assert_eq!(
            machine.state(),
            &ControlState::Observing {
                other_holder: Some(String::from("iPhone")),
            }
        );

        // Taking control later must NOT replay the dropped input.
        let _ = machine.transition(TerminalEvent::TakeRequested);
        let flushed = machine.transition(TerminalEvent::ControlUpdate {
            epoch: 3,
            take_id: 2,
            take: TakeOutcome::Taken,
            grid: None,
            owner: LeaseOwner::SelfOwned,
        });
        assert!(
            !flushed
                .iter()
                .any(|action| matches!(action, TerminalAction::SendInput { .. }))
        );
    }

    #[test]
    fn large_input_splits_into_protocol_bounded_chunks() {
        let mut machine = TerminalMachine::new();
        let _ = machine.transition(TerminalEvent::MountRequested {
            grid: GridSize::new(80, 24),
            cell: None,
            visible: true,
        });
        let _ = machine.transition(TerminalEvent::TakeRequested);
        let _ = machine.transition(TerminalEvent::MountedAck);
        let _ = machine.transition(TerminalEvent::ControlUpdate {
            epoch: 4,
            take_id: 1,
            take: TakeOutcome::Taken,
            grid: None,
            owner: LeaseOwner::SelfOwned,
        });
        let payload = vec![b'x'; MAX_INPUT_CHUNK_BYTES + 17];
        let actions = machine.transition(TerminalEvent::UserInput { data: payload });
        assert_eq!(actions.len(), 2);
        assert!(matches!(
            &actions[0],
            TerminalAction::SendInput { epoch: 4, seq: 1, data } if data.len() == MAX_INPUT_CHUNK_BYTES
        ));
        assert!(matches!(
            &actions[1],
            TerminalAction::SendInput { epoch: 4, seq: 2, data } if data.len() == 17
        ));
    }

    /// A pane that holds control at 100x30 with 16x32 cells, mounted visible.
    fn controlling_machine() -> TerminalMachine {
        let mut machine = TerminalMachine::new();
        let _ = machine.transition(TerminalEvent::MountRequested {
            grid: GridSize::new(100, 30),
            cell: Some(CellSize {
                width: 16,
                height: 32,
            }),
            visible: true,
        });
        let _ = machine.transition(TerminalEvent::TakeRequested);
        let _ = machine.transition(TerminalEvent::MountedAck);
        let _ = machine.transition(TerminalEvent::ControlUpdate {
            epoch: 2,
            take_id: 1,
            take: TakeOutcome::Taken,
            grid: Some(GridSize::new(100, 30)),
            owner: LeaseOwner::SelfOwned,
        });
        let _ = machine.transition(TerminalEvent::PtyMoved {
            seq: 0,
            grid: GridSize::new(100, 30),
        });
        assert!(machine.is_controlled());
        machine
    }

    #[test]
    fn reconnect_resumes_a_holder_with_a_guarded_take_and_no_resize_or_input() {
        let mut machine = controlling_machine();
        let _ = machine.transition(TerminalEvent::StreamReset);
        assert_eq!(
            machine.transition(TerminalEvent::Remount),
            vec![TerminalAction::SendMount {
                grid: GridSize::new(100, 30),
                visible: true
            }]
        );
        assert_eq!(
            machine.transition(TerminalEvent::MountedAck),
            vec![TerminalAction::SendTake {
                take_id: 2,
                grid: GridSize::new(100, 30),
                resume: true,
            }]
        );
        // The Host daemon's own snapshot of the graced lease is vacant from our point of view.
        assert_eq!(
            machine.transition(TerminalEvent::ControlUpdate {
                epoch: 2,
                take_id: 0,
                take: TakeOutcome::None,
                grid: None,
                owner: LeaseOwner::None,
            }),
            Vec::<TerminalAction>::new()
        );
        assert!(
            machine
                .transition(TerminalEvent::ControlUpdate {
                    epoch: 3,
                    take_id: 2,
                    take: TakeOutcome::Taken,
                    grid: Some(GridSize::new(100, 30)),
                    owner: LeaseOwner::SelfOwned,
                })
                .is_empty(),
            "resuming sends zero resize, cell and input records"
        );
        assert_eq!(machine.state(), &ControlState::Controlled { epoch: 3 });
    }

    #[test]
    fn resumed_holder_follows_a_viewport_that_moved_while_disconnected() {
        let mut machine = controlling_machine();
        let _ = machine.transition(TerminalEvent::StreamReset);
        let _ = machine.transition(TerminalEvent::GridResized {
            grid: GridSize::new(120, 40),
            cell: None,
        });
        let _ = machine.transition(TerminalEvent::Remount);
        assert_eq!(
            machine.transition(TerminalEvent::MountedAck),
            vec![TerminalAction::SendTake {
                take_id: 2,
                grid: GridSize::new(120, 40),
                resume: true,
            }]
        );
        assert_eq!(
            machine.transition(TerminalEvent::ControlUpdate {
                epoch: 3,
                take_id: 2,
                take: TakeOutcome::Taken,
                grid: Some(GridSize::new(100, 30)),
                owner: LeaseOwner::SelfOwned,
            }),
            vec![TerminalAction::SendResize {
                epoch: 3,
                seq: 1,
                grid: GridSize::new(120, 40),
            }]
        );
    }

    #[test]
    fn reconnect_keeps_an_observer_observing_with_its_visibility() {
        let mut machine = TerminalMachine::new();
        let _ = machine.transition(TerminalEvent::MountRequested {
            grid: GridSize::new(100, 30),
            cell: None,
            visible: true,
        });
        let _ = machine.transition(TerminalEvent::MountedAck);
        let _ = machine.transition(TerminalEvent::VisibilityChanged { visible: false });
        let _ = machine.transition(TerminalEvent::StreamReset);
        assert_eq!(
            machine.transition(TerminalEvent::Remount),
            vec![TerminalAction::SendMount {
                grid: GridSize::new(100, 30),
                visible: false
            }]
        );
        assert_eq!(
            machine.transition(TerminalEvent::MountedAck),
            Vec::<TerminalAction>::new()
        );
        assert!(machine.is_observing());
    }

    #[test]
    fn another_device_that_took_control_keeps_it_after_a_resume_conflict() {
        let mut machine = controlling_machine();
        let _ = machine.transition(TerminalEvent::Remount);
        let _ = machine.transition(TerminalEvent::MountedAck);
        assert_eq!(
            machine.transition(TerminalEvent::ControlUpdate {
                epoch: 4,
                take_id: 2,
                take: TakeOutcome::Conflict,
                grid: None,
                owner: LeaseOwner::Other {
                    holder: Some(String::from("iPhone")),
                },
            }),
            Vec::<TerminalAction>::new()
        );
        assert_eq!(machine.other_holder(), Some("iPhone"));
        // A second reconnect does not try again: this pane no longer held control.
        let _ = machine.transition(TerminalEvent::Remount);
        assert_eq!(
            machine.transition(TerminalEvent::MountedAck),
            Vec::<TerminalAction>::new()
        );
    }

    #[test]
    fn a_pane_that_was_never_measured_does_not_mount() {
        let mut machine = TerminalMachine::new();
        let _ = machine.transition(TerminalEvent::TakeRequested);
        assert_eq!(
            machine.transition(TerminalEvent::Remount),
            Vec::<TerminalAction>::new()
        );
        assert_eq!(
            machine.transition(TerminalEvent::MountRequested {
                grid: GridSize::new(132, 41),
                cell: None,
                visible: true,
            }),
            vec![TerminalAction::SendMount {
                grid: GridSize::new(132, 41),
                visible: true,
            }]
        );
    }

    #[test]
    fn a_remount_states_the_grid_measured_last() {
        let mut machine = controlling_machine();
        let _ = machine.transition(TerminalEvent::StreamReset);
        let _ = machine.transition(TerminalEvent::GridResized {
            grid: GridSize::new(72, 22),
            cell: None,
        });
        assert_eq!(
            machine.transition(TerminalEvent::Remount),
            vec![TerminalAction::SendMount {
                grid: GridSize::new(72, 22),
                visible: true,
            }]
        );
    }

    #[test]
    fn daemon_unmount_forgets_held_control() {
        let mut machine = controlling_machine();
        let _ = machine.transition(TerminalEvent::Unmounted {
            cause: UnmountCause::Ended,
        });
        let _ = machine.transition(TerminalEvent::Remount);
        assert_eq!(
            machine.transition(TerminalEvent::MountedAck),
            Vec::<TerminalAction>::new()
        );
    }

    #[test]
    fn hidden_remount_resumes_once_visible() {
        let mut machine = controlling_machine();
        let _ = machine.transition(TerminalEvent::VisibilityChanged { visible: false });
        let _ = machine.transition(TerminalEvent::Remount);
        assert_eq!(
            machine.transition(TerminalEvent::MountedAck),
            Vec::<TerminalAction>::new(),
            "a hidden mount never takes control"
        );
        let actions = machine.transition(TerminalEvent::VisibilityChanged { visible: true });
        assert!(
            matches!(
                actions.as_slice(),
                [
                    TerminalAction::SendVisibility { visible: true },
                    TerminalAction::SendTake { resume: true, .. }
                ]
            ),
            "{actions:?}"
        );
    }

    #[test]
    fn a_pane_hidden_before_its_stream_ended_resumes_once_visible() {
        let mut machine = controlling_machine();
        let _ = machine.transition(TerminalEvent::VisibilityChanged { visible: false });
        // The Host daemon suspends a hidden holder's lease and reports nobody in control.
        let _ = machine.transition(TerminalEvent::ControlUpdate {
            epoch: 9,
            take_id: 0,
            take: TakeOutcome::None,
            grid: None,
            owner: LeaseOwner::None,
        });
        let _ = machine.transition(TerminalEvent::Remount);
        let _ = machine.transition(TerminalEvent::MountedAck);
        let actions = machine.transition(TerminalEvent::VisibilityChanged { visible: true });
        assert!(
            actions
                .iter()
                .any(|a| matches!(a, TerminalAction::SendTake { resume: true, .. })),
            "{actions:?}"
        );
    }

    #[test]
    fn a_hidden_holder_drops_its_claim_once_another_viewer_took_control() {
        let mut machine = controlling_machine();
        let _ = machine.transition(TerminalEvent::VisibilityChanged { visible: false });
        let _ = machine.transition(TerminalEvent::Remount);
        let _ = machine.transition(TerminalEvent::MountedAck);
        for owner in [
            LeaseOwner::Other {
                holder: Some(String::from("iPhone")),
            },
            LeaseOwner::None,
        ] {
            let _ = machine.transition(TerminalEvent::ControlUpdate {
                epoch: 9,
                take_id: 0,
                take: TakeOutcome::None,
                grid: None,
                owner,
            });
        }
        assert_eq!(
            machine.transition(TerminalEvent::VisibilityChanged { visible: true }),
            vec![TerminalAction::SendVisibility { visible: true }]
        );
        assert!(machine.is_observing());
    }

    #[test]
    fn a_stopped_daemon_keeps_the_claim_on_control() {
        let mut machine = controlling_machine();
        let _ = machine.transition(TerminalEvent::Unmounted {
            cause: UnmountCause::ServiceLost,
        });
        let _ = machine.transition(TerminalEvent::StreamReset);
        let _ = machine.transition(TerminalEvent::Remount);
        assert!(matches!(
            machine.transition(TerminalEvent::MountedAck).as_slice(),
            [TerminalAction::SendTake { resume: true, .. }]
        ));
    }

    #[test]
    fn a_holder_corrects_the_pty_from_every_stated_grid() {
        let mut machine = controlling_machine();
        let grid = machine.grid().expect("measured");
        let stated = |grid| TerminalEvent::ControlUpdate {
            epoch: 9,
            take_id: 0,
            take: TakeOutcome::None,
            grid,
            owner: LeaseOwner::SelfOwned,
        };
        assert_eq!(
            machine.transition(stated(Some(GridSize::new(200, 120)))),
            vec![TerminalAction::SendResize {
                epoch: 9,
                seq: 1,
                grid
            }]
        );
        for unchanged in [Some(grid), None] {
            assert_eq!(
                machine.transition(stated(unchanged)),
                Vec::<TerminalAction>::new()
            );
        }
    }
    #[test]
    fn a_holder_moved_by_another_viewer_reclaims_its_size_with_the_next_attention() {
        let ours = GridSize::new(100, 30);
        let theirs = GridSize::new(80, 24);
        let resize = |seq, grid| TerminalAction::SendResize {
            epoch: 2,
            seq,
            grid,
        };
        let moved = |seq, grid| TerminalEvent::PtyMoved { seq, grid };

        let mut machine = controlling_machine();
        assert_eq!(
            machine.transition(moved(0, theirs)),
            Vec::<TerminalAction>::new(),
            "being moved is not attention"
        );
        for passive in [
            TerminalEvent::FocusChanged { focused: true },
            TerminalEvent::AttentionChanged { active: true },
            TerminalEvent::GridResized {
                grid: ours,
                cell: None,
            },
        ] {
            assert_eq!(
                machine.transition(passive),
                Vec::<TerminalAction>::new(),
                "passive events leave the other viewer's size"
            );
        }
        let typed = machine.transition(TerminalEvent::UserInput {
            data: b"a".to_vec(),
        });
        assert!(
            matches!(typed.as_slice(), [first, TerminalAction::SendInput { .. }] if *first == resize(1, ours)),
            "the resize goes first: {typed:?}"
        );
        assert!(
            matches!(
                machine
                    .transition(TerminalEvent::UserInput {
                        data: b"b".to_vec()
                    })
                    .as_slice(),
                [TerminalAction::SendInput { .. }]
            ),
            "one resize is enough"
        );

        let _ = machine.transition(moved(1, theirs));
        let _ = machine.transition(moved(1, ours));
        assert_eq!(
            machine.transition(TerminalEvent::TakeRequested),
            Vec::<TerminalAction>::new(),
            "the PTY has this pane's size again"
        );
        let _ = machine.transition(moved(1, theirs));
        assert_eq!(
            machine.transition(TerminalEvent::TakeRequested),
            vec![resize(2, ours)]
        );
    }

    #[test]
    fn a_moved_holder_stops_following_its_layout_until_the_next_attention() {
        let mut machine = controlling_machine();
        let _ = machine.transition(TerminalEvent::PtyMoved {
            seq: 0,
            grid: GridSize::new(80, 24),
        });
        let wider = GridSize::new(140, 30);
        assert_eq!(
            machine.transition(TerminalEvent::GridResized {
                grid: wider,
                cell: None,
            }),
            Vec::<TerminalAction>::new()
        );
        assert_eq!(
            machine.transition(TerminalEvent::TakeRequested),
            vec![TerminalAction::SendResize {
                epoch: 2,
                seq: 1,
                grid: wider,
            }]
        );
    }

    /// The Host daemon answered about an older resize while a newer one was on its way.
    #[test]
    fn a_size_that_a_later_resize_replaced_does_not_stop_a_holder_following_its_layout() {
        let mut machine = controlling_machine();
        let grid = |cols| GridSize::new(cols, 30);
        let resized = |cols| TerminalEvent::GridResized {
            grid: grid(cols),
            cell: None,
        };
        let sent = |seq, cols| TerminalAction::SendResize {
            epoch: 2,
            seq,
            grid: grid(cols),
        };
        assert_eq!(machine.transition(resized(110)), vec![sent(1, 110)]);
        assert_eq!(machine.transition(resized(120)), vec![sent(2, 120)]);
        let _ = machine.transition(TerminalEvent::PtyMoved {
            seq: 1,
            grid: grid(72),
        });
        assert!(
            matches!(
                machine.transition(typed(b"a")).as_slice(),
                [TerminalAction::SendInput { .. }]
            ),
            "the PTY has this pane's size"
        );
        assert_eq!(machine.transition(resized(110)), vec![sent(3, 110)]);
    }

    #[test]
    fn a_holder_follows_its_layout_again_once_it_reached_the_size_of_the_pty() {
        let mut machine = controlling_machine();
        let resized = |cols| TerminalEvent::GridResized {
            grid: GridSize::new(cols, 30),
            cell: None,
        };
        let _ = machine.transition(TerminalEvent::PtyMoved {
            seq: 0,
            grid: GridSize::new(72, 30),
        });
        for passive in [90, 72] {
            assert_eq!(
                machine.transition(resized(passive)),
                Vec::<TerminalAction>::new()
            );
        }
        assert!(matches!(
            machine.transition(resized(80)).as_slice(),
            [TerminalAction::SendResize { .. }]
        ));
    }

    #[test]
    fn a_redraw_takes_one_row_away_and_gives_it_back() {
        let mut machine = controlling_machine();
        let grid = machine.grid().expect("measured");
        let sent = |seq, rows| TerminalAction::SendResize {
            epoch: 2,
            seq,
            grid: GridSize::new(grid.cols, rows),
        };
        assert_eq!(
            machine.transition(TerminalEvent::RedrawRequested),
            vec![sent(1, grid.rows - 1)]
        );
        // The Host daemon may report the shorter size back, and the pane still restores its own.
        let _ = machine.transition(TerminalEvent::PtyMoved {
            seq: 1,
            grid: GridSize::new(grid.cols, grid.rows - 1),
        });
        assert_eq!(
            machine.transition(TerminalEvent::RedrawSettled { seq: 1 }),
            vec![sent(2, grid.rows)]
        );
        assert_eq!(
            mounting_machine().transition(TerminalEvent::RedrawRequested),
            Vec::<TerminalAction>::new()
        );
    }

    #[test]
    fn a_newer_resize_replaces_the_size_a_redraw_gives_back() {
        let mut machine = controlling_machine();
        let _ = machine.transition(TerminalEvent::RedrawRequested);
        let grid = GridSize::new(123, 45);
        assert_eq!(
            machine.transition(TerminalEvent::GridResized { grid, cell: None }),
            vec![TerminalAction::SendResize {
                epoch: 2,
                seq: 2,
                grid
            }]
        );
        assert_eq!(
            machine.transition(TerminalEvent::RedrawSettled { seq: 1 }),
            Vec::<TerminalAction>::new()
        );
    }

    #[test]
    fn a_repeated_redraw_gives_the_row_back_once() {
        let mut machine = controlling_machine();
        let _ = machine.transition(TerminalEvent::RedrawRequested);
        let _ = machine.transition(TerminalEvent::RedrawRequested);
        assert_eq!(
            machine.transition(TerminalEvent::RedrawSettled { seq: 1 }),
            Vec::<TerminalAction>::new()
        );
        assert!(matches!(
            machine
                .transition(TerminalEvent::RedrawSettled { seq: 2 })
                .as_slice(),
            [TerminalAction::SendResize { seq: 3, .. }]
        ));
    }

    #[test]
    fn a_redraw_resizes_nothing_after_control_is_lost() {
        let mut machine = controlling_machine();
        let _ = machine.transition(TerminalEvent::RedrawRequested);
        let _ = machine.transition(TerminalEvent::StreamReset);
        assert_eq!(
            machine.transition(TerminalEvent::RedrawSettled { seq: 1 }),
            Vec::<TerminalAction>::new()
        );
    }

    /// A visible pane that waits for the Host daemon to confirm its mount.
    fn mounting_machine() -> TerminalMachine {
        let mut machine = TerminalMachine::new();
        let _ = machine.transition(TerminalEvent::MountRequested {
            grid: GridSize::new(100, 30),
            cell: None,
            visible: true,
        });
        machine
    }

    fn typed(data: &[u8]) -> TerminalEvent {
        TerminalEvent::UserInput {
            data: data.to_vec(),
        }
    }

    fn taken(take_id: u32) -> TerminalEvent {
        TerminalEvent::ControlUpdate {
            epoch: 2,
            take_id,
            take: TakeOutcome::Taken,
            grid: Some(GridSize::new(100, 30)),
            owner: LeaseOwner::SelfOwned,
        }
    }

    fn sent_input(actions: &[TerminalAction]) -> Vec<u8> {
        actions
            .iter()
            .filter_map(|action| match action {
                TerminalAction::SendInput { data, .. } => Some(data.as_slice()),
                _ => None,
            })
            .flatten()
            .copied()
            .collect()
    }

    #[test]
    fn attention_ends_with_the_stream_that_dropped_its_input() {
        for attention in [typed(b"x"), TerminalEvent::TakeRequested] {
            let mut machine = mounting_machine();
            let _ = machine.transition(attention.clone());
            let _ = machine.transition(TerminalEvent::StreamReset);
            let _ = machine.transition(TerminalEvent::Remount);
            assert_eq!(
                machine.transition(TerminalEvent::MountedAck),
                Vec::<TerminalAction>::new(),
                "{attention:?} must not take control for a later mount"
            );
        }
    }

    #[test]
    fn a_holder_that_types_while_mounting_still_resumes_after_another_reset() {
        let mut machine = controlling_machine();
        let _ = machine.transition(TerminalEvent::StreamReset);
        let _ = machine.transition(TerminalEvent::Remount);
        let _ = machine.transition(typed(b"x"));
        let _ = machine.transition(TerminalEvent::StreamReset);
        let _ = machine.transition(TerminalEvent::Remount);
        assert!(matches!(
            machine.transition(TerminalEvent::MountedAck).as_slice(),
            [TerminalAction::SendTake { resume: true, .. }]
        ));
    }

    #[test]
    fn take_control_while_connecting_counts_for_that_connection_only() {
        let mut machine = mounting_machine();
        let _ = machine.transition(TerminalEvent::TakeRequested);
        assert!(matches!(
            machine.transition(TerminalEvent::MountedAck).as_slice(),
            [TerminalAction::SendTake { resume: false, .. }]
        ));

        // While disconnected, however long that lasts, a click does nothing here.
        let mut machine = mounting_machine();
        let _ = machine.transition(TerminalEvent::StreamReset);
        let _ = machine.transition(TerminalEvent::TakeRequested);
        let _ = machine.transition(TerminalEvent::Remount);
        assert_eq!(
            machine.transition(TerminalEvent::MountedAck),
            Vec::<TerminalAction>::new()
        );
    }

    /// The pane opens before its first connection is up, and the user may click right away.
    #[test]
    fn take_control_before_the_first_mount_waits_for_it() {
        let mount = || TerminalEvent::MountRequested {
            grid: GridSize::new(100, 30),
            cell: None,
            visible: true,
        };
        let mut machine = TerminalMachine::new();
        let _ = machine.transition(TerminalEvent::TakeRequested);
        let _ = machine.transition(mount());
        assert!(matches!(
            machine.transition(TerminalEvent::MountedAck).as_slice(),
            [TerminalAction::SendTake { resume: false, .. }]
        ));

        let mut machine = TerminalMachine::new();
        let _ = machine.transition(TerminalEvent::TakeRequested);
        let _ = machine.transition(TerminalEvent::StreamReset);
        let _ = machine.transition(mount());
        assert_eq!(
            machine.transition(TerminalEvent::MountedAck),
            Vec::<TerminalAction>::new(),
            "the connection it was made for failed"
        );
    }

    #[test]
    fn a_holder_whose_take_was_not_answered_before_another_reset_still_resumes() {
        let mut machine = controlling_machine();
        let _ = machine.transition(TerminalEvent::StreamReset);
        let _ = machine.transition(TerminalEvent::Remount);
        let _ = machine.transition(TerminalEvent::MountedAck);
        let _ = machine.transition(TerminalEvent::StreamReset);
        let _ = machine.transition(TerminalEvent::Remount);
        let _ = machine.transition(typed(b"x"));
        assert!(matches!(
            machine.transition(TerminalEvent::MountedAck).as_slice(),
            [TerminalAction::SendTake { resume: false, .. }]
        ));
        let _ = machine.transition(TerminalEvent::StreamReset);
        let _ = machine.transition(TerminalEvent::Remount);
        assert!(matches!(
            machine.transition(TerminalEvent::MountedAck).as_slice(),
            [TerminalAction::SendTake { resume: true, .. }]
        ));
        // An answer ends it.
        let _ = machine.transition(TerminalEvent::ControlUpdate {
            epoch: 3,
            take_id: 4,
            take: TakeOutcome::Conflict,
            grid: None,
            owner: LeaseOwner::None,
        });
        assert!(machine.is_observing());
    }

    #[test]
    fn a_paste_and_many_keys_during_a_take_all_arrive() {
        let mut machine = mounting_machine();
        let _ = machine.transition(TerminalEvent::MountedAck);
        let _ = machine.transition(typed(b"paste"));
        for _ in 0..70 {
            let _ = machine.transition(typed(b"k"));
        }
        let mut expected = b"paste".to_vec();
        expected.extend([b'k'; 70]);
        assert_eq!(sent_input(&machine.transition(taken(1))), expected);
    }

    #[test]
    fn input_that_does_not_fit_is_refused_and_the_waiting_input_is_kept() {
        let mut machine = mounting_machine();
        let _ = machine.transition(TerminalEvent::MountedAck);
        let first = vec![b'p'; MAX_PENDING_INPUT_BYTES - 1];
        let _ = machine.transition(typed(&first));
        assert_eq!(
            machine.transition(typed(b"too much")),
            [TerminalAction::InputRefused]
        );
        // One byte still fits, but it would arrive without what was typed before it.
        assert_eq!(
            machine.transition(typed(b"\r")),
            [TerminalAction::InputRefused]
        );
        assert_eq!(sent_input(&machine.transition(taken(1))), first);
        assert_eq!(sent_input(&machine.transition(typed(b"b"))), b"b");
    }

    fn arb_terminal_event() -> impl Strategy<Value = TerminalEvent> {
        prop_oneof![
            (0_u16..300, 0_u16..100, any::<bool>()).prop_map(|(cols, rows, visible)| {
                TerminalEvent::MountRequested {
                    grid: GridSize { cols, rows },
                    cell: Some(CellSize {
                        width: 16,
                        height: 32,
                    }),
                    visible,
                }
            }),
            Just(TerminalEvent::Remount),
            Just(TerminalEvent::MountedAck),
            any::<bool>().prop_map(|visible| TerminalEvent::VisibilityChanged { visible }),
            any::<bool>().prop_map(|focused| TerminalEvent::FocusChanged { focused }),
            any::<bool>().prop_map(|active| TerminalEvent::AttentionChanged { active }),
            Just(TerminalEvent::TakeRequested),
            prop::collection::vec(
                prop_oneof![
                    Just(ViewerPresence::Computer),
                    Just(ViewerPresence::Device {
                        name: Some(String::from("iPhone"))
                    }),
                    Just(ViewerPresence::Device { name: None }),
                ],
                0..5,
            )
            .prop_map(|viewers| TerminalEvent::ViewersUpdated { viewers }),
            prop::collection::vec(any::<u8>(), 0..32)
                .prop_map(|data| TerminalEvent::UserInput { data }),
            prop::collection::vec(any::<u8>(), 0..16)
                .prop_map(|data| TerminalEvent::PointerInput { data }),
            prop::collection::vec(any::<u8>(), 0..16)
                .prop_map(|data| TerminalEvent::VtReply { data }),
            Just(TerminalEvent::ImageChunkReady),
            (0_u16..300, 0_u16..100).prop_map(|(cols, rows)| TerminalEvent::GridResized {
                grid: GridSize { cols, rows },
                cell: Some(CellSize {
                    width: 16,
                    height: 32,
                }),
            }),
            (0_u32..3, 1_u16..300, 1_u16..100).prop_map(|(seq, cols, rows)| {
                TerminalEvent::PtyMoved {
                    seq,
                    grid: GridSize { cols, rows },
                }
            }),
            Just(TerminalEvent::RedrawRequested),
            (0_u32..3).prop_map(|seq| TerminalEvent::RedrawSettled { seq }),
            (0_u32..50, 0_u8..4, 0_u8..3, 1_u16..300, 1_u16..100).prop_map(
                |(epoch, take_idx, owner_idx, cols, rows)| {
                    let take = match take_idx {
                        0 => TakeOutcome::None,
                        1 => TakeOutcome::Taken,
                        2 => TakeOutcome::Conflict,
                        _ => TakeOutcome::Unavailable,
                    };
                    let owner = match owner_idx {
                        0 => LeaseOwner::None,
                        1 => LeaseOwner::SelfOwned,
                        _ => LeaseOwner::Other {
                            holder: Some(String::from("peer")),
                        },
                    };
                    TerminalEvent::ControlUpdate {
                        epoch,
                        take_id: 1,
                        take,
                        grid: (take == TakeOutcome::Taken).then_some(GridSize { cols, rows }),
                        owner,
                    }
                }
            ),
            (0_u32..=0x00ff_ffff).prop_map(|background| TerminalEvent::DefaultColorsChanged {
                colors: DefaultColors {
                    foreground: 0,
                    background,
                    cursor: 0,
                },
            }),
            prop_oneof![Just(UnmountCause::ServiceLost), Just(UnmountCause::Ended)]
                .prop_map(|cause| TerminalEvent::Unmounted { cause }),
            Just(TerminalEvent::StreamReset),
            Just(TerminalEvent::UnmountRequested),
            Just(TerminalEvent::LeaveView),
        ]
    }

    proptest! {
        #[test]
        fn never_emits_zero_epoch_or_zero_dimensions_or_zero_seq(
            events in prop::collection::vec(arb_terminal_event(), 1..120)
        ) {
            let mut machine = TerminalMachine::new();
            for event in events {
                let was_unmounted = matches!(machine.state(), ControlState::Unmounted);
                let is_leave = matches!(event, TerminalEvent::LeaveView | TerminalEvent::UnmountRequested);
                let is_pointer = matches!(event, TerminalEvent::PointerInput { .. });
                let state_before = machine.state().clone();
                let pending_before = machine.pending_take;
                let is_remount = matches!(event, TerminalEvent::Remount);
                let is_mounted_ack = matches!(event, TerminalEvent::MountedAck);
                let is_pty_size = matches!(event, TerminalEvent::PtyMoved { .. });
                let actions = machine.transition(event);
                if is_remount {
                    // A replaced stream only mounts; it never takes control by itself (ADR-0095).
                    let only_mount = actions
                        .iter()
                        .all(|a| matches!(a, TerminalAction::SendMount { .. }));
                    prop_assert!(only_mount);
                }
                if is_pty_size {
                    prop_assert!(actions.is_empty(), "the PTY's size is never attention");
                }
                if is_mounted_ack {
                    for action in &actions {
                        if let TerminalAction::SendTake { resume, .. } = action {
                            // Mount takes only for pending attention, or resumes a holder.
                            if *resume {
                                prop_assert!(pending_before.resume.is_some());
                            } else {
                                prop_assert!(pending_before.attention);
                            }
                        }
                    }
                }
                if is_pointer {
                    // Pointer input never changes ownership and never requests control.
                    prop_assert_eq!(machine.state(), &state_before);
                    let requested_take = actions
                        .iter()
                        .any(|a| matches!(a, TerminalAction::SendTake { .. }));
                    prop_assert!(!requested_take);
                }
                // State-machine structural invariants after every single transition:
                match machine.state() {
                    ControlState::Controlled { epoch } => {
                        prop_assert!(*epoch >= 1);
                        prop_assert!(machine.is_controlled());
                        prop_assert!(!machine.is_observing());
                        prop_assert!(machine.observing_banner().is_none());
                    }
                    ControlState::Taking { take_id, grid, .. } => {
                        prop_assert!(*take_id >= 1);
                        prop_assert!(grid.cols >= 1 && grid.rows >= 1);
                    }
                    ControlState::Observing { .. } => {
                        prop_assert!(machine.is_observing());
                        let banner = machine.observing_banner().expect("observing banner present");
                        prop_assert_eq!(banner.label, "Observing");
                        prop_assert_eq!(banner.cta, "Take control");
                        prop_assert!(!banner.detail.to_ascii_lowercase().contains("read-only"));
                    }
                    ControlState::Unmounted => {
                        prop_assert!(machine.viewers().is_empty());
                        prop_assert!(
                            machine.awaits_first_mount()
                                || machine.pending_inputs.chunks.is_empty()
                        );
                    }
                    ControlState::Mounting => {}
                }
                if is_leave {
                    prop_assert_eq!(machine.state(), &ControlState::Unmounted);
                    if was_unmounted {
                        prop_assert!(actions.is_empty());
                    } else {
                        prop_assert_eq!(&actions, &[TerminalAction::SendUnmount]);
                    }
                }
                for action in actions {
                    match action {
                        TerminalAction::SendTake { take_id, grid, .. } => {
                            prop_assert!(take_id >= 1);
                            prop_assert!(grid.cols >= 1 && grid.rows >= 1);
                        }
                        TerminalAction::SendResize { epoch, seq, grid } => {
                            prop_assert!(epoch >= 1);
                            prop_assert!(seq >= 1);
                            prop_assert!(grid.cols >= 1 && grid.rows >= 1);
                        }
                        TerminalAction::SendCell { cell } => {
                            prop_assert!(cell.width >= 1 && cell.height >= 1);
                        }
                        TerminalAction::SendInput { epoch, seq, data }
                        | TerminalAction::SendReply { epoch, seq, data } => {
                            prop_assert!(epoch >= 1);
                            prop_assert!(seq >= 1);
                            prop_assert!(!data.is_empty());
                            prop_assert!(data.len() <= MAX_INPUT_CHUNK_BYTES);
                        }
                        TerminalAction::SendImageChunk { epoch, seq } => {
                            prop_assert!(epoch >= 1);
                            prop_assert!(seq >= 1);
                            prop_assert_eq!(&state_before, &ControlState::Controlled { epoch });
                        }
                        TerminalAction::InputRefused
                        | TerminalAction::SendMount { .. }
                        | TerminalAction::SendVisibility { .. }
                        | TerminalAction::SendColors { .. }
                        | TerminalAction::SendUnmount => {}
                    }
                }
            }
        }

        #[test]
        fn two_client_contention_never_leaves_both_clients_claiming_same_epoch_with_replayed_input(
            ops in prop::collection::vec(0_u8..6, 1..80)
        ) {
            let mut client_a = TerminalMachine::new();
            let mut client_b = TerminalMachine::new();
            let mut daemon_epoch: u32 = 0;
            let mut daemon_owner: u8 = 0; // 0 = none, 1 = A, 2 = B

            for m in [&mut client_a, &mut client_b] {
                let _ = m.transition(TerminalEvent::MountRequested {
                    grid: GridSize::new(80, 24),
                    cell: None,
                    visible: true,
                });
                let _ = m.transition(TerminalEvent::MountedAck);
            }

            for op in ops {
                match op {
                    0 => {
                        // A requests take -> daemon grants A, displaces B.
                        let _ = client_a.transition(TerminalEvent::TakeRequested);
                        daemon_epoch += 1;
                        daemon_owner = 1;
                        let _ = client_a.transition(TerminalEvent::ControlUpdate {
                            epoch: daemon_epoch,
                            take_id: 1,
                            take: TakeOutcome::Taken,
                            grid: None,
                            owner: LeaseOwner::SelfOwned,
                        });
                        let _ = client_b.transition(TerminalEvent::ControlUpdate {
                            epoch: daemon_epoch,
                            take_id: 0,
                            take: TakeOutcome::None,
                            grid: None,
                            owner: LeaseOwner::Other {
                                holder: Some(String::from("This computer")),
                            },
                        });
                    }
                    1 => {
                        // B requests take -> daemon grants B, displaces A.
                        let _ = client_b.transition(TerminalEvent::TakeRequested);
                        daemon_epoch += 1;
                        daemon_owner = 2;
                        let _ = client_b.transition(TerminalEvent::ControlUpdate {
                            epoch: daemon_epoch,
                            take_id: 1,
                            take: TakeOutcome::Taken,
                            grid: None,
                            owner: LeaseOwner::SelfOwned,
                        });
                        let _ = client_a.transition(TerminalEvent::ControlUpdate {
                            epoch: daemon_epoch,
                            take_id: 0,
                            take: TakeOutcome::None,
                            grid: None,
                            owner: LeaseOwner::Other {
                                holder: Some(String::from("iPhone")),
                            },
                        });
                    }
                    2 => {
                        // A types while Observing -> queues Take; daemon rejects with Conflict.
                        let _ = client_a.transition(TerminalEvent::UserInput {
                            data: b"x".to_vec(),
                        });
                        if daemon_owner == 2 {
                            let _ = client_a.transition(TerminalEvent::ControlUpdate {
                                epoch: daemon_epoch,
                                take_id: 1,
                                take: TakeOutcome::Conflict,
                                grid: None,
                                owner: LeaseOwner::Other {
                                    holder: Some(String::from("iPhone")),
                                },
                            });
                            prop_assert!(client_a.pending_inputs.chunks.is_empty());
                        }
                    }
                    3 => {
                        // B leaves view -> daemon releases control to None.
                        let _ = client_b.transition(TerminalEvent::LeaveView);
                        if daemon_owner == 2 {
                            daemon_owner = 0;
                            let _ = client_a.transition(TerminalEvent::ControlUpdate {
                                epoch: daemon_epoch,
                                take_id: 0,
                                take: TakeOutcome::None,
                                grid: None,
                                owner: LeaseOwner::None,
                            });
                        }
                        // Remount B for subsequent steps.
                        let _ = client_b.transition(TerminalEvent::MountRequested {
                            grid: GridSize::new(80, 24),
                            cell: None,
                            visible: true,
                        });
                        let _ = client_b.transition(TerminalEvent::MountedAck);
                    }
                    4 => {
                        let _ = client_a.transition(TerminalEvent::GridResized {
                            grid: GridSize::new(100, 30),
                            cell: None,
                        });
                    }
                    _ => {
                        let _ = client_b.transition(TerminalEvent::GridResized {
                            grid: GridSize::new(90, 28),
                            cell: None,
                        });
                    }
                }
                // At most one client can be Controlled at any point in time.
                prop_assert!(!(client_a.is_controlled() && client_b.is_controlled()));
            }
        }
    }
}
