//! What the signed update feed says, and the archive it names. Requests are anonymous.

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use reqwest::redirect::Policy;
use sha2::{Digest as _, Sha256};
use sigo_release::{
    DesktopVerifyOptions, NshManifest, SemVer, SignedManifestEnvelope, verify_minimum_version,
    verify_nsh_manifest,
};
use sigo_types::hex_lower;
use thiserror::Error;
use tokio::io::AsyncWriteExt as _;
use url::Url;

use super::UpdaterConfig;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// For each read, so that a slow connection finishes and a dead one does not hang.
const READ_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_POLICY_BYTES: usize = 32 * 1024;
const MAX_MANIFEST_BYTES: usize = 64 * 1024;
const MAX_SIGNATURE_BYTES: usize = 512;
const MAX_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;

/// The lowest version that may still run, while the running one is older.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct RequiredVersion {
    pub(super) version: String,
    pub(super) download_url: String,
    pub(super) release_notes_url: String,
}

/// A newer version.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Release {
    pub(super) version: String,
    pub(super) notes_url: String,
    /// Where the user gets it by hand.
    pub(super) download_url: String,
    /// `None` when the feed names only a page.
    pub(super) archive: Option<Archive>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Archive {
    url: Url,
    sha256: String,
    size: Option<u64>,
}

