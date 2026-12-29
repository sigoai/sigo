use crate::{
    PageZoom, PageZoomLevel, Presentation, Snapshot, Tab, WebHost, WebHostEffect, WebHostEvent,
    WebHostPhase,
    place_pages::PlacePagesStore,
    routes::{
        bot_of_route, is_dialog_route, normalize_web_route, settings_section_of, title_for_route,
    },
};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STD};
use sigo_account_client::{
    AccountIdentity, BridgeDensityPreference, BridgeOutgoing, BridgeRightPanel,
    BridgeThemePreference, encode_bridge_outgoing, encode_connector_sign_in_returned,
};
use sigo_types::{
    id::{AccountId, BotId, OperationId, TabId},
    page_route::{Place, RESTORED},
    secret::SecretString,
};
use std::collections::{HashMap, VecDeque};

pub enum Command {
    Open {
        id: Option<TabId>,
        route: String,
        title: Option<String>,
    },
    Select(TabId),
    Close {
        id: TabId,
        epoch: Option<u64>,
    },
    CloseBot(BotId),
    Hide,
    OpenPeek {
        route: String,
        title: Option<String>,
    },
    PinPeek,
    ClosePeek,
    BeginNavigation,
    CompleteNavigation(u64),
    BeginFocus,
    FocusState {
        generation: u64,
        page_focused: bool,
    },
    FocusedWeb {
        generation: u64,
        epoch: u64,
        tab_id: TabId,
        route: String,
        restore_caret: bool,
    },
    FocusedPane(u64),
    Route {
        request_id: Option<OperationId>,
        tab_id: TabId,
        route: String,
        title: String,
        peek: bool,
    },
    RightPanel {
        tab_id: TabId,
        panel: BridgeRightPanel,
    },
    TogglePanel,
    Search {
        query: String,
        limit: u32,
    },
    Appearance {
        theme: Option<BridgeThemePreference>,
        density: Option<BridgeDensityPreference>,
        reduced_motion: Option<bool>,
    },
    Zoom(PageZoom),
    Ready {
        generation: u64,
        route: String,
        mounted_tabs: u32,
    },
    Synchronize {
        generation: u64,
        shortcuts: BridgeOutgoing,
        jwt: Option<String>,
    },
    Outgoing(BridgeOutgoing),
    /// How far the next version of Sigo is. Only the latest one counts, so it never queues.
    DesktopUpdate(BridgeOutgoing),
    /// What the system browser brought back from the sign-in to a connector.
    ConnectorSignInReturned(SecretString),
    Jwt {
        generation: u64,
        frame: String,
    },
    Account {
        service_origin: String,
        id: Option<AccountId>,
    },
    ServiceOrigin(String),
    BlockedBridge,
    BlockedNavigation,
    Title(String),
    StoreWiped {
        id: AccountId,
        uuid: String,
    },
}

pub(crate) enum Effect {
    Deliver(String),
    PicturePage,
    Zoom(PageZoomLevel),
    OpenSettings(String),
    SaveAppearance,
    SavePlacePages(PlacePagesStore),
}

/// Maximum mounted Web tabs tracked in the bounded SPA tab pool (ADR-0087 §5).
pub const MAX_WEB_TABS: usize = 8;

/// Maximum queued outgoing frames before `WebSurfaceReady` arrives.
const MAX_PENDING_OUTGOING_FRAMES: usize = 32;

pub(crate) struct State {
    effects: Vec<Effect>,
    host: WebHost,
    snapshot: Snapshot,
    visits: VecDeque<Destination>,
    tab_requests: HashMap<TabId, OperationId>,
    focus_request: Option<WebFocusRequest>,
    pending_outgoing: VecDeque<String>,
    pending_palette_search: Option<String>,
    place_pages: PlacePagesStore,
    /// The account that each page was opened in, for those opened while signed in. A page stays
    /// theirs after they signed out.
    owners: HashMap<TabId, AccountIdentity>,
    /// The navigation after which the last Place is to be opened: the start, then nothing.
    opening_at: Option<u64>,
    /// The navigation that returned to a page of an earlier run, which may be gone.
    returned_at: Option<u64>,
    /// What a page that loads now has to know about the update.
    desktop_update: Option<String>,
    next_tab_seq: u64,
    next_search_seq: u64,
}

