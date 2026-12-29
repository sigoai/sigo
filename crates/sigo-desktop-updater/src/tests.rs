use std::collections::BTreeMap;
use std::fs;
use std::io::{Read as _, Write as _};
use std::net::TcpListener;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt as _;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use sigo_environment_client::UpdateStage;
use sigo_release::{
    DesktopMinimumVersion, MINIMUM_VERSION_SCHEMA_VERSION, NSH_DESKTOP_APP_ID,
    NSH_MACOS_ARM64_PLATFORM, NshManifest, NshPlatformAsset, ReleaseKeyPair, format_rfc3339_utc,
    now_unix_secs, sha256_hex, sign_minimum_version_with_options, sign_nsh_manifest,
};
use tokio_util::task::TaskTracker;

use super::files::{downloads_dir, handoff_path, preferences_path, write_handoff_receipt};
use super::*;

/// Records what the updater asks of the shell.
#[derive(Clone, Default)]
struct TestPort {
    snapshots: Arc<Mutex<Vec<UpdaterSnapshot>>>,
    opened: Arc<Mutex<Vec<String>>>,
    quit: Arc<AtomicBool>,
    stop_on_install: Option<CancellationToken>,
}

impl UpdatePort for TestPort {
    fn publish(&self, snapshot: &UpdaterSnapshot) {
        self.snapshots.lock().unwrap().push(snapshot.clone());
        if matches!(snapshot.state, UpdateState::Restarting { .. })
            && let Some(shutdown) = &self.stop_on_install
        {
            shutdown.cancel();
        }
    }

    fn open_page(&self, url: &str) -> Result<(), UpdaterError> {
        self.opened.lock().unwrap().push(url.to_owned());
        Ok(())
    }

    fn request_app_quit(&self) {
        self.quit.store(true, Ordering::Release);
    }
}

#[derive(Clone, Default)]
struct TestTasks {
    shutdown: CancellationToken,
    tracker: TaskTracker,
}

impl UpdateTasks for TestTasks {
    fn spawn_tracked(&self, task: impl Future<Output = ()> + Send + 'static) {
        drop(self.tracker.spawn(task));
    }

    fn shutdown_token(&self) -> CancellationToken {
        self.shutdown.clone()
    }
}

type RecordedRequests = Arc<Mutex<Vec<(String, Vec<String>)>>>;

struct TestFeedServer {
    resume_archive: Option<oneshot::Sender<()>>,
    origin: String,
    requests: RecordedRequests,
    shutdown: Arc<AtomicBool>,
    _worker: sigo_platform::worker::OwnedWorker,
}

impl Drop for TestFeedServer {
    fn drop(&mut self) {
        self.resume_archive.take();
        self.shutdown.store(true, Ordering::Release);
        let _ = std::net::TcpStream::connect(self.origin.trim_start_matches("http://"));
        // The owned worker joins the listener after its shutdown wakeup.
    }
}

