use super::{
    Arc, BotsServiceState, BotsServices, DomainError, RuntimeActivityTracker, RuntimeHostConfig,
    RuntimeLifecycle, RuntimeStatePublisher, SqliteStore, SystemClock,
};
use crate::state_publisher::notices::one_line;
use sigo_bots::{
    ChatMessage, ChatTarget, MessageAttachments, OutsideAccess, OutsideError, OutsideMessage,
    OutsideReply, Overheard, OwnerMessages, SkippedAttachment, SkippedReason, StageAttachment,
};
use sigo_chat_apps::{
    Admission, Answer, App, ArrivedFile, Attached, ChatApps, Clients, DirectMessage, DirectReply,
    DirectSource, Error, FailureCause, GroupAccess, GroupHost, GroupReply, GroupRequest, GroupTurn,
    Host, Lark, NothingArrived, Proposal, Question, QuestionKind, QuestionState, SkipReason,
    Skipped, Telegram, TurnFailure, Withdrawn,
};
use sigo_service_client::RuntimeRelay;
use sigo_types::id::ConversationId;
use sigo_types::{
    BoxFuture,
    id::{AttachmentId, BotId, DecisionCardId, OperationId, TurnId},
    time::Clock,
};

struct Ports {
    bots: Option<Arc<BotsServiceState>>,
    snapshots: Option<sigo_bots::BotSnapshotPublisher>,
    activity: RuntimeActivityTracker,
    publisher: RuntimeStatePublisher,
    relay: Arc<dyn RuntimeRelay>,
}

impl Ports {
    fn messages(&self) -> Result<OwnerMessages, Error> {
        Ok(self
            .bots
            .as_ref()
            .ok_or(Error::Missing)?
            .turns
            .owner_messages())
    }
}

/// Where an Outside conversation is, within the length that Bots takes for a source.
fn source_label(title: &str, app: App) -> String {
    format!(
        "{} ({})",
        title.chars().take(74).collect::<String>(),
        app.label()
    )
}

fn access(level: GroupAccess) -> OutsideAccess {
    match level {
        GroupAccess::AnswerOnly => OutsideAccess::AnswerOnly,
        GroupAccess::Read => OutsideAccess::Read,
    }
}

fn outside_error(error: OutsideError) -> Error {
    match error {
        OutsideError::ModelNotIsolated => Error::ModelNotIsolated,
        OutsideError::Rejected(e) if e.code == sigo_types::error::codes::BOT_PAUSED => {
            Error::Paused
        }
        OutsideError::Rejected(e) if e.code == sigo_types::error::codes::MODEL_NOT_READY => {
            Error::ModelNotIsolated
        }
        OutsideError::Rejected(e) => Error::Bot(e.kind),
    }
}

fn message_attachments(attached: Attached) -> MessageAttachments {
    MessageAttachments {
        ids: attached.kept,
        skipped: skipped_attachments(attached.skipped),
    }
}

fn skipped_attachments(skipped: Vec<Skipped>) -> Vec<SkippedAttachment> {
    skipped
        .into_iter()
        .map(|skipped| SkippedAttachment {
            name: skipped.name,
            reason: match skipped.reason {
                SkipReason::NotAccepted => SkippedReason::NotAccepted,
                SkipReason::TooLarge => SkippedReason::TooLarge,
                SkipReason::TooMany => SkippedReason::TooMany,
                SkipReason::NotPermitted { .. } | SkipReason::QuoteNotPermitted { .. } => {
                    SkippedReason::NotPermitted
                }
                SkipReason::NotDownloaded => SkippedReason::NotDownloaded,
                SkipReason::NotSaved => SkippedReason::NotSaved,
                SkipReason::NoRoom => SkippedReason::NoRoom,
            },
        })
        .collect()
}

fn group_reply(reply: OutsideReply) -> GroupReply {
    match reply {
        OutsideReply::Undecided => GroupReply::Undecided,
        OutsideReply::Replying => GroupReply::Replying,
        OutsideReply::Replied(text) => GroupReply::Replied(text),
        OutsideReply::Silent => GroupReply::Silent,
        OutsideReply::Stopped => GroupReply::Stopped,
        OutsideReply::Unfinished => GroupReply::Unfinished,
    }
}

