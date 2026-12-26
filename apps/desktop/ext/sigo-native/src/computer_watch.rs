//! Follows the directory and the layouts of every connected Computer for the sidebar (SIGO-1214).
//!
//! Each Computer has one directory stream and one `WatchLayout` stream over all its cores. Both end
//! when the window closes (ADR-0093) or when the client of the Computer is replaced.

use sigo_types::id::EnvironmentId;
use std::collections::BTreeSet;
use std::sync::Arc;

use sigo_environment_client::{EnvironmentClient, EnvironmentStreamEvent, WindowDemand};
use sigo_layout_client::LayoutWatchHub;
use sigo_shell_client::WorkbenchProjection;
pub(crate) use sigo_shell_client::computers::connected;
use sigo_shell_client::computers::{ComputerWatch as ClientWatch, ComputerWatchPort};
use sigo_types::BoxFuture;
use tokio::sync::watch;

use crate::computers::ComputersManager;
use crate::explainer_ready::ExplainerReadyController;
use crate::layout::LayoutController;
use crate::runtime::{RuntimeSpawner, ShellRuntime};
use crate::workbench::WorkbenchManager;

/// Owner of the per-Computer streams behind the sidebar.
#[derive(Clone)]
pub(crate) struct ComputerWatch {
    pub(crate) projection: WorkbenchProjection,
    pub(crate) workbench: WorkbenchManager,
    pub(crate) layout: LayoutController,
    pub(crate) computers: ComputersManager,
    pub(crate) explainers: ExplainerReadyController,
}

struct DesktopWatch {
    workbench: WorkbenchManager,
    layout: LayoutController,
    explainers: ExplainerReadyController,
    spawner: RuntimeSpawner,
}

impl ComputerWatch {
    pub(crate) fn start(self, runtime: &ShellRuntime) {
        ClientWatch {
            projection: self.projection,
            computers: self.computers.client,
            port: Arc::new(DesktopWatch {
                workbench: self.workbench,
                layout: self.layout,
                explainers: self.explainers,
                spawner: runtime.spawner(),
            }),
        }
        .start(runtime.shutdown_token());
    }
}

impl ComputerWatchPort for DesktopWatch {
    fn local_environment(&self) -> Option<EnvironmentClient> {
        self.workbench.local_environment()
    }

    fn subscribe_environment(&self) -> watch::Receiver<Option<EnvironmentClient>> {
        self.workbench.subscribe_environment()
    }

    fn window_demand(&self) -> WindowDemand {
        self.workbench.window_demand()
    }

    fn spawn(&self, task: BoxFuture<'static, ()>) {
        self.spawner.spawn_tracked(task);
    }

    fn rebind_computer<'a>(
        &'a self,
        id: &'a EnvironmentId,
        env: &'a EnvironmentClient,
    ) -> BoxFuture<'a, ()> {
        Box::pin(self.layout.rebind_computer(id, env))
    }

    fn watch_hub(&self, env: &EnvironmentClient) -> Option<LayoutWatchHub> {
        self.layout.watch_hub(env)
    }

    fn release_watch_hub<'a>(&'a self, env: &'a EnvironmentClient) -> BoxFuture<'a, ()> {
        Box::pin(self.layout.release_watch_hub(env))
    }

    fn leave_missing_computers<'a>(
        &'a self,
        listed: &'a BTreeSet<EnvironmentId>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(self.layout.leave_missing_computers(listed))
    }

    fn observe(&self, id: &EnvironmentId, event: &EnvironmentStreamEvent) {
        if let EnvironmentStreamEvent::ExplainerReady(ready) = event {
            self.explainers.observe(id, ready.clone());
        }
    }

    fn observe_shell_completion(&self, env: &EnvironmentClient, event: &EnvironmentStreamEvent) {
        self.layout
            .observe_shell_completion(env, event, &self.spawner);
    }
}
