use std::error::Error as _;
use std::sync::Arc;

use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use thiserror::Error;
use tokio_tungstenite::tungstenite;

pub type ServiceResult<T> = Result<T, ServiceError>;

#[derive(Error)]
pub enum ServiceError {
    #[error("invalid service origin: {0}")]
    InvalidOrigin(String),

    #[error("invalid service origin: parse failed: {0}")]
    OriginParse(#[source] url::ParseError),

    #[error("invalid request URL: {0}")]
    InvalidUrl(#[from] url::ParseError),

    #[error("HTTP transport error: {0}")]
    Http(#[from] reqwest::Error),

    #[error("unauthorized (HTTP 401)")]
    Unauthorized,

    #[error("forbidden (HTTP 403): {code:?}")]
    Forbidden { code: Option<String> },

    #[error("not found (HTTP 404)")]
    NotFound,

    #[error("precondition failed (HTTP 412)")]
    PreconditionFailed,

    #[error("rate limited (HTTP 429)")]
    RateLimited,

    #[error("unexpected HTTP status {status}: {code:?}")]
    Status {
        status: u16,
        code: Option<String>,
        message: Option<String>,
    },

    #[error("invalid response payload: {0}")]
    InvalidResponse(String),

    #[error("invalid response payload: {0}")]
    ResponseDecode(#[source] reqwest::Error),

    #[error("invalid response payload: {0}")]
    ResponseRead(#[source] reqwest::Error),

    #[error("invalid response payload: {0}")]
    InvalidJson(#[source] serde_json::Error),

    #[error("invalid response payload: invalid jwks URL: {0}")]
    JwksUrl(#[source] url::ParseError),

    #[error("invalid response payload: invalid relay origin: {0}")]
    RelayOrigin(#[source] Box<ServiceError>),

    #[error("invalid response payload: {message}")]
    InvalidPayload {
        message: &'static str,
        #[source]
        source: Box<dyn std::error::Error + Send + Sync>,
    },

    #[error("TLS configuration error: {0}")]
    Tls(#[from] rustls::Error),

    #[error("cryptographic error: {0}")]
    Crypto(String),

    #[error("cryptographic error: {message}")]
    CryptoFailure {
        message: &'static str,
        #[source]
        source: Box<dyn std::error::Error + Send + Sync>,
    },

    #[error("WebSocket error: {0}")]
    WebSocket(String),

    #[error("WebSocket error: {0}")]
    WebSocketTransport(#[source] tungstenite::Error),

    #[error("WebSocket error: {0}")]
    RelayTransport(#[source] Arc<tungstenite::Error>),

    #[error("WebSocket error: {0}")]
    WebSocketHeader(#[source] http::header::InvalidHeaderValue),

    #[error("WebSocket error: relay data channel closed")]
    RelayChannelClosed(#[source] Box<dyn std::error::Error + Send + Sync>),

    #[error("WebSocket error: relay pairing timed out")]
    RelayPairTimeout(#[source] tokio::time::error::Elapsed),

    #[error("protocol error: {0}")]
    Protocol(String),

    #[error("protocol error: {context}{source}")]
    ProtocolJson {
        context: &'static str,
        #[source]
        source: serde_json::Error,
    },

    /// The Service syncs Workspaces with another contract version (ADR-0090). `required_version` is
    /// absent when only the WebSocket close code was seen.
    #[error("This Sigo build is out of date. Run `sigo update`.")]
    SyncContractMismatch { required_version: Option<u32> },
}

// Transport errors can retain response headers or frame bytes. Keep those out of logs.
impl std::fmt::Debug for ServiceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        std::fmt::Display::fmt(self, f)
    }
}

impl ServiceError {
    pub(crate) fn invalid_http_response(error: reqwest::Error) -> Self {
        // reqwest classifies both interrupted reads and malformed JSON as decode errors.
        let error = error.without_url();
        if error
            .source()
            .is_some_and(<dyn std::error::Error>::is::<serde_json::Error>)
        {
            Self::ResponseDecode(error)
        } else {
            Self::ResponseRead(error)
        }
    }

    pub(crate) fn invalid_payload(
        message: &'static str,
        source: impl std::error::Error + Send + Sync + 'static,
    ) -> Self {
        Self::InvalidPayload {
            message,
            source: Box::new(source),
        }
    }

    pub(crate) fn crypto_failure(
        message: &'static str,
        source: impl std::error::Error + Send + Sync + 'static,
    ) -> Self {
        Self::CryptoFailure {
            message,
            source: Box::new(source),
        }
    }
}

/// Detail key carrying the contract version the Service requires.
pub const DETAIL_REQUIRED_VERSION: &str = "required_version";

impl IntoDomainError for ServiceError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = match &self {
            Self::SyncContractMismatch { .. } => {
                (ErrorKind::FailedPrecondition, codes::SYNC_CONTRACT_MISMATCH)
            }
            Self::InvalidOrigin(_) | Self::OriginParse(_) | Self::InvalidUrl(_) => {
                (ErrorKind::InvalidArgument, codes::SERVICE_REQUEST_INVALID)
            }
            Self::Unauthorized => (ErrorKind::Unauthenticated, codes::SERVICE_UNAUTHORIZED),
            Self::Forbidden { .. } => (ErrorKind::PermissionDenied, codes::SERVICE_FORBIDDEN),
            Self::NotFound => (ErrorKind::NotFound, codes::SERVICE_NOT_FOUND),
            Self::PreconditionFailed => (ErrorKind::Conflict, codes::SERVICE_CONFLICT),
            Self::RateLimited => (ErrorKind::Unavailable, codes::SERVICE_RATE_LIMITED),
            Self::Http(_)
            | Self::WebSocket(_)
            | Self::WebSocketTransport(_)
            | Self::RelayTransport(_)
            | Self::WebSocketHeader(_)
            | Self::RelayChannelClosed(_)
            | Self::RelayPairTimeout(_)
            | Self::Status { .. } => (ErrorKind::Unavailable, codes::SERVICE_UNAVAILABLE),
            Self::InvalidResponse(_)
            | Self::ResponseDecode(_)
            | Self::ResponseRead(_)
            | Self::InvalidJson(_)
            | Self::JwksUrl(_)
            | Self::RelayOrigin(_)
            | Self::InvalidPayload { .. }
            | Self::Protocol(_)
            | Self::ProtocolJson { .. } => (ErrorKind::Internal, codes::SERVICE_RESPONSE_INVALID),
            Self::Tls(_) | Self::Crypto(_) | Self::CryptoFailure { .. } => {
                (ErrorKind::Internal, codes::INTERNAL_ERROR)
            }
        };
        let error = DomainError::new(kind, code, self.to_string());
        match self {
            Self::SyncContractMismatch {
                required_version: Some(version),
            } => error.with_detail(DETAIL_REQUIRED_VERSION, version.to_string()),
            _ => error,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::push::{PushError, validate_expo_origin, validate_gateway_origin};

    #[test]
    fn service_and_push_errors_project_to_stable_domain_codes() {
        let cases: [(DomainError, ErrorKind, &str); 4] = [
            (
                ServiceError::Unauthorized.into(),
                ErrorKind::Unauthenticated,
                "service_unauthorized",
            ),
            (
                ServiceError::PreconditionFailed.into(),
                ErrorKind::Conflict,
                "service_conflict",
            ),
            (
                PushError::Signing(ServiceError::Crypto("bad key".to_owned())).into(),
                ErrorKind::Internal,
                "internal_error",
            ),
            (
                PushError::ExpoStatus(reqwest::StatusCode::BAD_GATEWAY).into(),
                ErrorKind::Unavailable,
                "push_provider_unavailable",
            ),
        ];
        for (error, kind, code) in cases {
            assert_eq!((error.kind, error.code.as_ref()), (kind, code));
        }
    }

    #[test]
    fn push_errors_keep_their_established_messages() {
        assert_eq!(
            PushError::ExpoStatus(reqwest::StatusCode::BAD_GATEWAY).to_string(),
            "Expo Push request failed (502 Bad Gateway)"
        );
        assert_eq!(
            validate_expo_origin("https://evil.example")
                .unwrap_err()
                .to_string(),
            "Invalid Expo Push origin."
        );
        assert_eq!(
            validate_gateway_origin("http://api.sigo.sh")
                .unwrap_err()
                .to_string(),
            "Invalid push gateway origin."
        );
    }
}
