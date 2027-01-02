//! Workspace access notices for Accounts that need Lark verification.

use http::StatusCode;
use serde::Deserialize;
use sigo_types::id::WorkspaceId;

use super::parse_rest_response;
use crate::ServiceClient;
use crate::error::ServiceResult;

/// A paused membership is separate from the active catalog and grants no access.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct WorkspaceVerification {
    pub id: WorkspaceId,
    pub name: String,
    pub key: String,
    /// An older Service does not send it.
    #[serde(default)]
    pub address: Option<String>,
    pub company: String,
    pub removed: bool,
    status: VerificationStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum VerificationStatus {
    Pending,
    Paused,
}

impl ServiceClient {
    /// Lists only memberships which require Lark verification before access can resume.
    pub async fn paused_workspaces(
        &self,
        bearer: &str,
    ) -> ServiceResult<Vec<WorkspaceVerification>> {
        #[derive(Deserialize)]
        struct Access {
            workspaces: Vec<WorkspaceVerification>,
        }
        let url = self.endpoint("/v1/lark/access")?;
        let response = self.http().get(url).bearer_auth(bearer).send().await?;
        if response.status() == StatusCode::NOT_FOUND {
            return Ok(Vec::new());
        }
        let access: Access = parse_rest_response(response).await?;
        Ok(access
            .workspaces
            .into_iter()
            .filter(|item| item.status == VerificationStatus::Paused)
            .collect())
    }
}