/// Why the feed or an archive could not be used. For the log only: the UI never shows it.
#[derive(Debug, Error)]
pub(super) enum FeedError {
    #[error("this build has no key to verify updates with")]
    NoPublicKey,
    #[error("TLS configuration error: {0}")]
    Tls(#[from] rustls::Error),
    #[error("HTTP client error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("invalid update URL: {0}")]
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
    #[error("the archive is not the one that the feed signed")]
    ArchiveMismatch,
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

/// What one check learned. A required version counts even when the manifest does not load.
pub(super) struct FeedAnswer {
    pub(super) required: Option<RequiredVersion>,
    pub(super) release: Result<Option<Release>, FeedError>,
}

/// The signed files of one update channel.
pub(super) struct Feed {
    client: reqwest::Client,
    url: Url,
    public_key: String,
    current: SemVer,
    options: DesktopVerifyOptions,
}

impl Feed {
    pub(super) fn new(config: &UpdaterConfig) -> Result<Self, FeedError> {
        Ok(Self {
            client: anonymous_client()?,
            url: parse_url(&config.feed_url, config.allow_loopback_http)?,
            public_key: config
                .public_key
                .clone()
                .filter(|key| !key.trim().is_empty())
                .ok_or(FeedError::NoPublicKey)?,
            current: SemVer::parse(&config.current_version)
                .map_err(sigo_release::ReleaseError::from)?,
            options: DesktopVerifyOptions {
                now_unix_secs: None,
                allow_loopback_http: config.allow_loopback_http,
            },
        })
    }

    pub(super) async fn check(&self) -> Result<FeedAnswer, FeedError> {
        Ok(FeedAnswer {
            required: self.required_version().await?,
            release: self.newer_release().await,
        })
    }

    /// Reads the signed `minimum-version.json` beside the manifest.
    async fn required_version(&self) -> Result<Option<RequiredVersion>, FeedError> {
        let url = join(&self.url, "minimum-version.json")?;
        let Some(bytes) = self.fetch(url, MAX_POLICY_BYTES).await? else {
            return Ok(None);
        };
        let envelope: SignedManifestEnvelope =
            serde_json::from_slice(&bytes).map_err(|_| FeedError::InvalidJson)?;
        let policy = verify_minimum_version(&envelope, &self.public_key, &self.options)?;
        let minimum =
            SemVer::parse(&policy.minimum_version).map_err(sigo_release::ReleaseError::from)?;
        Ok((minimum > self.current).then(|| RequiredVersion {
            version: policy.minimum_version,
            release_notes_url: policy
                .release_notes_url
                .unwrap_or_else(|| policy.download_url.clone()),
            download_url: policy.download_url,
        }))
    }

    /// The version the signed `latest.json` offers this Mac, if it is newer. A paused rollout
    /// offers none.
    async fn newer_release(&self) -> Result<Option<Release>, FeedError> {
        let manifest = self.manifest().await?;
        let version = SemVer::parse(&manifest.version).map_err(sigo_release::ReleaseError::from)?;
        let Some(asset) = manifest
            .macos_arm64_asset()
            .filter(|_| version > self.current)
        else {
            return Ok(None);
        };
        let url = join(&self.url, &asset.url)?;
        let notes_url = manifest.release_notes_url.clone().unwrap_or_else(|| {
            format!(
                "https://github.com/sigoai/sigo/releases/tag/desktop-v{}",
                manifest.version
            )
        });
        let archive = asset.sha256.clone().map(|sha256| Archive {
            url: url.clone(),
            sha256,
            size: asset.size,
        });
        Ok(Some(Release {
            download_url: if archive.is_some() {
                notes_url.clone()
            } else {
                url.to_string()
            },
            version: manifest.version,
            notes_url,
            archive,
        }))
    }

    async fn manifest(&self) -> Result<NshManifest, FeedError> {
        let bytes = self
            .fetch(self.url.clone(), MAX_MANIFEST_BYTES)
            .await?
            .ok_or(FeedError::NotFound("latest.json"))?;
        let signature = self
            .fetch(join(&self.url, "latest.json.sig")?, MAX_SIGNATURE_BYTES)
            .await?
            .ok_or(FeedError::NotFound("latest.json.sig"))?;
        let signature = std::str::from_utf8(&signature).map_err(|_| FeedError::InvalidUtf8)?;
        Ok(verify_nsh_manifest(
            &bytes,
            signature,
            &self.public_key,
            &self.options,
        )?)
    }

    async fn fetch(&self, url: Url, max_bytes: usize) -> Result<Option<Vec<u8>>, FeedError> {
        let mut response = self.client.get(url).send().await?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !response.status().is_success() {
            return Err(FeedError::HttpStatus(response.status().as_u16()));
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            if body.len().saturating_add(chunk.len()) > max_bytes {
                return Err(FeedError::ResponseTooLarge);
            }
            body.extend_from_slice(&chunk);
        }
        Ok(Some(body))
    }

    /// Downloads `archive` into `dir` and checks its size and SHA-256. `on_percent` hears each
    /// whole percent once.
    pub(super) async fn download(
        &self,
        archive: &Archive,
        dir: &Path,
        mut on_percent: impl FnMut(u32),
    ) -> Result<PathBuf, FeedError> {
        let url = parse_url(archive.url.as_str(), self.options.allow_loopback_http)?;
        let mut response = self.client.get(url).send().await?;
        if !response.status().is_success() {
            return Err(FeedError::HttpStatus(response.status().as_u16()));
        }
        tokio::fs::create_dir_all(dir).await?;
        let path = dir.join("update.tar.gz");
        let mut options = tokio::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        options.mode(0o600);
        let mut file = options.open(&path).await?;
        let total = archive.size.or_else(|| response.content_length());
        let limit = archive.size.unwrap_or(MAX_ARCHIVE_BYTES);
        let mut hasher = Sha256::new();
        let mut received: u64 = 0;
        let mut shown = 0;
        while let Some(chunk) = response.chunk().await? {
            received = received.saturating_add(chunk.len() as u64);
            if received > limit.min(MAX_ARCHIVE_BYTES) {
                return Err(FeedError::ResponseTooLarge);
            }
            hasher.update(&chunk);
            file.write_all(&chunk).await?;
            let percent = total
                .and_then(|total| received.saturating_mul(100).checked_div(total))
                .and_then(|percent| u32::try_from(percent.min(100)).ok())
                .unwrap_or(0);
            if percent > shown {
                shown = percent;
                on_percent(percent);
            }
        }
        file.flush().await?;
        let complete = archive.size.is_none_or(|size| size == received);
        if !complete || !hex_lower(&hasher.finalize()).eq_ignore_ascii_case(&archive.sha256) {
            return Err(FeedError::ArchiveMismatch);
        }
        Ok(path)
    }
}

fn anonymous_client() -> Result<reqwest::Client, FeedError> {
    Ok(reqwest::Client::builder()
        .redirect(Policy::none())
        .connect_timeout(CONNECT_TIMEOUT)
        .read_timeout(READ_TIMEOUT)
        .use_preconfigured_tls(rustls_client_config()?)
        .build()?)
}

fn rustls_client_config() -> Result<rustls::ClientConfig, FeedError> {
    static CONFIG: OnceLock<Result<rustls::ClientConfig, rustls::Error>> = OnceLock::new();
    CONFIG
        .get_or_init(|| {
            let mut root_store = rustls::RootCertStore::empty();
            root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
            rustls::ClientConfig::builder_with_provider(provider)
                .with_safe_default_protocol_versions()
                .map(|builder| {
                    builder
                        .with_root_certificates(root_store)
                        .with_no_client_auth()
                })
        })
        .clone()
        .map_err(FeedError::Tls)
}

fn parse_url(raw: &str, allow_loopback_http: bool) -> Result<Url, FeedError> {
    let url = Url::parse(raw.trim()).map_err(|err| FeedError::Url(err.to_string()))?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(FeedError::Url(
            "update URL must not carry credentials".to_owned(),
        ));
    }
    let loopback = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    if url.scheme() == "https" || (allow_loopback_http && url.scheme() == "http" && loopback) {
        return Ok(url);
    }
    Err(FeedError::Url("update URL must use https".to_owned()))
}

fn join(base: &Url, target: &str) -> Result<Url, FeedError> {
    base.join(target)
        .map_err(|err| FeedError::Url(err.to_string()))
}
