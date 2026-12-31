//! Identities scoped to the Files service.

use std::str::FromStr;
use std::sync::Arc;

use sigo_types::id::WorkbenchSession;

use crate::FilesError;

/// Cancellation key scoped to the authenticated caller. An empty wire value disables it.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct FilesOperationId {
    caller: WorkbenchSession,
    key: Arc<str>,
}

impl FilesOperationId {
    pub fn from_wire(value: &str, caller: WorkbenchSession) -> Option<Self> {
        (!value.is_empty()).then(|| Self {
            caller,
            key: value.into(),
        })
    }
}

/// A client can name a Files session within its own authenticated caller's scope.
/// The default name and its explicit spelling count toward the same watch limits.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct FilesSession {
    caller: WorkbenchSession,
    name: Arc<str>,
}

impl From<WorkbenchSession> for FilesSession {
    fn from(caller: WorkbenchSession) -> Self {
        Self::for_call("", caller)
    }
}

impl FilesSession {
    pub(crate) fn for_call(requested: &str, caller: WorkbenchSession) -> Self {
        let name = if requested.is_empty() {
            caller.to_string().into()
        } else {
            requested.into()
        };
        Self { caller, name }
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
