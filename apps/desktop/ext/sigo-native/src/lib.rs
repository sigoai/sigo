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
mod bundled_runtime;
pub mod carrier_bridge;
pub mod chat;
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
pub mod page_zoom;
pub mod power;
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
pub mod web_host;
pub mod web_surface;
pub mod window;
pub mod workbench;

#[cfg(all(target_os = "macos", feature = "test-support"))]
pub use appkit::live_preview_isolation::run as run_live_preview_isolation;

use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};

use nsh_core::prelude::*;
use sigo_shell_client::{FileLink, parse_file_link};

pub use crate::account::{AccountController, AccountJwtSummary, AccountSnapshot};
pub use crate::carrier_bridge::{CarrierBridge, CarrierBridgeSnapshot};
pub use crate::chat::{ChatController, ChatViewModesSnapshot};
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
use crate::layout::LayoutTarget;
pub use crate::layout::{
    AgentAvailabilityVm, CloseQuestionVm, LayoutController, LayoutShellIntent, LayoutShellSnapshot,
    PEEK_PANE_ID, PaneChromeVm, PeekHelperVm, PeekSnapshotVm, SpaceSummaryVm, TabSummaryVm,
    UndoToastVm, WorktreeEntryVm, WorktreePickerVm, WorktreeStateVm,
};
use crate::live_preview::controller::LivePreviewController;
pub use crate::live_preview::controller::{LivePreviewSnapshot, LivePreviewWindowVm};
use crate::live_preview::port::DesktopPreviewPort;
use crate::local_files::{LocalFileAction, LocalFileError};
pub use crate::login_item::{LoginItemIssue, LoginItemSnapshot, LoginItemStore};
pub use crate::menu_bar::{MenuBarController, QuitOutcome};
pub use crate::menu_probe::{
    AlertRecord, MenuProbeController, MenuProbeItem, MenuProbeSnapshot, MenuSelectionRequest,
};
pub use crate::native_metrics::{
    DesktopLoopMetricsSnapshot, RuntimeMetrics, RuntimeMetricsSnapshot, TrayMetricsSnapshot,
};
use crate::owner_devices::OwnerDeviceAction;
pub use crate::owner_devices::{
    OwnerDevice, OwnerDeviceApproval, OwnerDevices, RevokedOwnerDevice,
};
pub use crate::power::{PowerEventStream, PowerEvents, PowerMonitor};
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
use crate::sidebar_chrome::ComputerFold;
pub use crate::sidebar_chrome::{ComputerFoldVm, SidebarChromeController, SidebarChromeSnapshot};
pub use crate::state::{
    PaneGridSnapshot, PaneMetricsSnapshot, PaneSummarySnapshot, QuitDialogRecord, ShellError,
    ShellIntent, ShellSnapshot, ShellStore, TrayItemProjection, TrayProjection, TraySnapshot,
};
pub use crate::updater::{
    UpdateHandoffReceipt, UpdatePreferences, UpdaterConfig, UpdaterError, UpdaterIntent,
    UpdaterSnapshot, UpdaterStateKind, UpdaterStore, WindowBounds,
};
use crate::updater_schedule::Attendance;
pub use crate::web_host::{WebHostFailure, WebHostPhase};
pub use crate::web_surface::{WebSurfaceController, WebSurfaceSnapshot, WebTabVm};
pub use crate::window::{WindowDemand, WindowLifecycleSnapshot, WindowWorkLease};
pub use crate::workbench::{PaneRenderMetrics, WorkbenchManager};
use sigo_shell_client::{InboxTarget, TerminalTarget};

struct CompositionRoot {
    runtime: ShellRuntime,
    store: ShellStore,
    workbench: WorkbenchManager,
    layout: LayoutController,
    chat: ChatController,
    account: AccountController,
    add_phone: add_phone::PhonePairing,
    computers: ComputersManager,
    updater: UpdaterStore,
    computer: ComputerController,
    shortcuts: ShortcutsController,
    scratch: ScratchController,
    sidebar_chrome: SidebarChromeController,
    explainer_ready: ExplainerReadyController,
    live_previews: LivePreviewController,
    inbox: InboxController,
    handoff: HandoffController,
    web_surface: WebSurfaceController,
    projection: ShellProjectionController,
    files: FilesController,
}

static ROOT: OnceLock<Result<CompositionRoot, ShellError>> = OnceLock::new();
static LIFECYCLE_BRIDGE_STARTED: AtomicBool = AtomicBool::new(false);

fn root() -> Result<&'static CompositionRoot, ShellError> {
    let entry = ROOT.get_or_init(|| {
        runtime::install_panic_hook();
        // Reject an invalid development launch before any state or window exists.
        #[cfg(target_os = "macos")]
        launch::current();
        runtime::init_logging(&sigo_environment_client::default_local_state_dir());
        let runtime = ShellRuntime::new()?;

        // Check `--agent` launch mode before booting UI or persisting credentials (`DP-040..043`).
        let verified_agent = match agent_mode::read_agent_launch_from_process() {
            None => None,
            Some(Err(reason)) => {
                agent_output::fail(agent_mode::agent_failure_message(&reason, None));
            }
            Some(Ok(config)) => {
                let origin_for_err = config.service_origin.clone();
                match runtime
                    .handle()
                    .block_on(agent_mode::verify_agent_token(config))
                {
                    Ok(verified) => {
                        if let Some(warning) = agent_mode::agent_expiry_warning(
                            verified.expires_at_ms,
                            agent_mode::now_unix_ms(),
                        ) {
                            agent_output::warn(warning);
                        }
                        Some(verified)
                    }
                    Err(reason) => {
                        agent_output::fail(agent_mode::agent_failure_message(
                            &reason,
                            Some(&origin_for_err),
                        ));
                    }
                }
            }
        };

        let store = ShellStore::new();
        let workbench = WorkbenchManager::new(store.clone());
        #[cfg(target_os = "macos")]
        if workbench.window_demand().is_open() {
            appkit::prepare_gpu(runtime.handle());
        }
        let layout = LayoutController::new(workbench.clone());
        let chat = ChatController::new(workbench.clone());
        layout.start_auto_attach(&runtime);
        workbench.start_auto_connect(&runtime);
        let agent_origin = verified_agent.as_ref().map(|v| v.service_origin.clone());
        let account =
            AccountController::from_env_with_override(&runtime, store.clone(), agent_origin)?;
        if let Some(ref verified) = verified_agent {
            let acct_clone = account.clone();
            let token_clone = verified.token.clone();
            let profile_clone = verified.account.clone();
            runtime.handle().block_on(async move {
                let _ = acct_clone
                    .sign_in_agent_token(token_clone, profile_clone)
                    .await;
            });
        }
        let computers = ComputersManager::new(&runtime, account.clone(), workbench.clone());
        computers.start_background(&runtime);
        layout.attach_computers(computers.clone());
        let updater = UpdaterStore::new(UpdaterConfig::from_env(), store.clone());
        let computer = ComputerController::from_env(
            workbench.clone(),
            account.clone(),
            store.clone(),
            updater.clone(),
        );
        let shortcuts = ShortcutsController::from_env();
        let sidebar_chrome = SidebarChromeController::from_env();
        shortcuts.attach_sidebar_chrome(sidebar_chrome.clone());
        let web_surface = WebSurfaceController::from_env(
            store.clone(),
            layout.clone(),
            account.clone(),
            computers.clone(),
            shortcuts.clone(),
        );
        web_surface.start_watchers(&runtime);
        let scratch = ScratchController::new(
            workbench.clone(),
            layout.clone(),
            shortcuts.clone(),
            web_surface.clone(),
            runtime.spawner(),
        );
        shortcuts.attach_scratch(scratch.clone());
        scratch::install_global_capture(scratch.clone());
        scratch.start_watchers(&runtime, &computer);
        let explainer_ready = ExplainerReadyController::new(
            store.clone(),
            runtime.spawner(),
            workbench.clone(),
            &account,
            web_surface.clone(),
        );
        let power_events = PowerEvents::system();
        let live_previews = LivePreviewController::new(
            DesktopPreviewPort {
                computers: computers.clone(),
                spawner: runtime.spawner(),
                web_surface: web_surface.clone(),
            },
            runtime.spawner(),
        );
        live_previews.renew_after_sleep(power_events.subscribe());
        live_previews.follow_account(account.subscribe(), computers.clone());
        web_surface.attach_live_previews(live_previews.clone());
        computer.start(
            &runtime,
            layout.clone(),
            scratch.clone(),
            explainer_ready.clone(),
            power_events.subscribe(),
        );
        updater.start_background(
            &runtime,
            power_events.subscribe(),
            desktop_attendance(&workbench, &shortcuts, &live_previews),
        );
        let handoff = HandoffController::new(workbench.clone(), layout.clone());
        handoff.start_presence_watch(&runtime, PresenceSources::system(power_events.subscribe()));
        handoff.start_auto_watch(&runtime);
        let projection = ShellProjectionController::new(
            store.clone(),
            account.clone(),
            workbench.clone(),
            layout.clone(),
            computers.clone(),
        );
        web_surface.attach_projection(projection.clone());
        projection.follow_sidebar_chrome(&runtime, &sidebar_chrome);
        layout.attach_sidebar(
            projection.subscribe_sidebar_spaces(),
            projection.subscribe_sidebar_inbox(),
        );
        projection.start(&runtime, explainer_ready.clone());
        let inbox = InboxController::new(
            workbench.clone(),
            layout.clone(),
            computers.clone(),
            web_surface.clone(),
            projection.clone(),
        );
        let window_foreground = workbench.window_foreground();
        inbox.start_seen_watcher(&runtime, window_foreground.subscribe(), handoff.subscribe());
        #[cfg(target_os = "macos")]
        appkit::window_focus::observe_window_foreground(window_foreground);
        let mut files = FilesController::new(
            runtime.spawner(),
            computers.clone(),
            workbench.clone(),
            std::sync::Arc::new(files::FilesSnapshotStore::new(&workbench.state_dir())),
        );
        files.attach_layout(layout.clone());
        files.follow_access(account.subscribe(), computers.subscribe());
        if sidebar_chrome.chrome().files_rail_open {
            files.restore_rail();
        }
        {
            let files_for_peek = files.clone();
            workbench.set_file_peek_listener(std::sync::Arc::new(move |state| {
                files_for_peek.sync_from_terminal_peek(state);
            }));
        }

        #[cfg(feature = "automation")]
        {
            let automation_socket = if verified_agent.is_some() {
                let path = agent_mode::resolve_agent_automation_socket();
                let token = std::env::var(automation::AUTOMATION_TOKEN_ENV)
                    .ok()
                    .filter(|v| !v.is_empty());
                match automation::start_on_socket(
                    &runtime,
                    store.clone(),
                    workbench.clone(),
                    layout.clone(),
                    chat.clone(),
                    account.clone(),
                    computers.clone(),
                    updater.clone(),
                    computer.clone(),
                    shortcuts.clone(),
                    scratch.clone(),
                    inbox.clone(),
                    handoff.clone(),
                    web_surface.clone(),
                    path.clone(),
                    token,
                ) {
                    Ok(()) => Some(path),
                    Err(err) => {
                        tracing::error!(error = %err, "failed to start agent automation endpoint");
                        None
                    }
                }
            } else {
                match automation::start_from_env(
                    &runtime,
                    store.clone(),
                    workbench.clone(),
                    layout.clone(),
                    chat.clone(),
                    account.clone(),
                    computers.clone(),
                    updater.clone(),
                    computer.clone(),
                    shortcuts.clone(),
                    scratch.clone(),
                    inbox.clone(),
                    handoff.clone(),
                    web_surface.clone(),
                ) {
                    Ok(path) => path,
                    Err(err) => {
                        tracing::error!(error = %err, "failed to start automation endpoint");
                        None
                    }
                }
            };

            if let Some(verified) = verified_agent {
                let sock =
                    automation_socket.unwrap_or_else(agent_mode::resolve_agent_automation_socket);
                agent_mode::spawn_agent_link_and_announce(
                    &runtime,
                    workbench.clone(),
                    account.clone(),
                    verified,
                    sock,
                );
            }
        }
        #[cfg(not(feature = "automation"))]
        if let Some(verified) = verified_agent {
            let sock = agent_mode::resolve_agent_automation_socket();
            agent_mode::spawn_agent_link_and_announce(
                &runtime,
                workbench.clone(),
                account.clone(),
                verified,
                sock,
            );
        }

        Ok(CompositionRoot {
            runtime,
            store,
            add_phone: add_phone::PhonePairing::new(account.clone(), workbench.clone()),
            workbench,
            layout,
            chat,
            account,
            computers,
            updater,
            computer,
            shortcuts,
            scratch,
            sidebar_chrome,
            explainer_ready,
            live_previews,
            inbox,
            handoff,
            web_surface,
            projection,
            files,
        })
    });
    match entry {
        Ok(root) => Ok(root),
        Err(err) => Err(ShellError::RuntimeInit(err.to_string())),
    }
}

