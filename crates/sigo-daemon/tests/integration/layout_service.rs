//! Integration tests for `sigo.layout.v1.LayoutService` (`ReadLayout`, `EditLayout`, `WatchLayout`)
//! over a real `sigo-daemon` local Unix socket and an isolated `herdr-core` (SIGO-841, ADR-0072).

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use herdr_client::session::{CoreSession, CoreSessionOptions};
use serde_json::{Value, json};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_daemon::{CoreConfig, DaemonOptions, DaemonRestartOutcome, RunningDaemon, start_daemon};
use sigo_host_state::ensure_private_socket_dir;
use sigo_protocol::environment::v1::CoreSourceKind;
use sigo_protocol::layout::v1::{
    CloseDisposition, CloseTabIntent, CommandLaunch, CreateTerminalIntent, EditLayoutRequest,
    EditLayoutResponse, ReadLayoutRequest, ReadLayoutResponse, RenameIntent, TabPlacement,
    TerminalLaunch, TerminalPlacement, WatchLayoutRequest, WatchLayoutResponse,
    edit_layout_request, edit_layout_response, layout_service::methods as layout_methods,
    terminal_launch, terminal_placement,
};
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError, StatusCode};
use sigo_types::error::codes;
use tokio::net::UnixStream;
use uuid::Uuid;

fn find_hc() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("SIGO_TEST_HC") {
        let p = PathBuf::from(explicit);
        if p.is_file() {
            return Some(p);
        }
    }
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join("hc");
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!("{prefix}-{}", Uuid::new_v4()));
    ensure_private_socket_dir(&dir).unwrap();
    dir
}

struct IsolatedHc {
    root: PathBuf,
    socket: PathBuf,
    hc: PathBuf,
}

impl IsolatedHc {
    fn start(hc: PathBuf) -> Self {
        let root = temp_dir("sigo-layout-hc");
        let socket = root.join("hc.sock");
        let status = Command::new(&hc)
            .args([
                "run",
                "--bg",
                "--name",
                "layout-probe",
                "/bin/sh",
                "-c",
                "sleep 60",
            ])
            .env("HOME", &root)
            .env("HC_SOCKET", &socket)
            .env("XDG_RUNTIME_DIR", &root)
            .env("XDG_CONFIG_HOME", &root)
            .env("XDG_STATE_HOME", &root)
            .env("XDG_DATA_HOME", &root)
            .env("XDG_CACHE_HOME", &root)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("spawn isolated hc");
        assert!(status.success(), "hc run --bg failed");
        Self { root, socket, hc }
    }

    fn stop(&self) {
        let _ = Command::new(&self.hc)
            .args(["server", "stop"])
            .env("HOME", &self.root)
            .env("HC_SOCKET", &self.socket)
            .env("XDG_RUNTIME_DIR", &self.root)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let _ = fs::remove_dir_all(&self.root);
    }
}

impl Drop for IsolatedHc {
    fn drop(&mut self) {
        self.stop();
    }
}

async fn connect_rpc(socket_path: &Path) -> (MuxSession, RpcClient) {
    let stream = UnixStream::connect(socket_path)
        .await
        .expect("connect unix");
    let session =
        MuxSession::open_local_unix(stream, SessionRole::Initiator, SessionOptions::default())
            .expect("open mux");
    let rpc = RpcClient::new(session.clone());
    (session, rpc)
}

async fn start_host(core: &IsolatedHc, state_dir: &Path) -> RunningDaemon {
    match start_daemon(DaemonOptions {
        state_dir: state_dir.to_path_buf(),
        app_version: "0.1.0".to_owned(),
        host: "cli".to_owned(),
        managed: false,
        core_config: CoreConfig {
            source: CoreSourceKind::Explicit,
            sockets: vec![core.socket.clone()],
        },
        handoff_path: None,
        inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
        replica_credential_reader: None,
        remote_updater: None,
    })
    .await
    {
        DaemonRestartOutcome::Started(d) => *d,
        DaemonRestartOutcome::AlreadyRunning(h) => panic!("daemon already running: {h:?}"),
        DaemonRestartOutcome::Failed { code, message, .. } => {
            panic!("daemon failed to start ({code}): {message}")
        }
    }
}

