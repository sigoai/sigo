use super::{
    ADD_DECISION_MUTATION, CliError, ErrorCode, Map, OutputWriter, ProjectDecision,
    TAKE_BACK_DECISION_MUTATION, UPDATE_DECISION_MUTATION, Value, assert_can_write, cli_state_dir,
    format_iso_utc_ms, read_project, sanitize_display, send_project_change,
};

#[derive(Debug, clap::Args)]
pub struct DecisionArgs {
    #[arg(long, global = true)]
    workspace: Option<String>,
    #[arg(long, global = true)]
    no_wait: bool,
    #[command(subcommand)]
    command: DecisionCommand,
}

#[derive(Debug, clap::Subcommand)]
enum DecisionCommand {
    /// List the decisions that hold for this Project.
    List { project: String },
    /// Record a new decision.
    Add { project: String, text: String },
    /// Edit a decision as its author or the Project lead.
    Edit {
        project: String,
        id: String,
        text: String,
    },
    /// Take back a decision as its author or the Project lead.
    TakeBack { project: String, id: String },
}

pub(super) fn decision_line(row: &ProjectDecision) -> String {
    format!(
        "{}  {}  {}  {}",
        row.id,
        sanitize_display(&row.text),
        sanitize_display(row.author_account_id.as_str()),
        format_iso_utc_ms(row.created_at)
    )
}

pub async fn run_decision(
    args: DecisionArgs,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let (project, change) = match args.command {
        DecisionCommand::List { project } => (project, None),
        DecisionCommand::Add { project, text } => (
            project,
            Some((
                ADD_DECISION_MUTATION,
                uuid::Uuid::new_v4().to_string(),
                Some(text),
            )),
        ),
        DecisionCommand::Edit { project, id, text } => {
            (project, Some((UPDATE_DECISION_MUTATION, id, Some(text))))
        }
        DecisionCommand::TakeBack { project, id } => {
            (project, Some((TAKE_BACK_DECISION_MUTATION, id, None)))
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
    let project_id = view.project.id;
    let Some((kind, id, text)) = change else {
        let lines = if view.decisions.is_empty() {
            "No decisions yet.".to_owned()
        } else {
            view.decisions
                .iter()
                .map(decision_line)
                .collect::<Vec<_>>()
                .join("\n")
        };
        output.result(&serde_json::json!({
            "type": "project_decision_list", "projectId": project_id, "decisions": view.decisions
        }), &lines);
        return Ok(());
    };
    assert_can_write(&view.workspace)?;
    let mut payload = Map::from_iter([
        ("projectId".to_owned(), project_id.as_str().into()),
        ("id".to_owned(), id.as_str().into()),
    ]);
    if let Some(text) = text {
        payload.insert("text".to_owned(), Value::String(text));
    }
    let (mutation_id, result) = send_project_change(
        &state_dir,
        view.workspace.id,
        kind,
        Value::Object(payload),
        !args.no_wait,
        "sigo project decision --help",
    )
    .await?;
    let failed = || {
        CliError::new(
            ErrorCode::Failed,
            "Could not confirm the decision write.",
            "sigo project decision list",
        )
    };
    let decision = result
        .map(|mut result| {
            let value = result.get_mut("decision").ok_or_else(failed)?.take();
            let row = serde_json::from_value::<ProjectDecision>(value).map_err(|_| failed())?;
            if !row.valid()
                || row.id != id
                || row.project_id != project_id
                || row.taken_back_at.is_some() != (kind == TAKE_BACK_DECISION_MUTATION)
            {
                return Err(failed());
            }
            Ok(row)
        })
        .transpose()?;
    let line = decision.as_ref().map_or_else(
        || format!("Queued decision change ({id})."),
        |row| {
            if row.taken_back_at.is_some() {
                format!("Took back decision {id}.")
            } else {
                decision_line(row)
            }
        },
    );
    output.result(&serde_json::json!({
        "type": "project_decision_write", "projectId": project_id, "id": id, "mutationId": mutation_id,
        "queued": decision.is_none(), "decision": decision
    }), &line);
    Ok(())
}
