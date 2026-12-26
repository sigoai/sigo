//! Errors of the Routine service and its conversational automation tools.

use sigo_rpc::Trailer;
use sigo_store::StoreError;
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

/// Failure of an automation proposal. The text is shown to the model or on the settings card.
#[derive(Debug, Error)]
pub enum AutomationError {
    #[error(transparent)]
    ToolArgument(#[from] sigo_types::tool_args::ToolArgumentError),

    /// Tool arguments or the stored proposal are incomplete or malformed.
    #[error("{0}")]
    Invalid(&'static str),

    #[error("Unsupported trigger kind \"{0}\".")]
    UnsupportedTrigger(String),

    #[error("Routine \"{0}\" not found.")]
    RoutineNotFound(String),

    #[error("Bot not found.")]
    BotNotFound,

    /// The Routine changed after the proposal was made. Carries the reason stored with it.
    #[error("{0}")]
    Stale(String),

    /// The Routine RPC rejected the confirmed change.
    #[error("{}", .0.message)]
    Rejected(Trailer),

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
