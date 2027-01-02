//! Current recovery status and generation checks for Workspace clients.

use serde::{Deserialize, Serialize};
use sigo_types::BoxFuture;
use sigo_types::id::WorkspaceId;

use super::{WORKSPACES_PATH, parse_rest_response};
use crate::ServiceClient;
use crate::error::{ServiceError, ServiceResult};

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRecoveryStatus {
    pub version: u32,
    pub phase: String,
    pub recovery_generation: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeline: Option<RecoveryTimeline>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryTimeline {
    pub point_at: i64,
    pub frozen_at: i64,
    pub updated_at: i64,
}

impl ServiceClient {
    /// Reauthorize this Workspace before opening a sync session or starting a new write.
    pub fn workspace_generation<'a>(
        &'a self,
        bearer: &'a str,
        workspace_id: &'a WorkspaceId,
    ) -> BoxFuture<'a, ServiceResult<i64>> {
        Box::pin(async move {
            let status = self.workspace_recovery(bearer, workspace_id).await?;
            if status.phase != "open" {
                return Err(ServiceError::Status {
                    status: 503,
                    code: Some("workspace_recovering".into()),
                    message: Some("Workspace recovery is in progress. Retry later.".into()),
                });
            }
            Ok(status.recovery_generation)
        })
    }

    pub async fn workspace_recovery(
        &self,
        bearer: &str,
        workspace_id: &WorkspaceId,
    ) -> ServiceResult<WorkspaceRecoveryStatus> {
        let url = self.endpoint(&format!("{WORKSPACES_PATH}/{workspace_id}/recovery"))?;
        let response = self.http().get(url).bearer_auth(bearer).send().await?;
        match response.status().as_u16() {
            403 => return Err(ServiceError::Forbidden { code: None }),
            404 => {
                // Older Services have no status endpoint. Never purge offline work on that signal alone.
                if self
                    .list_workspaces(bearer)
                    .await?
                    .iter()
                    .any(|w| w.id == *workspace_id)
                {
                    return Err(ServiceError::SyncContractMismatch {
                        required_version: None,
                    });
                }
                return Err(ServiceError::NotFound);
            }
            426 => {
                return Err(ServiceError::SyncContractMismatch {
                    required_version: None,
                });
            }
            _ => {}
        }
        let status: WorkspaceRecoveryStatus = parse_rest_response(response).await?;
        if status.version != 1
            || !matches!(
                status.phase.as_str(),
                "freezing" | "frozen" | "smoke" | "open"
            )
            || status.timeline.as_ref().is_some_and(|t| {
                t.point_at < 0
                    || t.point_at > t.frozen_at
                    || t.frozen_at > t.updated_at
                    || t.updated_at > 8_640_000_000_000_000
            })
            || !(1..=9_007_199_254_740_991).contains(&status.recovery_generation)
        {
            return Err(ServiceError::SyncContractMismatch {
                required_version: None,
            });
        }
        Ok(status)
    }
}
