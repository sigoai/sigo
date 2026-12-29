//! Background sources for Desktop workbench projections.

use crate::computers::{
    AccountChanges, ComputerEntrySnapshot, ComputerStatus, ComputersSnapshot, connected,
};
use crate::{
    ComputerMetadataInput, FRAME_COALESCE_INTERVAL_MS, PaneRuntimeInput, SidebarChrome,
    SidebarChromeController, SidebarSpacesSlice, SidebarWorkspaceItemSlice, WorkbenchProjection,
};
use sigo_environment_client::{
    BackoffConfig, ConnectedCoreHandle, CorePowerEvent, EnvironmentClient, PowerEventStream,
    WindowDemand, WindowWorkGate, jitter_seed,
};
use sigo_layout_client::LayoutSceneView;
use sigo_service_client::{AccountIdentity, ServiceClient, ServiceOrigin, Workspace};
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

/// Asks the Service as `account`, and says whose the answers are.
#[derive(Clone)]
struct AccountSession {
    account: AccountIdentity,
    client: ServiceClient,
    bearer: SecretString,
}

pub struct PaneInput {
    pub id: PaneId,
    pub title: String,
    pub runtime: PaneRuntimeInput,
}

pub struct ShellInput {
    pub connection: String,
    pub reduced_motion: bool,
    pub panes: Vec<PaneInput>,
}

pub trait ShellSource: Send {
    fn current(&mut self) -> ShellInput;
    fn changed(&mut self) -> BoxFuture<'_, bool>;
}

pub trait AccountSessions: Send + Sync {
    /// `None` unless `account` is the one that is signed in, before and after its key was read.
    fn session<'a>(
        &'a self,
        account: &'a AccountIdentity,
    ) -> BoxFuture<'a, Option<(ServiceOrigin, SecretString)>>;
}

