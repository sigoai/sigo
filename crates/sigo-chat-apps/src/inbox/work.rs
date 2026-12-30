//! Gives the stored events to the Bot. Those of one chat go one after the other, and the chats go
//! beside each other: a picture can take a minute to arrive, and nobody else waits for it. A crash
//! repeats at most the event of each chat that was under way, and the Bot knows its operation again.

use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

use futures_util::stream::{FuturesUnordered, StreamExt};
use sha2::{Digest, Sha256};
use sigo_types::{
    error::{ErrorKind, codes},
    id::{ConversationId, OperationId, TurnId},
};

use tokio::time::Instant;

use super::{
    Brought, PAUSED, Reader, TOO_LONG, Topic, Words, Work, direct_is_fresh, group_is_fresh,
    operation,
};
#[cfg(feature = "test-support")]
use crate::test_support::Boundary;
use crate::{
    Connection, Context, DirectSource, Error, Result, SkipReason,
    backoff::Backoff,
    groups::Asked,
    ids::{ChatId, EventId},
    platform::SendKey,
    store::Owner,
};

const FIRST_RETRY: Duration = Duration::from_millis(500);
const LONGEST_RETRY: Duration = Duration::from_secs(60);

const PAIRED: &str = "Paired. You can talk to me here.";

/// Events that are taken in their order. One that fails holds up the later ones.
#[derive(Clone, PartialEq, Eq, Hash)]
enum Lane {
    Direct,
    Group(String),
    /// Nothing has to wait for it.
    Alone(EventId),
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

impl Lane {
    fn of(event: &EventId, work: &Work) -> Self {
        match work {
            Work::Direct(_)
            | Work::NotText { .. }
            | Work::Paired { .. }
            | Work::Stranger { .. } => Self::Direct,
            Work::Group { group, .. }
            | Work::NotAllowed { group, .. }
            | Work::AskOwner { group }
            | Work::Left { group, .. } => Self::Group(group.clone()),
            Work::NoAnswer { .. } => Self::Alone(event.clone()),
        }
    }
}

/// A lane whose first event failed.
struct Retry {
    at: Instant,
    backoff: Backoff,
}

impl Retry {
    fn new() -> Self {
        Self {
            at: Instant::now(),
            backoff: Backoff::new(FIRST_RETRY, LONGEST_RETRY),
        }
    }

    fn failed(&mut self) {
        self.at = Instant::now() + self.backoff.wait();
    }
}

impl Context {
    /// Runs until the Bot is gone or the chat app refuses the credential.
    pub(crate) async fn work(&self, connection: &Connection) -> Result<()> {
        let mut running = FuturesUnordered::new();
        let mut busy = HashSet::new();
        let mut failed: HashMap<Lane, Retry> = HashMap::new();
        let mut unread = Retry::new();
        while !self.is_gone(&connection.bot).await {
            let look_again = if let Ok(waiting) = self.store.waiting(&connection.id).await {
                unread = Retry::new();
                let now = Instant::now();
                let mut lanes: HashMap<Lane, Vec<(EventId, Work)>> = HashMap::new();
                let mut still = HashSet::new();
                for (event, work) in waiting {
                    let lane = Lane::of(&event, &work);
                    still.insert(lane.clone());
                    let held = failed.get(&lane).is_some_and(|retry| retry.at > now);
                    if !held && !busy.contains(&lane) {
                        lanes.entry(lane).or_default().push((event, work));
                    }
                }
                for (lane, events) in lanes {
                    busy.insert(lane.clone());
                    running.push(async move {
                        let done = self.work_through(connection, &events).await;
                        (lane, done)
                    });
                }
                // What failed can be dealt with all the same, and then nothing is left to try.
                failed.retain(|lane, _| still.contains(lane));
                let waits = failed.iter().filter(|(lane, _)| !busy.contains(*lane));
                waits.map(|(_, retry)| retry.at).min()
            } else {
                unread.failed();
                Some(unread.at)
            };
            tokio::select! {
                Some((lane, done)) = running.next() => {
                    busy.remove(&lane);
                    match done {
                        Ok(()) => {
                            failed.remove(&lane);
                        }
                        Err(Error::Rejected) => return Err(Error::Rejected),
                        Err(_) => failed.entry(lane).or_insert_with(Retry::new).failed(),
                    }
                }
                // Something new, or a new connection, so everything is worth a try.
                () = connection.stored.notified() => {
                    let now = Instant::now();
                    for retry in failed.values_mut() {
                        retry.at = now;
                    }
                }
                () = tokio::time::sleep_until(look_again.unwrap_or_else(Instant::now)),
                    if look_again.is_some() => {}
            }
        }
        Ok(())
    }

    /// Takes the events of one lane up to the first that fails, which stays stored.
    async fn work_through(
        &self,
        connection: &Connection,
        events: &[(EventId, Work)],
    ) -> Result<()> {
        for (event, work) in events {
            self.store.current(connection).await?;
            self.take(connection, event, work).await?;
            connection.wake.notify_one();
            connection.began.notify_one();
        }
        Ok(())
    }

    async fn take(&self, connection: &Connection, event: &EventId, work: &Work) -> Result<()> {
        let now = self.clock.now().0;
        match work {
            Work::Direct(words) => self.answer_owner(connection, event, words, now).await,
            Work::NotText { chat } => {
                let line = SkipReason::NotAccepted.line(connection.app, Reader::Owner);
                self.answer_line(connection, event, (chat, None), &line)
                    .await
            }
            Work::Paired { chat } => {
                self.answer_line(connection, event, (chat, None), PAIRED)
                    .await
            }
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
                    event,
                    message,
                    from,
                    mentioned: *mentioned,
                };
                self.answer_group(connection, group, asked, now).await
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
        (chat, topic): (&ChatId, Option<&Topic>),
        text: &str,
    ) -> Result<()> {
        let part = connection.platform.plain(text);
        let key = SendKey::line(event);
        match self.send_direct(connection, chat, topic, &part, &key).await {
            // It will never arrive, and must not hold up what the owner says next.
            Err(error) if !matches!(error, Error::Refused) => Err(error),
            _sent => self.store.finish(&connection.id, event).await,
        }
    }

