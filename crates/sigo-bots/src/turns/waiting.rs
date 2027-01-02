//! Starting the turns that wait: for a slot (ADR-0116), or until a model can answer their messages
//! (ADR-0133). Both end in [`TurnEngine::start_waiting`], which everything calls that may have changed
//! what a turn waits for.

use std::time::Duration;

use serde::Deserialize;
use sigo_types::id::{BotId, ConversationId, ConversationItemId};

use super::messaging::Words;
use super::provider::{ProviderFailure, ResolvedBrainTarget};
use super::store::{CANCELED_MESSAGE, TurnRecord, WaitingChange};
use super::{MessageSource, TurnCommandError, TurnEngine, Value, bot_summary_to_json, shared_lock};
use crate::records::{BotConversationItem, MessageWait, WaitReason};

/// How long a device holds a message whose words it changes, unless it says so again. A device that is
/// gone must not hold it for ever.
const EDIT_LASTS_MS: i64 = 2 * 60 * 1000;
/// A timer stands still while the computer sleeps, so the clock is read again at least this often.
const LONGEST_SLEEP: Duration = Duration::from_secs(30);
/// Sigo looks by itself whether the owner signed in elsewhere, less and less often.
const FIRST_LOOK_MS: i64 = 60_000;
const LONGEST_LOOK_MS: i64 = 15 * 60_000;

/// What the owner does with messages that wait.
pub(super) enum WaitingMessageChange {
    StartEdit,
    EndEdit,
    Edit(String),
    Cancel,
    UndoCancel,
    StillWanted,
}

pub(super) struct ChangedMessages {
    /// `false` when one of them does not wait any more, so nothing was changed.
    pub applied: bool,
    pub items: Vec<BotConversationItem>,
    pub waits: Vec<MessageWait>,
}

impl WaitReason {
    /// What a turn waits for until the new model of its Bot takes it up.
    fn met(failure: &ProviderFailure) -> Self {
        let (coding_plan, provider_name) = match failure.target.as_deref() {
            Some(ResolvedBrainTarget::SubscriptionCli { cli_kind, .. }) => {
                (Some(cli_kind.clone()), String::new())
            }
            Some(ResolvedBrainTarget::HttpApi { provider, .. }) => (None, provider.clone()),
            None => (None, String::new()),
        };
        match (failure.failure_code.as_str(), coding_plan) {
            ("limit_reached", coding_plan) => Self::Limit {
                coding_plan,
                resets_at: failure.resets_at,
            },
            ("auth_failed", Some(coding_plan)) => Self::SignIn { coding_plan },
            ("out_of_credit", _) => Self::NoCredit { provider_name },
            _ => Self::KeyRejected,
        }
    }
}

impl TurnEngine {
    /// Starts the waiting turns that can go on now, in the order of the store.
    pub(crate) fn start_waiting<'a>(&'a self, bot_id: &'a BotId) -> sigo_types::BoxFuture<'a, ()> {
        Box::pin(async move {
            if self.active_turns_token.is_cancelled() {
                return;
            }
            let store = &self.core.turn_store;
            match store.waiting_turns(bot_id).await {
                Ok(turns) if turns.is_empty() => return,
                Ok(_) => {}
                Err(error) => {
                    tracing::error!(%bot_id, %error, "Could not read waiting turns");
                    return;
                }
            }
            // What holds the Bot back is read in here, so that the last one to settle read it last.
            let order = shared_lock(&self.settling, bot_id);
            let _in_order = order.lock().await;
            let blocker = self.blocker(bot_id).await;
            match store
                .settle_waits(bot_id, blocker, self.core.now_ms())
                .await
            {
                Ok(changed) => {
                    for conversation in changed {
                        self.emit_waits(bot_id, &conversation).await;
                        // A turn that runs there may take them in now.
                        self.message_waits(&conversation);
                    }
                }
                Err(error) => {
                    tracing::error!(%bot_id, %error, "Could not settle what messages wait for");
                    return;
                }
            }
            match store.ask_about_old(bot_id, self.core.now_ms()).await {
                Ok(asked) => {
                    for conversation in asked {
                        self.emit_waits(bot_id, &conversation).await;
                    }
                }
                Err(error) => {
                    tracing::error!(%bot_id, %error, "Could not ask about old messages");
                    return;
                }
            }
            self.look.notify_one();
            match store.claim_waiting(bot_id, self.core.now_ms()).await {
                Ok(turns) => {
                    let mut started = Vec::new();
                    for turn in turns {
                        started.push(turn.conversation_id.clone());
                        let items = store.messages_of(&turn.id).await.unwrap_or_else(|error| {
                            tracing::warn!(%error, "Messages that started could not be read");
                            Vec::new()
                        });
                        self.core.emit_changed_items(&items).await;
                        // Its error card offers to try the message again.
                        let item = items.first().map(|item| item.id.clone());
                        self.spawn_turn(turn, item).await;
                    }
                    self.tell_who_waits(bot_id, started).await;
                }
                Err(error) => tracing::error!(%bot_id, %error, "Could not start waiting turns"),
            }
        })
    }

