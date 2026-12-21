//! Layer 4 Host daemon supervisor, `CoreManagementService` / `EnvironmentStreamService`
//! coordinator, and `ComputerSnapshot` projection for `sigo-native` (ADR-0087, SIGO-1054).
//!
//! 100% safe Rust (zero `unsafe` blocks, zero `sigo-protocol` types). Coordinates:
//! - Bundled Host daemon child process supervision and `PrepareRestart` replacement PID tracking
//! - External CLI Host daemon detection and automatic failover/takeover when CLI exits (`DP-003`)
//! - Unexpected daemon exit recovery with single reconnecting banner & input gating (`DP-024`, `DP-025`)
//! - Seamless `TerminalSession::reconnect_on` stream resume with `MountMode::Resume` (`DP-023`, `DP-030`)
//! - Multi-core discovery, persisted core selection, core-lost grace/warning/retry (`DP-010..014`, `DP-029`)
//! - Event-driven `EnvironmentStreamService` directory projection & slow-directory tolerance (`DP-002`, `DP-015`)
//! - System sleep/wake forwarding (`ReportCorePower`), startup health diagnostics, degraded modules (`DP-001`, `DP-005`, `DP-006`)
//! - Distinct `Go offline`, `Go online`, `Remove Sigo`, and quit confirmation lifecycles (`DP-007..009`, `DP-016..017`, `DP-022`)

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::{
    BackoffConfig, CoreDisconnectCause, CoreHealthEvent, CoreLogEntryInfo, CorePowerEvent,
    CorePowerReport, CoreSelectOutcomeInfo, CoreStateSnapshot, DaemonEvent, DaemonHolder,
    DaemonHostCoordinator, DaemonHostPort, DegradedCapabilityInfo, EnvironmentClient,
    EnvironmentClientError, EnvironmentStreamEvent, HostDaemonStatusInfo, LocalEnvironmentInfo,
    PrepareRestartInfo, StartupHealthSummary,
};
use sigo_host_core::{
    daemon_registration, desktop_daemon_pid, read_startup_health, resolve_current_runtime,
    uninstall_service,
};
use sigo_platform::process::{Signal, is_process_alive, signal_process};
use sigo_types::time::SystemClock;
use tokio::sync::watch;

use crate::account::AccountController;
use crate::layout::LayoutController;
use crate::login_item::{LoginItemSnapshot, LoginItemStore};
use crate::menu_bar::{MenuBarController, QuitOutcome};
use crate::power::PowerMonitor;
use crate::runtime::{RuntimeSpawner, ShellRuntime};
use crate::state::{ShellError, ShellStore, TraySnapshot};
use crate::workbench::WorkbenchManager;

