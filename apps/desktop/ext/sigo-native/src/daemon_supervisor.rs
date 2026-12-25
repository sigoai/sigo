//! Layer 4 Host daemon supervisor, `CoreManagementService` / `EnvironmentStreamService`
//! coordinator, and `ComputerSnapshot` projection for `sigo-native` (ADR-0087, SIGO-1054).
//!
//! 100% safe Rust (zero `unsafe` blocks, zero `sigo-protocol` types). Coordinates:
//! - Bundled Host daemon child process supervision and `PrepareRestart` replacement PID tracking
//! - External CLI Host daemon detection and automatic failover/takeover when CLI exits (`DP-003`)
//! - Unexpected daemon exit recovery with single reconnecting banner & input gating (`DP-024`, `DP-025`)
//! - Seamless `TerminalSession::recover` stream resume with `MountMode::Resume` (`DP-023`, `DP-030`)
//! - Multi-core discovery, persisted core selection, core-lost grace/warning/retry (`DP-010..014`, `DP-029`)
//! - Event-driven `EnvironmentStreamService` directory projection & slow-directory tolerance (`DP-002`, `DP-015`)
//! - System sleep/wake forwarding (`ReportCorePower`), startup health diagnostics, degraded modules (`DP-001`, `DP-005`, `DP-006`)
//! - Distinct `Go offline`, `Go online`, `Remove Sigo`, and quit confirmation lifecycles (`DP-007..009`, `DP-016..017`, `DP-022`)

use std::path::Path;
use std::process::{Child, ExitStatus};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_environment_client::{
    BackoffConfig, ChannelError, CoreDisconnectCause, CoreHealthEvent, CoreHealthKind,
    CoreHealthSnapshot, CoreLogEntryInfo, CorePowerEvent, CorePowerReport, CoreSelectOutcomeInfo,
    CoreStateSnapshot, DaemonEvent, DaemonHolder, DaemonHostCoordinator, DaemonHostPort,
    DaemonHostSnapshot, DegradedCapabilityInfo, EnvironmentClient, EnvironmentClientError,
    EnvironmentConnectionSnapshot, EnvironmentStreamEvent, HostDaemonStatusInfo,
    LocalEnvironmentInfo, PrepareRestartInfo, StartupHealthSummary, resolve_local_socket_endpoint,
};
use sigo_host_core::{
    daemon_registration, desktop_daemon_pid, read_startup_health, uninstall_service,
};
use sigo_platform::fs_watch::{FsEvent, FsWatch, FsWatcherBackend, SystemFsWatcher, WatchScope};
use sigo_platform::process::{Signal, is_process_alive, signal_process};
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::{mpsc, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::account::AccountController;
use crate::bundled_runtime::{BundledRuntimeError, RuntimeSource, VerifiedRuntime};
use crate::explainer_ready::ExplainerReadyController;
use crate::layout::LayoutController;
use crate::login_item::{LoginItemIssue, LoginItemSnapshot, LoginItemStore};
use crate::menu_bar::{MenuBarController, QuitOutcome};
use crate::power::{PowerEventStream, PowerMonitor};
use crate::runtime::{RuntimeSpawner, ShellRuntime};
use crate::state::{ShellError, ShellStore, TraySnapshot};
use crate::updater::UpdaterStore;
use crate::workbench::WorkbenchManager;

/// Test-mode environment variable controlling managed daemon respawn backoff delay (`DP-024`).
const TEST_RESTART_MS_ENV: &str = "SIGO_TEST_HOST_DAEMON_RESTART_MS";
const STARTUP_RECOVERY_DELAY: Duration = Duration::from_secs(10);
const INSTALL_COMMAND_TIMEOUT: Duration = Duration::from_secs(90);

/// Result of "Install sigo command". The dialog text for each one is fixed, so the reason goes to
/// the log only.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum InstallCommandOutcome {
    Installed,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct DegradedModuleSnapshot {
    pub module: String,
    pub code: String,
    pub message: String,
    pub recovery_action: String,
}

/// Acyclic, read-only view-model snapshot of `This computer` exposed to NSH TSX via `SigoComputer`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct ComputerSnapshot {
    /// `DeskComputerService` state (`running`, `degraded`, `offline`, `starting`, `restarting`,
    /// `updating`, `attention`, `startFailed`, `updateDesktop`, `updateComputer`, `removed`).
    pub service_phase: String,
    pub startup_recovery: bool,
    pub can_update_computer: bool,
    pub incompatible_daemon_version: String,
    pub action_error: String,
    pub action_in_flight: bool,
    /// Who currently hosts the local daemon (`none`, `cli`, `desktop`, `service`).
    pub daemon_holder: String,
    /// Active Host daemon PID (`0` when none).
    pub daemon_pid: u64,
    /// Single global transport-reconnecting banner flag (`DP-024`; suppressed on planned restart).
    pub transport_banner_visible: bool,
    /// `true` during a planned `PrepareRestart` drain (`DP-023`).
    pub planned_restart_in_flight: bool,
    /// `DeskStateCoreLost` phase (`connected`, `not_found`, `grace`, `reconnecting`, `warning`).
    pub core_phase: String,
    /// Selected or active local `herdr-core` socket path, if known.
    pub core_socket: String,
    /// Local core source kind (`explicit`, `selected`, `scanned`).
    pub core_source_kind: String,
    /// Number of discovered local `herdr-core` candidates.
    pub core_count: u32,
    /// Directory projection freshness (`fresh`, `syncing`, `stale`; DP-002).
    pub directory_freshness: String,
    /// Power monitor state (`idle`, `suspended`, `probing`; DP-001).
    pub power_state: String,
    /// Whether terminal input may be delivered (false while disconnected/reconnecting).
    pub input_allowed: bool,
    /// Startup failure version when `service_phase == "startFailed"` (`DP-005`).
    pub startup_failure_version: String,
    /// Startup failure code (e.g. `"store_corrupt"`).
    pub startup_failure_code: String,
    /// Startup failure human message.
    pub startup_failure_message: String,
    /// Consecutive startup failure count.
    pub startup_failure_count: u32,
    /// Timestamp of most recent startup failure (Unix ms).
    pub startup_failure_at_ms: i64,
    /// Count of degraded daemon modules (`DP-006`).
    pub degraded_count: u32,
    /// Summary of degraded modules for quick display.
    pub degraded_summary: String,
    pub degraded_modules: Vec<DegradedModuleSnapshot>,
    /// Whether launch-at-login is currently enabled (`DP-020`).
    pub open_at_login: bool,
    /// Login-item policy (`autoFollow` or `manualOverride`).
    pub login_item_policy: String,
    /// What keeps launch-at-login from the user's choice, for Settings to explain.
    pub login_item_issue: LoginItemIssue,
    /// Whether Desktop launched hidden at login (`DP-021`).
    pub started_hidden: bool,
    /// Whether the main window is currently open (`DP-016`, `DP-021`).
    pub window_open: bool,
    /// Current tray status line (`Online`, `Signed out`, `Computer service running via CLI`, etc.).
    pub tray_status: String,
    /// Number of event-driven `EnvironmentStreamService` events processed (`DP-015`).
    pub directory_event_count: u64,
    /// Monotonic revision incremented on every snapshot update.
    pub revision: u64,
}

impl Default for ComputerSnapshot {
    fn default() -> Self {
        Self {
            service_phase: String::from("starting"),
            startup_recovery: false,
            can_update_computer: false,
            incompatible_daemon_version: String::new(),
            action_error: String::new(),
            action_in_flight: false,
            daemon_holder: String::from("none"),
            daemon_pid: 0,
            transport_banner_visible: false,
            planned_restart_in_flight: false,
            core_phase: String::from("connected"),
            core_socket: String::new(),
            core_source_kind: String::from("scanned"),
            core_count: 0,
            directory_freshness: String::from("fresh"),
            power_state: String::from("idle"),
            input_allowed: true,
            startup_failure_version: String::new(),
            startup_failure_code: String::new(),
            startup_failure_message: String::new(),
            startup_failure_count: 0,
            startup_failure_at_ms: 0,
            degraded_count: 0,
            degraded_summary: String::new(),
            degraded_modules: Vec::new(),
            open_at_login: false,
            login_item_policy: String::from("autoFollow"),
            login_item_issue: LoginItemIssue::None,
            started_hidden: false,
            window_open: true,
            tray_status: String::from("Signed out"),
            directory_event_count: 0,
            revision: 0,
        }
    }
}

/// Process inventory exposed via `daemon.processInfo` for `DF-08` clean teardown checks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessInfoSnapshot {
    pub app_pid: u32,
    pub managed_daemon_pid: Option<u64>,
    pub active_daemon_pid: Option<u64>,
    pub daemon_holder: String,
}

/// Concrete `DaemonHostPort` managing the bundled `sigo` Host daemon subprocess.
struct LocalDaemonHostPort {
    child: Mutex<Option<Child>>,
    tracked_pid: Mutex<Option<u64>>,
    login_item: LoginItemStore,
    workbench: WorkbenchManager,
}

impl LocalDaemonHostPort {
    fn new(login_item: LoginItemStore, workbench: WorkbenchManager) -> Self {
        Self {
            child: Mutex::new(None),
            tracked_pid: Mutex::new(None),
            login_item,
            workbench,
        }
    }

    /// Updates the tracked Desktop-managed PID after a `PrepareRestart` handoff (`DP-023`).
    fn adopt_replacement_pid(&self, new_pid: u64) {
        let mut child_guard = self
            .child
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if child_guard
            .as_ref()
            .is_some_and(|child| u64::from(child.id()) == new_pid)
        {
            return;
        }
        if let Some(mut old) = child_guard.take() {
            let _ = old.try_wait();
        }
        *self
            .tracked_pid
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(new_pid);
    }

