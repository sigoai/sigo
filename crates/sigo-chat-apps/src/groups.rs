mod delivery;
mod overheard;
mod store;

pub(crate) use delivery::{Held, UNFINISHED};
pub(crate) use overheard::Buffer;
pub use overheard::Overheard;
use overheard::{Line, Taken};

use crate::{
    App, Connection, Context, Error, Result,
    ids::{ChatId, EventId, MessageId, PersonId, ThreadId},
    inbox::{Addressee, GroupMessage, Verdict, Work, group_is_fresh, operation, quote},
    platform::{Outbound, SendKey},
};
use serde::{Deserialize, Serialize};
use sigo_types::{
    BoxFuture,
    error::ErrorKind,
    id::{BotId, ConversationId, DecisionCardId, OperationId, TurnId},
};
use store::{Group, State};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GroupAccess {
    AnswerOnly,
    Read,
}

pub(super) struct AllowedGroup {
    pub id: String,
    pub name: String,
    pub access: GroupAccess,
    pub change_model: bool,
}

pub enum Admission {
    Pending,
    Granted,
    Declined,
}

/// Why the owner no longer has to say whether the Bot may answer in a group.
#[derive(Clone, Copy)]
pub enum Withdrawn {
    /// The Bot is not in the group any more, or not allowed to be.
    Left,
    /// The owner added the Bot to it.
    AddedByOwner,
}

pub struct GroupRequest<'a> {
    pub bot: &'a BotId,
    pub app: App,
    pub group: &'a str,
    pub name: &'a str,
}

pub struct GroupTurn<'a> {
    pub bot: &'a BotId,
    pub conversation: &'a ConversationId,
    pub operation: OperationId,
    pub speaker: &'a str,
    pub text: &'a str,
    /// Whether the message was surely for the Bot. The turn of any other one may end in silence.
    pub mentioned: bool,
    /// What was written in the thread since its last turn. It must never be saved.
    pub overheard: &'a [Overheard],
}

/// How far the reply to a group is.
pub enum GroupReply {
    /// The turn may still end without a word, so nothing may show in the group.
    Undecided,
    /// The turn is at work and known to reply.
    Replying,
    Replied(String),
    /// The turn is over and has nothing to say.
    Silent,
    /// Somebody stopped the turn. Nothing follows.
    Stopped,
    /// The turn is over without the reply that it owed.
    Unfinished,
}

pub struct Proposal {
    pub id: String,
    pub turn: TurnId,
    pub text: String,
}

pub trait GroupHost {
    fn watch_proposals(&self) -> Option<tokio::sync::watch::Receiver<()>>;
    fn ask<'a>(&'a self, request: GroupRequest<'a>) -> BoxFuture<'a, Result<DecisionCardId>>;
    fn admission<'a>(
        &'a self,
        bot: &'a BotId,
        card: &'a DecisionCardId,
    ) -> BoxFuture<'a, Result<Admission>>;
    fn cancel_question<'a>(
        &'a self,
        bot: &'a BotId,
        card: &'a DecisionCardId,
        because: Withdrawn,
        now: i64,
    ) -> BoxFuture<'a, Result<()>>;
    fn recover_turn<'a>(
        &'a self,
        bot: &'a BotId,
        thread: &'a ConversationId,
        op: &'a OperationId,
    ) -> BoxFuture<'a, Result<Option<TurnId>>>;
    fn can_open<'a>(&'a self, bot: &'a BotId) -> BoxFuture<'a, Result<()>>;
    fn isolated<'a>(&'a self, bot: &'a BotId) -> BoxFuture<'a, bool>;
    fn open_thread<'a>(
        &'a self,
        bot: &'a BotId,
        app: App,
        title: &'a str,
        access: GroupAccess,
    ) -> BoxFuture<'a, Result<ConversationId>>;
    fn set_access(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot: &BotId,
        thread: &ConversationId,
        access: GroupAccess,
    ) -> Result<()>;
    fn end_thread<'a>(
        &'a self,
        bot: &'a BotId,
        thread: &'a ConversationId,
    ) -> BoxFuture<'a, Result<()>>;
    fn send_group<'a>(&'a self, turn: GroupTurn<'a>) -> BoxFuture<'a, Result<TurnId>>;
    fn group_reply<'a>(
        &'a self,
        bot: &'a BotId,
        thread: &'a ConversationId,
        turn: &'a TurnId,
    ) -> BoxFuture<'a, Result<GroupReply>>;
    fn proposals<'a>(
        &'a self,
        bot: &'a BotId,
        thread: &'a ConversationId,
    ) -> BoxFuture<'a, Result<Vec<Proposal>>>;
    fn confirm_proposal<'a>(
        &'a self,
        bot: &'a BotId,
        thread: &'a ConversationId,
        id: &'a str,
    ) -> BoxFuture<'a, Result<()>>;
}

