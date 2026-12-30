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
    Brought, OwnerMessage, PAUSED, Reader, TOO_LONG, Topic, Words, Work, direct_is_fresh,
    group_is_fresh, operation,
};
#[cfg(feature = "test-support")]
use crate::test_support::Boundary;
use crate::{
    Connection, Context, DirectMessage, DirectSource, Error, Result, SkipReason,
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

/// The conversations that a message of the owner's direct chat may go to, in the order of the rules
/// (ADR-0116).
struct Places {
    /// They are there unless the owner deleted them: the one that a quoted message of the Bot came
    /// from, and that of the topic.
    known: Vec<ConversationId>,
    /// The Side conversation that the message opens for its topic when none of those is left.
    /// Without a topic the Main conversation takes it.
    opens: Option<ConversationId>,
}

impl Places {
    fn last(&self) -> DirectSource<'_> {
        let opens = self.opens.as_ref();
        opens.map_or(DirectSource::Main, DirectSource::Opens)
    }

    fn in_order(&self) -> impl Iterator<Item = DirectSource<'_>> {
        let known = self.known.iter().map(DirectSource::Conversation);
        known.chain([self.last()])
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
            Work::Direct(words) => {
                self.answer_owner(connection, OwnerMessage { event, words }, now)
                    .await
            }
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

    /// Where a message of the owner may go, and whether it quotes something that the Bot said in one
    /// of its conversations. A notice is no such thing.
    async fn places(
        &self,
        connection: &Connection,
        owner: &Owner,
        words: &Words,
        operation: &OperationId,
    ) -> Result<(Places, bool)> {
        let quoted = self.quoted_part(connection, owner, words).await?;
        let quotes_a_reply = quoted.is_some();
        let mut known: Vec<ConversationId> = quoted.into_iter().collect();
        let opens = match &words.topic {
            Some(topic) => {
                let (account, person) = (&connection.id, &owner.person);
                known.extend(self.store.topic(account, person, &topic.thread).await?);
                Some(opened_by(operation)?)
            }
            None => None,
        };
        Ok((Places { known, opens }, quotes_a_reply))
    }

    /// Whether the Bot has this message in a turn of one of `places` already, which is recorded then.
    async fn find_among(
        &self,
        connection: &Connection,
        owner: &Owner,
        said: OwnerMessage<'_>,
        operation: &OperationId,
        places: &Places,
    ) -> Result<bool> {
        for place in places.in_order() {
            let begun = self
                .host
                .recover_turn(&connection.bot, place.conversation(), operation)
                .await?;
            if let Some(turn) = begun {
                self.begun(connection, owner, said, place, turn).await?;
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
        said: OwnerMessage<'_>,
    ) -> Result<bool> {
        let operation = operation(connection, said.event)?;
        let (places, _) = self
            .places(connection, owner, said.words, &operation)
            .await?;
        self.find_among(connection, owner, said, &operation, &places)
            .await
    }

    /// Gives what the owner said to one conversation, by the first of three rules that fits: it
    /// quotes a message of the Bot and goes where that came from, it is in a topic and goes to the
    /// Side conversation of that topic, or it goes to the Main conversation (ADR-0116).
    async fn answer_owner(
        &self,
        connection: &Connection,
        said: OwnerMessage<'_>,
        now: i64,
    ) -> Result<()> {
        let OwnerMessage { event, words } = said;
        let operation = operation(connection, event)?;
        let owner = self
            .store
            .owner(connection.id.clone())
            .await?
            .ok_or(Error::Missing)?;
        let topic = words.topic.as_ref();
        let (places, quotes_a_reply) = self.places(connection, &owner, words, &operation).await?;
        let fresh = direct_is_fresh(words.sent_at_ms, now);
        if !fresh || !words.files.is_empty() || words.quote.is_some() {
            // A turn that began before a crash still has its reply. It needs no second download,
            // and is not too late.
            let found = self.find_among(connection, &owner, said, &operation, &places);
            if found.await? {
                return Ok(());
            }
        }
        if !fresh {
            return self.store.finish(&connection.id, event).await;
        }
        if !quotes_a_reply && self.reply_to_notice(connection, said, &owner).await? {
            return Ok(());
        }
        // What the Bot itself sent has no files.
        let quote = words.quote.as_ref().filter(|_| !quotes_a_reply);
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
        // Kept in Main, from where the message takes them along: one of the places may be gone, and
        // the conversation of a new topic is not there yet.
        let attached = self.fetch(connection, None, &operation, brought).await?;
        let missing = attached.missing(connection.app, Reader::Owner);
        if let Some(missing) = &missing
            && attached.kept.is_empty()
            && words.text.trim().is_empty()
        {
            // Nothing is left that a turn could answer.
            self.show_in_sigo(connection, places.known.first(), &operation, None, attached)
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
        let give = |source| {
            let message = DirectMessage {
                operation: operation.clone(),
                text: &words.text,
                forwarded: words.forwarded,
                attached: attached.clone(),
                source,
            };
            self.host.send(&connection.bot, connection.app, message)
        };
        let (place, sent) = 'given: {
            for id in &places.known {
                let place = DirectSource::Conversation(id);
                match give(place).await {
                    // The conversation is gone, so the next rule decides.
                    Err(error) if error.code == codes::BOT_CONVERSATION_NOT_FOUND => {}
                    sent => break 'given (place, sent),
                }
            }
            (places.last(), give(places.last()).await)
        };
        let error = match sent {
            Ok(turn) => {
                #[cfg(feature = "test-support")]
                connection.pause(Boundary::BotCommitted).await;
                self.begun(connection, &owner, said, place, turn).await?;
                drop(taking);
                return match missing {
                    Some(missing) => {
                        self.tell(connection, &owner.chat, topic, &missing, event)
                            .await
                    }
                    None => Ok(()),
                };
            }
            Err(error) => error,
        };
        let declined = if error.code == codes::BOT_PAUSED {
            PAUSED
        } else if error.code == codes::MODEL_NOT_READY {
            "This Bot needs a model. Check Models in Sigo and send your message again."
        } else if error.kind == ErrorKind::InvalidArgument {
            // The Bot will never take it, so trying again would hold up the next messages.
            TOO_LONG
        } else {
            return Err(Error::Bot(error.kind));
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
        OwnerMessage { event, words }: OwnerMessage<'_>,
        place: DirectSource<'_>,
        turn: TurnId,
    ) -> Result<()> {
        let (store, account) = (&self.store, &connection.id);
        match (place, &words.topic) {
            (DirectSource::Opens(conversation), Some(topic)) => {
                let opened = store.opened(account, &owner.person, event, turn, topic, conversation);
                opened.await
            }
            (_, topic) => store.begun(account, event, turn, topic.as_ref()).await,
        }
    }
}
