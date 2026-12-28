//! Black-box integration tests for the on-demand Rust Runtime host and Bots CRUD/Materials
//! against the compiled `sigo` executable (SIGO-836, ADR-0068, ADR-0072).

use std::fs;
use std::io::{BufRead, BufReader};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use sigo_cli::daemon_rpc::CliDaemonClient;
use sigo_platform::process::{Signal, signal_process};
use sigo_protocol::bots::v1::{
    BotAvatar, BotImports, BotsServiceClient, CreateBotRequest, DeleteBotRequest,
    GetBotDocumentRequest, GetBotRequest, ListBotsRequest, SaveBotDocumentRequest,
    StreamBotsRequest, UpdateBotRequest,
};
use sigo_protocol::environment::v1::DegradedCapabilityCode;
use sigo_protocol::runtime::v1::{
    GetLinkedIdentityRequest, RuntimeHostServiceClient, RuntimeInternalServiceClient, WakeRequest,
    WakeSource,
};
use sigo_records::{
    ClientInstanceId, DownstreamRecord, MountMode, RecordDecoder, TerminalGrid, TerminalReference,
    UpstreamRecord, encode_upstream,
};
use sigo_rpc::{RpcCallOptions, RpcError, StatusCode};
use sigo_store::ensure_private_dir;
use sigo_types::error::codes;
use uuid::Uuid;

pub(crate) fn sigo_bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_sigo"))
}

pub(crate) fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        Uuid::new_v4()
    ));
    ensure_private_dir(&dir).unwrap();
    dir
}

/// Lists direct child PIDs of `parent_pid` whose command line includes `--internal-runtime`.
#[cfg(unix)]
pub(crate) fn runtime_child_pids(parent_pid: u32) -> Vec<u32> {
    let out = Command::new("ps")
        .args(["-o", "pid=,ppid=,command=", "-ax"])
        .output()
        .expect("ps should run");
    let text = String::from_utf8_lossy(&out.stdout);
    let mut pids = Vec::new();
    for line in text.lines() {
        let mut parts = line.split_whitespace();
        let Some(pid_str) = parts.next() else {
            continue;
        };
        let Some(ppid_str) = parts.next() else {
            continue;
        };
        let cmd: String = parts.collect::<Vec<_>>().join(" ");
        if let (Ok(pid), Ok(ppid)) = (pid_str.parse::<u32>(), ppid_str.parse::<u32>())
            && ppid == parent_pid
            && cmd.contains("--internal-runtime")
        {
            pids.push(pid);
        }
    }
    pids
}

pub(crate) struct SpawnedDaemon {
    child: Child,
    pub(crate) pid: u32,
}

impl SpawnedDaemon {
    pub(crate) fn start(
        root: &Path,
        state_dir: &Path,
        hc_socket: &Path,
        extra_env: &[(&str, &str)],
    ) -> Self {
        let mut cmd = Command::new(sigo_bin());
        cmd.args(["daemon", "run"])
            .env("HOME", root)
            .env("SIGO_STATE_DIR", state_dir)
            .env("SIGO_PORT", "0")
            .env("HC_SOCKET", hc_socket)
            .env("SIGO_CORE_SOCKETS", "[]")
            .env_remove("SIGO_RELAY_ORIGIN")
            .env_remove("SIGO_TOKEN")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        for &(k, v) in extra_env {
            cmd.env(k, v);
        }

        let mut child = cmd.spawn().expect("spawn sigo daemon run");
        let pid = child.id();
        let stdout = child.stdout.take().expect("stdout piped");
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut ready = false;
        while Instant::now() < deadline {
            line.clear();
            let n = reader.read_line(&mut line).unwrap_or(0);
            if n == 0 {
                break;
            }
            if line.starts_with("Listening on ") {
                ready = true;
                break;
            }
        }
        assert!(ready, "daemon failed to emit Listening line (pid {pid})");
        // Drain remaining stdout on a background thread so the child never blocks on pipe writes.
        std::thread::spawn(move || {
            let mut sink = String::new();
            while reader.read_line(&mut sink).unwrap_or(0) > 0 {
                sink.clear();
            }
        });
        Self { child, pid }
    }