/// Turns that end in silence count too.
const TURNS_PER_HOUR: u32 = 60;
const HOUR: i64 = 3_600_000;

/// Why somebody who spoke to the Bot in a group gets no answer. It is saved until it was said.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Refusal {
    OwnerRequired,
    HourlyLimit,
    Model,
    Paused,
    TooLong,
}

impl Refusal {
    fn text(self) -> &'static str {
        match self {
            Self::OwnerRequired => {
                "My owner has to allow this group in Sigo before I can answer here."
            }
            Self::HourlyLimit => "This group has reached its hourly limit. Try again later.",
            Self::Model => "I cannot answer here with my current model.",
            Self::Paused => "This Bot is paused.",
            Self::TooLong => "This message is too long. Send it in shorter parts.",
        }
    }
}

impl Group {
    /// Whether the owner still has to be asked, or was asked and no longer has to answer.
    fn has_question_to_settle(&self) -> bool {
        match self.state {
            State::Pending => self.question.is_none(),
            State::Allowed => self.question.is_some(),
            State::Blocked => false,
        }
    }

    fn said_within_the_hour(at: Option<i64>, now: i64) -> bool {
        at.is_some_and(|at| at > now.saturating_sub(HOUR))
    }
}

/// A stored message that the Bot is to answer.
#[derive(Clone, Copy)]
pub(crate) struct Asked<'a> {
    pub message: &'a GroupMessage,
    pub from: Option<&'a PersonId>,
    /// Whether it was surely for the Bot.
    pub mentioned: bool,
}

/// Where a message was written, and the message itself.
pub(crate) type Place<'a> = (&'a ChatId, Option<&'a ThreadId>, &'a MessageId);

/// A name that somebody else chose, made fit to show.
fn label(value: &str) -> Option<String> {
    let label = value
        .trim()
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '\u{2066}'..='\u{2069}'))
        .take(80)
        .collect::<String>();
    (!label.trim().is_empty()).then_some(label)
}

fn group_name(app: App, name: Option<&str>) -> String {
    name.and_then(label)
        .unwrap_or_else(|| format!("{} group", app.label()))
}

/// What happens before an event is confirmed to the chat app. Nothing here waits for the lock of the
/// groups, because it is held while a turn starts and while a message is sent. Each change is one
/// guarded statement instead.
impl Context {
    pub(super) async fn join_group(
        &self,
        connection: &Connection,
        chat: &ChatId,
        name: Option<&str>,
        by_owner: bool,
        now: i64,
    ) -> Result<Verdict> {
        let state = if by_owner {
            State::Allowed
        } else {
            State::Pending
        };
        let name = group_name(connection.app, name);
        let group = self
            .store
            .join(&connection.id, chat, name, state, now)
            .await?;
        self.host.changed();
        Ok(if group.has_question_to_settle() {
            Verdict::work(Work::AskOwner { group: group.id })
        } else {
            Verdict::Receipt
        })
    }

    /// The chat app gave a group another id. Its access, threads and queued replies stay.
    pub(super) async fn readdress_group(
        &self,
        connection: &Connection,
        from: &ChatId,
        to: &ChatId,
    ) -> Result<()> {
        self.store.readdress_group(&connection.id, from, to).await
    }

