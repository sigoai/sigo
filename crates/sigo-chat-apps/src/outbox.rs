//! What the Bot says in the direct chat: saved first, then sent part by part.

use std::time::Duration;

use sigo_types::{BoxFuture, id::BotId};
use tokio::time::Instant;

#[cfg(feature = "test-support")]
use crate::test_support::Boundary;
use crate::{
    Connection, Context, DecisionNotice, Delivered, DirectReply, Error, NoticeKind, NoticeSource,
    Result,
    backoff::Backoff,
    groups::Held,
    ids::{ChatId, EventId, MessageId, ThreadId},
    inbox::Topic,
    notices::Refusals,
    platform::{Outbound, Part, SendKey},
    store::{Owner, ReturnAddress},
};

const RETRY: Duration = Duration::from_millis(500);
/// A chat app that keeps failing is asked less and less often, down to this.
const LONGEST_RETRY: Duration = Duration::from_secs(60);

/// One kind of thing to deliver. After a failure it waits, and nothing else does.
struct Lane {
    backoff: Backoff,
    failed_at: Instant,
    /// `None` when the last attempt worked.
    retry_at: Option<Instant>,
}

impl Lane {
    fn new() -> Self {
        Self {
            backoff: Backoff::new(RETRY, LONGEST_RETRY),
            failed_at: Instant::now(),
            retry_at: None,
        }
    }

    fn is_open(&self) -> bool {
        self.retry_at.is_none_or(|at| at <= Instant::now())
    }

    /// Takes note of how an attempt ended: `None` when it failed and waits for the next one. Only a
    /// refused credential is an error for the whole account.
    fn record<T>(&mut self, result: Result<T>) -> Result<Option<T>> {
        match result {
            Ok(done) => {
                self.backoff.reset();
                self.retry_at = None;
                Ok(Some(done))
            }
            Err(Error::Rejected) => Err(Error::Rejected),
            Err(_) => {
                self.failed_at = Instant::now();
                self.retry_at = Some(self.failed_at + self.backoff.wait());
                Ok(None)
            }
        }
    }

    /// Something is new, so the next attempt is worth it soon.
    fn try_soon(&mut self) {
        if self.retry_at.is_some() {
            self.backoff.reset();
            self.retry_at = Some(self.failed_at + RETRY);
        }
    }
}