/// Test-mode environment variable controlling managed daemon respawn backoff delay (`DP-024`).
const TEST_RESTART_MS_ENV: &str = "SIGO_TEST_HOST_DAEMON_RESTART_MS";
const STARTUP_RECOVERY_DELAY: Duration = Duration::from_secs(10);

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
        let daemon_bin = resolve_bundled_daemon_bin().ok_or_else(|| {
            EnvironmentClientError::Transport(String::from("bundled Host daemon binary not found"))
        })?;
        let _ = std::fs::create_dir_all(state_dir);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(state_dir, std::fs::Permissions::from_mode(0o700));
        }

        let mut cmd = Command::new(&daemon_bin);
        cmd.args(["daemon", "run"])
            .env("SIGO_DAEMON_HOST", "desktop")
            .env("SIGO_STATE_DIR", state_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let child = cmd.spawn().map_err(|err| {
            EnvironmentClientError::Transport(format!(
                "failed to spawn managed Host daemon {}: {err}",
                daemon_bin.display()
            ))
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
}

/// Top-level `This computer` controller wired into `sigo-native`'s composition root.
#[derive(Clone)]
pub struct ComputerController {
    started_at: Instant,
    workbench: WorkbenchManager,
    account: AccountController,
    shell_store: ShellStore,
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
    ) -> Self {
        let state_dir = workbench.state_dir();
        let login_item = LoginItemStore::from_env(&state_dir, shell_store.clone());
        let menu_bar = MenuBarController::new(shell_store.clone());
        let power = PowerMonitor::new();
        let host_port = Arc::new(LocalDaemonHostPort::new(
            login_item.clone(),
            workbench.clone(),
        ));
        let can_manage = should_manage_daemon() && resolve_bundled_daemon_bin().is_some();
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
            started_hidden: login_snap.started_hidden,
            window_open: login_snap.window_open,
            ..ComputerSnapshot::default()
        };
        let (snapshot_tx, _) = watch::channel(initial.clone());
        let controller = Self {
            started_at: Instant::now(),
            workbench,
            account,
            shell_store,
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
            })),
            snapshot_tx,
        };
        let _ = controller.refresh_projection();
        controller
    }

    /// Starts tracked background tasks watching account sign-in/out, daemon holder liveness,
    /// startup health recovery, and event-driven `EnvironmentStreamService` projection.
    pub fn start(&self, runtime: &ShellRuntime, layout: LayoutController) {
        self.spawn_account_watcher(runtime);
        self.spawn_supervisor_loop(runtime, layout);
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
            let _ = self.coordinator.refresh_startup_health();
            if let Some((update_desktop, _)) = self.workbench.local_protocol_mismatch() {
                let _ = self
                    .coordinator
                    .handle_event(DaemonEvent::ProtocolMismatch { update_desktop });
            } else if matches!(
                self.coordinator.snapshot().phase.label(),
                "updateDesktop" | "updateComputer"
            ) {
                let _ = self
                    .coordinator
                    .handle_event(DaemonEvent::GoOnlineRequested { can_manage: false });
                let _ = self.coordinator.refresh_startup_health();
            }
            return Ok(self.refresh_projection());
        };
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

        // Wait until the replacement daemon answers `Hello`/`Status` with `handoff.new_pid`.
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            if let Ok(status) = env.status().await
                && status
                    .daemon
                    .as_ref()
                    .is_some_and(|d| d.pid == handoff.new_pid)
            {
                break;
            }
            if Instant::now() >= deadline {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }

        // Seamlessly resume all mounted panes on the replacement daemon without losing history.
        let _ = self.workbench.reconnect_terminal_session().await;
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
        self.workbench.reconnect_terminal_session().await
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
        let bundle = resolve_configured_or_bundle_daemon_bin().ok_or_else(|| {
            ShellError::Workbench(String::from("Bundled computer service unavailable."))
        })?;
        let old_pid = desktop_daemon_pid(&state_dir).ok_or_else(|| {
            ShellError::Workbench(String::from(
                "Desktop does not manage this computer service",
            ))
        })?;
        self.workbench.allow_local_connection(false);
        let outcome = tokio::task::spawn_blocking(move || {
            Command::new(bundle)
                .args(["update", "--bootstrap"])
                .env("SIGO_STATE_DIR", state_dir)
                .env("SIGO_DAEMON_HOST", "desktop")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
        })
        .await;
        self.workbench.allow_local_connection(true);
        if let Some(pid) = desktop_daemon_pid(&self.workbench.state_dir())
            && pid != old_pid
        {
            self.host_port.adopt_replacement_pid(pid);
            self.workbench.adopt_managed_daemon_pid(pid);
        }
        let status = outcome
            .map_err(|err| ShellError::Workbench(err.to_string()))?
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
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
        drop(guard);
        self.refresh_projection();
        true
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
            self.shell_store.request_app_quit();
        }
        Ok(outcome)
    }

    /// Returns the latest canonical `DeskComputerTray` projection (`DF-06`, SIGO-1119).
    pub fn tray_snapshot(&self) -> Result<TraySnapshot, ShellError> {
        self.shell_store.with_hooks(|h| h.tray.clone())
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
        self.refresh_projection()
    }

    /// Closes the main window while keeping the managed Host daemon running (`DP-016`).
    pub fn close_window(&self) -> ComputerSnapshot {
        let _ = self.login_item.close_window();
        self.refresh_projection()
    }

    /// Simulates or applies a local core health tick (useful for verifying `Grace -> Reconnecting -> Warning`).
    pub async fn advance_core_health_event(
        &self,
        event: CoreHealthEvent,
    ) -> Result<ComputerSnapshot, ShellError> {
        if let Some(env) = self.workbench.active_environment() {
            env.apply_core_health_event(event).await;
            let core_snap = env.core_health_snapshot().await;
            let mut guard = self
                .inner
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            core_snap.phase.clone_into(&mut guard.snapshot.core_phase);
            core_snap
                .directory_freshness
                .clone_into(&mut guard.snapshot.directory_freshness);
        }
        Ok(self.refresh_projection())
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
        let coord = self.coordinator.snapshot();
        let login = self.login_item.snapshot();
        let signed_in = self.account.snapshot().phase == "signedIn";
        let tray = self
            .menu_bar
            .sync_tray(coord.holder, coord.phase, signed_in)
            .ok();
        let power_state = self.power.current_state().label().to_owned();

        let env_snap = self.workbench.active_environment().map(|e| e.snapshot());
        let planned =
            coord.planned_restart_in_flight || env_snap.as_ref().is_some_and(|e| e.planned_restart);
        let transport_banner = coord.transport_banner_visible && !planned;

        let mut guard = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);

        if transport_banner && !guard.snapshot.transport_banner_visible {
            guard
                .interruption_notices
                .push(String::from("Reconnecting…"));
        }

        let snap = &mut guard.snapshot;
        coord.phase.label().clone_into(&mut snap.service_phase);
        let mismatch = self.workbench.local_protocol_mismatch();
        snap.incompatible_daemon_version = mismatch
            .as_ref()
            .and_then(|(_, version)| version.clone())
            .unwrap_or_default();
        snap.can_update_computer = snap.service_phase == "updateComputer"
            && should_manage_daemon()
            && resolve_configured_or_bundle_daemon_bin().is_some()
            && desktop_daemon_pid(&self.workbench.state_dir()).is_some();
        let service_connected = env_snap.as_ref().is_some_and(|env| env.connected);
        if matches!(snap.service_phase.as_str(), "offline" | "removed") {
            snap.startup_recovery = true;
        } else if !service_connected && !planned {
            if matches!(
                snap.service_phase.as_str(),
                "updateDesktop" | "updateComputer"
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
        snap.started_hidden = login.started_hidden;
        snap.window_open = login.window_open;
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

        match &coord.startup_health {
            Some(StartupHealthSummary::Failed {
                version,
                code,
                message,
                consecutive_failures,
                last_failure_at_ms,
                ..
            }) => {
                snap.startup_failure_version.clone_from(version);
                snap.startup_failure_code = code.clone().unwrap_or_default();
                snap.startup_failure_message.clone_from(message);
                snap.startup_failure_count = *consecutive_failures;
                snap.startup_failure_at_ms = *last_failure_at_ms;
            }
            _ => {
                snap.startup_failure_version.clear();
                snap.startup_failure_code.clear();
                snap.startup_failure_message.clear();
                snap.startup_failure_count = 0;
                snap.startup_failure_at_ms = 0;
            }
        }

        snap.input_allowed = !matches!(snap.service_phase.as_str(), "offline" | "removed")
            && !transport_banner
            && matches!(snap.core_phase.as_str(), "connected" | "not_found");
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
                            if now_signed_in {
                                let _ = controller.login_item.on_account_signed_in();
                            } else {
                                let _ = controller.login_item.on_account_signed_out();
                            }
                            let _ = controller.refresh_projection();
                        }
                    }
                }
            }
        });
    }

    fn spawn_supervisor_loop(&self, runtime: &ShellRuntime, layout: LayoutController) {
        let controller = self.clone();
        let shutdown = runtime.shutdown_token();
        let spawner = runtime.spawner();
        runtime.spawn_tracked(async move {
            let stream_tracker = tokio_util::task::TaskTracker::new();
            let mut stream_task: Option<(EnvironmentClient, tokio::task::JoinHandle<()>)> = None;
            let mut last_probe = Instant::now();
            let mut last_degraded_refresh = Instant::now();
            let mut probe_task: Option<tokio::task::JoinHandle<()>> = None;
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    () = tokio::time::sleep(Duration::from_millis(250)) => {}
                }
                if shutdown.is_cancelled() {
                    break;
                }
                let Ok(_guard) = controller.lifecycle.try_lock() else {
                    let _ = controller.refresh_projection();
                    continue;
                };
                if matches!(
                    controller.coordinator.snapshot().phase.label(),
                    "offline" | "removed"
                ) {
                    if let Some((_, task)) = stream_task.take() {
                        task.abort();
                    }
                    continue;
                }

                // 1. Poll daemon holder liveness and respawn timers (DP-003, DP-024, DP-025).
                let prev = controller.coordinator.snapshot();
                if let Ok(next) = controller.coordinator.poll_liveness() {
                    let recovered_new_holder =
                        next.holder.pid().is_some() && next.holder.pid() != prev.holder.pid();
                    let lost_holder = prev.holder.pid().is_some() && next.holder.pid().is_none();

                    if lost_holder {
                        controller.workbench.set_all_pane_input_gated(true);
                        if let Some(env) = controller.workbench.active_environment() {
                            env.apply_core_health_event(CoreHealthEvent::CoreDisconnected {
                                cause: CoreDisconnectCause::HostDaemonUnavailable,
                            })
                            .await;
                        }
                    }
                    if recovered_new_holder {
                        // Wait briefly for the newly spawned daemon socket, then reconnect streams!
                        let _ = controller.wait_and_resume_after_respawn().await;
                    }
                }

                // 2. Sync status/degraded/startup-health when connected or recovering (DP-005, DP-006).
                if let Some(env) = controller.workbench.active_environment() {
                    let env_snap = env.snapshot();
                    if env_snap.connected {
                        tokio::select! {
                            () = shutdown.cancelled() => break,
                            result = controller.workbench.recover_terminal_session(&env) => {
                                if let Err(error) = result {
                                    tracing::debug!(%error, "terminal session recovery will retry");
                                }
                            }
                        }
                        if stream_task.as_ref().is_none_or(|(active, task)| {
                            !active.same_client(&env) || task.is_finished()
                        }) {
                            if let Some((_, task)) = stream_task.take() {
                                task.abort();
                            }
                            let task = controller.spawn_environment_stream_reader(
                                env.clone(),
                                &stream_tracker,
                                shutdown.clone(),
                                layout.clone(),
                                spawner.clone(),
                            );
                            stream_task = Some((env.clone(), task));
                        }
                        if controller.coordinator.snapshot().holder == DaemonHolder::None
                            || matches!(
                                controller.coordinator.snapshot().phase.label(),
                                "updateDesktop" | "updateComputer"
                            )
                            || (!controller.coordinator.snapshot().degraded.is_empty()
                                && last_degraded_refresh.elapsed() >= Duration::from_secs(5))
                        {
                            let _ = controller.sync_environment_locked().await;
                            last_degraded_refresh = Instant::now();
                        }
                    } else if env_snap.state_label == "reconnecting"
                        && !env_snap.suppress_interruption_notice()
                    {
                        controller.workbench.set_all_pane_input_gated(true);
                    }
                } else {
                    if let Some((_, task)) = stream_task.take() {
                        task.abort();
                    }
                    let _ = controller.sync_environment_locked().await;
                    let phase = controller.coordinator.snapshot().phase.label();
                    if !matches!(phase, "offline" | "removed")
                        && !controller.snapshot().action_in_flight
                        && last_probe.elapsed() >= Duration::from_secs(1)
                        && probe_task
                            .as_ref()
                            .is_none_or(tokio::task::JoinHandle::is_finished)
                    {
                        last_probe = Instant::now();
                        let probe = controller.clone();
                        let cancellation = shutdown.clone();
                        probe_task = Some(stream_tracker.spawn(async move {
                            let _guard = probe.lifecycle.lock().await;
                            if matches!(
                                probe.coordinator.snapshot().phase.label(),
                                "offline" | "removed"
                            ) || probe.snapshot().action_in_flight
                            {
                                return;
                            }
                            tokio::select! {
                                () = cancellation.cancelled() => {}
                                _ = probe.workbench.connect_available_local() => {}
                            }
                        }));
                    }
                }

                let _ = controller.refresh_projection();
            }
            stream_tracker.close();
            stream_tracker.wait().await;
        });
    }

    fn spawn_environment_stream_reader(
        &self,
        env: EnvironmentClient,
        tracker: &tokio_util::task::TaskTracker,
        shutdown: tokio_util::sync::CancellationToken,
        layout: LayoutController,
        spawner: RuntimeSpawner,
    ) -> tokio::task::JoinHandle<()> {
        let controller = self.clone();
        tracker.spawn(async move {
            let mut cursor = None;
            loop {
                if shutdown.is_cancelled() {
                    break;
                }
                let Ok(stream) = env.stream_environment(cursor.clone()).await else {
                    tokio::select! {
                        () = shutdown.cancelled() => break,
                        () = tokio::time::sleep(Duration::from_millis(500)) => continue,
                    }
                };
                loop {
                    let next = tokio::select! {
                        () = shutdown.cancelled() => {
                            stream.close();
                            return;
                        }
                        ev = stream.next_event() => ev,
                    };
                    match next {
                        Ok(Some(event)) => {
                            if let EnvironmentStreamEvent::CaughtUp {
                                cursor: Some(ref c),
                            } = event
                            {
                                cursor = Some(c.clone());
                            }
                            layout.observe_shell_completion(&env, &event, &spawner);
                            env.ingest_stream_event(&event).await;
                            let core_snap = env.core_health_snapshot().await;
                            if !controller
                                .workbench
                                .active_environment()
                                .is_some_and(|active| active.same_client(&env))
                            {
                                return;
                            }
                            {
                                let mut guard = controller
                                    .inner
                                    .write()
                                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                                core_snap.phase.clone_into(&mut guard.snapshot.core_phase);
                                core_snap
                                    .directory_freshness
                                    .clone_into(&mut guard.snapshot.directory_freshness);
                                guard.snapshot.directory_event_count =
                                    guard.snapshot.directory_event_count.saturating_add(1);
                                guard.connection_history.push(format!(
                                    "core:{} dir:{}",
                                    core_snap.phase, core_snap.directory_freshness
                                ));
                            }
                            if core_snap.phase == "connected" {
                                controller.power.mark_idle();
                            }
                            let _ = controller.refresh_projection();
                        }
                        Ok(None) | Err(_) => {
                            stream.close();
                            break;
                        }
                    }
                }
            }
        })
    }

    async fn wait_and_resume_after_respawn(&self) -> Result<(), ShellError> {
        let deadline = Instant::now() + Duration::from_secs(15);
        while Instant::now() < deadline {
            if let Some(env) = self.workbench.active_environment() {
                env.request_reconnect();
                if env.status().await.is_ok() {
                    let _ = self.workbench.reconnect_terminal_session().await;
                    let _ = self.sync_environment_locked().await;
                    let _ = self.workbench.sync_store_snapshot();
                    return Ok(());
                }
            } else if self
                .workbench
                .dispatch_intent_async(crate::state::ShellIntent::ConnectLocal { state_dir: None })
                .await
                .is_ok()
            {
                let _ = self.sync_environment_locked().await;
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        Ok(())
    }
}

/// Locates a Host daemon binary bundled inside a packaged macOS `.app/Contents` directory.
///
/// Checks `Resources/host-daemon/sigo` first (matching `package-nsh-mac.sh` and
/// `verify-nsh-bundle.sh`), then legacy candidate locations.
#[must_use]
pub(crate) fn resolve_bundle_daemon_bin_from_contents(contents_dir: &Path) -> Option<PathBuf> {
    [
        contents_dir
            .join("Resources")
            .join("host-daemon")
            .join("sigo"),
        contents_dir.join("Helpers").join("sigo"),
        contents_dir.join("MacOS").join("sigo-daemon"),
        contents_dir.join("Resources").join("sigo"),
    ]
    .into_iter()
    .find(|candidate| candidate.is_file())
}

/// Locates a Host daemon binary bundled inside the currently running `.app` bundle, if any.
#[must_use]
pub(crate) fn resolve_current_bundle_daemon_bin() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let contents_dir = exe.parent().and_then(Path::parent)?;
    resolve_bundle_daemon_bin_from_contents(contents_dir)
}

