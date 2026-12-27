use std::time::Duration;

use super::http::LIVE_PREVIEW_CSP;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use sigo_types::time::{FakeClock, UnixMs};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use super::tunnel::PreviewRequestId;
use super::*;

async fn spawn_mock_upstream(response_bytes: Vec<u8>) -> (String, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let task = tokio::spawn(async move {
        while let Ok((mut sock, _)) = listener.accept().await {
            let resp = response_bytes.clone();
            tokio::spawn(async move {
                let mut buf = [0u8; 2048];
                let _ = sock.read(&mut buf).await;
                let _ = sock.write_all(&resp).await;
                let _ = sock.shutdown().await;
            });
        }
    });
    (format!("http://127.0.0.1:{port}/pay?tab=1"), task)
}

#[test]
fn parse_loopback_preview_target_blocks_ssrf_and_allows_loopback() {
    assert!(parse_loopback_preview_target("http://127.0.0.1:3000/pay").is_some());
    assert!(parse_loopback_preview_target("http://localhost:5173/app").is_some());
    assert!(parse_loopback_preview_target("http://[::1]:8080/").is_some());

    // SSRF / LAN / metadata / non-HTTP / credential traps MUST be rejected.
    assert!(parse_loopback_preview_target("http://169.254.169.254/latest/meta-data").is_none());
    assert!(parse_loopback_preview_target("http://10.0.0.5:3000/").is_none());
    assert!(parse_loopback_preview_target("http://192.168.1.1/").is_none());
    assert!(parse_loopback_preview_target("http://0.0.0.0:3000/").is_none());
    assert!(parse_loopback_preview_target("http://example.com:80/").is_none());
    assert!(parse_loopback_preview_target("http://user:pass@127.0.0.1:3000/").is_none());
    assert!(parse_loopback_preview_target("http://127.0.0.1:0/").is_none());
    assert!(parse_loopback_preview_target("file:///etc/passwd").is_none());
}

#[tokio::test]
async fn relay_echoes_request_ids_and_limits_their_utf8_byte_length() {
    let broker = LivePreviewBroker::new();
    for (id, status) in [
        (String::new(), 400),
        ("é".repeat(64), 404),
        ("é".repeat(65), 400),
        (" id\n".to_owned(), 404),
    ] {
        let request = serde_json::from_value(serde_json::json!({
            "requestId": id,
            "method": "GET",
            "path": "/unknown"
        }))
        .unwrap();
        let response = broker.handle_tunneled_request(request).await;
        assert_eq!(response.status, status);
        assert_eq!(serde_json::to_value(response).unwrap()["requestId"], id);
    }
}

