//! CLI Project commands: `sigo project list|view|create|edit|delete|restore` (ADR-0063, SIGO-853).

use std::io::{self, IsTerminal, Write};
use std::path::Path;

use serde::Serialize;
use serde_json::{Map, Value};
use sigo_daemon::workspace_replica::projects::{
    CREATE_PROJECT_MUTATION, DELETE_PROJECT_MUTATION, ProjectProgress, RESTORE_PROJECT_MUTATION,
    UPDATE_PROJECT_MUTATION, WorkspaceProject, deleted_project_message,
    normalize_create_project_payload, normalize_update_project_payload, project_link_reference,
};
use sigo_daemon::workspace_replica::types::{CacheInfo, ReplicaMutation};
use sigo_service_client::workspaces::{Workspace, WorkspaceRole};
use uuid::Uuid;

use crate::codes::{ErrorCode, ExitCode};
use crate::local_state::{cli_state_dir, format_iso_utc_ms};
use crate::output::{CliError, OutputWriter};
use crate::workspace::{
    MutationData, PickerOption, ProjectViewData, WorkspaceOperation, WorkspaceReply, build_runtime,
    cache_text, can_choose_reference, choose_reference, open_workspace_web,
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
    id: &'a str,
    mutation_id: &'a str,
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
    select_workspace(&catalog.workspaces, selector, is_json)
}

async fn choose_project(state_dir: &Path, workspace_id: &str) -> Result<String, CliError> {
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
    let options: Vec<PickerOption> = list
        .projects
        .iter()
        .map(|project| PickerOption {
            value: project.id.clone(),
            label: sanitize_display(&project.name),
            hint: Some(project_link_reference(&project.name, &project.short_id)),
        })
        .collect();
    choose_reference("Project", &options, next)
}

async fn read_project(
    state_dir: &Path,
    workspace_flag: Option<&str>,
    selector: Option<&str>,
    is_json: bool,
) -> Result<ProjectViewData, CliError> {
    let next = "sigo project list";
    let reference = match selector {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() || trimmed.chars().count() > 256 {
                return Err(CliError::new(
                    ErrorCode::Usage,
                    "Enter a Project name, ID, or short reference.",
                    next,
                ));
            }
            Some(trimmed.to_owned())
        }
        None => {
            if !can_choose_reference(is_json) {
                return Err(CliError::new(
                    ErrorCode::Usage,
                    "Enter a Project name, ID, or short reference.",
                    next,
                ));
            }
            None
        }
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
            "Guests can only view this Workspace.",
            "sigo project list",
        ));
    }
    Ok(())
}

fn confirm_change(yes: bool, message: &str, command: &str) -> Result<(), CliError> {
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
        UPDATE_PROJECT_MUTATION => "edit",
        DELETE_PROJECT_MUTATION => "delete",
        RESTORE_PROJECT_MUTATION => "restore",
        _ => "edit",
    }
}

