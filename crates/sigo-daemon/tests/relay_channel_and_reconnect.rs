//! Integration tests for `/api/channel/local`, Relay v2 Noise NK + mux termination,
//! certified channel-key refresh, fast wake/network-change reconnect (p95 <= 1.5 s),
//! and remote Account unlink detection against real local Miniflare Workers.
//!
//! Default `cargo test` runs the self-contained local channel test.
//! Run the real Miniflare Service + Relay test + benchmark with:
//! `cargo test --locked -p sigo-daemon --test relay_channel_and_reconnect -- --ignored --nocapture`

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use rusqlite::{Connection, params};
use serde::Deserialize;
use sigo_channel::carrier::{
    BoxFuture, CarrierCloser, CarrierParts, CarrierReceiver, CarrierSender,
};
use sigo_channel::crypto::AwsLcDeviceSigner;
use sigo_channel::error::{HandshakeError, MuxError};
use sigo_channel::handshake::{EnvironmentKey, InitiatorConfig};
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_daemon::client::LocalDaemonClient;
use sigo_daemon::core_probe::CoreConfig;
use sigo_daemon::daemon::{DaemonOptions, StartOutcome, start_daemon};
use sigo_daemon::loopback::{issue_local_owner_token, read_local_owner_info};
use sigo_daemon::paths::ensure_private_socket_dir;
use sigo_daemon::relay_link::read_environment_snapshot;
use sigo_daemon::relay_responder::{
    LOCAL_CHANNEL_FRAME_BYTES, LOCAL_CHANNEL_PATH, LOCAL_CHANNEL_PROTOCOL,
    load_or_rotate_channel_keys, relay_data_channel_to_carrier,
};
use sigo_protocol::DOMAIN_CODE_OWNER_ONLY;
use sigo_protocol::environment::v1::environment_service;
use sigo_protocol::environment::v1::{
    CoreSourceKind, HelloRequest, HelloResponse, RelayHealthState, StatusRequest, StatusResponse,
};
use sigo_rpc::RpcClient;
use sigo_rpc::RpcError;
use sigo_service_client::environments::{EnvironmentLinkOutcome, EnvironmentLinkRequest};
use sigo_service_client::relay::RelayDataChannel;
use sigo_service_client::signing::{EnvironmentSigner, environment_link_message};
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_types::time::{Clock, SystemClock};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::mpsc;
use tokio::time::timeout;
use uuid::Uuid;

fn temp_state_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        Uuid::new_v4()
    ));
    ensure_private_socket_dir(&dir).unwrap();
    dir
}

/// Minimal RFC 6455 client frame helper (masked client->server, unmasked server->client)
/// for testing `/api/channel/local` without extra test dependencies.
fn encode_masked_ws_binary(payload: &[u8]) -> Vec<u8> {
    let mask = [0x12u8, 0x34, 0x56, 0x78];
    let mut out = Vec::with_capacity(payload.len() + 14);
    out.push(0x82); // FIN + binary
    if payload.len() < 126 {
        out.push(0x80 | (payload.len() as u8));
    } else if payload.len() <= u16::MAX as usize {
        out.push(0x80 | 126);
        out.extend_from_slice(&(payload.len() as u16).to_be_bytes());
    } else {
        out.push(0x80 | 127);
        out.extend_from_slice(&(payload.len() as u64).to_be_bytes());
    }
    out.extend_from_slice(&mask);
    for (i, &b) in payload.iter().enumerate() {
        out.push(b ^ mask[i % 4]);
    }
    out
}

