//! Public error type for terminal stream operations.

use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};

/// Failure of a terminal stream operation.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum TerminalStreamError {
    #[error("terminal stream is unavailable")]
    Unavailable,
    #[error("terminal stream operation is not supported")]
    Unsupported,
    #[error("terminal stream handoff is invalid: {0}")]
    InvalidHandoff(String),
}

impl TerminalStreamError {
    /// The stable domain code for this error.
    pub const fn domain_code(&self) -> &'static str {
        match self {
            Self::Unavailable => codes::TERMINAL_UNAVAILABLE,
            Self::Unsupported => codes::UNSUPPORTED,
            Self::InvalidHandoff(_) => codes::INVALID_REQUEST,
        }
    }
}

impl IntoDomainError for TerminalStreamError {
    fn into_domain_error(self) -> DomainError {
        let kind = match self {
            Self::Unavailable => ErrorKind::Unavailable,
            Self::Unsupported => ErrorKind::Unimplemented,
            Self::InvalidHandoff(_) => ErrorKind::InvalidArgument,
        };
        DomainError::new(kind, self.domain_code(), self.to_string())
    }
}
