//! HTTP transport helpers for Expo Push, Service push gateway (`Sigo-Environment` signed),
//! and official push-credential gateway routes (ADR-0007, SIGO-83, SIGO-862).
//!
//! Reuses `sigo-service-client`'s `reqwest` + `rustls` (`aws-lc-rs`) stack with redirects disabled
//! so `sigo-daemon` never pulls a second HTTP/TLS implementation.

use sigo_types::BoxFuture;
use sigo_types::id::EnvironmentId;
use std::time::Duration;

pub use reqwest::Method as HttpMethod;
use reqwest::Method;
use reqwest::redirect::Policy;
use serde_json::Value;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::time::{Clock, SystemClock};
use thiserror::Error;
use url::Url;

use crate::error::{ServiceError, ServiceResult};
use crate::rustls_client_config;
use crate::signing::{EnvironmentSigner, format_environment_auth_header};

/// Default direct Expo Push API origin.
pub const DEFAULT_EXPO_ORIGIN: &str = "https://exp.host";

/// Push gateway URL prefix on Sigo Service.
pub(crate) const PUSH_GATEWAY_PREFIX: &str = "/v1/push/environments/";

/// Push credential route prefix on the official gateway.
pub(crate) const PUSH_CREDENTIAL_PATH: &str = "/v1/push/credential";

const PUSH_HTTP_TIMEOUT: Duration = Duration::from_secs(5);

const KNOWN_GATEWAY_ERRORS: &[&str] = &[
    "invalid_request",
    "invalid_signature",
    "invalid_credential",
    "device_not_registered",
    "development_build_required",
    "duplicate",
    "provider_unavailable",
    "rate_limited",
];

/// Failure before a push provider or gateway returned a usable reply.
#[derive(Debug, Error)]
pub enum PushError {
    #[error("Invalid Expo Push origin.")]
    InvalidExpoOrigin,