#[tokio::test]
async fn grant_redeem_proxy_security_headers_replay_protection_and_revocation() {
    let upstream_resp = concat!(
        "HTTP/1.1 200 OK\r\n",
        "Content-Type: text/html; charset=utf-8\r\n",
        "Cache-Control: public, max-age=99999\r\n",
        "Content-Security-Policy: default-src *\r\n",
        "Set-Cookie: evil=1\r\n",
        "Transfer-Encoding: chunked\r\n",
        "\r\n",
        "16\r\n<h1>Preview Ready</h1>\r\n",
        "0\r\n\r\n"
    )
    .as_bytes()
    .to_vec();
    let (target_url, upstream_task) = spawn_mock_upstream(upstream_resp).await;

    let broker = LivePreviewBroker::new();
    assert!(!broker.has_active_sessions());

    let grant = broker
        .issue_grant(IssuePreviewGrantInput {
            target_url,
            device_id: Some(DeviceId::from_static(PHONE)),
        })
        .expect("valid loopback grant");
    assert!(broker.has_active_sessions());

    // 1. First redeem succeeds via tunneled Relay request and returns 302 + scoped HttpOnly cookie.
    let redeem = broker
        .handle_tunneled_request(PreviewProxyRequest {
            request_id: PreviewRequestId("req-1".to_owned()),
            method: "GET".to_owned(),
            path: grant.redeem_path.expose_secret().to_owned(),
            cookie: None,
            accept: None,
        })
        .await;
    assert_eq!(redeem.status, 302);
    let location = redeem.headers.get("Location").expect("Location header");
    assert!(location.starts_with("/preview/app/"));
    assert!(location.ends_with("/pay?tab=1"));
    let set_cookie = redeem.headers.get("Set-Cookie").expect("Set-Cookie header");
    assert!(set_cookie.contains("HttpOnly; SameSite=Lax; Path=/preview/app/"));
    let cookie_pair = set_cookie.split(';').next().unwrap().to_owned();

    // 2. Replaying the single-use grant fails closed with 403.
    let replay = broker
        .handle_tunneled_request(PreviewProxyRequest {
            request_id: PreviewRequestId("req-2".to_owned()),
            method: "GET".to_owned(),
            path: grant.redeem_path.expose_secret().to_owned(),
            cookie: None,
            accept: None,
        })
        .await;
    assert_eq!(replay.status, 403);

    // 3. Unauthenticated request to /preview/app/* fails closed with 401.
    let unauth = broker
        .handle_tunneled_request(PreviewProxyRequest {
            request_id: PreviewRequestId("req-3".to_owned()),
            method: "GET".to_owned(),
            path: location.clone(),
            cookie: None,
            accept: None,
        })
        .await;
    assert_eq!(unauth.status, 401);

    // 4. Authenticated request proxies chunked body and enforces sandbox CSP & strips upstream overrides.
    let proxied = broker
        .handle_tunneled_request(PreviewProxyRequest {
            request_id: PreviewRequestId("req-4".to_owned()),
            method: "GET".to_owned(),
            path: location.clone(),
            cookie: Some(cookie_pair.clone().into()),
            accept: Some("text/html".to_owned()),
        })
        .await;
    assert_eq!(proxied.status, 200);
    assert_eq!(
        proxied
            .headers
            .get("Content-Security-Policy")
            .map(String::as_str),
        Some(LIVE_PREVIEW_CSP)
    );
    assert_eq!(
        proxied.headers.get("Cache-Control").map(String::as_str),
        Some("no-store")
    );
    assert!(!proxied.headers.contains_key("Set-Cookie"));
    let decoded = BASE64_STANDARD.decode(&proxied.body_base64).unwrap();
    assert_eq!(
        String::from_utf8(decoded).unwrap(),
        "<h1>Preview Ready</h1>"
    );

    // 5. Revoking the device immediately invalidates its active preview session!
    broker.proxy.revoke_device(&DeviceId::from_static(PHONE));
    let after_revoke = broker
        .handle_tunneled_request(PreviewProxyRequest {
            request_id: PreviewRequestId("req-5".to_owned()),
            method: "GET".to_owned(),
            path: location.clone(),
            cookie: Some(cookie_pair.into()),
            accept: None,
        })
        .await;
    assert_eq!(after_revoke.status, 401);
    assert!(!broker.has_active_sessions());

    broker.close().await;
    upstream_task.abort();
}

#[tokio::test]
async fn closing_the_broker_drains_an_incomplete_http_request() {
    let broker = LivePreviewBroker::new();
    let origin = broker.start_isolated_server().await.unwrap();
    let mut client = TcpStream::connect(origin.trim_start_matches("http://"))
        .await
        .unwrap();
    client
        .write_all(b"GET /preview/redeem HTTP/1.1\r\n")
        .await
        .unwrap();
    // A completed request on the same listener confirms acceptance of the first socket.
    let mut probe = TcpStream::connect(origin.trim_start_matches("http://"))
        .await
        .unwrap();
    probe
        .write_all(b"GET / HTTP/1.1\r\nHost: invalid\r\n\r\n")
        .await
        .unwrap();
    let mut reply = Vec::new();
    probe.read_to_end(&mut reply).await.unwrap();
    assert!(reply.starts_with(b"HTTP/1.1 403"));
    broker.close().await;
    let mut byte = [0; 1];
    let result = tokio::time::timeout(Duration::from_secs(1), client.read(&mut byte))
        .await
        .expect("the broker must release the connection before its HTTP deadline");
    assert!(matches!(result, Ok(0) | Err(_)));
}

