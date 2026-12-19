//! Self-hosted Service origin persistence (`service-origin.json`, `0o600`) and `/.well-known/sigo`
//! probe validation for Desktop (`DP-047`, Decision 0080, ADR-0002).

use std::fs::{self, OpenOptions};
use std::io::Write as _;
#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sigo_service_client::ServiceOrigin;
use sigo_service_client::account::{
    AccountProvider, SERVICE_METADATA_PATH, SERVICE_METADATA_VERSION,
};
use thiserror::Error;
use url::Url;

/// Persisted custom Service override filename inside the Desktop data directory (`DP-047`).
pub const SERVICE_ORIGIN_FILENAME: &str = "service-origin.json";

const PROBE_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredServiceOrigin {
    service: String,
}

/// Validated metadata returned when probing a self-hosted Sigo Service (`/.well-known/sigo`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbedSelfHostService {
    pub origin: ServiceOrigin,
    pub relay_origin: ServiceOrigin,
    pub providers: Vec<AccountProvider>,
}

/// Typed failure reasons mapped to canonical Desktop self-host alert copy (`DP-047`).
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum SelfHostProbeError {
    #[error("Server address must start with https:// and have no path.")]
    InvalidAddress,
    #[error("Could not reach this address. Check the URL and your network.")]
    Unreachable,
    #[error("This address is not a Sigo service.")]
    NotSigo,
    #[error("This server is newer than this app. Update Sigo and try again.")]
    UnsupportedVersion,
    #[error(
        "This server declares its address as {declared_host}, which doesn't match the URL entered. Check its SIGO_SERVICE_ORIGIN."
    )]
    OriginMismatch { declared_host: String },
    #[error("This server has no sign-in providers configured.")]
    NoProviders,
}

/// Resolves the `service-origin.json` path inside the Desktop data directory.
#[must_use]
pub fn resolve_service_origin_file(data_dir: &Path) -> PathBuf {
    data_dir.join(SERVICE_ORIGIN_FILENAME)
}

/// Reads a persisted self-hosted Service origin override from disk; returns `None` when missing,
/// unreadable, corrupt, or invalid.
#[must_use]
pub fn read_service_override(path: &Path) -> Option<ServiceOrigin> {
    let raw = fs::read_to_string(path).ok()?;
    let parsed: StoredServiceOrigin = serde_json::from_str(&raw).ok()?;
    ServiceOrigin::parse(&parsed.service).ok()
}

/// Persists a validated self-hosted Service origin atomically with `0o600` permissions on Unix.
pub fn write_service_override(path: &Path, origin: &ServiceOrigin) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    let body = serde_json::to_vec(&StoredServiceOrigin {
        service: origin.as_str().to_owned(),
    })
    .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;

    let mut opts = OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    opts.mode(0o600);
    let mut file = opts.open(&tmp)?;
    #[cfg(unix)]
    file.set_permissions(fs::Permissions::from_mode(0o600))?;
    file.write_all(&body)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&tmp, path)
}

/// Removes `service-origin.json` so Desktop falls back to the official Service origin.
pub fn clear_service_override(path: &Path) -> std::io::Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

/// Validates a user-entered address and probes `GET /.well-known/sigo` without following redirects.
pub async fn probe_self_hosted_service(
    raw_address: &str,
) -> Result<ProbedSelfHostService, SelfHostProbeError> {
    let origin =
        ServiceOrigin::parse(raw_address).map_err(|_| SelfHostProbeError::InvalidAddress)?;

    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(PROBE_TIMEOUT)
        .build()
        .map_err(|_| SelfHostProbeError::Unreachable)?;

    let url = origin
        .join(SERVICE_METADATA_PATH)
        .map_err(|_| SelfHostProbeError::InvalidAddress)?;

    let response = client
        .get(url)
        .send()
        .await
        .map_err(|_| SelfHostProbeError::Unreachable)?;

    if response.status().is_redirection() {
        return Err(SelfHostProbeError::Unreachable);
    }
    if !response.status().is_success() {
        return Err(SelfHostProbeError::NotSigo);
    }

    let body: serde_json::Value = response
        .json()
        .await
        .map_err(|_| SelfHostProbeError::NotSigo)?;

    validate_service_metadata_json(&origin, &body)
}

