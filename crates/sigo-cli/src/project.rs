//! CLI Project commands: `sigo project list|view|create|edit|delete|restore` (ADR-0063, SIGO-853).

use sigo_types::id::ProjectId;
use sigo_types::id::{WorkspaceId, WorkspaceMutationId};
use std::io::{self, IsTerminal, Write};
use std::path::Path;

use serde::Serialize;
use serde_json::{Map, Value};
use sigo_service_client::{GUEST_REFUSAL_MESSAGE, WorkspaceRole};
use sigo_workspace_replica::{
    ADD_EVIDENCE_MUTATION, ADD_OUTCOME_MUTATION, CREATE_PROJECT_MUTATION, CacheInfo,
    DELETE_OUTCOME_MUTATION, DELETE_PROJECT_MUTATION, MARK_MET_MUTATION, MOVE_OUTCOME_MUTATION,
    ProjectOutcome, ProjectProgress, ProjectStatus, REMOVE_EVIDENCE_MUTATION,
    REOPEN_OUTCOME_MUTATION, RESTORE_PROJECT_MUTATION, ReplicaMutation, UPDATE_OUTCOME_MUTATION,
    UPDATE_PROJECT_MUTATION, WorkspaceProject, deleted_project_message,
    normalize_create_project_payload, normalize_update_project_payload, project_link_reference,
    valid_evidence, validate_replica_mutation,
};

use crate::acting_agent::acting_agent;
use crate::codes::ErrorCode;
use crate::local_state::{cli_state_dir, format_iso_utc_ms};
use crate::output::{CliError, OutputWriter, RequestId};
use crate::workspace::{
    MutationData, PickerOption, ProjectViewData, Workspace, WorkspaceOperation, WorkspaceReply,
    cache_text, can_choose_reference, choose_reference, new_id, open_workspace_web,
    preferred_workspace_selector, read_catalog, sanitize_display, select_workspace,
    workspace_request, workspace_role_text,
};

#[derive(Debug, Default)]
pub struct ProjectFieldOptions {
    pub workspace: Option<String>,
    pub no_wait: bool,
    pub summary: Option<String>,
    pub icon: Option<String>,
    pub color: Option<String>,
    pub status: Option<String>,
    pub via: Option<String>,
    pub lead: Option<String>,
    pub target_date: Option<String>,
    pub repository: Option<String>,
}

#[derive(Debug, Default)]
pub struct ProjectEditOptions {
    pub fields: ProjectFieldOptions,
    pub name: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectListRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    workspace: &'a Workspace,
    projects: &'a [WorkspaceProject],
    cache: &'a Option<CacheInfo>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectViewRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    workspace: &'a Workspace,
    project: &'a WorkspaceProject,
    outcomes: &'a [ProjectOutcome],
    evidence: &'a [Value],
    #[serde(skip_serializing_if = "Option::is_none")]
    progress: Option<ProjectProgress>,
    cache: &'a Option<CacheInfo>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectWriteRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    operation: &'static str,
    id: &'a ProjectId,
    mutation_id: &'a WorkspaceMutationId,
    queued: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    project: Option<&'a WorkspaceProject>,
}

async fn current_workspace(
    state_dir: &Path,
    workspace_flag: Option<&str>,
    is_json: bool,
) -> Result<Workspace, CliError> {
    let catalog = read_catalog(state_dir).await?;
    let env_ws = std::env::var("SIGO_WORKSPACE").ok();
    let selector = preferred_workspace_selector(&catalog, workspace_flag, env_ws.as_deref());
    select_workspace(state_dir, &catalog.workspaces, selector, is_json).await
}

async fn choose_project(state_dir: &Path, workspace_id: &WorkspaceId) -> Result<String, CliError> {
    let next = "sigo project list";
    let reply = workspace_request(
        state_dir,
        WorkspaceOperation::ProjectList {
            workspace_id: workspace_id.to_owned(),
        },
    )
    .await?;
    let WorkspaceReply::ProjectList(list) = reply else {
        return Err(CliError::new(
            ErrorCode::Failed,
            "Could not read Projects.",
            next,
        ));
    };
    let options: Vec<_> = list
        .projects
        .iter()
        .map(|project| PickerOption {
            value: project.id.clone(),
            label: sanitize_display(&project.name),
            hint: Some(project_link_reference(&project.name, &project.short_id)),
        })
        .collect();
    choose_reference("Project", &options, next).map(ProjectId::into_inner)
}

