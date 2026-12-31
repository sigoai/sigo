//! A stored group message on its way to the Bot: first its conversation, then its files, then its
//! turn. The lock of the groups is held for the first and the last, and never while files arrive.

use sigo_types::{error::ErrorKind, id::ConversationId};

use super::{
    Asked, FILES_PER_HOUR, Group, Refusal, TURNS_PER_HOUR,
    store::{Inflight, State},
};
use crate::{
    Attached, Connection, Context, Error, GroupTurn, Result, SkipReason,
    ids::{EventId, PersonId},
    inbox::{Brought, Reader, group_is_fresh, operation},
    platform::{Outbound, SendKey},
};

/// How often a line beside a turn is tried, when only the moment is wrong.
const LINE_TRIES: usize = 3;

/// A message whose turn can begin once its files are there. Its event names the thread until then.
struct Opened {
    thread: ConversationId,
    /// Nothing of what was said before is in the conversation.
    begins: bool,
    pending: Inflight,
}

/// What an earlier try left of a message.
pub(crate) enum Before {
    Nothing,
    /// Its conversation is there, and the turn is not.
    Opened(ConversationId),
    Begun,
}

impl Context {
    /// Gives a message to the Bot. The lock of the groups is not held while its files arrive, so that
    /// no other group waits for them.
    pub(crate) async fn answer_group(
        &self,
        connection: &Connection,
        group: &str,
        asked: Asked<'_>,
        now: i64,
    ) -> Result<()> {
        let Asked { event, message, .. } = asked;
        let Some(opened) = self.open_turn(connection, group, asked, now).await? else {
            return Ok(());
        };
        // In a thread Lark names its first message as the quoted one of every other. The Bot knows
        // that one, unless the conversation begins now. Any other was quoted on purpose.
        let quotes = message.quotes.as_ref().filter(|quotes| {
            let top = message.thread.as_ref().map(AsRef::as_ref);
            opened.begins || top != Some(quotes.as_ref())
        });
        let brought = Brought {
            chat: &message.chat,
            own: &message.files,
            forwarded: message.forwarded,
            quoted: &message.quoted_files,
            quotes,
        };
        let operation = operation(connection, event)?;
        let attached = self
            .fetch(connection, Some(&opened.thread), &operation, brought)
            .await?;
        let asked_for = attached.asked_for();
        if asked_for > 0 {
            self.store.count_files(group, event, asked_for, now).await?;
        }
        let missing = attached
            .missing(connection.app, Reader::Group)
            .filter(|_| asked.mentioned);
        let has_turn = !message.text.trim().is_empty() || !attached.kept.is_empty();
        if has_turn {
            self.begin_turn(connection, group, opened, asked, attached, now)
                .await?;
            return match missing {
                Some(missing) => self.tell_group(connection, group, asked, &missing).await,
                None => Ok(()),
            };
        }
        if missing.is_some() {
            let said = message.speaker.as_deref();
            let speaker = self
                .speaker(connection, &message.chat, asked.from, said)
                .await;
            let thread = Some(&opened.thread);
            self.show_in_sigo(connection, thread, &operation, Some(&speaker), attached)
                .await;
        }
        self.end_without_turn(connection, group, asked, missing, now)
            .await
    }

    /// How far this message came before. A turn that it has is recorded then.
    pub(crate) async fn find_group_turn(
        &self,
        connection: &Connection,
        event: &EventId,
        from: &PersonId,
    ) -> Result<Before> {
        let Some(pending) = self.store.inflight(&connection.id, event).await? else {
            return Ok(Before::Nothing);
        };
        let operation = operation(connection, event)?;
        let begun = self
            .host
            .recover_turn(&connection.bot, Some(&pending.thread), &operation)
            .await?;
        let Some(turn) = begun else {
            return Ok(Before::Opened(pending.thread));
        };
        self.store
            .accept_group(&connection.id, event, &turn, from, pending)
            .await?;
        Ok(Before::Begun)
    }

