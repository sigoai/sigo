//! `sigo workspace unsent`: paused changes and uncertain outcomes
//! (ADR-0090). The Host daemon keeps them with their content.

use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use sigo_daemon_client::LocalClientError;
use sigo_protocol::workspaces::v1::{
    AnnounceUnsentChangesRequest, DiscardUnsentChangesRequest, ListUnsentChangesRequest,
    UnsentChangeEntry,
};
use sigo_types::id::{IdError, WorkspaceId, WorkspaceMutationId};

use super::identity::invalid_replica_id;
use super::{is_replica_offline, replica_credential, sanitize_display};
use crate::codes::ErrorCode;
use crate::daemon_rpc::CliDaemonClient;
use crate::failure::{FailureContext, local_client_failure};
use crate::local_state::{cli_state_dir, format_iso_utc_ms};
use crate::output::{CliError, OutputWriter};
use crate::project::confirm_change;

const COMMAND: &str = "sigo workspace unsent";
const RPC_TIMEOUT: Duration = Duration::from_secs(10);
/// The notice comes after the answer to a command, which it must not hold up.
const NOTICE_TIMEOUT: Duration = Duration::from_millis(500);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct UnsentChange {
    mutation_id: WorkspaceMutationId,
    workspace_id: WorkspaceId,
    workspace_key: String,
    workspace_name: String,
    mutation_type: String,
    payload: Value,
    queued_at: i64,
    state: String,
    recovery_generation: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    refusal: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UnsentRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    changes: &'a [UnsentChange],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DiscardRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    mutation_ids: &'a [WorkspaceMutationId],
}

impl TryFrom<UnsentChangeEntry> for UnsentChange {
    type Error = IdError;

    fn try_from(entry: UnsentChangeEntry) -> Result<Self, IdError> {
        Ok(Self {
            // Nothing may be lost here, so content that is not JSON is shown as it is.
            payload: serde_json::from_str(&entry.payload_json)
                .unwrap_or(Value::String(entry.payload_json)),
            mutation_id: entry.mutation_id.parse()?,
            workspace_id: entry.workspace_id.parse()?,
            workspace_key: entry.workspace_key,
            workspace_name: entry.workspace_name,
            mutation_type: entry.mutation_type,
            queued_at: entry.queued_at,
            recovery_generation: entry.recovery_generation,
            state: entry.state,
            refusal: entry.refusal,
        })
    }
}

fn unsent_failure(err: LocalClientError) -> CliError {
    if is_replica_offline(&err) {
        return CliError::new(
            ErrorCode::ComputerOffline,
            "The Computer service keeps unsent changes. Start it and retry.",
            "sigo daemon start",
        );
    }
    CliError::from_domain(
        local_client_failure(err),
        FailureContext::WorkspaceReplica {
            project_write: false,
            mutation_id: None,
        },
    )
}

/// Says once that an update left changes unsent. It waits for a person: a script or an agent, whose
/// stderr is not a terminal, neither sees the notice nor uses it up.
pub(crate) async fn announce_unsent(output: &mut OutputWriter<'_>) {
    if !output.stderr_is_tty() {
        return;
    }
    let Ok(credential) = replica_credential() else {
        return;
    };
    let Ok(client) = CliDaemonClient::connect(&cli_state_dir(), NOTICE_TIMEOUT).await else {
        return;
    };
    let request = AnnounceUnsentChangesRequest {
        credential: Some(credential),
    };
    // The command itself succeeded, so a failure here is not worth a word. The next one asks again.
    let answer = client
        .workspace_announce_unsent(&request, NOTICE_TIMEOUT)
        .await;
    client.close();
    match answer.map_or(0, |answer| answer.count) {
        0 => {}
        1 => output.progress(&format!(
            "1 paused change needs review. Check it with {COMMAND}"
        )),
        count => output.progress(&format!(
            "{count} paused changes need review. Check them with {COMMAND}"
        )),
    }
}

pub(crate) async fn run_unsent(
    discard: Option<Vec<String>>,
    yes: bool,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let credential = replica_credential()?;
    let client = CliDaemonClient::connect(&cli_state_dir(), super::REPLICA_CONNECT_TIMEOUT)
        .await
        .map_err(unsent_failure)?;
    let answer = client
        .workspace_list_unsent(
            &ListUnsentChangesRequest {
                credential: Some(credential.clone()),
            },
            RPC_TIMEOUT,
        )
        .await
        .map_err(unsent_failure)?;
    let changes: Vec<UnsentChange> = answer
        .changes
        .into_iter()
        .map(TryInto::try_into)
        .collect::<Result<_, _>>()
        .map_err(|err| unsent_failure(invalid_replica_id(&err)))?;

    let Some(wanted) = discard else {
        client.close();
        output.result(
            &UnsentRecord {
                record_type: "workspace_unsent",
                changes: &changes,
            },
            &unsent_text(&changes),
        );
        return Ok(());
    };

    if let Some(unknown) = wanted.iter().find(|id| {
        !changes
            .iter()
            .any(|change| change.mutation_id.as_str() == **id)
    }) {
        client.close();
        return Err(CliError::new(
            ErrorCode::Usage,
            format!("No unsent change has the ID {}.", sanitize_display(unknown)),
            COMMAND,
        ));
    }
    let mutation_ids: Vec<WorkspaceMutationId> = changes
        .into_iter()
        .map(|change| change.mutation_id)
        .filter(|id| wanted.is_empty() || wanted.iter().any(|other| other == id.as_str()))
        .collect();
    if !mutation_ids.is_empty() {
        confirm_change(
            yes,
            &format!("Discard {} for good?", counted(mutation_ids.len())),
            &format!("{COMMAND} --discard"),
        )?;
        client
            .workspace_discard_unsent(
                &DiscardUnsentChangesRequest {
                    credential: Some(credential),
                    mutation_ids: mutation_ids.iter().map(ToString::to_string).collect(),
                },
                RPC_TIMEOUT,
            )
            .await
            .map_err(unsent_failure)?;
    }
    client.close();
    output.result(
        &DiscardRecord {
            record_type: "workspace_unsent_discard",
            mutation_ids: &mutation_ids,
        },
        &if mutation_ids.is_empty() {
            "No unsent changes.".to_owned()
        } else {
            format!("Discarded {}.", counted(mutation_ids.len()))
        },
    );
    Ok(())
}