    fn tracked_managed_pid(&self) -> Option<u64> {
        *self
            .tracked_pid
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

impl DaemonHostPort for LocalDaemonHostPort {
    fn spawn_managed_daemon(&self, state_dir: &Path) -> Result<u64, EnvironmentClientError> {
        let runtime = self
            .workbench
            .bundled_runtime()
            .verify_blocking(RuntimeSource::BundleOrStore)
            .map_err(|err| {
                EnvironmentClientError::Channel(ChannelError::Unreachable(err.to_string()))
            })?;
        let _ = std::fs::create_dir_all(state_dir);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(state_dir, std::fs::Permissions::from_mode(0o700));
        }

        let child = runtime
            .command(state_dir)
            .args(["daemon", "run"])
            .spawn()
            .map_err(|err| {
                EnvironmentClientError::Channel(ChannelError::Unreachable(format!(
                    "failed to spawn managed Host daemon: {err}"
                )))
            })?;
        let pid = u64::from(child.id());
        *self
            .child
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(child);
        *self
            .tracked_pid
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(pid);
        Ok(pid)
    }

    fn stop_managed_daemon(&self, pid: Option<u64>) -> Result<(), EnvironmentClientError> {
        let mut child_guard = self
            .child
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(mut child) = child_guard.take() {
            let child_pid = child.id();
            let _ = signal_process(child_pid, Signal::Terminate);
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline {
                if child.try_wait().ok().flatten().is_some() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            if child.try_wait().ok().flatten().is_none() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        let tracked = self
            .tracked_pid
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(target_pid) = pid.or(tracked)
            && let Ok(pid_u32) = u32::try_from(target_pid)
            && is_process_alive(pid_u32)
        {
            let _ = signal_process(pid_u32, Signal::Terminate);
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline
                && self
                    .workbench
                    .try_reap_managed_daemon(target_pid)
                    .unwrap_or_else(|| is_process_alive(pid_u32))
            {
                std::thread::sleep(Duration::from_millis(25));
            }
            if is_process_alive(pid_u32) {
                let _ = signal_process(pid_u32, Signal::Kill);
            }
        }
        Ok(())
    }

    fn is_process_alive(&self, pid: u64) -> bool {
        let mut child_guard = self
            .child
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(child) = child_guard.as_mut()
            && u64::from(child.id()) == pid
        {
            if child.try_wait().ok().flatten().is_some() {
                *child_guard = None;
                return false;
            }
            return true;
        }
        if let Some(alive) = self.workbench.try_reap_managed_daemon(pid) {
            return alive;
        }
        u32::try_from(pid).is_ok_and(is_process_alive)
    }

    fn read_startup_health(&self, state_dir: &Path) -> Option<StartupHealthSummary> {
        read_startup_health(state_dir)
            .ok()
            .flatten()
            .map(StartupHealthSummary::from)
    }

    fn remove_service_and_login_item(
        &self,
        state_dir: &Path,
    ) -> Result<(), EnvironmentClientError> {
        let _ = self.login_item.on_remove_sigo();
        if let Ok(reg) = daemon_registration(state_dir) {
            // Unregister OS service if installed; ignore "not installed" cleanly.
            let _ = uninstall_service(&reg);
        }
        Ok(())
    }
}

struct ControllerState {
    snapshot: ComputerSnapshot,
    degraded: Vec<DegradedCapabilityInfo>,
    interruption_notices: Vec<String>,
    connection_history: Vec<String>,
    persistent_failure: bool,
}

/// Top-level `This computer` controller wired into `sigo-native`'s composition root.
#[derive(Clone)]
pub struct ComputerController {
    started_at: Instant,
    workbench: WorkbenchManager,
    account: AccountController,
    shell_store: ShellStore,
    updater: UpdaterStore,
    login_item: LoginItemStore,
    menu_bar: MenuBarController,
    power: PowerMonitor,
    host_port: Arc<LocalDaemonHostPort>,
    coordinator: Arc<DaemonHostCoordinator>,
    lifecycle: Arc<tokio::sync::Mutex<()>>,
    inner: Arc<RwLock<ControllerState>>,
    snapshot_tx: watch::Sender<ComputerSnapshot>,
}

impl ComputerController {
    /// Creates a new `ComputerController` and wires its reactive state snapshot publisher.
    #[must_use]
    pub fn from_env(
        workbench: WorkbenchManager,
        account: AccountController,
        shell_store: ShellStore,
        updater: UpdaterStore,
    ) -> Self {
        let state_dir = workbench.state_dir();
        let window_open = workbench.window_demand().is_open();
        let login_item = LoginItemStore::from_env(&state_dir, shell_store.clone());
        let menu_bar = MenuBarController::new(shell_store.clone());
        let power = PowerMonitor::new();
        let host_port = Arc::new(LocalDaemonHostPort::new(
            login_item.clone(),
            workbench.clone(),
        ));
        let can_manage = should_manage_daemon()
            && workbench
                .bundled_runtime()
                .is_present(RuntimeSource::BundleOrStore);
        let restart_backoff = configured_restart_backoff();
        let coordinator = Arc::new(DaemonHostCoordinator::new(
            state_dir,
            can_manage,
            restart_backoff,
            Arc::<LocalDaemonHostPort>::clone(&host_port),
            Arc::new(SystemClock),
        ));

        let login_snap = login_item.snapshot();
        let initial = ComputerSnapshot {
            open_at_login: login_snap.open_at_login,
            login_item_policy: login_snap.policy,
            login_item_issue: login_snap.issue,
            started_hidden: login_snap.started_hidden,
            window_open,
            ..ComputerSnapshot::default()
        };
        let (snapshot_tx, _) = watch::channel(initial.clone());
        let controller = Self {
            started_at: Instant::now(),
            workbench,
            account,
            shell_store,
            updater,
            login_item,
            menu_bar,
            power,
            host_port,
            coordinator,
            lifecycle: Arc::new(tokio::sync::Mutex::new(())),
            inner: Arc::new(RwLock::new(ControllerState {
                snapshot: initial,
                degraded: Vec::new(),
                interruption_notices: Vec::new(),
                connection_history: Vec::new(),
                persistent_failure: false,
            })),
            snapshot_tx,
        };
        let _ = controller.refresh_projection();
        controller
    }

    /// Starts tracked background tasks watching account sign-in/out, event-driven daemon and
    /// environment lifecycle transitions, state-directory readiness, macOS sleep/wake, and window demand.
    pub fn start(
        &self,
        runtime: &ShellRuntime,
        layout: LayoutController,
        scratch: crate::scratch::ScratchController,
        explainers: ExplainerReadyController,
        power: PowerEventStream,
    ) {
        self.spawn_account_watcher(runtime);
        self.spawn_supervisor_loop(runtime, layout, scratch, explainers);
        self.spawn_power_observer(runtime, power);
        self.spawn_login_item_observer(runtime);
        self.spawn_window_demand_watcher(runtime);
    }

    fn spawn_window_demand_watcher(&self, runtime: &ShellRuntime) {
        let controller = self.clone();
        let shutdown = runtime.shutdown_token();
        let mut rx = self.workbench.window_demand().subscribe();
        runtime.spawn_tracked(async move {
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    changed = rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                        let _ = rx.borrow_and_update();
                        let _ = controller.refresh_projection();
                    }
                }
            }
        });
    }

