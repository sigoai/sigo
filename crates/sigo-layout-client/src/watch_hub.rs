//! One `WatchLayout` stream for every core of one Computer (SIGO-1214).
//!
//! The Host leaves out a core it cannot reach when the stream opens and never adds it later, so the
//! hub opens a new stream whenever the set of cores changes. It keeps the last layout of a core
//! that is no longer watched.

use sigo_types::id::{CoreId, LayoutIntentId, SpaceId};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::time::Duration;

use sigo_layout_machine::{LayoutIntent, VersionedLayoutDocument};
use sigo_types::BoxFuture;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::port::{LayoutTransportPort, LayoutWatchStreamPort};
use crate::types::{
    LayoutClientError, LayoutEditResult, LayoutReadResult, LayoutTopicCursor, LayoutWatchFrame,
    SpaceRepositoryInfo,
};

/// The last layout the Host sent for one core.
#[derive(Clone, Debug, PartialEq)]
pub struct CoreLayout {
    pub core_id: CoreId,
    pub document: VersionedLayoutDocument,
    pub places: BTreeMap<SpaceId, String>,
    pub home: Option<String>,
    pub pending_repositories: Vec<SpaceId>,
    pub repositories: BTreeMap<SpaceId, SpaceRepositoryInfo>,
}

/// Last known layouts of one Computer, by core.
pub type CoreLayouts = BTreeMap<CoreId, Arc<CoreLayout>>;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct WatchedCores {
    /// Cores the Computer lists.
    listed: BTreeSet<CoreId>,
    /// Cores a layout client follows, one entry for each client.
    followed: Vec<CoreId>,
}

impl WatchedCores {
    fn ids(&self) -> BTreeSet<CoreId> {
        self.listed.iter().chain(&self.followed).cloned().collect()
    }

    /// Whether a stream opened for `self` can miss a core of `next`. A followed core that is
    /// listed again was unreachable, so the Host left it out.
    fn needs_new_stream(&self, next: &Self) -> bool {
        self.listed != next.listed || self.ids() != next.ids()
    }
}

struct HubInner {
    transport: Arc<dyn LayoutTransportPort>,
    retry_delay: Duration,
    cores: watch::Sender<WatchedCores>,
    layouts: watch::Sender<CoreLayouts>,
    tracker: TaskTracker,
    shutdown: CancellationToken,
}

/// Owner of the only `WatchLayout` stream of one Computer.
#[derive(Clone)]
pub struct LayoutWatchHub {
    inner: Arc<HubInner>,
}

impl LayoutWatchHub {
    /// Starts the hub on the current Tokio runtime. It opens no stream until it has a core.
    #[must_use]
    pub fn start(transport: Arc<dyn LayoutTransportPort>, retry_delay: Duration) -> Self {
        let hub = Self {
            inner: Arc::new(HubInner {
                transport,
                retry_delay,
                cores: watch::Sender::new(WatchedCores::default()),
                layouts: watch::Sender::new(CoreLayouts::new()),
                tracker: TaskTracker::new(),
                shutdown: CancellationToken::new(),
            }),
        };
        let runner = hub.clone();
        drop(hub.inner.tracker.spawn(async move {
            tokio::select! {
                () = runner.inner.shutdown.cancelled() => {}
                () = runner.run() => {}
            }
        }));
        hub
    }

    /// Replaces the cores the Computer lists.
    pub fn set_cores(&self, core_ids: BTreeSet<CoreId>) {
        self.inner.cores.send_if_modified(|cores| {
            let changed = cores.listed != core_ids;
            cores.listed = core_ids;
            changed
        });
    }

    /// Follows the last known layout of every core.
    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<CoreLayouts> {
        self.inner.layouts.subscribe()
    }

    /// A transport whose `watch_layout` is served from this hub's stream.
    #[must_use]
    pub fn transport(&self) -> Arc<dyn LayoutTransportPort> {
        Arc::new(HubTransport { hub: self.clone() })
    }

    /// Resolves when the hub is shut down.
    pub async fn closed(&self) {
        self.inner.shutdown.cancelled().await;
    }

    /// Closes the stream and waits until it is released.
    pub async fn shutdown(&self) {
        self.inner.shutdown.cancel();
        self.inner.tracker.close();
        self.inner.tracker.wait().await;
    }

    async fn run(&self) {
        let mut cores = self.inner.cores.subscribe();
        loop {
            let watched = cores.borrow_and_update().clone();
            let ids = watched.ids();
            if ids.is_empty() {
                if cores.changed().await.is_err() {
                    return;
                }
                continue;
            }
            let set_changed = async {
                loop {
                    if cores.changed().await.is_err()
                        || watched.needs_new_stream(&cores.borrow_and_update())
                    {
                        return;
                    }
                }
            };
            tokio::select! {
                () = set_changed => {}
                () = async {
                    self.follow(ids.into_iter().collect()).await;
                    tokio::time::sleep(self.inner.retry_delay).await;
                } => {}
            }
        }
    }

