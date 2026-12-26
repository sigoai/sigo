//! Background sources for Desktop workbench projections.

use crate::computers::{ComputerStatus, ComputersSnapshot, connected};
use crate::{
    ComputerMetadataInput, FRAME_COALESCE_INTERVAL_MS, PaneRuntimeInput, SidebarChrome,
    SidebarWorkspaceItemSlice, TerminalTarget, WorkbenchProjection,
};
use sigo_environment_client::{
    ConnectedCoreHandle, EnvironmentClient, InboxStreamEvent, WindowDemand, WindowWorkGate,
};
use sigo_layout_client::LayoutSceneView;
use sigo_types::{BoxFuture, id::PaneId};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::{Notify, watch};
use tokio_util::sync::CancellationToken;

const STREAM_RETRY_BACKOFF: Duration = Duration::from_millis(500);

pub struct PaneInput {
    pub id: PaneId,
    pub title: String,
    pub runtime: PaneRuntimeInput,
}

pub struct ShellInput {
    pub connection: String,
    pub signed_in: bool,
    pub reduced_motion: bool,
    pub panes: Vec<PaneInput>,
}

pub trait ShellSource: Send {
    fn current(&mut self) -> ShellInput;
    fn changed(&mut self) -> BoxFuture<'_, bool>;
    fn workspace_session(
        &self,
    ) -> BoxFuture<
        '_,
        Option<(
            sigo_service_client::ServiceOrigin,
            sigo_types::secret::SecretString,
        )>,
    >;
}

pub struct ProjectionSources {
    pub shell: Box<dyn ShellSource>,
    pub computers: watch::Receiver<ComputersSnapshot>,
    pub scene: watch::Receiver<Option<LayoutSceneView>>,
    pub front: watch::Receiver<Option<ConnectedCoreHandle>>,
    pub environment: watch::Receiver<Option<EnvironmentClient>>,
    pub window: WindowDemand,
}

#[derive(Default)]
struct FeatureRetries {
    bots: Notify,
    inbox: Notify,
}

#[derive(Clone)]
pub struct ProjectionDriver {
    projection: WorkbenchProjection,
    retries: Arc<FeatureRetries>,
}

impl ProjectionDriver {
    pub fn new(projection: WorkbenchProjection) -> Self {
        Self {
            projection,
            retries: Arc::default(),
        }
    }

    pub fn retry_bots(&self) {
        self.retries.bots.notify_one();
    }

    pub fn retry_inbox(&self) {
        self.retries.inbox.notify_one();
    }

    pub fn remove_inbox_entry(&self, target: &TerminalTarget) {
        self.projection.apply_inbox_event(
            &target.environment_id,
            InboxStreamEvent::Removed {
                cursor: None,
                environment_id: target.environment_id.clone(),
                core_id: target.core_id.clone(),
                terminal_id: target.terminal_id.clone(),
            },
        );
    }

    pub async fn follow_sidebar(
        self,
        mut changes: watch::Receiver<SidebarChrome>,
        shutdown: CancellationToken,
    ) {
        loop {
            let hidden = changes.borrow_and_update().hidden_bot_ids.clone();
            self.projection.set_hidden_bot_ids(hidden);
            tokio::select! {
                () = shutdown.cancelled() => break,
                result = changes.changed() => if result.is_err() { break },
            }
        }
    }

    /// Re-enter with the latest snapshot after reopening. Dropping the futures cancels all
    /// subscriptions, workspaces requests and timers when the window no longer needs them.
    pub async fn run(self, sources: ProjectionSources, shutdown: CancellationToken) {
        let ProjectionSources {
            mut shell,
            mut computers,
            mut scene,
            mut front,
            mut environment,
            window,
        } = sources;
        let mut gate = WindowWorkGate::new(&window, &shutdown, "projection");
        while gate.enter().await {
            let work = async {
                tokio::join!(
                    self.follow_shell(shell.as_mut()),
                    self.follow_computers(&mut computers),
                    self.follow_layout(&mut scene, &mut front),
                    self.follow_streams(&mut environment),
                    self.flush_titles(),
                );
            };
            tokio::select! {
                () = shutdown.cancelled() => break,
                open = gate.closed() => if !open { break },
                () = work => break,
            }
        }
    }

    async fn follow_shell(&self, source: &mut dyn ShellSource) {
        let mut last_signed_in = false;
        loop {
            let input = source.current();
            self.projection.set_shell_flags(
                input.connection,
                input.signed_in,
                input.reduced_motion,
            );
            if input.signed_in && !last_signed_in {
                if let Some((origin, bearer)) = source.workspace_session().await
                    && let Ok(client) = sigo_service_client::ServiceClient::new(origin)
                    && let Ok(workspaces) = client.list_workspaces(bearer.expose_secret()).await
                {
                    self.projection.set_workspaces(
                        workspaces
                            .into_iter()
                            .map(|workspace| SidebarWorkspaceItemSlice {
                                route: format!("/?workspaces={}", workspace.id),
                                workspace_id: workspace.id,
                                name: workspace.name,
                                shared: workspace.member_count > 1,
                            })
                            .collect(),
                    );
                }
            } else if !input.signed_in && last_signed_in {
                self.projection.set_workspaces(Vec::new());
                self.projection.reset_web_bridge_summaries();
            }
            last_signed_in = input.signed_in;
            let now = now_unix_ms();
            for pane in input.panes {
                self.projection.push_pane_title(&pane.id, pane.title, now);
                self.projection.set_pane_runtime(pane.id, pane.runtime);
            }
            if !source.changed().await {
                break;
            }
        }
    }

