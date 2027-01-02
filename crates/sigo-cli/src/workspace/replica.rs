use std::time::Duration;

use crate::daemon_rpc::CliDaemonClient;
use serde_json::Value;
use sigo_daemon_client::LocalClientError;
use sigo_protocol::workspaces::v1::{
    CatalogRequest, GetDocumentRequest, GetProjectRequest, GetTaskRequest, ListDocumentsRequest,
    ListProjectsRequest, ListTasksRequest, MutateRequest, ReplicaScopeCredential,
    SelectWorkspaceRequest, TaskListFilters, WorkspaceEntry,
};
use sigo_types::id::IdError;
use sigo_workspace_replica::{
    TaskListRow, TaskRelationEntry, cache_from_proto, comment_thread_from_proto,
    document_from_proto, document_list_item_from_proto, project_context_from_proto,
    project_from_proto, project_outcome_from_proto, project_progress_from_proto, status_from_proto,
    task_from_proto, task_label_from_proto, task_relation_from_proto, workspace_from_proto,
};

use super::identity::invalid_replica_id;
use super::{
    CatalogData, DocumentListData, DocumentViewData, MutationData, ProjectListData,
    ProjectViewData, TaskListData, TaskViewData, Workspace, WorkspaceOperation, WorkspaceReply,
};

const REPLICA_RPC_TIMEOUT: Duration = Duration::from_secs(10);

fn required_workspace(entry: Option<WorkspaceEntry>) -> Result<Workspace, LocalClientError> {
    let entry = entry.ok_or_else(|| LocalClientError::Rpc("missing workspace".to_owned()))?;
    workspace_from_proto(entry).map_err(|err| invalid_replica_id(&err))
}

