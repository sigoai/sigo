//! Integration tests for `sigo.terminals.v1.TerminalDirectoryService`
//! (`ListDirectory`, `RerunTerminal`, `EndTerminal`, `ReconnectMachine`, `RemoveMachine`, `ReadFinishedScreen`, `ReadTerminalPreviews`,
//! `StreamTerminalPreviews`, `StageScreenshot`) over a real `sigo-daemon` and isolated `hc`
//! (ADR-0072, SIGO-842).

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use herdr_client::session::{CoreSession, CoreSessionOptions};
use herdr_client::types::TerminalRunParams;
use serde_json::json;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_daemon::{CoreConfig, DaemonOptions, DaemonRestartOutcome, start_daemon};
use sigo_host_state::ensure_private_socket_dir;
use sigo_protocol::environment::v1::CoreSourceKind;
use sigo_protocol::terminals::v1::{
    EndTerminalRequest, EndTerminalResponse, ListDirectoryRequest, ListDirectoryResponse,
    ReadFinishedScreenRequest, ReadFinishedScreenResponse, ReadTerminalPreviewsRequest,
    ReadTerminalPreviewsResponse, ReconnectMachineRequest, ReconnectMachineResponse,
    RemoveMachineRequest, RemoveMachineResponse, RerunTerminalRequest, RerunTerminalResponse,
    StageScreenshotRequest, StageScreenshotResponse, StreamTerminalPreviewsRequest,
    StreamTerminalPreviewsResponse, TerminalRef, stream_terminal_previews_response,
    terminal_directory_service::methods as dir_methods,
};
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError, StatusCode};
use sigo_types::error::codes;
use tokio::net::UnixStream;
use uuid::Uuid;