    /// The same for every Bot, after something changed that several of them can wait for.
    pub(crate) async fn start_all_waiting(&self) {
        match self.core.turn_store.waiting_bots().await {
            Ok(bots) => {
                for bot in bots {
                    self.start_waiting(&bot).await;
                }
            }
            Err(error) => tracing::error!(%error, "Could not load waiting turns"),
        }
    }

    /// What keeps the model of the Bot from answering. The store knows itself whether the Bot is paused.
    async fn blocker(&self, bot_id: &BotId) -> Option<WaitReason> {
        let models = self.ports.model_access.as_ref()?;
        WaitReason::of(&models.model_readiness(bot_id).await)
    }

    /// Lets a turn of the owner wait that `failure` ended for a reason that goes away. `false` when it
    /// fails. `shown_text` is what the owner has read of the answer.
    pub(super) async fn wait_after(
        &self,
        turn: &TurnRecord,
        failure: &ProviderFailure,
        shown_text: &str,
    ) -> bool {
        let goes_away = matches!(
            failure.failure_code.as_str(),
            "limit_reached" | "auth_failed" | "invalid_key" | "out_of_credit" | "model_access"
        );
        if !goes_away || turn.kind != "user" {
            return false;
        }
        // Only what Model access knows of has an end that somebody tells about. A turn that failed with the
        // model that the Bot had before goes on with the new one as soon as it is over.
        let reason = match self.blocker(&turn.bot_id).await {
            Some(reason) => reason,
            None if self.has_another_model(&turn.bot_id, failure).await => WaitReason::met(failure),
            None => return false,
        };
        let held = self
            .core
            .turn_store
            .hold_turn(&turn.id, reason, shown_text, self.core.now_ms())
            .await;
        let (items, bot) = match held {
            Ok(Some(held)) => held,
            Ok(None) => return false,
            Err(error) => {
                tracing::error!(turn = %turn.id, %error, "A turn could not wait");
                return false;
            }
        };
        self.core.emit_changed_items(&items).await;
        let rev = self.next_revision();
        self.emit_event(
            "turn_finished",
            rev,
            Some(&turn.bot_id),
            &serde_json::json!({
                "kind": "turn_finished",
                "revision": rev,
                "botId": turn.bot_id,
                "turnId": turn.id,
                "conversationId": turn.conversation_id,
                "status": "stopped",
                "bot": bot_summary_to_json(&bot),
            }),
        );
        self.emit_waits(&turn.bot_id, &turn.conversation_id).await;
        self.emit_bots_updated().await;
        self.emit_conversation_updated(&turn.bot_id, &turn.conversation_id)
            .await;
        true
    }

    /// Whether the owner chose another model for the Bot since `failure` was asked.
    pub(super) async fn has_another_model(&self, bot: &BotId, failure: &ProviderFailure) -> bool {
        let Some(failed) = &failure.target else {
            return false;
        };
        self.resolve_brain_target(bot)
            .await
            .is_ok_and(|now| !now.is_same_model(failed))
    }

