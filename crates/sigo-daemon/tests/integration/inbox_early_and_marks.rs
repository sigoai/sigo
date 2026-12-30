//! Integration tests for `InboxService` (`GetInbox`, `StreamInbox`, cursor resume, `MarkInbox`
//! persisted marks + `herdr.seen`/`herdr.pinned` labels, and exact `sleep_until` Remind-later
//! firing) against a live isolated `herdr-core` (`hc`) over the local Unix socket.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_daemon::{CoreConfig, DaemonOptions, DaemonRestartOutcome, start_daemon};
use sigo_host_state::ensure_private_socket_dir;
use sigo_protocol::environment::v1::CoreSourceKind;
use sigo_protocol::terminals::v1::{
    AgentRequest, AgentState, GetInboxRequest, GetInboxResponse, InboxEntryIdentity, InboxGroup,
    InboxMarkAction, InboxQuickReplyInput, InboxQuickReplyInputKind, InboxRequestStatus,
    MarkInboxRequest, MarkInboxResponse, ReplyInboxRequest, ReplyInboxResponse, StreamInboxRequest,
    StreamInboxResponse, TerminalRef, inbox_service::methods as inbox_methods,
    stream_inbox_response,
};
use sigo_rpc::{RpcCallOptions, RpcClient};
use tokio::net::UnixStream;
use uuid::Uuid;

pub(crate) fn resolve_hc() -> Option<String> {
    if let Ok(explicit) = std::env::var("SIGO_TEST_HC")
        && !explicit.is_empty()
    {
        return Some(explicit);
    }
    Command::new("hc")
        .arg("--version")
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|_| "hc".to_owned())
}

