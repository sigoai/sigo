//! Layered error contract shared by the RPC, HTTP, and CLI boundaries.
//!
//! Domain crates keep narrow `thiserror` enums and project them with [`IntoDomainError`]. Each
//! boundary then maps [`DomainError`] exactly once.

pub mod codes;

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::fmt;

/// Transport-neutral error category, one per non-`Ok` `sigo.rpc.v1.StatusCode`.
///
/// Deliberately exhaustive: adding a category must break every boundary mapping.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ErrorKind {
    Cancelled,
    InvalidArgument,
    DeadlineExceeded,
    NotFound,
    AlreadyExists,
    PermissionDenied,
    Unauthenticated,
    FailedPrecondition,
    Conflict,
    Unimplemented,
    Internal,
    Unavailable,
}

impl ErrorKind {
    /// Every kind, in `StatusCode` order.
    pub const ALL: [Self; 12] = [
        Self::Cancelled,
        Self::InvalidArgument,
        Self::DeadlineExceeded,
        Self::NotFound,
        Self::AlreadyExists,
        Self::PermissionDenied,
        Self::Unauthenticated,
        Self::FailedPrecondition,
        Self::Conflict,
        Self::Unimplemented,
        Self::Internal,
        Self::Unavailable,
    ];

    /// Stable snake_case name, matching the `StatusCode` value without its `STATUS_CODE_` prefix.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Cancelled => "cancelled",
            Self::InvalidArgument => "invalid_argument",
            Self::DeadlineExceeded => "deadline_exceeded",
            Self::NotFound => "not_found",
            Self::AlreadyExists => "already_exists",
            Self::PermissionDenied => "permission_denied",
            Self::Unauthenticated => "unauthenticated",
            Self::FailedPrecondition => "failed_precondition",
            Self::Conflict => "conflict",
            Self::Unimplemented => "unimplemented",
            Self::Internal => "internal",
            Self::Unavailable => "unavailable",
        }
    }
}

impl fmt::Display for ErrorKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Structured error exchanged at crate and process boundaries.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct DomainError {
    pub kind: ErrorKind,
    /// Stable machine-readable domain code; owned only when received from a peer.
    pub code: Cow<'static, str>,
    pub message: String,
    pub details: BTreeMap<String, String>,
}

impl DomainError {
    pub fn new(
        kind: ErrorKind,
        code: impl Into<Cow<'static, str>>,
        message: impl Into<String>,
    ) -> Self {
        Self {
            kind,
            code: code.into(),
            message: message.into(),
            details: BTreeMap::new(),
        }
    }

    /// Adds one structured detail, replacing any previous value for `key`.
    #[must_use]
    pub fn with_detail(mut self, key: impl Into<String>, value: impl Into<String>) -> Self {
        self.details.insert(key.into(), value.into());
        self
    }
}

/// Projects a crate's narrow error onto the shared contract.
///
/// Implementing it also provides `From<Self> for DomainError`, so `?` works at a boundary.
pub trait IntoDomainError {
    fn into_domain_error(self) -> DomainError;
}

impl<E: IntoDomainError> From<E> for DomainError {
    fn from(err: E) -> Self {
        err.into_domain_error()
    }
}
