mod delivery;
mod store;

use crate::{
    App, Connection, Context, Error, Result,
    ids::{ChatId, EventId, MessageId, ThreadId},
    inbox::{GroupMessage, Verdict, Work, group_is_fresh, operation},
    platform::{Outbound, SendKey},
};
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
    ) -> BoxFuture<'a, Result<Option<String>>>;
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

const TURNS_PER_HOUR: u32 = 20;
const HOUR: i64 = 3_600_000;

#[derive(Clone, Copy)]
enum Refusal {
    OwnerRequired,
    HourlyLimit,
    Model,
    Paused,
    TooLong,
}

impl Refusal {
    fn text(self) -> &'static str {
        match self {
            Self::OwnerRequired => "My owner needs to allow this group in Sigo.",
            Self::HourlyLimit => "This group has reached its hourly limit. Try again later.",
            Self::Model => "I cannot answer here with my current model.",
            Self::Paused => "This Bot is paused.",
            Self::TooLong => "This message is too long. Send it in shorter parts.",
        }
    }
}

impl Group {
    fn said_within_the_hour(at: Option<i64>, now: i64) -> bool {
        at.is_some_and(|at| at > now.saturating_sub(HOUR))
    }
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
        Ok(
            if group.state == State::Pending && group.question.is_none() {
                Verdict::work(Work::AskOwner { group: group.id })
            } else {
                Verdict::Receipt
            },
        )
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

    /// Only an allowed group has its messages kept. Another one is told once whom to ask.
    pub(super) async fn admit_group(
        &self,
        connection: &Connection,
        message: GroupMessage,
        now: i64,
    ) -> Result<Verdict> {
        let mut group =
            if let Some(group) = self.store.group(&connection.id, &message.chat, now).await? {
                group
            } else {
                let name = group_name(connection.app, message.name.as_deref());
                self.store
                    .join(&connection.id, &message.chat, name, State::Blocked, now)
                    .await?
            };
        if let Some(name) = message.name.as_deref() {
            let name = group_name(connection.app, Some(name));
            if name != group.name {
                self.store.rename(&group.id, &name).await?;
                self.host.changed();
            }
        }
        self.refresh_admission(&connection.bot, &mut group).await?;
        Ok(if group.state == State::Allowed {
            Verdict::work(Work::Group {
                group: group.id,
                message,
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
        if let Some(group) = self.store.group_by_id(group, now).await?
            && group.state == State::Pending
            && group.question.is_none()
        {
            let card = self
                .host
                .ask(GroupRequest {
                    bot: &connection.bot,
                    app: connection.app,
                    group: &group.id,
                    name: &group.name,
                })
                .await?;
            if !self.store.question(&group.id, card.clone()).await? {
                self.host
                    .cancel_question(&connection.bot, &card, now)
                    .await?;
            }
        }
        self.store.finish(&connection.id, event).await?;
        self.host.changed();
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
        match self.store.group_by_id(group, now).await? {
            Some(group) if fresh && group.state != State::Allowed && !group.warned => {
                let refusal = Refusal::OwnerRequired;
                self.refuse(connection, event, &group, place, refusal, now)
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
        message: &GroupMessage,
        now: i64,
    ) -> Result<()> {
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
                    .accept_group(&connection.id, event, &turn, pending)
                    .await;
            }
            self.store.abandon(&connection.id, event).await?;
            opened = Some(pending.thread);
        }
        // The owner may have removed the group since the message was stored.
        let group = match self.store.group_by_id(group, now).await? {
            Some(group)
                if group.state == State::Allowed && group_is_fresh(message.sent_at_ms, now) =>
            {
                group
            }
            _ => return self.store.finish(&connection.id, event).await,
        };
        let refusal = if group.turns >= TURNS_PER_HOUR {
            (!Group::said_within_the_hour(group.limited_at, now)).then_some(Refusal::HourlyLimit)
        } else {
            match self
                .start_group_turn(connection, &group, opened, message, event, now)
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
        let Some(refusal) = refusal else {
            return self
                .store
                .finish_refusal(&connection.id, event, &group.id, None, now)
                .await;
        };
        let place = (&message.chat, message.thread.as_ref(), &message.message);
        self.refuse(connection, event, &group, place, refusal, now)
            .await
    }

    /// Says why there is no answer, at most once.
    async fn refuse(
        &self,
        connection: &Connection,
        event: &EventId,
        group: &Group,
        (chat, thread, message): Place<'_>,
        refusal: Refusal,
        now: i64,
    ) -> Result<()> {
        self.store
            .finish_refusal(&connection.id, event, &group.id, Some(refusal), now)
            .await?;
        self.host.changed();
        let part = connection.platform.plain(refusal.text());
        let sent = self
            .group_send(
                connection,
                Outbound {
                    chat,
                    thread,
                    reply: Some(message),
                    part: &part,
                    key: &SendKey::line(event),
                },
            )
            .await;
        match sent {
            Err(error @ (Error::Rejected | Error::Missing | Error::Storage)) => Err(error),
            _ => Ok(()),
        }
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
        message: &GroupMessage,
        event: &EventId,
        now: i64,
    ) -> Result<()> {
        if group.model_blocked && !self.host.isolated(&connection.bot).await {
            return Err(Error::ModelNotIsolated);
        }
        let known = match opened {
            Some(thread) => Some(thread),
            None => self.store.thread(&group.id, message).await?,
        };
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
        let speaker =
            label(&message.speaker).unwrap_or_else(|| format!("{} member", connection.app.label()));
        #[cfg(feature = "test-support")]
        connection
            .pause(crate::test_support::Boundary::BeforeTurn)
            .await;
        let turn = self
            .host
            .send_group(GroupTurn {
                bot: &connection.bot,
                conversation: &thread,
                operation,
                speaker: &speaker,
                text: &message.prompt(),
            })
            .await?;
        #[cfg(feature = "test-support")]
        connection
            .pause(crate::test_support::Boundary::BotCommitted)
            .await;
        self.store
            .accept_group(&connection.id, event, &turn, pending)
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
            self.host.cancel_question(bot, card, now).await?;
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
