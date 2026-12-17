//! Typed domain errors emitted by the Skills service and mapped to stable RPC trailers.

use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use thiserror::Error;

/// Typed domain errors emitted by `SkillsServiceState` and mapped to stable RPC trailers.
#[derive(Debug, Error)]
pub enum SkillError {
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    OfficialReadOnly(String),
    #[error("{0}")]
    CheckoutReadOnly(String),
    #[error("{0}")]
    SlugConflict(String),
    #[error("{0}")]
    InvalidSkill(String),
    #[error("{0}")]
    InvalidRequest(String),
    #[error("storage error: {0}")]
    Store(#[from] sigo_store::StoreError),
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("filesystem error: {0}")]
    Io(#[from] std::io::Error),
}

impl IntoDomainError for SkillError {
    fn into_domain_error(self) -> DomainError {
        match self {
            Self::NotFound(msg) => {
                DomainError::new(ErrorKind::NotFound, codes::SKILL_NOT_FOUND, msg)
            }
            Self::OfficialReadOnly(msg) => DomainError::new(
                ErrorKind::AlreadyExists,
                codes::OFFICIAL_SKILL_READ_ONLY,
                msg,
            ),
            Self::CheckoutReadOnly(msg) => DomainError::new(
                ErrorKind::FailedPrecondition,
                codes::CHECKOUT_SKILL_READ_ONLY,
                msg,
            ),
            Self::SlugConflict(msg) => {
                DomainError::new(ErrorKind::AlreadyExists, codes::SLUG_CONFLICT, msg)
            }
            Self::InvalidSkill(msg) => {
                DomainError::new(ErrorKind::InvalidArgument, codes::INVALID_SKILL, msg)
            }
            Self::InvalidRequest(msg) => {
                DomainError::new(ErrorKind::InvalidArgument, codes::INVALID_REQUEST, msg)
            }
            Self::Store(err) => DomainError::new(ErrorKind::Internal, "", err.to_string()),
            Self::Sqlite(err) => DomainError::new(ErrorKind::Internal, "", err.to_string()),
            Self::Io(err) => DomainError::new(ErrorKind::Internal, "", err.to_string()),
        }
    }
}

impl SkillError {
    pub fn to_trailer(self) -> Trailer {
        let _ = StatusCode::Ok;
        Trailer::from(self.into_domain_error())
    }
}
