//! Layer 2 pure sans-IO layout scene model, CAS edit engine, focus/zoom/Peek/undo-close
//! state machine, and concurrent convergence property tests (ADR-0087, SIGO-1053).
//!
//! Zero async runtime, zero I/O crates, zero `herdr-client`, and `#![forbid(unsafe_code)]`.

#![forbid(unsafe_code)]

pub mod edit;
pub mod geometry;
pub mod model;
pub mod scene;

#[cfg(test)]
mod proptest_convergence;
#[cfg(test)]
mod proptest_geometry;

pub use edit::{
    AgentPreset, CloseCoalescer, CloseDisposition, ClosedEntry, CreateTerminalPlacement,
    LayoutIntent, NewWorktreeSpec, PureEditOutcome, StartedTerminal, TerminalLaunch,
    apply_layout_intent, apply_topic_patch, capture_closed_entry,
};
pub use geometry::{
    COMPACT_GAP_PANE_THRESHOLD, COMPACT_PANE_GAP, MIN_PANE_SIZE, STANDARD_PANE_GAP,
    SolvedDividerRect, SolvedLayoutGeometry, SolvedPaneRect, StageRect, StageSize,
    hit_test_divider, hit_test_pane, minimum_stage_size, pane_gap_for_count,
    presize_grid_from_rect, solve_layout_geometry, solve_layout_geometry_with_overrides,
};
pub use model::{
    AgentState, HERDR_APP_DOC_NAME, LayoutIds, LayoutMachineError, LayoutModel, MovePaneTarget,
    MovePaneZone, NormalizedRect, PaneContent, PaneNode, SpaceModel, SplitAxis, SplitChildSize,
    SplitDirection, SplitNode, TabModel, VersionedLayoutDocument, empty_layout_value, layout_ids,
    parse_layout_document,
};
pub use scene::{
    DividerDragSession, MAX_CLOSED_HISTORY, MIN_SPLIT_FRACTION, PeekControlMode, PeekFitMode,
    PeekSession, PeekStackFrame, ThemeMode, UndoToastState, WindowChromeMetrics,
    WorkbenchSceneMachine,
};
