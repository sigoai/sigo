use std::collections::BTreeMap;
use std::io::{Read as _, Write as _};
use std::net::TcpListener;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt as _;
use std::sync::Mutex as StdMutex;

use sigo_release::{
    DesktopMinimumVersion, MINIMUM_VERSION_SCHEMA_VERSION, NSH_DESKTOP_APP_ID,
    NSH_MACOS_ARM64_PLATFORM, NshManifest, NshPlatformAsset, ReleaseKeyPair, format_rfc3339_utc,
    now_unix_secs, sha256_hex, sign_minimum_version_with_options, sign_nsh_manifest,
};

use super::files::preferences_path;
use super::*;

type RecordedRequests = Arc<StdMutex<Vec<(String, Vec<String>)>>>;

struct TestFeedServer {
    origin: String,
    requests: RecordedRequests,
    shutdown: Arc<std::sync::atomic::AtomicBool>,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl Drop for TestFeedServer {
    fn drop(&mut self) {
        self.shutdown
            .store(true, std::sync::atomic::Ordering::Release);
        let _ = std::net::TcpStream::connect(self.origin.trim_start_matches("http://"));
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

fn spawn_test_server(routes: BTreeMap<String, (u16, String, Vec<u8>)>) -> TestFeedServer {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let origin = format!("http://127.0.0.1:{}", addr.port());
    let requests = Arc::new(StdMutex::new(Vec::new()));
    let shutdown = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let req_clone = Arc::clone(&requests);
    let shut_clone = Arc::clone(&shutdown);

    let handle = std::thread::spawn(move || {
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
            let raw = String::from_utf8_lossy(&buf[..n]);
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
            let _ = stream.write_all(&body);
            let _ = stream.flush();
        }
    });

    TestFeedServer {
        origin,
        requests,
        shutdown,
        handle: Some(handle),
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
    rt: ShellRuntime,
    dir: PathBuf,
    shell: ShellStore,
    store: UpdaterStore,
    server: TestFeedServer,
}

impl Drop for Scene {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

impl Scene {
    fn new(keypair: &ReleaseKeyPair, routes: Routes) -> Self {
        Self::with(keypair, routes, |config| config)
    }

    fn with(
        keypair: &ReleaseKeyPair,
        routes: Routes,
        change: impl FnOnce(UpdaterConfig) -> UpdaterConfig,
    ) -> Self {
        let server = spawn_test_server(routes);
        let dir = std::env::temp_dir().join(format!("sigo-updater-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let shell = ShellStore::new();
        let config = change(UpdaterConfig {
            current_version: "0.1.0".to_owned(),
            feed_url: format!("{}/latest.json", server.origin),
            public_key: Some(keypair.public_key_base64url()),
            data_dir: dir.clone(),
            disabled: false,
            allow_loopback_http: true,
        });
        Self {
            rt: ShellRuntime::new().unwrap(),
            store: UpdaterStore::new(config, shell.clone()),
            dir,
            shell,
            server,
        }
    }

    fn check(&self, manual: bool) -> UpdaterSnapshot {
        self.rt.handle().block_on(self.store.check(manual));
        self.store.snapshot()
    }

    fn update(&self) -> UpdaterSnapshot {
        self.rt.handle().block_on(self.store.download_newest());
        self.store.snapshot()
    }

    fn requests(&self, path: &str) -> usize {
        let requests = self.server.requests.lock().unwrap();
        requests.iter().filter(|(asked, _)| asked == path).count()
    }

    fn installs(&self) -> String {
        fs::read_to_string(self.dir.join("test-installs.log")).unwrap_or_default()
    }

    fn fail_installs(&self) {
        if let Some(Installer::Recorded { fails, .. }) = self.store.installer() {
            fails.store(true, std::sync::atomic::Ordering::Release);
        }
    }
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

#[test]
fn a_background_check_gets_the_update_ready_and_leaves_no_archive() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    let snapshot = scene.check(false);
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
    let labels = scene
        .shell
        .with_hooks(|hooks| hooks.tray.labels.clone())
        .unwrap();
    assert_eq!(
        labels,
        ["Open Sigo", "Restart to Update (v0.2.0)", "Quit Sigo"]
    );
}

#[test]
fn a_download_never_passes_through_an_offer_that_would_flash() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    let mut snapshots = scene.store.subscribe_snapshots();
    let seen = scene.rt.handle().block_on(async {
        let check = scene.store.check(false);
        let watch = async {
            let mut seen = Vec::new();
            while snapshots.changed().await.is_ok() {
                let state = snapshots.borrow_and_update().state.clone();
                let done = state == ready();
                seen.push(state);
                if done {
                    break;
                }
            }
            seen
        };
        tokio::join!(check, watch).1
    });
    assert!(
        !seen
            .iter()
            .any(|state| matches!(state, UpdateState::Available { .. })),
        "{seen:?}"
    );
}

#[test]
fn without_automatic_downloads_the_user_starts_the_download() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.store.set_auto_check_preference(false).unwrap();
    let available = UpdateState::Available {
        version: "0.2.0".to_owned(),
        self_install: true,
    };
    assert_eq!(scene.check(false).state, available);
    assert_eq!(scene.requests(&format!("/{ARCHIVE_PATH}")), 0);
    scene.store.mark_announced().unwrap();
    let updated = scene.update();
    assert_eq!(updated.state, ready());
    // Told about the offer, and now about the version that is ready.
    assert!(updated.announce);
    // It took the version that the check found.
    assert_eq!(scene.requests("/latest.json"), 1);
}

#[test]
fn update_now_checks_first_when_nothing_is_known() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    assert_eq!(scene.update().state, ready());
}

#[test]
fn a_check_says_that_this_version_is_the_newest() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.1.0", b"archive"));
    assert_eq!(
        scene.store.snapshot().state,
        UpdateState::UpToDate { confirmed: false }
    );
    assert_eq!(
        scene.check(true).state,
        UpdateState::UpToDate { confirmed: true }
    );
}

#[test]
fn an_archive_that_is_not_the_signed_one_is_refused() {
    let keypair = keypair();
    let mut routes = feed_routes(&keypair, "0.2.0", b"archive");
    routes.insert(format!("/{ARCHIVE_PATH}"), json_route(b"another".to_vec()));
    let scene = Scene::new(&keypair, routes);
    assert_eq!(scene.check(false).state, failed(UpdateStep::Download));
    assert!(!downloads_dir(&scene.dir).exists());
}

#[test]
fn a_required_version_updates_like_any_other() {
    let keypair = keypair();
    let mut routes = feed_routes(&keypair, "0.2.0", b"archive");
    routes.insert(
        "/minimum-version.json".to_owned(),
        minimum_version_route(&keypair),
    );
    let scene = Scene::new(&keypair, routes);
    let snapshot = scene.check(false);
    assert_eq!(snapshot.required_version.as_deref(), Some("0.2.0"));
    assert_eq!(snapshot.state, ready());
}

#[test]
fn a_required_version_that_the_feed_lacks_opens_its_page() {
    let keypair = keypair();
    let mut routes = feed_routes(&keypair, "0.1.0", b"archive");
    routes.insert(
        "/minimum-version.json".to_owned(),
        minimum_version_route(&keypair),
    );
    let scene = Scene::new(&keypair, routes);
    let snapshot = scene.update();
    assert_eq!(snapshot.required_version.as_deref(), Some("0.2.0"));
    assert_eq!(snapshot.menu_label, "Update Required (v0.2.0)...");
    assert_eq!(scene.shell.snapshot().unwrap().last_external_url, NOTES_URL);
}

#[test]
fn a_policy_with_a_wrong_signature_requires_nothing() {
    let keys = keypair();
    let mut routes = feed_routes(&keys, "0.2.0", b"archive");
    routes.insert(
        "/minimum-version.json".to_owned(),
        minimum_version_route(&keypair()),
    );
    let snapshot = Scene::new(&keys, routes).check(true);
    assert_eq!(snapshot.required_version, None);
    assert_eq!(snapshot.state, failed(UpdateStep::Check));
}

#[test]
fn only_a_check_that_the_user_asked_for_shows_its_failure() {
    let keypair = keypair();
    let scene = Scene::new(
        &keypair,
        BTreeMap::from([("/latest.json".to_owned(), (500, String::new(), Vec::new()))]),
    );
    assert_eq!(
        scene.check(false).state,
        UpdateState::UpToDate { confirmed: false }
    );
    assert_eq!(scene.check(true).state, failed(UpdateStep::Check));
    assert!(scene.store.last_check().is_none());
}

#[test]
fn a_failed_background_check_keeps_the_offer() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, BTreeMap::new());
    let offer = UpdateState::Available {
        version: "0.2.0".to_owned(),
        self_install: true,
    };
    scene
        .store
        .mutate(|inner| inner.state = offer.clone())
        .unwrap();
    assert_eq!(scene.check(false).state, offer);
}