    #[must_use]
    pub fn snapshot(&self) -> ComputerSnapshot {
        self.snapshot_tx.borrow().clone()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<ComputerSnapshot> {
        self.snapshot_tx.subscribe()
    }

    #[must_use]
    pub fn login_item(&self) -> &LoginItemStore {
        &self.login_item
    }

    #[must_use]
    pub fn menu_bar(&self) -> &MenuBarController {
        &self.menu_bar
    }

    #[must_use]
    pub fn power(&self) -> &PowerMonitor {
        &self.power
    }

    /// Returns current degraded daemon modules for Settings / automation assertions (`DP-006`).
    #[must_use]
    pub fn degraded_modules(&self) -> Vec<DegradedCapabilityInfo> {
        self.inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .degraded
            .clone()
    }

    /// Returns recorded user-facing interruption notices (used to verify zero notices during
    /// planned restarts in `DP-023`).
    #[must_use]
    pub fn interruption_notices(&self) -> Vec<String> {
        self.inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .interruption_notices
            .clone()
    }

    /// Clears recorded interruption notices before running a planned-restart test window.
    pub fn clear_interruption_notices(&self) {
        self.inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .interruption_notices
            .clear();
    }

    /// Returns process IDs for `DF-08` clean teardown verification.
    #[must_use]
    pub fn process_info(&self) -> ProcessInfoSnapshot {
        let coord = self.coordinator.snapshot();
        let active_pid = self
            .workbench
            .active_environment()
            .map(|e| e.snapshot().daemon_pid)
            .filter(|&pid| pid > 0)
            .or_else(|| coord.holder.pid());
        let managed_pid = self
            .host_port
            .tracked_managed_pid()
            .or_else(|| self.workbench.managed_daemon_pid());
        ProcessInfoSnapshot {
            app_pid: std::process::id(),
            managed_daemon_pid: managed_pid,
            active_daemon_pid: active_pid,
            daemon_holder: coord.holder.host_label().to_owned(),
        }
    }

    /// Syncs current daemon holder, degraded modules, and core state from a connected `EnvironmentClient`.
    pub async fn sync_from_environment(&self) -> Result<ComputerSnapshot, ShellError> {
        let _guard = self.lifecycle.lock().await;
        self.sync_environment_locked().await
    }

    async fn sync_environment_locked(&self) -> Result<ComputerSnapshot, ShellError> {
        if matches!(
            self.coordinator.snapshot().phase.label(),
            "offline" | "removed"
        ) {
            return Ok(self.refresh_projection());
        }
        let Some(env) = self.workbench.active_environment() else {
            if let Some((update_desktop, _)) = self.workbench.local_protocol_mismatch() {
                let _ = self
                    .coordinator
                    .handle_event(DaemonEvent::ProtocolMismatch { update_desktop });
                return Ok(self.refresh_projection());
            }
            let _ = self.coordinator.refresh_startup_health();
            if matches!(
                self.coordinator.snapshot().phase.label(),
                "updateDesktop" | "updateComputer"
            ) {
                let _ = self
                    .coordinator
                    .handle_event(DaemonEvent::GoOnlineRequested { can_manage: false });
                let _ = self.coordinator.refresh_startup_health();
                self.clear_persistent_failure();
            }
            return Ok(self.refresh_projection());
        };
        let env_snapshot = env.snapshot();
        if let Some(mismatch) = &env_snapshot.version_mismatch {
            self.workbench.observe_local_protocol_mismatch(Some((
                mismatch.update_desktop,
                mismatch.daemon_version.clone(),
            )));
            let _ = self
                .coordinator
                .handle_event(DaemonEvent::ProtocolMismatch {
                    update_desktop: mismatch.update_desktop,
                });
            return Ok(self.refresh_projection());
        }
        if !env_snapshot.connected {
            if env_snapshot.state_label == "failed" {
                self.set_persistent_failure(true);
            }
            return Ok(self.refresh_projection());
        }
        self.workbench.observe_local_protocol_mismatch(None);
        if let Ok(status) = env.status().await {
            if let Some(desc) = &status.daemon {
                let holder = match desc.host.as_str() {
                    "desktop" => DaemonHolder::DesktopManaged { pid: desc.pid },
                    "service" => DaemonHolder::SystemService { pid: desc.pid },
                    _ => DaemonHolder::ExternalCli { pid: desc.pid },
                };
                let _ = self
                    .coordinator
                    .handle_event(DaemonEvent::ExistingHolderDetected { holder });
                if holder.is_desktop_managed() {
                    self.host_port.adopt_replacement_pid(desc.pid);
                }
            }
            let _ = self
                .coordinator
                .set_degraded_modules(status.degraded.clone());
            self.inner
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .degraded = status.degraded;
        }
        if let Ok(core_state) = env.get_core_state().await {
            self.apply_core_state_projection(&core_state);
        }
        Ok(self.refresh_projection())
    }

    /// Executes `EnvironmentService/PrepareRestart` cleanly without showing interruption notices,
    /// tracks the replacement daemon PID, reconnects `EnvironmentClient`, and resumes all mounted
    /// terminal streams via `MountMode::Resume(TerminalResumeCursor)` (`DP-023`).
    pub async fn prepare_restart(
        &self,
        next_executable: Option<String>,
    ) -> Result<PrepareRestartInfo, ShellError> {
        let _guard = self.lifecycle.lock().await;
        let env = self.workbench.active_environment().ok_or_else(|| {
            ShellError::Workbench(String::from("local environment not connected"))
        })?;

        let _ = self
            .coordinator
            .handle_event(DaemonEvent::PlannedRestartStarted);
        let _ = self.refresh_projection();

        let handoff = env
            .prepare_restart(next_executable)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;

        // Adopt the replacement PID if Desktop owns this daemon so app quit stops it cleanly.
        if self.coordinator.snapshot().holder.is_desktop_managed()
            || self.workbench.managed_daemon_pid().is_some()
        {
            self.host_port.adopt_replacement_pid(handoff.new_pid);
            self.workbench.adopt_managed_daemon_pid(handoff.new_pid);
        }

        // Wait for the replacement daemon to publish a new connected generation with the new PID.
        let wait_connected = async {
            let mut rx = env.subscribe();
            loop {
                let snap = rx.borrow_and_update().clone();
                if snap.connected && snap.daemon_pid == handoff.new_pid {
                    return;
                }
                if rx.changed().await.is_err() {
                    return;
                }
            }
        };
        let _ = tokio::time::timeout(Duration::from_secs(15), wait_connected).await;

        // Seamlessly resume all mounted panes on the replacement daemon without losing history.
        let _ = self.workbench.recover_terminal_session().await;
        let _ = self
            .coordinator
            .handle_event(DaemonEvent::PlannedRestartCompleted {
                new_pid: handoff.new_pid,
            });
        let _ = self.workbench.sync_store_snapshot();
        let _ = self.refresh_projection();
        Ok(handoff)
    }

    /// Queries `CoreManagementService/GetLocalEnvironment` (`DP-029`).
    pub async fn get_local_environment(&self) -> Result<LocalEnvironmentInfo, ShellError> {
        let env = self.require_env()?;
        env.get_local_environment()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Queries `CoreManagementService/GetCoreState` (`DP-010`, `DP-029`).
    pub async fn get_core_state(&self) -> Result<CoreStateSnapshot, ShellError> {
        let env = self.require_env()?;
        let state = env
            .get_core_state()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        self.apply_core_state_projection(&state);
        let _ = self.refresh_projection();
        Ok(state)
    }

    /// Selects a local core socket via `CoreManagementService/SelectCore` (`DP-010`, `DP-029`).
    pub async fn select_core(&self, socket: &str) -> Result<CoreSelectOutcomeInfo, ShellError> {
        let env = self.require_env()?;
        let outcome = env
            .select_core(socket)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        if outcome == CoreSelectOutcomeInfo::Selected {
            let _ = self.get_core_state().await;
        }
        Ok(outcome)
    }

    /// Queries `CoreManagementService/GetCoreLog` (`DP-001`, `DP-029`).
    pub async fn get_core_log(&self) -> Result<Vec<CoreLogEntryInfo>, ShellError> {
        let env = self.require_env()?;
        env.get_core_log()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Reports OS sleep/wake to `CoreManagementService/ReportCorePower` (`DP-001`, `DP-029`).
    pub async fn report_power(
        &self,
        event: CorePowerEvent,
        at_ms: Option<i64>,
    ) -> Result<CorePowerReport, ShellError> {
        let env = self.workbench.active_environment();
        let report = self.power.dispatch(env.as_ref(), event, at_ms).await?;
        let _ = self.refresh_projection();
        Ok(report)
    }

    /// Queries `CoreManagementService/GetHostDaemonStatus` (`DP-029`).
    pub async fn get_host_daemon_status(&self) -> Result<HostDaemonStatusInfo, ShellError> {
        let env = self.require_env()?;
        env.get_host_daemon_status()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Manually triggers an immediate local core/daemon retry (`DP-011`).
    pub async fn retry_connection(&self) -> Result<ComputerSnapshot, ShellError> {
        if !self.begin_action() {
            return Ok(self.snapshot());
        }
        let _guard = self.lifecycle.lock().await;
        let result = if let Some(env) = self.workbench.active_environment() {
            env.apply_core_health_event(CoreHealthEvent::RetryRequested)
                .await;
            env.request_reconnect();
            self.retry_core(&env).await
        } else {
            let connected = self
                .workbench
                .dispatch_intent_async(crate::state::ShellIntent::ConnectLocal { state_dir: None })
                .await
                .map(|_| ());
            match connected {
                Ok(()) => match self.workbench.active_environment() {
                    Some(env) => self.retry_core(&env).await,
                    None => Err(ShellError::Workbench(String::from(
                        "Computer service not connected",
                    ))),
                },
                Err(err) => Err(err),
            }
        };
        self.finish_action(result.as_ref().err());
        self.sync_environment_locked().await
    }

    async fn retry_core(&self, env: &EnvironmentClient) -> Result<(), ShellError> {
        let state = env
            .get_core_state()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        self.apply_core_state_projection(&state);
        if !matches!(state.current.state.as_str(), "reachable" | "connected") {
            return Err(ShellError::Workbench(String::from(
                "Local core is not responding. Choose a core or try again.",
            )));
        }
        self.workbench.remount_terminal_session().await
    }

    /// Stops the local Host daemon and transitions `This computer` to `offline` (`DP-007`).
    pub async fn go_offline(&self) -> Result<ComputerSnapshot, ShellError> {
        let _guard = self.lifecycle.lock().await;
        self.workbench.allow_local_connection(false);
        let _ = self
            .coordinator
            .handle_event(DaemonEvent::GoOfflineRequested);
        self.refresh_projection();
        self.workbench.stop_managed_daemon_only().await;
        Ok(self.refresh_projection())
    }

    /// Starts/reconnects the local Host daemon and transitions `This computer` back online (`DP-007`).
    pub async fn go_online(&self) -> Result<ComputerSnapshot, ShellError> {
        if !self.begin_action() {
            return Ok(self.snapshot());
        }
        let _guard = self.lifecycle.lock().await;
        // Workbench owns the initial connection and managed child startup.
        let _ = self
            .coordinator
            .handle_event(DaemonEvent::GoOnlineRequested { can_manage: false });
        self.workbench.allow_local_connection(true);
        let result = self
            .workbench
            .dispatch_intent_async(crate::state::ShellIntent::ConnectLocal { state_dir: None })
            .await;
        self.finish_action(result.as_ref().err());
        self.sync_environment_locked().await
    }

    /// Restarts a Desktop-owned incompatible service using the bundled executable.
    pub async fn update_computer(&self) -> Result<ComputerSnapshot, ShellError> {
        if self.snapshot().service_phase != "updateComputer" || !self.snapshot().can_update_computer
        {
            return Err(ShellError::Workbench(String::from(
                "Desktop does not manage this computer service",
            )));
        }
        if !self.begin_action() {
            return Ok(self.snapshot());
        }
        let _guard = self.lifecycle.lock().await;
        let result = self.install_computer_runtime().await;
        self.finish_action(result.as_ref().err());
        self.sync_environment_locked().await
    }

    async fn install_computer_runtime(&self) -> Result<(), ShellError> {
        let state_dir = self.workbench.state_dir();
        let runtime = self
            .workbench
            .bundled_runtime()
            .verify(RuntimeSource::Bundle)
            .await?;
        let old_pid = desktop_daemon_pid(&state_dir).ok_or_else(|| {
            ShellError::Workbench(String::from(
                "Desktop does not manage this computer service",
            ))
        })?;
        self.workbench.allow_local_connection(false);
        let outcome = self.run_bundled_update(&runtime, &[], None).await;
        self.workbench.allow_local_connection(true);
        let status = outcome.map_err(|err| ShellError::Workbench(err.to_string()))?;
        if !status.success() {
            return Err(ShellError::Workbench(String::from(
                "Could not install the computer service. Try again.",
            )));
        }
        self.workbench
            .dispatch_intent_async(crate::state::ShellIntent::ConnectLocal { state_dir: None })
            .await?;
        if desktop_daemon_pid(&self.workbench.state_dir()) == Some(old_pid) {
            return Err(ShellError::Workbench(String::from(
                "The computer service version has not changed. Install the latest Desktop and try again.",
            )));
        }
        Ok(())
    }

    /// Runs `update --bootstrap` with `extra_args`, and adopts the daemon if the update replaced the
    /// one Desktop owns, so that quitting stops it. After `limit` the update is stopped.
    async fn run_bundled_update(
        &self,
        runtime: &VerifiedRuntime,
        extra_args: &[&str],
        limit: Option<Duration>,
    ) -> std::io::Result<ExitStatus> {
        let state_dir = self.workbench.state_dir();
        let old_pid = desktop_daemon_pid(&state_dir);
        let mut command = tokio::process::Command::from(runtime.command(&state_dir));
        let mut child = command
            .args(["update", "--bootstrap"])
            .args(extra_args)
            .spawn()?;
        let status = match limit {
            None => child.wait().await,
            Some(limit) => match tokio::time::timeout(limit, child.wait()).await {
                Ok(status) => status,
                Err(elapsed) => {
                    child.kill().await?;
                    Err(elapsed.into())
                }
            },
        };
        if let Some(pid) = desktop_daemon_pid(&state_dir)
            && old_pid.is_some_and(|old_pid| old_pid != pid)
        {
            self.host_port.adopt_replacement_pid(pid);
            self.workbench.adopt_managed_daemon_pid(pid);
        }
        status
    }

    /// Whether this app ships a runtime to install. Development builds may have none.
    pub fn can_install_sigo_command(&self) -> bool {
        self.workbench
            .bundled_runtime()
            .is_present(RuntimeSource::Bundle)
    }

    /// Installs the bundled CLI as `~/.local/bin/sigo`.
    pub async fn install_sigo_command(&self) -> InstallCommandOutcome {
        self.install_sigo_command_within(INSTALL_COMMAND_TIMEOUT)
            .await
    }

    async fn install_sigo_command_within(&self, limit: Duration) -> InstallCommandOutcome {
        let runtime = match self
            .workbench
            .bundled_runtime()
            .verify(RuntimeSource::Bundle)
            .await
        {
            Ok(runtime) => runtime,
            Err(error) => {
                tracing::warn!(%error, "could not install the sigo command");
                return InstallCommandOutcome::Failed;
            }
        };
        match self
            .run_bundled_update(&runtime, &["--install-command"], Some(limit))
            .await
        {
            Ok(status) if status.success() => InstallCommandOutcome::Installed,
            Ok(status) => {
                tracing::warn!(%status, "could not install the sigo command");
                InstallCommandOutcome::Failed
            }
            Err(error) => {
                tracing::warn!(%error, "could not install the sigo command");
                InstallCommandOutcome::Failed
            }
        }
    }

    fn begin_action(&self) -> bool {
        let mut guard = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if guard.snapshot.action_in_flight {
            return false;
        }
        guard.snapshot.action_error.clear();
        guard.snapshot.action_in_flight = true;
        guard.persistent_failure = false;
        drop(guard);
        self.refresh_projection();
        true
    }

    fn set_persistent_failure(&self, active: bool) {
        let mut guard = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if guard.persistent_failure != active {
            guard.persistent_failure = active;
        }
    }

    fn clear_persistent_failure(&self) {
        self.set_persistent_failure(false);
    }

    fn finish_action(&self, error: Option<&ShellError>) {
        let mut guard = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.snapshot.action_error = error.map(ToString::to_string).unwrap_or_default();
        guard.snapshot.action_in_flight = false;
    }

    /// Stops service, removes OS service registration, and disables login item (`DP-007`).
    pub async fn remove_sigo(&self) -> Result<ComputerSnapshot, ShellError> {
        let _guard = self.lifecycle.lock().await;
        self.workbench.allow_local_connection(false);
        let _ = self
            .coordinator
            .handle_event(DaemonEvent::RemoveSigoRequested);
        self.refresh_projection();
        self.workbench.stop_managed_daemon_only().await;
        Ok(self.refresh_projection())
    }

    /// Handles a tray item click (`"Open Sigo"`, `"Go offline"`, `"Go online"`, `"Quit Sigo"`).
    pub async fn click_tray_item(&self, label_or_id: &str) -> Result<TraySnapshot, ShellError> {
        let _ = self.menu_bar.record_click(label_or_id);
        match label_or_id {
            "Open Sigo" | "open-sigo" => {
                let _ = self.login_item.activate_window();
                self.workbench.window_demand().set_open(true);
                let _ = self.refresh_projection();
            }
            "Go offline" | "go-offline" => {
                let _ = self.go_offline().await;
            }
            "Go online" | "go-online" => {
                let _ = self.go_online().await;
            }
            "Quit Sigo" | "quit-sigo" => {
                let _ = self.request_quit(false).await?;
            }
            _ => {}
        }
        self.shell_store.with_hooks(|h| h.tray.clone())
    }

    /// Evaluates quit confirmation policy and triggers clean shutdown if approved (`DP-016`, `DP-017`).
    pub async fn request_quit(&self, force: bool) -> Result<QuitOutcome, ShellError> {
        let _guard = self.lifecycle.lock().await;
        let coord = self.coordinator.snapshot();
        let signed_in = self.account.snapshot().phase == "signedIn";
        let outcome = self
            .menu_bar
            .evaluate_quit(coord.holder, coord.phase, signed_in, force)?;
        if let QuitOutcome::Proceed {
            stop_managed_daemon,
        } = outcome
        {
            if stop_managed_daemon {
                let _ = self.host_port.stop_managed_daemon(coord.holder.pid());
                self.workbench.stop_managed_daemon_only().await;
            } else {
                // External CLI or OS user service stays running after Desktop quits!
                self.workbench.detach_without_stopping_daemon().await;
            }
            self.updater.apply_on_quit().await;
            self.shell_store.request_app_quit();
        }
        Ok(outcome)
    }

    /// Returns true when a `DF-05` test auto-answer is configured for quit confirmations.
    #[must_use]
    pub fn has_default_quit_answer(&self) -> bool {
        self.menu_bar.has_default_quit_answer()
    }

    /// Resolves an interactive native `AlertDialog` quit confirmation (`DF-05`, SIGO-1119).
    pub async fn resolve_quit_dialog(
        &self,
        dialog_id: u64,
        confirmed: bool,
    ) -> Result<QuitOutcome, ShellError> {
        let _guard = self.lifecycle.lock().await;
        let coord = self.coordinator.snapshot();
        let outcome = self.menu_bar.resolve_quit_dialog(dialog_id, confirmed)?;
        if let QuitOutcome::Proceed {
            stop_managed_daemon,
        } = outcome
        {
            if stop_managed_daemon {
                let _ = self.host_port.stop_managed_daemon(coord.holder.pid());
                self.workbench.stop_managed_daemon_only().await;
            } else {
                self.workbench.detach_without_stopping_daemon().await;
            }
            self.updater.apply_on_quit().await;
            self.shell_store.request_app_quit();
        }
        Ok(outcome)
    }

    /// Updates login-item preference from an explicit Settings toggle (`DP-020`).
    pub fn set_login_item_manual(&self, enabled: bool) -> ComputerSnapshot {
        let _ = self.login_item.set_manual(enabled);
        self.refresh_projection()
    }

    /// Updates login-item preference from a raw JSON payload (`DP-020` strict validation).
    pub fn set_login_item_json(
        &self,
        raw: &serde_json::Value,
    ) -> Result<LoginItemSnapshot, ShellError> {
        let snap = self.login_item.set_manual_json(raw)?;
        let _ = self.refresh_projection();
        Ok(snap)
    }

    /// Activates the window after a `--hidden` login launch (`DP-021`).
    pub fn activate_window(&self) -> ComputerSnapshot {
        let _ = self.login_item.activate_window();
        self.workbench.window_demand().set_open(true);
        self.refresh_projection()
    }

    /// Closes the main window while keeping the managed Host daemon running (`DP-016`).
    pub fn close_window(&self) -> ComputerSnapshot {
        let _ = self.login_item.close_window();
        self.workbench.window_demand().set_open(false);
        self.refresh_projection()
    }

    /// Simulates or applies a local core health tick (useful for verifying `Grace -> Reconnecting -> Warning`).
    pub async fn advance_core_health_event(
        &self,
        event: CoreHealthEvent,
    ) -> Result<ComputerSnapshot, ShellError> {
        if let Some(env) = self.workbench.active_environment() {
            env.apply_core_health_event(event).await;
            let _ = self.project_core_health(&env.subscribe_core_health().await, |_| true);
        }
        Ok(self.refresh_projection())
    }

    /// Copies the core health of the client into the snapshot when `accept` takes it, and returns it
    /// with the phase it replaced. The health is read under the write lock, so a slow caller cannot
    /// put an older phase back over a newer one.
    fn project_core_health(
        &self,
        health: &watch::Receiver<CoreHealthSnapshot>,
        accept: impl FnOnce(&CoreHealthSnapshot) -> bool,
    ) -> Option<(String, CoreHealthSnapshot)> {
        let mut guard = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let current = health.borrow().clone();
        if !accept(&current) {
            return None;
        }
        let previous = std::mem::replace(
            &mut guard.snapshot.core_phase,
            current.phase.label().to_owned(),
        );
        current
            .directory_freshness
            .clone_into(&mut guard.snapshot.directory_freshness);
        Some((previous, current))
    }

    /// Projects a core loss as it escalates on time alone. Recovery stays with the stream reader,
    /// which also reconnects terminals when it sees the phase return to `connected`.
    async fn project_core_loss(
        self,
        env: EnvironmentClient,
        cancel: CancellationToken,
        shutdown: CancellationToken,
    ) {
        let mut health = env.subscribe_core_health().await;
        loop {
            tokio::select! {
                () = cancel.cancelled() => return,
                () = shutdown.cancelled() => return,
                changed = health.changed() => if changed.is_err() { return },
            }
            let loss = |health: &CoreHealthSnapshot| {
                matches!(
                    health.phase,
                    CoreHealthKind::Reconnecting | CoreHealthKind::Warning
                )
            };
            if self
                .project_core_health(&health, loss)
                .is_none_or(|(previous, current)| previous == current.phase.label())
            {
                continue;
            }
            let _ = self.refresh_projection();
        }
    }

    fn require_env(&self) -> Result<EnvironmentClient, ShellError> {
        self.workbench
            .active_environment()
            .ok_or_else(|| ShellError::Workbench(String::from("local environment not connected")))
    }

    fn apply_core_state_projection(&self, state: &CoreStateSnapshot) {
        let mut guard = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard
            .snapshot
            .core_source_kind
            .clone_from(&state.current.source.kind);
        guard.snapshot.core_socket = state
            .current
            .source
            .sockets
            .first()
            .cloned()
            .unwrap_or_default();
        guard.snapshot.core_count = u32::try_from(state.candidates.len()).unwrap_or(u32::MAX);
        guard.snapshot.core_phase = match state.current.state.as_str() {
            "reachable" | "connected" => String::from("connected"),
            "not_found" => String::from("not_found"),
            _ if state.current.source.sockets.is_empty() => String::from("not_found"),
            _ => String::from("reconnecting"),
        };
    }

    fn refresh_projection(&self) -> ComputerSnapshot {
        crate::native_metrics::shared().record_projection_refresh();
        let coord = self.coordinator.snapshot();
        let login = self.login_item.snapshot();
        let signed_in = self.account.snapshot().phase == "signedIn";
        let tray = self
            .menu_bar
            .sync_tray(coord.holder, coord.phase, signed_in)
            .ok();
        if tray.is_some() {
            crate::native_metrics::shared().record_tray_projection_sync();
        }
        let power_state = self.power.current_state().label().to_owned();

        let env_snap = self.workbench.active_environment().map(|e| e.snapshot());
        let planned =
            coord.planned_restart_in_flight || env_snap.as_ref().is_some_and(|e| e.planned_restart);
        // Keep the single reconnecting banner visible across a daemon respawn until the Rust
        // Environment client reports its new generation connected and panes are resumed.
        let env_reconnecting = env_snap.as_ref().is_some_and(|env| {
            !env.connected
                && !env.planned_restart
                && !env.suppress_interruption_notice()
                && env.version_mismatch.is_none()
                && matches!(
                    env.state_label,
                    "reconnecting" | "connecting" | "handshaking"
                )
        });
        let transport_banner = (coord.transport_banner_visible || env_reconnecting) && !planned;

        let mut guard = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);

        if transport_banner && !guard.snapshot.transport_banner_visible {
            guard
                .interruption_notices
                .push(String::from("Reconnecting…"));
        }

        let persistent_failure = guard.persistent_failure;
        let previous = self.snapshot_tx.borrow().clone();
        let snap = &mut guard.snapshot;
        coord.phase.label().clone_into(&mut snap.service_phase);
        if persistent_failure
            && matches!(
                snap.service_phase.as_str(),
                "starting" | "running" | "degraded"
            )
        {
            snap.service_phase = String::from("attention");
        }
        let mismatch = self.workbench.local_protocol_mismatch();
        snap.incompatible_daemon_version = mismatch
            .as_ref()
            .and_then(|(_, version)| version.clone())
            .unwrap_or_default();
        snap.can_update_computer = snap.service_phase == "updateComputer"
            && should_manage_daemon()
            && self
                .workbench
                .bundled_runtime()
                .is_present(RuntimeSource::Bundle)
            && desktop_daemon_pid(&self.workbench.state_dir()).is_some();
        let service_connected = env_snap.as_ref().is_some_and(|env| env.connected);
        if matches!(snap.service_phase.as_str(), "offline" | "removed") {
            snap.startup_recovery = true;
        } else if !service_connected && !planned {
            if matches!(
                snap.service_phase.as_str(),
                "updateDesktop" | "updateComputer" | "attention" | "startFailed"
            ) {
                snap.startup_recovery = true;
            } else if self.started_at.elapsed() >= STARTUP_RECOVERY_DELAY && env_snap.is_none() {
                snap.startup_recovery = true;
                if snap.service_phase == "starting" && !snap.action_in_flight {
                    snap.service_phase = String::from("attention");
                }
            }
        } else if service_connected {
            snap.startup_recovery = false;
        }
        coord
            .holder
            .host_label()
            .clone_into(&mut snap.daemon_holder);
        snap.daemon_pid = env_snap
            .as_ref()
            .map(|e| e.daemon_pid)
            .filter(|&pid| pid > 0)
            .or_else(|| coord.holder.pid())
            .unwrap_or(0);
        snap.transport_banner_visible = transport_banner;
        snap.planned_restart_in_flight = planned;
        snap.power_state = power_state;
        snap.open_at_login = login.open_at_login;
        snap.login_item_policy = login.policy;
        snap.login_item_issue = login.issue;
        snap.started_hidden = login.started_hidden;
        snap.window_open = self.workbench.window_demand().is_open();
        if let Some(tray_snap) = tray {
            snap.tray_status = tray_snap.status;
        }
        snap.degraded_count = u32::try_from(coord.degraded.len()).unwrap_or(u32::MAX);
        snap.degraded_modules = coord
            .degraded
            .iter()
            .map(|module| DegradedModuleSnapshot {
                module: module.module.clone(),
                code: sigo_host_core::degraded_code_str(module.code).to_owned(),
                message: module.message.clone(),
                recovery_action: module.recovery_action.clone(),
            })
            .collect();
        snap.degraded_summary = coord
            .degraded
            .iter()
            .map(|d| format!("{}: {}", d.module, d.message))
            .collect::<Vec<_>>()
            .join("; ");

        if let Some(StartupHealthSummary::Failed {
            version,
            code,
            message,
            consecutive_failures,
            last_failure_at_ms,
            ..
        }) = &coord.startup_health
        {
            snap.startup_failure_version.clone_from(version);
            snap.startup_failure_code = code.clone().unwrap_or_default();
            snap.startup_failure_message.clone_from(message);
            snap.startup_failure_count = *consecutive_failures;
            snap.startup_failure_at_ms = *last_failure_at_ms;
        } else {
            snap.startup_failure_version.clear();
            snap.startup_failure_code.clear();
            snap.startup_failure_message.clear();
            snap.startup_failure_count = 0;
            snap.startup_failure_at_ms = 0;
        }
        if self.workbench.bundled_runtime().is_rejected()
            && !service_connected
            && !matches!(
                snap.service_phase.as_str(),
                "offline" | "removed" | "updateDesktop" | "updateComputer"
            )
        {
            // The runtime never ran, so its own startup health cannot explain this failure.
            snap.service_phase = String::from("startFailed");
            snap.startup_recovery = true;
            snap.startup_failure_version.clear();
            snap.startup_failure_code = String::from("runtime_rejected");
            snap.startup_failure_message = BundledRuntimeError::Rejected.to_string();
            snap.startup_failure_count = 0;
            snap.startup_failure_at_ms = 0;
        }

        let env_input_allowed = env_snap.as_ref().is_none_or(|env| {
            env.connected || env.planned_restart || env.suppress_interruption_notice()
        });
        let service_ready = !matches!(
            snap.service_phase.as_str(),
            "offline"
                | "removed"
                | "attention"
                | "startFailed"
                | "updateDesktop"
                | "updateComputer"
        );
        snap.input_allowed = service_ready
            && !transport_banner
            && env_input_allowed
            && matches!(snap.core_phase.as_str(), "connected" | "not_found");
        if *snap == previous {
            let out = snap.clone();
            drop(guard);
            self.workbench.set_all_pane_input_gated(!out.input_allowed);
            return out;
        }
        snap.revision = snap.revision.saturating_add(1);
        let out = snap.clone();
        drop(guard);

        self.workbench.set_all_pane_input_gated(!out.input_allowed);
        let _ = self.snapshot_tx.send_replace(out.clone());
        out
    }

    fn spawn_account_watcher(&self, runtime: &ShellRuntime) {
        let controller = self.clone();
        let shutdown = runtime.shutdown_token();
        let mut rx = self.account.subscribe();
        runtime.spawn_tracked(async move {
            let mut last_signed_in = rx.borrow().phase == "signedIn";
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    changed = rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                        let now_signed_in = rx.borrow_and_update().phase == "signedIn";
                        if now_signed_in != last_signed_in {
                            last_signed_in = now_signed_in;
                            let _ = tokio::task::block_in_place(|| {
                                if now_signed_in {
                                    controller.login_item.on_account_signed_in()
                                } else {
                                    controller.login_item.on_account_signed_out()
                                }
                            });
                            let _ = controller.refresh_projection();
                        }
                    }
                }
            }
        });
    }