    /// Only what is for the Bot is kept, and only in an allowed group. Another group is told once whom
    /// to ask. Nobody may have said that the Bot is in it, so its first mention asks the owner too.
    pub(super) async fn admit_group(
        &self,
        connection: &Connection,
        from: &PersonId,
        to: Addressee,
        message: GroupMessage,
        now: i64,
    ) -> Result<Verdict> {
        if to != Addressee::Bot {
            return self.follow_thread(connection, from, to, message).await;
        }
        let mut group =
            if let Some(group) = self.store.group(&connection.id, &message.chat, now).await? {
                group
            } else {
                let name = group_name(connection.app, message.name.as_deref());
                self.store
                    .join(&connection.id, &message.chat, name, State::Pending, now)
                    .await?
            };
        if let Some(name) = message.name.as_deref() {
            self.rename_group(connection, &mut group, name).await?;
        }
        self.refresh_admission(&connection.bot, &mut group).await?;
        Ok(if group.state == State::Allowed {
            // Saved before the message is, so that what follows it at once is admitted too.
            if let Some(thread) = &message.thread {
                self.store.take_part(&group.id, thread, from).await?;
            }
            Verdict::work(Work::Group {
                group: group.id,
                message,
                from: Some(from.clone()),
                mentioned: true,
            })
        } else if group.warned {
            Verdict::Receipt
        } else {
            Verdict::work(Work::NotAllowed {
                group: group.id,
                chat: message.chat,
                thread: message.thread,
                message: message.message,
                sent_at_ms: message.sent_at_ms,
            })
        })
    }

    /// A message that does not mention the Bot. Whoever has mentioned it in this thread may go on
    /// there. The rest of the thread is remembered for the next turn, and everything else is dropped.
    async fn follow_thread(
        &self,
        connection: &Connection,
        from: &PersonId,
        to: Addressee,
        message: GroupMessage,
    ) -> Result<Verdict> {
        let Some(thread) = &message.thread else {
            return Ok(Verdict::Nothing);
        };
        let Some(joined) = self
            .store
            .joined_thread(&connection.id, &message.chat, thread, from)
            .await?
        else {
            return Ok(Verdict::Nothing);
        };
        if joined.takes_part && to == Addressee::Nobody {
            return Ok(Verdict::work(Work::Group {
                group: joined.group,
                message,
                from: Some(from.clone()),
                mentioned: false,
            }));
        }
        let line = Line {
            from: from.clone(),
            text: message.prompt(),
            id: message.message,
            speaker: message.speaker,
        };
        self.overheard.hear(joined.group, thread.clone(), line);
        Ok(Verdict::Nothing)
    }

    async fn rename_group(
        &self,
        connection: &Connection,
        group: &mut Group,
        name: &str,
    ) -> Result<()> {
        let name = group_name(connection.app, Some(name));
        if name != group.name {
            self.store.rename(&group.id, &name).await?;
            group.name = name;
            self.host.changed();
        }
        Ok(())
    }
}

/// What the chat app has to be asked for, because its messages do not say it.
impl Context {
    async fn learn_name(&self, connection: &Connection, group: &mut Group) -> Result<()> {
        match connection.platform.group_name(&group.chat).await {
            Some(name) => self.rename_group(connection, group, &name).await,
            None => Ok(()),
        }
    }

    async fn speaker(
        &self,
        connection: &Connection,
        chat: &ChatId,
        from: Option<&PersonId>,
        said: Option<&str>,
    ) -> String {
        if let Some(name) = said.and_then(label) {
            return name;
        }
        let known = match from {
            Some(person) => connection.platform.person_name(chat, person).await,
            None => None,
        };
        known
            .as_deref()
            .and_then(label)
            .unwrap_or_else(|| format!("{} member", connection.app.label()))
    }

    async fn overheard(
        &self,
        connection: &Connection,
        chat: &ChatId,
        taken: &Taken,
    ) -> Vec<Overheard> {
        let mut heard = Vec::new();
        for line in taken.lines() {
            let said = line.speaker.as_deref();
            heard.push(Overheard {
                speaker: self.speaker(connection, chat, Some(&line.from), said).await,
                text: line.text.clone(),
            });
        }
        heard
    }

