use super::*;
use std::collections::BTreeMap;
use std::io::{Read as _, Write as _};
use std::net::TcpListener;
use std::sync::Mutex;

use sigo_environment_client::UpdateStage;
use sigo_release::{
    MINIMUM_VERSION_SCHEMA_VERSION, NSH_MACOS_ARM64_PLATFORM, NshPlatformAsset, ReleaseKeyPair,
    format_rfc3339_utc, now_unix_secs, sha256_hex, sign_minimum_version_with_options,
    sign_nsh_manifest,
};

#[derive(Clone, Default)]
struct TestPort {
    snapshots: Arc<Mutex<Vec<UpdaterSnapshot>>>,
    opened: Arc<Mutex<Vec<String>>>,
    quit: Arc<std::sync::atomic::AtomicBool>,
    stop_on_install: Option<tokio_util::sync::CancellationToken>,
}

impl UpdatePort for TestPort {
    fn publish(&self, snapshot: &UpdaterSnapshot) {
        self.snapshots.lock().unwrap().push(snapshot.clone());
        if snapshot.restarting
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
        self.quit.store(true, std::sync::atomic::Ordering::Release);
    }
}

#[cfg(feature = "automation")]
struct TestTasks(
    tokio_util::sync::CancellationToken,
    tokio_util::task::TaskTracker,
);

#[cfg(feature = "automation")]
impl UpdateTasks for TestTasks {
    fn spawn_tracked(&self, task: impl Future<Output = ()> + Send + 'static) {
        drop(self.1.spawn(task));
    }

    fn shutdown_token(&self) -> tokio_util::sync::CancellationToken {
        self.0.clone()
    }
}

impl UpdateTasks for tokio::runtime::Handle {
    fn spawn_tracked(&self, task: impl Future<Output = ()> + Send + 'static) {
        drop(self.spawn(task));
    }
    fn shutdown_token(&self) -> tokio_util::sync::CancellationToken {
        tokio_util::sync::CancellationToken::new()
    }
}

impl UpdateTasks for tokio::runtime::Runtime {
    fn spawn_tracked(&self, task: impl Future<Output = ()> + Send + 'static) {
        drop(self.spawn(task));
    }

    fn shutdown_token(&self) -> tokio_util::sync::CancellationToken {
        tokio_util::sync::CancellationToken::new()
    }
}

type RecordedRequests = Arc<Mutex<Vec<(String, Vec<String>)>>>;

struct TestFeedServer {
    resume_archive: Option<oneshot::Sender<()>>,
    origin: String,
    requests: RecordedRequests,
    shutdown: Arc<std::sync::atomic::AtomicBool>,
    _worker: sigo_platform::worker::OwnedWorker,
}

impl Drop for TestFeedServer {
    fn drop(&mut self) {
        self.resume_archive.take();
        self.shutdown
            .store(true, std::sync::atomic::Ordering::Release);
        let _ = std::net::TcpStream::connect(self.origin.trim_start_matches("http://"));
        // The owned worker joins the listener after its shutdown wakeup.
    }
}

fn spawn_test_server(routes: BTreeMap<String, (u16, String, Vec<u8>)>) -> TestFeedServer {
    start_test_server(routes, false)
}

