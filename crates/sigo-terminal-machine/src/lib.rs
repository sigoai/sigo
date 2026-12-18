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

use std::collections::VecDeque;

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
    /// User explicitly requested write control (e.g., Take control action or focus takeover).
    TakeRequested,
    /// User typed bytes into the terminal.
    UserInput { data: Vec<u8> },
    /// Local VT parser produced a reply sequence (e.g., DA/DSR/Kitty response).
    VtReply { data: Vec<u8> },
    /// Pane surface geometry changed to new grid and optional device-pixel cell size.
    GridResized {
        grid: GridSize,
        cell: Option<CellSize>,
    },
    /// Host daemon sent a `DownstreamRecord::Control` update.
    ControlUpdate {
        epoch: u32,
        take_id: u32,
        take: TakeOutcome,
        owner: LeaseOwner,
    },
    /// Host daemon unmounted this pane.
    Unmounted,
    /// Underlying records stream disconnected or reset.
    StreamReset,
    /// Caller requested unmount.
    UnmountRequested,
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
    auto_take: bool,
    grid: GridSize,
    cell: Option<CellSize>,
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
            auto_take: true,
            grid: GridSize::new(80, 24),
            cell: None,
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
                self.state = ControlState::Mounting;
                actions.push(TerminalAction::SendMount {
                    visible,
                    initial_grid: normalized,
                });
            }
            TerminalEvent::MountedAck => {
                if matches!(self.state, ControlState::Mounting) {
                    self.state = ControlState::Observing { other_holder: None };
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
            TerminalEvent::ControlUpdate {
                epoch,
                take_id: _,
                take,
                owner,
            } => {
                if matches!(self.state, ControlState::Unmounted) {
                    return actions;
                }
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
            TerminalEvent::Unmounted | TerminalEvent::StreamReset => {
                self.pending_inputs.clear();
                self.pending_replies.clear();
                self.pending_resize = None;
                self.state = ControlState::Unmounted;
            }
            TerminalEvent::UnmountRequested => {
                if !matches!(self.state, ControlState::Unmounted) {
                    self.pending_inputs.clear();
                    self.pending_replies.clear();
                    self.pending_resize = None;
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
            Just(TerminalEvent::TakeRequested),
            prop::collection::vec(any::<u8>(), 0..32)
                .prop_map(|data| TerminalEvent::UserInput { data }),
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
            Just(TerminalEvent::Unmounted),
            Just(TerminalEvent::StreamReset),
            Just(TerminalEvent::UnmountRequested),
        ]
    }

    proptest! {
        #[test]
        fn never_emits_zero_epoch_or_zero_dimensions_or_zero_seq(
            events in prop::collection::vec(arb_terminal_event(), 1..100)
        ) {
            let mut machine = TerminalMachine::new();
            for event in events {
                let actions = machine.transition(event);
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
                        TerminalAction::SendVisibility { .. } | TerminalAction::SendUnmount => {}
                    }
                }
            }
        }
    }
}
