//! What a chat shows while a turn works in it: a card with `Stop`, which shrinks to one line when
//! the turn is over (ADR-0119).
//!
//! It runs beside the delivery of the answers and shares nothing with it but the saved turn, so a
//! card that cannot be sent or changed holds up no answer.

mod store;

pub(crate) use store::Stop;

use std::{collections::HashSet, time::Duration};

use sigo_types::BoxFuture;

use futures_util::{StreamExt, stream::FuturesUnordered};
use sigo_types::id::{ConversationId, TurnId};
use tokio::time::Instant;

#[cfg(feature = "test-support")]
use crate::test_support::Boundary;
use crate::{
    Connection, Context, DirectReply, Error, GroupReply, Result,
    backoff::Backoff,
    ids::{ChatId, MessageId, PersonId, ThreadId},
    inbox::Topic,
    platform::{CardLimits, Outbound, SendKey},
};

/// A turn that ends sooner has only its answer.
const UNNOTICED: Duration = Duration::from_secs(3);
/// How often a turn at work is looked at.
const LOOK: Duration = Duration::from_millis(500);
const FIRST_RETRY: Duration = Duration::from_secs(1);
/// A new connection or a press ends such a wait early.
const LONGEST_RETRY: Duration = Duration::from_secs(3600);

/// How long the cards of an account that is removed may take to say how their turns ended.
const FAREWELL: Duration = Duration::from_secs(2);