    /// Follows one stream until it ends. No cursor is sent, so the Host sends every layout whole.
    async fn follow(&self, core_ids: Vec<CoreId>) {
        let mut stream = match self.inner.transport.watch_layout(core_ids, None).await {
            Ok(stream) => OpenStream(stream),
            Err(error) => {
                tracing::debug!(%error, "WatchLayout deferred");
                return;
            }
        };
        loop {
            match stream.0.next_frame().await {
                Ok(Some(frame)) if frame.patch_json.is_some() => {
                    tracing::warn!("WatchLayout sent a patch without a cursor; reading again");
                    return;
                }
                Ok(Some(frame)) => self.keep(frame),
                Ok(None) => return,
                Err(error) => {
                    tracing::debug!(%error, "WatchLayout ended");
                    return;
                }
            }
        }
    }

    fn keep(&self, frame: LayoutWatchFrame) {
        let (Some(document), Some(core_id)) = (frame.document, frame.core_id) else {
            return;
        };
        self.inner.layouts.send_if_modified(|layouts| {
            let known = layouts.get(&core_id);
            let next = CoreLayout {
                home: frame
                    .home
                    .or_else(|| known.and_then(|layout| layout.home.clone())),
                core_id: core_id.clone(),
                document,
                places: frame.places,
                pending_repositories: frame.pending_repositories,
                repositories: frame.repositories,
            };
            if known.is_some_and(|layout| **layout == next) {
                return false;
            }
            layouts.insert(core_id, Arc::new(next));
            true
        });
    }
}

/// Releases the Host's side of a stream when the hub stops reading it for any reason.
struct OpenStream(Box<dyn LayoutWatchStreamPort>);

impl Drop for OpenStream {
    fn drop(&mut self) {
        self.0.cancel();
    }
}

struct HubTransport {
    hub: LayoutWatchHub,
}

impl LayoutTransportPort for HubTransport {
    fn read_layout<'a>(
        &'a self,
        core_id: &'a CoreId,
    ) -> BoxFuture<'a, Result<LayoutReadResult, LayoutClientError>> {
        self.hub.inner.transport.read_layout(core_id)
    }

    fn read_create_placement<'a>(
        &'a self,
        core_id: &'a CoreId,
        operation_id: &'a LayoutIntentId,
    ) -> BoxFuture<'a, Result<LayoutReadResult, LayoutClientError>> {
        self.hub
            .inner
            .transport
            .read_create_placement(core_id, operation_id)
    }

    fn edit_layout<'a>(
        &'a self,
        core_id: &'a CoreId,
        version: u64,
        intent: LayoutIntent,
    ) -> BoxFuture<'a, Result<LayoutEditResult, LayoutClientError>> {
        self.hub
            .inner
            .transport
            .edit_layout(core_id, version, intent)
    }

    fn watch_layout(
        &self,
        core_ids: Vec<CoreId>,
        _resume_cursor: Option<LayoutTopicCursor>,
    ) -> BoxFuture<'_, Result<Box<dyn LayoutWatchStreamPort>, LayoutClientError>> {
        Box::pin(async move {
            if self.hub.inner.shutdown.is_cancelled() {
                return Err(LayoutClientError::Closed);
            }
            self.hub.inner.cores.send_modify(|cores| {
                cores.followed.extend(core_ids.iter().cloned());
            });
            let stream: Box<dyn LayoutWatchStreamPort> = Box::new(HubStream {
                layouts: self.hub.subscribe(),
                hub: self.hub.clone(),
                core_ids,
                sent: CoreLayouts::new(),
            });
            Ok(stream)
        })
    }
}

struct HubStream {
    hub: LayoutWatchHub,
    layouts: watch::Receiver<CoreLayouts>,
    core_ids: Vec<CoreId>,
    sent: CoreLayouts,
}

impl HubStream {
    fn next_unsent(&mut self) -> Option<Arc<CoreLayout>> {
        let layouts = self.layouts.borrow_and_update();
        let next = self
            .core_ids
            .iter()
            .filter_map(|id| layouts.get(id))
            .find(|layout| {
                !self
                    .sent
                    .get(&layout.core_id)
                    .is_some_and(|sent| Arc::ptr_eq(sent, layout))
            })
            .cloned()?;
        drop(layouts);
        self.sent.insert(next.core_id.clone(), Arc::clone(&next));
        Some(next)
    }
}