#[test]
fn turned_off_updates_send_nothing() {
    let keypair = keypair();
    let scene = Scene::with(
        &keypair,
        feed_routes(&keypair, "0.2.0", b"archive"),
        |config| UpdaterConfig {
            disabled: true,
            ..config
        },
    );
    let snapshot = scene.check(true);
    assert!(snapshot.disabled);
    assert!(!snapshot.menu_enabled);
    scene.update();
    assert_eq!(scene.server.requests.lock().unwrap().len(), 0);
}

#[test]
fn updates_need_a_key_to_run_by_themselves() {
    let config = UpdaterStore::disabled(ShellStore::new()).config;
    let config = UpdaterConfig {
        disabled: false,
        public_key: Some("key".to_owned()),
        ..(*config).clone()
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

#[test]
fn what_the_user_chose_and_was_told_outlives_a_restart() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.store.set_auto_check_preference(false).unwrap();
    assert!(scene.check(false).announce);
    scene.store.mark_announced().unwrap();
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

    let again = UpdaterStore::new((*scene.store.config).clone(), ShellStore::new());
    assert!(!again.snapshot().auto_check);
    scene.rt.handle().block_on(again.check(false));
    assert!(!again.snapshot().announce);
}

#[test]
fn an_update_is_announced_by_the_launch_after_it_only() {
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
    let launch = || {
        UpdaterStore::new(
            UpdaterConfig {
                current_version: "0.2.0".to_owned(),
                ..(*scene.store.config).clone()
            },
            scene.shell.clone(),
        )
    };
    let first = launch();
    assert!(first.snapshot().just_updated);
    assert_eq!(first.restored_handoff().unwrap(), Some(receipt()));
    // A check does not take the news away before anyone read it.
    scene.rt.handle().block_on(first.check(false));
    assert!(first.snapshot().just_updated);
    first.open_release_notes().unwrap();
    assert_eq!(scene.shell.snapshot().unwrap().last_external_url, NOTES_URL);
    first.clear_just_updated().unwrap();
    assert!(!first.snapshot().just_updated);

    assert!(!launch().snapshot().just_updated);
}

#[test]
fn an_install_that_fails_leaves_sigo_running_and_waits_for_the_user() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.fail_installs();
    assert_eq!(scene.check(false).state, ready());
    let install = scene.store.install_and_restart(false);
    assert!(matches!(
        scene.rt.handle().block_on(install),
        Err(UpdaterError::InstallFailed)
    ));
    assert_eq!(scene.store.snapshot().state, failed(UpdateStep::Install));
    assert!(!handoff_path(&scene.dir).exists());
    assert!(!*scene.shell.subscribe_quit().borrow());

    // The same version is offered, but not downloaded again by itself.
    assert!(matches!(
        scene.check(false).state,
        UpdateState::Available { .. }
    ));
    assert_eq!(scene.update().state, ready());
}