async fn read_project(
    state_dir: &Path,
    workspace_flag: Option<&str>,
    selector: Option<&str>,
    is_json: bool,
) -> Result<ProjectViewData, CliError> {
    let next = "sigo project list";
    let reference = if let Some(raw) = selector {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.chars().count() > 256 {
            return Err(CliError::new(
                ErrorCode::Usage,
                "Enter a Project name, ID, or short reference.",
                next,
            ));
        }
        Some(trimmed.to_owned())
    } else {
        if !can_choose_reference(is_json) {
            return Err(CliError::new(
                ErrorCode::Usage,
                "Enter a Project name, ID, or short reference.",
                next,
            ));
        }
        None
    };

    let workspace = current_workspace(state_dir, workspace_flag, is_json).await?;
    let resolved_ref = match reference {
        Some(r) => r,
        None => choose_project(state_dir, &workspace.id).await?,
    };
    match workspace_request(
        state_dir,
        WorkspaceOperation::ProjectView {
            workspace_id: workspace.id,
            reference: resolved_ref,
        },
    )
    .await?
    {
        WorkspaceReply::ProjectView(data) => Ok(*data),
        _ => Err(CliError::new(
            ErrorCode::Failed,
            "Could not read the Project.",
            next,
        )),
    }
}

fn project_line(project: &WorkspaceProject) -> String {
    format!(
        "{}  {}  {}",
        project.short_id,
        sanitize_display(&project.name),
        project.status.label()
    )
}

fn optional_value(value: &str) -> Option<&str> {
    if value.trim().eq_ignore_ascii_case("none") {
        None
    } else {
        Some(value)
    }
}

fn normalize_status_flag(raw: &str) -> String {
    let trimmed = raw.trim().to_ascii_lowercase();
    let mut out = String::with_capacity(trimmed.len());
    let mut in_sep = false;
    for ch in trimmed.chars() {
        if ch.is_whitespace() || ch == '-' {
            if !in_sep {
                out.push('_');
                in_sep = true;
            }
        } else {
            out.push(ch);
            in_sep = false;
        }
    }
    out
}

fn validate_status(status: Option<&str>) -> Result<(), CliError> {
    if status.is_some_and(|value| ProjectStatus::parse(&normalize_status_flag(value)).is_none()) {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Choose a Project status: planned, in_progress, paused, completed, or canceled.",
            "Use --status planned to plan the Project.",
        ));
    }
    Ok(())
}

fn build_metadata_fields(fields: &ProjectFieldOptions) -> Map<String, Value> {
    let mut map = Map::new();
    if let Some(ref summary) = fields.summary {
        map.insert("summary".to_owned(), Value::String(summary.clone()));
    }
    if let Some(ref icon) = fields.icon {
        match optional_value(icon) {
            None => {
                map.insert("icon".to_owned(), Value::Null);
            }
            Some(v) => {
                map.insert("icon".to_owned(), Value::String(v.to_owned()));
            }
        }
    }
    if let Some(ref color) = fields.color {
        map.insert(
            "color".to_owned(),
            Value::String(color.trim().to_ascii_lowercase()),
        );
    }
    if let Some(ref status) = fields.status {
        map.insert(
            "status".to_owned(),
            Value::String(normalize_status_flag(status)),
        );
    }
    if let Some(ref lead) = fields.lead {
        match optional_value(lead) {
            None => {
                map.insert("leadAccountId".to_owned(), Value::Null);
            }
            Some(v) => {
                map.insert("leadAccountId".to_owned(), Value::String(v.to_owned()));
            }
        }
    }
    if let Some(ref target_date) = fields.target_date {
        match optional_value(target_date) {
            None => {
                map.insert("targetDate".to_owned(), Value::Null);
            }
            Some(v) => {
                map.insert("targetDate".to_owned(), Value::String(v.to_owned()));
            }
        }
    }
    if let Some(ref repository) = fields.repository {
        let repos = match optional_value(repository) {
            None => Vec::new(),
            Some(v) => v.split(',').map(|s| Value::String(s.to_owned())).collect(),
        };
        map.insert("repositories".to_owned(), Value::Array(repos));
    }
    map
}