/// What a card says.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Face {
    /// The step of a turn in the direct chat, in words for the owner.
    Step(&'static str),
    /// A turn in a group. It has no room for a step, because a step can name a file, a tool or a
    /// connection.
    Group,
    Done(Duration),
    Stopped(StoppedBy),
    /// Why is not on the card. In the direct chat a message says it, and in a group nothing does.
    Unfinished,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum StoppedBy {
    Name(String),
    /// The chat app did not tell the name of the owner, who reads this in the direct chat.
    You,
    /// The same in a group.
    Owner,
    Asker,
    /// Nobody pressed the button of the card.
    Sigo,
}

/// A turn of which something may have to show.
struct Turn {
    id: TurnId,
    chat: ChatId,
    place: Place,
    card: Option<Card>,
}

enum Place {
    /// The owner's direct chat, or the topic of it that the turn was spoken to in.
    Direct { topic: Option<Topic> },
    Group {
        conversation: ConversationId,
        chat_thread: Option<ThreadId>,
        /// The message to answer, while its chat still has it.
        answers: Option<MessageId>,
    },
}

/// A card that does not say yet how its turn ended.
struct Card {
    /// `None` while it is not known whether the chat app took it.
    message: Option<MessageId>,
    begun_ms: i64,
}

/// How a turn stands, as far as a card is concerned.
enum Stand {
    /// It may still end without a word, so nothing may show.
    Quiet,
    Working(Face),
    Over(Outcome),
}

#[derive(Clone, Copy)]
enum Outcome {
    Done,
    Stopped,
    Unfinished,
}

/// When the chat app may be asked again.
struct Gate {
    /// The chat app said so.
    not_before: Instant,
    /// After a failure, which something new can end.
    retry_at: Instant,
    backoff: Backoff,
}

impl Gate {
    fn new() -> Self {
        let now = Instant::now();
        Self {
            not_before: now,
            retry_at: now,
            backoff: Backoff::new(FIRST_RETRY, LONGEST_RETRY),
        }
    }

    fn is_open(&self) -> bool {
        Instant::now() >= self.not_before.max(self.retry_at)
    }

    fn failed(&mut self, error: &Error) {
        let now = Instant::now();
        if let Error::RateLimited(wait) = error {
            self.not_before = now + *wait;
        } else {
            self.retry_at = now + self.backoff.wait();
        }
    }

    fn try_now(&mut self) {
        self.retry_at = Instant::now();
        self.backoff.reset();
    }
}

impl Context {
    /// Runs as long as the account is connected. A failure here is nobody else's.
    pub(crate) async fn show_work(&self, connection: &Connection) -> Result<()> {
        let Some(limits) = connection.platform.card_limits() else {
            return std::future::pending().await;
        };
        let mut known = HashSet::new();
        let mut following = FuturesUnordered::new();
        let mut look = true;
        loop {
            if look && let Ok(turns) = self.store.working(&connection.id).await {
                look = false;
                let still: HashSet<_> = turns.iter().map(|turn| turn.id.clone()).collect();
                known.retain(|turn| still.contains(turn));
                for turn in turns {
                    if known.insert(turn.id.clone()) {
                        let follower = Follower::new(self, connection, limits, turn);
                        following.push(follower.run());
                    }
                }
            }
            tokio::select! {
                () = connection.began.notified() => look = true,
                Some(()) = following.next() => {}
                // It could not be read.
                () = tokio::time::sleep(LOOK), if look => {}
            }
        }
    }

    /// Makes every card say that nothing more comes, before the account is removed. A turn of the
    /// direct chat goes on in Sigo. What the chat app does not take in time stays as it is.
    pub(crate) async fn settle_cards(&self, connection: &Connection) {
        let Some(limits) = connection.platform.card_limits() else {
            return;
        };
        let Ok(turns) = self.store.working(&connection.id).await else {
            return;
        };
        let cards = turns.into_iter().filter(|turn| turn.card.is_some());
        let settling: FuturesUnordered<_> = cards
            .map(|turn| Follower::new(self, connection, limits, turn).end())
            .collect();
        let _ = tokio::time::timeout(FAREWELL, settling.collect::<Vec<()>>()).await;
    }

    /// Saves that this person stops the turn, if they may. The turn is stopped beside this, since
    /// the chat app waits for the answer to the press.
    pub(crate) async fn ask_to_stop(
        &self,
        connection: &Connection,
        turn: &TurnId,
        message: &MessageId,
        person: &PersonId,
    ) -> Result<Stop> {
        let account = &connection.id;
        let stop = self.store.ask_to_stop(account, turn, message, person);
        let stop = stop.await?;
        connection.news.notify_waiters();
        Ok(stop)
    }

    async fn stand(&self, connection: &Connection, turn: &Turn) -> Result<Stand> {
        match &turn.place {
            Place::Direct { .. } => {
                let reply = self.host.direct_reply(&connection.bot, &turn.id).await?;
                Ok(match reply {
                    Some(DirectReply::Working { step }) => Stand::Working(Face::Step(step)),
                    Some(DirectReply::Replied(_)) => Stand::Over(Outcome::Done),
                    Some(DirectReply::Stopped) => Stand::Over(Outcome::Stopped),
                    // The Bot has moved here, which ended what it did.
                    Some(DirectReply::Failed(_)) | None => Stand::Over(Outcome::Unfinished),
                })
            }
            Place::Group { conversation, .. } => {
                let reply = self
                    .host
                    .group_reply(&connection.bot, conversation, &turn.id);
                Ok(match reply.await? {
                    // A card shows only for a turn that is known to reply, so this one is unknown.
                    GroupReply::Undecided if turn.card.is_some() => {
                        Stand::Over(Outcome::Unfinished)
                    }
                    GroupReply::Undecided => Stand::Quiet,
                    GroupReply::Replying => Stand::Working(Face::Group),
                    GroupReply::Replied(_) | GroupReply::Silent => Stand::Over(Outcome::Done),
                    GroupReply::Stopped => Stand::Over(Outcome::Stopped),
                    GroupReply::Unfinished => Stand::Over(Outcome::Unfinished),
                })
            }
        }
    }
}

/// Follows one turn from its beginning, or from a restart, until its card is settled.
struct Follower<'a> {
    context: &'a Context,
    connection: &'a Connection,
    limits: CardLimits,
    turn: Turn,
    seen: Instant,
    begun_ms: i64,
    /// What the chat app shows now, if that is known.
    shown: Option<Face>,
    next_step: Instant,
    /// The last thing the card will say, once the turn is over.
    ending: Option<Face>,
    gate: Gate,
}

