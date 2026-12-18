#![cfg(unix)]
use sigo_types::time::Clock;

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use sigo_channel::carrier::{
    BoxFuture, CarrierCloser, CarrierParts, CarrierReceiver, CarrierSender,
};
use sigo_channel::error::MuxError;
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions, SessionRole};
use sigo_channel::{StreamOptions, StreamPriority};
use sigo_daemon::{CoreConfig, DaemonOptions, DaemonRestartOutcome, start_daemon};
use sigo_host_core::{issue_local_owner_token, read_local_owner_info};
const LOCAL_CHANNEL_PATH: &str = "/api/channel/local";
const LOCAL_CHANNEL_PROTOCOL: &str = "sigo-local-channel-v2";
const LOCAL_CHANNEL_FRAME_BYTES: usize = 65_536;
use sigo_host_core::LocalDaemonClient;
use sigo_protocol::METHOD_TERMINAL_RECORDS;
use sigo_records::records::{
    ControlHolder, ControlOwner, DownstreamRecord, FileUploadStatus, InputReceiptResult,
    InputRejection, MountMode, PasteResult, RecordDecoder, TakeResult, TerminalImageType,
    TerminalReference, UpstreamRecord, encode_upstream,
};
use sigo_rpc::{OpenHeader, encode_open_header};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::tungstenite::protocol::{Role, WebSocketConfig};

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

async fn redeem_loopback_cookie(state_dir: &Path, origin: &str) -> String {
    let info = read_local_owner_info(state_dir).expect("local credential published");
    let token = issue_local_owner_token(
        info.secret.expose_secret(),
        sigo_types::time::SystemClock.now().0 as u64,
    );
    let addr = origin.strip_prefix("http://").expect("http origin");
    let body = serde_json::json!({ "token": token.expose_secret() }).to_string();
    let req = format!(
        "POST /api/local/session HTTP/1.1\r\nHost: {addr}\r\nOrigin: {origin}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let mut tcp = TcpStream::connect(addr).await.expect("connect loopback");
    tcp.write_all(req.as_bytes()).await.expect("write req");
    let mut resp = Vec::new();
    tcp.read_to_end(&mut resp).await.expect("read resp");
    let text = String::from_utf8_lossy(&resp);
    assert!(text.starts_with("HTTP/1.1 200"), "unexpected reply: {text}");
    text.lines()
        .find_map(|line| {
            let (k, v) = line.split_once(':')?;
            k.eq_ignore_ascii_case("set-cookie")
                .then(|| v.trim().split(';').next().unwrap_or("").to_owned())
        })
        .expect("set-cookie header")
}

async fn connect_loopback_mux(origin: &str, cookie: &str) -> MuxSession {
    let addr = origin.strip_prefix("http://").expect("http origin");
    let mut tcp = TcpStream::connect(addr).await.expect("connect loopback ws");
    let upgrade = format!(
        "GET {LOCAL_CHANNEL_PATH} HTTP/1.1\r\nHost: {addr}\r\nOrigin: {origin}\r\nCookie: {cookie}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: {LOCAL_CHANNEL_PROTOCOL}\r\n\r\n"
    );
    tcp.write_all(upgrade.as_bytes())
        .await
        .expect("write upgrade");
    let mut buf = Vec::new();
    let mut tmp = [0u8; 1024];
    let head_end = loop {
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
        let n = tcp.read(&mut tmp).await.expect("read upgrade reply");
        assert!(n > 0, "eof during ws upgrade");
        buf.extend_from_slice(&tmp[..n]);
    };
    let head = String::from_utf8_lossy(&buf[..head_end]);
    assert!(head.starts_with("HTTP/1.1 101"), "upgrade failed: {head}");
    let leftover = buf[head_end + 4..].to_vec();

    let mut ws_config = WebSocketConfig::default();
    ws_config.max_message_size = Some(LOCAL_CHANNEL_FRAME_BYTES);
    ws_config.max_frame_size = Some(LOCAL_CHANNEL_FRAME_BYTES);
    let ws =
        WebSocketStream::from_partially_read(tcp, leftover, Role::Client, Some(ws_config)).await;

    let (mut sink, mut stream) = ws.split();
    let closer = CarrierCloser::new();

    struct ClientWsSender {
        sink: futures_util::stream::SplitSink<WebSocketStream<TcpStream>, WsMessage>,
        closer: CarrierCloser,
    }
    impl CarrierSender for ClientWsSender {
        fn max_frame_size(&self) -> usize {
            LOCAL_CHANNEL_FRAME_BYTES
        }
        fn send<'a>(&'a mut self, frame: Vec<u8>) -> BoxFuture<'a, Result<(), MuxError>> {
            Box::pin(async move {
                self.sink
                    .send(WsMessage::Binary(frame.into()))
                    .await
                    .map_err(|e| {
                        self.closer.close(e.to_string());
                        MuxError::SessionClosed(e.to_string())
                    })
            })
        }
    }

    struct ClientWsRecv {
        stream: futures_util::stream::SplitStream<WebSocketStream<TcpStream>>,
        closer: CarrierCloser,
    }
    impl CarrierReceiver for ClientWsRecv {
        fn recv<'a>(&'a mut self) -> BoxFuture<'a, Result<Vec<u8>, MuxError>> {
            Box::pin(async move {
                loop {
                    match self.stream.next().await {
                        Some(Ok(WsMessage::Binary(b))) => return Ok(b.to_vec()),
                        Some(Ok(WsMessage::Ping(_) | WsMessage::Pong(_))) => continue,
                        _ => {
                            self.closer.close("ws closed");
                            return Err(MuxError::SessionClosed("ws closed".into()));
                        }
                    }
                }
            })
        }
    }

    // Ensure sink/stream are moved without mut warnings.
    let _ = (&mut sink, &mut stream);
    let carrier = CarrierParts::new(
        LOCAL_CHANNEL_FRAME_BYTES,
        Box::new(ClientWsSender {
            sink,
            closer: closer.clone(),
        }),
        Box::new(ClientWsRecv {
            stream,
            closer: closer.clone(),
        }),
        closer,
    )
    .expect("carrier");
    MuxSession::open_local(carrier, SessionRole::Initiator, SessionOptions::default())
}