/// Whether somebody uses Sigo: its open windows (the workbench, Settings and Live Previews) and
/// the system idle time. Platforms without an idle source always read as active.
fn desktop_attendance(
    workbench: &WorkbenchManager,
    shortcuts: &ShortcutsController,
    live_previews: &LivePreviewController,
) -> Attendance {
    let live_previews = live_previews.clone();
    let demand = workbench.window_demand();
    let shortcuts = shortcuts.clone();
    Attendance {
        open_windows: Box::new(move || {
            usize::from(demand.is_open())
                + usize::from(shortcuts.snapshot().settings_open)
                + live_previews.snapshot().windows.len()
        }),
        idle: Box::new(|| {
            #[cfg(target_os = "macos")]
            let seconds = appkit::idle::system_idle_seconds();
            #[cfg(not(target_os = "macos"))]
            let seconds = 0.0;
            std::time::Duration::try_from_secs_f64(seconds).unwrap_or_default()
        }),
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn workbench_handles() -> Result<(tokio::runtime::Handle, WorkbenchManager), ShellError>
{
    let active = root()?;
    Ok((active.runtime.handle(), active.workbench.clone()))
}

#[cfg(target_os = "macos")]
pub(crate) fn layout_handles() -> Result<(RuntimeSpawner, LayoutController), ShellError> {
    let active = root()?;
    Ok((active.runtime.spawner(), active.layout.clone()))
}

#[cfg(feature = "automation")]
pub(crate) fn sidebar_chrome() -> Result<SidebarChromeController, ShellError> {
    Ok(root()?.sidebar_chrome.clone())
}

/// The Files rail and `FilePeek` slices as the window shows them.
#[cfg(feature = "automation")]
pub(crate) fn files_snapshot() -> Result<serde_json::Value, ShellError> {
    let files = &root()?.files;
    Ok(serde_json::json!({ "rail": files.files_rail(), "peek": files.file_peek() }))
}

#[cfg(target_os = "macos")]
pub(crate) fn shortcuts_handle() -> Result<ShortcutsController, ShellError> {
    Ok(root()?.shortcuts.clone())
}

#[cfg(target_os = "macos")]
pub(crate) fn web_surface_handles() -> Result<(RuntimeSpawner, WebSurfaceController), ShellError> {
    let active = root()?;
    Ok((active.runtime.spawner(), active.web_surface.clone()))
}

/// Creates an equality-checked NSH `signal<T: PartialEq>` backed by a Tokio `watch::Receiver`.
///
/// Uses `sig.set(next)` instead of `global::<T>()` or `update()` so identical snapshots emit zero
/// QuickJS notifications (ADR-0087, SIGO-1104).
fn watch_signal<T>(initial: T, mut rx: tokio::sync::watch::Receiver<T>) -> Signal<T>
where
    T: Clone + PartialEq + Send + Sync + 'static,
{
    let sig = signal(initial);
    drop(spawn(async move {
        while rx.changed().await.is_ok() {
            let next = rx.borrow_and_update().clone();
            sig.set(next);
        }
    }));
    sig
}

/// Starts the process-wide OS deep-link and quit lifecycle listeners on the NSH engine thread.
fn ensure_lifecycle_bridge(store: &ShellStore) {
    if LIFECYCLE_BRIDGE_STARTED.swap(true, Ordering::AcqRel) {
        return;
    }
    let mut quit_rx = store.subscribe_quit();
    drop(spawn(async move {
        loop {
            let url = next_url_scheme_open().await;
            let Ok(active_root) = root() else {
                continue;
            };
            let layout = active_root.layout.clone();
            let computers = active_root.computers.clone();
            let web_surface = active_root.web_surface.clone();
            active_root.runtime.spawn_tracked(async move {
                match handle_workbench_deep_link(&url, &layout, &computers, &web_surface).await {
                    Ok(outcome) => {
                        tracing::info!(
                            workbench_handled = outcome.handled,
                            "dispatched OS deep link"
                        );
                    }
                    Err(err) => {
                        tracing::warn!(error = %err, "failed to dispatch OS deep link");
                    }
                }
            });
        }
    }));
    drop(spawn(async move {
        if *quit_rx.borrow_and_update() {
            if let Ok(active_root) = root() {
                active_root.runtime.request_shutdown();
            }
            nsh_core::element::desktop::quit();
            return;
        }
        while quit_rx.changed().await.is_ok() {
            if *quit_rx.borrow_and_update() {
                if let Ok(active_root) = root() {
                    active_root.chat.shutdown();
                    let layout = active_root.layout.clone();
                    let computers = active_root.computers.clone();
                    let workbench = active_root.workbench.clone();
                    let _ = active_root
                        .runtime
                        .run_tracked(async move {
                            layout.shutdown_async().await;
                            computers.shutdown_async().await;
                            workbench.shutdown_async().await;
                        })
                        .await;
                    #[cfg(target_os = "macos")]
                    appkit::shutdown();
                    active_root.runtime.request_shutdown();
                }
                nsh_core::element::desktop::quit();
                break;
            }
        }
    }));
}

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

/// Native desktop shell bridge exposed to TSX via `import { SigoShell } from "sigo-native"`.
#[module]
pub struct SigoShell;

#[module]
impl SigoShell {
    /// Returns a read-only reactive signal of the desktop shell view-model snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<ShellSnapshot> {
        match root() {
            Ok(active) => {
                ensure_lifecycle_bridge(&active.store);
                let initial = active.store.snapshot().unwrap_or_default();
                watch_signal(initial, active.store.subscribe_snapshots())
            }
            Err(_) => signal(ShellSnapshot::default()),
        }
    }

    /// Dispatches a JSON-encoded typed `ShellIntent` and returns the updated view-model snapshot.
    pub async fn dispatch(intent_json: String) -> Result<ShellSnapshot, ShellError> {
        let active = root()?;
        let intent: ShellIntent = serde_json::from_str(&intent_json)
            .map_err(|err| ShellError::InvalidIntent(err.to_string()))?;
        let workbench = active.workbench.clone();
        let updated = active
            .runtime
            .run_tracked(async move { workbench.dispatch_intent_async(intent).await })
            .await??;
        Ok(updated)
    }

    /// Increments the reactive demo counter and returns the updated view-model snapshot.
    pub fn increment(_cx: &mut ModuleCx) -> Result<ShellSnapshot, ShellError> {
        let active = root()?;
        let updated = active.store.dispatch(ShellIntent::IncrementCounter)?;
        Ok(updated)
    }

    /// Reports whether the owned Tokio runtime is initialized and ready.
    pub fn runtime_ready() -> bool {
        root().is_ok()
    }

    /// Whether macOS is asked to Reduce transparency. Windows then dim, never blur (Decision 0167).
    pub fn reduce_transparency() -> bool {
        #[cfg(target_os = "macos")]
        {
            appkit::reduce_transparency()
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }

    /// Asks for files or folders and returns their paths, empty when the person cancels.
    #[cfg_attr(
        not(target_os = "macos"),
        expect(
            clippy::unused_async,
            clippy::unused_async_trait_impl,
            reason = "awaits the AppKit open panel on macOS; other platforms build a stub"
        )
    )]
    pub async fn choose_paths() -> Vec<String> {
        #[cfg(target_os = "macos")]
        {
            appkit::open_panel::choose_paths().await
        }
        #[cfg(not(target_os = "macos"))]
        {
            Vec::new()
        }
    }

    /// Reports whether the test-only automation seam feature is compiled into this binary.
    pub fn automation_enabled() -> bool {
        cfg!(feature = "automation")
    }
}

/// Native popup menu automation probe bridge exposed to TSX via `import { SigoMenuProbe } from "sigo-native"`.
#[module]
pub struct SigoMenuProbe;

#[module]
impl SigoMenuProbe {
    /// Returns the reactive pending selection request signal driven by `test.menu.select`.
    pub fn pending_selection(_cx: &mut ModuleCx) -> Signal<MenuSelectionRequest> {
        let probe = menu_probe::shared();
        let sig = signal(probe.pending_selection());
        let mut rx = probe.subscribe_selection();
        drop(spawn(async move {
            while rx.changed().await.is_ok() {
                let next = rx.borrow_and_update().clone();
                sig.set(next);
            }
        }));
        sig
    }

    /// Records the most recently opened popup menu model when `automation` is enabled.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn record_popup(payload_json: String) -> Result<u64, ShellError> {
        #[cfg(feature = "automation")]
        {
            Ok(menu_probe::shared()
                .record_popup_json(&payload_json)?
                .revision)
        }
        #[cfg(not(feature = "automation"))]
        {
            let _ = payload_json;
            Ok(0)
        }
    }

    /// Records a native alert when `automation` is enabled. AppKit draws it, so no tree shows it.
    pub fn record_alert(title: String, description: String) -> Result<(), ShellError> {
        #[cfg(feature = "automation")]
        menu_probe::shared().record_alert(title, description)?;
        #[cfg(not(feature = "automation"))]
        drop((title, description));
        Ok(())
    }

    /// Marks the active popup menu closed while preserving its recorded model.
    pub fn mark_closed() -> Result<u64, ShellError> {
        #[cfg(feature = "automation")]
        {
            Ok(menu_probe::shared().mark_closed()?.revision)
        }
        #[cfg(not(feature = "automation"))]
        {
            Ok(0)
        }
    }

    /// Returns the last recorded popup menu snapshot as JSON.
    pub fn snapshot_json() -> Result<String, ShellError> {
        let snapshot = menu_probe::shared().snapshot()?;
        serde_json::to_string(&snapshot).map_err(|err| ShellError::InvalidIntent(err.to_string()))
    }

    /// Acknowledges that TSX processed the selection request for `revision`.
    pub fn ack_selection(revision: u64) -> Result<(), ShellError> {
        menu_probe::shared().ack_selection(revision)
    }
}

/// Native desktop workbench window lifecycle bridge exposed to TSX via `SigoWindow`.
///
/// `open()` publishes the single window-demand bit owned by [`WindowDemand`]; closing the last
/// window releases window-only work while the app root/tray stay alive (`ADR-0093`, `SIGO-1146`).
#[module]
pub struct SigoWindow;

#[module]
impl SigoWindow {
    /// Returns a read-only latest-value signal of workbench window demand.
    pub fn open(_cx: &mut ModuleCx) -> Signal<bool> {
        match root() {
            Ok(active) => {
                let mut rx = active.workbench.window_demand().subscribe();
                let initial = *rx.borrow_and_update();
                watch_signal(initial, rx)
            }
            Err(_) => signal(true),
        }
    }

    /// Updates the window-demand bit from the controlled `<Window open>` callback or tray reopen.
    pub fn set_open(open: bool) -> Result<WindowLifecycleSnapshot, ShellError> {
        let active = root()?;
        Ok(active.workbench.window_demand().set_open(open))
    }

    /// Returns the current window-demand lifecycle snapshot for diagnostics.
    pub fn lifecycle() -> Result<WindowLifecycleSnapshot, ShellError> {
        let active = root()?;
        Ok(active.workbench.window_demand().snapshot())
    }
}

/// Native desktop runtime measurement bridge exposed to TSX via `SigoNativeMetrics`.
#[module]
pub struct SigoNativeMetrics;

#[module]
impl SigoNativeMetrics {
    /// Records one native `Tray.set` commit and returns whether the displayed projection matched
    /// the immediately previous commit.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn record_tray_commit(signature_json: String) -> bool {
        native_metrics::shared().record_tray_commit(&signature_json)
    }

    /// Returns the current process-wide runtime metrics snapshot JSON for diagnostics/tests.
    pub fn snapshot_json() -> Result<String, ShellError> {
        native_metrics::snapshot_json()
            .map_err(|err| ShellError::InvalidIntent(format!("serialize runtime metrics: {err}")))
    }
}

/// Native desktop layout bridge exposed to TSX via `import { SigoLayout } from "sigo-native"`.
///
/// Exposes acyclic plain view-model snapshots (`LayoutShellSnapshot`) and typed layout intents
/// (`SIGO-1053`, ADR-0087).
#[module]
pub struct SigoLayout;

/// The failure code of a local file action for TSX, or `None` when macOS took the path.
fn local_file_failure(result: Result<(), LocalFileError>) -> Option<String> {
    result.err().map(|err| err.code().to_owned())
}

async fn dispatch_desktop_layout_intent(
    layout: &LayoutController,
    web_surface: &WebSurfaceController,
    intent: LayoutShellIntent,
) -> Result<LayoutShellSnapshot, ShellError> {
    use LayoutShellIntent::{
        ClosePane, CloseTab, CreateAgentTab, CreateSpace, CreateTab, EnterWorktree,
        EnterWorktreeBranch, FocusTerminal, OpenPeek, SelectSpace, SelectTab,
    };

    enum Target {
        /// Something new, which its intent also puts in front.
        Created,
        Space(String),
        Tab(String),
        Terminal(String),
        Peek(String),
    }

    if matches!(
        &intent,
        ClosePane { pane_id: None, .. } | CloseTab { tab_id: None, .. }
    ) && web_surface.close_foreground().await
    {
        return Ok(layout.snapshot());
    }
    let navigation = match &intent {
        CreateSpace { .. }
        | CreateTab { .. }
        | CreateAgentTab { .. }
        | EnterWorktree { .. }
        | EnterWorktreeBranch { .. } => Some(Target::Created),
        SelectSpace { space_id, .. } => Some(Target::Space(space_id.clone())),
        SelectTab { tab_id, .. } => Some(Target::Tab(tab_id.clone())),
        FocusTerminal { terminal_id, .. } => Some(Target::Terminal(terminal_id.clone())),
        OpenPeek { terminal_id, .. } => Some(Target::Peek(terminal_id.clone())),
        _ => None,
    }
    .map(|target| (web_surface.begin_workbench_navigation(), target));
    let updated = layout.dispatch_intent_async(intent).await?;
    if let Some((epoch, target)) = navigation {
        let selected = match target {
            Target::Created => true,
            Target::Space(id) => !id.is_empty() && updated.active_space_id == id,
            Target::Tab(id) => !id.is_empty() && updated.active_tab_id == id,
            Target::Terminal(id) => {
                !id.is_empty()
                    && updated
                        .panes
                        .iter()
                        .any(|pane| pane.focused && pane.terminal_id == id)
            }
            Target::Peek(id) => {
                !id.is_empty() && updated.peek.open && updated.peek.terminal_id == id
            }
        };
        if updated.connected && selected {
            web_surface.complete_workbench_navigation(epoch);
        }
    }
    Ok(updated)
}