fn assert_can_write(workspace: &Workspace) -> Result<(), CliError> {
    if workspace.role == WorkspaceRole::Guest {
        return Err(CliError::new(
            ErrorCode::Usage,
            GUEST_REFUSAL_MESSAGE,
            "sigo project list",
        ));
    }
    Ok(())
}

pub(crate) fn confirm_change(yes: bool, message: &str, command: &str) -> Result<(), CliError> {
    if yes {
        return Ok(());
    }
    let next = format!("{command} --yes");
    if !io::stdin().is_terminal() || !io::stderr().is_terminal() {
        return Err(CliError::new(
            ErrorCode::Usage,
            "This operation requires confirmation.",
            next,
        ));
    }
    let mut stderr = io::stderr().lock();
    let _ = write!(stderr, "{message} [y/N] ");
    let _ = stderr.flush();
    drop(stderr);
    let mut line = String::new();
    if io::stdin().read_line(&mut line).is_err() {
        return Err(CliError::new(
            ErrorCode::Failed,
            "No changes made.",
            command,
        ));
    }
    let trimmed = line.trim().to_ascii_lowercase();
    if trimmed == "y" || trimmed == "yes" {
        Ok(())
    } else {
        Err(CliError::new(
            ErrorCode::Failed,
            "No changes made.",
            command,
        ))
    }
}

fn operation_name(mutation_type: &str) -> &'static str {
    match mutation_type {
        CREATE_PROJECT_MUTATION => "create",
        DELETE_PROJECT_MUTATION => "delete",
        RESTORE_PROJECT_MUTATION => "restore",
        // `UPDATE_PROJECT_MUTATION` and any other edit.
        _ => "edit",
    }
}

async fn write_project(
    state_dir: &Path,
    workspace: &Workspace,
    project_id: &ProjectId,
    mut mutation: ReplicaMutation,
    wait: bool,
    via: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    if let Some(agent) = acting_agent(via)? {
        let payload = mutation.payload.as_object_mut().ok_or_else(|| {
            CliError::new(
                ErrorCode::Failed,
                "Could not prepare the Project write.",
                "sigo project --help",
            )
        })?;
        payload.insert("via".to_owned(), Value::String(agent));
    }
    let operation = operation_name(&mutation.mutation_type);
    let mutation_id = mutation.mutation_id.clone();

    let reply = workspace_request(
        state_dir,
        WorkspaceOperation::Mutate {
            workspace_id: workspace.id.clone(),
            mutation,
            wait,
        },
    )
    .await?;

    let WorkspaceReply::Mutation(outcome) = reply else {
        return Err(CliError {
            code: ErrorCode::Failed,
            message: "Could not confirm the Workspace write.".to_owned(),
            next: "sigo project list".to_owned(),
            request_id: Some(RequestId::Mutation(mutation_id.clone())),
            required_version: None,
        });
    };

    match outcome {
        MutationData::Queued {
            mutation_id: confirmed_id,
        } => {
            if confirmed_id != mutation_id {
                return Err(CliError {
                    code: ErrorCode::Failed,
                    message: "Could not confirm the Workspace write.".to_owned(),
                    next: "sigo project list".to_owned(),
                    request_id: Some(RequestId::Mutation(mutation_id.clone())),
                    required_version: None,
                });
            }
            output.result(
                &ProjectWriteRecord {
                    record_type: "project_write",
                    operation,
                    id: project_id,
                    mutation_id: &confirmed_id,
                    queued: true,
                    project: None,
                },
                &format!("Queued Project {operation} ({project_id})."),
            );
            Ok(())
        }
        MutationData::Confirmed {
            mutation_id: confirmed_id,
            result,
        } => {
            if confirmed_id != mutation_id {
                return Err(CliError {
                    code: ErrorCode::Failed,
                    message: "Could not confirm the Workspace write.".to_owned(),
                    next: "sigo project list".to_owned(),
                    request_id: Some(RequestId::Mutation(mutation_id.clone())),
                    required_version: None,
                });
            }
            let project: WorkspaceProject = result
                .get("project")
                .cloned()
                .and_then(|v| serde_json::from_value::<WorkspaceProject>(v).ok())
                .map(WorkspaceProject::with_default_short_id)
                .ok_or_else(|| {
                    CliError::new(
                        ErrorCode::Failed,
                        "Could not confirm the Workspace write.",
                        "sigo project list",
                    )
                })?;
            let line = match operation {
                "delete" => sanitize_display(&deleted_project_message(&project)),
                "restore" => format!("Restored {}.", sanitize_display(&project.name)),
                _ => project_line(&project),
            };
            output.result(
                &ProjectWriteRecord {
                    record_type: "project_write",
                    operation,
                    id: project_id,
                    mutation_id: &confirmed_id,
                    queued: false,
                    project: Some(&project),
                },
                &line,
            );
            Ok(())
        }
    }
}

