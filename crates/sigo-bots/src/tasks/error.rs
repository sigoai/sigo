use sigo_store::StoreError;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::id::IdError;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum TaskError {
    #[error("{0}")]
    InvalidRequest(&'static str),
    #[error("{message}")]
    InvalidId {
        message: &'static str,
        #[source]
        source: IdError,
    },
    #[error("Invalid task criterion JSON.")]
    InvalidCriterion(#[source] serde_json::Error),
    #[error("Bot not found.")]
    BotNotFound,
    #[error("Bot task not found.")]
    TaskNotFound,
    #[error("Delegated answer not found.")]
    DelegatedAnswerNotFound,
    #[error("{0}")]
    Store(#[from] StoreError),
    #[error("{0}")]
    CriterionId(#[from] IdError),
}

impl IntoDomainError for TaskError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = match &self {
            Self::InvalidRequest(_) | Self::InvalidId { .. } | Self::InvalidCriterion(_) => {
                (ErrorKind::InvalidArgument, codes::INVALID_REQUEST)
            }
            Self::BotNotFound => (ErrorKind::NotFound, codes::BOT_NOT_FOUND),
            Self::TaskNotFound => (ErrorKind::NotFound, codes::TASK_NOT_FOUND),
            Self::DelegatedAnswerNotFound => {
                (ErrorKind::NotFound, codes::DELEGATED_ANSWER_NOT_FOUND)
            }
            Self::Store(_) | Self::CriterionId(_) => (ErrorKind::Internal, ""),
        };
        DomainError::new(kind, code, self.to_string())
    }
}

/// Failure while creating a task from the `bot_create_task` tool. The text is shown to the model.
#[derive(Debug, Error)]
pub enum CreateTaskToolError {
    #[error("{0}")]
    Rejected(#[from] TaskError),
}

impl IntoDomainError for CreateTaskToolError {
    fn into_domain_error(self) -> DomainError {
        match self {
            Self::Rejected(err) => err.into_domain_error(),
        }
    }
}