    fn spawn_supervisor_loop(
        &self,
        runtime: &ShellRuntime,
        layout: LayoutController,
        scratch: crate::scratch::ScratchController,
        explainers: ExplainerReadyController,
    ) {
        let controller = self.clone();
        let shutdown = runtime.shutdown_token();
        let spawner = runtime.spawner();
        let handle = runtime.handle();
        runtime.spawn_tracked(async move {
            let task_tracker = TaskTracker::new();
            let supervisor_cancel = shutdown.child_token();
            let (tx, mut rx) = mpsc::unbounded_channel::<SupervisorEvent>();

            {
                let mut env_changes = controller.workbench.subscribe_environment();
                let tx = tx.clone();
                let cancel = supervisor_cancel.clone();
                task_tracker.spawn_on(
                    async move {
                        loop {
                            tokio::select! {
                                () = cancel.cancelled() => break,
                                changed = env_changes.changed() => {
                                    if changed.is_err() || tx.send(SupervisorEvent::EnvironmentChanged).is_err() {
                                        break;
                                    }
                                }
                            }
                        }
                    },
                    &handle,
                );
            }
            {
                let mut coord_changes = controller.coordinator.subscribe();
                let tx = tx.clone();
                let cancel = supervisor_cancel.clone();
                task_tracker.spawn_on(
                    async move {
                        loop {
                            tokio::select! {
                                () = cancel.cancelled() => break,
                                changed = coord_changes.changed() => {
                                    if changed.is_err() || tx.send(SupervisorEvent::CoordinatorChanged).is_err() {
                                        break;
                                    }
                                }
                            }
                        }
                    },
                    &handle,
                );
            }
            let _state_watch = spawn_state_directory_watch(&controller.workbench.state_dir(), tx.clone());

            let active_env = controller.workbench.active_environment();
            let mut state = SupervisorState::new(
                active_env.clone(),
                controller.coordinator.snapshot(),
                controller.started_at + STARTUP_RECOVERY_DELAY,
            );
            if let Some(env) = active_env {
                let snap = env.snapshot();
                state.env_snapshot = Some(snap.clone());
                state.env_watch_cancel = Some(spawn_environment_snapshot_watcher(
                    env.clone(),
                    tx.clone(),
                    &task_tracker,
                    &handle,
                    supervisor_cancel.clone(),
                ));
                state.stream_cancel = Some(controller.spawn_environment_stream_reader(
                    env.clone(),
                    &task_tracker,
                    &handle,
                    supervisor_cancel.clone(),
                    layout.clone(),
                    scratch.clone(),
                    explainers.clone(),
                    spawner.clone(),
                ));
                if snap.connected {
                    state.was_connected = true;
                    state.last_connected_generation = Some(snap.generation);
                    state.startup_deadline = None;
                    let _ = controller.sync_environment_locked().await;
                } else {
                    handle_supervisor_environment_snapshot(&controller, &mut state, &env, &snap)
                        .await;
                }
            } else {
                let _ = controller.sync_environment_locked().await;
            }
            let _ = controller.refresh_projection();

            loop {
                if shutdown.is_cancelled() {
                    break;
                }
                let now_unix = SystemClock.now();
                let restart_deadline = controller.coordinator.next_restart_at().map(|at| {
                    Instant::now() + at.saturating_duration_since(now_unix)
                });
                let next_deadline = [
                    restart_deadline,
                    state.persistent_deadline,
                    state.liveness_recheck_deadline,
                    state.startup_deadline,
                ]
                .into_iter()
                .flatten()
                .min();
                let timer = async {
                    match next_deadline {
                        Some(deadline) => {
                            tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)).await;
                        }
                        None => std::future::pending::<()>().await,
                    }
                };
                tokio::select! {
                    biased;
                    () = shutdown.cancelled() => break,
                    event = rx.recv() => {
                        let Some(event) = event else { break; };
                        match event {
                            SupervisorEvent::EnvironmentChanged => {
                                let next_env = controller.workbench.active_environment();
                                let same = match (&state.active_env, &next_env) {
                                    (Some(current), Some(next)) => current.same_client(next),
                                    (None, None) => true,
                                    _ => false,
                                };
                                if same {
                                    if next_env.is_none() {
                                        let _ = controller.sync_environment_locked().await;
                                        let _ = controller.refresh_projection();
                                    }
                                    continue;
                                }
                                if let Some(cancel) = state.env_watch_cancel.take() {
                                    cancel.cancel();
                                }
                                if let Some(cancel) = state.stream_cancel.take() {
                                    cancel.cancel();
                                }
                                state.reset_environment(next_env.clone(), controller.coordinator.snapshot());
                                if let Some(env) = next_env {
                                    let snap = env.snapshot();
                                    state.env_snapshot = Some(snap.clone());
                                    state.env_watch_cancel = Some(spawn_environment_snapshot_watcher(
                                        env.clone(),
                                        tx.clone(),
                                        &task_tracker,
                                        &handle,
                                        supervisor_cancel.clone(),
                                    ));
                                    state.stream_cancel = Some(controller.spawn_environment_stream_reader(
                                        env.clone(),
                                        &task_tracker,
                                        &handle,
                                        supervisor_cancel.clone(),
                                        layout.clone(),
                                        scratch.clone(),
                                        explainers.clone(),
                                        spawner.clone(),
                                    ));
                                if snap.connected {
                                    state.was_connected = true;
                                    state.last_connected_generation = Some(snap.generation);
                                    state.startup_deadline = None;
                                    if let Ok(_lifecycle) = controller.lifecycle.try_lock() {
                                        let _ = controller.sync_environment_locked().await;
                                    } else {
                                        let _ = controller.refresh_projection();
                                    }
                                } else {
                                        handle_supervisor_environment_snapshot(
                                            &controller,
                                            &mut state,
                                            &env,
                                            &snap,
                                        )
                                        .await;
                                    }
                                } else {
                                    if state.startup_deadline.is_none() {
                                        state.startup_deadline =
                                            Some(controller.started_at + STARTUP_RECOVERY_DELAY);
                                    }
                                    let _ = controller.sync_environment_locked().await;
                                }
                                let _ = controller.refresh_projection();
                            }
                            SupervisorEvent::CoordinatorChanged => {
                                let next = controller.coordinator.snapshot();
                                let prev = state.last_coord.clone();
                                if next != prev {
                                    state.last_coord = next.clone();
                                    apply_coordinator_transition(
                                        &controller,
                                        &prev,
                                        next,
                                        &mut state,
                                    )
                                    .await;
                                }
                            }
                            SupervisorEvent::StateDirChanged => {
                                if controller.workbench.active_environment().is_none() {
                                    let phase = controller.coordinator.snapshot().phase.label();
                                    if !matches!(phase, "offline" | "removed") {
                                        let _ = controller.sync_environment_locked().await;
                                        if !controller.snapshot().action_in_flight {
                                            let _ = controller.workbench.connect_available_local().await;
                                        }
                                        let _ = controller.refresh_projection();
                                    }
                                } else {
                                    let _ = controller.refresh_projection();
                                }
                            }
                            SupervisorEvent::EnvironmentSnapshot(env, snap) => {
                                if state
                                    .active_env
                                    .as_ref()
                                    .is_some_and(|active| active.same_client(&env))
                                {
                                    handle_supervisor_environment_snapshot(
                                        &controller,
                                        &mut state,
                                        &env,
                                        &snap,
                                    )
                                    .await;
                                }
                            }
                        }
                    }
                    () = timer => {
                        let now = Instant::now();
                        if restart_deadline.is_some_and(|deadline| now >= deadline) {
                            crate::native_metrics::shared().record_daemon_liveness_poll();
                            let prev = controller.coordinator.snapshot();
                            // It may verify the bundled runtime, which reads and hashes files.
                            let polled =
                                tokio::task::block_in_place(|| controller.coordinator.poll_liveness());
                            if let Ok(next) = polled {
                                apply_coordinator_transition(
                                    &controller,
                                    &prev,
                                    next,
                                    &mut state,
                                )
                                .await;
                            } else {
                                let _ = controller.refresh_projection();
                            }
                        }
                        if state
                            .liveness_recheck_deadline
                            .is_some_and(|deadline| now >= deadline)
                        {
                            state.liveness_recheck_deadline = None;
                            crate::native_metrics::shared().record_daemon_liveness_poll();
                            let prev = controller.coordinator.snapshot();
                            // It may verify the bundled runtime, which reads and hashes files.
                            let polled =
                                tokio::task::block_in_place(|| controller.coordinator.poll_liveness());
                            if let Ok(next) = polled {
                                let next_pid = next.holder.pid();
                                apply_coordinator_transition(
                                    &controller,
                                    &prev,
                                    next,
                                    &mut state,
                                )
                                .await;
                                if next_pid.is_some()
                                    && !controller
                                        .workbench
                                        .active_environment()
                                        .is_some_and(|env| env.snapshot().connected)
                                {
                                    state.liveness_recheck_deadline =
                                        Some(Instant::now() + Duration::from_millis(100));
                                }
                            }
                        }
                        if state.persistent_deadline.is_some_and(|deadline| now >= deadline) {
                            state.persistent_deadline = None;
                            if state.env_snapshot.as_ref().is_some_and(|snap| {
                                !snap.connected
                                    && !snap.planned_restart
                                    && !snap.suppress_interruption_notice()
                            }) {
                                controller.set_persistent_failure(true);
                            }
                            let _ = controller.refresh_projection();
                        }
                        if state.startup_deadline.is_some_and(|deadline| now >= deadline) {
                            state.startup_deadline = None;
                            let _ = controller.sync_environment_locked().await;
                            let _ = controller.refresh_projection();
                        }
                    }
                }
            }

            if let Some(cancel) = state.env_watch_cancel.take() {
                cancel.cancel();
            }
            if let Some(cancel) = state.stream_cancel.take() {
                cancel.cancel();
            }
            supervisor_cancel.cancel();
            task_tracker.close();
            task_tracker.wait().await;
        });
    }

    fn spawn_power_observer(&self, runtime: &ShellRuntime, mut power: PowerEventStream) {
        let controller = self.clone();
        let shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            loop {
                let event = tokio::select! {
                    () = shutdown.cancelled() => break,
                    event = power.next() => match event {
                        Some(event) => event,
                        None => break,
                    },
                };
                let _ = controller.report_power(event, None).await;
                let _ = controller.refresh_projection();
            }
        });
    }

    /// Reads the login item at launch and each time the app becomes active, because the user can
    /// change it in System Settings meanwhile. The old login item is removed on its own thread: it
    /// may wait for the user to answer macOS.
    fn spawn_login_item_observer(&self, runtime: &ShellRuntime) {
        let controller = self.clone();
        runtime.spawn_blocking_tracked(move || {
            let _ = controller.login_item.remove_legacy_item();
            let _ = controller.refresh_projection();
        });
        let controller = self.clone();
        let shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            let (tx, mut rx) = mpsc::unbounded_channel();
            #[cfg(target_os = "macos")]
            crate::appkit::login_item::observe_activation(tx.clone());
            let _ = tx.send(());
            drop(tx);
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    active = rx.recv() => if active.is_none() {
                        break;
                    },
                }
                let _ = tokio::task::block_in_place(|| controller.login_item.refresh());
                let _ = controller.refresh_projection();
            }
        });
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "stream reader task carries supervisor, layout, and scratch lifecycle handles"
    )]
    fn spawn_environment_stream_reader(
        &self,
        env: EnvironmentClient,
        tracker: &TaskTracker,
        handle: &tokio::runtime::Handle,
        shutdown: CancellationToken,
        layout: LayoutController,
        scratch: crate::scratch::ScratchController,
        explainers: ExplainerReadyController,
        spawner: RuntimeSpawner,
    ) -> CancellationToken {
        enum Wait {
            Cancelled,
            Changed(Result<(), watch::error::RecvError>),
            Event(Result<Option<EnvironmentStreamEvent>, EnvironmentClientError>),
        }

        let controller = self.clone();
        let cancel = CancellationToken::new();
        let task_cancel = cancel.clone();
        tracker.spawn_on(
            self.clone()
                .project_core_loss(env.clone(), cancel.clone(), shutdown.clone()),
            handle,
        );
        tracker.spawn_on(
            async move {
                let mut cursor = None;
                // The last generation on which the core was seen connected.
                let mut core_seen_on = None;
                let mut rx = env.subscribe();
                loop {
                    if task_cancel.is_cancelled() || shutdown.is_cancelled() {
                        break;
                    }
                    let snap = rx.borrow_and_update().clone();
                    if !snap.connected {
                        tokio::select! {
                            () = task_cancel.cancelled() => break,
                            () = shutdown.cancelled() => break,
                            changed = rx.changed() => {
                                if changed.is_err() {
                                    break;
                                }
                            }
                        }
                        continue;
                    }
                    let generation = snap.generation;
                    let stream = match env.stream_environment(cursor.clone()).await {
                        Ok(stream) => stream,
                        Err(err) if err.domain_code() == Some("core_unavailable") => {
                            // The local Host connection is healthy; only the core is unavailable.
                            // Retry after a cancellable delay until a core appears.
                            tokio::select! {
                                () = task_cancel.cancelled() => break,
                                () = shutdown.cancelled() => break,
                                () = tokio::time::sleep(Duration::from_millis(500)) => {}
                            }
                            continue;
                        }
                        Err(_) => {
                            tokio::select! {
                                () = task_cancel.cancelled() => break,
                                () = shutdown.cancelled() => break,
                                changed = rx.changed() => {
                                    if changed.is_err() {
                                        break;
                                    }
                                }
                            }
                            continue;
                        }
                    };
                    let mut active_stream = Some(stream);
                    loop {
                        let outcome = {
                            let Some(stream) = active_stream.as_ref() else {
                                break;
                            };
                            tokio::select! {
                                biased;
                                () = task_cancel.cancelled() => Wait::Cancelled,
                                () = shutdown.cancelled() => Wait::Cancelled,
                                changed = rx.changed() => Wait::Changed(changed),
                                event = stream.next_event() => Wait::Event(event),
                            }
                        };
                        match outcome {
                            Wait::Cancelled => {
                                if let Some(stream) = active_stream.take() {
                                    stream.close();
                                }
                                return;
                            }
                            Wait::Changed(changed) => {
                                if changed.is_err() {
                                    if let Some(stream) = active_stream.take() {
                                        stream.close();
                                    }
                                    return;
                                }
                                let next = rx.borrow_and_update().clone();
                                if !next.connected || next.generation != generation {
                                    if let Some(stream) = active_stream.take() {
                                        stream.close();
                                    }
                                    break;
                                }
                            }
                            Wait::Event(Ok(Some(event))) => {
                                if let EnvironmentStreamEvent::Heartbeat { superseded, .. } = event
                                {
                                    controller.workbench.observe_superseded(superseded);
                                    continue;
                                }
                                if let EnvironmentStreamEvent::ExplainerReady(ready) = event {
                                    explainers.observe(&env.snapshot().environment_id, ready);
                                    continue;
                                }
                                if let EnvironmentStreamEvent::CaughtUp {
                                    cursor: Some(ref resumed),
                                } = event
                                {
                                    cursor = Some(resumed.clone());
                                }
                                layout.observe_shell_completion(&env, &event, &spawner);
                                scratch.observe_environment_event(&env, &event);
                                if !env
                                    .ingest_stream_event_for_generation(&event, generation)
                                    .await
                                {
                                    if let Some(stream) = active_stream.take() {
                                        stream.close();
                                    }
                                    break;
                                }
                                let health = env.subscribe_core_health().await;
                                if !controller
                                    .workbench
                                    .active_environment()
                                    .is_some_and(|active| active.same_client(&env))
                                {
                                    if let Some(stream) = active_stream.take() {
                                        stream.close();
                                    }
                                    return;
                                }
                                let Some((previous_core_phase, core_snap)) =
                                    controller.project_core_health(&health, |_| true)
                                else {
                                    continue;
                                };
                                {
                                    let mut guard = controller
                                        .inner
                                        .write()
                                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                                    guard.snapshot.directory_event_count =
                                        guard.snapshot.directory_event_count.saturating_add(1);
                                    guard.connection_history.push(format!(
                                        "core:{} dir:{}",
                                        core_snap.phase.label(),
                                        core_snap.directory_freshness
                                    ));
                                }
                                if core_snap.phase == CoreHealthKind::Connected {
                                    controller.power.mark_idle();
                                    if previous_core_phase != "connected"
                                        && let Ok(_lifecycle) = controller.lifecycle.try_lock()
                                    {
                                        let workbench = &controller.workbench;
                                        // A new generation has already brought the streams back.
                                        // A core that left and came back on this one took them.
                                        let _ = if core_seen_on == Some(generation) {
                                            workbench.remount_terminal_session().await
                                        } else {
                                            workbench.recover_terminal_session().await
                                        };
                                        let _ = workbench.sync_store_snapshot();
                                    }
                                    core_seen_on = Some(generation);
                                }
                                let _ = controller.refresh_projection();
                            }
                            Wait::Event(Err(err))
                                if err.domain_code() == Some("core_unavailable") =>
                            {
                                // No local core exists yet. Keep the environment connection healthy;
                                // retry stream readiness after a cancellable delay or snapshot change.
                                if let Some(stream) = active_stream.take() {
                                    stream.close();
                                }
                                tokio::select! {
                                    () = task_cancel.cancelled() => return,
                                    () = shutdown.cancelled() => return,
                                    changed = rx.changed() => {
                                        if changed.is_err() {
                                            return;
                                        }
                                    }
                                    () = tokio::time::sleep(Duration::from_millis(500)) => {}
                                }
                                break;
                            }
                            Wait::Event(Ok(None) | Err(_)) => {
                                // Server streams may end or fail independently of the healthy local
                                // mux connection (for example a core-selection change closes the
                                // stream cleanly). Reopen on the same connection; socket EOF is
                                // observed by the connection close watcher.
                                if let Some(stream) = active_stream.take() {
                                    stream.close();
                                }
                                break;
                            }
                        }
                    }
                }
            },
            handle,
        );
        cancel
    }
}

