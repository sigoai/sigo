//! Files domain error and its `DomainError` projection.

use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use std::error::Error;
use std::sync::Arc;

#[derive(Debug, Clone)]
pub enum FilesError {
    Semantic(DomainError),
    Caused {
        error: DomainError,
        source: Arc<dyn Error + Send + Sync>,
    },
}

impl FilesError {
    pub fn new(kind: ErrorKind, code: &'static str, message: impl Into<String>) -> Self {
        Self::Semantic(DomainError::new(kind, code, message))
    }

    pub fn code(&self) -> &str {
        &self.domain().code
    }

    fn domain(&self) -> &DomainError {
        match self {
            Self::Semantic(error) | Self::Caused { error, .. } => error,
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

    pub fn with_source(self, source: impl Error + Send + Sync + 'static) -> Self {
        Self::Caused {
            error: self.into_domain_error(),
            source: Arc::new(source),
        }
    }
}

impl std::fmt::Display for FilesError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.domain().fmt(f)
    }
}

impl Error for FilesError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Semantic(_) => None,
            Self::Caused { source, .. } => Some(source.as_ref()),
        }
    }
}

impl IntoDomainError for FilesError {
    fn into_domain_error(self) -> DomainError {
        match self {
            Self::Semantic(error) | Self::Caused { error, .. } => error,
        }
    }
}
