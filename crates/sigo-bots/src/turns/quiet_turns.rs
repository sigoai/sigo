//! Turns that no message of the owner starts: a wake-up, a Request to judge, and an answer of the owner (ADR-0104).

use super::store::{QuietPlace, WAKE_TURNS, new_turn_id, wake_operation};
use super::{
    InsertQuietTurnInput, JUDGE_TURN_KIND, QuietTurnOutcome, TurnContextError, TurnEngine,
    TurnReply, WAKE_TURN_KIND, WakeTurn,
};
use crate::attachments::MessageAttachments;
use sigo_types::id::{BotId, OperationId, TaskId};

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
    /// what agents said, so the turn is tainted. It runs in the conversation of `task`, which shows only
    /// what the Bot replies.
    pub(crate) async fn start_wake_turn(
        &self,
        bot_id: &BotId,
        task: &TaskId,
        operation_id: &OperationId,
        prompt: String,
    ) -> Result<WakeTurn, TurnContextError> {
        self.start_when_idle(
            WAKE_TURN_KIND,
            bot_id,
            task,
            operation_id,
            prompt,
            TurnReply::Always,
        )
        .await
    }

    /// Like [`Self::start_wake_turn`] for a decision that an agent waits for. No card says that it failed,
    /// so the caller has to go on without the Bot. `reply` says whether the owner reads a message.
    pub(crate) async fn start_judging_turn(
        &self,
        bot_id: &BotId,
        task: &TaskId,
        operation_id: &OperationId,
        prompt: String,
        reply: TurnReply,
    ) -> Result<WakeTurn, TurnContextError> {
        self.start_when_idle(JUDGE_TURN_KIND, bot_id, task, operation_id, prompt, reply)
            .await
    }

    /// Follows `withdrawn` beside the turn that `effect` started, and stops that turn when it says so.
    pub(crate) async fn stop_judging_when(
        &self,
        bot: &BotId,
        effect: i64,
        withdrawn: impl Future<Output = bool> + Send + 'static,
    ) {
        let (engine, bot) = (self.clone(), bot.clone());
        self.supervisor
            .spawn_task(Box::pin(async move {
                let stops = engine.active_turns_token.clone();
                tokio::select! {
                    () = stops.cancelled() => {}
                    is_withdrawn = withdrawn => {
                        if is_withdrawn {
                            engine.stop_judging(&bot, effect).await;
                        }
                    }
                }
            }))
            .await;
    }

    /// Stops the turn that `effect` started, when nobody waits for its decision any more. One that the
    /// owner joined goes on, because it answers them.
    pub(crate) async fn stop_judging(&self, bot: &BotId, effect: i64) {
        for turn in 1..=WAKE_TURNS {
            let found = async {
                let operation = wake_operation(effect, turn)?;
                self.core.turn_store.wake_turn(bot, &operation).await
            };
            let turn = match found.await {
                Ok(Some(turn)) => turn,
                Ok(None) => return,
                Err(error) => {
                    tracing::warn!(%bot, %error, "A judgement that nobody needs goes on");
                    return;
                }
            };
            // No message can join it between the look and the stop.
            let _admission = self.admission(&turn.conversation_id).lock_owned().await;
            let undecided = self
                .turn_progress(&turn.id)
                .await
                .is_ok_and(|now| now.finished_at.is_none() && now.reply == TurnReply::Undecided);
            if undecided {
                self.supervisor.cancel_matching(bot, &turn.id).await;
            }
        }
    }

    async fn start_when_idle(
        &self,
        kind: &'static str,
        bot_id: &BotId,
        task: &TaskId,
        operation_id: &OperationId,
        prompt: String,
        reply: TurnReply,
    ) -> Result<WakeTurn, TurnContextError> {
        let input = InsertQuietTurnInput {
            bot_id: bot_id.to_owned(),
            place: QuietPlace::Task(task.clone()),
            turn_id: new_turn_id()?,
            operation_id: operation_id.to_owned(),
            kind: kind.to_owned(),
            prompt_text: prompt,
            item: None,
            attachments: MessageAttachments::default(),
            tainted: true,
            reply,
            only_when_idle: true,
            now_ms: self.core.now_ms(),
        };
        let inserted = self.core.turn_store.insert_quiet_turn(input).await?;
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
}
