use super::*;

const fn ms(value: u64) -> Moment {
    Duration::from_millis(value)
}

const fn s(value: u64) -> Moment {
    Duration::from_secs(value)
}

fn ask(request: u32, wake: bool) -> Vec<Effect> {
    vec![Effect::AskForLink { request, wake }]
}

fn no_link(request: u32, why: NoLink) -> Event {
    Event::NoLink { request, why }
}

fn session(id: &str) -> Event {
    Event::SessionStarted {
        id: id.parse().unwrap(),
    }
}

fn renewal(id: &str, outcome: Renewal) -> Event {
    Event::Renewal {
        session: id.parse().unwrap(),
        outcome,
    }
}

fn renew(id: &str) -> Vec<Effect> {
    vec![Effect::Renew {
        session: id.parse().unwrap(),
    }]
}

fn opening() -> Machine {
    let (machine, effects) = Machine::open(false, true);
    assert_eq!(effects, ask(1, false));
    machine
}

/// A window with a page of session `a`, shown at one second.
fn ready() -> Machine {
    let mut machine = opening();
    machine.on(Event::Linked { request: 1 }, ms(500));
    machine.on(session("a"), ms(800));
    machine.on(Event::PageShown, s(1));
    assert_eq!(machine.state(s(1)), LivePreviewState::Ready);
    machine
}

#[test]
fn a_wait_gets_words_after_300_ms_and_is_slow_after_8_seconds() {
    let machine = opening();
    assert!(!machine.has_words(ms(299)));
    assert_eq!(machine.wake_at(ms(0)), Some(ms(300)));
    assert!(machine.has_words(ms(300)));
    assert_eq!(machine.wake_at(ms(300)), Some(s(8)));
    assert_eq!(machine.state(ms(7_999)), LivePreviewState::Opening);
    assert_eq!(machine.state(s(8)), LivePreviewState::Slow);
    assert_eq!(machine.wake_at(s(8)), None);
}

#[test]
fn a_slow_preview_opens_by_itself_or_is_asked_for_again() {
    let mut machine = opening();
    assert_eq!(machine.on(Event::TryAgain, s(9)), ask(2, false));
    assert_eq!(machine.state(s(9)), LivePreviewState::Opening);
    // The answer to the first request is late and no longer counts.
    assert_eq!(machine.on(no_link(1, NoLink::Gone), s(10)), []);
    assert_eq!(machine.state(s(10)), LivePreviewState::Opening);
    machine.on(Event::PageShown, s(20));
    assert_eq!(machine.state(s(20)), LivePreviewState::Ready);
}

#[test]
fn a_sleeping_preview_is_woken_whether_its_card_knew_it_or_not() {
    let (machine, effects) = Machine::open(true, true);
    assert_eq!(effects, ask(1, true));
    assert_eq!(machine.state(ms(0)), LivePreviewState::Waking);

    let mut machine = opening();
    assert_eq!(machine.on(no_link(1, NoLink::Asleep), s(1)), ask(2, true));
    assert_eq!(machine.state(s(1)), LivePreviewState::Waking);
    assert_eq!(machine.state(s(8)), LivePreviewState::Slow);
}

#[test]
fn a_computer_that_is_away_at_the_start_opens_the_preview_when_it_is_back() {
    let mut machine = opening();
    machine.on(Event::Connection { connected: false }, s(1));
    machine.on(no_link(1, NoLink::Offline), s(2));
    assert_eq!(machine.state(s(2)), LivePreviewState::OfflineAtOpen);
    assert_eq!(machine.on(Event::Tick, s(60)), []);

    let effects = machine.on(Event::Connection { connected: true }, s(100));
    assert_eq!(effects, ask(2, false));
    assert_eq!(machine.state(s(100)), LivePreviewState::Opening);
    assert_eq!(machine.state(s(107)), LivePreviewState::Opening);
}

#[test]
fn a_window_opened_while_the_computer_is_known_to_be_away_asks_once_it_is_back() {
    let (mut machine, _) = Machine::open(false, false);
    machine.on(no_link(1, NoLink::Offline), ms(10));
    assert_eq!(machine.state(ms(10)), LivePreviewState::OfflineAtOpen);
    assert_eq!(machine.wake_at(s(20)), None);
    assert_eq!(
        machine.on(Event::Connection { connected: true }, s(30)),
        ask(2, false)
    );
}

