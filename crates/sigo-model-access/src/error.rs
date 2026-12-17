//! Model Access domain errors and their `DomainError` projections.

use sigo_store::StoreError;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};

use crate::crypto::EnvelopeCryptoError;

/// Failure from the Model Access persistence and envelope-encryption layer.
#[derive(Debug, thiserror::Error)]
pub enum ModelAccessError {
    #[error("store error: {0}")]
    Store(#[from] StoreError),
    #[error("crypto error: {0}")]
    Crypto(#[from] EnvelopeCryptoError),
    #[error("provider credential conflict: {0}")]
    ProviderConflict(String),
}

impl IntoDomainError for ModelAccessError {
    fn into_domain_error(self) -> DomainError {
        match self {
            Self::ProviderConflict(_) => DomainError::new(
                ErrorKind::FailedPrecondition,
                "provider_already_connected",
                self.to_string(),
            ),
            Self::Store(_) | Self::Crypto(_) => {
                DomainError::new(ErrorKind::Internal, "", self.to_string())
            }
        }
    }
}

/// Failure while resolving a Bot's model target for a turn.
#[derive(Debug, thiserror::Error)]
pub enum ModelTargetError {
    #[error("No model is configured for this Bot.")]
    NoModel,
    #[error("No brain model slot is configured for this Bot.")]
    NoBrainSlot,
    #[error("Coding plan '{0}' is not detected.")]
    PlanNotDetected(String),
    #[error("Executable path for '{0}' is missing.")]
    ExecutableMissing(String),
    #[error("Model credential was not found.")]
    CredentialNotFound,
    #[error("Model API key could not be decrypted.")]
    KeyUnreadable,
    #[error("Unsupported model mode: {0}")]
    UnsupportedMode(String),
    #[error(transparent)]
    Store(#[from] ModelAccessError),
}

impl IntoDomainError for ModelTargetError {
    fn into_domain_error(self) -> DomainError {
        match self {
            Self::Store(err) => err.into_domain_error(),
            other => DomainError::new(
                ErrorKind::FailedPrecondition,
                "model_not_ready",
                other.to_string(),
            ),
        }
    }
}

/// Failure while building the shared model-access HTTP client.
#[derive(Debug, Clone)]
pub struct ModelAccessHttpError {
    message: String,
}

impl ModelAccessHttpError {
    pub(crate) fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

impl std::fmt::Display for ModelAccessHttpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ModelAccessHttpError {}
