use serde::Serialize;
use sigo_host_core::LocalClientError;
use sigo_service_client::workspaces::{Workspace as ServiceWorkspace, WorkspaceRole};
use sigo_types::id::{IdError, TaskId, WorkspaceId};
use uuid::Uuid;

use crate::codes::ErrorCode;
use crate::output::CliError;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: WorkspaceId,
    pub name: String,
    pub key: String,
    pub color: String,
    pub version: i64,
    pub role: WorkspaceRole,
    pub member_count: i64,
    pub members_can_invite: bool,
    pub can_invite: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

impl TryFrom<ServiceWorkspace> for Workspace {
    type Error = IdError;

    fn try_from(entry: ServiceWorkspace) -> Result<Self, IdError> {
        Ok(Self {
            id: entry.id.parse()?,
            name: entry.name,
            key: entry.key,
            color: entry.color,
            version: entry.version,
            role: entry.role,
            member_count: entry.member_count,
            members_can_invite: entry.members_can_invite,
            can_invite: entry.can_invite,
            created_at: entry.created_at,
            updated_at: entry.updated_at,
        })
    }
}

pub struct ResolvedTask {
    pub status: String,
    pub workspace_id: WorkspaceId,
    pub task_id: TaskId,
}

pub(super) fn invalid_replica_id(err: &IdError) -> LocalClientError {
    LocalClientError::Rpc(err.to_string())
}

pub(super) fn invalid_service_id(_: IdError) -> CliError {
    CliError::new(
        ErrorCode::Failed,
        "Could not read your Workspace from the Service.",
        "sigo workspace list",
    )
}

pub(crate) fn new_id<T: std::str::FromStr<Err = IdError>>() -> Result<T, CliError> {
    Uuid::new_v4().to_string().parse().map_err(|err: IdError| {
        CliError::new(ErrorCode::Failed, err.to_string(), "sigo workspace list")
    })
}
