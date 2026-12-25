//! `This computer` for the shell: the service state of [`HostServiceStore`], core health, power,
//! login item and connection facts in one `ComputerSnapshot` (ADR-0087, ADR-0101, SIGO-1054).
//!
//! 100% safe Rust (zero `unsafe` blocks, zero `sigo-protocol` types). Coordinates:
//! - The workbench connection, which opens and closes with the service state
//! - One reconnecting banner and input gating while the daemon restarts (`DP-024`, `DP-025`)
//! - Seamless `TerminalSession::recover` stream resume with `MountMode::Resume` (`DP-023`, `DP-030`)
//! - Multi-core discovery, persisted core selection, core-lost grace/warning/retry (`DP-010..014`, `DP-029`)
//! - Event-driven `EnvironmentStreamService` directory projection & slow-directory tolerance (`DP-002`, `DP-015`)
//! - System sleep/wake forwarding (`ReportCorePower`) and degraded modules (`DP-001`, `DP-006`)
//! - `Turn on`, `Turn off`, `Remove Sigo` and quit (`DP-007..009`, `DP-016..017`, `DP-022`)

use std::path::Path;
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_environment_client::{
    BackoffConfig, CoreDisconnectCause, CoreHealthEvent, CoreHealthKind, CoreHealthSnapshot,
    CoreLogEntryInfo, CorePowerEvent, CorePowerReport, CoreSelectOutcomeInfo, CoreStateSnapshot,
    DegradedCapabilityInfo, EnvironmentClient, EnvironmentClientError,
    EnvironmentConnectionSnapshot, EnvironmentStreamEvent, HostDaemonStatusInfo,
    LocalEnvironmentInfo, PrepareRestartInfo, jitter_seed, resolve_local_socket_endpoint,
};
use sigo_host_core::ServiceError;
use sigo_platform::fs_watch::{FsEvent, FsWatch, FsWatcherBackend, SystemFsWatcher, WatchScope};
use tokio::sync::{mpsc, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::account::AccountController;
use crate::computers::ComputersManager;
use crate::explainer_ready::ExplainerReadyController;
use crate::host_service::{HostService, HostServiceStore, UpdateFailure};
use crate::host_service_port::SystemHostService;
use crate::layout::LayoutController;
use crate::login_item::{LoginItemIssue, LoginItemSnapshot, LoginItemStore};
use crate::menu_bar::{MenuBarController, TrayCommand};
use crate::power::{PowerEventStream, PowerMonitor};
use crate::runtime::{RuntimeSpawner, ShellRuntime};
use crate::state::{ShellError, ShellStore, TraySnapshot};
use crate::updater::UpdaterStore;
use crate::workbench::WorkbenchManager;

/// How long a lost daemon connection stays a reconnect before the service is checked again.
const LOST_CONNECTION_DELAY: Duration = Duration::from_secs(10);
/// A daemon that restarts leaves the Account for a moment. Longer than this is worth a word.
const UNREACHABLE_DELAY: Duration = Duration::from_secs(30);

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
    /// What the service does, which decides the page of the main window (ADR-0101).
    pub service: HostService,
    pub action_error: String,
    pub action_in_flight: bool,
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
            service: HostService::default(),
            action_error: String::new(),
            action_in_flight: false,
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
    pub daemon_pid: Option<u64>,
}

struct ControllerState {
    snapshot: ComputerSnapshot,
    degraded: Vec<DegradedCapabilityInfo>,
    interruption_notices: Vec<String>,
    connection_history: Vec<String>,
    planned_restart: bool,
    /// The Account reaches this computer, so it stays online after Desktop quits.
    reached_by_account: bool,
}