    /// A coding plan that turned out to be signed out is so for every Bot.
    pub(super) async fn report_signed_out(&self, target: &ResolvedBrainTarget) {
        if let ResolvedBrainTarget::SubscriptionCli { cli_kind, .. } = target
            && let Some(models) = &self.ports.model_access
        {
            models.report_cli_signed_out(cli_kind).await;
        }
    }

    pub(super) async fn emit_waits(&self, bot_id: &BotId, conversation: &ConversationId) {
        let waits = match self.core.turn_store.message_waits(conversation).await {
            Ok(waits) => waits,
            Err(error) => {
                tracing::error!(%conversation, %error, "What messages wait for could not be read");
                return;
            }
        };
        let rev = self.next_revision();
        self.emit_event(
            "message_waits_updated",
            rev,
            Some(bot_id),
            &serde_json::json!({
                "kind": "message_waits_updated",
                "revision": rev,
                "botId": bot_id,
                "conversationId": conversation,
                "waits": waits,
            }),
        );
    }

    /// Changes messages of the owner that no model has yet, all of them or none.
    pub(super) async fn change_waiting_messages(
        &self,
        bot_id: &BotId,
        conversation: &ConversationId,
        items: Vec<ConversationItemId>,
        change: WaitingMessageChange,
    ) -> Result<ChangedMessages, TurnCommandError> {
        let store = &self.core.turn_store;
        let now = self.core.now_ms();
        let change = match change {
            WaitingMessageChange::StartEdit => WaitingChange::StartEdit {
                until: now.saturating_add(EDIT_LASTS_MS),
            },
            WaitingMessageChange::EndEdit => WaitingChange::EndEdit,
            WaitingMessageChange::Cancel => WaitingChange::Cancel,
            WaitingMessageChange::StillWanted => WaitingChange::StillWanted,
            WaitingMessageChange::Edit(text) => {
                let Some(prompt) = self
                    .prompt_again(bot_id, conversation, &items, Some(&text))
                    .await?
                else {
                    return self.unchanged(conversation).await;
                };
                let (text, _) = super::scrub_webhook_tokens(&text);
                WaitingChange::Edit { text, prompt }
            }
            WaitingMessageChange::UndoCancel => {
                let Some(prompt) = self
                    .prompt_again(bot_id, conversation, &items, None)
                    .await?
                else {
                    return self.unchanged(conversation).await;
                };
                WaitingChange::UndoCancel { prompt }
            }
        };
        let changed = store
            .change_waiting(bot_id, conversation, items, change, now)
            .await?;
        let Some(changed) = changed else {
            return self.unchanged(conversation).await;
        };
        for card in &changed.cards {
            self.core.emit_card_updated(card, &changed.bot);
        }
        self.core.emit_changed_items(&changed.items).await;
        self.emit_waits(bot_id, conversation).await;
        self.emit_bots_updated().await;
        self.emit_conversation_updated(bot_id, conversation).await;
        // A wait can have ended meanwhile, and only the words or the answer of the owner were missing.
        self.start_waiting(bot_id).await;
        self.message_waits(conversation);
        self.look.notify_one();
        Ok(ChangedMessages {
            applied: true,
            items: changed.items,
            waits: store.message_waits(conversation).await?,
        })
    }

    async fn unchanged(
        &self,
        conversation: &ConversationId,
    ) -> Result<ChangedMessages, TurnCommandError> {
        Ok(ChangedMessages {
            applied: false,
            items: Vec::new(),
            waits: self.core.turn_store.message_waits(conversation).await?,
        })
    }