impl Context {
    pub(crate) async fn send_direct<'a>(
        &self,
        connection: &'a Connection,
        chat: &ChatId,
        topic: Option<&Topic>,
        part: &Part,
        key: &SendKey,
    ) -> Result<Delivered<'a>> {
        // In a topic it answers the message that was said there, and never leaves the topic.
        let message = Outbound {
            chat,
            thread: topic.map(|topic| &topic.thread),
            reply: topic.map(|topic| &topic.message),
            part,
            key,
        };
        self.in_turn(connection, || {
            Box::pin(async move {
                let sending = connection.sending.read().await;
                let platform = &connection.platform;
                let sent = platform.send(&self.store, &connection.id, message);
                sent.await.map(|id| Delivered {
                    id,
                    _sending: sending,
                })
            })
        })
        .await
    }

    /// Changes a message in the direct chat, in turn with what is sent there.
    pub(crate) async fn change(
        &self,
        connection: &Connection,
        message: &MessageId,
        part: &Part,
    ) -> Result<()> {
        self.in_turn(connection, || {
            Box::pin(connection.platform.change(message, part))
        })
        .await
    }

    /// Makes one call after the other, and each again once a limit that the chat app names is over.
    async fn in_turn<'a, T>(
        &self,
        connection: &Connection,
        call: impl Fn() -> BoxFuture<'a, Result<T>>,
    ) -> Result<T> {
        let mut send_after = connection.send_after.lock().await;
        loop {
            tokio::time::sleep_until(*send_after).await;
            self.store.current(connection).await?;
            match call().await {
                Err(Error::RateLimited(delay)) => *send_after = Instant::now() + delay,
                result => return result,
            }
        }
    }

    pub(crate) async fn private_notice(
        &self,
        connection: &Connection,
        owner: &Owner,
        topic: Option<&Topic>,
        now: i64,
        text: &str,
        event: &EventId,
    ) -> Result<()> {
        if !self
            .store
            .allow_notice(connection.id.clone(), owner.person.clone(), now)
            .await?
        {
            return Ok(());
        }
        self.tell(connection, &owner.chat, topic, text, event).await
    }

    /// Says one line in a direct chat, at most once: in the topic that it answers, if there is one.
    pub(crate) async fn tell(
        &self,
        connection: &Connection,
        chat: &ChatId,
        topic: Option<&Topic>,
        text: &str,
        event: &EventId,
    ) -> Result<()> {
        let part = connection.platform.plain(text);
        let key = SendKey::line(event);
        match self.send_direct(connection, chat, topic, &part, &key).await {
            Err(error @ (Error::Rejected | Error::Missing)) => Err(error),
            // A private refusal is best effort, with one reservation per hour.
            _ => Ok(()),
        }
    }

    pub(crate) async fn deliver(&self, connection: &Connection) -> Result<()> {
        let mut next_typing = Instant::now();
        let mut notices = self.notices.clone();
        let mut moved = self.moved.subscribe();
        let mut proposals = self.host.watch_proposals();
        // Each of them fails and waits for itself, so a direct chat that takes nothing leaves the
        // groups alone, and a card that cannot be changed holds up nothing that is sent.
        let [mut questions, mut decisions, mut replies, mut groups] = [(); 4].map(|()| Lane::new());
        let (mut unsettled, mut untold) = (true, true);
        let mut refusals = Refusals::default();
        let mut held = Held::default();
        while !self.is_gone(&connection.bot).await {
            if notices.has_changed().unwrap_or(false) {
                notices.mark_unchanged();
                (unsettled, untold) = (true, true);
            }
            if unsettled && questions.is_open() {
                let settled = self.settle_questions(connection, &mut refusals).await;
                unsettled = questions.record(settled)?.is_none();
            }
            if untold && decisions.is_open() {
                let active = self.active_notices(&connection.bot);
                let told = self.flush_notices(connection, active).await;
                untold = decisions.record(told)?.is_none();
            }
            let mut working = false;
            if groups.is_open() {
                let flushed = self.flush_groups(connection, &mut held).await;
                working |= groups.record(flushed)?.unwrap_or(false);
            }
            if replies.is_open() {
                let flushed = self.flush(connection, &mut next_typing).await;
                working |= replies.record(flushed)?.unwrap_or(false);
            }
            let lanes = [&questions, &decisions, &replies, &groups];
            let retry_at = lanes.into_iter().filter_map(|lane| lane.retry_at);
            let look_again = retry_at
                .chain(working.then(|| Instant::now() + RETRY))
                .min();
            tokio::select! {
                // Something new to deliver, or a new connection.
                () = connection.wake.notified() => {
                    (unsettled, untold) = (true, true);
                    for lane in [&mut questions, &mut decisions, &mut replies, &mut groups] {
                        lane.try_soon();
                    }
                    held.try_now();
                }
                () = async {
                    if let Some(rx) = proposals.as_mut() {
                        if rx.changed().await.is_err() {
                            proposals = None;
                        }
                    } else {
                        std::future::pending::<()>().await;
                    }
                } => {},
                _ = moved.changed() => (unsettled, untold) = (true, true),
                () = tokio::time::sleep_until(look_again.unwrap_or_else(Instant::now)),
                    if look_again.is_some() => {}
                // They end when the Runtime stops, which must not end the other work of the
                // connection: a worker that stops lets what has begun be recorded.
                Ok(()) = notices.changed() => (unsettled, untold) = (true, true),
            }
        }
        Ok(())
    }

    pub(crate) fn active_notices(&self, bot: &BotId) -> Vec<DecisionNotice> {
        let notices = self.notices.borrow();
        let active = notices.decisions.iter().filter(|notice| notice.bot == *bot);
        active.cloned().collect()
    }

    /// Sends the replies that are ready. `true` while a turn still works on one.
    async fn flush(&self, connection: &Connection, next_typing: &mut Instant) -> Result<bool> {
        // Where a turn still works on its reply: in a topic, or in the chat itself.
        let mut waiting: Vec<Option<ThreadId>> = Vec::new();
        for pending in self.store.pending(connection.id.clone()).await? {
            let turn = pending.turn;
            let parts = if let Some(parts) = pending.parts {
                parts
            } else {
                let reply = match pending.reply {
                    Some(text) => Some(DirectReply::Replied(text)),
                    None => self.host.direct_reply(&connection.bot, &turn).await?,
                };
                let parts = match reply {
                    Some(DirectReply::Working { .. }) => {
                        let place = pending.topic.map(|topic| topic.thread);
                        if !waiting.contains(&place) {
                            waiting.push(place);
                        }
                        continue;
                    }
                    Some(DirectReply::Replied(text)) => connection.platform.render(&text),
                    // A turn that is not there went with its conversation, which the owner deleted,
                    // so nothing will ever be said in it.
                    None | Some(DirectReply::Stopped) => Vec::new(),
                    Some(DirectReply::Failed(failure)) => {
                        let link = match &failure.card {
                            Some(card) => self.host.decision_link(&connection.bot, card).await,
                            None => self.host.bot_link(&connection.bot).await,
                        };
                        connection.platform.failure(&failure.cause, link.as_deref())
                    }
                };
                #[cfg(feature = "test-support")]
                connection.pause(Boundary::BeforeEnqueue).await;
                self.store
                    .enqueue(connection.id.clone(), turn.clone(), &parts)
                    .await?;
                #[cfg(feature = "test-support")]
                connection.pause(Boundary::Enqueued).await;
                parts
            };
            let owner = self.paired_owner(connection).await?;
            let topic = pending.topic.as_ref();
            // Asked before anything is sent, so that nothing can fail between a part that the
            // chat app has and the note of it.
            let came_from = if parts.len() > pending.next_part {
                self.host.conversation_of(&connection.bot, &turn).await?
            } else {
                None
            };
            for (index, part) in parts.iter().enumerate().skip(pending.next_part) {
                let key = SendKey::reply(&turn, index);
                let sent = self.send_direct(connection, &owner.chat, topic, part, &key);
                let sent = match sent.await {
                    Ok(sent) => Some(sent),
                    // The topic is gone and takes nothing more. The reply is in Sigo, and must
                    // not hold up what is said elsewhere.
                    Err(Error::Refused) if topic.is_some() => None,
                    Err(error) => return Err(error),
                };
                #[cfg(feature = "test-support")]
                connection.pause(Boundary::Sent(index)).await;
                let address = sent.as_ref().zip(came_from.clone());
                let address = address.map(|(sent, conversation)| ReturnAddress {
                    owner: owner.person.clone(),
                    conversation,
                    message: sent.id.clone(),
                });
                let last = sent.is_none() || index + 1 == parts.len();
                self.store
                    .confirm(connection.id.clone(), turn.clone(), index, last, address)
                    .await?;
                #[cfg(feature = "test-support")]
                connection.pause(Boundary::Confirmed(index)).await;
                if last {
                    break;
                }
            }
        }
        if waiting.is_empty() {
            // The next turn shows at once that it works.
            *next_typing = Instant::now();
        } else if Instant::now() >= *next_typing {
            let owner = self.paired_owner(connection).await?.chat;
            self.store.current(connection).await?;
            *next_typing = Instant::now() + Duration::from_secs(4);
            for place in &waiting {
                let typing = connection.platform.typing(&owner, place.as_ref());
                // A failed indicator must never hold up a completed reply.
                if let Ok(Err(Error::RateLimited(delay))) =
                    tokio::time::timeout(Duration::from_secs(1), typing).await
                {
                    *next_typing = Instant::now() + delay;
                    break;
                }
            }
        }
        Ok(!waiting.is_empty())
    }

    /// Whether the reply of a turn tells about the failure that this notice is about.
    pub(crate) async fn is_told_by_a_reply(
        &self,
        connection: &Connection,
        notice: &DecisionNotice,
    ) -> Result<bool> {
        if !connection.platform.replies_tell_failures()
            || notice.kind != NoticeKind::Error
            || notice.source != NoticeSource::Decision
        {
            return Ok(false);
        }
        let turn = self.host.failed_turn(&connection.bot, &notice.card).await?;
        match turn {
            Some(turn) => self.store.replies_to(&connection.id, &turn).await,
            None => Ok(false),
        }
    }

    async fn paired_owner(&self, connection: &Connection) -> Result<Owner> {
        let owner = self.store.owner(connection.id.clone()).await?;
        owner.ok_or(Error::Missing)
    }
}
