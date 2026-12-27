use crate::LivePreviewState;
use std::sync::Mutex;
use std::time::Duration;

use super::*;
use crate::PreviewHost;
use tokio::runtime::Runtime;

type Answer<T> = Arc<Mutex<T>>;

/// Answers for one computer, and a record of what was asked.
#[derive(Clone)]
struct FakePort {
    connected: Arc<watch::Sender<bool>>,
    log: Arc<watch::Sender<Vec<String>>>,
    link: Answer<Result<PreviewLink, NoLink>>,
    events: Answer<Option<ViewEvents>>,
}

impl FakePort {
    fn note(&self, line: String) {
        self.log.send_modify(|log| log.push(line));
    }
}

impl PreviewPort for FakePort {
    fn computer_name(&self, environment_id: &EnvironmentId) -> String {
        format!("Name of {environment_id}")
    }

    fn connection(&self, _environment_id: &EnvironmentId) -> watch::Receiver<bool> {
        self.connected.subscribe()
    }

    fn ask(
        &self,
        request: &PreviewRequest,
        wake: bool,
    ) -> BoxFuture<'static, Result<PreviewLink, NoLink>> {
        self.note(format!("ask {} {wake}", request.attempt_id));
        Box::pin(std::future::ready(self.link.lock().unwrap().clone()))
    }

    fn renew(
        &self,
        _environment_id: &EnvironmentId,
        session: &PreviewSessionId,
    ) -> BoxFuture<'static, Renewal> {
        self.note(format!("renew {session}"));
        Box::pin(std::future::ready(Renewal::Renewed))
    }

    fn end(
        &self,
        environment_id: &EnvironmentId,
        session: &PreviewSessionId,
    ) -> BoxFuture<'static, ()> {
        self.note(format!("end {environment_id} {session}"));
        Box::pin(std::future::ready(()))
    }

    fn view(&self, _id: &PreviewWindowId, command: ViewCommand, events: &ViewEvents) {
        *self.events.lock().unwrap() = Some(ViewEvents::clone(events));
        let name = match command {
            ViewCommand::Enter(_) => "enter",
            ViewCommand::LoadPage => "load",
            ViewCommand::Reload => "reload",
            ViewCommand::Back => "back",
            ViewCommand::Forward => "forward",
            ViewCommand::Close => "close",
        };
        self.note(format!("view {name}"));
    }

    fn open_in_browser(&self, url: &str) {
        self.note(format!("browser {url}"));
    }
}

struct Fixture {
    controller: LivePreviewController,
    port: FakePort,
    runtime: Runtime,
}

const GRANT: &str = "tok_secret_once";

impl Fixture {
    fn new() -> Self {
        let url = format!("http://127.0.0.1:4321/preview/redeem?grant={GRANT}");
        let port = FakePort {
            connected: Arc::new(watch::Sender::new(true)),
            log: Arc::new(watch::Sender::new(Vec::new())),
            link: Arc::new(Mutex::new(Ok(PreviewLink {
                entry: PreviewEntry::check(&url, &PreviewHost::ThisComputer).unwrap(),
                terminal: Some(LivePreviewTerminal {
                    core_id: "core".parse().unwrap(),
                    terminal_id: "t1".parse().unwrap(),
                }),
            }))),
            events: Arc::default(),
        };
        let runtime = Runtime::new().unwrap();
        Self {
            controller: {
                let handle = runtime.handle().clone();
                let (controller, owner) = LivePreviewController::new(
                    port.clone(),
                    move |future| {
                        drop(handle.spawn(future));
                    },
                    CancellationToken::new(),
                );
                drop(runtime.spawn(owner));
                controller
            },
            port,
            runtime,
        }
    }

    fn open(&self, environment_id: &str, attempt_id: &str) {
        self.controller.open(PreviewRequest {
            environment_id: environment_id.parse().unwrap(),
            bot_id: "bot".parse().unwrap(),
            attempt_id: attempt_id.parse().unwrap(),
            title: "Safari pay click".into(),
            bot: "Sentry on-call".into(),
            wake: false,
        });
    }

    fn open_page(&self, environment_id: &str, attempt_id: &str) {
        self.open(environment_id, attempt_id);
        self.wait_for_log("view enter");
        self.tell(ViewEvent::SessionStarted {
            id: "session-a".parse().unwrap(),
        });
        self.tell(ViewEvent::PageShown);
        self.wait_for(|windows| {
            windows
                .last()
                .is_some_and(|w| w.state == LivePreviewState::Ready)
        });
    }

    fn tell(&self, event: ViewEvent) {
        let events = self.port.events.lock().unwrap().clone().unwrap();
        events(event);
    }

    fn wait_for(&self, what: impl Fn(&[LivePreviewWindow]) -> bool) {
        let mut snapshot = self.controller.subscribe();
        self.runtime.handle().block_on(async {
            let found = snapshot.wait_for(|snapshot| what(&snapshot.windows));
            let result = tokio::time::timeout(Duration::from_secs(10), found).await;
            assert!(matches!(result, Ok(Ok(_))), "the windows never changed so");
        });
    }

