//! `sigo-native`: thin nshm composition root for the Sigo native Desktop app (ADR-0087).
//!
//! This crate is the ONLY workspace crate permitted to depend on `nsh*` crates. It owns the
//! process-wide Tokio runtime and exposes read-only view-model signals plus typed intent dispatch
//! to the NSH TSX shell.

pub mod account;
mod add_phone;
pub mod agent_mode;
mod agent_output;
#[cfg(target_os = "macos")]
#[expect(
    unsafe_code,
    reason = "AppKit bridging is the sigo-native unsafe quarantine (ADR-0087 section 3)"
)]
mod appkit;
#[cfg(feature = "automation")]
pub mod automation;
#[cfg(feature = "automation")]
mod automation_terminal;
pub mod binding_id;
mod bindings;
use sigo_desktop_supervisor::bundled_runtime;
pub mod carrier_bridge;
pub mod chat;
mod composition;
mod computer_watch;
pub mod computers;
pub mod confirm_dialog;
pub mod core_log;
pub mod daemon_supervisor;
pub mod deep_link;
pub mod explainer_ready;
#[cfg(test)]
mod fake_host;
pub mod files;
pub mod files_root;
pub mod handoff;
pub use sigo_desktop_supervisor::host_service;
#[cfg(target_os = "macos")]
mod host_service_port;
pub mod inbox;
pub mod keychain;
#[cfg(target_os = "macos")]
mod launch;
pub mod layout;
#[cfg_attr(
    not(target_os = "macos"),
    expect(dead_code, reason = "the preview view is a macOS view")
)]
mod live_preview;
pub mod local_files;
pub mod login_item;
pub mod menu_bar;
pub mod menu_probe;
pub mod models;
pub mod native_metrics;
mod numeric;
mod operation_approvals;
pub mod owner_devices;
pub mod presence;
pub mod projection;
pub mod runtime;
pub mod scratch;
pub mod self_host;
pub mod shortcuts;
pub mod sidebar_chrome;
pub mod state;
pub mod terminal_interactions;
pub mod terminal_keys;
pub mod updater;
mod updater_schedule;
pub mod web_surface;
pub mod workbench;
mod worker;

#[cfg(all(target_os = "macos", feature = "test-support"))]
pub use appkit::live_preview_isolation::run as run_live_preview_isolation;

