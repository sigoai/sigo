use crate::{
    Command, PageZoomLevel, Snapshot, WebHostEffect, WebHostEvent,
    appearance::{load_persisted_appearance, persist_appearance},
    place_pages::{PlacePagesStore, workspace_of_route},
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
            ..initial
        };
        let place_pages = PlacePagesStore::load(&data_dir);
        let initial = Snapshot {
            place_pages: place_pages.pages(&initial.service_origin, initial.account_id.as_ref()),
            ..initial
        };
        let mut state = State::new(initial, place_pages.clone());
        let (initial, _) = state.settle();
        let (tx, snapshot) = watch::channel(initial);
        let (to_save, saved_pages) = watch::channel(place_pages);
        let (queue, requests) = mpsc::sync_channel(64);
        let owner = OwnedWorker::new("sigo-web-surface", 1);
        let appearance = OwnedWorker::new("sigo-appearance", 1);
        let disk = appearance.clone();
        let pages_disk = OwnedWorker::new("sigo-place-pages", 1);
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
                        Effect::SavePlacePages(pages) => {
                            to_save.send_replace(pages);
                            let (path, latest) = (data_dir.clone(), saved_pages.clone());
                            // A full queue already has a write that reads the latest pages.
                            if let Err(error) = pages_disk.try_submit(move || {
                                let pages = latest.borrow().clone();
                                if let Err(error) = pages.save(&path) {
                                    tracing::warn!(%error, "could not save the page of each Place");
                                }
                            }) && error.kind() != std::io::ErrorKind::WouldBlock
                            {
                                tracing::warn!(%error, "could not save the page of each Place");
                            }
                        }
                        Effect::SaveAppearance => {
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
                            }) && error.kind() != std::io::ErrorKind::WouldBlock
                            {
                                tracing::warn!(%error, "could not save Web appearance");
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

    /// Calls `changed` each time the page may have changed the list of Workspaces: it makes, renames
    /// and leaves them. Ends with the surface.
    pub fn follow_workspaces<F: Fn()>(&self, changed: F) -> impl Future<Output = ()> + use<F> {
        let shown = |snapshot: &Snapshot| workspace_of_route(&snapshot.active_route);
        let mut snapshots = self.subscribe();
        let mut last = shown(&snapshots.borrow_and_update());
        async move {
            while snapshots.changed().await.is_ok() {
                let next = shown(&snapshots.borrow_and_update());
                if next != last {
                    changed();
                    last = next;
                }
            }
        }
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
    use std::task::{Context, Waker};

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

    #[test]
    fn the_workspaces_are_read_again_only_where_the_page_can_have_changed_them() {
        let surface = WebSurface::new(std::env::temp_dir(), Snapshot::default(), Arc::new(View));
        let calls = std::cell::Cell::new(0);
        let mut follower = std::pin::pin!(surface.follow_workspaces(|| calls.set(calls.get() + 1)));
        let mut calls_after = |route: &str| {
            surface.apply(Command::Open {
                id: None,
                route: route.into(),
                title: None,
            });
            let mut context = Context::from_waker(Waker::noop());
            assert!(follower.as_mut().poll(&mut context).is_pending());
            calls.get()
        };
        assert_eq!(calls_after("/?bot=iris&env=mac"), 0);
        assert_eq!(calls_after("/?workspaces=pay"), 1);
        assert_eq!(calls_after("/?workspaces=pay&task=PAY-1"), 1);
        assert_eq!(calls_after("/?workspaces=pay&workspaceSettings=general"), 2);
        assert_eq!(calls_after("/?workspaces=pay"), 3);
        assert_eq!(calls_after("/?bot=iris&env=mac"), 4);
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
