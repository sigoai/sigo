//! The last known tree: what is kept, when it is shown again and when it is deleted.

use super::*;

const T0: UnixMs = UnixMs(1_700_000_000_000);
const MINUTE: Duration = Duration::from_mins(1);

/// The snapshots of one device, which outlive a projection as they outlive the app.
#[derive(Default)]
pub(super) struct MemoryCache {
    kept: Mutex<Vec<(String, FilesTreeSnapshot)>>,
    /// Holds the next write until notified.
    gate: Mutex<Option<Arc<tokio::sync::Notify>>>,
}

impl MemoryCache {
    fn all(&self) -> Vec<(String, FilesTreeSnapshot)> {
        self.kept.lock().unwrap().clone()
    }

    fn only(&self) -> FilesTreeSnapshot {
        let [(_, snapshot)] = self.all().try_into().unwrap();
        snapshot
    }
}

impl FilesSnapshotCache for MemoryCache {
    fn save<'a>(&'a self, scope: &'a str, snapshot: FilesTreeSnapshot) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            let gate = self.gate.lock().unwrap().take();
            if let Some(gate) = gate {
                gate.notified().await;
            }
            let mut kept = self.kept.lock().unwrap();
            kept.retain(|(owner, old)| {
                owner != scope || old.core_id != snapshot.core_id || old.root != snapshot.root
            });
            kept.push((scope.to_owned(), snapshot));
        })
    }

    fn load<'a>(
        &'a self,
        scope: &'a str,
        query: &'a FilesSnapshotQuery,
    ) -> BoxFuture<'a, Option<FilesTreeSnapshot>> {
        Box::pin(async move {
            let kept = self.all().into_iter().filter(|(owner, _)| owner == scope);
            kept.filter_map(|(_, snapshot)| Some((query.rank(&snapshot)?, snapshot)))
                .max_by_key(|(rank, _)| *rank)
                .map(|(_, snapshot)| snapshot)
        })
    }

    fn retain_scope<'a>(&'a self, scope: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            self.kept
                .lock()
                .unwrap()
                .retain(|(owner, _)| owner == scope);
        })
    }

    fn retain_environments(&self, environment_ids: BTreeSet<EnvironmentId>) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            let mut kept = self.kept.lock().unwrap();
            kept.retain(|(_, snapshot)| environment_ids.contains(&snapshot.environment_id));
        })
    }

    fn forget_environment<'a>(&'a self, environment_id: &'a EnvironmentId) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            let mut kept = self.kept.lock().unwrap();
            kept.retain(|(_, snapshot)| snapshot.environment_id != *environment_id);
        })
    }
}

/// One device whose app can start several times.
struct Device {
    port: Arc<FakeFilesPort>,
    cache: Arc<MemoryCache>,
    clock: Arc<FakeClock>,
}

impl Device {
    fn new() -> Self {
        Self {
            port: FakeFilesPort::new(),
            cache: Arc::default(),
            clock: Arc::new(FakeClock::new(T0)),
        }
    }

    fn start(&self) -> Arc<FilesProjection> {
        let (cache, clock) = (Arc::clone(&self.cache), Arc::clone(&self.clock));
        let proj = projection_with(&self.port, false, cache, clock);
        proj.set_snapshot_scope("account-1");
        proj
    }

    /// The app showed the root with `apps` open and one changed file, and then quit.
    async fn seen_once() -> Self {
        let device = Self::new();
        let proj = device.start();
        open_rail(&proj).await;
        proj.toggle_dir("apps").await;
        settle().await;
        let snapshot = FilesChangesSnapshotInfo {
            root: "root-1".into(),
            is_git_repo: true,
            entries: vec![FilesChangeEntryInfo {
                path: "README.md".into(),
                ..Default::default()
            }],
            file_count: 1,
            added: 3,
            unavailable_reason: Some("host text".into()),
            ..Default::default()
        };
        let changes = device.port.changes_tx.lock().unwrap().clone().unwrap();
        let root = String::from("root-1");
        let event = FilesWatchChangesEvent::Snapshot {
            root,
            seq: 1,
            snapshot,
        };
        changes.send(event).unwrap();
        settle().await;
        proj.shutdown.cancel();
        device
    }
}

