//! Connectors domain errors and their `DomainError` projections.

use sigo_store::StoreError;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};

use crate::http::ConnectorClientError;
use crate::store::ConnectorStoreError;
use crate::vault::VaultError;

/// Failure from the Connectors store, vault, or HTTP boundary.
#[derive(Debug, thiserror::Error)]
pub enum ConnectorsError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    ConnectorStore(#[from] ConnectorStoreError),
    #[error(transparent)]
    Vault(#[from] VaultError),
    #[error(transparent)]
    HttpClient(#[from] ConnectorClientError),
}

impl IntoDomainError for ConnectorsError {
    fn into_domain_error(self) -> DomainError {
        match self {
            Self::ConnectorStore(ConnectorStoreError::CorruptedCredential) => DomainError::new(
                ErrorKind::Unauthenticated,
                "connection_reauth_required",
                "The stored credential could not be read. Reconnect to continue.",
            ),
            other => DomainError::new(ErrorKind::Internal, "", other.to_string()),
        }
    }
}