fn start_test_server(routes: Routes, pause_archive: bool) -> TestFeedServer {
    let (resume, wait) = oneshot::channel::<()>();
    let mut wait = Some(wait);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let origin = format!("http://127.0.0.1:{}", addr.port());
    let requests = Arc::new(Mutex::new(Vec::new()));
    let shutdown = Arc::new(AtomicBool::new(false));
    let req_clone = Arc::clone(&requests);
    let shut_clone = Arc::clone(&shutdown);

    let worker = sigo_platform::worker::OwnedWorker::new("updater-test-feed", 1);
    worker.try_submit(move || {
        for stream in listener.incoming() {
            if shut_clone.load(Ordering::Acquire) {
                break;
            }
            let Ok(mut stream) = stream else {
                break;
            };
            let mut buf = [0u8; 4096];
            let Ok(n) = stream.read(&mut buf) else {
                continue;
            };
            if n == 0 {
                continue;
            }
            let raw = String::from_utf8_lossy(buf.get(..n).unwrap());
            let mut lines = raw.lines();
            let first = lines.next().unwrap_or("");
            let path = first.split_whitespace().nth(1).unwrap_or("/").to_owned();
            let headers: Vec<String> = lines
                .take_while(|line| !line.is_empty())
                .map(str::to_ascii_lowercase)
                .collect();
            req_clone.lock().unwrap().push((path.clone(), headers));

            let (status, content_type, body) = routes.get(&path).cloned().unwrap_or_else(|| {
                (
                    404,
                    "application/json".to_owned(),
                    b"{\"error\":\"not_found\"}".to_vec(),
                )
            });
            let status_text = match status {
                200 => "OK",
                404 => "Not Found",
                500 => "Internal Server Error",
                _ => "Error",
            };
            let response_head = format!(
                "HTTP/1.1 {status} {status_text}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(response_head.as_bytes());
            if pause_archive
                && path.ends_with(".tar.gz")
                && let Some(wait) = wait.take()
            {
                let _ = wait.blocking_recv();
            }
            let _ = stream.write_all(&body);
            let _ = stream.flush();
        }
    }).unwrap();

    TestFeedServer {
        resume_archive: pause_archive.then_some(resume),
        origin,
        requests,
        shutdown,
        _worker: worker,
    }
}

type Routes = BTreeMap<String, (u16, String, Vec<u8>)>;

const NOTES_URL: &str = "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0";
const ARCHIVE_PATH: &str = "releases/v0.2.0/Sigo-0.2.0-macos-aarch64.tar.gz";

fn json_route(body: Vec<u8>) -> (u16, String, Vec<u8>) {
    (200, "application/json".to_owned(), body)
}

/// A signed feed that offers `version` with `archive`.
fn feed_routes(keypair: &ReleaseKeyPair, version: &str, archive: &[u8]) -> Routes {
    let manifest = NshManifest {
        id: NSH_DESKTOP_APP_ID.to_owned(),
        version: version.to_owned(),
        notes: None,
        release_notes_url: Some(NOTES_URL.to_owned()),
        platforms: BTreeMap::from([(
            NSH_MACOS_ARM64_PLATFORM.to_owned(),
            NshPlatformAsset {
                url: ARCHIVE_PATH.to_owned(),
                sha256: Some(sha256_hex(archive)),
                size: Some(archive.len() as u64),
            },
        )]),
        package: None,
    };
    let bytes = serde_json::to_vec(&manifest).unwrap();
    let signature = sign_nsh_manifest(&bytes, keypair);
    BTreeMap::from([
        ("/latest.json".to_owned(), json_route(bytes)),
        (
            "/latest.json.sig".to_owned(),
            json_route(signature.into_bytes()),
        ),
        (format!("/{ARCHIVE_PATH}"), json_route(archive.to_vec())),
    ])
}

fn minimum_version_route(keypair: &ReleaseKeyPair) -> (u16, String, Vec<u8>) {
    let now = now_unix_secs();
    let policy = DesktopMinimumVersion {
        schema_version: MINIMUM_VERSION_SCHEMA_VERSION,
        channel: "stable".to_owned(),
        minimum_version: "0.2.0".to_owned(),
        published_at: format_rfc3339_utc(now - 60),
        expires_at: format_rfc3339_utc(now + 86_400),
        download_url: NOTES_URL.to_owned(),
        release_notes_url: None,
        reason: None,
    };
    let envelope = sign_minimum_version_with_options(&policy, keypair, false).unwrap();
    json_route(serde_json::to_vec(&envelope).unwrap())
}

struct Scene {
    dir: PathBuf,
    port: TestPort,
    tasks: TestTasks,
    installer: Arc<RecordedInstaller>,
    config: UpdaterConfig,
    store: UpdaterStore,
    server: TestFeedServer,
}

impl Drop for Scene {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

#[derive(Default)]
struct Setup {
    disabled: bool,
    pause_archive: bool,
    port: TestPort,
    tasks: TestTasks,
}

impl Scene {
    fn new(keypair: &ReleaseKeyPair, routes: Routes) -> Self {
        Self::with(keypair, routes, Setup::default())
    }

    fn with(keypair: &ReleaseKeyPair, routes: Routes, setup: Setup) -> Self {
        let server = start_test_server(routes, setup.pause_archive);
        let dir = std::env::temp_dir().join(format!("sigo-updater-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let config = UpdaterConfig {
            current_version: "0.1.0".to_owned(),
            feed_url: format!("{}/latest.json", server.origin),
            public_key: Some(keypair.public_key_base64url()),
            data_dir: dir.clone(),
            disabled: setup.disabled,
            allow_loopback_http: true,
        };
        let installer = Arc::new(RecordedInstaller::new(&dir));
        let store = UpdaterStore::new(
            config.clone(),
            setup.port.clone(),
            Arc::<RecordedInstaller>::clone(&installer),
            &setup.tasks,
        );
        Self {
            dir,
            port: setup.port,
            tasks: setup.tasks,
            installer,
            config,
            store,
            server,
        }
    }

    /// The next launch, as `version`.
    fn launch(&self, version: &str) -> UpdaterStore {
        UpdaterStore::new(
            UpdaterConfig {
                current_version: version.to_owned(),
                ..self.config.clone()
            },
            self.port.clone(),
            Arc::<RecordedInstaller>::clone(&self.installer),
            &self.tasks,
        )
    }

    async fn check(&self, manual: bool) -> UpdaterSnapshot {
        if manual {
            self.store.check_now().await.unwrap();
            settled(&self.store).await
        } else {
            self.store.check_quietly().await;
            self.store.snapshot()
        }
    }

    async fn update(&self) -> UpdaterSnapshot {
        self.store.update_now().await.unwrap();
        settled(&self.store).await
    }

    fn requests(&self, path: &str) -> usize {
        let requests = self.server.requests.lock().unwrap();
        requests.iter().filter(|(asked, _)| asked == path).count()
    }

    fn installs(&self) -> String {
        fs::read_to_string(self.dir.join("test-installs.log")).unwrap_or_default()
    }

    fn opened(&self) -> Vec<String> {
        self.port.opened.lock().unwrap().clone()
    }

    fn quits(&self) -> bool {
        self.port.quit.load(Ordering::Acquire)
    }
}

/// The snapshot once nothing runs.
async fn settled(store: &UpdaterStore) -> UpdaterSnapshot {
    let idle = |snapshot: &UpdaterSnapshot| {
        !matches!(
            snapshot.state,
            UpdateState::Checking | UpdateState::Downloading { .. } | UpdateState::Preparing { .. }
        )
    };
    let mut snapshots = store.subscribe_snapshots();
    let wait = snapshots.wait_for(idle);
    tokio::time::timeout(Duration::from_secs(10), wait)
        .await
        .unwrap()
        .unwrap()
        .clone()
}

fn keypair() -> ReleaseKeyPair {
    ReleaseKeyPair::generate().unwrap().0
}

fn ready() -> UpdateState {
    UpdateState::Ready {
        version: "0.2.0".to_owned(),
    }
}

fn failed(step: UpdateStep) -> UpdateState {
    UpdateState::Failed { step }
}

fn receipt() -> UpdateHandoffReceipt {
    UpdateHandoffReceipt {
        target_version: "0.2.0".to_owned(),
        release_notes_url: NOTES_URL.to_owned(),
        route: "/computers/local".to_owned(),
        active_tab: "BBBB-tab".to_owned(),
        window_bounds: Some(WindowBounds {
            x: 41,
            y: 53,
            width: 1000,
            height: 740,
        }),
        silent: false,
    }
}

#[tokio::test]
async fn a_background_check_gets_the_update_ready_and_leaves_no_archive() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    let snapshot = scene.check(false).await;
    assert_eq!(snapshot.state, ready());
    assert_eq!(snapshot.menu_label, "Restart to Update (v0.2.0)...");
    assert!(snapshot.announce);
    assert!(!downloads_dir(&scene.dir).exists());

    let requests = scene.server.requests.lock().unwrap();
    assert!(requests.len() >= 3);
    for (_path, headers) in requests.iter() {
        for private in ["authorization:", "cookie:", "x-sigo-"] {
            assert!(!headers.iter().any(|header| header.starts_with(private)));
        }
    }
}

#[tokio::test]
async fn a_download_never_passes_through_an_offer_that_would_flash() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    assert!(scene.store.check_quietly().await);
    let seen: Vec<_> = (scene.port.snapshots.lock().unwrap().iter())
        .map(|snapshot| snapshot.state.clone())
        .collect();
    assert!(
        !seen
            .iter()
            .any(|state| matches!(state, UpdateState::Available { .. })),
        "{seen:?}"
    );
}

#[tokio::test]
async fn without_automatic_downloads_the_user_starts_the_download() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.store.set_auto_check_preference(false).await.unwrap();
    let available = UpdateState::Available {
        version: "0.2.0".to_owned(),
        self_install: true,
    };
    assert_eq!(scene.check(false).await.state, available);
    assert_eq!(scene.requests(&format!("/{ARCHIVE_PATH}")), 0);
    scene.store.mark_announced().await.unwrap();
    let updated = scene.update().await;
    assert_eq!(updated.state, ready());
    // Told about the offer, and now about the version that is ready.
    assert!(updated.announce);
    // It took the version that the check found.
    assert_eq!(scene.requests("/latest.json"), 1);
}

