//! Model Access domain errors and their `DomainError` projections.

use crate::catalog::PROVIDER_PROBE_ERROR_CODES;
use crate::probe::ProviderProbeFailure;
use crate::readiness::NormalizedModelError;
use crate::sign_in::SignInError;
use sigo_store::StoreError;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};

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
#[derive(Debug, Clone, thiserror::Error)]
#[error("{0}")]
pub struct ModelAccessHttpError(#[source] pub(crate) &'static crate::probe::HttpClientError);

impl IntoDomainError for ModelAccessHttpError {
    fn into_domain_error(self) -> DomainError {
        DomainError::new(ErrorKind::Internal, "", self.to_string())
    }
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum RequestError {
    #[error("{0}")]
    Invalid(&'static str),
    #[error("{message}")]
    InvalidId {
        message: &'static str,
        #[source]
        source: sigo_types::id::IdError,
    },
    #[error("Bot not found.")]
    BotNotFound,
    #[error("{0}")]
    BotLookup(#[source] DomainError),
    #[error("{0}")]
    Store(#[from] ModelAccessError),
    #[error("{0}")]
    SignIn(#[from] SignInError),
    #[error("{0}")]
    Probe(#[from] ProviderProbeFailure),
    #[error("{0}")]
    Model(#[from] NormalizedModelError),
}

pub(crate) fn invalid_request(message: &'static str) -> RequestError {
    RequestError::Invalid(message)
}

pub(crate) fn invalid_id(
    message: &'static str,
) -> impl FnOnce(sigo_types::id::IdError) -> RequestError {
    move |source| RequestError::InvalidId { message, source }
}

impl IntoDomainError for RequestError {
    fn into_domain_error(self) -> DomainError {
        match self {
            Self::Invalid(message) | Self::InvalidId { message, .. } => {
                DomainError::new(ErrorKind::InvalidArgument, codes::INVALID_REQUEST, message)
            }
            Self::BotNotFound => {
                DomainError::new(ErrorKind::NotFound, codes::BOT_NOT_FOUND, self.to_string())
            }
            Self::BotLookup(error) => DomainError::new(ErrorKind::Internal, "", error.message),
            Self::Store(error) => error.into_domain_error(),
            Self::SignIn(error) => error.into_domain_error(),
            Self::Probe(failure) => failure.error.into_domain_error(),
            Self::Model(error) => error.into_domain_error(),
        }
    }
}

impl IntoDomainError for SignInError {
    fn into_domain_error(self) -> DomainError {
        match self {
            Self::InvalidCodingPlan(message) => {
                DomainError::new(ErrorKind::InvalidArgument, codes::INVALID_REQUEST, message)
            }
            Self::CoreUnavailable(_) => DomainError::new(
                ErrorKind::Unavailable,
                codes::CORE_UNAVAILABLE,
                self.to_string(),
            ),
            Self::LaunchFailed(error) => {
                DomainError::new(ErrorKind::Internal, "", error.to_string())
            }
        }
    }
}

impl IntoDomainError for NormalizedModelError {
    fn into_domain_error(self) -> DomainError {
        let (kind, status) = if self.code == "credential_not_found" {
            (ErrorKind::NotFound, "404")
        } else if self.code == "credential_in_use" {
            (ErrorKind::FailedPrecondition, "409")
        } else if self.kind == "circuit_open" {
            (ErrorKind::Unavailable, "503")
        } else if PROVIDER_PROBE_ERROR_CODES.contains(&self.code.as_str()) {
            (ErrorKind::FailedPrecondition, "422")
        } else {
            (ErrorKind::InvalidArgument, "400")
        };
        let encoded = serde_json::to_string(&self);
        let error =
            DomainError::new(kind, self.code, self.message).with_detail("http_status", status);
        match encoded {
            Ok(value) => error.with_detail("normalized_error", value),
            Err(_) => error,
        }
    }
}

pub(crate) fn provider_already_connected(provider: &str) -> RequestError {
    RequestError::Model(NormalizedModelError {
        kind: "invalid_request".to_owned(),
        code: "provider_already_connected".to_owned(),
        message: format!("A credential for \"{provider}\" is already connected on this computer."),
        retryable: false,
        billing_mode: Some("byok_api".to_owned()),
        resets_at: None,
        http_status: None,
    })
}

pub(crate) fn credential_not_found() -> RequestError {
    RequestError::Model(NormalizedModelError {
        kind: "credential_missing".to_owned(),
        code: "credential_not_found".to_owned(),
        message: "That credential was not found on this computer.".to_owned(),
        retryable: false,
        billing_mode: None,
        resets_at: None,
        http_status: None,
    })
}
