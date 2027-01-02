//! The cards that say an Explainer is ready, in the terminals that published them (SIGO-1217).
//!
//! [`ExplainerReadyController`] is the only owner and keeps nothing across a restart. A terminal
//! has at most one card, for its newest Explainer. The card goes when the person opens it, puts it
//! off, or types in that terminal.

use crate::page_routes::explainer_route;
use sigo_environment_client::ReadyExplainer;
use sigo_terminal_client::TerminalAddress;
use sigo_types::{
    BoxFuture,
    id::{AccountId, EnvironmentId, ExplainerId, PaneId},
};
use std::{sync::Arc, time::Duration};
use tokio::{
    sync::{mpsc, watch},
    task::JoinSet,
};
use tokio_util::sync::{CancellationToken, DropGuard};
use uuid::Uuid;

const MAX_CARDS: usize = 16;
const CURSOR_LINE_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CursorLine {
    pub top: u32,
    pub bottom: u32,
}

pub struct PaneFeed {
    pub pane_id: PaneId,
    pub typed: watch::Receiver<u64>,
    pub cursor_line: watch::Receiver<Option<CursorLine>>,
}

type PaneLookup = dyn Fn(&TerminalAddress) -> Option<PaneFeed> + Send + Sync;
type OpenExplainer = Box<dyn Fn(&str, &str) + Send + Sync>;
type LoadThumbnail = Box<dyn Fn(Uuid, u32) -> BoxFuture<'static, Option<String>> + Send + Sync>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplainerReadyCard {
    generation: Uuid,
    pub pane_id: PaneId,
    pub explainer_id: ExplainerId,
    pub title: String,
    pub thumbnail: String,
    pub cursor_top: u32,
    pub cursor_bottom: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExplainerReadySnapshot {
    pub cards: Vec<ExplainerReadyCard>,
}

struct Card {
    generation: Uuid,
    address: TerminalAddress,
    explainer: ExplainerId,
    title: String,
    thumbnail: String,
    place: Option<(PaneId, CursorLine)>,
    _tasks: DropGuard,
}

enum Command {
    Observe(EnvironmentId, ReadyExplainer),
    Open(PaneId, Uuid),
    Dismiss(PaneId, Uuid),
    Move(Uuid, Option<(PaneId, CursorLine)>),
    Remove(Uuid),
    Picture(Uuid, String),
}

#[derive(Clone)]
pub struct ExplainerReadyController {
    commands: mpsc::Sender<Command>,
    snapshot: watch::Receiver<ExplainerReadySnapshot>,
}

impl ExplainerReadyController {
    pub fn start<P: Send + Sync + 'static, A: Send + Sync + 'static>(
        panes: watch::Receiver<P>,
        account: watch::Receiver<A>,
        identity: fn(&A) -> Option<AccountId>,
        shutdown: CancellationToken,
        find_pane: Box<PaneLookup>,
        open: OpenExplainer,
        load_thumbnail: LoadThumbnail,
    ) -> (Self, impl Future<Output = ()> + Send + 'static) {
        let (commands, incoming) = mpsc::channel(32);
        let (publish, snapshot) = watch::channel(ExplainerReadySnapshot::default());
        let owner = Owner {
            panes,
            find_pane: Arc::from(find_pane),
            open,
            load_thumbnail,
            cards: Vec::new(),
            publish,
            workers: JoinSet::new(),
            commands: commands.downgrade(),
        };
        (
            Self { commands, snapshot },
            owner.run(incoming, account, identity, shutdown),
        )
    }

    pub fn subscribe(&self) -> watch::Receiver<ExplainerReadySnapshot> {
        self.snapshot.clone()
    }

    /// Stream callbacks cannot wait. If saturated, keep the cards already received and drop
    /// this transient notification. The Explainer is still available on Home.
    pub fn observe(&self, environment_id: &EnvironmentId, ready: ReadyExplainer) {
        if self
            .commands
            .try_send(Command::Observe(environment_id.clone(), ready))
            .is_err()
        {
            tracing::warn!("The ready card could not be displayed. Open the Explainer from Home.");
        }
    }

