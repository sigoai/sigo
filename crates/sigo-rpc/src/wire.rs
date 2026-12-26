//! `sigo.rpc.v1` wire types. This crate is the only one that generates them (ADR-0081).

use std::collections::HashMap;

use sigo_types::error::{DomainError, ErrorKind};

use crate::error::RpcError;

include!(concat!(env!("OUT_DIR"), "/sigo.rpc.v1.rs"));

impl Trailer {
    pub fn ok() -> Self {
        Self {
            status: StatusCode::Ok as i32,
            domain_code: String::new(),
            message: String::new(),
            details: HashMap::new(),
        }
    }

    pub fn error(
        status: StatusCode,
        domain_code: impl Into<String>,
        message: impl Into<String>,
    ) -> Self {
        Self {
            status: status as i32,
            domain_code: domain_code.into(),
            message: message.into(),
            details: HashMap::new(),
        }
    }

    pub fn with_details(mut self, details: HashMap<String, String>) -> Self {
        self.details = details;
        self
    }

    pub fn status_code(&self) -> StatusCode {
        StatusCode::try_from(self.status).unwrap_or(StatusCode::Unspecified)
    }

    pub fn into_rpc_error(self) -> RpcError {
        RpcError::Status {
            status: self.status,
            domain_code: self.domain_code,
            message: self.message,
            details: self.details,
        }
    }
}

/// The only projection of the shared error contract onto the RPC wire. It has no wildcard arm, so a
/// new `ErrorKind` fails to compile here.
impl From<ErrorKind> for StatusCode {
    fn from(kind: ErrorKind) -> Self {
        match kind {
            ErrorKind::Cancelled => StatusCode::Cancelled,
            ErrorKind::InvalidArgument => StatusCode::InvalidArgument,
            ErrorKind::DeadlineExceeded => StatusCode::DeadlineExceeded,
            ErrorKind::NotFound => StatusCode::NotFound,
            ErrorKind::AlreadyExists => StatusCode::AlreadyExists,
            ErrorKind::PermissionDenied => StatusCode::PermissionDenied,
            ErrorKind::Unauthenticated => StatusCode::Unauthenticated,
            ErrorKind::FailedPrecondition => StatusCode::FailedPrecondition,
            ErrorKind::Conflict => StatusCode::Conflict,
            ErrorKind::Unimplemented => StatusCode::Unimplemented,
            ErrorKind::Internal => StatusCode::Internal,
            ErrorKind::Unavailable => StatusCode::Unavailable,
        }
    }
}

impl From<DomainError> for Trailer {
    fn from(err: DomainError) -> Self {
        Self::error(err.kind.into(), err.code, err.message)
            .with_details(err.details.into_iter().collect())
    }
}
