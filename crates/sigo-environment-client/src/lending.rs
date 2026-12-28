//! Lending the terminal of a running agent to a Bot, and taking it back (ADR-0104).
//!
//! `sigo_protocol` types are private to this module and never appear in the public API.

use prost::Message as _;
use serde::{Deserialize, Serialize};
use sigo_protocol::bots::v1::{
    AgentPermissionMode, CannotLendReason as ProtoReason, CheckLendableRequest,
    CheckLendableResponse, LendTerminalRequest, LentTerminalRef, TakeBackTerminalRequest,
};
use sigo_protocol::tasks::v1::tasks_service::methods;
use sigo_types::id::{BotId, CoreId, OperationId, TerminalId};

use crate::EnvironmentClient;
use crate::bots::BotAvatarInfo;
use crate::error::{CallError, EnvironmentClientError};

pub(crate) const TASKS_CHECK_LENDABLE_PATH: &str = methods::CHECK_LENDABLE;
pub(crate) const TASKS_LEND_PATH: &str = methods::LEND_TERMINAL;
pub(crate) const TASKS_TAKE_BACK_PATH: &str = methods::TAKE_BACK_TERMINAL;

/// How much an agent does without asking anyone, as its own conversation says.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionMode {
    Asks,
    MayActWithoutAsking,
    DoesNotAsk,
    Unknown,
}

/// Why no Bot can look after a terminal.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CannotLendReason {
    NoConversation,
    ConversationUnknown,
    AgentTooNew,
    RemoteMachine,
    NoBotHere,
    AlreadyLent,
    StartedByBot,
    NoAgent,
    /// A reason that this version does not know.
    Other,
}

/// A Bot on the computer of the terminal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LendingBotInfo {
    pub bot_id: BotId,
    pub name: String,
    pub avatar: BotAvatarInfo,
    pub model_ready: bool,
}

/// A loan that has not ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalLoanInfo {
    pub bot_id: BotId,
    pub bot_name: String,
    pub since: i64,
    pub lent_on: String,
}

/// What a person has to know before they lend a terminal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LendableInfo {
    /// `None` when it can be lent.
    pub reason: Option<CannotLendReason>,
    pub agent_name: String,
    pub machine_name: String,
    pub permission_mode: PermissionMode,
    /// The Bot that a terminal was lent to last comes first.
    pub bots: Vec<LendingBotInfo>,
    pub loan: Option<TerminalLoanInfo>,
}

fn address(core_id: &CoreId, terminal_id: &TerminalId) -> LentTerminalRef {
    LentTerminalRef {
        core_id: core_id.to_string(),
        terminal_id: terminal_id.to_string(),
    }
}

fn map_reason(reason: i32) -> CannotLendReason {
    match ProtoReason::try_from(reason).unwrap_or(ProtoReason::Unspecified) {
        ProtoReason::Unspecified => CannotLendReason::Other,
        ProtoReason::NoConversation => CannotLendReason::NoConversation,
        ProtoReason::ConversationUnknown => CannotLendReason::ConversationUnknown,
        ProtoReason::AgentTooNew => CannotLendReason::AgentTooNew,
        ProtoReason::RemoteMachine => CannotLendReason::RemoteMachine,
        ProtoReason::NoBotHere => CannotLendReason::NoBotHere,
        ProtoReason::AlreadyLent => CannotLendReason::AlreadyLent,
        ProtoReason::StartedByBot => CannotLendReason::StartedByBot,
        ProtoReason::NoAgent => CannotLendReason::NoAgent,
    }
}

