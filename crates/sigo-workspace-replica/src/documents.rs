use crate::mutations::OutboxEntry;
use crate::sort_key::{document_short_id_from_id, generate_trailing_sort_key};
use crate::types::{CREATE_DOCUMENT_MUTATION, WorkspaceDocumentListItem};
use serde_json::Value;
use sigo_service_client::workspaces::WorkspaceRole;
use sigo_types::id::{AccountId, DocumentId, ProjectId};
use std::collections::HashMap;

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub fn create_workspace_document_list_item(
    id: DocumentId,
    title: String,
    parent_id: Option<DocumentId>,
    project_id: Option<ProjectId>,
    sort_key: Option<String>,
    icon: Option<String>,
    now: i64,
    actor_account_id: Option<AccountId>,
) -> WorkspaceDocumentListItem {
    let short_id = document_short_id_from_id(&id).unwrap_or_default();
    let sort_key = sort_key
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| generate_trailing_sort_key(None));
    WorkspaceDocumentListItem {
        id,
        short_id,
        parent_id,
        sort_key,
        project_id,
        title,
        icon,
        created_by: actor_account_id.clone(),
        last_edited_by: actor_account_id,
        last_edited_at: Some(now),
        deleted_at: None,
        deleted_by: None,
        deleted_by_name: None,
        delete_root_id: None,
        created_at: now,
        updated_at: now,
    }
}

/// Builds the optimistic metadata-only Document map from pending and recently-confirmed
/// `documents.create` outbox entries (matching `queuedDocuments` in `workspace-replica-documents.ts`).
pub fn queued_documents(
    entries: &[OutboxEntry],
    role: WorkspaceRole,
) -> HashMap<DocumentId, WorkspaceDocumentListItem> {
    let mut documents = HashMap::new();
    if role == WorkspaceRole::Guest {
        return documents;
    }
    for entry in entries {
        if entry.mutation.mutation_type != CREATE_DOCUMENT_MUTATION {
            continue;
        }
        let Some(obj) = entry.mutation.payload.as_object() else {
            continue;
        };
        let Some(id) = obj
            .get("id")
            .and_then(Value::as_str)
            .and_then(|id| id.parse::<DocumentId>().ok())
        else {
            continue;
        };
        if let Some(ref result) = entry.result
            && let Some(doc_val) = result.get("document")
            && let Ok(confirmed) =
                serde_json::from_value::<WorkspaceDocumentListItem>(doc_val.clone())
        {
            documents.insert(id.clone(), confirmed.with_defaults());
            continue;
        }
        let title = obj
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_owned();
        let parent_id = obj
            .get("parentId")
            .and_then(Value::as_str)
            .and_then(|id| id.parse().ok());
        let project_id = obj
            .get("projectId")
            .and_then(Value::as_str)
            .and_then(|id| id.parse().ok());
        let sort_key = obj
            .get("sortKey")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let icon = obj
            .get("icon")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty());
        documents.insert(
            id.clone(),
            create_workspace_document_list_item(
                id.clone(),
                title,
                parent_id,
                project_id,
                sort_key,
                icon,
                entry.queued_at,
                None,
            ),
        );
    }
    documents
}