/// Top-level `This computer` controller wired into `sigo-native`'s composition root.
#[derive(Clone)]
pub struct ComputerController {
    service: HostServiceStore,
    workbench: WorkbenchManager,
    account: AccountController,
    shell_store: ShellStore,
    updater: UpdaterStore,
    login_item: LoginItemStore,
    menu_bar: MenuBarController,
    power: PowerMonitor,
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
        let service = HostServiceStore::new(Arc::new(SystemHostService::new(workbench.clone())));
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
            service,
            workbench,
            account,
            shell_store,
            updater,
            login_item,
            menu_bar,
            power,
            lifecycle: Arc::new(tokio::sync::Mutex::new(())),
            inner: Arc::new(RwLock::new(ControllerState {
                snapshot: initial,
                degraded: Vec::new(),
                interruption_notices: Vec::new(),
                connection_history: Vec::new(),
                planned_restart: false,
                reached_by_account: false,
            })),
            snapshot_tx,
        };
        let _ = controller.refresh_projection();
        controller
    }

    /// Converges the service, then follows it, the account, the environment connection, the state
    /// directory, macOS sleep/wake and window demand in tracked background tasks.
    pub fn start(
        &self,
        runtime: &ShellRuntime,
        layout: LayoutController,
        scratch: crate::scratch::ScratchController,
        explainers: ExplainerReadyController,
        power: PowerEventStream,
        computers: &ComputersManager,
    ) {
        self.spawn_service_follower(runtime);
        self.spawn_reach_watcher(runtime, computers);
        self.spawn_account_watcher(runtime);
        self.spawn_supervisor_loop(runtime, layout, scratch, explainers);
        self.spawn_power_observer(runtime, power);
        self.spawn_login_item_observer(runtime);
        self.spawn_window_demand_watcher(runtime);
    }

    /// The workbench of this computer opens and closes with its service, and only from here.
    fn spawn_service_follower(&self, runtime: &ShellRuntime) {
        let service = self.service.clone();
        let shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            tokio::select! {
                () = shutdown.cancelled() => {}
                () = service.run() => {}
            }
        });
        let controller = self.clone();
        let shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            tokio::select! {
                () = shutdown.cancelled() => {}
                () = controller.follow_service() => {}
            }
        });
    }

    async fn follow_service(&self) {
        let mut service = self.service.subscribe();
        let mut restarts = self.service.subscribe_restarts();
        let mut failed_opens = 0;
        loop {
            restarts.mark_unchanged();
            let state = service.borrow_and_update().clone();
            let _ = self.refresh_projection();
            if state.opens_workbench() {
                self.workbench.allow_local_connection(true);
                if let Err(error) = self.connect_workbench().await {
                    tracing::warn!(%error, "could not open the workbench of this computer");
                    failed_opens += 1;
                    let pause = BackoffConfig::default().delay_ms(failed_opens, jitter_seed());
                    // Another state of the service ends the pause.
                    let _ =
                        tokio::time::timeout(Duration::from_millis(pause), service.changed()).await;
                    // A daemon that answers is there: a look would only dial it once more.
                    if !self.workbench.has_unopened_connection().await {
                        self.service.look_again().await;
                    }
                    continue;
                }
                failed_opens = 0;
            } else if state == HostService::TurnedOff {
                self.workbench.disconnect_local().await;
            }
            let blocked = matches!(state, HostService::Blocked { .. });
            tokio::select! {
                changed = service.changed() => if changed.is_err() { return },
                changed = restarts.changed() => if changed.is_err() { return },
                () = self.service.wait_until_allowed(), if blocked => {
                    self.try_service_again().await;
                }
            }
        }
    }

    async fn connect_workbench(&self) -> Result<(), ShellError> {
        if let Some(env) = self.workbench.active_environment() {
            if !env.snapshot().connected {
                env.request_reconnect();
            }
            return Ok(());
        }
        self.workbench
            .dispatch_intent_async(crate::state::ShellIntent::ConnectLocal { state_dir: None })
            .await
            .map(drop)
    }

    /// Follows whether the Account sees this computer.
    fn spawn_reach_watcher(&self, runtime: &ShellRuntime, computers: &ComputersManager) {
        let controller = self.clone();
        let shutdown = runtime.shutdown_token();
        let mut computers = computers.subscribe();
        runtime.spawn_tracked(async move {
            let mut lost_since: Option<tokio::time::Instant> = None;
            loop {
                let own = computers
                    .borrow_and_update()
                    .computers
                    .iter()
                    .find(|computer| computer.is_self)
                    .map(|own| (own.service_online, own.last_seen_at_ms));
                let online = own.is_some_and(|(online, _)| online);
                let lost_at_ms = own.filter(|_| !online).and_then(|(_, seen)| seen);
                controller.set_reached_by_account(online);
                if lost_at_ms.is_none() {
                    lost_since = None;
                    controller.service.set_lost_since(None);
                }
                let report_at = lost_at_ms.map(|_| {
                    *lost_since.get_or_insert_with(tokio::time::Instant::now) + UNREACHABLE_DELAY
                });
                let report = async {
                    match report_at {
                        Some(at) => tokio::time::sleep_until(at).await,
                        None => std::future::pending().await,
                    }
                };
                tokio::select! {
                    () = shutdown.cancelled() => return,
                    changed = computers.changed() => if changed.is_err() { return },
                    () = report => {
                        controller.service.set_lost_since(lost_at_ms);
                        tokio::select! {
                            () = shutdown.cancelled() => return,
                            changed = computers.changed() => if changed.is_err() { return },
                        }
                    }
                }
            }
        });
    }

    fn set_reached_by_account(&self, reached: bool) {
        let changed = {
            let mut guard = self
                .inner
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            std::mem::replace(&mut guard.reached_by_account, reached) != reached
        };
        if changed {
            let _ = self.refresh_projection();
        }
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
        ProcessInfoSnapshot {
            app_pid: std::process::id(),
            daemon_pid: self
                .workbench
                .active_environment()
                .map(|env| env.snapshot().daemon_pid)
                .filter(|&pid| pid > 0),
        }
    }

    /// Syncs degraded modules and core state from a connected `EnvironmentClient`.
    pub async fn sync_from_environment(&self) -> Result<ComputerSnapshot, ShellError> {
        let _guard = self.lifecycle.lock().await;
        self.sync_environment_locked().await
    }

    async fn sync_environment_locked(&self) -> Result<ComputerSnapshot, ShellError> {
        let Some(env) = self
            .workbench
            .active_environment()
            .filter(|env| env.snapshot().connected)
        else {
            return Ok(self.refresh_projection());
        };
        if let Ok(status) = env.status().await {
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
    /// reconnects `EnvironmentClient`, and resumes all mounted
    /// terminal streams via `MountMode::Resume(TerminalResumeCursor)` (`DP-023`).
    pub async fn prepare_restart(
        &self,
        next_executable: Option<String>,
    ) -> Result<PrepareRestartInfo, ShellError> {
        let _guard = self.lifecycle.lock().await;
        let env = self.workbench.active_environment().ok_or_else(|| {
            ShellError::Workbench(String::from("local environment not connected"))
        })?;

        self.set_planned_restart(true);
        let handoff = env
            .prepare_restart(next_executable)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()));
        let handoff = match handoff {
            Ok(handoff) => handoff,
            Err(error) => {
                self.set_planned_restart(false);
                return Err(error);
            }
        };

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
        let _ = self.workbench.sync_store_snapshot();
        self.set_planned_restart(false);
        Ok(handoff)
    }

    fn set_planned_restart(&self, planned: bool) {
        self.inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .planned_restart = planned;
        let _ = self.refresh_projection();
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

    /// Retries the local core at once (`DP-011`).
    pub async fn retry_core_connection(&self) -> Result<ComputerSnapshot, ShellError> {
        if !self.begin_action() {
            return Ok(self.snapshot());
        }
        let _guard = self.lifecycle.lock().await;
        let result = if let Ok(env) = self.require_env() {
            env.apply_core_health_event(CoreHealthEvent::RetryRequested)
                .await;
            env.request_reconnect();
            self.retry_core(&env).await
        } else {
            self.service.look_again().await;
            Ok(())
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

    /// `Turn off on this computer` (`DP-007`). It stays off until `turn_on`.
    pub async fn turn_off(&self) -> ComputerSnapshot {
        self.request_service(self.service.turn_off(), true).await
    }

    /// Uninstalls the service and disables the login item (`DP-007`).
    pub async fn remove_sigo(&self) -> ComputerSnapshot {
        let _ = self.login_item.on_remove_sigo();
        self.request_service(self.service.remove(), true).await
    }

    /// Runs a request whose failure the state alone does not tell.
    async fn request_service(
        &self,
        request: impl Future<Output = Result<(), UpdateFailure>>,
        leaves: bool,
    ) -> ComputerSnapshot {
        if !self.begin_action() {
            return self.snapshot();
        }
        let result = request.await.map_err(|failure| {
            ShellError::Workbench(match failure {
                UpdateFailure::Blocked => {
                    format!("{} {}", ServiceError::Blocked, ServiceError::Blocked.next())
                }
                UpdateFailure::Failed { details } => details,
            })
        });
        if leaves && result.is_ok() {
            self.workbench.disconnect_local().await;
        }
        self.finish_action(result.as_ref().err());
        self.refresh_projection()
    }

    /// `Turn on` (`DP-007`).
    pub async fn turn_on(&self) -> ComputerSnapshot {
        self.request_service(self.service.turn_on(), false).await
    }

    /// `Reconnect`, when the other devices lost this computer.
    pub async fn reconnect_service(&self) -> ComputerSnapshot {
        self.change_service(self.service.reconnect()).await
    }

    /// `Try again` after a failed start or update.
    pub async fn try_service_again(&self) -> ComputerSnapshot {
        self.change_service(self.service.try_again()).await
    }

    async fn change_service(&self, change: impl Future<Output = ()>) -> ComputerSnapshot {
        if !self.begin_action() {
            return self.snapshot();
        }
        change.await;
        self.finish_action(None);
        self.refresh_projection()
    }

    /// Whether this app ships a runtime to install. Development builds may have none.
    pub fn can_install_sigo_command(&self) -> bool {
        self.workbench.bundled_runtime().is_present()
    }

    /// Installs `~/.local/bin/sigo`, which runs the installed runtime.
    pub async fn install_sigo_command(&self) -> InstallCommandOutcome {
        match self.service.install_command().await {
            Ok(()) => InstallCommandOutcome::Installed,
            Err(error) => {
                tracing::warn!(?error, "could not install the sigo command");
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

    /// Handles a tray item click by its label or id.
    pub async fn click_tray_item(&self, label_or_id: &str) -> Result<TraySnapshot, ShellError> {
        let _ = self.menu_bar.record_click(label_or_id);
        match TrayCommand::parse(label_or_id) {
            Some(TrayCommand::Open) => {
                let _ = self.login_item.activate_window();
                self.workbench.window_demand().set_open(true);
                let _ = self.refresh_projection();
            }
            Some(TrayCommand::TurnOff) => {
                let _ = self.turn_off().await;
            }
            Some(TrayCommand::TurnOn) => {
                let _ = self.turn_on().await;
            }
            Some(TrayCommand::Reconnect) => {
                let _ = self.reconnect_service().await;
            }
            Some(TrayCommand::Quit) => self.request_quit().await,
            None => {}
        }
        self.shell_store.with_hooks(|h| h.tray.clone())
    }

    /// Quits Desktop only: the service keeps this computer reachable (`DP-016`, `DP-017`).
    pub async fn request_quit(&self) {
        let _guard = self.lifecycle.lock().await;
        self.updater.apply_on_quit().await;
        self.shell_store.request_app_quit();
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

    /// Closes the main window while Sigo stays in the menu bar (`DP-016`).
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
        let service = self.service.current();
        let login = self.login_item.snapshot();
        let signed_in = self.account.snapshot().phase == "signedIn";
        let (planned_restart, reached_by_account) = {
            let guard = self
                .inner
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            (guard.planned_restart, guard.reached_by_account)
        };
        let tray = self
            .menu_bar
            .sync_tray(&service, signed_in, reached_by_account)
            .ok();
        if tray.is_some() {
            crate::native_metrics::shared().record_tray_projection_sync();
        }
        let power_state = self.power.current_state().label().to_owned();

        let env_snap = self.workbench.active_environment().map(|e| e.snapshot());
        let planned = planned_restart
            || self.service.restarts()
            || env_snap.as_ref().is_some_and(|e| e.planned_restart);
        // Keep the single reconnecting banner visible across a daemon restart until the Rust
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
        let transport_banner = service.opens_workbench() && env_reconnecting && !planned;

        let mut guard = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);

        if transport_banner && !guard.snapshot.transport_banner_visible {
            guard
                .interruption_notices
                .push(String::from("Reconnecting…"));
        }

        let degraded = guard.degraded.clone();
        let previous = self.snapshot_tx.borrow().clone();
        let snap = &mut guard.snapshot;
        snap.daemon_pid = env_snap
            .as_ref()
            .map(|e| e.daemon_pid)
            .filter(|&pid| pid > 0)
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
        snap.degraded_count = u32::try_from(degraded.len()).unwrap_or(u32::MAX);
        snap.degraded_modules = degraded
            .iter()
            .map(|module| DegradedModuleSnapshot {
                module: module.module.clone(),
                code: sigo_host_core::degraded_code_str(module.code).to_owned(),
                message: module.message.clone(),
                recovery_action: module.recovery_action.clone(),
            })
            .collect();
        snap.degraded_summary = degraded
            .iter()
            .map(|d| format!("{}: {}", d.module, d.message))
            .collect::<Vec<_>>()
            .join("; ");

        let env_input_allowed = env_snap
            .as_ref()
            .is_none_or(|env| env.connected || planned || env.suppress_interruption_notice());
        snap.input_allowed = service.opens_workbench()
            && !transport_banner
            && env_input_allowed
            && matches!(snap.core_phase.as_str(), "connected" | "not_found");
        snap.service = service;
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
            let _state_watch = spawn_state_directory_watch(&controller.workbench.state_dir(), tx.clone());

            let active_env = controller.workbench.active_environment();
            let mut state = SupervisorState::new(active_env.clone());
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
                    let _ = controller.sync_environment_locked().await;
                } else {
                    handle_supervisor_environment_snapshot(&controller, &mut state, &env, &snap, &spawner)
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
                let timer = async {
                    match state.lost.look_at() {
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
                                state.reset_environment(next_env.clone());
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
                                            &snap, &spawner)
                                        .await;
                                    }
                                } else {
                                    let _ = controller.sync_environment_locked().await;
                                }
                                let _ = controller.refresh_projection();
                            }
                            SupervisorEvent::StateDirChanged => {
                                // A daemon came or went without Desktop, for example by the CLI.
                                if !controller
                                    .workbench
                                    .active_environment()
                                    .is_some_and(|env| env.snapshot().connected)
                                {
                                    controller.look_at_service_again(&spawner);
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
                                        &snap, &spawner)
                                    .await;
                                }
                            }
                        }
                    }
                    () = timer => {
                        state.lost = LostConnection::Looked;
                        controller.look_at_service_again(&spawner);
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

    fn look_at_service_again(&self, spawner: &RuntimeSpawner) {
        let service = self.service.clone();
        spawner.spawn_tracked(async move { service.look_again().await });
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
                let mut retry = StreamRetry::default();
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
                    let Ok(stream) = env.stream_environment(cursor.clone()).await else {
                        // The channel can stay healthy, for example without a local core, so
                        // nothing but the next try finds out when the stream works again.
                        if !retry.wait(&mut rx, &task_cancel, &shutdown).await {
                            break;
                        }
                        continue;
                    };
                    let opened_at = Instant::now();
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
                            Wait::Event(Ok(None) | Err(_)) => {
                                // Server streams may end or fail independently of the healthy local
                                // mux connection (for example a core-selection change closes the
                                // stream cleanly). Reopen on the same connection; socket EOF is
                                // observed by the connection close watcher.
                                if let Some(stream) = active_stream.take() {
                                    stream.close();
                                }
                                retry.ended_after(opened_at.elapsed());
                                if !retry.wait(&mut rx, &task_cancel, &shutdown).await {
                                    return;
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

/// The pauses between the tries to open the Environment stream on a channel that stays healthy.
#[derive(Default)]
struct StreamRetry {
    failures: u32,
}

impl StreamRetry {
    /// A stream that ended sooner than this did not work, so the pauses keep growing.
    const WORKED: Duration = Duration::from_secs(5);

    fn ended_after(&mut self, lived: Duration) {
        if lived >= Self::WORKED {
            self.failures = 0;
        }
    }

    fn next_pause(&mut self) -> Duration {
        self.failures = self.failures.saturating_add(1);
        Duration::from_millis(BackoffConfig::default().delay_ms(self.failures, jitter_seed()))
    }

    /// Waits for the next try. A change of the connection ends the pause, and a new connection
    /// starts with short ones. Returns `false` when there is nothing more to follow.
    async fn wait(
        &mut self,
        connection: &mut watch::Receiver<EnvironmentConnectionSnapshot>,
        cancel: &CancellationToken,
        shutdown: &CancellationToken,
    ) -> bool {
        let generation = connection.borrow().generation;
        let moved = connection.wait_for(|now| !now.connected || now.generation != generation);
        tokio::select! {
            // A cancel wins over a connection that is away at the same time.
            biased;
            () = cancel.cancelled() => false,
            () = shutdown.cancelled() => false,
            moved = moved => {
                self.failures = 0;
                moved.is_ok()
            }
            () = tokio::time::sleep(self.next_pause()) => true,
        }
    }
}

#[derive(Clone)]
enum SupervisorEvent {
    EnvironmentChanged,
    StateDirChanged,
    EnvironmentSnapshot(EnvironmentClient, EnvironmentConnectionSnapshot),
}

/// What became of a connection that ended without a planned restart.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum LostConnection {
    #[default]
    No,
    /// It may come back by itself. Then the service is looked at.
    LookAt(Instant),
    /// The service was looked at. From now on only the client dials, with its own pauses, and an
    /// event of the state directory asks for another look (ADR-0093).
    Looked,
}

impl LostConnection {
    /// The connection is still away, which its client reports on every attempt.
    fn still_lost(&mut self, now: Instant) {
        if *self == Self::No {
            *self = Self::LookAt(now + LOST_CONNECTION_DELAY);
        }
    }

    const fn look_at(self) -> Option<Instant> {
        match self {
            Self::LookAt(at) => Some(at),
            Self::No | Self::Looked => None,
        }
    }
}

struct SupervisorState {
    active_env: Option<EnvironmentClient>,
    env_snapshot: Option<EnvironmentConnectionSnapshot>,
    env_watch_cancel: Option<CancellationToken>,
    stream_cancel: Option<CancellationToken>,
    last_connected_generation: Option<u64>,
    was_connected: bool,
    lost: LostConnection,
}

impl SupervisorState {
    fn new(active_env: Option<EnvironmentClient>) -> Self {
        Self {
            active_env,
            env_snapshot: None,
            env_watch_cancel: None,
            stream_cancel: None,
            last_connected_generation: None,
            was_connected: false,
            lost: LostConnection::No,
        }
    }

    fn reset_environment(&mut self, active_env: Option<EnvironmentClient>) {
        self.active_env = active_env;
        self.env_snapshot = None;
        self.last_connected_generation = None;
        self.was_connected = false;
        self.lost = LostConnection::No;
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

async fn handle_supervisor_environment_snapshot(
    controller: &ComputerController,
    state: &mut SupervisorState,
    env: &EnvironmentClient,
    snap: &EnvironmentConnectionSnapshot,
    spawner: &RuntimeSpawner,
) {
    state.env_snapshot = Some(snap.clone());
    if snap.connected {
        let previous_generation = state.last_connected_generation;
        let was_connected = state.was_connected;
        state.was_connected = true;
        state.lost = LostConnection::No;
        if !controller.service.current().opens_workbench() {
            controller.look_at_service_again(spawner);
        }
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
        let planned = snap.planned_restart || controller.service.restarts();
        if planned || snap.suppress_interruption_notice() {
            if planned {
                state.lost = LostConnection::No;
            }
        } else {
            // A failed client or another protocol needs a decision now; a lost one may come back.
            if snap.state_label == "failed" || snap.version_mismatch.is_some() {
                state.lost = LostConnection::Looked;
                controller.look_at_service_again(spawner);
            } else {
                state.lost.still_lost(Instant::now());
            }
            if was_connected {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_stream_that_fails_on_a_healthy_channel_is_opened_again_ever_more_rarely() {
        let connected = EnvironmentConnectionSnapshot {
            connected: true,
            generation: 1,
            ..EnvironmentConnectionSnapshot::default()
        };
        let (connection, mut rx) = watch::channel(connected.clone());
        let (cancel, shutdown) = (CancellationToken::new(), CancellationToken::new());
        let mut retry = StreamRetry::default();
        let started = tokio::time::Instant::now();
        for _ in 0..10 {
            // The stream opens and ends at once.
            retry.ended_after(Duration::ZERO);
            assert!(retry.wait(&mut rx, &cancel, &shutdown).await);
        }
        let waited = started.elapsed();
        assert!(waited > Duration::from_secs(20), "{waited:?}");
        assert!(waited < Duration::from_secs(50), "{waited:?}");

        // A stream that worked, and a new connection, are tried soon.
        retry.ended_after(Duration::from_secs(60));
        assert!(retry.next_pause() < Duration::from_millis(200));
        retry.failures = 10;
        connection.send_replace(EnvironmentConnectionSnapshot {
            generation: 2,
            ..connected
        });
        let started = tokio::time::Instant::now();
        rx.mark_unchanged();
        connection.send_modify(|now| now.connected = false);
        assert!(retry.wait(&mut rx, &cancel, &shutdown).await);
        assert_eq!(started.elapsed(), Duration::ZERO);

        cancel.cancel();
        assert!(!retry.wait(&mut rx, &cancel, &shutdown).await);
    }

    #[test]
    fn a_connection_that_stays_away_asks_for_one_look_at_the_service() {
        let now = Instant::now();
        let mut lost = LostConnection::default();
        lost.still_lost(now);
        assert_eq!(lost.look_at(), Some(now + LOST_CONNECTION_DELAY));
        // The client tries again meanwhile, which does not move the look.
        lost.still_lost(now + Duration::from_secs(5));
        assert_eq!(lost.look_at(), Some(now + LOST_CONNECTION_DELAY));

        lost = LostConnection::Looked;
        lost.still_lost(now + Duration::from_secs(20));
        assert_eq!(lost.look_at(), None);
    }

    fn controller() -> ComputerController {
        let runtime = ShellRuntime::new().expect("runtime");
        let store = ShellStore::new();
        let workbench = WorkbenchManager::new(store.clone());
        let account = AccountController::from_env_with_override(&runtime, store.clone(), None)
            .expect("account");
        ComputerController::from_env(
            workbench,
            account,
            store.clone(),
            UpdaterStore::disabled(store),
        )
    }

    #[test]
    fn a_restart_of_the_service_by_sigo_is_a_planned_one() {
        let controller = controller();
        let announced = controller.service.announce_restart();
        assert!(controller.refresh_projection().planned_restart_in_flight);
        drop(announced);
        assert!(!controller.refresh_projection().planned_restart_in_flight);
    }

    #[test]
    fn a_core_phase_read_before_a_newer_one_is_not_projected() {
        let controller = controller();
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
