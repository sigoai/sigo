//! Bot policy and prompts for Requests that the Attempt has classified.

mod judge;
#[cfg(test)]
mod tests;
#[cfg(test)]
use crate::attempts::guardrails;
#[cfg(test)]
use sigo_attempts::options;
use sigo_attempts::record;

pub(super) use self::judge::{BadAnswer, ToBot, Took, answer_of_bot, prompt};
pub(crate) use self::record::{Asked, AskedKind, Record, Records};

use crate::attempt_machine::Judge;
use crate::attempts::{AttemptsError, guardrails::GuardrailRule};
use crate::presets::AutonomyLevel;
use crate::store::BotStore;
use crate::turns::TurnEngine;
use sigo_types::BoxFuture;
use sigo_types::id::BotId;

pub(crate) struct BotPolicy {
    pub(crate) bots: BotStore,
    pub(crate) turns: TurnEngine,
}

impl sigo_attempts::intake::RequestPolicy for BotPolicy {
    fn policy<'a>(
        &'a self,
        id: &'a BotId,
    ) -> BoxFuture<'a, Result<(Judge, Vec<GuardrailRule>), AttemptsError>> {
        Box::pin(async move {
            let bot = self.bots.get_bot(id).await?;
            let (level, rules) = bot.map_or_else(Default::default, |bot| {
                (
                    AutonomyLevel::of_stored(&bot.autonomy_level),
                    bot.guardrails,
                )
            });
            let judge = if level == AutonomyLevel::AskEverything || !self.turns.can_judge(id).await
            {
                Judge::Owner
            } else {
                Judge::Supervisor
            };
            Ok((judge, rules))
        })
    }

    fn fits(&self, asked: &Asked) -> bool {
        super::state::fits_fence(&judge::describe(asked))
    }
}