    #[error("Invalid Expo Push origin.")]
    ExpoOriginParse(#[source] url::ParseError),

    #[error("Invalid push gateway origin.")]
    InvalidGatewayOrigin,

    #[error("Invalid push gateway origin.")]
    GatewayOriginParse(#[source] url::ParseError),

    #[error("{0}")]
    InvalidUrl(#[from] url::ParseError),

    #[error("{0}")]
    Http(#[from] reqwest::Error),

    #[error("Expo Push request failed ({0})")]
    ExpoStatus(reqwest::StatusCode),

    #[error("{0}")]
    Signing(#[from] ServiceError),
}

impl IntoDomainError for PushError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = match self {
            Self::Signing(err) => return err.into_domain_error(),
            Self::InvalidExpoOrigin
            | Self::ExpoOriginParse(_)
            | Self::InvalidGatewayOrigin
            | Self::GatewayOriginParse(_)
            | Self::InvalidUrl(_) => (ErrorKind::InvalidArgument, codes::PUSH_ORIGIN_INVALID),
            Self::Http(_) | Self::ExpoStatus(_) => {
                (ErrorKind::Unavailable, codes::PUSH_PROVIDER_UNAVAILABLE)
            }
        };
        DomainError::new(kind, code, self.to_string())
    }
}

/// Outcome of a Service or credentialed push gateway request.
#[derive(Debug, Clone, PartialEq)]
pub enum GatewayHttpReply {
    Ok(Value),
    /// Service lacks push gateway routes (plain 404 without structured gateway error JSON).
    Unsupported,
    Error {
        status: u16,
        error: Option<String>,
    },
}

/// Validates an Expo Push origin: accepts only `https://exp.host` or `http://127.0.0.1[:port]`.
pub fn validate_expo_origin(raw: &str) -> Result<Url, PushError> {
    let url = Url::parse(raw).map_err(PushError::ExpoOriginParse)?;
    let origin = url.origin().ascii_serialization();
    let is_official = origin == DEFAULT_EXPO_ORIGIN;
    let is_loopback = url.scheme() == "http" && url.host_str() == Some("127.0.0.1");
    if (!is_official && !is_loopback) || !url.username().is_empty() || url.password().is_some() {
        return Err(PushError::InvalidExpoOrigin);
    }
    Url::parse(&origin).map_err(PushError::ExpoOriginParse)
}

/// Validates a gateway origin attached to a push credential: exact `https://...` or
/// `http://127.0.0.1[:port]` origin serialization (max 256 bytes, no path/query/userinfo).
pub fn validate_gateway_origin(raw: &str) -> Result<Url, PushError> {
    if raw.len() > 256 {
        return Err(PushError::InvalidGatewayOrigin);
    }
    let url = Url::parse(raw).map_err(PushError::GatewayOriginParse)?;
    let origin = url.origin().ascii_serialization();
    let allowed =
        url.scheme() == "https" || (url.scheme() == "http" && url.host_str() == Some("127.0.0.1"));
    if origin != raw || !allowed || !url.username().is_empty() || url.password().is_some() {
        return Err(PushError::InvalidGatewayOrigin);
    }
    Ok(url)
}

fn encode_segment(segment: &str) -> String {
    url::form_urlencoded::byte_serialize(segment.as_bytes())
        .collect::<String>()
        .replace('+', "%20")
}

/// Builds `/v1/push/environments/<environmentId>/<rest...>`.
pub fn push_gateway_path(environment_id: &EnvironmentId, segments: &[&str]) -> String {
    let mut path = format!(
        "{PUSH_GATEWAY_PREFIX}{}",
        encode_segment(environment_id.as_str())
    );
    for seg in segments {
        path.push('/');
        path.push_str(&encode_segment(seg));
    }
    path
}

/// Builds `/v1/push/credential` or `/v1/push/credential/<action>`.
pub fn push_credential_path(action: Option<&str>) -> String {
    match action {
        Some(act) => format!("{PUSH_CREDENTIAL_PATH}/{act}"),
        None => PUSH_CREDENTIAL_PATH.to_owned(),
    }
}

/// Non-redirecting HTTP client for Expo Push and push gateway requests.
#[derive(Clone)]
pub struct PushHttpClient {
    http: reqwest::Client,
}

impl PushHttpClient {
    pub fn new() -> ServiceResult<Self> {
        Self::with_timeout(PUSH_HTTP_TIMEOUT)
    }

    pub fn with_timeout(timeout: Duration) -> ServiceResult<Self> {
        let tls_config = (*rustls_client_config()?).clone();
        let http = reqwest::Client::builder()
            .redirect(Policy::none())
            .timeout(timeout)
            .use_preconfigured_tls(tls_config)
            .build()
            .map_err(ServiceError::Http)?;
        Ok(Self { http })
    }

    /// Calls `POST /--/api/v2/push/{action}` on Expo Push (`send` or `getReceipts`).
    pub async fn post_expo(
        &self,
        origin: &Url,
        access_token: Option<&str>,
        action: &str,
        body_json: &str,
    ) -> Result<Value, PushError> {
        let url = origin.join(&format!("/--/api/v2/push/{action}"))?;
        let mut req = self
            .http
            .post(url)
            .header("Content-Type", "application/json")
            .body(body_json.to_owned());
        if let Some(token) = access_token
            && !token.is_empty()
        {
            req = req.header("Authorization", format!("Bearer {token}"));
        }
        let resp = req.send().await?;
        if !resp.status().is_success() {
            return Err(PushError::ExpoStatus(resp.status()));
        }
        Ok(resp.json::<Value>().await?)
    }

    /// Sends an Environment-signed (`Sigo-Environment <ts>.<sig>`) request to the linked Service
    /// push gateway.
    pub async fn request_gateway_signed(
        &self,
        service: &Url,
        signer: &EnvironmentSigner,
        method: Method,
        path: &str,
        body_json: Option<&str>,
        timeout: Option<Duration>,
    ) -> Result<GatewayHttpReply, PushError> {
        let body_str = body_json.unwrap_or("");
        let auth = format_environment_auth_header(
            signer,
            method.as_str(),
            path,
            body_str.as_bytes(),
            SystemClock.now().0,
        )?;
        self.send_gateway(service, method, path, body_json, &auth, timeout)
            .await
    }

    /// Sends a push-credential (`Authorization: Bearer <credential>`) request to an official
    /// gateway.
    pub async fn request_gateway_credential(
        &self,
        gateway: &Url,
        credential: &str,
        method: Method,
        path: &str,
        body_json: Option<&str>,
        timeout: Option<Duration>,
    ) -> Result<GatewayHttpReply, PushError> {
        let auth = format!("Bearer {credential}");
        self.send_gateway(gateway, method, path, body_json, &auth, timeout)
            .await
    }

    fn send_gateway<'a>(
        &'a self,
        origin: &'a Url,
        method: Method,
        path: &'a str,
        body_json: Option<&'a str>,
        auth_header: &'a str,
        timeout: Option<Duration>,
    ) -> BoxFuture<'a, Result<GatewayHttpReply, PushError>> {
        Box::pin(async move {
            let url = origin.join(path)?;
            let mut req = self
                .http
                .request(method, url)
                .header("Authorization", auth_header);
            if let Some(body) = body_json {
                req = req
                    .header("Content-Type", "application/json")
                    .body(body.to_owned());
            }
            if let Some(t) = timeout {
                req = req.timeout(t);
            }
            let resp = req.send().await?;
            let status = resp.status();
            let parsed: Option<Value> = resp.json::<Value>().await.ok();
            if status.is_success() {
                return Ok(GatewayHttpReply::Ok(parsed.unwrap_or(Value::Null)));
            }
            let gateway_error = parsed
                .as_ref()
                .and_then(|v| v.get("error"))
                .and_then(Value::as_str)
                .filter(|code| KNOWN_GATEWAY_ERRORS.contains(code))
                .map(ToOwned::to_owned);
            if status.as_u16() == 404 && gateway_error.is_none() {
                return Ok(GatewayHttpReply::Unsupported);
            }
            Ok(GatewayHttpReply::Error {
                status: status.as_u16(),
                error: gateway_error,
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_expo_and_gateway_origins() {
        assert_eq!(
            validate_expo_origin("https://exp.host").unwrap().as_str(),
            "https://exp.host/"
        );
        assert_eq!(
            validate_expo_origin("http://127.0.0.1:43210")
                .unwrap()
                .as_str(),
            "http://127.0.0.1:43210/"
        );
        assert!(validate_expo_origin("https://evil.example").is_err());
        assert!(validate_expo_origin("http://localhost:43210").is_err());
        assert!(validate_expo_origin("http://user@127.0.0.1:43210").is_err());

        assert!(validate_gateway_origin("https://api.sigo.sh").is_ok());
        assert!(validate_gateway_origin("http://127.0.0.1:8787").is_ok());
        assert!(validate_gateway_origin("https://api.sigo.sh/").is_err());
        assert!(validate_gateway_origin("http://api.sigo.sh").is_err());
    }

    #[test]
    fn formats_gateway_and_credential_paths() {
        assert_eq!(
            push_gateway_path(
                &EnvironmentId::from_static("env-1"),
                &["registrations", "dev_1"]
            ),
            "/v1/push/environments/env-1/registrations/dev_1"
        );
        assert_eq!(
            push_gateway_path(&EnvironmentId::from_static("env-1"), &["send"]),
            "/v1/push/environments/env-1/send"
        );
        assert_eq!(push_credential_path(None), "/v1/push/credential");
        assert_eq!(
            push_credential_path(Some("live-activity")),
            "/v1/push/credential/live-activity"
        );
    }
}