    /// Finds or opens the conversation of a message that is to have a turn. `None` when it is dealt
    /// with: it has its turn already, it gets none, or somebody is told why.
    async fn open_turn(
        &self,
        connection: &Connection,
        group: &str,
        asked: Asked<'_>,
        now: i64,
    ) -> Result<Option<Opened>> {
        let Asked {
            event,
            message,
            from,
            ..
        } = asked;
        let _guard = self.groups.lock().await;
        // A turn that began before a crash is found again, however old its message is by now.
        let known = match self.find_group_turn(connection, event, from).await? {
            Before::Begun => return Ok(None),
            Before::Opened(thread) => Some(thread),
            Before::Nothing => None,
        };
        // The owner may have removed the group since the message was stored.
        let mut group = match self.store.group_by_id(group, now).await? {
            Some(group)
                if group.state == State::Allowed && group_is_fresh(message.sent_at_ms, now) =>
            {
                group
            }
            _ => {
                self.finish_with(connection, asked, None).await?;
                return Ok(None);
            }
        };
        self.learn_name(connection, &mut group).await?;
        if group.turns >= TURNS_PER_HOUR || message.brings_files() && group.files >= FILES_PER_HOUR
        {
            let refusal = (!Group::said_within_the_hour(group.limited_at, now))
                .then_some(Refusal::HourlyLimit);
            self.turn_away(connection, &group, asked, refusal, now)
                .await?;
            return Ok(None);
        }
        if !message.has_something() {
            let line = SkipReason::NotAccepted.line(connection.app, Reader::Group);
            let line = asked.mentioned.then_some(line);
            self.finish_with(connection, asked, line).await?;
            return Ok(None);
        }
        match self
            .open_conversation(connection, &group, known, asked, now)
            .await
        {
            Err(error) => {
                self.no_turn(connection, &group, asked, error, now).await?;
                Ok(None)
            }
            opened => opened,
        }
    }

    /// Sends the message to the Bot, unless the owner removed the group while its files arrived.
    async fn begin_turn(
        &self,
        connection: &Connection,
        group: &str,
        opened: Opened,
        asked: Asked<'_>,
        attached: Attached,
        now: i64,
    ) -> Result<()> {
        let _guard = self.groups.lock().await;
        let Some(group) = self.allowed(group, now).await? else {
            return self.finish_with(connection, asked, None).await;
        };
        let started = self
            .start_group_turn(connection, &group, opened, asked, attached)
            .await;
        match started {
            Err(error) => self.no_turn(connection, &group, asked, error, now).await,
            Ok(()) => Ok(()),
        }
    }

    /// Nothing of the message arrived, and it had no words that a turn could answer.
    async fn end_without_turn(
        &self,
        connection: &Connection,
        group: &str,
        asked: Asked<'_>,
        missing: Option<String>,
        now: i64,
    ) -> Result<()> {
        let _guard = self.groups.lock().await;
        let allowed = self.allowed(group, now).await?.is_some();
        self.finish_with(connection, asked, missing.filter(|_| allowed))
            .await
    }

    async fn allowed(&self, group: &str, now: i64) -> Result<Option<Group>> {
        let group = self.store.group_by_id(group, now).await?;
        Ok(group.filter(|group| group.state == State::Allowed))
    }

    /// The event starts no turn. A line about it is tried until it is out.
    async fn finish_with(
        &self,
        connection: &Connection,
        asked: Asked<'_>,
        line: Option<String>,
    ) -> Result<()> {
        if let Some(line) = line {
            self.say_under(connection, asked, &line).await?;
        }
        self.store.abandon(&connection.id, asked.event).await?;
        self.store.finish(&connection.id, asked.event).await
    }

    async fn say_under(
        &self,
        connection: &Connection,
        Asked { event, message, .. }: Asked<'_>,
        line: &str,
    ) -> Result<()> {
        let line = Outbound {
            chat: &message.chat,
            thread: message.thread.as_ref(),
            reply: Some(&message.message),
            part: &connection.platform.plain(line),
            key: &SendKey::line(event),
        };
        self.group_send(connection, line).await.map(|_sent| ())
    }

    /// Says a line beside a turn that began. The turn is the answer, so this is given up when the
    /// group cannot be reached now.
    async fn tell_group(
        &self,
        connection: &Connection,
        group: &str,
        asked: Asked<'_>,
        line: &str,
    ) -> Result<()> {
        for _ in 0..LINE_TRIES {
            let sent = {
                let _guard = self.groups.lock().await;
                if self.allowed(group, self.clock.now().0).await?.is_none() {
                    return Ok(());
                }
                self.say_under(connection, asked, line).await
            };
            match sent {
                // Something else is on its way, or the chat app wants a pause.
                Err(Error::RateLimited(wait)) => tokio::time::sleep(wait).await,
                Err(error @ (Error::Rejected | Error::Missing)) => return Err(error),
                _ => return Ok(()),
            }
        }
        Ok(())
    }

