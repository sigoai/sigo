//! Layer 3 desktop client for Sigo workbench layouts (ADR-0087, SIGO-1053).
//!
//! Projects and edits the shared `herdr-app` layout through Host daemon `LayoutService`
//! (`ReadLayout`, `EditLayout`, `WatchLayout`) over `sigo-environment-client`, driven by the
//! sans-IO `sigo-layout-machine`. Generated `sigo-protocol` types stay strictly inside the
//! private `proto_edge` module and never appear in the public API.

mod client;
mod naming;
mod port;
mod proto_edge;
mod types;

pub use client::{LayoutClient, LayoutSceneView};
pub use naming::{
    GroupedSpaceEntry, SpaceWorktreeSummary, TabLabelTerminalInfo, TabTerminalProgramInfo,
    group_spaces_by_worktree, is_default_branch, space_display_name, tab_display_title,
};
pub use port::{BoxFuture, LayoutTransportPort, LayoutWatchStreamPort};
pub use proto_edge::EnvironmentLayoutTransport;
pub use sigo_layout_machine::{
    AgentPreset, AgentState, COMPACT_GAP_PANE_THRESHOLD, COMPACT_PANE_GAP, CachedTabRect,
    CloseDisposition, ClosedEntry, CreateTerminalPlacement, DROP_OVERLAY_INSET,
    DROP_ZONE_HYSTERESIS_PX, DividerDragSession, LayoutIntent, LayoutModel, MIN_PANE_SIZE,
    MovePaneTarget, MovePaneZone, NewWorktreeSpec, OUTER_DROP_EDGE_BAND, PANE_DRAG_START_THRESHOLD,
    PANE_EDGE_DROP_FRACTION, PaneContent, PaneDropQuery, PaneDropTarget, PaneNode,
    PaneResizeDivider, PaneResizeSave, PaneResizeSession, PeekControlMode, PeekFitMode,
    PeekSession, PeekStackFrame, ResolvedDropZone, STANDARD_PANE_GAP, SolvedDividerRect,
    SolvedLayoutGeometry, SolvedPaneRect, SpaceModel, SplitAxis, SplitChildSize, SplitDirection,
    SplitNode, StageRect, StageSize, TabBarDropRects, TabModel, TerminalLaunch, ThemeMode,
    UndoToastState, VersionedLayoutDocument, WindowChromeMetrics, compute_drop_highlight_rect,
    drag_exceeds_threshold, hit_test_divider, hit_test_pane, minimum_stage_size,
    pane_gap_for_count, presize_grid_from_rect, resolve_pane_drop_zone,
    resolve_tab_bar_drop_target, solve_layout_geometry, solve_layout_geometry_with_overrides,
};
pub use types::{
    ClosedHistoryStore, LayoutClientConfig, LayoutClientError, LayoutEditResult, LayoutReadResult,
    LayoutTopicCursor, LayoutWatchFrame, MemoryClosedHistoryStore, ReleaseFailureInfo,
    RepositoryCheckoutInfo, RepositoryWorktreeInfo, RestoredLocation, SpaceRepositoryInfo,
    VerifiedCreatePlacement,
};
