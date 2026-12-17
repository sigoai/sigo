//! Public error type mapped into `DomainError` at the RPC boundary.

use sigo_types::error::codes;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};

/// Errors raised while opening, validating, or operating a cross-Environment connection.
#[derive(Debug, thiserror::Error)]
pub enum PeerEnvironmentError {
    #[error("invalid PeerEnvironmentTarget")]
    InvalidTarget,

    #[error("invalid base64url key: {0}")]
    KeyEncoding(#[source] base64::DecodeError),

    #[error("P-256 public key must be 65 bytes")]
    KeyLength,

    #[error("P-256 public key must be uncompressed")]
    KeyCompressed,

    #[error("channel key certificate metadata mismatch")]
    MetadataMismatch,

    #[error("channel key certificate expired")]
    Expired,

    #[error("invalid certificate signature base64url: {0}")]
    SignatureEncoding(#[source] base64::DecodeError),

    #[error("invalid channel certificate signature: {0}")]
    Signature(#[source] sigo_channel::error::HandshakeError),

    #[error("environment signer could not be constructed")]
    Signer,
}

impl PeerEnvironmentError {
    /// Returns the stable domain code for this error.
    pub fn domain_code(&self) -> &'static str {
        match self {
            Self::InvalidTarget => codes::INVALID_REQUEST,
            Self::KeyEncoding(_)
            | Self::KeyLength
            | Self::KeyCompressed
            | Self::MetadataMismatch
            | Self::Expired
            | Self::SignatureEncoding(_)
            | Self::Signature(_) => codes::COMPUTER_VERSION_UNKNOWN,
            Self::Signer => codes::FAILED,
        }
    }
}

impl IntoDomainError for PeerEnvironmentError {
    fn into_domain_error(self) -> DomainError {
        DomainError::new(
            ErrorKind::FailedPrecondition,
            self.domain_code(),
            self.to_string(),
        )
    }
}
