//! Document editing HTTP endpoints (`GET`/`POST /v1/workspaces/:ws/rooms/document-body%3A<id>/document`).

use serde::{Deserialize, Serialize};
use sigo_types::id::{DocumentId, WorkspaceId};

use crate::ServiceClient;
use crate::error::{ServiceError, ServiceResult};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocumentEditSnapshot {
    #[serde(skip)]
    pub recovery_generation: i64,
    pub base: String,
    pub markdown: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConflictChoice {
    Mine,
    Theirs,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocumentConflictDecision {
    pub id: u64,
    pub fingerprint: String,
    pub choice: ConflictChoice,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SaveDocumentEditInput {
    #[serde(skip)]
    pub recovery_generation: i64,
    pub base: String,
    pub markdown: String,
    pub decisions: Vec<DocumentConflictDecision>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct DocumentBlockConflict {
    pub id: u64,
    pub fingerprint: String,
    pub mine: String,
    pub theirs: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DocumentEditErrorCode {
    NotFound,
    ReadOnly,
    InvalidEdit,
    SizeLimitExceeded,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum SaveDocumentEditResult {
    Saved {
        markdown: String,
    },
    Conflict {
        conflicts: Vec<DocumentBlockConflict>,
    },
    Error {
        code: DocumentEditErrorCode,
        message: String,
    },
}

pub(crate) fn document_edit_path(workspace_id: &WorkspaceId, document_id: &DocumentId) -> String {
    format!("/v1/workspaces/{workspace_id}/rooms/document-body%3A{document_id}/document")
}

impl ServiceClient {
    pub async fn get_document_edit(
        &self,
        bearer: &str,
        workspace_id: &WorkspaceId,
        document_id: &DocumentId,
    ) -> ServiceResult<DocumentEditSnapshot> {
        let url = self.endpoint(&document_edit_path(workspace_id, document_id))?;
        let generation = self.workspace_generation(bearer, workspace_id).await?;
        let response = self
            .http()
            .get(url)
            .bearer_auth(bearer)
            .header("x-sigo-recovery-generation", generation)
            .header("Sigo-Collab-Contract", "2")
            .send()
            .await?;
        match response.status().as_u16() {
            200 => response
                .json::<DocumentEditSnapshot>()
                .await
                .map(|snapshot| DocumentEditSnapshot {
                    recovery_generation: generation,
                    ..snapshot
                })
                .map_err(ServiceError::invalid_http_response),
            401 => Err(ServiceError::Unauthorized),
            403 => Err(ServiceError::Forbidden { code: None }),
            404 => Err(ServiceError::NotFound),
            429 => Err(ServiceError::RateLimited),
            status => Err(ServiceError::Status {
                status,
                code: None,
                message: None,
            }),
        }
    }

    pub async fn save_document_edit(
        &self,
        bearer: &str,
        workspace_id: &WorkspaceId,
        document_id: &DocumentId,
        input: &SaveDocumentEditInput,
    ) -> ServiceResult<SaveDocumentEditResult> {
        let url = self.endpoint(&document_edit_path(workspace_id, document_id))?;
        let response = self
            .http()
            .post(url)
            .bearer_auth(bearer)
            .header("x-sigo-recovery-generation", input.recovery_generation)
            .header("Sigo-Collab-Contract", "2")
            .json(input)
            .send()
            .await?;
        let status = response.status().as_u16();
        match status {
            401 => Err(ServiceError::Unauthorized),
            429 => Err(ServiceError::RateLimited),
            200 | 409 => response
                .json::<SaveDocumentEditResult>()
                .await
                .map_err(ServiceError::invalid_http_response),
            400 | 403 | 404 | 413 => {
                let text = response.text().await.unwrap_or_default();
                if let Ok(parsed) = serde_json::from_str::<SaveDocumentEditResult>(&text) {
                    return Ok(parsed);
                }
                let code = serde_json::from_str::<serde_json::Value>(&text)
                    .ok()
                    .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_owned));
                match status {
                    403 => Err(ServiceError::Forbidden { code }),
                    404 => Err(ServiceError::NotFound),
                    _ => Err(ServiceError::Status {
                        status,
                        code,
                        message: None,
                    }),
                }
            }
            _ => Err(ServiceError::Status {
                status,
                code: None,
                message: None,
            }),
        }
    }
}