#[derive(PartialEq, Eq)]
enum WebFocusRequest {
    AwaitingRoute,
    Ready,
}

#[derive(PartialEq, Eq)]
enum Destination {
    Workbench,
    WebTab(TabId),
}

impl State {
    pub(crate) fn new(snapshot: Snapshot, place_pages: PlacePagesStore) -> Self {
        Self {
            host: WebHost::default(),
            snapshot,
            visits: VecDeque::from([Destination::Workbench]),
            tab_requests: HashMap::new(),
            focus_request: None,
            pending_outgoing: VecDeque::new(),
            pending_palette_search: None,
            place_pages,
            owners: HashMap::new(),
            opening_at: Some(0),
            returned_at: None,
            desktop_update: None,
            next_tab_seq: 1,
            next_search_seq: 1,
            effects: Vec::new(),
        }
    }

    pub(crate) fn settle(&mut self) -> (Snapshot, Vec<Effect>) {
        self.settle_dialog();
        self.settle_right_panel();
        self.settle_place_pages();
        self.snapshot.host = self.host.phase();
        if self.snapshot.host == WebHostPhase::Dormant
            || self.snapshot.host_generation != self.host.generation()
        {
            self.snapshot.page_account = self.snapshot.account();
        }
        self.snapshot.host_generation = self.host.generation();
        self.snapshot.focus_ready = self.focus_request == Some(WebFocusRequest::Ready);
        if self.host.is_ready() && self.snapshot.presentation.shows_web() {
            self.flush_pending_frames();
        }
        (self.snapshot.clone(), std::mem::take(&mut self.effects))
    }

    pub(crate) fn generation(&self) -> u64 {
        self.host.generation()
    }

    pub(crate) fn transition(
        &mut self,
        generation: Option<u64>,
        event: WebHostEvent,
    ) -> WebHostEffect {
        match generation {
            Some(generation) => self.host.apply_from(generation, event),
            None => self.host.apply(event),
        }
    }

    fn enqueue(&mut self, outgoing: &BridgeOutgoing) {
        self.enqueue_frame(BASE64_STD.encode(encode_bridge_outgoing(outgoing)));
    }

    fn enqueue_frame(&mut self, frame: String) {
        if self.host.is_ready() && self.snapshot.presentation.shows_web() {
            self.flush_pending_frames();
            self.effects.push(Effect::Deliver(frame));
        } else {
            if self.pending_outgoing.len() >= MAX_PENDING_OUTGOING_FRAMES {
                self.pending_outgoing.pop_front();
            }
            self.pending_outgoing.push_back(frame);
        }
    }

    fn flush_pending_frames(&mut self) {
        for frame in self.pending_outgoing.drain(..) {
            self.effects.push(Effect::Deliver(frame));
        }
    }

    fn navigate(&mut self, tab_id: TabId, route: String, peek: bool) {
        let Ok(request_id) = self
            .snapshot
            .navigation_epoch
            .to_string()
            .parse::<OperationId>()
        else {
            return;
        };
        self.tab_requests.insert(tab_id.clone(), request_id.clone());
        self.enqueue(&BridgeOutgoing::NavigateWebSurface {
            request_id: Some(request_id),
            tab_id,
            route: self.route_for_page(route),
            activate: true,
            peek,
        });
    }

    /// Tells the page that nobody asked for it now, so it leads home when what it shows is gone.
    fn route_for_page(&self, route: String) -> String {
        if self.returned_at == Some(self.snapshot.navigation_epoch) {
            format!("{route}{RESTORED}")
        } else {
            route
        }
    }

    fn forget_tab(&mut self, tab_id: TabId) {
        self.tab_requests.remove(&tab_id);
        self.owners.remove(&tab_id);
        self.visits
            .retain(|visit| !matches!(visit, Destination::WebTab(id) if id == &tab_id));
        self.enqueue(&BridgeOutgoing::CloseWebTab {
            request_id: None,
            tab_id,
        });
    }

