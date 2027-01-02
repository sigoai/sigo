use super::{
    ADD_EVIDENCE_MUTATION, CliError, ErrorCode, OutputWriter, ProjectChangeOptions,
    REMOVE_EVIDENCE_MUTATION, Value, assert_can_write, cli_state_dir, read_project,
    sanitize_display, send_project_change, valid_evidence,
};

#[derive(Debug, clap::Args)]
pub struct EvidenceArgs {
    #[command(flatten)]
    options: ProjectChangeOptions,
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

// Match String.prototype.trim at the Workspace input boundary. JavaScript trims the
// byte order mark and preserves NEXT LINE, which the Service rejects as a control.
fn trim_evidence(value: &str) -> &str {
    value.trim_matches(|ch: char| ch == '\u{feff}' || (ch.is_whitespace() && ch != '\u{85}'))
}

pub(super) fn evidence_line(row: &Value) -> String {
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
                serde_json::json!({"kind": "link", "url": trim_evidence(&url)})
            } else {
                serde_json::json!({
                    "kind": "check",
                    "command": command.as_deref().map(trim_evidence),
                    "summary": summary.as_deref().map(trim_evidence),
                })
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
        args.options.workspace.as_deref(),
        Some(&project),
        output.is_json(),
    )
    .await?;
    if !view.outcomes.iter().any(|row| row.id.as_str() == outcome) {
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
        !args.options.no_wait,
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
