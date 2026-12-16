use thiserror::Error;

pub type ServiceResult<T> = Result<T, ServiceError>;

#[derive(Debug, Error)]
pub enum ServiceError {
    #[error("invalid service origin: {0}")]
    InvalidOrigin(String),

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

    #[error("cryptographic error: {0}")]
    Crypto(String),

    #[error("WebSocket error: {0}")]
    WebSocket(String),

    #[error("protocol error: {0}")]
    Protocol(String),
}
