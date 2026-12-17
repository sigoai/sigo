//! Integration tests for `sigo.terminals.v1.TerminalDirectoryService`
//! (`ListDirectory`, `RerunTerminal`, `ReadFinishedScreen`, `ReadTerminalPreviews`,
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
use sigo_daemon::core_probe::CoreConfig;
use sigo_daemon::daemon::{DaemonOptions, StartOutcome, start_daemon};
use sigo_daemon::paths::ensure_private_socket_dir;
use sigo_protocol::environment::v1::CoreSourceKind;
use sigo_protocol::terminals::v1::{
    DirectoryTerminalRef, ListDirectoryRequest, ListDirectoryResponse, ReadFinishedScreenRequest,
    ReadFinishedScreenResponse, ReadTerminalPreviewsRequest, ReadTerminalPreviewsResponse,
    RerunTerminalRequest, RerunTerminalResponse, StageScreenshotRequest, StageScreenshotResponse,
    StreamTerminalPreviewsRequest, StreamTerminalPreviewsResponse,
    stream_terminal_previews_response,
};
use sigo_protocol::{
    DOMAIN_CODE_INVALID_REQUEST, DOMAIN_CODE_TERMINAL_UNAVAILABLE, METHOD_TERMINAL_DIRECTORY_LIST,
    METHOD_TERMINAL_DIRECTORY_READ_FINISHED_SCREEN, METHOD_TERMINAL_DIRECTORY_READ_PREVIEWS,
    METHOD_TERMINAL_DIRECTORY_RERUN, METHOD_TERMINAL_DIRECTORY_STAGE_SCREENSHOT,
    METHOD_TERMINAL_DIRECTORY_STREAM_PREVIEWS,
};
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError, StatusCode};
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
    let core_id = core_session.core_id().to_owned();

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
        inbox_snooze_ms: sigo_daemon::agents::inbox_store::DEFAULT_SNOOZE_MS,
        replica_credential_reader: None,
    })
    .await
    {
        StartOutcome::Started(d) => d,
        _ => panic!("daemon failed to start"),
    };

    let (session, rpc) = connect_rpc(&daemon.socket_path).await;
    let opts = RpcCallOptions {
        deadline_ms: 10_000,
        ..Default::default()
    };

    // --- Test 1: ListDirectory ---
    let dir_resp: ListDirectoryResponse = rpc
        .unary(
            METHOD_TERMINAL_DIRECTORY_LIST,
            &ListDirectoryRequest { refresh: true },
            opts.clone(),
        )
        .await
        .expect("ListDirectory");
    let dir = dir_resp.directory.expect("directory present");
    let env_id = dir.environment_id.clone();
    assert!(!env_id.is_empty());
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
    let live_addr = live_probe.address.clone();

    let cold_term = listed_core
        .terminals
        .iter()
        .find(|t| t.address == finished_addr)
        .expect("finished terminal listed");
    assert_eq!(cold_term.state, "finished");
    assert_eq!(cold_term.exit_code, Some(7));

    // --- Test 2: ReadFinishedScreen ---
    let snap: ReadFinishedScreenResponse = rpc
        .unary(
            METHOD_TERMINAL_DIRECTORY_READ_FINISHED_SCREEN,
            &ReadFinishedScreenRequest {
                reference: Some(DirectoryTerminalRef {
                    environment_id: env_id.clone(),
                    core_id: core_id.clone(),
                    address: finished_addr.clone(),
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
            METHOD_TERMINAL_DIRECTORY_READ_FINISHED_SCREEN,
            &ReadFinishedScreenRequest {
                reference: Some(DirectoryTerminalRef {
                    environment_id: env_id.clone(),
                    core_id: core_id.clone(),
                    address: live_addr.clone(),
                }),
            },
            opts.clone(),
        )
        .await
        .unwrap_err();
    assert!(matches!(
        live_err,
        RpcError::Status { status, ref domain_code, .. }
            if status == StatusCode::NotFound as i32 && domain_code == DOMAIN_CODE_TERMINAL_UNAVAILABLE
    ));

    // --- Test 3: RerunTerminal (with coalescing) ---
    let rerun_req = RerunTerminalRequest {
        reference: Some(DirectoryTerminalRef {
            environment_id: env_id.clone(),
            core_id: core_id.clone(),
            address: rerun_old.clone(),
        }),
    };
    let (r1, r2) = tokio::join!(
        rpc.unary::<RerunTerminalRequest, RerunTerminalResponse>(
            METHOD_TERMINAL_DIRECTORY_RERUN,
            &rerun_req,
            opts.clone(),
        ),
        rpc.unary::<RerunTerminalRequest, RerunTerminalResponse>(
            METHOD_TERMINAL_DIRECTORY_RERUN,
            &rerun_req,
            opts.clone(),
        ),
    );
    let new_addr_1 = r1.expect("rerun 1").address;
    let new_addr_2 = r2.expect("rerun 2").address;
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
                METHOD_TERMINAL_DIRECTORY_READ_PREVIEWS,
                &ReadTerminalPreviewsRequest {
                    references: vec![DirectoryTerminalRef {
                        environment_id: env_id.clone(),
                        core_id: core_id.clone(),
                        address: cat_addr.clone(),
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
        .open_call(METHOD_TERMINAL_DIRECTORY_STREAM_PREVIEWS, opts.clone())
        .expect("StreamTerminalPreviews open_call");
    preview_stream
        .send_request(&StreamTerminalPreviewsRequest {
            references: vec![DirectoryTerminalRef {
                environment_id: env_id.clone(),
                core_id: core_id.clone(),
                address: cat_addr.clone(),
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
            METHOD_TERMINAL_DIRECTORY_STAGE_SCREENSHOT,
            &StageScreenshotRequest {
                target: Some(DirectoryTerminalRef {
                    environment_id: env_id.clone(),
                    core_id: core_id.clone(),
                    address: live_addr.clone(),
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
            METHOD_TERMINAL_DIRECTORY_STAGE_SCREENSHOT,
            &StageScreenshotRequest {
                target: Some(DirectoryTerminalRef {
                    environment_id: env_id.clone(),
                    core_id: core_id.clone(),
                    address: live_addr.clone(),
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
            if status == StatusCode::InvalidArgument as i32 && domain_code == DOMAIN_CODE_INVALID_REQUEST
    ));

    session.close("test complete");
    core_session.close("test complete");
    daemon.stop().await;
    let _ = fs::remove_dir_all(&state_dir);
}
