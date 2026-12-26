#![cfg(unix)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use herdr_client::framing::Grid;
use herdr_client::session::{CoreSession, CoreSessionOptions};
use herdr_client::viewer::{TerminalViewer, ViewerOptions};
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions, SessionRole};
use sigo_channel::{StreamOptions, StreamPriority};
use sigo_daemon::{CoreConfig, DaemonOptions, DaemonRestartOutcome, start_daemon};
use sigo_daemon_client::LocalDaemonClient;
use sigo_protocol::METHOD_TERMINAL_RECORDS;
use sigo_records::records::{
    ClientInstanceId, ControlHolder, ControlOwner, DownstreamRecord, FileUploadStatus,
    InputReceiptResult, InputRejection, MountMode, PasteResult, RecordDecoder,
    TERMINAL_RECORDS_VERSION, TakeResult, TerminalGrid, TerminalImageType, TerminalReference,
    UpstreamRecord, encode_upstream,
};
use sigo_rpc::{OpenHeader, encode_open_header};
use tokio::net::UnixStream;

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
            std::thread::sleep(Duration::from_millis(20));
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

    /// The size core reports for a terminal.
    fn size(&self, name: &str) -> (u64, u64) {
        let output = Command::new(&self.hc_bin)
            .args(["get", name, "--json"])
            .env("HOME", &self.home)
            .env("HC_SOCKET", &self.socket_path)
            .stdin(Stdio::null())
            .output()
            .expect("hc get");
        let terminal: serde_json::Value = serde_json::from_slice(&output.stdout).expect("json");
        let side = |key: &str| terminal[key].as_u64().expect("a size");
        (side("cols"), side("rows"))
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

fn contains_marker(bytes: &[u8], marker: &[u8]) -> bool {
    if bytes.windows(marker.len()).any(|w| w == marker) {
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
    plain.windows(marker.len()).any(|w| w == marker)
}

async fn connect_local_unix_mux(socket_path: &Path) -> MuxSession {
    let stream = UnixStream::connect(socket_path)
        .await
        .expect("connect daemon unix socket");
    MuxSession::open_local_unix(stream, SessionRole::Initiator, SessionOptions::default())
        .expect("open local unix mux")
}

fn open_records_on_mux(session: &MuxSession) -> MuxStream {
    let metadata = encode_open_header(&OpenHeader {
        method: METHOD_TERMINAL_RECORDS.to_owned(),
        deadline_ms: 0,
        trace_id: String::new(),
    });
    session
        .open_stream(&StreamOptions {
            priority: StreamPriority::InteractiveTerminal,
            compressible: false,
            metadata,
        })
        .expect("open records mux stream")
}

async fn find_terminal_ref(client: &LocalDaemonClient, name: &str) -> TerminalReference {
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
            if let Some(t) = target.terminals.iter().find(|t| t.name == name) {
                return TerminalReference {
                    environment_id: catalog.environment_id.clone().into(),
                    core_id: target.id.clone().into(),
                    address: t.terminal_id.clone().into(),
                };
            }
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("terminal {name} not found in catalog");
}

fn valid_1x1_png() -> Vec<u8> {
    fn crc32(bytes: &[u8]) -> u32 {
        let mut crc = 0xffff_ffffu32;
        for &b in bytes {
            crc ^= u32::from(b);
            for _ in 0..8 {
                if crc & 1 != 0 {
                    crc = 0xedb8_8320 ^ (crc >> 1);
                } else {
                    crc >>= 1;
                }
            }
        }
        !crc
    }
    fn push_chunk(out: &mut Vec<u8>, kind: [u8; 4], data: &[u8]) {
        out.extend_from_slice(&(u32::try_from(data.len()).unwrap()).to_be_bytes());
        let start = out.len();
        out.extend_from_slice(&kind);
        out.extend_from_slice(data);
        out.extend_from_slice(&crc32(&out[start..]).to_be_bytes());
    }
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&1u32.to_be_bytes());
    ihdr.extend_from_slice(&1u32.to_be_bytes());
    ihdr.extend_from_slice(&[8, 2, 0, 0, 0]);
    push_chunk(&mut out, *b"IHDR", &ihdr);
    push_chunk(
        &mut out,
        *b"IDAT",
        &[
            0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0x00, 0x00, 0x00, 0x04, 0x00, 0x01,
        ],
    );
    push_chunk(&mut out, *b"IEND", &[]);
    out
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn loopback_ws_terminal_records_hop_latency_within_one_ms_p99() {
    let dir = TempDirGuard::new("sigo-ws-lat");
    let Some(hc) = IsolatedHc::start(dir.path()) else {
        eprintln!("skipping real-hc loopback ws latency test: `hc` binary not found");
        return;
    };

    hc.run_bg(
        "ws-echo",
        &[
            "python3",
            "-u",
            "-c",
            "import os,sys,tty\nfd=sys.stdin.fileno()\ntty.setraw(fd)\nsys.stdout.write('READY\\n')\nsys.stdout.flush()\nwhile True:\n b=os.read(fd,64)\n if not b: break\n os.write(1,b)\n",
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
        other => panic!(
            "unexpected start outcome: {}",
            matches!(other, DaemonRestartOutcome::Started(_))
        ),
    };
    daemon.streams.tracer().set_enabled(true);

    let unix_client = LocalDaemonClient::connect(&state_dir, Duration::from_secs(2))
        .await
        .expect("connect unix client");
    let reference = find_terminal_ref(&unix_client, "ws-echo").await;
    unix_client.close();

    let ws_session = connect_local_unix_mux(&daemon.socket_path).await;
    let stream = open_records_on_mux(&ws_session);
    let mut decoder = RecordDecoder::downstream();

    let mut epoch = 0u32;
    let mut ready_seen = false;
    let mut acc = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(10);
    while !(epoch > 0 && ready_seen) && Instant::now() < deadline {
        let raw = tokio::time::timeout(Duration::from_secs(5), stream.recv())
            .await
            .expect("ws recv timeout")
            .expect("mux recv")
            .expect("stream open");
        for rec in decoder.push(&raw).expect("decode downstream") {
            match rec {
                DownstreamRecord::Hello { version, .. } => {
                    assert_eq!(version, TERMINAL_RECORDS_VERSION);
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
                                mode: MountMode::Standard,
                            })
                            .unwrap(),
                        )
                        .await
                        .unwrap();
                }
                DownstreamRecord::Mounted { mount_id: 1 } => {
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
                    if contains_marker(&acc, b"READY") {
                        ready_seen = true;
                    }
                }
                _ => {}
            }
        }
    }
    assert!(epoch > 0 && ready_seen, "loopback ws terminal ready");

    for round in 0..220u32 {
        let seq = round + 1;
        let marker = format!("W{round:03}\n");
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
        while !(got_receipt && contains_marker(&echoed, marker.as_bytes()))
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
            got_receipt && contains_marker(&echoed, marker.as_bytes()),
            "loopback round {round} failed"
        );
    }

    let (mut input_hops, mut output_hops) = daemon.streams.tracer().snapshot();
    assert!(input_hops.len() >= 200);
    assert!(output_hops.len() >= 200);
    input_hops.drain(..20);
    output_hops.drain(..20);
    input_hops.sort_unstable();
    output_hops.sort_unstable();
    let in_p99_us = Duration::from_nanos(nearest_rank_percentile(&input_hops, 0.99)).as_secs_f64()
        * 1_000_000.0;
    let out_p99_us = Duration::from_nanos(nearest_rank_percentile(&output_hops, 0.99))
        .as_secs_f64()
        * 1_000_000.0;
    eprintln!(
        "LOOPBACK_WS_DAEMON_HOP_LATENCY input p99={in_p99_us:.1}us | output p99={out_p99_us:.1}us"
    );
    assert!(
        in_p99_us <= 1_000.0,
        "loopback input hop p99 {in_p99_us:.1}us exceeded 1000us"
    );
    assert!(
        out_p99_us <= 1_000.0,
        "loopback output hop p99 {out_p99_us:.1}us exceeded 1000us"
    );

    stream.close();
    ws_session.close("test done");
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rev7_visibility_presize_multi_viewer_and_image_file_upload_parity() {
    async fn recv_until(
        stream: &MuxStream,
        decoder: &mut RecordDecoder<DownstreamRecord>,
        timeout: Duration,
        mut pred: impl FnMut(&DownstreamRecord) -> bool,
    ) -> DownstreamRecord {
        let deadline = Instant::now() + timeout;
        loop {
            let rem = deadline.saturating_duration_since(Instant::now());
            assert!(!rem.is_zero(), "timed out waiting for downstream record");
            let raw = tokio::time::timeout(rem, stream.recv())
                .await
                .expect("recv timeout")
                .expect("mux recv")
                .expect("stream open");
            for rec in decoder.push(&raw).expect("decode downstream") {
                if pred(&rec) {
                    return rec;
                }
            }
        }
    }

    let dir = TempDirGuard::new("sigo-rev7-parity");
    let Some(hc) = IsolatedHc::start(dir.path()) else {
        eprintln!("skipping real-hc rev-7 parity test: `hc` binary not found");
        return;
    };

    hc.run_bg(
        "rev7-echo",
        &[
            "python3",
            "-u",
            "-c",
            "import os,sys,tty\nfd=sys.stdin.fileno()\ntty.setraw(fd)\nsys.stdout.write('READY\\n')\nsys.stdout.flush()\nwhile True:\n b=os.read(fd,4096)\n if not b: break\n os.write(1,b)\n",
        ],
    );

    let state_dir = dir.path().join("state");
    let DaemonRestartOutcome::Started(daemon) = start_daemon(DaemonOptions {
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
    else {
        panic!("daemon failed to start")
    };

    let c1 = LocalDaemonClient::connect(&state_dir, Duration::from_secs(2))
        .await
        .expect("connect c1");
    let c2 = LocalDaemonClient::connect(&state_dir, Duration::from_secs(2))
        .await
        .expect("connect c2");
    let reference = find_terminal_ref(&c1, "rev7-echo").await;

    let s1 = c1.open_terminal_records_stream().unwrap();
    let s2 = c2.open_terminal_records_stream().unwrap();
    let mut d1 = RecordDecoder::downstream();
    let mut d2 = RecordDecoder::downstream();

    // Helper: drain records from a stream until predicate matches.

    // 1. Viewer 1 mounts HIDDEN, pre-caches Cell + Colors, and presizes (suspended lease).
    recv_until(&s1, &mut d1, Duration::from_secs(2), |r| {
        matches!(
            r,
            DownstreamRecord::Hello {
                version: TERMINAL_RECORDS_VERSION,
                ..
            }
        )
    })
    .await;
    s1.send(
        encode_upstream(&UpstreamRecord::Mount {
            mount_id: 1,
            client: ClientInstanceId([1; 16]),
            visible: false,
            screen_only: false,
            reference: reference.clone(),
            grid: TerminalGrid {
                cols: 100,
                rows: 30,
            },
            mode: MountMode::Standard,
        })
        .unwrap(),
    )
    .await
    .unwrap();
    // Until the program runs, the terminal itself echoes input, and READY would follow it.
    let mut controlled = false;
    let mut printed = Vec::new();
    recv_until(&s1, &mut d1, Duration::from_secs(3), |r| {
        match r {
            DownstreamRecord::Control { mount_id: 1, .. } => controlled = true,
            DownstreamRecord::Output { data, .. } => printed.extend_from_slice(data),
            _ => {}
        }
        controlled && contains_marker(&printed, b"READY")
    })
    .await;

    // Pre-cache Cell & Colors before Take.
    s1.send(
        encode_upstream(&UpstreamRecord::Cell {
            mount_id: 1,
            width: 9,
            height: 18,
        })
        .unwrap(),
    )
    .await
    .unwrap();
    s1.send(
        encode_upstream(&UpstreamRecord::Colors {
            mount_id: 1,
            fg: 0x00ee_eeee,
            bg: 0x0011_1111,
            cursor: 0x0000_ff00,
        })
        .unwrap(),
    )
    .await
    .unwrap();

    // Presize on hidden mount: Taken with owner == None (suspended lease!).
    s1.send(
        encode_upstream(&UpstreamRecord::Take {
            mount_id: 1,
            take_id: 10,
            cols: 90,
            rows: 30,
            resume: false,
        })
        .unwrap(),
    )
    .await
    .unwrap();
    let presize_ctrl = recv_until(&s1, &mut d1, Duration::from_secs(3), |r| {
        matches!(r, DownstreamRecord::Control { take_id: 10, .. })
    })
    .await;
    match presize_ctrl {
        DownstreamRecord::Control {
            take: TakeResult::Taken,
            grid: Some(TerminalGrid { cols: 90, rows: 30 }),
            owner: ControlOwner::None,
            epoch,
            ..
        } => {
            // Input on suspended lease must be rejected with NotHeld.
            s1.send(
                encode_upstream(&UpstreamRecord::Input {
                    mount_id: 1,
                    epoch,
                    seq: 1,
                    data: b"nope".to_vec(),
                    trace: false,
                })
                .unwrap(),
            )
            .await
            .unwrap();
            recv_until(&s1, &mut d1, Duration::from_secs(2), |r| {
                matches!(
                    r,
                    DownstreamRecord::InputReceipt {
                        seq: 1,
                        result: InputReceiptResult::Rejected {
                            reason: InputRejection::NotHeld
                        },
                        ..
                    }
                )
            })
            .await;
        }
        other => panic!("expected presize Taken+None, got {other:?}"),
    }

    // 2. Viewer 1 becomes visible and takes control -> adopts suspended lease!
    s1.send(
        encode_upstream(&UpstreamRecord::Visibility {
            mount_id: 1,
            visible: true,
        })
        .unwrap(),
    )
    .await
    .unwrap();
    s1.send(
        encode_upstream(&UpstreamRecord::Take {
            mount_id: 1,
            take_id: 11,
            cols: 92,
            rows: 31,
            resume: false,
        })
        .unwrap(),
    )
    .await
    .unwrap();
    let epoch1 = match recv_until(&s1, &mut d1, Duration::from_secs(3), |r| {
        matches!(r, DownstreamRecord::Control { take_id: 11, .. })
    })
    .await
    {
        DownstreamRecord::Control {
            epoch,
            take: TakeResult::Taken,
            grid: Some(TerminalGrid { cols: 92, rows: 31 }),
            owner: ControlOwner::SelfOwned,
            ..
        } => epoch,
        other => panic!("expected visible Take Taken+SelfOwned, got {other:?}"),
    };

    // 3. Valid PNG image paste -> Done + path written to PTY!
    let png = valid_1x1_png();
    let split = png.len() / 2;
    s1.send(
        encode_upstream(&UpstreamRecord::Image {
            mount_id: 1,
            paste_id: 100,
            epoch: epoch1,
            seq: 2,
            image_type: TerminalImageType::Png,
            total: u32::try_from(png.len()).unwrap(),
            offset: 0,
            last: false,
            bracketed: false,
            data: png[..split].to_vec(),
        })
        .unwrap(),
    )
    .await
    .unwrap();
    s1.send(
        encode_upstream(&UpstreamRecord::Image {
            mount_id: 1,
            paste_id: 100,
            epoch: epoch1,
            seq: 3,
            image_type: TerminalImageType::Png,
            total: u32::try_from(png.len()).unwrap(),
            offset: u32::try_from(split).unwrap(),
            last: true,
            bracketed: false,
            data: png[split..].to_vec(),
        })
        .unwrap(),
    )
    .await
    .unwrap();
    recv_until(&s1, &mut d1, Duration::from_secs(5), |r| {
        matches!(
            r,
            DownstreamRecord::Paste {
                paste_id: 100,
                result: PasteResult::Done,
                ..
            }
        )
    })
    .await;

    // 4. Invalid PNG (corrupt bytes) -> PasteResult::Invalid!
    let mut bad_png = png.clone();
    bad_png[20] ^= 0xff;
    s1.send(
        encode_upstream(&UpstreamRecord::Image {
            mount_id: 1,
            paste_id: 101,
            epoch: epoch1,
            seq: 4,
            image_type: TerminalImageType::Png,
            total: u32::try_from(bad_png.len()).unwrap(),
            offset: 0,
            last: true,
            bracketed: false,
            data: bad_png,
        })
        .unwrap(),
    )
    .await
    .unwrap();
    recv_until(&s1, &mut d1, Duration::from_secs(5), |r| {
        matches!(
            r,
            DownstreamRecord::Paste {
                paste_id: 101,
                result: PasteResult::Invalid,
                ..
            }
        )
    })
    .await;

    // 5. PasteCancel aborts in-flight image -> PasteResult::Rejected!
    s1.send(
        encode_upstream(&UpstreamRecord::Image {
            mount_id: 1,
            paste_id: 102,
            epoch: epoch1,
            seq: 5,
            image_type: TerminalImageType::Png,
            total: u32::try_from(png.len()).unwrap(),
            offset: 0,
            last: false,
            bracketed: false,
            data: png[..split].to_vec(),
        })
        .unwrap(),
    )
    .await
    .unwrap();
    s1.send(
        encode_upstream(&UpstreamRecord::PasteCancel {
            mount_id: 1,
            paste_id: 102,
        })
        .unwrap(),
    )
    .await
    .unwrap();
    recv_until(&s1, &mut d1, Duration::from_secs(5), |r| {
        matches!(
            r,
            DownstreamRecord::Paste {
                paste_id: 102,
                result: PasteResult::Rejected,
                ..
            }
        )
    })
    .await;

    // 5b. Typing during an upload reaches the PTY at once and does not cancel it (ADR-0027).
    let image_half = |seq: u32, last: bool| {
        let range = if last { split..png.len() } else { 0..split };
        encode_upstream(&UpstreamRecord::Image {
            mount_id: 1,
            paste_id: 103,
            epoch: epoch1,
            seq,
            image_type: TerminalImageType::Png,
            total: u32::try_from(png.len()).unwrap(),
            offset: u32::try_from(range.start).unwrap(),
            last,
            bracketed: false,
            data: png[range].to_vec(),
        })
        .unwrap()
    };
    let mut echoed = Vec::new();
    s1.send(image_half(6, false)).await.unwrap();
    s1.send(
        encode_upstream(&UpstreamRecord::Input {
            mount_id: 1,
            epoch: epoch1,
            seq: 7,
            data: b"<typed>".to_vec(),
            trace: false,
        })
        .unwrap(),
    )
    .await
    .unwrap();
    recv_until(&s1, &mut d1, Duration::from_secs(5), |r| {
        match r {
            DownstreamRecord::Output { data, .. } => echoed.extend_from_slice(data),
            DownstreamRecord::Paste {
                paste_id: 103,
                result,
                ..
            } => panic!("typing ended the upload: {result:?}"),
            _ => {}
        }
        contains_marker(&echoed, b"<typed>")
    })
    .await;
    s1.send(image_half(8, true)).await.unwrap();
    let mut settled = None;
    recv_until(&s1, &mut d1, Duration::from_secs(5), |r| {
        match r {
            DownstreamRecord::Output { data, .. } => echoed.extend_from_slice(data),
            DownstreamRecord::Paste {
                paste_id: 103,
                result,
                ..
            } => settled = Some(*result),
            _ => {}
        }
        // The path is echoed after the typed text; a refused paste never echoes one.
        let echo = String::from_utf8_lossy(&echoed);
        let path_echoed = echo
            .rsplit_once("<typed>")
            .is_some_and(|(_, after)| after.ends_with(".png'"));
        settled.is_some_and(|result| result != PasteResult::Done || path_echoed)
    })
    .await;
    assert_eq!(settled, Some(PasteResult::Done));
    let echo = String::from_utf8(echoed).unwrap();
    let (_, path) = echo.rsplit_once("<typed>").unwrap();
    assert_eq!(fs::read(path.trim_matches('\'')).unwrap(), png);

    // 6. FileUpload -> Progress + Done { path } with exact bytes on disk!
    let payload = b"hello-sigo-839-upload-bytes".to_vec();
    s1.send(
        encode_upstream(&UpstreamRecord::FileUpload {
            mount_id: 1,
            paste_id: 200,
            epoch: epoch1,
            total: u32::try_from(payload.len()).unwrap(),
            offset: 0,
            name: "sample.txt".to_owned(),
            data: payload.clone(),
        })
        .unwrap(),
    )
    .await
    .unwrap();
    let uploaded_path = match recv_until(&s1, &mut d1, Duration::from_secs(5), |r| {
        matches!(
            r,
            DownstreamRecord::FileUploaded {
                paste_id: 200,
                status: FileUploadStatus::Done { .. },
                ..
            }
        )
    })
    .await
    {
        DownstreamRecord::FileUploaded {
            status: FileUploadStatus::Done { path },
            ..
        } => path,
        other => panic!("expected FileUploaded Done, got {other:?}"),
    };
    assert_eq!(fs::read(&uploaded_path).expect("read landed file"), payload);

    // 7. Multi-viewer presence & takeover displacement (Viewer 2 displaces Viewer 1).
    recv_until(&s2, &mut d2, Duration::from_secs(2), |r| {
        matches!(
            r,
            DownstreamRecord::Hello {
                version: TERMINAL_RECORDS_VERSION,
                ..
            }
        )
    })
    .await;
    s2.send(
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
            mode: MountMode::Standard,
        })
        .unwrap(),
    )
    .await
    .unwrap();
    // Viewer 1 is told about Viewer 2's mount. Both clients run in this test process, so they are
    // one app instance and Viewer 2 is not listed as another viewer (ADR-0095).
    recv_until(&s1, &mut d1, Duration::from_secs(3), |r| {
        matches!(
            r,
            DownstreamRecord::Control { take_id: 0, viewers, .. } if viewers.is_empty()
        )
    })
    .await;

    // Viewer 2 takes control -> Viewer 1 gets `owner: Other` & stale epoch rejected!
    s2.send(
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
    recv_until(&s2, &mut d2, Duration::from_secs(3), |r| {
        matches!(
            r,
            DownstreamRecord::Control {
                take_id: 1,
                take: TakeResult::Taken,
                grid: Some(TerminalGrid { cols: 80, rows: 24 }),
                owner: ControlOwner::SelfOwned,
                ..
            }
        )
    })
    .await;
    recv_until(&s1, &mut d1, Duration::from_secs(3), |r| {
        matches!(
            r,
            DownstreamRecord::Control {
                owner: ControlOwner::Other {
                    holder: ControlHolder::Computer,
                    same_device: false,
                },
                ..
            }
        )
    })
    .await;

    // Viewer 1's input with old `epoch1` is rejected (`NotHeld`).
    s1.send(
        encode_upstream(&UpstreamRecord::Input {
            mount_id: 1,
            epoch: epoch1,
            seq: 9,
            data: b"stale".to_vec(),
            trace: false,
        })
        .unwrap(),
    )
    .await
    .unwrap();
    recv_until(&s1, &mut d1, Duration::from_secs(2), |r| {
        matches!(
            r,
            DownstreamRecord::InputReceipt {
                seq: 9,
                result: InputReceiptResult::Rejected {
                    reason: InputRejection::NotHeld
                },
                ..
            }
        )
    })
    .await;

    s1.close();
    s2.close();
    c1.close();
    c2.close();
    daemon.stop().await;
}

/// Core sends all the history it holds in one burst, and colored lines make that several times what
/// the resume ring keeps. The first mount must still get all of it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn history_larger_than_the_resume_ring_reaches_the_first_mount() {
    const LINES: usize = 3_000;
    let dir = TempDirGuard::new("sigo-history");
    let Some(hc) = IsolatedHc::start(dir.path()) else {
        eprintln!("skipping real-hc history test: `hc` binary not found");
        return;
    };
    let print = format!(
        "import sys,time\nfor n in range({LINES}):\n print(f'L{{n:06d}}'+''.join(f'\\x1b[38;2;{{c}};{{n%256}};0mx' for c in range(70))+'\\x1b[0m')\nprint('END',flush=True)\ntime.sleep(600)\n"
    );
    hc.run_bg("history", &["python3", "-u", "-c", &print]);

    let state_dir = dir.path().join("state");
    let DaemonRestartOutcome::Started(daemon) = start_daemon(DaemonOptions {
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
    else {
        panic!("daemon failed to start")
    };
    let client = LocalDaemonClient::connect(&state_dir, Duration::from_secs(2))
        .await
        .expect("connect");
    let reference = find_terminal_ref(&client, "history").await;
    // The program has printed everything before the first mount.
    tokio::time::sleep(Duration::from_secs(3)).await;

    let stream = client.open_terminal_records_stream().unwrap();
    let mount = UpstreamRecord::Mount {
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
    };
    stream.send(encode_upstream(&mount).unwrap()).await.unwrap();
    let mut decoder = RecordDecoder::downstream();
    let mut output = Vec::new();
    while let Ok(received) = tokio::time::timeout(Duration::from_secs(2), stream.recv()).await {
        let chunk = received.expect("mux recv").expect("stream open");
        for record in decoder.push(&chunk).expect("decode downstream") {
            match record {
                DownstreamRecord::Output { data, .. } => output.extend(data),
                DownstreamRecord::Unmounted { reason, .. } => panic!("unmounted: {reason:?}"),
                _ => {}
            }
        }
    }
    assert!(
        output.len() > 256 * 1024,
        "{} bytes do not test a burst larger than the ring",
        output.len()
    );
    let numbers: Vec<usize> = output
        .windows(7)
        .filter(|window| window[0] == b'L')
        .filter_map(|window| std::str::from_utf8(&window[1..]).ok()?.parse().ok())
        .collect();
    assert_eq!(numbers.last(), Some(&(LINES - 1)));
    assert!(
        numbers.windows(2).all(|pair| pair[1] == pair[0] + 1),
        "no line is missing or repeated"
    );
    client.close();
    daemon.stop().await;
}

/// Takes control for a mount and returns the Host daemon's answer.
async fn take_control(
    stream: &MuxStream,
    decoder: &mut RecordDecoder<DownstreamRecord>,
    mount_id: u32,
    take_id: u32,
) -> TakeResult {
    let take = UpstreamRecord::Take {
        mount_id,
        take_id,
        cols: 111,
        rows: 33,
        resume: false,
    };
    stream.send(encode_upstream(&take).unwrap()).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let chunk = stream.recv().await.expect("mux recv").expect("stream open");
            for record in decoder.push(&chunk).expect("decode downstream") {
                if let DownstreamRecord::Control {
                    take_id: answered,
                    take,
                    ..
                } = record
                    && answered == take_id
                {
                    return take;
                }
            }
        }
    })
    .await
    .expect("an answer to the take")
}