impl GroupHost for Ports {
    fn watch_proposals(&self) -> Option<tokio::sync::watch::Receiver<()>> {
        self.messages().ok()?.subscribe_proposals().ok()
    }

    fn ask<'a>(
        &'a self,
        request: GroupRequest<'a>,
    ) -> BoxFuture<'a, Result<DecisionCardId, Error>> {
        Box::pin(async move {
            let bots = self.bots.as_ref().ok_or(Error::Missing)?;
            let name = bots
                .summaries()
                .await
                .map_err(|_| Error::Storage)?
                .into_iter()
                .find(|s| s.id == *request.bot)
                .ok_or(Error::Missing)?
                .name;
            let payload = serde_json::json!({
                "title":format!("{} group", request.app.label()), "prompt":format!("Allow {name} in {}?",request.name),
                "answerableOn":"trusted_device","allowFreeText":false,
                "options":[{"key":"allow","label":"Allow"},{"key":"decline","label":"Decline"}]
            });
            let card = bots
                .turns
                .open_decision_card(request.bot, "question", request.group, &payload, false)
                .await
                .map_err(|_| Error::Storage)?
                .ok_or(Error::Missing)?;
            Ok(card.id)
        })
    }

    fn admission<'a>(
        &'a self,
        bot: &'a BotId,
        card: &'a DecisionCardId,
    ) -> BoxFuture<'a, Result<Admission, Error>> {
        Box::pin(async move {
            let bots = self.bots.as_ref().ok_or(Error::Missing)?;
            let Some(card) = bots
                .turns
                .turn_store()
                .get_decision_card(card)
                .await
                .map_err(|_| Error::Storage)?
                .filter(|c| c.bot_id == *bot)
            else {
                return Ok(Admission::Declined);
            };
            Ok(match card.status.as_str() {
                "pending" => Admission::Pending,
                "answered"
                    if card.answer.is_some_and(|a| {
                        a.get("optionKey").and_then(serde_json::Value::as_str) == Some("allow")
                            && a.pointer("/source/kind")
                                .and_then(serde_json::Value::as_str)
                                == Some("trusted_device")
                    }) =>
                {
                    Admission::Granted
                }
                _ => Admission::Declined,
            })
        })
    }

    fn cancel_question<'a>(
        &'a self,
        bot: &'a BotId,
        card: &'a DecisionCardId,
        because: Withdrawn,
        now: i64,
    ) -> BoxFuture<'a, Result<(), Error>> {
        Box::pin(async move {
            let bots = self.bots.as_ref().ok_or(Error::Missing)?;
            let because = match because {
                Withdrawn::Left => "The Bot left this group.",
                Withdrawn::AddedByOwner => "You added the Bot to this group.",
            };
            bots.turns
                .turn_store()
                .mark_decision_card_stale(bot, card, 1, because, now)
                .await
                .map_err(|_| Error::Storage)?;
            bots.turns.emit_bots_updated().await;
            Ok(())
        })
    }
    fn recover_turn<'a>(
        &'a self,
        bot: &'a BotId,
        thread: Option<&'a ConversationId>,
        op: &'a OperationId,
    ) -> BoxFuture<'a, Result<Option<TurnId>, Error>> {
        Box::pin(async move {
            self.messages()?
                .recover_turn(bot, thread, op)
                .await
                .map_err(|e| Error::Bot(e.kind))
        })
    }
    fn can_open<'a>(&'a self, bot: &'a BotId) -> BoxFuture<'a, Result<(), Error>> {
        Box::pin(async move {
            let bots = self.bots.as_ref().ok_or(Error::Missing)?;
            let summary = bots
                .summaries()
                .await
                .map_err(|_| Error::Storage)?
                .into_iter()
                .find(|s| s.id == *bot)
                .ok_or(Error::Missing)?;
            if matches!(summary.status.as_str(), "paused" | "quota_exhausted") {
                return Err(Error::Paused);
            }
            if !self.messages()?.isolated_for_outside(bot).await {
                return Err(Error::ModelNotIsolated);
            }
            Ok(())
        })
    }

    fn isolated<'a>(&'a self, bot: &'a BotId) -> BoxFuture<'a, bool> {
        Box::pin(async move {
            match self.messages() {
                Ok(m) => m.isolated_for_outside(bot).await,
                Err(_) => false,
            }
        })
    }

    fn open_thread(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot: &BotId,
        app: App,
        title: &str,
        level: GroupAccess,
    ) -> Result<ConversationId, Error> {
        self.messages()?
            .open_outside_in(tx, bot, title, &source_label(title, app), access(level))
            .map_err(outside_error)
    }

    fn thread_opened(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            if let Ok(messages) = self.messages() {
                messages.outside_opened().await;
            }
        })
    }

    fn set_access(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot: &BotId,
        thread: &ConversationId,
        level: GroupAccess,
    ) -> Result<(), Error> {
        OwnerMessages::set_outside_access(tx, bot, thread, access(level)).map_err(Error::from)
    }

    fn end_thread<'a>(
        &'a self,
        bot: &'a BotId,
        thread: &'a ConversationId,
    ) -> BoxFuture<'a, Result<(), Error>> {
        Box::pin(async move {
            self.messages()?
                .end_outside(bot, thread)
                .await
                .map_err(outside_error)
        })
    }

    fn send_group<'a>(&'a self, turn: GroupTurn<'a>) -> BoxFuture<'a, Result<TurnId, Error>> {
        Box::pin(async move {
            let overheard: Vec<_> = turn
                .overheard
                .iter()
                .map(|line| Overheard {
                    speaker: line.speaker.clone(),
                    text: line.text.clone(),
                })
                .collect();
            self.messages()?
                .send_outside(
                    turn.bot,
                    turn.conversation,
                    turn.operation,
                    OutsideMessage {
                        speaker: turn.speaker,
                        text: turn.text,
                        mentioned: turn.mentioned,
                        overheard: &overheard,
                        attachments: &message_attachments(turn.attached),
                    },
                )
                .await
                .map_err(outside_error)
        })
    }

    fn group_reply<'a>(
        &'a self,
        bot: &'a BotId,
        thread: &'a ConversationId,
        turn: &'a TurnId,
    ) -> BoxFuture<'a, Result<GroupReply, Error>> {
        Box::pin(async move {
            let reply = self
                .messages()?
                .outside_reply(bot, thread, turn)
                .await
                .map_err(|e| Error::Bot(e.kind))?;
            Ok(group_reply(reply))
        })
    }

    fn proposals<'a>(
        &'a self,
        bot: &'a BotId,
        thread: &'a ConversationId,
    ) -> BoxFuture<'a, Result<Vec<Proposal>, Error>> {
        Box::pin(async move {
            Ok(self
                .messages()?
                .proposal_lines(bot, thread)
                .await
                .map_err(outside_error)?
                .into_iter()
                .map(|line| Proposal {
                    id: line.id,
                    turn: line.turn_id,
                    text: line.text,
                })
                .collect())
        })
    }

    fn confirm_proposal<'a>(
        &'a self,
        bot: &'a BotId,
        thread: &'a ConversationId,
        id: &'a str,
    ) -> BoxFuture<'a, Result<(), Error>> {
        Box::pin(async move {
            self.messages()?
                .acknowledge_proposal_line(bot, thread, id)
                .await
                .map_err(outside_error)?;
            Ok(())
        })
    }
}