#[module]
impl SigoLayout {
    /// Returns a read-only reactive signal of the desktop layout view-model snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<LayoutShellSnapshot> {
        match root() {
            Ok(active) => {
                ensure_lifecycle_bridge(&active.store);
                watch_signal(active.layout.snapshot(), active.layout.subscribe())
            }
            Err(_) => signal(LayoutShellSnapshot::default()),
        }
    }

    /// Dispatches a JSON-encoded typed `LayoutShellIntent` and returns the updated snapshot.
    pub async fn dispatch(intent_json: String) -> Result<LayoutShellSnapshot, ShellError> {
        let active = root()?;
        let intent: LayoutShellIntent = serde_json::from_str(&intent_json).map_err(|err| {
            // Callers ignore a failed dispatch, so an intent nobody handles shows up here.
            tracing::error!(error = %err, "rejected a layout intent");
            ShellError::InvalidIntent(err.to_string())
        })?;
        let layout = active.layout.clone();
        let web_surface = active.web_surface.clone();
        let updated = active
            .runtime
            .run_tracked(async move {
                dispatch_desktop_layout_intent(&layout, &web_surface, intent).await
            })
            .await??;
        Ok(updated)
    }

    /// Synchronously resolves a pane drag drop zone with 8px hysteresis via `sigo-layout-machine`
    /// (`SIGO-1110`, Decision 0082).
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn resolve_drop_zone(query_json: String) -> String {
        let Ok(query) = serde_json::from_str::<sigo_layout_client::PaneDropQuery>(&query_json)
        else {
            return String::from("null");
        };
        let resolved = sigo_layout_client::resolve_pane_drop_zone(
            &query.geometry,
            &query.source_pane_id,
            query.root_child_count,
            query.x,
            query.y,
            query.previous.as_ref(),
        );
        serde_json::to_string(&resolved).unwrap_or_else(|_| String::from("null"))
    }

    /// Queries coding-agent CLI installation availability on the connected local core (`DP-063`).
    pub async fn agent_availability() -> Result<AgentAvailabilityVm, ShellError> {
        let active = root()?;
        let layout = active.layout.clone();
        let availability = active
            .runtime
            .run_tracked(async move { layout.agent_availability().await })
            .await??;
        Ok(availability)
    }

    /// Reads what removing the worktree of a Space would mean. Changes nothing.
    pub async fn worktree_state(
        environment_id: String,
        core_id: String,
        space_id: String,
    ) -> Result<WorktreeStateVm, ShellError> {
        let active = root()?;
        let layout = active.layout.clone();
        let target = LayoutTarget {
            environment_id,
            core_id,
        };
        active
            .runtime
            .run_tracked(async move { layout.worktree_state(target, space_id).await })
            .await?
    }

    /// Deletes the worktree of a Space and closes the Space. Its branch stays.
    pub async fn remove_worktree(
        environment_id: String,
        core_id: String,
        space_id: String,
        discard_changes: bool,
    ) -> Result<(), ShellError> {
        let active = root()?;
        let layout = active.layout.clone();
        let target = LayoutTarget {
            environment_id,
            core_id,
        };
        active
            .runtime
            .run_tracked(async move {
                layout
                    .remove_worktree(target, space_id, discard_changes)
                    .await
            })
            .await?
    }
}

/// Shared Add phone controller for the workbench and Settings.
#[module]
pub struct SigoAddPhone;

#[module]
impl SigoAddPhone {
    /// Observe the shared attempt and render its current state.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<add_phone::PhonePairingSnapshot> {
        match root() {
            Ok(active) => {
                let receiver = active.add_phone.subscribe();
                let initial = receiver.borrow().clone();
                watch_signal(initial, receiver)
            }
            Err(_) => signal(add_phone::PhonePairingSnapshot::HostUnavailable),
        }
    }

    /// Attach an Add phone view.
    pub fn open(_cx: &mut ModuleCx) {
        if let Ok(active) = root() {
            active.add_phone.open(&active.runtime);
        }
    }

    /// Detach an Add phone view and cancel the attempt when the last view closes.
    pub fn close(_cx: &mut ModuleCx) {
        if let Ok(active) = root() {
            active.add_phone.close();
        }
    }

    /// Recheck the Account and Computer prerequisites.
    pub fn refresh(_cx: &mut ModuleCx) {
        if let Ok(active) = root() {
            active.add_phone.refresh(&active.runtime);
        }
    }

    /// Retry the same attempt against this Computer's Access authority.
    pub fn retry_status(_cx: &mut ModuleCx) {
        if let Ok(active) = root() {
            active.add_phone.retry_status();
        }
    }

    /// Open the Account browser flow and report a browser launch failure to Add phone.
    pub async fn sign_in(reopen: bool) -> Result<(), ShellError> {
        let active = root()?;
        let account = active.account.clone();
        active
            .runtime
            .run_tracked(async move {
                if reopen {
                    account.open_browser_again().await
                } else {
                    account.begin_sign_in().await
                }
                .map(|_| ())
            })
            .await?
    }

    /// Link this Computer to the signed-in Account.
    pub fn link_computer(_cx: &mut ModuleCx) {
        if let Ok(active) = root() {
            active.add_phone.link(&active.runtime);
        }
    }

    /// Approves the exact request displayed by Add phone.
    pub async fn approve_phone(
        device_id: String,
        code: String,
        expires_at_ms: i64,
    ) -> Result<bool, ShellError> {
        let active = root()?;
        let pairing = active.add_phone.clone();
        active
            .runtime
            .run_tracked(async move { pairing.approve(device_id, code, expires_at_ms).await })
            .await
    }

    /// Create a code for the confirmed Account and Computer.
    pub fn create_code(_cx: &mut ModuleCx) {
        if let Ok(active) = root() {
            active.add_phone.create(&active.runtime);
        }
    }
}

/// Native desktop account bridge exposed to TSX via `import { SigoAccount } from "sigo-native"`.
///
/// Exposes only acyclic, secret-free snapshots and typed intent dispatchers (never bearer tokens
/// or Account JWTs).
#[module]
pub struct SigoAccount;

#[module]
impl SigoAccount {
    /// Returns a read-only reactive signal of the desktop account view-model snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<AccountSnapshot> {
        match root() {
            Ok(active) => {
                ensure_lifecycle_bridge(&active.store);
                watch_signal(active.account.snapshot(), active.account.subscribe())
            }
            Err(_) => signal(AccountSnapshot::default()),
        }
    }

    /// Starts system-browser sign-in on the selected Service.
    pub fn sign_in(_cx: &mut ModuleCx) -> Result<AccountSnapshot, ShellError> {
        let active = root()?;
        let account = active.account.clone();
        active.runtime.spawn_tracked(async move {
            if let Err(err) = account.begin_sign_in().await {
                tracing::warn!(error = %err, "Desktop sign-in initiation failed");
            }
        });
        Ok(active.account.snapshot())
    }

    /// Reopens the exact pending system-browser sign-in URL.
    pub fn open_browser_again(_cx: &mut ModuleCx) -> Result<AccountSnapshot, ShellError> {
        let active = root()?;
        let account = active.account.clone();
        active.runtime.spawn_tracked(async move {
            if let Err(err) = account.open_browser_again().await {
                tracing::warn!(error = %err, "failed to reopen sign-in browser URL");
            }
        });
        Ok(active.account.snapshot())
    }

    /// Cancels an in-progress browser sign-in and returns to signed-out state.
    pub fn cancel_sign_in(_cx: &mut ModuleCx) -> Result<AccountSnapshot, ShellError> {
        let active = root()?;
        let account = active.account.clone();
        active.runtime.spawn_tracked(async move {
            let _ = account.cancel_sign_in().await;
        });
        Ok(active.account.snapshot())
    }

    /// Signs out, wipes Keychain credentials, and notifies listeners.
    pub fn sign_out(_cx: &mut ModuleCx) -> Result<AccountSnapshot, ShellError> {
        let active = root()?;
        let account = active.account.clone();
        active.runtime.spawn_tracked(async move {
            if let Err(err) = account.sign_out("user_action").await {
                tracing::warn!(error = %err, "desktop sign-out failed");
            }
        });
        Ok(active.account.snapshot())
    }

    /// Clears the notice about computers the last sign-out could not reach.
    pub fn dismiss_unreached_computers(_cx: &mut ModuleCx) -> Result<(), ShellError> {
        let active = root()?;
        let account = active.account.clone();
        active.runtime.spawn_tracked(async move {
            let _ = account.dismiss_unreached_computers().await;
        });
        Ok(())
    }

    /// Resolves the active native sensitive-action confirmation dialog.
    pub fn resolve_confirmation(
        id: u64,
        confirmed: bool,
        _cx: &mut ModuleCx,
    ) -> Result<AccountSnapshot, ShellError> {
        let active = root()?;
        let _ = active.account.resolve_confirmation(Some(id), confirmed)?;
        let updated = active.account.snapshot();
        Ok(updated)
    }

    /// Probes and switches to a self-hosted Service origin live without restart (`DP-047`).
    pub async fn switch_service_origin(address: String) -> Result<AccountSnapshot, ShellError> {
        let active = root()?;
        let account = active.account.clone();
        let updated = active
            .runtime
            .run_tracked(async move { account.switch_service_origin(&address).await })
            .await??;
        Ok(updated)
    }

    /// Deletes `service-origin.json` and restores the official Service origin live (`DP-047`).
    pub async fn restore_official_server() -> Result<AccountSnapshot, ShellError> {
        let active = root()?;
        let account = active.account.clone();
        let updated = active
            .runtime
            .run_tracked(async move { account.use_official_service().await })
            .await??;
        Ok(updated)
    }

    /// Clears any inline self-host server validation alert (`DP-047`).
    pub fn clear_service_switch_error(_cx: &mut ModuleCx) -> Result<AccountSnapshot, ShellError> {
        let active = root()?;
        let updated = active.account.clear_service_switch_error();
        Ok(updated)
    }

    /// Approves or declines a pending device pairing code via native confirmation (`DP-048`, SIGO-1119).
    pub async fn approve_device_code(
        user_code: String,
        approve: bool,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let account = active.account.clone();
        let value = active
            .runtime
            .run_tracked(async move {
                account
                    .execute_sensitive_action(account::SensitiveActionRequest::ApproveDeviceCode {
                        user_code,
                        approve,
                    })
                    .await
            })
            .await??;
        serde_json::to_string(&value).map_err(|err| {
            ShellError::InvalidIntent(format!("serialize device-code response: {err}"))
        })
    }

    /// Initiates native-confirmed account deletion using Keychain credentials (SIGO-1119).
    pub async fn delete_account() -> Result<String, ShellError> {
        let active = root()?;
        let account = active.account.clone();
        let value = active
            .runtime
            .run_tracked(async move {
                account
                    .execute_sensitive_action(account::SensitiveActionRequest::DeleteAccount)
                    .await
            })
            .await??;
        serde_json::to_string(&value).map_err(|err| {
            ShellError::InvalidIntent(format!("serialize delete-account response: {err}"))
        })
    }

    /// Fetches the zero-wake Cloud computer usage summary (`GET /v1/cloud/usage`, SIGO-1120).
    pub async fn fetch_cloud_usage() -> Result<String, ShellError> {
        let active = root()?;
        let account = active.account.clone();
        let summary = active
            .runtime
            .run_tracked(async move { account.fetch_cloud_usage().await })
            .await??;
        serde_json::to_string(&summary)
            .map_err(|err| ShellError::InvalidIntent(format!("serialize cloud usage: {err}")))
    }

    /// Lists personal access token metadata for the signed-in account (SIGO-1120).
    /// Never returns plaintext tokens.
    pub async fn list_personal_access_tokens() -> Result<String, ShellError> {
        let active = root()?;
        let account = active.account.clone();
        let tokens = active
            .runtime
            .run_tracked(async move { account.list_personal_access_tokens().await })
            .await??;
        serde_json::to_string(&tokens)
            .map_err(|err| ShellError::InvalidIntent(format!("serialize PAT list: {err}")))
    }

    /// Creates a personal access token through the native confirmation broker (SIGO-1120).
    /// `expires_in_days <= 0` means no expiry. The plaintext token is returned once directly
    /// and never written to any view-model slice, snapshot, or log.
    pub async fn create_personal_access_token(
        name: String,
        expires_in_days: i32,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let account = active.account.clone();
        let days = u32::try_from(expires_in_days).ok().filter(|days| *days > 0);
        let value = active
            .runtime
            .run_tracked(async move {
                account
                    .execute_sensitive_action(
                        account::SensitiveActionRequest::CreatePersonalAccessToken {
                            name,
                            expires_in_days: days,
                        },
                    )
                    .await
            })
            .await??;
        serde_json::to_string(&value)
            .map_err(|err| ShellError::InvalidIntent(format!("serialize created PAT: {err}")))
    }

    /// Revokes an active personal access token or deletes an expired one (SIGO-1120).
    pub async fn revoke_personal_access_token(id: String) -> Result<String, ShellError> {
        let active = root()?;
        let account = active.account.clone();
        active
            .runtime
            .run_tracked(async move { account.revoke_personal_access_token(&id).await })
            .await??;
        Ok(r#"{"revoked":true}"#.to_owned())
    }
}

/// Native `ModelAccessService` bridge exposed to TSX via `import { SigoModels } from "sigo-native"`
/// (SIGO-1120). API keys are wrapped in `SecretString` immediately and never stored in any
/// view-model slice, log, or automation snapshot.
#[module]
pub struct SigoModels;

#[module]
impl SigoModels {
    pub async fn get_overview(
        environment_id: String,
        bot_id: String,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        let res = active
            .runtime
            .run_tracked(
                async move { models::get_overview(&computers, &environment_id, &bot_id).await },
            )
            .await??;
        serde_json::to_string(&res)
            .map_err(|err| ShellError::InvalidIntent(format!("serialize model overview: {err}")))
    }