    /// The words of a message for the model. A conversation that begins has nothing of what was
    /// said before, so the message that it answers goes along.
    async fn prompt(
        &self,
        connection: &Connection,
        message: &GroupMessage,
        begins: bool,
    ) -> String {
        let mut prompt = message.prompt();
        if begins
            && let Some(quotes) = &message.quotes
            && let Some(words) = connection.platform.words_of(&message.chat, quotes).await
        {
            quote(&mut prompt, &words);
        }
        prompt
    }
}

/// What the stored events of a group ask for, under the lock of the groups.
impl Context {
    pub(super) async fn ask_owner(
        &self,
        connection: &Connection,
        event: &EventId,
        group: &str,
        now: i64,
    ) -> Result<()> {
        let _guard = self.groups.lock().await;
        if let Some(mut group) = self.store.group_by_id(group, now).await? {
            self.settle_question(connection, &mut group, now).await?;
        }
        self.store.finish(&connection.id, event).await?;
        self.host.changed();
        Ok(())
    }

    /// Asks the owner about a group that waits for them, or takes back what is no longer a question.
    async fn settle_question(
        &self,
        connection: &Connection,
        group: &mut Group,
        now: i64,
    ) -> Result<()> {
        if !group.has_question_to_settle() {
            return Ok(());
        }
        let bot = &connection.bot;
        if let Some(card) = &group.question {
            let because = Withdrawn::AddedByOwner;
            self.host.cancel_question(bot, card, because, now).await?;
            return self.store.forget_question(&group.id).await;
        }
        self.learn_name(connection, group).await?;
        let card = self
            .host
            .ask(GroupRequest {
                bot,
                app: connection.app,
                group: &group.id,
                name: &group.name,
            })
            .await?;
        if !self.store.question(&group.id, card.clone()).await? {
            let now_allowed = self.store.group_by_id(&group.id, now).await?;
            let because = match now_allowed.map(|group| group.state) {
                Some(State::Allowed) => Withdrawn::AddedByOwner,
                _ => Withdrawn::Left,
            };
            self.host.cancel_question(bot, &card, because, now).await?;
        }
        Ok(())
    }

    pub(super) async fn answer_not_allowed(
        &self,
        connection: &Connection,
        event: &EventId,
        group: &str,
        place: Place<'_>,
        fresh: bool,
        now: i64,
    ) -> Result<()> {
        let _guard = self.groups.lock().await;
        let mut group = self.store.group_by_id(group, now).await?;
        if let Some(group) = &mut group {
            self.settle_question(connection, group, now).await?;
        }
        match group {
            Some(group) if fresh && group.state != State::Allowed && !group.warned => {
                let because = Refusal::OwnerRequired;
                self.refuse(connection, event, &group.id, place, because, now)
                    .await
            }
            _ => self.store.finish(&connection.id, event).await,
        }
    }