    fn dismiss_peek(&mut self) {
        if let Some(tab_id) = std::mem::take(&mut self.snapshot.peek_tab_id) {
            self.snapshot.peek_route.clear();
            self.snapshot.peek_title.clear();
            self.forget_tab(tab_id);
        }
    }

    fn visit(&mut self, destination: Destination) {
        self.visits.retain(|previous| previous != &destination);
        self.visits.push_back(destination);
    }

    /// The page of `tab_id` is opened now, by who uses the app now.
    fn own(&mut self, tab_id: &TabId) {
        match self.snapshot.account() {
            Some(account) => self.owners.insert(tab_id.clone(), account),
            None => self.owners.remove(tab_id),
        };
    }

    fn select_page(&mut self, tab_id: &TabId, route: &str, title: &str) {
        self.snapshot.navigation_epoch = self.snapshot.navigation_epoch.wrapping_add(1);
        self.visit(Destination::WebTab(tab_id.clone()));
        self.focus_request = Some(WebFocusRequest::AwaitingRoute);
        self.snapshot.presentation = Presentation::Page;
        self.snapshot.active_tab_id = Some(tab_id.clone());
        self.snapshot.active_route = route.into();
        self.snapshot.active_title = title.into();
    }

    /// Updates whether a dialog is in front and the page behind it.
    fn settle_dialog(&mut self) {
        let snap = &mut self.snapshot;
        snap.dialog =
            snap.presentation == Presentation::Page && is_dialog_route(&snap.active_route);
        // The dialog itself is the last visit.
        snap.behind_route = match self.visits.iter().rev().nth(1) {
            Some(Destination::WebTab(id)) if snap.dialog => snap
                .open_tabs
                .iter()
                .find(|tab| &tab.tab_id == id)
                .map(|tab| tab.route.clone())
                .unwrap_or_default(),
            _ => String::new(),
        };
    }

    /// Whether the page in front was opened by who uses the app now.
    fn front_is_of_account(&self) -> bool {
        let tab = self.snapshot.active_tab_id.as_ref();
        tab.and_then(|tab| self.owners.get(tab)) == self.snapshot.account().as_ref()
    }

    /// Closes the pages that another account opened, and keeps those opened while signed out:
    /// signing in loses nothing. What was in front gives way to where `account` was left.
    fn adopt_pages(&mut self, account: &AccountIdentity) {
        let other =
            |state: &Self, tab: &TabId| state.owners.get(tab).is_some_and(|owner| owner != account);
        let front = match self.snapshot.presentation {
            Presentation::Workbench => None,
            Presentation::Page => self.snapshot.active_tab_id.clone(),
            Presentation::Peek => self.snapshot.peek_tab_id.clone(),
        };
        let leaves = front.is_some_and(|tab| other(self, &tab));
        if leaves {
            self.reveal_workbench();
            self.opening_at = Some(self.snapshot.navigation_epoch);
        }
        for tab in self.snapshot.open_tabs.clone() {
            if other(self, &tab.tab_id) {
                self.close_tab(&tab.tab_id);
            } else {
                self.owners.insert(tab.tab_id, account.clone());
            }
        }
        if let Some(peek) = self.snapshot.peek_tab_id.clone() {
            self.owners.insert(peek, account.clone());
        }
    }

    /// Remembers the page in front for its Place.
    fn settle_place_pages(&mut self) {
        let theirs = self.front_is_of_account();
        let snap = &mut self.snapshot;
        let account = snap.account_id.as_ref();
        let last = self.place_pages.last(&snap.service_origin, account);
        // The terminals are in front already.
        let opening = self.opening_at == Some(snap.navigation_epoch) && last != Place::Terminals;
        if !opening {
            self.opening_at = None;
        }
        let in_front = match snap.presentation {
            Presentation::Page if !snap.dialog && theirs => Some(Some(snap.active_route.as_str())),
            Presentation::Workbench if !opening => Some(None),
            _ => None,
        };
        if let Some(route) = in_front
            && self.place_pages.visit(&snap.service_origin, account, route)
        {
            let saved = Effect::SavePlacePages(self.place_pages.clone());
            self.effects.push(saved);
        }
        snap.opening = opening.then_some(last);
        snap.place_pages = self.place_pages.pages(&snap.service_origin, account);
    }