#[test]
fn quitting_applies_a_ready_update_once_without_starting_sigo_again() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.check(false);
    scene.rt.handle().block_on(async {
        scene.store.apply_on_quit().await;
        scene.store.apply_on_quit().await;
    });
    assert_eq!(scene.installs(), "Never\n");
    assert!(
        consume_matching_handoff(&scene.dir, "0.2.0")
            .unwrap()
            .silent
    );
    assert!(!*scene.shell.subscribe_quit().borrow());
}

#[test]
fn a_restart_the_user_asked_for_comes_back_in_front() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    scene.check(false);
    let install = scene.store.install_and_restart(false);
    scene.rt.handle().block_on(install).unwrap();
    assert_eq!(scene.installs(), "Front\n");
    assert!(*scene.shell.subscribe_quit().borrow());
}

#[test]
fn update_pages_open_over_http_only() {
    let shell = ShellStore::new();
    let store = UpdaterStore::disabled(shell.clone());
    assert!(matches!(
        store.open_url("mailto:a@b.c"),
        Err(UpdaterError::InvalidUrl)
    ));
    let opened = shell.with_hooks(|hooks| hooks.opened_urls.len()).unwrap();
    assert_eq!(opened, 0);
}

#[test]
fn the_tray_changes_only_with_what_it_shows() {
    let keypair = keypair();
    let scene = Scene::new(&keypair, feed_routes(&keypair, "0.2.0", b"archive"));
    let mut tray = scene.shell.subscribe_tray_projection();
    let item = |tray: &crate::state::TrayProjection| {
        tray.items
            .iter()
            .find(|item| item.id == "desktop-update-action")
            .map(|item| (item.label.clone(), item.action.clone()))
    };
    scene.store.set_auto_check_preference(false).unwrap();
    assert!(!tray.has_changed().unwrap());

    scene.check(false);
    let download = Some((
        "Download Update (v0.2.0)".to_owned(),
        "update-download".to_owned(),
    ));
    assert_eq!(item(&tray.borrow_and_update()), download);

    // Menu status sync preserves the updater action and publishes only the status change.
    let menu = crate::menu_bar::MenuBarController::new(scene.shell.clone());
    let running = crate::host_service::HostService::Running;
    menu.sync_tray(&running, true, false).unwrap();
    assert_eq!(item(&tray.borrow_and_update()), download);
    scene.store.mark_announced().unwrap();
    assert!(!tray.has_changed().unwrap());

    scene.update();
    assert_eq!(
        item(&tray.borrow_and_update()),
        Some((
            "Restart to Update (v0.2.0)".to_owned(),
            "update-install".to_owned(),
        ))
    );
}