    pub(super) async fn answer_group(
        &self,
        connection: &Connection,
        event: &EventId,
        group: &str,
        asked: Asked<'_>,
        now: i64,
    ) -> Result<()> {
        let Asked {
            message,
            from,
            mentioned,
        } = asked;
        let _guard = self.groups.lock().await;
        // A turn that began before a crash is found again, however old its message is by now.
        let mut opened = None;
        if let Some(pending) = self.store.inflight(&connection.id, event).await? {
            let op = operation(connection, event)?;
            if let Some(turn) = self
                .host
                .recover_turn(&connection.bot, &pending.thread, &op)
                .await?
            {
                return self
                    .store
                    .accept_group(&connection.id, event, &turn, from, pending)
                    .await;
            }
            self.store.abandon(&connection.id, event).await?;
            opened = Some(pending.thread);
        }
        // The owner may have removed the group since the message was stored.
        let mut group = match self.store.group_by_id(group, now).await? {
            Some(group)
                if group.state == State::Allowed && group_is_fresh(message.sent_at_ms, now) =>
            {
                group
            }
            _ => return self.store.finish(&connection.id, event).await,
        };
        self.learn_name(connection, &mut group).await?;
        let refusal = if group.turns >= TURNS_PER_HOUR {
            (!Group::said_within_the_hour(group.limited_at, now)).then_some(Refusal::HourlyLimit)
        } else {
            match self
                .start_group_turn(connection, &group, opened, asked, event, now)
                .await
            {
                Ok(()) => return Ok(()),
                Err(Error::ModelNotIsolated) => (!group.model_blocked).then_some(Refusal::Model),
                Err(Error::Paused) => {
                    (!Group::said_within_the_hour(group.paused_at, now)).then_some(Refusal::Paused)
                }
                // The Bot will never take it, so trying again would hold up the group.
                Err(Error::Bot(ErrorKind::InvalidArgument)) => Some(Refusal::TooLong),
                Err(error) => return Err(error),
            }
        };
        // Nobody may have asked the Bot anything, so it does not say why it is silent.
        let Some(refusal) = refusal.filter(|_| mentioned) else {
            self.store.abandon(&connection.id, event).await?;
            return self.store.finish(&connection.id, event).await;
        };
        let place = (&message.chat, message.thread.as_ref(), &message.message);
        self.refuse(connection, event, &group.id, place, refusal, now)
            .await
    }

    /// Leaves the event with only its reason to say, which [`Self::explain`] then does.
    async fn refuse(
        &self,
        connection: &Connection,
        event: &EventId,
        group: &str,
        (chat, thread, message): Place<'_>,
        because: Refusal,
        now: i64,
    ) -> Result<()> {
        let line = Work::NoAnswer {
            group: group.to_owned(),
            chat: chat.clone(),
            thread: thread.cloned(),
            message: message.clone(),
            because,
        };
        self.store
            .refuse(&connection.id, event, group, because, line, now)
            .await?;
        self.host.changed();
        connection.stored.notify_one();
        Ok(())
    }

    /// Says why there is no answer, unless that is no longer so.
    pub(super) async fn explain(
        &self,
        connection: &Connection,
        event: &EventId,
        group: &str,
        (chat, thread, message): Place<'_>,
        because: Refusal,
        now: i64,
    ) -> Result<()> {
        let _guard = self.groups.lock().await;
        let group = self.store.group_by_id(group, now).await?;
        let holds = group.is_some_and(|group| {
            (group.state == State::Allowed) != (because == Refusal::OwnerRequired)
        });
        if holds {
            let part = connection.platform.plain(because.text());
            let line = Outbound {
                chat,
                thread,
                reply: Some(message),
                part: &part,
                key: &SendKey::line(event),
            };
            let _sent = self.group_send(connection, line).await?;
        }
        self.store.finish(&connection.id, event).await
    }

    async fn refresh_admission(&self, bot: &BotId, group: &mut Group) -> Result<()> {
        if group.state == State::Pending
            && let Some(card) = &group.question
        {
            let state = match self.host.admission(bot, card).await? {
                Admission::Pending => return Ok(()),
                Admission::Granted => State::Allowed,
                Admission::Declined => State::Blocked,
            };
            self.store.admit(&group.id, state).await?;
            group.state = state;
            self.host.changed();
        }
        Ok(())
    }