    /// The page that the app returned to is gone: home is Bots, and nothing leads back there.
    fn leave_gone_page(&mut self, tab_id: &TabId, route: &str) {
        self.close_tab(tab_id);
        let snap = &self.snapshot;
        self.place_pages
            .forget_page(&snap.service_origin, snap.account_id.as_ref(), route);
        self.opening_at = Some(snap.navigation_epoch);
        let saved = Effect::SavePlacePages(self.place_pages.clone());
        self.effects.push(saved);
    }

    fn change_account(&mut self, service_origin: String, id: Option<AccountId>) {
        let next = id.clone().map(|account_id| AccountIdentity {
            service_origin: service_origin.clone(),
            account_id,
        });
        if self.snapshot.account() != next {
            if let Some(account) = &next {
                self.adopt_pages(account);
            }
            self.pending_palette_search = None;
            self.pending_outgoing.clear();
            let forgot = self
                .snapshot
                .account_id
                .as_ref()
                .is_some_and(|account| self.place_pages.sign_out(account));
            let kept = id
                .as_ref()
                .is_some_and(|account| self.place_pages.sign_in(&service_origin, account));
            if forgot || kept {
                let saved = Effect::SavePlacePages(self.place_pages.clone());
                self.effects.push(saved);
            }
        }
        self.snapshot.account_id = id;
        self.snapshot.service_origin = service_origin;
    }

    /// Drops the panels of pages that are gone, and takes the one of the page in front. New Bot
    /// becomes the page of the Bot made in it, and that page can report before its route does, so
    /// the report stays with the tab.
    fn settle_right_panel(&mut self) {
        let ready = self.host.is_ready();
        let snap = &mut self.snapshot;
        for tab in &mut snap.open_tabs {
            if !ready || bot_of_route(&tab.route).is_none() {
                tab.right_panel = BridgeRightPanel::None;
            }
        }
        snap.right_panel = snap
            .open_tabs
            .iter()
            .find(|tab| {
                snap.presentation == Presentation::Page
                    && !snap.dialog
                    && Some(&tab.tab_id) == snap.active_tab_id.as_ref()
            })
            .map_or(BridgeRightPanel::None, |tab| tab.right_panel);
    }

    fn reveal_workbench(&mut self) {
        self.snapshot.navigation_epoch = self.snapshot.navigation_epoch.wrapping_add(1);
        self.visit(Destination::Workbench);
        self.focus_request = None;
        self.dismiss_peek();
        self.snapshot.presentation = Presentation::Workbench;
    }
    fn open_tab(&mut self, tab_id: Option<TabId>, route: &str, title: Option<String>) {
        let asked = normalize_web_route(route);
        let restored = asked.strip_suffix(RESTORED);
        let returned = restored.is_some();
        let normalized_route = restored.unwrap_or(&asked).to_owned();
        let tid = if let Some(id) = tab_id {
            id
        } else {
            let seq = self.next_tab_seq;
            self.next_tab_seq = seq.saturating_add(1);
            let Ok(id) = format!("web-tab-{seq}").parse::<TabId>() else {
                return;
            };
            id
        };
        let title = title
            .filter(|title| !title.trim().is_empty())
            .unwrap_or_else(|| title_for_route(&normalized_route));

        for tab in &mut self.snapshot.open_tabs {
            tab.active = tab.tab_id == tid;
        }
        if let Some(tab) = self.snapshot.open_tabs.iter_mut().find(|tab| tab.active) {
            tab.route.clone_from(&normalized_route);
            tab.title.clone_from(&title);
        } else {
            if self.snapshot.open_tabs.len() >= MAX_WEB_TABS {
                let oldest = self
                    .visits
                    .iter()
                    .find_map(|visit| match visit {
                        Destination::WebTab(id) => self
                            .snapshot
                            .open_tabs
                            .iter()
                            .position(|tab| &tab.tab_id == id),
                        Destination::Workbench => None,
                    })
                    .unwrap_or(0);
                let evicted = self.snapshot.open_tabs.remove(oldest);
                self.forget_tab(evicted.tab_id);
            }
            self.snapshot.open_tabs.push(Tab {
                tab_id: tid.clone(),
                route: normalized_route.clone(),
                title: title.clone(),
                active: true,
                right_panel: BridgeRightPanel::None,
            });
        }
        if self.snapshot.presentation == Presentation::Page
            && !self.snapshot.dialog
            && is_dialog_route(&normalized_route)
        {
            self.effects.push(Effect::PicturePage);
        }
        self.dismiss_peek();
        self.own(&tid);
        self.select_page(&tid, &normalized_route, &title);
        self.returned_at = returned.then_some(self.snapshot.navigation_epoch);
        self.navigate(tid, normalized_route, false);
        self.snapshot.mounted_tabs =
            u32::try_from(self.snapshot.open_tabs.len()).unwrap_or(u32::MAX);
    }