#[tokio::test]
async fn layout_service_read_edit_watch_and_unknown_field_roundtrip_on_real_core() {
    let Some(hc) = find_hc() else {
        return;
    };
    let core = IsolatedHc::start(hc);
    let state_dir = temp_dir("sigo-layout-state");

    let core_session = CoreSession::connect(&core.socket, CoreSessionOptions::default())
        .await
        .expect("connect core");
    let core_id = core_session.core_id().to_string();

    let seed = json!({
        "x-herdr-version": 3,
        "spaces": [
            {
                "id": "sp1",
                "name": "sigo",
                "folder": core.root.to_string_lossy(),
                "x-color": "teal",
                "tabs": [
                    {
                        "id": "tb1",
                        "name": "main",
                        "x-meta": { "pinned": true },
                        "root": {
                            "id": "g1",
                            "type": "row",
                            "children": [
                                {
                                    "id": "p1",
                                    "type": "block",
                                    "content": { "terminal": "t1" }
                                },
                                {
                                    "id": "w1",
                                    "type": "webview",
                                    "url": "https://example.com"
                                }
                            ]
                        }
                    }
                ]
            }
        ],
        "focus": { "space": "sp1" }
    });
    let set = core_session
        .doc_set("herdr-app", 0, seed)
        .await
        .expect("seed herdr-app");
    assert_eq!(set.version, 1);

    let daemon = start_host(&core, &state_dir).await;

    let (session, rpc) = connect_rpc(&daemon.socket_path).await;

    // 1. ReadLayout returns exact version and preserves unknown fields & key order.
    let read: ReadLayoutResponse = rpc
        .unary(
            layout_methods::READ_LAYOUT,
            &ReadLayoutRequest {
                core_id: core_id.clone(),
                create_operation_id: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("ReadLayout");
    let snap = read.snapshot.expect("snapshot");
    assert_eq!(snap.version, 1);
    let doc: Value = serde_json::from_str(snap.value_json.as_deref().unwrap()).unwrap();
    assert_eq!(doc["x-herdr-version"], 3);
    assert_eq!(doc["spaces"][0]["x-color"], "teal");
    assert_eq!(
        doc["spaces"][0]["tabs"][0]["root"]["children"][1]["type"],
        "webview"
    );

    // 2. Open two concurrent WatchLayout streams before editing; verify initial fresh snapshot
    //    and real-time delivery of external `doc.set` changes!
    let mut watch1 = rpc
        .open_call(layout_methods::WATCH_LAYOUT, RpcCallOptions::default())
        .expect("WatchLayout 1");
    watch1
        .send_request(&WatchLayoutRequest {
            core_ids: vec![core_id.clone()],
            resume_cursor: None,
        })
        .await
        .expect("send WatchLayoutRequest 1");
    watch1.close_requests();

    let mut watch2 = rpc
        .open_call(layout_methods::WATCH_LAYOUT, RpcCallOptions::default())
        .expect("WatchLayout 2");
    watch2
        .send_request(&WatchLayoutRequest {
            core_ids: vec![core_id.clone()],
            resume_cursor: None,
        })
        .await
        .expect("send WatchLayoutRequest 2");
    watch2.close_requests();

    let first1 = tokio::time::timeout(
        Duration::from_secs(5),
        watch1.recv_response::<WatchLayoutResponse>(),
    )
    .await
    .expect("watch1 initial timeout")
    .expect("watch1 initial ok")
    .expect("watch1 initial frame");
    let first2 = tokio::time::timeout(
        Duration::from_secs(5),
        watch2.recv_response::<WatchLayoutResponse>(),
    )
    .await
    .expect("watch2 initial timeout")
    .expect("watch2 initial ok")
    .expect("watch2 initial frame");
    assert_eq!(first1.snapshot.as_ref().unwrap().version, 1);
    assert_eq!(first2.snapshot.as_ref().unwrap().version, 1);

    // 3. EditLayout (rename) advances version to 2 and preserves unknown fields.
    let rename: EditLayoutResponse = rpc
        .unary(
            layout_methods::EDIT_LAYOUT,
            &EditLayoutRequest {
                core_id: core_id.clone(),
                version: 1,
                intent: Some(edit_layout_request::Intent::Rename(RenameIntent {
                    space_id: "sp1".to_owned(),
                    tab_id: None,
                    name: "renamed-space".to_owned(),
                })),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("EditLayout rename");
    let settled = match rename.result {
        Some(edit_layout_response::Result::Settled(s)) => s,
        other => panic!("expected settled, got {other:?}"),
    };
    assert!(!settled.obsolete);
    assert_eq!(settled.snapshot.as_ref().unwrap().version, 2);

    let pushed1 = tokio::time::timeout(
        Duration::from_secs(5),
        watch1.recv_response::<WatchLayoutResponse>(),
    )
    .await
    .expect("watch1 update timeout")
    .expect("watch1 update ok")
    .expect("watch1 update frame");
    let pushed2 = tokio::time::timeout(
        Duration::from_secs(5),
        watch2.recv_response::<WatchLayoutResponse>(),
    )
    .await
    .expect("watch2 update timeout")
    .expect("watch2 update ok")
    .expect("watch2 update frame");
    assert_eq!(pushed1.snapshot.as_ref().unwrap().version, 2);
    assert_eq!(pushed2.snapshot.as_ref().unwrap().version, 2);

    // 4. Stale version returns Conflict with latest snapshot (version 2).
    let stale: EditLayoutResponse = rpc
        .unary(
            layout_methods::EDIT_LAYOUT,
            &EditLayoutRequest {
                core_id: core_id.clone(),
                version: 1,
                intent: Some(edit_layout_request::Intent::Rename(RenameIntent {
                    space_id: "sp1".to_owned(),
                    tab_id: None,
                    name: "stale".to_owned(),
                })),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("EditLayout stale");
    match stale.result {
        Some(edit_layout_response::Result::Conflict(c)) => {
            assert_eq!(c.snapshot.unwrap().version, 2);
        }
        other => panic!("expected conflict, got {other:?}"),
    }

    // 5. External `doc.set` directly on core pushes version 3 to both WatchLayout streams.
    let mut external_doc: Value =
        serde_json::from_str(settled.snapshot.unwrap().value_json.as_deref().unwrap()).unwrap();
    external_doc["x-external"] = json!("from-herdr-app");
    core_session
        .doc_set("herdr-app", 2, external_doc)
        .await
        .expect("external doc.set");

    let ext1 = tokio::time::timeout(
        Duration::from_secs(5),
        watch1.recv_response::<WatchLayoutResponse>(),
    )
    .await
    .expect("watch1 external timeout")
    .expect("watch1 external ok")
    .expect("watch1 external frame");
    assert_eq!(ext1.snapshot.as_ref().unwrap().version, 3);
    assert!(
        ext1.snapshot
            .as_ref()
            .unwrap()
            .value_json
            .as_deref()
            .unwrap()
            .contains("from-herdr-app")
    );

    // 6. CreateTerminal + CloseTab(End) lifecycle.
    let create_id = Uuid::new_v4().to_string();
    let create_request = EditLayoutRequest {
        core_id: core_id.clone(),
        version: 3,
        intent: Some(edit_layout_request::Intent::CreateTerminal(
            CreateTerminalIntent {
                id: create_id.clone(),
                placement: Some(TerminalPlacement {
                    kind: Some(terminal_placement::Kind::Tab(TabPlacement {
                        space_id: "sp1".to_owned(),
                    })),
                }),
                run: Some(TerminalLaunch {
                    kind: Some(terminal_launch::Kind::Command(CommandLaunch {
                        command: "sleep 30".to_owned(),
                    })),
                }),
                worktree: None,
                new_worktree: None,
                name: Some("worker".to_owned()),
            },
        )),
    };
    let created: EditLayoutResponse = rpc
        .unary(
            layout_methods::EDIT_LAYOUT,
            &create_request,
            RpcCallOptions::default(),
        )
        .await
        .expect("EditLayout create-terminal");
    let created = match created.result {
        Some(edit_layout_response::Result::TerminalCreated(created)) => created,
        other => panic!("expected created terminal, got {other:?}"),
    };
    let tab_id = format!("tb{}", create_id.replace('-', ""));
    assert_eq!(created.snapshot.as_ref().unwrap().version, 4);
    assert_eq!(created.space_id, "sp1");
    assert_eq!(created.tab_id, tab_id);
    assert!(created.tab_created);
    assert_eq!(created.pane_id, format!("p{}", create_id.replace('-', "")));
    let verify_create = |id: String| {
        let request = ReadLayoutRequest {
            core_id: core_id.clone(),
            create_operation_id: Some(id),
        };
        let rpc = &rpc;
        async move {
            rpc.unary::<ReadLayoutRequest, ReadLayoutResponse>(
                layout_methods::READ_LAYOUT,
                &request,
                RpcCallOptions::default(),
            )
            .await
            .expect("read-only create placement verification")
        }
    };
    let layout_value =
        |json: Option<String>| serde_json::from_str::<Value>(&json.unwrap()).unwrap();
    let verified = verify_create(create_id.clone()).await;
    let verified_snapshot = verified.snapshot.expect("verified snapshot");
    assert_eq!(verified_snapshot.version, 4);
    assert_eq!(
        layout_value(verified_snapshot.value_json),
        layout_value(created.snapshot.as_ref().unwrap().value_json.clone()),
    );
    let proof = verified
        .verified_create_placement
        .expect("original placement proof");
    assert_eq!(proof.operation_id, create_id);
    assert_eq!(proof.pane_id, created.pane_id);
    assert_eq!(
        herdr_client::layout::created_terminal_position(
            &serde_json::from_str(
                created
                    .snapshot
                    .as_ref()
                    .unwrap()
                    .value_json
                    .as_deref()
                    .unwrap()
            )
            .unwrap(),
            &create_id.parse().unwrap(),
            Some(&proof.terminal_id),
        )
        .unwrap()
        .pane_id,
        created.pane_id.parse().unwrap(),
    );
    assert!(
        verify_create(Uuid::new_v4().to_string())
            .await
            .verified_create_placement
            .is_none()
    );
    // Repeating the same request, even with its original version, returns the same creation.
    let duplicate: EditLayoutResponse = rpc
        .unary(
            layout_methods::EDIT_LAYOUT,
            &create_request,
            RpcCallOptions::default(),
        )
        .await
        .expect("EditLayout duplicate create-terminal");
    let Some(edit_layout_response::Result::TerminalCreated(duplicate)) = duplicate.result else {
        panic!("expected the original creation receipt on replay");
    };
    assert_eq!(duplicate.space_id, created.space_id);
    assert_eq!(duplicate.tab_id, created.tab_id);
    assert_eq!(duplicate.pane_id, created.pane_id);
    assert_eq!(duplicate.tab_created, created.tab_created);
    let previous = created.snapshot.unwrap();
    let replayed = duplicate.snapshot.unwrap();
    assert_eq!(replayed.version, previous.version);
    assert_eq!(
        layout_value(replayed.value_json),
        layout_value(previous.value_json)
    );

    let closed: EditLayoutResponse = rpc
        .unary(
            layout_methods::EDIT_LAYOUT,
            &EditLayoutRequest {
                core_id: core_id.clone(),
                version: 4,
                intent: Some(edit_layout_request::Intent::CloseTab(CloseTabIntent {
                    space_id: "sp1".to_owned(),
                    tab_id,
                    disposition: CloseDisposition::End as i32,
                })),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("EditLayout close-tab end");
    match closed.result {
        Some(edit_layout_response::Result::Settled(s)) => {
            assert_eq!(s.snapshot.unwrap().version, 5);
            assert_eq!(
                s.release_failures,
                Vec::<sigo_protocol::layout::v1::LayoutReleaseFailure>::new()
            );
        }
        other => panic!("expected settled close-tab, got {other:?}"),
    }

    let after_close = verify_create(create_id).await;
    assert_eq!(after_close.snapshot.unwrap().version, 5);
    assert!(after_close.verified_create_placement.is_none());

    // 7. Missing core returns NotFound / core_unavailable.
    let missing_err = rpc
        .unary::<ReadLayoutRequest, ReadLayoutResponse>(
            layout_methods::READ_LAYOUT,
            &ReadLayoutRequest {
                core_id: "missing-core".to_owned(),
                create_operation_id: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    match missing_err {
        RpcError::Status {
            status,
            domain_code,
            ..
        } => {
            assert_eq!(status, StatusCode::NotFound as i32);
            assert_eq!(domain_code, codes::CORE_UNAVAILABLE);
        }
        other => panic!("expected NotFound, got {other:?}"),
    }

    drop(watch1);
    drop(watch2);
    session.close("test done");
    core_session.close("test done");
    daemon.stop().await;
    let _ = fs::remove_dir_all(&state_dir);
}

/// The New terminal dialog sends an agent as text. Pi without its report has no Chat.
#[tokio::test]
async fn the_plain_name_of_an_agent_starts_it_with_what_its_chat_needs() {
    let Some(hc) = find_hc() else {
        return;
    };
    let core = IsolatedHc::start(hc);
    let state_dir = temp_dir("sigo-layout-state");
    // The login shell of the terminal finds this Pi first, whichever shell it is.
    let bin = core.root.join("bin");
    fs::create_dir(&bin).unwrap();
    let pi = "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$HOME/args.part\"\nmv \"$HOME/args.part\" \"$HOME/args\"\nsleep 30\n";
    fs::write(bin.join("pi"), pi).unwrap();
    fs::set_permissions(bin.join("pi"), fs::Permissions::from_mode(0o755)).unwrap();
    for profile in [".profile", ".zprofile"] {
        fs::write(core.root.join(profile), "export PATH=\"$HOME/bin:$PATH\"\n").unwrap();
    }

    let core_session = CoreSession::connect(&core.socket, CoreSessionOptions::default())
        .await
        .expect("connect core");
    let folder = core.root.to_string_lossy();
    let tab = json!({ "id": "tb1", "root": { "id": "p1", "type": "block", "content": { "terminal": "t1" } } });
    let seed =
        json!({ "spaces": [{ "id": "sp1", "name": "sigo", "folder": folder, "tabs": [tab] }] });
    core_session
        .doc_set("herdr-app", 0, seed)
        .await
        .expect("seed herdr-app");
    let daemon = start_host(&core, &state_dir).await;
    let (session, rpc) = connect_rpc(&daemon.socket_path).await;

    let request = EditLayoutRequest {
        core_id: core_session.core_id().to_string(),
        version: 1,
        intent: Some(edit_layout_request::Intent::CreateTerminal(
            CreateTerminalIntent {
                id: Uuid::new_v4().to_string(),
                placement: Some(TerminalPlacement {
                    kind: Some(terminal_placement::Kind::Tab(TabPlacement {
                        space_id: "sp1".to_owned(),
                    })),
                }),
                run: Some(TerminalLaunch {
                    kind: Some(terminal_launch::Kind::Command(CommandLaunch {
                        command: " pi ".to_owned(),
                    })),
                }),
                worktree: None,
                new_worktree: None,
                name: None,
            },
        )),
    };
    let created: EditLayoutResponse = rpc
        .unary(
            layout_methods::EDIT_LAYOUT,
            &request,
            RpcCallOptions::default(),
        )
        .await
        .expect("EditLayout create-terminal");
    assert!(matches!(
        created.result,
        Some(edit_layout_response::Result::TerminalCreated(_))
    ));

    let written = core.root.join("args");
    for _ in 0..100 {
        if written.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let args = fs::read_to_string(&written).expect("Pi started");
    let (flag, extension) = args.trim_end().split_once('\n').expect("two arguments");
    assert_eq!(flag, "-e");
    assert!(Path::new(extension).starts_with(&state_dir), "{extension}");
    assert!(Path::new(extension).is_file(), "{extension}");

    session.close("test done");
    core_session.close("test done");
    daemon.stop().await;
    let _ = fs::remove_dir_all(&state_dir);
}

fn run_git(cwd: &Path, args: &[&str]) {
    let status = Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
        .args(args)
        .current_dir(cwd)
        .status()
        .expect("run git");
    assert!(status.success(), "git {args:?} failed");
}

/// Git that hangs, as on a busy computer, must not hold the layout: `ReadLayout` answers, and
/// `WatchLayout` sends the repository once Git is through.
#[tokio::test]
async fn layout_is_read_while_git_hangs_and_the_repository_follows_on_real_core() {
    let Some(hc) = find_hc() else {
        return;
    };
    let core = IsolatedHc::start(hc);
    let state_dir = temp_dir("sigo-layout-git-state");
    let repo = core.root.join("repo");
    fs::create_dir(&repo).unwrap();
    run_git(&repo, &["init", "-q", "-b", "main"]);
    run_git(&repo, &["commit", "-q", "--allow-empty", "-m", "init"]);
    // Git blocks on the FIFO that its config includes.
    let gate = core.root.join("gate");
    assert!(
        Command::new("mkfifo")
            .arg(&gate)
            .status()
            .unwrap()
            .success()
    );
    let config = repo.join(".git/config");
    let plain_config = fs::read_to_string(&config).unwrap();
    fs::write(
        &config,
        format!("{plain_config}[include]\n\tpath = {}\n", gate.display()),
    )
    .unwrap();

    let core_session = CoreSession::connect(&core.socket, CoreSessionOptions::default())
        .await
        .expect("connect core");
    let core_id = core_session.core_id().to_string();
    let doc = json!({
        "x-herdr-version": 3,
        "spaces": [{ "id": "sp1", "name": "repo", "folder": repo.to_string_lossy(), "tabs": [] }],
        "focus": { "space": "sp1" }
    });
    core_session
        .doc_set("herdr-app", 0, doc)
        .await
        .expect("seed herdr-app");
    let daemon = start_host(&core, &state_dir).await;
    let (session, rpc) = connect_rpc(&daemon.socket_path).await;

    let started = std::time::Instant::now();
    let read: ReadLayoutResponse = rpc
        .unary(
            layout_methods::READ_LAYOUT,
            &ReadLayoutRequest {
                core_id: core_id.clone(),
                create_operation_id: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("ReadLayout while Git hangs");
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "ReadLayout waited {:?} for Git",
        started.elapsed()
    );
    assert_eq!(read.snapshot.expect("snapshot").version, 1);
    assert_eq!(read.pending_repositories, ["sp1"]);

    let mut watch = rpc
        .open_call(layout_methods::WATCH_LAYOUT, RpcCallOptions::default())
        .expect("WatchLayout");
    watch
        .send_request(&WatchLayoutRequest {
            core_ids: vec![core_id],
            resume_cursor: None,
        })
        .await
        .expect("send WatchLayoutRequest");
    watch.close_requests();
    let first = tokio::time::timeout(
        Duration::from_secs(3),
        watch.recv_response::<WatchLayoutResponse>(),
    )
    .await
    .expect("the first frame does not wait for Git")
    .expect("first frame ok")
    .expect("first frame");
    assert_eq!(first.pending_repositories, ["sp1"]);

    // Lets the Git that waits go on, and every later one read an empty file.
    let open_gate = gate.clone();
    tokio::task::spawn_blocking(move || {
        let writer = fs::OpenOptions::new().write(true).open(&open_gate).unwrap();
        let empty = open_gate.with_extension("empty");
        fs::write(&empty, "").unwrap();
        fs::rename(&empty, &open_gate).unwrap();
        drop(writer);
    })
    .await
    .unwrap();

    let followed = tokio::time::timeout(
        Duration::from_secs(20),
        watch.recv_response::<WatchLayoutResponse>(),
    )
    .await
    .expect("the repository follows")
    .expect("second frame ok")
    .expect("second frame");
    assert_eq!(followed.pending_repositories, Vec::<String>::new());
    let repository: Value = serde_json::from_str(&followed.repositories_json["sp1"]).unwrap();
    assert_eq!(repository["branch"], "main");

    session.close("test done");
    core_session.close("test done");
    daemon.stop().await;
    let _ = fs::remove_dir_all(&state_dir);
}
