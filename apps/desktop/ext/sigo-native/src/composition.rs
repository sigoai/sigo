use std::sync::Arc;

mod actions;
mod navigation;
pub(crate) use navigation::dispatch_desktop_layout_intent;

use crate::live_preview::controller::LivePreviewController;
use crate::live_preview::port::DesktopPreviewPort;
use crate::{
    AccountController, ChatController, ComputerController, ComputersManager,
    ExplainerReadyController, FilesController, HandoffController, InboxController,
    LayoutController, PowerEvents, ScratchController, ShellError, ShellProjectionController,
    ShellRuntime, ShellStore, ShortcutsController, SidebarChromeController, UpdaterConfig,
    UpdaterStore, WebSurfaceController, WorkbenchManager, add_phone, agent_mode, agent_output,
    files, handle_workbench_deep_link, runtime, scratch,
};
use nsh_core::prelude::{next_url_scheme_open, spawn};
use sigo_desktop_updater::Attendance;

#[cfg(target_os = "macos")]
use crate::RuntimeSpawner;
#[cfg(feature = "automation")]
use crate::automation;
#[cfg(target_os = "macos")]
use crate::{appkit, host_service_port, launch};
pub(crate) struct CompositionRoot {
    pub(crate) runtime: ShellRuntime,
    pub(crate) store: ShellStore,
    pub(crate) workbench: WorkbenchManager,
    pub(crate) layout: LayoutController,
    pub(crate) chat: ChatController,
    pub(crate) account: AccountController,
    pub(crate) add_phone: sigo_environment_client::add_phone::PhonePairing,
    pub(crate) computers: ComputersManager,
    pub(crate) updater: UpdaterStore,
    pub(crate) computer: ComputerController,
    pub(crate) shortcuts: ShortcutsController,
    pub(crate) scratch: ScratchController,
    pub(crate) sidebar_chrome: SidebarChromeController,
    pub(crate) explainer_ready: ExplainerReadyController,
    pub(crate) live_previews: LivePreviewController,
    pub(crate) inbox: InboxController,
    pub(crate) handoff: HandoffController,
    pub(crate) web_surface: WebSurfaceController,
    pub(crate) projection: ShellProjectionController,
    pub(crate) files: FilesController,
    snapshots: files::FilesSnapshotStore,
}

/// Owned by the NSH engine. A second engine receives a fresh application and its own lifetime.
#[derive(Clone, Default)]
struct Application(Option<Result<Arc<CompositionRoot>, String>>);

pub(crate) fn root() -> Result<Arc<CompositionRoot>, ShellError> {
    let slot = nsh_core::element::try_global::<Application>().ok_or_else(|| {
        ShellError::RuntimeInit(String::from("Open the Desktop workbench to start Sigo."))
    })?;
    if let Some(entry) = slot.get().0 {
        return entry.map_err(ShellError::RuntimeInit);
    }
    let entry = build_application().map_err(|error| error.to_string());
    slot.set(Application(Some(entry.clone())));
    let active = entry.map_err(ShellError::RuntimeInit)?;
    start_lifecycle(&active);
    Ok(active)
}