    fn select_tab(&mut self, tab_id: &TabId) {
        let Some(tab) = self
            .snapshot
            .open_tabs
            .iter()
            .find(|tab| &tab.tab_id == tab_id)
            .cloned()
        else {
            return;
        };
        for existing in &mut self.snapshot.open_tabs {
            existing.active = &existing.tab_id == tab_id;
        }
        self.dismiss_peek();
        self.select_page(tab_id, &tab.route, &tab.title);
        self.navigate(tab.tab_id, tab.route, false);
    }

    /// Closes a Web tab and evicts its mounted subtree from the SPA.
    fn close_tab(&mut self, tab_id: &TabId) {
        self.close_tab_at(tab_id, None);
    }

    /// Closes the pages of a Bot. New Bot becomes the page of the Bot made in it, so its tab counts.
    fn close_bot_pages(&mut self, bot_id: &BotId) {
        for tab in self.snapshot.open_tabs.clone() {
            if bot_of_route(&tab.route).as_deref() == Some(bot_id.as_str()) {
                self.close_tab(&tab.tab_id);
            }
        }
    }

    fn close_tab_at(&mut self, tab_id: &TabId, epoch: Option<u64>) {
        if epoch.is_some_and(|value| self.snapshot.navigation_epoch != value) {
            return;
        }
        self.snapshot.open_tabs.retain(|tab| &tab.tab_id != tab_id);
        self.forget_tab(tab_id.clone());
        if self.snapshot.active_tab_id.as_ref() == Some(tab_id) {
            self.snapshot.active_tab_id = None;
            self.snapshot.active_route = "/".into();
            self.snapshot.active_title.clear();
            if self.snapshot.presentation == Presentation::Page {
                let previous = match self.visits.back() {
                    Some(Destination::WebTab(id)) => self
                        .snapshot
                        .open_tabs
                        .iter()
                        .find(|tab| &tab.tab_id == id)
                        .cloned(),
                    _ => None,
                };
                if let Some(tab) = previous {
                    if let Some(previous) = self
                        .snapshot
                        .open_tabs
                        .iter_mut()
                        .find(|item| item.tab_id == tab.tab_id)
                    {
                        previous.active = true;
                    }
                    self.select_page(&tab.tab_id, &tab.route, &tab.title);
                    self.navigate(tab.tab_id, tab.route, false);
                } else {
                    self.reveal_workbench();
                }
            }
        }
        self.snapshot.mounted_tabs =
            u32::try_from(self.snapshot.open_tabs.len()).unwrap_or(u32::MAX);
    }

    /// Hides the Web surface (without unmounting `WKWebView` or evicting mounted Web tabs) so
    /// switching back to native terminal panes preserves all Web state and latency stays < 20 ms.
    fn hide(&mut self) {
        self.reveal_workbench();
    }

    /// Opens an Explainer Peek floating over the native pane grid without tearing down or
    /// resizing underlying terminal panes (`DP-132`).
    fn open_explainer_peek(&mut self, route: &str, title: Option<String>) {
        let normalized = normalize_web_route(route);
        let peek_title = title
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Explainer".to_owned());
        let peek_tab_id = TabId::from_static("explainer-peek");

        self.snapshot.navigation_epoch = self.snapshot.navigation_epoch.wrapping_add(1);
        self.focus_request = Some(WebFocusRequest::AwaitingRoute);
        self.snapshot.presentation = Presentation::Peek;
        self.snapshot.peek_tab_id = Some(peek_tab_id.clone());
        self.snapshot.peek_route.clone_from(&normalized);
        self.snapshot.peek_title = peek_title;
        self.own(&peek_tab_id);
        self.navigate(peek_tab_id, normalized, true);
    }

