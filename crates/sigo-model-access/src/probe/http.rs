//! Shared TLS-configured HTTP client for Model Access provider probes and Runtime calls.

use std::fs;
use std::sync::{Arc, OnceLock};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use reqwest::redirect::Policy;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::client::{VerifierBuilderError, WebPkiServerVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, Error as TlsError, SignatureScheme};
use thiserror::Error;

fn parse_pem_certificates(pem: &str) -> Vec<CertificateDer<'static>> {
    const BEGIN: &str = "-----BEGIN CERTIFICATE-----";
    const END: &str = "-----END CERTIFICATE-----";
    let mut certs = Vec::new();
    let mut rest = pem;
    while let Some(start) = rest.find(BEGIN) {
        let after = &rest[start + BEGIN.len()..];
        let Some(end) = after.find(END) else {
            break;
        };
        let b64: String = after[..end]
            .chars()
            .filter(|c| !c.is_ascii_whitespace())
            .collect();
        if let Ok(der) = STANDARD.decode(b64.as_bytes()) {
            certs.push(CertificateDer::from(der));
        }
        rest = &after[end + END.len()..];
    }
    certs
}

#[derive(Debug)]
struct ExtraCaCertVerifier {
    inner: Arc<WebPkiServerVerifier>,
    pinned_certs: Vec<CertificateDer<'static>>,
}

impl ServerCertVerifier for ExtraCaCertVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, TlsError> {
        match self.inner.verify_server_cert(
            end_entity,
            intermediates,
            server_name,
            ocsp_response,
            now,
        ) {
            Ok(verified) => Ok(verified),
            Err(err) => {
                // Match Node.js `NODE_EXTRA_CA_CERTS`: accept an exact byte-for-byte pinned
                // self-signed certificate explicitly supplied via `NODE_EXTRA_CA_CERTS` even when
                // OpenSSL marked `basicConstraints: CA:TRUE` (which webpki rejects as CaUsedAsEndEntity).
                if self
                    .pinned_certs
                    .iter()
                    .any(|pinned| pinned.as_ref() == end_entity.as_ref())
                {
                    Ok(ServerCertVerified::assertion())
                } else {
                    Err(err)
                }
            }
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        self.inner.verify_tls12_signature(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        self.inner.verify_tls13_signature(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.inner.supported_verify_schemes()
    }
}

/// Failure while building the shared model-access HTTP client. Every later call returns it again.
#[derive(Debug, Error)]
pub(crate) enum HttpClientError {
    #[error("failed to configure model access TLS: {0}")]
    Tls(#[from] TlsError),
    #[error("failed to build the model access certificate verifier: {0}")]
    Verifier(#[from] VerifierBuilderError),
    #[error("failed to build the model access HTTP client: {0}")]
    Client(#[from] reqwest::Error),
}

/// Returns the shared client. A build failure is logged once and reported to every caller.
pub(crate) fn build_http_client() -> Result<reqwest::Client, &'static HttpClientError> {
    static CLIENT: OnceLock<Result<reqwest::Client, HttpClientError>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            create_http_client()
                .inspect_err(|err| tracing::error!(%err, "Model access HTTP client is unavailable"))
        })
        .as_ref()
        .cloned()
}

fn create_http_client() -> Result<reqwest::Client, HttpClientError> {
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let mut root_store = rustls::RootCertStore::empty();
    root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());

    let mut extra_certs = Vec::new();
    if let Ok(extra_ca_path) = std::env::var("NODE_EXTRA_CA_CERTS")
        && !extra_ca_path.trim().is_empty()
        && let Ok(pem) = fs::read_to_string(extra_ca_path.trim())
    {
        for cert in parse_pem_certificates(&pem) {
            let _ = root_store.add(cert.clone());
            extra_certs.push(cert);
        }
    }

    let tls_config = if extra_certs.is_empty() {
        rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_root_certificates(root_store)
            .with_no_client_auth()
    } else {
        let inner = WebPkiServerVerifier::builder_with_provider(
            Arc::new(root_store),
            Arc::clone(&provider),
        )
        .build()?;
        let verifier = Arc::new(ExtraCaCertVerifier {
            inner,
            pinned_certs: extra_certs,
        });
        rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .dangerous()
            .with_custom_certificate_verifier(verifier)
            .with_no_client_auth()
    };

    Ok(reqwest::Client::builder()
        .redirect(Policy::none())
        .use_preconfigured_tls(tls_config)
        .build()?)
}