/// Pure validator for `/.well-known/sigo` JSON matching `checkServiceMetadata` (`service-metadata.ts`).
pub fn validate_service_metadata_json(
    expected_origin: &ServiceOrigin,
    body: &serde_json::Value,
) -> Result<ProbedSelfHostService, SelfHostProbeError> {
    let Some(obj) = body.as_object() else {
        return Err(SelfHostProbeError::NotSigo);
    };
    if obj.get("service").and_then(serde_json::Value::as_str) != Some("sigo") {
        return Err(SelfHostProbeError::NotSigo);
    }
    let Some(version) = obj.get("version").and_then(serde_json::Value::as_u64) else {
        return Err(SelfHostProbeError::NotSigo);
    };
    if version != u64::from(SERVICE_METADATA_VERSION) {
        return Err(SelfHostProbeError::UnsupportedVersion);
    }

    let Some(jwks_raw) = obj.get("jwks").and_then(serde_json::Value::as_str) else {
        return Err(SelfHostProbeError::NotSigo);
    };
    let jwks_url = Url::parse(jwks_raw).map_err(|_| SelfHostProbeError::NotSigo)?;
    let declared_origin = jwks_url.origin().ascii_serialization();
    if declared_origin != expected_origin.as_str() {
        let declared_host = match (jwks_url.host_str(), jwks_url.port()) {
            (Some(host), Some(port)) => format!("{host}:{port}"),
            (Some(host), None) => host.to_owned(),
            (None, _) => declared_origin,
        };
        return Err(SelfHostProbeError::OriginMismatch { declared_host });
    }

    let Some(relay_raw) = obj.get("relay").and_then(serde_json::Value::as_str) else {
        return Err(SelfHostProbeError::NotSigo);
    };
    let relay_origin = ServiceOrigin::parse(relay_raw).map_err(|_| SelfHostProbeError::NotSigo)?;
    if relay_origin.as_str() != relay_raw {
        return Err(SelfHostProbeError::NotSigo);
    }

    let Some(providers_val) = obj.get("providers").and_then(serde_json::Value::as_array) else {
        return Err(SelfHostProbeError::NotSigo);
    };
    let mut providers = Vec::with_capacity(providers_val.len());
    for entry in providers_val {
        let provider: AccountProvider =
            serde_json::from_value(entry.clone()).map_err(|_| SelfHostProbeError::NotSigo)?;
        providers.push(provider);
    }
    if providers.is_empty() {
        return Err(SelfHostProbeError::NoProviders);
    }

    Ok(ProbedSelfHostService {
        origin: expected_origin.clone(),
        relay_origin,
        providers,
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn validates_metadata_errors_and_success() {
        let origin = ServiceOrigin::parse("http://127.0.0.1:8787").unwrap();

        assert_eq!(
            validate_service_metadata_json(&origin, &json!({ "ok": true })).unwrap_err(),
            SelfHostProbeError::NotSigo
        );

        let mismatch = validate_service_metadata_json(
            &origin,
            &json!({
                "service": "sigo",
                "version": 2,
                "providers": ["github"],
                "jwks": "https://relay.example.com/api/auth/jwks",
                "relay": "https://relay.example.com"
            }),
        )
        .unwrap_err();
        assert_eq!(
            mismatch.to_string(),
            "This server declares its address as relay.example.com, which doesn't match the URL entered. Check its SIGO_SERVICE_ORIGIN."
        );

        let no_providers = validate_service_metadata_json(
            &origin,
            &json!({
                "service": "sigo",
                "version": 2,
                "providers": [],
                "jwks": "http://127.0.0.1:8787/api/auth/jwks",
                "relay": "http://127.0.0.1:8788"
            }),
        )
        .unwrap_err();
        assert_eq!(
            no_providers.to_string(),
            "This server has no sign-in providers configured."
        );

        let ok = validate_service_metadata_json(
            &origin,
            &json!({
                "service": "sigo",
                "version": 2,
                "providers": ["github"],
                "jwks": "http://127.0.0.1:8787/api/auth/jwks",
                "relay": "http://127.0.0.1:8788"
            }),
        )
        .unwrap();
        assert_eq!(ok.origin.as_str(), "http://127.0.0.1:8787");
        assert_eq!(ok.relay_origin.as_str(), "http://127.0.0.1:8788");
        assert_eq!(ok.providers, vec![AccountProvider::Github]);
    }

    #[test]
    fn persists_and_clears_service_origin_override_with_0600_mode() {
        let dir = std::env::temp_dir().join(format!("sigo-self-host-{}", uuid::Uuid::new_v4()));
        let file = resolve_service_origin_file(&dir);
        let origin = ServiceOrigin::parse("http://127.0.0.1:9999").unwrap();

        assert!(read_service_override(&file).is_none());
        write_service_override(&file, &origin).unwrap();
        assert_eq!(read_service_override(&file), Some(origin));

        #[cfg(unix)]
        {
            let mode = fs::metadata(&file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        clear_service_override(&file).unwrap();
        assert!(read_service_override(&file).is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}
