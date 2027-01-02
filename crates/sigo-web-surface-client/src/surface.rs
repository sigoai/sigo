use crate::{
    Command, PageZoomLevel, Snapshot, WebHostEffect, WebHostEvent,
    appearance::{load_persisted_appearance, persist_appearance},
    kept_messages,
    state::{Effect, State},
};
use sigo_platform::worker::OwnedWorker;
use sigo_types::id::TabId;
use std::path::PathBuf;
use std::sync::{Arc, mpsc};
use tokio::sync::watch;

/// UI effects are posted to the native view. They must never wait for AppKit or call the owner.
pub trait SurfacePort: Send + Sync {
    fn deliver(&self, frame: String);
    fn picture_page(&self);
    fn zoom(&self, level: PageZoomLevel);
    fn open_settings(&self, section: String);
}

pub struct Outcome {
    pub snapshot: Snapshot,
    pub accepted: bool,
}

type HostCallback = Box<dyn FnOnce(WebHostEffect, u64) + Send>;

enum Request {
    Apply(Option<u64>, Command, Option<mpsc::SyncSender<Outcome>>),
    Host(Option<u64>, WebHostEvent, HostCallback),
}

/// How long a message to a Bot waits at most once its computer is back.
const SEND_KEPT_EVERY: std::time::Duration = std::time::Duration::from_secs(5);

#[derive(Clone)]
pub struct WebSurface {
    // The queue closes before the last worker handle joins the owner.
    queue: mpsc::SyncSender<Request>,
    snapshot: watch::Receiver<Snapshot>,
    _owner: OwnedWorker,
    appearance: OwnedWorker,
}

impl WebSurface {
    #[must_use]
    pub fn new(data_dir: PathBuf, initial: Snapshot, port: Arc<dyn SurfacePort>) -> Self {
        let saved = load_persisted_appearance(&data_dir);
        let initial = Snapshot {
            theme: saved.theme,
            density: saved.density,
            page_zoom: saved.page_zoom,
            kept: kept_messages::load(&data_dir),
            ..initial
        };
        let (tx, snapshot) = watch::channel(initial.clone());
        let (queue, requests) = mpsc::sync_channel(64);
        let owner = OwnedWorker::new("sigo-web-surface", 1);
        let appearance = OwnedWorker::new("sigo-appearance", 1);
        let mut state = State::new(initial);
        let disk = appearance.clone();
        // Synchronous NSH calls need their own worker even before the runtime starts.
        if let Err(error) = owner.try_submit(move || {
            for request in requests {
                let (accepted, reply, effect) = match request {
                    Request::Apply(generation, command, reply) => {
                        let current = generation.is_none_or(|value| value == state.generation());
                        (current && state.apply(command), reply, None)
                    }
                    Request::Host(generation, event, callback) => (
                        true,
                        None,
                        Some((state.transition(generation, event), callback)),
                    ),
                };
                let (snapshot, effects) = state.settle();
                tx.send_if_modified(|current| {
                    if *current == snapshot {
                        return false;
                    }
                    current.clone_from(&snapshot);
                    true
                });
                for effect in effects {
                    match effect {
                        Effect::Deliver(frame) => port.deliver(frame),
                        Effect::PicturePage => port.picture_page(),
                        Effect::Zoom(level) => port.zoom(level),
                        Effect::OpenSettings(section) => port.open_settings(section),
                        Effect::Save => {
                            let path = data_dir.clone();
                            let latest = tx.subscribe();
                            // A full queue already has a write that reads the latest snapshot.
                            if let Err(error) = disk.try_submit(move || {
                                let current = latest.borrow().clone();
                                persist_appearance(
                                    &path,
                                    current.theme.as_str(),
                                    current.density.as_str(),
                                    current.page_zoom,
                                );
                                kept_messages::save(&path, current.kept.as_ref());
                            }) && error.kind() != std::io::ErrorKind::WouldBlock
                            {
                                tracing::warn!(%error, "could not save the state of the Web surface");
                            }
                        }
                    }
                }
                if let Some((effect, callback)) = effect {
                    callback(effect, snapshot.host_generation);
                }
                if let Some(reply) = reply {
                    let _ = reply.send(Outcome { snapshot, accepted });
                }
            }
        }) {
            tracing::error!(%error, "could not start Web surface owner");
        }
        Self {
            queue,
            snapshot,
            _owner: owner,
            appearance,
        }
    }

    pub fn begin_workbench_navigation(&self) -> u64 {
        self.apply(Command::BeginNavigation)
            .snapshot
            .navigation_epoch
    }

    pub fn complete_workbench_navigation(&self, epoch: u64) {
        self.apply(Command::CompleteNavigation(epoch));
    }

    /// Invalidates in-flight focus requests from the previous generation (SIGO-1189).
    pub fn begin_focus_generation(&self) -> u64 {
        let outcome = self.apply(Command::BeginFocus);
        if outcome.accepted {
            outcome.snapshot.focus_generation
        } else {
            0
        }
    }

