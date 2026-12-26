//! Follows the directory, the layouts and the Bots of every connected Computer for the sidebar
//! (SIGO-1214).
//!
//! Each Computer has one directory stream, one `WatchLayout` stream over all its cores and one
//! `StreamBots` stream. They end when the window closes (ADR-0093) or when the client of the Computer
//! is replaced.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::time::Duration;

use sigo_environment_client::{
    EnvironmentClient, EnvironmentClientError, EnvironmentStreamEvent, EnvironmentStreamPort,
};
use sigo_layout_client::LayoutWatchHub;
use sigo_shell_client::{BoxFuture, ShellEnvironmentStreamPort, WorkbenchProjection};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use crate::bot_watch::follow_bots;
use crate::computers::ComputersManager;
use crate::explainer_ready::ExplainerReadyController;
use crate::layout::LayoutController;
use crate::projection::FeatureRetries;
use crate::runtime::{RuntimeSpawner, ShellRuntime};
use crate::window::WindowWorkGate;
use crate::workbench::WorkbenchManager;

const STREAM_RETRY_BACKOFF: Duration = Duration::from_millis(500);

/// Owner of the per-Computer streams behind the sidebar.
#[derive(Clone)]
pub(crate) struct ComputerWatch {
    pub(crate) projection: WorkbenchProjection,
    pub(crate) workbench: WorkbenchManager,
    pub(crate) layout: LayoutController,
    pub(crate) computers: ComputersManager,
    pub(crate) explainers: ExplainerReadyController,
    pub(crate) retries: Arc<FeatureRetries>,
}

struct Watched {
    env: EnvironmentClient,
    cancel: CancellationToken,
}

impl ComputerWatch {
    pub(crate) fn start(self, runtime: &ShellRuntime) {
        let shutdown = runtime.shutdown_token();
        let spawner = runtime.spawner();
        let mut gate = WindowWorkGate::new(
            &self.workbench.window_demand(),
            &shutdown,
            "projection.computers-watch",
        );
        let mut local = self.workbench.subscribe_environment();
        let mut account = self.computers.subscribe();
        runtime.spawn_tracked(async move {
            while gate.enter().await {
                let window = shutdown.child_token();
                let mut watched = BTreeMap::new();
                loop {
                    local.borrow_and_update();
                    let signed_in = account.borrow_and_update().signed_in;
                    self.reconcile(&mut watched, signed_in, &window, &spawner)
                        .await;
                    tokio::select! {
                        () = shutdown.cancelled() => return,
                        open = gate.closed() => {
                            window.cancel();
                            if !open {
                                return;
                            }
                            break;
                        }
                        changed = local.changed() => if changed.is_err() { return },
                        changed = account.changed() => if changed.is_err() { return },
                    }
                }
            }
        });
    }

    /// Starts and stops watches so that each current client has exactly one.
    async fn reconcile(
        &self,
        watched: &mut BTreeMap<String, Watched>,
        signed_in: bool,
        window: &CancellationToken,
        spawner: &RuntimeSpawner,
    ) {
        let mut current = self.computers.remote_clients();
        if let Some(env) = self.workbench.local_environment() {
            let environment_id = env.snapshot().environment_id;
            if !environment_id.is_empty() {
                current.insert(environment_id, env);
            }
        }
        watched.retain(|environment_id, watch| {
            let kept = current
                .get(environment_id)
                .is_some_and(|env| env.same_client(&watch.env));
            if !kept {
                watch.cancel.cancel();
            }
            kept
        });
        for (environment_id, env) in current {
            if watched.contains_key(&environment_id) {
                continue;
            }
            let cancel = window.child_token();
            let watch = self.clone();
            let (id, client, ended) = (environment_id.clone(), env.clone(), cancel.clone());
            let own_spawner = spawner.clone();
            spawner.spawn_tracked(async move {
                tokio::select! {
                    () = ended.cancelled() => {}
                    // Apart from each other: a Computer without one of them still shows the other.
                    ((), ()) = async {
                        tokio::join!(
                            watch.follow(&id, &client, &own_spawner),
                            watch.follow_bots(&id, &client),
                        )
                    } => {}
                }
                watch.layout.release_watch_hub(&client).await;
            });
            watched.insert(environment_id, Watched { env, cancel });
        }
        let listed: BTreeSet<String> = self.computers.listed_ids();
        // The list is empty until the account loads it, so it says nothing before that.
        if !signed_in || !listed.is_empty() {
            self.layout.leave_missing_computers(&listed).await;
        }
    }

