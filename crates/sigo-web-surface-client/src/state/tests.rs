use super::*;
use crate::PlacePages;

#[test]
fn each_place_leads_back_to_the_page_it_was_left_on() {
    let mut state = State::new(Snapshot::default(), PlacePagesStore::default());
    let tab = |id: &str| Some(id.parse::<TabId>().unwrap());
    let pages = |state: &mut State| {
        let pages = state.settle().0.place_pages;
        (
            pages.bots.unwrap_or_default(),
            pages.workspaces.unwrap_or_default(),
        )
    };
    state.open_tab(tab("bot:b-1"), "/?bot=b-1&env=e-1", None);
    state.settle();
    state.open_tab(tab("workspaces"), "/?workspaces=w-1", None);
    let request = state.tab_requests[&tab("workspaces").unwrap()].clone();
    // The page moves on by itself.
    let route = "/?workspaces=w-1&tab=projects".to_owned();
    let workspaces = tab("workspaces").unwrap();
    state.report_web_route(Some(&request), &workspaces, route, String::new(), false);
    let left = (
        "/?bot=b-1&env=e-1".to_owned(),
        "/?workspaces=w-1&tab=projects".to_owned(),
    );
    assert_eq!(pages(&mut state), left);
    // Neither a dialog nor the terminals change it.
    state.open_tab(tab("bot:new"), "/?bot=new&env=e-1", None);
    assert_eq!(pages(&mut state), left);
    state.hide();
    assert_eq!(pages(&mut state), left);

    let account = |id: Option<&'static str>| Command::Account {
        service_origin: String::new(),
        id: id.map(AccountId::from_static),
    };
    state.apply(account(Some("zoe")));
    assert_eq!(pages(&mut state), left);
    state.open_tab(tab("bot:b-2"), "/?bot=b-2&env=e-1", None);
    assert_eq!(pages(&mut state).0, "/?bot=b-2&env=e-1");
    // The page of the account is still in front when it signs out, and is not remembered.
    state.apply(account(None));
    assert_eq!(pages(&mut state), left);
    state.open_tab(tab("bot:b-3"), "/?bot=b-3&env=e-1", None);
    assert_eq!(pages(&mut state).0, "/?bot=b-3&env=e-1");
}

#[test]
fn stale_navigation_and_focus_cannot_reclaim_the_foreground() {
    let mut state = State::new(Snapshot::default(), PlacePagesStore::default());
    let tab = TabId::from_static("bot:b-1");
    state.open_tab(Some(tab.clone()), "/?bot=b-1", None);
    let previous = state.tab_requests.get(&tab).unwrap().clone();
    state.apply(Command::BeginFocus);
    let old = state.settle().0;
    state.close_tab(&tab);
    state.open_tab(Some(tab.clone()), "/?bot=b-2", None);
    state.apply(Command::BeginFocus);
    assert!(!state.report_web_route(Some(&previous), &tab, "/".into(), String::new(), false));
    assert!(!state.apply(Command::FocusedWeb {
        generation: old.focus_generation,
        epoch: old.navigation_epoch,
        tab_id: tab,
        route: old.active_route,
        restore_caret: true,
    }));
    assert_eq!(state.settle().0.active_route, "/?bot=b-2");
}

#[test]
fn pending_frames_are_bounded_and_account_changes_discard_secrets() {
    let mut state = State::new(Snapshot::default(), PlacePagesStore::default());
    for number in 0..50 {
        state.enqueue_frame(number.to_string());
    }
    assert_eq!(state.pending_outgoing.len(), MAX_PENDING_OUTGOING_FRAMES);
    assert_eq!(state.pending_outgoing.front().unwrap(), "18");
    state.apply(Command::Account {
        service_origin: String::new(),
        id: Some(AccountId::from_static("account-1")),
    });
    assert!(state.pending_outgoing.is_empty());
    state.transition(None, WebHostEvent::Demanded);
    let old = state.settle().0.host_generation;
    state.transition(None, WebHostEvent::Replaced);
    assert!(!state.apply(Command::Jwt {
        generation: old,
        frame: "secret".into()
    }));
    assert!(state.pending_outgoing.is_empty());
}