fn counted(count: usize) -> String {
    if count == 1 {
        "1 unsent change".to_owned()
    } else {
        format!("{count} unsent changes")
    }
}

/// What a change was, in words where there are some.
fn change_name(mutation_type: &str) -> &str {
    match mutation_type {
        "tasks.create" => "New Task",
        "tasks.update" => "Task edit",
        "tasks.comment" | "comments.post" => "Task comment",
        "tasks.deliver" => "Report of an agent",
        "documents.create" => "New Document",
        "projects.create" => "New Project",
        "projects.update" => "Project edit",
        "projects.delete" => "Deleted Project",
        "projects.restore" => "Restored Project",
        other => other,
    }
}

fn unsent_text(changes: &[UnsentChange]) -> String {
    if changes.is_empty() {
        return "No unsent changes.".to_owned();
    }
    let mut lines = Vec::new();
    for change in changes {
        lines.push(format!(
            "{} in {} ({}), {}",
            sanitize_display(change_name(&change.mutation_type)),
            sanitize_display(&change.workspace_name),
            sanitize_display(&change.workspace_key),
            format_iso_utc_ms(change.queued_at),
        ));
        lines.push(format!(
            "  Change ID: {}",
            sanitize_display(change.mutation_id.as_str())
        ));
        let status = match change.state.as_str() {
            "unsent" => "Unsent",
            "refused" => "Refused by the Service",
            "confirmed_unobserved" => "Confirmed before recovery, not yet observed",
            _ => "Unknown outcome",
        };
        lines.push(format!(
            "  {status} (generation {})",
            change.recovery_generation
        ));
        if let Some(refusal) = &change.refusal {
            lines.push(format!("  {}", sanitize_display(refusal)));
        }
        if let Value::Object(fields) = &change.payload {
            for (name, value) in fields {
                push_field(&mut lines, name, value);
            }
        } else {
            push_field(&mut lines, "content", &change.payload);
        }
        lines.push(String::new());
    }
    lines.push(
        "Automatic retries have stopped. Check the current Workspace and any external effects before making a missing change again."
            .to_owned(),
    );
    lines.push(String::new());
    lines.push(format!("{COMMAND} --discard"));
    lines.join("\n")
}

/// A text keeps its own lines, so that it can be copied.
fn push_field(lines: &mut Vec<String>, name: &str, value: &Value) {
    let name = sanitize_display(name);
    let text = match value {
        Value::Null => return,
        Value::String(text) => text.clone(),
        other => other.to_string(),
    };
    if text.contains('\n') {
        lines.push(format!("  {name}:"));
        lines.extend(text.lines().map(|line| {
            let line = format!("    {}", sanitize_display(line));
            line.trim_end().to_owned()
        }));
    } else {
        lines.push(format!("  {name}: {}", sanitize_display(&text)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn change(mutation_type: &str, payload: Value) -> UnsentChange {
        UnsentChange {
            mutation_id: "m-1".parse().unwrap(),
            workspace_id: "w-1".parse().unwrap(),
            workspace_key: "PAY".to_owned(),
            workspace_name: "Payments".to_owned(),
            mutation_type: mutation_type.to_owned(),
            payload,
            queued_at: 0,
            state: "unknown".into(),
            recovery_generation: 1,
            refusal: None,
        }
    }

    #[test]
    fn every_kind_of_change_shows_its_content() {
        let text = unsent_text(&[
            change(
                "tasks.comment",
                json!({ "taskId": "t-1", "body": "First line\nSecond\u{1b}[31m line" }),
            ),
            change("tasks.newInV9", json!({ "labelIds": ["a"], "title": null })),
        ]);
        assert_eq!(
            text,
            "Task comment in Payments (PAY), 1970-01-01T00:00:00.000Z
  Change ID: m-1
  Unknown outcome (generation 1)
  taskId: t-1
  body:
    First line
    Second [31m line

tasks.newInV9 in Payments (PAY), 1970-01-01T00:00:00.000Z
  Change ID: m-1
  Unknown outcome (generation 1)
  labelIds: [\"a\"]

Automatic retries have stopped. Check the current Workspace and any external effects before making a missing change again.

sigo workspace unsent --discard"
        );
    }
}
