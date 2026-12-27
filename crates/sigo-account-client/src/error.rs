//! Typed error model for `sigo-account-client`.

use sigo_service_client::ServiceError;
use thiserror::Error;

/// Typed failures returned by `AccountClient` operations.
#[derive(Debug, Error)]
pub enum AccountError {
    /// No active Account session is present.
    #[error("account session required")]
    Unauthenticated,

    /// The stored Account session expired or was revoked by the Service.
    #[error("account session expired")]
    SessionExpired,

    /// The user cancelled a native confirmation prompt before calling the Service.
    #[error("action cancelled by user")]
    ActionCancelled,

    /// A sign-in or sensitive action input was malformed or out of bounds.
    #[error("invalid account request: {0}")]
    InvalidRequest(String),

    /// A requested sensitive action is not supported in this configuration.
    #[error("unsupported account action: {0}")]
    Unsupported(String),

    /// The OS or test keychain could not be accessed.
    #[error("keychain error: {0}")]
    Keychain(String),

    #[error("keychain error: {0}")]
    KeychainFailure(#[source] sigo_platform::keychain::KeychainError),

    /// The system browser could not be opened or the URL scheme was rejected.
    #[error("external browser error: {0}")]
    ExternalBrowser(String),

    /// Cryptographic random generation failed.
    #[error("cryptographic operation failed: {0}")]
    Crypto(String),

    /// Service rejected the request with an account limit (HTTP 409).
    #[error("account limit reached: {0}")]
    LimitReached(String),

    /// Service forbade the operation for the active credential class (HTTP 403).
    #[error("operation forbidden: {0}")]
    Forbidden(String),

    /// An Account JWT minted by the Service failed structural or claim validation.
    #[error("invalid account JWT: {0}")]
    InvalidJwt(String),

    /// Upstream Service HTTP error.
    #[error("account service error: {0}")]
    Service(#[from] ServiceError),
}

/// Errors decoding or dispatching a `sigo.desktop_bridge.v1` frame.
#[derive(Debug, PartialEq, Eq, Error)]
pub enum BridgeDecodeError {
    /// Failed to decode incoming protobuf frame bytes.
    #[error("invalid desktop bridge protobuf frame: {0}")]
    Decode(#[source] prost::DecodeError),
    #[error("invalid desktop bridge protobuf frame: {0}")]
    InvalidFrame(String),
    /// The frame carries a payload that native no longer accepts.
    #[error("retired desktop bridge payload: {0}")]
    Retired(&'static str),
}