    /// Pins the currently open Explainer Peek into a full Web surface tab (`DP-132`).
    fn pin_explainer_peek(&mut self) {
        if self.snapshot.presentation != Presentation::Peek || self.snapshot.peek_route.is_empty() {
            return;
        }
        let id = format!("explainer-tab-{}", self.next_tab_seq).parse().ok();
        self.next_tab_seq = self.next_tab_seq.saturating_add(1);
        let route = self.snapshot.peek_route.clone();
        self.open_tab(id, &route, Some(self.snapshot.peek_title.clone()));
    }

    /// Closes the floating Explainer Peek and hides `sigo.webview` if no regular Web tab is active.
    fn close_explainer_peek(&mut self) {
        if self.snapshot.presentation == Presentation::Peek {
            self.reveal_workbench();
        }
    }

    fn report_web_route(
        &mut self,
        request_id: Option<&OperationId>,
        tab_id: &TabId,
        route: String,
        title: String,
        peek: bool,
    ) -> bool {
        if self.tab_requests.get(tab_id) != request_id {
            return false;
        }
        // A page in a tab asks for Settings by its route, and stays where it is.
        if let Some(section) = settings_section_of(&route) {
            self.effects.push(Effect::OpenSettings(section));
            return false;
        }
        // `/` is My computers, which only a browser needs: here Settings has it. A page that goes
        // back there is done (New Bot was dismissed), so what was open before it is shown again.
        let elsewhere = |tab: &&Tab| &tab.tab_id == tab_id && tab.route != "/";
        if !peek
            && route == "/"
            && let Some(before) = self.snapshot.open_tabs.iter().find(elsewhere)
        {
            let gone = before.route.clone();
            if self.returned_at == Some(self.snapshot.navigation_epoch) {
                self.leave_gone_page(tab_id, &gone);
            } else {
                self.close_tab(tab_id);
            }
            return false;
        }
        let snap = &mut self.snapshot;
        let current = if peek && snap.peek_tab_id.as_ref() == Some(tab_id) {
            snap.peek_route = route;
            if !title.is_empty() {
                snap.peek_title = title;
            }
            snap.presentation == Presentation::Peek
        } else {
            if !peek && snap.active_tab_id.as_ref() == Some(tab_id) {
                snap.active_route.clone_from(&route);
                if !title.is_empty() {
                    snap.active_title.clone_from(&title);
                }
            }
            if !peek && let Some(tab) = snap.open_tabs.iter_mut().find(|t| &t.tab_id == tab_id) {
                tab.route = route;
                if !title.is_empty() {
                    tab.title = title;
                }
            }
            !peek
                && snap.presentation == Presentation::Page
                && snap.active_tab_id.as_ref() == Some(tab_id)
        };
        if current && self.focus_request == Some(WebFocusRequest::AwaitingRoute) {
            self.focus_request = Some(WebFocusRequest::Ready);
        }
        current
    }

    fn report_right_panel(&mut self, tab_id: &TabId, panel: BridgeRightPanel) -> bool {
        let Some(tab) = self
            .snapshot
            .open_tabs
            .iter_mut()
            .find(|tab| &tab.tab_id == tab_id)
        else {
            return false;
        };
        tab.right_panel = panel;
        true
    }
    /// Asks the page in front to show or hide its right panel. Returns `false` when it has none.
    fn toggle_right_panel(&mut self) -> bool {
        if self.snapshot.right_panel == BridgeRightPanel::None {
            return false;
        }
        let Some(tab_id) = self.snapshot.active_tab_id.clone() else {
            return false;
        };
        self.enqueue(&BridgeOutgoing::ToggleRightPanel { tab_id });
        true
    }

