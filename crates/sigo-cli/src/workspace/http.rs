use super::{
    CatalogData, CliError, DocumentId, DocumentListData, DocumentViewData, ErrorCode,
    FailureContext, GET_DOCUMENT_QUERY, GET_TASK_CONTEXT_QUERY, GUEST_REFUSAL_MESSAGE,
    LIST_DOCUMENTS_QUERY, LIVE_HTTP_TIMEOUT, MutationData, POST_TASK_COMMENT_MUTATION,
    PROJECTS_COLLECTION, Path, ProjectListData, ProjectViewData, ReplicaMutation, ResolvedAccount,
    ResolvedTask, ServiceClient, ServiceError, TASK_STATUSES_COLLECTION, TASKS_COLLECTION,
    TaskCommentThreadView, TaskFilters, TaskId, TaskListData, TaskListRow, TaskProjectContext,
    TaskRow, TaskStatusRow, TaskViewData, Value, Workspace, WorkspaceDocument,
    WorkspaceDocumentListItem, WorkspaceId, WorkspaceMember, WorkspaceMutateInput,
    WorkspaceOperation, WorkspaceProject, WorkspacePullOutput, WorkspaceQueryInput, WorkspaceReply,
    effective_task_project_id, json, matching_workspace_projects, read_workspace_default,
    resolve_account, resolve_task_status, save_workspace_default, select_task_rows,
    service_failure, sort_workspace_projects, task_project_progress, unconfirmed_service_write,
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
    // Rules such as a duplicate Project name or a deleted Task are only known to the Service.
    let explained = project_write || mutation.mutation_type == POST_TASK_COMMENT_MUTATION;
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
                explained,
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
    let mut detail: LiveTaskContext = serde_json::from_value(output.result).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not read your Workspace from the Service.",
            "sigo workspace list",
        )
    })?;
    let status_is_live = detail.status.as_ref().is_some_and(|status| {
        status.deleted_at.is_none()
            && status.merged_into_id.is_none()
            && status.id == detail.task.status_id
    });
    if !status_is_live {
        let pulled = client
            .pull_workspace(account.credential.bearer.expose_secret(), &workspace.id, 0)
            .await
            .map_err(workspace_read_error)?;
        if let WorkspacePullOutput::Snapshot { collections, .. } = pulled {
            let mut statuses = Vec::new();
            for col in collections {
                if col.collection == TASK_STATUSES_COLLECTION {
                    for item in col.items {
                        if let Ok(status) = serde_json::from_value::<TaskStatusRow>(item) {
                            statuses.push(status);
                        }
                    }
                }
            }
            if !statuses.is_empty() {
                detail.status = resolve_task_status(&detail.task.status_id, &statuses).cloned();
            }
        }
    }
    Ok(WorkspaceReply::TaskView(Box::new(TaskViewData {
        workspace,
        task: detail.task,
        status: detail.status,
        comment_threads: detail.comment_threads,
        project: detail.project,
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
    let mut tasks = Vec::new();
    let mut statuses = Vec::new();
    let mut labels = Vec::new();
    for col in collections {
        if col.collection == TASKS_COLLECTION {
            for item in col.items {
                if let Ok(task) = serde_json::from_value::<TaskRow>(item) {
                    tasks.push(task);
                }
            }
        } else if col.collection == sigo_workspace_replica::TASK_LABELS_COLLECTION {
            for item in col.items {
                let label: sigo_workspace_replica::TaskLabel = serde_json::from_value(item)
                    .map_err(|_| {
                        CliError::new(
                            ErrorCode::Failed,
                            "Could not read Task labels.",
                            "sigo task list",
                        )
                    })?;
                if label.is_live() {
                    labels.push(label);
                }
            }
        } else if col.collection == TASK_STATUSES_COLLECTION {
            for item in col.items {
                if let Ok(status) = serde_json::from_value::<TaskStatusRow>(item) {
                    statuses.push(status);
                }
            }
        }
    }
    let selected = select_task_rows(tasks, &statuses, &filters, &account.account.id)
        .into_iter()
        .map(TaskListRow::from)
        .collect();
    Ok(WorkspaceReply::TaskList(TaskListData {
        workspace,
        tasks: selected,
        statuses,
        labels,
        cache: None,
    }))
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
    let mut tasks = Vec::new();
    let mut statuses = Vec::new();
    for col in collections {
        if col.collection == PROJECTS_COLLECTION {
            for item in col.items {
                if let Ok(proj) = serde_json::from_value::<WorkspaceProject>(item) {
                    projects.push(proj.with_default_short_id());
                }
            }
        } else if col.collection == TASKS_COLLECTION {
            for item in col.items {
                if let Ok(task) = serde_json::from_value::<TaskRow>(item) {
                    tasks.push(task);
                }
            }
        } else if col.collection == TASK_STATUSES_COLLECTION {
            for item in col.items {
                if let Ok(status) = serde_json::from_value::<TaskStatusRow>(item) {
                    statuses.push(status);
                }
            }
        }
    }
    project_view(workspace, &reference, &projects, tasks, &statuses)
}

fn project_view(
    workspace: Workspace,
    reference: &str,
    projects: &[WorkspaceProject],
    tasks: Vec<TaskRow>,
    statuses: &[TaskStatusRow],
) -> Result<WorkspaceReply, CliError> {
    let matches = matching_workspace_projects(projects, reference);
    let [project] = matches.as_slice() else {
        return Err(CliError::new(
            ErrorCode::Usage,
            "No unique Project matches that reference. Use a Project ID from the list.",
            "sigo project list",
        ));
    };
    let project = (*project).clone();
    let effective_tasks = if tasks.iter().any(|t| t.parent_task_id.is_some()) {
        let by_id: std::collections::HashMap<TaskId, TaskRow> =
            tasks.iter().map(|t| (t.id.clone(), t.clone())).collect();
        let mut rows = Vec::with_capacity(tasks.len());
        for mut task in tasks {
            if task.parent_task_id.is_some() {
                task.project_id = effective_task_project_id(&task, |id| by_id.get(id).cloned());
            }
            rows.push(task);
        }
        rows
    } else {
        tasks
    };
    let progress = task_project_progress(&project.id, &effective_tasks, statuses);
    Ok(WorkspaceReply::ProjectView(Box::new(ProjectViewData {
        workspace,
        project,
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