fn open_records_on_mux(session: &MuxSession) -> MuxStream {
    let metadata = encode_open_header(&OpenHeader {
        method: METHOD_TERMINAL_RECORDS.to_owned(),
        deadline_ms: 0,
        trace_id: String::new(),
    });
    session
        .open_stream(StreamOptions {
            priority: StreamPriority::InteractiveTerminal,
            compressible: false,
            metadata,
        })
        .expect("open records mux stream")
}

async fn find_terminal_ref(client: &LocalDaemonClient, name: &str) -> TerminalReference {
    for _ in 0..40 {
        let catalog = client
            .get_workbench_catalog(Duration::from_secs(2))
            .await
            .expect("get workbench catalog")
            .catalog
            .expect("catalog payload");
        for target in &catalog.targets {
            if let Some(t) = target.terminals.iter().find(|t| t.name == name) {
                return TerminalReference {
                    environment_id: catalog.environment_id.clone(),
                    core_id: target.id.clone(),
                    address: t.terminal_id.clone(),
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
    fn push_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let start = out.len();
        out.extend_from_slice(kind);
        out.extend_from_slice(data);
        out.extend_from_slice(&crc32(&out[start..]).to_be_bytes());
    }
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&1u32.to_be_bytes());
    ihdr.extend_from_slice(&1u32.to_be_bytes());
    ihdr.extend_from_slice(&[8, 2, 0, 0, 0]);
    push_chunk(&mut out, b"IHDR", &ihdr);
    push_chunk(
        &mut out,
        b"IDAT",
        &[
            0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0x00, 0x00, 0x00, 0x04, 0x00, 0x01,
        ],
    );
    push_chunk(&mut out, b"IEND", &[]);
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
        port: 0,
        managed: false,
        core_config: CoreConfig::from_env(Some(vec![hc.socket_path.clone()])),
        handoff_path: None,
        inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
        replica_credential_reader: None,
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

    let cookie = redeem_loopback_cookie(&state_dir, &daemon.origin).await;
    let ws_session = connect_loopback_mux(&daemon.origin, &cookie).await;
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
                    assert_eq!(version, 7);
                    stream
                        .send(
                            encode_upstream(&UpstreamRecord::Mount {
                                mount_id: 1,
                                visible: true,
                                screen_only: false,
                                reference: reference.clone(),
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
    let in_p99_us = nearest_rank_percentile(&input_hops, 0.99) as f64 / 1_000.0;
    let out_p99_us = nearest_rank_percentile(&output_hops, 0.99) as f64 / 1_000.0;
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
    let daemon = match start_daemon(DaemonOptions {
        state_dir: state_dir.clone(),
        app_version: "0.0.0-test".to_owned(),
        host: "127.0.0.1".to_owned(),
        port: 0,
        managed: false,
        core_config: CoreConfig::from_env(Some(vec![hc.socket_path.clone()])),
        handoff_path: None,
        inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
        replica_credential_reader: None,
    })
    .await
    {
        DaemonRestartOutcome::Started(d) => d,
        _ => panic!("daemon failed to start"),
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

    // 1. Viewer 1 mounts HIDDEN, pre-caches Cell + Colors, and presizes (suspended lease).
    recv_until(&s1, &mut d1, Duration::from_secs(2), |r| {
        matches!(r, DownstreamRecord::Hello { version: 7, .. })
    })
    .await;
    s1.send(
        encode_upstream(&UpstreamRecord::Mount {
            mount_id: 1,
            visible: false,
            screen_only: false,
            reference: reference.clone(),
            mode: MountMode::Standard,
        })
        .unwrap(),
    )
    .await
    .unwrap();
    recv_until(&s1, &mut d1, Duration::from_secs(3), |r| {
        matches!(r, DownstreamRecord::Control { mount_id: 1, .. })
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
            fg: 0xeeeeee,
            bg: 0x111111,
            cursor: 0x00ff00,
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
            total: png.len() as u32,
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
            total: png.len() as u32,
            offset: split as u32,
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
            total: bad_png.len() as u32,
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
            total: png.len() as u32,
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

    // 6. FileUpload -> Progress + Done { path } with exact bytes on disk!
    let payload = b"hello-sigo-839-upload-bytes".to_vec();
    s1.send(
        encode_upstream(&UpstreamRecord::FileUpload {
            mount_id: 1,
            paste_id: 200,
            epoch: epoch1,
            total: payload.len() as u32,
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
        matches!(r, DownstreamRecord::Hello { version: 7, .. })
    })
    .await;
    s2.send(
        encode_upstream(&UpstreamRecord::Mount {
            mount_id: 1,
            visible: true,
            screen_only: false,
            reference: reference.clone(),
            mode: MountMode::Standard,
        })
        .unwrap(),
    )
    .await
    .unwrap();
    // Viewer 1 sees Viewer 2 in `viewers` presence list.
    recv_until(&s1, &mut d1, Duration::from_secs(3), |r| {
        matches!(
            r,
            DownstreamRecord::Control { viewers, .. } if viewers == &[ControlHolder::Computer]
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
                owner: ControlOwner::Other(ControlHolder::Computer),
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
