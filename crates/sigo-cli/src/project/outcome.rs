use super::{
    ADD_OUTCOME_MUTATION, CliError, DELETE_OUTCOME_MUTATION, ErrorCode, MARK_MET_MUTATION,
    MOVE_OUTCOME_MUTATION, Map, OutputWriter, ProjectId, ProjectOutcome, REOPEN_OUTCOME_MUTATION,
    Serialize, UPDATE_OUTCOME_MUTATION, Value, WorkspaceMutationId, assert_can_write,
    cli_state_dir, read_project, sanitize_display, send_project_change,
};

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