pub(super) async fn call_daemon_replica(
    client: &CliDaemonClient,
    credential: ReplicaScopeCredential,
    action: &WorkspaceOperation,
) -> Result<WorkspaceReply, LocalClientError> {
    match action {
        WorkspaceOperation::Catalog => {
            let resp = client
                .workspace_catalog(
                    &CatalogRequest {
                        credential: Some(credential),
                    },
                    REPLICA_RPC_TIMEOUT,
                )
                .await?;
            Ok(WorkspaceReply::Catalog(CatalogData {
                workspaces: resp
                    .workspaces
                    .into_iter()
                    .map(workspace_from_proto)
                    .collect::<Result<_, _>>()
                    .map_err(|err| invalid_replica_id(&err))?,
                default_id: resp
                    .has_default_id
                    .then(|| resp.default_id.parse())
                    .transpose()
                    .map_err(|err| invalid_replica_id(&err))?,
                cache: resp.cache.map(cache_from_proto),
            }))
        }
        WorkspaceOperation::Select { workspace_id } => {
            client
                .workspace_select(
                    &SelectWorkspaceRequest {
                        credential: Some(credential),
                        workspace_id: workspace_id.to_string(),
                    },
                    REPLICA_RPC_TIMEOUT,
                )
                .await?;
            Ok(WorkspaceReply::Ok)
        }
        WorkspaceOperation::TaskList {
            workspace_id,
            filters,
            confirm,
        } => task_list(client, credential, workspace_id, filters, *confirm).await,
        WorkspaceOperation::TaskView {
            workspace_id,
            number,
            task_id,
        } => {
            let resp = client
                .workspace_get_task(
                    &GetTaskRequest {
                        credential: Some(credential),
                        workspace_id: workspace_id.to_string(),
                        has_number: number.is_some(),
                        number: number.unwrap_or(0),
                        task_id: task_id
                            .as_ref()
                            .map(ToString::to_string)
                            .unwrap_or_default(),
                    },
                    REPLICA_RPC_TIMEOUT,
                )
                .await?;
            let workspace = required_workspace(resp.workspace)?;
            let task = resp
                .task
                .ok_or_else(|| LocalClientError::Rpc("missing task".to_owned()))?;
            let task = task_from_proto(task).map_err(|err| invalid_replica_id(&err))?;
            Ok(WorkspaceReply::TaskView(Box::new(TaskViewData {
                workspace,
                task,
                status: resp
                    .status
                    .map(status_from_proto)
                    .transpose()
                    .map_err(|err| invalid_replica_id(&err))?,
                comment_threads: resp
                    .comment_threads
                    .into_iter()
                    .map(comment_thread_from_proto)
                    .collect::<Result<_, _>>()
                    .map_err(|err| invalid_replica_id(&err))?,
                project: resp
                    .project
                    .map(project_context_from_proto)
                    .transpose()
                    .map_err(|err| invalid_replica_id(&err))?,
                relations: relations(resp.relations).map_err(|err| invalid_replica_id(&err))?,
                deliveries: resp
                    .deliveries_json
                    .iter()
                    .map(|row| serde_json::from_str(row))
                    .collect::<Result<_, _>>()
                    .map_err(|_| {
                        LocalClientError::Rpc("unreadable Delivery revision".to_owned())
                    })?,
                content_trust: if resp.content_trust.is_empty() {
                    "untrusted".to_owned()
                } else {
                    resp.content_trust
                },
                cache: resp.cache.map(cache_from_proto),
            })))
        }
        WorkspaceOperation::DocumentList { workspace_id } => {
            let resp = client
                .workspace_list_documents(
                    &ListDocumentsRequest {
                        credential: Some(credential),
                        workspace_id: workspace_id.to_string(),
                    },
                    REPLICA_RPC_TIMEOUT,
                )
                .await?;
            let workspace = required_workspace(resp.workspace)?;
            let documents = resp
                .documents
                .into_iter()
                .map(document_list_item_from_proto)
                .collect::<Result<_, _>>()
                .map_err(|err| invalid_replica_id(&err))?;
            Ok(WorkspaceReply::DocumentList(DocumentListData {
                workspace,
                documents,
                cache: resp.cache.map(cache_from_proto),
            }))
        }
        WorkspaceOperation::DocumentView {
            workspace_id,
            document_id,
        } => {
            let resp = client
                .workspace_get_document(
                    &GetDocumentRequest {
                        credential: Some(credential),
                        workspace_id: workspace_id.to_string(),
                        document_id: document_id.to_string(),
                    },
                    REPLICA_RPC_TIMEOUT,
                )
                .await?;
            let workspace = required_workspace(resp.workspace)?;
            let document = resp
                .document
                .ok_or_else(|| LocalClientError::Rpc("missing document".to_owned()))?;
            let document = document_from_proto(document).map_err(|err| invalid_replica_id(&err))?;
            Ok(WorkspaceReply::DocumentView(Box::new(DocumentViewData {
                workspace,
                document,
                cache: resp.cache.map(cache_from_proto),
            })))
        }
        WorkspaceOperation::ProjectList { workspace_id } => {
            let resp = client
                .workspace_list_projects(
                    &ListProjectsRequest {
                        credential: Some(credential),
                        workspace_id: workspace_id.to_string(),
                    },
                    REPLICA_RPC_TIMEOUT,
                )
                .await?;
            let workspace = required_workspace(resp.workspace)?;
            let projects = resp
                .projects
                .into_iter()
                .map(project_from_proto)
                .collect::<Result<_, _>>()
                .map_err(|err| invalid_replica_id(&err))?;
            Ok(WorkspaceReply::ProjectList(ProjectListData {
                workspace,
                projects,
                cache: resp.cache.map(cache_from_proto),
            }))
        }
        WorkspaceOperation::ProjectView {
            workspace_id,
            reference,
        } => {
            let resp = client
                .workspace_get_project(
                    &GetProjectRequest {
                        credential: Some(credential),
                        workspace_id: workspace_id.to_string(),
                        reference: reference.clone(),
                    },
                    REPLICA_RPC_TIMEOUT,
                )
                .await?;
            let workspace = required_workspace(resp.workspace)?;
            let project = resp
                .project
                .ok_or_else(|| LocalClientError::Rpc("missing project".to_owned()))?;
            let project = project_from_proto(project).map_err(|err| invalid_replica_id(&err))?;
            Ok(WorkspaceReply::ProjectView(Box::new(ProjectViewData {
                workspace,
                project,
                outcomes: resp
                    .outcomes
                    .into_iter()
                    .map(project_outcome_from_proto)
                    .collect::<Result<_, _>>()
                    .map_err(|err| invalid_replica_id(&err))?,
                evidence: resp
                    .evidence_json
                    .iter()
                    .map(|raw| serde_json::from_str(raw))
                    .collect::<Result<_, _>>()
                    .map_err(|_| LocalClientError::Rpc("invalid evidence".to_owned()))?,
                decisions: resp
                    .decisions_json
                    .into_iter()
                    .map(|row| serde_json::from_str::<super::ProjectDecision>(&row))
                    .collect::<Result<_, _>>()
                    .map_err(|_| LocalClientError::Rpc("invalid decision".to_owned()))?,
                progress: resp.progress.map(project_progress_from_proto),
                cache: resp.cache.map(cache_from_proto),
            })))
        }
        WorkspaceOperation::Mutate {
            workspace_id,
            mutation,
            wait,
        } => mutate(client, credential, workspace_id, mutation, *wait).await,
    }
}