async fn write_project(
    state_dir: &Path,
    workspace: &Workspace,
    project_id: &str,
    mutation: ReplicaMutation,
    wait: bool,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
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
            request_id: Some(mutation_id),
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
                    request_id: Some(mutation_id),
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
                    request_id: Some(mutation_id),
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

pub fn run_list(workspace: Option<String>, output: &mut OutputWriter<'_>) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(list_async(workspace.as_deref(), output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn list_async(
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

pub fn run_view(
    project: Option<String>,
    workspace: Option<String>,
    web: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(view_async(
        project.as_deref(),
        workspace.as_deref(),
        web,
        output,
    )) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn view_async(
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

    let brief = project
        .brief_markdown
        .split('\n')
        .map(sanitize_display)
        .collect::<Vec<_>>()
        .join("\n");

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
        lines.push(format!("Lead: {}", sanitize_display(lead)));
    }
    if let Some(ref target_date) = project.target_date {
        lines.push(format!("Target date: {target_date}"));
    }
    if !project.repositories.is_empty() {
        lines.push(format!("Repositories: {}", project.repositories.join(", ")));
    }
    if let Some(progress) = result.progress {
        lines.push(format!(
            "Progress: {} of {}",
            progress.completed, progress.total
        ));
    }
    if !brief.is_empty() {
        lines.push(format!("\n{brief}\n"));
    }
    lines.push(cache_text(result.cache));

    output.result(
        &ProjectViewRecord {
            record_type: "project_view",
            workspace: &result.workspace,
            project,
            progress: result.progress,
            cache: &result.cache,
        },
        &lines.join("\n"),
    );
    Ok(())
}

pub fn run_create(
    name: String,
    opts: ProjectFieldOptions,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(create_async(name, opts, output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn create_async(
    name: String,
    opts: ProjectFieldOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let workspace =
        current_workspace(&state_dir, opts.workspace.as_deref(), output.is_json()).await?;
    assert_can_write(&workspace)?;

    let id = Uuid::new_v4().to_string();
    let mut raw_payload = build_metadata_fields(&opts);
    raw_payload.insert("id".to_owned(), Value::String(id.clone()));
    raw_payload.insert("name".to_owned(), Value::String(name));

    let payload = normalize_create_project_payload(&Value::Object(raw_payload)).map_err(|_| {
        CliError::new(
            ErrorCode::Usage,
            "Check the Project name and metadata.",
            "sigo project create --help",
        )
    })?;

    let mutation = ReplicaMutation {
        mutation_id: Uuid::new_v4().to_string(),
        mutation_type: CREATE_PROJECT_MUTATION.to_owned(),
        payload,
    };
    write_project(&state_dir, &workspace, &id, mutation, !opts.no_wait, output).await
}

pub fn run_edit(
    project: String,
    opts: ProjectEditOptions,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(edit_async(&project, opts, output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn edit_async(
    selector: &str,
    opts: ProjectEditOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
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
    raw_fields.insert("id".to_owned(), Value::String(view.project.id.clone()));

    let payload = normalize_update_project_payload(&Value::Object(raw_fields)).map_err(|_| {
        CliError::new(
            ErrorCode::Usage,
            "Check the Project name and metadata.",
            "sigo project edit --help",
        )
    })?;

    let mutation = ReplicaMutation {
        mutation_id: Uuid::new_v4().to_string(),
        mutation_type: UPDATE_PROJECT_MUTATION.to_owned(),
        payload,
    };
    write_project(
        &state_dir,
        &view.workspace,
        &view.project.id,
        mutation,
        !opts.fields.no_wait,
        output,
    )
    .await
}

pub fn run_delete(
    project: String,
    workspace: Option<String>,
    no_wait: bool,
    yes: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(delete_async(
        &project,
        workspace.as_deref(),
        no_wait,
        yes,
        output,
    )) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn delete_async(
    selector: &str,
    workspace_flag: Option<&str>,
    no_wait: bool,
    yes: bool,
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
    payload.insert("id".to_owned(), Value::String(view.project.id.clone()));
    let mutation = ReplicaMutation {
        mutation_id: Uuid::new_v4().to_string(),
        mutation_type: DELETE_PROJECT_MUTATION.to_owned(),
        payload: Value::Object(payload),
    };
    write_project(
        &state_dir,
        &view.workspace,
        &view.project.id,
        mutation,
        !no_wait,
        output,
    )
    .await
}

pub fn run_restore(
    project: String,
    workspace: Option<String>,
    no_wait: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(restore_async(
        &project,
        workspace.as_deref(),
        no_wait,
        output,
    )) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn restore_async(
    selector: &str,
    workspace_flag: Option<&str>,
    no_wait: bool,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let view = read_project(&state_dir, workspace_flag, Some(selector), output.is_json()).await?;
    assert_can_write(&view.workspace)?;

    let mut payload = Map::new();
    payload.insert("id".to_owned(), Value::String(view.project.id.clone()));
    let mutation = ReplicaMutation {
        mutation_id: Uuid::new_v4().to_string(),
        mutation_type: RESTORE_PROJECT_MUTATION.to_owned(),
        payload: Value::Object(payload),
    };
    write_project(
        &state_dir,
        &view.workspace,
        &view.project.id,
        mutation,
        !no_wait,
        output,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_status_and_optional_none_flags() {
        assert_eq!(normalize_status_flag("In Progress"), "in_progress");
        assert_eq!(normalize_status_flag(" in-progress "), "in_progress");
        assert_eq!(normalize_status_flag("BACKLOG"), "backlog");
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
