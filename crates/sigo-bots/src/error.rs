//! Public open/configuration errors for `sigo-bots`.

use sigo_store::StoreError;
use thiserror::Error;

/// Errors emitted while assembling the Bots execution aggregate.
#[derive(Debug, Error)]
pub enum BotsOpenError {
    #[error(transparent)]
    Store(#[from] StoreError),
}

use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};

/// What a client shows as it is, when another device deleted the conversation.
pub(crate) const CONVERSATION_GONE: &str =
    "This conversation was deleted. Write in the Main conversation or start a new one.";

#[derive(Debug, Error)]
pub(crate) enum BotError {
    #[error("{0}")]
    InvalidRequest(&'static str),
    #[error("Bot not found.")]
    NotFound,
    #[error("{CONVERSATION_GONE}")]
    ConversationNotFound,
    #[error("Unsupported Bot conversation protocol version.")]
    ProtocolVersion,
    #[error("{message}")]
    InvalidId {
        message: &'static str,
        #[source]
        source: sigo_types::id::IdError,
    },
    #[error("{0}")]
    GeneratedId(#[from] sigo_types::id::IdError),
    #[error("{0}")]
    Store(#[from] StoreError),
    #[error("{0}")]
    Document(#[from] std::io::Error),
    #[error("{0}")]
    Memory(#[from] crate::memory::MemoryError),
}

impl IntoDomainError for BotError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = match self {
            Self::InvalidRequest(_) | Self::InvalidId { .. } => {
                (ErrorKind::InvalidArgument, codes::INVALID_REQUEST)
            }
            Self::NotFound => (ErrorKind::NotFound, codes::BOT_NOT_FOUND),
            Self::ConversationNotFound => (ErrorKind::NotFound, codes::BOT_CONVERSATION_NOT_FOUND),
            Self::ProtocolVersion => (
                ErrorKind::FailedPrecondition,
                codes::BOT_CONVERSATION_VERSION_MISMATCH,
            ),
            Self::Memory(crate::memory::MemoryError::ChangedAgain) => {
                (ErrorKind::FailedPrecondition, codes::MEMORY_CHANGED_AGAIN)
            }
            Self::GeneratedId(_) | Self::Store(_) | Self::Document(_) | Self::Memory(_) => {
                (ErrorKind::Internal, "")
            }
        };
        DomainError::new(kind, code, self.to_string())
    }
}
