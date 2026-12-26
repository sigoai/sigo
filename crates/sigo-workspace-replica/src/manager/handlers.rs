//! RPC handler implementations over the Workspace replica manager.

use sigo_types::id::{DocumentId, WorkspaceId, WorkspaceMutationId};
use std::time::{Duration, Instant};

use sigo_protocol::workspaces::v1::{
    CatalogRequest, CatalogResponse, ForgetRequest, ForgetResponse, GetDocumentRequest,
    GetDocumentResponse, GetProjectRequest, GetProjectResponse, GetTaskRequest, GetTaskResponse,
    ListDocumentsRequest, ListDocumentsResponse, ListProjectsRequest, ListProjectsResponse,
    ListTasksRequest, ListTasksResponse, MutateRequest, MutateResponse, SelectWorkspaceRequest,
    SelectWorkspaceResponse,
};
use sigo_service_client::workspaces::WorkspaceQueryInput;
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_types::id::AccountId;
use sigo_types::sync::MutexExt;
use sigo_types::time::UnixMs;

use crate::error::ReplicaError;
use crate::manager::{MUTATION_WAIT_MS, WorkspaceReplicaManager, map_read_content_error};
use crate::model::EnqueueResult;
use crate::mutations::{
    CacheInfo, MutationOutcome, ReplicaMutation, TaskFilters, validate_replica_mutation,
};
use crate::proto::{
    cache_to_proto, comment_to_proto, document_list_item_to_proto, document_to_proto,
    project_context_to_proto, project_progress_to_proto, project_to_proto, status_to_proto,
    task_to_proto, workspace_to_proto,
};
use crate::types::{
    CREATE_DOCUMENT_MUTATION, GET_DOCUMENT_QUERY, TaskPriority, WorkspaceDocument,
    WorkspaceReplicaScope,
};

