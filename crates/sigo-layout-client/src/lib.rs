//! Layer 3 desktop client for Sigo workbench layouts (ADR-0087, SIGO-1053).
//!
//! Projects and edits the shared `herdr-app` layout through Host daemon `LayoutService`
//! (`ReadLayout`, `EditLayout`, `WatchLayout`) over `sigo-environment-client`, driven by the
//! sans-IO `sigo-layout-machine`. Generated `sigo-protocol` types stay strictly inside the
//! private `proto_edge` module and never appear in the public API.

#![forbid(unsafe_code)]

mod client;
mod port;
mod proto_edge;
mod types;

pub use client::{LayoutClient, LayoutSceneView};
pub use port::{BoxFuture, LayoutTransportPort, LayoutWatchStreamPort};
pub use proto_edge::EnvironmentLayoutTransport;
pub use sigo_layout_machine::{
    AgentPreset, AgentState, CloseDisposition, ClosedEntry, CreateTerminalPlacement,
    DividerDragSession, LayoutIntent, LayoutModel, MovePaneTarget, MovePaneZone, PaneContent,
    PaneNode, PeekControlMode, PeekFitMode, PeekSession, PeekStackFrame, SpaceModel, SplitAxis,
    SplitChildSize, SplitDirection, SplitNode, TabModel, TerminalLaunch, ThemeMode, UndoToastState,
    VersionedLayoutDocument, WindowChromeMetrics,
};
pub use types::{
    ClosedHistoryStore, LayoutClientConfig, LayoutClientError, LayoutEditResult, LayoutReadResult,
    LayoutTopicCursor, LayoutWatchFrame, MemoryClosedHistoryStore, ReleaseFailureInfo,
    RestoredLocation,
};