#[tokio::test]
async fn update_now_checks_first_when_nothing_is_known() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    assert_eq!(scene.update().await.state, ready());
}

#[tokio::test]
async fn a_check_says_that_this_version_is_the_newest() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.1.0", b"archive"));
    assert_eq!(
        scene.store.snapshot().state,
        UpdateState::UpToDate { confirmed: false }
    );
    assert_eq!(
        scene.check(true).await.state,
        UpdateState::UpToDate { confirmed: true }
    );
}

#[tokio::test]
async fn an_archive_that_is_not_the_signed_one_is_refused() {
    let keypair = keypair();
    let mut routes = feed_routes(&keypair, "0.2.0", b"archive");
    routes.insert(format!("/{ARCHIVE_PATH}"), json_route(b"another".to_vec()));
    let scene = Scene::new(&keypair, routes);
    assert_eq!(scene.check(false).await.state, failed(UpdateStep::Download));
    assert!(!downloads_dir(&scene.dir).exists());
}

#[tokio::test]
async fn a_required_version_updates_like_any_other() {
    let keypair = keypair();
    let mut routes = feed_routes(&keypair, "0.2.0", b"archive");
    routes.insert(
        "/minimum-version.json".to_owned(),
        minimum_version_route(&keypair),
    );
    let scene = Scene::new(&keypair, routes);
    let snapshot = scene.check(false).await;
    assert_eq!(snapshot.required_version.as_deref(), Some("0.2.0"));
    assert_eq!(snapshot.state, ready());
}

