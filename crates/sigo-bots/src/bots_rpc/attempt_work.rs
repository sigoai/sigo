//! What the agent of an Attempt did, also after its terminal has ended (Design Decision 0267).

use sigo_attempts::agent_status::AgentConversation;
use sigo_attempts::terminals::TerminalCallError;
use sigo_protocol::bots::v1::{ReadAttemptWorkDetailResponse, ReadAttemptWorkResponse};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::BoxFuture;
use sigo_types::error::codes;

use super::local_tasks::{attempt_id, task_id};
use super::{TasksRpc, trailer};

/// The Host daemon reads the conversations of agents.
pub trait AttemptWorkPort: Send + Sync + 'static {
    /// Up to `rows` rows before the row `before`, or the newest when it is empty.
    fn rows(
        &self,
        conversation: AgentConversation,
        before: String,
        rows: u32,
    ) -> BoxFuture<'_, Result<ReadAttemptWorkResponse, TerminalCallError>>;
    fn detail(
        &self,
        conversation: AgentConversation,
        id: String,
    ) -> BoxFuture<'_, Result<ReadAttemptWorkDetailResponse, TerminalCallError>>;
}

impl TasksRpc {
    /// Only a conversation that Sigo saw on this Attempt can be read, so a caller names no conversation itself.
    pub(super) async fn work_of(
        &self,
        task: String,
        attempt: &str,
    ) -> Result<(&dyn AttemptWorkPort, AgentConversation), Trailer> {
        let (tasks, _lease) = self.local_tasks()?;
        let conversation = tasks
            .conversation_of(task_id(task)?, attempt_id(attempt)?)
            .await
            .map_err(trailer)?
            .ok_or_else(not_kept)?;
        let port = self.state.attempt_work.as_deref().ok_or_else(no_answer)?;
        Ok((port, conversation))
    }
}

fn not_kept() -> Trailer {
    let message = "The agent does not keep what it did any more.";
    Trailer::error(StatusCode::NotFound, codes::NOT_FOUND, message)
}

fn no_answer() -> Trailer {
    let message = "The Host daemon did not read what the agent did. Try again.";
    Trailer::error(StatusCode::Unavailable, codes::UNAVAILABLE, message)
}

pub(super) fn unread(error: TerminalCallError) -> Trailer {
    match error {
        TerminalCallError::Gone => not_kept(),
        other => {
            tracing::warn!(error = %other, "could not read what an agent did");
            no_answer()
        }
    }
}
