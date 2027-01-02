use sigo_types::id::{BotId, ConversationId, OperationId, TurnId};

use crate::attachments::{
    AttachmentError, MAX_MESSAGE_ATTACHMENTS, MessageAttachments, preview_of_names,
};

use super::store::{PreparedPrompt, Unanswerable};
use super::{
    BotConversationItem, BotSummary, Duration, InsertUserTurnInput, OutsideMessage,
    TurnCommandError, TurnEngine, TurnReply, bot_item_to_json, bot_summary_to_json,
    scrub_webhook_tokens, short_hex_12, truncate_preview, wrap_untrusted_content,
};

pub(super) enum MessageTarget<'a> {
    Owner(&'a str),
    /// The first message of a Side conversation, which names the ID that the client made. It
    /// creates the conversation unless it did so earlier.
    NewSide(&'a str),
    Routine(&'a sigo_routines::RoutineTurn),
    /// The Main conversation, for a caller that does not know its ID.
    Main,
    Outside(&'a ConversationId, &'a OutsideMessage<'a>),
}

pub(super) struct SentMessage {
    pub bot: BotSummary,
    pub turn_id: TurnId,
    pub user_item: BotConversationItem,
    pub steered: bool,
}

pub(super) enum StopOutcome {
    StillWorking,
    Finished,
    Stopped,
    Noop,
}

/// What a person says to the Bot.
pub(super) struct Said<'a> {
    pub text: &'a str,
    pub source: super::MessageSource,
    /// Staged in the conversation that the message is for, or in Main for one that is not there yet
    /// or that a chat app chooses.
    pub attachments: MessageAttachments,
    /// What the message passes on of somebody else's words. The model reads it as untrusted content,
    /// in whichever conversation the message is for.
    pub quote: Option<&'a str>,
    /// When the owner last said that they want it, for a message that waited on their device.
    pub wanted_at: Option<i64>,
}

/// The words of a message, before they are made into what a model reads.
pub(super) struct Words<'a> {
    pub text: &'a str,
    pub source: &'a super::MessageSource,
    /// Who said it in an Outside conversation.
    pub speaker: Option<&'a str>,
    pub quote: Option<&'a str>,
    pub about_task: Option<&'a sigo_types::id::TaskId>,
}

impl TurnEngine {
    pub async fn start_routine_turn(
        &self,
        turn: sigo_routines::RoutineTurn,
    ) -> Result<(), sigo_types::error::DomainError> {
        use sigo_types::error::IntoDomainError;
        super::wait_at_barrier("routine_before_admission").await;
        self.submit_message(
            turn.bot_id.clone(),
            turn.operation_id.clone(),
            Said {
                text: &turn.instructions,
                source: super::MessageSource::TrustedDevice,
                attachments: MessageAttachments::default(),
                quote: None,
                wanted_at: None,
            },
            MessageTarget::Routine(&turn),
        )
        .await
        .map(|_| ())
        .map_err(IntoDomainError::into_domain_error)
    }

    pub(super) async fn submit_message(
        &self,
        bot_id: BotId,
        op_id: OperationId,
        said: Said<'_>,
        target: MessageTarget<'_>,
    ) -> Result<SentMessage, TurnCommandError> {
        let Said {
            text,
            source,
            attachments,
            quote,
            wanted_at,
        } = said;
        if attachments.ids.len() > MAX_MESSAGE_ATTACHMENTS {
            return Err(AttachmentError::TooMany.into());
        }
        let Some(bot) = self.core.bot_store.get_bot(&bot_id).await? else {
            return Err(TurnCommandError::BotNotFound);
        };
        let staged_in = (matches!(target, MessageTarget::NewSide(_))
            || matches!(source, super::MessageSource::ChatAccount { .. }))
        .then(|| bot.owner_conversation_id.clone());
        let mut routine = None;
        let mut about_task = None;
        let mut opens_side = false;
        let (conversation, outside) = match target {
            MessageTarget::Routine(turn) => {
                routine = Some(turn);
                (turn.conversation_id.clone(), None)
            }
            MessageTarget::NewSide(id) => {
                opens_side = true;
                let named: ConversationId = id
                    .parse()
                    .map_err(|_| TurnCommandError::WrongConversation)?;
                let store = &self.core.turn_store;
                // Sent again, the message belongs to the conversation that it created.
                let id = match store.side_opened_by(&bot_id, &op_id).await? {
                    Some(earlier) => earlier,
                    None => named,
                };
                (id, None)
            }
            MessageTarget::Owner(id) if id != bot.owner_conversation_id.as_str() => {
                let id = id
                    .parse()
                    .map_err(|_| TurnCommandError::WrongConversation)?;
                let store = &self.core.turn_store;
                let kind = store.kind_even_if_ended(&bot_id, &id).await?;
                let kind = kind.ok_or(TurnCommandError::ConversationNotFound)?;
                if kind.is_outside() {
                    return Err(TurnCommandError::WrongConversation);
                }
                about_task = store.task_of_conversation(&id).await?;
                (id, None)
            }
            MessageTarget::Owner(_) | MessageTarget::Main => {
                (bot.owner_conversation_id.clone(), None)
            }
            MessageTarget::Outside(id, message) => (id.clone(), Some(message)),
        };
        // Idempotent replay before model-readiness check.
        if let Some(outcome) = self
            .core
            .turn_store
            .replay_message(bot.clone(), &conversation, &op_id)
            .await?
        {
            return Ok(SentMessage {
                bot,
                turn_id: outcome.turn.id,
                user_item: outcome.user_item,
                steered: outcome.steered,
            });
        }

        // A device of the owner shows a message that waits, and can change it. The others are told at
        // once: a chat app tells the sender, and a Routine asks again.
        let may_wait = outside.is_none()
            && routine.is_none()
            && !matches!(source, super::MessageSource::ChatAccount { .. });
        if !may_wait && bot.status != "active" {
            return Err(TurnCommandError::BotPaused(bot.name));
        }
        let not_ready = self.require_ready_model(&bot_id, &bot).await;
        let unanswerable = match not_ready {
            Ok(()) if may_wait => Unanswerable::Wait(None),
            Ok(()) => Unanswerable::Refuse,
            Err(error) if may_wait => {
                Unanswerable::Wait(crate::records::WaitReason::of(&error.readiness))
            }
            Err(error) => return Err(error.into()),
        };

        if outside.is_some()
            && !self
                .resolve_brain_target(&bot_id)
                .await
                .is_ok_and(|target| target.isolated_for_outside())
        {
            return Err(TurnCommandError::ModelNotIsolated);
        }
        let now_ms = self.core.now_ms();
        let turn_id: TurnId = if let Some(turn) = routine {
            turn.turn_id.clone()
        } else {
            format!("turn_{}", short_hex_12()).parse()?
        };
        let (display_text, _) = scrub_webhook_tokens(text);
        let quote = quote
            .filter(|q| !q.is_empty())
            .map(|q| scrub_webhook_tokens(q).0);
        let words = Words {
            text,
            source: &source,
            speaker: outside.map(|said| said.speaker),
            quote: quote.as_deref(),
            about_task: about_task.as_ref(),
        };
        let PreparedPrompt {
            content: prompt_text,
            tainted,
            taint_source,
        } = self.prepare_prompt(&bot_id, words).await?;
        let source = match source {
            super::MessageSource::Untrusted { .. } if outside.is_none() => {
                super::MessageSource::Untrusted {
                    label: taint_source.clone().unwrap_or_default(),
                }
            }
            source => source,
        };

        let turn_store = &self.core.turn_store;
        let input = InsertUserTurnInput {
            opens: routine
                .map(|turn| {
                    let mut text = scrub_webhook_tokens(&turn.context).0;
                    if let Some(call) = &turn.webhook {
                        text.push('\n');
                        text.push_str(
                            &wrap_untrusted_content(
                                &scrub_webhook_tokens(&call.payload).0,
                                Some("webhook"),
                            )
                            .wrapped,
                        );
                    }
                    super::store::OpenedConversation::Routine(super::store::RoutineContext {
                        text,
                        webhook_verified: turn.webhook.as_ref().map(|call| call.verified),
                    })
                })
                .or(opens_side.then_some(super::store::OpenedConversation::Side)),
            conversation_id: conversation,
            speaker: outside.map(|said| said.speaker.to_owned()),
            bot_id: bot_id.clone(),
            turn_id,
            operation_id: op_id,
            display_text,
            source,
            quote,
            attachments,
            staged_in,
            prompt_text,
            tainted,
            taint_source,
            reply_to_card_id: None,
            reply_to_title: None,
            reply: TurnReply::after_message(outside.is_none_or(|said| said.mentioned)),
            unanswerable,
            wanted_at,
            now_ms,
        };
        let _admission = self.admission(&input.conversation_id).lock_owned().await;
        let outcome = turn_store
            .insert_user_turn_and_message(input)
            .await?
            .accepted()?;

        if outcome.replayed {
            return Ok(SentMessage {
                bot: outcome.bot,
                turn_id: outcome.turn.id,
                user_item: outcome.user_item,
                steered: outcome.steered,
            });
        }

        if let Some(said) = outside {
            self.overheard.add(&outcome.turn.id, said.overheard);
        }
        if let Some(marker) = &outcome.reset {
            self.emit_reset_marker(marker);
        }
        // Emit user_message & bots_updated immediately.
        let rev = self.next_revision();
        self.emit_event(
            "conversation_item",
            rev,
            Some(&bot_id),
            &serde_json::json!({
                "kind": "conversation_item",
                "revision": rev,
                "botId": bot_id,
                "item": bot_item_to_json(&outcome.user_item),
            }),
        );
        self.emit_bots_updated().await;
        self.emit_conversation_updated(&bot_id, &outcome.user_item.conversation_id)
            .await;

        if outcome.steered {
            // Record steer activity on the active turn.
            let said = if text.is_empty() {
                preview_of_names(&outcome.user_item.attachments)
            } else {
                text.to_owned()
            };
            let steer_entry = serde_json::json!({
                "kind": "turn_steered",
                "id": format!("steer_{}", short_hex_12()),
                "summary": format!("Steered active turn with: {}", truncate_preview(&said, 80)),
                "createdAt": now_ms,
            });
            self.push_live_activity(&bot_id, &outcome.turn.id, steer_entry)
                .await;
        }

        self.start_sent(&outcome).await;

        Ok(SentMessage {
            bot: outcome.bot,
            turn_id: outcome.turn.id,
            user_item: outcome.user_item,
            steered: outcome.steered,
        })
    }

    /// What a model reads of a message.
    pub(super) async fn prepare_prompt(
        &self,
        bot_id: &BotId,
        words: Words<'_>,
    ) -> Result<PreparedPrompt, TurnCommandError> {
        let text = words.text;
        let (content, mut tainted, mut taint_source) =
            if let super::MessageSource::Untrusted { label } = words.source {
                let content = words.speaker.map(|speaker| format!("{speaker}: {text}"));
                let wrapped =
                    wrap_untrusted_content(content.as_deref().unwrap_or(text), Some(label));
                (wrapped.wrapped, true, Some(wrapped.source))
            } else if let Some(skills) = &self.ports.skills
                && let Some(preprocessed) = skills.preprocess_user_message(bot_id, text).await
            {
                (
                    preprocessed.content,
                    preprocessed.tainted,
                    preprocessed.taint_source,
                )
            } else {
                (text.to_owned(), false, None)
            };
        let (mut content, _) = scrub_webhook_tokens(&content);
        if let Some(quote) = words.quote {
            let wrapped = wrap_untrusted_content(quote, Some(super::taint::QUOTED_MESSAGE));
            content.push('\n');
            content.push_str(&wrapped.wrapped);
            (tainted, taint_source) = (true, Some(wrapped.source));
        }

        // The Bot answers from the Task as it is now, and not from what the conversation says it was.
        if let (Some(task), Ok(work)) = (words.about_task, &self.ports.local_tasks) {
            let described = crate::foreman::describe_for_owner(work, task).await;
            let described = described.map_err(|error| {
                sigo_store::StoreError::Io(std::io::Error::other(error.to_string()))
            })?;
            content.push_str("\n\n[Message from Sigo. The owner does not see it.]\n");
            content.push_str(&described);
        }
        Ok(PreparedPrompt {
            content,
            tainted,
            taint_source,
        })
    }

    /// Starts the turn of a message that was stored, unless the message joined one that runs.
    pub(super) async fn start_sent(&self, sent: &super::store::InsertUserTurnOutcome) {
        if sent.steered {
            return;
        }
        if sent.turn.status == "queued" {
            self.message_waits(&sent.turn.conversation_id);
            self.emit_waits(&sent.turn.bot_id, &sent.turn.conversation_id)
                .await;
            self.start_waiting(&sent.turn.bot_id).await;
        } else {
            self.spawn_turn(sent.turn.clone(), Some(sent.user_item.id.clone()))
                .await;
        }
    }

    pub(super) async fn stop_bot_turn(
        &self,
        bot_id: BotId,
        turn_id: TurnId,
    ) -> Result<StopOutcome, TurnCommandError> {
        // Its messages may be in another turn by now.
        let store = &self.core.turn_store;
        let turn_id = store.turn_that_answers(&bot_id, &turn_id).await?;
        let Some(turn) = self
            .core
            .turn_store
            .get_turn(&turn_id)
            .await?
            .filter(|turn| turn.bot_id == bot_id)
        else {
            return Ok(StopOutcome::Noop);
        };
        let admission = self.admission(&turn.conversation_id).lock_owned().await;
        let active_wait = self.supervisor.cancel_matching(&bot_id, &turn_id).await;

        if let Some(done) = active_wait {
            drop(admission);
            let waited = tokio::time::timeout(Duration::from_secs(10), done.cancelled()).await;
            if waited.is_err() {
                return Ok(StopOutcome::StillWorking);
            }
            let settled = self.core.turn_store.get_turn(&turn_id).await?;
            return if settled.as_ref().is_some_and(|t| t.status == "aborted") {
                Ok(StopOutcome::Stopped)
            } else {
                Ok(StopOutcome::Finished)
            };
        }

        // Check if the turn is durably parked waiting for a DecisionCard.
        if let Some(turn) = self.core.turn_store.get_turn(&turn_id).await?
            && turn.bot_id == bot_id
            && matches!(
                turn.status.as_str(),
                "parked_decision" | "queued" | "running"
            )
        {
            let now_ms = self.core.now_ms();
            let duration = (now_ms - turn.started_at).max(0);
            let ts = &self.core.turn_store;

            let settled = ts
                .settle_turn_aborted(&bot_id, &turn_id, "", &[], duration, now_ms)
                .await?;
            if let Some((items, cards, bot)) = settled {
                for item in items {
                    let rev = self.next_revision();
                    self.emit_event(
                        "conversation_item",
                        rev,
                        Some(&bot_id),
                        &serde_json::json!({
                            "kind": "conversation_item",
                            "revision": rev,
                            "botId": bot_id,
                            "item": bot_item_to_json(&item),
                        }),
                    );
                }
                for card in cards {
                    let rev = self.next_revision();
                    self.emit_event(
                        "decision_card_updated",
                        rev,
                        Some(&bot_id),
                        &serde_json::json!({
                            "kind": "decision_card_updated",
                            "revision": rev,
                            "botId": bot_id,
                            "card": card,
                            "bot": bot_summary_to_json(&bot),
                        }),
                    );
                }
                let rev = self.next_revision();
                self.emit_event(
                    "turn_finished",
                    rev,
                    Some(&bot_id),
                    &serde_json::json!({
                        "kind": "turn_finished",
                        "revision": rev,
                        "botId": bot_id,
                        "turnId": turn_id,
                        "conversationId": turn.conversation_id,
                        "status": "stopped",
                        "bot": bot_summary_to_json(&bot),
                    }),
                );
                self.emit_bots_updated().await;
                self.emit_conversation_updated(&bot_id, &turn.conversation_id)
                    .await;
                self.overheard.forget(&turn_id);
                drop(admission);
                self.release_slot(&bot_id, &turn.conversation_id).await;
            }
            return Ok(StopOutcome::Stopped);
        }

        Ok(StopOutcome::Noop)
    }

    pub(super) async fn mark_conversation_read(
        &self,
        bot_id: BotId,
        conversation_id: &ConversationId,
        read_seq: u32,
    ) -> Result<BotSummary, TurnCommandError> {
        let Some(bot) = self
            .core
            .turn_store
            .mark_bot_read(&bot_id, conversation_id, read_seq, self.core.now_ms())
            .await?
        else {
            return Err(TurnCommandError::BotNotFound);
        };
        self.emit_bots_updated().await;
        self.emit_conversation_updated(&bot_id, conversation_id)
            .await;
        Ok(bot)
    }
}