#[tokio::test]
async fn a_required_version_that_the_feed_lacks_opens_its_page() {
    let keypair = keypair();
    let mut routes = feed_routes(&keypair, "0.1.0", b"archive");
    routes.insert(
        "/minimum-version.json".to_owned(),
        minimum_version_route(&keypair),
    );
    let scene = Scene::new(&keypair, routes);
    let snapshot = scene.update().await;
    assert_eq!(snapshot.required_version.as_deref(), Some("0.2.0"));
    assert_eq!(snapshot.menu_label, "Update Required (v0.2.0)...");
    assert_eq!(scene.opened(), [NOTES_URL]);
}

#[tokio::test]
async fn a_policy_with_a_wrong_signature_requires_nothing() {
    let keys = keypair();
    let mut routes = feed_routes(&keys, "0.2.0", b"archive");
    routes.insert(
        "/minimum-version.json".to_owned(),
        minimum_version_route(&keypair()),
    );
    let snapshot = Scene::new(&keys, routes).check(true).await;
    assert_eq!(snapshot.required_version, None);
    assert_eq!(snapshot.state, failed(UpdateStep::Check));
}

#[tokio::test]
async fn only_a_check_that_the_user_asked_for_shows_its_failure() {
    let keypair = keypair();
    let scene = Scene::new(
        &keypair,
        BTreeMap::from([("/latest.json".to_owned(), (500, String::new(), Vec::new()))]),
    );
    assert_eq!(
        scene.check(false).await.state,
        UpdateState::UpToDate { confirmed: false }
    );
    assert_eq!(scene.check(true).await.state, failed(UpdateStep::Check));
    assert!(UpdateWork::last_check(&scene.store).is_none());
}

