//! Native composition for the Desktop Host supervisor (ADR-0107).

use crate::account::AccountController;
use crate::bindings::account::snapshot::AccountStatus;
pub use crate::bindings::computer::snapshot::{ComputerSnapshot, DegradedModuleSnapshot};
use crate::computers::ComputersManager;
use crate::explainer_ready::ExplainerReadyController;
use crate::host_service::{HostService, HostServiceStore};
use crate::layout::LayoutController;
use crate::login_item::{LoginItemSnapshot, LoginItemStore};
use crate::menu_bar::{MenuBarController, TrayCommand};
use crate::runtime::{RuntimeSpawner, ShellRuntime};
use crate::state::{ShellError, ShellStore, TraySnapshot};
use crate::updater::UpdaterStore;
use crate::workbench::WorkbenchManager;
use nsh_core::prelude::PropEnum;
use serde::{Deserialize, Serialize};
use sigo_desktop_supervisor::host_service_port::SystemHostService;
use sigo_desktop_supervisor::supervisor::{Action, Snapshot, Supervisor, SupervisorError};
use sigo_environment_client::{
    CoreHealthEvent, CoreLogEntryInfo, CorePowerEvent, CorePowerReport, CoreSelectOutcomeInfo,
    CoreStateSnapshot, DegradedCapabilityInfo, EnvironmentClient, HostDaemonStatusInfo,
    LocalEnvironmentInfo, PowerEventStream, PrepareRestartInfo,
};
use std::{sync::Arc, time::Duration};
use tokio::sync::{mpsc, watch};

mod diagnostics;
mod login;
mod port;

const UNREACHABLE_DELAY: Duration = Duration::from_secs(30);

/// Result of "Install sigo command". The dialog text for each one is fixed, so the reason goes to
/// the log only.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum InstallCommandOutcome {
    Installed,
    Failed,
}

/// Process inventory exposed via `daemon.processInfo` for `DF-08` clean teardown checks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessInfoSnapshot {
    pub app_pid: u32,
    pub daemon_pid: Option<u64>,
}

/// NSH and automation share only the supervisor command handle and its last snapshot.
#[derive(Clone)]
pub struct ComputerController {
    supervisor: Supervisor,
    service: HostServiceStore,
    workbench: WorkbenchManager,
    account: AccountController,
    shell_store: ShellStore,
    updater: UpdaterStore,
    login_item: LoginItemStore,
    menu_bar: MenuBarController,
}

