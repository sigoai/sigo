//! Typed errors of the Environment client, split by what they say about the Secure channel
//! (ADR-0093, ADR-0095).
//!
//! - [`ChannelError`]: there is no usable Secure channel, or it just ended. Only this type knows a
//!   [`DisconnectReason`], so only it can end a connection generation.
//! - [`CallError`]: one call failed on a channel that may be healthy. It has no way to name a
//!   disconnect reason.
//! - [`EnvironmentClientError::Closed`]: the client itself was shut down.

use sigo_environment_machine::DisconnectReason;
use sigo_types::error::{DomainError, ErrorKind};
use thiserror::Error;

/// Typed errors returned by `sigo-environment-client` operations.
#[derive(Debug, Error)]
pub enum EnvironmentClientError {
    /// There is no usable Secure channel to the Environment.
    #[error(transparent)]
    Channel(#[from] ChannelError),

    /// One call failed. The Secure channel stays as it is.
    #[error(transparent)]
    Call(#[from] CallError),

    /// Environment client has been shut down.
    #[error("environment client is closed")]
    Closed,
}

impl From<sigo_types::id::IdError> for EnvironmentClientError {
    fn from(error: sigo_types::id::IdError) -> Self {
        Self::Call(
            CallError::invalid_response(error.to_string()).with_source(CallSource::Identity(error)),
        )
    }
}

impl EnvironmentClientError {
    /// The call error, when one call failed and nothing else.
    #[must_use]
    pub const fn as_call(&self) -> Option<&CallError> {
        match self {
            Self::Call(call) => Some(call),
            Self::Channel(_) | Self::Closed => None,
        }
    }

    /// The stable domain code the Host daemon gave for a failed call.
    #[must_use]
    pub fn domain_code(&self) -> Option<&str> {
        self.as_call()?.domain_code()
    }

    /// Whether the Host is too old to know the call.
    #[must_use]
    pub fn is_unknown_call(&self) -> bool {
        self.as_call().is_some_and(|call| {
            call.domain.kind == ErrorKind::Unimplemented && call.domain.code.is_empty()
        })
    }

    /// Whether the call expired before the Host answered.
    #[must_use]
    pub fn is_deadline(&self) -> bool {
        self.as_call()
            .is_some_and(|call| call.domain.kind == ErrorKind::DeadlineExceeded)
    }
}

/// Why there is no usable Secure channel to an Environment.
#[derive(Debug, Clone, Error)]
pub enum ChannelError {
    /// Local Unix socket does not exist yet.
    #[error("local Host daemon socket is missing")]
    SocketMissing,

    /// The local Unix socket exists but has no listening Host daemon.
    #[error("local Host daemon socket refused the connection")]
    SocketRefused,

    /// Socket ownership or permission check failed.
    #[error("local Host daemon permission denied: {0}")]
    PermissionDenied(String),

    /// Protocol version mismatch requiring a client or daemon update.
    #[error("protocol mismatch: {0}")]
    ProtocolMismatch(String),

    /// Version negotiation, local or over Relay, identified which side needs an update.
    #[error(
        "version mismatch (update Desktop: {update_desktop}, daemon version: {daemon_version:?})"
    )]
    VersionMismatch {
        update_desktop: bool,
        daemon_version: Option<String>,
    },

    /// Remote computer is currently offline or unreachable through the Relay.
    #[error("computer offline: {0}")]
    ComputerOffline(String),

    /// Access verdict: the computer no longer accepts this device. Automatic reconnects stop until
    /// the user asks again.
    #[error("this computer refused access")]
    DeviceRevoked,

    /// Remote computer requires new-device approval matching `verification_code`. Its text omits the
    /// code, because error texts are logged.
    #[error("waiting for approval on this computer")]
    ApprovalPending {
        verification_code: String,
        expires_at_ms: i64,
    },

    /// Account sign-in or credential refresh is required before connecting over Relay.
    #[error("account sign-in is required")]
    SignInRequired,

    /// The computer is linked to another account or Service than the one that asked.
    #[error("the computer link changed: {0}")]
    LinkChanged(String),

    /// The channel could not be opened.
    #[error("could not reach the computer: {0}")]
    Unreachable(String),

    /// The channel opened, but its handshake call failed.
    #[error("the handshake with the computer failed: {0}")]
    HandshakeFailed(CallError),

    /// An open channel ended: its peer closed it, I/O failed or its heartbeat timed out.
    #[error("the connection to the computer was lost: {0}")]
    Lost(String),

