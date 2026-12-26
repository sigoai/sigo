//! Lends the terminal of a running agent to a Bot and takes it back, for `SigoInbox` (ADR-0104).

use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_environment_client::{
    CannotLendReason, EnvironmentClientError, LendableInfo, PermissionMode,
};
use sigo_shell_client::TerminalTarget;

use crate::computers::resolve_device_label_name;
use crate::layout::LayoutController;
use crate::projection::BotAvatarSliceVm;
use crate::state::ShellError;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct LendingBotVm {
    pub bot_id: String,
    pub name: String,
    pub avatar: BotAvatarSliceVm,
    pub model_ready: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TerminalLoanVm {
    pub bot_name: String,
    pub since: i64,
    pub lent_on: String,
}

/// What a person has to know before they lend a terminal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct LendableVm {
    /// Why it cannot be lent, or `None` when it can.
    pub reason: Option<CannotLendReasonVm>,
    pub agent_name: String,
    pub machine_name: String,
    pub permission_mode: PermissionModeVm,
    pub bots: Vec<LendingBotVm>,
    pub loan: Option<TerminalLoanVm>,
}

/// Why a terminal cannot be lent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum CannotLendReasonVm {
    NoConversation,
    ConversationUnknown,
    AgentTooNew,
    RemoteMachine,
    NoBotHere,
    AlreadyLent,
    StartedByBot,
    NoAgent,
    Other,
}

impl From<CannotLendReason> for CannotLendReasonVm {
    fn from(value: CannotLendReason) -> Self {
        match value {
            CannotLendReason::NoConversation => Self::NoConversation,
            CannotLendReason::ConversationUnknown => Self::ConversationUnknown,
            CannotLendReason::AgentTooNew => Self::AgentTooNew,
            CannotLendReason::RemoteMachine => Self::RemoteMachine,
            CannotLendReason::NoBotHere => Self::NoBotHere,
            CannotLendReason::AlreadyLent => Self::AlreadyLent,
            CannotLendReason::StartedByBot => Self::StartedByBot,
            CannotLendReason::NoAgent => Self::NoAgent,
            CannotLendReason::Other => Self::Other,
        }
    }
}

/// Whether an agent asks before it acts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum PermissionModeVm {
    Asks,
    MayActWithoutAsking,
    DoesNotAsk,
    Unknown,
}

impl From<PermissionMode> for PermissionModeVm {
    fn from(value: PermissionMode) -> Self {
        match value {
            PermissionMode::Asks => Self::Asks,
            PermissionMode::MayActWithoutAsking => Self::MayActWithoutAsking,
            PermissionMode::DoesNotAsk => Self::DoesNotAsk,
            PermissionMode::Unknown => Self::Unknown,
        }
    }
}

impl From<LendableInfo> for LendableVm {
    fn from(info: LendableInfo) -> Self {
        Self {
            reason: info.reason.map(Into::into),
            agent_name: info.agent_name,
            machine_name: info.machine_name,
            permission_mode: info.permission_mode.into(),
            bots: info
                .bots
                .into_iter()
                .map(|bot| LendingBotVm {
                    bot_id: bot.bot_id,
                    name: bot.name,
                    avatar: BotAvatarSliceVm {
                        seed: bot.avatar.seed,
                        tone: bot.avatar.tone.clamp(1, 5),
                    },
                    model_ready: bot.model_ready,
                })
                .collect(),
            loan: info.loan.map(|loan| TerminalLoanVm {
                bot_name: loan.bot_name,
                since: loan.since,
                lent_on: loan.lent_on,
            }),
        }
    }
}

/// What became of a click on `Lend`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LendOutcome {
    Lent,
    /// The computer said no. What it says about the terminal now tells why.
    Refused,
    /// Nobody knows whether it is lent. The same operation can be sent again.
    Unconfirmed,
}

impl LendOutcome {
    const fn name(self) -> &'static str {
        match self {
            Self::Lent => "lent",
            Self::Refused => "refused",
            Self::Unconfirmed => "unconfirmed",
        }
    }

    fn of(result: &Result<(), EnvironmentClientError>) -> Self {
        match result {
            Ok(()) => Self::Lent,
            Err(EnvironmentClientError::Call(call)) if !call.is_unanswered() => Self::Refused,
            Err(_) => Self::Unconfirmed,
        }
    }
}

pub(crate) async fn check(
    layout: &LayoutController,
    target: &TerminalTarget,
) -> Result<LendableVm, ShellError> {
    let computer = layout.reachable_computer(&target.environment_id).await?;
    let lendable = computer
        .env
        .check_lendable(&target.core_id, &target.terminal_id)
        .await
        .map_err(|error| ShellError::from_environment(&computer.name, error))?;
    Ok(lendable.into())
}

pub(crate) async fn lend(
    layout: &LayoutController,
    target: &TerminalTarget,
    bot_id: &str,
    operation_id: &str,
) -> String {
    let Ok(computer) = layout.reachable_computer(&target.environment_id).await else {
        return LendOutcome::Unconfirmed.name().to_owned();
    };
    let lent = computer
        .env
        .lend_terminal(
            &target.core_id,
            &target.terminal_id,
            bot_id,
            &resolve_device_label_name(),
            operation_id,
        )
        .await;
    if let Err(error) = &lent {
        tracing::warn!(%error, "a terminal was not lent");
    }
    LendOutcome::of(&lent).name().to_owned()
}

pub(crate) async fn take_back(
    layout: &LayoutController,
    target: &TerminalTarget,
    operation_id: &str,
) -> Result<(), ShellError> {
    let computer = layout.reachable_computer(&target.environment_id).await?;
    computer
        .env
        .take_back_terminal(&target.core_id, &target.terminal_id, operation_id)
        .await
        .map_err(|error| ShellError::from_environment(&computer.name, error))
}

#[cfg(test)]
mod tests {
    use sigo_environment_client::CallError;
    use sigo_types::error::ErrorKind;

    use super::*;

    #[test]
    fn only_an_answer_of_the_computer_is_a_refusal() {
        let refused = CallError::domain(ErrorKind::Conflict, "conflict", "lent already");
        assert_eq!(LendOutcome::of(&Err(refused.into())), LendOutcome::Refused);
        let late = LendOutcome::of(&Err(CallError::deadline().into()));
        assert_eq!(late, LendOutcome::Unconfirmed);
        assert_eq!(LendOutcome::of(&Ok(())), LendOutcome::Lent);
    }
}
