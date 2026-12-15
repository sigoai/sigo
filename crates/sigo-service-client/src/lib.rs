pub mod account;
pub mod cloud;
pub mod documents;
pub mod environments;
pub mod error;
pub mod origin;
pub mod pat;
pub mod push;
pub mod relay;
pub mod signing;
pub mod webhooks;
pub mod workspaces;

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use reqwest::redirect::Policy;
use url::Url;

pub use crate::error::{ServiceError, ServiceResult};
pub use crate::origin::{DEFAULT_SERVICE_ORIGIN, ServiceOrigin};

const DEFAULT_TIMEOUT: Duration = Duration::from_secs(10);

fn rustls_client_config() -> Arc<rustls::ClientConfig> {
    static CONFIG: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
    Arc::clone(CONFIG.get_or_init(|| {
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let mut root_store = rustls::RootCertStore::empty();
        root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let config = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .expect("valid default TLS protocol versions")
            .with_root_certificates(root_store)
            .with_no_client_auth();
        Arc::new(config)
    }))
}

pub(crate) fn ws_tls_connector() -> tokio_tungstenite::Connector {
    tokio_tungstenite::Connector::Rustls(rustls_client_config())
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
            .finish()
    }
}

impl ServiceClient {
    pub fn new(origin: ServiceOrigin) -> ServiceResult<Self> {
        Self::with_timeout(origin, DEFAULT_TIMEOUT)
    }

    pub fn with_timeout(origin: ServiceOrigin, timeout: Duration) -> ServiceResult<Self> {
        let tls_config = (*rustls_client_config()).clone();
        let http = reqwest::Client::builder()
            .redirect(Policy::none())
            .timeout(timeout)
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