    pub async fn detect_cli_agents(environment_id: String) -> Result<String, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        let res = active
            .runtime
            .run_tracked(
                async move { models::detect_cli_agents(&computers, &environment_id).await },
            )
            .await??;
        serde_json::to_string(&res)
            .map_err(|err| ShellError::InvalidIntent(format!("serialize CLI agents: {err}")))
    }

    pub async fn update_slots(
        environment_id: String,
        bot_id: String,
        brain_json: String,
        routine_cheap_json: String,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        let res = active
            .runtime
            .run_tracked(async move {
                models::update_slots(
                    &computers,
                    &environment_id,
                    &bot_id,
                    &brain_json,
                    &routine_cheap_json,
                )
                .await
            })
            .await??;
        serde_json::to_string(&res)
            .map_err(|err| ShellError::InvalidIntent(format!("serialize updated slots: {err}")))
    }

    pub async fn connect_credential(
        environment_id: String,
        provider: String,
        api_key: String,
        model_id: String,
        bot_id: String,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        let res = active
            .runtime
            .run_tracked(async move {
                models::connect_credential(
                    &computers,
                    &environment_id,
                    &provider,
                    api_key,
                    &model_id,
                    &bot_id,
                )
                .await
            })
            .await??;
        serde_json::to_string(&res)
            .map_err(|err| ShellError::InvalidIntent(format!("serialize connect cred: {err}")))
    }

    pub async fn connect_custom_endpoint(
        environment_id: String,
        base_url: String,
        protocol: String,
        api_key: String,
        model_id: String,
        bot_id: String,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        let res = active
            .runtime
            .run_tracked(async move {
                models::connect_custom_endpoint(
                    &computers,
                    &environment_id,
                    &base_url,
                    &protocol,
                    api_key,
                    &model_id,
                    &bot_id,
                )
                .await
            })
            .await??;
        serde_json::to_string(&res)
            .map_err(|err| ShellError::InvalidIntent(format!("serialize custom endpoint: {err}")))
    }

    pub async fn replace_credential(
        environment_id: String,
        credential_id: String,
        api_key: String,
        model_id: String,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        let res = active
            .runtime
            .run_tracked(async move {
                models::replace_credential(
                    &computers,
                    &environment_id,
                    &credential_id,
                    api_key,
                    &model_id,
                )
                .await
            })
            .await??;
        serde_json::to_string(&res)
            .map_err(|err| ShellError::InvalidIntent(format!("serialize replace cred: {err}")))
    }

    pub async fn recheck_credential(
        environment_id: String,
        credential_id: String,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        let res = active
            .runtime
            .run_tracked(async move {
                models::recheck_credential(&computers, &environment_id, &credential_id).await
            })
            .await??;
        serde_json::to_string(&res)
            .map_err(|err| ShellError::InvalidIntent(format!("serialize recheck cred: {err}")))
    }

    pub async fn disconnect_credential(
        environment_id: String,
        credential_id: String,
        replacement_json: String,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        let res = active
            .runtime
            .run_tracked(async move {
                models::disconnect_credential(
                    &computers,
                    &environment_id,
                    &credential_id,
                    &replacement_json,
                )
                .await
            })
            .await??;
        serde_json::to_string(&res)
            .map_err(|err| ShellError::InvalidIntent(format!("serialize disconnect cred: {err}")))
    }

    pub async fn get_credential_balance(
        environment_id: String,
        credential_id: String,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        let res = active
            .runtime
            .run_tracked(async move {
                models::get_credential_balance(&computers, &environment_id, &credential_id).await
            })
            .await??;
        serde_json::to_string(&res)
            .map_err(|err| ShellError::InvalidIntent(format!("serialize balance: {err}")))
    }

    pub async fn discover_custom_models(
        environment_id: String,
        base_url: String,
        protocol: String,
        api_key: String,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        let res = active
            .runtime
            .run_tracked(async move {
                models::discover_custom_models(
                    &computers,
                    &environment_id,
                    &base_url,
                    &protocol,
                    api_key,
                )
                .await
            })
            .await??;
        serde_json::to_string(&res)
            .map_err(|err| ShellError::InvalidIntent(format!("serialize custom models: {err}")))
    }

    pub async fn get_quota(environment_id: String) -> Result<String, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        let res = active
            .runtime
            .run_tracked(async move { models::get_quota(&computers, &environment_id).await })
            .await??;
        serde_json::to_string(&res)
            .map_err(|err| ShellError::InvalidIntent(format!("serialize quota: {err}")))
    }

    pub async fn start_coding_plan_sign_in(
        environment_id: String,
        coding_plan: String,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        let res = active
            .runtime
            .run_tracked(async move {
                models::start_coding_plan_sign_in(&computers, &environment_id, &coding_plan).await
            })
            .await??;
        serde_json::to_string(&res)
            .map_err(|err| ShellError::InvalidIntent(format!("serialize coding plan login: {err}")))
    }
}

/// Native multi-computer bridge exposed to TSX via `import { SigoComputers } from "sigo-native"`.
#[module]
pub struct SigoComputers;

#[module]
impl SigoComputers {
    /// Returns a read-only reactive signal of the multi-computer view-model snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<ComputersSnapshot> {
        match root() {
            Ok(active) => {
                ensure_lifecycle_bridge(&active.store);
                watch_signal(active.computers.snapshot(), active.computers.subscribe())
            }
            Err(_) => signal(ComputersSnapshot::default()),
        }
    }

    /// Triggers an asynchronous refresh of `My computers` and remote Relay connections.
    pub fn refresh(_cx: &mut ModuleCx) -> Result<ComputersSnapshot, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        active.runtime.spawn_tracked(async move {
            if let Err(err) = computers.refresh_computers().await {
                tracing::debug!(error = %err, "computers refresh deferred");
            }
        });
        Ok(active.computers.snapshot())
    }

    /// Retries a refused or offline remote computer (`DP-032`).
    pub fn retry_computer(
        environment_id: String,
        _cx: &mut ModuleCx,
    ) -> Result<ComputersSnapshot, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        active.runtime.spawn_tracked(async move {
            if let Err(err) = computers.retry_computer(&environment_id).await {
                tracing::debug!(error = %err, "retry computer failed");
            }
        });
        Ok(active.computers.snapshot())
    }

    /// Gives this computer its place in the Account. `replaces` is the `conflict.otherGeneration`
    /// that the person agreed to replace.
    pub async fn take_account_place(replaces: String) -> Result<TakePlaceResult, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        active
            .runtime
            .run_tracked(async move { computers.take_account_place(&replaces).await })
            .await
    }

    /// Opens the confirmation prompt to remove an offline non-self computer (`DP-045`).
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn request_remove_computer(
        environment_id: String,
        _cx: &mut ModuleCx,
    ) -> Result<ComputersSnapshot, ShellError> {
        let active = root()?;
        let updated = active.computers.request_remove_computer(&environment_id)?;
        Ok(updated)
    }

    /// Cancels a pending offline computer removal prompt.
    pub fn cancel_remove_computer(_cx: &mut ModuleCx) -> Result<ComputersSnapshot, ShellError> {
        let active = root()?;
        let updated = active.computers.cancel_remove_computer();
        Ok(updated)
    }

    /// Confirms removal of an offline computer from `My computers` (`DP-045`).
    pub fn confirm_remove_computer(
        environment_id: String,
        _cx: &mut ModuleCx,
    ) -> Result<ComputersSnapshot, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        active.runtime.spawn_tracked(async move {
            let expected = (!environment_id.trim().is_empty()).then_some(environment_id.as_str());
            if let Err(err) = computers.confirm_remove_computer(expected).await {
                tracing::warn!(error = %err, "confirm remove computer failed");
            }
        });
        Ok(active.computers.snapshot())
    }

    /// Dials a machine of a computer again. Rejects with the reason when it stays away.
    pub async fn reconnect_machine(
        environment_id: String,
        machine_id: String,
    ) -> Result<(), ShellError> {
        let active = root()?;
        let layout = active.layout.clone();
        active
            .runtime
            .run_tracked(async move {
                let computer = layout.reachable_computer(&environment_id).await?;
                computer
                    .env
                    .reconnect_machine(&environment_id, &machine_id)
                    .await
                    .map_err(|error| ShellError::from_environment(&computer.name, error))
            })
            .await?
    }

    /// Forgets a machine of a computer. Its programs keep running there.
    pub async fn remove_machine(
        environment_id: String,
        machine_id: String,
    ) -> Result<(), ShellError> {
        let active = root()?;
        let layout = active.layout.clone();
        active
            .runtime
            .run_tracked(async move {
                let computer = layout.reachable_computer(&environment_id).await?;
                computer
                    .env
                    .remove_machine(&environment_id, &machine_id)
                    .await
                    .map_err(|error| ShellError::from_environment(&computer.name, error))
            })
            .await?
    }

    /// Navigates back in cross-computer history (`DP-036`).
    pub fn history_back(_cx: &mut ModuleCx) -> Result<ComputersSnapshot, ShellError> {
        let active = root()?;
        let updated = active.computers.history_back()?;
        Ok(updated)
    }

    /// Navigates forward in cross-computer history (`DP-036`).
    pub fn history_forward(_cx: &mut ModuleCx) -> Result<ComputersSnapshot, ShellError> {
        let active = root()?;
        let updated = active.computers.history_forward()?;
        Ok(updated)
    }
}

/// Native desktop updater bridge exposed to TSX via `import { SigoUpdater } from "sigo-native"`.
#[module]
pub struct SigoUpdater;

#[module]
impl SigoUpdater {
    /// Returns a read-only reactive signal of the desktop updater view-model snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<UpdaterSnapshot> {
        match root() {
            Ok(active) => {
                ensure_lifecycle_bridge(&active.store);
                let initial = active.updater.snapshot().unwrap_or_default();
                watch_signal(initial, active.updater.subscribe_snapshots())
            }
            Err(_) => signal(UpdaterSnapshot::default()),
        }
    }

    /// Checks the signed R2 feed and minimum-version policy (`manual = true` surfaces redacted errors).
    pub fn check_for_updates(
        manual: bool,
        _cx: &mut ModuleCx,
    ) -> Result<UpdaterSnapshot, UpdaterError> {
        let active = root().map_err(|_| UpdaterError::StatePoisoned)?;
        let updated = active.updater.spawn_check(&active.runtime, manual)?;
        Ok(updated)
    }

    /// Downloads and verifies the available complete-app archive.
    pub fn download_update(_cx: &mut ModuleCx) -> Result<UpdaterSnapshot, UpdaterError> {
        let active = root().map_err(|_| UpdaterError::StatePoisoned)?;
        let updated = active.updater.spawn_download(&active.runtime)?;
        Ok(updated)
    }

    /// Checks for an update and downloads it for startup recovery.
    pub fn check_and_download(_cx: &mut ModuleCx) -> Result<UpdaterSnapshot, UpdaterError> {
        let active = root().map_err(|_| UpdaterError::StatePoisoned)?;
        active.updater.spawn_check_and_download(&active.runtime)
    }

    /// Persists the `0600` handoff receipt, applies the verified update, and restarts Sigo.
    pub fn install_and_restart(_cx: &mut ModuleCx) -> Result<UpdaterSnapshot, UpdaterError> {
        let active = root().map_err(|_| UpdaterError::StatePoisoned)?;
        let updated = active.updater.install_and_restart(false)?;
        Ok(updated)
    }

    /// Persists dismissal of the current optional update prompt (`0600` preferences).
    pub fn dismiss_update_prompt(_cx: &mut ModuleCx) -> Result<UpdaterSnapshot, UpdaterError> {
        let active = root().map_err(|_| UpdaterError::StatePoisoned)?;
        let updated = active.updater.dismiss_update_prompt()?;
        Ok(updated)
    }

    /// Updates and persists the automatic update check/download preference (`0600` preferences).
    pub fn set_auto_check_preference(
        enabled: bool,
        _cx: &mut ModuleCx,
    ) -> Result<UpdaterSnapshot, UpdaterError> {
        let active = root().map_err(|_| UpdaterError::StatePoisoned)?;
        let updated = active.updater.set_auto_check_preference(enabled)?;
        Ok(updated)
    }

    /// Opens the validated release notes URL in the system browser.
    pub fn open_release_notes(_cx: &mut ModuleCx) -> Result<UpdaterSnapshot, UpdaterError> {
        let active = root().map_err(|_| UpdaterError::StatePoisoned)?;
        active.updater.open_release_notes()
    }

    /// Opens the validated manual download URL in the system browser.
    pub fn open_download_url(_cx: &mut ModuleCx) -> Result<UpdaterSnapshot, UpdaterError> {
        let active = root().map_err(|_| UpdaterError::StatePoisoned)?;
        active.updater.open_download_url()
    }

    /// Reports the route, Tab and window placement that an update restart brings back.
    pub fn record_window_context(
        route: String,
        active_tab: String,
        window_bounds: WindowBounds,
    ) -> Result<(), UpdaterError> {
        let active = root().map_err(|_| UpdaterError::StatePoisoned)?;
        active
            .updater
            .record_window_context(route, active_tab, Some(window_bounds))
    }

    /// Returns what the update restart that led to this launch asked to bring back.
    pub fn restored_handoff() -> Result<Option<UpdateHandoffReceipt>, UpdaterError> {
        let active = root().map_err(|_| UpdaterError::StatePoisoned)?;
        active.updater.restored_handoff()
    }

    /// Dismisses the one-time "Updated to `<version>`" completion banner.
    pub fn clear_update_complete(_cx: &mut ModuleCx) -> Result<UpdaterSnapshot, UpdaterError> {
        let active = root().map_err(|_| UpdaterError::StatePoisoned)?;
        let updated = active.updater.clear_update_complete()?;
        Ok(updated)
    }
}

/// Native desktop `This computer` bridge exposed to TSX via `import { SigoComputer } from "sigo-native"`.
#[module]
pub struct SigoComputer;