const SAMPLE_PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQrXj9HwAElgJ4oi6TDwAAAABJRU5ErkJggg==";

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
        let root = temp_dir("sigo-term-dir-hc");
        let socket = root.join("hc.sock");
        let status = Command::new(&hc)
            .args([
                "run",
                "--bg",
                "--name",
                "dir-probe",
                "/bin/sh",
                "-c",
                "printf 'READY_LIVE\\n'; sleep 60",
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
async fn terminal_directory_rerun_snapshot_previews_and_screenshot_work_on_real_core() {
    let Some(hc) = find_hc() else {
        eprintln!("skipping real-hc test: `hc` not found in PATH or SIGO_TEST_HC");
        return;
    };
    let core = IsolatedHc::start(hc);
    let state_dir = temp_dir("sigo-term-dir-state");

    let core_session = CoreSession::connect(&core.socket, CoreSessionOptions::default())
        .await
        .expect("connect core");
    let core_id = core_session.core_id().to_string();

    // 1. Spawn a finished terminal (exits with code 7 and prints CJK + styled text).
    let finished_addr = core_session
        .terminal_run(TerminalRunParams {
            argv: Some(vec![
                "/bin/sh".to_owned(),
                "-c".to_owned(),
                "printf '\\033[1;31mCOLD 宽\\033[0m\\n\\n  tail\\n'; exit 7".to_owned(),
            ]),
            name: Some("cold-helper".to_owned()),
            keep: Some(true),
            ..Default::default()
        })
        .await
        .expect("spawn cold-helper")
        .address;

    // Wait for cold-helper to exit with code 7.
    let mut exited = false;
    for _ in 0..40 {
        if let Ok(term) = core_session.terminal_get(&finished_addr).await
            && term.state == herdr_client::types::TerminalState::Finished
        {
            assert_eq!(term.exit_code, Some(7));
            exited = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(exited, "cold-helper did not exit in time");

    // 2. Spawn another terminal that will be placed in layout, killed, and rerun.
    let rerun_old = core_session
        .terminal_run(TerminalRunParams {
            argv: Some(vec![
                "/bin/sh".to_owned(),
                "-c".to_owned(),
                "printf 'RERUN_OK\\n'; sleep 60".to_owned(),
            ]),
            name: Some("rerun-target".to_owned()),
            keep: Some(true),
            ..Default::default()
        })
        .await
        .expect("spawn rerun-target")
        .address;

    let _ = core_session
        .doc_set(
            "herdr-app",
            0,
            json!({
                "spaces": [{
                    "id": "sp-1",
                    "name": "Main",
                    "x_preserve": "yes",
                    "tabs": [{
                        "id": "tab-1",
                        "name": "Tab 1",
                        "root": {
                            "id": "pane-1",
                            "type": "block",
                            "content": { "terminal": rerun_old }
                        }
                    }]
                }]
            }),
        )
        .await
        .expect("seed layout");

    let _ = core_session
        .terminal_kill(&rerun_old)
        .await
        .expect("kill rerun target");

    // Start real Rust Host daemon.
    let DaemonRestartOutcome::Started(daemon) = start_daemon(DaemonOptions {
        state_dir: state_dir.clone(),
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
    else {
        panic!("daemon failed to start")
    };

    let (session, rpc) = connect_rpc(&daemon.socket_path).await;
    let opts = RpcCallOptions {
        deadline_ms: 10_000,
        ..Default::default()
    };

    // --- Test 1: ListDirectory ---
    let dir_resp: ListDirectoryResponse = rpc
        .unary(
            dir_methods::LIST_DIRECTORY,
            &ListDirectoryRequest { refresh: true },
            opts.clone(),
        )
        .await
        .expect("ListDirectory");
    let dir = dir_resp.directory.expect("directory present");
    let env_id = dir.environment_id.clone();
    assert_ne!(env_id, "");
    let listed_core = dir
        .cores
        .iter()
        .find(|c| c.core_id == core_id)
        .expect("core in directory");
    let live_probe = listed_core
        .terminals
        .iter()
        .find(|t| t.name.as_deref() == Some("dir-probe"))
        .expect("live probe listed");
    assert_eq!(live_probe.state, "live");
    let live_addr = live_probe.terminal_id.clone();

    let cold_term = listed_core
        .terminals
        .iter()
        .find(|t| t.terminal_id == finished_addr)
        .expect("finished terminal listed");
    assert_eq!(cold_term.state, "finished");
    assert_eq!(cold_term.exit_code, Some(7));

    // --- Test 2: ReadFinishedScreen ---
    let snap: ReadFinishedScreenResponse = rpc
        .unary(
            dir_methods::READ_FINISHED_SCREEN,
            &ReadFinishedScreenRequest {
                reference: Some(TerminalRef {
                    environment_id: env_id.clone(),
                    core_id: core_id.clone(),
                    terminal_id: finished_addr.clone(),
                }),
            },
            opts.clone(),
        )
        .await
        .expect("ReadFinishedScreen");
    assert_eq!(snap.text, "COLD 宽\n\n  tail");

    // Live terminal must be rejected with NOT_FOUND / terminal_unavailable.
    let live_err = rpc
        .unary::<ReadFinishedScreenRequest, ReadFinishedScreenResponse>(
            dir_methods::READ_FINISHED_SCREEN,
            &ReadFinishedScreenRequest {
                reference: Some(TerminalRef {
                    environment_id: env_id.clone(),
                    core_id: core_id.clone(),
                    terminal_id: live_addr.clone(),
                }),
            },
            opts.clone(),
        )
        .await
        .unwrap_err();
    assert!(matches!(
        live_err,
        RpcError::Status { status, ref domain_code, .. }
            if status == StatusCode::NotFound as i32 && domain_code == codes::TERMINAL_UNAVAILABLE
    ));

    // --- Test 3: RerunTerminal (with coalescing) ---
    let rerun_req = RerunTerminalRequest {
        reference: Some(TerminalRef {
            environment_id: env_id.clone(),
            core_id: core_id.clone(),
            terminal_id: rerun_old.clone(),
        }),
    };
    let (r1, r2) = tokio::join!(
        rpc.unary::<RerunTerminalRequest, RerunTerminalResponse>(
            dir_methods::RERUN_TERMINAL,
            &rerun_req,
            opts.clone(),
        ),
        rpc.unary::<RerunTerminalRequest, RerunTerminalResponse>(
            dir_methods::RERUN_TERMINAL,
            &rerun_req,
            opts.clone(),
        ),
    );
    let new_addr_1 = r1.expect("rerun 1").terminal_id;
    let new_addr_2 = r2.expect("rerun 2").terminal_id;
    assert_eq!(new_addr_1, new_addr_2, "concurrent reruns must coalesce");
    assert_ne!(new_addr_1, rerun_old);

    let updated_doc = core_session.doc_get("herdr-app").await.expect("doc_get");
    assert_eq!(
        updated_doc.value["spaces"][0]["tabs"][0]["root"]["content"]["terminal"],
        json!(new_addr_1)
    );
    assert_eq!(updated_doc.value["spaces"][0]["x_preserve"], json!("yes"));

    // --- Test 4: ReadTerminalPreviews + StreamTerminalPreviews (Snapshot + live Delta) ---
    let cat_addr = core_session
        .terminal_run(TerminalRunParams {
            argv: Some(vec![
                "/bin/sh".to_owned(),
                "-c".to_owned(),
                "printf 'BEFORE_DELTA\\n'; read line; printf 'AFTER_%s\\n' \"$line\"; sleep 60"
                    .to_owned(),
            ]),
            name: Some("preview-delta".to_owned()),
            keep: Some(false),
            ..Default::default()
        })
        .await
        .expect("spawn preview-delta")
        .address;

    let preview_key = format!("{core_id}:{cat_addr}");
    let mut ready_preview = false;
    for _ in 0..40 {
        let previews: ReadTerminalPreviewsResponse = rpc
            .unary(
                dir_methods::READ_TERMINAL_PREVIEWS,
                &ReadTerminalPreviewsRequest {
                    references: vec![TerminalRef {
                        environment_id: env_id.clone(),
                        core_id: core_id.clone(),
                        terminal_id: cat_addr.clone(),
                    }],
                    lines: Some(10),
                },
                opts.clone(),
            )
            .await
            .expect("ReadTerminalPreviews");
        if previews
            .previews
            .get(&preview_key)
            .is_some_and(|t| t.contains("BEFORE_DELTA"))
        {
            ready_preview = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(ready_preview, "expected BEFORE_DELTA in preview");

    let mut preview_stream = rpc
        .open_call(dir_methods::STREAM_TERMINAL_PREVIEWS, opts.clone())
        .expect("StreamTerminalPreviews open_call");
    preview_stream
        .send_request(&StreamTerminalPreviewsRequest {
            references: vec![TerminalRef {
                environment_id: env_id.clone(),
                core_id: core_id.clone(),
                terminal_id: cat_addr.clone(),
            }],
            lines: Some(10),
            resume_cursor: None,
        })
        .await
        .expect("send StreamTerminalPreviewsRequest");
    preview_stream.close_requests();
    let first_frame = tokio::time::timeout(
        Duration::from_secs(5),
        preview_stream.recv_response::<StreamTerminalPreviewsResponse>(),
    )
    .await
    .expect("initial preview frame timeout")
    .expect("ok frame")
    .expect("stream frame");
    assert_eq!(first_frame.revision, 1);
    match first_frame.event {
        Some(stream_terminal_previews_response::Event::Snapshot(snap)) => {
            assert!(
                snap.previews
                    .get(&preview_key)
                    .is_some_and(|t| t.contains("BEFORE_DELTA"))
            );
        }
        other => panic!("expected Snapshot event, got {other:?}"),
    }

    // Trigger PTY output on `cat_addr` and assert a live Delta frame arrives.
    let _ = core_session
        .terminal_send(herdr_client::types::TerminalSendParams {
            caller: None,
            condition: None,
            force: None,
            terminal: cat_addr.clone(),
            text: "STREAMED_OK\r".to_owned(),
            timeout: None,
            wait: None,
        })
        .await
        .expect("send line to preview-delta");

    let mut saw_delta = false;
    let delta_deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while tokio::time::Instant::now() < delta_deadline {
        let remaining = delta_deadline.saturating_duration_since(tokio::time::Instant::now());
        if let Ok(Ok(Some(frame))) = tokio::time::timeout(
            remaining,
            preview_stream.recv_response::<StreamTerminalPreviewsResponse>(),
        )
        .await
            && let Some(stream_terminal_previews_response::Event::Delta(delta)) = frame.event
            && delta
                .upserts
                .get(&preview_key)
                .is_some_and(|t| t.contains("AFTER_STREAMED_OK"))
        {
            assert!(frame.revision >= 2);
            saw_delta = true;
            break;
        }
    }
    assert!(
        saw_delta,
        "expected live Delta containing AFTER_STREAMED_OK"
    );
    drop(preview_stream);

    // --- Test 5: StageScreenshot (valid PNG + invalid PNG) ---
    let png_bytes = BASE64_STANDARD.decode(SAMPLE_PNG_B64).unwrap();
    let staged: StageScreenshotResponse = rpc
        .unary(
            dir_methods::STAGE_SCREENSHOT,
            &StageScreenshotRequest {
                target: Some(TerminalRef {
                    environment_id: env_id.clone(),
                    core_id: core_id.clone(),
                    terminal_id: live_addr.clone(),
                }),
                name: "Screenshot.png".to_owned(),
                data: png_bytes.clone(),
            },
            opts.clone(),
        )
        .await
        .expect("StageScreenshot valid PNG");
    assert!(
        staged.path.ends_with("Screenshot.png"),
        "unexpected staged path: {}",
        staged.path
    );
    assert_eq!(fs::read(&staged.path).expect("read staged file"), png_bytes);

    let bad_img_err = rpc
        .unary::<StageScreenshotRequest, StageScreenshotResponse>(
            dir_methods::STAGE_SCREENSHOT,
            &StageScreenshotRequest {
                target: Some(TerminalRef {
                    environment_id: env_id.clone(),
                    core_id: core_id.clone(),
                    terminal_id: live_addr.clone(),
                }),
                name: "Invalid.png".to_owned(),
                data: b"This is not a PNG.".to_vec(),
            },
            opts,
        )
        .await
        .unwrap_err();
    assert!(matches!(
        bad_img_err,
        RpcError::Status { status, ref domain_code, .. }
            if status == StatusCode::InvalidArgument as i32 && domain_code == codes::INVALID_REQUEST
    ));

    session.close("test complete");
    core_session.close("test complete");
    daemon.stop().await;
    let _ = fs::remove_dir_all(&state_dir);
}

/// Adds `machine` to `core` as `box`, through a script instead of SSH.
fn add_machine(core: &IsolatedHc, machine: &IsolatedHc) {
    use std::os::unix::fs::PermissionsExt;
    let script = core.root.join("box.sh");
    fs::write(
        &script,
        format!(
            "#!/bin/sh\nexport HOME=\"{d}\" XDG_RUNTIME_DIR=\"{d}\" XDG_CONFIG_HOME=\"{d}\" \
             XDG_DATA_HOME=\"{d}\" XDG_STATE_HOME=\"{d}\" XDG_CACHE_HOME=\"{d}\" \
             HC_SOCKET=\"{s}\" PATH=\"{hc}:$PATH\"\nexec /bin/sh -c \"$1\"\n",
            d = machine.root.display(),
            s = machine.socket.display(),
            hc = core.hc.parent().unwrap().display(),
        ),
    )
    .unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).unwrap();
    let added = Command::new(&core.hc)
        .args(["machine", "add", "--via"])
        .arg(&script)
        .args(["--name", "box", "--json"])
        .env("HOME", &core.root)
        .env("HC_SOCKET", &core.socket)
        .env("XDG_RUNTIME_DIR", &core.root)
        .env("XDG_CONFIG_HOME", &core.root)
        .env("XDG_STATE_HOME", &core.root)
        .env("XDG_DATA_HOME", &core.root)
        .env("XDG_CACHE_HOME", &core.root)
        .output()
        .expect("hc machine add");
    assert!(
        added.status.success(),
        "hc machine add failed: {}",
        String::from_utf8_lossy(&added.stderr)
    );
}

fn domain_error(error: RpcError) -> (String, String) {
    match error {
        RpcError::Status {
            domain_code,
            message,
            ..
        } => (domain_code, message),
        other => panic!("expected a domain error, got {other:?}"),
    }
}

#[tokio::test]
async fn ends_a_program_and_reconnects_and_forgets_a_machine_on_real_cores() {
    let Some(hc) = find_hc() else {
        eprintln!("skipping real-hc test: `hc` not found in PATH or SIGO_TEST_HC");
        return;
    };
    // The core that dials the machine stops before the machine does.
    let machine = IsolatedHc::start(hc.clone());
    let core = IsolatedHc::start(hc);
    add_machine(&core, &machine);
    let state_dir = temp_dir("sigo-term-dir-state");
    let core_session = CoreSession::connect(&core.socket, CoreSessionOptions::default())
        .await
        .expect("connect core");
    let run = |script: &str| {
        core_session.terminal_run(TerminalRunParams {
            argv: Some(["/bin/sh", "-c", script].map(str::to_owned).to_vec()),
            keep: Some(true),
            ..Default::default()
        })
    };
    let live = run("sleep 60").await.expect("run").address;
    let finished = run("exit 3").await.expect("run").address;

    let DaemonRestartOutcome::Started(daemon) = start_daemon(DaemonOptions {
        state_dir: state_dir.clone(),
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
    else {
        panic!("failed to start daemon")
    };
    let environment_id = daemon.streams.local_environment_id().await.to_string();
    let (session, rpc) = connect_rpc(&daemon.socket_path).await;
    let opts = RpcCallOptions {
        deadline_ms: 40_000,
        ..Default::default()
    };

    // A live program, one that finished, and one that is already gone all count as ended.
    for terminal_id in [&live, &finished, &live] {
        rpc.unary::<_, EndTerminalResponse>(
            dir_methods::END_TERMINAL,
            &EndTerminalRequest {
                reference: Some(TerminalRef {
                    environment_id: environment_id.clone(),
                    core_id: core_session.core_id().to_string(),
                    terminal_id: terminal_id.clone(),
                }),
            },
            opts.clone(),
        )
        .await
        .expect("EndTerminal");
        assert!(core_session.terminal_get(terminal_id).await.is_err());
    }

    let machine_session = CoreSession::connect(&machine.socket, CoreSessionOptions::default())
        .await
        .expect("connect machine");
    let machine_id = machine_session.core_id().to_string();
    let reconnect = ReconnectMachineRequest {
        environment_id: environment_id.clone(),
        machine_id: machine_id.clone(),
    };
    rpc.unary::<_, ReconnectMachineResponse>(
        dir_methods::RECONNECT_MACHINE,
        &reconnect,
        opts.clone(),
    )
    .await
    .expect("ReconnectMachine");

    let remove = RemoveMachineRequest {
        environment_id: environment_id.clone(),
        machine_id,
    };
    rpc.unary::<_, RemoveMachineResponse>(dir_methods::REMOVE_MACHINE, &remove, opts.clone())
        .await
        .expect("RemoveMachine");
    let known = core_session.machine_list().await.unwrap().machines;
    assert_eq!(known.len(), 0, "{known:?}");
    let left = machine_session
        .terminal_list(herdr_client::types::TerminalListParams::default())
        .await
        .unwrap();
    assert!(!left.terminals.is_empty(), "its programs keep running");
    let listed: ListDirectoryResponse = rpc
        .unary(
            dir_methods::LIST_DIRECTORY,
            &ListDirectoryRequest::default(),
            opts.clone(),
        )
        .await
        .expect("ListDirectory");
    assert!(!format!("{listed:?}").contains("\"box\""), "{listed:?}");

    let error = rpc
        .unary::<_, ReconnectMachineResponse>(dir_methods::RECONNECT_MACHINE, &reconnect, opts)
        .await
        .unwrap_err();
    assert_eq!(
        domain_error(error).1,
        "This machine is no longer in the list."
    );

    session.close("test complete");
    machine_session.close("test complete");
    core_session.close("test complete");
    daemon.stop().await;
    let _ = fs::remove_dir_all(&state_dir);
}