#[derive(Clone)]
enum SupervisorEvent {
    EnvironmentChanged,
    CoordinatorChanged,
    StateDirChanged,
    EnvironmentSnapshot(EnvironmentClient, EnvironmentConnectionSnapshot),
}

struct SupervisorState {
    active_env: Option<EnvironmentClient>,
    env_snapshot: Option<EnvironmentConnectionSnapshot>,
    env_watch_cancel: Option<CancellationToken>,
    stream_cancel: Option<CancellationToken>,
    last_connected_generation: Option<u64>,
    was_connected: bool,
    disconnected_since: Option<Instant>,
    persistent_deadline: Option<Instant>,
    liveness_recheck_deadline: Option<Instant>,
    startup_deadline: Option<Instant>,
    last_coord: DaemonHostSnapshot,
}

impl SupervisorState {
    fn new(
        active_env: Option<EnvironmentClient>,
        last_coord: DaemonHostSnapshot,
        startup_deadline: Instant,
    ) -> Self {
        Self {
            active_env,
            env_snapshot: None,
            env_watch_cancel: None,
            stream_cancel: None,
            last_connected_generation: None,
            was_connected: false,
            disconnected_since: None,
            persistent_deadline: None,
            liveness_recheck_deadline: None,
            startup_deadline: Some(startup_deadline),
            last_coord,
        }
    }

