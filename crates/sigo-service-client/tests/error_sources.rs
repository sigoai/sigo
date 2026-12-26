use std::error::Error;
use std::time::Duration;

use sigo_service_client::relay::RelayDataChannel;
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::error::{ErrorKind, IntoDomainError};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::{self, protocol::Role};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

fn assert_projection(error: ServiceError, kind: ErrorKind, code: &str, message: &str) {
    assert_eq!(error.to_string(), message);
    let domain = error.into_domain_error();
    assert_eq!(
        (domain.kind, domain.code.as_ref(), domain.message.as_str()),
        (kind, code, message)
    );
}

#[test]
fn malformed_origin_keeps_url_source_and_request_projection() {
    let error = ServiceOrigin::parse("not a URL").unwrap_err();
    assert!(error.source().unwrap().is::<url::ParseError>());
    assert_projection(
        error,
        ErrorKind::InvalidArgument,
        "service_request_invalid",
        "invalid service origin: parse failed: relative URL without a base",
    );
}

async fn malformed_discovery_response(body: &'static [u8]) -> ServiceError {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin =
        ServiceOrigin::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut request = [0; 1024];
        assert!(socket.read(&mut request).await.unwrap() > 0);
        socket.write_all(body).await.unwrap();
    });
    let error = ServiceClient::new(origin)
        .unwrap()
        .discover()
        .await
        .unwrap_err();
    server.await.unwrap();
    error
}

#[tokio::test]
async fn malformed_json_and_interrupted_body_keep_distinct_http_sources() {
    let error =
        malformed_discovery_response(b"HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\n{").await;
    assert!(matches!(error, ServiceError::ResponseDecode(_)));
    let source = error
        .source()
        .unwrap()
        .downcast_ref::<reqwest::Error>()
        .unwrap();
    assert!(source.is_decode());
    assert!(source.source().unwrap().is::<serde_json::Error>());
    assert_projection(
        error,
        ErrorKind::Internal,
        "service_response_invalid",
        "invalid response payload: error decoding response body",
    );

    let error =
        malformed_discovery_response(b"HTTP/1.1 200 OK\r\nContent-Length: 20\r\n\r\n{").await;
    assert!(matches!(error, ServiceError::ResponseRead(_)));
    let source = error
        .source()
        .unwrap()
        .downcast_ref::<reqwest::Error>()
        .unwrap();
    assert!(!source.source().unwrap().is::<serde_json::Error>());
    assert_projection(
        error,
        ErrorKind::Internal,
        "service_response_invalid",
        "invalid response payload: error decoding response body",
    );
}

#[tokio::test]
async fn websocket_handshake_preserves_source_and_status() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin =
        ServiceOrigin::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut request = [0; 1024];
        assert!(socket.read(&mut request).await.unwrap() > 0);
        socket
            .write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n")
            .await
            .unwrap();
    });
    let error = RelayDataChannel::connect_client(
        &origin,
        &"test".parse().unwrap(),
        "test",
        "https://example.org",
    )
    .await
    .err()
    .unwrap();
    server.await.unwrap();
    assert!(error.source().unwrap().is::<tungstenite::Error>());
    assert_eq!(
        format!("{error:?}"),
        "WebSocket error: HTTP error: 503 Service Unavailable"
    );
    assert_projection(
        error,
        ErrorKind::Unavailable,
        "service_unavailable",
        "WebSocket error: HTTP error: 503 Service Unavailable",
    );
}

#[test]
fn invalid_private_key_keeps_source_with_a_fixed_public_message() {
    let error =
        sigo_service_client::signing::EnvironmentSigner::from_pkcs8(b"bad key").unwrap_err();
    assert!(
        error
            .source()
            .unwrap()
            .is::<aws_lc_rs::error::KeyRejected>()
    );
    assert_projection(
        error,
        ErrorKind::Internal,
        "internal_error",
        "cryptographic error: invalid P-256 PKCS#8 private key",
    );
}

async fn unpaired_channel() -> (RelayDataChannel, TcpStream) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tcp = TcpStream::connect(listener.local_addr().unwrap())
        .await
        .unwrap();
    let (peer, _) = listener.accept().await.unwrap();
    let stream =
        WebSocketStream::from_raw_socket(MaybeTlsStream::Plain(tcp), Role::Client, None).await;
    (RelayDataChannel::from_stream(stream), peer)
}

#[tokio::test]
async fn relay_pairing_timeout_preserves_the_source_and_stops_the_pump() {
    let (mut channel, _peer) = unpaired_channel().await;
    let error = channel
        .wait_paired(Some(Duration::from_millis(10)))
        .await
        .unwrap_err();
    assert!(error.source().unwrap().is::<tokio::time::error::Elapsed>());
    assert_projection(
        error,
        ErrorKind::Unavailable,
        "service_unavailable",
        "WebSocket error: relay pairing timed out",
    );

    let (sender, mut receiver, _) = channel.split();
    assert!(
        tokio::time::timeout(Duration::from_secs(2), receiver.recv())
            .await
            .unwrap()
            .is_none()
    );
    let error = sender.send(vec![1, 2, 3]).await.unwrap_err();
    assert!(
        error
            .source()
            .unwrap()
            .is::<tokio::sync::mpsc::error::SendError<()>>()
    );
    assert_projection(
        error,
        ErrorKind::Unavailable,
        "service_unavailable",
        "WebSocket error: relay data channel closed",
    );
}

#[tokio::test]
async fn relay_pairing_keeps_the_transport_failure_across_waiters() {
    let (mut channel, peer) = unpaired_channel().await;
    drop(peer);
    for _ in 0..2 {
        let error = channel
            .wait_paired(Some(Duration::from_secs(2)))
            .await
            .unwrap_err();
        let source = error
            .source()
            .unwrap()
            .downcast_ref::<std::sync::Arc<tungstenite::Error>>()
            .unwrap();
        assert!(matches!(source.as_ref(), tungstenite::Error::Protocol(_)));
        assert_projection(
            error,
            ErrorKind::Unavailable,
            "service_unavailable",
            "WebSocket error: WebSocket protocol error: Connection reset without closing handshake",
        );
    }
}
