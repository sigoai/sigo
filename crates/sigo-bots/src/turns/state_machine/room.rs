//! Room in the context of a turn: when the older messages are summed up, and what happens when they
//! could not be and the next message does not fit (decision 0272).

use serde_json::Value;
use sigo_types::id::{BotId, ConversationId, TurnId};
use sigo_types::sync::MutexExt;

use super::{
    BrainMessage, ProviderFailure, TurnContextError, TurnEngine, compaction_trigger_tokens,
    estimate_tokens, request_images,
};

/// The failure of a turn that has no room in the context of its model, and the cause on its card,
/// which offers a fresh start.
pub(in crate::turns) const CONTEXT_FULL: &str = "context_full";

impl TurnEngine {
    /// Compacts the context of a turn when it is over its budget. Returns whether it did. Without a
    /// summary the turn goes on with every message, as long as they fit.
    pub(super) async fn make_room(
        &self,
        conversation: &ConversationId,
        turn_id: &TurnId,
        (system_prompt, messages, epoch): (&str, &[BrainMessage], u32),
        stop: impl Future<Output = ()> + Send,
    ) -> Result<bool, TurnContextError> {
        // It stays for the next turn when this one fails, which reports nothing itself.
        let usage = self
            .prompt_usage
            .lock_unpoisoned()
            .get(conversation)
            .filter(|(reported_epoch, _)| *reported_epoch == epoch)
            .map(|(_, usage)| *usage)
            .unwrap_or_default();
        let estimate = |messages: &[BrainMessage]| {
            messages
                .iter()
                .map(request_images::estimate_message_tokens)
                .sum::<usize>()
        };
        let budget = compaction_trigger_tokens(usage.window);
        let estimated = estimate_tokens(system_prompt) + estimate(messages);
        if usage.input.unwrap_or(estimated) <= budget {
            return Ok(false);
        }
        let compacted = self
            .run_compaction_checkpoint(conversation, Some(turn_id), None, budget, stop)
            .await;
        match compacted {
            Ok(_) => Ok(true),
            Err(TurnContextError::SummaryFailed) => {
                // The last answer and what came after it are not in the reported number. A CLI may
                // report every request of its run together, so both numbers have to say that it does
                // not fit. Otherwise the model decides.
                let answer = messages.iter().rposition(|one| one.role == "assistant");
                let since = messages.get(answer.unwrap_or(0)..).unwrap_or_default();
                let needed = usage
                    .input
                    .map_or(estimated, |input| estimated.min(input + estimate(since)));
                if usage.window.is_some_and(|window| needed > window) {
                    return Err(TurnContextError::Full);
                }
                Ok(false)
            }
            Err(error @ TurnContextError::Model(_)) => Err(error),
            Err(error) => {
                tracing::warn!(%error, "Skipped automatic compaction");
                Ok(false)
            }
        }
    }

    /// The model refuses a context that is too long, also where it never told its window. When the
    /// older messages could not be summed up, that is why.
    pub(super) async fn name_full_context(
        &self,
        conversation: &ConversationId,
        failure: ProviderFailure,
    ) -> ProviderFailure {
        if !is_context_overflow(&failure) {
            return failure;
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