impl Host for Ports {
    fn bot_exists<'a>(&'a self, bot: &'a BotId) -> BoxFuture<'a, Result<bool, Error>> {
        Box::pin(async move {
            let Some(bots) = self.bots.as_ref() else {
                return Ok(false);
            };
            let bots = bots.summaries().await?;
            Ok(bots.iter().any(|b| &b.id == bot))
        })
    }

    fn acquire_lease(&self) -> Box<dyn Send + Sync> {
        Box::new(self.activity.acquire_lease())
    }

    fn show_nothing_arrived<'a>(
        &'a self,
        message: NothingArrived<'a>,
    ) -> BoxFuture<'a, Result<(), DomainError>> {
        Box::pin(async move {
            let bots = self.bots.as_ref().ok_or_else(missing_bots)?;
            let messages = bots.turns.owner_messages();
            messages
                .show_nothing_arrived(
                    message.bot,
                    message.conversation,
                    &message.operation,
                    message.app.label(),
                    message.speaker,
                    skipped_attachments(message.skipped),
                )
                .await
        })
    }

    fn routine_report(
        &self,
        db: &rusqlite::Connection,
        notice: &sigo_chat_apps::RoutineNotice,
    ) -> Result<String, sigo_store::StoreError> {
        sigo_bots::TurnStore::routine_report(db, &notice.bot, &notice.conversation, &notice.turn)
    }

    fn keep<'a>(
        &'a self,
        bot: &'a BotId,
        conversation: Option<&'a ConversationId>,
        file: ArrivedFile<'a>,
    ) -> BoxFuture<'a, Result<AttachmentId, DomainError>> {
        Box::pin(async move {
            let bots = self.bots.as_ref().ok_or_else(missing_bots)?;
            let conversation = if let Some(conversation) = conversation {
                conversation.clone()
            } else {
                let summaries = bots.summaries().await?;
                let bot = summaries.into_iter().find(|summary| summary.id == *bot);
                bot.ok_or_else(missing_bots)?.owner_conversation_id
            };
            let staged = StageAttachment {
                operation: file.operation,
                position: file.position,
                name: file.name,
                bytes: file.bytes,
                quoted: file.quoted,
            };
            let messages = bots.turns.owner_messages();
            let kept = messages
                .stage_attachment(bot, &conversation, staged)
                .await?;
            Ok(kept.id)
        })
    }

    fn send<'a>(
        &'a self,
        bot: &'a BotId,
        app: App,
        message: DirectMessage<'a>,
    ) -> BoxFuture<'a, Result<TurnId, DomainError>> {
        Box::pin(async move {
            let messages = self
                .bots
                .as_ref()
                .ok_or_else(missing_bots)?
                .turns
                .owner_messages();
            let target = match message.source {
                DirectSource::Main => ChatTarget::Main,
                DirectSource::Conversation(conversation) => ChatTarget::Known(conversation),
                DirectSource::Opens(conversation) => ChatTarget::Opens(conversation),
            };
            // Words that the owner passed on are not their own, so the Bot reads them as a quote.
            let (body, quote) = if message.forwarded {
                ("Forwarded message", Some(message.text))
            } else {
                (message.text, None)
            };
            let said = ChatMessage {
                label: app.label(),
                text: body,
                quote,
                attachments: message_attachments(message.attached),
            };
            messages
                .send(bot.clone(), message.operation, said, target)
                .await
        })
    }

    fn direct_reply<'a>(
        &'a self,
        bot: &'a BotId,
        turn: &'a TurnId,
    ) -> BoxFuture<'a, Result<Option<DirectReply>, Error>> {
        Box::pin(async move {
            let reply = self
                .messages()?
                .direct_reply(bot, turn)
                .await
                .map_err(|e| Error::Bot(e.kind))?;
            Ok(reply.map(|reply| match reply {
                sigo_bots::DirectReply::Working { step } => DirectReply::Working { step },
                sigo_bots::DirectReply::Replied(text) => DirectReply::Replied(text),
                sigo_bots::DirectReply::Stopped => DirectReply::Stopped,
                sigo_bots::DirectReply::Failed(failure) => DirectReply::Failed(TurnFailure {
                    cause: match failure.cause {
                        sigo_bots::FailureCause::NoAnswer => FailureCause::NoAnswer,
                        sigo_bots::FailureCause::ModelUnavailable => FailureCause::ModelUnavailable,
                        sigo_bots::FailureCause::Interrupted => FailureCause::Interrupted,
                    },
                    card: failure.card,
                }),
            }))
        })
    }

    fn conversation_of<'a>(
        &'a self,
        bot: &'a BotId,
        turn: &'a TurnId,
    ) -> BoxFuture<'a, Result<Option<ConversationId>, Error>> {
        Box::pin(async move {
            let conversation = self.messages()?.conversation_of(bot, turn).await;
            conversation.map_err(|e| Error::Bot(e.kind))
        })
    }

    fn stop<'a>(&'a self, bot: &'a BotId, turn: &'a TurnId) -> BoxFuture<'a, Result<(), Error>> {
        Box::pin(async move {
            self.messages()?
                .stop(bot, turn)
                .await
                .map_err(|e| Error::Bot(e.kind))
        })
    }

    fn failed_turn<'a>(
        &'a self,
        bot: &'a BotId,
        card: &'a DecisionCardId,
    ) -> BoxFuture<'a, Result<Option<TurnId>, Error>> {
        Box::pin(async move {
            self.messages()?
                .failed_turn(bot, card)
                .await
                .map_err(|e| Error::Bot(e.kind))
        })
    }

    fn bot_link<'a>(&'a self, bot: &'a BotId) -> BoxFuture<'a, Option<String>> {
        Box::pin(sigo_service_client::bot_link(self.relay.as_ref(), bot))
    }

    fn answer<'a>(
        &'a self,
        bot: &'a BotId,
        app: App,
        card: &'a DecisionCardId,
        version: u32,
        text: &'a str,
    ) -> BoxFuture<'a, Result<Answer, Error>> {
        Box::pin(async move {
            let bots = self.bots.as_ref().ok_or(Error::Unavailable)?;
            let result = bots
                .turns
                .owner_messages()
                .answer(bot.clone(), card.clone(), version, app.label(), text)
                .await;
            match result {
                Ok(turn) => Ok(Answer::Taken { turn }),
                Err(error)
                    if matches!(
                        error.kind,
                        sigo_types::error::ErrorKind::FailedPrecondition
                            | sigo_types::error::ErrorKind::InvalidArgument
                    ) =>
                {
                    Ok(Answer::Declined)
                }
                Err(_) => Err(Error::Unavailable),
            }
        })
    }

    fn question<'a>(
        &'a self,
        bot: &'a BotId,
        card: &'a DecisionCardId,
    ) -> BoxFuture<'a, Result<Option<Question>, Error>> {
        Box::pin(async move {
            let bots = self.bots.as_ref().ok_or(Error::Unavailable)?;
            let store = bots.turns.turn_store();
            let card = store.get_decision_card(card).await?;
            let Some(card) = card.filter(|card| card.bot_id == *bot && card.kind == "question")
            else {
                return Ok(None);
            };
            let summaries = bots.summaries().await?;
            let Some(bot) = summaries.into_iter().find(|summary| summary.id == *bot) else {
                return Ok(None);
            };
            let field = |name: &str| {
                let text = card.payload.get(name).and_then(serde_json::Value::as_str);
                text.map(str::to_owned)
            };
            let (kind, asked) = if card.payload.get("proposal").is_some() {
                (QuestionKind::ProposedTask, field("title"))
            } else if card.takes_typing() {
                let choices = card.choices().into_iter().map(str::to_owned).collect();
                (QuestionKind::Typed { choices }, field("prompt"))
            } else {
                (QuestionKind::TrustedDevice, field("prompt"))
            };
            Ok(Some(Question {
                bot: bot.name,
                line: one_line(&asked.or_else(|| field("title"))),
                version: card.version,
                kind,
                state: match card.status.as_str() {
                    "pending" => QuestionState::Open,
                    "answered" => card.answer_text().map_or(QuestionState::Closed, |text| {
                        QuestionState::Answered(text.to_owned())
                    }),
                    _ => QuestionState::Closed,
                },
            }))
        })
    }

    fn decision_link<'a>(
        &'a self,
        bot: &'a BotId,
        card: &'a DecisionCardId,
    ) -> BoxFuture<'a, Option<String>> {
        Box::pin(sigo_service_client::decision_link(
            self.relay.as_ref(),
            bot,
            card,
        ))
    }

    fn changed(&self) {
        if let Some(snapshots) = &self.snapshots {
            snapshots.schedule_publish();
        }
        self.publisher.notify();
    }
}