pub(crate) fn run_hc(hc: &str, root: &Path, socket: &Path, args: &[&str]) -> String {
    let output = Command::new(hc)
        .args(args)
        .current_dir(root)
        .env("HOME", root)
        .env("HC_SOCKET", socket)
        .env("XDG_RUNTIME_DIR", root)
        .env("XDG_CONFIG_HOME", root)
        .env("XDG_STATE_HOME", root)
        .env("XDG_DATA_HOME", root)
        .env("XDG_CACHE_HOME", root)
        .output()
        .expect("spawn hc");
    assert!(
        output.status.success(),
        "hc {:?} failed: stdout={} stderr={}",
        args,
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
}

pub(crate) async fn connect_local_unix_mux(socket_path: &Path) -> MuxSession {
    let stream = UnixStream::connect(socket_path)
        .await
        .expect("connect daemon unix socket");
    MuxSession::open_local_unix(stream, SessionRole::Initiator, SessionOptions::default())
        .expect("open local unix mux")
}

#[tokio::test]
async fn early_subscribe_marks_snooze_expiry_and_herdr_labels_against_real_core() {
    let Some(hc) = resolve_hc() else {
        eprintln!("skipping real-hc inbox integration test: hc not found");
        return;
    };

    let root = PathBuf::from("/tmp").join(format!("sigo-inbox-e2e-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    ensure_private_socket_dir(&root).unwrap();
    ensure_private_socket_dir(&state_dir).unwrap();
    let hc_socket = root.join("hc.sock");

    run_hc(&hc, &root, &hc_socket, &["server", "start"]);

    let probe_script = r"
import sys
def report(fields): print('\x1b]7501;' + fields + '\x1b\\', end='', flush=True)
report('state=blocked:app=claude:kind=question')
for line in sys.stdin:
    cmd = line.strip()
    if cmd == 'b': report('state=blocked:app=claude:kind=question')
    elif cmd == 'd': report('state=done')
    elif cmd == 'q': break
";
    let probe_path = root.join("probe.py");
    fs::write(&probe_path, probe_script).unwrap();

    let run_out = run_hc(
        &hc,
        &root,
        &hc_socket,
        &[
            "run",
            "--bg",
            "--no-parent",
            "--no-notify",
            "--name",
            "inbox-probe",
            "python3",
            "-u",
            probe_path.to_str().unwrap(),
        ],
    );
    let parsed_run: serde_json::Value = serde_json::from_str(&run_out).unwrap();
    let address = parsed_run["address"].as_str().unwrap().to_owned();

    // Wait until herdr-core observes both the initial blocked status and its foreground process.
    let mut blocked_ok = false;
    for _ in 0..80 {
        let got: serde_json::Value = serde_json::from_str(&run_hc(
            &hc,
            &root,
            &hc_socket,
            &["get", &address, "--json"],
        ))
        .unwrap();
        if got["status"]["state"].as_str() == Some("blocked")
            && got.get("foreground").is_some_and(|v| !v.is_null())
        {
            blocked_ok = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(
        blocked_ok,
        "probe never reported blocked state + foreground to hc"
    );

    let DaemonRestartOutcome::Started(daemon) = start_daemon(DaemonOptions {
        state_dir: state_dir.clone(),
        app_version: "0.1.0-test".to_owned(),
        host: "cli".to_owned(),
        managed: false,
        core_config: CoreConfig {
            source: CoreSourceKind::Explicit,
            sockets: vec![hc_socket.clone()],
        },
        handoff_path: None,
        // Short enough to verify end to end that Remind later fires.
        inbox_snooze_ms: 400,
        replica_credential_reader: None,
        remote_updater: None,
    })
    .await
    else {
        run_hc(&hc, &root, &hc_socket, &["server", "stop"]);
        panic!("daemon failed to start");
    };

    // 1. Connect over the local Unix socket and open StreamInbox.
    let early_session = connect_local_unix_mux(&daemon.socket_path).await;
    let early_client = RpcClient::new(early_session.clone());
    let mut push_stream = early_client
        .server_stream::<_, StreamInboxResponse>(
            inbox_methods::STREAM_INBOX,
            &StreamInboxRequest {
                resume_cursor: None,
                enable_resume: true,
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("open StreamInbox");

    let first_frame: StreamInboxResponse =
        tokio::time::timeout(Duration::from_secs(5), push_stream.recv())
            .await
            .expect("timed out waiting for early snapshot")
            .unwrap()
            .expect("empty early push");
    let first_cursor = first_frame.cursor.clone().expect("early cursor");
    let first_entry = match first_frame.event {
        Some(stream_inbox_response::Event::Snapshot(snap)) => {
            let found = snap
                .entries
                .iter()
                .find(|e| {
                    e.reference
                        .as_ref()
                        .is_some_and(|r| r.terminal_id == address)
                })
                .cloned();
            found.unwrap_or_else(|| {
                let hc_get = run_hc(&hc, &root, &hc_socket, &["get", &address, "--json"]);
                panic!(
                    "probe entry {address} missing in early snapshot: snap={snap:?} hc_get={hc_get}"
                );
            })
        }
        other => panic!("expected Snapshot, got {other:?}"),
    };
    assert_eq!(first_entry.group, InboxGroup::NeedsYou as i32);
    assert_eq!(first_entry.state, AgentState::NeedsYou as i32);
    assert!(!first_entry.mark.as_ref().unwrap().read);

    // 2. GetInbox unary returns the same entry, and StreamInbox resume with unchanged cursor emits `resumed`.
    let get_resp: GetInboxResponse = early_client
        .unary(
            inbox_methods::GET_INBOX,
            &GetInboxRequest {},
            RpcCallOptions::default(),
        )
        .await
        .expect("GetInbox");
    assert!(get_resp.inbox.as_ref().unwrap().entries.iter().any(|e| {
        e.reference
            .as_ref()
            .is_some_and(|r| r.terminal_id == address)
    }));

    let mut resumed_call = early_client
        .server_stream_bytes(
            inbox_methods::STREAM_INBOX,
            prost::Message::encode_to_vec(&StreamInboxRequest {
                resume_cursor: Some(first_cursor),
                enable_resume: true,
            }),
            RpcCallOptions::default(),
        )
        .await
        .expect("StreamInbox resume");
    let resumed_frame: StreamInboxResponse =
        tokio::time::timeout(Duration::from_secs(3), resumed_call.recv_response())
            .await
            .expect("resume timeout")
            .unwrap()
            .expect("resumed frame");
    assert!(matches!(
        resumed_frame.event,
        Some(stream_inbox_response::Event::Resumed(_))
    ));
    resumed_call.cancel();

    // 3. Mark Read, then Snooze (400 ms), and verify early stream receives snoozed_until followed by
    //    automatic unread + reminded_at when exact `sleep_until` fires!
    let entry_id = InboxEntryIdentity {
        reference: first_entry.reference.clone(),
        has_created_at: first_entry.has_created_at,
        created_at: first_entry.created_at,
        turn: first_entry.turn,
        state: first_entry.state,
        has_since: first_entry.has_since,
        since: first_entry.since,
    };
    let _: MarkInboxResponse = early_client
        .unary(
            inbox_methods::MARK_INBOX,
            &MarkInboxRequest {
                action: InboxMarkAction::Read as i32,
                entry: Some(entry_id.clone()),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("MarkInbox read");
    let _: MarkInboxResponse = early_client
        .unary(
            inbox_methods::MARK_INBOX,
            &MarkInboxRequest {
                action: InboxMarkAction::Snooze as i32,
                entry: Some(entry_id.clone()),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("MarkInbox snooze");

    let mut saw_snoozed = false;
    let mut saw_reminded = false;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while !saw_reminded && tokio::time::Instant::now() < deadline {
        if let Ok(Ok(Some(frame))) =
            tokio::time::timeout(Duration::from_secs(2), push_stream.recv()).await
            && let Some(stream_inbox_response::Event::Entry(entry)) = frame.event
            && entry
                .reference
                .as_ref()
                .is_some_and(|r| r.terminal_id == address)
        {
            let mark = entry.mark.unwrap();
            if mark.has_snoozed_until {
                saw_snoozed = true;
            }
            if mark.has_reminded_at && !mark.read && !mark.has_snoozed_until {
                saw_reminded = true;
            }
        }
    }
    assert!(saw_snoozed, "expected snoozed delta on early stream");
    assert!(
        saw_reminded,
        "expected Remind-later auto-fire returning unread + reminded_at"
    );

    // 4. Pin via MarkInbox writes `herdr.pinned=1` to real herdr-core, and Unpin removes it.
    let _: MarkInboxResponse = early_client
        .unary(
            inbox_methods::MARK_INBOX,
            &MarkInboxRequest {
                action: InboxMarkAction::Pin as i32,
                entry: Some(entry_id.clone()),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("MarkInbox pin");
    let got_pinned: serde_json::Value = serde_json::from_str(&run_hc(
        &hc,
        &root,
        &hc_socket,
        &["get", &address, "--json"],
    ))
    .unwrap();
    assert_eq!(got_pinned["labels"]["herdr.pinned"].as_str(), Some("1"));

    let _: MarkInboxResponse = early_client
        .unary(
            inbox_methods::MARK_INBOX,
            &MarkInboxRequest {
                action: InboxMarkAction::Unpin as i32,
                entry: Some(entry_id),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("MarkInbox unpin");
    let got_unpinned: serde_json::Value = serde_json::from_str(&run_hc(
        &hc,
        &root,
        &hc_socket,
        &["get", &address, "--json"],
    ))
    .unwrap();
    assert!(got_unpinned["labels"].get("herdr.pinned").is_none());

    // 5. Transition probe to Done, mark Read via MarkInbox -> writes `herdr.seen=<turn>` to core!
    run_hc(&hc, &root, &hc_socket, &["keys", &address, "d", "enter"]);
    let mut done_entry = None;
    for _ in 0..40 {
        let snap: GetInboxResponse = early_client
            .unary(
                inbox_methods::GET_INBOX,
                &GetInboxRequest {},
                RpcCallOptions::default(),
            )
            .await
            .expect("GetInbox after done");
        if let Some(found) = snap
            .inbox
            .and_then(|i| {
                i.entries.into_iter().find(|e| {
                    e.reference
                        .as_ref()
                        .is_some_and(|r| r.terminal_id == address)
                })
            })
            .filter(|e| e.state == AgentState::Done as i32 && e.group == InboxGroup::Done as i32)
        {
            done_entry = Some(found);
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let done_entry = done_entry.expect("probe transitioned to done");
    let _: MarkInboxResponse = early_client
        .unary(
            inbox_methods::MARK_INBOX,
            &MarkInboxRequest {
                action: InboxMarkAction::Read as i32,
                entry: Some(InboxEntryIdentity {
                    reference: done_entry.reference.clone(),
                    has_created_at: done_entry.has_created_at,
                    created_at: done_entry.created_at,
                    turn: done_entry.turn,
                    state: done_entry.state,
                    has_since: done_entry.has_since,
                    since: done_entry.since,
                }),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("MarkInbox read done");
    let got_seen: serde_json::Value = serde_json::from_str(&run_hc(
        &hc,
        &root,
        &hc_socket,
        &["get", &address, "--json"],
    ))
    .unwrap();
    assert_eq!(
        got_seen["labels"]["herdr.seen"].as_str(),
        Some(done_entry.turn.to_string().as_str())
    );

    // Unused import check guard for TerminalRef
    let _: Option<TerminalRef> = done_entry.reference;

    early_session.close("test done");
    daemon.stop().await;
    run_hc(&hc, &root, &hc_socket, &["server", "stop"]);
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn bidirectional_herdr_labels_sync_and_finished_terminal_pin_ignored_against_real_core() {
    async fn wait_entry<F>(
        client: &RpcClient,
        address: &str,
        pred: F,
    ) -> sigo_protocol::terminals::v1::InboxEntry
    where
        F: Fn(&sigo_protocol::terminals::v1::InboxEntry) -> bool,
    {
        for _ in 0..60 {
            let resp: GetInboxResponse = client
                .unary(
                    inbox_methods::GET_INBOX,
                    &GetInboxRequest {},
                    RpcCallOptions::default(),
                )
                .await
                .expect("GetInbox");
            if let Some(entry) = resp
                .inbox
                .and_then(|i| {
                    i.entries.into_iter().find(|e| {
                        e.reference
                            .as_ref()
                            .is_some_and(|r| r.terminal_id == address)
                    })
                })
                .filter(|e| pred(e))
            {
                return entry;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("timed out waiting for expected InboxEntry state for {address}");
    }

    let Some(hc) = resolve_hc() else {
        eprintln!("skipping real-hc bidirectional label test: hc not found");
        return;
    };

    let root = PathBuf::from("/tmp").join(format!("sigo-inbox-labels-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    ensure_private_socket_dir(&root).unwrap();
    ensure_private_socket_dir(&state_dir).unwrap();
    let hc_socket = root.join("hc.sock");

    run_hc(&hc, &root, &hc_socket, &["server", "start"]);

    let probe_script = r"
import sys
def report(fields): print('\x1b]7501;' + fields + '\x1b\\', end='', flush=True)
report('state=working:app=claude')
for line in sys.stdin:
    cmd = line.strip()
    if cmd == 'w': report('state=working:app=claude')
    elif cmd == 'd': report('state=done:app=claude')
    elif cmd == 'i': report('state=idle:app=claude')
    elif cmd == 'b': report('state=blocked:app=claude:kind=question')
    elif cmd == 'q': break
";
    let probe_path = root.join("probe.py");
    fs::write(&probe_path, probe_script).unwrap();

    let run_out = run_hc(
        &hc,
        &root,
        &hc_socket,
        &[
            "run",
            "--bg",
            "--no-parent",
            "--no-notify",
            "--name",
            "label-probe",
            "python3",
            "-u",
            probe_path.to_str().unwrap(),
        ],
    );
    let address = serde_json::from_str::<serde_json::Value>(&run_out).unwrap()["address"]
        .as_str()
        .unwrap()
        .to_owned();

    // Wait for initial working status + foreground.
    for _ in 0..80 {
        let got: serde_json::Value = serde_json::from_str(&run_hc(
            &hc,
            &root,
            &hc_socket,
            &["get", &address, "--json"],
        ))
        .unwrap();
        if got["status"]["state"].as_str() == Some("working")
            && got.get("foreground").is_some_and(|v| !v.is_null())
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    let DaemonRestartOutcome::Started(daemon) = start_daemon(DaemonOptions {
        state_dir: state_dir.clone(),
        app_version: "0.1.0-test".to_owned(),
        host: "cli".to_owned(),
        managed: false,
        core_config: CoreConfig {
            source: CoreSourceKind::Explicit,
            sockets: vec![hc_socket.clone()],
        },
        handoff_path: None,
        inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
        replica_credential_reader: None,
        remote_updater: None,
    })
    .await
    else {
        run_hc(&hc, &root, &hc_socket, &["server", "stop"]);
        panic!("daemon failed to start");
    };

    let session = connect_local_unix_mux(&daemon.socket_path).await;
    let client = RpcClient::new(session.clone());
    let mut push_stream = client
        .server_stream::<_, StreamInboxResponse>(
            inbox_methods::STREAM_INBOX,
            &StreamInboxRequest {
                resume_cursor: None,
                enable_resume: true,
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("open StreamInbox");
    let _initial: StreamInboxResponse =
        tokio::time::timeout(Duration::from_secs(5), push_stream.recv())
            .await
            .expect("initial snapshot timeout")
            .unwrap()
            .expect("missing initial snapshot");

    // Helper: poll GetInbox until predicate matches our probe entry.

    // 1. External Herdr App sets `herdr.pinned=1` via `hc label` -> Sigo stream & GetInbox see pinned immediately.
    run_hc(
        &hc,
        &root,
        &hc_socket,
        &["label", &address, "herdr.pinned=1"],
    );
    let pinned_entry = wait_entry(&client, &address, |e| {
        e.mark.as_ref().is_some_and(|m| m.pinned)
    })
    .await;
    assert!(pinned_entry.mark.as_ref().unwrap().pinned);

    // 2. External Herdr App clears `herdr.pinned=` -> Sigo sees unpinned.
    run_hc(
        &hc,
        &root,
        &hc_socket,
        &["label", &address, "herdr.pinned="],
    );
    let unpinned_entry = wait_entry(&client, &address, |e| {
        e.mark.as_ref().is_some_and(|m| !m.pinned)
    })
    .await;
    assert!(!unpinned_entry.mark.as_ref().unwrap().pinned);

    // 3. Probe finishes a turn (`done`, turn >= 1) without `herdr.seen` -> Done (unshared fallback).
    run_hc(&hc, &root, &hc_socket, &["keys", &address, "d", "enter"]);
    let done_entry = wait_entry(&client, &address, |e| {
        e.state == AgentState::Done as i32 && e.group == InboxGroup::Done as i32
    })
    .await;
    assert!(done_entry.turn >= 1);
    assert!(!done_entry.mark.as_ref().unwrap().read);

    // 4. External Herdr App sets `herdr.seen=<turn>` -> Sigo transitions Done -> Idle.
    let seen_arg = format!("herdr.seen={}", done_entry.turn);
    run_hc(&hc, &root, &hc_socket, &["label", &address, &seen_arg]);
    let idle_entry = wait_entry(&client, &address, |e| {
        e.group == InboxGroup::Idle as i32 && e.mark.as_ref().is_some_and(|m| m.read)
    })
    .await;
    assert_eq!(idle_entry.state, AgentState::Done as i32);

    // 5. Sigo marks Unread via MarkInbox -> writes `herdr.seen=<turn - 1>` visible to `hc get` and transitions Idle -> Done.
    let done_id = InboxEntryIdentity {
        reference: idle_entry.reference.clone(),
        has_created_at: idle_entry.has_created_at,
        created_at: idle_entry.created_at,
        turn: idle_entry.turn,
        state: idle_entry.state,
        has_since: idle_entry.has_since,
        since: idle_entry.since,
    };
    let _: MarkInboxResponse = client
        .unary(
            inbox_methods::MARK_INBOX,
            &MarkInboxRequest {
                action: InboxMarkAction::Unread as i32,
                entry: Some(done_id.clone()),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("MarkInbox unread");
    let got_unread: serde_json::Value = serde_json::from_str(&run_hc(
        &hc,
        &root,
        &hc_socket,
        &["get", &address, "--json"],
    ))
    .unwrap();
    assert_eq!(
        got_unread["labels"]["herdr.seen"].as_str(),
        Some((idle_entry.turn - 1).to_string().as_str())
    );
    let unread_done = wait_entry(&client, &address, |e| {
        e.group == InboxGroup::Done as i32 && e.mark.as_ref().is_some_and(|m| !m.read)
    })
    .await;
    assert_eq!(unread_done.group, InboxGroup::Done as i32);

    // 6. Blocked (`Needs you`) read stays in Environment SQLite and does NOT overwrite `herdr.seen`.
    run_hc(&hc, &root, &hc_socket, &["keys", &address, "b", "enter"]);
    let blocked_entry = wait_entry(&client, &address, |e| {
        e.state == AgentState::NeedsYou as i32 && e.group == InboxGroup::NeedsYou as i32
    })
    .await;
    let seen_before_blocked_read = serde_json::from_str::<serde_json::Value>(&run_hc(
        &hc,
        &root,
        &hc_socket,
        &["get", &address, "--json"],
    ))
    .unwrap()["labels"]["herdr.seen"]
        .as_str()
        .map(ToOwned::to_owned);
    let blocked_id = InboxEntryIdentity {
        reference: blocked_entry.reference.clone(),
        has_created_at: blocked_entry.has_created_at,
        created_at: blocked_entry.created_at,
        turn: blocked_entry.turn,
        state: blocked_entry.state,
        has_since: blocked_entry.has_since,
        since: blocked_entry.since,
    };
    let _: MarkInboxResponse = client
        .unary(
            inbox_methods::MARK_INBOX,
            &MarkInboxRequest {
                action: InboxMarkAction::Read as i32,
                entry: Some(blocked_id.clone()),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("MarkInbox read blocked");
    let read_blocked = wait_entry(&client, &address, |e| {
        e.state == AgentState::NeedsYou as i32 && e.mark.as_ref().is_some_and(|m| m.read)
    })
    .await;
    assert!(read_blocked.mark.as_ref().unwrap().read);
    let seen_after_blocked_read = serde_json::from_str::<serde_json::Value>(&run_hc(
        &hc,
        &root,
        &hc_socket,
        &["get", &address, "--json"],
    ))
    .unwrap()["labels"]["herdr.seen"]
        .as_str()
        .map(ToOwned::to_owned);
    assert_eq!(seen_after_blocked_read, seen_before_blocked_read);

    // 7. Exit terminal with `herdr.pinned=1`: finished terminal is ignored in projection, and
    //    `MarkInbox(Pin)` on a finished terminal does not re-pin it.
    run_hc(
        &hc,
        &root,
        &hc_socket,
        &["label", &address, "herdr.pinned=1"],
    );
    let _ = wait_entry(&client, &address, |e| {
        e.mark.as_ref().is_some_and(|m| m.pinned)
    })
    .await;
    run_hc(&hc, &root, &hc_socket, &["keys", &address, "q", "enter"]);
    for _ in 0..60 {
        let resp: GetInboxResponse = client
            .unary(
                inbox_methods::GET_INBOX,
                &GetInboxRequest {},
                RpcCallOptions::default(),
            )
            .await
            .expect("GetInbox after exit");
        let still_present = resp.inbox.is_some_and(|i| {
            i.entries.iter().any(|e| {
                e.reference
                    .as_ref()
                    .is_some_and(|r| r.terminal_id == address)
            })
        });
        if !still_present {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let after_exit: GetInboxResponse = client
        .unary(
            inbox_methods::GET_INBOX,
            &GetInboxRequest {},
            RpcCallOptions::default(),
        )
        .await
        .expect("GetInbox after exit final");
    assert!(
        after_exit
            .inbox
            .as_ref()
            .is_none_or(|i| i.entries.iter().all(|e| e
                .reference
                .as_ref()
                .is_none_or(|r| r.terminal_id != address))),
        "finished terminal must not appear in Inbox even with herdr.pinned=1"
    );

    // Unpin via hc directly, then attempt MarkInbox(Pin) on the finished terminal: must be ignored.
    let _ = Command::new(&hc)
        .args(["label", &address, "herdr.pinned="])
        .current_dir(&root)
        .env("HOME", &root)
        .env("HC_SOCKET", &hc_socket)
        .env("XDG_RUNTIME_DIR", &root)
        .env("XDG_CONFIG_HOME", &root)
        .env("XDG_STATE_HOME", &root)
        .env("XDG_DATA_HOME", &root)
        .env("XDG_CACHE_HOME", &root)
        .output();
    let _: MarkInboxResponse = client
        .unary(
            inbox_methods::MARK_INBOX,
            &MarkInboxRequest {
                action: InboxMarkAction::Pin as i32,
                entry: Some(blocked_id),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("MarkInbox pin on finished terminal is a no-op");
    let finished_get = Command::new(&hc)
        .args(["get", &address, "--json"])
        .current_dir(&root)
        .env("HOME", &root)
        .env("HC_SOCKET", &hc_socket)
        .env("XDG_RUNTIME_DIR", &root)
        .env("XDG_CONFIG_HOME", &root)
        .env("XDG_STATE_HOME", &root)
        .env("XDG_DATA_HOME", &root)
        .env("XDG_CACHE_HOME", &root)
        .output()
        .expect("hc get finished");
    if finished_get.status.success() {
        let parsed: serde_json::Value = serde_json::from_slice(&finished_get.stdout).unwrap();
        assert!(
            parsed["labels"].get("herdr.pinned").is_none(),
            "finished terminal must not be pinned by MarkInbox(Pin)"
        );
    }

    session.close("test done");
    daemon.stop().await;
    run_hc(&hc, &root, &hc_socket, &["server", "stop"]);
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn a_blocked_request_takes_one_quick_reply_against_real_core() {
    let Some(hc) = resolve_hc() else {
        eprintln!("skipping real-hc quick reply integration test: hc not found");
        return;
    };

    let root = PathBuf::from("/tmp").join(format!("sigo-reply-e2e-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    ensure_private_socket_dir(&root).unwrap();
    ensure_private_socket_dir(&state_dir).unwrap();
    let hc_socket = root.join("hc.sock");
    run_hc(&hc, &root, &hc_socket, &["server", "start"]);

    // Stands in for Claude Code asking for permission. It writes down every key it gets, keeps the question on the
    // screen, and never reports that it works in between: one blocked request.
    let typed = root.join("typed");
    let probe_path = root.join("probe.py");
    fs::write(
        &probe_path,
        r"
import os, sys, tty
tty.setraw(0)
print('\x1b[2J\x1b[HDo you want to proceed?\r\n\u276f 1. Yes\r\n  2. No\r\n\r\nEsc to cancel\r\n', end='')
print('\x1b]7501;state=blocked:app=claude-code:kind=permission\x1b\\', end='', flush=True)
with open(sys.argv[1], 'ab', buffering=0) as typed:
    while key := os.read(0, 1): typed.write(key)
",
    )
    .unwrap();
    let run_out = run_hc(
        &hc,
        &root,
        &hc_socket,
        &[
            "run",
            "--bg",
            "--no-parent",
            "--no-notify",
            "python3",
            "-u",
            probe_path.to_str().unwrap(),
            typed.to_str().unwrap(),
        ],
    );
    let parsed_run: serde_json::Value = serde_json::from_str(&run_out).unwrap();
    let address = parsed_run["address"].as_str().unwrap().to_owned();

    let DaemonRestartOutcome::Started(daemon) = start_daemon(DaemonOptions {
        state_dir: state_dir.clone(),
        app_version: "0.1.0-test".to_owned(),
        host: "cli".to_owned(),
        managed: false,
        core_config: CoreConfig {
            source: CoreSourceKind::Explicit,
            sockets: vec![hc_socket.clone()],
        },
        handoff_path: None,
        inbox_snooze_ms: 60_000,
        replica_credential_reader: None,
        remote_updater: None,
    })
    .await
    else {
        run_hc(&hc, &root, &hc_socket, &["server", "stop"]);
        panic!("daemon failed to start");
    };
    let session = connect_local_unix_mux(&daemon.socket_path).await;
    let client = RpcClient::new(session.clone());

    let mut request: Option<AgentRequest> = None;
    for _ in 0..100 {
        let got: GetInboxResponse = client
            .unary(
                inbox_methods::GET_INBOX,
                &GetInboxRequest {},
                RpcCallOptions::default(),
            )
            .await
            .expect("GetInbox");
        request = got
            .inbox
            .into_iter()
            .flat_map(|inbox| inbox.entries)
            .find(|entry| {
                entry
                    .reference
                    .as_ref()
                    .is_some_and(|reference| reference.terminal_id == address)
            })
            .and_then(|entry| entry.request);
        if request.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let request = request.expect("the probe never waited for an answer");

    let mut statuses = Vec::new();
    // `9` is no option, so nothing is pressed and the request still waits.
    for key in ["9", "1", "2"] {
        let reply: ReplyInboxResponse = client
            .unary(
                inbox_methods::REPLY_INBOX,
                &ReplyInboxRequest {
                    request: Some(request.clone()),
                    input: Some(InboxQuickReplyInput {
                        kind: InboxQuickReplyInputKind::Key as i32,
                        value: key.to_owned(),
                        keys: Vec::new(),
                    }),
                },
                RpcCallOptions::default(),
            )
            .await
            .expect("ReplyInbox");
        statuses.push(reply.status);
    }
    let mut got = Vec::new();
    for _ in 0..60 {
        got = fs::read(&typed).unwrap_or_default();
        if !got.is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    session.close("test done");
    daemon.stop().await;
    run_hc(&hc, &root, &hc_socket, &["server", "stop"]);
    let _ = fs::remove_dir_all(&root);

    assert_eq!(
        statuses,
        [
            InboxRequestStatus::Unverifiable as i32,
            InboxRequestStatus::Sent as i32,
            InboxRequestStatus::Handled as i32,
        ]
    );
    assert_eq!(String::from_utf8_lossy(&got), "1");
}

/// The core dies without a word about its terminals. What waited there cannot be answered any more,
/// so every device has to stop showing and counting it, and hear of the core that comes back.
#[tokio::test]
async fn a_core_that_dies_takes_its_agents_out_of_an_open_inbox_stream() {
    let Some(hc) = resolve_hc() else {
        eprintln!("skipping real-hc inbox integration test: hc not found");
        return;
    };
    let root = PathBuf::from("/tmp").join(format!("sigo-inbox-gone-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    ensure_private_socket_dir(&root).unwrap();
    ensure_private_socket_dir(&state_dir).unwrap();
    let hc_socket = root.join("hc.sock");
    run_hc(&hc, &root, &hc_socket, &["server", "start"]);
    let asks = r"
import time
print('\x1b]7501;state=blocked:app=claude:kind=question\x1b\\', end='', flush=True)
time.sleep(600)
";
    let args = [
        "run",
        "--bg",
        "--no-parent",
        "--no-notify",
        "python3",
        "-c",
        asks,
    ];
    run_hc(&hc, &root, &hc_socket, &args);

    // The holder can restart the core within the grace period. Control when the
    // daemon can reach it again, independently of how quickly it comes back.
    let endpoint = root.join("endpoint.sock");
    std::os::unix::fs::symlink(&hc_socket, &endpoint).unwrap();
    let DaemonRestartOutcome::Started(daemon) = start_daemon(DaemonOptions {
        state_dir: state_dir.clone(),
        app_version: "0.1.0-test".to_owned(),
        host: "cli".to_owned(),
        managed: false,
        core_config: CoreConfig {
            source: CoreSourceKind::Explicit,
            sockets: vec![endpoint.clone()],
        },
        handoff_path: None,
        inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
        replica_credential_reader: None,
        remote_updater: None,
    })
    .await
    else {
        run_hc(&hc, &root, &hc_socket, &["server", "stop"]);
        panic!("daemon failed to start");
    };
    let session = connect_local_unix_mux(&daemon.socket_path).await;
    let mut stream = RpcClient::new(session.clone())
        .server_stream::<_, StreamInboxResponse>(
            inbox_methods::STREAM_INBOX,
            &StreamInboxRequest {
                resume_cursor: None,
                enable_resume: true,
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("open StreamInbox");

    // What a client that applies each frame shows.
    let mut shown = std::collections::BTreeSet::new();
    let mut wait_for = async |count: usize| {
        let reached = tokio::time::timeout(Duration::from_secs(15), async {
            while shown.len() != count {
                let frame = stream.recv().await.unwrap().expect("the stream stays open");
                match frame.event {
                    Some(stream_inbox_response::Event::Snapshot(snap)) => {
                        shown = (snap.entries.into_iter())
                            .filter_map(|entry| entry.reference)
                            .map(|it| (it.core_id, it.terminal_id))
                            .collect();
                    }
                    Some(stream_inbox_response::Event::Entry(entry)) => {
                        let it = entry.reference.unwrap();
                        shown.insert((it.core_id, it.terminal_id));
                    }
                    Some(stream_inbox_response::Event::Removed(removed)) => {
                        let it = removed.reference.unwrap();
                        shown.remove(&(it.core_id, it.terminal_id));
                    }
                    _ => {}
                }
            }
        })
        .await;
        assert!(reached.is_ok(), "expected {count} agents, still {shown:?}");
    };
    wait_for(1).await;

    let status: serde_json::Value = serde_json::from_str(&run_hc(
        &hc,
        &root,
        &hc_socket,
        &["server", "status", "--json"],
    ))
    .unwrap();
    let pid = status["pid"].to_string();
    fs::remove_file(&endpoint).unwrap();
    assert!(
        Command::new("kill")
            .args(["-9", &pid])
            .status()
            .unwrap()
            .success()
    );
    wait_for(0).await;

    // The programs of a core outlive it, so the next one brings the same agent back.
    run_hc(&hc, &root, &hc_socket, &["server", "start"]);
    std::os::unix::fs::symlink(&hc_socket, &endpoint).unwrap();
    // Asking looks for the core at once, so the test does not wait for macOS to report its files.
    let asked: Result<GetInboxResponse, _> = RpcClient::new(session.clone())
        .unary(
            inbox_methods::GET_INBOX,
            &GetInboxRequest {},
            RpcCallOptions::default(),
        )
        .await;
    assert!(asked.is_ok(), "the core answers again");
    wait_for(1).await;

    session.close("test done");
    daemon.stop().await;
    run_hc(&hc, &root, &hc_socket, &["server", "stop"]);
    let _ = fs::remove_dir_all(&root);
}