    async fn start_group_turn(
        &self,
        connection: &Connection,
        group: &Group,
        opened: Option<ConversationId>,
        Asked {
            message,
            from,
            mentioned,
        }: Asked<'_>,
        event: &EventId,
        now: i64,
    ) -> Result<()> {
        if group.model_blocked && !self.host.isolated(&connection.bot).await {
            return Err(Error::ModelNotIsolated);
        }
        // A turn that never began may have been the first one.
        let resumed = opened.is_some();
        let known = match opened {
            Some(thread) => Some(thread),
            None => self.store.thread(&group.id, message).await?,
        };
        let begins = resumed || known.is_none();
        let thread = if let Some(thread) = known {
            thread
        } else {
            self.host.can_open(&connection.bot).await?;
            let thread = self
                .host
                .open_thread(&connection.bot, connection.app, &group.name, group.access)
                .await?;
            if !self
                .store
                .bind(&group.id, &thread, message.thread.as_ref())
                .await?
            {
                self.end_group(&connection.bot, &[thread], None, now)
                    .await?;
                return self.store.finish(&connection.id, event).await;
            }
            thread
        };
        let operation = operation(connection, event)?;
        let pending = self
            .store
            .reserve(&connection.id, &thread, event, message, now)
            .await?;
        #[cfg(feature = "test-support")]
        connection
            .pause(crate::test_support::Boundary::BeforeTurn)
            .await;
        let chat = &message.chat;
        let said = message.speaker.as_deref();
        let speaker = self.speaker(connection, chat, from, said).await;
        let text = self.prompt(connection, message, begins).await;
        let heard = self.overheard.take(&group.id, message.thread.as_ref());
        let overheard = self.overheard(connection, chat, &heard).await;
        let sent = self
            .host
            .send_group(GroupTurn {
                bot: &connection.bot,
                conversation: &thread,
                operation,
                speaker: &speaker,
                text: &text,
                mentioned,
                overheard: &overheard,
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
            .accept_group(&connection.id, event, &turn, from, pending)
            .await?;
        if group.model_blocked {
            self.host.changed();
        }
        Ok(())
    }

    async fn revoke(&self, bot: &BotId, group: &str) -> Result<()> {
        let question = self.store.pending_question(group).await?;
        let threads = self.store.threads(group).await?;
        self.end_group(bot, &threads, question.as_ref(), self.clock.now().0)
            .await?;
        self.store.revoke(group).await?;
        self.overheard.forget_group(group);
        self.host.changed();
        Ok(())
    }

    /// Stops what the group had open in the Bot. It can be repeated.
    pub(super) async fn end_group(
        &self,
        bot: &BotId,
        threads: &[ConversationId],
        question: Option<&DecisionCardId>,
        now: i64,
    ) -> Result<()> {
        if let Some(card) = question {
            let because = Withdrawn::Left;
            self.host.cancel_question(bot, card, because, now).await?;
        }
        for thread in threads {
            match self.host.end_thread(bot, thread).await {
                Ok(()) | Err(Error::Bot(ErrorKind::NotFound)) => {}
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }
}

impl Context {
    pub(super) async fn allowed_groups(
        &self,
        account: &crate::Account,
    ) -> Result<Vec<AllowedGroup>> {
        let _guard = self.groups.lock().await;
        let mut allowed = Vec::new();
        for chat in self.store.chats(&account.id).await? {
            let Some(mut group) = self
                .store
                .group(&account.id, &chat, self.clock.now().0)
                .await?
            else {
                continue;
            };
            self.refresh_admission(&account.bot, &mut group).await?;
            if group.state == State::Allowed {
                allowed.push(AllowedGroup {
                    id: group.id,
                    name: group.name,
                    access: group.access,
                    change_model: group.model_blocked && !self.host.isolated(&account.bot).await,
                });
            }
        }
        Ok(allowed)
    }

    pub(super) async fn update_group(
        &self,
        account: String,
        id: String,
        access: Option<GroupAccess>,
    ) -> Result<()> {
        let _guard = self.groups.lock().await;
        let bot = self.store.group_bot(account, id.clone()).await?;
        let Some(access) = access else {
            return self.revoke(&bot, &id).await;
        };
        self.store
            .set_access(&id, bot, access, std::sync::Arc::clone(&self.host))
            .await?;
        self.host.changed();
        Ok(())
    }

    pub(super) async fn end_groups(&self, account: &str) -> Result<()> {
        let _guard = self.groups.lock().await;
        for chat in self.store.chats(account).await? {
            if let Some(group) = self.store.group(account, &chat, self.clock.now().0).await? {
                let bot = self
                    .store
                    .group_bot(account.to_owned(), group.id.clone())
                    .await?;
                self.revoke(&bot, &group.id).await?;
            }
        }
        Ok(())
    }
}