    /// A newer connection attempt replaced this one.
    #[error("connection attempt superseded")]
    Superseded,

    /// Environment client is not currently connected.
    #[error("environment client is not connected")]
    NotConnected,
}

impl ChannelError {
    /// Why the connection generation or the connection attempt ended.
    pub(crate) const fn disconnect_reason(&self) -> DisconnectReason {
        match self {
            Self::SocketMissing => DisconnectReason::SocketMissing,
            Self::PermissionDenied(_)
            | Self::DeviceRevoked
            | Self::SignInRequired
            | Self::HandshakeFailed(CallError {
                domain:
                    DomainError {
                        kind: ErrorKind::PermissionDenied,
                        ..
                    },
                ..
            }) => DisconnectReason::PermissionDenied,
            Self::ProtocolMismatch(_) | Self::VersionMismatch { .. } => {
                DisconnectReason::ProtocolMismatch
            }
            Self::SocketRefused
            | Self::ComputerOffline(_)
            | Self::ApprovalPending { .. }
            | Self::LinkChanged(_)
            | Self::Unreachable(_)
            | Self::HandshakeFailed(_)
            | Self::Lost(_)
            | Self::Superseded
            | Self::NotConnected => DisconnectReason::TransportClosed,
        }
    }

    /// Whether the computer refuses this device until its user restores access.
    #[must_use]
    pub const fn is_access_refusal(&self) -> bool {
        match self {
            Self::PermissionDenied(_)
            | Self::DeviceRevoked
            | Self::ApprovalPending { .. }
            | Self::SignInRequired => true,
            Self::SocketMissing
            | Self::SocketRefused
            | Self::ProtocolMismatch(_)
            | Self::VersionMismatch { .. }
            | Self::ComputerOffline(_)
            | Self::LinkChanged(_)
            | Self::Unreachable(_)
            | Self::HandshakeFailed(_)
            | Self::Lost(_)
            | Self::Superseded
            | Self::NotConnected => false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub(crate) enum CallSource {
    #[error(transparent)]
    Identity(sigo_types::id::IdError),
    #[error(transparent)]
    Decode(prost::DecodeError),
}

/// One failed call. An empty domain code means the Host gave no machine-readable code.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("environment call failed ({}): {}", self.code(), self.domain.message)]
pub struct CallError {
    pub domain: DomainError,
    #[source]
    source: Option<CallSource>,
}

impl CallError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self::domain(kind, "", message)
    }

    pub fn domain(kind: ErrorKind, code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            domain: DomainError::new(kind, code.into(), message),
            source: None,
        }
    }

    pub(crate) fn with_source(mut self, source: CallSource) -> Self {
        self.source = Some(source);
        self
    }

    pub fn domain_code(&self) -> Option<&str> {
        (!self.domain.code.is_empty()).then_some(self.domain.code.as_ref())
    }

    /// The call expired before the Host answered.
    #[must_use]
    pub fn deadline() -> Self {
        Self::new(ErrorKind::DeadlineExceeded, "environment request timed out")
    }

    /// The call broke off without an answer from the Host, so its outcome is unknown.
    pub fn unanswered(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Unavailable, message)
    }

    /// The Host answered with something this client cannot read.
    pub fn invalid_response(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Internal, message)
    }

    pub fn invalid_decode(error: prost::DecodeError) -> Self {
        Self::invalid_response(error.to_string()).with_source(CallSource::Decode(error))
    }

    /// This connection does not offer the call.
    #[must_use]
    pub fn unsupported(call: &str) -> Self {
        Self::domain(
            ErrorKind::Unimplemented,
            "unsupported",
            format!("{call} is not supported by this connection"),
        )
    }

    /// The domain code, or the name of the status when the Host gave no domain code.
    #[must_use]
    pub fn code(&self) -> &str {
        self.domain_code().unwrap_or(self.domain.kind.as_str())
    }

    /// Whether the call ended without an answer: whatever it asked for may still have happened.
    #[must_use]
    pub fn is_unanswered(&self) -> bool {
        self.domain.code.is_empty()
            && match self.domain.kind {
                ErrorKind::Cancelled | ErrorKind::DeadlineExceeded | ErrorKind::Unavailable => true,
                ErrorKind::InvalidArgument
                | ErrorKind::NotFound
                | ErrorKind::AlreadyExists
                | ErrorKind::PermissionDenied
                | ErrorKind::Unauthenticated
                | ErrorKind::FailedPrecondition
                | ErrorKind::Conflict
                | ErrorKind::Unimplemented
                | ErrorKind::Internal => false,
            }
    }
}