impl ComputerController {
    #[must_use]
    pub fn from_env(
        runtime: &ShellRuntime,
        workbench: WorkbenchManager,
        account: AccountController,
        shell_store: ShellStore,
        updater: UpdaterStore,
    ) -> Self {
        let state_dir = workbench.state_dir();
        let (login_item, login_task) = crate::login_item::from_env(&state_dir, shell_store.clone());
        let menu_bar = MenuBarController::new(shell_store.clone());
        let (service, host_task) = HostServiceStore::new(Arc::new(SystemHostService::new(
            state_dir,
            workbench.subscribe_environment(),
            workbench.bundled_runtime().clone(),
            crate::updater::APP_VERSION,
        )));
        let port = port::ShellPort {
            workbench: workbench.clone(),
            account: account.clone(),
            login: login_item.clone(),
            menu: menu_bar.clone(),
        };
        let shutdown = runtime.shutdown_token();
        let (supervisor, task) = Supervisor::new(
            service.clone(),
            workbench.subscribe_environment(),
            Arc::new(port),
            shutdown.clone(),
        );
        runtime.spawn_tracked(async move {
            let _ = shutdown.run_until_cancelled(host_task.run()).await;
        });
        runtime.spawn_tracked(task.run());
        runtime.spawn_tracked(login_task.run());
        Self {
            supervisor,
            service,
            workbench,
            account,
            shell_store,
            updater,
            login_item,
            menu_bar,
        }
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
        let stream = port::ShellEvents {
            workbench: self.workbench.clone(),
            layout,
            scratch,
            explainers,
            spawner: runtime.spawner(),
        };
        let supervisor = self.supervisor.clone();
        let state_dir = self.workbench.state_dir();
        runtime.spawn_tracked(async move {
            supervisor.start(Arc::new(stream), state_dir).await;
        });
        self.spawn_reach_watcher(runtime, computers);
        self.spawn_account_watcher(runtime);
        self.spawn_power_observer(runtime, power);
        self.spawn_login_item_observer(runtime);
        self.spawn_window_demand_watcher(runtime);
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
                controller.supervisor.reach(online).await;
                if lost_at_ms.is_none() {
                    lost_since = None;
                    controller.service.set_lost_since(None).await;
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
                        controller.service.set_lost_since(lost_at_ms).await;
                        tokio::select! {
                            () = shutdown.cancelled() => return,
                            changed = computers.changed() => if changed.is_err() { return },
                        }
                    }
                }
            }
        });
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
                        controller.supervisor.project().await;
                    }
                }
            }
        });
    }

    #[must_use]
    pub fn snapshot(&self) -> ComputerSnapshot {
        self.supervisor.snapshot().into()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<Snapshot> {
        self.supervisor.subscribe()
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
    pub fn degraded_modules(&self) -> Vec<DegradedCapabilityInfo> {
        self.supervisor.snapshot().degraded
    }

    pub async fn sync_from_environment(&self) -> Result<ComputerSnapshot, ShellError> {
        self.supervisor
            .sync()
            .await
            .map(Into::into)
            .map_err(ShellError::from)
    }

    pub async fn prepare_restart(
        &self,
        next_executable: Option<String>,
    ) -> Result<PrepareRestartInfo, ShellError> {
        self.supervisor
            .restart(next_executable)
            .await
            .map_err(ShellError::from)
    }

    /// Queries `CoreManagementService/GetLocalEnvironment` (`DP-029`).
    pub async fn get_local_environment(&self) -> Result<LocalEnvironmentInfo, ShellError> {
        let env = self.require_env()?;
        env.get_local_environment()
            .await
            .map_err(SupervisorError::from)
            .map_err(ShellError::from)
    }

    pub async fn get_core_state(&self) -> Result<CoreStateSnapshot, ShellError> {
        self.supervisor.core_state().await.map_err(ShellError::from)
    }

    /// Selects a local core socket via `CoreManagementService/SelectCore` (`DP-010`, `DP-029`).
    pub async fn select_core(&self, socket: &str) -> Result<CoreSelectOutcomeInfo, ShellError> {
        let env = self.require_env()?;
        let outcome = env
            .select_core(socket)
            .await
            .map_err(SupervisorError::from)
            .map_err(ShellError::from)?;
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
            .map_err(SupervisorError::from)
            .map_err(ShellError::from)
    }

    pub async fn report_power(
        &self,
        event: CorePowerEvent,
        at_ms: Option<i64>,
    ) -> Result<CorePowerReport, ShellError> {
        self.supervisor
            .power(event, at_ms)
            .await
            .map_err(ShellError::from)
    }

    /// Queries `CoreManagementService/GetHostDaemonStatus` (`DP-029`).
    pub async fn get_host_daemon_status(&self) -> Result<HostDaemonStatusInfo, ShellError> {
        let env = self.require_env()?;
        env.get_host_daemon_status()
            .await
            .map_err(SupervisorError::from)
            .map_err(ShellError::from)
    }

    pub async fn retry_core_connection(&self) -> Result<ComputerSnapshot, ShellError> {
        Ok(self.supervisor.action(Action::RetryCore).await.into())
    }

    pub async fn turn_off(&self) -> ComputerSnapshot {
        self.supervisor.action(Action::TurnOff).await.into()
    }

    pub async fn remove_sigo(&self) -> ComputerSnapshot {
        self.supervisor.action(Action::Remove).await.into()
    }

    pub async fn turn_on(&self) -> ComputerSnapshot {
        self.supervisor.action(Action::TurnOn).await.into()
    }

    pub async fn reconnect_service(&self) -> ComputerSnapshot {
        self.supervisor.action(Action::Reconnect).await.into()
    }

    pub async fn try_service_again(&self) -> ComputerSnapshot {
        self.supervisor.action(Action::TryAgain).await.into()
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

    /// Handles a tray item click by its label or id.
    pub async fn click_tray_item(
        &self,
        selection: &crate::menu_probe::MenuItemId,
    ) -> Result<TraySnapshot, ShellError> {
        let _ = self.menu_bar.record_click(selection);
        match TrayCommand::parse(selection.as_ref()) {
            Some(TrayCommand::Open) => {
                let _ = self.activate_window().await;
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
        self.supervisor.wait_for_restart().await;
        self.updater.apply_on_quit().await;
        self.shell_store.request_app_quit();
    }

    /// Activates the window after a `--hidden` login launch (`DP-021`).
    pub async fn activate_window(&self) -> ComputerSnapshot {
        let _ = self.login_item.window(true).await;
        self.workbench.window_demand().set_open(true);
        self.supervisor.project().await;
        self.snapshot()
    }

    /// Closes the main window while Sigo stays in the menu bar (`DP-016`).
    pub async fn close_window(&self) -> ComputerSnapshot {
        let _ = self.login_item.window(false).await;
        self.workbench.window_demand().set_open(false);
        self.supervisor.project().await;
        self.snapshot()
    }

    pub async fn advance_core_health_event(
        &self,
        event: CoreHealthEvent,
    ) -> Result<ComputerSnapshot, ShellError> {
        self.supervisor
            .health(event)
            .await
            .map(Into::into)
            .map_err(ShellError::from)
    }

    fn require_env(&self) -> Result<EnvironmentClient, ShellError> {
        self.workbench
            .active_environment()
            .ok_or_else(|| SupervisorError::NoEnvironment.into())
    }

    fn spawn_account_watcher(&self, runtime: &ShellRuntime) {
        let controller = self.clone();
        let shutdown = runtime.shutdown_token();
        let mut rx = self.account.subscribe();
        runtime.spawn_tracked(async move {
            let mut last_signed_in = rx.borrow().phase == AccountStatus::SignedIn;
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    changed = rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                        let now_signed_in = rx.borrow_and_update().phase == AccountStatus::SignedIn;
                        if now_signed_in != last_signed_in {
                            last_signed_in = now_signed_in;
                            if let Err(err) = controller.login_item.account_changed(now_signed_in).await {
                                tracing::warn!(%err, "could not update the login item");
                            }
                            controller.supervisor.project().await;
                        }
                    }
                }
            }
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
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_disconnected_computer_rejects_restart_before_announcing_it() {
        let runtime = ShellRuntime::new().expect("runtime");
        let store = ShellStore::new();
        let workbench = WorkbenchManager::new(store.clone());
        let account = AccountController::from_env_with_override(&runtime, store.clone(), None)
            .expect("account");
        let controller = ComputerController::from_env(
            &runtime,
            workbench,
            account,
            store.clone(),
            UpdaterStore::disabled(store, &runtime),
        );
        let result = runtime.handle().block_on(controller.prepare_restart(None));
        assert!(matches!(
            result,
            Err(ShellError::Supervisor(SupervisorError::NoEnvironment))
        ));
        assert_ne!(
            controller.snapshot().transport,
            crate::bindings::computer::snapshot::ComputerTransportSnapshot::PlannedRestart
        );
    }
}