fn missing_bots() -> DomainError {
    DomainError::new(
        sigo_types::error::ErrorKind::Unavailable,
        "",
        "Check the Bot on this computer.",
    )
}

pub(super) async fn open(
    sqlite: SqliteStore,
    config: &RuntimeHostConfig,
    lifecycle: &RuntimeLifecycle,
    activity: RuntimeActivityTracker,
    bots: Option<&BotsServices>,
    publisher: RuntimeStatePublisher,
    relay: Arc<dyn RuntimeRelay>,
) -> Result<ChatApps, DomainError> {
    let notices = publisher.chat_notices(&lifecycle.tracker, lifecycle.runtime_token.clone());
    #[cfg(test)]
    let relay = lifecycle.relay.clone().unwrap_or(relay);
    let ports = Ports {
        bots: bots.map(|b| Arc::clone(&b.state)),
        snapshots: bots.map(|b| b.snapshots.clone()),
        activity,
        publisher,
        relay,
    };
    let telegram = Telegram::new().map_err(DomainError::from)?;
    let lark = Lark::new().map_err(DomainError::from)?;
    let clock: Arc<dyn Clock> = Arc::new(SystemClock);
    #[cfg(test)]
    let (telegram, lark, clock) = {
        let mut telegram = telegram;
        let mut lark = lark;
        let mut clock = clock;
        if let Some(client) = &lifecycle.telegram {
            telegram = client.clone();
        }
        if let Some(client) = &lifecycle.lark {
            lark = client.clone();
        }
        if let Some(fake) = &lifecycle.clock {
            let fake = Arc::clone(fake);
            clock = fake;
        }
        (telegram, lark, clock)
    };
    ChatApps::open(
        sqlite,
        &config.state_dir,
        config.environment_id.to_string(),
        Clients { telegram, lark },
        clock,
        Arc::new(ports),
        sigo_chat_apps::Lifecycle {
            notices,
            accounts_changed: lifecycle.accounts_changed.subscribe(),
            tracker: lifecycle.tracker.clone(),
            stop: lifecycle.runtime_token.clone(),
        },
    )
    .await
}

