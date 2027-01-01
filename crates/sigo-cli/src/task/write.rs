//! How a Task command sends its writes, and what it says about them.

use std::path::Path;

use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use sigo_service_client::GUEST_REFUSAL_MESSAGE;
use sigo_types::id::{TaskId, WorkspaceMutationId};
use sigo_workspace_replica::{
    POST_COMMENT_MUTATION, ReplicaMutation, TASK_COMMENT_LENGTH_RULE, TaskRow,
    validate_replica_mutation,
};

use crate::acting_agent::acting_agent;
use crate::codes::ErrorCode;
use crate::output::{CliError, OutputWriter, RequestId};
use crate::workspace::{
    MutationData, Workspace, WorkspaceOperation, WorkspaceReply, new_id, sanitize_display,
    workspace_request,
};

/// Who makes a change, for an agent (ADR-0077).
#[derive(Debug, Default, clap::Args)]
pub struct AgentOptions {
    /// Your name, for an agent that Sigo does not recognize, such as `Codex`.
    #[arg(long, value_name = "AGENT")]
    pub via: Option<String>,
    /// Why you make this change, for an agent: one line of up to 200 characters. People read it in the
    /// history of the Task.
    #[arg(long, value_name = "TEXT")]
    pub reason: Option<String>,
}

pub(super) struct TaskWriter<'a> {
    state_dir: &'a Path,
    workspace: &'a Workspace,
    no_wait: bool,
    /// The verb of the command.
    operation: &'static str,
    agent: Option<String>,
    reason: Option<&'a str>,
}

/// A write that the Service confirmed, or that waits on this computer.
pub(super) struct Written {
    mutation_id: WorkspaceMutationId,
    result: Option<Value>,
}

impl<'a> TaskWriter<'a> {
    /// Refuses what no payload can repair, before the command resolves or uploads anything.
    pub(super) fn new(
        state_dir: &'a Path,
        workspace: &'a Workspace,
        operation: &'static str,
        mutation_type: &str,
        no_wait: bool,
        agent: &'a AgentOptions,
    ) -> Result<Self, CliError> {
        if !workspace.role.may_send(mutation_type) {
            return Err(CliError::new(
                ErrorCode::Usage,
                GUEST_REFUSAL_MESSAGE,
                "sigo task list",
            ));
        }
        let name = acting_agent(agent.via.as_deref())?;
        if name.is_none() && agent.reason.is_some() {
            return Err(CliError::new(
                ErrorCode::Usage,
                "--reason is for an agent, and this shell names none.",
                "Add --via and the name of the agent, such as --via Codex.",
            ));
        }
        Ok(Self {
            state_dir,
            workspace,
            no_wait,
            operation,
            agent: name,
            reason: agent.reason.as_deref(),
        })
    }

    pub(super) async fn send(
        &self,
        mutation_type: &str,
        mut payload: Map<String, Value>,
    ) -> Result<Written, CliError> {
        if let Some(agent) = &self.agent {
            payload.insert("via".to_owned(), json!(agent));
            if let Some(reason) = self.reason {
                payload.insert("reason".to_owned(), json!(reason));
            }
        }
        let mutation_id: WorkspaceMutationId = new_id()?;
        let mutation = ReplicaMutation {
            mutation_id: mutation_id.clone(),
            mutation_type: mutation_type.to_owned(),
            payload: Value::Object(payload),
        };
        if let Err(error) = validate_replica_mutation(&mutation) {
            return Err(CliError::new(
                ErrorCode::Usage,
                if mutation_type == POST_COMMENT_MUTATION {
                    TASK_COMMENT_LENGTH_RULE.to_owned()
                } else {
                    format!("Invalid Task fields: {error}.")
                },
                format!("sigo task {} --help", self.operation),
            ));
        }
        let reply = workspace_request(
            self.state_dir,
            WorkspaceOperation::Mutate {
                workspace_id: self.workspace.id.clone(),
                mutation,
                wait: !self.no_wait,
            },
        )
        .await?;
        let (confirmed, result) = match reply {
            WorkspaceReply::Mutation(MutationData::Queued { mutation_id }) => (mutation_id, None),
            WorkspaceReply::Mutation(MutationData::Confirmed {
                mutation_id,
                result,
            }) => (mutation_id, Some(result)),
            _ => return Err(unconfirmed(&mutation_id)),
        };
        if confirmed != mutation_id {
            return Err(unconfirmed(&mutation_id));
        }
        Ok(Written {
            mutation_id,
            result,
        })
    }

    /// `id` is what the write is about, `more` what is known of it once the Service has confirmed it.
    pub(super) fn report(
        &self,
        written: &Written,
        id: &str,
        more: Option<(&str, Value)>,
        text: &str,
        output: &mut OutputWriter<'_>,
    ) {
        let mut record = json!({
            "type": "task_write",
            "operation": self.operation,
            "id": id,
            "mutationId": written.mutation_id,
            "queued": written.is_queued(),
        });
        if let (Some(fields), Some((key, value))) = (record.as_object_mut(), more) {
            fields.insert(key.to_owned(), value);
        }
        output.result(&record, text);
    }

    pub(super) fn report_task(
        &self,
        written: &Written,
        id: &TaskId,
        task: Option<&TaskRow>,
        output: &mut OutputWriter<'_>,
    ) {
        let Some(task) = task.filter(|_| !written.is_queued()) else {
            let text = format!("Queued Task {} ({id}).", self.operation);
            self.report(written, id.as_str(), None, &text, output);
            return;
        };
        let label = task.identifier.as_deref().unwrap_or(task.id.as_str());
        let text = format!("{label}  {}", sanitize_display(&task.title));
        self.report(
            written,
            id.as_str(),
            Some(("task", json!(task))),
            &text,
            output,
        );
    }
}

impl Written {
    pub(super) fn is_queued(&self) -> bool {
        self.result.is_none()
    }

    pub(super) fn mutation_id(&self) -> &WorkspaceMutationId {
        &self.mutation_id
    }

    /// Part of the answer of the Service, or nothing for a write that waits.
    pub(super) fn read<T: DeserializeOwned>(&self, pointer: &str) -> Result<Option<T>, CliError> {
        let Some(result) = &self.result else {
            return Ok(None);
        };
        result
            .pointer(pointer)
            .and_then(|value| T::deserialize(value).ok())
            .map(Some)
            .ok_or_else(|| unconfirmed(&self.mutation_id))
    }
}

fn unconfirmed(mutation_id: &WorkspaceMutationId) -> CliError {
    CliError {
        request_id: Some(RequestId::Mutation(mutation_id.clone())),
        ..CliError::new(
            ErrorCode::Failed,
            "Could not confirm the Workspace write.",
            "sigo task list",
        )
    }
}
