//! CLI Project commands (ADR-0063, ADR-0131).

mod decision;
mod evidence;
mod outcome;

use decision::decision_line;
pub use decision::{DecisionArgs, run_decision};
use evidence::evidence_line;
pub use evidence::{EvidenceArgs, run_evidence};
pub use outcome::{OutcomeArgs, run_outcome};

use sigo_types::id::ProjectId;
use sigo_types::id::{WorkspaceId, WorkspaceMutationId};
use sigo_types::page_address::Page;
use std::io::{self, IsTerminal, Write};
use std::path::Path;

use serde::Serialize;
use serde_json::{Map, Value};
use sigo_service_client::{GUEST_REFUSAL_MESSAGE, WorkspaceRole};
use sigo_workspace_replica::{
    ADD_DECISION_MUTATION, ADD_EVIDENCE_MUTATION, ADD_OUTCOME_MUTATION, CREATE_PROJECT_MUTATION,
    CacheInfo, DELETE_OUTCOME_MUTATION, DELETE_PROJECT_MUTATION, MARK_MET_MUTATION,
    MOVE_OUTCOME_MUTATION, ProjectDecision, ProjectOutcome, ProjectProgress, ProjectStatus,
    REMOVE_EVIDENCE_MUTATION, REOPEN_OUTCOME_MUTATION, RESTORE_PROJECT_MUTATION, ReplicaMutation,
    TAKE_BACK_DECISION_MUTATION, UPDATE_DECISION_MUTATION, UPDATE_OUTCOME_MUTATION,
    UPDATE_PROJECT_MUTATION, WorkspaceProject, deleted_project_message,
    normalize_create_project_payload, normalize_update_project_payload, project_link_reference,
    valid_evidence, validate_replica_mutation,
};

use crate::acting_agent::acting_agent;
use crate::codes::ErrorCode;
use crate::local_state::{cli_state_dir, format_iso_utc_ms};
use crate::output::{CliError, OutputWriter};
use crate::workspace::{
    PickerOption, ProjectViewData, Workspace, WorkspaceOperation, WorkspaceReply, cache_text,
    can_choose_reference, choose_reference, current_workspace, new_id, open_workspace_web,
    sanitize_display, submit_mutation, unconfirmed_write, workspace_request, workspace_role_text,
};

#[derive(Debug, clap::Args)]
struct ProjectChangeOptions {
    #[arg(long, global = true)]
    workspace: Option<String>,
    #[arg(long, global = true)]
    no_wait: bool,
}

#[derive(Debug, clap::Args)]
pub struct ProjectWriteOptions {
    #[arg(long)]
    workspace: Option<String>,
    #[arg(long)]
    no_wait: bool,
    /// Name the agent making this change.
    #[arg(long)]
    via: Option<String>,
}

#[derive(Debug, clap::Args)]
pub struct ProjectFieldOptions {
    #[arg(long)]
    summary: Option<String>,
    #[arg(long)]
    icon: Option<String>,
    #[arg(long)]
    color: Option<String>,
    #[arg(long)]
    status: Option<String>,
    #[arg(long)]
    lead: Option<String>,
    #[arg(long)]
    target_date: Option<String>,
    #[arg(long)]
    repository: Option<String>,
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
    decisions: &'a [ProjectDecision],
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
    write: ProjectWriteOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    if let Some(agent) = acting_agent(write.via.as_deref())? {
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
    let written = submit_mutation(
        state_dir,
        workspace.id.clone(),
        mutation,
        !write.no_wait,
        |id| unconfirmed_write(id, "sigo project list"),
    )
    .await?;
    let project = written
        .result
        .map(|mut result| {
            result
                .get_mut("project")
                .and_then(|value| serde_json::from_value::<WorkspaceProject>(value.take()).ok())
                .map(WorkspaceProject::with_default_short_id)
                .filter(|project| project.id == *project_id)
                .ok_or_else(|| {
                    CliError::new(
                        ErrorCode::Failed,
                        "Could not confirm the Workspace write.",
                        "sigo project list",
                    )
                })
        })
        .transpose()?;
    let line = match &project {
        None => format!("Queued Project {operation} ({project_id})."),
        Some(project) if operation == "delete" => {
            sanitize_display(&deleted_project_message(project))
        }
        Some(project) if operation == "restore" => {
            format!("Restored {}.", sanitize_display(&project.name))
        }
        Some(project) => project_line(project),
    };
    output.result(
        &ProjectWriteRecord {
            record_type: "project_write",
            operation,
            id: project_id,
            mutation_id: &written.mutation_id,
            queued: project.is_none(),
            project: project.as_ref(),
        },
        &line,
    );
    Ok(())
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
            &result.workspace,
            |address| {
                Ok(Page::Project {
                    address,
                    project: reference.parse()?,
                })
            },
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
            .filter(|row| row["outcomeId"] == outcome.id.as_str())
        {
            lines.push(format!("  {}", evidence_line(row)));
        }
    }
    lines.push(cache_text(result.cache));

