//! Domain error and its `DomainError` projection.

use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct ReplicaError {
    pub kind: ErrorKind,
    pub code: &'static str,
    pub message: String,
}

impl ReplicaError {
    pub fn new(kind: ErrorKind, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            kind,
            code,
            message: message.into(),
        }
    }

    pub fn sign_in_required() -> Self {
        Self::new(
            ErrorKind::Unauthenticated,
            codes::SIGN_IN_REQUIRED,
            "Sign in to synchronize your Workspaces.",
        )
    }

    pub fn account_mismatch() -> Self {
        Self::new(
            ErrorKind::FailedPrecondition,
            codes::ACCOUNT_MISMATCH,
            "This Computer is linked to a different account or Service.",
        )
    }

    pub fn unavailable_workspace() -> Self {
        Self::new(
            ErrorKind::InvalidArgument,
            codes::USAGE,
            "That Workspace is unavailable in the replica.",
        )
    }

    pub fn sync_pending() -> Self {
        Self::new(
            ErrorKind::FailedPrecondition,
            codes::SYNC_PENDING,
            "The Workspace replica is waiting for its first synchronization.",
        )
    }

    pub fn unreadable_sync_data() -> Self {
        Self::new(
            ErrorKind::Internal,
            codes::SERVICE_RESPONSE_INVALID,
            "The Service sent Workspace data this Sigo build cannot read. Run `sigo update`, then try again.",
        )
    }

    pub fn usage(msg: impl Into<String>) -> Self {
        Self::new(ErrorKind::InvalidArgument, codes::USAGE, msg)
    }

    pub fn failed(msg: impl Into<String>) -> Self {
        Self::new(ErrorKind::Internal, codes::FAILED, msg)
    }
}

impl IntoDomainError for ReplicaError {
    fn into_domain_error(self) -> DomainError {
        DomainError::new(self.kind, self.code, self.message)
    }
}