#[test]
fn a_failed_background_check_keeps_the_offer() {
    let mut machine = Machine::new(
        "0.1.0".to_owned(),
        false,
        UpdatePreferences::default(),
        None,
    );
    let offer = UpdateState::Available {
        version: "0.2.0".to_owned(),
        self_install: true,
    };
    machine.state = offer.clone();
    assert_eq!(machine.begin(Asked::Nobody), machine::Next::Check);
    assert_eq!(machine.state, offer);
    let failure = Err(feed::FeedError::NoPublicKey);
    assert!(
        machine
            .checked(Asked::Nobody, failure, SystemTime::now())
            .is_err()
    );
    assert_eq!(machine.state, offer);
}

#[tokio::test]
async fn turned_off_updates_send_nothing() {
    let keypair = keypair();
    let scene = Scene::with(
        &keypair,
        feed_routes(&keypair, "0.2.0", b"archive"),
        Setup {
            disabled: true,
            ..Setup::default()
        },
    );
    let snapshot = scene.check(true).await;
    assert!(snapshot.disabled);
    assert!(!snapshot.menu_enabled);
    scene.update().await;
    assert_eq!(scene.server.requests.lock().unwrap().len(), 0);
}

#[tokio::test]
async fn updates_need_a_key_to_run_by_themselves() {
    let config = UpdaterConfig {
        disabled: false,
        public_key: Some("key".to_owned()),
        ..UpdaterConfig::from_env()
    };
    assert!(config.can_check());
    for off in [
        UpdaterConfig {
            disabled: true,
            ..config.clone()
        },
        UpdaterConfig {
            public_key: None,
            ..config
        },
    ] {
        assert!(!off.can_check());
    }
}

#[tokio::test]
async fn what_the_user_chose_and_was_told_outlives_a_restart() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.store.set_auto_check_preference(false).await.unwrap();
    assert!(scene.check(false).await.announce);
    scene.store.mark_announced().await.unwrap();
    assert!(!scene.store.snapshot().announce);
    #[cfg(unix)]
    assert_eq!(
        fs::metadata(preferences_path(&scene.dir))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );

    let again = scene.launch("0.1.0");
    assert!(!again.snapshot().auto_check);
    again.check_quietly().await;
    assert!(!again.snapshot().announce);
}

#[tokio::test]
async fn an_update_is_announced_by_the_launch_after_it_only() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    write_handoff_receipt(&scene.dir, &receipt()).unwrap();
    #[cfg(unix)]
    assert_eq!(
        fs::metadata(handoff_path(&scene.dir))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    let first = scene.launch("0.2.0");
    assert!(first.snapshot().just_updated);
    assert_eq!(first.restored_handoff(), Some(receipt()));
    // A check does not take the news away before anyone read it.
    first.check_quietly().await;
    assert!(first.snapshot().just_updated);
    first.open_release_notes().await.unwrap();
    assert_eq!(scene.opened(), [NOTES_URL]);
    first.clear_just_updated().await.unwrap();
    assert!(!first.snapshot().just_updated);

    assert!(!scene.launch("0.2.0").snapshot().just_updated);
}

#[tokio::test]
async fn an_install_that_fails_leaves_sigo_running_and_waits_for_the_user() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.installer.set_test_failure(true);
    assert_eq!(scene.check(false).await.state, ready());
    assert!(matches!(
        scene.store.install_and_restart(false).await,
        Err(UpdaterError::InstallFailed)
    ));
    assert_eq!(scene.store.snapshot().state, failed(UpdateStep::Install));
    assert!(!handoff_path(&scene.dir).exists());
    assert!(!scene.quits());

    // The same version is offered, but not downloaded again by itself.
    assert!(matches!(
        scene.check(false).await.state,
        UpdateState::Available { .. }
    ));
    assert_eq!(scene.update().await.state, ready());
}