#[module]
impl SigoComputer {
    /// Returns a read-only reactive signal of the managed Host daemon & core-health snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<ComputerSnapshot> {
        match root() {
            Ok(active) => {
                ensure_lifecycle_bridge(&active.store);
                watch_signal(active.computer.snapshot(), active.computer.subscribe())
            }
            Err(_) => signal(ComputerSnapshot::default()),
        }
    }

    /// Refreshes the current local service diagnostics when opening This computer.
    pub fn refresh(_cx: &mut ModuleCx) -> Result<ComputerSnapshot, ShellError> {
        let active = root()?;
        let computer = active.computer.clone();
        active.runtime.spawn_tracked(async move {
            let _ = computer.sync_from_environment().await;
        });
        Ok(active.computer.snapshot())
    }

    /// Retries connecting to the local Host daemon and `herdr-core` immediately.
    pub fn retry(_cx: &mut ModuleCx) -> Result<ComputerSnapshot, ShellError> {
        let active = root()?;
        let computer = active.computer.clone();
        active.runtime.spawn_tracked(async move {
            let _ = computer.retry_connection().await;
        });
        Ok(active.computer.snapshot())
    }

    /// Stops the local Host daemon and transitions `This computer` offline (`DP-007`).
    pub fn go_offline(_cx: &mut ModuleCx) -> Result<ComputerSnapshot, ShellError> {
        let active = root()?;
        let computer = active.computer.clone();
        active.runtime.spawn_tracked(async move {
            let _ = computer.go_offline().await;
        });
        Ok(active.computer.snapshot())
    }

    /// Starts/reconnects the local Host daemon (`DP-007`).
    pub fn go_online(_cx: &mut ModuleCx) -> Result<ComputerSnapshot, ShellError> {
        let active = root()?;
        let computer = active.computer.clone();
        active.runtime.spawn_tracked(async move {
            let _ = computer.go_online().await;
        });
        Ok(active.computer.snapshot())
    }

    /// Updates a Desktop-managed service using the matching bundled runtime.
    pub fn update_computer(_cx: &mut ModuleCx) -> Result<ComputerSnapshot, ShellError> {
        let active = root()?;
        let computer = active.computer.clone();
        active.runtime.spawn_tracked(async move {
            let _ = computer.update_computer().await;
        });
        Ok(active.computer.snapshot())
    }

    /// Whether the app ships a runtime that `install_sigo_command` can install.
    pub fn can_install_sigo_command() -> bool {
        root().is_ok_and(|active| active.computer.can_install_sigo_command())
    }

    /// Installs the bundled CLI as `~/.local/bin/sigo`.
    pub async fn install_sigo_command() -> Result<InstallCommandOutcome, ShellError> {
        let active = root()?;
        let computer = active.computer.clone();
        active
            .runtime
            .run_tracked(async move { computer.install_sigo_command().await })
            .await
    }

    /// Stops the service, unregisters OS registration, and disables launch-at-login (`DP-007`).
    pub fn remove_sigo(_cx: &mut ModuleCx) -> Result<ComputerSnapshot, ShellError> {
        let active = root()?;
        let computer = active.computer.clone();
        active.runtime.spawn_tracked(async move {
            let _ = computer.remove_sigo().await;
        });
        Ok(active.computer.snapshot())
    }

    /// Toggles "Start in the background at login" explicitly (`DP-020`).
    pub async fn set_open_at_login(enabled: bool) -> Result<ComputerSnapshot, ShellError> {
        let active = root()?;
        let computer = active.computer.clone();
        active
            .runtime
            .run_tracked(async move {
                tokio::task::block_in_place(|| computer.set_login_item_manual(enabled))
            })
            .await
    }

    /// Opens Login Items in System Settings, where the user allows or removes Sigo.
    pub fn open_login_items_settings(_cx: &mut ModuleCx) -> Result<(), ShellError> {
        let computer = root()?.computer.clone();
        computer.login_item().open_system_settings();
        Ok(())
    }

    /// Switches the selected local `herdr-core` socket (`DP-010`).
    pub async fn select_core(socket: String) -> Result<ComputerSnapshot, ShellError> {
        let active = root()?;
        let computer = active.computer.clone();
        let outcome = active
            .runtime
            .run_tracked(async move { computer.select_core(&socket).await })
            .await??;
        match outcome {
            sigo_environment_client::CoreSelectOutcomeInfo::Selected => {}
            sigo_environment_client::CoreSelectOutcomeInfo::Explicit => {
                return Err(ShellError::Workbench(String::from(
                    "The core socket is configured explicitly. Change that configuration to select another core.",
                )));
            }
            sigo_environment_client::CoreSelectOutcomeInfo::NotFound => {
                return Err(ShellError::Workbench(String::from(
                    "Core socket not found. Check the path and try again.",
                )));
            }
        }
        Ok(active.computer.snapshot())
    }

    /// Reads the Host daemon's connection log, oldest entry first.
    pub async fn core_log() -> Result<Vec<CoreLogEntryVm>, ShellError> {
        let active = root()?;
        let computer = active.computer.clone();
        let entries = active
            .runtime
            .run_tracked(async move { computer.get_core_log().await })
            .await??;
        Ok(core_log::core_log_entries(entries))
    }

    /// Returns a read-only latest-value signal of the displayed tray menu projection (`DF-06`, SIGO-1143).
    pub fn tray_projection(_cx: &mut ModuleCx) -> Signal<TrayProjection> {
        match root() {
            Ok(active) => {
                ensure_lifecycle_bridge(&active.store);
                let mut rx = active.store.subscribe_tray_projection();
                let initial = rx.borrow_and_update().clone();
                watch_signal(initial, rx)
            }
            Err(_) => signal(TrayProjection::default()),
        }
    }

    /// Dispatches a tray item click (`open-sigo`, `go-offline`, `go-online`, `quit-sigo`).
    pub async fn click_tray_item(item_id: String) -> Result<(), ShellError> {
        let active = root()?;
        let computer = active.computer.clone();
        let _ = active
            .runtime
            .run_tracked(async move { computer.click_tray_item(&item_id).await })
            .await??;
        Ok(())
    }

    /// Evaluates quit confirmation policy for `Application.on("quitRequest")` (`DF-05`, SIGO-1119).
    pub async fn request_quit(force: bool) -> Result<String, ShellError> {
        let active = root()?;
        let computer = active.computer.clone();
        let auto_answered = computer.has_default_quit_answer();
        let outcome = active
            .runtime
            .run_tracked(async move { computer.request_quit(force).await })
            .await??;
        let payload = match outcome {
            QuitOutcome::Proceed {
                stop_managed_daemon,
            } => serde_json::json!({
                "proceed": true,
                "stopManagedDaemon": stop_managed_daemon,
                "needsConfirmation": false,
                "dialogId": 0,
                "message": "",
            }),
            QuitOutcome::Cancelled { dialog_id, message } => serde_json::json!({
                "proceed": false,
                "stopManagedDaemon": false,
                "needsConfirmation": !auto_answered,
                "dialogId": dialog_id,
                "message": message,
            }),
        };
        serde_json::to_string(&payload)
            .map_err(|err| ShellError::InvalidIntent(format!("serialize quit response: {err}")))
    }

    /// Resolves an interactive native `AlertDialog` quit prompt (`DF-05`, SIGO-1119).
    pub async fn resolve_quit_dialog(
        dialog_id: u64,
        confirmed: bool,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let computer = active.computer.clone();
        let outcome = active
            .runtime
            .run_tracked(async move { computer.resolve_quit_dialog(dialog_id, confirmed).await })
            .await??;
        let payload = match outcome {
            QuitOutcome::Proceed {
                stop_managed_daemon,
            } => serde_json::json!({
                "proceed": true,
                "stopManagedDaemon": stop_managed_daemon,
            }),
            QuitOutcome::Cancelled { dialog_id, message } => serde_json::json!({
                "proceed": false,
                "stopManagedDaemon": false,
                "dialogId": dialog_id,
                "message": message,
            }),
        };
        serde_json::to_string(&payload).map_err(|err| {
            ShellError::InvalidIntent(format!("serialize resolve-quit response: {err}"))
        })
    }
}

/// Native keyboard shortcuts, Command palette, and `0600` keyboard preferences bridge exposed to
/// TSX via `import { SigoShortcuts } from "sigo-native"` (`SIGO-1057`).
#[module]
pub struct SigoShortcuts;

#[module]
impl SigoShortcuts {
    /// Returns a read-only reactive signal of `ShortcutsSnapshot` (decoupled from `ShellSnapshot`).
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<ShortcutsSnapshot> {
        match root() {
            Ok(active) => {
                ensure_lifecycle_bridge(&active.store);
                watch_signal(active.shortcuts.snapshot(), active.shortcuts.subscribe())
            }
            Err(_) => signal(ShortcutsSnapshot::default()),
        }
    }

    /// Returns workbench commands pressed while a native terminal owned the keyboard.
    pub fn terminal_commands(_cx: &mut ModuleCx) -> Signal<TerminalCommandQueue> {
        match root() {
            Ok(active) => watch_signal(
                active.shortcuts.terminal_commands(),
                active.shortcuts.subscribe_terminal_commands(),
            ),
            Err(_) => signal(TerminalCommandQueue::default()),
        }
    }

    /// Drops terminal commands up to `sequence` once TSX has run them.
    pub fn ack_terminal_commands(sequence: u64) -> Result<(), ShortcutError> {
        let active = root().map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
        active.shortcuts.ack_terminal_commands(sequence);
        Ok(())
    }

    /// Validates and persists keyboard preferences JSON (`0600`).
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn save_preferences(
        preferences_json: String,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        let active = root().map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
        let updated = active.shortcuts.save_preferences(&preferences_json)?;
        Ok(updated)
    }

    /// Writes the current keyboard preferences to a path from the system's save dialog.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn export_preferences(path: String, _cx: &mut ModuleCx) -> Result<(), ShortcutError> {
        let active = root().map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
        active
            .shortcuts
            .export_preferences(std::path::Path::new(&path))
    }

    /// Resets all keyboard preferences to macOS desktop defaults (`0600`).
    pub fn reset_all(_cx: &mut ModuleCx) -> Result<ShortcutsSnapshot, ShortcutError> {
        let active = root().map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
        let updated = active.shortcuts.reset_all_preferences()?;
        Ok(updated)
    }

    /// Persists `@sigo/commands` palette memory JSON (`0600`).
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn save_palette_memory(
        memory_json: String,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        let active = root().map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
        let updated = active.shortcuts.save_palette_memory(&memory_json)?;
        Ok(updated)
    }

    /// Persists `@sigo/commands` palette favorites JSON (`0600`).
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn save_palette_favorites(
        favorites_json: String,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        let active = root().map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
        let updated = active.shortcuts.save_palette_favorites(&favorites_json)?;
        Ok(updated)
    }

    /// Synchronizes live NSH `keymap.bind(...)` registrations and native menu items from TSX.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn sync_runtime_bindings(
        payload_json: String,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        let active = root().map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
        let payload: RuntimeSyncPayload = serde_json::from_str(&payload_json)
            .map_err(|err| ShortcutError::InvalidPreferences(err.to_string()))?;
        let updated = active.shortcuts.sync_runtime_bindings(payload)?;
        Ok(updated)
    }

    /// Mirrors TSX Command palette UI state into `ShortcutsSnapshot`.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn sync_palette_state(
        update_json: String,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        let active = root().map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
        let update: PaletteStateUpdate = serde_json::from_str(&update_json)
            .map_err(|err| ShortcutError::InvalidPaletteData(err.to_string()))?;
        let updated = active.shortcuts.sync_palette_state(update);
        Ok(updated)
    }

    /// Opens or closes Keyboard Settings (`section`: `"keyboard"` or `"general"`).
    pub fn set_settings_state(
        open: bool,
        section: String,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        let active = root().map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
        let updated = active.shortcuts.set_settings_state(open, section);
        Ok(updated)
    }

    /// Syncs Shortcut Diagnostic capture field state (`DP-117`).
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn sync_diagnostic_state(
        update_json: String,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        let active = root().map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
        let update: DiagnosticStateUpdate = serde_json::from_str(&update_json)
            .map_err(|err| ShortcutError::InvalidPreferences(err.to_string()))?;
        let updated = active.shortcuts.sync_diagnostic_state(update);
        Ok(updated)
    }

    /// Opens the native Command palette (`scope`: `""`, `"commands"`, `"spaces"`).
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn open_palette(
        scope: String,
        restore_pane_id: String,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        let active = root().map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
        let updated = active.shortcuts.open_palette(&scope, restore_pane_id);
        Ok(updated)
    }

    /// Opens or closes the `DeskNewTerminal` dialog for `target_space_id` (sidebar `+`, native
    /// menu, and Command palette `New terminal`).
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn set_new_terminal_dialog_state(
        open: bool,
        target_space_id: String,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        let active = root().map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
        Ok(active
            .shortcuts
            .set_new_terminal_dialog_state(open, &target_space_id))
    }

    /// Closes the native Command palette.
    pub fn close_palette(_cx: &mut ModuleCx) -> Result<ShortcutsSnapshot, ShortcutError> {
        let active = root().map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
        let updated = active.shortcuts.close_palette();
        Ok(updated)
    }

    /// Toggles Scratch without disturbing active terminal pane PTY dimensions (`DP-107`, `DP-112`).
    #[expect(
        clippy::unused_async,
        clippy::unused_async_trait_impl,
        reason = "NSH exposes an `async` module function to TSX as a Promise; that is the binding's contract"
    )]
    pub async fn toggle_scratch() -> Result<ShortcutsSnapshot, ShortcutError> {
        let active = root().map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
        let _ = active.scratch.toggle();
        Ok(active.shortcuts.snapshot())
    }

    /// Records a Space visit in most-recently-used order for Spaces quick-switch (`DP-105`).
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn record_space_visit(space_id: String, _cx: &mut ModuleCx) -> Result<(), ShortcutError> {
        let active = root().map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
        active.shortcuts.record_space_visit(&space_id);
        Ok(())
    }

    /// Restores keyboard focus to a mounted terminal pane after dismissing palette (`DP-106`).
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn focus_terminal_pane(pane_id: String, _cx: &mut ModuleCx) -> Result<(), ShortcutError> {
        let active = root().map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
        if active.web_surface.snapshot().presentation
            == web_surface::WebSurfacePresentation::Workbench
            && !pane_id.is_empty()
        {
            active.workbench.focus_pane_if_present(&pane_id);
        }
        Ok(())
    }
}

/// Native desktop Chat bridge exposed to TSX via `import { SigoChat } from "sigo-native"`.
///
/// Uses per-session `tokio::sync::watch` awaited via `next_snapshot` so Chat streaming never
/// mutates global shell/layout signals or re-renders terminal panes (ADR-0086, ADR-0087).
#[module]
pub struct SigoChat;

#[module]
impl SigoChat {
    /// Returns a reactive signal of per-pane Terminal <-> Chat view modes (updates only on toggle).
    pub fn view_modes(_cx: &mut ModuleCx) -> Signal<ChatViewModesSnapshot> {
        match root() {
            Ok(active) => watch_signal(
                active.chat.view_modes_snapshot(),
                active.chat.subscribe_view_modes(),
            ),
            Err(_) => signal(ChatViewModesSnapshot::default()),
        }
    }

