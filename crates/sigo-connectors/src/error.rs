//! Connectors domain errors and their `DomainError` projections.

use sigo_store::StoreError;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::id::{ConnectionId, IdError};

use crate::http::{ConnectorClientError, ConnectorHttpError};
use crate::store::{ConnectorStoreError, UNREADABLE_CREDENTIAL};
use crate::vault::VaultError;

/// Failure from the Connectors store, vault, or HTTP boundary.
#[derive(Debug, thiserror::Error)]
pub enum ConnectorsError {
    #[error("{0}")]
    Store(#[from] StoreError),
    #[error("{0}")]
    ConnectorStore(#[from] ConnectorStoreError),
    #[error("{0}")]
    Vault(#[from] VaultError),
    #[error("{0}")]
    HttpClient(#[from] ConnectorClientError),
    #[error("{0}")]
    Http(#[from] ConnectorHttpError),
    #[error("{0}")]
    InvalidRequest(String),
    #[error("{message}")]
    InvalidId {
        message: &'static str,
        #[source]
        source: IdError,
    },
    #[error("{message}")]
    InvalidUrl {
        message: &'static str,
        #[source]
        source: url::ParseError,
    },
    #[error("Invalid args_json.")]
    InvalidArguments(#[source] serde_json::Error),
    #[error("Connection \"{0}\" not found.")]
    ConnectionNotFound(ConnectionId),
    #[error("OAuth state is missing, expired, or already used.")]
    InvalidOAuthState,
    #[error("OAuth response omitted access_token.")]
    MissingAccessToken,
    #[error("{UNREADABLE_CREDENTIAL}")]
    UnreadableCredential(#[source] ConnectorStoreError),
    #[error("{0}")]
    ManifestChanged(&'static str),
}

impl IntoDomainError for ConnectorsError {
    fn into_domain_error(self) -> DomainError {
        match self {
            Self::InvalidRequest(_)
            | Self::InvalidId { .. }
            | Self::InvalidUrl { .. }
            | Self::InvalidArguments(_) => DomainError::new(
                ErrorKind::InvalidArgument,
                codes::INVALID_REQUEST,
                self.to_string(),
            ),
            Self::ConnectionNotFound(_) => DomainError::new(
                ErrorKind::NotFound,
                codes::CONNECTION_NOT_FOUND,
                self.to_string(),
            ),
            Self::InvalidOAuthState => DomainError::new(
                ErrorKind::InvalidArgument,
                codes::INVALID_OAUTH_STATE,
                self.to_string(),
            ),
            Self::ManifestChanged(_) => DomainError::new(
                ErrorKind::FailedPrecondition,
                codes::MANIFEST_CHANGED_DURING_REVIEW,
                self.to_string(),
            ),
            Self::MissingAccessToken | Self::UnreadableCredential(_) => DomainError::new(
                ErrorKind::Unauthenticated,
                codes::AUTH_FAILED,
                self.to_string(),
            ),
            Self::Http(ConnectorHttpError::AuthFailed { message, .. }) => {
                DomainError::new(ErrorKind::Unauthenticated, codes::AUTH_FAILED, message)
            }
            Self::Http(error) if error.is_local() => DomainError::new(
                ErrorKind::InvalidArgument,
                codes::INVALID_REQUEST,
                error.to_string(),
            ),
            Self::Http(error) => DomainError::new(
                ErrorKind::Unavailable,
                codes::UPSTREAM_ERROR,
                error.to_string(),
            ),
            Self::ConnectorStore(ConnectorStoreError::CorruptedCredential) => DomainError::new(
                ErrorKind::Unauthenticated,
                "connection_reauth_required",
                UNREADABLE_CREDENTIAL,
            ),
            Self::Store(_) | Self::ConnectorStore(_) | Self::Vault(_) | Self::HttpClient(_) => {
                DomainError::new(ErrorKind::Internal, "", self.to_string())
            }
        }
    }
}
