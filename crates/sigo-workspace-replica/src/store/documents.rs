use rusqlite::{OptionalExtension, params};
use sigo_service_client::workspaces::WorkspaceRole;
use sigo_store::StoreError;
use sigo_types::id::DocumentId;
use sigo_types::id::WorkspaceId;
use sigo_types::time::UnixMs;
use std::collections::HashMap;

use super::helpers::{read_task_checkpoint, read_workspace_tx};
use super::outbox::{is_receipt_revoked, read_mutation_overlay};
use crate::documents::queued_documents;
use crate::model::{DocumentListSnapshot, DocumentViewSnapshot, ReadContentError};
use crate::mutations::CacheInfo;
use crate::store::WorkspaceReplicaStore;
use crate::store::invalid_data;
use crate::types::{
    DOCUMENTS_COLLECTION, WorkspaceDocument, WorkspaceDocumentListItem, WorkspaceReplicaScope,
};

impl WorkspaceReplicaStore {
    pub async fn read_document_list(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
    ) -> Result<Result<DocumentListSnapshot, ReadContentError>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let now_ms = self.now_ms();
        self.backend
            .read(move |conn| {
                if is_receipt_revoked(conn, &scope_id, receipt_id.as_ref())? {
                    return Ok(Err(ReadContentError::WorkspaceUnavailable));
                }
                let Some(workspace) = read_workspace_tx(conn, &scope_id, &workspace_id)? else {
                    return Ok(Err(ReadContentError::WorkspaceUnavailable));
                };
                let Some((seq, synced_at)) = read_task_checkpoint(conn, &scope_id, &workspace_id)?
                else {
                    return Ok(Err(ReadContentError::SyncPending));
                };
                let cache = CacheInfo {
                    synced_at: UnixMs(synced_at),
                    age_ms: (now_ms - synced_at).max(0),
                };
                let overlay = if workspace.role == WorkspaceRole::Guest {
                    Vec::new()
                } else {
                    read_mutation_overlay(conn, &scope_id, &workspace_id, seq)?
                };
                let queued = queued_documents(&overlay, workspace.role);
                let mut documents: HashMap<DocumentId, WorkspaceDocumentListItem> = HashMap::new();
                for item in queued.into_values() {
                    if item.deleted_at.is_none() {
                        documents.insert(item.id.clone(), item);
                    }
                }
                let mut stmt = conn.prepare(
                    "SELECT data
                 FROM replica_entities
                 WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3",
                )?;
                let rows = stmt.query_map(
                    params![scope_id, workspace.id.as_str(), DOCUMENTS_COLLECTION],
                    |r| r.get::<_, String>(0),
                )?;
                for raw in rows {
                    let text = raw?;
                    let item: WorkspaceDocumentListItem = serde_json::from_str::<
                        WorkspaceDocumentListItem,
                    >(&text)
                    .map_err(|err| invalid_data(format!("invalid document list item: {err}")))?
                    .with_defaults();
                    if item.deleted_at.is_none() {
                        documents.insert(item.id.clone(), item);
                    } else {
                        documents.remove(&item.id);
                    }
                }
                Ok(Ok(DocumentListSnapshot {
                    workspace,
                    documents: documents.into_values().collect(),
                    cache,
                }))
            })
            .await
    }
    pub async fn read_document_view(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        document_id: &DocumentId,
    ) -> Result<Result<DocumentViewSnapshot, ReadContentError>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let document_id = document_id.to_owned();
        let now_ms = self.now_ms();
        self.backend
            .read(move |conn| {
                if is_receipt_revoked(conn, &scope_id, receipt_id.as_ref())? {
                    return Ok(Err(ReadContentError::WorkspaceUnavailable));
                }
                let Some(workspace) = read_workspace_tx(conn, &scope_id, &workspace_id)? else {
                    return Ok(Err(ReadContentError::WorkspaceUnavailable));
                };
                let Some((seq, synced_at)) = read_task_checkpoint(conn, &scope_id, &workspace_id)?
                else {
                    return Ok(Err(ReadContentError::SyncPending));
                };
                let cache = CacheInfo {
                    synced_at: UnixMs(synced_at),
                    age_ms: (now_ms - synced_at).max(0),
                };
                let raw: Option<String> = conn
                    .query_row(
                        "SELECT data FROM replica_entities
                     WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3 AND id = ?4",
                        params![
                            scope_id,
                            workspace.id.as_str(),
                            DOCUMENTS_COLLECTION,
                            document_id.as_str()
                        ],
                        |r| r.get(0),
                    )
                    .optional()?;
                let meta = if let Some(text) = raw {
                    Some(
                        serde_json::from_str::<WorkspaceDocumentListItem>(&text)
                            .map_err(|err| invalid_data(format!("invalid document row: {err}")))?
                            .with_defaults(),
                    )
                } else {
                    let overlay = if workspace.role == WorkspaceRole::Guest {
                        Vec::new()
                    } else {
                        read_mutation_overlay(conn, &scope_id, &workspace_id, seq)?
                    };
                    queued_documents(&overlay, workspace.role).remove(&document_id)
                };
                let Some(meta) = meta else {
                    return Ok(Err(ReadContentError::DocumentNotFound));
                };
                if meta.deleted_at.is_some() {
                    return Ok(Err(ReadContentError::DocumentNotFound));
                }
                Ok(Ok(DocumentViewSnapshot {
                    workspace,
                    document: WorkspaceDocument::from_empty_content(meta),
                    cache,
                }))
            })
            .await
    }
}