impl WorkspaceReplicaManager {
    pub(crate) async fn handle_catalog(
        &self,
        req: CatalogRequest,
    ) -> Result<CatalogResponse, ReplicaError> {
        let cred = req.credential.unwrap_or_default();
        let (store, credential, guard) = self.prepare_request(&cred.service, &cred.token).await?;
        self.ensure_catalog_fresh(&store, &credential, &guard.key)
            .await?;
        let snapshot = store
            .catalog(&credential.scope)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?
            .ok_or_else(ReplicaError::sync_pending)?;
        Ok(CatalogResponse {
            workspaces: snapshot.workspaces.iter().map(workspace_to_proto).collect(),
            has_default_id: snapshot.default_id.is_some(),
            default_id: snapshot
                .default_id
                .map_or_else(String::new, WorkspaceId::into_inner),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    pub(crate) async fn handle_select_workspace(
        &self,
        req: SelectWorkspaceRequest,
    ) -> Result<SelectWorkspaceResponse, ReplicaError> {
        let workspace_id: WorkspaceId = req
            .workspace_id
            .parse()
            .map_err(|_| ReplicaError::unavailable_workspace())?;
        let cred = req.credential.unwrap_or_default();
        let (store, credential, guard) = self.prepare_request(&cred.service, &cred.token).await?;
        self.ensure_catalog_fresh(&store, &credential, &guard.key)
            .await?;
        let selected = store
            .select(&credential.scope, &workspace_id)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        if !selected {
            return Err(ReplicaError::unavailable_workspace());
        }
        Ok(SelectWorkspaceResponse {})
    }

    pub(crate) async fn handle_list_tasks(
        &self,
        req: ListTasksRequest,
    ) -> Result<ListTasksResponse, ReplicaError> {
        let workspace_id: WorkspaceId = req
            .workspace_id
            .parse()
            .map_err(|_| ReplicaError::unavailable_workspace())?;
        let cred = req.credential.unwrap_or_default();
        let (store, credential, guard) = self.prepare_request(&cred.service, &cred.token).await?;
        self.ensure_workspace_fresh(&store, &credential, &guard.key, &workspace_id)
            .await?;
        let proto_filters = req.filters.unwrap_or_default();
        let priority = if proto_filters.priority.is_empty() {
            None
        } else {
            Some(
                TaskPriority::parse(&proto_filters.priority)
                    .ok_or_else(|| ReplicaError::usage("Invalid priority filter."))?,
            )
        };
        let filters = TaskFilters {
            status: (!proto_filters.status.is_empty()).then_some(proto_filters.status),
            priority,
            owner: (!proto_filters.owner.is_empty()).then_some(proto_filters.owner),
            search: (!proto_filters.search.is_empty()).then_some(proto_filters.search),
        };
        let read = store
            .read_task_list(&credential.scope, &workspace_id, &filters)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let snapshot = read.map_err(|err| map_read_content_error(&err))?;
        Ok(ListTasksResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            tasks: snapshot.tasks.iter().map(task_to_proto).collect(),
            statuses: snapshot.statuses.iter().map(status_to_proto).collect(),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    pub(crate) async fn handle_get_task(
        &self,
        req: GetTaskRequest,
    ) -> Result<GetTaskResponse, ReplicaError> {
        let workspace_id: WorkspaceId = req
            .workspace_id
            .parse()
            .map_err(|_| ReplicaError::unavailable_workspace())?;
        let cred = req.credential.unwrap_or_default();
        let (store, credential, guard) = self.prepare_request(&cred.service, &cred.token).await?;
        self.ensure_workspace_fresh(&store, &credential, &guard.key, &workspace_id)
            .await?;
        let number = req.has_number.then_some(req.number);
        let task_id = (!req.task_id.is_empty())
            .then(|| req.task_id.parse())
            .transpose()
            .map_err(|_| ReplicaError::usage("Invalid Task ID."))?;
        if number.is_some() == task_id.is_some() {
            return Err(ReplicaError::usage(
                "Specify either a Task number or a Task ID.",
            ));
        }
        let read = store
            .read_task_view(&credential.scope, &workspace_id, number, task_id.as_ref())
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let snapshot = read.map_err(|err| map_read_content_error(&err))?;
        Ok(GetTaskResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            task: Some(task_to_proto(&snapshot.task)),
            status: snapshot.status.as_ref().map(status_to_proto),
            comments: snapshot.comments.iter().map(comment_to_proto).collect(),
            project: snapshot.project.as_ref().map(project_context_to_proto),
            content_trust: snapshot.content_trust,
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    pub(crate) async fn handle_list_documents(
        &self,
        req: ListDocumentsRequest,
    ) -> Result<ListDocumentsResponse, ReplicaError> {
        let workspace_id: WorkspaceId = req
            .workspace_id
            .parse()
            .map_err(|_| ReplicaError::unavailable_workspace())?;
        let cred = req.credential.unwrap_or_default();
        let (store, credential, guard) = self.prepare_request(&cred.service, &cred.token).await?;
        self.ensure_workspace_fresh(&store, &credential, &guard.key, &workspace_id)
            .await?;
        let read = store
            .read_document_list(&credential.scope, &workspace_id)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let snapshot = read.map_err(|err| map_read_content_error(&err))?;
        Ok(ListDocumentsResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            documents: snapshot
                .documents
                .iter()
                .map(document_list_item_to_proto)
                .collect(),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    pub(crate) async fn handle_get_document(
        &self,
        req: GetDocumentRequest,
    ) -> Result<GetDocumentResponse, ReplicaError> {
        let workspace_id: WorkspaceId = req
            .workspace_id
            .parse()
            .map_err(|_| ReplicaError::unavailable_workspace())?;
        let cred = req.credential.unwrap_or_default();
        let (store, credential, guard) = self.prepare_request(&cred.service, &cred.token).await?;
        if uuid::Uuid::parse_str(&req.document_id).is_err() {
            return Err(ReplicaError::usage("No Document matches that reference."));
        }
        let document_id: DocumentId = req
            .document_id
            .parse()
            .map_err(|_| ReplicaError::usage("No Document matches that reference."))?;
        self.ensure_workspace_fresh(&store, &credential, &guard.key, &workspace_id)
            .await?;
        let read = store
            .read_document_view(&credential.scope, &workspace_id, &document_id)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let mut snapshot = read.map_err(|err| map_read_content_error(&err))?;
        // Replica stores metadata-only Documents (ADR-0069); fetch live content when online
        // and fall back to local metadata with empty content on offline/transient failures.
        if let Ok(origin) = ServiceOrigin::parse(&credential.scope.service)
            && let Ok(client) = ServiceClient::with_timeout(origin, self.inner.service_deadline)
            && let Ok(output) = client
                .query_workspace(
                    credential.bearer.expose_secret(),
                    workspace_id.as_str(),
                    &WorkspaceQueryInput {
                        query_type: GET_DOCUMENT_QUERY.to_owned(),
                        payload: serde_json::Value::String(req.document_id.clone()),
                    },
                )
                .await
            && !output.result.is_null()
            && let Ok(live_doc) = serde_json::from_value::<WorkspaceDocument>(output.result)
        {
            snapshot.document = live_doc.with_defaults();
            snapshot.cache = CacheInfo {
                synced_at: UnixMs(self.inner.clock.now().0),
                age_ms: 0,
            };
        }
        Ok(GetDocumentResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            document: Some(document_to_proto(&snapshot.document)),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    pub(crate) async fn handle_list_projects(
        &self,
        req: ListProjectsRequest,
    ) -> Result<ListProjectsResponse, ReplicaError> {
        let workspace_id: WorkspaceId = req
            .workspace_id
            .parse()
            .map_err(|_| ReplicaError::unavailable_workspace())?;
        let cred = req.credential.unwrap_or_default();
        let (store, credential, guard) = self.prepare_request(&cred.service, &cred.token).await?;
        self.ensure_workspace_fresh(&store, &credential, &guard.key, &workspace_id)
            .await?;
        let read = store
            .read_project_list(&credential.scope, &workspace_id)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let snapshot = read.map_err(|err| map_read_content_error(&err))?;
        Ok(ListProjectsResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            projects: snapshot.projects.iter().map(project_to_proto).collect(),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    pub(crate) async fn handle_get_project(
        &self,
        req: GetProjectRequest,
    ) -> Result<GetProjectResponse, ReplicaError> {
        let workspace_id: WorkspaceId = req
            .workspace_id
            .parse()
            .map_err(|_| ReplicaError::unavailable_workspace())?;
        let cred = req.credential.unwrap_or_default();
        let (store, credential, guard) = self.prepare_request(&cred.service, &cred.token).await?;
        let reference = req.reference.trim();
        if reference.is_empty() || reference.chars().count() > 256 {
            return Err(ReplicaError::usage(
                "Enter a Project name, ID, or short reference.",
            ));
        }
        self.ensure_workspace_fresh(&store, &credential, &guard.key, &workspace_id)
            .await?;
        let read = store
            .read_project_view(&credential.scope, &workspace_id, reference)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?;
        let snapshot = read.map_err(|err| map_read_content_error(&err))?;
        Ok(GetProjectResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            project: Some(project_to_proto(&snapshot.project)),
            progress: Some(project_progress_to_proto(snapshot.progress)),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    pub(crate) async fn handle_mutate(
        &self,
        req: MutateRequest,
    ) -> Result<MutateResponse, ReplicaError> {
        let workspace_id: WorkspaceId = req
            .workspace_id
            .parse()
            .map_err(|_| ReplicaError::unavailable_workspace())?;
        let cred = req.credential.unwrap_or_default();
        let (store, credential, _guard) = self.prepare_request(&cred.service, &cred.token).await?;
        let payload: serde_json::Value = serde_json::from_str(&req.payload_json)
            .map_err(|_| ReplicaError::usage("Invalid mutation payload JSON."))?;
        let mutation_id: WorkspaceMutationId = req
            .mutation_id
            .parse()
            .map_err(|_| ReplicaError::usage("Invalid mutation ID."))?;
        let mutation = ReplicaMutation {
            mutation_id: mutation_id.clone(),
            mutation_type: req.mutation_type,
            payload,
        };
        validate_replica_mutation(&mutation).map_err(|_| {
            if mutation.mutation_type == CREATE_DOCUMENT_MUTATION {
                ReplicaError::usage("A Document title must contain 1 to 256 characters.")
            } else if mutation.mutation_type.starts_with("projects.") {
                ReplicaError::usage("Check the Project name and metadata.")
            } else {
                ReplicaError::usage("Invalid Task fields. Check the supported values.")
            }
        })?;

        if let Some(mismatch) = self.contract_mismatch(&credential.scope.service) {
            return Err(mismatch.into());
        }
        match store
            .enqueue(&credential.scope, &workspace_id, mutation)
            .await
            .map_err(|err| ReplicaError::failed(err.to_string()))?
        {
            EnqueueResult::Ok => {}
            EnqueueResult::Guest => {
                return Err(ReplicaError::usage("Guests can only view this Workspace."));
            }
            EnqueueResult::Unavailable => return Err(ReplicaError::unavailable_workspace()),
            EnqueueResult::Conflict => {
                return Err(ReplicaError::usage(
                    "Mutation ID is already queued for a different write.",
                ));
            }
        }

        let mut outbox_cancel = self.ensure_outbox(&store, &credential).await;
        let mut shutdown = self.inner.shutdown_rx.clone();

        if req.wait {
            let deadline = Instant::now() + Duration::from_millis(MUTATION_WAIT_MS);
            loop {
                let outcome = store
                    .outcome(&credential.scope, &workspace_id, &mutation_id)
                    .await
                    .map_err(|err| ReplicaError::failed(err.to_string()))?;
                match outcome {
                    Some(MutationOutcome::Confirmed { result, .. }) => {
                        self.ensure_workspace_stream(&store, &credential, &workspace_id)
                            .await;
                        let result_json =
                            serde_json::to_string(&result).unwrap_or_else(|_| "null".to_owned());
                        return Ok(MutateResponse {
                            mutation_id: req.mutation_id,
                            queued: false,
                            result_json,
                        });
                    }
                    Some(MutationOutcome::Rejected { code, message }) => {
                        if code == "sign_in_required" {
                            return Err(ReplicaError::sign_in_required());
                        }
                        let msg = if code == "unconfirmed" {
                            "The previous write could not be confirmed safely. Check current data before retrying.".to_owned()
                        } else {
                            message.unwrap_or_else(|| {
                                "The Service rejected the Workspace write. Check the inputs and current data.".to_owned()
                            })
                        };
                        return Err(if code == "usage" {
                            ReplicaError::usage(msg)
                        } else {
                            ReplicaError::failed(msg)
                        });
                    }
                    None => return Err(ReplicaError::unavailable_workspace()),
                    Some(MutationOutcome::Pending) => {}
                }
                if *shutdown.borrow() {
                    return Err(ReplicaError::sign_in_required());
                }
                if outbox_cancel.as_ref().is_some_and(|rx| *rx.borrow()) {
                    return Err(ReplicaError::sign_in_required());
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                let step = remaining.min(Duration::from_millis(50));
                let mut outbox_finished = false;
                tokio::select! {
                    () = tokio::time::sleep(step) => {}
                    _ = shutdown.wait_for(|&v| v) => return Err(ReplicaError::sign_in_required()),
                    res = async {
                        if let Some(ref mut rx) = outbox_cancel {
                            rx.wait_for(|&v| v).await
                        } else {
                            std::future::pending().await
                        }
                    } => {
                        match res {
                            Ok(_) => return Err(ReplicaError::sign_in_required()),
                            // Sender dropped on normal completion (queue drained): re-check store outcome immediately!
                            Err(_) => {
                                outbox_finished = true;
                            }
                        }
                    }
                }
                if outbox_finished {
                    outbox_cancel = None;
                    if let Some(mismatch) = self.contract_mismatch(&credential.scope.service) {
                        // The Service refused it before applying anything. Reporting a failure while
                        // keeping it queued would let it apply later without the caller knowing.
                        store
                            .discard_pending(&credential.scope, &workspace_id, &mutation_id)
                            .await
                            .map_err(|err| ReplicaError::failed(err.to_string()))?;
                        return Err(mismatch.into());
                    }
                }
            }
        }

        if *shutdown.borrow() || outbox_cancel.as_ref().is_some_and(|rx| *rx.borrow()) {
            return Err(ReplicaError::sign_in_required());
        }
        Ok(MutateResponse {
            mutation_id: req.mutation_id,
            queued: true,
            result_json: String::new(),
        })
    }

    pub(crate) async fn handle_forget(
        &self,
        req: ForgetRequest,
    ) -> Result<ForgetResponse, ReplicaError> {
        let origin = ServiceOrigin::parse(&req.service)
            .map_err(|_| ReplicaError::usage("Invalid Service origin."))?;
        if req.account_id.is_empty() || req.receipt_id.is_empty() {
            return Err(ReplicaError::usage("Invalid forget scope."));
        }
        let account_id = AccountId::try_from(req.account_id)
            .map_err(|_| ReplicaError::usage("Invalid forget scope."))?;
        let scope = WorkspaceReplicaScope {
            service: origin.as_str().to_owned(),
            account_id,
            receipt_id: Some(
                req.receipt_id
                    .parse()
                    .map_err(|_| ReplicaError::usage("Invalid forget scope."))?,
            ),
        };
        let db_exists = self
            .inner
            .state_dir
            .join(crate::types::REPLICA_DATABASE_FILE)
            .exists();
        if db_exists {
            let store = self.ensure_store().await?;
            self.forget_scope(&store, &scope).await;
        } else {
            // Still fence any in-memory tokens/generations even if DB wasn't created yet.
            let key = scope.scope_key();
            let mut guard = self.inner.state.lock_unpoisoned();
            let next_gen = guard.generations.get(&key).copied().unwrap_or(0) + 1;
            guard.generations.insert(key.clone(), next_gen);
            guard.tokens.retain(|_, v| v.scope_key != key);
        }
        Ok(ForgetResponse {})
    }
}