    fn reset_environment(
        &mut self,
        active_env: Option<EnvironmentClient>,
        last_coord: DaemonHostSnapshot,
    ) {
        self.active_env = active_env;
        self.env_snapshot = None;
        self.last_connected_generation = None;
        self.was_connected = false;
        self.disconnected_since = None;
        self.persistent_deadline = None;
        self.liveness_recheck_deadline = None;
        self.startup_deadline = None;
        self.last_coord = last_coord;
    }
}

fn spawn_environment_snapshot_watcher(
    env: EnvironmentClient,
    tx: mpsc::UnboundedSender<SupervisorEvent>,
    tracker: &TaskTracker,
    handle: &tokio::runtime::Handle,
    shutdown: CancellationToken,
) -> CancellationToken {
    let cancel = CancellationToken::new();
    let task_cancel = cancel.clone();
    tracker.spawn_on(
        async move {
            let mut rx = env.subscribe();
            loop {
                tokio::select! {
                    () = task_cancel.cancelled() => break,
                    () = shutdown.cancelled() => break,
                    changed = rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                        let snap = rx.borrow_and_update().clone();
                        if tx
                            .send(SupervisorEvent::EnvironmentSnapshot(env.clone(), snap))
                            .is_err()
                        {
                            break;
                        }
                    }
                }
            }
        },
        handle,
    );
    cancel
}