    /// Advances the focus generation and tells the page that native (Scratch or its Space chooser)
    /// now owns focus, so the page captures its selection/scroll state and suspends focus-restore
    /// timers (`SIGO-1191`).
    pub fn suspend_web_focus_for_native(&self) -> u64 {
        let token = self.begin_focus_generation();
        self.emit_web_focus_state(false, token);
        token
    }

    /// Pushes a page focus-ownership update with the native focus generation token.
    pub fn emit_web_focus_state(&self, page_focused: bool, generation: u64) {
        self.emit_web_focus_state_guarded(page_focused, generation);
    }

    pub fn emit_web_focus_state_guarded(&self, page_focused: bool, generation: u64) -> bool {
        self.apply(Command::FocusState {
            page_focused,
            generation,
        })
        .accepted
    }

    pub fn is_focus_generation_current(&self, token: u64) -> bool {
        token != 0 && self.snapshot().focus_generation == token
    }

    pub fn is_current_navigation(&self, epoch: u64) -> bool {
        self.snapshot().navigation_epoch == epoch
    }

    pub fn select_tab(&self, tab_id: &TabId) -> Snapshot {
        self.apply(Command::Select(tab_id.clone())).snapshot
    }

    pub fn close_tab_at(&self, tab_id: &TabId, epoch: Option<u64>) -> Snapshot {
        self.apply(Command::Close {
            id: tab_id.clone(),
            epoch,
        })
        .snapshot
    }

    pub fn open_explainer_peek(&self, route: &str, title: Option<String>) -> Snapshot {
        self.apply(Command::OpenPeek {
            route: route.into(),
            title,
        })
        .snapshot
    }

    pub fn pin_explainer_peek(&self) -> Snapshot {
        self.apply(Command::PinPeek).snapshot
    }

    pub fn close_explainer_peek(&self) -> Snapshot {
        self.apply(Command::ClosePeek).snapshot
    }