impl LayoutWatchStreamPort for HubStream {
    fn next_frame(&mut self) -> BoxFuture<'_, Result<Option<LayoutWatchFrame>, LayoutClientError>> {
        Box::pin(async move {
            loop {
                if let Some(layout) = self.next_unsent() {
                    return Ok(Some(LayoutWatchFrame {
                        core_id: Some(layout.core_id.clone()),
                        document: Some(layout.document.clone()),
                        places: layout.places.clone(),
                        home: layout.home.clone(),
                        pending_repositories: layout.pending_repositories.clone(),
                        repositories: layout.repositories.clone(),
                        cursor: None,
                        caught_up: false,
                        patch_json: None,
                    }));
                }
                tokio::select! {
                    () = self.hub.inner.shutdown.cancelled() => return Ok(None),
                    changed = self.layouts.changed() => {
                        if changed.is_err() {
                            return Ok(None);
                        }
                    }
                }
            }
        })
    }

    fn cancel(&self) {}
}

impl Drop for HubStream {
    fn drop(&mut self) {
        self.hub.inner.cores.send_modify(|cores| {
            for id in &self.core_ids {
                if let Some(index) = cores.followed.iter().position(|followed| followed == id) {
                    cores.followed.swap_remove(index);
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use serde_json::json;
    use tokio::sync::mpsc;
    use tokio::time::timeout;

    use super::*;
    use crate::{LayoutClient, LayoutClientConfig};

    const WAIT: Duration = Duration::from_secs(5);

    fn document(space_id: &str) -> VersionedLayoutDocument {
        let raw = json!({ "version": 1, "spaces": [{ "id": space_id, "tabs": [] }] });
        VersionedLayoutDocument::from_value(1, Some(raw)).unwrap()
    }

    fn frame(core_id: &str, space_id: &str) -> LayoutWatchFrame {
        LayoutWatchFrame {
            core_id: Some(core_id.parse().unwrap()),
            document: Some(document(space_id)),
            places: BTreeMap::new(),
            home: None,
            pending_repositories: Vec::new(),
            repositories: BTreeMap::new(),
            cursor: None,
            caught_up: false,
            patch_json: None,
        }
    }

    /// One stream the hub opened: the cores it asked for, its input, and whether it was released.
    struct Opened {
        core_ids: Vec<CoreId>,
        frames: mpsc::UnboundedSender<LayoutWatchFrame>,
        released: CancellationToken,
    }

    struct FakeStream {
        frames: mpsc::UnboundedReceiver<LayoutWatchFrame>,
        released: CancellationToken,
    }

    impl LayoutWatchStreamPort for FakeStream {
        fn next_frame(
            &mut self,
        ) -> BoxFuture<'_, Result<Option<LayoutWatchFrame>, LayoutClientError>> {
            Box::pin(async move { Ok(self.frames.recv().await) })
        }

        fn cancel(&self) {
            self.released.cancel();
        }
    }

    struct FakeHost {
        opened: mpsc::UnboundedSender<Opened>,
        live: Mutex<Vec<CancellationToken>>,
    }

    impl LayoutTransportPort for FakeHost {
        fn read_layout<'a>(
            &'a self,
            _core_id: &'a CoreId,
        ) -> BoxFuture<'a, Result<LayoutReadResult, LayoutClientError>> {
            Box::pin(async move {
                Ok(LayoutReadResult {
                    verified_create_placement: None,
                    document: VersionedLayoutDocument::empty(0),
                    places: BTreeMap::new(),
                    home: None,
                    pending_repositories: Vec::new(),
                    repositories: BTreeMap::new(),
                })
            })
        }

        fn edit_layout<'a>(
            &'a self,
            _core_id: &'a CoreId,
            _version: u64,
            _intent: LayoutIntent,
        ) -> BoxFuture<'a, Result<LayoutEditResult, LayoutClientError>> {
            Box::pin(async move { Err(LayoutClientError::Closed) })
        }

        fn watch_layout(
            &self,
            core_ids: Vec<CoreId>,
            resume_cursor: Option<LayoutTopicCursor>,
        ) -> BoxFuture<'_, Result<Box<dyn LayoutWatchStreamPort>, LayoutClientError>> {
            Box::pin(async move {
                assert_eq!(resume_cursor, None);
                let released = CancellationToken::new();
                {
                    let mut live = self.live.lock().unwrap();
                    live.retain(|stream| !stream.is_cancelled());
                    assert_eq!(live.len(), 0, "a second WatchLayout is open");
                    live.push(released.clone());
                }
                let (frames, rx) = mpsc::unbounded_channel();
                let _ = self.opened.send(Opened {
                    core_ids,
                    frames,
                    released: released.clone(),
                });
                let stream: Box<dyn LayoutWatchStreamPort> = Box::new(FakeStream {
                    frames: rx,
                    released,
                });
                Ok(stream)
            })
        }
    }

    fn start() -> (LayoutWatchHub, mpsc::UnboundedReceiver<Opened>) {
        let (opened, streams) = mpsc::unbounded_channel();
        let host = FakeHost {
            opened,
            live: Mutex::default(),
        };
        (
            LayoutWatchHub::start(Arc::new(host), Duration::from_millis(1)),
            streams,
        )
    }

    async fn next(streams: &mut mpsc::UnboundedReceiver<Opened>) -> Opened {
        timeout(WAIT, streams.recv()).await.unwrap().unwrap()
    }

    fn cores(ids: &[&str]) -> BTreeSet<CoreId> {
        ids.iter().map(|id| id.parse().unwrap()).collect()
    }

    async fn client(hub: &LayoutWatchHub, core_id: &str) -> LayoutClient {
        LayoutClient::connect_with_transport(
            core_id.parse().unwrap(),
            hub.transport(),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap()
    }

    async fn shows(client: &LayoutClient, space_id: &str) {
        let mut views = client.subscribe();
        timeout(
            WAIT,
            views.wait_for(|view| view.model.space(&space_id.parse().unwrap()).is_some()),
        )
        .await
        .unwrap()
        .unwrap();
    }

    #[tokio::test]
    async fn one_stream_serves_every_core_and_every_layout_client() {
        let (hub, mut streams) = start();
        hub.set_cores(cores(&["local", "gpu"]));
        let stream = next(&mut streams).await;
        assert_eq!(
            stream.core_ids,
            [CoreId::from_static("gpu"), CoreId::from_static("local")]
        );

        let local = client(&hub, "local").await;
        let gpu = client(&hub, "gpu").await;
        // Both cores use the Space id `space`, as real cores can.
        stream.frames.send(frame("local", "space")).unwrap();
        stream.frames.send(frame("gpu", "space")).unwrap();
        stream.frames.send(frame("gpu", "space-gpu")).unwrap();
        shows(&local, "space").await;
        shows(&gpu, "space-gpu").await;
        assert!(
            local
                .snapshot()
                .model
                .space(&SpaceId::from_static("space-gpu"))
                .is_none()
        );
        assert!(
            streams.try_recv().is_err(),
            "a client opened its own stream"
        );
        assert!(!stream.released.is_cancelled());
    }

    #[tokio::test]
    async fn a_new_set_of_cores_reopens_the_stream_and_keeps_the_known_layouts() {
        let (hub, mut streams) = start();
        hub.set_cores(cores(&["local", "gpu"]));
        let first = next(&mut streams).await;
        first.frames.send(frame("gpu", "space-gpu")).unwrap();
        let mut layouts = hub.subscribe();
        timeout(WAIT, layouts.wait_for(|all| all.contains_key("gpu")))
            .await
            .unwrap()
            .unwrap();

        hub.set_cores(cores(&["local"]));
        let second = next(&mut streams).await;
        assert_eq!(second.core_ids, [CoreId::from_static("local")]);
        assert!(first.released.is_cancelled());
        assert!(layouts.borrow().contains_key("gpu"));

        // The same set again changes nothing.
        hub.set_cores(cores(&["local"]));
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(streams.try_recv().is_err());

        hub.set_cores(BTreeSet::new());
        timeout(WAIT, second.released.cancelled()).await.unwrap();
        assert!(layouts.borrow().contains_key("gpu"));
        assert!(streams.try_recv().is_err());
    }

    #[tokio::test]
    async fn an_open_core_that_comes_back_is_watched_again() {
        let (hub, mut streams) = start();
        hub.set_cores(cores(&["gpu", "local"]));
        let _first = next(&mut streams).await;
        let gpu = client(&hub, "gpu").await;
        hub.set_cores(cores(&["local"]));
        let _offline = next(&mut streams).await;
        hub.set_cores(cores(&["gpu", "local"]));
        let back = next(&mut streams).await;
        back.frames.send(frame("gpu", "space-gpu")).unwrap();
        shows(&gpu, "space-gpu").await;
    }

    #[tokio::test]
    async fn a_lost_stream_opens_again_and_shutdown_releases_it() {
        let (hub, mut streams) = start();
        hub.set_cores(cores(&["local"]));
        drop(next(&mut streams).await);
        let stream = next(&mut streams).await;
        hub.shutdown().await;
        assert!(stream.released.is_cancelled());
        assert!(streams.try_recv().is_err());
    }
}
