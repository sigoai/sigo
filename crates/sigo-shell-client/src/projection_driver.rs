//! Background sources for Desktop workbench projections.

use crate::computers::{ComputerStatus, ComputersSnapshot, connected};
use crate::{
    ComputerMetadataInput, FRAME_COALESCE_INTERVAL_MS, PaneRuntimeInput, SidebarChrome,
    SidebarChromeController, SidebarSpacesSlice, SidebarWorkspaceItemSlice, WorkbenchProjection,
};
use sigo_environment_client::{
    BackoffConfig, ConnectedCoreHandle, CorePowerEvent, EnvironmentClient, PowerEventStream,
    WindowDemand, WindowWorkGate, jitter_seed,
};
use sigo_layout_client::LayoutSceneView;
use sigo_service_client::{ServiceClient, Workspace};
use sigo_types::{
    BoxFuture,
    id::{CoreId, EnvironmentId, PaneId, SpaceId},
    secret::SecretString,
};
use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::{Notify, watch};
use tokio_util::sync::CancellationToken;

const STREAM_RETRY_BACKOFF: Duration = Duration::from_millis(500);
/// As often as the Web and Mobile apps ask for the account Inbox.
const WORKSPACES_POLL_INTERVAL: Duration = Duration::from_mins(1);
/// After a failure, so that the count is right soon after the network is back.
const WORKSPACES_RETRY: BackoffConfig = BackoffConfig {
    initial_ms: 2_000,
    max_ms: 30_000,
    max_jitter_percent: 20,
};

/// Which of the four tiles a Workspace has. The Service sends `tile-1` to `tile-4`.
fn tile_tone(color: &str) -> u32 {
    color
        .strip_prefix("tile-")
        .and_then(|tone| tone.parse().ok())
        .filter(|tone| (1..=4).contains(tone))
        .unwrap_or(1)
}

fn workspace_row(workspace: Workspace) -> SidebarWorkspaceItemSlice {
    SidebarWorkspaceItemSlice {
        route: format!("/?workspaces={}", workspace.id),
        workspace_id: workspace.id,
        name: workspace.name,
        tone: tile_tone(&workspace.color),
        shared: workspace.member_count > 1,
    }
}

/// Asks the Service as the signed-in account.
type AccountSession = (ServiceClient, SecretString);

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
    ) -> BoxFuture<'_, Option<(sigo_service_client::ServiceOrigin, SecretString)>>;
}

pub struct ProjectionSources {
    pub shell: Box<dyn ShellSource>,
    pub computers: watch::Receiver<ComputersSnapshot>,
    pub scene: watch::Receiver<Option<LayoutSceneView>>,
    pub front: watch::Receiver<Option<ConnectedCoreHandle>>,
    pub environment: watch::Receiver<Option<EnvironmentClient>>,
    pub window: WindowDemand,
    pub power: PowerEventStream,
}

#[derive(Default)]
struct FeatureRetries {
    bots: Notify,
    inbox: Notify,
}

#[derive(Clone)]
pub struct ProjectionDriver {
    pub(crate) projection: WorkbenchProjection,
    retries: Arc<FeatureRetries>,
}

impl ProjectionDriver {
    pub fn new(projection: WorkbenchProjection) -> Self {
        Self {
            projection,
            retries: Arc::default(),
        }
    }

    pub(crate) fn bots_retry(&self) -> &Notify {
        &self.retries.bots
    }

    pub fn retry_bots(&self) {
        self.retries.bots.notify_one();
    }

    pub fn retry_inbox(&self) {
        self.retries.inbox.notify_one();
    }