    async fn follow_computers(&self, rx: &mut watch::Receiver<ComputersSnapshot>) {
        loop {
            let mut attention = false;
            for computer in rx.borrow_and_update().computers.clone() {
                attention |= matches!(
                    computer.status,
                    ComputerStatus::PendingApproval | ComputerStatus::Refused
                );
                self.projection.upsert_computer(ComputerMetadataInput {
                    environment_id: computer.environment_id,
                    name: computer.name,
                    is_self: computer.origin.is_local(),
                    status: computer.status.label().to_owned(),
                    online: computer.status == ComputerStatus::Online,
                    service_online: computer.service_online,
                    last_seen_at_ms: computer.last_seen_at_ms,
                    latency_ms: computer.latency_ms,
                    status_message: computer.status.message().to_owned(),
                    can_create: computer.actions.can_create,
                    can_remove: computer.actions.can_remove,
                });
            }
            self.projection.set_footer_attention_dot(attention);
            if rx.changed().await.is_err() {
                break;
            }
        }
    }

    async fn follow_layout(
        &self,
        scenes: &mut watch::Receiver<Option<LayoutSceneView>>,
        fronts: &mut watch::Receiver<Option<ConnectedCoreHandle>>,
    ) {
        loop {
            let scene = scenes.borrow_and_update().clone();
            let front = fronts.borrow_and_update().clone();
            if let Some(scene) = scene
                && let Some(front) = front.filter(|front| front.core_id == scene.core_id)
            {
                self.projection
                    .set_active_scene(&front.environment_id, scene);
            }
            tokio::select! {
                res = scenes.changed() => if res.is_err() { break },
                res = fronts.changed() => if res.is_err() { break },
            }
        }
    }

    async fn follow_streams(&self, local: &mut watch::Receiver<Option<EnvironmentClient>>) {
        loop {
            let env = local.borrow_and_update().clone();
            let follow = async {
                let Some(env) = env else { return };
                let inbox = async {
                    loop {
                        let id = connected(&env).await;
                        self.projection
                            .watch_inbox(&id, &env, &self.retries.inbox)
                            .await;
                        tokio::time::sleep(STREAM_RETRY_BACKOFF).await;
                    }
                };
                let bots = async {
                    loop {
                        let id = connected(&env).await;
                        self.projection
                            .watch_bots(&id, &env, &self.retries.bots)
                            .await;
                        tokio::time::sleep(STREAM_RETRY_BACKOFF).await;
                    }
                };
                tokio::join!(inbox, bots);
            };
            tokio::select! {
                () = follow => {
                    if local.changed().await.is_err() { break; }
                }
                changed = local.changed() => if changed.is_err() { break },
            }
        }
    }

    async fn flush_titles(&self) {
        let mut interval = tokio::time::interval(Duration::from_millis(FRAME_COALESCE_INTERVAL_MS));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            let _ = self.projection.flush_coalesced(now_unix_ms());
        }
    }
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| {
            u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Source {
        updates: watch::Receiver<bool>,
        session_requests: Arc<AtomicUsize>,
    }

    impl ShellSource for Source {
        fn current(&mut self) -> ShellInput {
            ShellInput {
                connection: "connected".into(),
                signed_in: *self.updates.borrow_and_update(),
                reduced_motion: false,
                panes: Vec::new(),
            }
        }

        fn changed(&mut self) -> BoxFuture<'_, bool> {
            Box::pin(async { self.updates.changed().await.is_ok() })
        }

        fn workspace_session(
            &self,
        ) -> BoxFuture<
            '_,
            Option<(
                sigo_service_client::ServiceOrigin,
                sigo_types::secret::SecretString,
            )>,
        > {
            self.session_requests.fetch_add(1, Ordering::Relaxed);
            Box::pin(async { None })
        }
    }

    #[tokio::test]
    async fn opening_and_reopening_project_the_latest_sign_in_once_per_open_window() {
        let projection = WorkbenchProjection::new();
        let mut chrome = projection.subscribe_window_chrome();
        let driver = ProjectionDriver::new(projection.clone());
        let window = WindowDemand::new(false);
        let shutdown = CancellationToken::new();
        let (account, updates) = watch::channel(true);
        let requests = Arc::new(AtomicUsize::new(0));
        let (_computers, computers) = watch::channel(ComputersSnapshot::default());
        let (_scene, scene) = watch::channel(None);
        let (_front, front) = watch::channel(None);
        let (_environment, environment) = watch::channel(None);
        let sources = ProjectionSources {
            shell: Box::new(Source {
                updates,
                session_requests: requests.clone(),
            }),
            computers,
            scene,
            front,
            environment,
            window: window.clone(),
        };
        let actor = tokio::spawn(driver.run(sources, shutdown.clone()));
        tokio::task::yield_now().await;
        assert_eq!(requests.load(Ordering::Relaxed), 0);
        window.set_open(true);
        chrome.changed().await.unwrap();
        assert!(chrome.borrow_and_update_clone().signed_in);
        account.send_replace(true);
        tokio::task::yield_now().await;
        assert_eq!(requests.load(Ordering::Relaxed), 1);
        window.set_open(false);
        tokio::task::yield_now().await;
        account.send_replace(false);
        tokio::task::yield_now().await;
        assert!(projection.window_chrome().signed_in);
        window.set_open(true);
        chrome.changed().await.unwrap();
        assert!(!chrome.borrow_and_update_clone().signed_in);
        account.send_replace(true);
        chrome.changed().await.unwrap();
        assert_eq!(requests.load(Ordering::Relaxed), 2);
        shutdown.cancel();
        actor.await.unwrap();
    }
}
