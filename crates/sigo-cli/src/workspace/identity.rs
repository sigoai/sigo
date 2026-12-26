use sigo_daemon_client::LocalClientError;
pub use sigo_service_client::workspaces::Workspace;
use sigo_types::id::{IdError, TaskId, WorkspaceId};
use uuid::Uuid;

use crate::codes::ErrorCode;
use crate::output::CliError;

pub struct ResolvedTask {
    pub status: String,
    pub workspace_id: WorkspaceId,
    pub task_id: TaskId,
}

pub(super) fn invalid_replica_id(err: &IdError) -> LocalClientError {
    LocalClientError::InvalidId(err.clone())
}

pub(crate) fn new_id<T: std::str::FromStr<Err = IdError>>() -> Result<T, CliError> {
    Uuid::new_v4().to_string().parse().map_err(|err: IdError| {
        CliError::new(ErrorCode::Failed, err.to_string(), "sigo workspace list")
    })
}