#[test]
fn a_lost_connection_keeps_the_page_and_says_so_after_10_seconds() {
    let mut machine = ready();
    machine.on(Event::Connection { connected: false }, s(20));
    assert_eq!(machine.state(ms(29_999)), LivePreviewState::Reconnecting);
    assert_eq!(machine.wake_at(s(20)), Some(s(30)));
    assert_eq!(machine.state(s(30)), LivePreviewState::Offline);

    // The page on screen is still good: it stays, and only its session is renewed.
    let effects = machine.on(Event::Connection { connected: true }, s(40));
    assert_eq!(effects, renew("a"));
    assert_eq!(machine.state(s(40)), LivePreviewState::Ready);
}

#[test]
fn a_page_that_failed_while_the_computer_was_away_is_loaded_again() {
    let mut machine = ready();
    machine.on(Event::Connection { connected: false }, s(20));
    machine.on(Event::Answered { status: 503 }, s(21));
    assert_eq!(machine.state(s(21)), LivePreviewState::Reconnecting);
    assert_eq!(
        machine.on(Event::Connection { connected: true }, s(25)),
        vec![Effect::LoadPage]
    );
    assert_eq!(machine.state(s(25)), LivePreviewState::Reconnecting);
    machine.on(Event::PageShown, s(26));
    assert_eq!(machine.state(s(26)), LivePreviewState::Ready);
}

#[test]
fn a_failed_load_is_repeated_while_the_computer_seems_connected() {
    for event in [Event::Unreachable, Event::Answered { status: 503 }] {
        let mut machine = ready();
        assert_eq!(machine.on(event.clone(), s(20)), []);
        assert_eq!(machine.state(s(20)), LivePreviewState::Reconnecting);
        assert_eq!(machine.wake_at(s(20)), Some(s(23)));
        assert_eq!(machine.on(Event::Tick, s(23)), vec![Effect::LoadPage]);
        machine.on(event, s(24));
        assert_eq!(machine.state(s(30)), LivePreviewState::Offline);
        assert_eq!(machine.on(Event::Reload, s(31)), vec![Effect::LoadPage]);
    }
}

#[test]
fn a_stopped_server_is_tried_again_until_the_page_is_back() {
    let mut machine = ready();
    machine.on(Event::Answered { status: 502 }, s(20));
    assert_eq!(machine.state(s(20)), LivePreviewState::ServerStopped);
    assert_eq!(machine.on(Event::Tick, s(23)), vec![Effect::LoadPage]);
    assert_eq!(machine.state(s(23)), LivePreviewState::ServerStopped);
    machine.on(Event::Answered { status: 502 }, s(24));
    assert_eq!(machine.on(Event::TryAgain, s(25)), vec![Effect::LoadPage]);
    machine.on(Event::PageShown, s(26));
    assert_eq!(machine.state(s(26)), LivePreviewState::Ready);
}

#[test]
fn a_stopped_server_on_a_computer_that_goes_away_says_that_the_computer_is_away() {
    let mut machine = ready();
    machine.on(Event::Answered { status: 502 }, s(20));
    machine.on(Event::Connection { connected: false }, s(21));
    assert_eq!(machine.state(s(21)), LivePreviewState::OfflineAtOpen);
    assert_eq!(
        machine.on(Event::Connection { connected: true }, s(40)),
        vec![Effect::LoadPage]
    );
}

#[test]
fn a_session_is_renewed_every_5_minutes_and_a_failure_is_repeated() {
    let mut machine = ready();
    let due = s(300) + ms(800);
    assert_eq!(machine.wake_at(s(1)), Some(due));
    assert_eq!(machine.on(Event::Tick, due), renew("a"));
    machine.on(renewal("a", Renewal::Failed), due);
    assert_eq!(machine.wake_at(due), Some(due + s(30)));
    assert_eq!(machine.on(Event::Tick, due + s(30)), renew("a"));
    machine.on(renewal("a", Renewal::Renewed), s(331));
    assert_eq!(machine.wake_at(s(331)), Some(s(631)));
    // After sleep there may be no time left, so it does not wait for the next turn.
    assert_eq!(machine.on(Event::Woke, s(400)), renew("a"));
}

#[test]
fn an_ended_session_is_replaced_and_the_old_answer_is_ignored() {
    let mut machine = ready();
    assert_eq!(
        machine.on(renewal("a", Renewal::Ended), s(301)),
        ask(2, false)
    );
    assert_eq!(machine.state(s(301)), LivePreviewState::Ready);
    machine.on(Event::Linked { request: 2 }, s(302));
    assert_eq!(machine.on(session("b"), s(302)), []);
    assert_eq!(machine.on(renewal("a", Renewal::Ended), s(303)), []);
    assert_eq!(machine.session().map(PreviewSessionId::as_str), Some("b"));
}

