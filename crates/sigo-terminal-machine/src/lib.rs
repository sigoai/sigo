//! Sans-IO terminal control lease, attention, presize, and Observing state machine (ADR-0016, ADR-0087).
//!
//! Enforces protocol invariants without performing I/O:
//! - Opening or typing into an Observing pane requests `Take` with the pane's current grid size (presize).
//! - Input and resize bytes are never sent with `epoch == 0`.
//! - While `Take` is in flight, input/reply/resize are queued (bounded) and flushed in strict
//!   `Resize -> Cell -> Reply -> Input` order once `Control::Taken` grants a non-zero epoch.
//! - On control loss or stream reset, ambiguous/unconfirmed state is cleared rather than silently
//!   replayed (ADR-0016).

#![forbid(unsafe_code)]

pub mod handoff;
pub mod presence;

use std::collections::VecDeque;

pub use handoff::{
    FocusedTerminal, HANDOFF_DWELL_MS, HANDOFF_TTL_MS, HandoffAction, HandoffEntry, HandoffEvent,
    HandoffMachine, HandoffPhase, HandoffTarget,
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

/// Maximum queued input chunks while awaiting an initial `Take` grant.
pub const MAX_PENDING_INPUT_CHUNKS: usize = 64;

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

/// Canonical user-observable control state of a mounted terminal pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ControlState {
    /// Not yet mounted on a terminal records stream.
    Unmounted,
    /// Mount request sent, awaiting `Mounted` acknowledgement.
    Mounting,
    /// Mounted and viewing output without holding write control (`Observing`).
    Observing { other_holder: Option<String> },
    /// `Take` control request is in flight with presize grid dimensions.
    Taking { take_id: u32, grid: GridSize },
    /// This pane holds write control at `epoch` (always non-zero).
    Controlled { epoch: u32 },
}