#[test]
fn a_connector_sign_in_reaches_a_loaded_page_behind_the_terminals() {
    let returned = || Command::ConnectorSignInReturned("code=one-time&state=s".to_owned().into());
    let mut web = State::new(Snapshot::default(), PlacePagesStore::default());

    // Without a page it waits for one.
    web.apply(returned());
    assert!(web.settle().1.is_empty());
    assert_eq!(web.pending_outgoing.len(), 1);

    web.transition(None, WebHostEvent::Demanded);
    web.transition(None, WebHostEvent::BridgeReady);
    web.settle();
    web.apply(returned());
    let (snapshot, effects) = web.settle();
    assert_eq!(snapshot.presentation, Presentation::Workbench);
    assert!(matches!(effects.as_slice(), [Effect::Deliver(_)]));
}

#[test]
fn only_a_visible_page_or_peek_zooms() {
    let mut state = State::new(Snapshot::default(), PlacePagesStore::default());
    assert!(!state.apply(Command::Zoom(PageZoom::In)));
    assert_eq!(state.settle().0.page_zoom.percent(), 100);
    state.open_explainer_peek("/?explainers=exp-1", None);
    assert!(state.apply(Command::Zoom(PageZoom::In)));
    assert!(state.apply(Command::Zoom(PageZoom::In)));
    assert_eq!(state.settle().0.page_zoom.percent(), 120);
}
#[test]
fn a_page_that_goes_home_gives_way_to_what_was_open_before() {
    const BOT: &str = "/?bot=b-1&env=e-1";
    const NEW_BOT: &str = "/?bot=new&env=e-1";
    let mut web = State::new(Snapshot::default(), PlacePagesStore::default());
    let report = |web: &mut State, tab_id: &str, route: &str| {
        let tab_id = tab_id.parse::<TabId>().unwrap();
        let request_id = web.tab_requests.get(&tab_id).unwrap().clone();
        web.report_web_route(
            Some(&request_id),
            &tab_id,
            route.to_owned(),
            String::new(),
            false,
        );
        web.settle().0
    };

    // Over the terminals.
    web.open_tab(Some(TabId::from_static("bot:new")), NEW_BOT, None);
    let open = report(&mut web, "bot:new", NEW_BOT);
    assert_eq!(open.active_route, NEW_BOT);
    assert!(open.dialog);
    assert_eq!(open.behind_route, "");
    let closed = report(&mut web, "bot:new", "/");
    assert_eq!(closed.presentation, Presentation::Workbench);
    assert_eq!(closed.open_tabs, []);
    assert!(!closed.dialog);

    // Over the page of another Bot.
    assert!({
        web.open_tab(Some(TabId::from_static("bot:b-1")), BOT, None);
        !web.settle().0.dialog
    });
    web.open_tab(Some(TabId::from_static("bot:new")), NEW_BOT, None);
    let open = web.settle().0;
    assert!(open.dialog);
    assert_eq!(open.behind_route, BOT);
    let closed = report(&mut web, "bot:new", "/");
    assert_eq!(closed.presentation, Presentation::Page);
    assert_eq!(closed.active_route, BOT);

    // A page that asks for Settings stays in front.
    let bot = TabId::from_static("bot:b-1");
    let request = web.tab_requests.get(&bot).cloned();
    let asked = "/?bot=b-1&env=e-1&settings=connectors";
    assert!(!web.report_web_route(request.as_ref(), &bot, asked.into(), String::new(), false));
    let (stayed, effects) = web.settle();
    assert_eq!(stayed.active_route, BOT);
    assert!(
        effects.iter().any(
            |effect| matches!(effect, Effect::OpenSettings(section) if section == "connectors")
        )
    );

    // Signing in to a connector again is a dialog too.
    let connector = TabId::from_static("connector");
    web.open_tab(Some(connector), "/?connector=conn-1&env=e-1", None);
    assert!(web.settle().0.dialog);
    assert_eq!(report(&mut web, "connector", "/").active_route, BOT);

    // One that was opened there stays.
    web.open_tab(Some(TabId::from_static("home")), "/", None);
    assert_eq!(report(&mut web, "home", "/").active_route, "/");
    web.close_tab(&TabId::from_static("home"));

    // The Bot made in New Bot is deleted again.
    web.open_tab(Some(TabId::from_static("bot:new")), NEW_BOT, None);
    report(&mut web, "bot:new", "/?bot=b-2&env=e-1");
    web.close_bot_pages(&BotId::from_static("b-2"));
    assert_eq!(web.settle().0.active_route, BOT);
}