    /// What a message gets instead of a turn. An error that passes leaves it stored.
    async fn no_turn(
        &self,
        connection: &Connection,
        group: &Group,
        asked: Asked<'_>,
        error: Error,
        now: i64,
    ) -> Result<()> {
        let refusal = match error {
            Error::ModelNotIsolated => (!group.model_blocked).then_some(Refusal::Model),
            Error::Paused => {
                (!Group::said_within_the_hour(group.paused_at, now)).then_some(Refusal::Paused)
            }
            // The Bot will never take it, so trying again would hold up the group.
            Error::Bot(ErrorKind::InvalidArgument) => Some(Refusal::TooLong),
            error => return Err(error),
        };
        self.turn_away(connection, group, asked, refusal, now).await
    }

    async fn turn_away(
        &self,
        connection: &Connection,
        group: &Group,
        asked: Asked<'_>,
        refusal: Option<Refusal>,
        now: i64,
    ) -> Result<()> {
        // Nobody may have asked the Bot anything, so it does not say why it is silent.
        let Some(refusal) = refusal.filter(|_| asked.mentioned) else {
            return self.finish_with(connection, asked, None).await;
        };
        let message = asked.message;
        let place = (&message.chat, message.thread.as_ref(), &message.message);
        self.refuse(connection, asked.event, &group.id, place, refusal, now)
            .await
    }

    /// `None` when the Bot left the group in the meantime.
    async fn open_conversation(
        &self,
        connection: &Connection,
        group: &Group,
        known: Option<ConversationId>,
        Asked { event, message, .. }: Asked<'_>,
        now: i64,
    ) -> Result<Option<Opened>> {
        if group.model_blocked && !self.host.isolated(&connection.bot).await {
            return Err(Error::ModelNotIsolated);
        }
        // A turn that never began may have been the first one.
        let resumed = known.is_some();
        let known = match known {
            Some(thread) => Some(thread),
            None => self.store.thread(&group.id, message).await?,
        };
        let begins = resumed || known.is_none();
        if known.is_none() || !message.files.is_empty() || !message.quoted_files.is_empty() {
            // Nothing is asked for that the Bot would not take.
            self.host.can_open(&connection.bot).await?;
        }
        let _recording = connection.sending.read().await;
        let pending = if let Some(thread) = known {
            self.store
                .reserve(&connection.id, thread, event, message, now)
                .await?
        } else {
            let host = std::sync::Arc::clone(&self.host);
            let opened = self
                .store
                .open_thread(connection, group, event, message, now, host)
                .await?;
            let Some(pending) = opened else {
                self.store.finish(&connection.id, event).await?;
                return Ok(None);
            };
            #[cfg(feature = "test-support")]
            connection
                .pause(crate::test_support::Boundary::Opened)
                .await;
            self.host.thread_opened().await;
            pending
        };
        Ok(Some(Opened {
            thread: pending.thread.clone(),
            begins,
            pending,
        }))
    }

    async fn start_group_turn(
        &self,
        connection: &Connection,
        group: &Group,
        opened: Opened,
        asked: Asked<'_>,
        attached: Attached,
    ) -> Result<()> {
        let Asked {
            event,
            message,
            from,
            mentioned,
        } = asked;
        #[cfg(feature = "test-support")]
        connection
            .pause(crate::test_support::Boundary::BeforeTurn)
            .await;
        let chat = &message.chat;
        let said = message.speaker.as_deref();
        let speaker = self.speaker(connection, chat, from, said).await;
        let text = self.prompt(connection, message, opened.begins).await;
        let heard = self.overheard.take(&group.id, message.thread.as_ref());
        let overheard = self.overheard(connection, chat, &heard).await;
        let _taking = connection.sending.read().await;
        let sent = self
            .host
            .send_group(GroupTurn {
                bot: &connection.bot,
                conversation: &opened.thread,
                operation: operation(connection, event)?,
                speaker: &speaker,
                text: &text,
                mentioned,
                overheard: &overheard,
                attached,
            })
            .await;
        let turn = match sent {
            Ok(turn) => turn,
            Err(error) => {
                self.overheard.put_back(heard);
                return Err(error);
            }
        };
        #[cfg(feature = "test-support")]
        connection
            .pause(crate::test_support::Boundary::BotCommitted)
            .await;
        self.store
            .accept_group(&connection.id, event, &turn, from, opened.pending)
            .await?;
        if group.model_blocked {
            self.host.changed();
        }
        Ok(())
    }
}
