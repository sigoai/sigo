//! The cards that say an Explainer is ready, in the terminals that published them (SIGO-1217).
//!
//! [`ExplainerReadyController`] is the only owner and keeps nothing across a restart. A terminal
//! has at most one card, for its newest Explainer. The card goes when the person opens it, puts it
//! off, or types in that terminal.

use crate::binding_id::JsId;
use sigo_types::id::{EnvironmentId, ExplainerId, PaneId};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::ReadyExplainer;
use sigo_service_client::ServiceClient;
use sigo_terminal_client::TerminalAddress;
use sigo_types::BoxFuture;
use tokio::sync::watch;
use tokio_util::sync::{CancellationToken, DropGuard};
use uuid::Uuid;

use crate::account::AccountController;
use crate::runtime::RuntimeSpawner;
use crate::state::ShellStore;
use crate::web_surface::WebSurfaceController;
use crate::workbench::{CursorLine, WorkbenchManager};

/// The oldest card goes first. Cards of closed terminals have no other end.
const MAX_CARDS: usize = 16;

/// Output can move the cursor in every frame; a card follows it at most this often.
const CURSOR_LINE_INTERVAL: Duration = Duration::from_millis(100);

/// One card, as TSX reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ExplainerReadyCardVm {
    pub pane_id: JsId<PaneId>,
    pub explainer_id: JsId<ExplainerId>,
    pub title: String,
    /// `data:` URL of the picture, or empty while there is none.
    pub thumbnail: String,
    /// The line with the cursor, in points from the top of the pane. The card stays off it.
    pub cursor_top: u32,
    pub cursor_bottom: u32,
}

/// The cards whose terminal is on a pane now.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ExplainerReadySnapshot {
    pub cards: Vec<ExplainerReadyCardVm>,
}

/// What a card needs from the pane that shows its terminal.
struct PaneFeed {
    pane_id: PaneId,
    typed: watch::Receiver<u64>,
    cursor_line: watch::Receiver<Option<CursorLine>>,
}

type FindPane = Box<dyn Fn(&TerminalAddress) -> Option<PaneFeed> + Send + Sync>;
type OpenExplainer = Box<dyn Fn(&str, &str) + Send + Sync>;
type LoadThumbnail = Box<dyn Fn(Uuid, u32) -> BoxFuture<'static, Option<String>> + Send + Sync>;

struct Card {
    /// Tells this card from a later one of the same terminal.
    id: Uuid,
    address: TerminalAddress,
    explainer_id: Uuid,
    title: String,
    thumbnail: String,
    place: Option<(PaneId, CursorLine)>,
    _tasks: DropGuard,
}

struct Inner {
    store: ShellStore,
    spawner: RuntimeSpawner,
    find_pane: FindPane,
    open: OpenExplainer,
    load_thumbnail: LoadThumbnail,
    cards: Mutex<Vec<Card>>,
    snapshot: watch::Sender<ExplainerReadySnapshot>,
}

#[derive(Clone)]
pub struct ExplainerReadyController {
    inner: Arc<Inner>,
}

impl ExplainerReadyController {
    #[must_use]
    pub fn new(
        store: ShellStore,
        spawner: RuntimeSpawner,
        workbench: WorkbenchManager,
        account: &AccountController,
        web_surface: WebSurfaceController,
    ) -> Self {
        let controller = Self::with_ports(
            store,
            spawner,
            Box::new(move |address| {
                let pane = workbench.pane_showing(address)?;
                Some(PaneFeed {
                    pane_id: pane.pane_id().to_owned(),
                    typed: pane.subscribe_typed(),
                    cursor_line: workbench
                        .render_metrics(pane.pane_id())
                        .subscribe_cursor_line(),
                })
            }),
            Box::new(move |route, title| {
                let _ = web_surface.open_explainer_peek(route, Some(title.to_owned()));
            }),
            {
                let account = account.clone();
                Box::new(move |explainer_id, version| {
                    Box::pin(read_thumbnail(account.clone(), explainer_id, version))
                })
            },
        );
        controller.forget_with_account(account.subscribe());
        controller
    }

