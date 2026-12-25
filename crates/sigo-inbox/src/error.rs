//! Public Inbox domain error and its shared `DomainError` projection.

use sigo_store::StoreError;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};

/// Failure from an Inbox domain store or invariant.
#[derive(Debug, thiserror::Error)]
pub enum InboxError {
    #[error(transparent)]
    Store(#[from] StoreError),
}

impl IntoDomainError for InboxError {
    fn into_domain_error(self) -> DomainError {
        match self {
            Self::Store(err) => DomainError::new(ErrorKind::Internal, "", err.to_string()),
        }
    }
}