    pub(crate) fn stop(mut self) {
        let _ = signal_process(self.pid, Signal::Terminate);
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = self.child.try_wait() {
                return;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(unix)]
#[tokio::test]
async fn zero_boot_unconfigured_then_on_demand_crud_materials_and_idle_exit() {
    let root = temp_dir("sigo-rt-bb-lifecycle");
    let state_dir = root.join("state");
    ensure_private_dir(&state_dir).unwrap();
    let missing_core = root.join("absent-core.sock");

    let daemon = SpawnedDaemon::start(
        &root,
        &state_dir,
        &missing_core,
        &[("SIGO_RUNTIME_IDLE_MS", "900"), ("SIGO_LOG", "debug")],
    );

    // 1. ADR-0072 zero-boot invariant: across a full idle window (> 900 ms), zero Runtime
    //    processes are ever spawned and `bots.sqlite` is never created.
    let zero_boot_end = Instant::now() + Duration::from_millis(1_300);
    while Instant::now() < zero_boot_end {
        assert!(
            runtime_child_pids(daemon.pid).is_empty(),
            "Runtime must NEVER start on a Computer with zero Bots and zero Routines"
        );
        for file in [
            "bots.sqlite",
            "bots.sqlite-wal",
            "bots.sqlite-shm",
            "runtime-state.pb",
        ] {
            assert!(
                !state_dir.join(file).exists(),
                "{file} must not be created while Runtime is unused"
            );
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(3))
        .await
        .expect("connect to daemon");

    let hello = client
        .hello(
            env!("CARGO_PKG_VERSION"),
            vec!["bots".to_owned(), "runtime-ondemand".to_owned()],
            Duration::from_secs(2),
        )
        .await
        .expect("hello");
    assert!(hello.features.contains(&"bots".to_owned()));
    assert!(hello.features.contains(&"runtime-ondemand".to_owned()));
    assert!(
        !hello
            .degraded
            .iter()
            .any(|d| d.module == "runtime_host" || d.module == "bots_store")
    );

    // 1b. Calling RuntimeInternalService externally is rejected (Unimplemented) and NEVER boots Runtime.
    let internal = RuntimeInternalServiceClient::new(client.rpc().clone());
    let internal_err = internal
        .wake(
            &WakeRequest {
                source: WakeSource::Request as i32,
                detail: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    match internal_err {
        RpcError::Status { status, .. } => assert_eq!(status, StatusCode::Unimplemented as i32),
        other => {
            panic!("expected Unimplemented for external RuntimeInternalService, got {other:?}")
        }
    }
    assert!(
        runtime_child_pids(daemon.pid).is_empty(),
        "external RuntimeInternalService call must never boot Runtime"
    );

    let host = RuntimeHostServiceClient::new(client.rpc().clone());
    let result = host
        .get_linked_identity(&GetLinkedIdentityRequest {}, RpcCallOptions::default())
        .await;
    assert!(
        matches!(result, Err(RpcError::Status { status, .. }) if status == StatusCode::Unimplemented as i32)
    );
    assert_eq!(runtime_child_pids(daemon.pid), Vec::<u32>::new());

    // 2. Asking for the Bots of a computer without one starts nothing (ADR-0118).
    let bots = BotsServiceClient::new(client.rpc().clone());
    let listed = bots
        .list_bots(
            &ListBotsRequest {},
            RpcCallOptions {
                deadline_ms: 40_000,
                ..Default::default()
            },
        )
        .await
        .expect("ListBots");
    assert_eq!(
        listed.first_bot.map(|bot| bot.name),
        Some("Nova".to_owned())
    );
    assert_eq!(
        listed.bots,
        Vec::<sigo_protocol::bots::v1::BotSummary>::new()
    );

    assert_eq!(runtime_child_pids(daemon.pid), Vec::<u32>::new());

    // 3. The first change wakes Runtime on demand. Create Bot, validate GetBot version check, UpdateBot, and Materials Get/Save.
    let created = bots
        .create_bot(
            &CreateBotRequest {
                name: "Sentinel".to_owned(),
                preset: "blank".to_owned(),
                avatar: Some(BotAvatar { seed: 4, tone: 2 }),
                responsibility: "Verify Rust runtime persistence.".to_owned(),
                runtime: "local".to_owned(),
                agent_driver: "claude-code".to_owned(),
                imports: Some(BotImports {
                    soul: String::new(),
                    memory: "# Memory\n\n- Initial note".to_owned(),
                    agents: String::new(),
                }),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("CreateBot");
    let bot_id = created.bot.expect("bot").id;
    let pids_after_wake = runtime_child_pids(daemon.pid);
    assert_eq!(pids_after_wake.len(), 1, "expected 1 on-demand Runtime PID");
    let first_runtime_pid = pids_after_wake[0];
    let traced = RpcCallOptions {
        trace_id: "e2e-list-bots".into(),
        ..Default::default()
    };
    let listed = bots.list_bots(&ListBotsRequest {}, traced).await.unwrap();
    assert_eq!((listed.bots.len(), listed.first_bot), (1, None));

    // Version mismatch returns structured FailedPrecondition + bot_conversation_version_mismatch.
    let mismatch = bots
        .get_bot(
            &GetBotRequest {
                bot_id: bot_id.clone(),
                protocol_version: 99,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    match mismatch {
        RpcError::Status {
            status,
            domain_code,
            ..
        } => {
            assert_eq!(status, StatusCode::FailedPrecondition as i32);
            assert_eq!(domain_code, codes::BOT_CONVERSATION_VERSION_MISMATCH);
        }
        other => panic!("expected FailedPrecondition, got {other:?}"),
    }

    let renamed = bots
        .update_bot(
            &UpdateBotRequest {
                bot_id: bot_id.clone(),
                action: "rename".to_owned(),
                name: "Sentinel Prime".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("UpdateBot rename");
    assert_eq!(renamed.bot.unwrap().name, "Sentinel Prime");

    let saved = bots
        .save_bot_document(
            &SaveBotDocumentRequest {
                bot_id: bot_id.clone(),
                kind: "memory".to_owned(),
                content: "# Memory\n\n- Persisted one\n- Persisted two\n".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("SaveBotDocument");
    assert_eq!(saved.bot.unwrap().memory_note_count, 2);

    // The client abandons a stream after half-closing it. The reset must reach the Runtime handler,
    // which otherwise notices only when its next heartbeat fails after 15 seconds.
    let mut abandoned = bots
        .stream_bots(
            &StreamBotsRequest {
                protocol_version: 5,
                ..Default::default()
            },
            RpcCallOptions {
                trace_id: "e2e-abandoned".into(),
                ..Default::default()
            },
        )
        .await
        .expect("StreamBots");
    assert!(abandoned.recv().await.unwrap().is_some());
    drop(abandoned);
    let runtime_log = state_dir.join("logs/runtime.log");
    let finished = |log: &str| {
        log.lines()
            .any(|line| line.contains("e2e-abandoned") && line.contains("RPC finished"))
    };
    let cancel_deadline = Instant::now() + Duration::from_secs(8);
    while !finished(&fs::read_to_string(&runtime_log).unwrap()) {
        assert!(
            Instant::now() < cancel_deadline,
            "Runtime kept serving an abandoned stream"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    // One trace ID identifies the call in both processes, and the Runtime log holds no user content.
    let runtime_text = fs::read_to_string(&runtime_log).unwrap();
    let daemon_text = fs::read_to_string(state_dir.join("logs/daemon.log")).unwrap();
    assert!(daemon_text.contains("trace_id=\"e2e-list-bots\""));
    assert!(runtime_text.contains("trace_id=\"e2e-list-bots\" caller_kind=\"daemon\""));
    assert!(runtime_text.contains("Runtime process started"));
    for content in [
        "Persisted one",
        "Verify Rust runtime persistence",
        "Sentinel",
    ] {
        assert!(!runtime_text.contains(content), "leaked {content:?}");
    }
    let mode = fs::metadata(&runtime_log).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);

    // 4. Wait for Runtime to auto-exit after the 900 ms idle window.
    let idle_deadline = Instant::now() + Duration::from_secs(6);
    while Instant::now() < idle_deadline {
        if runtime_child_pids(daemon.pid).is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(
        runtime_child_pids(daemon.pid).is_empty(),
        "Runtime process (pid {first_runtime_pid}) should have exited after idle timeout"
    );

    // 5. Subsequent GetBot + GetBotDocument wakes a fresh Runtime PID and preserves persisted state.
    let fetched = bots
        .get_bot(
            &GetBotRequest {
                bot_id: bot_id.clone(),
                protocol_version: 5,
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("GetBot after idle restart");
    assert_eq!(fetched.bot.unwrap().name, "Sentinel Prime");

    let doc = bots
        .get_bot_document(
            &GetBotDocumentRequest {
                bot_id: bot_id.clone(),
                kind: "memory".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("GetBotDocument after idle restart");
    assert!(doc.document.unwrap().content.contains("Persisted two"));

    let pids_after_second_wake = runtime_child_pids(daemon.pid);
    assert_eq!(pids_after_second_wake.len(), 1);
    assert_ne!(pids_after_second_wake[0], first_runtime_pid);

    // 6. DeleteBot removes persisted state and returns bot_not_found on subsequent GetBot.
    let deleted = bots
        .delete_bot(
            &DeleteBotRequest {
                bot_id: bot_id.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("DeleteBot");
    assert!(deleted.deleted);

    let not_found = bots
        .get_bot(
            &GetBotRequest {
                bot_id: bot_id.clone(),
                protocol_version: 5,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    match not_found {
        RpcError::Status {
            status,
            domain_code,
            ..
        } => {
            assert_eq!(status, StatusCode::NotFound as i32);
            assert_eq!(domain_code, codes::BOT_NOT_FOUND);
        }
        other => panic!("expected NotFound, got {other:?}"),
    }

    client.close();
    daemon.stop();
    let _ = fs::remove_dir_all(&root);
}

/// An agent may sit in a terminal of a core that hangs, so nobody passes for a person then.
#[cfg(unix)]
#[tokio::test]
async fn a_core_that_does_not_answer_lets_no_local_caller_decide_for_a_person() {
    let root = temp_dir("sigo-rt-bb-mute");
    let state_dir = root.join("state");
    ensure_private_dir(&state_dir).unwrap();
    let mute_core = root.join("mute-core.sock");
    let _listener = std::os::unix::net::UnixListener::bind(&mute_core).unwrap();
    let daemon = SpawnedDaemon::start(&root, &state_dir, &mute_core, &[]);
    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(3))
        .await
        .expect("connect to daemon");
    let bots = BotsServiceClient::new(client.rpc().clone());
    let request = DeleteBotRequest {
        bot_id: "bot_000000000000".to_owned(),
    };
    let refused = bots.delete_bot(&request, RpcCallOptions::default()).await;
    match refused.unwrap_err() {
        RpcError::Status { domain_code, .. } => {
            assert_eq!(domain_code, codes::CALLER_IDENTITY_UNAVAILABLE);
        }
        other => panic!("expected a refusal, got {other:?}"),
    }
    client.close();
    daemon.stop();
    let _ = fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[tokio::test]
async fn unavailable_runtime_returns_structured_trailer_and_reports_degraded_in_hello_and_doctor() {
    let root = temp_dir("sigo-rt-bb-unavail");
    let state_dir = root.join("state");
    ensure_private_dir(&state_dir).unwrap();
    let missing_core = root.join("absent-core.sock");
    let missing_runtime = root.join("missing-runtime-binary");

    let daemon = SpawnedDaemon::start(
        &root,
        &state_dir,
        &missing_core,
        &[
            ("SIGO_RUNTIME_EXECUTABLE", missing_runtime.to_str().unwrap()),
            ("SIGO_RUNTIME_RETRY_BASE_MS", "200"),
        ],
    );

    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(3))
        .await
        .expect("connect to daemon");

    let bots = BotsServiceClient::new(client.rpc().clone());
    let err = bots
        .get_bot(
            &GetBotRequest {
                bot_id: "bot_any".to_owned(),
                protocol_version: 5,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    match err {
        RpcError::Status {
            status,
            domain_code,
            ..
        } => {
            assert_eq!(status, StatusCode::Unavailable as i32);
            assert_eq!(domain_code, codes::RUNTIME_UNAVAILABLE);
        }
        other => panic!("expected Unavailable/runtime_unavailable, got {other:?}"),
    }

    let hello = client
        .hello(env!("CARGO_PKG_VERSION"), vec![], Duration::from_secs(2))
        .await
        .expect("hello after runtime failure");
    let degraded = hello
        .degraded
        .iter()
        .find(|d| d.module == "runtime_host")
        .expect("runtime_host must be reported in HelloResponse.degraded");
    assert_eq!(
        degraded.code,
        DegradedCapabilityCode::RuntimeUnavailable as i32
    );

    let doctor = Command::new(sigo_bin())
        .args(["doctor", "--offline", "--json"])
        .env("HOME", &root)
        .env("SIGO_STATE_DIR", &state_dir)
        .env("HC_SOCKET", &missing_core)
        .output()
        .expect("run sigo doctor");
    assert_eq!(doctor.status.code(), Some(1));
    let doc_json: serde_json::Value =
        serde_json::from_slice(&doctor.stdout).expect("doctor json output");
    let checks = doc_json["checks"].as_array().expect("checks array");
    let runtime_check = checks
        .iter()
        .find(|c| c["id"] == "runtime_host")
        .expect("runtime_host check in doctor output");
    assert_eq!(runtime_check["status"], "fail");
    assert_eq!(runtime_check["code"], "runtime_unavailable");
    let daemon_check = checks
        .iter()
        .find(|c| c["id"] == "daemon")
        .expect("daemon check");
    assert_eq!(daemon_check["status"], "pass");

    client.close();
    daemon.stop();
    let _ = fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[tokio::test]
async fn doctor_compares_release_versions_of_the_cli_and_the_daemon() {
    let root = temp_dir("sigo-doctor-version");
    let state_dir = root.join("state");
    ensure_private_dir(&state_dir).unwrap();
    let missing_core = root.join("absent-core.sock");
    // A release version differs from the Cargo package version, as it does in a shipped build.
    let daemon = SpawnedDaemon::start(
        &root,
        &state_dir,
        &missing_core,
        &[("SIGO_RUNTIME_RELEASE_VERSION", "0.1.30")],
    );
    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(3))
        .await
        .expect("connect to daemon");
    client.close();

    let version_check = |cli_version: &str| {
        let doctor = Command::new(sigo_bin())
            .args(["doctor", "--offline", "--json"])
            .env("HOME", &root)
            .env("SIGO_STATE_DIR", &state_dir)
            .env("HC_SOCKET", &missing_core)
            .env("SIGO_RUNTIME_RELEASE_VERSION", cli_version)
            .output()
            .expect("run sigo doctor");
        let report: serde_json::Value =
            serde_json::from_slice(&doctor.stdout).expect("doctor json output");
        report["checks"]
            .as_array()
            .expect("checks array")
            .iter()
            .find(|check| check["id"] == "version")
            .expect("version check")["code"]
            .clone()
    };
    let same_release = version_check("0.1.30");
    let other_release = version_check("0.1.31");
    daemon.stop();
    let _ = fs::remove_dir_all(&root);
    assert_eq!(same_release, "compatible");
    assert_eq!(other_release, "version_mismatch");
}

#[cfg(unix)]
pub(crate) fn find_hc_binary() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("SIGO_TEST_HC")
        && !explicit.is_empty()
    {
        return Some(PathBuf::from(explicit));
    }
    let out = Command::new("which").arg("hc").output().ok()?;
    if !out.status.success() {
        return None;
    }
    let path = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    (!path.is_empty()).then(|| PathBuf::from(path))
}

#[cfg(unix)]
#[tokio::test]
async fn sigkill_runtime_leaves_live_attached_terminal_output_byte_for_byte_intact() {
    let Some(hc_bin) = find_hc_binary() else {
        eprintln!("skipping crash isolation test: hc binary not found");
        return;
    };

    let root = temp_dir("sigo-rt-bb-crash-iso");
    let state_dir = root.join("state");
    let core_dir = root.join("core");
    ensure_private_dir(&state_dir).unwrap();
    ensure_private_dir(&core_dir).unwrap();
    let core_sock = core_dir.join("herdr.sock");

    // Start an isolated real `herdr-core` server.
    let run_hc = |args: &[&str]| {
        let out = Command::new(&hc_bin)
            .args(args)
            .env("HC_SOCKET", &core_sock)
            .env("HOME", &core_dir)
            .env("XDG_RUNTIME_DIR", &core_dir)
            .env("XDG_CONFIG_HOME", &core_dir)
            .output()
            .expect("run hc");
        assert!(
            out.status.success(),
            "hc {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    };
    run_hc(&["server", "start"]);

    // Start a real PTY emitting 120 numbered lines slowly enough to span the Runtime SIGKILL.
    let script = "i=1; while [ $i -le 120 ]; do printf 'LINE-%04d\\n' $i; i=$((i+1)); sleep 0.015; done; printf 'END-MARKER\\n'; sleep 3";
    run_hc(&[
        "run",
        "--bg",
        "--name",
        "crash-iso",
        "--",
        "/bin/sh",
        "-c",
        script,
    ]);

    let daemon = SpawnedDaemon::start(
        &root,
        &state_dir,
        &core_sock,
        &[("SIGO_RUNTIME_IDLE_MS", "30000")],
    );

    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(3))
        .await
        .expect("connect to daemon");

    let catalog = client
        .get_workbench_catalog(Duration::from_secs(3))
        .await
        .expect("get_workbench_catalog")
        .catalog
        .expect("catalog payload");
    let (core_id, term_addr) = catalog
        .targets
        .iter()
        .find_map(|target| {
            target
                .terminals
                .iter()
                .find(|t| t.name == "crash-iso")
                .map(|t| (target.id.clone(), t.terminal_id.clone()))
        })
        .expect("crash-iso terminal in catalog");
    let reference = TerminalReference {
        environment_id: catalog.environment_id.clone().into(),
        core_id: core_id.into(),
        address: term_addr.into(),
    };

    // Open a live terminal records stream and mount the terminal.
    let records_stream = client
        .open_terminal_records_stream()
        .expect("open terminal records stream");
    let mount_bytes = encode_upstream(&UpstreamRecord::Mount {
        mount_id: 1,
        client: ClientInstanceId([1; 16]),
        visible: true,
        screen_only: false,
        reference,
        grid: TerminalGrid {
            cols: 100,
            rows: 30,
        },
        mode: MountMode::Resume(None),
    })
    .expect("encode mount");
    records_stream.send(mount_bytes).await.expect("send mount");

    // Spawn a dedicated reader collecting all terminal output bytes continuously.
    let output_task = tokio::spawn(async move {
        let mut decoder = RecordDecoder::downstream();
        let mut collected = Vec::<u8>::new();
        let deadline = Instant::now() + Duration::from_secs(12);
        while Instant::now() < deadline {
            let chunk = tokio::time::timeout(Duration::from_secs(3), records_stream.recv()).await;
            let Ok(Ok(Some(bytes))) = chunk else {
                break;
            };
            let records = decoder.push(&bytes).unwrap_or_default();
            for rec in records {
                if let DownstreamRecord::Output { data, .. } = rec {
                    collected.extend_from_slice(&data);
                }
            }
            if String::from_utf8_lossy(&collected).contains("END-MARKER") {
                break;
            }
        }
        collected
    });

    // While terminal output is streaming, wake Runtime, SIGKILL it, confirm daemon survives and
    // Runtime recovers cleanly on the next Bots request!
    let bots = BotsServiceClient::new(client.rpc().clone());
    let missing = GetBotRequest {
        bot_id: "bot_missing".to_owned(),
        protocol_version: 5,
    };
    bots.get_bot(&missing, RpcCallOptions::default())
        .await
        .expect_err("no such Bot");
    let rt_pids = runtime_child_pids(daemon.pid);
    assert_eq!(rt_pids.len(), 1);
    let killed_pid = rt_pids[0];

    // SIGKILL the Runtime child process mid-stream!
    let _ = signal_process(killed_pid, Signal::Kill);

    // Wait for daemon's reaper to notice the SIGKILL and record runtime_host degraded.
    let wait_degraded = Instant::now() + Duration::from_secs(3);
    let mut saw_degraded = false;
    while Instant::now() < wait_degraded {
        let hello = client
            .hello(env!("CARGO_PKG_VERSION"), vec![], Duration::from_secs(2))
            .await
            .expect("hello during crash");
        assert_eq!(hello.daemon.unwrap().pid, u64::from(daemon.pid));
        if hello.degraded.iter().any(|d| d.module == "runtime_host") {
            saw_degraded = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(
        saw_degraded,
        "daemon must report runtime_host degraded after SIGKILL"
    );

    // Next Bots RPC restarts Runtime under a fresh PID and clears the degraded state!
    let created = bots
        .create_bot(
            &CreateBotRequest {
                name: "Survivor".to_owned(),
                preset: "blank".to_owned(),
                avatar: Some(BotAvatar { seed: 1, tone: 1 }),
                responsibility: String::new(),
                runtime: "local".to_owned(),
                agent_driver: "claude-code".to_owned(),
                imports: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("CreateBot after SIGKILL recovery");
    assert_eq!(created.bot.unwrap().name, "Survivor");
    let recovered_pids = runtime_child_pids(daemon.pid);
    assert_eq!(recovered_pids.len(), 1);
    assert_ne!(recovered_pids[0], killed_pid);

    let hello_after = client
        .hello(env!("CARGO_PKG_VERSION"), vec![], Duration::from_secs(2))
        .await
        .expect("hello after recovery");
    assert!(
        !hello_after
            .degraded
            .iter()
            .any(|d| d.module == "runtime_host"),
        "runtime_host must recover once restarted"
    );

    // Verify EVERY SINGLE numbered line from LINE-0001 through LINE-0120 + END-MARKER arrived!
    let output_bytes = output_task.await.expect("output task");
    let output_text = String::from_utf8_lossy(&output_bytes);
    assert!(
        output_text.contains("END-MARKER"),
        "terminal stream did not reach END-MARKER: len={}",
        output_text.len()
    );
    for i in 1..=120 {
        let marker = format!("LINE-{i:04}");
        assert!(
            output_text.contains(&marker),
            "missing terminal line {marker} across Runtime SIGKILL!"
        );
    }

    client.close();
    daemon.stop();
    let _ = Command::new(&hc_bin)
        .args(["server", "stop"])
        .env("HOME", &core_dir)
        .env("HC_SOCKET", &core_sock)
        .env("XDG_RUNTIME_DIR", &core_dir)
        .env("XDG_CONFIG_HOME", &core_dir)
        .output();
    let _ = fs::remove_dir_all(&root);
}