    fn with_ports(
        store: ShellStore,
        spawner: RuntimeSpawner,
        find_pane: FindPane,
        open: OpenExplainer,
        load_thumbnail: LoadThumbnail,
    ) -> Self {
        Self {
            inner: Arc::new(Inner {
                store,
                spawner,
                find_pane,
                open,
                load_thumbnail,
                cards: Mutex::new(Vec::new()),
                snapshot: watch::Sender::new(ExplainerReadySnapshot::default()),
            }),
        }
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<ExplainerReadySnapshot> {
        self.inner.snapshot.subscribe()
    }

    /// Shows a card for an Explainer that a terminal of `environment_id` published. It replaces the
    /// card that this terminal had.
    pub fn observe(&self, environment_id: &EnvironmentId, ready: ReadyExplainer) {
        // The ID becomes a part of a route and of a request path.
        let Ok(explainer_id) = Uuid::parse_str(ready.explainer_id.as_str()) else {
            tracing::warn!("a ready Explainer has no valid ID");
            return;
        };
        let address = TerminalAddress {
            environment_id: environment_id.to_owned(),
            core_id: ready.core_id,
            terminal_id: ready.terminal_id,
        };
        let id = Uuid::new_v4();
        let cancel = CancellationToken::new();
        {
            let mut cards = self.cards();
            cards.retain(|card| card.address != address);
            if cards.len() == MAX_CARDS {
                cards.remove(0);
            }
            cards.push(Card {
                id,
                address: address.clone(),
                explainer_id,
                title: ready.title,
                thumbnail: String::new(),
                place: None,
                _tasks: cancel.clone().drop_guard(),
            });
            self.publish(&cards);
        }

        let controller = self.clone();
        let stop = cancel.clone();
        self.run_until(stop, async move { controller.follow(id, &address).await });
        if ready.has_thumbnail != Some(false) {
            let controller = self.clone();
            self.run_until(cancel, async move {
                let picture = (controller.inner.load_thumbnail)(explainer_id, ready.version).await;
                if let Some(png) = picture {
                    controller.change(id, |card| {
                        card.thumbnail = format!("data:image/png;base64,{png}");
                    });
                }
            });
        }
    }

    /// Opens the Explainer of the card on `pane_id` in the Peek. Returns `false` without a card.
    pub fn open(&self, pane_id: &PaneId) -> bool {
        let Some(card) = self.take(pane_id) else {
            return false;
        };
        (self.inner.open)(&format!("/?explainers={}", card.explainer_id), &card.title);
        true
    }

    /// Puts the card on `pane_id` off for good. The Explainer stays on Home.
    pub fn dismiss(&self, pane_id: &PaneId) {
        drop(self.take(pane_id));
    }

    fn take(&self, pane_id: &PaneId) -> Option<Card> {
        let mut cards = self.cards();
        let at = cards
            .iter()
            .position(|card| card.place.as_ref().is_some_and(|(pane, _)| pane == pane_id))?;
        let card = cards.remove(at);
        self.publish(&cards);
        Some(card)
    }

    /// Follows the pane of a card until the person types in its terminal.
    async fn follow(&self, id: Uuid, address: &TerminalAddress) {
        let mut panes = self.inner.store.subscribe_snapshots();
        loop {
            panes.borrow_and_update();
            let Some(mut feed) = (self.inner.find_pane)(address) else {
                self.change(id, |card| card.place = None);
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
                    self.change(id, |card| card.place = place);
                }
                tokio::select! {
                    biased;
                    typed = feed.typed.changed() => {
                        if typed.is_ok() {
                            self.remove(id);
                            return;
                        }
                        // The pane is gone. Wait for the one that takes its place.
                        self.change(id, |card| card.place = None);
                        if panes.changed().await.is_err() {
                            return;
                        }
                        break;
                    }
                    changed = panes.changed() => {
                        if changed.is_err() {
                            return;
                        }
                        let same = (self.inner.find_pane)(address)
                            .is_some_and(|now| now.typed.same_channel(&feed.typed));
                        if !same {
                            break;
                        }
                    }
                    moved = next_line(&mut cursor_line) => {
                        if !moved {
                            cursor_line = None;
                        }
                    }
                }
            }
        }
    }

    /// Drops every card when another person signs in, or nobody is signed in any more.
    fn forget_with_account(&self, mut account: watch::Receiver<crate::account::AccountSnapshot>) {
        let controller = self.clone();
        self.run_until(CancellationToken::new(), async move {
            let mut current = account.borrow_and_update().account_id.clone();
            while account.changed().await.is_ok() {
                let next = account.borrow_and_update().account_id.clone();
                if next != current {
                    current = next;
                    controller.clear();
                }
            }
        });
    }

    fn clear(&self) {
        let mut cards = self.cards();
        cards.clear();
        self.publish(&cards);
    }

    fn remove(&self, id: Uuid) {
        let mut cards = self.cards();
        cards.retain(|card| card.id != id);
        self.publish(&cards);
    }

    fn change(&self, id: Uuid, change: impl FnOnce(&mut Card)) {
        let mut cards = self.cards();
        if let Some(card) = cards.iter_mut().find(|card| card.id == id) {
            change(card);
            self.publish(&cards);
        }
    }

