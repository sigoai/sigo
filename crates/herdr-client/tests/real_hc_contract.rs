use herdr_client::events::{CoreEventNotification, CoreEventType};
use herdr_client::framing::Grid;
use herdr_client::labels::{HERDR_SEEN_LABEL, is_pinned, pin_label_patch};
use herdr_client::layout::{
    HERDR_APP_DOC_NAME, LayoutIntent, edit_layout_document, validate_layout_document,
};
use herdr_client::session::{CoreSession, CoreSessionOptions, HeartbeatTrigger};
use herdr_client::types::{
    CoreErrorKind, EventsSubscribeParams, InitialSize, LOCKED_HERDR_CORE_VERSION,
    LOCKED_OPENRPC_SHA256, TerminalListParams, TerminalReadParams, TerminalRunParams,
    TerminalState,
};
use herdr_client::viewer::{TerminalViewer, ViewerEvent, ViewerOptions};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

fn find_hc_binary() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("SIGO_TEST_HC") {
        let p = PathBuf::from(explicit);
        assert!(
            p.is_file(),
            "SIGO_TEST_HC points to missing file: {}",
            p.display()
        );
        return Some(p);
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join("hc");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    assert!(
        std::env::var_os("CI").is_none(),
        "CI requires SIGO_TEST_HC or `hc` on PATH for real-hc contract tests."
    );
    eprintln!("skipping real-hc contract test: neither SIGO_TEST_HC nor `hc` on PATH is available");
    None
}

struct IsolatedHc {
    hc: PathBuf,
    root: PathBuf,
    session: String,
    socket: PathBuf,
}

