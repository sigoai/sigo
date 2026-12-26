use sigo_store::StoreError;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::id::IdError;
use thiserror::Error;

/// Failures reading, validating or committing a Delivery Proof.
#[derive(Debug, Error)]
pub enum ProofError {
    #[error("{0}")]
    InvalidRequest(&'static str),
    #[error("{message}")]
    InvalidId {
        message: &'static str,
        #[source]
        source: IdError,
    },
    #[error("Invalid SubmitDeliveryProof payload_json.")]
    InvalidPayload(#[source] serde_json::Error),
    #[error("Bot not found.")]
    BotNotFound,
    #[error("Task not found.")]
    TaskNotFound,
    #[error("Delivery proof not found.")]
    ProofNotFound,
    #[error("{0}")]
    Store(#[from] StoreError),
    #[error("{0}")]
    Encode(#[source] serde_json::Error),
}

impl IntoDomainError for ProofError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = match self {
            Self::InvalidRequest(_) | Self::InvalidId { .. } | Self::InvalidPayload(_) => {
                (ErrorKind::InvalidArgument, codes::INVALID_REQUEST)
            }
            Self::BotNotFound => (ErrorKind::NotFound, codes::BOT_NOT_FOUND),
            Self::TaskNotFound => (ErrorKind::NotFound, codes::TASK_NOT_FOUND),
            Self::ProofNotFound => (ErrorKind::NotFound, codes::PROOF_NOT_FOUND),
            Self::Store(_) | Self::Encode(_) => (ErrorKind::Internal, ""),
        };
        DomainError::new(kind, code, self.to_string())
    }
}

#[cfg(test)]
mod tests {
    use std::error::Error;

    use super::*;

    #[test]
    fn invalid_payload_retains_json_error_without_exposing_it_to_rpc() {
        let source = serde_json::from_str::<serde_json::Value>("{").unwrap_err();
        let error = ProofError::InvalidPayload(source);
        assert!(error.source().unwrap().is::<serde_json::Error>());
        assert_eq!(
            error.into_domain_error(),
            DomainError::new(
                ErrorKind::InvalidArgument,
                codes::INVALID_REQUEST,
                "Invalid SubmitDeliveryProof payload_json."
            )
        );
    }

    #[test]
    fn retains_store_failure_and_preserves_internal_error_text() {
        let error = ProofError::from(StoreError::WriterClosed);
        assert!(error.source().unwrap().is::<StoreError>());
        assert_eq!(
            error.into_domain_error(),
            DomainError::new(ErrorKind::Internal, "", "store writer thread has closed")
        );
    }
}