// ---- Public CLI command entrypoints ----

pub async fn run_list(
    workspace_flag: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let workspace = current_workspace(&state_dir, workspace_flag, output.is_json()).await?;
    let reply = workspace_request(
        &state_dir,
        WorkspaceOperation::ProjectList {
            workspace_id: workspace.id,
        },
    )
    .await?;
    let WorkspaceReply::ProjectList(result) = reply else {
        return Err(CliError::new(
            ErrorCode::Failed,
            "Could not read Projects.",
            "sigo project list",
        ));
    };

    let mut lines = Vec::new();
    lines.push(format!(
        "{} ({})",
        sanitize_display(&result.workspace.name),
        result.workspace.key
    ));
    lines.push(workspace_role_text(&result.workspace).to_owned());
    lines.push(String::new());
    if result.projects.is_empty() {
        lines.push("No Projects.".to_owned());
    } else {
        for project in &result.projects {
            lines.push(project_line(project));
        }
    }
    lines.push(String::new());
    lines.push(cache_text(result.cache));

    output.result(
        &ProjectListRecord {
            record_type: "project_list",
            workspace: &result.workspace,
            projects: &result.projects,
            cache: &result.cache,
        },
        &lines.join("\n"),
    );
    Ok(())
}

pub async fn run_view(
    selector: Option<&str>,
    workspace_flag: Option<&str>,
    web: bool,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let result = read_project(&state_dir, workspace_flag, selector, output.is_json()).await?;
    let project = &result.project;

    if web {
        let reference = project_link_reference(&project.name, &project.short_id);
        return open_workspace_web(
            &state_dir,
            &result.workspace.id,
            Some(("project", reference.as_str())),
            output,
        )
        .await;
    }

    let mut lines = Vec::new();
    lines.push(project_line(project));
    lines.push(workspace_role_text(&result.workspace).to_owned());
    if let Some(deleted_at) = project.deleted_at {
        lines.push(sanitize_display(&deleted_project_message(project)));
        lines.push(format!("Deleted: {}", format_iso_utc_ms(deleted_at)));
    }
    if !project.summary.is_empty() {
        lines.push(sanitize_display(&project.summary));
    }
    if let Some(ref icon) = project.icon {
        lines.push(format!("Icon: {icon}"));
    }
    lines.push(format!("Color: {}", project.color));
    if let Some(ref lead) = project.lead_account_id {
        lines.push(format!("Lead: {}", sanitize_display(lead.as_str())));
    }
    if let Some(ref target_date) = project.target_date {
        lines.push(format!("Target date: {target_date}"));
    }
    if !project.repositories.is_empty() {
        lines.push(format!("Repositories: {}", project.repositories.join(", ")));
    }
    if let Some(progress) = result.progress {
        if progress.total == 0 {
            lines.push("No outcomes yet".to_owned());
        } else {
            lines.push(format!(
                "Progress: {} of {} outcomes met",
                progress.completed, progress.total
            ));
        }
    }
    for outcome in &result.outcomes {
        let state = if outcome.met_at.is_some() {
            "Met"
        } else {
            "Not met yet"
        };
        lines.push(format!(
            "{}  {state}  {}",
            outcome.id,
            sanitize_display(&outcome.sentence)
        ));
        if let Some(note) = &outcome.note {
            lines.push(format!("  {}", sanitize_display(note)));
        }
        for row in result
            .evidence
            .iter()
            .filter(|row| row["outcomeId"] == outcome.id)
        {
            lines.push(format!("  {}", evidence_line(row)));
        }
    }
    lines.push(cache_text(result.cache));

    output.result(
        &ProjectViewRecord {
            record_type: "project_view",
            workspace: &result.workspace,
            project,
            outcomes: &result.outcomes,
            evidence: &result.evidence,
            progress: result.progress,
            cache: &result.cache,
        },
        &lines.join("\n"),
    );
    Ok(())
}