/// Desktop mounts its focused pane on one records stream and the others on a second one. Two panes
/// that show one terminal must take control from each other, whichever stream opened first.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn panes_on_two_streams_of_one_client_take_control_from_each_other() {
    let dir = TempDirGuard::new("sigo-two-lanes");
    let Some(hc) = IsolatedHc::start(dir.path()) else {
        eprintln!("skipping real-hc two-stream test: `hc` binary not found");
        return;
    };
    hc.run_bg("lanes", &["sleep", "600"]);
    let state_dir = dir.path().join("state");
    let DaemonRestartOutcome::Started(daemon) = start_daemon(DaemonOptions {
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
    else {
        panic!("daemon failed to start")
    };
    let client = LocalDaemonClient::connect(&state_dir, Duration::from_secs(2))
        .await
        .expect("connect");
    let reference = find_terminal_ref(&client, "lanes").await;

    let mut lanes = Vec::new();
    for mount_id in [1, 2] {
        let stream = client.open_terminal_records_stream().unwrap();
        let mount = UpstreamRecord::Mount {
            mount_id,
            client: ClientInstanceId([1; 16]),
            visible: true,
            screen_only: false,
            reference: reference.clone(),
            grid: TerminalGrid {
                cols: 100,
                rows: 30,
            },
            mode: MountMode::Standard,
        };
        stream.send(encode_upstream(&mount).unwrap()).await.unwrap();
        lanes.push((mount_id, stream, RecordDecoder::downstream()));
    }
    for (take_id, lane) in [(1, 0), (2, 1), (3, 0), (4, 1)] {
        let (mount_id, stream, decoder) = &mut lanes[lane];
        let answer = take_control(stream, decoder, *mount_id, take_id).await;
        assert_eq!(answer, TakeResult::Taken, "take {take_id} on stream {lane}");
    }
    client.close();
    daemon.stop().await;
}

/// The Host daemon refuses a take from an older connection of a client that has a newer one in
/// control, so it must know which of two connections that arrive together came last.
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn the_later_of_two_connections_that_arrive_together_takes_control() {
    let dir = TempDirGuard::new("sigo-two-connections");
    let Some(hc) = IsolatedHc::start(dir.path()) else {
        eprintln!("skipping real-hc two-connection test: `hc` binary not found");
        return;
    };
    hc.run_bg("connections", &["sleep", "600"]);
    let state_dir = dir.path().join("state");
    let DaemonRestartOutcome::Started(daemon) = start_daemon(DaemonOptions {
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
    else {
        panic!("daemon failed to start")
    };
    let client = LocalDaemonClient::connect(&state_dir, Duration::from_secs(2))
        .await
        .expect("connect");
    let reference = find_terminal_ref(&client, "connections").await;

    // This task keeps the only worker thread until both connections wait, so the Host daemon
    // accepts them in one go.
    let socket_path = daemon.socket_path.clone();
    let sessions = tokio::spawn(async move {
        [(); 2].map(|()| {
            let stream = std::os::unix::net::UnixStream::connect(&socket_path).expect("connect");
            stream.set_nonblocking(true).expect("nonblocking");
            let stream = UnixStream::from_std(stream).expect("register");
            MuxSession::open_local_unix(stream, SessionRole::Initiator, SessionOptions::default())
                .expect("open local unix mux")
        })
    })
    .await
    .unwrap();

    let mut streams = Vec::new();
    for (session, name) in sessions.iter().zip(["earlier", "later"]) {
        let stream = open_records_on_mux(session);
        let mount = UpstreamRecord::Mount {
            mount_id: 1,
            client: ClientInstanceId([1; 16]),
            visible: true,
            screen_only: false,
            reference: reference.clone(),
            grid: TerminalGrid {
                cols: 100,
                rows: 30,
            },
            mode: MountMode::Standard,
        };
        stream.send(encode_upstream(&mount).unwrap()).await.unwrap();
        let mut decoder = RecordDecoder::downstream();
        let answer = take_control(&stream, &mut decoder, 1, 1).await;
        assert_eq!(answer, TakeResult::Taken, "the {name} connection");
        streams.push(stream);
    }
    client.close();
    daemon.stop().await;
}

/// The Host daemon attaches to core for every mount, with the grid that the client measured. A viewer
/// that only observes must leave the PTY at the size the program has (ADR-0095).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn observing_never_changes_the_size_of_the_pty() {
    let dir = TempDirGuard::new("sigo-passive");
    let Some(hc) = IsolatedHc::start(dir.path()) else {
        eprintln!("skipping real-hc passive mount test: `hc` binary not found");
        return;
    };
    let report_resizes = "import signal,time\nsignal.signal(signal.SIGWINCH,lambda *_:print('resized',flush=True))\nwhile True: time.sleep(1)\n";
    hc.run_bg("sized", &["python3", "-u", "-c", report_resizes]);
    hc.run_bg("fresh", &["python3", "-u", "-c", report_resizes]);
    let state_dir = dir.path().join("state");
    let DaemonRestartOutcome::Started(daemon) = start_daemon(DaemonOptions {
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
    else {
        panic!("daemon failed to start")
    };
    let client = LocalDaemonClient::connect(&state_dir, Duration::from_secs(2))
        .await
        .expect("connect");
    // Another device controls one of the terminals at its own size.
    let holder = client.open_terminal_records_stream().unwrap();
    let mount = UpstreamRecord::Mount {
        mount_id: 1,
        client: ClientInstanceId([2; 16]),
        visible: true,
        screen_only: false,
        reference: find_terminal_ref(&client, "sized").await,
        grid: TerminalGrid {
            cols: 100,
            rows: 30,
        },
        mode: MountMode::Standard,
    };
    holder.send(encode_upstream(&mount).unwrap()).await.unwrap();
    assert_eq!(
        take_control(&holder, &mut RecordDecoder::downstream(), 1, 1).await,
        TakeResult::Taken
    );
    let before = [hc.size("sized"), hc.size("fresh")];
    assert_eq!(before[0], (111, 33), "the size of its holder");
    let observer = TerminalGrid { cols: 77, rows: 19 };
    assert_ne!(before[1], (77, 19), "the observer's grid would not show");

    let stream = client.open_terminal_records_stream().unwrap();
    for (mount_id, name, visible, mode) in [
        (1, "sized", true, MountMode::Resume(None)),
        (2, "sized", false, MountMode::Resume(None)),
        (3, "fresh", true, MountMode::Resume(None)),
        (4, "fresh", true, MountMode::Standard),
    ] {
        let mount = UpstreamRecord::Mount {
            mount_id,
            client: ClientInstanceId([1; 16]),
            visible,
            screen_only: false,
            reference: find_terminal_ref(&client, name).await,
            grid: observer,
            mode,
        };
        stream.send(encode_upstream(&mount).unwrap()).await.unwrap();
    }
    let mut decoder = RecordDecoder::downstream();
    let mut mounted = 0;
    while let Ok(received) = tokio::time::timeout(Duration::from_secs(2), stream.recv()).await {
        let chunk = received.expect("mux recv").expect("stream open");
        for record in decoder.push(&chunk).expect("decode downstream") {
            match record {
                DownstreamRecord::Mounted { .. } => mounted += 1,
                DownstreamRecord::Size {
                    mount_id: 1 | 2,
                    cols,
                    rows,
                } => assert_eq!((cols, rows), (111, 33), "an observer learns the PTY's size"),
                DownstreamRecord::Unmounted { reason, .. } => panic!("unmounted: {reason:?}"),
                _ => {}
            }
        }
    }
    assert_eq!(mounted, 4);
    assert_eq!([hc.size("sized"), hc.size("fresh")], before);

    // Herdr sizes the other terminal and leaves again. The observer stays attached, and core does
    // not size the PTY for it.
    let core = CoreSession::connect(&hc.socket_path, CoreSessionOptions::default())
        .await
        .expect("core session");
    let address = find_terminal_ref(&client, "fresh").await.address;
    let mut herdr = TerminalViewer::open_active(
        &core,
        address.into_inner(),
        ViewerOptions {
            initial_grid: Grid { cols: 90, rows: 25 },
            ..ViewerOptions::default()
        },
    )
    .await
    .expect("open active");
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(hc.size("fresh"), (90, 25));
    herdr.close();
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(hc.size("fresh"), before[1], "core's own size again");
    client.close();
    daemon.stop().await;
}