    /// Returns the active view mode (`"terminal"` by default on Desktop) for `pane_id`/`terminal_id`.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn get_view_mode(pane_id: String, terminal_id: String) -> Result<String, ShellError> {
        let active = root()?;
        let tid = (!terminal_id.trim().is_empty()).then_some(terminal_id.as_str());
        Ok(active.chat.view_mode_for_pane(&pane_id, tid))
    }

    /// Toggles same-pane Terminal <-> Chat visibility without unmounting the terminal surface.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn set_view_mode(
        pane_id: String,
        terminal_id: String,
        mode: String,
        _cx: &mut ModuleCx,
    ) -> Result<ChatViewModesSnapshot, ShellError> {
        let active = root()?;
        let tid = (!terminal_id.trim().is_empty()).then_some(terminal_id.as_str());
        let (updated, _elapsed_ms) = active.chat.set_pane_view_mode(&pane_id, tid, &mode)?;
        Ok(updated)
    }

    /// Opens (or reuses) a live conversation session for `pane_id` and returns its opaque session id.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn open(
        pane_id: String,
        terminal_id: String,
        core_id: String,
        env_id: String,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let tid = (!terminal_id.trim().is_empty()).then_some(terminal_id.as_str());
        let cid = (!core_id.trim().is_empty()).then_some(core_id.as_str());
        let eid = (!env_id.trim().is_empty()).then_some(env_id.as_str());
        active
            .chat
            .open_session(&active.runtime, &pane_id, tid, cid, eid)
    }

    /// Returns the latest JSON-encoded `ConversationSnapshot` for `session_id`.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn snapshot(session_id: String) -> Result<String, ShellError> {
        let active = root()?;
        let snap = active.chat.snapshot(&session_id)?;
        serde_json::to_string(&snap).map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Awaits the next `ConversationSnapshot` whose version exceeds `after_version` (zero polling,
    /// zero `!Send` callbacks). Returns an empty string once the session closes.
    pub async fn next_snapshot(
        session_id: String,
        after_version: u64,
    ) -> Result<String, ShellError> {
        let active = root()?;
        match active
            .chat
            .next_snapshot(&session_id, after_version)
            .await?
        {
            Some(snap) => {
                serde_json::to_string(&snap).map_err(|err| ShellError::Workbench(err.to_string()))
            }
            None => Ok(String::new()),
        }
    }

    /// Sends a user message to the agent terminal (`replace_draft = true` after `HasDraft`).
    pub async fn send_message(
        session_id: String,
        text: String,
        replace_draft: bool,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let outcome = active
            .chat
            .send_message(&session_id, text, replace_draft)
            .await;
        serde_json::to_string(&outcome).map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Answers an active permission or question prompt using hybrid Inbox/Conversation routing.
    pub async fn answer_permission(
        session_id: String,
        entry_id: String,
        keys_json: String,
        label: String,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let keys: Vec<String> = serde_json::from_str(&keys_json)
            .map_err(|err| ShellError::InvalidIntent(format!("invalid keys JSON: {err}")))?;
        let chosen = (!label.trim().is_empty()).then_some(label);
        let outcome = active
            .chat
            .answer_permission(&session_id, entry_id, keys, chosen)
            .await;
        serde_json::to_string(&outcome).map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Requests stopping the agent's active turn.
    pub async fn stop_turn(session_id: String) -> Result<String, ShellError> {
        let active = root()?;
        let outcome = active.chat.stop_turn(&session_id).await;
        serde_json::to_string(&outcome).map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Loads an older page of transcript entries.
    pub async fn load_older(session_id: String) -> Result<String, ShellError> {
        let active = root()?;
        let outcome = active.chat.load_older(&session_id).await?;
        serde_json::to_string(&outcome).map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Changes an agent setting (Model, Effort, Permissions).
    pub async fn set_config(
        session_id: String,
        config_id: String,
        value: String,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let outcome = active.chat.set_config(&session_id, config_id, value).await;
        serde_json::to_string(&outcome).map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Uploads an image for a message to the terminal's computer. `upload_id` is the caller's name
    /// for this upload in `cancelImage`.
    pub async fn upload_image(
        session_id: String,
        upload_id: String,
        media_type: String,
        bytes: Vec<u8>,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let outcome = active
            .chat
            .upload_image(&session_id, upload_id, media_type, bytes)
            .await;
        serde_json::to_string(&outcome).map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Cancels an upload that has not finished.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn cancel_image(session_id: String, upload_id: String) -> Result<bool, ShellError> {
        let active = root()?;
        active.chat.cancel_image(&session_id, upload_id);
        Ok(true)
    }

    /// Reads what the terminal's agent last reported about its limits: `null` when it reported
    /// none.
    pub async fn read_agent_limits(session_id: String) -> Result<String, ShellError> {
        let active = root()?;
        let chat = active.chat.clone();
        let limits = active
            .runtime
            .run_tracked(async move { chat.read_agent_limits(&session_id).await })
            .await??;
        serde_json::to_string(&limits).map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Reads the next message that the terminal's agent suggests now: `null` when it suggests none.
    pub async fn read_suggestion(session_id: String) -> Result<String, ShellError> {
        let active = root()?;
        let chat = active.chat.clone();
        let suggestion = active
            .runtime
            .run_tracked(async move { chat.read_suggestion(&session_id).await })
            .await??;
        serde_json::to_string(&suggestion).map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Clears a `HasDraft` conflict banner without sending.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn clear_draft_conflict(session_id: String) -> Result<bool, ShellError> {
        let active = root()?;
        active.chat.clear_draft_conflict(&session_id)?;
        Ok(true)
    }

    /// Forces an immediate channel reopen ("Try again").
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn retry(session_id: String) -> Result<bool, ShellError> {
        let active = root()?;
        active.chat.retry(&session_id)?;
        Ok(true)
    }

    /// Closes an active Chat session.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn close(session_id: String) -> bool {
        if let Ok(active) = root() {
            active.chat.close_session(&session_id);
            return true;
        }
        false
    }

    /// Monotonic high-resolution milliseconds for toggle latency telemetry.
    pub fn now_ms() -> f64 {
        ChatController::now_ms()
    }
}

/// Dedicated Inbox and agent-attention bridge exposed to TSX via `import { SigoInbox } from "sigo-native"`.
///
/// Only actions: the window reads the items of every Computer from `SigoProjection.sidebarInbox()`
/// (SIGO-1104).
#[module]
pub struct SigoInbox;

#[module]
impl SigoInbox {
    pub async fn device_approvals() -> Result<Vec<inbox::InboxDeviceApproval>, ShellError> {
        let active = root()?;
        let inbox = active.inbox.clone();
        active
            .runtime
            .run_tracked(async move { inbox.read_device_approvals().await })
            .await?
    }

    pub async fn approve_device(
        environment_id: String,
        device_id: String,
        code: String,
        expires_at_ms: i64,
    ) -> Result<bool, ShellError> {
        let active = root()?;
        let inbox = active.inbox.clone();
        active
            .runtime
            .run_tracked(async move {
                inbox
                    .approve_device(environment_id, device_id, code, expires_at_ms)
                    .await
            })
            .await?
    }

    /// Decides an operation approval on the Computer that asked, and returns the state its Host
    /// reports. Fails without sending anything when that Computer is not connected.
    pub async fn decide_operation_approval(
        environment_id: String,
        request_id: String,
        decision: String,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        active
            .runtime
            .run_tracked(async move {
                operation_approvals::decide(&computers, &environment_id, &request_id, &decision)
                    .await
                    .map(str::to_owned)
            })
            .await?
    }

    /// Opens an Inbox item: a terminal's pane (or Terminal Peek if unplaced), or a Bot's page.
    pub async fn open_entry(target: InboxTargetVm) -> Result<InboxJumpResultVm, ShellError> {
        let active = root()?;
        let inbox = active.inbox.clone();
        active
            .runtime
            .run_tracked(async move { inbox.open_target_async(&target.into()).await })
            .await?
    }

    /// Ends the program of a terminal, wherever it runs, and takes its entry out of the list.
    pub async fn end_terminal(target: TerminalTargetVm) -> Result<(), ShellError> {
        let active = root()?;
        let inbox = active.inbox.clone();
        active
            .runtime
            .run_tracked(async move { inbox.end_terminal_async(&target.into()).await })
            .await?
    }

    /// Deletes a Bot with what it runs, and closes its page.
    pub async fn delete_bot(environment_id: String, bot_id: String) -> Result<(), ShellError> {
        let active = root()?;
        let inbox = active.inbox.clone();
        active
            .runtime
            .run_tracked(async move { inbox.delete_bot_async(&environment_id, &bot_id).await })
            .await?
    }

    /// Applies an Environment-side mark to a terminal's entry (`read`, `unread`, `snooze`, `unsnooze`, `mute`,
    /// `unmute`, `pin`, `unpin`).
    pub async fn mark_terminal(target: TerminalTargetVm, action: String) -> Result<(), ShellError> {
        let active = root()?;
        let inbox = active.inbox.clone();
        active
            .runtime
            .run_tracked(async move { inbox.mark_terminal_async(&target.into(), &action).await })
            .await?
    }

    /// Returns the current Desktop handoff controller snapshot (`DP-051`).
    pub fn handoff_state(_cx: &mut ModuleCx) -> Result<HandoffStateVm, ShellError> {
        let active = root()?;
        Ok(active.handoff.snapshot())
    }
}

/// Devices that can access this computer, exposed to native Settings.
///
/// Decisions return `false` when they did not happen: the owner cancelled, or the device or request
/// changed since it was shown.
#[module]
pub struct SigoDevices;

#[module]
impl SigoDevices {
    /// Reads the devices, pending requests, revoked devices and new-device policy.
    pub async fn list() -> Result<OwnerDevices, ShellError> {
        let active = root()?;
        let computers = active.computers.clone();
        active
            .runtime
            .run_tracked(async move { owner_devices::list(&computers).await })
            .await?
    }

    /// Answers a new-device notice with "That's me".
    pub async fn confirm(device_id: String) -> Result<bool, ShellError> {
        decide_device(OwnerDeviceAction::Confirm { device_id }).await
    }

    /// Ends a device's access after the owner confirms.
    pub async fn revoke(device_id: String, name: String) -> Result<bool, ShellError> {
        decide_device(OwnerDeviceAction::Revoke {
            device_id,
            ask_as: Some(name),
        })
        .await
    }

    /// Ends an unrecognized device's access at once.
    pub async fn revoke_now(device_id: String) -> Result<bool, ShellError> {
        decide_device(OwnerDeviceAction::Revoke {
            device_id,
            ask_as: None,
        })
        .await
    }

    /// Lets a revoked or denied device connect again.
    pub async fn restore(device_id: String) -> Result<bool, ShellError> {
        decide_device(OwnerDeviceAction::Restore { device_id }).await
    }

    /// Approves the request that showed `code` and `expires_at_ms`.
    pub async fn approve(
        device_id: String,
        code: String,
        expires_at_ms: i64,
    ) -> Result<bool, ShellError> {
        decide_device(OwnerDeviceAction::Approve {
            device_id,
            code,
            expires_at_ms,
        })
        .await
    }

    /// Denies a pending request and blocks the device.
    pub async fn deny(device_id: String) -> Result<bool, ShellError> {
        decide_device(OwnerDeviceAction::Deny { device_id }).await
    }

    /// Sets whether a new device waits for approval.
    pub async fn set_ask_before_connecting(ask: bool) -> Result<bool, ShellError> {
        decide_device(OwnerDeviceAction::AskBeforeConnecting(ask)).await
    }
}

async fn decide_device(action: OwnerDeviceAction) -> Result<bool, ShellError> {
    let active = root()?;
    let computers = active.computers.clone();
    let account = active.account.clone();
    active
        .runtime
        .run_tracked(async move { owner_devices::apply(&computers, &account, action).await })
        .await?
}

/// Native Web surface controller exposed to TSX via `import { SigoWebSurface } from "sigo-native"`.
///
/// Manages the single long-lived `sigo.webview` tab visibility, bounded mounted tab pool,
/// Explainer Peek overlay, appearance sync, and bidirectional focus handoff (ADR-0087 §5).
#[module]
pub struct SigoWebSurface;

#[module]
impl SigoWebSurface {
    /// Returns a read-only reactive signal of the Web surface view-model snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<WebSurfaceSnapshot> {
        match root() {
            Ok(active) => {
                ensure_lifecycle_bridge(&active.store);
                watch_signal(
                    active.web_surface.snapshot(),
                    active.web_surface.subscribe(),
                )
            }
            Err(_) => signal(WebSurfaceSnapshot::default()),
        }
    }

    /// Sends a `PaletteSearchRequest` to the embedded Web SPA when ready; returns `false` when
    /// the SPA is not yet ready.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn request_palette_search(query: String, limit: u32) -> Result<bool, ShellError> {
        let active = root()?;
        Ok(active.web_surface.request_palette_search(&query, limit))
    }

    /// Loads the Web surface host again after a slow or failed load.
    pub fn retry_load() -> Result<(), ShellError> {
        root()?.web_surface.retry_load();
        Ok(())
    }

    /// Zooms the visible Web content; `action` is `"in"`, `"out"` or `"reset"`.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn zoom_page(action: String) -> Result<(), ShellError> {
        let zoom = page_zoom::PageZoom::from_action(&action)
            .ok_or_else(|| ShellError::InvalidIntent(format!("unknown page zoom: {action}")))?;
        root()?.web_surface.zoom_page(zoom);
        Ok(())
    }

    /// Opens or activates a Web tab inside the long-lived `sigo.webview`.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn open_tab(
        tab_id: String,
        route: String,
        title: String,
        _cx: &mut ModuleCx,
    ) -> Result<WebSurfaceSnapshot, ShellError> {
        let active = root()?;
        let tid = (!tab_id.trim().is_empty()).then_some(tab_id);
        let ttl = (!title.trim().is_empty()).then_some(title);
        let updated = active.web_surface.open_tab(tid, &route, ttl);
        Ok(updated)
    }

    /// Activates an existing Web tab without unmounting other tabs.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn select_tab(
        tab_id: String,
        _cx: &mut ModuleCx,
    ) -> Result<WebSurfaceSnapshot, ShellError> {
        let active = root()?;
        let updated = active.web_surface.select_tab(&tab_id);
        Ok(updated)
    }

    /// Closes a Web tab and evicts its mounted subtree from the Web SPA tab pool.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn close_tab(tab_id: String, _cx: &mut ModuleCx) -> Result<WebSurfaceSnapshot, ShellError> {
        let active = root()?;
        let updated = active.web_surface.close_tab(&tab_id);
        Ok(updated)
    }

    /// Hides `sigo.webview` (never unmounting it) when switching back to native terminal tabs.
    pub fn hide(_cx: &mut ModuleCx) -> Result<WebSurfaceSnapshot, ShellError> {
        let active = root()?;
        let updated = active.web_surface.hide();
        Ok(updated)
    }

    /// Opens an Explainer Peek floating above the native terminal pane grid (`DP-132`).
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn open_explainer_peek(
        route: String,
        title: String,
        _cx: &mut ModuleCx,
    ) -> Result<WebSurfaceSnapshot, ShellError> {
        let active = root()?;
        let ttl = (!title.trim().is_empty()).then_some(title);
        let updated = active.web_surface.open_explainer_peek(&route, ttl);
        Ok(updated)
    }

    /// Pins the currently open Explainer Peek into a full Web tab (`DP-132`).
    pub fn pin_explainer_peek(_cx: &mut ModuleCx) -> Result<WebSurfaceSnapshot, ShellError> {
        let active = root()?;
        let updated = active.web_surface.pin_explainer_peek();
        Ok(updated)
    }

    /// Closes the floating Explainer Peek without disturbing underlying terminal panes.
    pub fn close_explainer_peek(_cx: &mut ModuleCx) -> Result<WebSurfaceSnapshot, ShellError> {
        let active = root()?;
        let updated = active.web_surface.close_explainer_peek();
        Ok(updated)
    }

    /// Moves AppKit first responder to `sigo.webview` and requests caret restoration.
    pub fn focus_web(
        restore_caret: bool,
        _cx: &mut ModuleCx,
    ) -> Result<WebSurfaceSnapshot, ShellError> {
        let active = root()?;
        let ws = active.web_surface.clone();
        let token = ws.begin_focus_generation();
        active.runtime.spawn_tracked(async move {
            let _ = ws.focus_web_guarded(token, restore_caret).await;
        });
        Ok(active.web_surface.snapshot())
    }

    /// Moves AppKit first responder explicitly back to a native `sigo.pane`.
    pub fn focus_pane(
        pane_id: String,
        _cx: &mut ModuleCx,
    ) -> Result<WebSurfaceSnapshot, ShellError> {
        let active = root()?;
        let ws = active.web_surface.clone();
        let pid = (!pane_id.trim().is_empty()).then_some(pane_id);
        let token = ws.begin_focus_generation();
        active.runtime.spawn_tracked(async move {
            let _ = ws.focus_pane_guarded(token, pid).await;
        });
        Ok(active.web_surface.snapshot())
    }

    /// Updates theme and/or density across native shell and Web surface (`DP-118`).
    pub async fn set_appearance(
        theme: String,
        density: String,
    ) -> Result<WebSurfaceSnapshot, ShellError> {
        let active = root()?;
        let ws = active.web_surface.clone();
        let parsed_theme = (!theme.trim().is_empty())
            .then(|| sigo_account_client::BridgeThemePreference::parse(&theme));
        let parsed_density = (!density.trim().is_empty())
            .then(|| sigo_account_client::BridgeDensityPreference::parse(&density));
        let updated = active
            .runtime
            .run_tracked(async move { ws.set_appearance(parsed_theme, parsed_density, None).await })
            .await?;
        Ok(updated)
    }
}

/// Native desktop Scratch terminal sheet bridge exposed to TSX via `import { SigoScratch } from "sigo-native"`.
#[module]
pub struct SigoScratch;

#[module]
impl SigoScratch {
    /// Returns a read-only reactive signal of the Scratch terminal sheet snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<ScratchSnapshot> {
        match root() {
            Ok(active) => watch_signal(active.scratch.snapshot(), active.scratch.subscribe()),
            Err(_) => signal(ScratchSnapshot::default()),
        }
    }

    /// Toggles Scratch open/closed immediately (returns `opening` or `ready`; never awaits Host).
    #[expect(
        clippy::unused_async,
        clippy::unused_async_trait_impl,
        reason = "NSH exposes an `async` module function to TSX as a Promise; that is the binding's contract"
    )]
    pub async fn toggle() -> Result<ScratchSnapshot, ShellError> {
        let active = root()?;
        active.scratch.toggle()
    }

    /// Opens Scratch immediately for the current Files root (warm reopen never calls Host).
    #[expect(
        clippy::unused_async,
        clippy::unused_async_trait_impl,
        reason = "NSH exposes an `async` module function to TSX as a Promise; that is the binding's contract"
    )]
    pub async fn open() -> Result<ScratchSnapshot, ShellError> {
        let active = root()?;
        active.scratch.open()
    }

    /// Hides Scratch immediately, keeping the shell alive and restoring focus.
    pub fn close() -> Result<ScratchSnapshot, ShellError> {
        let active = root()?;
        Ok(active.scratch.close())
    }

    /// Toggles Scratch sheet zoom.
    pub fn toggle_zoom(_cx: &mut ModuleCx) -> Result<ScratchSnapshot, ShellError> {
        let active = root()?;
        let updated = active.scratch.toggle_zoom();
        Ok(updated)
    }

    /// Sets the Scratch sheet zoomed state explicitly (`SIGO-1190` zoom shortcut seam).
    pub fn set_zoomed(zoomed: bool) -> Result<ScratchSnapshot, ShellError> {
        let active = root()?;
        Ok(active.scratch.set_zoomed(zoomed))
    }

    /// Updates Scratch logical focus target (`"main-pane"`, `"scratch-input"`, `"scratch-header"`, `"scratch-search"`, `"sidebar"`).
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn set_focus(target: String, _cx: &mut ModuleCx) -> Result<ScratchSnapshot, ShellError> {
        let active = root()?;
        let updated = active.scratch.set_focus(&target)?;
        Ok(updated)
    }

    /// Opens or closes Scratch's in-pane search bar (`DP-091`).
    pub fn set_search_open(open: bool, _cx: &mut ModuleCx) -> Result<ScratchSnapshot, ShellError> {
        let active = root()?;
        let updated = active.scratch.set_search_open(open)?;
        Ok(updated)
    }

    /// Retries a failed or core-lost Scratch request with a fresh generation.
    pub fn retry() -> Result<ScratchSnapshot, ShellError> {
        let active = root()?;
        active.scratch.retry()
    }

    /// Opens Scratch for a chosen Workspace Space (`SIGO-1191` chooser binding).
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn open_for_space(space_id: String) -> Result<ScratchSnapshot, ShellError> {
        let active = root()?;
        active.scratch.open_for_space(&space_id)
    }

    /// Cancels the Workspace Space chooser (`needsSpace`) and queues page focus restoration for
    /// when the dialog's close transition finishes (`SIGO-1191`).
    pub fn cancel_space_picker() -> Result<ScratchSnapshot, ShellError> {
        let active = root()?;
        Ok(active.scratch.cancel_space_picker())
    }

    /// Restores page focus once the Space chooser has closed (`SIGO-1191` Dialog `onClose`).
    pub fn complete_space_picker_cancel() -> Result<ScratchSnapshot, ShellError> {
        let active = root()?;
        Ok(active.scratch.restore_space_picker_focus())
    }

    /// Dismisses a placement error without closing the Scratch sheet.
    pub fn dismiss_error() -> Result<ScratchSnapshot, ShellError> {
        let active = root()?;
        Ok(active.scratch.dismiss_error())
    }

    /// Converts the current Scratch session into a layout pane (`Decision 0113`).
    pub async fn open_as_pane() -> Result<OpenAsPaneOutcome, ShellError> {
        let active = root()?;
        let scratch = active.scratch.clone();
        active
            .runtime
            .run_tracked(async move { scratch.open_as_pane().await })
            .await?
    }

    /// Reports measured stage dimensions so the default 40% sheet geometry matches the stage.
    pub fn set_stage_geometry(width: f64, height: f64) -> Result<ScratchSnapshot, ShellError> {
        let active = root()?;
        Ok(active.scratch.set_stage_geometry(width, height))
    }

    /// Commits a dragged sheet height in points (`SIGO-1190`).
    pub fn set_sheet_height(height: f64) -> Result<ScratchSnapshot, ShellError> {
        let active = root()?;
        Ok(active.scratch.set_sheet_height(height))
    }

    /// Reports measured sheet outer dimensions for exact PTY grid sizing (`SIGO-1190`).
    pub fn set_sheet_size(width: f64, height: f64) -> Result<ScratchSnapshot, ShellError> {
        let active = root()?;
        Ok(active.scratch.set_sheet_size(width, height))
    }
}

