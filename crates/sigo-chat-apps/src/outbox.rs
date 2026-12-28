//! What the Bot says in the direct chat: saved first, then sent part by part.

use std::time::Duration;

use tokio::time::Instant;

#[cfg(feature = "test-support")]
use crate::test_support::Boundary;
use crate::{
    Connection, Context, DecisionNotice, Delivered, DirectReply, Error, NoticeKind, NoticeSource,
    Result,
    groups::Held,
    ids::{ChatId, EventId, MessageId},
    platform::{Outbound, Part, Platform, SendKey},
    store::Owner,
};

const RETRY: Duration = Duration::from_millis(500);
/// A chat app that keeps failing is asked less and less often, down to this.
const LONGEST_RETRY: Duration = Duration::from_secs(60);

impl Context {
    pub(crate) async fn send_direct<'a>(
        &self,
        connection: &'a Connection,
        chat: &ChatId,
        part: &Part,
        key: &SendKey,
    ) -> Result<Delivered<'a>> {
        let mut send_after = connection.send_after.lock().await;
        loop {
            tokio::time::sleep_until(*send_after).await;
            self.store.current(connection).await?;
            let message = Outbound {
                chat,
                thread: None,
                reply: None,
                part,
                key,
            };
            let sending = connection.sending.read().await;
            match connection
                .platform
                .send(&self.store, &connection.id, message)
                .await
            {
                Err(Error::RateLimited(delay)) => *send_after = Instant::now() + delay,
                result => {
                    return result.map(|id| Delivered {
                        id,
                        _sending: sending,
                    });
                }
            }
        }
    }

    /// Changes a message in the direct chat, in turn with what is sent there.
    pub(crate) async fn change(
        &self,
        connection: &Connection,
        message: &MessageId,
        part: &Part,
    ) -> Result<()> {
        let mut send_after = connection.send_after.lock().await;
        loop {
            tokio::time::sleep_until(*send_after).await;
            self.store.current(connection).await?;
            match connection.platform.change(message, part).await {
                Err(Error::RateLimited(delay)) => *send_after = Instant::now() + delay,
                result => return result,
            }
        }
    }

    pub(crate) async fn private_notice(
        &self,
        connection: &Connection,
        owner: &Owner,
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
        self.tell(connection, &owner.chat, text, event).await
    }

    /// Says one line in a direct chat, at most once.
    pub(crate) async fn tell(
        &self,
        connection: &Connection,
        chat: &ChatId,
        text: &str,
        event: &EventId,
    ) -> Result<()> {
        let part = connection.platform.plain(text);
        let key = SendKey::line(event);
        match self.send_direct(connection, chat, &part, &key).await {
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
        let mut check_notices = true;
        let mut retry = RETRY;
        // Changing a card is tried again beside the rest, since nothing that is sent waits for it.
        let mut settle_retry = RETRY;
        let mut settle_at = None;
        let mut held = Held::default();
        loop {
            if !self.host.bot_exists(&connection.bot).await {
                return Ok(());
            }
            let changed = check_notices || notices.has_changed().unwrap_or(false);
            if changed || settle_at.is_some_and(|at| at <= Instant::now()) {
                match self.settle_questions(connection).await {
                    Ok(()) => (settle_at, settle_retry) = (None, RETRY),
                    Err(Error::Rejected) => return Err(Error::Rejected),
                    Err(_) => {
                        settle_at = Some(Instant::now() + settle_retry);
                        settle_retry = (settle_retry * 2).min(LONGEST_RETRY);
                    }
                }
            }
            if changed {
                check_notices = false;
                let active = notices
                    .borrow_and_update()
                    .iter()
                    .filter(|notice| notice.bot == connection.bot)
                    .cloned()
                    .collect::<Vec<_>>();
                if let Err(error) = self.flush_notices(connection, active).await {
                    check_notices = true;
                    if matches!(error, Error::Rejected) {
                        return Err(error);
                    }
                    self.pause_delivery(connection, &mut retry).await;
                    continue;
                }
            }
            match self.flush(connection, &mut next_typing, &mut held).await {
                Ok(false) => {
                    retry = RETRY;
                    next_typing = Instant::now();
                    tokio::select! {
                        () = connection.wake.notified() => check_notices = true,
                        () = async {
                            if let Some(rx) = proposals.as_mut() {
                                if rx.changed().await.is_err() {
                                    proposals = None;
                                }
                            } else {
                                std::future::pending::<()>().await;
                            }
                        } => {},
                        _ = moved.changed() => check_notices = true,
                        () = tokio::time::sleep_until(settle_at.unwrap_or_else(Instant::now)),
                            if settle_at.is_some() => {}
                        changed = notices.changed() => {
                            if changed.is_err() {
                                return Ok(());
                            }
                            check_notices = true;
                        }
                    }
                }
                Err(Error::Rejected) => return Err(Error::Rejected),
                Ok(true) => {
                    retry = RETRY;
                    tokio::select! {
                        () = connection.wake.notified() => {
                            check_notices = true;
                            held.try_now();
                        }
                        () = tokio::time::sleep(RETRY) => {}
                    }
                }
                Err(_) => self.pause_delivery(connection, &mut retry).await,
            }
        }
    }

    /// Waits after a failure. Something new to deliver, or a new connection, ends the wait.
    async fn pause_delivery(&self, connection: &Connection, retry: &mut Duration) {
        tokio::time::sleep(RETRY).await;
        let more = retry.saturating_sub(RETRY);
        tokio::select! {
            () = connection.wake.notified() => *retry = RETRY,
            () = tokio::time::sleep(more) => *retry = (*retry * 2).min(LONGEST_RETRY),
        }
    }

    async fn flush(
        &self,
        connection: &Connection,
        next_typing: &mut Instant,
        held: &mut Held,
    ) -> Result<bool> {
        let mut waiting = false;
        let group_work = self.flush_groups(connection, held).await;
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
                    None | Some(DirectReply::Working { .. }) => {
                        waiting = true;
                        continue;
                    }
                    Some(DirectReply::Replied(text)) => connection.platform.render(&text),
                    Some(DirectReply::Stopped) => Vec::new(),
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
            for (index, part) in parts.iter().enumerate().skip(pending.next_part) {
                let key = SendKey::reply(&turn, index);
                let _sent = self.send_direct(connection, &owner, part, &key).await?;
                #[cfg(feature = "test-support")]
                connection.pause(Boundary::Sent(index)).await;
                self.store
                    .confirm(
                        connection.id.clone(),
                        turn.clone(),
                        index,
                        index + 1 == parts.len(),
                    )
                    .await?;
                #[cfg(feature = "test-support")]
                connection.pause(Boundary::Confirmed(index)).await;
            }
        }
        if waiting && Instant::now() >= *next_typing {
            let owner = self.paired_owner(connection).await?;
            self.store.current(connection).await?;
            *next_typing = Instant::now() + Duration::from_secs(4);
            // A failed indicator must never hold up a completed reply.
            if let Ok(Err(Error::RateLimited(delay))) =
                tokio::time::timeout(Duration::from_secs(1), connection.platform.typing(&owner))
                    .await
            {
                *next_typing = Instant::now() + delay;
            }
        }
        Ok(waiting || group_work?)
    }

    /// Whether the reply of a turn tells about the failure that this notice is about.
    pub(crate) async fn is_told_by_a_reply(
        &self,
        connection: &Connection,
        notice: &DecisionNotice,
    ) -> Result<bool> {
        match connection.platform {
            Platform::Telegram(_) => return Ok(false),
            Platform::Lark(_) => {}
        }
        if notice.kind != NoticeKind::Error || notice.source != NoticeSource::Decision {
            return Ok(false);
        }
        let turn = self.host.failed_turn(&connection.bot, &notice.card).await?;
        match turn {
            Some(turn) => self.store.replies_to(&connection.id, &turn).await,
            None => Ok(false),
        }
    }

    async fn paired_owner(&self, connection: &Connection) -> Result<ChatId> {
        let owner = self.store.owner(connection.id.clone()).await?;
        owner.map(|owner| owner.chat).ok_or(Error::Missing)
    }
}
