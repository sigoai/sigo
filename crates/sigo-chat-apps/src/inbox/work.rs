//! Gives the stored events to the Bot. Those of one chat go one after the other, and the chats go
//! beside each other: a picture can take a minute to arrive, and nobody else waits for it. A crash
//! repeats at most the event of each chat that was under way, and the Bot knows its operation again.

use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

use futures_util::stream::{FuturesUnordered, StreamExt};
use sigo_types::{
    error::{ErrorKind, codes},
    id::ConversationId,
};

use tokio::time::Instant;

use super::{
    Brought, PAUSED, Reader, TOO_LONG, Words, Work, direct_is_fresh, group_is_fresh, operation,
};
#[cfg(feature = "test-support")]
use crate::test_support::Boundary;
use crate::{
    Connection, Context, Error, Result, SkipReason,
    backoff::Backoff,
    groups::Asked,
    ids::{ChatId, EventId},
    platform::SendKey,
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
                self.answer_line(connection, event, chat, &line).await
            }
            Work::Paired { chat } => self.answer_line(connection, event, chat, PAIRED).await,
            Work::Stranger { chat } => {
                self.store.finish(&connection.id, event).await?;
                self.tell(connection, chat, "This Bot is private.", event)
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
        chat: &ChatId,
        text: &str,
    ) -> Result<()> {
        let part = connection.platform.plain(text);
        let key = SendKey::line(event);
        match self.send_direct(connection, chat, &part, &key).await {
            // It will never arrive, and must not hold up what the owner says next.
            Err(error) if !matches!(error, Error::Refused) => Err(error),
            _sent => self.store.finish(&connection.id, event).await,
        }
    }

    /// Whether the Bot has this message in a turn already, which is recorded then.
    pub(crate) async fn find_direct_turn(
        &self,
        connection: &Connection,
        event: &EventId,
        conversation: Option<&ConversationId>,
    ) -> Result<bool> {
        let operation = operation(connection, event)?;
        let begun = self
            .host
            .recover_turn(&connection.bot, conversation, &operation)
            .await?;
        let Some(turn) = begun else {
            return Ok(false);
        };
        self.store.begun(&connection.id, event, turn).await?;
        Ok(true)
    }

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
        let conversation = self.quoted_report(connection, &owner, words).await?;
        let fresh = direct_is_fresh(words.sent_at_ms, now);
        if !fresh || !words.files.is_empty() || words.quote.is_some() {
            // A turn that began before a crash still has its reply. It needs no second download,
            // and is not too late.
            if self
                .find_direct_turn(connection, event, conversation.as_ref())
                .await?
            {
                return Ok(());
            }
        }
        if !fresh {
            return self.store.finish(&connection.id, event).await;
        }
        if conversation.is_none()
            && self
                .reply_to_notice(connection, event, words, &owner)
                .await?
        {
            return Ok(());
        }
        // A report is the Bot's own, and has no files.
        let quote = words.quote.as_ref().filter(|_| conversation.is_none());
        let brought = Brought {
            chat: &owner.chat,
            own: &words.files,
            forwarded: words.forwarded,
            quoted: quote.map_or(&[], |quote| &quote.files),
            quotes: quote.map(|quote| &quote.message),
        };
        let attached = self
            .fetch(connection, conversation.as_ref(), &operation, brought)
            .await?;
        let missing = attached.missing(connection.app, Reader::Owner);
        if let Some(missing) = &missing
            && attached.kept.is_empty()
            && words.text.trim().is_empty()
        {
            // Nothing is left that a turn could answer.
            self.show_in_sigo(
                connection,
                conversation.as_ref(),
                &operation,
                None,
                attached,
            )
            .await;
            return self
                .answer_line(connection, event, &owner.chat, missing)
                .await;
        }
        #[cfg(feature = "test-support")]
        connection.pause(Boundary::BeforeTurn).await;
        let taking = connection.sending.read().await;
        // The Bot records this operation ID with the message itself, including when
        // it steers an active turn. A crash before the receipt commits finds that turn.
        let sent = self
            .host
            .send(
                &connection.bot,
                connection.app,
                operation,
                &words.text,
                attached,
                match &conversation {
                    Some(id) => crate::DirectSource::Report(id),
                    None if words.forwarded => crate::DirectSource::Forwarded,
                    None => crate::DirectSource::Owner,
                },
            )
            .await;
        let declined = match sent {
            Ok(turn) => {
                #[cfg(feature = "test-support")]
                connection.pause(Boundary::BotCommitted).await;
                self.store.begun(&connection.id, event, turn).await?;
                drop(taking);
                return match missing {
                    Some(missing) => self.tell(connection, &owner.chat, &missing, event).await,
                    None => Ok(()),
                };
            }
            Err(error) if error.code == codes::BOT_PAUSED => PAUSED,
            Err(error) if error.code == codes::MODEL_NOT_READY => {
                "This Bot needs a model. Check Models in Sigo and send your message again."
            }
            // The Bot will never take it, so trying again would hold up the next messages.
            Err(error) if conversation.is_some() && error.code == codes::INVALID_REQUEST => {
                "Open Sigo to check whether this Routine conversation is still available."
            }
            Err(error) if error.kind == ErrorKind::InvalidArgument => TOO_LONG,
            Err(error) => return Err(Error::Bot(error.kind)),
        };
        drop(taking);
        self.store.finish(&connection.id, event).await?;
        self.private_notice(connection, &owner, now, declined, event)
            .await
    }
}