fn client_local_ws_carrier(stream: TcpStream) -> CarrierParts {
    let (mut reader, mut writer) = stream.into_split();
    let closer = CarrierCloser::new();
    let (out_tx, mut out_rx) = mpsc::channel::<Vec<u8>>(32);
    let (in_tx, in_rx) = mpsc::channel::<Vec<u8>>(32);

    let w_closer = closer.clone();
    tokio::spawn(async move {
        while let Some(frame) = out_rx.recv().await {
            if writer.write_all(&frame).await.is_err() || writer.flush().await.is_err() {
                w_closer.close("client ws write failed");
                break;
            }
        }
    });

    let r_closer = closer.clone();
    tokio::spawn(async move {
        loop {
            let mut hdr = [0u8; 2];
            if reader.read_exact(&mut hdr).await.is_err() {
                r_closer.close("client ws closed");
                break;
            }
            let opcode = hdr[0] & 0x0f;
            let len_code = hdr[1] & 0x7f;
            let payload_len = match len_code {
                0..=125 => usize::from(len_code),
                126 => {
                    let mut ext = [0u8; 2];
                    if reader.read_exact(&mut ext).await.is_err() {
                        break;
                    }
                    usize::from(u16::from_be_bytes(ext))
                }
                _ => {
                    let mut ext = [0u8; 8];
                    if reader.read_exact(&mut ext).await.is_err() {
                        break;
                    }
                    u64::from_be_bytes(ext) as usize
                }
            };
            let mut payload = vec![0u8; payload_len];
            if reader.read_exact(&mut payload).await.is_err() {
                break;
            }
            match opcode {
                0x2 => {
                    if in_tx.send(payload).await.is_err() {
                        break;
                    }
                }
                0x8 => {
                    r_closer.close("server closed");
                    break;
                }
                _ => {}
            }
        }
    });

    struct ClientWsSender {
        tx: mpsc::Sender<Vec<u8>>,
    }
    impl CarrierSender for ClientWsSender {
        fn max_frame_size(&self) -> usize {
            LOCAL_CHANNEL_FRAME_BYTES
        }
        fn send<'a>(&'a mut self, frame: Vec<u8>) -> BoxFuture<'a, Result<(), MuxError>> {
            Box::pin(async move {
                let encoded = encode_masked_ws_binary(&frame);
                self.tx
                    .send(encoded)
                    .await
                    .map_err(|_| MuxError::SessionClosed("ws closed".to_owned()))
            })
        }
    }
    struct ClientWsReceiver {
        rx: mpsc::Receiver<Vec<u8>>,
        closer: CarrierCloser,
    }
    impl CarrierReceiver for ClientWsReceiver {
        fn recv<'a>(&'a mut self) -> BoxFuture<'a, Result<Vec<u8>, MuxError>> {
            Box::pin(async move {
                tokio::select! {
                    maybe = self.rx.recv() => maybe.ok_or_else(|| MuxError::SessionClosed("ws closed".to_owned())),
                    reason = self.closer.closed() => Err(MuxError::SessionClosed(reason)),
                }
            })
        }
    }
    CarrierParts::new(
        LOCAL_CHANNEL_FRAME_BYTES,
        Box::new(ClientWsSender { tx: out_tx }),
        Box::new(ClientWsReceiver {
            rx: in_rx,
            closer: closer.clone(),
        }),
        closer,
    )
    .unwrap()
}

