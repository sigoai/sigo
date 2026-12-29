//! Layer 4 unified multi-Computer workbench projection crate for Sigo Desktop (ADR-0087, SIGO-1116).
//!
//! Pure Rust with zero `nsh` dependencies and no `unsafe`. Consumes directory,
//! layout, Inbox, and account/service metadata across local and remote Computers, and emits
//! fine-grained `PartialEq` view-model slices without monotonic `revision` counters or
//! unconditionally changing timestamps.

mod coalesce;
mod computer_place;
pub mod computers;
pub mod deep_link;
mod error;
pub mod explainer_ready;
mod features;
pub mod files;
mod handoff;
mod inbox;
mod intent;
pub mod layout;
pub mod operation_approvals;
mod palette;
mod ports;
mod projection;
pub mod projection_driver;
mod sidebar_chrome;
mod slices;
pub mod state;
pub mod tray;
mod waiting;
pub mod workbench;

pub use coalesce::{
    FRAME_COALESCE_INTERVAL_MS, MetadataCoalescer, TITLE_COALESCE_INTERVAL_MS,
    TerminalCoalescedMetadata,
};
pub use computer_place::{
    AccountPlace, ComputerConflict, ComputerConflictKind, LinkAnswer, LocalLink, OtherSigo,
    PlaceConflict, PlaceStep,
};
pub use error::ShellClientError;
pub use features::{FeatureProblem, ShellFeaturesPort};
pub use files::{
    FILES_SNAPSHOT_VERSION, FileFreshness, FileLineRange, FileLink, FilePeekSlice, FileViewId,
    FilesChangeEntrySlice, FilesConnection, FilesConnector, FilesDirSnapshot, FilesProjection,
    FilesRailEntrySlice, FilesRailSlice, FilesSnapshotCache, FilesSnapshotQuery, FilesTreeSnapshot,
    ShellFilesPort, build_direct_chat_patch_peek, build_failed_file_slice,
    build_loading_file_slice, parse_file_link,
};
pub use handoff::{HandoffController, HandoffSnapshot, HandoffSources};
pub use inbox::actions as inbox_actions;
pub use inbox::{
    INBOX_GROUP_ORDER, InboxProjectionOptions, LendOutcome, agent_state_for_terminal,
    operation_approval_state, project_unified_inbox, shown_agent_state,
};
pub use intent::ShellIntent;
pub use layout::{
    CloseKind, CloseQuestion, CloseQuestions, LayoutActionError, LayoutEffect, LayoutShellIntent,
    LayoutTarget, PaneAttention, StaleCloseQuestion, pane_to_close, terminal_at, terminal_launch,
};
pub use palette::{
    PaletteCommandInput, PaletteGroupId, PaletteInsidePaneInput, PaletteInsideTabInput,
    PaletteQueryRequest, PaletteQueryResult, PaletteResultGroup, PaletteResultRow, PaletteRowLead,
    PaletteScope, PaletteScopeChip, PaletteTargetId, PaletteTextSpan, query_palette,
    split_highlight, tile_initial, tile_tone_for_key,
};
pub use ports::{ShellEnvironmentStreamPort, ShellInboxStreamPort, SliceReceiver, SliceSlot};
pub use projection::{
    BotAsks, ComputerMetadataInput, ComputerOfflineState, PaneRuntimeInput, WorkbenchProjection,
    bot_route, local_task_route, parse_last_seen_at_ms,
};
pub use sidebar_chrome::{Fold, SidebarChrome, SidebarChromeController};
pub use slices::{
    BotActivity, BotAvatarSlice, ComputerFilter, ComputerGroupSlice, Density,
    ExplainerOperationApprovalSlice, FirstBotSlice, InboxAgentRequestSlice, InboxEntrySlice,
    InboxFallbackSlice, InboxGroupSlice, InboxHandoffSlice, InboxLoanSlice,
    InboxPermissionOptionSlice, InboxPermissionPromptSlice, InboxTarget, LocalTaskTarget,
    OperationApprovalSlice, OwnTaskSlice, PaletteBotItem, PaletteComputerItem, PaletteInboxItem,
    PaletteIndexSlice, PaletteSpaceItem, PaletteTerminalItem, PaletteWebResultItem,
    PaletteWorkspaceItem, PaneChromeSlice, RemoteMachineGroupSlice, ResolvedTheme,
    SidebarBotItemSlice, SidebarBotsSlice, SidebarInboxSlice, SidebarSpaceSlice,
    SidebarSpacesSlice, SidebarTerminalSlice, SidebarWorkspaceItemSlice, TabBarSlice, TabItemSlice,
    TerminalTarget, ThemePreference, WindowChromeSlice,
};
pub use waiting::{
    AnswerPlace, AnsweredDevice, AnsweringComputer, AskingTask, BotAsk, DEVICE_REQUEST_LIFETIME_MS,
    DeviceAnswer, DeviceDecision, DeviceRequest, InFront, PlaceCounts, WaitingSlice,
    WaitingSubject, WaitingThing,
};
