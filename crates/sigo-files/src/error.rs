//! Files domain error and its `DomainError` projection.

use sigo_rpc::Trailer;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};

#[derive(Debug, Clone)]
pub struct FilesError {
    pub kind: ErrorKind,
    pub code: &'static str,
    pub message: String,
}

impl FilesError {
    pub fn new(kind: ErrorKind, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            kind,
            code,
            message: message.into(),
        }
    }

    pub fn invalid_request(msg: impl Into<String>) -> Self {
        Self::new(ErrorKind::InvalidArgument, codes::INVALID_REQUEST, msg)
    }

    pub fn invalid_path(msg: impl Into<String>) -> Self {
        Self::new(ErrorKind::InvalidArgument, codes::INVALID_PATH, msg)
    }

    pub fn outside_root(msg: impl Into<String>) -> Self {
        Self::new(ErrorKind::PermissionDenied, codes::OUTSIDE_ROOT, msg)
    }

    pub fn root_not_found(msg: impl Into<String>) -> Self {
        Self::new(ErrorKind::NotFound, codes::ROOT_NOT_FOUND, msg)
    }

    pub fn terminal_not_found(msg: impl Into<String>) -> Self {
        Self::new(ErrorKind::NotFound, codes::TERMINAL_NOT_FOUND, msg)
    }

    pub fn not_found(msg: impl Into<String>) -> Self {
        Self::new(ErrorKind::NotFound, codes::NOT_FOUND, msg)
    }

    pub fn not_directory(msg: impl Into<String>) -> Self {
        Self::new(ErrorKind::FailedPrecondition, codes::NOT_DIRECTORY, msg)
    }

    pub fn not_file(msg: impl Into<String>) -> Self {
        Self::new(ErrorKind::FailedPrecondition, codes::NOT_FILE, msg)
    }

    pub fn sensitive_prefetch_denied() -> Self {
        Self::new(
            ErrorKind::PermissionDenied,
            codes::SENSITIVE_PREFETCH_DENIED,
            "Sensitive files cannot be prefetched.",
        )
    }

    pub fn cancelled() -> Self {
        Self::new(
            ErrorKind::Cancelled,
            codes::CANCELLED,
            "Operation cancelled.",
        )
    }

    pub fn timeout(msg: impl Into<String>) -> Self {
        Self::new(ErrorKind::DeadlineExceeded, codes::TIMEOUT, msg)
    }

    pub fn remote_machine_unsupported() -> Self {
        Self::new(
            ErrorKind::Unimplemented,
            codes::REMOTE_MACHINE_UNSUPPORTED,
            "Not available on remote machines",
        )
    }

    pub fn unavailable(msg: impl Into<String>) -> Self {
        Self::new(ErrorKind::Unavailable, codes::UNAVAILABLE, msg)
    }

    pub fn limit_exceeded(msg: impl Into<String>) -> Self {
        Self::new(ErrorKind::FailedPrecondition, codes::LIMIT_EXCEEDED, msg)
    }

    pub fn internal_error(msg: impl Into<String>) -> Self {
        Self::new(ErrorKind::Internal, codes::INTERNAL_ERROR, msg)
    }

    pub fn into_trailer(self) -> Trailer {
        DomainError::from(self).into()
    }
}

impl IntoDomainError for FilesError {
    fn into_domain_error(self) -> DomainError {
        DomainError::new(self.kind, self.code, self.message)
    }
}
