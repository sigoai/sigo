//! Gives the stored events to the Bot, one after the other. A crash repeats at most the one that
//! was under way, and the Bot knows its operation again.

use std::{collections::HashSet, time::Duration};

use sha2::{Digest, Sha256};
use sigo_types::{
    error::{ErrorKind, codes},
    id::{ConversationId, OperationId, TurnId},
};

use super::{PAUSED, TOO_LONG, Topic, Words, Work, direct_is_fresh, group_is_fresh, operation};
#[cfg(feature = "test-support")]
use crate::test_support::Boundary;
use crate::{
    Connection, Context, DirectSource, Error, Result,
    backoff::Backoff,
    groups::Asked,
    ids::{ChatId, EventId},
    platform::SendKey,
    store::Owner,
};

const FIRST_RETRY: Duration = Duration::from_millis(500);
const LONGEST_RETRY: Duration = Duration::from_secs(60);

const NOT_TEXT: &str = "I can only read text for now. Tell me in words what you want me to see.";
const PAIRED: &str = "Paired. You can talk to me here.";

/// Events that are taken in their order. One that fails holds up the later ones.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Queue<'a> {
    Direct,
    Group(&'a str),
}

/// A conversation that a message of the owner's direct chat may go to. A message has them in the
/// order of the rules, and the last one is always there or can be made (ADR-0116).
enum Target {
    /// A conversation that is there, unless the owner deleted it: the one that a quoted message
    /// of the Bot came from, or that of the topic.
    Known(ConversationId),
    /// The Side conversation that the message opens for its topic.
    Opens(ConversationId),
    Main,
}

impl Target {
    /// `None` for Main, which Bots knows.
    fn conversation(&self) -> Option<&ConversationId> {
        match self {
            Self::Known(id) | Self::Opens(id) => Some(id),
            Self::Main => None,
        }
    }
}

/// The ID of the Side conversation that a message opens. It comes from the message alone, so a
/// message that reaches the Bot twice names one conversation, also when the first time ended
/// before the topic was saved with it.
fn opened_by(operation: &OperationId) -> Result<ConversationId> {
    let name = sigo_types::hex_lower(&Sha256::digest(operation.as_str().as_bytes()));
    format!("side_{name}").parse().map_err(|_| Error::Storage)
}

impl Work {
    /// `None` when nothing has to wait for it.
    fn queue(&self) -> Option<Queue<'_>> {
        match self {
            Self::Direct(_)
            | Self::NotText { .. }
            | Self::Paired { .. }
            | Self::Stranger { .. } => Some(Queue::Direct),
            Self::Group { group, .. }
            | Self::NotAllowed { group, .. }
            | Self::AskOwner { group }
            | Self::Left { group, .. } => Some(Queue::Group(group)),
            Self::NoAnswer { .. } => None,
        }
    }
}

impl Context {
    /// Runs until the Bot is gone or the chat app refuses the credential.
    pub(crate) async fn work(&self, connection: &Connection) -> Result<()> {
        let mut retry = Backoff::new(FIRST_RETRY, LONGEST_RETRY);
        while !self.is_gone(&connection.bot).await {
            match self.work_through(connection).await {
                Ok(true) => {
                    retry.reset();
                    connection.stored.notified().await;
                }
                Err(Error::Rejected) => return Err(Error::Rejected),
                Ok(false) | Err(_) => {
                    tokio::select! {
                        () = connection.stored.notified() => {}
                        () = tokio::time::sleep(retry.wait()) => {}
                    }
                }
            }
        }
        Ok(())
    }

    /// `false` when something failed and stays stored. It holds up only its own chat.
    async fn work_through(&self, connection: &Connection) -> Result<bool> {
        let waiting = self.store.waiting(&connection.id).await?;
        let mut held = HashSet::new();
        let mut done = true;
        for (event, work) in &waiting {
            let queue = work.queue();
            if queue.is_some_and(|queue| held.contains(&queue)) {
                continue;
            }
            self.store.current(connection).await?;
            match self.take(connection, event, work).await {
                Ok(()) => {
                    connection.wake.notify_one();
                    connection.began.notify_one();
                }
                Err(Error::Rejected) => return Err(Error::Rejected),
                Err(_) => {
                    done = false;
                    held.extend(queue);
                }
            }
        }
        Ok(done)
    }

    async fn take(&self, connection: &Connection, event: &EventId, work: &Work) -> Result<()> {
        let now = self.clock.now().0;
        match work {
            Work::Direct(words) => self.answer_owner(connection, event, words, now).await,
            Work::NotText { chat } => self.answer_line(connection, event, chat, NOT_TEXT).await,
            Work::Paired { chat } => self.answer_line(connection, event, chat, PAIRED).await,
            Work::Stranger { chat } => {
                self.store.finish(&connection.id, event).await?;
                self.tell(connection, chat, None, "This Bot is private.", event)
                    .await
            }
            Work::Group {
                group,
                message,
                from,
                mentioned,
            } => {
                let asked = Asked {
                    message,
                    from,
                    mentioned: *mentioned,
                };
                self.answer_group(connection, event, group, asked, now)
                    .await
            }
            Work::NotAllowed {
                group,
                chat,
                thread,
                message,
                sent_at_ms,
            } => {
                let place = (chat, thread.as_ref(), message);
                let fresh = group_is_fresh(*sent_at_ms, now);
                self.answer_not_allowed(connection, event, group, place, fresh, now)
                    .await
            }
            Work::NoAnswer {
                group,
                chat,
                thread,
                message,
                because,
            } => {
                let place = (chat, thread.as_ref(), message);
                self.explain(connection, event, group, place, *because, now)
                    .await
            }
            Work::AskOwner { group } => self.ask_owner(connection, event, group, now).await,
            Work::Left {
                group,
                threads,
                question,
            } => {
                self.overheard.forget_group(group);
                self.end_group(&connection.bot, threads, question.as_ref(), now)
                    .await?;
                self.store.finish(&connection.id, event).await
            }
        }
    }