#[tokio::test]
async fn quitting_applies_a_ready_update_once_without_starting_sigo_again() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.check(false).await;
    scene.store.apply_on_quit().await;
    scene.store.apply_on_quit().await;
    assert_eq!(scene.installs(), "Never\n");
    assert!(
        consume_matching_handoff(&scene.dir, "0.2.0")
            .unwrap()
            .silent
    );
    assert!(!scene.quits());
}

#[tokio::test]
async fn a_restart_the_user_asked_for_comes_back_in_front() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.check(false).await;
    scene.store.install_and_restart(false).await.unwrap();
    assert_eq!(scene.installs(), "Front\n");
    assert!(scene.quits());
}

fn unsynced(changes: u32) -> UnsyncedChanges {
    UnsyncedChanges {
        changes,
        sync_stopped: false,
    }
}

#[tokio::test]
async fn a_restart_waits_for_unsynced_changes_and_then_happens_by_itself() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.store.report_unsynced(unsynced(3)).await.unwrap();
    // Nothing waits yet, so nothing says so.
    assert_eq!(scene.store.snapshot().unsynced_changes, 0);
    let ready_now = scene.check(false).await;
    assert_eq!(
        (ready_now.unsynced_changes, ready_now.restart_waits),
        (3, false)
    );

    scene.store.install_and_restart(false).await.unwrap();
    assert_eq!(scene.store.snapshot().state, ready());
    assert!(scene.store.snapshot().restart_waits);
    scene.store.report_unsynced(unsynced(1)).await.unwrap();
    assert_eq!(scene.store.snapshot().unsynced_changes, 1);
    assert_eq!(scene.installs(), "");

    scene.store.report_unsynced(unsynced(0)).await.unwrap();
    quit(&scene).await;
    assert_eq!(scene.installs(), "Front\n");
}

#[tokio::test]
async fn install_anyway_does_not_wait_for_unsynced_changes() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.store.report_unsynced(unsynced(3)).await.unwrap();
    scene.check(false).await;
    scene.store.install_and_restart(false).await.unwrap();
    scene.store.install_anyway().await.unwrap();
    assert_eq!(scene.installs(), "Front\n");
    assert!(scene.quits());
}

#[tokio::test]
async fn nothing_installs_unasked_while_changes_are_unsynced() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.store.report_unsynced(unsynced(3)).await.unwrap();
    scene.check(false).await;
    let work = UpdateWork::ready(&scene.store);
    let waited = tokio::time::timeout(Duration::from_millis(50), work).await;
    assert!(waited.is_err());
    scene.store.apply_on_quit().await;
    UpdateWork::install(&scene.store, Unattended::NoWindow).await;
    assert_eq!(scene.installs(), "");
    // Quitting is no wish to restart.
    assert!(!scene.store.snapshot().restart_waits);

    scene.store.report_unsynced(unsynced(0)).await.unwrap();
    UpdateWork::ready(&scene.store).await;
    scene.store.apply_on_quit().await;
    assert_eq!(scene.installs(), "Never\n");
}

#[tokio::test]
async fn changes_that_this_version_cannot_sync_hold_nothing_back() {
    let keypair = keypair();
    let stopped = UnsyncedChanges {
        changes: 3,
        sync_stopped: true,
    };
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.store.report_unsynced(unsynced(3)).await.unwrap();
    scene.check(false).await;
    scene.store.install_and_restart(false).await.unwrap();
    // Sync stops for good while the restart waits.
    scene.store.report_unsynced(stopped).await.unwrap();
    quit(&scene).await;
    assert_eq!(scene.installs(), "Front\n");

    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.store.report_unsynced(stopped).await.unwrap();
    let snapshot = scene.check(false).await;
    assert_eq!(
        (snapshot.unsynced_changes, snapshot.sync_stopped),
        (3, true)
    );
    UpdateWork::ready(&scene.store).await;
    scene.store.apply_on_quit().await;
    assert_eq!(scene.installs(), "Never\n");
}

