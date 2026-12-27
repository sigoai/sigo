//! Connectors domain errors and their `DomainError` projections.

use sigo_store::StoreError;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::id::{ConnectionId, IdError};

use crate::config::AddedServerPlan;
use crate::http::{ConnectorClientError, ConnectorHttpError};
use crate::oauth::OAuthError;
use crate::store::{ConnectorStoreError, UNREADABLE_CREDENTIAL};
use crate::vault::VaultError;

/// Failure from the Connectors store, vault, or HTTP boundary, or a request that cannot be done. The
/// messages are for the owner and name the next step.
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
    /// A refresh that several calls waited for failed on this computer.
    #[error("{0}")]
    Refresh(#[source] std::sync::Arc<ConnectorsError>),
    #[error("{0}")]
    Task(#[from] tokio::task::JoinError),
    #[error("{0}")]
    StoredAddress(#[source] url::ParseError),
    #[error("{0}")]
    Internal(&'static str),
    #[error("{0}")]
    InvalidRequest(String),
    #[error("{message}")]
    InvalidId {
        message: &'static str,
        #[source]
        source: IdError,
    },
    #[error("{0} Enter an address that starts with https://.")]
    InvalidAddress(#[source] ConnectorHttpError),
    #[error("Invalid args_json.")]
    InvalidArguments(#[source] serde_json::Error),
    /// What the owner entered is no address of a remote server.
    #[error("{0}")]
    UnsupportedAddress(&'static str),
    #[error("Connection \"{0}\" not found.")]
    ConnectionNotFound(ConnectionId),
    #[error("{0}")]
    InvalidOAuthState(String),
    #[error("{0}")]
    AuthFailed(String),
    /// The sign-in could not be refreshed now.
    #[error("{0}")]
    NotRefreshed(String),
    #[error("{message}")]
    SignInFailed {
        message: String,
        #[source]
        source: Option<OAuthError>,
    },
    #[error(
        "This computer could not reach {service} to sign in. Check its connection, then try again."
    )]
    SignInUnreachable {
        service: String,
        #[source]
        source: OAuthError,
    },
    /// The service or server is one that Sigo cannot use this way.
    #[error("{0}")]
    Unsupported(String),
    #[error(
        "You signed in as {signed_in}, but this connection is for {expected}. Sign in as {expected} to repair it."
    )]
    AccountMismatch { signed_in: String, expected: String },
    #[error(
        "The server lets nobody in without a sign-in. Choose Find out for me, or paste a token."
    )]
    SignInRequired,
    #[error("The server does not say how to sign in. Paste a token from the people who run it.")]
    TokenRequired,
    #[error("{0}")]
    ServerUnreachable(String),
    #[error("{0}")]
    NotMcpServer(&'static str),
    #[error(
        "Your {} plan has room for {} added by URL. Disconnect one you no longer use, or compare plans. Services from the list do not count.",
        .0.name,
        servers(.0.servers)
    )]
    LimitExceeded(AddedServerPlan),
    #[error("{0}")]
    ManifestChanged(&'static str),
}

fn servers(count: u32) -> String {
    match count {
        1 => "1 server".to_owned(),
        count => format!("{count} servers"),
    }
}

impl ConnectorsError {
    fn kind_and_code(&self) -> (ErrorKind, &'static str) {
        match self {
            Self::InvalidRequest(_)
            | Self::InvalidId { .. }
            | Self::InvalidAddress(_)
            | Self::InvalidArguments(_) => (ErrorKind::InvalidArgument, codes::INVALID_REQUEST),
            Self::UnsupportedAddress(_) => (ErrorKind::InvalidArgument, codes::UNSUPPORTED),
            Self::InvalidOAuthState(_) => (ErrorKind::InvalidArgument, codes::INVALID_OAUTH_STATE),
            Self::ConnectionNotFound(_) => (ErrorKind::NotFound, codes::CONNECTION_NOT_FOUND),
            Self::AuthFailed(_) | Self::Http(ConnectorHttpError::AuthFailed { .. }) => {
                (ErrorKind::Unauthenticated, codes::AUTH_FAILED)
            }
            Self::ConnectorStore(ConnectorStoreError::CorruptedCredential) => {
                (ErrorKind::Unauthenticated, "connection_reauth_required")
            }
            Self::Http(error) if error.is_local() => {
                (ErrorKind::InvalidArgument, codes::INVALID_REQUEST)
            }
            Self::Http(_) | Self::NotRefreshed(_) => {
                (ErrorKind::Unavailable, codes::UPSTREAM_ERROR)
            }
            Self::SignInFailed { .. } => (ErrorKind::FailedPrecondition, codes::SIGN_IN_FAILED),
            Self::SignInUnreachable { .. } => (ErrorKind::Unavailable, codes::SIGN_IN_FAILED),
            Self::Unsupported(_) => (ErrorKind::FailedPrecondition, codes::UNSUPPORTED),
            Self::AccountMismatch { .. } => {
                (ErrorKind::FailedPrecondition, codes::ACCOUNT_MISMATCH)
            }
            Self::SignInRequired => (ErrorKind::FailedPrecondition, codes::SIGN_IN_REQUIRED),
            Self::TokenRequired => (ErrorKind::FailedPrecondition, codes::TOKEN_REQUIRED),
            Self::ServerUnreachable(_) => (ErrorKind::Unavailable, codes::SERVER_UNREACHABLE),
            Self::NotMcpServer(_) => (ErrorKind::FailedPrecondition, codes::NOT_MCP_SERVER),
            Self::LimitExceeded(_) => (ErrorKind::FailedPrecondition, codes::LIMIT_EXCEEDED),
            Self::ManifestChanged(_) => (
                ErrorKind::FailedPrecondition,
                codes::MANIFEST_CHANGED_DURING_REVIEW,
            ),
            Self::Store(_)
            | Self::ConnectorStore(_)
            | Self::Vault(_)
            | Self::HttpClient(_)
            | Self::Refresh(_)
            | Self::Task(_)
            | Self::StoredAddress(_)
            | Self::Internal(_) => (ErrorKind::Internal, ""),
        }
    }
}

impl IntoDomainError for ConnectorsError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = self.kind_and_code();
        let message = match self {
            Self::Http(ConnectorHttpError::AuthFailed { message, .. }) => message,
            Self::ConnectorStore(ConnectorStoreError::CorruptedCredential) => {
                UNREADABLE_CREDENTIAL.to_owned()
            }
            error => error.to_string(),
        };
        DomainError::new(kind, code, message)
    }
}