    /// Where a message of the owner may go, in the order of the rules, and whether it could answer a
    /// notice: that is no message of the Bot that a conversation has (ADR-0116).
    async fn targets(
        &self,
        connection: &Connection,
        owner: &Owner,
        words: &Words,
        operation: &OperationId,
    ) -> Result<(Vec<Target>, bool)> {
        let quoted = self.quoted_part(connection, owner, words).await?;
        let answers_a_notice = quoted.is_none();
        let mut targets = Vec::with_capacity(3);
        targets.extend(quoted.map(Target::Known));
        match &words.topic {
            Some(topic) => {
                let (account, person) = (&connection.id, &owner.person);
                let known = self.store.topic(account, person, &topic.thread).await?;
                targets.extend(known.map(Target::Known));
                targets.push(Target::Opens(opened_by(operation)?));
            }
            None => targets.push(Target::Main),
        }
        Ok((targets, answers_a_notice))
    }

    /// Whether the Bot has this message in a turn of one of `targets` already, which is recorded then.
    async fn find_among(
        &self,
        connection: &Connection,
        owner: &Owner,
        (event, topic, operation): (&EventId, Option<&Topic>, &OperationId),
        targets: &[Target],
    ) -> Result<bool> {
        for target in targets {
            let begun = self
                .host
                .recover_turn(&connection.bot, target.conversation(), operation)
                .await?;
            if let Some(turn) = begun {
                let said = (event, topic, target);
                self.begun(connection, owner, said, turn).await?;
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether the Bot has this message in a turn already, which is recorded then.
    pub(crate) async fn find_direct_turn(
        &self,
        connection: &Connection,
        owner: &Owner,
        event: &EventId,
        words: &Words,
    ) -> Result<bool> {
        let operation = operation(connection, event)?;
        let (targets, _) = self.targets(connection, owner, words, &operation).await?;
        let said = (event, words.topic.as_ref(), &operation);
        self.find_among(connection, owner, said, &targets).await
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
        let topic = words.topic.as_ref();
        let (targets, answers_a_notice) =
            self.targets(connection, &owner, words, &operation).await?;
        let fresh = direct_is_fresh(words.sent_at_ms, now);
        if !fresh || !words.files.is_empty() || words.quote.is_some() {
            // A turn that began before a crash still has its reply. It needs no second download,
            // and is not too late.
            let said = (event, topic, &operation);
            if self.find_among(connection, &owner, said, &targets).await? {
                return Ok(());
            }
        }
        if !fresh {
            return self.store.finish(&connection.id, event).await;
        }
        if answers_a_notice
            && self
                .reply_to_notice(connection, event, words, &owner)
                .await?
        {
            return Ok(());
        }
        // What the Bot itself sent has no files.
        let quote = words.quote.as_ref().filter(|_| answers_a_notice);
        let brought = Brought {
            chat: &owner.chat,
            own: &words.files,
            forwarded: words.forwarded,
            quoted: quote.map_or(&[], |quote| &quote.files),
            // In a topic it can be the message that the topic is under, which nobody quotes there.
            quotes: quote
                .filter(|_| topic.is_none())
                .map(|quote| &quote.message),
        };
        // Kept in Main, from where the message takes them along: one of the targets may be gone, and
        // the conversation of a new topic is not there yet.
        let attached = self.fetch(connection, None, &operation, brought).await?;
        let missing = attached.missing(connection.app, Reader::Owner);
        if let Some(missing) = &missing
            && attached.kept.is_empty()
            && words.text.trim().is_empty()
        {
            // Nothing is left that a turn could answer.
            let known = targets.iter().find_map(|target| match target {
                Target::Known(id) => Some(id),
                Target::Opens(_) | Target::Main => None,
            });
            self.show_in_sigo(connection, known, &operation, None, attached)
                .await;
            return self
                .answer_line(connection, event, (&owner.chat, topic), missing)
                .await;
        }
        #[cfg(feature = "test-support")]
        connection.pause(Boundary::BeforeTurn).await;
        let taking = connection.sending.read().await;
        // The Bot records this operation ID with the message itself, including when
        // it steers an active turn. A crash before the receipt commits finds that turn.
        let mut refused = None;
        for target in &targets {
            let source = match target {
                Target::Known(id) => DirectSource::Conversation(id),
                Target::Opens(id) => DirectSource::Opens(id),
                Target::Main => DirectSource::Main,
            };
            let (bot, app, said) = (&connection.bot, connection.app, &words.text);
            let (operation, forwarded) = (operation.clone(), words.forwarded);
            let sent = self.host.send(
                bot,
                app,
                operation,
                said,
                forwarded,
                attached.clone(),
                source,
            );
            match sent.await {
                Ok(turn) => {
                    #[cfg(feature = "test-support")]
                    connection.pause(Boundary::BotCommitted).await;
                    let said = (event, topic, target);
                    self.begun(connection, &owner, said, turn).await?;
                    drop(taking);
                    return match missing {
                        Some(missing) => {
                            self.tell(connection, &owner.chat, topic, &missing, event)
                                .await
                        }
                        None => Ok(()),
                    };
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
        drop(taking);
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