#[test]
fn the_right_panel_follows_the_page_in_front() {
    const BOT: &str = "/?bot=b-1&env=e-1";
    const NEW_BOT: &str = "/?bot=new&env=e-1";
    const WORKSPACES: &str = "/?workspaces=ws-1";
    let mut web = State::new(Snapshot::default(), PlacePagesStore::default());
    let start_page = |web: &mut State| {
        web.transition(None, WebHostEvent::Demanded);
        web.transition(None, WebHostEvent::BridgeReady);
        web.settle();
    };
    let front = |web: &mut State| web.settle().0.right_panel;
    let report_route = |web: &mut State, tab_id: &str, route: &str| {
        let tab_id = tab_id.parse::<TabId>().unwrap();
        let request_id = web.tab_requests.get(&tab_id).unwrap().clone();
        web.report_web_route(
            Some(&request_id),
            &tab_id,
            route.to_owned(),
            String::new(),
            false,
        );
    };
    let open = BridgeRightPanel::BotHomeOpen;
    let closed = BridgeRightPanel::BotHomeClosed;
    start_page(&mut web);

    web.open_tab(Some(TabId::from_static("bot:b-1")), BOT, None);
    assert_eq!(front(&mut web), BridgeRightPanel::None);
    assert!(!web.toggle_right_panel());
    assert!(web.report_right_panel(&TabId::from_static("bot:b-1"), open));
    assert_eq!(front(&mut web), open);
    assert!(web.toggle_right_panel());

    // A tab that is not open cannot report.
    assert!(!web.report_right_panel(&TabId::from_static("bot:b-9"), closed));
    assert_eq!(front(&mut web), open);

    // Another page, New Bot and the terminals each hide it, and it is there again afterwards.
    web.open_tab(Some(TabId::from_static("workspaces")), WORKSPACES, None);
    assert_eq!(front(&mut web), BridgeRightPanel::None);
    assert_eq!(
        {
            web.select_tab(&TabId::from_static("bot:b-1"));
            web.settle().0.right_panel
        },
        open
    );
    web.open_tab(Some(TabId::from_static("bot:new")), NEW_BOT, None);
    assert_eq!(front(&mut web), BridgeRightPanel::None);
    assert_eq!(
        {
            web.hide();
            web.settle().0.right_panel
        },
        BridgeRightPanel::None
    );
    assert!(!web.toggle_right_panel());
    web.select_tab(&TabId::from_static("bot:new"));

    // New Bot becomes the page of its Bot, whose report can come before the route.
    assert!(web.report_right_panel(&TabId::from_static("bot:new"), closed));
    assert_eq!(front(&mut web), BridgeRightPanel::None);
    report_route(&mut web, "bot:new", "/?bot=b-2&env=e-1");
    assert_eq!(front(&mut web), closed);

    // The page of the tab turns into one without a panel.
    report_route(&mut web, "bot:new", WORKSPACES);
    assert_eq!(front(&mut web), BridgeRightPanel::None);
    report_route(&mut web, "bot:new", "/?bot=b-2&env=e-1");
    assert_eq!(front(&mut web), BridgeRightPanel::None);

    // A closed tab and a Web process that ended take their state with them.
    web.close_tab(&TabId::from_static("bot:new"));
    web.select_tab(&TabId::from_static("bot:b-1"));
    assert_eq!(front(&mut web), open);
    web.close_tab(&TabId::from_static("bot:b-1"));
    web.open_tab(Some(TabId::from_static("bot:b-1")), BOT, None);
    assert_eq!(front(&mut web), BridgeRightPanel::None);
    assert!(web.report_right_panel(&TabId::from_static("bot:b-1"), open));
    let at = std::time::Instant::now();
    web.transition(None, WebHostEvent::ProcessCrashed { at });
    web.settle();
    assert_eq!(front(&mut web), BridgeRightPanel::None);
    web.transition(None, WebHostEvent::BridgeReady);
    web.settle();
    assert_eq!(front(&mut web), BridgeRightPanel::None);
}

fn started(place_pages: PlacePagesStore) -> State {
    let mut state = State::new(Snapshot::default(), place_pages);
    state.settle();
    state
}

