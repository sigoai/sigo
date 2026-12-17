//! Integration tests for the Rust loopback HTTP/1.1 + WebSocket mux gateway (SIGO-830, ADR-0072).

use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use sigo_channel::carrier::{
    BoxFuture, CarrierCloser, CarrierParts, CarrierReceiver, CarrierSender,
};
use sigo_channel::error::MuxError;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_daemon::client::LocalDaemonClient;
use sigo_daemon::core_probe::CoreConfig;
use sigo_daemon::daemon::{DaemonOptions, StartOutcome, start_daemon};
use sigo_daemon::loopback::{
    LOCAL_CHANNEL_FRAME_BYTES, LOCAL_CHANNEL_PATH, LOCAL_CHANNEL_PROTOCOL, LOCAL_CREDENTIAL_FILE,
    LOCAL_OWNER_KEY_FILE, issue_local_owner_token, read_local_owner_info,
};
use sigo_protocol::conversations::v1::{ConversationsServiceClient, GetCallerContextRequest};
use sigo_protocol::environment::v1::environment_service;
use sigo_protocol::environment::v1::{
    CoreSourceKind, HelloRequest, HelloResponse, StreamEnvironmentRequest,
    StreamEnvironmentResponse, environment_stream_service::methods as env_stream_methods,
};
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError, StatusCode};
use sigo_types::error::codes;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use uuid::Uuid;

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!("{prefix}-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    dir
}

async fn raw_http(port: u16, request: &str) -> (u16, String, String) {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    stream.flush().await.unwrap();
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).await.unwrap();
    let text = String::from_utf8_lossy(&buf).into_owned();
    let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let status = head
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);
    (status, head.to_owned(), body.to_owned())
}

fn extract_cookie_pair(headers: &str) -> Option<String> {
    for line in headers.lines() {
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("set-cookie")
        {
            return value.trim().split(';').next().map(str::to_owned);
        }
    }
    None
}

