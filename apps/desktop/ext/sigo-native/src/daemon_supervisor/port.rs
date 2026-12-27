use super::{
    AccountController, AccountStatus, EnvironmentClient, ExplainerReadyController, HostService,
    LayoutController, LoginItemStore, MenuBarController, RuntimeSpawner, WorkbenchManager,
};
use sigo_desktop_supervisor::supervisor::{StreamPort, SupervisorError, SupervisorPort, Surface};
use sigo_environment_client::EnvironmentStreamEvent;
use sigo_types::BoxFuture;

pub(super) struct ShellPort {
    pub workbench: WorkbenchManager,
    pub account: AccountController,
    pub login: LoginItemStore,
    pub menu: MenuBarController,
}

impl SupervisorPort for ShellPort {
    fn surface(&self, service: &HostService, reached: bool) -> Surface {
        crate::native_metrics::shared().record_projection_refresh();
        let signed_in = self.account.snapshot().phase == AccountStatus::SignedIn;
        let tray = self.menu.sync_tray(service, signed_in, reached).ok();
        if tray.is_some() {
            crate::native_metrics::shared().record_tray_projection_sync();
        }
        Surface {
            login: self.login.snapshot(),
            window_open: self.workbench.window_demand().is_open(),
            tray_status: tray.map_or_else(|| String::from("Signed out"), |tray| tray.status),
        }
    }

    fn gate_input(&self, gated: bool) {
        self.workbench.set_all_pane_input_gated(gated);
    }

    fn open_workbench(&self) -> BoxFuture<'_, Result<(), SupervisorError>> {
        Box::pin(async {
            self.workbench.allow_local_connection(true);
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
                .map_err(|error| SupervisorError::Workbench(Box::new(error)))
        })
    }

    fn disconnect(&self) -> BoxFuture<'_, ()> {
        Box::pin(self.workbench.disconnect_local())
    }

    fn has_unopened_connection(&self) -> BoxFuture<'_, bool> {
        Box::pin(self.workbench.has_unopened_connection())
    }

    fn resume_window(&self) -> BoxFuture<'_, ()> {
        Box::pin(async {
            let _ = self.workbench.resume_window_work().await;
        })
    }

    fn recover_terminals(&self, remount: bool) -> BoxFuture<'_, Result<(), SupervisorError>> {
        Box::pin(async move {
            let result = if remount {
                self.workbench.remount_terminal_session().await
            } else {
                self.workbench.recover_terminal_session().await
            };
            result.map_err(|error| SupervisorError::Workbench(Box::new(error)))
        })
    }

    fn sync_shell(&self) {
        let _ = self.workbench.sync_store_snapshot();
    }

    fn disable_login(&self) -> BoxFuture<'_, ()> {
        Box::pin(async {
            if let Err(error) = self.login.set_manual(false).await {
                tracing::warn!(%error, "could not disable the login item");
            }
        })
    }
}

pub(super) struct ShellEvents {
    pub workbench: WorkbenchManager,
    pub layout: LayoutController,
    pub scratch: crate::scratch::ScratchController,
    pub explainers: ExplainerReadyController,
    pub spawner: RuntimeSpawner,
}

impl StreamPort for ShellEvents {
    fn observe<'a>(
        &'a self,
        env: &'a EnvironmentClient,
        event: &'a EnvironmentStreamEvent,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            match event {
                EnvironmentStreamEvent::Heartbeat { superseded, .. } => {
                    self.workbench.observe_superseded(*superseded);
                }
                EnvironmentStreamEvent::ExplainerReady(ready) => {
                    if let Some(id) = env.snapshot().environment_id {
                        self.explainers.observe(&id, ready.clone());
                    }
                }
                _ => {
                    self.layout
                        .observe_shell_completion(env, event, &self.spawner);
                    self.scratch.observe_environment_event(env, event).await;
                }
            }
        })
    }
}