pub async fn run_create(
    name: String,
    opts: ProjectFieldOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    validate_status(opts.status.as_deref())?;
    let state_dir = cli_state_dir();
    let workspace =
        current_workspace(&state_dir, opts.workspace.as_deref(), output.is_json()).await?;
    assert_can_write(&workspace)?;

    let id: ProjectId = new_id()?;
    let mut raw_payload = build_metadata_fields(&opts);
    raw_payload.insert("id".to_owned(), Value::String(id.to_string()));
    raw_payload.insert("name".to_owned(), Value::String(name));

    let payload = normalize_create_project_payload(&Value::Object(raw_payload)).map_err(|_| {
        CliError::new(
            ErrorCode::Usage,
            "Check the Project name and metadata.",
            "sigo project create --help",
        )
    })?;

    let mutation = ReplicaMutation {
        mutation_id: new_id()?,
        mutation_type: CREATE_PROJECT_MUTATION.to_owned(),
        payload,
    };
    write_project(
        &state_dir,
        &workspace,
        &id,
        mutation,
        !opts.no_wait,
        opts.via.as_deref(),
        output,
    )
    .await
}

pub async fn run_edit(
    selector: &str,
    opts: ProjectEditOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    validate_status(opts.fields.status.as_deref())?;
    let state_dir = cli_state_dir();
    let view = read_project(
        &state_dir,
        opts.fields.workspace.as_deref(),
        Some(selector),
        output.is_json(),
    )
    .await?;
    assert_can_write(&view.workspace)?;

    let mut raw_fields = build_metadata_fields(&opts.fields);
    if let Some(ref name) = opts.name {
        raw_fields.insert("name".to_owned(), Value::String(name.clone()));
    }
    if raw_fields.is_empty() {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Provide at least one Project field to edit.",
            "sigo project edit --help",
        ));
    }
    raw_fields.insert("id".to_owned(), Value::String(view.project.id.to_string()));

    let payload = normalize_update_project_payload(&Value::Object(raw_fields)).map_err(|_| {
        CliError::new(
            ErrorCode::Usage,
            "Check the Project name and metadata.",
            "sigo project edit --help",
        )
    })?;

    let mutation = ReplicaMutation {
        mutation_id: new_id()?,
        mutation_type: UPDATE_PROJECT_MUTATION.to_owned(),
        payload,
    };
    write_project(
        &state_dir,
        &view.workspace,
        &view.project.id,
        mutation,
        !opts.fields.no_wait,
        opts.fields.via.as_deref(),
        output,
    )
    .await
}

pub async fn run_delete(
    selector: &str,
    workspace_flag: Option<&str>,
    no_wait: bool,
    yes: bool,
    via: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let view = read_project(&state_dir, workspace_flag, Some(selector), output.is_json()).await?;
    assert_can_write(&view.workspace)?;

    confirm_change(
        yes,
        &format!(
            "Delete {}? It can be restored for 30 days.",
            sanitize_display(&view.project.name)
        ),
        &format!(
            "sigo project delete {} --workspace {}",
            view.project.short_id, view.workspace.id
        ),
    )?;

    let mut payload = Map::new();
    payload.insert("id".to_owned(), Value::String(view.project.id.to_string()));
    let mutation = ReplicaMutation {
        mutation_id: new_id()?,
        mutation_type: DELETE_PROJECT_MUTATION.to_owned(),
        payload: Value::Object(payload),
    };
    write_project(
        &state_dir,
        &view.workspace,
        &view.project.id,
        mutation,
        !no_wait,
        via,
        output,
    )
    .await
}