fn spawn_state_directory_watch(
    state_dir: &Path,
    tx: mpsc::UnboundedSender<SupervisorEvent>,
) -> Option<FsWatch> {
    let socket_path = resolve_local_socket_endpoint(state_dir)
        .ok()
        .map(|endpoint| endpoint.path);
    let temp_root = std::env::temp_dir();
    let is_temp_or_private = |path: &Path| {
        path.starts_with("/tmp") || path.starts_with("/private/tmp") || path.starts_with(&temp_root)
    };
    let root = if state_dir.exists() {
        Some(state_dir.to_path_buf())
    } else if let Some(parent) = state_dir.parent()
        && parent.exists()
        && is_temp_or_private(parent)
    {
        Some(parent.to_path_buf())
    } else if let Some(socket_parent) = socket_path.as_ref().and_then(|path| path.parent())
        && socket_parent.exists()
        && is_temp_or_private(socket_parent)
    {
        Some(socket_parent.to_path_buf())
    } else {
        None
    }?;
    let root = std::fs::canonicalize(&root).unwrap_or(root);
    let watch_dir = state_dir.to_path_buf();
    let watch_socket = socket_path;
    let sink = Arc::new(move |event: FsEvent| {
        let relevant = match event {
            FsEvent::Overflow => true,
            FsEvent::Changed { path, .. } => {
                watch_socket.as_ref().is_some_and(|socket| path == *socket)
                    || path == watch_dir
                    || path
                        .file_name()
                        .and_then(|name| name.to_str())
                        .is_some_and(|name| name == "daemon.sock" || name == "daemon-health.json")
            }
        };
        if relevant {
            let _ = tx.send(SupervisorEvent::StateDirChanged);
        }
    });
    SystemFsWatcher
        .watch(
            &WatchScope {
                root,
                excluded: Vec::new(),
            },
            sink,
        )
        .ok()
}

async fn apply_coordinator_transition(
    controller: &ComputerController,
    previous: &DaemonHostSnapshot,
    next: DaemonHostSnapshot,
    state: &mut SupervisorState,
) {
    if *previous == next {
        state.last_coord = next;
        return;
    }
    state.last_coord = next.clone();
    let previous_pid = previous.holder.pid();
    let next_pid = next.holder.pid();
    if next_pid.is_none() || next_pid != previous_pid {
        state.liveness_recheck_deadline = None;
    }
    let planned_restart_in_flight = state
        .env_snapshot
        .as_ref()
        .is_some_and(|snap| snap.planned_restart || snap.suppress_interruption_notice());
    if previous_pid.is_some() && next_pid.is_none() && !planned_restart_in_flight {
        controller.workbench.set_all_pane_input_gated(true);
        if let Some(env) = controller.workbench.active_environment() {
            env.apply_core_health_event(CoreHealthEvent::CoreDisconnected {
                cause: CoreDisconnectCause::HostDaemonUnavailable,
            })
            .await;
            let _ = controller.project_core_health(&env.subscribe_core_health().await, |_| true);
        }
    }
    if next_pid.is_some() && next_pid != previous_pid {
        if let Some(env) = controller.workbench.active_environment() {
            if !env.snapshot().connected {
                env.request_reconnect();
            }
        } else if !matches!(next.phase.label(), "offline" | "removed")
            && !controller.snapshot().action_in_flight
        {
            let _ = controller.workbench.connect_available_local().await;
        }
    }
    if matches!(next.phase.label(), "offline" | "removed")
        && let Some(cancel) = state.stream_cancel.take()
    {
        cancel.cancel();
    }
    let _ = controller.refresh_projection();
}