    fn search(&mut self, query: String, limit: u32) -> bool {
        if self.snapshot.account_id.is_none() {
            return false;
        }
        let seq = self.next_search_seq;
        self.next_search_seq = seq.saturating_add(1);
        let frame = BASE64_STD.encode(encode_bridge_outgoing(
            &BridgeOutgoing::PaletteSearchRequest {
                request_id: format!("palette-search-{seq}").parse().ok(),
                query,
                limit: limit.clamp(1, 50),
            },
        ));
        if self.host.is_ready() {
            self.effects.push(Effect::Deliver(frame));
        } else {
            self.pending_palette_search = Some(frame);
        }
        true
    }

    /// Hands the page the answer of a connector sign-in. The page that started it is loaded even
    /// when a terminal is in front, so it does not wait to be shown.
    fn connector_sign_in_returned(&mut self, answer: &SecretString) {
        let frame = BASE64_STD.encode(encode_connector_sign_in_returned(answer));
        if self.host.is_ready() {
            self.effects.push(Effect::Deliver(frame));
        } else {
            self.enqueue_frame(frame);
        }
    }

    fn ready(&mut self, generation: u64, route: String, mounted_tabs: u32) -> bool {
        if generation != self.host.generation() {
            return false;
        }
        self.host.apply_from(generation, WebHostEvent::BridgeReady);
        if !route.is_empty() && self.snapshot.open_tabs.is_empty() {
            self.snapshot.active_route = route;
        }
        if mounted_tabs > 0 {
            self.snapshot.mounted_tabs = mounted_tabs;
        }
        let snapshot = &self.snapshot;
        let destination = match snapshot.presentation {
            Presentation::Workbench => None,
            Presentation::Page => Some((&snapshot.active_tab_id, &snapshot.active_route, false)),
            Presentation::Peek => Some((&snapshot.peek_tab_id, &snapshot.peek_route, true)),
        };
        if let Some((Some(tab_id), route, peek)) = destination
            && let Some(request_id) = self.tab_requests.get(tab_id)
        {
            self.enqueue(&BridgeOutgoing::NavigateWebSurface {
                request_id: Some(request_id.clone()),
                tab_id: tab_id.clone(),
                route: self.route_for_page(route.clone()),
                activate: true,
                peek,
            });
        }
        true
    }

    fn sync_preferences(&mut self) {
        self.enqueue(&BridgeOutgoing::SyncPreferences {
            request_id: None,
            theme: self.snapshot.theme,
            density: self.snapshot.density,
            reduced_motion: self.snapshot.reduced_motion,
        });
    }

    fn synchronize(
        &mut self,
        generation: u64,
        shortcuts: &BridgeOutgoing,
        jwt: Option<String>,
    ) -> bool {
        if generation != self.host.generation() || !self.host.is_ready() {
            return false;
        }
        self.sync_preferences();
        self.enqueue(shortcuts);
        if let Some(update) = self.desktop_update.clone() {
            self.effects.push(Effect::Deliver(update));
        }
        if let Some(jwt) = jwt {
            if self.pending_palette_search.is_some() {
                self.effects.push(Effect::Deliver(jwt));
            } else {
                self.enqueue_frame(jwt);
            }
        }
        if let Some(frame) = self.pending_palette_search.take() {
            self.effects.push(Effect::Deliver(frame));
        }
        true
    }