#[tokio::test(start_paused = true)]
async fn an_offline_computer_shows_its_last_tree_and_age_after_a_restart() {
    let device = Device::seen_once().await;
    device.port.offline.store(true, Ordering::Release);
    device.clock.advance(4 * MINUTE);
    let proj = device.start();
    proj.open_rail(&target(), &SpaceId::from_static("space-1"));
    settle().await;

    let rail = proj.files_rail_snapshot();
    assert!(rail.offline && !rail.loading && rail.error.is_none());
    assert_eq!(names(&proj), ["apps", "FilesRail.tsx", "README.md"]);
    assert_eq!(rail.entries[2].git_status.as_deref(), Some("M"));
    assert_eq!((rail.root_name.as_str(), rail.changes_added), ("sigo", 3));
    assert_eq!(rail.offline_title, "vps-tokyo is offline");
    let detail =
        |age: &str| format!("These are its files from {age}. They open again when it is back.");
    assert_eq!(rail.offline_detail, detail("4 minutes ago"));

    device.clock.advance(57 * MINUTE);
    tokio::time::sleep(MINUTE).await;
    assert_eq!(
        proj.files_rail_snapshot().offline_detail,
        detail("1 hour ago")
    );

    // The computer is back: the user does nothing.
    *device.port.extra_file.lock().unwrap() = Some("new.rs");
    device.port.offline.store(false, Ordering::Release);
    settle().await;
    let rail = proj.files_rail_snapshot();
    assert!(!rail.offline && rail.offline_title.is_empty() && rail.offline_detail.is_empty());
    assert_eq!(rail.root_handle, "root-1");
    assert!(names(&proj).contains(&String::from("new.rs")));
}

#[tokio::test(start_paused = true)]
async fn without_a_selected_computer_the_rail_shows_what_it_showed_last() {
    let device = Device::seen_once().await;
    device.clock.advance(4 * MINUTE);
    let proj = device.start();
    proj.open_rail_offline(None);
    settle().await;
    let rail = proj.files_rail_snapshot();
    assert_eq!(
        (
            rail.core_id.as_ref().unwrap().as_str(),
            rail.space_id.as_ref().unwrap().as_str()
        ),
        ("core-1", "space-1")
    );
    assert_eq!(names(&proj), ["apps", "FilesRail.tsx", "README.md"]);

    device.clock.advance(MINUTE);
    tokio::time::sleep(MINUTE).await;
    let detail = proj.files_rail_snapshot().offline_detail;
    assert!(detail.contains("5 minutes ago"), "{detail}");

    proj.open_rail(&target(), &SpaceId::from_static("space-1"));
    settle().await;
    assert!(!proj.files_rail_snapshot().offline);
}

#[tokio::test(start_paused = true)]
async fn nothing_is_read_from_a_tree_the_computer_has_not_opened_again() {
    let device = Device::seen_once().await;
    *device.port.kind.lock().unwrap() = FilesFileKindInfo::Image;
    let proj = device.start();
    proj.open_rail_offline(None);
    settle().await;
    proj.open_file_peek("README.md", None);
    settle().await;
    let peek = proj.file_peek_snapshot();
    let away = files_error_message(&EnvironmentClientError::Channel(ChannelError::NotConnected));
    assert_eq!((peek.error, peek.image_id), (Some(away), None));
}

#[tokio::test(start_paused = true)]
async fn another_core_or_space_never_shows_the_snapshot() {
    let device = Device::seen_once().await;
    device.port.offline.store(true, Ordering::Release);
    let machine = FilesTarget::new(
        EnvironmentId::from_static("env-1"),
        CoreId::from_static("machine-1"),
    )
    .unwrap();
    for (target, space) in [(&machine, "space-1"), (&target(), "space-2")] {
        let proj = device.start();
        proj.open_rail(target, &SpaceId::from_static(space));
        settle().await;
        assert!(proj.files_rail_snapshot().offline && names(&proj).is_empty());
    }
    let proj = device.start();
    proj.open_rail_offline(Some(&machine));
    settle().await;
    assert_eq!(names(&proj), [""; 0]);
}

#[tokio::test(start_paused = true)]
async fn a_remote_machine_that_is_away_is_offline_once_its_tree_is_known() {
    let device = Device::seen_once().await;
    *device.port.refuse_with.lock().unwrap() = Some("unavailable");
    let proj = device.start();
    proj.open_rail(&target(), &SpaceId::from_static("space-1"));
    settle().await;
    let rail = proj.files_rail_snapshot();
    assert!(rail.offline && rail.error.is_none() && !rail.entries.is_empty());
}

#[tokio::test(start_paused = true)]
async fn the_age_counts_from_when_the_connection_was_lost() {
    let device = Device::new();
    let proj = device.start();
    open_rail(&proj).await;
    device.clock.advance(120 * MINUTE);
    device.port.drop_connection(true);
    settle().await;
    let detail = proj.files_rail_snapshot().offline_detail;
    assert!(detail.contains("less than a minute ago"), "{detail}");
    assert_eq!(device.cache.only().saved_at_ms, T0.0 + 7_200_000);
}