/// Fine-grained, equality-checked workbench projection slices exposed to TSX via
/// `import { SigoProjection } from "sigo-native"` (ADR-0087, SIGO-1116).
///
/// Every accessor uses `signal<T: PartialEq>` with `set` (never `global::<T>()` or `update`) so
/// unchanged slices emit zero QuickJS notifications.
#[module]
pub struct SigoProjection;

#[module]
impl SigoProjection {
    /// Returns a read-only equality-checked accessor for the window chrome slice.
    pub fn window_chrome(_cx: &mut ModuleCx) -> Signal<WindowChromeSliceVm> {
        let initial = root()
            .map(|r| r.projection.window_chrome())
            .unwrap_or_default();
        let sig = signal(initial);
        if let Ok(active) = root() {
            let mut rx = active.projection.subscribe_window_chrome();
            drop(spawn(async move {
                while rx.changed().await.is_ok() {
                    let next: WindowChromeSliceVm = rx.borrow_and_update_clone().into();
                    sig.set(next);
                }
            }));
        }
        sig
    }

    /// Returns a read-only equality-checked accessor for the sidebar Spaces slice.
    pub fn sidebar_spaces(_cx: &mut ModuleCx) -> Signal<SidebarSpacesSliceVm> {
        let initial = root()
            .map(|r| r.projection.sidebar_spaces())
            .unwrap_or_default();
        let sig = signal(initial);
        if let Ok(active) = root() {
            let mut rx = active.projection.subscribe_sidebar_spaces();
            drop(spawn(async move {
                while rx.changed().await.is_ok() {
                    let next: SidebarSpacesSliceVm = rx.borrow_and_update_clone().into();
                    sig.set(next);
                }
            }));
        }
        sig
    }

    /// Returns a read-only equality-checked accessor for the sidebar Bots, Explainers, and Footer slice.
    pub fn sidebar_bots(_cx: &mut ModuleCx) -> Signal<SidebarBotsSliceVm> {
        let initial = root()
            .map(|r| r.projection.sidebar_bots())
            .unwrap_or_default();
        let sig = signal(initial);
        if let Ok(active) = root() {
            let mut rx = active.projection.subscribe_sidebar_bots();
            drop(spawn(async move {
                while rx.changed().await.is_ok() {
                    let next: SidebarBotsSliceVm = rx.borrow_and_update_clone().into();
                    sig.set(next);
                }
            }));
        }
        sig
    }

    /// `Try again` of `Bots unavailable`.
    pub fn retry_bots() -> Result<(), ShellError> {
        root()?.projection.retry_bots();
        Ok(())
    }

    /// `Try again` of `Inbox unavailable`.
    pub fn retry_inbox() -> Result<(), ShellError> {
        root()?.projection.retry_inbox();
        Ok(())
    }

    /// Returns a read-only equality-checked accessor for the unified sidebar Inbox slice.
    pub fn sidebar_inbox(_cx: &mut ModuleCx) -> Signal<SidebarInboxSliceVm> {
        let initial = root()
            .map(|r| r.projection.sidebar_inbox())
            .unwrap_or_default();
        let sig = signal(initial);
        if let Ok(active) = root() {
            let mut rx = active.projection.subscribe_sidebar_inbox();
            drop(spawn(async move {
                while rx.changed().await.is_ok() {
                    let next: SidebarInboxSliceVm = rx.borrow_and_update_clone().into();
                    sig.set(next);
                }
            }));
        }
        sig
    }

    /// Returns a read-only equality-checked accessor for the tabs of the active Space.
    pub fn tab_bar(_cx: &mut ModuleCx) -> Signal<TabBarSliceVm> {
        let initial = root().map(|r| r.projection.tab_bar()).unwrap_or_default();
        let sig = signal(initial);
        if let Ok(active) = root() {
            let mut rx = active.projection.subscribe_tab_bar();
            drop(spawn(async move {
                while rx.changed().await.is_ok() {
                    let next: TabBarSliceVm = rx.borrow_and_update_clone().into();
                    sig.set(next);
                }
            }));
        }
        sig
    }

    /// Returns a read-only equality-checked accessor for one pane's chrome slice keyed by `pane_id`.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn pane_chrome(pane_id: String, _cx: &mut ModuleCx) -> Signal<PaneChromeSliceVm> {
        let initial = root().map_or_else(
            |_| PaneChromeSliceVm {
                pane_id: pane_id.clone(),
                ..PaneChromeSliceVm::default()
            },
            |r| r.projection.pane_chrome(&pane_id),
        );
        let sig = signal(initial);
        if let Ok(active) = root() {
            let mut rx = active.projection.subscribe_pane_chrome(&pane_id);
            drop(spawn(async move {
                while rx.changed().await.is_ok() {
                    let next: PaneChromeSliceVm = rx.borrow_and_update_clone().into();
                    sig.set(next);
                }
            }));
        }
        sig
    }

    /// Returns a read-only equality-checked accessor for the Command palette index slice.
    pub fn palette_index(_cx: &mut ModuleCx) -> Signal<PaletteIndexSliceVm> {
        let initial = root()
            .map(|r| r.projection.palette_index())
            .unwrap_or_default();
        let sig = signal(initial);
        if let Ok(active) = root() {
            let mut rx = active.projection.subscribe_palette_index();
            drop(spawn(async move {
                while rx.changed().await.is_ok() {
                    let next: PaletteIndexSliceVm = rx.borrow_and_update_clone().into();
                    sig.set(next);
                }
            }));
        }
        sig
    }

    /// Executes a cross-type Command palette query against the Rust `sigo-shell-client` index.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn query_palette(request_json: String) -> Result<String, ShellError> {
        let active = root()?;
        active.projection.query_palette_json(&request_json)
    }

    /// Returns a read-only equality-checked accessor for the on-demand `Files` right rail slice.
    pub fn files_rail(_cx: &mut ModuleCx) -> Signal<FilesRailSliceVm> {
        let initial = root().map(|r| r.files.files_rail()).unwrap_or_default();
        let sig = signal(initial);
        if let Ok(active) = root() {
            let mut rx = active.files.subscribe_files_rail();
            drop(spawn(async move {
                while rx.changed().await.is_ok() {
                    let next: FilesRailSliceVm = rx.borrow_and_update_clone().into();
                    sig.set(next);
                }
            }));
        }
        sig
    }

    /// Returns a read-only equality-checked accessor for the `FilePeek` floating viewer slice.
    pub fn file_peek(_cx: &mut ModuleCx) -> Signal<FilePeekSliceVm> {
        let initial = root().map(|r| r.files.file_peek()).unwrap_or_default();
        let sig = signal(initial);
        if let Ok(active) = root() {
            let mut rx = active.files.subscribe_file_peek();
            drop(spawn(async move {
                while rx.changed().await.is_ok() {
                    let next: FilePeekSliceVm = rx.borrow_and_update_clone().into();
                    sig.set(next);
                }
            }));
        }
        sig
    }
}