    pub(crate) fn apply(&mut self, command: Command) -> bool {
        match command {
            Command::Open { id, route, title } => self.open_tab(id, &route, title),
            Command::Select(id) => self.select_tab(&id),
            Command::Close { id, epoch } => self.close_tab_at(&id, epoch),
            Command::CloseBot(id) => self.close_bot_pages(&id),
            Command::Hide => self.hide(),
            Command::OpenPeek { route, title } => self.open_explainer_peek(&route, title),
            Command::PinPeek => self.pin_explainer_peek(),
            Command::ClosePeek => self.close_explainer_peek(),
            Command::BeginNavigation => {
                self.snapshot.navigation_epoch = self.snapshot.navigation_epoch.wrapping_add(1);
            }
            Command::CompleteNavigation(epoch) => {
                if self.snapshot.navigation_epoch != epoch {
                    return false;
                }
                self.reveal_workbench();
            }
            Command::BeginFocus => {
                self.snapshot.focus_generation = self.snapshot.focus_generation.saturating_add(1);
            }
            Command::FocusState {
                generation,
                page_focused,
            } => {
                if self.snapshot.focus_generation != generation || generation == 0 {
                    return false;
                }
                self.enqueue(&BridgeOutgoing::WebFocusState {
                    generation,
                    page_focused,
                });
            }
            Command::FocusedWeb {
                generation,
                epoch,
                tab_id,
                route,
                restore_caret,
            } => {
                if self.snapshot.navigation_epoch != epoch
                    || self.snapshot.focus_generation != generation
                {
                    return false;
                }
                self.enqueue(&BridgeOutgoing::WebFocusState {
                    generation,
                    page_focused: true,
                });
                self.enqueue(&BridgeOutgoing::FocusWebSurface {
                    request_id: None,
                    tab_id,
                    route,
                    restore_caret,
                    generation,
                });
                self.snapshot.last_focus_target = "webview".into();
                self.focus_request = None;
            }
            Command::FocusedPane(generation) => {
                if self.snapshot.focus_generation != generation {
                    return false;
                }
                self.snapshot.last_focus_target = "pane".into();
            }
            Command::Route {
                request_id,
                tab_id,
                route,
                title,
                peek,
            } => {
                return self.report_web_route(request_id.as_ref(), &tab_id, route, title, peek);
            }
            Command::RightPanel { tab_id, panel } => {
                return self.report_right_panel(&tab_id, panel);
            }
            Command::TogglePanel => return self.toggle_right_panel(),
            Command::Search { query, limit } => return self.search(query, limit),
            Command::Appearance {
                theme,
                density,
                reduced_motion,
            } => {
                if let Some(theme) = theme.filter(|t| *t != BridgeThemePreference::Unspecified) {
                    self.snapshot.theme = theme;
                }
                if let Some(density) =
                    density.filter(|d| *d != BridgeDensityPreference::Unspecified)
                {
                    self.snapshot.density = density;
                }
                if let Some(reduced) = reduced_motion {
                    self.snapshot.reduced_motion = reduced;
                }
                self.effects.push(Effect::SaveAppearance);
                self.sync_preferences();
            }
            Command::Zoom(zoom) => {
                if !self.snapshot.presentation.shows_web() {
                    return false;
                }
                let next = self.snapshot.page_zoom.after(zoom);
                if next != self.snapshot.page_zoom {
                    self.snapshot.page_zoom = next;
                    self.effects.push(Effect::Zoom(next));
                    self.effects.push(Effect::SaveAppearance);
                }
            }
            Command::Ready {
                generation,
                route,
                mounted_tabs,
            } => return self.ready(generation, route, mounted_tabs),
            Command::Synchronize {
                generation,
                shortcuts,
                jwt,
            } => return self.synchronize(generation, &shortcuts, jwt),
            Command::Outgoing(frame) => self.enqueue(&frame),
            Command::DesktopUpdate(update) => {
                let frame = BASE64_STD.encode(encode_bridge_outgoing(&update));
                if self.host.is_ready() {
                    self.effects.push(Effect::Deliver(frame.clone()));
                }
                self.desktop_update = Some(frame);
            }
            Command::ConnectorSignInReturned(answer) => self.connector_sign_in_returned(&answer),
            Command::Jwt { generation, frame } => {
                if generation != self.host.generation() {
                    return false;
                }
                self.enqueue_frame(frame);
            }
            Command::Account { service_origin, id } => self.change_account(service_origin, id),
            Command::ServiceOrigin(origin) => self.snapshot.service_origin = origin,
            Command::BlockedBridge => {
                self.snapshot.blocked_bridge_count =
                    self.snapshot.blocked_bridge_count.saturating_add(1);
            }
            Command::BlockedNavigation => {
                self.snapshot.blocked_navigation_count =
                    self.snapshot.blocked_navigation_count.saturating_add(1);
            }
            Command::Title(title) => {
                if self.snapshot.active_title.is_empty() {
                    self.snapshot.active_title = title;
                }
            }
            Command::StoreWiped { id, uuid } => {
                self.snapshot.store_wipe_count = self.snapshot.store_wipe_count.saturating_add(1);
                self.snapshot.last_wiped_account_id = Some(id);
                self.snapshot.last_wiped_store_uuid = uuid;
            }
        }
        true
    }
}

#[cfg(test)]
mod tests;