/// Known once the chat apps are open, which is after Bots. They hold Bots, and so this.
type OpenedChatApps = Arc<std::sync::OnceLock<sigo_chat_apps::WeakChatApps>>;

struct Migration {
    changed: tokio::sync::watch::Sender<()>,
    chat_apps: OpenedChatApps,
}

pub(super) fn migration(
    lifecycle: &RuntimeLifecycle,
    chat_apps: &OpenedChatApps,
) -> Arc<dyn sigo_bots::MigrationPort> {
    Arc::new(Migration {
        changed: lifecycle.accounts_changed.clone(),
        chat_apps: Arc::clone(chat_apps),
    })
}

/// `None` when there is no chat app that could go on.
struct ChatsHeld(Option<sigo_chat_apps::Held>);

impl sigo_bots::Held for ChatsHeld {
    fn until_moved(self: Box<Self>) {
        if let Some(held) = self.0 {
            held.until_moved();
        }
    }
}

impl sigo_bots::MigrationPort for Migration {
    fn hold<'a>(
        &'a self,
        bot: &'a BotId,
    ) -> BoxFuture<'a, Result<Box<dyn sigo_bots::Held>, DomainError>> {
        Box::pin(async move {
            let held = match self
                .chat_apps
                .get()
                .and_then(sigo_chat_apps::WeakChatApps::upgrade)
            {
                Some(chat_apps) => Some(chat_apps.hold(bot).await?),
                None => None,
            };
            let held: Box<dyn sigo_bots::Held> = Box::new(ChatsHeld(held));
            Ok(held)
        })
    }

    fn export(
        &self,
        conn: &rusqlite::Connection,
        bot: &BotId,
    ) -> Result<Option<serde_json::Value>, sigo_store::StoreError> {
        let reply = |conversation: &ConversationId, turn: &TurnId| {
            OwnerMessages::read_outside_reply(conn, bot, conversation, turn).map(group_reply)
        };
        sigo_chat_apps::migration::export(conn, bot, &reply)?
            .map(|accounts| {
                serde_json::to_value(accounts).map_err(|_| rusqlite::Error::InvalidQuery.into())
            })
            .transpose()
    }

    fn import(
        &self,
        conn: &rusqlite::Connection,
        bot: &BotId,
        data: Option<serde_json::Value>,
    ) -> Result<(), sigo_store::StoreError> {
        let accounts = data
            .map(serde_json::from_value::<sigo_chat_apps::migration::ChatAccounts>)
            .transpose()
            .map_err(|_| rusqlite::Error::InvalidQuery)?;
        sigo_chat_apps::migration::import(conn, bot, accounts.as_ref())
    }

    fn remove(
        &self,
        conn: &rusqlite::Connection,
        bot: &BotId,
    ) -> Result<(), sigo_store::StoreError> {
        sigo_chat_apps::migration::import(conn, bot, None)
    }

    fn committed(&self) {
        self.changed.send_replace(());
    }
}