    /// What a model reads of one message that is written again or taken up again. Only what a device of
    /// the owner wrote can get other words. `None` when it cannot.
    async fn prompt_again(
        &self,
        bot_id: &BotId,
        conversation: &ConversationId,
        items: &[ConversationItemId],
        text: Option<&str>,
    ) -> Result<Option<super::store::PreparedPrompt>, TurnCommandError> {
        let store = &self.core.turn_store;
        let [item] = items else {
            return Err(TurnCommandError::InvalidAnswer);
        };
        let Some(item) = store.owner_message(bot_id, conversation, item).await? else {
            return Ok(None);
        };
        let payload: Value = serde_json::from_str(&item.payload_json).unwrap_or_default();
        let source = payload
            .get("source")
            .and_then(|source| MessageSource::deserialize(source).ok());
        let Some(source) = source else {
            return Ok(None);
        };
        let is_edit = text.is_some();
        if (is_edit && source != MessageSource::TrustedDevice)
            || is_edit == (item.kind == CANCELED_MESSAGE)
        {
            return Ok(None);
        }
        let text = text.unwrap_or(&item.text);
        if text.is_empty() && item.attachments.is_empty() && item.skipped_attachments.is_empty() {
            return Err(TurnCommandError::InvalidAnswer);
        }
        let about_task = store.task_of_conversation(conversation).await?;
        let words = Words {
            text,
            source: &source,
            speaker: None,
            quote: payload.get("quote").and_then(Value::as_str),
            about_task: about_task.as_ref(),
        };
        Ok(Some(self.prepare_prompt(bot_id, words).await?))
    }

    /// Follows what nobody tells about: a message whose words are changed for too long, and a sign-in
    /// outside of Sigo.
    pub(super) async fn look_after_waits(self) {
        let mut pause = FIRST_LOOK_MS;
        let mut look_at: Option<i64> = None;
        loop {
            let next = match self.core.turn_store.next_look().await {
                Ok(next) => next,
                Err(error) => {
                    tracing::error!(%error, "What messages wait for could not be read");
                    super::store::NextLook::default()
                }
            };
            let now = self.core.now_ms();
            if next.at_programs {
                if *look_at.get_or_insert(now.saturating_add(pause)) <= now {
                    pause = pause.saturating_mul(2).min(LONGEST_LOOK_MS);
                    look_at = Some(now.saturating_add(pause));
                    if let Some(models) = &self.ports.model_access {
                        tokio::select! {
                            () = self.active_turns_token.cancelled() => return,
                            () = models.refresh_host_runtimes(true) => {}
                        }
                    }
                    self.publish_model_readiness(None).await;
                    self.start_all_waiting().await;
                    continue;
                }
            } else {
                (pause, look_at) = (FIRST_LOOK_MS, None);
            }
            if next.edit_ends.is_some_and(|ends| ends <= now) {
                self.start_all_waiting().await;
                continue;
            }
            let wake = [next.edit_ends, look_at].into_iter().flatten().min();
            let sleep = async {
                match wake {
                    Some(at) => {
                        let left = u64::try_from(at.saturating_sub(now)).unwrap_or(0);
                        tokio::time::sleep(Duration::from_millis(left.max(1)).min(LONGEST_SLEEP))
                            .await;
                    }
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                () = self.active_turns_token.cancelled() => return,
                () = self.look.notified() => {}
                () = sleep => {}
            }
        }
    }

    /// A slot changed hands. The list of the owner's conversations says which turn waits and
    /// what for, so it is told again of each conversation whose turn started and of each that
    /// still waits, where the turns that hold the slots may be other ones now.
    async fn tell_who_waits(&self, bot_id: &BotId, started: Vec<ConversationId>) {
        let main = ConversationId::owner(bot_id);
        let mut changed: Vec<_> = started.into_iter().filter(|id| *id != main).collect();
        match self
            .core
            .turn_store
            .side_conversations_in_line(bot_id)
            .await
        {
            Ok(waiting) => changed.extend(waiting),
            Err(error) => {
                tracing::warn!(%bot_id, %error, "The conversations that wait could not be read");
            }
        }
        for conversation in changed {
            self.emit_conversation_updated(bot_id, &conversation).await;
        }
    }
}