/// The cards for Explainers that a terminal just published, exposed to TSX via
/// `import { SigoExplainerReady } from "sigo-native"` (SIGO-1217).
#[module]
pub struct SigoExplainerReady;

#[module]
impl SigoExplainerReady {
    /// Returns a read-only equality-checked accessor for the cards on the mounted panes.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<ExplainerReadySnapshot> {
        let Ok(active) = root() else {
            return signal(ExplainerReadySnapshot::default());
        };
        let mut rx = active.explainer_ready.subscribe();
        let initial = rx.borrow_and_update().clone();
        watch_signal(initial, rx)
    }

    /// Opens the Explainer of the card on a pane in the Peek.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn open(pane_id: String) -> Result<(), ShellError> {
        root()?.explainer_ready.open(&pane_id);
        Ok(())
    }

    /// Takes the card off a pane. The Explainer stays on Home.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn dismiss(pane_id: String) -> Result<(), ShellError> {
        root()?.explainer_ready.dismiss(&pane_id);
        Ok(())
    }
}

/// The Live Preview windows, exposed to TSX via `import { SigoLivePreview } from "sigo-native"`
/// (SIGO-1215).
#[module]
pub struct SigoLivePreview;

#[module]
impl SigoLivePreview {
    /// Returns a read-only equality-checked accessor for the open windows.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<LivePreviewSnapshot> {
        let Ok(active) = root() else {
            return signal(LivePreviewSnapshot::default());
        };
        let mut rx = active.live_previews.subscribe();
        let initial = rx.borrow_and_update().clone();
        watch_signal(initial, rx)
    }

    /// The person closed the window. Its session ends.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn close(id: String) -> Result<(), ShellError> {
        root()?.live_previews.close(&id);
        Ok(())
    }

    /// `Try again` and `Reopen preview`.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn try_again(id: String) -> Result<(), ShellError> {
        root()?.live_previews.try_again(&id);
        Ok(())
    }

    /// Loads the page again.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn reload(id: String) -> Result<(), ShellError> {
        root()?.live_previews.reload(&id);
        Ok(())
    }

    /// Goes to the page before this one.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn back(id: String) -> Result<(), ShellError> {
        root()?.live_previews.go_back(&id);
        Ok(())
    }

    /// Goes to the page after this one.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn forward(id: String) -> Result<(), ShellError> {
        root()?.live_previews.go_forward(&id);
        Ok(())
    }

    /// Opens the terminal that ran the site in the workbench.
    pub async fn open_terminal(id: String) -> Result<(), ShellError> {
        let active = root()?;
        let Some((environment_id, terminal)) = active.live_previews.terminal(&id) else {
            return Ok(());
        };
        let target = InboxTarget::Terminal(TerminalTarget {
            environment_id,
            core_id: terminal.core_id,
            terminal_id: terminal.terminal_id,
        });
        active
            .runtime
            .run_tracked(async move { active.inbox.open_target_async(&target).await })
            .await??;
        Ok(())
    }

    /// Opens the Bot in the workbench.
    pub async fn open_bot(id: String) -> Result<(), ShellError> {
        let active = root()?;
        let Some((environment_id, bot_id)) = active.live_previews.bot(&id) else {
            return Ok(());
        };
        active
            .runtime
            .run_tracked(async move {
                active.inbox.open_bot_async(&environment_id, &bot_id).await;
            })
            .await
    }
}

/// The sidebar, the folded Computers and the hidden Bots, exposed to TSX via
/// `import { SigoSidebarChrome } from "sigo-native"` (SIGO-1212).
#[module]
pub struct SigoSidebarChrome;

#[module]
impl SigoSidebarChrome {
    /// Returns a read-only equality-checked accessor for what the person chose.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<SidebarChromeSnapshot> {
        let Ok(active) = root() else {
            return signal(SidebarChromeSnapshot::default());
        };
        let mut rx = active.sidebar_chrome.subscribe();
        let sig = signal(SidebarChromeSnapshot::from(&*rx.borrow_and_update()));
        drop(spawn(async move {
            while rx.changed().await.is_ok() {
                let next = SidebarChromeSnapshot::from(&*rx.borrow_and_update());
                sig.set(next);
            }
        }));
        sig
    }

    /// Hides or shows the sidebar.
    pub fn toggle_sidebar() -> Result<(), ShellError> {
        root()?.sidebar_chrome.toggle_sidebar();
        Ok(())
    }

    /// Opens or folds one Computer, in place of what the sidebar would do by itself.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn set_computer_open(environment_id: String, open: bool) -> Result<(), ShellError> {
        let fold = if open {
            ComputerFold::Open
        } else {
            ComputerFold::Closed
        };
        root()?
            .sidebar_chrome
            .set_computer_fold(&environment_id, fold);
        Ok(())
    }

    /// Leaves a Bot out of the sidebar; its Computer does not learn of it.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn hide_bot(bot_id: String) -> Result<(), ShellError> {
        root()?.sidebar_chrome.hide_bot(&bot_id);
        Ok(())
    }

    /// Lists every hidden Bot again.
    pub fn show_hidden_bots() -> Result<(), ShellError> {
        root()?.sidebar_chrome.show_hidden_bots();
        Ok(())
    }
}

/// Native `FilesService` actions exposed to TSX via `import { SigoFiles } from "sigo-native"`
/// (ADR-0087, SIGO-1112).
#[module]
pub struct SigoFiles;

#[module]
impl SigoFiles {
    /// Opens or closes the `Files` right rail and keeps the choice (on-demand `Watch` / `WatchChanges` subscriptions).
    pub fn set_rail_open(open: bool, space_id: String) -> Result<(), ShellError> {
        let active = root()?;
        active.sidebar_chrome.set_files_rail_open(open);
        active.files.set_rail_open(open, space_id);
        Ok(())
    }

    /// Switches the active right rail tab (`"files"` | `"changes"`).
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn set_rail_tab(tab: String) -> Result<(), ShellError> {
        let active = root()?;
        active.files.set_rail_tab(&tab);
        Ok(())
    }

    /// Toggles whether the Files rail stays pinned to its current root.
    pub fn toggle_pin() -> Result<(), ShellError> {
        let active = root()?;
        active.files.toggle_pin();
        Ok(())
    }

    /// Selects a path in the Files rail.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn select_path(path: Option<String>) -> Result<(), ShellError> {
        let active = root()?;
        active.files.select_path(path.as_deref());
        Ok(())
    }

    /// Opens/closes the inline filter bar and triggers `FilesService/Search`.
    pub fn set_filter(open: bool, query: String) -> Result<(), ShellError> {
        let active = root()?;
        active.files.set_filter(open, query);
        Ok(())
    }

    /// Lazily expands or collapses a directory via `FilesService/ListDir`.
    pub fn toggle_dir(path: String) -> Result<(), ShellError> {
        let active = root()?;
        active.files.toggle_dir(path);
        Ok(())
    }

    /// Opens `FilePeek` for a path in the active root.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn open_file_peek(path: String, mode: Option<String>) -> Result<(), ShellError> {
        let active = root()?;
        active.files.open_file_peek(&path, mode.as_deref());
        Ok(())
    }

    /// The diff of a changed file of the rail as a unified patch, empty when it has no lines to
    /// show. Resolves to `null` when its computer could not be asked.
    pub async fn read_change(path: String) -> Result<Option<String>, ShellError> {
        let files = root()?.files.clone();
        Ok(files.read_change(path).await)
    }

    /// Opens `FilePeek` from a `ChatThread` turn-change card in the pane of that Environment and
    /// core.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn open_file_from_chat(
        environment_id: String,
        core_id: String,
        path: String,
        diff_patch: Option<String>,
    ) -> Result<(), ShellError> {
        let active = root()?;
        active
            .files
            .open_file_from_chat(&environment_id, &core_id, &path, diff_patch.as_deref());
        Ok(())
    }

    /// Follows `href` as written in the file `path` of the given computer: a web page or an email
    /// address opens in its app, another file in `FilePeek`. Every other link does nothing.
    /// Returns the path of a file that does not open because its computer is offline.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn open_file_link(
        environment_id: String,
        core_id: String,
        path: String,
        href: String,
    ) -> Result<Option<String>, ShellError> {
        let active = root()?;
        match parse_file_link(&path, &href) {
            Some(FileLink::External(url)) => active.web_surface.handle_link_click(&url)?,
            Some(FileLink::File(path)) => {
                let opened = active
                    .files
                    .open_linked_file(&environment_id, &core_id, &path);
                return Ok((!opened).then_some(path));
            }
            None => {}
        }
        Ok(None)
    }

    /// The bytes of an image that an open file shows, `null` once no open file does.
    pub fn file_image(image_id: u64) -> Result<Option<Vec<u8>>, ShellError> {
        Ok(root()?.files.file_image(image_id))
    }

    /// Repeats the request behind the current `FilePeek` after an error.
    pub fn retry_file_peek() -> Result<(), ShellError> {
        let active = root()?;
        active.files.retry_file_peek();
        Ok(())
    }

    /// Switches `FilePeek` view mode (`"file"` | `"diff"` | `"preview"`).
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn set_peek_view_mode(mode: String) -> Result<(), ShellError> {
        let active = root()?;
        active.files.set_peek_view_mode(&mode);
        Ok(())
    }

    /// Closes `FilePeek` and clears open-file watch hints.
    pub fn close_file_peek() -> Result<(), ShellError> {
        let active = root()?;
        active.files.close_file_peek();
        Ok(())
    }

    /// Puts `text` as one line into the focused terminal of the given computer, without Enter.
    /// Returns a `TerminalInsertError` code, or `null` once it was sent.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn insert_into_focused_terminal(
        environment_id: String,
        core_id: String,
        text: String,
    ) -> Result<Option<String>, ShellError> {
        let inserted = root()?
            .files
            .insert_into_focused_terminal(&environment_id, &core_id, &text);
        Ok(inserted.err().map(|err| err.code().to_owned()))
    }

    /// Puts the shell-escaped absolute `path` into the focused terminal, as
    /// `insertIntoFocusedTerminal` does.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn insert_path_into_focused_terminal(
        environment_id: String,
        core_id: String,
        path: String,
    ) -> Result<Option<String>, ShellError> {
        let inserted = root()?.files.insert_path(&environment_id, &core_id, &path);
        Ok(inserted.err().map(|err| err.code().to_owned()))
    }

    /// Opens a local file in its default app (`DP-083`). Resolves to a failure code, or `null`
    /// once macOS accepted the file.
    pub async fn open_externally(path: String) -> Result<Option<String>, ShellError> {
        let files = root()?.files.clone();
        Ok(local_file_failure(
            files.run_local_file(LocalFileAction::OpenFile, path).await,
        ))
    }

    /// Selects a local file or folder in Finder. Resolves to a failure code or `null`.
    pub async fn reveal_in_finder(path: String) -> Result<Option<String>, ShellError> {
        let files = root()?.files.clone();
        Ok(local_file_failure(
            files.run_local_file(LocalFileAction::Reveal, path).await,
        ))
    }

    /// Opens a local folder itself in Finder. Resolves to a failure code or `null`.
    pub async fn open_in_finder(path: String) -> Result<Option<String>, ShellError> {
        let files = root()?.files.clone();
        Ok(local_file_failure(
            files
                .run_local_file(LocalFileAction::OpenFolder, path)
                .await,
        ))
    }

    /// Opens the file of a `PaneContent::File` pane and returns its id. `environment_id` and
    /// `core_id` are those of the scene that holds the pane. The file stays live until
    /// `closeFilePane`.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "an NSH `#[module]` function takes its arguments by value; nsh-macros rejects references"
    )]
    pub fn open_file_pane(
        environment_id: String,
        core_id: String,
        path: String,
    ) -> Result<u64, ShellError> {
        let active = root()?;
        Ok(active
            .files
            .open_file_pane(&environment_id, &core_id, &path))
    }

    /// The live slices of an open file pane.
    pub fn file_pane(id: u64, _cx: &mut ModuleCx) -> Signal<FilePeekSliceVm> {
        let slices = root()
            .ok()
            .and_then(|active| active.files.subscribe_file_pane(id));
        let initial = slices
            .as_ref()
            .map(sigo_shell_client::SliceReceiver::borrow_clone);
        let sig = signal(initial.unwrap_or_default().into());
        if let Some(mut slices) = slices {
            drop(spawn(async move {
                while slices.changed().await.is_ok() {
                    sig.set(slices.borrow_and_update_clone().into());
                }
            }));
        }
        sig
    }

    /// Ends the reads and the subscription of a file pane.
    pub fn close_file_pane(id: u64) -> Result<(), ShellError> {
        root()?.files.close_file_pane(id);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_store_applies_typed_intents_and_increments_revision() {
        let store = ShellStore::new();
        let initial = store.snapshot().unwrap();
        assert_eq!(initial.window_title, "Sigo");
        assert_eq!(initial.counter, 0);
        assert_eq!(initial.revision, 0);
        assert_eq!(initial.panes, Vec::<PaneSummarySnapshot>::new());

        let after_inc = store.dispatch(ShellIntent::IncrementCounter).unwrap();
        assert_eq!(after_inc.counter, 1);
        assert_eq!(after_inc.revision, 1);

        let after_label = store
            .dispatch_json(r#"{"type":"setStatusLabel","label":"Observing"}"#)
            .unwrap();
        assert_eq!(after_label.status_label, "Observing");
        assert_eq!(after_label.revision, 2);
    }

    #[test]
    fn release_default_features_exclude_automation_seam() {
        assert_eq!(
            SigoShell::automation_enabled(),
            cfg!(feature = "automation")
        );
    }

    #[test]
    fn shell_runtime_initializes_and_tracks_tasks() {
        let runtime = ShellRuntime::new().unwrap();
        let (tx, rx) = tokio::sync::oneshot::channel();
        runtime.spawn_tracked(async move {
            let _ = tx.send(42_u32);
        });
        let value = runtime.handle().block_on(rx).unwrap();
        assert_eq!(value, 42);
        runtime.request_shutdown();
    }
}