    pub fn open(&self, pane_id: &PaneId) -> bool {
        self.claim(pane_id, Command::Open)
    }

    pub fn dismiss(&self, pane_id: &PaneId) {
        self.claim(pane_id, Command::Dismiss);
    }

    /// An action queued for one card cannot consume a replacement on the same pane.
    fn claim(&self, pane_id: &PaneId, command: fn(PaneId, Uuid) -> Command) -> bool {
        let current = self.snapshot.borrow();
        let Some(card) = current.cards.iter().find(|card| &card.pane_id == pane_id) else {
            return false;
        };
        self.commands
            .try_send(command(pane_id.clone(), card.generation))
            .is_ok()
    }
}

struct Owner<P> {
    panes: watch::Receiver<P>,
    find_pane: Arc<PaneLookup>,
    open: OpenExplainer,
    load_thumbnail: LoadThumbnail,
    cards: Vec<Card>,
    publish: watch::Sender<ExplainerReadySnapshot>,
    workers: JoinSet<()>,
    commands: mpsc::WeakSender<Command>,
}

impl<P: Send + Sync + 'static> Owner<P> {
    async fn run<A: Send + Sync>(
        mut self,
        mut incoming: mpsc::Receiver<Command>,
        mut account: watch::Receiver<A>,
        identity: fn(&A) -> Option<AccountId>,
        shutdown: CancellationToken,
    ) {
        let mut current = identity(&account.borrow_and_update());
        loop {
            tokio::select! {
                biased;
                () = shutdown.cancelled() => break,
                changed = account.changed() => {
                    if changed.is_err() {
                        break;
                    }
                    let next = identity(&account.borrow_and_update());
                    if current != next {
                        current = next;
                        self.cards.clear();
                    }
                }
                command = incoming.recv() => {
                    let Some(command) = command else { break };
                    self.handle(command);
                }
                result = self.workers.join_next(), if !self.workers.is_empty() => {
                    if let Some(Err(error)) = result {
                        tracing::warn!(%error, "The Explainer card stopped updating.");
                    }
                }
            }
            self.publish();
        }
        self.workers.shutdown().await;
    }

    fn handle(&mut self, command: Command) {
        match command {
            Command::Observe(environment_id, ready) => self.observe(environment_id, ready),
            Command::Open(pane, id) => {
                if let Some(card) = self.take(&pane, id) {
                    (self.open)(&explainer_route(&card.explainer), &card.title);
                }
            }
            Command::Dismiss(pane, id) => {
                self.take(&pane, id);
            }
            Command::Remove(id) => self.cards.retain(|card| card.generation != id),
            Command::Move(id, place) => {
                if let Some(card) = self.cards.iter_mut().find(|card| card.generation == id) {
                    card.place = place;
                }
            }
            Command::Picture(id, png) => {
                if let Some(card) = self.cards.iter_mut().find(|card| card.generation == id) {
                    card.thumbnail = format!("data:image/png;base64,{png}");
                }
            }
        }
    }

    fn take(&mut self, pane_id: &PaneId, id: Uuid) -> Option<Card> {
        let at = self.cards.iter().position(|card| {
            card.generation == id && card.place.as_ref().is_some_and(|(pane, _)| pane == pane_id)
        })?;
        Some(self.cards.remove(at))
    }

    fn observe(&mut self, environment_id: EnvironmentId, ready: ReadyExplainer) {
        let Ok(explainer) = Uuid::parse_str(ready.explainer_id.as_str()) else {
            tracing::warn!("a ready Explainer has no valid ID");
            return;
        };
        let Ok(explainer_id) = explainer.to_string().parse() else {
            return;
        };
        let address = TerminalAddress {
            environment_id,
            core_id: ready.core_id,
            terminal_id: ready.terminal_id,
        };
        self.cards.retain(|card| card.address != address);
        if self.cards.len() == MAX_CARDS {
            self.cards.remove(0);
        }
        let id = Uuid::new_v4();
        let cancel = CancellationToken::new();
        self.cards.push(Card {
            generation: id,
            address: address.clone(),
            explainer: explainer_id,
            title: ready.title,
            thumbnail: String::new(),
            place: None,
            _tasks: cancel.clone().drop_guard(),
        });
        let follow = follow(
            self.panes.clone(),
            Arc::clone(&self.find_pane),
            address,
            id,
            self.commands.clone(),
        );
        let stop = cancel.clone();
        self.workers.spawn(async move {
            stop.run_until_cancelled(follow).await;
        });
        if ready.has_thumbnail != Some(false) {
            let picture = (self.load_thumbnail)(explainer, ready.version);
            let commands = self.commands.clone();
            self.workers.spawn(async move {
                if let Some(Some(png)) = cancel.run_until_cancelled(picture).await {
                    send(&commands, Command::Picture(id, png)).await;
                }
            });
        }
    }

    fn publish(&self) {
        let next = ExplainerReadySnapshot {
            cards: self
                .cards
                .iter()
                .filter_map(|card| {
                    let (pane_id, line) = card.place.as_ref()?;
                    Some(ExplainerReadyCard {
                        generation: card.generation,
                        pane_id: pane_id.clone(),
                        explainer_id: card.explainer.clone(),
                        title: card.title.clone(),
                        thumbnail: card.thumbnail.clone(),
                        cursor_top: line.top,
                        cursor_bottom: line.bottom,
                    })
                })
                .collect(),
        };
        self.publish.send_if_modified(|current| {
            if *current == next {
                return false;
            }
            *current = next;
            true
        });
    }
}

