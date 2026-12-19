//! Typed errors for the shared Layer 2 Relay v2 + Noise NK initiator.

use sigo_types::error::codes;
use thiserror::Error;

/// Errors raised while verifying channel certificates, opening Relay carriers, performing Noise NK
/// handshakes, or enrolling a device.
#[derive(Debug, Error)]
pub enum RelayInitiatorError {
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

    #[error("remote computer is offline: {0}")]
    ComputerOffline(String),

    #[error("remote Host daemon requires an update: {0}")]
    UpdateDaemon(String),

    #[error("remote computer channel key certificate is missing or invalid")]
    ComputerVersionUnknown,

    #[error("this device was revoked by the remote computer")]
    DeviceRevoked,

    #[error("account sign-in is required")]
    SignInRequired,

    #[error("computer account link changed")]
    LinkChanged,

    #[error("relay initiator failed: {0}")]
    Failed(String),
}

impl RelayInitiatorError {
    /// Returns the stable wire error code expected by `sigo-peer-environment` and callers.
    #[must_use]
    pub const fn wire_code(&self) -> &'static str {
        match self {
            Self::KeyEncoding(_)
            | Self::KeyLength
            | Self::KeyCompressed
            | Self::MetadataMismatch
            | Self::Expired
            | Self::SignatureEncoding(_)
            | Self::Signature(_)
            | Self::ComputerVersionUnknown => codes::COMPUTER_VERSION_UNKNOWN,
            Self::ComputerOffline(_) => "computer_offline",
            Self::UpdateDaemon(_) => "update_daemon",
            Self::DeviceRevoked => codes::DEVICE_REVOKED,
            Self::SignInRequired => "sign_in_required",
            Self::LinkChanged => codes::LINK_CHANGED,
            Self::Signer | Self::Failed(_) => codes::FAILED,
        }
    }
}
