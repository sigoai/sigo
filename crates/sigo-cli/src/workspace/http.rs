use sigo_workspace_replica::{PROJECT_EVIDENCE_COLLECTION, project_evidence, valid_evidence};

use super::{
    CatalogData, CliError, DocumentId, DocumentListData, DocumentViewData, ErrorCode,
    FailureContext, GET_DOCUMENT_QUERY, GET_TASK_CONTEXT_QUERY, GUEST_REFUSAL_MESSAGE,
    LIST_DOCUMENTS_QUERY, LIVE_HTTP_TIMEOUT, MutationData, PROJECT_DECISIONS_COLLECTION,
    PROJECT_OUTCOMES_COLLECTION, PROJECTS_COLLECTION, Path, ProjectDecision, ProjectListData,
    ProjectOutcome, ProjectViewData, ReplicaMutation, ResolvedAccount, ResolvedTask, ServiceClient,
    ServiceError, TASK_DELIVERIES_COLLECTION, TASK_LABELS_COLLECTION, TASK_RELATIONS_COLLECTION,
    TASK_STATUSES_COLLECTION, TASKS_COLLECTION, TaskCommentThreadView, TaskDelivery, TaskFilters,
    TaskGraph, TaskId, TaskListData, TaskListRow, TaskProjectContext, TaskRow, TaskStatusRow,
    TaskTable, TaskViewData, Value, Workspace, WorkspaceDocument, WorkspaceDocumentListItem,
    WorkspaceId, WorkspaceMember, WorkspaceMutateInput, WorkspaceOperation, WorkspaceProject,
    WorkspacePullOutput, WorkspaceQueryInput, WorkspaceReply, calculate_project_progress, json,
    matching_workspace_projects, project_decisions, project_outcomes, read_workspace_default,
    resolve_account, resolve_task_status, save_workspace_default, service_failure,
    sort_workspace_projects, unconfirmed_service_write,
};

fn find_live_workspace(
    workspaces: Vec<Workspace>,
    id: &WorkspaceId,
) -> Result<Workspace, CliError> {
    workspaces
        .into_iter()
        .find(|workspace| &workspace.id == id)
        .ok_or_else(|| {
            CliError::new(
                ErrorCode::Usage,
                "That Workspace is unavailable.",
                "sigo workspace list",
            )
        })
}

fn workspace_read_error(err: ServiceError) -> CliError {
    CliError::from_domain(service_failure(err), FailureContext::WorkspaceRead)
}

pub(super) async fn read_workspace_http(
    state_dir: &Path,
    action: WorkspaceOperation,
) -> Result<WorkspaceReply, CliError> {
    let account: ResolvedAccount = resolve_account(state_dir, true).await?;
    let client =
        ServiceClient::with_timeout(account.service.clone(), LIVE_HTTP_TIMEOUT).map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not read your Workspace from the Service.",
                "sigo workspace list",
            )
        })?;

    let workspaces = client
        .list_workspaces(account.credential.bearer.expose_secret())
        .await
        .map_err(workspace_read_error)?;

    match action {
        WorkspaceOperation::Catalog => {
            let saved =
                read_workspace_default(state_dir, account.service.as_str(), &account.account.id);
            let default_id = saved.filter(|id| workspaces.iter().any(|w| &w.id == id));
            Ok(WorkspaceReply::Catalog(CatalogData {
                workspaces,
                default_id,
                cache: None,
            }))
        }
        WorkspaceOperation::Select { workspace_id } => {
            let workspace = find_live_workspace(workspaces, &workspace_id)?;
            save_workspace_default(
                state_dir,
                account.service.as_str(),
                &account.account.id,
                &workspace.id,
            )?;
            Ok(WorkspaceReply::Ok)
        }
        WorkspaceOperation::Mutate {
            workspace_id,
            mutation,
            wait,
        } => {
            let workspace = find_live_workspace(workspaces, &workspace_id)?;
            mutate(&client, &account, workspace, mutation, wait).await
        }
        WorkspaceOperation::TaskView {
            workspace_id,
            number,
            task_id,
        } => {
            let workspace = find_live_workspace(workspaces, &workspace_id)?;
            task_view(&client, &account, workspace, number, task_id).await
        }
        WorkspaceOperation::TaskList {
            workspace_id,
            filters,
            // Every read here is an answer of the Service.
            confirm: _,
        } => {
            let workspace = find_live_workspace(workspaces, &workspace_id)?;
            task_list(&client, &account, workspace, filters).await
        }
        WorkspaceOperation::DocumentList { workspace_id } => {
            let workspace = find_live_workspace(workspaces, &workspace_id)?;
            document_list(&client, &account, workspace).await
        }
        WorkspaceOperation::DocumentView {
            workspace_id,
            document_id,
        } => {
            let workspace = find_live_workspace(workspaces, &workspace_id)?;
            document_view(&client, &account, workspace, document_id).await
        }
        WorkspaceOperation::ProjectList { workspace_id } => {
            let workspace = find_live_workspace(workspaces, &workspace_id)?;
            project_list(&client, &account, workspace).await
        }
        WorkspaceOperation::ProjectView {
            workspace_id,
            reference,
        } => {
            let workspace = find_live_workspace(workspaces, &workspace_id)?;
            read_project_view(&client, &account, workspace, reference).await
        }
    }
}
async fn mutate(
    client: &ServiceClient,
    account: &ResolvedAccount,
    workspace: Workspace,
    mutation: ReplicaMutation,
    wait: bool,
) -> Result<WorkspaceReply, CliError> {
    let project_write = mutation.mutation_type.starts_with("projects.");
    let next_cmd = if project_write {
        "sigo project list"
    } else {
        "sigo task list"
    };
    if !workspace.role.may_send(&mutation.mutation_type) {
        return Err(CliError::new(
            ErrorCode::Usage,
            GUEST_REFUSAL_MESSAGE,
            next_cmd,
        ));
    }
    if !wait {
        return Err(CliError::new(
            ErrorCode::ComputerOffline,
            "Start the Computer service to queue writes with --no-wait.",
            "sigo daemon run",
        ));
    }
    let input = WorkspaceMutateInput {
        mutation_id: mutation.mutation_id.clone(),
        mutation_type: mutation.mutation_type.clone(),
        payload: mutation.payload,
    };
    match client
        .mutate_workspace(
            account.credential.bearer.expose_secret(),
            &workspace.id,
            &input,
        )
        .await
    {
        Ok(ack) if ack.mutation_id == mutation.mutation_id => {
            Ok(WorkspaceReply::Mutation(MutationData::Confirmed {
                mutation_id: mutation.mutation_id,
                result: ack.result,
            }))
        }
        Ok(_) => Err(unconfirmed_service_write(&mutation.mutation_id)),
        Err(err) => Err(CliError::from_domain(
            service_failure(err),
            FailureContext::WorkspaceWrite {
                project_write,
                mutation_id: &mutation.mutation_id,
            },
        )),
    }
}