    #[must_use]
    pub fn snapshot(&self) -> Snapshot {
        self.snapshot.borrow().clone()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<Snapshot> {
        self.snapshot.clone()
    }

    #[must_use]
    pub fn appearance_worker(&self) -> OwnedWorker {
        self.appearance.clone()
    }

    /// AppKit never waits. A saturated or stopped owner rejects the event explicitly.
    fn submit(&self, request: Request) -> bool {
        if let Err(error) = self.queue.try_send(request) {
            tracing::warn!(%error, "Web surface command rejected");
            return false;
        }
        true
    }

    /// Keeps the time for the page while it has messages to send: a page behind the terminals gets a timer
    /// about once a minute. Ends with `shutdown`.
    pub fn keep_sending<Shutdown: Future<Output = ()>>(
        &self,
        shutdown: Shutdown,
    ) -> impl Future<Output = ()> + use<Shutdown> {
        let (surface, mut pages) = (self.clone(), self.subscribe());
        let sends = async move {
            while pages
                .wait_for(|page| page.kept_messages() > 0)
                .await
                .is_ok()
            {
                tokio::time::sleep(SEND_KEPT_EVERY).await;
                surface.post(Command::SendKeptMessages);
            }
        };
        async move {
            tokio::select! {
                () = shutdown => {}
                () = sends => {}
            }
        }
    }

    pub fn post(&self, command: Command) -> bool {
        self.submit(Request::Apply(None, command, None))
    }

    /// Synchronous bindings need the snapshot from this exact command. The worker never
    /// waits on the caller, performs disk IO, or waits for a WebKit callback.
    pub fn apply(&self, command: Command) -> Outcome {
        self.request(None, command)
    }

    pub(crate) fn apply_from(&self, generation: u64, command: Command) -> Outcome {
        self.request(Some(generation), command)
    }

    pub(crate) fn post_from(&self, generation: u64, command: Command) -> bool {
        self.submit(Request::Apply(Some(generation), command, None))
    }

    fn request(&self, generation: Option<u64>, command: Command) -> Outcome {
        let (reply, result) = mpsc::sync_channel(1);
        if self.submit(Request::Apply(generation, command, Some(reply)))
            && let Ok(outcome) = result.recv()
        {
            return outcome;
        }
        Outcome {
            snapshot: self.snapshot(),
            accepted: false,
        }
    }

    pub fn transition(
        &self,
        generation: Option<u64>,
        event: WebHostEvent,
        callback: impl FnOnce(WebHostEffect, u64) + Send + 'static,
    ) {
        self.submit(Request::Host(generation, event, Box::new(callback)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::PageZoom;

    struct View;
    impl SurfacePort for View {
        fn deliver(&self, _: String) {}
        fn picture_page(&self) {}
        fn zoom(&self, _: PageZoomLevel) {}
        fn open_settings(&self, _: String) {}
    }

    #[tokio::test]
    async fn zoom_does_not_wait_for_disk_and_the_last_write_wins() {
        let dir =
            std::env::temp_dir().join(format!("sigo-web-surface-zoom-{}", std::process::id()));
        let surface = WebSurface::new(dir.clone(), Snapshot::default(), Arc::new(View));
        let disk = surface.appearance_worker();
        let (resume, blocked) = mpsc::sync_channel(1);
        let (started, running) = tokio::sync::oneshot::channel();
        disk.try_submit(move || {
            let _ = started.send(());
            let _ = blocked.recv();
        })
        .unwrap();
        running.await.unwrap();
        surface.apply(Command::OpenPeek {
            route: "/?explainers=exp-1".into(),
            title: None,
        });
        assert!(surface.post(Command::Zoom(PageZoom::In)));
        assert!(surface.post(Command::Zoom(PageZoom::In)));
        let last = surface.apply(Command::Zoom(PageZoom::In));
        assert_eq!(last.snapshot.page_zoom.percent(), 130);
        assert!(!dir.join("appearance.json").exists());
        resume.send(()).unwrap();
        disk.run(|| ()).await.unwrap();
        assert_eq!(load_persisted_appearance(&dir).page_zoom.percent(), 130);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn the_number_of_kept_messages_is_there_at_the_next_start() {
        let dir = std::env::temp_dir().join(format!("sigo-web-kept-{}", std::process::id()));
        let signed_in = || Snapshot {
            account_id: Some("ada".parse().unwrap()),
            ..Snapshot::default()
        };
        let surface = WebSurface::new(dir.clone(), signed_in(), Arc::new(View));
        surface.apply(Command::KeptMessages(3));
        surface.appearance_worker().run(|| ()).await.unwrap();
        let again = WebSurface::new(dir.clone(), signed_in(), Arc::new(View));
        assert_eq!(again.snapshot().kept_messages(), 3);
        again.apply(Command::KeptMessages(0));
        again.appearance_worker().run(|| ()).await.unwrap();
        assert_eq!(kept_messages::load(&dir), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    struct Frames(tokio::sync::mpsc::UnboundedSender<String>);
    impl SurfacePort for Frames {
        fn deliver(&self, frame: String) {
            let _ = self.0.send(frame);
        }
        fn picture_page(&self) {}
        fn zoom(&self, _: PageZoomLevel) {}
        fn open_settings(&self, _: String) {}
    }

    #[tokio::test(start_paused = true)]
    async fn a_page_with_kept_messages_is_asked_again_and_again_until_they_are_sent() {
        let (frames, mut asked) = tokio::sync::mpsc::unbounded_channel();
        let signed_in = Snapshot {
            account_id: Some("ada".parse().unwrap()),
            ..Snapshot::default()
        };
        let dir = std::env::temp_dir().join(format!("sigo-web-asked-{}", std::process::id()));
        let surface = WebSurface::new(dir.clone(), signed_in, Arc::new(Frames(frames)));
        surface.transition(None, WebHostEvent::Demanded, |_, _| {});
        surface.transition(None, WebHostEvent::BridgeReady, |_, _| {});
        let asks = tokio::spawn(surface.keep_sending(std::future::pending()));
        surface.apply(Command::KeptMessages(1));
        let (first, second) = (asked.recv().await, asked.recv().await);
        assert!(first.is_some() && first == second);
        surface.apply(Command::KeptMessages(0));
        while asked.try_recv().is_ok() {}
        let quiet = tokio::time::timeout(SEND_KEPT_EVERY * 3, asked.recv()).await;
        assert!(quiet.is_err());
        asks.abort();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn navigation_and_native_focus_reject_stale_callbacks() {
        let surface = WebSurface::new(std::env::temp_dir(), Snapshot::default(), Arc::new(View));
        let epoch = surface.begin_workbench_navigation();
        let token = surface.begin_focus_generation();
        assert!(surface.is_current_navigation(epoch));
        assert!(surface.is_focus_generation_current(token));
        let newer = surface.suspend_web_focus_for_native();
        assert!(!surface.emit_web_focus_state_guarded(true, token));
        assert!(surface.emit_web_focus_state_guarded(true, newer));
        surface.begin_workbench_navigation();
        assert!(!surface.is_current_navigation(epoch));
    }

    #[test]
    fn events_from_a_retired_host_cannot_change_the_current_surface() {
        let surface = WebSurface::new(std::env::temp_dir(), Snapshot::default(), Arc::new(View));
        surface.transition(None, WebHostEvent::Demanded, |_, _| {});
        let previous = surface.apply(Command::BeginFocus).snapshot.host_generation;
        surface.transition(None, WebHostEvent::Replaced, |_, _| {});
        let result = surface.apply_from(previous, Command::Title("stale".into()));
        assert_ne!(result.snapshot.host_generation, previous);
        assert!(!result.accepted);
        assert_eq!(result.snapshot.active_title, "");
    }
}