impl ControlState {
    /// Canonical user-facing status label (`Observing`, `Controlled`, `Mounting`, `Unmounted`).
    #[must_use]
    pub const fn label(&self) -> &'static str {
        match self {
            Self::Unmounted => "Unmounted",
            Self::Mounting => "Mounting",
            Self::Observing { .. } => "Observing",
            Self::Taking { .. } => "Taking",
            Self::Controlled { .. } => "Controlled",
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
    /// Mount this pane on a terminal records stream.
    MountRequested {
        grid: GridSize,
        cell: Option<CellSize>,
        visible: bool,
        auto_take: bool,
    },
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
    /// Local VT parser produced a reply sequence (e.g., DA/DSR/Kitty response).
    VtReply { data: Vec<u8> },
    /// Pane surface geometry changed to new grid and optional device-pixel cell size.
    GridResized {
        grid: GridSize,
        cell: Option<CellSize>,
    },
    /// Terminal scheme or appearance changed the default colors programs should see.
    DefaultColorsChanged { colors: DefaultColors },
    /// Host daemon sent a `DownstreamRecord::Control` update.
    ControlUpdate {
        epoch: u32,
        take_id: u32,
        take: TakeOutcome,
        owner: LeaseOwner,
    },
    /// Host daemon updated the list of other viewers observing this terminal (DP-075).
    ViewersUpdated { viewers: Vec<ViewerPresence> },
    /// Host daemon unmounted this pane.
    Unmounted,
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
    /// Send `UpstreamRecord::Mount`.
    SendMount {
        visible: bool,
        initial_grid: GridSize,
    },
    /// Send `UpstreamRecord::Visibility`.
    SendVisibility { visible: bool },
    /// Send `UpstreamRecord::Take` with presize grid dimensions.
    SendTake {
        take_id: u32,
        grid: GridSize,
        resume: bool,
    },
    /// Send `UpstreamRecord::Resize` (always with non-zero `epoch`).
    SendResize { epoch: u32, grid: GridSize },
    /// Send `UpstreamRecord::Cell` (non-zero device-pixel cell metrics).
    SendCell { cell: CellSize },
    /// Send `UpstreamRecord::Colors` (cached by the Host daemon until this mount holds control).
    SendColors { colors: DefaultColors },
    /// Send `UpstreamRecord::Input` (always with non-zero `epoch` and `seq`).
    SendInput { epoch: u32, seq: u32, data: Vec<u8> },
    /// Send `UpstreamRecord::Reply` (always with non-zero `epoch` and `seq`).
    SendReply { epoch: u32, seq: u32, data: Vec<u8> },
    /// Send `UpstreamRecord::Unmount`.
    SendUnmount,
}

/// Pure sans-IO state machine for one mounted terminal pane.
#[derive(Debug, Clone)]
pub struct TerminalMachine {
    state: ControlState,
    visible: bool,
    focused: bool,
    attention_active: bool,
    auto_take: bool,
    grid: GridSize,
    cell: Option<CellSize>,
    default_colors: Option<DefaultColors>,
    viewers: Vec<ViewerPresence>,
    last_take_outcome: TakeOutcome,
    pending_resize: Option<GridSize>,
    pending_cell: Option<CellSize>,
    pending_inputs: VecDeque<Vec<u8>>,
    pending_replies: VecDeque<Vec<u8>>,
    next_take_id: u32,
    next_seq: u32,
}

impl Default for TerminalMachine {
    fn default() -> Self {
        Self::new()
    }
}

impl TerminalMachine {
    /// Creates an unmounted terminal machine with default 80x24 grid dimensions.
    #[must_use]
    pub fn new() -> Self {
        Self {
            state: ControlState::Unmounted,
            visible: true,
            focused: false,
            attention_active: true,
            auto_take: true,
            grid: GridSize::new(80, 24),
            cell: None,
            default_colors: None,
            viewers: Vec::new(),
            last_take_outcome: TakeOutcome::None,
            pending_resize: None,
            pending_cell: None,
            pending_inputs: VecDeque::new(),
            pending_replies: VecDeque::new(),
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

    /// Most recent `Take` outcome reported by the Host daemon.
    #[must_use]
    pub const fn last_take_outcome(&self) -> TakeOutcome {
        self.last_take_outcome
    }

    /// Whether the desktop window currently holds user attention (ADR-0016).
    #[must_use]
    pub const fn attention_active(&self) -> bool {
        self.attention_active
    }

    /// Whether the pane is currently visible.
    #[must_use]
    pub const fn is_visible(&self) -> bool {
        self.visible
    }

    /// Whether the pane currently holds keyboard focus.
    #[must_use]
    pub const fn is_focused(&self) -> bool {
        self.focused
    }

    /// Current target grid dimensions.
    #[must_use]
    pub const fn grid(&self) -> GridSize {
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
                auto_take,
            } => {
                let normalized = GridSize::new(grid.cols, grid.rows);
                self.grid = normalized;
                self.cell = cell.filter(|c| c.width > 0 && c.height > 0);
                self.visible = visible;
                self.auto_take = auto_take;
                self.pending_resize = None;
                self.pending_cell = self.cell;
                self.pending_inputs.clear();
                self.pending_replies.clear();
                self.viewers.clear();
                self.last_take_outcome = TakeOutcome::None;
                self.state = ControlState::Mounting;
                actions.push(TerminalAction::SendMount {
                    visible,
                    initial_grid: normalized,
                });
            }
            TerminalEvent::MountedAck => {
                if matches!(self.state, ControlState::Mounting) {
                    self.state = ControlState::Observing { other_holder: None };
                    // Report before `Take` so core attaches this viewer with its colors.
                    if let Some(colors) = self.default_colors {
                        actions.push(TerminalAction::SendColors { colors });
                    }
                    if self.auto_take || !self.pending_inputs.is_empty() {
                        self.emit_take(&mut actions);
                    }
                }
            }
            TerminalEvent::VisibilityChanged { visible } => {
                if self.visible != visible {
                    self.visible = visible;
                    if !matches!(self.state, ControlState::Unmounted) {
                        actions.push(TerminalAction::SendVisibility { visible });
                    }
                }
            }
            TerminalEvent::FocusChanged { focused } => {
                self.focused = focused;
            }
            TerminalEvent::AttentionChanged { active } => {
                self.attention_active = active;
            }
            TerminalEvent::TakeRequested => {
                if matches!(self.state, ControlState::Observing { .. }) {
                    self.emit_take(&mut actions);
                }
            }
            TerminalEvent::UserInput { data } => {
                if data.is_empty() {
                    return actions;
                }
                match self.state {
                    ControlState::Controlled { epoch } => {
                        self.push_input_chunks(epoch, &data, &mut actions);
                    }
                    ControlState::Observing { .. } => {
                        self.enqueue_pending_input(data);
                        self.emit_take(&mut actions);
                    }
                    ControlState::Mounting | ControlState::Taking { .. } => {
                        self.enqueue_pending_input(data);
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
                    ControlState::Taking { .. } => self.enqueue_pending_input(data),
                    ControlState::Mounting
                    | ControlState::Observing { .. }
                    | ControlState::Unmounted => {}
                }
            }
            TerminalEvent::VtReply { data } => {
                if data.is_empty() {
                    return actions;
                }
                match self.state {
                    ControlState::Controlled { epoch } => {
                        self.push_reply_chunks(epoch, &data, &mut actions);
                    }
                    ControlState::Mounting
                    | ControlState::Observing { .. }
                    | ControlState::Taking { .. } => {
                        if self.pending_replies.len() < MAX_PENDING_INPUT_CHUNKS {
                            self.pending_replies.push_back(data);
                        }
                    }
                    ControlState::Unmounted => {}
                }
            }
            TerminalEvent::GridResized { grid, cell } => {
                let normalized = GridSize::new(grid.cols, grid.rows);
                let valid_cell = cell.filter(|c| c.width > 0 && c.height > 0);
                let grid_changed = self.grid != normalized;
                let cell_changed = valid_cell.is_some() && self.cell != valid_cell;
                self.grid = normalized;
                if valid_cell.is_some() {
                    self.cell = valid_cell;
                }
                match self.state {
                    ControlState::Controlled { epoch } => {
                        if grid_changed {
                            actions.push(TerminalAction::SendResize {
                                epoch,
                                grid: normalized,
                            });
                        }
                        if cell_changed && let Some(cell_size) = self.cell {
                            actions.push(TerminalAction::SendCell { cell: cell_size });
                        }
                    }
                    ControlState::Mounting
                    | ControlState::Observing { .. }
                    | ControlState::Taking { .. } => {
                        self.pending_resize = Some(normalized);
                        if let Some(cell_size) = valid_cell {
                            self.pending_cell = Some(cell_size);
                        }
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
            TerminalEvent::ControlUpdate {
                epoch,
                take_id,
                take,
                owner,
            } => {
                if matches!(self.state, ControlState::Unmounted) {
                    return actions;
                }
                // Mounted is followed by an unsolicited control snapshot. It cannot
                // reject the Take that Mounted triggered or discard its queued input.
                if matches!(self.state, ControlState::Taking { .. })
                    && take_id == 0
                    && take == TakeOutcome::None
                    && !matches!(owner, LeaseOwner::SelfOwned)
                {
                    return actions;
                }
                self.last_take_outcome = take;
                match owner {
                    LeaseOwner::SelfOwned if epoch > 0 && take != TakeOutcome::Conflict => {
                        let requested_grid = match self.state {
                            ControlState::Taking { grid, .. } => Some(grid),
                            _ => None,
                        };
                        self.state = ControlState::Controlled { epoch };
                        let resize_target = self.pending_resize.take().or_else(|| {
                            requested_grid
                                .filter(|g| *g != self.grid)
                                .map(|_| self.grid)
                        });
                        if let Some(grid) = resize_target {
                            actions.push(TerminalAction::SendResize { epoch, grid });
                        }
                        if let Some(cell) = self.pending_cell.take() {
                            actions.push(TerminalAction::SendCell { cell });
                        }
                        while let Some(reply) = self.pending_replies.pop_front() {
                            self.push_reply_chunks(epoch, &reply, &mut actions);
                        }
                        while let Some(input) = self.pending_inputs.pop_front() {
                            self.push_input_chunks(epoch, &input, &mut actions);
                        }
                    }
                    LeaseOwner::Other { holder } => {
                        // Control lost or conflict: drop unconfirmed queued input to avoid silent replay.
                        self.pending_inputs.clear();
                        self.pending_replies.clear();
                        self.state = ControlState::Observing {
                            other_holder: holder,
                        };
                    }
                    LeaseOwner::None | LeaseOwner::SelfOwned => {
                        self.pending_inputs.clear();
                        self.pending_replies.clear();
                        self.state = ControlState::Observing { other_holder: None };
                    }
                }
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
            TerminalEvent::Unmounted | TerminalEvent::StreamReset => {
                self.pending_inputs.clear();
                self.pending_replies.clear();
                self.pending_resize = None;
                self.viewers.clear();
                self.state = ControlState::Unmounted;
            }
            TerminalEvent::UnmountRequested | TerminalEvent::LeaveView => {
                if !matches!(self.state, ControlState::Unmounted) {
                    self.pending_inputs.clear();
                    self.pending_replies.clear();
                    self.pending_resize = None;
                    self.viewers.clear();
                    self.visible = false;
                    self.state = ControlState::Unmounted;
                    actions.push(TerminalAction::SendUnmount);
                }
            }
        }
        actions
    }

    fn emit_take(&mut self, actions: &mut Vec<TerminalAction>) {
        let take_id = self.alloc_take_id();
        let grid = self.grid;
        self.pending_resize = None;
        self.state = ControlState::Taking { take_id, grid };
        actions.push(TerminalAction::SendTake {
            take_id,
            grid,
            resume: false,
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

    fn enqueue_pending_input(&mut self, data: Vec<u8>) {
        if self.pending_inputs.len() >= MAX_PENDING_INPUT_CHUNKS {
            let _ = self.pending_inputs.pop_front();
        }
        self.pending_inputs.push_back(data);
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
            auto_take: false,
        });
        assert_eq!(
            a1,
            vec![TerminalAction::SendMount {
                visible: true,
                initial_grid: GridSize::new(100, 32),
            }]
        );

        let a2 = machine.transition(TerminalEvent::MountedAck);
        assert!(a2.is_empty());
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
        assert!(a4.is_empty());

        let a5 = machine.transition(TerminalEvent::VtReply {
            data: b"\x1b[?62;c".to_vec(),
        });
        assert!(a5.is_empty());

        let a6 = machine.transition(TerminalEvent::ControlUpdate {
            epoch: 7,
            take_id: 1,
            take: TakeOutcome::Taken,
            owner: LeaseOwner::SelfOwned,
        });
        assert_eq!(
            a6,
            vec![
                TerminalAction::SendResize {
                    epoch: 7,
                    grid: GridSize::new(120, 40),
                },
                TerminalAction::SendCell {
                    cell: CellSize {
                        width: 18,
                        height: 36,
                    },
                },
                TerminalAction::SendReply {
                    epoch: 7,
                    seq: 1,
                    data: b"\x1b[?62;c".to_vec(),
                },
                TerminalAction::SendInput {
                    epoch: 7,
                    seq: 2,
                    data: b"echo hi\r".to_vec(),
                },
            ]
        );
        assert_eq!(machine.state(), &ControlState::Controlled { epoch: 7 });
    }

    #[test]
    fn pointer_input_never_takes_control_and_follows_held_control() {
        let grid = GridSize::new(80, 24);
        let mut machine = TerminalMachine::new();
        let _ = machine.transition(TerminalEvent::MountRequested {
            grid,
            cell: None,
            visible: true,
            auto_take: false,
        });
        // Mounting: a wheel report is dropped, so the mount ack does not take control for it.
        assert!(
            machine
                .transition(TerminalEvent::PointerInput {
                    data: b"\x1b[<64;1;1M".to_vec(),
                })
                .is_empty()
        );
        assert!(machine.transition(TerminalEvent::MountedAck).is_empty());

        // Observing: scrolling and hovering leave ownership unchanged (GLOSSARY "Take control").
        assert!(
            machine
                .transition(TerminalEvent::PointerInput {
                    data: b"\x1b[<65;1;1M".to_vec(),
                })
                .is_empty()
        );
        assert_eq!(
            machine.state(),
            &ControlState::Observing { other_holder: None }
        );

        // Taking: pointer input after the press that took control stays ordered behind it.
        let _ = machine.transition(TerminalEvent::UserInput {
            data: b"\x1b[<0;2;2M".to_vec(),
        });
        assert!(
            machine
                .transition(TerminalEvent::PointerInput {
                    data: b"\x1b[<0;2;2m".to_vec(),
                })
                .is_empty()
        );
        let taken = machine.transition(TerminalEvent::ControlUpdate {
            epoch: 3,
            take_id: 1,
            take: TakeOutcome::Taken,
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
            auto_take: true,
        };
        let take = |take_id| TerminalAction::SendTake {
            take_id,
            grid: GridSize::new(80, 24),
            resume: false,
        };
        let mut machine = TerminalMachine::new();
        let _ = machine.transition(mount());
        let changed = |colors| TerminalEvent::DefaultColorsChanged { colors };
        assert!(machine.transition(changed(light)).is_empty());
        assert_eq!(
            machine.transition(TerminalEvent::MountedAck),
            vec![TerminalAction::SendColors { colors: light }, take(1)]
        );

        assert!(machine.transition(changed(light)).is_empty());
        assert_eq!(
            machine.transition(changed(dark)),
            vec![TerminalAction::SendColors { colors: dark }]
        );

        let _ = machine.transition(TerminalEvent::StreamReset);
        assert!(machine.transition(changed(light)).is_empty());
        let _ = machine.transition(mount());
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
            auto_take: true,
        });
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
        assert!(
            machine
                .transition(TerminalEvent::ControlUpdate {
                    epoch: 0,
                    take_id: 0,
                    take: TakeOutcome::None,
                    owner: LeaseOwner::None,
                })
                .is_empty()
        );
        assert_eq!(machine.state(), &ControlState::Taking { take_id: 1, grid });
        assert_eq!(
            machine.transition(TerminalEvent::ControlUpdate {
                epoch: 1,
                take_id: 1,
                take: TakeOutcome::Taken,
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
            auto_take: false,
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
            auto_take: true,
        });
        let _ = machine.transition(TerminalEvent::MountedAck);
        let _ = machine.transition(TerminalEvent::ControlUpdate {
            epoch: 4,
            take_id: 1,
            take: TakeOutcome::Taken,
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

    fn arb_terminal_event() -> impl Strategy<Value = TerminalEvent> {
        prop_oneof![
            (0_u16..300, 0_u16..100, any::<bool>(), any::<bool>()).prop_map(
                |(cols, rows, visible, auto_take)| TerminalEvent::MountRequested {
                    grid: GridSize { cols, rows },
                    cell: Some(CellSize {
                        width: 16,
                        height: 32,
                    }),
                    visible,
                    auto_take,
                }
            ),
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
            (0_u16..300, 0_u16..100).prop_map(|(cols, rows)| TerminalEvent::GridResized {
                grid: GridSize { cols, rows },
                cell: Some(CellSize {
                    width: 16,
                    height: 32,
                }),
            }),
            (0_u32..50, 0_u8..4, 0_u8..3).prop_map(|(epoch, take_idx, owner_idx)| {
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
                    owner,
                }
            }),
            (0_u32..=0x00ff_ffff).prop_map(|background| TerminalEvent::DefaultColorsChanged {
                colors: DefaultColors {
                    foreground: 0,
                    background,
                    cursor: 0,
                },
            }),
            Just(TerminalEvent::Unmounted),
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
                let actions = machine.transition(event);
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
                    ControlState::Taking { take_id, grid } => {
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
                        prop_assert!(machine.pending_inputs.is_empty());
                        prop_assert!(machine.pending_replies.is_empty());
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
                        TerminalAction::SendMount { initial_grid, .. } => {
                            prop_assert!(initial_grid.cols >= 1 && initial_grid.rows >= 1);
                        }
                        TerminalAction::SendTake { take_id, grid, .. } => {
                            prop_assert!(take_id >= 1);
                            prop_assert!(grid.cols >= 1 && grid.rows >= 1);
                        }
                        TerminalAction::SendResize { epoch, grid } => {
                            prop_assert!(epoch >= 1);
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
                        TerminalAction::SendVisibility { .. }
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
                    auto_take: false,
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
                            owner: LeaseOwner::SelfOwned,
                        });
                        let _ = client_b.transition(TerminalEvent::ControlUpdate {
                            epoch: daemon_epoch,
                            take_id: 0,
                            take: TakeOutcome::None,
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
                            owner: LeaseOwner::SelfOwned,
                        });
                        let _ = client_a.transition(TerminalEvent::ControlUpdate {
                            epoch: daemon_epoch,
                            take_id: 0,
                            take: TakeOutcome::None,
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
                                owner: LeaseOwner::Other {
                                    holder: Some(String::from("iPhone")),
                                },
                            });
                            prop_assert!(client_a.pending_inputs.is_empty());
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
                                owner: LeaseOwner::None,
                            });
                        }
                        // Remount B for subsequent steps.
                        let _ = client_b.transition(TerminalEvent::MountRequested {
                            grid: GridSize::new(80, 24),
                            cell: None,
                            visible: true,
                            auto_take: false,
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