async fn task_view(
    client: &ServiceClient,
    account: &ResolvedAccount,
    workspace: Workspace,
    number: Option<i64>,
    task_id: Option<TaskId>,
) -> Result<WorkspaceReply, CliError> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct LiveTaskContext {
        task: TaskRow,
        status: Option<TaskStatusRow>,
        comment_threads: Vec<TaskCommentThreadView>,
        #[serde(default)]
        project: Option<TaskProjectContext>,
        #[serde(default = "default_untrusted")]
        content_trust: String,
    }
    fn default_untrusted() -> String {
        "untrusted".to_owned()
    }

    let payload = match (task_id, number) {
        (Some(id), _) => json!({ "taskId": id }),
        (None, Some(num)) => json!({ "number": num }),
        (None, None) => {
            return Err(CliError::new(
                ErrorCode::Usage,
                "Use a Task number such as PAY-41 or its ID.",
                "sigo task list",
            ));
        }
    };
    let output = client
        .query_workspace(
            account.credential.bearer.expose_secret(),
            &workspace.id,
            &WorkspaceQueryInput {
                query_type: GET_TASK_CONTEXT_QUERY.to_owned(),
                payload,
            },
        )
        .await
        .map_err(workspace_read_error)?;
    if output.result.is_null() {
        return Err(CliError::new(
            ErrorCode::Usage,
            "No Task matches that reference.",
            "sigo task list",
        ));
    }
    let detail: LiveTaskContext = serde_json::from_value(output.result).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not read your Workspace from the Service.",
            "sigo workspace list",
        )
    })?;
    // The query has neither the relations nor the status that a merged one stands for now.
    let (table, deliveries) = pull_task_table(client, account, &workspace.id).await?;
    let mut deliveries: Vec<TaskDelivery> = deliveries
        .into_iter()
        .filter(|it| it.task_id == detail.task.id)
        .collect();
    deliveries.sort_by_key(|it| std::cmp::Reverse(it.revision));
    let relations =
        TaskGraph::new(&table.tasks, &table.statuses, &table.relations).entries(&detail.task.id);
    let status = resolve_task_status(&detail.task.status_id, &table.statuses)
        .cloned()
        .or(detail.status);
    Ok(WorkspaceReply::TaskView(Box::new(TaskViewData {
        workspace,
        task: detail.task,
        status,
        comment_threads: detail.comment_threads,
        project: detail.project,
        relations,
        deliveries,
        content_trust: detail.content_trust,
        cache: None,
    })))
}