fn build_application() -> Result<Arc<CompositionRoot>, ShellError> {
    runtime::install_panic_hook();
    // Reject an invalid development launch before any state or window exists.
    #[cfg(target_os = "macos")]
    {
        launch::current();
        host_service_port::refuse_installed_state();
    }
    let runtime = ShellRuntime::new()?;
    runtime.start_logging(&sigo_environment_client::default_local_state_dir());

    let agent = agent_mode::read_agent_launch_from_process().map(|result| {
        result.unwrap_or_else(|reason| {
            agent_output::fail(agent_mode::agent_failure_message(&reason, None))
        })
    });

    let store = ShellStore::new();
    let workbench = WorkbenchManager::new(store.clone());
    #[cfg(target_os = "macos")]
    if workbench.window_demand().is_open() {
        appkit::prepare_gpu(runtime.handle());
    }
    let layout = LayoutController::new(workbench.clone());
    let chat = ChatController::new(workbench.clone());
    layout.start_auto_attach(&runtime);
    workbench.start_window_work_watcher(&runtime);
    let account = AccountController::from_env_with_override(
        &runtime,
        store.clone(),
        agent.as_ref().map(|config| config.service_origin.clone()),
    )?;
    let computers = ComputersManager::new(&runtime, account.clone(), workbench.clone());
    computers.start_background(&runtime);
    layout.attach_computers(computers.clone());
    let updater = UpdaterStore::new(UpdaterConfig::from_env(), store.clone(), &runtime);
    let computer = ComputerController::from_env(
        &runtime,
        workbench.clone(),
        account.clone(),
        store.clone(),
        updater.clone(),
    );
    let shortcuts = ShortcutsController::from_env(&runtime);
    let sidebar_chrome = SidebarChromeController::from_env(&runtime);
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
        &store,
        &runtime.spawner(),
        workbench.clone(),
        &account,
        web_surface.clone(),
    );
    let power_events = PowerEvents::new();
    #[cfg(target_os = "macos")]
    appkit::power::observe_system_power(power_events.clone());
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
        &computers,
    );
    updater.start_background(
        &runtime,
        power_events.subscribe(),
        desktop_attendance(&workbench, &shortcuts, &live_previews),
    );
    let handoff = HandoffController::start(
        &runtime,
        &workbench,
        &layout,
        crate::presence::system_sources(power_events.subscribe()),
    );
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
        projection.workbench().subscribe_sidebar_spaces(),
        projection.workbench().subscribe_sidebar_inbox(),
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
    let snapshots = files::FilesSnapshotStore::new(&workbench.state_dir());
    let mut files = FilesController::new(
        runtime.spawner(),
        computers.clone(),
        workbench.clone(),
        Arc::new(snapshots.clone()),
    );
    files.attach_layout(layout.clone());
    files.follow_access(account.subscribe(), computers.subscribe());
    if sidebar_chrome.chrome().files_rail_open {
        files.restore_rail();
    }
    {
        let files_for_peek = files.clone();
        workbench.set_file_peek_listener(Arc::new(move |state| {
            files_for_peek.sync_from_terminal_peek(state);
        }));
    }

    let root = CompositionRoot {
        add_phone: add_phone::start(account.clone(), workbench.clone(), &runtime.spawner()),
        runtime,
        store,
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
        snapshots,
    };
    let root = Arc::new(root);
    #[cfg(feature = "automation")]
    let socket = root.start_automation(agent.is_some());
    if let Some(config) = agent {
        #[cfg(feature = "automation")]
        let socket = socket.unwrap_or_else(agent_mode::resolve_agent_automation_socket);
        #[cfg(not(feature = "automation"))]
        let socket = agent_mode::resolve_agent_automation_socket();
        agent_mode::start_agent_session(
            &root.runtime,
            root.workbench.clone(),
            root.account.clone(),
            config,
            socket,
        );
    }
    Ok(root)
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
                + usize::from(shortcuts.snapshot().dialogs.settings_open)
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

/// Start lifecycle listeners once per engine. Only the engine owns the application handle.
fn start_lifecycle(application: &Arc<CompositionRoot>) {
    let mut quit_rx = application.store.subscribe_quit();
    let links = Arc::downgrade(application);
    let quit = Arc::downgrade(application);
    drop(spawn(async move {
        loop {
            let url = next_url_scheme_open().await;
            let Some(active_root) = links.upgrade() else {
                return;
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
        while !*quit_rx.borrow_and_update() {
            if quit_rx.changed().await.is_err() {
                return;
            }
        }
        if let Some(active) = quit.upgrade() {
            active.chat.shutdown();
            let layout = active.layout.clone();
            let computers = active.computers.clone();
            let workbench = active.workbench.clone();
            let _ = active
                .runtime
                .run_tracked(async move {
                    layout.shutdown_async().await;
                    computers.shutdown_async().await;
                    workbench.shutdown_async().await;
                })
                .await;
            #[cfg(target_os = "macos")]
            appkit::shutdown();
            active.runtime.request_shutdown();
            // Finish accepted writes before the app exits.
            let _ = active.web_surface.appearance.run(|| ()).await;
            active.snapshots.drain().await;
            active.runtime.flush_logging().await;
        }
        nsh_core::element::desktop::quit();
    }));
}

#[cfg(feature = "automation")]
impl CompositionRoot {
    fn start_automation(&self, agent: bool) -> Option<std::path::PathBuf> {
        if agent {
            let path = agent_mode::resolve_agent_automation_socket();
            let token = std::env::var(automation::AUTOMATION_TOKEN_ENV)
                .ok()
                .filter(|v| !v.is_empty());
            match automation::start_on_socket(
                &self.runtime,
                self.store.clone(),
                self.workbench.clone(),
                self.layout.clone(),
                self.chat.clone(),
                self.account.clone(),
                self.computers.clone(),
                self.updater.clone(),
                self.computer.clone(),
                self.shortcuts.clone(),
                self.scratch.clone(),
                self.inbox.clone(),
                self.handoff.clone(),
                self.web_surface.clone(),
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
                &self.runtime,
                self.store.clone(),
                self.workbench.clone(),
                self.layout.clone(),
                self.chat.clone(),
                self.account.clone(),
                self.computers.clone(),
                self.updater.clone(),
                self.computer.clone(),
                self.shortcuts.clone(),
                self.scratch.clone(),
                self.inbox.clone(),
                self.handoff.clone(),
                self.web_surface.clone(),
            ) {
                Ok(path) => path,
                Err(err) => {
                    tracing::error!(error = %err, "failed to start automation endpoint");
                    None
                }
            }
        }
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
