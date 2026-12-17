//! Integration tests for `sigo.layout.v1.LayoutService` (`ReadLayout`, `EditLayout`, `WatchLayout`)
//! over a real `sigo-daemon` local Unix socket and an isolated `herdr-core` (SIGO-841, ADR-0072).

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use herdr_client::session::{CoreSession, CoreSessionOptions};
use serde_json::{Value, json};
use sigo_channel::error::RpcError;
use sigo_channel::rpc::{RpcCallOptions, RpcClient, StatusCode};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_daemon::core_probe::CoreConfig;
use sigo_daemon::daemon::{DaemonOptions, StartOutcome, start_daemon};
use sigo_daemon::paths::ensure_private_socket_dir;
use sigo_protocol::environment::v1::CoreSourceKind;
use sigo_protocol::layout::v1::{
    CloseDisposition, CloseTabIntent, CommandLaunch, CreateTerminalIntent, EditLayoutRequest,
    EditLayoutResponse, ReadLayoutRequest, ReadLayoutResponse, RenameIntent, RestoreClosedIntent,
    TabPlacement, TerminalLaunch, TerminalPlacement, WatchLayoutRequest, WatchLayoutResponse,
    edit_layout_request, edit_layout_response, terminal_launch, terminal_placement,
};
use sigo_protocol::{
    DOMAIN_CODE_CORE_UNAVAILABLE, METHOD_LAYOUT_EDIT, METHOD_LAYOUT_READ, METHOD_LAYOUT_WATCH,
};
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
    let core_id = core_session.core_id().to_owned();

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

    let daemon = match start_daemon(DaemonOptions {
        state_dir: state_dir.clone(),
        app_version: "0.1.0".to_owned(),
        host: "cli".to_owned(),
        port: 0,
        managed: false,
        core_config: CoreConfig {
            source: CoreSourceKind::Explicit,
            sockets: vec![core.socket.clone()],
        },
        handoff_path: None,
        replica_credential_reader: None,
    })
    .await
    {
        StartOutcome::Started(d) => d,
        StartOutcome::AlreadyRunning(h) => panic!("daemon already running: {h:?}"),
        StartOutcome::Failed { code, message, .. } => {
            panic!("daemon failed to start ({code}): {message}")
        }
    };

    let (session, rpc) = connect_rpc(&daemon.socket_path).await;

    // 1. ReadLayout returns exact version and preserves unknown fields & key order.
    let read: ReadLayoutResponse = rpc
        .unary(
            METHOD_LAYOUT_READ,
            &ReadLayoutRequest {
                core_id: core_id.clone(),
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
        .open_call(METHOD_LAYOUT_WATCH, RpcCallOptions::default())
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
        .open_call(METHOD_LAYOUT_WATCH, RpcCallOptions::default())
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
            METHOD_LAYOUT_EDIT,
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
            METHOD_LAYOUT_EDIT,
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
    let created: EditLayoutResponse = rpc
        .unary(
            METHOD_LAYOUT_EDIT,
            &EditLayoutRequest {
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
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("EditLayout create-terminal");
    let created_settled = match created.result {
        Some(edit_layout_response::Result::Settled(s)) => s,
        other => panic!("expected settled create, got {other:?}"),
    };
    assert_eq!(created_settled.snapshot.as_ref().unwrap().version, 4);

    let tab_id = format!("tb{}", create_id.replace('-', ""));

    // 6a. CloseTab(Keep) then RestoreClosed: same document, same terminal, shared labels back.
    let open_doc: Value = serde_json::from_str(
        created_settled
            .snapshot
            .unwrap()
            .value_json
            .as_deref()
            .unwrap(),
    )
    .unwrap();
    let mut closed_space = open_doc["spaces"][0].clone();
    let tabs = closed_space["tabs"].as_array().unwrap().clone();
    let tab_index = tabs
        .iter()
        .position(|t| t["id"] == tab_id.as_str())
        .unwrap();
    closed_space["tabs"] = json!([tabs[tab_index]]);
    let address = tabs[tab_index]["root"]["children"][0]["content"]["terminal"]
        .as_str()
        .unwrap()
        .to_owned();
    let edit = |version, intent| EditLayoutRequest {
        core_id: core_id.clone(),
        version,
        intent: Some(intent),
    };
    let kept: EditLayoutResponse = rpc
        .unary(
            METHOD_LAYOUT_EDIT,
            &edit(
                4,
                edit_layout_request::Intent::CloseTab(CloseTabIntent {
                    space_id: "sp1".to_owned(),
                    tab_id: tab_id.clone(),
                    disposition: CloseDisposition::Keep as i32,
                }),
            ),
            RpcCallOptions::default(),
        )
        .await
        .expect("EditLayout close-tab keep");
    assert!(matches!(
        kept.result,
        Some(edit_layout_response::Result::Settled(_))
    ));
    let parked = core_session.terminal_get(&address).await.unwrap();
    assert!(!parked.labels.contains_key("herdr.tab"));
    assert_eq!(parked.labels["sigo.name"], "worker");

    let restore = |version, space: &Value| {
        edit(
            version,
            edit_layout_request::Intent::RestoreClosed(RestoreClosedIntent {
                id: Uuid::new_v4().to_string(),
                closed_space_json: space.to_string(),
                pane_id: None,
                space_index: 0,
                tab_index: tab_index as u32,
                shared_terminals: Vec::new(),
            }),
        )
    };
    let undone: EditLayoutResponse = rpc
        .unary(
            METHOD_LAYOUT_EDIT,
            &restore(5, &closed_space),
            RpcCallOptions::default(),
        )
        .await
        .expect("EditLayout restore-closed");
    let Some(edit_layout_response::Result::Settled(undone)) = undone.result else {
        panic!("expected settled restore");
    };
    let restored = undone.restored.expect("restored place");
    assert_eq!(restored.tab_id, tab_id);
    assert!(!restored.moved && !restored.already_open && restored.exited == 0);
    let undone_doc: Value =
        serde_json::from_str(undone.snapshot.unwrap().value_json.as_deref().unwrap()).unwrap();
    assert_eq!(undone_doc, open_doc);
    let back = core_session.terminal_get(&address).await.unwrap();
    assert_eq!(back.pid, parked.pid);
    assert_eq!(back.labels["herdr.tab"], tab_id);

    // A closed Space that is not a valid layout never reaches the document.
    let invalid = rpc
        .unary::<EditLayoutRequest, EditLayoutResponse>(
            METHOD_LAYOUT_EDIT,
            &restore(6, &json!({ "id": "sp1", "tabs": [] })),
            RpcCallOptions::default(),
        )
        .await;
    assert!(invalid.is_err());

    let closed: EditLayoutResponse = rpc
        .unary(
            METHOD_LAYOUT_EDIT,
            &EditLayoutRequest {
                core_id: core_id.clone(),
                version: 6,
                intent: Some(edit_layout_request::Intent::CloseTab(CloseTabIntent {
                    space_id: "sp1".to_owned(),
                    tab_id: tab_id.clone(),
                    disposition: CloseDisposition::End as i32,
                })),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("EditLayout close-tab end");
    match closed.result {
        Some(edit_layout_response::Result::Settled(s)) => {
            assert_eq!(s.snapshot.unwrap().version, 7);
            assert!(s.release_failures.is_empty());
        }
        other => panic!("expected settled close-tab, got {other:?}"),
    }

    // 6b. Once the program has ended there is nothing to restore, and nothing is written.
    let gone: EditLayoutResponse = rpc
        .unary(
            METHOD_LAYOUT_EDIT,
            &restore(7, &closed_space),
            RpcCallOptions::default(),
        )
        .await
        .expect("EditLayout restore-closed after end");
    match gone.result {
        Some(edit_layout_response::Result::Settled(s)) => {
            assert!(s.obsolete && s.restored.is_none());
            assert_eq!(s.snapshot.unwrap().version, 7);
        }
        other => panic!("expected settled restore, got {other:?}"),
    }

    // 7. Missing core returns NotFound / core_unavailable.
    let missing_err = rpc
        .unary::<ReadLayoutRequest, ReadLayoutResponse>(
            METHOD_LAYOUT_READ,
            &ReadLayoutRequest {
                core_id: "missing-core".to_owned(),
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
            assert_eq!(domain_code, DOMAIN_CODE_CORE_UNAVAILABLE);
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