async fn handle_supervisor_environment_snapshot(
    controller: &ComputerController,
    state: &mut SupervisorState,
    env: &EnvironmentClient,
    snap: &EnvironmentConnectionSnapshot,
) {
    state.env_snapshot = Some(snap.clone());
    if let Some(mismatch) = &snap.version_mismatch {
        controller.workbench.observe_local_protocol_mismatch(Some((
            mismatch.update_desktop,
            mismatch.daemon_version.clone(),
        )));
        let _ = controller
            .coordinator
            .handle_event(DaemonEvent::ProtocolMismatch {
                update_desktop: mismatch.update_desktop,
            });
        controller.clear_persistent_failure();
        state.persistent_deadline = None;
    } else if snap.connected {
        controller.workbench.observe_local_protocol_mismatch(None);
        if matches!(
            controller.coordinator.snapshot().phase.label(),
            "updateDesktop" | "updateComputer"
        ) {
            let _ = controller
                .coordinator
                .handle_event(DaemonEvent::GoOnlineRequested { can_manage: false });
        }
    }

    if snap.connected {
        let previous_generation = state.last_connected_generation;
        let was_connected = state.was_connected;
        state.was_connected = true;
        state.disconnected_since = None;
        state.persistent_deadline = None;
        state.liveness_recheck_deadline = None;
        state.startup_deadline = None;
        controller.clear_persistent_failure();
        let new_generation = previous_generation != Some(snap.generation);
        state.last_connected_generation = Some(snap.generation);
        if new_generation {
            if let Ok(_lifecycle) = controller.lifecycle.try_lock() {
                let _ = controller.sync_environment_locked().await;
                // The terminal session follows the generation by itself. Only a window that opened
                // while there was no connection still has its streams suspended.
                let _ = controller.workbench.resume_window_work().await;
                if previous_generation.is_some() && !was_connected {
                    let _ = controller.workbench.sync_store_snapshot();
                }
            } else {
                let _ = controller.refresh_projection();
            }
        }
    } else {
        let was_connected = state.was_connected;
        state.was_connected = false;
        if !snap.planned_restart && !snap.suppress_interruption_notice() {
            if state.disconnected_since.is_none() {
                state.disconnected_since = Some(Instant::now());
                if state.persistent_deadline.is_none() {
                    state.persistent_deadline = Some(Instant::now() + STARTUP_RECOVERY_DELAY);
                }
            }
            if snap.state_label == "failed" && snap.version_mismatch.is_none() {
                controller.set_persistent_failure(true);
                state.persistent_deadline = None;
            }
        } else if snap.planned_restart {
            state.disconnected_since = None;
            state.persistent_deadline = None;
        }

        if was_connected {
            // The Rust Environment client observed the socket close/error event; check whether the
            // service holder exited and gate input immediately rather than polling on a timer.
            crate::native_metrics::shared().record_daemon_liveness_poll();
            let previous_coord = controller.coordinator.snapshot();
            // It may verify the bundled runtime, which reads and hashes files.
            let polled = tokio::task::block_in_place(|| controller.coordinator.poll_liveness());
            if let Ok(next) = polled {
                let next_pid = next.holder.pid();
                apply_coordinator_transition(controller, &previous_coord, next, state).await;
                // Active socket EOF may arrive a few milliseconds before the process is reapable.
                // Recheck only while disconnected (transitional) and the holder still appears alive.
                if next_pid.is_some() && !env.snapshot().connected {
                    state.liveness_recheck_deadline =
                        Some(Instant::now() + Duration::from_millis(100));
                }
            }
            if !snap.planned_restart && !snap.suppress_interruption_notice() {
                controller.workbench.set_all_pane_input_gated(true);
                env.apply_core_health_event(CoreHealthEvent::CoreDisconnected {
                    cause: CoreDisconnectCause::HostDaemonUnavailable,
                })
                .await;
                let _ =
                    controller.project_core_health(&env.subscribe_core_health().await, |_| true);
            }
        }
    }
    let _ = controller.refresh_projection();
}

fn should_manage_daemon() -> bool {
    if std::env::var("SIGO_MANAGE_HOST_DAEMON").as_deref() == Ok("0") {
        return false;
    }
    if std::env::var("SIGO_DESKTOP_DAEMON_MODE").as_deref() == Ok("external") {
        return false;
    }
    true
}

fn configured_restart_backoff() -> BackoffConfig {
    let custom = std::env::var(TEST_RESTART_MS_ENV)
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|&ms| ms > 0);
    if let Some(ms) = custom {
        BackoffConfig {
            initial_ms: ms,
            max_ms: ms.max(1_000),
            max_jitter_percent: 0,
        }
    } else {
        BackoffConfig {
            initial_ms: 250,
            max_ms: 5_000,
            max_jitter_percent: 20,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};

    use super::*;
    use crate::bundled_runtime::BundledRuntime;
    use crate::bundled_runtime::testing::FakeRuntime;

    fn host_port(fake: &FakeRuntime, trusted: bool) -> LocalDaemonHostPort {
        let store = ShellStore::new();
        let runtime = BundledRuntime::enforcing(fake.executable(), move |_| trusted);
        let login_item =
            LoginItemStore::stubbed(fake.state_dir().join("login-item.json"), store.clone());
        LocalDaemonHostPort::new(login_item, WorkbenchManager::with_runtime(store, runtime))
    }

    #[tokio::test]
    async fn respawning_the_daemon_verifies_the_runtime_first() {
        let fake = FakeRuntime::new("exec sleep 30");
        let rejected = host_port(&fake, false);
        let error = rejected
            .spawn_managed_daemon(&fake.state_dir())
            .expect_err("an untrusted runtime must not start");
        assert!(error.to_string().contains("Reinstall Sigo"), "{error}");
        assert_eq!(rejected.tracked_managed_pid(), None);
        assert_eq!(fake.recorded(), None);

        let trusted = host_port(&fake, true);
        let pid = trusted
            .spawn_managed_daemon(&fake.state_dir())
            .expect("a trusted runtime starts");
        assert_eq!(fake.wait_recorded().await, "desktop daemon run");
        trusted.stop_managed_daemon(Some(pid)).expect("stop");
    }

    /// A controller bound to the state directory of `fake`. `trust` rejects the first check, so
    /// connecting binds the directory without starting a daemon.
    fn computer_controller(
        runtime: &ShellRuntime,
        fake: &FakeRuntime,
        trust: impl Fn(&Path) -> bool + Send + Sync + 'static,
    ) -> ComputerController {
        let store = ShellStore::new();
        let workbench = WorkbenchManager::with_runtime(
            store.clone(),
            BundledRuntime::enforcing(fake.executable(), trust),
        );
        let account = AccountController::from_env_with_override(runtime, store.clone(), None)
            .expect("account");
        runtime
            .handle()
            .block_on(
                workbench.dispatch_intent_async(crate::state::ShellIntent::ConnectLocal {
                    state_dir: Some(fake.state_dir().to_string_lossy().into_owned()),
                }),
            )
            .expect_err("an untrusted runtime must not start");
        ComputerController::from_env(
            workbench,
            account,
            store.clone(),
            UpdaterStore::disabled(store),
        )
    }

    #[test]
    fn install_sigo_command_runs_the_bundled_runtime_and_reports_its_result() {
        let runtime = ShellRuntime::new().expect("runtime");
        let install = |then: &str, limit| {
            let fake = FakeRuntime::new(then);
            let trusted = Arc::new(AtomicBool::new(false));
            let controller = computer_controller(&runtime, &fake, {
                let trusted = Arc::clone(&trusted);
                move |_| trusted.load(Ordering::Relaxed)
            });
            trusted.store(true, Ordering::Relaxed);
            assert!(controller.can_install_sigo_command());
            let outcome = runtime
                .handle()
                .block_on(controller.install_sigo_command_within(limit));
            // The script records into `SIGO_STATE_DIR` and starts the line with `SIGO_DAEMON_HOST`.
            (outcome, fake.recorded())
        };
        let ran = Some(String::from("desktop update --bootstrap --install-command"));
        let limit = Duration::from_secs(20);

        assert_eq!(
            install("exit 0", limit),
            (InstallCommandOutcome::Installed, ran.clone())
        );
        assert_eq!(
            install("exit 1", limit),
            (InstallCommandOutcome::Failed, ran.clone())
        );
        assert_eq!(
            install("exec sleep 60", Duration::from_secs(2)),
            (InstallCommandOutcome::Failed, ran)
        );
    }

    #[test]
    fn install_sigo_command_never_runs_a_rejected_runtime() {
        let fake = FakeRuntime::new("exit 0");
        let runtime = ShellRuntime::new().expect("runtime");
        let controller = computer_controller(&runtime, &fake, |_| false);
        assert_eq!(
            runtime.handle().block_on(controller.install_sigo_command()),
            InstallCommandOutcome::Failed
        );
        assert_eq!(fake.recorded(), None);
    }

    #[test]
    fn a_rejected_runtime_cannot_update_the_computer_and_the_shell_says_what_to_do() {
        let fake = FakeRuntime::new("exit 0");
        let runtime = ShellRuntime::new().expect("runtime");
        let controller = computer_controller(&runtime, &fake, |_| false);

        let error = runtime
            .handle()
            .block_on(controller.install_computer_runtime())
            .expect_err("an untrusted runtime must not install itself");
        assert!(error.to_string().contains("Reinstall Sigo"), "{error}");
        assert_eq!(fake.recorded(), None);

        let snapshot = controller.refresh_projection();
        assert_eq!(snapshot.service_phase, "startFailed");
        assert!(snapshot.startup_recovery);
        assert_eq!(snapshot.startup_failure_code, "runtime_rejected");
        assert!(snapshot.startup_failure_message.contains("Reinstall Sigo"));
        assert!(!snapshot.input_allowed);
    }

    #[test]
    fn a_core_phase_read_before_a_newer_one_is_not_projected() {
        let runtime = ShellRuntime::new().expect("runtime");
        let store = ShellStore::new();
        let workbench = WorkbenchManager::new(store.clone());
        let account = AccountController::from_env_with_override(&runtime, store.clone(), None)
            .expect("account");
        let controller = ComputerController::from_env(
            workbench,
            account,
            store.clone(),
            UpdaterStore::disabled(store),
        );
        let health = |phase| CoreHealthSnapshot {
            phase,
            ..CoreHealthSnapshot::default()
        };
        let (tx, rx) = watch::channel(health(CoreHealthKind::Warning));

        let guard = controller.inner.write().unwrap();
        let slow = std::thread::spawn({
            let controller = controller.clone();
            move || controller.project_core_health(&rx, |_| true)
        });
        // The slow caller waits for the lock while the core recovers.
        std::thread::sleep(Duration::from_millis(50));
        tx.send_replace(health(CoreHealthKind::Connected));
        drop(guard);
        let (_, projected) = slow.join().unwrap().expect("accepted");
        assert_eq!(projected.phase, CoreHealthKind::Connected);
        assert_eq!(
            controller.inner.read().unwrap().snapshot.core_phase,
            "connected"
        );
    }
}
