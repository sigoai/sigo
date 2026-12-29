//! Follow one stream per current Computer and release it on window closure or replacement.
use super::{ComputerListing, ComputersManager};
use crate::{ShellEnvironmentStreamPort, projection_driver::ProjectionDriver};

mod bots;
mod devices;
use sigo_environment_client::{
    EnvironmentClient, EnvironmentClientError, EnvironmentStream, EnvironmentStreamEvent,
    WindowDemand, WindowWorkGate,
};
use sigo_layout_client::LayoutWatchHub;
use sigo_types::{BoxFuture, id::EnvironmentId};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

pub trait ComputerWatchPort: Send + Sync {
    fn local_environment(&self) -> Option<EnvironmentClient>;
    fn subscribe_environment(&self) -> watch::Receiver<Option<EnvironmentClient>>;
    fn window_demand(&self) -> WindowDemand;
    fn spawn(&self, task: BoxFuture<'static, ()>);
    fn rebind_computer<'a>(
        &'a self,
        id: &'a EnvironmentId,
        env: &'a EnvironmentClient,
    ) -> BoxFuture<'a, ()>;
    fn watch_hub(&self, env: &EnvironmentClient) -> Option<LayoutWatchHub>;
    fn release_watch_hub<'a>(&'a self, env: &'a EnvironmentClient) -> BoxFuture<'a, ()>;
    fn leave_missing_computers<'a>(
        &'a self,
        listed: &'a BTreeSet<EnvironmentId>,
    ) -> BoxFuture<'a, ()>;
    fn observe(&self, id: &EnvironmentId, event: &EnvironmentStreamEvent);
    fn observe_shell_completion(&self, env: &EnvironmentClient, event: &EnvironmentStreamEvent);
}

const STREAM_RETRY_BACKOFF: Duration = Duration::from_millis(500);

/// Owner of the per-Computer streams behind the sidebar.
#[derive(Clone)]
pub struct ComputerWatch {
    pub driver: ProjectionDriver,
    pub computers: ComputersManager,
    pub port: Arc<dyn ComputerWatchPort>,
}

struct Watched {
    env: EnvironmentClient,
    cancel: CancellationToken,
}

impl ComputerWatch {
    pub fn start(self, shutdown: CancellationToken) {
        let mut gate = WindowWorkGate::new(
            &self.port.window_demand(),
            &shutdown,
            "projection.computers-watch",
        );
        let mut local = self.port.subscribe_environment();
        let mut account = self.computers.subscribe();
        Arc::clone(&self.port).spawn(Box::pin(async move {
            while gate.enter().await {
                let window = shutdown.child_token();
                let mut watched = BTreeMap::new();
                loop {
                    local.borrow_and_update();
                    let signed_in =
                        account.borrow_and_update().listing != ComputerListing::SignedOut;
                    self.reconcile(&mut watched, signed_in, &window).await;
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
        }));
    }

    /// Starts and stops watches so that each current client has exactly one.
    async fn reconcile(
        &self,
        watched: &mut BTreeMap<EnvironmentId, Watched>,
        signed_in: bool,
        window: &CancellationToken,
    ) {
        let mut current = self.computers.remote_clients();
        if let Some(env) = self.port.local_environment()
            && let Some(environment_id) = env.snapshot().environment_id
        {
            current.insert(environment_id, env);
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
            self.port.spawn(Box::pin(async move {
                tokio::select! {
                    () = ended.cancelled() => {}
                    ((), (), ()) = async {
                        tokio::join!(
                            watch.follow(&id, &client),
                            watch.follow_bots(&id, &client),
                            watch.follow_devices(&id, &client),
                        )
                    } => {}
                }
                watch.port.release_watch_hub(&client).await;
                watch.forget_unlisted(&id);
            }));
            watched.insert(environment_id, Watched { env, cancel });
        }
        let listed: BTreeSet<EnvironmentId> = self.computers.listed_ids();
        // The list is empty until the account loads it, so it says nothing before that.
        if !signed_in || !listed.is_empty() {
            self.port.leave_missing_computers(&listed).await;
        }
    }

    /// A late event of a Computer that just left the list can have brought it back. Its watch is over
    /// now, so nothing writes after this.
    fn forget_unlisted(&self, environment_id: &EnvironmentId) {
        let local = self
            .port
            .local_environment()
            .and_then(|env| env.snapshot().environment_id);
        if local.as_ref() != Some(environment_id)
            && !self.computers.listed_ids().contains(environment_id)
        {
            self.driver.projection.remove_computer(environment_id);
        }
    }

    async fn follow(&self, environment_id: &EnvironmentId, env: &EnvironmentClient) {
        loop {
            connected(env).await;
            self.port.rebind_computer(environment_id, env).await;
            let Some(hub) = self.port.watch_hub(env) else {
                return;
            };
            tokio::select! {
                () = hub.closed() => {}
                () = self.follow_layouts(environment_id, &hub) => {}
                () = self.follow_directory(environment_id, env, &hub) => {}
            }
            tokio::time::sleep(STREAM_RETRY_BACKOFF).await;
        }
    }

    async fn follow_layouts(&self, environment_id: &EnvironmentId, hub: &LayoutWatchHub) {
        let mut layouts = hub.subscribe();
        loop {
            let known = layouts.borrow_and_update().clone();
            for layout in known.values() {
                self.driver
                    .projection
                    .set_core_layout(environment_id, layout);
            }
            if layouts.changed().await.is_err() {
                return;
            }
        }
    }

    /// Follows one directory stream until it ends.
    async fn follow_directory(
        &self,
        environment_id: &EnvironmentId,
        env: &EnvironmentClient,
        hub: &LayoutWatchHub,
    ) {
        if let Ok(stream) = env.stream_environment(None).await {
            let mut events = DirectoryEvents {
                stream,
                watch: self,
                environment_id,
                env,
                hub,
            };
            let _ = self
                .driver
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
pub async fn connected(env: &EnvironmentClient) -> EnvironmentId {
    let mut connection = env.subscribe();
    if let Ok(snapshot) = connection
        .wait_for(|snapshot| snapshot.connected && snapshot.environment_id.is_some())
        .await
        && let Some(id) = snapshot.environment_id.clone()
    {
        return id;
    }
    // The client was shut down. Its watch is cancelled when the next one arrives.
    std::future::pending().await
}

/// A directory stream that also moves what depends on it: the cores the layout stream covers, and
/// the terminals of another Computer in front.
struct DirectoryEvents<'a> {
    stream: EnvironmentStream,
    watch: &'a ComputerWatch,
    environment_id: &'a EnvironmentId,
    env: &'a EnvironmentClient,
    hub: &'a LayoutWatchHub,
}

impl ShellEnvironmentStreamPort for DirectoryEvents<'_> {
    fn next_event(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<EnvironmentStreamEvent>, EnvironmentClientError>> {
        Box::pin(async move {
            // The projection holds the previous event by now.
            let cores = self
                .watch
                .driver
                .projection
                .reachable_cores(self.environment_id);
            if !cores.is_empty() {
                self.hub.set_cores(cores);
            }
            let next = self.stream.next_event().await;
            // The daemon supervisor does all of this for this Computer.
            let own_computer = self
                .watch
                .port
                .local_environment()
                .is_some_and(|local| local.same_client(self.env));
            if !own_computer && let Ok(Some(event)) = &next {
                self.watch.port.observe(self.environment_id, event);
                self.watch.port.observe_shell_completion(self.env, event);
                self.watch
                    .port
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