pub async fn run_restore(
    selector: &str,
    workspace_flag: Option<&str>,
    no_wait: bool,
    via: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let view = read_project(&state_dir, workspace_flag, Some(selector), output.is_json()).await?;
    assert_can_write(&view.workspace)?;

    let mut payload = Map::new();
    payload.insert("id".to_owned(), Value::String(view.project.id.to_string()));
    let mutation = ReplicaMutation {
        mutation_id: new_id()?,
        mutation_type: RESTORE_PROJECT_MUTATION.to_owned(),
        payload: Value::Object(payload),
    };
    write_project(
        &state_dir,
        &view.workspace,
        &view.project.id,
        mutation,
        !no_wait,
        via,
        output,
    )
    .await
}

#[derive(Debug, clap::Args)]
pub struct OutcomeArgs {
    #[arg(long, global = true)]
    workspace: Option<String>,
    #[arg(long, global = true)]
    no_wait: bool,
    #[command(subcommand)]
    command: OutcomeCommand,
}

#[derive(Debug, clap::Subcommand)]
enum OutcomeCommand {
    /// Add a sentence to the end of the Project or beside another outcome.
    Add {
        project: String,
        sentence: String,
        #[arg(long)]
        before: Option<String>,
        #[arg(long)]
        after: Option<String>,
    },
    /// Replace the sentence.
    Edit {
        project: String,
        id: String,
        sentence: String,
    },
    /// Move an outcome before or after its neighbor.
    Move {
        project: String,
        id: String,
        #[arg(long, required_unless_present = "after")]
        before: Option<String>,
        #[arg(long)]
        after: Option<String>,
    },
    /// Mark an outcome as met.
    MarkMet { project: String, id: String },
    /// Mark an outcome as not met yet.
    Reopen { project: String, id: String },
    /// Delete an outcome.
    Delete { project: String, id: String },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OutcomeWriteRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    id: &'a str,
    project_id: &'a ProjectId,
    mutation_id: WorkspaceMutationId,
    queued: bool,
    outcome: Option<ProjectOutcome>,
}

pub async fn run_outcome(args: OutcomeArgs, output: &mut OutputWriter<'_>) -> Result<(), CliError> {
    let (project, id, mutation_type, sentence, before, after) = match args.command {
        OutcomeCommand::Add {
            project,
            sentence,
            before,
            after,
        } => (
            project,
            uuid::Uuid::new_v4().to_string(),
            ADD_OUTCOME_MUTATION,
            Some(sentence),
            before,
            after,
        ),
        OutcomeCommand::Edit {
            project,
            id,
            sentence,
        } => (
            project,
            id,
            UPDATE_OUTCOME_MUTATION,
            Some(sentence),
            None,
            None,
        ),
        OutcomeCommand::Move {
            project,
            id,
            before,
            after,
        } => (project, id, MOVE_OUTCOME_MUTATION, None, before, after),
        OutcomeCommand::MarkMet { project, id } => {
            (project, id, MARK_MET_MUTATION, None, None, None)
        }
        OutcomeCommand::Reopen { project, id } => {
            (project, id, REOPEN_OUTCOME_MUTATION, None, None, None)
        }
        OutcomeCommand::Delete { project, id } => {
            (project, id, DELETE_OUTCOME_MUTATION, None, None, None)
        }
    };
    let state_dir = cli_state_dir();
    let view = read_project(
        &state_dir,
        args.workspace.as_deref(),
        Some(&project),
        output.is_json(),
    )
    .await?;
    assert_can_write(&view.workspace)?;
    let mut payload = Map::from_iter([
        (
            "projectId".to_owned(),
            Value::String(view.project.id.to_string()),
        ),
        ("id".to_owned(), Value::String(id.clone())),
    ]);
    for (key, value) in [
        ("sentence", sentence),
        ("beforeId", before),
        ("afterId", after),
    ] {
        if let Some(value) = value {
            payload.insert(key.to_owned(), Value::String(value));
        }
    }
    let (mutation_id, result) = send_project_change(
        &state_dir,
        view.workspace.id,
        mutation_type,
        Value::Object(payload),
        !args.no_wait,
        "sigo project outcome --help",
    )
    .await?;
    let failed = || {
        CliError::new(
            ErrorCode::Failed,
            "Could not confirm the outcome write.",
            "sigo project view",
        )
    };
    let outcome = if let Some(mut result) = result {
        let value = result.get_mut("outcome").ok_or_else(failed)?.take();
        let outcome = serde_json::from_value::<ProjectOutcome>(value).map_err(|_| failed())?;
        if !outcome.valid() || outcome.project_id != view.project.id || outcome.id != id {
            return Err(failed());
        }
        Some(outcome)
    } else {
        None
    };
    let line = outcome.as_ref().map_or_else(
        || format!("Queued outcome change ({id})."),
        |row| format!("{id}  {}", sanitize_display(&row.sentence)),
    );
    output.result(
        &OutcomeWriteRecord {
            record_type: "project_outcome_write",
            id: &id,
            project_id: &view.project.id,
            mutation_id,
            queued: outcome.is_none(),
            outcome,
        },
        &line,
    );
    Ok(())
}