async fn task_list(
    client: &ServiceClient,
    account: &ResolvedAccount,
    workspace: Workspace,
    filters: TaskFilters,
) -> Result<WorkspaceReply, CliError> {
    let (mut table, _) = pull_task_table(client, account, &workspace.id).await?;
    let listing = table.list(&filters, &account.account.id);
    Ok(WorkspaceReply::TaskList(TaskListData {
        workspace,
        tasks: listing.tasks.into_iter().map(TaskListRow::from).collect(),
        statuses: table.statuses,
        labels: table.labels,
        relations: listing.relations,
        description_count: listing.description_count,
        cache: None,
    }))
}

fn rows<T: serde::de::DeserializeOwned>(items: Vec<Value>) -> Result<Vec<T>, CliError> {
    items
        .into_iter()
        .map(serde_json::from_value)
        .collect::<Result<_, _>>()
        .map_err(|_| unreadable())
}

fn unreadable() -> CliError {
    CliError::new(
        ErrorCode::Failed,
        "Could not read your Workspace from the Service.",
        "sigo workspace list",
    )
}

/// Everything about Tasks in one read, as the replica of a computer holds it.
async fn pull_task_table(
    client: &ServiceClient,
    account: &ResolvedAccount,
    workspace: &WorkspaceId,
) -> Result<(TaskTable, Vec<TaskDelivery>), CliError> {
    let pulled = client
        .pull_workspace(account.credential.bearer.expose_secret(), workspace, 0)
        .await
        .map_err(workspace_read_error)?;
    let WorkspacePullOutput::Snapshot { collections, .. } = pulled else {
        return Err(unreadable());
    };
    let mut table = TaskTable {
        tasks: Vec::new(),
        statuses: Vec::new(),
        labels: Vec::new(),
        relations: Vec::new(),
    };
    let mut deliveries = Vec::new();
    for col in collections {
        match col.collection.as_str() {
            TASKS_COLLECTION => table.tasks.extend(rows(col.items)?),
            TASK_STATUSES_COLLECTION => table.statuses.extend(rows(col.items)?),
            TASK_LABELS_COLLECTION => table.labels.extend(rows(col.items)?),
            TASK_RELATIONS_COLLECTION => table.relations.extend(rows(col.items)?),
            TASK_DELIVERIES_COLLECTION => deliveries.extend(rows(col.items)?),
            _ => {}
        }
    }
    if table.statuses.is_empty() {
        table.statuses = sigo_workspace_replica::default_task_statuses();
    }
    table
        .relations
        .sort_by(|a, b| (a.created_at, &a.id).cmp(&(b.created_at, &b.id)));
    Ok((table, deliveries))
}

async fn document_list(
    client: &ServiceClient,
    account: &ResolvedAccount,
    workspace: Workspace,
) -> Result<WorkspaceReply, CliError> {
    let output = client
        .query_workspace(
            account.credential.bearer.expose_secret(),
            &workspace.id,
            &WorkspaceQueryInput {
                query_type: LIST_DOCUMENTS_QUERY.to_owned(),
                payload: Value::Null,
            },
        )
        .await
        .map_err(workspace_read_error)?;
    let documents: Vec<WorkspaceDocumentListItem> =
        serde_json::from_value(output.result).map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not read your Workspace from the Service.",
                "sigo workspace list",
            )
        })?;
    Ok(WorkspaceReply::DocumentList(DocumentListData {
        workspace,
        documents,
        cache: None,
    }))
}

async fn document_view(
    client: &ServiceClient,
    account: &ResolvedAccount,
    workspace: Workspace,
    document_id: DocumentId,
) -> Result<WorkspaceReply, CliError> {
    let output = client
        .query_workspace(
            account.credential.bearer.expose_secret(),
            &workspace.id,
            &WorkspaceQueryInput {
                query_type: GET_DOCUMENT_QUERY.to_owned(),
                payload: Value::String(document_id.into_inner()),
            },
        )
        .await
        .map_err(workspace_read_error)?;
    if output.result.is_null() {
        return Err(CliError::new(
            ErrorCode::Usage,
            "No Document matches that reference.",
            "sigo document list",
        ));
    }
    let document: WorkspaceDocument = serde_json::from_value(output.result).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not read your Workspace from the Service.",
            "sigo workspace list",
        )
    })?;
    Ok(WorkspaceReply::DocumentView(Box::new(DocumentViewData {
        workspace,
        document: document.with_defaults(),
        cache: None,
    })))
}

