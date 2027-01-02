//! Layer 3 desktop client for Sigo workbench layouts (ADR-0087, SIGO-1053).
//!
//! Projects and edits the shared `herdr-app` layout through Host daemon `LayoutService`
//! (`ReadLayout`, `EditLayout`, `WatchLayout`) over `sigo-environment-client`, driven by the
//! sans-IO `sigo-layout-machine`. Generated `sigo-protocol` types stay strictly inside the
//! private `proto_edge` module and never appear in the public API.

mod client;
mod file_actions;
mod files_root;
mod kept_tabs;
mod naming;
mod pane_resize;
mod port;
mod proto_edge;
mod sessions;
mod shell_completion;
mod types;
mod watch_hub;
mod worktree_picker;

pub use client::{LayoutClient, LayoutDividerDrag, LayoutSceneView};
pub use file_actions::{
    FileActionError, FileActionPort, FileDestination, FileOnComputer, insert_file,
};
pub use files_root::{
    FilesRootTarget, FilesRootTargetKind, TerminalCwdIndex, canonical_local_root_hint,
    fallback_retained, resolve_target_from_scene, target_root_hint, workspace_space_target,
};
pub use kept_tabs::{KeptPane, KeptTabs};
pub use naming::{
    GroupedSpaceEntry, SpaceWorktreeSummary, TabLabelPane, TabLabelTerminalInfo,
    TabTerminalProgramInfo, agent_title, group_spaces_by_worktree, is_default_branch,
    is_telling_agent_title, space_display_name, tab_display_title,
};
pub use port::{LayoutTransportPort, LayoutWatchStreamPort};
pub use proto_edge::EnvironmentLayoutTransport;
pub use sessions::{ActiveLayout, LayoutSessions};
pub use shell_completion::ShellCompletions;
pub use sigo_layout_machine::{
    AgentPreset, AgentState, CloseDisposition, ClosedEntry, CreateTerminalPlacement,
    DIVIDER_HIT_SLOP, DROP_OVERLAY_INSET, DROP_ZONE_HYSTERESIS_PX, DividerDragSession,
    LayoutIntent, LayoutModel, MIN_PANE_SIZE, MovePaneTarget, MovePaneZone, NewWorktreeSpec,
    OUTER_DROP_EDGE_BAND, PANE_DRAG_START_THRESHOLD, PANE_EDGE_DROP_FRACTION, PANE_GAP,
    PaneContent, PaneDropQuery, PaneDropTarget, PaneNode, PaneResizeDivider, PaneResizeSave,
    PaneResizeSession, PaneResizeStop, PeekControlMode, PeekFitMode, PeekSession, PeekStackFrame,
    ResolvedDropZone, SolvedDividerRect, SolvedLayoutGeometry, SolvedPaneRect, SpaceModel,
    SplitAxis, SplitChildSize, SplitDirection, SplitNode, StageRect, StageSize, TabModel,
    TerminalLaunch, ThemeMode, UndoToastState, VersionedLayoutDocument, WindowChromeMetrics,
    compute_drop_highlight_rect, drag_exceeds_threshold, hit_test_divider, hit_test_pane,
    minimum_stage_size, presize_grid_from_rect, resolve_pane_drop_zone, solve_layout_geometry,
    solve_layout_geometry_with_overrides,
};
pub use types::{
    ClosedHistoryStore, LayoutClientConfig, LayoutClientError, LayoutEditResult, LayoutReadResult,
    LayoutTopicCursor, LayoutTransportError, LayoutWatchFrame, MemoryClosedHistoryStore,
    ReleaseFailureInfo, RepositoryCheckoutInfo, RepositoryWorktreeInfo, RestoredLocation,
    SpaceRepositoryInfo, VerifiedCreatePlacement,
};
pub use watch_hub::{CoreLayout, CoreLayouts, LayoutWatchHub};
pub use worktree_picker::{
    PickerError, PickerMode, WorktreeAction, WorktreeCheckout, WorktreeEntry, WorktreePicker,
    WorktreePickerSnapshot,
};