    async fn follow_bots(&self, environment_id: &str, env: &EnvironmentClient) {
        // `Try again` in the sidebar is about this Computer only.
        if self.is_own(env) {
            follow_bots(&self.projection, environment_id, env, &self.retries.bots).await;
        } else {
            follow_bots(&self.projection, environment_id, env, &Notify::new()).await;
        }
    }

    fn is_own(&self, env: &EnvironmentClient) -> bool {
        self.workbench
            .local_environment()
            .is_some_and(|local| local.same_client(env))
    }

    async fn follow(
        &self,
        environment_id: &str,
        env: &EnvironmentClient,
        spawner: &RuntimeSpawner,
    ) {
        loop {
            connected(env).await;
            self.layout.rebind_computer(environment_id, env).await;
            let Some(hub) = self.layout.watch_hub(env) else {
                return;
            };
            tokio::select! {
                () = hub.closed() => {}
                () = self.follow_layouts(environment_id, &hub) => {}
                () = self.follow_directory(environment_id, env, &hub, spawner) => {}
            }
            tokio::time::sleep(STREAM_RETRY_BACKOFF).await;
        }
    }

    async fn follow_layouts(&self, environment_id: &str, hub: &LayoutWatchHub) {
        let mut layouts = hub.subscribe();
        loop {
            let known = layouts.borrow_and_update().clone();
            for layout in known.values() {
                self.projection.set_core_layout(environment_id, layout);
            }
            if layouts.changed().await.is_err() {
                return;
            }
        }
    }

    /// Follows one directory stream until it ends.
    async fn follow_directory(
        &self,
        environment_id: &str,
        env: &EnvironmentClient,
        hub: &LayoutWatchHub,
        spawner: &RuntimeSpawner,
    ) {
        if let Ok(stream) = env.stream_environment(None).await {
            let mut events = DirectoryEvents {
                stream,
                watch: self,
                environment_id,
                env,
                hub,
                spawner,
            };
            let _ = self
                .projection
                .ingest_directory_stream(environment_id, &mut events, CancellationToken::new())
                .await;
        }
        if !env.snapshot().connected {
            hub.set_cores(BTreeSet::new());
        }
    }
}

/// Resolves with the Environment ID of `env` when it has a connection.
pub(crate) async fn connected(env: &EnvironmentClient) -> String {
    let mut connection = env.subscribe();
    if let Ok(snapshot) = connection.wait_for(|snapshot| snapshot.connected).await {
        return snapshot.environment_id.clone();
    }
    // The client was shut down. Its watch is cancelled when the next one arrives.
    std::future::pending().await
}

/// A directory stream that also moves what depends on it: the cores the layout stream covers, and
/// the terminals of another Computer in front.
struct DirectoryEvents<'a> {
    stream: Box<dyn EnvironmentStreamPort>,
    watch: &'a ComputerWatch,
    environment_id: &'a str,
    env: &'a EnvironmentClient,
    hub: &'a LayoutWatchHub,
    spawner: &'a RuntimeSpawner,
}

impl ShellEnvironmentStreamPort for DirectoryEvents<'_> {
    fn next_event(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<EnvironmentStreamEvent>, EnvironmentClientError>> {
        Box::pin(async move {
            // The projection holds the previous event by now.
            let cores = self.watch.projection.reachable_cores(self.environment_id);
            if !cores.is_empty() {
                self.hub.set_cores(cores);
            }
            let next = self.stream.next_event().await;
            // The daemon supervisor does all of this for this Computer.
            if !self.watch.is_own(self.env)
                && let Ok(Some(event)) = &next
            {
                if let EnvironmentStreamEvent::ExplainerReady(ready) = event {
                    self.watch
                        .explainers
                        .observe(self.environment_id, ready.clone());
                }
                self.watch
                    .layout
                    .observe_shell_completion(self.env, event, self.spawner);
                self.watch
                    .layout
                    .rebind_computer(self.environment_id, self.env)
                    .await;
            }
            next
        })
    }

    fn close(&mut self) {
        self.stream.close();
    }
}

impl Drop for DirectoryEvents<'_> {
    fn drop(&mut self) {
        self.stream.close();
    }
}