async fn send_project_change(
    state_dir: &Path,
    workspace_id: WorkspaceId,
    mutation_type: &str,
    payload: Value,
    wait: bool,
    help: &'static str,
) -> Result<(WorkspaceMutationId, Option<Value>), CliError> {
    let mutation = ReplicaMutation {
        mutation_id: new_id()?,
        mutation_type: mutation_type.to_owned(),
        payload,
    };
    validate_replica_mutation(&mutation)
        .map_err(|err| CliError::new(ErrorCode::Usage, err.to_string(), help))?;
    let expected = mutation.mutation_id.clone();
    let reply = workspace_request(
        state_dir,
        WorkspaceOperation::Mutate {
            workspace_id,
            mutation,
            wait,
        },
    )
    .await?;
    match reply {
        WorkspaceReply::Mutation(MutationData::Queued { mutation_id })
            if mutation_id == expected =>
        {
            Ok((mutation_id, None))
        }
        WorkspaceReply::Mutation(MutationData::Confirmed {
            mutation_id,
            result,
        }) if mutation_id == expected => Ok((mutation_id, Some(result))),
        _ => Err(CliError::new(
            ErrorCode::Failed,
            "Could not confirm the Project write.",
            "sigo project view",
        )),
    }
}

#[derive(Debug, clap::Args)]
pub struct EvidenceArgs {
    #[arg(long, global = true)]
    workspace: Option<String>,
    #[arg(long, global = true)]
    no_wait: bool,
    #[command(subcommand)]
    command: EvidenceCommand,
}

#[derive(Debug, clap::Subcommand)]
enum EvidenceCommand {
    /// Show the outcome's evidence, including accepted Task deliveries.
    List { project: String, outcome: String },
    /// Attach a Document ID, an HTTP link or a command and its result.
    Add {
        project: String,
        outcome: String,
        #[arg(long, conflicts_with_all = ["url", "command"])]
        document: Option<String>,
        #[arg(long, conflicts_with = "command")]
        url: Option<String>,
        #[arg(long, requires = "summary")]
        command: Option<String>,
        #[arg(long, requires = "command")]
        summary: Option<String>,
    },
    /// Remove a Document, a link or a check from an outcome.
    Remove {
        project: String,
        outcome: String,
        id: String,
    },
}

fn evidence_line(row: &Value) -> String {
    let field = |name: &str| sanitize_display(row[name].as_str().unwrap_or_default());
    match row["kind"].as_str() {
        Some("delivery") => format!(
            "{}  Accepted delivery #{}  {}",
            field("identifier"),
            row["revision"],
            field("title")
        ),
        Some("document") => format!("{}  Document  {}", field("id"), field("documentId")),
        Some("link") => format!("{}  {}", field("id"), field("url")),
        _ => format!(
            "{}  {}  {}",
            field("id"),
            field("command"),
            field("summary")
        ),
    }
}

