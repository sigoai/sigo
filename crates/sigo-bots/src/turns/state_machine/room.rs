//! Room in the context of a turn: when the older messages are summed up, and what happens when they
//! could not be and the next message does not fit (decision 0272).

use std::time::Duration;

use serde_json::Value;
use sigo_types::id::{BotId, ConversationId};
use sigo_types::sync::MutexExt;

use super::background::{Outcome, Stage};
use super::{
    BrainMessage, ProviderFailure, ResolvedBrainTarget, TurnContextError, TurnEngine, TurnRecord,
    compaction_trigger_tokens, estimate_tokens, request_images,
};
use crate::turns::provider::PromptUsage;

/// The failure of a turn that has no room in the context of its model, and the cause on its card,
/// which offers a fresh start.
pub(in crate::turns) const CONTEXT_FULL: &str = "context_full";

/// How long a message that still fits waits for the summary when the context is nearly full.
const WAIT_NEARLY_FULL: Duration = Duration::from_secs(30);
/// How long a message waits that has no room without it. When the summary comes later, it is answered
/// then.
const WAIT_FULL: Duration = Duration::from_secs(120);

/// How full the context of a conversation is, in tokens.
pub(super) struct Room {
    /// Over this it is summed up behind the turn: half of the window.
    budget: usize,
    window: Option<usize>,
    /// What the next request needs.
    needed: usize,
}

impl Room {
    /// Seven eighths of the window. The rest is for the answer and what its tools give back.
    fn is_nearly_full(&self) -> bool {
        self.needed > self.budget.saturating_add(self.budget / 4 * 3)
    }

    fn is_full(&self) -> bool {
        self.window.is_some_and(|window| self.needed > window)
    }
}

impl TurnEngine {
    /// How many tokens of a conversation stay without a summary.
    pub(super) fn summary_budget(&self, conversation: &ConversationId) -> usize {
        let usage = self.prompt_usage.lock_unpoisoned();
        compaction_trigger_tokens(usage.get(conversation).and_then(|(_, usage)| usage.window))
    }

    /// What the model told of the last request, unless a checkpoint has made the next one smaller.
    fn reported(&self, conversation: &ConversationId, epoch: u32) -> Option<PromptUsage> {
        let usage = self.prompt_usage.lock_unpoisoned();
        let (of_epoch, usage) = usage.get(conversation)?;
        (*of_epoch == epoch).then_some(*usage)
    }

    fn room(
        &self,
        conversation: &ConversationId,
        (system_prompt, messages, epoch): (&str, &[BrainMessage], u32),
    ) -> Room {
        let usage = self
            .prompt_usage
            .lock_unpoisoned()
            .get(conversation)
            .copied();
        let window = usage.and_then(|(_, usage)| usage.window);
        // A checkpoint since then made the request smaller.
        let usage = usage.filter(|(reported_epoch, _)| *reported_epoch == epoch);
        let reported = usage.and_then(|(_, usage)| usage.input);
        let sums_up = usage.is_some_and(|(_, usage)| usage.sums_requests);
        let estimate = |messages: &[BrainMessage]| {
            messages
                .iter()
                .map(request_images::estimate_message_tokens)
                .sum::<usize>()
        };
        let estimated = estimate_tokens(system_prompt) + estimate(messages);
        // The last answer and what came after it are not in the reported number.
        let answer = messages.iter().rposition(|one| one.role == "assistant");
        let since = estimate(messages.get(answer.unwrap_or(0)..).unwrap_or_default());
        let needed = match reported {
            // A CLI that reports every request of its run together says too much, so both numbers have
            // to say that there is no room. Otherwise the model decides.
            Some(input) if sums_up => estimated.min(input.saturating_add(since)),
            Some(input) => input.saturating_add(since),
            None => estimated,
        };
        Room {
            budget: compaction_trigger_tokens(window),
            window,
            needed,
        }
    }

    /// Whether `turn` left a context behind that is to be summed up.
    pub(super) async fn wants_summary(&self, turn: &TurnRecord) -> Result<bool, TurnContextError> {
        let (bot, conversation) = (&turn.bot_id, &turn.conversation_id);
        let store = &self.core.turn_store;
        let budget = self.summary_budget(conversation);
        let checkpoint = store.get_conversation_mirror(conversation).await?;
        let epoch = checkpoint.map_or(0, |checkpoint| checkpoint.compaction_epoch);
        if let Some(reported) = self
            .reported(conversation, epoch)
            .and_then(|usage| usage.input)
        {
            return Ok(reported > budget);
        }
        // The conversation was deleted.
        let Some(kind) = store.conversation_kind(bot, conversation).await? else {
            return Ok(false);
        };
        let (system_prompt, mut messages, epoch) = self
            .build_completed_history_prompt(bot, conversation, kind, u32::MAX)
            .await?;
        // The next request holds the pictures again.
        if let Ok(target) = self.resolve_turn_target(bot, kind).await {
            let images = &self.core.attachments;
            request_images::choose(images, bot, &target, &mut messages).await;
        }
        Ok(self
            .room(conversation, (&system_prompt.to_string(), &messages, epoch))
            .needed
            > budget)
    }