impl IsolatedHc {
    fn start(hc: PathBuf) -> Self {
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let idx = COUNTER.fetch_add(1, Ordering::Relaxed);
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis()
            % 1_000_000;
        let root = PathBuf::from(format!("/tmp/sigo-hc-{}-{idx}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).expect("create isolated hc temp dir");
        let session = format!("sigo-rt-{idx}");
        let socket = root.join("hc.sock");

        let iso = Self {
            hc,
            root,
            session,
            socket,
        };
        let out = iso
            .command()
            .args(["server", "start"])
            .output()
            .expect("spawn hc server start");
        assert!(
            out.status.success(),
            "hc server start failed: stdout={} stderr={}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(
            iso.socket.exists(),
            "expected isolated hc socket at {}",
            iso.socket.display()
        );
        iso
    }

    fn command(&self) -> Command {
        let mut cmd = Command::new(&self.hc);
        for var in [
            "HC_SOCKET",
            "HC_SESSION",
            "HC_TERMINAL_SOCKET",
            "HC_TERMINAL_ID",
            "HC_SCOPE",
            "SIGO_CORE_SOCKETS",
        ] {
            cmd.env_remove(var);
        }
        cmd.env("HOME", &self.root)
            .env("XDG_RUNTIME_DIR", &self.root)
            .env("XDG_CONFIG_HOME", &self.root)
            .env("XDG_STATE_HOME", &self.root)
            .env("XDG_DATA_HOME", &self.root)
            .env("XDG_CACHE_HOME", &self.root)
            .env("HC_SESSION", &self.session)
            .env("HC_SOCKET", &self.socket);
        cmd
    }

    fn socket(&self) -> &Path {
        &self.socket
    }
}

impl Drop for IsolatedHc {
    fn drop(&mut self) {
        let _ = self.command().args(["server", "stop"]).output();
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

#[test]
fn locked_hc_binary_matches_herdr_lock_version_and_openrpc_sha256() {
    let Some(hc) = find_hc_binary() else {
        return;
    };

    let version_out = Command::new(&hc)
        .arg("--version")
        .output()
        .expect("run hc --version");
    assert!(version_out.status.success());
    let version = String::from_utf8_lossy(&version_out.stdout)
        .trim()
        .to_owned();
    assert_eq!(
        version,
        format!("hc {LOCKED_HERDR_CORE_VERSION}"),
        "installed hc binary version must match herdr.lock.toml"
    );

    let schema_out = Command::new(&hc)
        .args(["schema", "--json"])
        .output()
        .expect("run hc schema --json");
    assert!(schema_out.status.success());
    let actual_sha = sha256_hex(&schema_out.stdout);
    assert_eq!(
        actual_sha, LOCKED_OPENRPC_SHA256,
        "hc schema --json SHA-256 must match herdr.lock.toml"
    );
}

#[tokio::test]
async fn real_hc_contract_list_attach_resize_events_doc_cas_and_handoff() {
    let Some(hc) = find_hc_binary() else {
        return;
    };
    let core = IsolatedHc::start(hc);

    // 1. Connect in framed mode and check server status + active liveness probe.
    let session = CoreSession::connect(
        core.socket(),
        CoreSessionOptions {
            framed: true,
            require_framed: true,
            idle_heartbeat: None,
            ..Default::default()
        },
    )
    .await
    .expect("connect framed CoreSession to isolated hc");
    assert!(session.is_framed());
    let probe = session
        .probe_now(HeartbeatTrigger::Manual)
        .await
        .expect("manual liveness probe");
    assert_eq!(&probe.id, session.core_id());

    let status = session.server_status().await.expect("server.status");
    assert_eq!(status.core.id, session.core_id().as_str());

    let initial_list = session
        .terminal_list(TerminalListParams::default())
        .await
        .expect("initial terminal.list");
    assert_eq!(
        initial_list.terminals,
        Vec::<herdr_client::types::Terminal>::new()
    );

    // 2. Subscribe to terminal + herdr-app document events.
    let mut sub = session
        .subscribe_events(
            EventsSubscribeParams {
                children_of: None,
                docs: Some(vec![HERDR_APP_DOC_NAME.to_owned()]),
                labels: None,
                terminal: None,
            },
            None,
        )
        .await
        .expect("events.subscribe");
    assert!(sub.channel().is_some());

    // Also subscribe without doc filter so we receive terminal lifecycle events too.
    let mut term_sub = session
        .subscribe_events(EventsSubscribeParams::default(), None)
        .await
        .expect("terminal events.subscribe");
    assert!(term_sub.channel().is_some());

    // 3. Start a live terminal and verify `terminal.list`, `events.subscribe`, and `terminal.label`.
    let mut init_labels = BTreeMap::new();
    init_labels.insert(HERDR_SEEN_LABEL.to_owned(), "0".to_owned());
    let run = session
        .terminal_run(TerminalRunParams {
            argv: Some(vec!["/bin/sh".to_owned()]),
            cwd: Some("/tmp".to_owned()),
            labels: Some(init_labels),
            no_notify: Some(true),
            no_parent: Some(true),
            size: Some(InitialSize { cols: 80, rows: 24 }),
            ..Default::default()
        })
        .await
        .expect("terminal.run");
    let addr = run.address.clone();
    assert_eq!(run.state, TerminalState::Live);

    let list_after_run = session
        .terminal_list(TerminalListParams::default())
        .await
        .expect("terminal.list after run");
    assert!(
        list_after_run.terminals.iter().any(|t| t.address == addr),
        "terminal.list must contain newly started terminal {addr}"
    );

    // Wait for `created` event on terminal subscription.
    let mut saw_created = false;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while tokio::time::Instant::now() < deadline {
        if let Ok(Some(Ok(CoreEventNotification::Event {
            event_type: CoreEventType::Created { .. },
            terminal,
            ..
        }))) = tokio::time::timeout(Duration::from_millis(500), term_sub.next_event()).await
            && terminal == addr
        {
            saw_created = true;
            break;
        }
    }
    assert!(
        saw_created,
        "events.subscribe must report `created` for {addr}"
    );

    // Pin via `herdr.pinned=1` label and verify `labels` event.
    let labeled = session
        .terminal_label(&addr, pin_label_patch(true))
        .await
        .expect("terminal.label pin");
    assert!(is_pinned(&labeled.labels));

    // 4. Attach active viewer, send RESIZE to 111x33, run `stty size`, verify PTY dimensions & bytes!
    let mut viewer = TerminalViewer::open_active(
        &session,
        &addr,
        ViewerOptions {
            initial_grid: Grid { cols: 80, rows: 24 },
            ..Default::default()
        },
    )
    .await
    .expect("terminal.attach active");

    viewer
        .send_resize(Grid {
            cols: 111,
            rows: 33,
        })
        .expect("send RESIZE frame");
    // Give the PTY a brief beat to apply TIOCSWINSZ, then ask the shell for `stty size`.
    tokio::time::sleep(Duration::from_millis(50)).await;
    viewer
        .send_input(b"stty size\n")
        .expect("send stty size input");

    let mut captured = Vec::new();
    let resize_deadline = tokio::time::Instant::now() + Duration::from_secs(4);
    while tokio::time::Instant::now() < resize_deadline {
        if let Ok(Some(Ok(ViewerEvent::Data(chunk)))) =
            tokio::time::timeout(Duration::from_millis(400), viewer.next_event()).await
        {
            captured.extend_from_slice(&chunk);
            if String::from_utf8_lossy(&captured).contains("33 111") {
                break;
            }
        }
    }
    let output_text = String::from_utf8_lossy(&captured);
    assert!(
        output_text.contains("33 111"),
        "expected PTY stty size output `33 111`, captured: {output_text:?}"
    );
    let after_resize = session.terminal_get(&addr).await.expect("terminal.get");
    assert_eq!(after_resize.cols, 111);
    assert_eq!(after_resize.rows, 33);
    viewer.close();

    // 5. `doc.get` + `doc.set` round-trip + CAS version conflict + `doc` event on `events.subscribe`!
    let doc0 = session
        .doc_get(HERDR_APP_DOC_NAME)
        .await
        .expect("doc.get initial");
    assert_eq!(doc0.version, 0);
    assert!(doc0.value.is_null());

    let initial_layout = json!({
        "x-herdr-extra": "keep-me",
        "spaces": [{
            "id": "sp1",
            "name": "Initial",
            "tabs": [{
                "id": "tb1",
                "root": {
                    "id": "tb1",
                    "type": "row",
                    "children": [{
                        "id": "p1",
                        "type": "block",
                        "content": { "terminal": addr }
                    }]
                }
            }]
        }]
    });
    validate_layout_document(&initial_layout).unwrap();
    let set1 = session
        .doc_set(HERDR_APP_DOC_NAME, 0, initial_layout.clone())
        .await
        .expect("doc.set v0 -> v1");
    assert_eq!(set1.version, 1);

    let mut saw_doc_event = false;
    let doc_deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while tokio::time::Instant::now() < doc_deadline {
        if let Ok(Some(Ok(CoreEventNotification::Event {
            event_type: CoreEventType::Doc { .. },
            ..
        }))) = tokio::time::timeout(Duration::from_millis(400), sub.next_event()).await
        {
            saw_doc_event = true;
            break;
        }
    }
    assert!(
        saw_doc_event,
        "events.subscribe(docs=['herdr-app']) must emit doc event"
    );

    let doc1 = session
        .doc_get(HERDR_APP_DOC_NAME)
        .await
        .expect("doc.get v1");
    assert_eq!(doc1.version, 1);
    let edit = edit_layout_document(
        doc1.version,
        Some(&doc1.value),
        1,
        &LayoutIntent::Rename {
            space_id: "sp1".parse().unwrap(),
            tab_id: None,
            name: "Renamed".into(),
        },
        None,
    );
    let next_layout = edit.after.expect("rename produces updated layout");
    let set2 = session
        .doc_set(HERDR_APP_DOC_NAME, 1, next_layout)
        .await
        .expect("doc.set v1 -> v2");
    assert_eq!(set2.version, 2);

    // Stale CAS write at version 1 must fail with CoreErrorKind::Conflict!
    let cas_err = session
        .doc_set(HERDR_APP_DOC_NAME, 1, initial_layout)
        .await
        .expect_err("stale doc.set must fail with CAS conflict");
    assert!(
        cas_err.is_conflict(),
        "expected conflict error, got {cas_err:?}"
    );
    assert!(matches!(
        cas_err,
        herdr_client::error::CoreError::Rpc(rpc) if rpc.kind == CoreErrorKind::Conflict
    ));

    // Verify `x-herdr-extra` survived the round-trip through real hc!
    let doc2 = session
        .doc_get(HERDR_APP_DOC_NAME)
        .await
        .expect("doc.get v2");
    assert_eq!(doc2.value["x-herdr-extra"], json!("keep-me"));
    assert_eq!(doc2.value["spaces"][0]["name"], json!("Renamed"));

    // 6. Plain mode (framed: false) connection against the same live hc.
    let plain_session = CoreSession::connect(
        core.socket(),
        CoreSessionOptions {
            framed: false,
            idle_heartbeat: None,
            ..Default::default()
        },
    )
    .await
    .expect("connect plain-mode session");
    assert!(!plain_session.is_framed());
    let plain_doc = plain_session
        .doc_get(HERDR_APP_DOC_NAME)
        .await
        .expect("plain doc.get");
    assert_eq!(plain_doc.version, 2);
    plain_session.close("done");

    // 7. Live connection fd handoff against real hc (no re-hello!).
    sub.close();
    term_sub.close();
    let handoff = session.export_handoff().await.expect("export handoff");
    let adopted = CoreSession::adopt_handoff(
        handoff,
        &CoreSessionOptions {
            idle_heartbeat: None,
            ..Default::default()
        },
    )
    .expect("adopt handoff");
    let after_handoff = adopted
        .terminal_list(TerminalListParams::default())
        .await
        .expect("terminal.list after handoff");
    assert!(after_handoff.terminals.iter().any(|t| t.address == addr));

    // Cleanup live terminal cleanly.
    let _ = adopted.terminal_kill(&addr).await;
    adopted.close("done");
}

fn ends_with_the_cursor(paint: &[u8]) -> bool {
    let paint = String::from_utf8_lossy(paint);
    let (_, last) = paint.rsplit_once('H').unwrap();
    last.split('\x1b').skip(1).all(|it| it.starts_with('['))
}

/// The core sends a paint in pieces of 16 KiB, and says nowhere how many there are.
#[tokio::test]
async fn the_first_paint_of_a_full_screen_comes_whole() {
    let Some(hc) = find_hc_binary() else {
        return;
    };
    let core = IsolatedHc::start(hc);
    let options = CoreSessionOptions {
        framed: true,
        require_framed: true,
        idle_heartbeat: None,
        ..Default::default()
    };
    let session = CoreSession::connect(core.socket(), options).await.unwrap();
    let mut cut_characters = 0;
    for shift in 0..3 {
        // Characters of three bytes, at another place of the piece each time. The cursor is hidden once.
        let draw = format!(
            r#"$| = 1; print "\e[?1049h\e[?2004h\e[H", "x" x {shift}, "\r\n";
            for my $row (1 .. 100) {{
                print map({{ "\e[38;2;$row;$_;9m\xe4\xbf\xae\xe2\x94\x80" }} 1 .. 60), "\e[0m\r\n";
            }}
            print "the last line\e[3;5H\e[?25{}"; sleep 600"#,
            if shift == 1 { "l" } else { "h" }
        );
        let run = TerminalRunParams {
            argv: Some(vec!["perl".to_owned(), "-e".to_owned(), draw]),
            ..Default::default()
        };
        let address = session.terminal_run(run).await.unwrap().address;
        let read = async || {
            let params = TerminalReadParams {
                caller: None,
                lines: Some(0),
                terminal: address.clone(),
            };
            session.terminal_read(params).await.unwrap().text
        };
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while !read().await.contains("the last line") {
            assert!(tokio::time::Instant::now() < deadline, "never drawn");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let observe =
            || TerminalViewer::observe(&session, address.as_str(), ViewerOptions::default());

        let mut viewer = observe().await.unwrap();
        for _ in 0..5 {
            let event = viewer.next_event().await.unwrap().unwrap();
            if let ViewerEvent::Data(piece) = event {
                let ends_inside = std::str::from_utf8(&piece)
                    .is_err_and(|error| error.valid_up_to() > 0 && error.error_len().is_none());
                cut_characters += usize::from(ends_inside);
            }
        }
        for _ in 0..5 {
            let paint = observe().await.unwrap().first_paint().await.unwrap();
            assert!(paint.len() > 5 * 16 * 1024, "{}", paint.len());
            let paint = String::from_utf8(paint).unwrap();
            assert_eq!(paint.matches("\u{4fee}").count(), 6000);
            assert_eq!(paint.matches("\u{2500}").count(), 6000);
            let (_, end) = paint.split_once("the last line").unwrap();
            assert!(end.contains("\x1b[3;5H"), "{end:?}");
        }
        session.terminal_kill(&address).await.unwrap();
    }
    assert!(cut_characters > 0, "no piece ended inside a character");

    // A screen of one line is whole as well, and so is an empty one.
    for script in ["printf 'hi\\n$ '; exec sleep 600", "exec sleep 600"] {
        let run = TerminalRunParams {
            argv: Some(vec![
                "/bin/sh".to_owned(),
                "-c".to_owned(),
                script.to_owned(),
            ]),
            ..Default::default()
        };
        let address = session.terminal_run(run).await.unwrap().address;
        let viewer = TerminalViewer::observe(&session, address, ViewerOptions::default());
        let mut viewer = viewer.await.unwrap();
        let paint = tokio::time::timeout(Duration::from_secs(1), viewer.first_paint()).await;
        let paint = paint.expect("no end was found").unwrap();
        assert!(ends_with_the_cursor(&paint), "{paint:?}");
    }
}
