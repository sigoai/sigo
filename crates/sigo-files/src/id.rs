//! Identities scoped to the Files service.

use std::str::FromStr;
use std::sync::Arc;

use sigo_types::id::WorkbenchSession;

use crate::FilesError;

/// Client-chosen cancellation key. The empty wire value disables explicit cancellation.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct FilesOperationId(Arc<str>);

impl FilesOperationId {
    pub fn from_wire(value: &str) -> Option<Self> {
        (!value.is_empty()).then(|| Self(value.into()))
    }
}

/// A client can name a Files session explicitly or use its authenticated caller's session.
/// Both forms share the same namespace for watch limits, visibility and open files.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct FilesSession(Arc<str>);

impl From<WorkbenchSession> for FilesSession {
    fn from(caller: WorkbenchSession) -> Self {
        Self(caller.to_string().into())
    }
}

impl FilesSession {
    pub(crate) fn for_call(requested: &str, caller: WorkbenchSession) -> Self {
        if requested.is_empty() {
            caller.into()
        } else {
            Self(requested.into())
        }
    }
}

/// Opaque Files root handle. Unknown handles are rejected by the root registry.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct RootHandle(Arc<str>);

impl FromStr for RootHandle {
    type Err = FilesError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        if value.is_empty() || value.len() > 128 {
            return Err(FilesError::invalid_request("Invalid root handle."));
        }
        Ok(Self(value.into()))
    }
}

impl RootHandle {
    pub(crate) fn new() -> Self {
        Self(uuid::Uuid::new_v4().to_string().into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}