fn route_sent(frames: &[Effect]) -> Option<String> {
    frames.iter().rev().find_map(|effect| {
        let Effect::Deliver(frame) = effect else {
            return None;
        };
        let bytes = BASE64_STD.decode(frame).ok()?;
        let text = String::from_utf8_lossy(&bytes).into_owned();
        let start = text.find("/?")?;
        let route = text.get(start..)?;
        let end = route.find(char::is_control).unwrap_or(route.len());
        route.get(..end).map(str::to_owned)
    })
}

#[test]
fn the_app_opens_where_it_was_left_and_writes_nothing_before() {
    // The first use.
    let mut state = State::new(Snapshot::default(), PlacePagesStore::default());
    let (snapshot, effects) = state.settle();
    assert_eq!(snapshot.opening, Some(Place::Bots));
    assert!(effects.is_empty(), "the terminals behind were not opened");

    // Whatever the person or a link opens first ends it.
    state.apply(Command::BeginNavigation);
    let (snapshot, effects) = state.settle();
    assert_eq!(snapshot.opening, None);
    assert!(matches!(effects.as_slice(), [Effect::SavePlacePages(_)]));

    // Left in the terminals, which are there already.
    let mut state = started(state.place_pages.clone());
    assert_eq!(state.settle().0.opening, None);

    let workspaces = Some(TabId::from_static("workspaces"));
    state.open_tab(workspaces, "/?workspaces=w-1", None);
    state.settle();
    let mut state = started(state.place_pages.clone());
    assert_eq!(state.settle().0.opening, Some(Place::Workspaces));
    // Another account was left elsewhere.
    state.apply(Command::Account {
        service_origin: "https://other.test".into(),
        id: None,
    });
    assert_eq!(state.settle().0.opening, Some(Place::Bots));
}

#[test]
fn a_page_that_the_app_returned_to_and_that_is_gone_leads_to_bots() {
    let mut state = started(PlacePagesStore::default());
    let tab = TabId::from_static("workspaces");
    let id = Some(tab.clone());
    state.open_tab(id.clone(), "/?workspaces=w-1&restored=1", None);
    let generation = state.generation();
    state.host.apply(WebHostEvent::Demanded);
    let generation = generation.max(state.generation());
    assert!(state.ready(generation, "/".into(), 1));
    let (snapshot, effects) = state.settle();
    assert_eq!(snapshot.active_route, "/?workspaces=w-1");
    let returned = "/?workspaces=w-1&restored=1".to_owned();
    assert_eq!(route_sent(&effects), Some(returned));

    let request = state.tab_requests[&tab].clone();
    let home = |state: &mut State, request: &OperationId| {
        state.report_web_route(Some(request), &tab, "/".into(), String::new(), false);
        state.settle().0
    };
    let snapshot = home(&mut state, &request);
    assert_eq!(snapshot.presentation, Presentation::Workbench);
    assert_eq!(snapshot.opening, Some(Place::Bots));
    assert_eq!(snapshot.place_pages.workspaces, None);

    // A page that the person opened leads back to what was open before it.
    state.open_tab(id, "/?workspaces=w-2", None);
    let request = state.tab_requests[&tab].clone();
    assert_eq!(home(&mut state, &request).opening, None);
}

fn sign_in(state: &mut State, id: Option<&'static str>) -> Snapshot {
    state.apply(Command::Account {
        service_origin: "https://api.sigo.sh".into(),
        id: id.map(AccountId::from_static),
    });
    state.settle().0
}

fn signed_out() -> State {
    let origin = "https://api.sigo.sh".into();
    let snapshot = Snapshot {
        service_origin: origin,
        ..Snapshot::default()
    };
    State::new(snapshot, PlacePagesStore::default())
}

#[test]
fn a_page_of_one_account_is_neither_shown_nor_remembered_for_the_next() {
    const PAY: &str = "/?workspaces=pay";
    const IRIS: &str = "/?bot=iris&env=vps";
    for signs_out_first in [true, false] {
        for (tab, route) in [("workspaces", PAY), ("bot:iris", IRIS)] {
            let mut state = signed_out();
            sign_in(&mut state, Some("zoe"));
            state.open_tab(tab.parse().ok(), route, None);
            state.settle();
            if signs_out_first {
                let out = sign_in(&mut state, None);
                assert_eq!(out.place_pages, PlacePages::default());
            }
            let next = sign_in(&mut state, Some("max"));
            assert_eq!(next.place_pages, PlacePages::default(), "{route}");
            assert_eq!(next.presentation, Presentation::Workbench, "{route}");
            assert_eq!(next.opening, Some(Place::Bots), "where max begins");
            assert_eq!(next.open_tabs, []);
            assert_eq!(next.active_route, "/");
        }
    }
}