#[tokio::test(start_paused = true)]
async fn closing_the_rail_keeps_its_tree() {
    let device = Device::new();
    let proj = device.start();
    open_rail(&proj).await;
    proj.close_rail();
    settle().await;
    assert_eq!(device.cache.only().dirs[0].entries.len(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_snapshot_holds_no_content_size_handle_or_host_text() {
    let device = Device::seen_once().await;
    let proj = device.start();
    open_rail(&proj).await;
    open_peek(&proj, "README.md").await;
    proj.close_rail();
    settle().await;
    let stored = serde_json::to_string(&device.cache.only()).unwrap();
    for secret in ["export function", "root-1", "host text", "420"] {
        assert!(!stored.contains(secret), "{secret} in {stored}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_snapshot_is_cut_at_20000_rows_and_keeps_the_top_of_the_tree() {
    let device = Device::new();
    let proj = device.start();
    open_rail(&proj).await;
    let entry = |path: String| FilesDirEntryInfo {
        path,
        ..FilesDirEntryInfo::default()
    };
    {
        let mut state = proj.lock_state();
        let many = |dir: &str| (0..15_000).map(|n| entry(format!("{dir}/{n}"))).collect();
        state.store_dir("a/deep", 100, many("a/deep"));
        state.store_dir("b", 100, many("b"));
        state.expanded_dirs = ["a/deep", "b", "gone"].map(String::from).into();
    }
    proj.close_rail();
    settle().await;
    let snapshot = device.cache.only();
    assert_eq!(snapshot.row_count(), 20_000);
    let kept: Vec<_> = snapshot.dirs.iter().map(|dir| dir.path.as_str()).collect();
    assert_eq!(kept, ["", "b", "a/deep"]);
    assert_eq!(snapshot.dirs[2].entries.len(), 4_998);
    assert_eq!(snapshot.expanded, ["a/deep", "b"]);
}

#[tokio::test(start_paused = true)]
async fn signing_out_deletes_the_snapshots_of_the_account_and_hides_an_offline_tree() {
    let device = Device::seen_once().await;
    device.port.offline.store(true, Ordering::Release);
    let proj = device.start();
    proj.open_rail(&target(), &SpaceId::from_static("space-1"));
    settle().await;
    assert_ne!(names(&proj), [""; 0]);

    proj.set_snapshot_scope("signed-out");
    assert_eq!(names(&proj), [""; 0]);
    settle().await;
    assert!(device.cache.all().is_empty() && names(&proj).is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_write_that_started_before_the_sign_out_leaves_nothing() {
    let device = Device::new();
    let proj = device.start();
    open_rail(&proj).await;
    let gate = Arc::new(tokio::sync::Notify::new());
    *device.cache.gate.lock().unwrap() = Some(Arc::clone(&gate));
    until("a write is held", || {
        device.cache.gate.lock().unwrap().is_none()
    })
    .await;
    // This write waits behind the held one.
    proj.close_rail();
    proj.set_snapshot_scope("signed-out");
    gate.notify_one();
    settle().await;
    assert_eq!(device.cache.all(), []);
}

#[tokio::test(start_paused = true)]
async fn a_computer_that_revoked_this_device_loses_its_snapshots() {
    let device = Device::seen_once().await;
    device.port.revoked.store(true, Ordering::Release);
    let proj = device.start();
    proj.open_rail(&target(), &SpaceId::from_static("space-1"));
    settle().await;
    let rail = proj.files_rail_snapshot();
    assert!(rail.entries.is_empty() && !rail.offline && rail.error.is_some());
    assert_eq!(device.cache.all(), []);

    // The same when the Computers list learns it first, under a rail that is open.
    let device = Device::seen_once().await;
    device.port.offline.store(true, Ordering::Release);
    let proj = device.start();
    proj.open_rail(&target(), &SpaceId::from_static("space-1"));
    settle().await;
    device.port.offline.store(false, Ordering::Release);
    device.port.revoked.store(true, Ordering::Release);
    proj.forget_environment(&EnvironmentId::from_static("env-1"));
    settle().await;
    let rail = proj.files_rail_snapshot();
    assert!(rail.entries.is_empty() && !rail.loading && rail.error.is_some());
    assert_eq!(device.cache.all(), []);
}

#[tokio::test(start_paused = true)]
async fn nothing_is_kept_until_the_account_is_known() {
    let device = Device::new();
    let (cache, clock) = (Arc::clone(&device.cache), Arc::clone(&device.clock));
    let proj = projection_with(&device.port, true, cache, clock);
    open_rail(&proj).await;
    proj.close_rail();
    settle().await;
    assert_eq!(device.cache.all(), []);
}