    /// Waits for a summary when the context of a turn is nearly full. Returns whether there is one.
    /// Without it the turn goes on with every message, as long as they fit. Before that the summary is
    /// made behind a turn and nobody waits.
    pub(super) async fn make_room(
        &self,
        turn: &TurnRecord,
        target: &ResolvedBrainTarget,
        context: (&str, &[BrainMessage], u32),
        stop: impl Future<Output = ()> + Send,
    ) -> Result<bool, TurnContextError> {
        let conversation = &turn.conversation_id;
        let room = self.room(conversation, context);
        if !room.is_nearly_full() {
            return Ok(false);
        }
        let summary = self.sum_up(&turn.bot_id, conversation).await;
        let patience = if room.is_full() {
            WAIT_FULL
        } else {
            WAIT_NEARLY_FULL
        };
        let made = tokio::select! {
            made = tokio::time::timeout(patience, summary.made()) => made,
            () = stop => return Err(TurnContextError::Stopped),
        };
        let stage = match made {
            Ok(Stage::Ready(made)) => self.put_in_place(&summary, &made, Some(&turn.id)).await,
            Ok(stage) => stage,
            Err(_) => Stage::Making,
        };
        match stage {
            Stage::Ended(Outcome::InPlace(_)) => Ok(true),
            // While the message fits, its own request tells what it waits for.
            Stage::Ended(Outcome::Model(failure)) if room.is_full() => {
                self.report_model_failure(&turn.bot_id, target, &failure)
                    .await;
                Err(TurnContextError::Model(failure))
            }
            _ if room.is_full() => Err(TurnContextError::Full),
            _ => Ok(false),
        }
    }

    /// The model refuses a context that is too long, also where it never told its window. When the
    /// older messages could not be summed up, or are not yet, that is why.
    pub(super) async fn name_full_context(
        &self,
        conversation: &ConversationId,
        failure: ProviderFailure,
    ) -> ProviderFailure {
        if !is_context_overflow(&failure) {
            return failure;
        }
        if self.summaries.has(conversation) {
            return TurnContextError::Full.into();
        }
        match self
            .core
            .turn_store
            .load_conversation_state(conversation)
            .await
        {
            Ok(Some(state)) if state.summary_failed_at.is_some() => TurnContextError::Full.into(),
            _ => failure,
        }
    }

    /// The messages that waited for room in the context get their answers, the oldest first.
    pub(in crate::turns) async fn answer_what_had_no_room(
        &self,
        bot_id: &BotId,
        conversation_id: &ConversationId,
    ) {
        let cards = self.core.turn_store.list_decision_cards(bot_id).await;
        let mut waiting = cards.unwrap_or_else(|error| {
            tracing::warn!(bot = %bot_id, %error, "The messages that waited for room were not read");
            Vec::new()
        });
        waiting.retain(|card| {
            &card.conversation_id == conversation_id
                && card.status == "pending"
                && card.payload.get("cause").and_then(Value::as_str) == Some(CONTEXT_FULL)
        });
        waiting.sort_by_key(|card| card.created_at);
        for card in waiting {
            let retried = Box::pin(self.settle_decision(
                bot_id.clone(),
                card.id.clone(),
                card.version,
                serde_json::json!({ "decision": "retry" }),
                "",
                crate::MessageSource::TrustedDevice,
            ))
            .await;
            // Its card stays, with `Try again`.
            if let Err(error) = retried {
                tracing::warn!(card = %card.id, %error, "A message that waited for room was not sent");
            }
        }
    }
}

/// The title and the text of the card about a full conversation.
pub(in crate::turns) fn full_context_words(bot_name: &str) -> (String, String) {
    (
        "This conversation is full".to_owned(),
        format!(
            "{bot_name} could not sum up the older messages, so there is no room for a new one. Nothing was deleted."
        ),
    )
}

/// Whether the model refused the request because its context is too long.
fn is_context_overflow(failure: &ProviderFailure) -> bool {
    std::iter::once(&failure.summary)
        .chain(&failure.output_tail)
        .any(|line| {
            let line = line.to_ascii_lowercase();
            [
                "context_length_exceeded",
                "maximum context length",
                "context window",
                "prompt is too long",
                "input is too long",
                "input token count exceeds",
            ]
            .iter()
            .any(|words| line.contains(words))
        })
}