pub struct ProjectionSources {
    pub shell: Box<dyn ShellSource>,
    pub account: Box<dyn AccountChanges>,
    pub sessions: Arc<dyn AccountSessions>,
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
            mut account,
            sessions: keys,
            mut computers,
            mut scene,
            mut front,
            mut environment,
            window,
            mut power,
        } = sources;
        let signed_in = account.current().identity();
        self.projection.set_account(signed_in.clone());
        let (accounts, account_changes) = watch::channel(signed_in);
        // Settings and the menu bar can sign in and out while the main window is closed.
        let follow_account = self.follow_account(account.as_mut(), &accounts);
        let follow_window = async {
            let mut gate = WindowWorkGate::new(&window, &shutdown, "projection");
            while gate.enter().await {
                let mut accounts = account_changes.clone();
                accounts.mark_changed();
                let (sessions, mut session) = watch::channel(None);
                let mut lists = session.clone();
                let mut listed = computers.clone();
                let mut list_accounts = accounts.clone();
                let mut front_accounts = accounts.clone();
                let work = async {
                    tokio::join!(
                        self.follow_shell(shell.as_mut()),
                        follow_sessions(&mut accounts, keys.as_ref(), &sessions),
                        self.follow_workspaces(&mut session, &mut power),
                        self.follow_workspace_list(&mut lists),
                        self.follow_computers(&mut computers, &mut list_accounts),
                        self.follow_layout(
                            &mut scene,
                            &mut front,
                            &mut listed,
                            &mut front_accounts
                        ),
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
        };
        tokio::select! {
            () = follow_account => {}
            () = follow_window => {}
        }
    }

    /// Clears what the last account listed as soon as another one, or nobody, is signed in.
    async fn follow_account(
        &self,
        source: &mut dyn AccountChanges,
        accounts: &watch::Sender<Option<AccountIdentity>>,
    ) {
        loop {
            let account = source.current().identity();
            self.projection.set_account(account.clone());
            accounts.send_if_modified(|current| {
                let changed = *current != account;
                *current = account;
                changed
            });
            if !source.changed().await {
                break;
            }
        }
    }

    async fn follow_shell(&self, source: &mut dyn ShellSource) {
        loop {
            let input = source.current();
            self.projection
                .set_shell_flags(input.connection, input.reduced_motion);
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
                let Some(AccountSession {
                    account,
                    client,
                    bearer,
                }) = session
                else {
                    return std::future::pending().await;
                };
                let mut failures = 0;
                loop {
                    tokio::select! {
                        // What the Service answers now may be older than what the page just said.
                        () = self.projection.workspaces_reported() => failures = 0,
                        inbox = client.workspace_inbox(bearer.expose_secret()) => match inbox {
                            Ok(inbox) => {
                                self.projection.set_workspace_inbox(&account, inbox);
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
                let Some(AccountSession {
                    account,
                    client,
                    bearer,
                }) = session
                else {
                    return std::future::pending().await;
                };
                let mut failures = 0;
                loop {
                    match client.list_workspaces(bearer.expose_secret()).await {
                        Ok(workspaces) => {
                            failures = 0;
                            let rows = workspaces.into_iter().map(workspace_row);
                            self.projection.set_workspaces(&account, rows.collect());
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

    async fn follow_computers(
        &self,
        rx: &mut watch::Receiver<ComputersSnapshot>,
        accounts: &mut watch::Receiver<Option<AccountIdentity>>,
    ) {
        loop {
            let account = accounts.borrow_and_update().clone();
            let computers = computers_of(&rx.borrow_and_update(), account.as_ref());
            let current: BTreeSet<_> = computers
                .iter()
                .map(|computer| computer.environment_id.clone())
                .collect();
            self.projection.keep_listed_computers(&current);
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
            tokio::select! {
                res = rx.changed() => if res.is_err() { break },
                res = accounts.changed() => if res.is_err() { break },
            }
        }
    }

    async fn follow_layout(
        &self,
        scenes: &mut watch::Receiver<Option<LayoutSceneView>>,
        fronts: &mut watch::Receiver<Option<ConnectedCoreHandle>>,
        computers: &mut watch::Receiver<ComputersSnapshot>,
        accounts: &mut watch::Receiver<Option<AccountIdentity>>,
    ) {
        loop {
            let scene = scenes.borrow_and_update().clone();
            let front = fronts.borrow_and_update().clone();
            // The window still holds the Space of the last account for a moment after it opened
            // again. No list of this account names that Computer.
            let account = accounts.borrow_and_update().clone();
            let list = computers_of(&computers.borrow_and_update(), account.as_ref());
            let listed = |front: &ConnectedCoreHandle| {
                front.origin.is_local()
                    || list
                        .iter()
                        .any(|computer| computer.environment_id == front.environment_id)
            };
            if let Some(scene) = scene
                && let Some(front) = front.filter(|front| front.core_id == scene.core_id)
                && listed(&front)
            {
                self.projection
                    .set_active_scene(&front.environment_id, scene);
            }
            tokio::select! {
                res = scenes.changed() => if res.is_err() { break },
                res = fronts.changed() => if res.is_err() { break },
                res = computers.changed() => if res.is_err() { break },
                res = accounts.changed() => if res.is_err() { break },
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

/// The Computers that `account` may see. For a moment the list can still be the one of the account
/// before it, of which only this Computer stays.
fn computers_of(
    list: &ComputersSnapshot,
    account: Option<&AccountIdentity>,
) -> Vec<ComputerEntrySnapshot> {
    let theirs = list.account.as_ref() == account;
    let computers = list.computers.iter();
    computers
        .filter(|computer| theirs || computer.origin.is_local())
        .cloned()
        .collect()
}

/// Holds a key for the Service while an account is signed in, and never the one of another.
async fn follow_sessions(
    accounts: &mut watch::Receiver<Option<AccountIdentity>>,
    keys: &dyn AccountSessions,
    sessions: &watch::Sender<Option<AccountSession>>,
) {
    loop {
        let account = accounts.borrow_and_update().clone();
        sessions.send_if_modified(|session| session.take().is_some());
        if let Some(account) = account
            && let Some((origin, bearer)) = keys.session(&account).await
            && let Ok(client) = ServiceClient::new(origin)
        {
            sessions.send_replace(Some(AccountSession {
                account,
                client,
                bearer,
            }));
        }
        if accounts.changed().await.is_err() {
            break;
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
    use crate::computers::{AccountState, AccountView, ComputerActionsSnapshot};
    use sigo_environment_client::{ComputerOrigin, PowerEvents};
    use sigo_service_client::{WorkspaceInbox, WorkspaceInboxItem, WorkspaceInboxPlace};
    use std::sync::Mutex;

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

    fn account(id: &str) -> AccountIdentity {
        AccountIdentity {
            service_origin: "https://api.sigo.sh".into(),
            account_id: id.parse().unwrap(),
        }
    }

    fn zoe() -> AccountIdentity {
        account("zoe")
    }

    struct Shell;

    impl ShellSource for Shell {
        fn current(&mut self) -> ShellInput {
            ShellInput {
                connection: "connected".into(),
                reduced_motion: false,
                panes: Vec::new(),
            }
        }

        fn changed(&mut self) -> BoxFuture<'_, bool> {
            Box::pin(std::future::pending())
        }
    }

    struct Accounts(watch::Receiver<Option<&'static str>>);

    impl AccountChanges for Accounts {
        fn current(&mut self) -> AccountView {
            let id = *self.0.borrow_and_update();
            AccountView {
                phase: id.map_or(AccountState::SignedOut, |_| AccountState::SignedIn),
                service_origin: "https://api.sigo.sh".into(),
                account_id: id.map(|id| id.parse().unwrap()),
            }
        }

        fn changed(&mut self) -> BoxFuture<'_, bool> {
            Box::pin(async { self.0.changed().await.is_ok() })
        }
    }

    /// Notes whose key was asked for.
    #[derive(Default)]
    struct Keys(Mutex<Vec<String>>);

    impl Keys {
        fn asked(&self) -> Vec<String> {
            self.0.lock().unwrap().clone()
        }
    }

    impl AccountSessions for Keys {
        fn session<'a>(
            &'a self,
            account: &'a AccountIdentity,
        ) -> BoxFuture<'a, Option<(ServiceOrigin, SecretString)>> {
            self.0.lock().unwrap().push(account.account_id.to_string());
            Box::pin(async { None })
        }
    }

    /// A running driver, and what the test changes under it.
    struct Bench {
        projection: WorkbenchProjection,
        account: watch::Sender<Option<&'static str>>,
        computers: watch::Sender<ComputersSnapshot>,
        window: WindowDemand,
        keys: Arc<Keys>,
        shutdown: CancellationToken,
        actor: tokio::task::JoinHandle<()>,
    }

    impl Bench {
        fn start(signed_in: Option<&'static str>) -> Self {
            let projection = WorkbenchProjection::new();
            let window = WindowDemand::new(false);
            let shutdown = CancellationToken::new();
            let (account, accounts) = watch::channel(signed_in);
            let (computers, listed) = watch::channel(ComputersSnapshot::default());
            let keys = Arc::new(Keys::default());
            let sources = ProjectionSources {
                shell: Box::new(Shell),
                account: Box::new(Accounts(accounts)),
                sessions: Arc::<Keys>::clone(&keys),
                computers: listed,
                scene: watch::channel(None).1,
                front: watch::channel(None).1,
                environment: watch::channel(None).1,
                window: window.clone(),
                power: PowerEvents::new().subscribe(),
            };
            let driver = ProjectionDriver::new(projection.clone());
            let actor = tokio::spawn(driver.run(sources, shutdown.clone()));
            Self {
                projection,
                account,
                computers,
                window,
                keys,
                shutdown,
                actor,
            }
        }

        /// Everything that is ready has run.
        async fn settle(&self) {
            for _ in 0..50 {
                tokio::task::yield_now().await;
            }
        }

        async fn stop(self) {
            self.shutdown.cancel();
            self.actor.await.unwrap();
        }
    }

    #[tokio::test]
    async fn a_key_is_read_once_per_open_window_and_account_and_never_while_it_is_closed() {
        let bench = Bench::start(Some("zoe"));
        bench.settle().await;
        assert_eq!(bench.keys.asked().len(), 0);
        assert!(bench.projection.window_chrome().signed_in);
        bench.window.set_open(true);
        bench.settle().await;
        bench.account.send_replace(Some("zoe"));
        bench.settle().await;
        assert_eq!(bench.keys.asked(), ["zoe"]);
        bench.window.set_open(false);
        bench.settle().await;
        bench.account.send_replace(None);
        bench.settle().await;
        assert!(!bench.projection.window_chrome().signed_in);
        bench.account.send_replace(Some("max"));
        bench.settle().await;
        assert_eq!(bench.keys.asked(), ["zoe"]);
        bench.window.set_open(true);
        bench.settle().await;
        assert_eq!(bench.keys.asked(), ["zoe", "max"]);
        bench.stop().await;
    }

    fn payments() -> SidebarWorkspaceItemSlice {
        SidebarWorkspaceItemSlice {
            workspace_id: "pay".parse().unwrap(),
            name: "Payments".into(),
            route: "/?workspaces=pay".into(),
            tone: 1,
            shared: true,
        }
    }

    fn listed(environment_id: &str, origin: ComputerOrigin) -> ComputerEntrySnapshot {
        ComputerEntrySnapshot {
            environment_id: environment_id.parse().unwrap(),
            name: environment_id.to_owned(),
            origin,
            development: false,
            status: ComputerStatus::Online,
            service_online: true,
            last_seen_at_ms: None,
            latency_ms: None,
            generation: String::new(),
            approval: None,
            actions: ComputerActionsSnapshot::default(),
            spaces: Vec::new(),
            terminal_count: 0,
            update_by: None,
        }
    }

    #[tokio::test]
    async fn nothing_of_an_account_is_left_for_the_next_one_when_the_window_was_closed() {
        for signs_out_first in [true, false] {
            let bench = Bench::start(Some("zoe"));
            bench.window.set_open(true);
            bench.computers.send_replace(ComputersSnapshot {
                account: Some(zoe()),
                computers: vec![
                    listed("mac", ComputerOrigin::Local),
                    listed("vps", ComputerOrigin::Remote),
                ],
                ..ComputersSnapshot::default()
            });
            bench.settle().await;
            let projection = &bench.projection;
            let zoe = zoe();
            projection.set_workspaces(&zoe, vec![payments()]);
            let inbox = WorkspaceInbox {
                items: vec![WorkspaceInboxItem {
                    id: "i1".parse().unwrap(),
                    workspace: WorkspaceInboxPlace {
                        id: "pay".parse().unwrap(),
                        name: "Payments".into(),
                    },
                    created_at: 5,
                }],
                mentions: Vec::new(),
            };
            assert!(projection.set_workspace_inbox(&zoe, inbox.clone()));
            projection.set_explainers_available(Some(&zoe), true);
            let of = |id: &str| {
                let id: EnvironmentId = id.parse().unwrap();
                let spaces = projection.sidebar_spaces();
                spaces.computers.iter().any(|it| it.environment_id == id)
            };
            assert!(of("vps"));

            bench.window.set_open(false);
            bench.settle().await;
            if signs_out_first {
                bench.account.send_replace(None);
                bench.settle().await;
            }
            bench.account.send_replace(Some("max"));
            // What the Service still answers for the last account.
            bench.settle().await;
            assert!(!projection.set_workspace_inbox(&zoe, inbox));
            projection.set_workspaces(&zoe, vec![payments()]);
            projection.set_explainers_available(Some(&zoe), true);

            let gone = |when: &str| {
                let bots = projection.sidebar_bots();
                assert_eq!(bots.workspaces.len(), 0, "{when}");
                assert!(!bots.explainers_available, "{when}");
                assert_eq!(projection.waiting().counts.workspaces, 0, "{when}");
                assert!(!of("vps"), "{when}");
                assert!(of("mac"), "this computer stays, {when}");
            };
            gone("while the window is closed");
            // The list of the computers can still be the one of before.
            bench.window.set_open(true);
            bench.settle().await;
            gone("once it is open again");
            bench.computers.send_replace(ComputersSnapshot {
                account: Some(account("max")),
                computers: vec![
                    listed("mac", ComputerOrigin::Local),
                    listed("mini", ComputerOrigin::Remote),
                ],
                ..ComputersSnapshot::default()
            });
            bench.settle().await;
            gone("once the computers are listed");
            assert!(of("mini"));
            assert_eq!(bench.keys.asked(), ["zoe", "max"]);
            bench.stop().await;
        }
    }

    #[tokio::test]
    async fn a_computer_that_left_the_list_while_the_window_was_closed_is_gone_when_it_opens() {
        let bench = Bench::start(Some("zoe"));
        bench.window.set_open(true);
        bench.computers.send_replace(ComputersSnapshot {
            account: Some(zoe()),
            computers: vec![listed("vps", ComputerOrigin::Remote)],
            ..ComputersSnapshot::default()
        });
        bench.settle().await;
        assert_eq!(bench.projection.sidebar_spaces().computers.len(), 1);
        bench.window.set_open(false);
        bench.settle().await;
        bench.computers.send_replace(ComputersSnapshot::default());
        bench.window.set_open(true);
        bench.settle().await;
        assert_eq!(bench.projection.sidebar_spaces().computers.len(), 0);
        bench.stop().await;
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
        let origin = ServiceOrigin::parse(&origin).unwrap();
        AccountSession {
            account: zoe(),
            client: ServiceClient::new(origin).unwrap(),
            bearer: SecretString::new("session".into()),
        }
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
        projection.set_account(Some(zoe()));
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
        projection.report_workspace_inbox(&zoe(), WorkspaceInbox::default());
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
        projection.set_account(Some(zoe()));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let origin = ServiceOrigin::parse(&origin).unwrap();
        let session = AccountSession {
            account: zoe(),
            client: ServiceClient::new(origin).unwrap(),
            bearer: SecretString::new("session".into()),
        };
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
        projection.set_account(Some(zoe()));
        let inbox = WorkspaceInbox {
            items: vec![WorkspaceInboxItem {
                id: "i1".parse().unwrap(),
                workspace: WorkspaceInboxPlace {
                    id: "pay".parse().unwrap(),
                    name: "Payments".into(),
                },
                created_at: 5,
            }],
            mentions: Vec::new(),
        };
        projection.set_workspace_inbox(&zoe(), inbox);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let origin = ServiceOrigin::parse(&origin).unwrap();
        let session = AccountSession {
            account: zoe(),
            client: ServiceClient::new(origin).unwrap(),
            bearer: SecretString::new("session".into()),
        };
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