    /// Lists in the sidebar what the person chose, now and after each change, and keeps the
    /// Computer of the Space in front among it.
    pub async fn follow_sidebar(
        self,
        chrome: SidebarChromeController,
        shutdown: CancellationToken,
    ) {
        let mut changes = chrome.subscribe();
        let mut spaces = self.projection.subscribe_sidebar_spaces();
        let mut front = FrontSpace::default();
        self.apply_sidebar(changes.borrow_and_update().clone());
        loop {
            tokio::select! {
                () = shutdown.cancelled() => break,
                result = changes.changed() => {
                    if result.is_err() { break }
                    self.apply_sidebar(changes.borrow_and_update().clone());
                }
                result = spaces.changed() => {
                    if result.is_err() { break }
                    let hidden = front.hidden_by_filter(&spaces.borrow_and_update_clone());
                    if let Some(environment_id) = hidden {
                        let filter = self.projection.filter_for(&environment_id);
                        chrome.show_computer(filter, &environment_id).await;
                    }
                }
            }
        }
    }

    fn apply_sidebar(&self, chosen: SidebarChrome) {
        self.projection.set_hidden_bot_ids(chosen.hidden_bot_ids);
        self.projection.set_computer_filter(chosen.computer_filter);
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
            mut power,
        } = sources;
        let mut gate = WindowWorkGate::new(&window, &shutdown, "projection");
        while gate.enter().await {
            let (sessions, mut session) = watch::channel(None);
            let mut lists = session.clone();
            let work = async {
                tokio::join!(
                    self.follow_shell(shell.as_mut(), &sessions),
                    self.follow_workspaces(&mut session, &mut power),
                    self.follow_workspace_list(&mut lists),
                    self.follow_computers(&mut computers),
                    self.follow_layout(&mut scene, &mut front),
                    self.follow_local_inbox(&mut environment),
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

    async fn follow_shell(
        &self,
        source: &mut dyn ShellSource,
        sessions: &watch::Sender<Option<AccountSession>>,
    ) {
        let mut last_signed_in = false;
        loop {
            let input = source.current();
            self.projection.set_shell_flags(
                input.connection,
                input.signed_in,
                input.reduced_motion,
            );
            if input.signed_in && !last_signed_in {
                let session = match source.workspace_session().await {
                    Some((origin, bearer)) => ServiceClient::new(origin)
                        .ok()
                        .map(|client| (client, bearer)),
                    None => None,
                };
                sessions.send_replace(session);
            } else if !input.signed_in && last_signed_in {
                sessions.send_replace(None);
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

    /// Keeps what waits in Workspaces right, also while no page of the Web surface is open.
    async fn follow_workspaces(
        &self,
        sessions: &mut watch::Receiver<Option<AccountSession>>,
        power: &mut PowerEventStream,
    ) {
        loop {
            let session = sessions.borrow_and_update().clone();
            let poll = async {
                let Some((client, bearer)) = session else {
                    return std::future::pending().await;
                };
                let mut failures = 0;
                loop {
                    tokio::select! {
                        // What the Service answers now may be older than what the page just said.
                        () = self.projection.workspaces_reported() => failures = 0,
                        inbox = client.workspace_inbox(bearer.expose_secret()) => match inbox {
                            Ok(inbox) => {
                                self.projection.set_workspace_inbox(inbox);
                                self.projection.workspaces_changed();
                                failures = 0;
                            }
                            // Without an answer it stays as it was.
                            Err(_) => failures += 1,
                        }
                    }
                    let pause = if failures == 0 {
                        WORKSPACES_POLL_INTERVAL
                    } else {
                        Duration::from_millis(WORKSPACES_RETRY.delay_ms(failures, jitter_seed()))
                    };
                    self.pause_before_workspaces(pause, power).await;
                }
            };
            tokio::select! {
                () = poll => {}
                changed = sessions.changed() => if changed.is_err() { break },
            }
        }
    }

    /// Lists the Workspaces at sign-in, and again after each answer about what waits and each change
    /// that a page can have made. A failure keeps the list and is tried again.
    async fn follow_workspace_list(&self, sessions: &mut watch::Receiver<Option<AccountSession>>) {
        loop {
            let session = sessions.borrow_and_update().clone();
            let read = async {
                let Some((client, bearer)) = session else {
                    return std::future::pending().await;
                };
                let mut failures = 0;
                loop {
                    match client.list_workspaces(bearer.expose_secret()).await {
                        Ok(workspaces) => {
                            failures = 0;
                            let rows = workspaces.into_iter().map(workspace_row);
                            self.projection.set_workspaces(rows.collect());
                        }
                        Err(_) => failures += 1,
                    }
                    let retry =
                        Duration::from_millis(WORKSPACES_RETRY.delay_ms(failures, jitter_seed()));
                    tokio::select! {
                        () = self.projection.workspaces_may_differ() => {}
                        () = tokio::time::sleep(retry), if failures > 0 => {}
                    }
                }
            };
            tokio::select! {
                () = read => {}
                changed = sessions.changed() => if changed.is_err() { break },
            }
        }
    }

    /// Ends after `pause`, which each report of the page starts again, or once the Mac wakes: its
    /// clock for pauses stands still while it sleeps.
    async fn pause_before_workspaces(&self, pause: Duration, power: &mut PowerEventStream) {
        loop {
            tokio::select! {
                () = tokio::time::sleep(pause) => return,
                () = self.projection.workspaces_reported() => {}
                event = power.next() => match event {
                    Some(CorePowerEvent::Resume) => return,
                    Some(_) => {}
                    None => return tokio::time::sleep(pause).await,
                },
            }
        }
    }

    async fn follow_computers(&self, rx: &mut watch::Receiver<ComputersSnapshot>) {
        let mut listed = BTreeSet::new();
        loop {
            let computers = rx.borrow_and_update().computers.clone();
            let current = computers
                .iter()
                .map(|computer| computer.environment_id.clone())
                .collect();
            for gone in listed.difference(&current) {
                self.projection.remove_computer(gone);
            }
            listed = current;
            let mut attention = false;
            for computer in computers {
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

    async fn follow_local_inbox(&self, local: &mut watch::Receiver<Option<EnvironmentClient>>) {
        loop {
            let env = local.borrow_and_update().clone();
            let follow = async {
                let Some(env) = env else { return };
                loop {
                    let id = connected(&env).await;
                    self.projection
                        .watch_inbox(&id, &env, &self.retries.inbox)
                        .await;
                    tokio::time::sleep(STREAM_RETRY_BACKOFF).await;
                }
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

/// The Space in front, to tell when the person went to another one.
#[derive(Debug, Default)]
struct FrontSpace(Option<(EnvironmentId, Option<CoreId>, SpaceId)>);

impl FrontSpace {
    /// The Computer of a Space that came in front while the filter hides it. A filter changed by
    /// hand hides the Space in front too, and that is what the person asked for.
    fn hidden_by_filter(&mut self, slice: &SidebarSpacesSlice) -> Option<EnvironmentId> {
        // Between two layouts there is no Space in front.
        let environment_id = slice.active_environment_id.clone()?;
        let next = (
            environment_id.clone(),
            slice.active_core_id.clone(),
            slice.active_space_id.clone()?,
        );
        if self.0.as_ref() == Some(&next) {
            return None;
        }
        // The Space of the last launch opens by itself, so the first one is no choice.
        let went = self.0.replace(next).is_some();
        let shown = slice.shown_environment_id.as_ref()?;
        (went && *shown != environment_id).then_some(environment_id)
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
    use sigo_environment_client::PowerEvents;
    use sigo_service_client::{WorkspaceInbox, WorkspaceInboxItem, WorkspaceInboxPlace};
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn the_filter_follows_a_space_that_the_person_goes_to_and_nothing_else() {
        let slice = |environment: &str, space: &str, shown: Option<&str>| SidebarSpacesSlice {
            active_environment_id: Some(environment.parse().unwrap()),
            active_space_id: space.parse().ok(),
            shown_environment_id: shown.map(|id| id.parse().unwrap()),
            ..Default::default()
        };
        let mut front = FrontSpace::default();
        for (space, shown) in [
            // The Space of the last launch, then a filter that was changed by hand.
            ("a", "mac"),
            ("a", "vps"),
            // Between two layouts.
            ("", "mac"),
            ("a", "mac"),
        ] {
            let went = front.hidden_by_filter(&slice("mini", space, Some(shown)));
            assert_eq!(went, None, "{space} {shown}");
        }
        assert_eq!(
            front.hidden_by_filter(&slice("mini", "b", Some("mac"))),
            Some("mini".parse().unwrap())
        );
        assert_eq!(
            front.hidden_by_filter(&slice("mac", "c", Some("mac"))),
            None
        );
        assert_eq!(front.hidden_by_filter(&slice("mini", "b", None)), None);
    }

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
        ) -> BoxFuture<'_, Option<(sigo_service_client::ServiceOrigin, SecretString)>> {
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
                session_requests: Arc::clone(&requests),
            }),
            computers,
            scene,
            front,
            environment,
            window: window.clone(),
            power: PowerEvents::new().subscribe(),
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

    /// Answers each `GET /v1/workspaces/inbox` with what the channel says, once it says it.
    async fn inbox_service(
        mut answers: tokio::sync::mpsc::Receiver<&'static str>,
        asked: Arc<Notify>,
    ) -> AccountSession {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            loop {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = vec![0u8; 4096];
                let read = socket.read(&mut request).await.unwrap();
                assert!(request[..read].starts_with(b"GET /v1/workspaces/inbox "));
                asked.notify_one();
                let Some(body) = answers.recv().await else {
                    return;
                };
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = socket.write_all(head.as_bytes()).await;
                let _ = socket.write_all(body.as_bytes()).await;
            }
        });
        let origin = sigo_service_client::ServiceOrigin::parse(&origin).unwrap();
        (
            ServiceClient::new(origin).unwrap(),
            SecretString::new("session".into()),
        )
    }

    #[tokio::test]
    async fn the_service_says_what_waits_and_what_the_page_says_wins_over_an_older_answer() {
        const WAITS: &str = r#"{
            "items":[{"kind":"invitation","id":"i1","createdAt":5,
                "workspace":{"id":"pay","name":"Payments"},"role":"member"},
                {"kind":"from_a_newer_service","id":"i2","createdAt":6,
                "workspace":{"id":"pay","name":"Payments"}}],
            "notifications":[],
            "mentions":[{"workspace":{"id":"pay","name":"Payments"},"taskKey":"PAY-1",
                "taskTitle":"Refunds","commentId":"c1","since":9}]}"#;
        const NOTHING: &str = r#"{"items":[],"notifications":[]}"#;
        let projection = WorkbenchProjection::new();
        projection.set_shell_flags("connected", true, false);
        let waits = || projection.waiting().counts.workspaces;
        let mut waiting = projection.subscribe_waiting();
        let (answer, answers) = tokio::sync::mpsc::channel(4);
        let asked = Arc::new(Notify::new());
        let session = inbox_service(answers, Arc::clone(&asked)).await;
        let (sessions, mut rx) = watch::channel(Some(session.clone()));
        let power = PowerEvents::new();
        let mut events = power.subscribe();
        let driver = ProjectionDriver::new(projection.clone());
        let actor =
            tokio::spawn(async move { driver.follow_workspaces(&mut rx, &mut events).await });

        asked.notified().await;
        assert_eq!(waits(), 0);
        answer.send(WAITS).await.unwrap();
        waiting.changed().await.unwrap();
        assert_eq!(waits(), 2);

        // The person reads it in the page while the Service is asked again.
        sessions.send_replace(Some(session.clone()));
        asked.notified().await;
        projection.report_workspace_inbox(WorkspaceInbox::default());
        answer.send(WAITS).await.unwrap();
        // The next sign-in is asked after that answer, so it was dropped.
        sessions.send_replace(Some(session));
        asked.notified().await;
        assert_eq!(waits(), 0);
        answer.send(WAITS).await.unwrap();
        waiting.changed().await.unwrap();
        while waits() == 0 {
            waiting.changed().await.unwrap();
        }

        // Nothing is asked for a minute, but a Mac that wakes asks at once.
        power.publish(CorePowerEvent::Resume);
        asked.notified().await;
        answer.send(NOTHING).await.unwrap();
        while waits() > 0 {
            waiting.changed().await.unwrap();
        }
        drop(sessions);
        actor.await.unwrap();
    }

    #[tokio::test]
    async fn a_workspace_made_in_a_page_is_listed_at_once() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let projection = WorkbenchProjection::new();
        projection.set_shell_flags("connected", true, false);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let origin = sigo_service_client::ServiceOrigin::parse(&origin).unwrap();
        let session = (
            ServiceClient::new(origin).unwrap(),
            SecretString::new("session".into()),
        );
        let (_sessions, mut rx) = watch::channel(Some(session));
        let driver = ProjectionDriver::new(projection.clone());
        let actor = tokio::spawn(async move { driver.follow_workspace_list(&mut rx).await });
        let mut bots = projection.subscribe_sidebar_bots();
        for (names, listed) in [
            (&["Payments"][..], &[("Payments", 2)][..]),
            (&["Payments", "Design"], &[("Payments", 2), ("Design", 2)]),
        ] {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = vec![0u8; 4096];
            let read = socket.read(&mut request).await.unwrap();
            assert!(request[..read].starts_with(b"GET /v1/workspaces "));
            let rows = names.iter().map(|name| {
                serde_json::json!({
                    "id": name.to_lowercase(), "name": name, "key": "K", "color": "tile-2",
                    "version": 1, "role": "owner", "memberCount": 1, "membersCanInvite": true,
                    "canInvite": true, "createdAt": 1, "updatedAt": 1,
                })
            });
            let body = serde_json::Value::Array(rows.collect()).to_string();
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            socket.write_all(head.as_bytes()).await.unwrap();
            bots.changed().await.unwrap();
            let workspaces = projection.sidebar_bots().workspaces;
            let rows: Vec<_> = workspaces
                .iter()
                .map(|row| (row.name.as_str(), row.tone))
                .collect();
            assert_eq!(rows, listed);
            projection.workspaces_changed();
        }
        actor.abort();
    }

    #[tokio::test]
    async fn a_service_out_of_reach_keeps_the_count_and_is_asked_again_soon() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let projection = WorkbenchProjection::new();
        projection.set_shell_flags("connected", true, false);
        let inbox = WorkspaceInbox {
            items: vec![WorkspaceInboxItem {
                id: "i1".into(),
                workspace: WorkspaceInboxPlace {
                    id: "pay".parse().unwrap(),
                    name: "Payments".into(),
                },
                created_at: 5,
            }],
            mentions: Vec::new(),
        };
        projection.set_workspace_inbox(inbox);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let origin = sigo_service_client::ServiceOrigin::parse(&origin).unwrap();
        let session = (
            ServiceClient::new(origin).unwrap(),
            SecretString::new("session".into()),
        );
        let (_sessions, mut rx) = watch::channel(Some(session));
        let power = PowerEvents::new();
        let mut events = power.subscribe();
        let driver = ProjectionDriver::new(projection.clone());
        let actor =
            tokio::spawn(async move { driver.follow_workspaces(&mut rx, &mut events).await });

        let (lost, _) = listener.accept().await.unwrap();
        drop(lost);
        // Far sooner than the minute between two answers.
        let again = tokio::time::timeout(Duration::from_secs(20), listener.accept());
        let (mut socket, _) = again.await.expect("asked again").unwrap();
        assert_eq!(projection.waiting().counts.workspaces, 1);
        let mut request = vec![0u8; 4096];
        let _ = socket.read(&mut request).await.unwrap();
        let mut waiting = projection.subscribe_waiting();
        socket
            .write_all(
                b"HTTP/1.1 200 OK\r\nContent-Length: 12\r\nConnection: close\r\n\r\n{\"items\":[]}",
            )
            .await
            .unwrap();
        waiting.changed().await.unwrap();
        assert_eq!(projection.waiting().counts.workspaces, 0);
        actor.abort();
    }
}