#[test]
fn a_page_behind_the_one_in_front_does_not_come_back_for_the_next_account() {
    let mut state = signed_out();
    sign_in(&mut state, Some("zoe"));
    state.open_tab("workspaces".parse().ok(), "/?workspaces=pay", None);
    state.open_explainer_peek("/?explainers=e1", None);
    state.settle();
    let next = sign_in(&mut state, Some("max"));
    assert_eq!((next.open_tabs, next.peek_tab_id), (Vec::new(), None));
    assert_eq!(next.presentation, Presentation::Workbench);
}

#[test]
fn signing_in_takes_along_what_was_open_and_an_account_finds_its_own_page_again() {
    const IRIS: &str = "/?bot=iris&env=mac";
    let mut state = signed_out();
    state.open_tab("bot:iris".parse().ok(), IRIS, None);
    state.settle();
    let zoe = sign_in(&mut state, Some("zoe"));
    assert_eq!(zoe.active_route, IRIS);
    assert_eq!(zoe.presentation, Presentation::Page);
    assert_eq!(zoe.place_pages.bots.as_deref(), Some(IRIS));

    // The session ran out, and the same person signs in again.
    sign_in(&mut state, None);
    let again = sign_in(&mut state, Some("zoe"));
    assert_eq!(again.active_route, IRIS);
    assert_eq!(again.place_pages.bots.as_deref(), Some(IRIS));

    // It is hers by now, not of who comes next.
    assert_eq!(sign_in(&mut state, Some("max")).open_tabs, []);
}

#[test]
fn a_page_reports_for_its_own_account_until_it_is_replaced() {
    let owner = |snapshot: Snapshot| snapshot.page_account.map(|it| it.account_id.to_string());
    let mut state = signed_out();
    sign_in(&mut state, Some("zoe"));
    state.transition(None, WebHostEvent::Demanded);
    state.transition(None, WebHostEvent::BridgeReady);
    let zoe = state.settle().0;
    assert!(zoe.page_is_of_account());
    assert_eq!(owner(zoe).as_deref(), Some("zoe"));
    let max = sign_in(&mut state, Some("max"));
    assert!(!max.page_is_of_account());
    assert_eq!(owner(max).as_deref(), Some("zoe"));
    state.transition(None, WebHostEvent::Replaced);
    let max = state.settle().0;
    assert!(max.page_is_of_account());
    assert_eq!(owner(max).as_deref(), Some("max"));
}

#[test]
fn a_page_gets_the_latest_step_of_an_update_when_it_loads() {
    let step = |percent| {
        Command::DesktopUpdate(BridgeOutgoing::SyncDesktopUpdate {
            phase: sigo_account_client::BridgeUpdatePhase::Downloading,
            version: "0.2.0".into(),
            percent,
        })
    };
    let delivered = |state: &mut State| {
        let is_frame = |effect: &Effect| matches!(effect, Effect::Deliver(_));
        state
            .settle()
            .1
            .iter()
            .filter(|effect| is_frame(effect))
            .count()
    };
    let mut web = State::new(Snapshot::default(), PlacePagesStore::default());
    for percent in 0..50 {
        web.apply(step(percent));
    }
    // A long download takes no place from the frames that a page must not miss.
    assert!(web.pending_outgoing.is_empty());

    web.transition(None, WebHostEvent::Demanded);
    web.transition(None, WebHostEvent::BridgeReady);
    let generation = web.settle().0.host_generation;
    let shortcuts = BridgeOutgoing::SyncShortcuts {
        request_id: None,
        preferences_json: String::new(),
        global_keystrokes: Vec::new(),
    };
    assert!(web.apply(Command::Synchronize {
        generation,
        shortcuts,
        jwt: None,
    }));
    assert_eq!(delivered(&mut web), 1);
    web.apply(step(50));
    assert_eq!(delivered(&mut web), 1);
}
