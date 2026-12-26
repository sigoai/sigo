pub mod account;
pub mod cli_sign_in;
pub mod cloud;
pub mod desktop_sign_in;
pub mod documents;
pub mod environment_origin;
pub mod environments;
pub mod error;
pub mod explainer_delivery;
pub mod explainers;
pub mod origin;
pub mod pat;
pub mod push;
pub mod relay;
pub mod runtime_relay;
pub mod signing;
mod sync_contract;
pub mod webhooks;
pub mod workspaces;

use std::pin::Pin;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use reqwest::redirect::Policy;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::{self, handshake::client::Response};
use tokio_tungstenite::{
    Connector, MaybeTlsStream, WebSocketStream, connect_async_tls_with_config,
};
use url::Url;

pub use crate::error::{ServiceError, ServiceResult};
pub use crate::origin::{DEFAULT_SERVICE_ORIGIN, ServiceOrigin};

const DEFAULT_TIMEOUT: Duration = Duration::from_secs(10);
// Stay below common 5s HTTP/1.1 server keep-alive timeouts (e.g., Node/Miniflare defaults, matching
// undici's < 5s idle TTL) so 5s polling loops like RFC 8628 device authorization do not write
// non-idempotent POSTs onto a socket the server is closing at t = 5s.
const DEFAULT_POOL_IDLE_TIMEOUT: Duration = Duration::from_secs(3);

fn rustls_client_config() -> ServiceResult<Arc<rustls::ClientConfig>> {
    static CONFIG: OnceLock<Result<Arc<rustls::ClientConfig>, rustls::Error>> = OnceLock::new();
    let config = CONFIG.get_or_init(|| {
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let mut root_store = rustls::RootCertStore::empty();
        root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let config = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_root_certificates(root_store)
            .with_no_client_auth();
        Ok(Arc::new(config))
    });
    Ok(config.clone()?)
}

type WebSocketConnection = (WebSocketStream<MaybeTlsStream<TcpStream>>, Response);

/// Opens a WebSocket with this crate's TLS roots. The TLS handshake future is boxed because it is
/// larger than the workspace `large_futures` limit and would otherwise be inlined into each caller.
pub(crate) fn connect_websocket(
    request: http::Request<()>,
    disable_nagle: bool,
) -> ServiceResult<
    Pin<Box<impl Future<Output = Result<WebSocketConnection, tungstenite::Error>> + Send>>,
> {
    let connector = Connector::Rustls(rustls_client_config()?);
    Ok(Box::pin(connect_async_tls_with_config(
        request,
        None,
        disable_nagle,
        Some(connector),
    )))
}

/// HTTP and WebSocket client for a single Sigo Service origin.
///
/// All HTTP requests disable automatic redirects and use `rustls` backed by `aws-lc-rs`.
#[derive(Clone)]
pub struct ServiceClient {
    origin: ServiceOrigin,
    http: reqwest::Client,
}

impl std::fmt::Debug for ServiceClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ServiceClient")
            .field("origin", &self.origin)
            .finish_non_exhaustive()
    }
}

impl ServiceClient {
    pub fn new(origin: ServiceOrigin) -> ServiceResult<Self> {
        Self::with_timeout(origin, DEFAULT_TIMEOUT)
    }

    pub fn with_timeout(origin: ServiceOrigin, timeout: Duration) -> ServiceResult<Self> {
        Self::with_timeouts(origin, timeout, DEFAULT_POOL_IDLE_TIMEOUT)
    }

    fn with_timeouts(
        origin: ServiceOrigin,
        timeout: Duration,
        pool_idle_timeout: Duration,
    ) -> ServiceResult<Self> {
        let tls_config = (*rustls_client_config()?).clone();
        let http = reqwest::Client::builder()
            .redirect(Policy::none())
            .timeout(timeout)
            .pool_idle_timeout(pool_idle_timeout)
            .use_preconfigured_tls(tls_config)
            .build()
            .map_err(ServiceError::Http)?;
        Ok(Self { origin, http })
    }

    pub fn origin(&self) -> &ServiceOrigin {
        &self.origin
    }

    pub(crate) fn http(&self) -> &reqwest::Client {
        &self.http
    }

    pub(crate) fn endpoint(&self, path: &str) -> ServiceResult<Url> {
        self.origin.join(path)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use crate::account::DeviceTokenPoll;

    #[tokio::test]
    async fn idle_pool_evicts_before_server_keep_alive_close() {
        assert!(DEFAULT_POOL_IDLE_TIMEOUT < Duration::from_secs(5));

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let accepted = Arc::new(AtomicUsize::new(0));
        let accepted_server = Arc::clone(&accepted);

        let server = tokio::spawn(async move {
            for _ in 0..2 {
                let (mut socket, _) = listener.accept().await.unwrap();
                accepted_server.fetch_add(1, Ordering::SeqCst);
                let mut buf = [0u8; 2048];
                let _ = socket.read(&mut buf).await.unwrap();
                let body = r#"{"error":"authorization_pending"}"#;
                let response = format!(
                    "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n{}",
                    body.len(),
                    body
                );
                socket.write_all(response.as_bytes()).await.unwrap();
                // Simulate a server keep-alive timeout closing the idle socket shortly after the response.
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(80)).await;
                    drop(socket);
                });
            }
        });

        let origin = ServiceOrigin::parse(&format!("http://{addr}")).unwrap();
        let client =
            ServiceClient::with_timeouts(origin, DEFAULT_TIMEOUT, Duration::from_millis(40))
                .unwrap();

        assert!(matches!(
            client.poll_device_token("dev-code").await.unwrap(),
            DeviceTokenPoll::AuthorizationPending
        ));
        // Wait past both client idle eviction (40ms) and server keep-alive close (80ms).
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(matches!(
            client.poll_device_token("dev-code").await.unwrap(),
            DeviceTokenPoll::AuthorizationPending
        ));

        server.await.unwrap();
        assert_eq!(accepted.load(Ordering::SeqCst), 2);
    }
}
