#![cfg(unix)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use sigo_daemon::{CoreConfig, DaemonOptions, DaemonRestartOutcome, start_daemon};
use sigo_daemon_client::LocalDaemonClient;
use sigo_platform::process::{Signal, signal_process};
use sigo_records::records::{
    ClientInstanceId, ControlOwner, DownstreamRecord, InputReceiptResult, MountMode, RecordDecoder,
    TakeResult, TerminalGrid, TerminalReference, TerminalResumeCursor, UpstreamRecord,
    encode_upstream,
};
use sigo_terminal_streams::{
    HANDOFF_FORMAT_VERSION, HandoffCore, HandoffEnvelope, write_handoff_file,
};

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let dir = PathBuf::from(format!("/tmp/{prefix}-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn find_hc_binary() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("SIGO_TEST_HC") {
        let p = PathBuf::from(explicit);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join("hc");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

struct IsolatedHc {
    hc_bin: PathBuf,
    home: PathBuf,
    socket_path: PathBuf,
}

impl IsolatedHc {
    fn start(root: &Path) -> Option<Self> {
        let hc_bin = find_hc_binary()?;
        let home = root.join("hc-home");
        fs::create_dir_all(&home).ok()?;
        let socket_path = home.join("herdr.sock");
        let status = Command::new(&hc_bin)
            .args(["server", "start"])
            .env("HOME", &home)
            .env("HC_SOCKET", &socket_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .ok()?;
        if !status.success() {
            return None;
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while !socket_path.exists() && Instant::now() < deadline {
            std::thread::yield_now();
        }
        socket_path.exists().then_some(Self {
            hc_bin,
            home,
            socket_path,
        })
    }

    fn run_bg(&self, name: &str, args: &[&str]) {
        let mut cmd = Command::new(&self.hc_bin);
        cmd.args([
            "run",
            "--bg",
            "--no-parent",
            "--no-notify",
            "--name",
            name,
            "--",
        ])
        .args(args)
        .env("HOME", &self.home)
        .env("HC_SOCKET", &self.socket_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
        let status = cmd.status().expect("spawn hc bg terminal");
        assert!(status.success(), "hc run --bg failed for {name}");
    }
}

impl Drop for IsolatedHc {
    fn drop(&mut self) {
        let _ = Command::new(&self.hc_bin)
            .args(["server", "stop"])
            .env("HOME", &self.home)
            .env("HC_SOCKET", &self.socket_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

fn nearest_rank_percentile(sorted: &[u64], pct: f64) -> u64 {
    if sorted.is_empty() {
        return 0;
    }
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        clippy::cast_precision_loss,
        reason = "nearest-rank percentile over a few thousand latency samples"
    )]
    let idx = ((sorted.len() as f64) * pct).ceil() as usize;
    sorted[idx.saturating_sub(1).min(sorted.len() - 1)]
}

/// Checks for `READY` in raw or ANSI-CSI-stripped terminal output (handles initial screen paints
/// where `herdr-core` interleaves cursor positioning or SGR sequences).
fn contains_ready_marker(bytes: &[u8]) -> bool {
    if bytes.windows(5).any(|w| w == b"READY") {
        return true;
    }
    let mut plain = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == 0x1b && bytes.get(i + 1) == Some(&b'[') {
            i += 2;
            while i < bytes.len() && !(0x40..=0x7e).contains(&bytes[i]) {
                i += 1;
            }
            if i < bytes.len() {
                i += 1;
            }
        } else {
            plain.push(bytes[i]);
            i += 1;
        }
    }
    plain.windows(5).any(|w| w == b"READY")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handoff_fallback_atomic_socket_swap_and_invalid_core_fd() {
    let dir = TempDirGuard::new("sigo-handoff-fb");
    let state_dir = dir.path().join("state");

    // Write a handoff file with `listener_fd = -1` (forcing atomic socket-generation symlink swap)
    // and an invalid core fd (`-1`) so adoption cleanly skips it without crashing.
    let envelope = HandoffEnvelope {
        version: HANDOFF_FORMAT_VERSION,
        daemon_id: "fallback-daemon-1".to_owned(),
        generation: 4,
        listener_fd: -1,
        socket_path: String::new(),
        cores: vec![HandoffCore {
            socket_path: "/tmp/nonexistent-core.sock".to_owned(),
            core_id: "core-missing".to_owned(),
            has_core_name: false,
            core_name: String::new(),
            has_core_version: false,
            core_version: String::new(),
            framed: true,
            size_control: true,
            features: Vec::new(),
            methods: Vec::new(),
            next_rpc_id: 10,
            unparsed_inbound: Vec::new(),
            outstanding_credit: Vec::new(),
            fd: -1,
        }],
        streams: Vec::new(),
    };
    let handoff_path = write_handoff_file(&state_dir, &envelope).expect("write handoff.pb");

    let daemon = match start_daemon(DaemonOptions {
        state_dir: state_dir.clone(),
        app_version: "0.0.0-test".to_owned(),
        host: "127.0.0.1".to_owned(),
        managed: false,
        core_config: CoreConfig::from_env(Some(Vec::new())),
        handoff_path: Some(handoff_path.clone()),
        inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
        replica_credential_reader: None,
        remote_updater: None,
    })
    .await
    {
        DaemonRestartOutcome::Started(d) => d,
        DaemonRestartOutcome::AlreadyRunning(_) => panic!("unexpected AlreadyRunning"),
        DaemonRestartOutcome::Failed { message, .. } => panic!("daemon start failed: {message}"),
    };

    // Handoff file must be unlinked on load, and daemon_id/generation preserved.
    assert!(
        !handoff_path.exists(),
        "handoff.pb must be unlinked on load"
    );
    assert_eq!(daemon.streams.daemon_id().as_str(), "fallback-daemon-1");
    assert_eq!(daemon.streams.generation(), 4);

    // Stable socket path should be a symlink (atomic generation swap) and serve RPCs cleanly.
    let meta = fs::symlink_metadata(&daemon.socket_path).expect("socket metadata");
    assert!(
        meta.file_type().is_symlink(),
        "listener_fd=-1 should use atomic symlink swap"
    );

    let client = LocalDaemonClient::connect(&state_dir, Duration::from_secs(2))
        .await
        .expect("connect via swapped symlink");
    let hello = sigo_protocol::environment::v1::EnvironmentServiceClient::new(client.rpc().clone())
        .hello(
            &sigo_protocol::environment::v1::HelloRequest {
                protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
                app_version: "0.0.0-test".to_owned(),
                features: Vec::new(),
            },
            sigo_rpc::RpcCallOptions {
                deadline_ms: 2_000,
                ..Default::default()
            },
        )
        .await
        .expect("hello over swapped symlink");
    assert_eq!(
        hello.protocol_version,
        sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS[0]
    );
    let catalog = sigo_protocol::terminals::v1::WorkbenchServiceClient::new(client.rpc().clone())
        .get_catalog(
            &sigo_protocol::terminals::v1::GetCatalogRequest {},
            sigo_rpc::RpcCallOptions {
                deadline_ms: 2_000,
                ..Default::default()
            },
        )
        .await
        .expect("get_workbench_catalog after skipped core adoption")
        .catalog
        .expect("catalog payload");
    assert_eq!(
        catalog.targets,
        Vec::<sigo_protocol::terminals::v1::CatalogTarget>::new()
    );

    client.close();
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn in_daemon_hop_latency_within_one_ms_p99() {
    let dir = TempDirGuard::new("sigo-lat-bench");
    let Some(hc) = IsolatedHc::start(dir.path()) else {
        eprintln!("skipping real-hc latency test: `hc` binary not found");
        return;
    };

    hc.run_bg(
        "cat-lat",
        &[
            "python3",
            "-u",
            "-c",
            "import os,sys,termios,tty\nfd=sys.stdin.fileno()\ntty.setraw(fd)\nsys.stdout.write('READY\\n')\nsys.stdout.flush()\nwhile True:\n b=os.read(fd,64)\n if not b: break\n os.write(1,b)\n",
        ],
    );

    let state_dir = dir.path().join("state");
    let daemon = match start_daemon(DaemonOptions {
        state_dir: state_dir.clone(),
        app_version: "0.0.0-test".to_owned(),
        host: "127.0.0.1".to_owned(),
        managed: false,
        core_config: CoreConfig::from_env(Some(vec![hc.socket_path.clone()])),
        handoff_path: None,
        inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
        replica_credential_reader: None,
        remote_updater: None,
    })
    .await
    {
        DaemonRestartOutcome::Started(d) => d,
        DaemonRestartOutcome::AlreadyRunning(h) => panic!("daemon already running: {h:?}"),
        DaemonRestartOutcome::Failed { code, message, .. } => {
            panic!("daemon failed to start ({code}): {message}")
        }
    };
    daemon.streams.tracer().set_enabled(true);

    let client = LocalDaemonClient::connect(&state_dir, Duration::from_secs(2))
        .await
        .expect("connect daemon");

    // Find cat-lat in catalog.
    let mut target_ref = None;
    for _ in 0..40 {
        let catalog =
            sigo_protocol::terminals::v1::WorkbenchServiceClient::new(client.rpc().clone())
                .get_catalog(
                    &sigo_protocol::terminals::v1::GetCatalogRequest {},
                    sigo_rpc::RpcCallOptions {
                        deadline_ms: 2_000,
                        ..Default::default()
                    },
                )
                .await
                .expect("get workbench catalog")
                .catalog
                .expect("catalog payload");
        for target in &catalog.targets {
            if let Some(t) = target.terminals.iter().find(|t| t.name == "cat-lat") {
                target_ref = Some(TerminalReference {
                    environment_id: catalog.environment_id.clone().into(),
                    core_id: target.id.clone().into(),
                    address: t.terminal_id.clone().into(),
                });
                break;
            }
        }
        if target_ref.is_some() {
            break;
        }
        tokio::task::yield_now().await;
    }
    let reference = target_ref.expect("cat-lat terminal present");

    let stream = client
        .open_terminal_records_stream()
        .expect("open records stream");
    let mut decoder = RecordDecoder::downstream();

    // Wait for Hello, then Mount + Take.
    let mut mounted = false;
    let mut epoch = 0u32;
    let mut ready_seen = false;
    let mut acc = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(10);
    while !(mounted && epoch > 0 && ready_seen) && Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let raw = tokio::time::timeout(remaining.max(Duration::from_millis(200)), stream.recv())
            .await
            .expect("recv timeout")
            .expect("mux recv")
            .expect("stream open");
        for rec in decoder.push(&raw).expect("decode downstream") {
            match rec {
                DownstreamRecord::Hello { .. } => {
                    stream
                        .send(
                            encode_upstream(&UpstreamRecord::Mount {
                                mount_id: 1,
                                client: ClientInstanceId([1; 16]),
                                visible: true,
                                screen_only: false,
                                reference: reference.clone(),
                                grid: TerminalGrid {
                                    cols: 100,
                                    rows: 30,
                                },
                                mode: MountMode::Resume(None),
                            })
                            .unwrap(),
                        )
                        .await
                        .unwrap();
                }
                DownstreamRecord::ResumeStarted { .. } => {
                    mounted = true;
                    stream
                        .send(
                            encode_upstream(&UpstreamRecord::Take {
                                mount_id: 1,
                                take_id: 1,
                                cols: 80,
                                rows: 24,
                                resume: false,
                            })
                            .unwrap(),
                        )
                        .await
                        .unwrap();
                }
                DownstreamRecord::Control {
                    epoch: ep,
                    take: TakeResult::Taken,
                    grid: Some(TerminalGrid { cols: 80, rows: 24 }),
                    owner: ControlOwner::SelfOwned,
                    ..
                } => {
                    epoch = ep;
                }
                DownstreamRecord::Output { data, .. } => {
                    acc.extend_from_slice(&data);
                    if contains_ready_marker(&acc) {
                        ready_seen = true;
                    }
                }
                _ => {}
            }
        }
    }
    assert!(mounted && epoch > 0 && ready_seen, "terminal ready");

    // Warm-up 20 echo probes, then measure 300 sequential 1-byte interactive echo hops.
    let mut seq = 0u32;
    for round in 0..320usize {
        seq += 1;
        let marker = format!("M{round:03}\n");
        stream
            .send(
                encode_upstream(&UpstreamRecord::Input {
                    mount_id: 1,
                    epoch,
                    seq,
                    data: marker.as_bytes().to_vec(),
                    trace: false,
                })
                .unwrap(),
            )
            .await
            .unwrap();

        let mut got_receipt = false;
        let mut echoed = Vec::new();
        let round_deadline = Instant::now() + Duration::from_secs(3);
        while !(got_receipt && echoed.windows(marker.len()).any(|w| w == marker.as_bytes()))
            && Instant::now() < round_deadline
        {
            let raw = tokio::time::timeout(Duration::from_secs(2), stream.recv())
                .await
                .expect("echo recv timeout")
                .expect("mux recv")
                .expect("stream open");
            for rec in decoder.push(&raw).expect("decode downstream") {
                match rec {
                    DownstreamRecord::InputReceipt {
                        seq: rseq,
                        result: InputReceiptResult::Accepted { .. },
                        ..
                    } if rseq == seq => {
                        got_receipt = true;
                    }
                    DownstreamRecord::Output { data, .. } => {
                        echoed.extend_from_slice(&data);
                    }
                    _ => {}
                }
            }
        }
        assert!(
            got_receipt && echoed.windows(marker.len()).any(|w| w == marker.as_bytes()),
            "round {round} did not complete"
        );
    }

    let (mut input_hops, mut output_hops) = daemon.streams.tracer().snapshot();
    assert!(input_hops.len() >= 300, "collected input samples");
    assert!(output_hops.len() >= 300, "collected output samples");
    // Drop initial 20 warm-up samples.
    input_hops.drain(..20);
    output_hops.drain(..20);
    input_hops.sort_unstable();
    output_hops.sort_unstable();

    let in_p50_us = Duration::from_nanos(nearest_rank_percentile(&input_hops, 0.50)).as_secs_f64()
        * 1_000_000.0;
    let in_p99_us = Duration::from_nanos(nearest_rank_percentile(&input_hops, 0.99)).as_secs_f64()
        * 1_000_000.0;
    let out_p50_us = Duration::from_nanos(nearest_rank_percentile(&output_hops, 0.50))
        .as_secs_f64()
        * 1_000_000.0;
    let out_p99_us = Duration::from_nanos(nearest_rank_percentile(&output_hops, 0.99))
        .as_secs_f64()
        * 1_000_000.0;

    eprintln!(
        "DAEMON_HOP_LATENCY input: p50={in_p50_us:.1}us p99={in_p99_us:.1}us | output: p50={out_p50_us:.1}us p99={out_p99_us:.1}us"
    );

    assert!(
        in_p99_us <= 1_000.0,
        "in-daemon input hop p99 {in_p99_us:.1}us exceeded 1000us (1 ms) budget"
    );
    assert!(
        out_p99_us <= 1_000.0,
        "in-daemon output hop p99 {out_p99_us:.1}us exceeded 1000us (1 ms) budget"
    );

    stream.close();
    client.close();
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn same_daemon_resume_is_lossless_and_ring_overflow_sets_snapshot_true() {
    let dir = TempDirGuard::new("sigo-ring-ovf");
    let Some(hc) = IsolatedHc::start(dir.path()) else {
        eprintln!("skipping real-hc ring overflow test: `hc` binary not found");
        return;
    };

    hc.run_bg(
        "seq-ring",
        &[
            "python3",
            "-u",
            "-c",
            "import os,signal,sys,time\nburst=False\ndef h(_a,_b):\n global burst; burst=True\nsignal.signal(signal.SIGUSR1,h)\nsys.stdout.write(f'PID={os.getpid()}\\r\\n')\nsys.stdout.flush()\nseq=0\nwhile True:\n if burst:\n  burst=False\n  chunk='Z'*1000+'\\r\\n'\n  for i in range(360): sys.stdout.write(f'B{i:04d}-{chunk}')\n  sys.stdout.write('BURST_DONE\\r\\n')\n  sys.stdout.flush()\n seq+=1\n sys.stdout.write(f'LINE-{seq:06d}\\r\\n')\n sys.stdout.flush()\n time.sleep(0.015)\n",
        ],
    );

    let state_dir = dir.path().join("state");
    let daemon = match start_daemon(DaemonOptions {
        state_dir: state_dir.clone(),
        app_version: "0.0.0-test".to_owned(),
        host: "127.0.0.1".to_owned(),
        managed: false,
        core_config: CoreConfig::from_env(Some(vec![hc.socket_path.clone()])),
        handoff_path: None,
        inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
        replica_credential_reader: None,
        remote_updater: None,
    })
    .await
    {
        DaemonRestartOutcome::Started(d) => d,
        DaemonRestartOutcome::AlreadyRunning(h) => panic!("daemon already running: {h:?}"),
        DaemonRestartOutcome::Failed { code, message, .. } => {
            panic!("daemon failed to start ({code}): {message}")
        }
    };

    let client = LocalDaemonClient::connect(&state_dir, Duration::from_secs(2))
        .await
        .expect("connect daemon");

    let mut target_ref = None;
    for _ in 0..40 {
        let catalog =
            sigo_protocol::terminals::v1::WorkbenchServiceClient::new(client.rpc().clone())
                .get_catalog(
                    &sigo_protocol::terminals::v1::GetCatalogRequest {},
                    sigo_rpc::RpcCallOptions {
                        deadline_ms: 2_000,
                        ..Default::default()
                    },
                )
                .await
                .expect("get workbench catalog")
                .catalog
                .expect("catalog payload");
        for target in &catalog.targets {
            if let Some(t) = target.terminals.iter().find(|t| t.name == "seq-ring") {
                target_ref = Some(TerminalReference {
                    environment_id: catalog.environment_id.clone().into(),
                    core_id: target.id.clone().into(),
                    address: t.terminal_id.clone().into(),
                });
                break;
            }
        }
        if target_ref.is_some() {
            break;
        }
        tokio::task::yield_now().await;
    }
    let reference = target_ref.expect("seq-ring terminal present");

    // 1. Initial mount + collect bytes until LINE-000015.
    let mut cursor: Option<TerminalResumeCursor> = None;
    let mut collected = Vec::new();
    {
        let stream = client.open_terminal_records_stream().unwrap();
        let mut decoder = RecordDecoder::downstream();
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            let raw = stream.recv().await.unwrap().unwrap();
            for rec in decoder.push(&raw).unwrap() {
                match rec {
                    DownstreamRecord::Hello { .. } => {
                        stream
                            .send(
                                encode_upstream(&UpstreamRecord::Mount {
                                    mount_id: 1,
                                    client: ClientInstanceId([1; 16]),
                                    visible: true,
                                    screen_only: false,
                                    reference: reference.clone(),
                                    grid: TerminalGrid {
                                        cols: 100,
                                        rows: 30,
                                    },
                                    mode: MountMode::Resume(None),
                                })
                                .unwrap(),
                            )
                            .await
                            .unwrap();
                    }
                    DownstreamRecord::ResumeStarted {
                        cursor: c,
                        snapshot,
                        ..
                    } => {
                        assert!(snapshot, "initial attach must be snapshot=true");
                        cursor = Some(c);
                    }
                    DownstreamRecord::Output { data, .. } => {
                        if let Some(c) = cursor.as_mut() {
                            c.offset += data.len() as u64;
                        }
                        collected.extend_from_slice(&data);
                    }
                    _ => {}
                }
            }
            if String::from_utf8_lossy(&collected).contains("LINE-000015") {
                break;
            }
        }
        stream.close();
    }

    // Extract emitter PID before sleeping.
    let text1 = String::from_utf8_lossy(&collected).into_owned();
    let pid: u32 = text1
        .split("PID=")
        .nth(1)
        .and_then(|s| s.split_whitespace().next())
        .and_then(|s| s.trim_end_matches('\r').parse().ok())
        .expect("emitter PID");

    // Disconnect while output continues, then resume from saved cursor and keep reading.
    {
        let stream = client.open_terminal_records_stream().unwrap();
        let mut decoder = RecordDecoder::downstream();
        let mut saw_resume = false;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            let raw = stream.recv().await.unwrap().unwrap();
            for rec in decoder.push(&raw).unwrap() {
                match rec {
                    DownstreamRecord::Hello { .. } => {
                        stream
                            .send(
                                encode_upstream(&UpstreamRecord::Mount {
                                    mount_id: 1,
                                    client: ClientInstanceId([1; 16]),
                                    visible: true,
                                    screen_only: false,
                                    reference: reference.clone(),
                                    grid: TerminalGrid {
                                        cols: 100,
                                        rows: 30,
                                    },
                                    mode: MountMode::Resume(cursor.clone()),
                                })
                                .unwrap(),
                            )
                            .await
                            .unwrap();
                    }
                    DownstreamRecord::ResumeStarted {
                        cursor: c,
                        snapshot,
                        ..
                    } => {
                        assert!(!snapshot, "in-ring resume must set snapshot=false");
                        cursor = Some(c);
                        saw_resume = true;
                    }
                    DownstreamRecord::Output { data, .. } => {
                        if let Some(c) = cursor.as_mut() {
                            c.offset += data.len() as u64;
                        }
                        collected.extend_from_slice(&data);
                    }
                    _ => {}
                }
            }
            if saw_resume && String::from_utf8_lossy(&collected).contains("LINE-000035") {
                break;
            }
        }
        assert!(saw_resume);
        stream.close();
    }

    // Verify 0 gaps and 0 duplicates across the disconnect/resume boundary!
    let full = String::from_utf8_lossy(&collected);
    let mut nums = Vec::new();
    for part in full.split("LINE-").skip(1) {
        if part.len() >= 6
            && let Ok(n) = part[..6].parse::<u32>()
        {
            nums.push(n);
        }
    }
    assert!(nums.len() >= 35, "received >= 35 lines, got {}", nums.len());
    for pair in nums.windows(2) {
        assert_eq!(
            pair[1],
            pair[0] + 1,
            "expected contiguous sequence, saw {} -> {}",
            pair[0],
            pair[1]
        );
    }

    // Now overflow the 256 KiB ring while disconnected and verify snapshot=true fallback!
    signal_process(pid, Signal::User1).unwrap();
    {
        // Observe the burst to completion on a separate mount while `cursor` stays disconnected.
        let observer = client.open_terminal_records_stream().unwrap();
        let mut observer_decoder = RecordDecoder::downstream();
        let mut burst_seen = Vec::new();
        let observer_deadline = Instant::now() + Duration::from_secs(5);
        while !String::from_utf8_lossy(&burst_seen).contains("BURST_DONE")
            && Instant::now() < observer_deadline
        {
            let raw = observer.recv().await.unwrap().unwrap();
            for rec in observer_decoder.push(&raw).unwrap() {
                match rec {
                    DownstreamRecord::Hello { .. } => {
                        observer
                            .send(
                                encode_upstream(&UpstreamRecord::Mount {
                                    mount_id: 1,
                                    client: ClientInstanceId([1; 16]),
                                    visible: true,
                                    screen_only: false,
                                    reference: reference.clone(),
                                    grid: TerminalGrid {
                                        cols: 100,
                                        rows: 30,
                                    },
                                    mode: MountMode::Resume(None),
                                })
                                .unwrap(),
                            )
                            .await
                            .unwrap();
                    }
                    DownstreamRecord::Output { data, .. } => {
                        burst_seen.extend_from_slice(&data);
                    }
                    _ => {}
                }
            }
        }
        assert!(
            String::from_utf8_lossy(&burst_seen).contains("BURST_DONE"),
            "burst producer must finish before overflow resume check"
        );
        observer.close();
    }

    let stream = client.open_terminal_records_stream().unwrap();
    let mut decoder = RecordDecoder::downstream();
    let mut got_snapshot = false;
    let deadline = Instant::now() + Duration::from_secs(5);
    while !got_snapshot && Instant::now() < deadline {
        let raw = stream.recv().await.unwrap().unwrap();
        for rec in decoder.push(&raw).unwrap() {
            match rec {
                DownstreamRecord::Hello { .. } => {
                    stream
                        .send(
                            encode_upstream(&UpstreamRecord::Mount {
                                mount_id: 1,
                                client: ClientInstanceId([1; 16]),
                                visible: true,
                                screen_only: false,
                                reference: reference.clone(),
                                grid: TerminalGrid {
                                    cols: 100,
                                    rows: 30,
                                },
                                mode: MountMode::Resume(cursor.clone()),
                            })
                            .unwrap(),
                        )
                        .await
                        .unwrap();
                }
                DownstreamRecord::ResumeStarted { snapshot, .. } => {
                    assert!(
                        snapshot,
                        "cursor outside 256 KiB ring MUST return snapshot=true"
                    );
                    got_snapshot = true;
                }
                _ => {}
            }
        }
    }
    assert!(got_snapshot, "received snapshot=true boundary");

    stream.close();
    client.close();
    daemon.stop().await;
}
