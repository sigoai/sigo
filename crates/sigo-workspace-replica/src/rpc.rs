//! Generated `sigo.workspaces.v1.WorkspaceReplicaService` implementation over the manager.

use std::sync::Arc;

use sigo_protocol::workspaces::v1::{
    AnnounceUnsentChangesRequest, AnnounceUnsentChangesResponse, CatalogRequest, CatalogResponse,
    DiscardUnsentChangesRequest, DiscardUnsentChangesResponse, ForgetRequest, ForgetResponse,
    GetDocumentRequest, GetDocumentResponse, GetProjectRequest, GetProjectResponse, GetTaskRequest,
    GetTaskResponse, ListDocumentsRequest, ListDocumentsResponse, ListProjectsRequest,
    ListProjectsResponse, ListTasksRequest, ListTasksResponse, ListUnsentChangesRequest,
    ListUnsentChangesResponse, MutateRequest, MutateResponse, SelectWorkspaceRequest,
    SelectWorkspaceResponse, TaskRelationsEntry, WorkspaceReplicaService,
};
use sigo_rpc::{RpcAuthorizer, TerminalOwnerCall, Trailer};
use sigo_types::error::DomainError;
use sigo_types::peer::PeerCredentials;

use crate::comments::is_agent_name;
use crate::config::CallerAgentPort;
use crate::error::ReplicaError;
use crate::manager::{
    WorkspaceReplicaManager,
    handlers::{Credential, WorkspaceQuery},
};
use crate::mutations::{ReplicaMutation, TaskFilters, TaskSearch, takes_attribution};
use crate::proto::{
    cache_to_proto, comment_thread_to_proto, comment_to_proto, document_list_item_to_proto,
    document_to_proto, project_context_to_proto, project_outcome_to_proto,
    project_progress_to_proto, project_to_proto, status_to_proto, task_label_to_proto,
    task_relation_to_proto, task_to_proto, unsent_change_to_proto, workspace_to_proto,
};
use crate::types::WorkspaceReplicaScope;
use sigo_protocol::workspaces::v1::ReplicaScopeCredential;
use sigo_service_client::ServiceOrigin;
use sigo_types::id::{AccountId, WorkspaceId};

/// A CLI from before `descriptions` does not send it, and searches descriptions too without saying so.
fn task_search(text: String, descriptions: Option<bool>) -> Option<TaskSearch> {
    (!text.is_empty()).then_some(TaskSearch {
        text,
        descriptions: descriptions.unwrap_or(true),
    })
}

fn credential(value: Option<ReplicaScopeCredential>) -> Credential {
    let value = value.unwrap_or_default();
    Credential {
        service: value.service,
        token: value.token.into(),
    }
}

fn query(
    cred: Option<ReplicaScopeCredential>,
    workspace_id: &str,
) -> Result<WorkspaceQuery, Trailer> {
    Ok(WorkspaceQuery {
        credential: credential(cred),
        workspace_id: workspace_id
            .parse()
            .map_err(|_| into_trailer(ReplicaError::unavailable_workspace()))?,
    })
}

fn into_trailer(err: ReplicaError) -> Trailer {
    DomainError::from(err).into()
}

/// Generated `WorkspaceReplicaService` implementation over a constructor-injected manager handle.
pub struct WorkspaceReplicaRpc {
    manager: WorkspaceReplicaManager,
    caller_agent: Arc<dyn CallerAgentPort>,
}

impl WorkspaceReplicaRpc {
    pub fn new(manager: WorkspaceReplicaManager, caller_agent: Arc<dyn CallerAgentPort>) -> Self {
        Self {
            manager,
            caller_agent,
        }
    }

    /// Names the agent that writes (ADR-0077): the one this computer sees, else the one the caller
    /// says it is. Project writes must retain the marker for the Service's permission check.
    async fn attribute(&self, mutation: &mut ReplicaMutation, caller: PeerCredentials) {
        if !takes_attribution(&mutation.mutation_type) {
            return;
        }
        let Some(payload) = mutation.payload.as_object_mut() else {
            return;
        };
        let seen = self.caller_agent.agent_name(caller).await;
        if mutation.mutation_type.starts_with("projects.") {
            if let Some(agent) = seen {
                payload.insert("via".to_owned(), agent.into());
            }
            return;
        }
        let said = payload.remove("via");
        let agent = seen.or_else(|| said?.as_str().map(ToOwned::to_owned));
        if let Some(agent) = agent.filter(|agent| is_agent_name(agent)) {
            payload.insert("via".to_owned(), agent.into());
        }
    }
}