    if !result.decisions.is_empty() {
        lines.push("Decisions".to_owned());
        lines.extend(result.decisions.iter().map(decision_line));
    }
    output.result(
        &ProjectViewRecord {
            record_type: "project_view",
            workspace: &result.workspace,
            project,
            outcomes: &result.outcomes,
            evidence: &result.evidence,
            decisions: &result.decisions,
            progress: result.progress,
            cache: &result.cache,
        },
        &lines.join("\n"),
    );
    Ok(())
}

pub async fn run_create(
    name: String,
    write: ProjectWriteOptions,
    fields: ProjectFieldOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    validate_status(fields.status.as_deref())?;
    let state_dir = cli_state_dir();
    let workspace =
        current_workspace(&state_dir, write.workspace.as_deref(), output.is_json()).await?;
    assert_can_write(&workspace)?;

    let id: ProjectId = new_id()?;
    let mut raw_payload = build_metadata_fields(&fields);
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
    write_project(&state_dir, &workspace, &id, mutation, write, output).await
}

#[derive(Debug, clap::Args)]
pub struct LifecycleArgs {
    project: String,
    #[command(flatten)]
    write: ProjectWriteOptions,
}

pub enum Lifecycle {
    Finish,
    Pause,
    Cancel,
    Reopen,
    Continue,
}

pub async fn run_lifecycle(
    args: LifecycleArgs,
    action: Lifecycle,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    use ProjectStatus::{Canceled, Completed, InProgress, Paused, Planned};

    let state_dir = cli_state_dir();
    let view = read_project(
        &state_dir,
        args.write.workspace.as_deref(),
        Some(&args.project),
        output.is_json(),
    )
    .await?;
    assert_can_write(&view.workspace)?;
    let status = match (action, view.project.status) {
        (Lifecycle::Finish, Planned | InProgress) => Completed,
        (Lifecycle::Pause, Planned | InProgress) => Paused,
        (Lifecycle::Cancel, Planned | InProgress) => Canceled,
        (Lifecycle::Continue, Paused) | (Lifecycle::Reopen, Completed | Canceled) => InProgress,
        _ => {
            return Err(CliError::new(
                ErrorCode::Usage,
                format!(
                    "This action is unavailable for a Project that is {}.",
                    view.project.status.label()
                ),
                "Check the current status with sigo project view <project>.",
            ));
        }
    };
    let fields = Map::from_iter([(
        "status".to_owned(),
        Value::String(status.as_str().to_owned()),
    )]);
    write_edit(&state_dir, &view, args.write, fields, output).await
}

pub async fn run_edit(
    selector: &str,
    write: ProjectWriteOptions,
    name: Option<String>,
    fields: ProjectFieldOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    validate_status(fields.status.as_deref())?;
    let state_dir = cli_state_dir();
    let view = read_project(
        &state_dir,
        write.workspace.as_deref(),
        Some(selector),
        output.is_json(),
    )
    .await?;
    assert_can_write(&view.workspace)?;

    let mut raw_fields = build_metadata_fields(&fields);
    if let Some(name) = name {
        raw_fields.insert("name".to_owned(), Value::String(name));
    }
    write_edit(&state_dir, &view, write, raw_fields, output).await
}

async fn write_edit(
    state_dir: &Path,
    view: &ProjectViewData,
    write: ProjectWriteOptions,
    mut raw_fields: Map<String, Value>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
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
        state_dir,
        &view.workspace,
        &view.project.id,
        mutation,
        write,
        output,
    )
    .await
}

pub async fn run_delete(
    selector: &str,
    write: ProjectWriteOptions,
    yes: bool,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let view = read_project(
        &state_dir,
        write.workspace.as_deref(),
        Some(selector),
        output.is_json(),
    )
    .await?;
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
        write,
        output,
    )
    .await
}

pub async fn run_restore(
    selector: &str,
    write: ProjectWriteOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let view = read_project(
        &state_dir,
        write.workspace.as_deref(),
        Some(selector),
        output.is_json(),
    )
    .await?;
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
        write,
        output,
    )
    .await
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
    let written = submit_mutation(state_dir, workspace_id, mutation, wait, |_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not confirm the Project write.",
            "sigo project view",
        )
    })
    .await?;
    Ok((written.mutation_id, written.result))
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
            lead: Some("NONE".to_owned()),
            target_date: Some("2027-01-14".to_owned()),
            repository: Some("git@github.com:acme/pay.git,github.com/acme/docs".to_owned()),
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