async fn project_list(
    client: &ServiceClient,
    account: &ResolvedAccount,
    workspace: Workspace,
) -> Result<WorkspaceReply, CliError> {
    let pulled = client
        .pull_workspace(account.credential.bearer.expose_secret(), &workspace.id, 0)
        .await
        .map_err(workspace_read_error)?;
    let WorkspacePullOutput::Snapshot { collections, .. } = pulled else {
        return Err(CliError::new(
            ErrorCode::Failed,
            "Could not read your Workspace from the Service.",
            "sigo workspace list",
        ));
    };
    let mut projects = Vec::new();
    for col in collections {
        if col.collection == PROJECTS_COLLECTION {
            for item in col.items {
                if let Ok(proj) = serde_json::from_value::<WorkspaceProject>(item) {
                    let proj = proj.with_default_short_id();
                    if proj.deleted_at.is_none() {
                        projects.push(proj);
                    }
                }
            }
        }
    }
    sort_workspace_projects(&mut projects);
    Ok(WorkspaceReply::ProjectList(ProjectListData {
        workspace,
        projects,
        cache: None,
    }))
}

async fn read_project_view(
    client: &ServiceClient,
    account: &ResolvedAccount,
    workspace: Workspace,
    reference: String,
) -> Result<WorkspaceReply, CliError> {
    let pulled = client
        .pull_workspace(account.credential.bearer.expose_secret(), &workspace.id, 0)
        .await
        .map_err(workspace_read_error)?;
    let WorkspacePullOutput::Snapshot { collections, .. } = pulled else {
        return Err(CliError::new(
            ErrorCode::Failed,
            "Could not read your Workspace from the Service.",
            "sigo workspace list",
        ));
    };
    let mut projects = Vec::new();
    let mut outcomes = Vec::new();
    let mut evidence = Vec::new();
    let mut tasks = Vec::new();
    let mut decisions = Vec::new();
    for col in collections {
        match col.collection.as_str() {
            PROJECTS_COLLECTION => {
                for item in col.items {
                    if let Ok(proj) = serde_json::from_value::<WorkspaceProject>(item) {
                        projects.push(proj.with_default_short_id());
                    }
                }
            }
            PROJECT_DECISIONS_COLLECTION => decisions.extend(rows::<ProjectDecision>(col.items)?),
            PROJECT_OUTCOMES_COLLECTION => outcomes.extend(rows::<ProjectOutcome>(col.items)?),
            PROJECT_EVIDENCE_COLLECTION => evidence.extend(col.items),
            TASKS_COLLECTION => tasks.extend(rows::<TaskRow>(col.items)?),
            _ => {}
        }
    }
    let matches = matching_workspace_projects(&projects, &reference);
    let [project] = matches.as_slice() else {
        return Err(CliError::new(
            ErrorCode::Usage,
            "No unique Project matches that reference. Use a Project ID from the list.",
            "sigo project list",
        ));
    };
    let project = (*project).clone();
    if !outcomes.iter().all(ProjectOutcome::valid) {
        return Err(CliError::new(
            ErrorCode::Failed,
            "Could not read Project outcomes.",
            "sigo project view",
        ));
    }
    if !decisions.iter().all(ProjectDecision::valid) {
        return Err(CliError::new(
            ErrorCode::Failed,
            "Could not read Project decisions.",
            "sigo project view",
        ));
    }
    let decisions = project_decisions(&project.id, decisions);
    let outcomes = project_outcomes(&project.id, outcomes);
    let progress = calculate_project_progress(&outcomes);
    if !evidence.iter().all(|row| valid_evidence(row, true)) {
        return Err(unreadable());
    }
    let evidence = project_evidence(&project.id, &outcomes, evidence, tasks);
    Ok(WorkspaceReply::ProjectView(Box::new(ProjectViewData {
        workspace,
        project,
        outcomes,
        evidence,
        decisions,
        progress: Some(progress),
        cache: None,
    })))
}

/// Who is in a Workspace. The local replica does not have them.
pub(crate) async fn read_workspace_members(
    state_dir: &Path,
    workspace_id: &WorkspaceId,
) -> Result<Vec<WorkspaceMember>, CliError> {
    let account = resolve_account(state_dir, true).await?;
    ServiceClient::with_timeout(account.service, LIVE_HTTP_TIMEOUT)
        .map_err(workspace_read_error)?
        .list_workspace_members(account.credential.bearer.expose_secret(), workspace_id)
        .await
        .map_err(workspace_read_error)
}

pub async fn resolve_live_task(
    state_dir: &Path,
    identifier: &str,
    workspace_id: Option<&WorkspaceId>,
) -> Result<Option<ResolvedTask>, CliError> {
    let account = resolve_account(state_dir, true).await?;
    let client = ServiceClient::with_timeout(account.service, LIVE_HTTP_TIMEOUT).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not read your Workspace from the Service.",
            "sigo workspace list",
        )
    })?;
    Ok(client
        .resolve_task_by_identifier(
            account.credential.bearer.expose_secret(),
            identifier,
            workspace_id,
        )
        .await
        .map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not read your Workspace from the Service.",
                "sigo workspace list",
            )
        })?
        .map(|entry| ResolvedTask {
            status: entry.status,
            workspace_id: entry.workspace_id,
            task_id: entry.task_id,
        }))
}
