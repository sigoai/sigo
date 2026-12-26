//! Errors of the Routine service and its conversational automation tools.

use sigo_store::StoreError;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::id::IdError;
use thiserror::Error;
use tokio::task::JoinError;

use super::crypto::RoutineCryptoError;
use super::schedule::ScheduleError;

/// Failure while opening the Routine service at Runtime startup.
#[derive(Debug, Error)]
pub enum RoutinesOpenError {
    #[error(transparent)]
    Vault(#[from] RoutineCryptoError),

    #[error("open routines store: {0}")]
    Store(#[source] StoreError),
}

/// Failure of a Routine operation before projection onto the RPC contract.
#[derive(Debug, Error)]
pub enum RoutineError {
    #[error("{0}")]
    Invalid(&'static str),
    #[error("{message}")]
    InvalidId {
        message: &'static str,
        #[source]
        source: IdError,
    },
    #[error("Invalid webhook urlOrigin.")]
    InvalidOrigin(#[source] url::ParseError),
    #[error("Invalid Relay webhook delivery JSON: {0}")]
    InvalidDelivery(#[source] serde_json::Error),
    #[error("store I/O error: {0}")]
    InvalidConnection(#[source] IdError),
    #[error("Routine not found.")]
    NotFound,
    #[error("Routine changed concurrently.")]
    VersionConflict,
    #[error("{0}")]
    Schedule(#[from] ScheduleError),
    #[error("{0}")]
    Crypto(#[from] RoutineCryptoError),
    #[error("{0}")]
    Store(#[from] StoreError),
    #[error("{0}")]
    Id(#[from] IdError),
    #[error("{0}")]
    BotDirectory(#[from] DomainError),
}

impl IntoDomainError for RoutineError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = match self {
            Self::Schedule(err) => return err.into_domain_error(),
            Self::Crypto(err) => return err.into_domain_error(),
            Self::BotDirectory(err) => return err,
            Self::Invalid(_)
            | Self::InvalidId { .. }
            | Self::InvalidOrigin(_)
            | Self::InvalidDelivery(_) => (ErrorKind::InvalidArgument, codes::INVALID_REQUEST),
            Self::NotFound => (ErrorKind::NotFound, codes::ROUTINE_NOT_FOUND),
            Self::VersionConflict => (ErrorKind::FailedPrecondition, codes::VERSION_CONFLICT),
            Self::Store(_) | Self::Id(_) | Self::InvalidConnection(_) => (ErrorKind::Internal, ""),
        };
        DomainError::new(kind, code, self.to_string())
    }
}

/// Failure of an automation proposal. The text is shown to the model or on the settings card.
#[derive(Debug, Error)]
pub enum AutomationError {
    #[error(transparent)]
    ToolArgument(#[from] sigo_types::tool_args::ToolArgumentError),

    /// Tool arguments or the stored proposal are incomplete or malformed.
    #[error("{0}")]
    Invalid(&'static str),

    #[error("Invalid automation proposal.")]
    InvalidProposal(#[source] serde_json::Error),

    #[error("Unsupported trigger kind \"{0}\".")]
    UnsupportedTrigger(String),

    #[error("Routine \"{0}\" not found.")]
    RoutineNotFound(String),

    #[error("Bot not found.")]
    BotNotFound,

    /// The Routine changed after the proposal was made. Carries the reason stored with it.
    #[error("{0}")]
    Stale(String),

    /// The Routine service rejected the confirmed change.
    #[error("{0}")]
    Rejected(#[source] RoutineError),

    #[error(transparent)]
    Schedule(#[from] ScheduleError),

    #[error(transparent)]
    Store(#[from] StoreError),

    #[error(transparent)]
    Task(#[from] JoinError),
}

/// Reason a condition trigger source cannot be read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum ConditionSourceError {
    #[error("Condition source is missing.")]
    Missing,

    #[error("ConnectorConditionPort is not configured.")]
    ConnectorUnavailable,
}
