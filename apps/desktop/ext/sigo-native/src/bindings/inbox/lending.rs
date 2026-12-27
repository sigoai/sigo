//! What `SigoInbox` says about lending a terminal to a Bot (ADR-0104).

use crate::binding_id::JsId;
use crate::projection::BotAvatarSliceVm;
use nsh_core::prelude::{JsObject, PropEnum};
use sigo_environment_client::{CannotLendReason, LendableInfo, PermissionMode};
use sigo_types::id::BotId;

#[derive(JsObject)]
pub struct LendingBotVm {
    pub bot_id: JsId<BotId>,
    pub name: String,
    pub avatar: BotAvatarSliceVm,
    /// Without a working model, every question of the agent goes to the person.
    pub model_ready: bool,
}

#[derive(JsObject)]
pub struct TerminalLoanVm {
    pub bot_name: String,
    pub since: i64,
    pub lent_on: String,
}

/// What a person has to know before they lend a terminal.
#[derive(JsObject)]
pub struct LendableVm {
    /// Why it cannot be lent, or `None` when it can.
    pub reason: Option<CannotLendReasonVm>,
    pub agent_name: String,
    pub machine_name: String,
    pub permission_mode: PermissionModeVm,
    /// The Bot that a terminal was lent to last comes first.
    pub bots: Vec<LendingBotVm>,
    pub loan: Option<TerminalLoanVm>,
}

/// Why a terminal cannot be lent.
#[derive(Debug, Clone, Copy, PropEnum)]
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

/// Whether an agent asks before it acts.
#[derive(Debug, Clone, Copy, PropEnum)]
pub enum PermissionModeVm {
    Asks,
    MayActWithoutAsking,
    DoesNotAsk,
    Unknown,
}

/// What became of a click on `Lend`. The same operation can be sent again after `unconfirmed`.
#[derive(Debug, Clone, Copy, PropEnum)]
pub enum LendOutcome {
    Lent,
    Refused,
    Unconfirmed,
}

impl From<sigo_shell_client::LendOutcome> for LendOutcome {
    fn from(value: sigo_shell_client::LendOutcome) -> Self {
        match value {
            sigo_shell_client::LendOutcome::Lent => Self::Lent,
            sigo_shell_client::LendOutcome::Refused => Self::Refused,
            sigo_shell_client::LendOutcome::Unconfirmed => Self::Unconfirmed,
        }
    }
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
        let bots = info.bots.into_iter().map(|bot| LendingBotVm {
            bot_id: bot.bot_id.into(),
            name: bot.name,
            avatar: BotAvatarSliceVm {
                seed: bot.avatar.seed,
                tone: bot.avatar.tone,
            },
            model_ready: bot.model_ready,
        });
        Self {
            reason: info.reason.map(Into::into),
            agent_name: info.agent_name,
            machine_name: info.machine_name,
            permission_mode: info.permission_mode.into(),
            bots: bots.collect(),
            loan: info.loan.map(|loan| TerminalLoanVm {
                bot_name: loan.bot_name,
                since: loan.since,
                lent_on: loan.lent_on,
            }),
        }
    }
}
