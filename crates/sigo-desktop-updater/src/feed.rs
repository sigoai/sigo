use super::*;

/// Internal typed errors for anonymous feed HTTP/TLS/parsing operations (never exposed raw to UI).
#[derive(Debug, Error)]
pub(super) enum FeedError {
    #[error("TLS configuration error: {0}")]
    Tls(String),
    #[error("HTTP client error: {0}")]
    Http(String),
    #[error("invalid update feed URL: {0}")]
    Url(String),
    #[error("unexpected HTTP status {0}")]
    HttpStatus(u16),
    #[error("update response exceeded size limit")]
    ResponseTooLarge,
    #[error("required update feed file not found: {0}")]
    NotFound(&'static str),
    #[error("invalid UTF-8 signature payload")]
    InvalidUtf8,
    #[error("invalid update JSON payload")]
    InvalidJson,
    #[error(transparent)]
    Release(#[from] sigo_release::ReleaseError),
}

#[derive(Debug, Clone, Error)]
#[error("TLS configuration error: {0}")]
struct TlsInitError(String);

pub(super) fn rustls_client_config() -> Result<rustls::ClientConfig, FeedError> {
    static CONFIG: OnceLock<Result<rustls::ClientConfig, TlsInitError>> = OnceLock::new();
    let config = CONFIG.get_or_init(|| {
        let mut root_store = rustls::RootCertStore::empty();
        root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|err| TlsInitError(err.to_string()))
            .map(|builder| {
                builder
                    .with_root_certificates(root_store)
                    .with_no_client_auth()
            })
    });
    config.clone().map_err(|err| FeedError::Tls(err.0))
}

pub(super) fn build_anonymous_http_client(timeout: Duration) -> Result<reqwest::Client, FeedError> {
    let tls_config = rustls_client_config()?;
    reqwest::Client::builder()
        .redirect(Policy::none())
        .timeout(timeout)
        .use_preconfigured_tls(tls_config)
        .build()
        .map_err(|err| FeedError::Http(err.to_string()))
}

pub(super) async fn fetch_bounded_bytes(
    client: &reqwest::Client,
    url: Url,
    max_bytes: usize,
) -> Result<Option<Vec<u8>>, FeedError> {
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|err| FeedError::Http(err.to_string()))?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(FeedError::HttpStatus(response.status().as_u16()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|err| FeedError::Http(err.to_string()))?
    {
        if body.len().saturating_add(chunk.len()) > max_bytes {
            return Err(FeedError::ResponseTooLarge);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(Some(body))
}

pub(super) async fn fetch_minimum_version(
    client: &reqwest::Client,
    feed_url: &Url,
    public_key: &str,
    options: &DesktopVerifyOptions,
) -> Result<Option<DesktopMinimumVersion>, FeedError> {
    let policy_url = feed_url
        .join("minimum-version.json")
        .map_err(|err| FeedError::Url(err.to_string()))?;
    let Some(bytes) = fetch_bounded_bytes(client, policy_url, MAX_POLICY_BYTES).await? else {
        return Ok(None);
    };
    let envelope: SignedManifestEnvelope =
        serde_json::from_slice(&bytes).map_err(|_| FeedError::InvalidJson)?;
    verify_minimum_version(&envelope, public_key, options)
        .map(Some)
        .map_err(FeedError::Release)
}

pub(super) async fn fetch_signed_nsh_manifest(
    client: &reqwest::Client,
    feed_url: &Url,
    public_key: &str,
    options: &DesktopVerifyOptions,
) -> Result<NshManifest, FeedError> {
    let Some(manifest_bytes) =
        fetch_bounded_bytes(client, feed_url.clone(), MAX_MANIFEST_BYTES).await?
    else {
        return Err(FeedError::NotFound("latest.json"));
    };
    let sig_url = feed_url
        .join("latest.json.sig")
        .map_err(|err| FeedError::Url(err.to_string()))?;
    let Some(sig_bytes) = fetch_bounded_bytes(client, sig_url, MAX_SIGNATURE_BYTES).await? else {
        return Err(FeedError::NotFound("latest.json.sig"));
    };
    let sig_text = std::str::from_utf8(&sig_bytes).map_err(|_| FeedError::InvalidUtf8)?;
    verify_nsh_manifest(&manifest_bytes, sig_text, public_key, options).map_err(FeedError::Release)
}

pub(super) fn parse_feed_url(raw: &str, allow_loopback_http: bool) -> Result<Url, FeedError> {
    let url = Url::parse(raw.trim()).map_err(|err| FeedError::Url(err.to_string()))?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(FeedError::Url(
            "update URL must not carry credentials".to_owned(),
        ));
    }
    if url.scheme() == "https" {
        return Ok(url);
    }
    if allow_loopback_http
        && url.scheme() == "http"
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
    {
        return Ok(url);
    }
    Err(FeedError::Url("update URL must use https".to_owned()))
}

pub(super) fn resolve_relative_url(base: &Url, target: &str) -> Result<Url, FeedError> {
    base.join(target)
        .map_err(|err| FeedError::Url(err.to_string()))
}