#[tokio::test]
async fn what_one_account_has_not_synced_holds_back_no_update_of_the_next() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.check(false).await;
    let (account, accounts) = watch::channel("zoe");
    let shutdown = CancellationToken::new();
    let follower = tokio::spawn(scene.store.clone().forget_unsynced_of_others(
        shutdown.clone(),
        accounts,
        |account| *account,
    ));
    // The follower knows whose count it is before the account changes.
    tokio::task::yield_now().await;
    scene.store.page_unsynced(3, false).await;
    account.send_replace("zoe");
    tokio::task::yield_now().await;
    assert_eq!(scene.store.snapshot().unsynced_changes, 3);

    let mut snapshots = scene.store.subscribe_snapshots();
    account.send_replace("max");
    let cleared = snapshots.wait_for(|update| update.unsynced_changes == 0);
    tokio::time::timeout(Duration::from_secs(5), cleared)
        .await
        .expect("the count goes with the account")
        .unwrap();
    scene.store.install_and_restart(false).await.unwrap();
    assert!(scene.quits());
    shutdown.cancel();
    follower.await.unwrap();
}

#[tokio::test]
async fn a_request_of_the_page_takes_the_step_that_is_next() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    // Asking counts, also where updates do not download by themselves.
    scene.store.set_auto_check_preference(false).await.unwrap();
    scene.store.take_next_step().await.unwrap();
    assert_eq!(settled(&scene.store).await.state, ready());
    assert!(!scene.quits());
    scene.store.take_next_step().await.unwrap();
    assert!(scene.quits());
}

#[tokio::test]
async fn a_page_follows_the_steps_of_the_updater() {
    use sigo_account_client::{BridgeOutgoing, BridgeUpdatePhase as Phase};
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    let (posted, mut steps) = mpsc::unbounded_channel();
    let shutdown = CancellationToken::new();
    let follower = tokio::spawn(scene.store.clone().follow_for_page(
        shutdown.clone(),
        move |step| {
            let BridgeOutgoing::SyncDesktopUpdate { phase, version, .. } = step else {
                panic!("a page gets only steps of the updater");
            };
            posted.send((phase, version)).expect("the test listens");
        },
    ));
    assert_eq!(steps.recv().await, Some((Phase::Idle, String::new())));
    scene.store.page_requests_update().await;
    let ready = async { while steps.recv().await != Some((Phase::Ready, "0.2.0".to_owned())) {} };
    tokio::time::timeout(Duration::from_secs(5), ready)
        .await
        .expect("the page hears that the version is ready");
    shutdown.cancel();
    follower.await.unwrap();
}

/// Waits until the updater asked the app to quit.
async fn quit(scene: &Scene) {
    let restarted = async {
        while !scene.quits() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(5), restarted)
        .await
        .unwrap();
}

#[tokio::test]
async fn a_stalled_download_keeps_the_rest_responsive_and_runs_once() {
    let keypair = keypair();
    let mut scene = Scene::with(
        &keypair,
        feed_routes(&keypair, "0.2.0", b"archive"),
        Setup {
            pause_archive: true,
            ..Setup::default()
        },
    );
    scene.store.update_now().await.unwrap();
    scene.store.update_now().await.unwrap();
    let mut snapshots = scene.store.subscribe_snapshots();
    let downloading =
        |snapshot: &UpdaterSnapshot| matches!(snapshot.state, UpdateState::Downloading { .. });
    snapshots.wait_for(downloading).await.unwrap();
    scene.store.check_now().await.unwrap();
    scene.store.set_auto_check_preference(false).await.unwrap();
    // A quit does not wait for it either.
    scene.store.apply_on_quit().await;
    assert!(downloading(&scene.store.snapshot()));
    assert!(!scene.store.snapshot().auto_check);
    scene
        .server
        .resume_archive
        .take()
        .unwrap()
        .send(())
        .unwrap();
    assert_eq!(settled(&scene.store).await.state, ready());
    assert_eq!(scene.requests("/latest.json"), 1);
    assert_eq!(scene.requests(&format!("/{ARCHIVE_PATH}")), 1);
}

#[tokio::test]
async fn an_unwritable_preference_does_not_change_the_live_setting() {
    let scene = Scene::new(&keypair(), BTreeMap::new());
    fs::create_dir(preferences_path(&scene.dir)).unwrap();
    assert!(matches!(
        scene.store.set_auto_check_preference(false).await,
        Err(UpdaterError::NotSaved)
    ));
    assert!(scene.store.snapshot().auto_check);
}