#[test]
fn a_page_without_a_session_gets_one_new_session_and_then_expires() {
    for status in [401, 403] {
        let mut machine = ready();
        assert_eq!(machine.on(Event::Answered { status }, s(20)), ask(2, false));
        machine.on(Event::Linked { request: 2 }, s(21));
        machine.on(session("b"), s(21));
        assert_eq!(machine.on(Event::Answered { status }, s(22)), []);
        assert_eq!(machine.state(s(22)), LivePreviewState::Expired);

        // `Reopen preview` starts over.
        assert_eq!(machine.on(Event::TryAgain, s(30)), ask(3, false));
        assert_eq!(machine.state(s(30)), LivePreviewState::Opening);
        machine.on(session("c"), s(31));
        machine.on(Event::PageShown, s(31));
        assert_eq!(machine.state(s(31)), LivePreviewState::Ready);
    }
}

#[test]
fn a_new_session_that_the_computer_was_too_far_away_to_start_is_asked_for_again() {
    let mut machine = ready();
    machine.on(Event::Answered { status: 401 }, s(20));
    machine.on(Event::Linked { request: 2 }, s(21));
    machine.on(Event::Unreachable, s(22));
    // Session `a` is gone, so its page is not loaded with it.
    assert_eq!(machine.on(Event::Tick, s(25)), ask(3, false));
}

#[test]
fn a_session_that_another_one_replaces_is_ended() {
    let mut machine = opening();
    machine.on(session("a"), s(1));
    assert_eq!(machine.on(Event::TryAgain, s(9)), ask(2, false));
    assert_eq!(
        machine.on(session("b"), s(10)),
        vec![Effect::End {
            session: "a".parse().unwrap()
        }]
    );
}

#[test]
fn a_computer_that_refuses_a_new_session_expires_the_preview() {
    let mut machine = ready();
    machine.on(renewal("a", Renewal::Ended), s(301));
    machine.on(no_link(2, NoLink::Refused), s(302));
    assert_eq!(machine.state(s(302)), LivePreviewState::Expired);
    assert_eq!(machine.wake_at(s(302)), None);
    // Neither a reconnection nor sleep opens it behind the person's back.
    machine.on(Event::Connection { connected: false }, s(303));
    assert_eq!(
        machine.on(Event::Connection { connected: true }, s(304)),
        []
    );
    assert_eq!(machine.state(s(304)), LivePreviewState::Expired);
}

#[test]
fn an_older_computer_gets_a_new_session_only_when_a_page_needs_one() {
    let mut machine = ready();
    machine.on(Event::Tick, s(301));
    machine.on(renewal("a", Renewal::Unsupported), s(301));
    assert_eq!(machine.wake_at(s(301)), None);
    assert_eq!(machine.on(Event::Woke, s(900)), []);
    assert_eq!(machine.state(s(1_000)), LivePreviewState::Ready);
    assert_eq!(
        machine.on(Event::Answered { status: 401 }, s(1_001)),
        ask(2, false)
    );
    assert_eq!(machine.state(s(1_001)), LivePreviewState::Ready);
}

#[test]
fn a_result_that_is_gone_ends_the_preview_for_good() {
    let mut machine = opening();
    machine.on(no_link(1, NoLink::Gone), s(1));
    assert_eq!(machine.state(s(1)), LivePreviewState::Unavailable);
    assert_eq!(machine.on(Event::TryAgain, s(2)), []);
    assert_eq!(machine.on(Event::Reload, s(2)), []);
    assert_eq!(machine.wake_at(s(2)), None);

    let mut machine = ready();
    machine.on(Event::Answered { status: 404 }, s(20));
    assert_eq!(machine.state(s(20)), LivePreviewState::Unavailable);
}

#[test]
fn a_failure_that_may_pass_is_asked_again_by_itself() {
    let mut machine = opening();
    machine.on(no_link(1, NoLink::Failed), s(1));
    assert_eq!(machine.state(s(1)), LivePreviewState::Opening);
    assert_eq!(machine.on(Event::Tick, s(4)), ask(2, false));
}

#[test]
fn reload_loads_the_page_that_is_shown() {
    assert_eq!(ready().on(Event::Reload, s(5)), vec![Effect::Reload]);
}

#[test]
fn the_page_that_is_still_open_is_never_called_offline_because_a_new_session_failed() {
    let mut machine = ready();
    machine.on(renewal("a", Renewal::Ended), s(301));
    machine.on(no_link(2, NoLink::Failed), s(302));
    assert_eq!(machine.state(s(302)), LivePreviewState::Ready);
    assert_eq!(machine.on(Event::Tick, s(305)), ask(3, false));
}