#[tokio::test]
async fn isolated_loopback_listener_enforces_host_and_clean_teardown() {
    let upstream_resp =
        b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2\r\n\r\nOK".to_vec();
    let (target_url, upstream_task) = spawn_mock_upstream(upstream_resp).await;

    let broker = LivePreviewBroker::new();
    let origin = broker.start_isolated_server().await.unwrap();
    let port: u16 = origin.rsplit(':').next().unwrap().parse().unwrap();

    let grant = broker
        .issue_grant(IssuePreviewGrantInput {
            target_url,
            device_id: None,
        })
        .unwrap();
    assert_eq!(grant.preview_origin.as_deref(), Some(origin.as_str()));

    // Wrong Host header returns 403 wrong_host.
    let mut bad_sock = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    bad_sock
        .write_all(
            format!(
                "GET {} HTTP/1.1\r\nHost: evil.example:{port}\r\nConnection: close\r\n\r\n",
                grant.redeem_path.expose_secret()
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    let mut bad_resp = String::new();
    bad_sock.read_to_string(&mut bad_resp).await.unwrap();
    assert!(bad_resp.starts_with("HTTP/1.1 403"));
    assert!(bad_resp.contains("wrong_host"));

    // Valid Host header redeems the grant with 302.
    let mut ok_sock = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    ok_sock
        .write_all(
            format!(
                "GET {} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n",
                grant.redeem_path.expose_secret()
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    let mut ok_resp = String::new();
    ok_sock.read_to_string(&mut ok_resp).await.unwrap();
    assert!(ok_resp.starts_with("HTTP/1.1 302"));
    assert!(ok_resp.contains("Set-Cookie: sigo_preview_"));

    broker.close().await;
    assert!(broker.isolated_origin().is_none());
    assert!(!broker.has_active_sessions());
    upstream_task.abort();
}

const MINUTE_MS: i64 = 60_000;
const PHONE: &str = "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899";
const OTHER: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

struct OpenSession {
    id: PreviewSessionId,
    location: String,
    cookie: String,
}

async fn open_session(
    broker: &LivePreviewBroker,
    target_url: &str,
    device_id: Option<&DeviceId>,
) -> OpenSession {
    let grant = broker
        .issue_grant(IssuePreviewGrantInput {
            target_url: target_url.to_owned(),
            device_id: device_id.cloned(),
        })
        .expect("valid loopback grant");
    let redeemed = broker
        .proxy
        .process_request("GET", grant.redeem_path.expose_secret(), None, None, 1024)
        .await;
    assert_eq!(redeemed.status, 302);
    let location = redeemed.headers["Location"].clone();
    let id = PreviewSessionId::parse(location.split('/').nth(3).unwrap()).unwrap();
    let cookie = redeemed.headers["Set-Cookie"].clone();
    // The browser must keep the cookie for as long as the broker keeps the session.
    assert!(!cookie.contains("Max-Age") && !cookie.contains("Expires"));
    OpenSession {
        id,
        location,
        cookie: cookie.split(';').next().unwrap().to_owned(),
    }
}

async fn page_status(broker: &LivePreviewBroker, session: &OpenSession) -> u16 {
    broker
        .proxy
        .process_request("GET", &session.location, Some(&session.cookie), None, 1024)
        .await
        .status
}

fn ok_page() -> Vec<u8> {
    b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nOK".to_vec()
}

#[tokio::test]
async fn renewed_session_outlives_fifteen_minutes_and_an_unrenewed_one_does_not() {
    let (target_url, upstream) = spawn_mock_upstream(ok_page()).await;
    let clock = Arc::new(FakeClock::new(UnixMs(1_000_000)));
    let broker = LivePreviewBroker::with_dependencies(None, Arc::<FakeClock>::clone(&clock));
    let renewed = open_session(&broker, &target_url, None).await;
    let left = open_session(&broker, &target_url, None).await;

    clock.set(UnixMs(1_000_000 + 14 * MINUTE_MS));
    assert_eq!(
        broker.proxy.renew(&renewed.id, None).await,
        Some(1_000_000 + 29 * MINUTE_MS)
    );

    clock.set(UnixMs(1_000_000 + 28 * MINUTE_MS));
    assert_eq!(page_status(&broker, &renewed).await, 200);
    assert_eq!(page_status(&broker, &left).await, 401);
    assert_eq!(broker.proxy.renew(&left.id, None).await, None);

    clock.set(UnixMs(1_000_000 + 29 * MINUTE_MS));
    assert_eq!(page_status(&broker, &renewed).await, 401);
    upstream.abort();
}

#[tokio::test]
async fn only_the_caller_that_opened_a_session_can_renew_or_end_it() {
    let (target_url, upstream) = spawn_mock_upstream(ok_page()).await;
    let broker = LivePreviewBroker::new();
    let phone_id = DeviceId::from_static(PHONE);
    let other_id = DeviceId::from_static(OTHER);
    let phone = open_session(&broker, &target_url, Some(&phone_id)).await;
    let local = open_session(&broker, &target_url, None).await;

    for (session, stranger) in [
        (&phone, Some(&other_id)),
        (&phone, None),
        (&local, Some(&phone_id)),
    ] {
        assert_eq!(broker.proxy.renew(&session.id, stranger).await, None);
        broker.proxy.end(&session.id, stranger);
        assert_eq!(page_status(&broker, session).await, 200);
    }
    assert!(
        broker
            .proxy
            .renew(&phone.id, Some(&phone_id))
            .await
            .is_some()
    );

    broker.proxy.end(&phone.id, Some(&phone_id));
    assert_eq!(page_status(&broker, &phone).await, 401);
    assert_eq!(broker.proxy.renew(&phone.id, Some(&phone_id)).await, None);
    assert_eq!(page_status(&broker, &local).await, 200);
    upstream.abort();
}

#[tokio::test]
async fn revoking_a_device_closes_its_inflight_upstream_request() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let target = format!("http://{}/", listener.local_addr().unwrap());
    let state_dir = std::env::temp_dir().join(format!(
        "sigo-preview-active-{}-{}",
        std::process::id(),
        random_hex(4).unwrap()
    ));
    std::fs::create_dir_all(&state_dir).unwrap();
    let access = test_access(&state_dir);
    let phone_id = DeviceId::from_static(PHONE);
    trust_device(&state_dir, &access, &phone_id).await;
    let broker = LivePreviewBroker::with_access(access.clone());
    let phone = open_session(&broker, &target, Some(&phone_id)).await;
    let relay = broker.clone();
    let request = tokio::spawn(async move { page_status(&relay, &phone).await });
    let (mut upstream, _) = listener.accept().await.unwrap();
    let mut buf = [0; 1024];
    assert!(upstream.read(&mut buf).await.unwrap() > 0);
    access.revoke_device(&phone_id).unwrap();
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(1), request)
            .await
            .unwrap()
            .unwrap(),
        401
    );
    assert_eq!(upstream.read(&mut buf).await.unwrap(), 0);
    assert!(!broker.has_active_sessions());
    let _ = std::fs::remove_dir_all(&state_dir);
}

#[tokio::test]
async fn a_device_that_lost_trust_cannot_renew_its_session() {
    let (target_url, upstream) = spawn_mock_upstream(ok_page()).await;
    let state_dir = std::env::temp_dir().join(format!(
        "sigo-live-preview-trust-{}-{}",
        std::process::id(),
        random_hex(4).unwrap()
    ));
    std::fs::create_dir_all(&state_dir).unwrap();
    let access = test_access(&state_dir);
    let phone_id = DeviceId::from_static(PHONE);
    trust_device(&state_dir, &access, &phone_id).await;
    let broker = LivePreviewBroker::with_access(access.clone());
    let phone = open_session(&broker, &target_url, Some(&phone_id)).await;
    assert!(
        broker
            .proxy
            .renew(&phone.id, Some(&phone_id))
            .await
            .is_some()
    );

    access.revoke_device(&phone_id).unwrap();
    assert_eq!(broker.proxy.renew(&phone.id, Some(&phone_id)).await, None);
    assert!(!broker.has_active_sessions());
    upstream.abort();
    let _ = std::fs::remove_dir_all(&state_dir);
}

struct TestEnvironment;

impl sigo_access::EnvironmentPort for TestEnvironment {
    fn environment_id(&self) -> sigo_types::BoxFuture<'_, sigo_types::id::EnvironmentId> {
        Box::pin(async { "env-preview".parse().unwrap() })
    }
    fn environment_name(&self) -> sigo_types::BoxFuture<'_, String> {
        Box::pin(async { "Preview".into() })
    }
    fn active_link(&self) -> sigo_types::BoxFuture<'_, Option<sigo_access::EnvironmentLink>> {
        Box::pin(async { None })
    }
    fn environment_public_key_b64u(&self) -> sigo_types::BoxFuture<'_, Option<String>> {
        Box::pin(async { None })
    }
}

fn test_access(dir: &std::path::Path) -> AccessManager {
    AccessManager::new(sigo_access::Config::new(dir), Arc::new(TestEnvironment))
}

async fn trust_device(dir: &std::path::Path, access: &AccessManager, device: &DeviceId) {
    sigo_access::OfflineAccess::new(sigo_access::Config::new(dir))
        .set_policy(sigo_access::AccessPolicy::Trust)
        .unwrap();
    let ticket = access.issue_add_device_code().await.unwrap().code;
    assert_eq!(
        access.redeem_channel_ticket(device, &ticket, None).await,
        sigo_access::TicketRedemptionOutcome::Trusted
    );
}

#[test]
fn grant_debug_redacts_both_secrets() {
    let grant = IssuedPreviewGrant {
        grant_token: SecretString::new("sentinel-preview-grant".into()),
        redeem_path: SecretString::new("sentinel-preview-path".into()),
        preview_origin: None,
        expires_at: 1,
    };
    assert!(!format!("{grant:?}").contains("sentinel-preview"));
}