#[tokio::test]
async fn local_channel_websocket_serves_ping_and_hello_and_rejects_bad_auth_or_origin() {
    let state = temp_state_dir("sigo-local-chan");
    let daemon = match start_daemon(DaemonOptions {
        state_dir: state.clone(),
        app_version: "0.1.0".to_owned(),
        host: "cli".to_owned(),
        port: 0,
        managed: true,
        core_config: CoreConfig {
            source: CoreSourceKind::Explicit,
            sockets: vec![state.join("missing.sock")],
        },
        handoff_path: None,
        inbox_snooze_ms: sigo_daemon::agents::inbox_store::DEFAULT_SNOOZE_MS,
        replica_credential_reader: None,
    })
    .await
    {
        StartOutcome::Started(d) => d,
        _ => panic!("expected daemon to start"),
    };

    let owner = read_local_owner_info(&state).expect("local owner info");
    let host_port = owner.origin.strip_prefix("http://").unwrap().to_owned();

    // 1. Missing Local owner cookie returns 403.
    {
        let mut s = TcpStream::connect(&host_port).await.unwrap();
        let req = format!(
            "GET {LOCAL_CHANNEL_PATH} HTTP/1.1\r\n\
             Host: {host_port}\r\n\
             Origin: {}\r\n\
             Upgrade: websocket\r\n\
             Connection: Upgrade\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             Sec-WebSocket-Version: 13\r\n\
             Sec-WebSocket-Protocol: {LOCAL_CHANNEL_PROTOCOL}\r\n\r\n",
            owner.origin
        );
        s.write_all(req.as_bytes()).await.unwrap();
        let mut resp = [0u8; 512];
        let n = s.read(&mut resp).await.unwrap();
        assert!(String::from_utf8_lossy(&resp[..n]).starts_with("HTTP/1.1 403"));
    }

    // Redeem a single-use Local owner token via POST /api/local/session for the HttpOnly cookie.
    let session_cookie = {
        let token = issue_local_owner_token(
            owner.secret.expose_secret(),
            sigo_daemon::clock::now_ms_u64(),
        );
        let body = format!(r#"{{"token":"{}"}}"#, token.expose_secret());
        let mut s = TcpStream::connect(&host_port).await.unwrap();
        let req = format!(
            "POST /api/local/session HTTP/1.1\r\n\
             Host: {host_port}\r\n\
             Origin: {}\r\n\
             Content-Type: application/json\r\n\
             Content-Length: {}\r\n\
             Connection: close\r\n\r\n\
             {body}",
            owner.origin,
            body.len()
        );
        s.write_all(req.as_bytes()).await.unwrap();
        let mut raw = Vec::new();
        s.read_to_end(&mut raw).await.unwrap();
        let text = String::from_utf8_lossy(&raw);
        assert!(
            text.starts_with("HTTP/1.1 200"),
            "expected 200 from /api/local/session, got: {text}"
        );
        text.lines()
            .find_map(|line| {
                let (k, v) = line.split_once(':')?;
                k.eq_ignore_ascii_case("set-cookie")
                    .then(|| v.trim().split(';').next().unwrap_or("").to_owned())
            })
            .expect("Set-Cookie header from /api/local/session")
    };

    // 2. Evil Origin returns 403 even with a valid Local owner cookie.
    {
        let mut s = TcpStream::connect(&host_port).await.unwrap();
        let req = format!(
            "GET {LOCAL_CHANNEL_PATH} HTTP/1.1\r\n\
             Host: {host_port}\r\n\
             Origin: https://evil.example\r\n\
             Cookie: {session_cookie}\r\n\
             Upgrade: websocket\r\n\
             Connection: Upgrade\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             Sec-WebSocket-Version: 13\r\n\
             Sec-WebSocket-Protocol: {LOCAL_CHANNEL_PROTOCOL}\r\n\r\n"
        );
        s.write_all(req.as_bytes()).await.unwrap();
        let mut resp = [0u8; 512];
        let n = s.read(&mut resp).await.unwrap();
        assert!(String::from_utf8_lossy(&resp[..n]).starts_with("HTTP/1.1 403"));
    }

    // 3. Valid Local owner WebSocket upgrade succeeds and serves `/api/channel/ping`, `Hello`, and `Status`.
    let mut s = TcpStream::connect(&host_port).await.unwrap();
    let req = format!(
        "GET {LOCAL_CHANNEL_PATH} HTTP/1.1\r\n\
         Host: {host_port}\r\n\
         Origin: {}\r\n\
         Cookie: {session_cookie}\r\n\
         Upgrade: websocket\r\n\
         Connection: Upgrade\r\n\
         Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
         Sec-WebSocket-Version: 13\r\n\
         Sec-WebSocket-Protocol: {LOCAL_CHANNEL_PROTOCOL}\r\n\r\n",
        owner.origin
    );
    s.write_all(req.as_bytes()).await.unwrap();
    let mut resp = [0u8; 512];
    let n = s.read(&mut resp).await.unwrap();
    let header_text = String::from_utf8_lossy(&resp[..n]);
    assert!(
        header_text.starts_with("HTTP/1.1 101"),
        "expected 101, got: {header_text}"
    );
    assert!(header_text.contains("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo="));

    let carrier = client_local_ws_carrier(s);
    let session =
        MuxSession::open_local(carrier, SessionRole::Initiator, SessionOptions::default());

    let ping = session
        .open_stream(
            StreamOptions::new(StreamPriority::Control)
                .with_metadata(br#"{"path":"/api/channel/ping"}"#.to_vec()),
        )
        .unwrap();
    ping.send(b"{}".to_vec()).await.unwrap();
    ping.close();
    assert_eq!(
        ping.recv().await.unwrap().unwrap(),
        br#"{"status":204,"headers":{}}"#
    );

    let rpc = RpcClient::new(session.clone());
    let hello: HelloResponse = rpc
        .unary(
            environment_service::methods::HELLO,
            &HelloRequest {
                protocol_versions: vec![1],
                app_version: "0.1.0".to_owned(),
                features: vec!["diagnostics".to_owned()],
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(hello.protocol_version, 1);

    let status: StatusResponse = rpc
        .unary(
            environment_service::methods::STATUS,
            &StatusRequest {},
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(status.link_state, "not_linked");

    session.close("done");
    daemon.stop().await;
    let _ = fs::remove_dir_all(&state);
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TestServiceFixture {
    service_origin: String,
    relay_origin: String,
    account_id: String,
    account_name: String,
    pat: String,
}

struct RunningWorker {
    fixture: TestServiceFixture,
    stdin: Option<ChildStdin>,
    child: Child,
}

impl Drop for RunningWorker {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
    }
}

impl RunningWorker {
    async fn start() -> Self {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let workspace_root = manifest_dir
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root");
        let script =
            workspace_root.join("crates/sigo-service-client/tests/support/start-test-service.mjs");

        assert!(
            workspace_root.join("apps/server/dist/index.js").exists(),
            "apps/server/dist/index.js must be built before running Miniflare integration tests"
        );
        assert!(
            workspace_root.join("apps/relay/dist/index.js").exists(),
            "apps/relay/dist/index.js must be built before running Miniflare integration tests"
        );

        let mut child = Command::new("node")
            .arg("--conditions=@sigo/source")
            .arg(&script)
            .current_dir(workspace_root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("failed to spawn Miniflare worker helper");

        let stdin = child.stdin.take().expect("stdin piped");
        let stdout = child.stdout.take().expect("stdout piped");
        let mut lines = BufReader::new(stdout).lines();
        let line = timeout(Duration::from_secs(30), lines.next_line())
            .await
            .expect("timed out waiting for Miniflare startup")
            .expect("failed reading worker stdout")
            .expect("worker helper exited before printing JSON");
        let fixture: TestServiceFixture =
            serde_json::from_str(&line).expect("invalid worker startup JSON");

        Self {
            fixture,
            stdin: Some(stdin),
            child,
        }
    }

    async fn stop(mut self) {
        drop(self.stdin.take());
        let _ = timeout(Duration::from_secs(10), self.child.wait()).await;
    }
}

fn seed_linked_environment_db(
    state_dir: &Path,
    environment_id: &str,
    service_origin: &str,
    account_id: &str,
    account_name: &str,
    signer: &EnvironmentSigner,
) {
    let conn = Connection::open(state_dir.join("environment.sqlite")).unwrap();
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS environment (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            id TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS relay_identity (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            secret BLOB NOT NULL,
            public TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS account_link (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            service TEXT NOT NULL,
            account_id TEXT NOT NULL,
            linked_at INTEGER NOT NULL,
            unlinked_at INTEGER,
            account_name TEXT
        );",
    )
    .unwrap();
    conn.execute(
        "INSERT OR REPLACE INTO environment (singleton, id) VALUES (1, ?1)",
        params![environment_id],
    )
    .unwrap();
    conn.execute(
        "INSERT OR REPLACE INTO relay_identity (singleton, secret, public) VALUES (1, ?1, ?2)",
        params![signer.pkcs8_der().expose_secret(), signer.public_key_b64u()],
    )
    .unwrap();
    conn.execute(
        "INSERT OR REPLACE INTO account_link (singleton, service, account_id, linked_at, unlinked_at, account_name)
         VALUES (1, ?1, ?2, ?3, NULL, ?4)",
        params![service_origin, account_id, SystemClock.now().0, account_name],
    )
    .unwrap();
}

#[tokio::test]
#[ignore = "requires built apps/server and apps/relay Worker bundles"]
async fn real_miniflare_relay_registration_noise_nk_mux_fast_reconnect_and_remote_unlink() {
    let worker = RunningWorker::start().await;
    let service_origin = ServiceOrigin::parse(&worker.fixture.service_origin).unwrap();
    let relay_origin = ServiceOrigin::parse(&worker.fixture.relay_origin).unwrap();
    let client = ServiceClient::new(service_origin.clone()).unwrap();

    let state_dir = temp_state_dir("sigo-relay-e2e");
    let env_id = Uuid::new_v4().to_string();
    let signer = EnvironmentSigner::generate().unwrap();
    seed_linked_environment_db(
        &state_dir,
        &env_id,
        service_origin.as_str(),
        &worker.fixture.account_id,
        &worker.fixture.account_name,
        &signer,
    );
    let keys = load_or_rotate_channel_keys(&state_dir, &env_id, &signer).unwrap();

    // 1. Link Environment to Account on real Miniflare Service.
    let proof_msg =
        environment_link_message(service_origin.as_str(), &worker.fixture.account_id, &env_id);
    let proof = signer.sign_b64u(proof_msg.as_bytes()).unwrap();
    let outcome = client
        .link_environment(
            &worker.fixture.pat,
            &EnvironmentLinkRequest {
                environment_id: env_id.clone(),
                public_key: signer.public_key_b64u().to_owned(),
                name: "Rust Relay Test Box".to_owned(),
                proof,
                channel_key_certificate: Some(keys.current.certificate.clone()),
            },
        )
        .await
        .unwrap();
    assert!(matches!(outcome, EnvironmentLinkOutcome::Linked { .. }));

    // 2. Start Rust Host daemon and wait for Relay registration (`RelayHealthState::Connected`).
    let daemon = match start_daemon(DaemonOptions {
        state_dir: state_dir.clone(),
        app_version: "0.1.0".to_owned(),
        host: "cli".to_owned(),
        port: 0,
        managed: true,
        core_config: CoreConfig {
            source: CoreSourceKind::Explicit,
            sockets: vec![state_dir.join("missing.sock")],
        },
        handoff_path: None,
        inbox_snooze_ms: sigo_daemon::agents::inbox_store::DEFAULT_SNOOZE_MS,
        replica_credential_reader: None,
    })
    .await
    {
        StartOutcome::Started(d) => d,
        _ => panic!("expected daemon to start"),
    };

    let deadline = Instant::now() + Duration::from_secs(10);
    while daemon.relay_state.get() != RelayHealthState::Connected {
        assert!(
            Instant::now() < deadline,
            "timed out waiting for Relay Connected"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    // Confirm local Diagnostics RPC reports Connected.
    let local_rpc = LocalDaemonClient::connect(&state_dir, Duration::from_secs(2))
        .await
        .unwrap();
    let diag = local_rpc.diagnostics(Duration::from_secs(2)).await.unwrap();
    assert_eq!(diag.relay, RelayHealthState::Connected as i32);
    local_rpc.close();

    // Confirm Service directory reports online: true.
    let listed = client.list_environments(&worker.fixture.pat).await.unwrap();
    let env_entry = listed
        .environments
        .iter()
        .find(|e| e.id == env_id)
        .expect("environment listed");
    assert!(env_entry.online, "environment should be online on Relay");
    let generation = env_entry.generation.clone().expect("generation present");

    // 3. Open a real remote Noise NK + mux session through Miniflare Relay!
    let account_jwt = client
        .mint_account_token(&worker.fixture.pat)
        .await
        .unwrap();
    let web_origin = client
        .discover()
        .await
        .unwrap()
        .web
        .unwrap_or_else(|| "http://127.0.0.1:1".to_owned());

    // 3a. Verify certified channel-key refresh when initiator presents an unknown static key.
    {
        let mut stale_data = RelayDataChannel::connect_client(
            &relay_origin,
            &env_id,
            account_jwt.expose_secret(),
            &web_origin,
        )
        .await
        .unwrap();
        stale_data
            .wait_paired(Some(Duration::from_secs(5)))
            .await
            .unwrap();
        let stale_carrier = relay_data_channel_to_carrier(stale_data).unwrap();
        let wrong_static = EnvironmentSigner::generate().unwrap();
        let wrong_pub: [u8; 65] = wrong_static.public_key_bytes().try_into().unwrap();
        let device = AwsLcDeviceSigner::generate().unwrap();
        let mut cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: env_id.clone(),
                public_key: wrong_pub,
            },
            device,
        );
        cfg.request_certificate_refresh = true;
        let err = MuxSession::open_initiator(stale_carrier, cfg, SessionOptions::default())
            .await
            .err()
            .expect("stale key should trigger ChannelKeyRefresh");
        match err {
            MuxError::Transport(HandshakeError::ChannelKeyRefresh(cert_bytes)) => {
                let refreshed: serde_json::Value = serde_json::from_slice(&cert_bytes).unwrap();
                assert_eq!(
                    refreshed["publicKey"].as_str(),
                    Some(keys.current.certificate.public_key.as_str())
                );
            }
            other => panic!("expected ChannelKeyRefresh, got {other:?}"),
        }
    }

    // 3b. Valid Noise NK handshake over Relay -> `/api/channel/ping`, `Hello`, and untrusted `Status` rejection.
    {
        let mut data_ch = RelayDataChannel::connect_client(
            &relay_origin,
            &env_id,
            account_jwt.expose_secret(),
            &web_origin,
        )
        .await
        .unwrap();
        data_ch
            .wait_paired(Some(Duration::from_secs(5)))
            .await
            .unwrap();
        let carrier = relay_data_channel_to_carrier(data_ch).unwrap();
        let device = AwsLcDeviceSigner::generate().unwrap();
        let mut cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: env_id.clone(),
                public_key: keys.current.static_key.public_key,
            },
            device,
        );
        cfg.request_certificate_refresh = true;
        let session = MuxSession::open_initiator(carrier, cfg, SessionOptions::default())
            .await
            .unwrap();
        assert_eq!(session.reply(), br#"{"status":"untrusted"}"#);

        // Ping over Noise NK + Relay
        let ping = session
            .open_stream(
                StreamOptions::new(StreamPriority::Control)
                    .with_metadata(br#"{"path":"/api/channel/ping"}"#.to_vec()),
            )
            .unwrap();
        ping.send(b"{}".to_vec()).await.unwrap();
        ping.close();
        assert_eq!(
            ping.recv().await.unwrap().unwrap(),
            br#"{"status":204,"headers":{}}"#
        );

        // Protobuf Hello over Noise NK + Relay
        let rpc = RpcClient::new(session.clone());
        let hello: HelloResponse = rpc
            .unary(
                environment_service::methods::HELLO,
                &HelloRequest {
                    protocol_versions: vec![1],
                    app_version: "0.1.0".to_owned(),
                    features: vec!["diagnostics".to_owned()],
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(hello.protocol_version, 1);

        // Privileged RPC rejected for untrusted device
        let status_err = rpc
            .unary::<StatusRequest, StatusResponse>(
                environment_service::methods::STATUS,
                &StatusRequest {},
                Default::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            status_err,
            RpcError::Status { ref domain_code, .. } if domain_code == DOMAIN_CODE_OWNER_ONLY
        ));
        session.close("done");
    }

    // 4. Fast reconnect benchmark (15 rounds of forced Relay disconnect simulating network drop / sleep wake).
    //    Gate: p95 <= 1500 ms.
    let mut samples_ms: Vec<f64> = Vec::with_capacity(15);
    for _ in 0..15 {
        let before_count = daemon.relay_state.reconnect_count();
        let start = Instant::now();
        // Force Relay to drop our current Host daemon socket (simulating network change / sleep tear-down)
        // by superseding it with a brief probe host connection that immediately closes.
        let disruptor = sigo_service_client::relay::RelayHostConnection::connect(
            &relay_origin,
            &env_id,
            &signer,
            false,
        )
        .await
        .unwrap();
        let _ = disruptor.close().await;

        let wait_deadline = Instant::now() + Duration::from_secs(5);
        while daemon.relay_state.reconnect_count() <= before_count
            || daemon.relay_state.get() != RelayHealthState::Connected
        {
            assert!(
                Instant::now() < wait_deadline,
                "Relay reconnect timed out during benchmark"
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        samples_ms.push(start.elapsed().as_secs_f64() * 1000.0);
    }
    samples_ms.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let p50 = samples_ms[samples_ms.len() / 2];
    let p95_idx = ((samples_ms.len() as f64) * 0.95).ceil() as usize - 1;
    let p95 = samples_ms[p95_idx.min(samples_ms.len() - 1)];
    let max = *samples_ms.last().unwrap();
    eprintln!(
        "RELAY_RECONNECT_BENCHMARK samples={} p50_ms={:.2} p95_ms={:.2} max_ms={:.2}",
        samples_ms.len(),
        p50,
        p95,
        max
    );
    assert!(
        p95 <= 1500.0,
        "Relay fast reconnect p95 ({p95:.2} ms) exceeded 1500 ms gate!"
    );

    // 5. Remote unlink detection: unlink via Service API -> daemon detects unlinked and becomes Unconfigured.
    client
        .unlink_environment(&worker.fixture.pat, &env_id, &generation)
        .await
        .unwrap();
    let unlink_deadline = Instant::now() + Duration::from_secs(10);
    while daemon.relay_state.get() != RelayHealthState::Unconfigured {
        assert!(
            Instant::now() < unlink_deadline,
            "daemon did not transition to Unconfigured after remote unlink"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let snap = read_environment_snapshot(&state_dir).unwrap().unwrap();
    assert!(
        snap.unlinked_at.is_some(),
        "local account_link should be marked unlinked"
    );

    daemon.stop().await;
    worker.stop().await;
    let _ = fs::remove_dir_all(&state_dir);
}