impl<'a> Follower<'a> {
    fn new(
        context: &'a Context,
        connection: &'a Connection,
        limits: CardLimits,
        turn: Turn,
    ) -> Self {
        let now = Instant::now();
        let begun_ms = match &turn.card {
            Some(card) => card.begun_ms,
            None => context.clock.now().0,
        };
        Self {
            context,
            connection,
            limits,
            turn,
            seen: now,
            begun_ms,
            shown: None,
            next_step: now,
            ending: None,
            gate: Gate::new(),
        }
    }

    async fn run(mut self) {
        loop {
            // Made before the look, so that nothing new is missed in between.
            let news = self.connection.news.notified();
            match Box::pin(self.look()).await {
                Ok(true) => return,
                Ok(false) => {}
                Err(error) => self.gate.failed(&error),
            }
            tokio::select! {
                () = news => self.gate.try_now(),
                () = tokio::time::sleep(LOOK) => {}
            }
        }
    }

    /// Settles the card, whether the turn is over or not.
    async fn end(mut self) {
        loop {
            let outcome = match self.context.stand(self.connection, &self.turn).await {
                Ok(Stand::Over(outcome)) => outcome,
                _ => Outcome::Unfinished,
            };
            match Box::pin(self.settle(outcome)).await {
                Ok(true) => return,
                Ok(false) => {}
                Err(error) => self.gate.failed(&error),
            }
            tokio::time::sleep(LOOK).await;
        }
    }

    /// `true` when there is nothing left to show.
    async fn look(&mut self) -> Result<bool> {
        let mut stand = self.context.stand(self.connection, &self.turn).await?;
        if matches!(stand, Stand::Working(_)) && self.stopped_by().await?.is_some() {
            let (bot, turn) = (&self.connection.bot, &self.turn.id);
            self.context.host.stop(bot, turn).await?;
            stand = self.context.stand(self.connection, &self.turn).await?;
        }
        let face = match stand {
            Stand::Quiet => return Ok(false),
            Stand::Working(face) => face,
            Stand::Over(_) if self.turn.card.is_none() => return Ok(true),
            Stand::Over(outcome) => return self.settle(outcome).await,
        };
        let too_soon = if self.turn.card.is_none() {
            self.seen.elapsed() < UNNOTICED
        } else {
            self.shown.as_ref() == Some(&face) || Instant::now() < self.next_step
        };
        if too_soon || !self.gate.is_open() {
            return Ok(false);
        }
        self.show(face).await
    }

    async fn settle(&mut self, outcome: Outcome) -> Result<bool> {
        if !self.gate.is_open() {
            return Ok(false);
        }
        let face = if let Some(face) = &self.ending {
            face.clone()
        } else {
            let face = self.ending(outcome).await?;
            self.ending.insert(face).clone()
        };
        let over = self.show(face.clone()).await?;
        if over || self.shown.as_ref() == Some(&face) {
            return self.give_up().await;
        }
        Ok(false)
    }

    async fn ending(&self, outcome: Outcome) -> Result<Face> {
        Ok(match outcome {
            Outcome::Done => {
                let took = self.context.clock.now().0.saturating_sub(self.begun_ms);
                Face::Done(Duration::from_millis(took.try_into().unwrap_or(0)))
            }
            Outcome::Unfinished => Face::Unfinished,
            Outcome::Stopped => Face::Stopped(match self.stopped_by().await? {
                None => StoppedBy::Sigo,
                Some((person, owner)) => {
                    let platform = &self.connection.platform;
                    let name = platform.person_name(&self.turn.chat, &person).await;
                    match (name, &self.turn.place, owner) {
                        (Some(name), _, _) => StoppedBy::Name(name),
                        (None, Place::Direct { .. }, _) => StoppedBy::You,
                        (None, Place::Group { .. }, true) => StoppedBy::Owner,
                        (None, Place::Group { .. }, false) => StoppedBy::Asker,
                    }
                }
            }),
        })
    }

