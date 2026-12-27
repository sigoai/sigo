//! Lends the terminal of a running agent to a Bot and takes it back (ADR-0104).

use sigo_environment_client::{EnvironmentClientError, LendableInfo};
use sigo_types::id::{BotId, OperationId};

use super::actions::{InboxActions, InboxPort};
use crate::TerminalTarget;

/// What became of a click on `Lend`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LendOutcome {
    Lent,
    /// The computer said no. What it says about the terminal now tells why.
    Refused,
    /// Nobody knows whether it is lent. The same operation can be sent again.
    Unconfirmed,
}

impl LendOutcome {
    fn of(result: &Result<(), EnvironmentClientError>) -> Self {
        match result {
            Ok(()) => Self::Lent,
            Err(EnvironmentClientError::Call(call)) if !call.is_unanswered() => Self::Refused,
            Err(_) => Self::Unconfirmed,
        }
    }
}

impl<P: InboxPort> InboxActions<P> {
    /// Says whether a terminal can be lent, and to which Bots. It changes nothing.
    pub async fn check_lendable(&self, target: &TerminalTarget) -> Result<LendableInfo, P::Error> {
        let computer = self.port().reachable(&target.environment_id).await?;
        let mut lendable = computer
            .env
            .check_lendable(&target.core_id, &target.terminal_id)
            .await
            .map_err(|error| self.port().environment_error(&computer.name, error))?;
        for bot in &mut lendable.bots {
            bot.avatar.tone = bot.avatar.tone.clamp(1, 5);
        }
        Ok(lendable)
    }

    /// Lends a terminal. The same operation can be sent again after [`LendOutcome::Unconfirmed`].
    pub async fn lend_terminal(
        &self,
        target: &TerminalTarget,
        bot_id: &BotId,
        device_label: &str,
        operation_id: &OperationId,
    ) -> LendOutcome {
        let Ok(computer) = self.port().reachable(&target.environment_id).await else {
            return LendOutcome::Unconfirmed;
        };
        let lent = computer
            .env
            .lend_terminal(
                &target.core_id,
                &target.terminal_id,
                bot_id,
                device_label,
                operation_id,
            )
            .await;
        if let Err(error) = &lent {
            tracing::warn!(%error, "a terminal was not lent");
        }
        LendOutcome::of(&lent)
    }

    /// Takes a Lent terminal back. Fails with what to do when the Computer did not confirm it.
    pub async fn take_back_terminal(
        &self,
        target: &TerminalTarget,
        operation_id: &OperationId,
    ) -> Result<(), P::Error> {
        let computer = self.port().reachable(&target.environment_id).await?;
        computer
            .env
            .take_back_terminal(&target.core_id, &target.terminal_id, operation_id)
            .await
            .map_err(|error| self.port().environment_error(&computer.name, error))
    }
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
