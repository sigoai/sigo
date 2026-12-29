//! Gives the stored events to the Bot, one after the other. A crash repeats at most the one that
//! was under way, and the Bot knows its operation again.

use std::{collections::HashSet, time::Duration};

use sigo_types::error::{ErrorKind, codes};

use super::{
    PAUSED, TOO_LONG, Words, Work, direct_is_fresh, files::Wanted, group_is_fresh, operation,
};
#[cfg(feature = "test-support")]
use crate::test_support::Boundary;
use crate::{
    Attached, Connection, Context, Error, Result,
    backoff::Backoff,
    groups::Asked,
    ids::{ChatId, EventId},
    platform::SendKey,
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
        match self.send_direct(connection, chat, &part, &key).await {
            // It will never arrive, and must not hold up what the owner says next.
            Err(error) if !matches!(error, Error::Refused) => Err(error),
            _sent => self.store.finish(&connection.id, event).await,
        }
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
        if !fresh || !words.files.is_empty() {
            // A turn that began before a crash still has its reply. It needs no second download,
            // and is not too late.
            let begun = self
                .host
                .recover_turn(&connection.bot, conversation.as_ref(), &operation)
                .await?;
            if let Some(turn) = begun {
                return self.store.begun(&connection.id, event, turn).await;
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
        let attached = if words.files.is_empty() {
            Attached::default()
        } else {
            let files = words.files.iter().map(|file| Wanted {
                file,
                quoted: words.forwarded,
            });
            self.fetch(connection, conversation.as_ref(), &operation, files)
                .await?
        };
        let missing = attached.missing(connection.app);
        if let Some(missing) = &missing
            && attached.kept.is_empty()
            && words.text.trim().is_empty()
        {
            // Nothing is left that a turn could answer.
            return self
                .answer_line(connection, event, &owner.chat, missing)
                .await;
        }
        #[cfg(feature = "test-support")]
        connection.pause(Boundary::BeforeTurn).await;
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
        self.store.finish(&connection.id, event).await?;
        self.private_notice(connection, &owner, now, declined, event)
            .await
    }
}