/// Card workers await capacity. A superseded card's updates are discarded by generation.
async fn send(commands: &mpsc::WeakSender<Command>, command: Command) {
    if let Some(sender) = commands.upgrade() {
        let _ = sender.send(command).await;
    }
}

async fn follow<P: Send + Sync>(
    mut panes: watch::Receiver<P>,
    find_pane: Arc<PaneLookup>,
    address: TerminalAddress,
    id: Uuid,
    commands: mpsc::WeakSender<Command>,
) {
    loop {
        panes.borrow_and_update();
        let Some(mut feed) = find_pane(&address) else {
            send(&commands, Command::Move(id, None)).await;
            if panes.changed().await.is_err() {
                return;
            }
            continue;
        };
        feed.typed.borrow_and_update();
        let mut cursor_line = Some(feed.cursor_line.clone());
        loop {
            if let Some(line) = &mut cursor_line {
                let line = *line.borrow_and_update();
                let place = line.map(|line| (feed.pane_id.clone(), line));
                send(&commands, Command::Move(id, place)).await;
            }
            tokio::select! {
                biased;
                typed = feed.typed.changed() => {
                    if typed.is_ok() {
                        send(&commands, Command::Remove(id)).await;
                        return;
                    }
                    send(&commands, Command::Move(id, None)).await;
                    if panes.changed().await.is_err() { return; }
                    break;
                }
                changed = panes.changed() => {
                    if changed.is_err() { return; }
                    let same = find_pane(&address).is_some_and(|now| now.typed.same_channel(&feed.typed));
                    if !same { break; }
                }
                moved = next_line(&mut cursor_line) => {
                    if !moved { cursor_line = None; }
                }
            }
        }
    }
}