    /// Says a fixed line to the owner. Unlike [`Context::tell`] it is tried until it is out.
    async fn answer_line(
        &self,
        connection: &Connection,
        event: &EventId,
        chat: &ChatId,
        text: &str,
    ) -> Result<()> {
        let part = connection.platform.plain(text);
        let key = SendKey::line(event);
        match self.send_direct(connection, chat, None, &part, &key).await {
            // It will never arrive, and must not hold up what the owner says next.
            Err(error) if !matches!(error, Error::Refused) => Err(error),
            _sent => self.store.finish(&connection.id, event).await,
        }
    }

    /// Gives what the owner said to one conversation, by the first of three rules that fits: it
    /// quotes a message of the Bot and goes where that came from, it is in a topic and goes to the
    /// Side conversation of that topic, or it goes to the Main conversation (ADR-0116).
    async fn answer_owner(
        &self,
        connection: &Connection,
        event: &EventId,
        words: &Words,
        now: i64,
    ) -> Result<()> {
        let operation = operation(connection, event)?;
        let owner = self
            .store
            .owner(connection.id.clone())
            .await?
            .ok_or(Error::Missing)?;
        let quoted = self.quoted_part(connection, &owner, words).await?;
        let answers_a_notice = quoted.is_none();
        // Bots takes forwarded words in Main only, as words that are not the owner's own. Until it
        // takes them in another conversation they stay there, also from a topic (removed by
        // SIGO-1483: Lark marks no message as forwarded).
        let topic = words.topic.as_ref().filter(|_| !words.forwarded);
        let mut targets = Vec::with_capacity(3);
        targets.extend(quoted.map(Target::Known));
        match topic {
            Some(topic) => {
                let (account, person) = (&connection.id, &owner.person);
                let known = self.store.topic(account, person, &topic.thread).await?;
                targets.extend(known.map(Target::Known));
                targets.push(Target::Opens(opened_by(&operation)?));
            }
            None => targets.push(Target::Main),
        }
        if !direct_is_fresh(words.sent_at_ms, now) {
            // Too late to begin, but a turn that began before a crash still has its reply.
            for target in &targets {
                let begun = self
                    .host
                    .recover_turn(&connection.bot, target.conversation(), &operation)
                    .await?;
                if let Some(turn) = begun {
                    let said = (event, topic, target);
                    return self.begun(connection, &owner, said, turn).await;
                }
            }
            return self.store.finish(&connection.id, event).await;
        }
        if answers_a_notice
            && self
                .reply_to_notice(connection, event, words, &owner)
                .await?
        {
            return Ok(());
        }
        #[cfg(feature = "test-support")]
        connection.pause(Boundary::BeforeTurn).await;
        // The Bot records this operation ID with the message itself, including when
        // it steers an active turn. A crash before the receipt commits finds that turn.
        let mut refused = None;
        for target in &targets {
            let source = match target {
                Target::Known(id) => DirectSource::Conversation(id),
                Target::Opens(id) => DirectSource::Opens(id),
                Target::Main if words.forwarded => DirectSource::Forwarded,
                Target::Main => DirectSource::Owner,
            };
            let (bot, app) = (&connection.bot, connection.app);
            let sent = self
                .host
                .send(bot, app, operation.clone(), &words.text, source);
            match sent.await {
                Ok(turn) => {
                    #[cfg(feature = "test-support")]
                    connection.pause(Boundary::BotCommitted).await;
                    let said = (event, topic, target);
                    return self.begun(connection, &owner, said, turn).await;
                }
                // The conversation is gone, so the next rule decides. A message that the Bot
                // takes nowhere is refused by the last one too.
                Err(error)
                    if matches!(target, Target::Known(_))
                        && error.code == codes::INVALID_REQUEST => {}
                Err(error) => {
                    refused = Some(error);
                    break;
                }
            }
        }
        let declined = match refused {
            Some(error) if error.code == codes::BOT_PAUSED => PAUSED,
            Some(error) if error.code == codes::MODEL_NOT_READY => {
                "This Bot needs a model. Check Models in Sigo and send your message again."
            }
            // The Bot will never take it, so trying again would hold up the next messages.
            Some(error) if error.kind == ErrorKind::InvalidArgument => TOO_LONG,
            Some(error) => return Err(Error::Bot(error.kind)),
            // The last target is never passed over.
            None => return Err(Error::Storage),
        };
        self.store.finish(&connection.id, event).await?;
        self.private_notice(connection, &owner, topic, now, declined, event)
            .await
    }

    /// Saves that a message has its turn. One that opened a conversation for its topic makes the
    /// topic that conversation, in the same step.
    async fn begun(
        &self,
        connection: &Connection,
        owner: &Owner,
        (event, topic, target): (&EventId, Option<&Topic>, &Target),
        turn: TurnId,
    ) -> Result<()> {
        let account = &connection.id;
        match (target, topic) {
            (Target::Opens(conversation), Some(topic)) => {
                let whose = (account.as_str(), &owner.person);
                let opened = self.store.opened(whose, event, turn, topic, conversation);
                opened.await
            }
            (_, topic) => self.store.begun(account, event, turn, topic).await,
        }
    }
}