/// Locates the bundled or configured Host daemon binary (respects `SIGO_HOST_DAEMON_BIN`,
/// packaged `.app/Contents/Resources/host-daemon/sigo`, and runtime store).
#[must_use]
pub fn resolve_bundled_daemon_bin() -> Option<PathBuf> {
    resolve_configured_or_bundle_daemon_bin().or_else(|| {
        let home = std::env::var_os("HOME").map(PathBuf::from)?;
        let (exe, _) = resolve_current_runtime(&home).ok()?;
        exe.exists().then_some(exe)
    })
}

fn resolve_configured_or_bundle_daemon_bin() -> Option<PathBuf> {
    if let Some(configured) = std::env::var_os("SIGO_HOST_DAEMON_BIN")
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty() && path.exists())
    {
        return Some(configured);
    }
    resolve_current_bundle_daemon_bin()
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
    use std::fs;

    use super::*;

    #[test]
    fn resolves_packaged_host_daemon_under_resources_host_daemon() {
        let root =
            std::env::temp_dir().join(format!("sigo-daemon-bin-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let contents = root.join("Sigo.app").join("Contents");
        assert!(resolve_bundle_daemon_bin_from_contents(&contents).is_none());

        let legacy = contents.join("Resources").join("sigo");
        fs::create_dir_all(legacy.parent().expect("parent")).expect("create legacy dir");
        fs::write(&legacy, b"legacy").expect("write legacy");
        assert_eq!(
            resolve_bundle_daemon_bin_from_contents(&contents),
            Some(legacy)
        );

        let packaged = contents.join("Resources").join("host-daemon").join("sigo");
        fs::create_dir_all(packaged.parent().expect("parent")).expect("create packaged dir");
        fs::write(&packaged, b"packaged").expect("write packaged");
        assert_eq!(
            resolve_bundle_daemon_bin_from_contents(&contents),
            Some(packaged)
        );

        let _ = fs::remove_dir_all(&root);
    }
}