async fn task_list(
    client: &CliDaemonClient,
    credential: ReplicaScopeCredential,
    workspace_id: &sigo_types::id::WorkspaceId,
    filters: &sigo_workspace_replica::TaskFilters,
    confirm: bool,
) -> Result<WorkspaceReply, LocalClientError> {
    let resp = client
        .workspace_list_tasks(
            &ListTasksRequest {
                credential: Some(credential),
                workspace_id: workspace_id.to_string(),
                filters: Some(TaskListFilters {
                    status: filters.status.clone().unwrap_or_default(),
                    priority: filters
                        .priority
                        .map(|p| p.as_str().to_owned())
                        .unwrap_or_default(),
                    assignee: filters.assignee.clone().unwrap_or_default(),
                    search: filters
                        .search
                        .as_ref()
                        .map(|search| search.text.clone())
                        .unwrap_or_default(),
                    descriptions: Some(
                        filters
                            .search
                            .as_ref()
                            .is_some_and(|search| search.descriptions),
                    ),
                    parent_task_id: filters
                        .parent
                        .as_ref()
                        .map(ToString::to_string)
                        .unwrap_or_default(),
                    label: filters.label.clone().unwrap_or_default(),
                    ready: filters.ready,
                    ..TaskListFilters::default()
                }),
                confirm,
            },
            REPLICA_RPC_TIMEOUT,
        )
        .await?;
    let workspace = required_workspace(resp.workspace)?;
    let tasks = resp
        .tasks
        .into_iter()
        .map(|t| task_from_proto(t).map(TaskListRow::from))
        .collect::<Result<_, _>>()
        .map_err(|err| invalid_replica_id(&err))?;
    let statuses = resp
        .statuses
        .into_iter()
        .map(status_from_proto)
        .collect::<Result<_, _>>()
        .map_err(|err| invalid_replica_id(&err))?;
    let relations = resp
        .relations
        .into_iter()
        .map(|entry| Ok((entry.task_id.parse()?, relations(entry.relations)?)))
        .collect::<Result<_, _>>()
        .map_err(|err: IdError| invalid_replica_id(&err))?;
    Ok(WorkspaceReply::TaskList(TaskListData {
        workspace,
        tasks,
        statuses,
        labels: resp
            .labels
            .into_iter()
            .map(task_label_from_proto)
            .collect::<Result<_, _>>()
            .map_err(|err| invalid_replica_id(&err))?,
        relations,
        description_count: resp.description_count,
        cache: resp.cache.map(cache_from_proto),
    }))
}

fn relations(
    entries: Vec<sigo_protocol::workspaces::v1::TaskRelationEntry>,
) -> Result<Vec<TaskRelationEntry>, IdError> {
    entries.into_iter().map(task_relation_from_proto).collect()
}

async fn mutate(
    client: &CliDaemonClient,
    credential: ReplicaScopeCredential,
    workspace_id: &sigo_types::id::WorkspaceId,
    mutation: &sigo_workspace_replica::ReplicaMutation,
    wait: bool,
) -> Result<WorkspaceReply, LocalClientError> {
    let recovery_generation = client
        .workspace_catalog(
            &CatalogRequest {
                credential: Some(credential.clone()),
            },
            REPLICA_RPC_TIMEOUT,
        )
        .await?
        .generations
        .into_iter()
        .find(|g| g.workspace_id == workspace_id.as_str())
        .map(|g| g.recovery_generation)
        .filter(|generation| *generation > 0)
        .ok_or_else(|| {
            LocalClientError::Rpc("Update the Computer service and refresh the Workspace.".into())
        })?;
    let payload_json = serde_json::to_string(&mutation.payload)
        .map_err(|err| LocalClientError::Rpc(err.to_string()))?;
    let resp = client
        .workspace_mutate(
            &MutateRequest {
                recovery_generation,
                credential: Some(credential),
                workspace_id: workspace_id.to_string(),
                mutation_id: mutation.mutation_id.to_string(),
                mutation_type: mutation.mutation_type.clone(),
                payload_json,
                wait,
            },
            REPLICA_RPC_TIMEOUT,
        )
        .await?;
    if resp.queued {
        Ok(WorkspaceReply::Mutation(MutationData::Queued {
            mutation_id: resp
                .mutation_id
                .parse()
                .map_err(|err| invalid_replica_id(&err))?,
        }))
    } else {
        let result: Value = if resp.result_json.is_empty() {
            Value::Null
        } else {
            serde_json::from_str(&resp.result_json).unwrap_or(Value::Null)
        };
        Ok(WorkspaceReply::Mutation(MutationData::Confirmed {
            mutation_id: resp
                .mutation_id
                .parse()
                .map_err(|err| invalid_replica_id(&err))?,
            result,
        }))
    }
}
