//! Domain error and its `DomainError` projection.

use sigo_service_client::{DETAIL_REQUIRED_VERSION, ServiceError};
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct ReplicaError {
    pub kind: ErrorKind,
    pub code: &'static str,
    pub message: String,
    /// Contract version the Service requires, set with `sync_contract_mismatch` when known.
    pub required_version: Option<u32>,
    /// What to do, where the caller cannot know it.
    pub next: Option<&'static str>,
}

/// The Service refused this build's Workspace sync contract version (ADR-0090). Syncing stays
/// stopped until Sigo is updated; the replica and its queued changes stay on this device.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SyncContractMismatch {
    /// Absent when only the refusal itself was seen.
    pub required_version: Option<u32>,
}

impl From<SyncContractMismatch> for ReplicaError {
    fn from(mismatch: SyncContractMismatch) -> Self {
        let SyncContractMismatch { required_version } = mismatch;
        Self {
            required_version,
            ..Self::new(
                ErrorKind::FailedPrecondition,
                codes::SYNC_CONTRACT_MISMATCH,
                ServiceError::SyncContractMismatch { required_version }.to_string(),
            )
        }
    }
}

impl ReplicaError {
    pub fn new(kind: ErrorKind, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            kind,
            code,
            message: message.into(),
            required_version: None,
            next: None,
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

    /// For a command that decides from the rows. Reading stays possible (ADR-0132).
    pub fn not_confirmed() -> Self {
        Self {
            next: Some(
                "Check the connection to the Service, then run the same command again. sigo task list \
                 shows what this computer knew last.",
            ),
            ..Self::new(
                ErrorKind::Unavailable,
                codes::SYNC_PENDING,
                "The Service did not answer, so the Tasks on this computer may be out of date.",
            )
        }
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
        let error = DomainError::new(self.kind, self.code, self.message);
        let error = match self.required_version {
            Some(version) => error.with_detail(DETAIL_REQUIRED_VERSION, version.to_string()),
            None => error,
        };
        match self.next {
            Some(next) => error.with_detail("next", next),
            None => error,
        }
    }
}