    fn cards(&self) -> MutexGuard<'_, Vec<Card>> {
        self.inner
            .cards
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn publish(&self, cards: &[Card]) {
        let next = ExplainerReadySnapshot {
            cards: cards
                .iter()
                .filter_map(|card| {
                    let (pane_id, line) = card.place.as_ref()?;
                    Some(ExplainerReadyCardVm {
                        pane_id: pane_id.clone().into(),
                        explainer_id: card.explainer_id.to_string().parse().ok()?,
                        title: card.title.clone(),
                        thumbnail: card.thumbnail.clone(),
                        cursor_top: line.top,
                        cursor_bottom: line.bottom,
                    })
                })
                .collect(),
        };
        self.inner.snapshot.send_if_modified(|current| {
            let changed = *current != next;
            if changed {
                *current = next;
            }
            changed
        });
    }

    fn run_until(&self, stop: CancellationToken, task: impl Future<Output = ()> + Send + 'static) {
        let shutdown = self.inner.spawner.shutdown_token();
        self.inner.spawner.spawn_tracked(async move {
            tokio::select! {
                () = stop.cancelled() => {}
                () = shutdown.cancelled() => {}
                () = task => {}
            }
        });
    }
}

/// Waits for the cursor to move to another line, or for ever without a source.
async fn next_line(source: &mut Option<watch::Receiver<Option<CursorLine>>>) -> bool {
    let Some(source) = source else {
        return std::future::pending().await;
    };
    tokio::time::sleep(CURSOR_LINE_INTERVAL).await;
    source.changed().await.is_ok()
}

async fn read_thumbnail(
    account: AccountController,
    explainer_id: Uuid,
    version: u32,
) -> Option<String> {
    let client = ServiceClient::new(account.service_origin()).ok()?;
    let bearer = account.session_bearer().await.ok()?;
    match client
        .explainer_thumbnail(bearer.expose_secret(), explainer_id, version)
        .await
    {
        Ok(png) => Some(png),
        Err(error) => {
            tracing::debug!(%error, "the ready card shows no picture");
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::ShellRuntime;

    const ID: &str = "0b9f6c1e-3f0a-4a53-9d3c-6a4b2f1d7e10";
    const OTHER_ID: &str = "7d1c9a52-84de-4c0c-8a55-0f7f2f6f5b21";

    struct Pane {
        terminal_id: &'static str,
        id: &'static str,
        typed: watch::Sender<u64>,
        cursor_line: watch::Sender<Option<CursorLine>>,
    }

    struct Fixture {
        runtime: ShellRuntime,
        store: ShellStore,
        panes: Arc<Mutex<Vec<Pane>>>,
        opened: Arc<Mutex<Vec<(String, String)>>>,
        controller: ExplainerReadyController,
    }

    impl Fixture {
        fn new(thumbnail: Option<&'static str>) -> Self {
            let runtime = ShellRuntime::new().unwrap();
            let store = ShellStore::new();
            let panes: Arc<Mutex<Vec<Pane>>> = Arc::default();
            let opened: Arc<Mutex<Vec<(String, String)>>> = Arc::default();
            let known = Arc::clone(&panes);
            let seen = Arc::clone(&opened);
            let controller = ExplainerReadyController::with_ports(
                store.clone(),
                runtime.spawner(),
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
            Self {
                runtime,
                store,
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

        fn cards(&self) -> Vec<ExplainerReadyCardVm> {
            self.controller.inner.snapshot.borrow().cards.clone()
        }

        fn wait_for(&self, what: impl Fn(&[ExplainerReadyCardVm]) -> bool) {
            let mut snapshot = self.controller.subscribe();
            self.runtime.handle().block_on(async {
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
        cards.sort_by(|a, b| a.pane_id.as_ref().cmp(b.pane_id.as_ref()));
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
        assert!(!fixture.controller.open(&PaneId::from_static("pane-1")));
        assert_eq!(fixture.cards(), []);
        assert_eq!(
            *fixture.opened.lock().unwrap(),
            [(format!("/?explainers={ID}"), "How it works".to_owned())]
        );

        fixture.publish("term-1", ID, "How it works");
        fixture.wait_for(|cards| cards.len() == 1);
        fixture.controller.dismiss(&PaneId::from_static("pane-1"));
        assert_eq!(fixture.cards(), []);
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
        assert_eq!(fixture.cards(), []);
        fixture.mount("term-1", "pane-1");
        fixture
            .store
            .seed_initial_workbench(|snapshot| snapshot.terminal_font_size_px += 1)
            .unwrap();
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
    fn an_explainer_without_a_valid_id_has_no_card() {
        let fixture = Fixture::new(None);
        fixture.mount("term-1", "pane-1");
        fixture.publish("term-1", "../../settings", "Bad");
        assert!(fixture.controller.cards().is_empty());
    }
}