    fn wait_for_log(&self, line: &str) {
        let mut log = self.port.log.subscribe();
        self.runtime.handle().block_on(async {
            let found = log.wait_for(|log| log.iter().any(|entry| entry == line));
            let result = tokio::time::timeout(Duration::from_secs(10), found).await;
            assert!(matches!(result, Ok(Ok(_))), "never happened: {line}");
        });
    }

    fn windows(&self) -> Vec<LivePreviewWindow> {
        self.controller.snapshot().windows
    }

    fn count(&self, start: &str) -> usize {
        let log = self.port.log.borrow();
        log.iter().filter(|line| line.starts_with(start)).count()
    }
}

#[test]
fn a_preview_has_one_window_and_opening_it_again_brings_it_forward() {
    let fixture = Fixture::new();
    fixture.open_page("env", "attempt-1");
    fixture.open("env", "attempt-1");
    fixture.open("env", "attempt-2");
    fixture.wait_for(|windows| windows.len() == 2);
    let windows = fixture.windows();
    assert_eq!((windows[0].focus_request, windows[1].focus_request), (1, 0));
    assert_ne!(windows[0].id, windows[1].id);
    assert_eq!(windows[0].title, "Safari pay click");
    assert_eq!(windows[0].computer, "Name of env");
    assert_eq!(windows[0].bot, "Sentry on-call");
    assert_eq!(fixture.count("ask attempt-1"), 1);
}

#[test]
fn closing_a_window_ends_its_session() {
    let fixture = Fixture::new();
    fixture.open_page("env", "attempt-1");
    let id = fixture.windows()[0].id.clone();
    fixture.controller.close(&id);
    fixture.wait_for(<[_]>::is_empty);
    assert_eq!(fixture.windows(), []);
    fixture.wait_for_log("view close");
    fixture.wait_for_log("end env session-a");
    // It is closed for good: the same preview gets a new window.
    fixture.open("env", "attempt-1");
    fixture.wait_for(|windows| windows.len() == 1);
    assert_ne!(fixture.windows()[0].id, id);
}

#[test]
fn a_window_without_a_session_has_nothing_to_end() {
    let fixture = Fixture::new();
    *fixture.port.link.lock().unwrap() = Err(NoLink::Gone);
    fixture.open("env", "attempt-1");
    fixture.wait_for(|windows| {
        windows
            .first()
            .is_some_and(|window| window.state == LivePreviewState::Unavailable)
    });
    fixture.controller.close(&fixture.windows()[0].id);
    fixture.wait_for_log("view close");
    assert_eq!(fixture.count("end"), 0);
}

#[test]
fn a_new_account_closes_only_the_previews_of_other_computers() {
    let fixture = Fixture::new();
    fixture.open("here", "attempt-1");
    fixture.open("there", "attempt-2");
    // Both must be open first: one window is also what the first open alone looks like.
    fixture.wait_for(|windows| windows.len() == 2);
    fixture.controller.close_remote(|id| id.as_str() == "here");
    fixture.wait_for(|windows| windows.len() == 1);
    let computers: Vec<_> = fixture.windows().into_iter().map(|w| w.computer).collect();
    assert_eq!(computers, ["Name of here"]);
}

#[test]
fn a_reconnection_renews_the_session_and_keeps_the_page() {
    let fixture = Fixture::new();
    fixture.open_page("env", "attempt-1");
    fixture.port.connected.send_replace(false);
    fixture.wait_for(|windows| windows[0].state == LivePreviewState::Reconnecting);
    fixture.port.connected.send_replace(true);
    fixture.wait_for(|windows| windows[0].state == LivePreviewState::Ready);
    fixture.wait_for_log("renew session-a");
    assert_eq!(fixture.count("view load") + fixture.count("view reload"), 0);
}

#[test]
fn the_window_knows_its_terminal_bot_and_history() {
    let fixture = Fixture::new();
    fixture.open_page("env", "attempt-1");
    fixture.tell(ViewEvent::History {
        back: true,
        forward: false,
    });
    fixture
        .wait_for(|windows| windows[0].history.can_go_back && !windows[0].history.can_go_forward);
    let window = fixture.windows().remove(0);
    assert!(window.has_terminal);
    let (environment_id, terminal) = fixture.controller.terminal(&window.id).unwrap();
    assert_eq!(
        (environment_id.as_str(), terminal.terminal_id.as_str()),
        ("env", "t1")
    );
    assert_eq!(
        fixture.controller.bot(&window.id),
        Some((EnvironmentId::from_static("env"), BotId::from_static("bot")))
    );
    fixture.controller.go_back(&window.id);
    fixture.wait_for_log("view back");
    fixture.tell(ViewEvent::OpenInBrowser {
        url: "https://example.test/".into(),
    });
    fixture.wait_for_log("browser https://example.test/");
}

#[test]
fn what_the_window_shows_holds_no_address_session_or_grant() {
    let fixture = Fixture::new();
    fixture.open_page("env", "attempt-1");
    let shown = format!("{:?}", fixture.controller.snapshot());
    for secret in [GRANT, "session-a", "127.0.0.1", "/preview/"] {
        assert!(!shown.contains(secret), "{shown}");
    }
}
