//! Layer 2 pure sans-IO layout scene model, CAS edit engine, focus/zoom/Peek/undo-close
//! state machine, and concurrent convergence property tests (ADR-0087, SIGO-1053).
//!
//! Zero async runtime, zero I/O crates, zero `herdr-client`, and no `unsafe`.

// Sans-IO by construction: import from `core` and `alloc`; I/O, threads and clocks belong to the
// client crate that drives this machine (ADR-0087 section 10, ADR-0097 section 8).
#![cfg_attr(not(test), no_std)]

extern crate alloc;

pub mod drag;
pub mod edit;
pub mod geometry;
pub mod model;
pub mod pane_resize;
pub mod pending;
pub mod scene;
pub mod transfer;

#[cfg(test)]
mod proptest_convergence;
#[cfg(test)]
mod proptest_geometry;

pub use drag::{
    DROP_OVERLAY_INSET, DROP_ZONE_HYSTERESIS_PX, OUTER_DROP_EDGE_BAND, PANE_DRAG_START_THRESHOLD,
    PANE_EDGE_DROP_FRACTION, PaneDropQuery, PaneDropTarget, ResolvedDropZone,
    compute_drop_highlight_rect, drag_exceeds_threshold, resolve_pane_drop_zone,
};

pub use edit::{
    AgentPreset, CloseCoalescer, CloseDisposition, ClosedEntry, CreateTerminalPlacement,
    LayoutIntent, NewWorktreeSpec, PureEditOutcome, StartedTerminal, TerminalLaunch,
    apply_layout_intent, apply_topic_patch, capture_closed_entry,
};
pub use geometry::{
    DIVIDER_HIT_SLOP, MIN_PANE_SIZE, PANE_GAP, SolvedDividerRect, SolvedLayoutGeometry,
    SolvedPaneRect, StageRect, StageSize, hit_test_divider, hit_test_pane, minimum_stage_size,
    presize_grid_from_rect, solve_layout_geometry, solve_layout_geometry_with_overrides,
};
pub use model::{
    AgentState, HERDR_APP_DOC_NAME, LayoutIds, LayoutMachineError, LayoutModel, MovePaneTarget,
    MovePaneZone, NormalizedRect, PaneContent, PaneNode, SpaceModel, SplitAxis, SplitChildSize,
    SplitDirection, SplitNode, TabModel, VersionedLayoutDocument, empty_layout_value, layout_ids,
    parse_layout_document,
};
pub use pane_resize::{
    PaneResizeDivider, PaneResizeSave, PaneResizeSession, PaneResizeStop, RESIZE_STEP,
};
pub use scene::{
    DividerDragSession, MAX_CLOSED_HISTORY, MIN_SPLIT_FRACTION, PeekControlMode, PeekFitMode,
    PeekSession, PeekStackFrame, ThemeMode, UndoToastState, WindowChromeMetrics,
    WorkbenchSceneMachine,
};
pub use transfer::{
    PaneSource, PaneTransfer, PaneTransferError, plan_pane_to_new_tab, plan_pane_to_tab,
};
