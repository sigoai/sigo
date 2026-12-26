//! Updates Sigo when another device of the Account asks for it (ADR-0108).
//!
//! A phone or a browser that speaks a newer protocol cannot use this computer until Sigo is
//! updated here. It asks the Host daemon, and the daemon passes the request to this app.

use std::time::Duration;

use sigo_environment_client::EnvironmentClient;
use tokio::sync::mpsc;

use crate::runtime::ShellRuntime;
use crate::updater::UpdaterStore;
use crate::workbench::WorkbenchManager;

/// Pause before the watch opens again on a channel that stays, for example on a Host daemon that
/// does not know it.
const RETRY: Duration = Duration::from_secs(30);

pub(crate) fn follow_requests(
    runtime: &ShellRuntime,
    workbench: WorkbenchManager,
    updater: UpdaterStore,
    has_window: impl Fn() -> bool + Send + Sync + 'static,
) {
    let shutdown = runtime.shutdown_token();
    runtime.spawn_tracked(async move {
        let follow = async {
            let mut environments = workbench.subscribe_environment();
            loop {
                let environment = environments.borrow_and_update().clone();
                let serve = async {
                    match &environment {
                        Some(environment) => serve(environment, &updater, &has_window).await,
                        None => std::future::pending().await,
                    }
                };
                tokio::select! {
                    () = serve => {}
                    changed = environments.changed() => if changed.is_err() {
                        return;
                    },
                }
            }
        };
        let _ = shutdown.run_until_cancelled(follow).await;
    });
}

/// Runs what devices ask for until this client is replaced. It follows the connection generations
/// and never dials (ADR-0093).
async fn serve(
    environment: &EnvironmentClient,
    updater: &UpdaterStore,
    has_window: &(impl Fn() -> bool + Sync),
) {
    while let Ok(generation) = environment.next_generation(None).await {
        if let Ok(mut requests) = environment.watch_update_requests().await {
            while matches!(requests.next().await, Ok(true)) {
                update(environment, updater, has_window()).await;
            }
        }
        tokio::select! {
            _ = environment.next_generation(Some(generation)) => {}
            () = tokio::time::sleep(RETRY) => {}
        }
    }
    std::future::pending::<()>().await;
}

async fn update(environment: &EnvironmentClient, updater: &UpdaterStore, has_window: bool) {
    let (stages, mut reached) = mpsc::unbounded_channel();
    let updating = updater.update_for_device(has_window, move |stage| {
        let _ = stages.send(stage);
    });
    let reporting = async {
        while let Some(stage) = reached.recv().await {
            if let Err(error) = environment.report_update(stage).await {
                tracing::warn!(%error, ?stage, "could not report the update");
            }
        }
    };
    tokio::join!(updating, reporting);
}