async fn next_line(source: &mut Option<watch::Receiver<Option<CursorLine>>>) -> bool {
    let Some(source) = source else {
        return std::future::pending().await;
    };
    tokio::time::sleep(CURSOR_LINE_INTERVAL).await;
    source.changed().await.is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use tokio::runtime::Runtime;

    const ID: &str = "0b9f6c1e-3f0a-4a53-9d3c-6a4b2f1d7e10";
    const OTHER_ID: &str = "7d1c9a52-84de-4c0c-8a55-0f7f2f6f5b21";

    struct Pane {
        terminal_id: &'static str,
        id: &'static str,
        typed: watch::Sender<u64>,
        cursor_line: watch::Sender<Option<CursorLine>>,
    }

    struct Fixture {
        runtime: Runtime,
        store: watch::Sender<()>,
        account: watch::Sender<Option<AccountId>>,
        panes: Arc<Mutex<Vec<Pane>>>,
        opened: Arc<Mutex<Vec<(String, String)>>>,
        controller: ExplainerReadyController,
    }

    impl Fixture {
        fn new(thumbnail: Option<&'static str>) -> Self {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            let store = watch::Sender::new(());
            let account = watch::Sender::new(None);
            let panes: Arc<Mutex<Vec<Pane>>> = Arc::default();
            let opened: Arc<Mutex<Vec<(String, String)>>> = Arc::default();
            let known = Arc::clone(&panes);
            let seen = Arc::clone(&opened);
            let (controller, task) = ExplainerReadyController::start(
                store.subscribe(),
                account.subscribe(),
                Clone::clone,
                CancellationToken::new(),
                Box::new(move |address| {
                    let panes = known.lock().unwrap();
                    let pane = panes
                        .iter()
                        .find(|pane| pane.terminal_id == address.terminal_id.as_str())?;
                    Some(PaneFeed {
                        pane_id: pane.id.parse().unwrap(),
                        typed: pane.typed.subscribe(),
                        cursor_line: pane.cursor_line.subscribe(),
                    })
                }),
                Box::new(move |route, title| {
                    seen.lock()
                        .unwrap()
                        .push((route.to_owned(), title.to_owned()));
                }),
                Box::new(move |_, _| Box::pin(async move { thumbnail.map(str::to_owned) })),
            );
            runtime.spawn(task);
            Self {
                runtime,
                store,
                account,
                panes,
                opened,
                controller,
            }
        }

        fn mount(&self, terminal_id: &'static str, pane_id: &'static str) {
            self.panes.lock().unwrap().push(Pane {
                terminal_id,
                id: pane_id,
                typed: watch::Sender::new(5),
                cursor_line: watch::Sender::new(Some(CursorLine {
                    top: 40,
                    bottom: 57,
                })),
            });
        }

        fn publish(&self, terminal_id: &str, explainer_id: &str, title: &str) {
            self.controller.observe(
                &EnvironmentId::from_static("env-1"),
                ReadyExplainer {
                    explainer_id: explainer_id.parse().unwrap(),
                    version: 1,
                    title: title.to_owned(),
                    core_id: "core-1".parse().unwrap(),
                    terminal_id: terminal_id.parse().unwrap(),
                    published_at_ms: 1,
                    has_thumbnail: Some(true),
                },
            );
        }

        fn cards(&self) -> Vec<ExplainerReadyCard> {
            self.controller.subscribe().borrow().cards.clone()
        }

        fn wait_for(&self, what: impl Fn(&[ExplainerReadyCard]) -> bool) {
            let mut snapshot = self.controller.subscribe();
            self.runtime.block_on(async {
                let found = snapshot.wait_for(|snapshot| what(&snapshot.cards));
                let result = tokio::time::timeout(Duration::from_secs(10), found).await;
                assert!(matches!(result, Ok(Ok(_))), "the cards never changed so");
            });
        }

        fn type_in(&self, terminal_id: &str) {
            let panes = self.panes.lock().unwrap();
            let pane = panes.iter().find(|pane| pane.terminal_id == terminal_id);
            pane.unwrap().typed.send_modify(|count| *count += 1);
        }
    }

    #[test]
    fn the_newest_explainer_of_a_terminal_has_the_card() {
        let fixture = Fixture::new(None);
        fixture.mount("term-1", "pane-1");
        fixture.mount("term-2", "pane-2");
        fixture.publish("term-1", ID, "First");
        fixture.publish("term-2", ID, "Other terminal");
        fixture.publish("term-1", OTHER_ID, "Second");
        fixture.wait_for(|cards| cards.len() == 2);
        let mut cards = fixture.cards();
        cards.sort_by(|a, b| a.pane_id.cmp(&b.pane_id));
        assert_eq!(cards[0].title, "Second");
        assert_eq!((cards[0].cursor_top, cards[0].cursor_bottom), (40, 57));
        assert_eq!(cards[1].title, "Other terminal");
    }

    #[test]
    fn typing_removes_only_the_card_of_that_terminal() {
        let fixture = Fixture::new(None);
        fixture.mount("term-1", "pane-1");
        fixture.mount("term-2", "pane-2");
        fixture.publish("term-1", ID, "First");
        fixture.publish("term-2", ID, "Second");
        fixture.wait_for(|cards| cards.len() == 2);
        fixture.type_in("term-1");
        fixture.wait_for(|cards| cards.len() == 1);
        assert_eq!(fixture.cards()[0].pane_id.as_str(), "pane-2");
        assert!(fixture.opened.lock().unwrap().is_empty());
    }

    #[test]
    fn opening_shows_the_explainer_once_and_later_opens_nothing() {
        let fixture = Fixture::new(None);
        fixture.mount("term-1", "pane-1");
        assert!(!fixture.controller.open(&PaneId::from_static("pane-1")));
        fixture.publish("term-1", ID, "How it works");
        fixture.wait_for(|cards| cards.len() == 1);
        assert!(fixture.controller.open(&PaneId::from_static("pane-1")));
        fixture.wait_for(<[_]>::is_empty);
        assert!(!fixture.controller.open(&PaneId::from_static("pane-1")));
        assert_eq!(
            *fixture.opened.lock().unwrap(),
            [(format!("/explainers/{ID}"), "How it works".to_owned())]
        );

        fixture.publish("term-1", ID, "How it works");
        fixture.wait_for(|cards| cards.len() == 1);
        fixture.controller.dismiss(&PaneId::from_static("pane-1"));
        fixture.wait_for(<[_]>::is_empty);
        assert_eq!(fixture.opened.lock().unwrap().len(), 1);
    }

    #[test]
    fn a_picture_arrives_after_the_card() {
        let fixture = Fixture::new(Some("iVBORw0KGgo="));
        fixture.mount("term-1", "pane-1");
        fixture.publish("term-1", ID, "How it works");
        fixture.wait_for(|cards| {
            cards
                .first()
                .is_some_and(|card| card.thumbnail == "data:image/png;base64,iVBORw0KGgo=")
        });
    }

    #[test]
    fn a_card_waits_for_its_pane_and_follows_the_cursor() {
        let fixture = Fixture::new(None);
        fixture.publish("term-1", ID, "How it works");
        fixture.wait_for(<[_]>::is_empty);
        fixture.mount("term-1", "pane-1");
        fixture.store.send_replace(());
        fixture.wait_for(|cards| cards.len() == 1);
        fixture.panes.lock().unwrap()[0]
            .cursor_line
            .send_replace(Some(CursorLine {
                top: 400,
                bottom: 417,
            }));
        fixture.wait_for(|cards| cards.first().is_some_and(|card| card.cursor_top == 400));
    }

    #[test]
    fn switching_accounts_removes_the_previous_users_cards() {
        let fixture = Fixture::new(None);
        fixture.mount("term-1", "pane-1");
        fixture.publish("term-1", ID, "First");
        fixture.wait_for(|cards| cards.len() == 1);
        fixture
            .account
            .send_replace(Some(AccountId::from_static("new-account")));
        fixture.wait_for(<[_]>::is_empty);
        assert!(!fixture.controller.open(&PaneId::from_static("pane-1")));
    }

    #[test]
    fn an_explainer_without_a_valid_id_has_no_card() {
        let fixture = Fixture::new(None);
        fixture.mount("term-1", "pane-1");
        fixture.publish("term-1", "../../settings", "Bad");
        assert_eq!(fixture.cards().len(), 0);
    }
}