fn decode_lendable(raw: &[u8]) -> Result<LendableInfo, EnvironmentClientError> {
    let response = CheckLendableResponse::decode(raw)
        .map_err(|error| CallError::invalid_response(error.to_string()))?;
    let permission_mode = match response.permission_mode() {
        AgentPermissionMode::Asks => PermissionMode::Asks,
        AgentPermissionMode::MayActWithoutAsking => PermissionMode::MayActWithoutAsking,
        AgentPermissionMode::DoesNotAsk => PermissionMode::DoesNotAsk,
        AgentPermissionMode::Unknown | AgentPermissionMode::Unspecified => PermissionMode::Unknown,
    };
    Ok(LendableInfo {
        reason: response.reason.map(map_reason),
        agent_name: response.agent_name,
        machine_name: response.machine_name,
        permission_mode,
        bots: response
            .bots
            .into_iter()
            .map(|bot| {
                let avatar = bot.avatar.unwrap_or_default();
                Ok(LendingBotInfo {
                    bot_id: bot.bot_id.parse()?,
                    name: bot.name,
                    avatar: BotAvatarInfo {
                        seed: avatar.seed,
                        tone: avatar.tone,
                    },
                    model_ready: bot.model_ready,
                })
            })
            .collect::<Result<_, EnvironmentClientError>>()?,
        loan: response
            .loan
            .map(|loan| {
                let bot = loan
                    .assignee
                    .and_then(sigo_protocol::terminals::v1::LocalTaskAssignee::into_bot)
                    .ok_or_else(|| {
                        CallError::invalid_response("A Lent terminal needs a Bot Assignee.")
                    })?;
                Ok::<_, EnvironmentClientError>(TerminalLoanInfo {
                    bot_id: bot.id.parse()?,
                    bot_name: bot.name,
                    since: loan.since,
                    lent_on: loan.lent_on,
                })
            })
            .transpose()?,
    })
}

impl EnvironmentClient {
    /// Says whether a terminal can be lent, and to which Bots. It changes nothing.
    pub async fn check_lendable(
        &self,
        core_id: &CoreId,
        terminal_id: &TerminalId,
    ) -> Result<LendableInfo, EnvironmentClientError> {
        let request = CheckLendableRequest {
            terminal: Some(address(core_id, terminal_id)),
        };
        let raw = self
            .unary_rpc_bytes(TASKS_CHECK_LENDABLE_PATH, request.encode_to_vec(), true)
            .await?;
        decode_lendable(&raw)
    }

    /// Lends a terminal to `bot_id`. The same `operation_id` lends only once, so the call is safe to
    /// repeat after a lost connection.
    pub async fn lend_terminal(
        &self,
        core_id: &CoreId,
        terminal_id: &TerminalId,
        bot_id: &BotId,
        device_label: &str,
        operation_id: &OperationId,
    ) -> Result<(), EnvironmentClientError> {
        let request = LendTerminalRequest {
            terminal: Some(address(core_id, terminal_id)),
            bot_id: bot_id.to_string(),
            task_id: None,
            proposal_id: None,
            device_label: device_label.to_owned(),
            operation_id: operation_id.to_string(),
        };
        self.unary_rpc_bytes(TASKS_LEND_PATH, request.encode_to_vec(), true)
            .await?;
        Ok(())
    }

    /// Ends the loan of a terminal. A terminal that is not lent any more counts as taken back.
    pub async fn take_back_terminal(
        &self,
        core_id: &CoreId,
        terminal_id: &TerminalId,
        operation_id: &OperationId,
    ) -> Result<(), EnvironmentClientError> {
        let request = TakeBackTerminalRequest {
            terminal: Some(address(core_id, terminal_id)),
            operation_id: operation_id.to_string(),
        };
        self.unary_rpc_bytes(TASKS_TAKE_BACK_PATH, request.encode_to_vec(), true)
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use sigo_protocol::bots::v1::LendingBot;

    use super::*;

    #[test]
    fn a_reason_of_a_newer_host_daemon_still_says_that_it_cannot_be_lent() {
        let raw = CheckLendableResponse {
            reason: Some(99),
            agent_name: "Codex".to_owned(),
            permission_mode: AgentPermissionMode::DoesNotAsk.into(),
            bots: vec![LendingBot {
                bot_id: "bot-1".to_owned(),
                name: "Iris".to_owned(),
                avatar: None,
                model_ready: true,
            }],
            ..CheckLendableResponse::default()
        }
        .encode_to_vec();
        let lendable = decode_lendable(&raw).unwrap();
        assert_eq!(lendable.reason, Some(CannotLendReason::Other));
        assert_eq!(lendable.permission_mode, PermissionMode::DoesNotAsk);
        assert!(lendable.bots[0].model_ready);
    }
}