fn start_test_server(
    routes: BTreeMap<String, (u16, String, Vec<u8>)>,
    pause_archive: bool,
) -> TestFeedServer {
    let (resume, wait) = oneshot::channel::<()>();
    let mut wait = Some(wait);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let origin = format!("http://127.0.0.1:{}", addr.port());
    let requests = Arc::new(Mutex::new(Vec::new()));
    let shutdown = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let req_clone = Arc::clone(&requests);
    let shut_clone = Arc::clone(&shutdown);

    let worker = sigo_platform::worker::OwnedWorker::new("updater-test-feed", 1);
    worker.try_submit(move || {
        for stream in listener.incoming() {
            if shut_clone.load(std::sync::atomic::Ordering::Acquire) {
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

fn temp_data_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("sigo-updater-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn anonymous_check_downloads_verifies_archive_and_transitions_to_ready() {
    check_archive(false);
}

#[test]
fn a_stalled_download_accepts_dismissal_and_coalesces_duplicate_checks() {
    check_archive(true);
}

fn check_archive(pause_archive: bool) {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let dir = temp_data_dir(if pause_archive {
        "stalled"
    } else {
        "auto-download"
    });
    let (keypair, _) = ReleaseKeyPair::generate().unwrap();
    let archive_bytes = b"fake-signed-complete-app-tar-gz-payload".to_vec();
    let archive_sha = sha256_hex(&archive_bytes);

    let mut platforms = BTreeMap::new();
    platforms.insert(
        NSH_MACOS_ARM64_PLATFORM.to_owned(),
        NshPlatformAsset {
            url: "releases/v0.2.0/Sigo-0.2.0-macos-aarch64.tar.gz".to_owned(),
            sha256: Some(archive_sha),
            size: Some(archive_bytes.len() as u64),
        },
    );
    let manifest = NshManifest {
        id: NSH_DESKTOP_APP_ID.to_owned(),
        version: "0.2.0".to_owned(),
        notes: Some("Native updater release".to_owned()),
        release_notes_url: Some(
            "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0".to_owned(),
        ),
        platforms,
        package: None,
    };
    let manifest_bytes = serde_json::to_vec(&manifest).unwrap();
    let sig = sign_nsh_manifest(&manifest_bytes, &keypair);

    let mut routes = BTreeMap::new();
    routes.insert(
        "/latest.json".to_owned(),
        (200, "application/json".to_owned(), manifest_bytes),
    );
    routes.insert(
        "/latest.json.sig".to_owned(),
        (200, "text/plain".to_owned(), sig.into_bytes()),
    );
    routes.insert(
        "/releases/v0.2.0/Sigo-0.2.0-macos-aarch64.tar.gz".to_owned(),
        (200, "application/gzip".to_owned(), archive_bytes),
    );
    let mut server = start_test_server(routes, pause_archive);

    let shell = TestPort::default();
    let store = UpdaterStore::new(
        UpdaterConfig {
            current_version: "0.1.0".to_owned(),
            feed_url: format!("{}/latest.json", server.origin),
            public_key: Some(keypair.public_key_base64url()),
            data_dir: dir.clone(),
            disabled: false,
            allow_loopback_http: true,
        },
        shell.clone(),
        &rt,
    );

    rt.handle()
        .block_on(store.set_auto_check_preference(false))
        .unwrap();
    let initial = rt.block_on(store.start_check_and_download()).unwrap();
    assert_eq!(initial.state, UpdaterStateKind::Checking);
    let _ = rt.block_on(store.start_check(true)).unwrap();
    let _ = rt.block_on(store.start_check_and_download()).unwrap();
    let snap = rt.handle().block_on(async {
        let mut snapshots = store.subscribe_snapshots();
        if pause_archive {
            tokio::time::timeout(Duration::from_secs(2), async {
                snapshots
                    .wait_for(|snapshot| snapshot.state == UpdaterStateKind::Downloading)
                    .await
                    .unwrap();
                let dismissed = store.dismiss_update_prompt().await.unwrap();
                assert!(!dismissed.toast_visible);
                assert_eq!(dismissed.dismissed_version, "0.2.0");
                assert_eq!(store.start_check(true).await.unwrap(), dismissed);
                store
                    .record_window_context("/test".to_owned(), "here".to_owned(), None)
                    .await
                    .unwrap();
                server.resume_archive.take().unwrap().send(()).unwrap();
            })
            .await
            .unwrap();
        }
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let snapshot = snapshots.borrow_and_update().clone();
                if snapshot.state == UpdaterStateKind::ReadyToRestart
                    || snapshot.state == UpdaterStateKind::Error
                {
                    break snapshot;
                }
                snapshots.changed().await.unwrap();
            }
        })
        .await
        .unwrap()
    });
    assert_eq!(snap.state, UpdaterStateKind::ReadyToRestart);
    assert_eq!(snap.available_version, "0.2.0");
    assert_eq!(snap.progress_percent, 100);
    assert_eq!(snap.menu_label, "Restart to Update (v0.2.0)...");
    assert_eq!(snap.toast_visible, !pause_archive);

    // Verify anonymous requests (zero Authorization, Cookie, or x-sigo-* headers).
    let recorded = server.requests.lock().unwrap();
    assert_eq!(
        recorded
            .iter()
            .filter(|(path, _)| path == "/latest.json")
            .count(),
        1
    );
    assert_eq!(
        recorded
            .iter()
            .filter(|(path, _)| path.ends_with(".tar.gz"))
            .count(),
        1
    );
    assert!(recorded.len() >= 3);
    for (_path, headers) in recorded.iter() {
        assert!(!headers.iter().any(|h| h.starts_with("authorization:")));
        assert!(!headers.iter().any(|h| h.starts_with("cookie:")));
        assert!(!headers.iter().any(|h| h.starts_with("x-sigo-")));
    }

    assert_eq!(shell.snapshots.lock().unwrap().last(), Some(&snap));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn update_pages_open_over_http_only() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let shell = TestPort::default();
    let store = UpdaterStore::new(
        UpdaterConfig {
            current_version: "0.1.0".to_owned(),
            feed_url: String::new(),
            public_key: None,
            data_dir: std::env::temp_dir().join(format!("sigo-updater-{}", uuid::Uuid::new_v4())),
            disabled: true,
            allow_loopback_http: false,
        },
        shell.clone(),
        &rt,
    );
    assert!(matches!(
        rt.block_on(store.open_release_notes()),
        Err(UpdaterError::InvalidUrl)
    ));
    assert_eq!(shell.opened.lock().unwrap().len(), 0);
}

#[test]
fn signed_minimum_version_blocks_without_toast_and_rejects_tampered_policy() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let dir = temp_data_dir("min-version");
    let (keypair, _) = ReleaseKeyPair::generate().unwrap();
    let now = now_unix_secs();

    let policy = DesktopMinimumVersion {
        schema_version: MINIMUM_VERSION_SCHEMA_VERSION,
        channel: "stable".to_owned(),
        minimum_version: "0.2.0".to_owned(),
        published_at: format_rfc3339_utc(now - 60),
        expires_at: format_rfc3339_utc(now + 86_400),
        download_url: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0".to_owned(),
        release_notes_url: Some(
            "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0".to_owned(),
        ),
        reason: Some("Required upgrade".to_owned()),
    };
    let envelope = sign_minimum_version_with_options(&policy, &keypair, false).unwrap();

    let mut routes = BTreeMap::new();
    routes.insert(
        "/minimum-version.json".to_owned(),
        (
            200,
            "application/json".to_owned(),
            serde_json::to_vec(&envelope).unwrap(),
        ),
    );
    let server = spawn_test_server(routes);

    let shell = TestPort::default();
    let store = UpdaterStore::new(
        UpdaterConfig {
            current_version: "0.1.0".to_owned(),
            feed_url: format!("{}/latest.json", server.origin),
            public_key: Some(keypair.public_key_base64url()),
            data_dir: dir.clone(),
            disabled: false,
            allow_loopback_http: true,
        },
        shell.clone(),
        &rt,
    );

    let snap = rt.handle().block_on(store.run_check(true));
    assert_eq!(snap.state, UpdaterStateKind::MinimumVersionRequired);
    assert_eq!(snap.minimum_version, "0.2.0");
    assert!(snap.banner_required);
    assert!(!snap.toast_visible);
    rt.block_on(store.start_check_and_download()).unwrap();
    rt.handle().block_on(async {
        tokio::time::timeout(Duration::from_secs(10), async {
            while shell.opened.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
    });
    assert_eq!(
        shell.opened.lock().unwrap().first().unwrap(),
        "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0"
    );

    // Dismiss attempt is ignored for required minimum version.
    let after_dismiss = rt.handle().block_on(store.dismiss_update_prompt()).unwrap();
    assert!(after_dismiss.banner_required);
    assert_eq!(
        after_dismiss.state,
        UpdaterStateKind::MinimumVersionRequired
    );

    // Tampered policy signature is rejected cleanly.
    let mut tampered = envelope;
    tampered.signature = "A".repeat(86);
    let mut bad_routes = BTreeMap::new();
    bad_routes.insert(
        "/minimum-version.json".to_owned(),
        (
            200,
            "application/json".to_owned(),
            serde_json::to_vec(&tampered).unwrap(),
        ),
    );
    let bad_server = spawn_test_server(bad_routes);
    let bad_store = UpdaterStore::new(
        UpdaterConfig {
            current_version: "0.1.0".to_owned(),
            feed_url: format!("{}/latest.json", bad_server.origin),
            public_key: Some(keypair.public_key_base64url()),
            data_dir: dir.clone(),
            disabled: false,
            allow_loopback_http: true,
        },
        TestPort::default(),
        &rt,
    );
    let bad_snap = rt.handle().block_on(bad_store.run_check(true));
    assert_eq!(bad_snap.state, UpdaterStateKind::Error);
    assert!(!bad_snap.banner_required);
    assert_eq!(bad_snap.error_message, REDACTED_CHECK_ERROR);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn disabled_auto_update_makes_zero_network_requests_and_persists_0600_prefs() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let dir = temp_data_dir("disabled-prefs");
    let server = spawn_test_server(BTreeMap::new());
    let (keypair, _) = ReleaseKeyPair::generate().unwrap();

    let store = UpdaterStore::new(
        UpdaterConfig {
            current_version: "0.1.0".to_owned(),
            feed_url: format!("{}/latest.json", server.origin),
            public_key: Some(keypair.public_key_base64url()),
            data_dir: dir.clone(),
            disabled: true,
            allow_loopback_http: true,
        },
        TestPort::default(),
        &rt,
    );

    let snap = rt.handle().block_on(store.run_check(true));
    assert!(snap.disabled);
    assert_eq!(server.requests.lock().unwrap().len(), 0);

    let updated = rt
        .handle()
        .block_on(store.set_auto_check_preference(false))
        .unwrap();
    assert!(!updated.auto_check);
    assert_eq!(*store.subscribe_snapshots().borrow(), updated);
    let prefs_file = preferences_path(&dir);
    assert!(prefs_file.is_file());
    #[cfg(unix)]
    {
        let mode = fs::metadata(&prefs_file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }

    // Reloading preferences from the same data dir preserves autoCheck=false.
    let reloaded = UpdaterStore::new(
        UpdaterConfig {
            current_version: "0.1.0".to_owned(),
            feed_url: format!("{}/latest.json", server.origin),
            public_key: Some(keypair.public_key_base64url()),
            data_dir: dir.clone(),
            disabled: false,
            allow_loopback_http: true,
        },
        TestPort::default(),
        &rt,
    );
    assert!(!reloaded.snapshot().unwrap().auto_check);

    // Invalid semver dismissal returns stable generic error.
    assert!(matches!(
        rt.handle()
            .block_on(reloaded.dismiss_version("not-a-semver")),
        Err(UpdaterError::InvalidVersion)
    ));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn handoff_receipt_announces_update_complete_once_and_clears_file() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let dir = temp_data_dir("handoff-once");
    let receipt = UpdateHandoffReceipt {
        target_version: "0.2.0".to_owned(),
        release_notes_url: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0".to_owned(),
        route: "/computers/local".to_owned(),
        active_tab: "BBBB-tab".to_owned(),
        window_bounds: Some(WindowBounds {
            x: 41,
            y: 53,
            width: 1000,
            height: 740,
        }),
        silent: false,
    };
    write_handoff_receipt(&dir, &receipt).unwrap();
    #[cfg(unix)]
    {
        let mode = fs::metadata(handoff_path(&dir))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);
    }

    // Launch 1 on 0.2.0 consumes receipt and announces UpdateComplete once.
    let first = UpdaterStore::new(
        UpdaterConfig {
            current_version: "0.2.0".to_owned(),
            feed_url: OFFICIAL_UPDATE_FEED_URL.to_owned(),
            public_key: None,
            data_dir: dir.clone(),
            disabled: true,
            allow_loopback_http: false,
        },
        TestPort::default(),
        &rt,
    );
    assert_eq!(
        first.snapshot().unwrap().state,
        UpdaterStateKind::UpdateComplete
    );
    assert_eq!(first.restored_handoff().unwrap(), Some(receipt));
    assert!(!handoff_path(&dir).exists());

    // Launch 2 on 0.2.0 starts UpToDate (never announces twice).
    let second = UpdaterStore::new(
        UpdaterConfig {
            current_version: "0.2.0".to_owned(),
            feed_url: OFFICIAL_UPDATE_FEED_URL.to_owned(),
            public_key: None,
            data_dir: dir.clone(),
            disabled: true,
            allow_loopback_http: false,
        },
        TestPort::default(),
        &rt,
    );
    assert_eq!(second.snapshot().unwrap().state, UpdaterStateKind::UpToDate);
    assert_eq!(second.restored_handoff().unwrap(), None);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn background_errors_are_silent_while_manual_errors_are_redacted() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let dir = temp_data_dir("errors");
    let (keypair, _) = ReleaseKeyPair::generate().unwrap();

    let mut routes = BTreeMap::new();
    routes.insert(
        "/latest.json".to_owned(),
        (
            500,
            "application/json".to_owned(),
            b"{\"error\":\"internal_secret_backend_failure\"}".to_vec(),
        ),
    );
    let server = spawn_test_server(routes);

    let store = UpdaterStore::new(
        UpdaterConfig {
            current_version: "0.1.0".to_owned(),
            feed_url: format!("{}/latest.json", server.origin),
            public_key: Some(keypair.public_key_base64url()),
            data_dir: dir.clone(),
            disabled: false,
            allow_loopback_http: true,
        },
        TestPort::default(),
        &rt,
    );

    let bg = rt.handle().block_on(store.run_check(false));
    assert_eq!(bg.state, UpdaterStateKind::UpToDate);
    assert_eq!(bg.error_message, "");

    let manual = rt.handle().block_on(store.run_check(true));
    assert_eq!(manual.state, UpdaterStateKind::Error);
    assert_eq!(manual.error_message, REDACTED_CHECK_ERROR);
    assert!(
        !manual
            .error_message
            .contains("internal_secret_backend_failure")
    );

    let _ = fs::remove_dir_all(&dir);
}

fn offline_config(dir: &Path) -> UpdaterConfig {
    UpdaterConfig {
        current_version: "0.2.0".to_owned(),
        feed_url: "http://127.0.0.1:9/latest.json".to_owned(),
        public_key: Some("unused".to_owned()),
        data_dir: dir.to_owned(),
        disabled: false,
        allow_loopback_http: true,
    }
}

fn signed_feed(dir: &Path, keypair: &ReleaseKeyPair) -> (UpdaterConfig, TestFeedServer) {
    signed_feed_with_archive(dir, keypair, b"archive")
}

fn signed_feed_with_archive(
    dir: &Path,
    keypair: &ReleaseKeyPair,
    archive: &[u8],
) -> (UpdaterConfig, TestFeedServer) {
    let bytes = archive.to_vec();
    let asset = NshPlatformAsset {
        url: "Sigo-0.3.0.tar.gz".to_owned(),
        sha256: Some(sha256_hex(b"archive")),
        size: Some(bytes.len() as u64),
    };
    let manifest = NshManifest {
        id: NSH_DESKTOP_APP_ID.to_owned(),
        version: "0.3.0".to_owned(),
        notes: None,
        release_notes_url: None,
        platforms: BTreeMap::from([(NSH_MACOS_ARM64_PLATFORM.to_owned(), asset)]),
        package: None,
    };
    let json = serde_json::to_vec(&manifest).unwrap();
    let signature = sign_nsh_manifest(&json, keypair);
    let server = spawn_test_server(BTreeMap::from([
        (
            "/latest.json".to_owned(),
            (200, "application/json".to_owned(), json),
        ),
        (
            "/latest.json.sig".to_owned(),
            (200, "text/plain".to_owned(), signature.into_bytes()),
        ),
        (
            "/Sigo-0.3.0.tar.gz".to_owned(),
            (200, "application/gzip".to_owned(), bytes),
        ),
    ]));
    let config = UpdaterConfig {
        feed_url: format!("{}/latest.json", server.origin),
        public_key: Some(keypair.public_key_base64url()),
        ..offline_config(dir)
    };
    (config, server)
}

#[test]
fn a_device_gets_every_stage_of_the_update_it_asked_for() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let (keypair, _) = ReleaseKeyPair::generate().unwrap();
    let ask = |current: &str, feed: &str| {
        let dir = temp_data_dir("for-device");
        let (config, server) = signed_feed(&dir, &keypair);
        let store = UpdaterStore::new(
            UpdaterConfig {
                current_version: current.to_owned(),
                feed_url: format!("{}/{feed}", server.origin),
                ..config
            },
            TestPort::default(),
            &rt,
        );
        let stages = Mutex::new(Vec::new());
        rt.block_on(async {
            // The person chose to be asked, and the device asks on purpose.
            store.set_auto_check_preference(false).await.unwrap();
            store
                .update_for_device(false, |stage| stages.lock().unwrap().push(stage))
                .await;
        });
        let _ = fs::remove_dir_all(&dir);
        stages.into_inner().unwrap()
    };
    assert_eq!(ask("0.3.0", "latest.json"), [UpdateStage::UpToDate]);
    assert_eq!(ask("0.2.0", "missing.json"), [UpdateStage::Failed]);
    let mut updated = vec![UpdateStage::Downloading, UpdateStage::Installing];
    // The test program is not an app bundle, so only the scripted install succeeds.
    if cfg!(not(feature = "automation")) {
        updated.push(UpdateStage::Failed);
    }
    assert_eq!(ask("0.2.0", "latest.json"), updated);
}

#[tokio::test]
async fn a_device_waits_for_a_running_check_and_then_gets_its_own() {
    let dir = temp_data_dir("for-device-busy");
    let (keypair, _) = ReleaseKeyPair::generate().unwrap();
    let (config, _server) = signed_feed(&dir, &keypair);
    let store = UpdaterStore::new(
        config,
        TestPort::default(),
        &tokio::runtime::Handle::current(),
    );
    store.set_auto_check_preference(false).await.unwrap();
    // This check finds the update and leaves the download to the person.
    let started = store.start_check(true).await.unwrap();
    assert_eq!(started.state, UpdaterStateKind::Checking);
    let stages = Mutex::new(Vec::new());
    store
        .update_for_device(true, |stage| stages.lock().unwrap().push(stage))
        .await;
    assert!(
        stages
            .into_inner()
            .unwrap()
            .contains(&UpdateStage::Installing)
    );
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn an_archive_with_the_wrong_hash_is_never_staged_or_installed() {
    let dir = temp_data_dir("invalid-archive");
    let (keypair, _) = ReleaseKeyPair::generate().unwrap();
    let (config, _server) = signed_feed_with_archive(&dir, &keypair, b"changed");
    let store = UpdaterStore::new(
        config,
        TestPort::default(),
        &tokio::runtime::Handle::current(),
    );
    assert_eq!(store.run_check(true).await.state, UpdaterStateKind::Error);
    assert!(matches!(
        store.install_and_restart(false).await,
        Err(UpdaterError::NotReady)
    ));
    assert!(!dir.join("staged/Sigo-0.3.0-macos-aarch64.tar.gz").exists());
    assert!(!handoff_path(&dir).exists());
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn an_unwritable_preference_does_not_change_the_live_setting() {
    let dir = temp_data_dir("failed-write");
    let store = UpdaterStore::new(
        offline_config(&dir),
        TestPort::default(),
        &tokio::runtime::Handle::current(),
    );
    fs::create_dir(preferences_path(&dir)).unwrap();
    assert!(store.set_auto_check_preference(false).await.is_err());
    assert!(store.snapshot().unwrap().auto_check);
    assert!(store.subscribe_snapshots().borrow().auto_check);
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_burst_of_context_changes_waits_for_mailbox_space() {
    let dir = temp_data_dir("mailbox");
    let store = UpdaterStore::new(
        offline_config(&dir),
        TestPort::default(),
        &tokio::runtime::Handle::current(),
    );
    let mut writes = tokio::task::JoinSet::new();
    for seq in 0..actor::CAPACITY * 2 {
        let store = store.clone();
        writes.spawn(async move {
            store
                .record_window_context(format!("/step/{seq}"), "main".to_owned(), None)
                .await
        });
    }
    while let Some(result) = writes.join_next().await {
        result.unwrap().unwrap();
    }
    let _ = fs::remove_dir_all(&dir);
}

#[cfg(feature = "automation")]
#[tokio::test]
async fn shutdown_and_a_dropped_reply_do_not_interrupt_an_accepted_install() {
    let dir = temp_data_dir("install-shutdown");
    let runtime = TestTasks(
        tokio_util::sync::CancellationToken::new(),
        tokio_util::task::TaskTracker::new(),
    );
    let port = TestPort {
        stop_on_install: Some(runtime.0.clone()),
        ..TestPort::default()
    };
    let store = ready_store(&dir, port.clone(), &runtime).await;
    let mut snapshots = store.subscribe_snapshots();
    let install = store.install_and_restart(false);
    tokio::select! {
        biased;
        result = snapshots.wait_for(|snapshot| snapshot.restarting) => { assert!(result.is_ok()); }
        result = install => { result.unwrap(); }
    }
    tokio::time::timeout(Duration::from_secs(2), async {
        while snapshots.changed().await.is_ok() {}
    })
    .await
    .unwrap();
    runtime.1.close();
    runtime.1.wait().await;
    assert!(port.quit.load(std::sync::atomic::Ordering::Acquire));
    assert_eq!(
        fs::read_to_string(dir.join("test-installs.log")).unwrap(),
        "Front\n"
    );
    assert!(handoff_path(&dir).exists());
    assert!(matches!(
        store.start_check(true).await,
        Err(UpdaterError::Stopped)
    ));
    let _ = fs::remove_dir_all(&dir);
}

/// Stage through the signed feed, never by editing the owner's state.
async fn ready_store(dir: &Path, port: TestPort, runtime: &impl UpdateTasks) -> UpdaterStore {
    let (keypair, _) = ReleaseKeyPair::generate().unwrap();
    let (config, _server) = signed_feed(dir, &keypair);
    let store = UpdaterStore::new(config, port, runtime);
    assert_eq!(
        store.run_check(true).await.state,
        UpdaterStateKind::ReadyToRestart
    );
    store
}

fn attendance(windows: usize) -> Attendance {
    Attendance {
        open_windows: Box::new(move || windows),
        idle: Box::new(|| Duration::ZERO),
    }
}

#[test]
fn a_disabled_or_keyless_updater_has_no_background_work() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let dir = temp_data_dir("background-off");
    let has_task = |config| {
        let power = sigo_environment_client::PowerEvents::new().subscribe();
        UpdaterStore::new(config, TestPort::default(), &rt)
            .background_task(power, Arc::new(attendance(1)), Duration::ZERO)
            .is_some()
    };
    assert!(has_task(offline_config(&dir)));
    assert!(!has_task(UpdaterConfig {
        disabled: true,
        ..offline_config(&dir)
    }));
    assert!(!has_task(UpdaterConfig {
        public_key: None,
        ..offline_config(&dir)
    }));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn a_background_check_keeps_the_notice_of_a_completed_update() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let dir = temp_data_dir("background-notice");
    let (keypair, _) = ReleaseKeyPair::generate().unwrap();
    let receipt = UpdateHandoffReceipt {
        target_version: "0.2.0".to_owned(),
        release_notes_url: "https://github.com/sigoai/sigo/releases".to_owned(),
        route: "/computers/local".to_owned(),
        active_tab: String::new(),
        window_bounds: None,
        silent: true,
    };
    write_handoff_receipt(&dir, &receipt).unwrap();

    // The feed offers the running version.
    let manifest = NshManifest {
        id: NSH_DESKTOP_APP_ID.to_owned(),
        version: "0.2.0".to_owned(),
        notes: None,
        release_notes_url: None,
        platforms: BTreeMap::new(),
        package: None,
    };
    let bytes = serde_json::to_vec(&manifest).unwrap();
    let signature = sign_nsh_manifest(&bytes, &keypair);
    let json = "application/json".to_owned();
    let server = spawn_test_server(BTreeMap::from([
        ("/latest.json".to_owned(), (200, json.clone(), bytes)),
        (
            "/latest.json.sig".to_owned(),
            (200, json, signature.into_bytes()),
        ),
    ]));
    let store = UpdaterStore::new(
        UpdaterConfig {
            feed_url: format!("{}/latest.json", server.origin),
            public_key: Some(keypair.public_key_base64url()),
            ..offline_config(&dir)
        },
        TestPort::default(),
        &rt,
    );
    assert!(store.status.borrow().last_check.is_none());

    let after = rt.handle().block_on(store.run_check(false));
    assert_eq!(after.state, UpdaterStateKind::UpdateComplete);
    assert_eq!(after.release_notes_url, receipt.release_notes_url);
    assert!(store.status.borrow().last_check.is_some());

    let after = rt.handle().block_on(store.run_check(true));
    assert_eq!(after.state, UpdaterStateKind::UpToDate);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn a_failed_check_does_not_count_as_completed_and_keeps_an_available_update() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let dir = temp_data_dir("background-offline");
    let (keypair, _) = ReleaseKeyPair::generate().unwrap();
    let (config, server) = signed_feed(&dir, &keypair);
    let store = UpdaterStore::new(config, TestPort::default(), &rt);
    rt.block_on(store.set_auto_check_preference(false)).unwrap();
    assert_eq!(
        rt.block_on(store.run_check(true)).state,
        UpdaterStateKind::Available
    );
    let last_check = store.status.borrow().last_check;
    drop(server);
    let after = rt.handle().block_on(store.run_check(false));
    assert_eq!(after.state, UpdaterStateKind::Available);
    assert_eq!(store.status.borrow().last_check, last_check);
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_failed_install_is_not_tried_again_unasked() {
    let dir = temp_data_dir("install-failed");
    let store = ready_store(
        &dir,
        TestPort::default(),
        &tokio::runtime::Handle::current(),
    )
    .await;
    let candidate_archive = dir.join("staged/Sigo-0.3.0-macos-aarch64.tar.gz");
    fs::remove_file(candidate_archive).unwrap();
    assert!(store.can_install_unasked());
    assert!(store.install_and_restart(true).await.is_err());
    assert!(!store.can_install_unasked());
    let snapshot = store.snapshot().unwrap();
    assert_eq!(snapshot.state, UpdaterStateKind::ReadyToRestart);
    assert!(!snapshot.restarting);
    assert!(!handoff_path(&dir).exists());
    let _ = fs::remove_dir_all(&dir);
}

#[cfg(feature = "automation")]
#[test]
fn quitting_applies_a_ready_update_once_without_starting_sigo_again() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let dir = temp_data_dir("install-on-quit");
    let port = TestPort::default();
    let store = rt.block_on(ready_store(&dir, port.clone(), &rt));
    rt.handle().block_on(async {
        store.apply_on_quit().await;
        store.apply_on_quit().await;
    });
    let log = fs::read_to_string(dir.join("test-installs.log")).unwrap();
    assert_eq!(log, "Never\n");
    let receipt = consume_matching_handoff(&dir, "0.3.0").unwrap();
    assert!(receipt.silent);
    assert!(!store.snapshot().unwrap().restarting);
    assert!(!port.quit.load(std::sync::atomic::Ordering::Acquire));
    let _ = fs::remove_dir_all(&dir);
}

#[cfg(feature = "automation")]
#[test]
fn a_background_install_stops_when_the_user_comes_back() {
    let dir = temp_data_dir("install-abandoned");
    let rt = tokio::runtime::Runtime::new().unwrap();
    let store = rt.block_on(ready_store(&dir, TestPort::default(), &rt));
    let after = rt
        .block_on(store.request(Request::Install {
            silent: true,
            relaunch: Relaunch::Behind,
            unattended: Some((Arc::new(attendance(1)), Unattended::IdleWindow)),
        }))
        .unwrap();
    assert_eq!(after.state, UpdaterStateKind::ReadyToRestart);
    assert_eq!(after.error_message, "");
    assert!(!after.restarting);
    assert!(!handoff_path(&dir).exists());
    assert!(!dir.join("test-installs.log").exists());
    assert!(store.can_install_unasked());
    let _ = fs::remove_dir_all(&dir);
}