impl<A> WorkspaceReplicaService<A> for WorkspaceReplicaRpc
where
    A: RpcAuthorizer,
    A::LocalOwnerCtx: TerminalOwnerCall,
{
    async fn catalog(
        &self,
        _caller: A::LocalOwnerCtx,
        request: CatalogRequest,
    ) -> Result<CatalogResponse, Trailer> {
        let snapshot = self
            .manager
            .handle_catalog(credential(request.credential))
            .await
            .map_err(into_trailer)?;
        Ok(CatalogResponse {
            generations: snapshot
                .generations
                .into_iter()
                .map(|(id, recovery_generation)| {
                    sigo_protocol::workspaces::v1::WorkspaceGeneration {
                        workspace_id: id.into_inner(),
                        recovery_generation,
                    }
                })
                .collect(),
            workspaces: snapshot.workspaces.iter().map(workspace_to_proto).collect(),
            has_default_id: snapshot.default_id.is_some(),
            default_id: snapshot
                .default_id
                .map_or_else(String::new, WorkspaceId::into_inner),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    async fn select_workspace(
        &self,
        _caller: A::LocalOwnerCtx,
        request: SelectWorkspaceRequest,
    ) -> Result<SelectWorkspaceResponse, Trailer> {
        self.manager
            .handle_select_workspace(query(request.credential, &request.workspace_id)?)
            .await
            .map_err(into_trailer)?;
        Ok(SelectWorkspaceResponse {})
    }

    async fn list_tasks(
        &self,
        _caller: A::LocalOwnerCtx,
        request: ListTasksRequest,
    ) -> Result<ListTasksResponse, Trailer> {
        let filters = request.filters.unwrap_or_default();
        let priority = filters.priority;
        let filters = TaskFilters {
            status: (!filters.status.is_empty()).then_some(filters.status),
            priority: None,
            assignee: (!filters.assignee.is_empty()).then_some(filters.assignee),
            search: task_search(filters.search, filters.descriptions),
            parent: (!filters.parent_task_id.is_empty())
                .then(|| filters.parent_task_id.parse())
                .transpose()
                .map_err(|_| into_trailer(ReplicaError::usage("Invalid Task ID.")))?,
            label: (!filters.label.is_empty()).then_some(filters.label),
            ready: filters.ready,
        };
        let snapshot = self
            .manager
            .handle_list_tasks(
                query(request.credential, &request.workspace_id)?,
                filters,
                priority,
                request.confirm,
            )
            .await
            .map_err(into_trailer)?;
        Ok(ListTasksResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            tasks: snapshot.tasks.iter().map(task_to_proto).collect(),
            description_count: snapshot.description_count,
            statuses: snapshot.statuses.iter().map(status_to_proto).collect(),
            labels: snapshot
                .labels
                .into_iter()
                .map(task_label_to_proto)
                .collect(),
            relations: snapshot
                .relations
                .into_iter()
                .map(|(task, relations)| TaskRelationsEntry {
                    task_id: task.into_inner(),
                    relations: relations.into_iter().map(task_relation_to_proto).collect(),
                })
                .collect(),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    async fn get_task(
        &self,
        _caller: A::LocalOwnerCtx,
        request: GetTaskRequest,
    ) -> Result<GetTaskResponse, Trailer> {
        let snapshot = self
            .manager
            .handle_get_task(
                query(request.credential, &request.workspace_id)?,
                request.has_number.then_some(request.number),
                (!request.task_id.is_empty())
                    .then(|| request.task_id.parse())
                    .transpose()
                    .map_err(|_| ReplicaError::usage("Invalid Task ID.")),
            )
            .await
            .map_err(into_trailer)?;
        Ok(GetTaskResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            task: Some(task_to_proto(&snapshot.task)),
            status: snapshot.status.as_ref().map(status_to_proto),
            comments: snapshot
                .comment_threads
                .iter()
                .flat_map(|view| &view.comments)
                .filter(|comment| comment.body.is_some())
                .map(comment_to_proto)
                .collect(),
            comment_threads: snapshot
                .comment_threads
                .iter()
                .map(comment_thread_to_proto)
                .collect(),
            project: snapshot.project.as_ref().map(project_context_to_proto),
            relations: snapshot
                .relations
                .into_iter()
                .map(task_relation_to_proto)
                .collect(),
            deliveries_json: snapshot
                .deliveries
                .iter()
                .filter_map(|delivery| serde_json::to_string(delivery).ok())
                .collect(),
            content_trust: snapshot.content_trust,
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    async fn list_documents(
        &self,
        _caller: A::LocalOwnerCtx,
        request: ListDocumentsRequest,
    ) -> Result<ListDocumentsResponse, Trailer> {
        let snapshot = self
            .manager
            .handle_list_documents(query(request.credential, &request.workspace_id)?)
            .await
            .map_err(into_trailer)?;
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

    async fn get_document(
        &self,
        _caller: A::LocalOwnerCtx,
        request: GetDocumentRequest,
    ) -> Result<GetDocumentResponse, Trailer> {
        let snapshot =
            self.manager
                .handle_get_document(
                    query(request.credential, &request.workspace_id)?,
                    uuid::Uuid::parse_str(&request.document_id)
                        .map_err(|_| ReplicaError::usage("No Document matches that reference."))
                        .and_then(|_| {
                            request.document_id.parse().map_err(|_| {
                                ReplicaError::usage("No Document matches that reference.")
                            })
                        }),
                )
                .await
                .map_err(into_trailer)?;
        Ok(GetDocumentResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            document: Some(document_to_proto(&snapshot.document)),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    async fn list_projects(
        &self,
        _caller: A::LocalOwnerCtx,
        request: ListProjectsRequest,
    ) -> Result<ListProjectsResponse, Trailer> {
        let snapshot = self
            .manager
            .handle_list_projects(query(request.credential, &request.workspace_id)?)
            .await
            .map_err(into_trailer)?;
        Ok(ListProjectsResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            projects: snapshot.projects.iter().map(project_to_proto).collect(),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    async fn get_project(
        &self,
        _caller: A::LocalOwnerCtx,
        request: GetProjectRequest,
    ) -> Result<GetProjectResponse, Trailer> {
        let snapshot = self
            .manager
            .handle_get_project(
                query(request.credential, &request.workspace_id)?,
                request.reference,
            )
            .await
            .map_err(into_trailer)?;
        Ok(GetProjectResponse {
            workspace: Some(workspace_to_proto(&snapshot.workspace)),
            project: Some(project_to_proto(&snapshot.project)),
            outcomes: snapshot
                .outcomes
                .iter()
                .map(project_outcome_to_proto)
                .collect(),
            evidence_json: snapshot
                .evidence
                .iter()
                .map(serde_json::Value::to_string)
                .collect(),
            decisions_json: snapshot
                .decisions
                .iter()
                .map(|row| {
                    serde_json::to_string(row)
                        .map_err(|_| ReplicaError::failed("Invalid Project decision."))
                })
                .collect::<Result<_, _>>()
                .map_err(into_trailer)?,
            progress: Some(project_progress_to_proto(snapshot.progress)),
            cache: Some(cache_to_proto(snapshot.cache)),
        })
    }

    async fn mutate(
        &self,
        caller: A::LocalOwnerCtx,
        request: MutateRequest,
    ) -> Result<MutateResponse, Trailer> {
        let query = query(request.credential, &request.workspace_id)?;
        let mut mutation = serde_json::from_str(&request.payload_json)
            .map_err(|_| ReplicaError::usage("Invalid mutation payload JSON."))
            .and_then(|payload| {
                Ok(ReplicaMutation {
                    mutation_id: request
                        .mutation_id
                        .parse()
                        .map_err(|_| ReplicaError::usage("Invalid mutation ID."))?,
                    mutation_type: request.mutation_type,
                    payload,
                })
            });
        if let Ok(mutation) = &mut mutation {
            self.attribute(mutation, caller.terminal_peer()).await;
        }
        let result = self
            .manager
            .handle_mutate(query, mutation, request.wait, request.recovery_generation)
            .await
            .map_err(into_trailer)?;
        Ok(MutateResponse {
            mutation_id: request.mutation_id,
            queued: result.is_none(),
            result_json: result.map_or_else(String::new, |result| {
                serde_json::to_string(&result).unwrap_or_else(|_| "null".to_owned())
            }),
        })
    }

    async fn list_unsent_changes(
        &self,
        _caller: A::LocalOwnerCtx,
        request: ListUnsentChangesRequest,
    ) -> Result<ListUnsentChangesResponse, Trailer> {
        let changes = self
            .manager
            .handle_list_unsent(credential(request.credential))
            .await
            .map_err(into_trailer)?;
        Ok(ListUnsentChangesResponse {
            changes: changes.iter().map(unsent_change_to_proto).collect(),
        })
    }

    async fn discard_unsent_changes(
        &self,
        _caller: A::LocalOwnerCtx,
        request: DiscardUnsentChangesRequest,
    ) -> Result<DiscardUnsentChangesResponse, Trailer> {
        let mutation_ids = request
            .mutation_ids
            .into_iter()
            .map(|id| id.parse())
            .collect::<Result<_, _>>()
            .map_err(|_| into_trailer(ReplicaError::usage("Invalid mutation ID.")))?;
        self.manager
            .handle_discard_unsent(credential(request.credential), mutation_ids)
            .await
            .map_err(into_trailer)?;
        Ok(DiscardUnsentChangesResponse {})
    }

    async fn announce_unsent_changes(
        &self,
        _caller: A::LocalOwnerCtx,
        request: AnnounceUnsentChangesRequest,
    ) -> Result<AnnounceUnsentChangesResponse, Trailer> {
        let count = self
            .manager
            .handle_announce_unsent(credential(request.credential))
            .await
            .map_err(into_trailer)?;
        Ok(AnnounceUnsentChangesResponse { count })
    }

    async fn forget(
        &self,
        _caller: A::LocalOwnerCtx,
        request: ForgetRequest,
    ) -> Result<ForgetResponse, Trailer> {
        let origin = ServiceOrigin::parse(&request.service)
            .map_err(|_| into_trailer(ReplicaError::usage("Invalid Service origin.")))?;
        if request.account_id.is_empty() || request.receipt_id.is_empty() {
            return Err(into_trailer(ReplicaError::usage("Invalid forget scope.")));
        }
        let invalid = |_| into_trailer(ReplicaError::usage("Invalid forget scope."));
        let scope = WorkspaceReplicaScope {
            service: origin.as_str().to_owned(),
            account_id: AccountId::try_from(request.account_id).map_err(invalid)?,
            receipt_id: Some(request.receipt_id.parse().map_err(invalid)?),
        };
        self.manager
            .handle_forget(scope)
            .await
            .map_err(into_trailer)?;
        Ok(ForgetResponse {})
    }
}

#[cfg(test)]
mod tests {
    use prost::Message as _;
    use sigo_protocol::workspaces::v1::TaskListFilters;

    use super::task_search;

    /// Whether descriptions are searched for a request with these bytes.
    fn searches_descriptions(request: &[u8]) -> Option<bool> {
        let filters = TaskListFilters::decode(request).unwrap();
        task_search(filters.search, filters.descriptions).map(|search| search.descriptions)
    }

    #[test]
    fn a_cli_from_before_the_field_still_searches_descriptions() {
        // Field 4, `search`, with "bug". Then field 9, `descriptions`, as the CLI sends it now.
        assert_eq!(searches_descriptions(b"\x22\x03bug"), Some(true));
        assert_eq!(searches_descriptions(b"\x22\x03bug\x48\x00"), Some(false));
        assert_eq!(searches_descriptions(b"\x22\x03bug\x48\x01"), Some(true));
        assert_eq!(searches_descriptions(b""), None);
    }
}