pub use crate::account::{AccountController, AccountJwtSummary, AccountSnapshot};
pub use crate::bindings::computer::snapshot::LoginItemIssue;
pub use crate::bindings::web_surface::snapshot::{WebHostFailure, WebHostPhase};
pub use crate::bindings::window::snapshot::WindowLifecycleSnapshot;
pub use crate::carrier_bridge::{CarrierBridge, CarrierBridgeSnapshot};
pub use crate::chat::{ChatController, ChatRowVm, ChatViewModesSnapshot};
pub use crate::computers::{
    ComputerConflictSnapshot, ComputerEntrySnapshot, ComputerInboxEntrySnapshot,
    ComputerSpaceSnapshot, ComputersManager, ComputersSnapshot, OpenComputerTerminalRequest,
    OpenComputerTerminalResult, TakePlaceResult,
};
pub use crate::confirm_dialog::{ConfirmationBroker, ConfirmationRecord, PendingConfirmation};
pub use crate::core_log::CoreLogEntryVm;
pub use crate::daemon_supervisor::{
    ComputerController, ComputerSnapshot, InstallCommandOutcome, ProcessInfoSnapshot,
};
pub use crate::deep_link::{
    WorkbenchDeepLink, WorkbenchDeepLinkOutcome, handle_workbench_deep_link,
    parse_workbench_deep_link,
};
pub use crate::explainer_ready::{
    ExplainerReadyCardVm, ExplainerReadyController, ExplainerReadySnapshot,
};
pub use crate::files::{
    FileLineRangeVm, FilePeekSliceVm, FilesChangeEntrySliceVm, FilesController,
    FilesRailEntrySliceVm, FilesRailSliceVm,
};
pub use crate::handoff::{HandoffController, HandoffStateVm};
pub use crate::inbox::{InboxController, InboxJumpResultVm};
pub use crate::keychain::DesktopKeychain;
pub use crate::layout::{
    AgentAvailabilityVm, CloseQuestionVm, LayoutController, LayoutShellIntent, LayoutShellSnapshot,
    PEEK_PANE_ID, PaneChromeVm, PeekHelperVm, PeekSnapshotVm, SpaceSummaryVm, TabSummaryVm,
    UndoToastVm, WorktreeEntryVm, WorktreePickerVm, WorktreeStateVm,
};
pub use crate::live_preview::controller::{LivePreviewSnapshot, LivePreviewWindowVm};
pub use crate::login_item::{LoginItemSnapshot, LoginItemStore};
pub use crate::menu_bar::MenuBarController;
pub use crate::menu_probe::{
    AlertRecord, MenuProbeController, MenuProbeItem, MenuProbeSnapshot, MenuSelectionRequest,
};
pub use crate::native_metrics::{
    DesktopLoopMetricsSnapshot, RuntimeMetrics, RuntimeMetricsSnapshot, TrayMetricsSnapshot,
};
pub use crate::owner_devices::{
    OwnerDevice, OwnerDeviceApproval, OwnerDevices, RevokedOwnerDevice,
};
pub use crate::presence::PresenceSources;
pub use crate::projection::{
    BotAvatarSliceVm, ComputerGroupSliceVm, ExplainerOperationApprovalSliceVm,
    InboxAgentRequestSliceVm, InboxEntrySliceVm, InboxFallbackSliceVm, InboxGroupSliceVm,
    InboxHandoffSliceVm, InboxPermissionOptionSliceVm, InboxPermissionPromptSliceVm, InboxTargetVm,
    OperationApprovalSliceVm, PaletteBotItemVm, PaletteComputerItemVm, PaletteInboxItemVm,
    PaletteIndexSliceVm, PaletteSpaceItemVm, PaletteTerminalItemVm, PaletteWebResultItemVm,
    PaletteWorkspaceItemVm, PaneChromeSliceVm, RemoteMachineGroupSliceVm,
    ShellProjectionController, SidebarBotItemSliceVm, SidebarBotsSliceVm, SidebarInboxSliceVm,
    SidebarSpaceSliceVm, SidebarSpacesSliceVm, SidebarTerminalSliceVm, SidebarWorkspaceItemSliceVm,
    TabBarSliceVm, TabItemSliceVm, TerminalTargetVm, WindowChromeSliceVm,
};
pub use crate::runtime::{RuntimeSpawner, ShellRuntime};
pub use crate::scratch::{
    GuardedPasteOutcome, OpenAsPaneOutcome, SCRATCH_PANE_ID, ScratchController, ScratchSnapshot,
};
pub use crate::shortcuts::{
    DiagnosticStateUpdate, KeyDispatchOutcome, MenuInvokeResult, NativeMenuItemVm,
    PaletteStateUpdate, RegisteredKeyBindingVm, RuntimeSyncPayload, ShortcutError,
    ShortcutKeyEvent, ShortcutsController, ShortcutsSnapshot, TerminalCommandQueue,
    TerminalCommandRequest,
};
pub use crate::sidebar_chrome::{ComputerFoldVm, SidebarChromeController, SidebarChromeSnapshot};
pub use crate::state::{
    PaneGridSnapshot, PaneMetricsSnapshot, PaneSummarySnapshot, ShellError, ShellIntent,
    ShellSnapshot, ShellStore, TrayItemProjection, TrayProjection, TraySnapshot,
};
pub use crate::updater::{
    UpdateHandoffReceipt, UpdatePreferences, UpdaterConfig, UpdaterError, UpdaterIntent,
    UpdaterSnapshot, UpdaterStateKind, UpdaterStore, WindowBounds,
};
pub use crate::web_surface::{WebSurfaceController, WebSurfaceSnapshot, WebTabVm};
pub use crate::workbench::{PaneRenderMetrics, WorkbenchManager};
pub use bindings::{
    account::SigoAccount, add_phone::SigoAddPhone, chat::SigoChat, computer::SigoComputer,
    computers::SigoComputers, devices::SigoDevices, explainer_ready::SigoExplainerReady,
    files::SigoFiles, inbox::SigoInbox, layout::SigoLayout, live_preview::SigoLivePreview,
    menu_probe::SigoMenuProbe, models::SigoModels, native_metrics::SigoNativeMetrics,
    projection::SigoProjection, scratch::SigoScratch, shell::SigoShell, shortcuts::SigoShortcuts,
    sidebar_chrome::SigoSidebarChrome, updater::SigoUpdater, web_surface::SigoWebSurface,
    window::SigoWindow,
};
pub(crate) use composition::dispatch_desktop_layout_intent;
use composition::root;
#[cfg(feature = "automation")]
pub(crate) use composition::{files_snapshot, sidebar_chrome};
#[cfg(target_os = "macos")]
pub(crate) use composition::{
    layout_handles, shortcuts_handle, web_surface_handles, workbench_handles,
};
#[cfg(target_os = "macos")]
use nsh_core::prelude::native_components;
use nsh_core::prelude::{Registry, native_module};
pub use sigo_environment_client::{PowerEventStream, PowerEvents, PowerMonitor};
pub use sigo_environment_client::{WindowDemand, WindowWorkLease};

/// What `apps/desktop/src` imports from `sigo-native`.
#[native_module("sigo-native")]
fn native(registry: &mut Registry) {
    runtime::install_panic_hook();
    #[cfg(all(target_os = "macos", feature = "automation"))]
    appkit::headless::enable_from_env();
    // Initialize the owned Tokio runtime (and test-only automation server when enabled) as soon as
    // the native module loads so Playwright can connect immediately on app launch.
    let _ = root();
    registry.module::<SigoShell>();
    registry.module::<SigoLayout>();
    registry.module::<SigoChat>();
    registry.module::<SigoAccount>();
    registry.module::<SigoAddPhone>();
    registry.module::<SigoComputers>();
    registry.module::<SigoUpdater>();
    registry.module::<SigoComputer>();
    registry.module::<SigoShortcuts>();
    registry.module::<SigoMenuProbe>();
    registry.module::<SigoNativeMetrics>();
    registry.module::<SigoWindow>();
    registry.module::<SigoScratch>();
    registry.module::<SigoInbox>();
    registry.module::<SigoProjection>();
    registry.module::<SigoFiles>();
    registry.module::<SigoModels>();
    registry.module::<SigoSidebarChrome>();
    registry.module::<SigoExplainerReady>();
    registry.module::<SigoLivePreview>();
    registry.module::<SigoWebSurface>();
    registry.module::<SigoDevices>();
}

/// Sigo-owned macOS native AppKit components (`sigo.pane`, `sigo.input`, `sigo.webview`).
#[cfg(target_os = "macos")]
#[native_components(macos)]
fn components(components: &nsh_platform_macos::Components) {
    appkit::register(components);
}

#[cfg(test)]
mod tests;