pub async fn run_evidence(
    args: EvidenceArgs,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let (project, outcome, id, payload) = match args.command {
        EvidenceCommand::List { project, outcome } => (project, outcome, None, Value::Null),
        EvidenceCommand::Add {
            project,
            outcome,
            document,
            url,
            command,
            summary,
        } => {
            let payload = if let Some(document_id) = document {
                serde_json::json!({"kind": "document", "documentId": document_id})
            } else if let Some(url) = url {
                serde_json::json!({"kind": "link", "url": url})
            } else {
                serde_json::json!({"kind": "check", "command": command, "summary": summary})
            };
            (
                project,
                outcome,
                Some(uuid::Uuid::new_v4().to_string()),
                payload,
            )
        }
        EvidenceCommand::Remove {
            project,
            outcome,
            id,
        } => (project, outcome, Some(id), serde_json::json!({})),
    };
    let state_dir = cli_state_dir();
    let view = read_project(
        &state_dir,
        args.workspace.as_deref(),
        Some(&project),
        output.is_json(),
    )
    .await?;
    if !view.outcomes.iter().any(|row| row.id == outcome) {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Choose an outcome in this Project.",
            "sigo project view",
        ));
    }
    let project_id = view.project.id;
    let Some(id) = id else {
        let rows: Vec<_> = view
            .evidence
            .iter()
            .filter(|row| row["outcomeId"] == outcome)
            .collect();
        let text = if rows.is_empty() {
            "No evidence yet.".to_owned()
        } else {
            rows.iter()
                .map(|row| evidence_line(row))
                .collect::<Vec<_>>()
                .join("\n")
        };
        output.result(&serde_json::json!({
            "type": "project_evidence_list", "projectId": project_id, "outcomeId": outcome, "evidence": rows
        }), &text);
        return Ok(());
    };
    assert_can_write(&view.workspace)?;
    let mutation_type = if payload.get("kind").is_some() {
        ADD_EVIDENCE_MUTATION
    } else {
        REMOVE_EVIDENCE_MUTATION
    };
    let mut fields = payload.as_object().cloned().unwrap_or_default();
    fields.insert("id".to_owned(), id.clone().into());
    fields.insert("projectId".to_owned(), project_id.as_str().into());
    fields.insert("outcomeId".to_owned(), outcome.clone().into());
    let (mutation_id, result) = send_project_change(
        &state_dir,
        view.workspace.id,
        mutation_type,
        Value::Object(fields),
        !args.no_wait,
        "sigo project evidence --help",
    )
    .await?;
    let queued = result.is_none();
    let evidence = result
        .and_then(|mut value| value.get_mut("evidence").map(Value::take))
        .unwrap_or_default();
    if !queued
        && (!valid_evidence(&evidence, true)
            || evidence.get("id").and_then(Value::as_str) != Some(id.as_str())
            || evidence.get("outcomeId").and_then(Value::as_str) != Some(outcome.as_str())
            || evidence.get("projectId").and_then(Value::as_str) != Some(project_id.as_str()))
    {
        return Err(CliError::new(
            ErrorCode::Failed,
            "Could not confirm the evidence write.",
            "sigo project view",
        ));
    }
    let text = if queued {
        format!("Queued evidence change ({id}).")
    } else {
        evidence_line(&evidence)
    };
    output.result(
        &serde_json::json!({
            "type": "project_evidence_write", "projectId": project_id, "outcomeId": outcome,
            "id": id, "mutationId": mutation_id, "queued": queued, "evidence": evidence
        }),
        &text,
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_status_and_optional_none_flags() {
        assert_eq!(normalize_status_flag("In Progress"), "in_progress");
        assert_eq!(normalize_status_flag(" in-progress "), "in_progress");

        assert_eq!(optional_value("none"), None);
        assert_eq!(optional_value(" NONE "), None);
        assert_eq!(optional_value("tile-2"), Some("tile-2"));
    }

    #[test]
    fn build_metadata_fields_maps_none_and_csv_repositories() {
        let fields = ProjectFieldOptions {
            summary: Some("Reconcile".to_owned()),
            icon: Some("none".to_owned()),
            color: Some("TILE-3".to_owned()),
            status: Some("In-Progress".to_owned()),
            via: None,
            lead: Some("NONE".to_owned()),
            target_date: Some("2027-01-14".to_owned()),
            repository: Some("git@github.com:acme/pay.git,github.com/acme/docs".to_owned()),
            ..Default::default()
        };
        let map = build_metadata_fields(&fields);
        assert_eq!(map.get("icon"), Some(&Value::Null));
        assert_eq!(map.get("leadAccountId"), Some(&Value::Null));
        assert_eq!(map.get("color"), Some(&Value::String("tile-3".to_owned())));
        assert_eq!(
            map.get("status"),
            Some(&Value::String("in_progress".to_owned()))
        );
        assert_eq!(
            map.get("repositories")
                .and_then(Value::as_array)
                .map(Vec::len),
            Some(2)
        );
    }
}