#[tokio::test]
async fn a_burst_of_context_changes_waits_for_mailbox_space() {
    let scene = Scene::new(&keypair(), BTreeMap::new());
    let mut writes = tokio::task::JoinSet::new();
    for seq in 0..actor::CAPACITY * 2 {
        let store = scene.store.clone();
        writes.spawn(async move {
            store
                .record_window_context(format!("/step/{seq}"), "main".to_owned(), None)
                .await
        });
    }
    while let Some(result) = writes.join_next().await {
        result.unwrap().unwrap();
    }
}

#[tokio::test]
async fn shutdown_and_a_dropped_reply_do_not_interrupt_an_accepted_install() {
    let keypair = keypair();
    let tasks = TestTasks::default();
    let scene = Scene::with(
        &keypair,
        feed_routes(&keypair, "0.2.0", b"archive"),
        Setup {
            port: TestPort {
                stop_on_install: Some(tasks.shutdown.clone()),
                ..TestPort::default()
            },
            tasks,
            ..Setup::default()
        },
    );
    scene.check(false).await;
    let mut snapshots = scene.store.subscribe_snapshots();
    let restarting =
        |snapshot: &UpdaterSnapshot| matches!(snapshot.state, UpdateState::Restarting { .. });
    tokio::select! {
        biased;
        result = snapshots.wait_for(restarting) => assert!(result.is_ok()),
        result = scene.store.install_and_restart(false) => result.unwrap(),
    }
    scene.tasks.tracker.close();
    tokio::time::timeout(Duration::from_secs(5), scene.tasks.tracker.wait())
        .await
        .unwrap();
    assert!(scene.quits());
    assert_eq!(scene.installs(), "Front\n");
    assert!(handoff_path(&scene.dir).exists());
    assert!(matches!(
        scene.store.check_now().await,
        Err(UpdaterError::Stopped)
    ));
}

async fn stages(store: &UpdaterStore, has_window: bool) -> Vec<UpdateStage> {
    let stages = Mutex::new(Vec::new());
    store
        .update_for_device(has_window, |stage| stages.lock().unwrap().push(stage))
        .await;
    stages.into_inner().unwrap()
}

#[tokio::test]
async fn a_device_gets_every_stage_of_the_update_it_asked_for() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    // The person chose to be asked, and the device asks on purpose.
    scene.store.set_auto_check_preference(false).await.unwrap();
    assert_eq!(
        stages(&scene.store, false).await,
        [UpdateStage::Downloading, UpdateStage::Installing]
    );
    assert!(scene.quits());

    let current = Scene::new(&keypair, feed_routes(&keypair, "0.1.0", b"archive"));
    assert_eq!(stages(&current.store, false).await, [UpdateStage::UpToDate]);
    assert!(!current.quits());

    let silent = Scene::new(&keypair, Routes::new());
    let before = silent.store.snapshot().state;
    assert_eq!(stages(&silent.store, false).await, [UpdateStage::Failed]);
    // Nobody at this computer asked, so nothing tells them that it failed.
    assert_eq!(silent.store.snapshot().state, before);
}

#[tokio::test]
async fn a_device_waits_for_a_running_check_and_then_gets_its_own() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.store.set_auto_check_preference(false).await.unwrap();
    // This check finds the update and leaves the download to the person.
    scene.store.check_now().await.unwrap();
    assert_eq!(scene.store.snapshot().state, UpdateState::Checking);
    assert_eq!(
        stages(&scene.store, true).await,
        [UpdateStage::Downloading, UpdateStage::Installing]
    );
    assert_eq!(scene.requests("/latest.json"), 2);
}

#[tokio::test]
async fn a_device_hears_that_an_install_failed() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.installer.set_test_failure(true);
    assert_eq!(
        stages(&scene.store, true).await,
        [
            UpdateStage::Downloading,
            UpdateStage::Installing,
            UpdateStage::Failed
        ]
    );
    assert!(!scene.quits());
}
