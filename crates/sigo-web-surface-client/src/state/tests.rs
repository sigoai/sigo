use super::*;
#[test]
fn stale_navigation_and_focus_cannot_reclaim_the_foreground() {
    let mut state = State::new(Snapshot::default());
    let tab = TabId::from_static("bot:b-1");
    state.open_tab(Some(tab.clone()), "/computers/e-1/bots/b-1", None);
    let previous = state.tab_requests.get(&tab).unwrap().clone();
    state.apply(Command::BeginFocus);
    let old = state.settle().0;
    state.close_tab(&tab);
    state.open_tab(Some(tab.clone()), "/computers/e-1/bots/b-2", None);
    state.apply(Command::BeginFocus);
    assert!(!state.report_web_route(Some(&previous), &tab, "/", String::new(), false));
    assert!(!state.apply(Command::FocusedWeb {
        generation: old.focus_generation,
        epoch: old.navigation_epoch,
        tab_id: tab,
        route: old.active_route,
        restore_caret: true,
    }));
    assert_eq!(state.settle().0.active_route, "/computers/e-1/bots/b-2");
}

#[test]
fn pending_frames_are_bounded_and_account_changes_discard_secrets() {
    let mut state = State::new(Snapshot::default());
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
    let mut web = State::new(Snapshot::default());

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
    let mut state = State::new(Snapshot::default());
    assert!(!state.apply(Command::Zoom(PageZoom::In)));
    assert_eq!(state.settle().0.page_zoom.percent(), 100);
    state.open_explainer_peek("/explainers/exp-1", None);
    assert!(state.apply(Command::Zoom(PageZoom::In)));
    assert!(state.apply(Command::Zoom(PageZoom::In)));
    assert_eq!(state.settle().0.page_zoom.percent(), 120);
}
#[test]
fn a_page_that_goes_home_gives_way_to_what_was_open_before() {
    const BOT: &str = "/computers/e-1/bots/b-1";
    const NEW_BOT: &str = "/computers/e-1/bots/new";
    let mut web = State::new(Snapshot::default());
    let report = |web: &mut State, tab_id: &str, route: &str| {
        let tab_id = tab_id.parse::<TabId>().unwrap();
        let request_id = web.tab_requests.get(&tab_id).unwrap().clone();
        web.report_web_route(Some(&request_id), &tab_id, route, String::new(), false);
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
    let asked = "/computers/e-1/bots/b-1?settings=connectors";
    assert!(!web.report_web_route(request.as_ref(), &bot, asked, String::new(), false));
    let (stayed, effects) = web.settle();
    assert_eq!(stayed.active_route, BOT);
    assert!(
        effects.iter().any(
            |effect| matches!(effect, Effect::OpenSettings(section) if section == "connectors")
        )
    );

    // Signing in to a connector again is a dialog too.
    let connector = TabId::from_static("connector");
    web.open_tab(Some(connector), "/computers/e-1/connectors/conn-1", None);
    assert!(web.settle().0.dialog);
    assert_eq!(report(&mut web, "connector", "/").active_route, BOT);

    // One that was opened there stays.
    web.open_tab(Some(TabId::from_static("home")), "/", None);
    assert_eq!(report(&mut web, "home", "/").active_route, "/");
    web.close_tab(&TabId::from_static("home"));

    // The Bot made in New Bot is deleted again.
    web.open_tab(Some(TabId::from_static("bot:new")), NEW_BOT, None);
    report(&mut web, "bot:new", "/computers/e-1/bots/b-2");
    web.close_bot_pages(&BotId::from_static("b-2"));
    assert_eq!(web.settle().0.active_route, BOT);
}

#[test]
fn the_right_panel_follows_the_page_in_front() {
    const BOT: &str = "/computers/e-1/bots/b-1";
    const NEW_BOT: &str = "/computers/e-1/bots/new";
    const WORKSPACES: &str = "/payments/tasks";
    let mut web = State::new(Snapshot::default());
    let start_page = |web: &mut State| {
        web.transition(None, WebHostEvent::Demanded);
        web.transition(None, WebHostEvent::BridgeReady);
        web.settle();
    };
    let front = |web: &mut State| web.settle().0.right_panel;
    let report_route = |web: &mut State, tab_id: &str, route: &str| {
        let tab_id = tab_id.parse::<TabId>().unwrap();
        let request_id = web.tab_requests.get(&tab_id).unwrap().clone();
        web.report_web_route(Some(&request_id), &tab_id, route, String::new(), false);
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
    report_route(&mut web, "bot:new", "/computers/e-1/bots/b-2");
    assert_eq!(front(&mut web), closed);

    // The page of the tab turns into one without a panel.
    report_route(&mut web, "bot:new", WORKSPACES);
    assert_eq!(front(&mut web), BridgeRightPanel::None);
    report_route(&mut web, "bot:new", "/computers/e-1/bots/b-2");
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

#[test]
fn only_a_page_that_reports_a_task_list_can_find_in_it() {
    let mut web = State::new(Snapshot::default());
    web.transition(None, WebHostEvent::Demanded);
    web.transition(None, WebHostEvent::BridgeReady);
    web.open_tab(None, "/payments/tasks", None);
    // `Updates` has the address of a Task list, and no list to look in.
    assert!(!web.settle().0.find_in_view);
    assert!(!web.apply(Command::FindInView));

    assert!(web.apply(Command::FindInViewAvailable(true)));
    assert!(web.settle().0.find_in_view);
    assert!(web.apply(Command::FindInView));

    web.hide();
    assert!(!web.settle().0.find_in_view);
    assert!(!web.apply(Command::FindInView));
    web.open_tab(None, "/payments/tasks", None);
    assert!(web.settle().0.find_in_view);

    // The next Web process says it again.
    let at = std::time::Instant::now();
    web.transition(None, WebHostEvent::ProcessCrashed { at });
    web.settle();
    web.transition(None, WebHostEvent::BridgeReady);
    assert!(!web.settle().0.find_in_view);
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
    let mut web = State::new(Snapshot::default());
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

#[test]
fn a_stored_route_of_an_older_version_leaves_everything_as_it_was() {
    let mut web = State::new(Snapshot::default());
    let started = web.settle().0;
    let open = |route: &str| Command::Open {
        id: None,
        route: route.into(),
        title: None,
    };
    for old in [
        "/?bot=b-1&env=e-1",
        "/?workspaces=ws-1&task=PAY-1",
        "/?explainers=list",
    ] {
        assert!(!web.apply(open(old)), "{old}");
        assert_eq!(web.settle().0, started, "{old}");
    }

    // The same pages by their address come back.
    for route in [
        "/computers/e-1/bots/b-1?conversation=side_1",
        "/payments/tasks/PAY-1",
        "/explainers",
    ] {
        assert!(web.apply(open(route)), "{route}");
        assert_eq!(web.settle().0.active_route, route);
    }
}

#[test]
fn a_bot_is_closed_with_its_conversations_and_cards_and_no_other() {
    let mut web = State::new(Snapshot::default());
    for (tab, route) in [
        ("side", "/computers/e-1/bots/b-1?conversation=side_1"),
        ("card", "/computers/e-1/bots/b-1/tasks/t-1"),
        ("other", "/computers/e-1/bots/b-12"),
        ("new", "/computers/e-1/bots/new"),
    ] {
        web.open_tab(tab.parse().ok(), route, None);
    }
    web.close_bot_pages(&BotId::from_static("b-1"));
    let left: Vec<_> = web
        .settle()
        .0
        .open_tabs
        .into_iter()
        .map(|tab| tab.tab_id.to_string())
        .collect();
    assert_eq!(left, ["other", "new"]);
}

#[test]
fn a_page_behind_the_terminals_is_asked_to_send_what_it_keeps() {
    let asks = |web: &mut State| {
        web.settle();
        web.apply(Command::SendKeptMessages);
        let effects = web.settle().1;
        effects.iter().any(|it| matches!(it, Effect::Deliver(_)))
    };
    let mut web = State::new(Snapshot::default());
    web.transition(None, WebHostEvent::Demanded);
    web.transition(None, WebHostEvent::BridgeReady);
    web.apply(Command::Account {
        service_origin: String::new(),
        id: Some(AccountId::from_static("ada")),
    });
    assert!(!asks(&mut web), "nothing waits");
    web.apply(Command::KeptMessages(1));
    assert!(asks(&mut web));
}

#[test]
fn kept_messages_are_of_one_account_and_go_with_its_session() {
    let account = |id: Option<&'static str>| Command::Account {
        service_origin: String::new(),
        id: id.map(AccountId::from_static),
    };
    let mut web = State::new(Snapshot::default());
    assert!(!web.apply(Command::KeptMessages(1)), "nobody is signed in");

    web.apply(account(Some("ada")));
    web.apply(Command::KeptMessages(2));
    web.apply(Command::KeptMessages(2));
    let (snapshot, effects) = web.settle();
    assert_eq!(snapshot.kept_messages(), 2);
    assert!(matches!(effects.as_slice(), [Effect::Save]));

    // At the next start the count is there before the account is.
    let mut again = State::new(Snapshot {
        account_id: None,
        ..snapshot
    });
    assert_eq!(again.settle().0.kept_messages(), 0);
    again.apply(account(Some("ada")));
    assert_eq!(again.settle().0.kept_messages(), 2);

    web.apply(account(None));
    let (snapshot, effects) = web.settle();
    assert_eq!(snapshot.kept, None);
    assert!(matches!(effects.as_slice(), [Effect::Save]));
}
