use crate::{
    Command, PageZoomLevel, Snapshot, WebHostEffect, WebHostEvent,
    appearance::{load_persisted_appearance, persist_appearance},
    state::{Effect, State},
};
use sigo_platform::worker::OwnedWorker;
use std::path::PathBuf;
use std::sync::{Arc, mpsc};
use tokio::sync::watch;

/// UI effects are posted to the native view. They must never wait for AppKit or call the owner.
pub trait SurfacePort: Send + Sync {
    fn deliver(&self, frame: String);
    fn picture_page(&self);
    fn zoom(&self, level: PageZoomLevel);
}

pub struct Outcome {
    pub snapshot: Snapshot,
    pub accepted: bool,
}

type HostCallback = Box<dyn FnOnce(WebHostEffect, u64) + Send>;

enum Request {
    Apply(Command, Option<mpsc::SyncSender<Outcome>>),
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
                    Request::Apply(command, reply) => (state.apply(command), reply, None),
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

    pub fn post(&self, command: Command) -> bool {
        self.submit(Request::Apply(command, None))
    }

    /// Synchronous bindings need the snapshot from this exact command. The worker never
    /// waits on the caller, performs disk IO, or waits for a WebKit callback.
    pub fn apply(&self, command: Command) -> Outcome {
        let (reply, result) = mpsc::sync_channel(1);
        if self.submit(Request::Apply(command, Some(reply)))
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
