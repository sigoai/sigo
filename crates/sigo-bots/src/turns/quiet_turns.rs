//! Turns that no message of the owner starts: a wake-up, a Request to judge, and an answer of the owner (ADR-0104).

use super::state_machine::new_turn_id;
use super::{
    DecisionCardView, InsertQuietTurnInput, JUDGE_TURN_KIND, QuietTurnOutcome, TurnContextError,
    TurnEngine, Value, WAKE_TURN_KIND, WakeTurn,
};
use sigo_types::id::{BotId, OperationId, TaskId};

/// A turn that no message of the owner starts.
struct QuietTurn {
    kind: &'static str,
    operation_id: OperationId,
    prompt: String,
    tainted: bool,
    only_when_idle: bool,
}

impl TurnEngine {
    /// Whether a wake-up of the Bot can start a turn now. A paused Bot keeps its wake-ups.
    pub(crate) async fn is_bot_active(&self, bot_id: &BotId) -> bool {
        let bot = self.core.bot_store.get_bot(bot_id).await;
        bot.is_ok_and(|bot| bot.is_some_and(|bot| bot.status == "active"))
    }

    /// Whether no turn of `bot` runs and no question of it about `task` waits for the owner.
    pub(crate) async fn is_through_with(&self, bot: &BotId, task: &TaskId) -> bool {
        let through = self.core.turn_store.is_through_with(bot, task).await;
        through.unwrap_or_else(|error| {
            tracing::error!(%bot, %error, "What a Bot does cannot be read");
            false
        })
    }

    /// Whether `bot` can judge what an agent asks: it is not paused and its own model is `Ready`.
    pub(crate) async fn can_judge(&self, bot: &BotId) -> bool {
        if !self.is_bot_active(bot).await {
            return false;
        }
        match &self.ports.model_access {
            Some(models) => models.model_readiness(bot).await.state == "ready",
            None => true,
        }
    }

    /// Starts a turn that no message of the owner started, once for `operation_id`. `prompt` holds
    /// what agents said, so the turn is tainted. The conversation shows only what the Bot replies.
    pub(crate) async fn start_wake_turn(
        &self,
        bot_id: &BotId,
        operation_id: &OperationId,
        prompt: String,
    ) -> Result<WakeTurn, TurnContextError> {
        self.start_when_idle(WAKE_TURN_KIND, bot_id, operation_id, prompt)
            .await
    }

    /// Like [`Self::start_wake_turn`] for a Request that the Bot judges. No card says that it failed,
    /// so the caller has to pass the Request on.
    pub(crate) async fn start_judging_turn(
        &self,
        bot_id: &BotId,
        operation_id: &OperationId,
        prompt: String,
    ) -> Result<WakeTurn, TurnContextError> {
        self.start_when_idle(JUDGE_TURN_KIND, bot_id, operation_id, prompt)
            .await
    }

    async fn start_when_idle(
        &self,
        kind: &'static str,
        bot_id: &BotId,
        operation_id: &OperationId,
        prompt: String,
    ) -> Result<WakeTurn, TurnContextError> {
        let turn = QuietTurn {
            kind,
            operation_id: operation_id.to_owned(),
            prompt,
            tainted: true,
            only_when_idle: true,
        };
        let inserted = self.insert_wake_turn(bot_id, turn).await?;
        Ok(match inserted {
            QuietTurnOutcome::Inserted(turn) => {
                self.spawn_turn(*turn, None).await;
                WakeTurn::Started
            }
            QuietTurnOutcome::InsertedBefore(turn) => WakeTurn::StartedBefore(turn),
            QuietTurnOutcome::Busy => WakeTurn::Busy,
            QuietTurnOutcome::NoBot => WakeTurn::NoBot,
        })
    }

    /// Gives the Bot the owner's answer to a question it asked itself. The card shows the answer,
    /// so the conversation gets no second bubble.
    pub(super) async fn start_answer_turn(&self, card: &DecisionCardView, answer: &str) {
        let field = |name: &str| card.payload.get(name).and_then(Value::as_str);
        let prompt = format!(
            "[The owner's answer to your question \"{}\" about Task {}]\n{answer}",
            field("title").unwrap_or("Question"),
            field("taskId").unwrap_or("(none)"),
        );
        let Ok(operation_id) = format!("answer:{}", card.id).parse() else {
            return;
        };
        let turn = QuietTurn {
            kind: WAKE_TURN_KIND,
            operation_id,
            prompt,
            tainted: false,
            only_when_idle: false,
        };
        match self.insert_wake_turn(&card.bot_id, turn).await {
            Ok(QuietTurnOutcome::Inserted(turn)) => {
                let engine = self.clone();
                let _ = self
                    .supervisor
                    .spawn_task(Box::pin(async move {
                        // The card is answerable while the turn that asked still ends.
                        engine.supervisor.wait_for_active_run(&turn.bot_id).await;
                        Box::pin(engine.execute_turn_async(*turn, None, None)).await;
                    }))
                    .await;
            }
            Ok(_) => {}
            Err(error) => {
                tracing::error!(card = %card.id, %error, "The Bot could not be given an answer");
            }
        }
    }

    async fn insert_wake_turn(
        &self,
        bot_id: &BotId,
        turn: QuietTurn,
    ) -> Result<QuietTurnOutcome, TurnContextError> {
        let input = InsertQuietTurnInput {
            bot_id: bot_id.to_owned(),
            turn_id: new_turn_id()?,
            operation_id: turn.operation_id,
            kind: turn.kind.to_owned(),
            prompt_text: turn.prompt,
            tainted: turn.tainted,
            only_when_idle: turn.only_when_idle,
            now_ms: self.core.now_ms(),
        };
        Ok(self.core.turn_store.insert_quiet_turn(input).await?)
    }
}