async fn redeem_token_http(port: u16, origin: &str, token: &str) -> (u16, String, String) {
    let body = format!(r#"{{"token":"{token}"}}"#);
    let req = format!(
        "POST /api/local/session HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: {origin}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    raw_http(port, &req).await
}

type ClientWs = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>;
type ClientWsSink = futures_util::stream::SplitSink<ClientWs, WsMessage>;
type ClientWsRecv = futures_util::stream::SplitStream<ClientWs>;

struct TestWsSender {
    sink: ClientWsSink,
    closer: CarrierCloser,
}

impl CarrierSender for TestWsSender {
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

struct TestWsReceiver {
    stream: ClientWsRecv,
    closer: CarrierCloser,
}

impl CarrierReceiver for TestWsReceiver {
    fn recv<'a>(&'a mut self) -> BoxFuture<'a, Result<Vec<u8>, MuxError>> {
        Box::pin(async move {
            while let Some(item) = self.stream.next().await {
                match item {
                    Ok(WsMessage::Binary(b)) => return Ok(b.to_vec()),
                    Ok(WsMessage::Ping(_) | WsMessage::Pong(_)) => continue,
                    _ => break,
                }
            }
            self.closer.close("closed");
            Err(MuxError::SessionClosed("closed".into()))
        })
    }
}

fn ws_client_carrier(ws: ClientWs) -> CarrierParts {
    let (sink, stream) = ws.split();
    let closer = CarrierCloser::new();
    CarrierParts::new(
        LOCAL_CHANNEL_FRAME_BYTES,
        Box::new(TestWsSender {
            sink,
            closer: closer.clone(),
        }),
        Box::new(TestWsReceiver {
            stream,
            closer: closer.clone(),
        }),
        closer,
    )
    .unwrap()
}

#[tokio::test]
async fn loopback_gateway_enforces_host_origin_cookie_persistence_and_ws_mux_rpc() {
    let root = temp_dir("sigo-gw-e2e");
    let state = root.join("state");

    let start_opts = |state_dir: PathBuf| DaemonOptions {
        state_dir,
        app_version: "0.1.0".to_owned(),
        host: "cli".to_owned(),
        port: 0,
        managed: false,
        core_config: CoreConfig {
            source: CoreSourceKind::Explicit,
            sockets: vec![root.join("missing-core.sock")],
        },
        handoff_path: None,
        inbox_snooze_ms: sigo_daemon::agents::inbox_store::DEFAULT_SNOOZE_MS,
        replica_credential_reader: None,
    };

    let daemon1 = match start_daemon(start_opts(state.clone())).await {
        StartOutcome::Started(d) => d,
        StartOutcome::AlreadyRunning(h) => panic!("daemon1 already running: {h:?}"),
        StartOutcome::Failed { code, message, .. } => {
            panic!("daemon1 failed ({code}): {message}")
        }
    };
    let port1: u16 = daemon1.origin.rsplit(':').next().unwrap().parse().unwrap();

    // 1. Host / Origin DNS-rebinding & CSRF checks.
    let (status, _, body) = raw_http(
        port1,
        &format!("GET / HTTP/1.1\r\nHost: evil.example:{port1}\r\nConnection: close\r\n\r\n"),
    )
    .await;
    assert_eq!(status, 403);
    assert!(body.contains("wrong_host"));

    let (status, _, body) = raw_http(
        port1,
        &format!(
            "POST /api/local/session HTTP/1.1\r\nHost: 127.0.0.1:{port1}\r\nOrigin: https://evil.example\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
        ),
    )
    .await;
    assert_eq!(status, 403);
    assert!(body.contains("wrong_origin"));

    // 2. GET / returns COOP/COEP/CORP + CSP security headers.
    let (status, headers, _) = raw_http(
        port1,
        &format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port1}\r\nConnection: close\r\n\r\n"),
    )
    .await;
    assert_eq!(status, 200);
    let lower_headers = headers.to_ascii_lowercase();
    assert!(lower_headers.contains("cross-origin-opener-policy: same-origin"));
    assert!(lower_headers.contains("cross-origin-embedder-policy: require-corp"));
    assert!(lower_headers.contains("cross-origin-resource-policy: same-origin"));
    assert!(lower_headers.contains("content-security-policy:"));

    // 3. Path traversal is rejected with 404.
    let (status, _, _) = raw_http(
        port1,
        &format!(
            "GET /%2e%2e/state/local-owner.key HTTP/1.1\r\nHost: 127.0.0.1:{port1}\r\nConnection: close\r\n\r\n"
        ),
    )
    .await;
    assert_eq!(status, 404);

    // 4. Unauthenticated /api/channel/local probe and WS upgrade return 403.
    let (status, _, body) = raw_http(
        port1,
        &format!(
            "POST {LOCAL_CHANNEL_PATH} HTTP/1.1\r\nHost: 127.0.0.1:{port1}\r\nOrigin: {}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            daemon1.origin
        ),
    )
    .await;
    assert_eq!(status, 403);
    assert!(body.contains("local_owner_required"));

    // 5. Single-use token redemption succeeds once, fails on replay.
    let cred = read_local_owner_info(&state).expect("local-credential.json must exist");
    assert_eq!(cred.origin, daemon1.origin);
    let token = issue_local_owner_token(
        cred.secret.expose_secret(),
        sigo_daemon::clock::now_ms_u64(),
    );
    let (status, headers, body) =
        redeem_token_http(port1, &daemon1.origin, token.expose_secret()).await;
    assert_eq!(status, 200, "body={body}");
    assert!(headers.contains("HttpOnly"));
    assert!(headers.contains("SameSite=Strict"));
    let cookie = extract_cookie_pair(&headers).expect("Set-Cookie missing");
    assert!(cookie.starts_with("sigo_local_"));

    let (replay_status, _, _) =
        redeem_token_http(port1, &daemon1.origin, token.expose_secret()).await;
    assert_eq!(replay_status, 403);

    // 5b. Retired loopback JSON `POST /api/*` routes return 404 even with a valid owner cookie.
    for retired in [
        "/api/environment",
        "/api/local/environment",
        "/api/local/link-status",
        "/api/local/link",
        "/api/local/core/status",
        "/api/local/core/select",
        "/api/local/core/log",
        "/api/local/core/power",
        "/api/local/daemon/status",
        "/api/local/directory",
    ] {
        let (status, _, _) = raw_http(
            port1,
            &format!(
                "POST {retired} HTTP/1.1\r\nHost: 127.0.0.1:{port1}\r\nOrigin: {}\r\nCookie: {cookie}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}",
                daemon1.origin
            ),
        )
        .await;
        assert_eq!(status, 404, "retired route {retired} must return 404");
    }

    // 6. Authenticated WebSocket mux on `/api/channel/local` negotiates `Hello` and streams
    //    `StreamEnvironment` (`core_unavailable` when HC_SOCKET is missing).
    let mut ws_req = format!("ws://127.0.0.1:{port1}{LOCAL_CHANNEL_PATH}")
        .into_client_request()
        .unwrap();
    ws_req
        .headers_mut()
        .insert("Origin", daemon1.origin.parse().unwrap());
    ws_req
        .headers_mut()
        .insert("Cookie", cookie.parse().unwrap());
    ws_req.headers_mut().insert(
        "Sec-WebSocket-Protocol",
        LOCAL_CHANNEL_PROTOCOL.parse().unwrap(),
    );
    let (ws, resp) = tokio_tungstenite::connect_async(ws_req).await.unwrap();
    assert_eq!(
        resp.headers()
            .get("sec-websocket-protocol")
            .and_then(|v| v.to_str().ok()),
        Some(LOCAL_CHANNEL_PROTOCOL)
    );

    let session = MuxSession::open_local(
        ws_client_carrier(ws),
        SessionRole::Initiator,
        SessionOptions::default(),
    );
    let client = RpcClient::new(session.clone());
    let hello: HelloResponse = client
        .unary(
            environment_service::methods::HELLO,
            &HelloRequest {
                protocol_versions: vec![1],
                app_version: "0.1.0".to_owned(),
                features: vec!["terminal-records-v7".to_owned()],
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(hello.protocol_version, 1);
    assert_eq!(hello.features, vec!["terminal-records-v7".to_owned()]);
    assert!(
        hello
            .daemon
            .as_ref()
            .unwrap()
            .features
            .iter()
            .all(|f| !f.contains('_')),
        "feature names must use hyphens to match environmentHelloSchema"
    );

    let browser_context = ConversationsServiceClient::new(client.clone())
        .get_caller_context(&GetCallerContextRequest {}, RpcCallOptions::default())
        .await
        .unwrap_err();
    assert!(matches!(
        browser_context,
        RpcError::Status { status, .. } if status == StatusCode::PermissionDenied as i32
    ));
    let native_client = LocalDaemonClient::connect(&state, Duration::from_secs(3))
        .await
        .unwrap();
    let context = native_client
        .caller_context(Duration::from_secs(3))
        .await
        .unwrap();
    native_client.close();
    assert!(context.environment_id.is_empty());
    assert!(context.account_id.is_none());
    assert!(context.service_origin.is_none());
    assert!(context.terminal.is_none());
    assert!(context.conversation.is_none());

    // StreamEnvironment returns Unavailable + core_unavailable when no core is reachable.
    let mut call = client
        .open_call(
            env_stream_methods::STREAM_ENVIRONMENT,
            RpcCallOptions::default(),
        )
        .unwrap();
    call.send_request(&StreamEnvironmentRequest {
        resume_cursor: None,
    })
    .await
    .unwrap();
    call.close_requests();
    let stream_err = call
        .recv_response::<StreamEnvironmentResponse>()
        .await
        .unwrap_err();
    match stream_err {
        RpcError::Status {
            status,
            domain_code,
            ..
        } => {
            assert_eq!(status, StatusCode::Unavailable as i32);
            assert_eq!(domain_code, codes::CORE_UNAVAILABLE);
        }
        other => panic!("expected Unavailable/core_unavailable, got {other:?}"),
    }
    session.close("done");

    // 7. Stop daemon1: `local-credential.json` removed, `local-owner.key` persists.
    daemon1.stop().await;
    assert!(!state.join(LOCAL_CREDENTIAL_FILE).exists());
    assert!(state.join(LOCAL_OWNER_KEY_FILE).is_file());

    // 8. Restart daemon2 on same state dir: old cookie remains valid (no sign-out!).
    let StartOutcome::Started(daemon2) = start_daemon(start_opts(state.clone())).await else {
        panic!("expected daemon2 to start");
    };
    let port2: u16 = daemon2.origin.rsplit(':').next().unwrap().parse().unwrap();
    let (status, _, _) = raw_http(
        port2,
        &format!(
            "POST {LOCAL_CHANNEL_PATH} HTTP/1.1\r\nHost: 127.0.0.1:{port2}\r\nOrigin: {}\r\nCookie: {cookie}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            daemon2.origin
        ),
    )
    .await;
    assert_eq!(
        status, 204,
        "restarted daemon must preserve Local owner cookie"
    );
    daemon2.stop().await;

    // 9. Deleting local-owner.key rotates secret and invalidates old cookie on next start.
    fs::remove_file(state.join(LOCAL_OWNER_KEY_FILE)).unwrap();
    let StartOutcome::Started(daemon3) = start_daemon(start_opts(state.clone())).await else {
        panic!("expected daemon3 to start");
    };
    let port3: u16 = daemon3.origin.rsplit(':').next().unwrap().parse().unwrap();
    let (status, _, _) = raw_http(
        port3,
        &format!(
            "POST {LOCAL_CHANNEL_PATH} HTTP/1.1\r\nHost: 127.0.0.1:{port3}\r\nOrigin: {}\r\nCookie: {cookie}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            daemon3.origin
        ),
    )
    .await;
    assert_eq!(status, 403, "rotated key must invalidate old cookie");

    // Clean up.
    tokio::time::timeout(Duration::from_secs(5), daemon3.stop())
        .await
        .unwrap();
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn only_the_owner_workbench_can_decide_an_explicit_explainer_publication() {
    use sigo_daemon::daemon::ReplicaCredentialProvider;
    use sigo_daemon::workspace_replica::StoredReplicaCredential;
    use sigo_protocol::explainers::v1::{
        DecidePublicationConsentRequest, DecidePublicationConsentResponse,
        GetPublicationConsentRequest, GetPublicationConsentResponse, SubmitPublicationRequest,
        SubmitPublicationResponse, decide_publication_consent_request::Choice,
        explainer_publication_service, submit_publication_response::Outcome,
    };
    use std::sync::Arc;

    const CONSENT_PATH: &str = explainer_publication_service::methods::GET_PUBLICATION_CONSENT;
    const DECIDE_PATH: &str = explainer_publication_service::methods::DECIDE_PUBLICATION_CONSENT;
    let root = temp_dir("sigo-explainer-consent");
    let state = root.join("state");
    sigo_daemon::paths::ensure_private_socket_dir(&state).unwrap();
    let service_listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let service = format!("http://{}", service_listener.local_addr().unwrap());
    sigo_daemon::account_link::load_or_create_environment_id(&state).unwrap();
    let db = rusqlite::Connection::open(state.join("environment.sqlite")).unwrap();
    db.execute_batch(
        "CREATE TABLE account_link (
             singleton INTEGER PRIMARY KEY, service TEXT NOT NULL, account_id TEXT NOT NULL,
             linked_at INTEGER NOT NULL, unlinked_at INTEGER
         );",
    )
    .unwrap();
    db.execute(
        "INSERT INTO account_link VALUES (1, ?1, 'fixture-account', 1, NULL)",
        [&service],
    )
    .unwrap();
    drop(db);
    let opts = DaemonOptions {
        state_dir: state.clone(),
        app_version: "0.1.0".to_owned(),
        host: "cli".to_owned(),
        port: 0,
        managed: true,
        core_config: CoreConfig {
            source: CoreSourceKind::Explicit,
            sockets: vec![state.join("missing-core.sock")],
        },
        handoff_path: None,
        inbox_snooze_ms: sigo_daemon::agents::inbox_store::DEFAULT_SNOOZE_MS,
        replica_credential_reader: Some(ReplicaCredentialProvider(Arc::new(|_| {
            Some(StoredReplicaCredential {
                account_id: "fixture-account".into(),
                receipt_id: "fixture-receipt".into(),
                bearer: "fixture-credential".to_owned().into(),
            })
        }))),
    };
    let daemon = match start_daemon(opts.clone()).await {
        StartOutcome::Started(daemon) => daemon,
        StartOutcome::Failed { code, .. } => {
            panic!("Could not start isolated daemon fixture: {code}")
        }
        StartOutcome::AlreadyRunning(_) => panic!("Isolated daemon was already running"),
    };
    let native = LocalDaemonClient::connect(&state, Duration::from_secs(2))
        .await
        .unwrap();
    let file = state.join("explicit.html");
    let html = "<h1>只能在本机</h1>";
    fs::write(&file, html).unwrap();
    let request = SubmitPublicationRequest {
        title: "Private draft".into(),
        html: fs::read_to_string(&file).unwrap(),
        source_note: "Based on the publication fixture.".into(),
        ..Default::default()
    };
    let first: SubmitPublicationResponse = native
        .rpc()
        .unary(
            explainer_publication_service::methods::SUBMIT_PUBLICATION,
            &request,
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(first.outcome, Outcome::WaitingForOwner as i32);

    let native_list: Result<GetPublicationConsentResponse, _> = native
        .rpc()
        .unary(
            CONSENT_PATH,
            &GetPublicationConsentRequest {},
            RpcCallOptions::default(),
        )
        .await;
    assert!(
        matches!(native_list, Err(RpcError::Status { status, .. }) if status == StatusCode::PermissionDenied as i32)
    );

    native.close();
    daemon.stop().await;
    let StartOutcome::Started(restarted) = start_daemon(opts).await else {
        panic!("Could not restart isolated daemon fixture")
    };
    let port: u16 = restarted
        .origin
        .rsplit_once(':')
        .unwrap()
        .1
        .parse()
        .unwrap();
    let secret = read_local_owner_info(&state).unwrap();
    let token = issue_local_owner_token(
        secret.secret.expose_secret(),
        sigo_daemon::clock::now_ms_u64(),
    );
    let (status, headers, _) =
        redeem_token_http(port, &restarted.origin, token.expose_secret()).await;
    assert_eq!(status, 200);
    let cookie = extract_cookie_pair(&headers).unwrap();
    let mut ws_req = format!("ws://127.0.0.1:{port}{LOCAL_CHANNEL_PATH}")
        .into_client_request()
        .unwrap();
    ws_req
        .headers_mut()
        .insert("Origin", restarted.origin.parse().unwrap());
    ws_req
        .headers_mut()
        .insert("Cookie", cookie.parse().unwrap());
    ws_req.headers_mut().insert(
        "Sec-WebSocket-Protocol",
        LOCAL_CHANNEL_PROTOCOL.parse().unwrap(),
    );
    let (ws, _) = tokio_tungstenite::connect_async(ws_req).await.unwrap();
    let session = MuxSession::open_local(
        ws_client_carrier(ws),
        SessionRole::Initiator,
        SessionOptions::default(),
    );
    let workbench = RpcClient::new(session.clone());
    let pending: GetPublicationConsentResponse = workbench
        .unary(
            CONSENT_PATH,
            &GetPublicationConsentRequest {},
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let pending = pending.pending.unwrap();
    assert_eq!(pending.title, "Private draft");
    assert!(pending.terminal_id.is_none());

    let native = LocalDaemonClient::connect(&state, Duration::from_secs(2))
        .await
        .unwrap();
    let decision = DecidePublicationConsentRequest {
        id: pending.id,
        choice: Choice::KeepOnComputer as i32,
    };
    let native_decision: Result<DecidePublicationConsentResponse, _> = native
        .rpc()
        .unary(DECIDE_PATH, &decision, RpcCallOptions::default())
        .await;
    assert!(
        matches!(native_decision, Err(RpcError::Status { status, .. }) if status == StatusCode::PermissionDenied as i32)
    );
    let _: DecidePublicationConsentResponse = workbench
        .unary(DECIDE_PATH, &decision, RpcCallOptions::default())
        .await
        .unwrap();
    assert_eq!(fs::read_to_string(file).unwrap(), html);
    assert!(
        tokio::time::timeout(Duration::from_millis(50), service_listener.accept())
            .await
            .is_err()
    );

    let second: SubmitPublicationResponse = native
        .rpc()
        .unary(
            explainer_publication_service::methods::SUBMIT_PUBLICATION,
            &request,
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(second.outcome, Outcome::WaitingForOwner as i32);
    let pending_again: GetPublicationConsentResponse = workbench
        .unary(
            CONSENT_PATH,
            &GetPublicationConsentRequest {},
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let next_request = pending_again.pending.unwrap().id;
    assert_ne!(next_request, decision.id);
    let approval = DecidePublicationConsentRequest {
        id: next_request,
        choice: Choice::KeepOnSigo as i32,
    };
    let _: DecidePublicationConsentResponse = workbench
        .unary(DECIDE_PATH, &approval, RpcCallOptions::default())
        .await
        .unwrap();
    let (mut upload, _) = tokio::time::timeout(Duration::from_secs(5), service_listener.accept())
        .await
        .unwrap()
        .unwrap();
    let body = read_publication_body(&mut upload).await;
    assert_eq!(body["publishId"], second.publish_id);
    assert_eq!(body["html"], html);
    assert_eq!(body["sourceNote"], request.source_note);
    let id = Uuid::new_v4();
    let receipt = format!(r#"{{"id":"{id}","version":1}}"#);
    upload.write_all(format!(
        "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{receipt}", receipt.len()
    ).as_bytes()).await.unwrap();
    upload.shutdown().await.unwrap();
    assert!(
        tokio::time::timeout(Duration::from_millis(75), service_listener.accept())
            .await
            .is_err()
    );

    native.close();
    session.close("test finished");
    restarted.stop().await;
    fs::remove_dir_all(root).unwrap();
}

async fn read_publication_body(stream: &mut TcpStream) -> serde_json::Value {
    let mut request = Vec::new();
    let mut bytes = [0; 4096];
    loop {
        let read = tokio::time::timeout(Duration::from_secs(3), stream.read(&mut bytes))
            .await
            .unwrap()
            .unwrap();
        assert_ne!(read, 0);
        request.extend_from_slice(&bytes[..read]);
        let Some(head_end) = request.windows(4).position(|bytes| bytes == b"\r\n\r\n") else {
            continue;
        };
        let heads = std::str::from_utf8(&request[..head_end]).unwrap();
        assert!(heads.starts_with("POST /v1/explainers HTTP/1.1\r\n"));
        let length = heads
            .lines()
            .filter_map(|line| line.split_once(':'))
            .find(|(key, _)| key.eq_ignore_ascii_case("content-length"))
            .map(|(_, length)| length.trim().parse::<usize>().unwrap())
            .unwrap();
        let Some(body) = request.get(head_end + 4..head_end + 4 + length) else {
            continue;
        };
        return serde_json::from_slice(body).unwrap();
    }
}
