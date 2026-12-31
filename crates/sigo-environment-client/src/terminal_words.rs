//! What an agent works on and what a terminal printed last, for a list of panes (design decision 0261).

use prost::Message as _;
use sigo_protocol::chat::v1::{
    ChatServiceReadAgentWorkRequest, ChatServiceReadAgentWorkResponse, chat_service,
};
use sigo_protocol::terminals::v1::{
    ReadTerminalPreviewsRequest, ReadTerminalPreviewsResponse, TerminalRef,
    terminal_directory_service,
};
use sigo_types::id::{CoreId, EnvironmentId, TerminalId};

use crate::EnvironmentClient;
use crate::error::{CallError, EnvironmentClientError};

/// The most that the Host daemon answers for in one call.
const AGENTS_AT_ONCE: usize = 64;
const SCREENS_AT_ONCE: usize = 16;

/// Terminals of one Computer.
#[derive(Debug, Clone)]
pub struct TerminalsOf {
    pub environment_id: EnvironmentId,
    pub terminals: Vec<(CoreId, TerminalId)>,
}

/// What one agent works on; a field is empty when there is nothing to say.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AgentWork {
    /// What the person last asked the agent.
    pub asked: String,
    /// The branch the agent works on now, or the name of its checkout when that is on none.
    pub branch: String,
}

impl TerminalsOf {
    fn batches(&self, size: usize) -> impl Iterator<Item = Vec<TerminalRef>> {
        self.terminals.chunks(size).map(|batch| {
            batch
                .iter()
                .map(|(core_id, terminal_id)| TerminalRef {
                    environment_id: self.environment_id.to_string(),
                    core_id: core_id.to_string(),
                    terminal_id: terminal_id.to_string(),
                })
                .collect()
        })
    }
}

impl EnvironmentClient {
    /// What the agent of each terminal works on and where, in the same order; empty when there is nothing to say.
    pub async fn agent_work(
        &self,
        of: &TerminalsOf,
    ) -> Result<Vec<AgentWork>, EnvironmentClientError> {
        let mut agents = Vec::with_capacity(of.terminals.len());
        for terminals in of.batches(AGENTS_AT_ONCE) {
            let count = terminals.len();
            let request = ChatServiceReadAgentWorkRequest { terminals }.encode_to_vec();
            let raw = self
                .unary_rpc_bytes(chat_service::methods::READ_AGENT_WORK, request, true)
                .await?;
            let answer = ChatServiceReadAgentWorkResponse::decode(raw.as_slice())
                .map_err(CallError::invalid_decode)?;
            // The order is all that says which answer is whose.
            if answer.agents.len() != count {
                return Err(CallError::invalid_response(
                    "The Host daemon did not answer for every terminal.",
                )
                .into());
            }
            agents.extend(answer.agents.into_iter().map(|work| AgentWork {
                asked: work.asked,
                branch: work.branch,
            }));
        }
        Ok(agents)
    }

    /// The last `lines` lines on the screen of each terminal, in the same order; empty when it cannot be read.
    pub async fn last_lines(
        &self,
        of: &TerminalsOf,
        lines: u32,
    ) -> Result<Vec<String>, EnvironmentClientError> {
        let mut screens = Vec::with_capacity(of.terminals.len());
        for references in of.batches(SCREENS_AT_ONCE) {
            let keys: Vec<_> = references
                .iter()
                .map(|one| format!("{}:{}", one.core_id, one.terminal_id))
                .collect();
            let request = ReadTerminalPreviewsRequest {
                references,
                lines: Some(lines),
            }
            .encode_to_vec();
            let raw = self
                .unary_rpc_bytes(
                    terminal_directory_service::methods::READ_TERMINAL_PREVIEWS,
                    request,
                    true,
                )
                .await?;
            let answer = ReadTerminalPreviewsResponse::decode(raw.as_slice())
                .map_err(CallError::invalid_decode)?;
            screens.extend(
                keys.iter()
                    .map(|key| answer.previews.get(key).cloned().unwrap_or_default()),
            );
        }
        Ok(screens)
    }
}