    async fn stopped_by(&self) -> Result<Option<(PersonId, bool)>> {
        if self.turn.card.is_none() {
            return Ok(None);
        }
        let store = &self.context.store;
        store.stopped_by(&self.connection.id, &self.turn.id).await
    }

    /// Makes the card say this. `true` when there is no card, and there will be none.
    async fn show(&mut self, face: Face) -> Result<bool> {
        let now = self.context.clock.now().0;
        match &self.turn.card {
            None => self.send(face, true).await,
            Some(Card {
                message: None,
                begun_ms,
            }) if now.saturating_sub(*begun_ms) <= self.limits.repeatable_ms => {
                self.send(face, false).await
            }
            Some(Card {
                message: Some(message),
                begun_ms,
            }) if now.saturating_sub(*begun_ms) <= self.limits.changeable_ms => {
                self.context.store.current(self.connection).await?;
                let platform = &self.connection.platform;
                let Some(part) = platform.working(&face, &self.turn.id) else {
                    return self.give_up().await;
                };
                match platform.change(message, &part).await {
                    Ok(()) => {}
                    // The card is gone, or nobody can change it any more.
                    Err(Error::Refused) => return self.give_up().await,
                    Err(error) => return Err(error),
                }
                self.is_shown(face);
                Ok(false)
            }
            Some(_) => self.give_up().await,
        }
    }

    fn is_shown(&mut self, face: Face) {
        self.shown = Some(face);
        self.next_step = Instant::now() + self.limits.pace;
        self.gate.try_now();
    }

    /// Sends the card. One that may be there already comes back with its message, because the key
    /// is the same, and shows what it did before.
    fn send(&mut self, face: Face, first: bool) -> BoxFuture<'_, Result<bool>> {
        Box::pin(async move {
            let (context, connection) = (self.context, self.connection);
            context.store.current(connection).await?;
            // Whoever stops waits for a send that has begun, until its message is saved.
            let _sending = connection.sending.read().await;
            if first {
                let begin = context
                    .store
                    .begin_card(&connection.id, &self.turn, self.begun_ms);
                begin.await?;
            }
            let Some(part) = connection.platform.working(&face, &self.turn.id) else {
                return self.give_up().await;
            };
            let (thread, reply) = match &self.turn.place {
                Place::Direct { topic } => {
                    let topic = topic.as_ref();
                    (
                        topic.map(|topic| &topic.thread),
                        topic.map(|topic| &topic.message),
                    )
                }
                Place::Group {
                    chat_thread,
                    answers,
                    ..
                } => (chat_thread.as_ref(), answers.as_ref()),
            };
            let sent = self
                .connection
                .platform
                .show(Outbound {
                    chat: &self.turn.chat,
                    thread,
                    reply,
                    part: &part,
                    key: &SendKey::working(&self.turn.id),
                })
                .await;
            let card = |message| Card {
                message,
                begun_ms: self.begun_ms,
            };
            match sent {
                Ok(message) => {
                    #[cfg(feature = "test-support")]
                    connection.pause(Boundary::CardSent).await;
                    self.turn.card = Some(card(Some(message.clone())));
                    let saved = context
                        .store
                        .card_sent(&connection.id, &self.turn.id, &message);
                    saved.await?;
                    if first {
                        self.is_shown(face);
                    }
                    Ok(false)
                }
                Err(Error::Refused) => self.give_up().await,
                // The chat app answered, and there is no card. The answer of the turn may come before the next
                // try, and then nothing is left to settle.
                Err(
                    error @ (Error::RateLimited(_)
                    | Error::TurnedOff
                    | Error::Rejected
                    | Error::UnknownAccount),
                ) if first => {
                    self.give_up().await?;
                    Err(error)
                }
                Err(error) => {
                    self.turn.card = Some(card(None));
                    Err(error)
                }
            }
        })
    }

    fn give_up(&mut self) -> BoxFuture<'_, Result<bool>> {
        Box::pin(async move {
            let store = &self.context.store;
            store
                .forget_card(&self.connection.id, &self.turn.id)
                .await?;
            self.turn.card = None;
            Ok(true)
        })
    }
}
