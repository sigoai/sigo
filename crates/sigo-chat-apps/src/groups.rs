mod delivery;
mod store;

use crate::{
    App, Connection, Context, Error, Result,
    ids::{ChatId, EventId},
    inbox::{GroupMessage, operation},
    platform::Outbound,
};
use sigo_types::{
    BoxFuture,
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
}

impl Refusal {
    fn text(self) -> &'static str {
        match self {
            Self::OwnerRequired => "My owner needs to allow this group in Sigo.",
            Self::HourlyLimit => "This group has reached its hourly limit. Try again later.",
            Self::Model => "I cannot answer here with my current model.",
            Self::Paused => "This Bot is paused.",
        }
    }
}

#[derive(PartialEq, Debug)]
enum Action {
    Answer,
    Refuse,
    Limited,
    Ignore,
}

fn admit(group: &Group, now: i64) -> Action {
    if group.state != State::Allowed {
        return if group.warned {
            Action::Ignore
        } else {
            Action::Refuse
        };
    }
    if group.turns >= TURNS_PER_HOUR {
        return if group
            .limited_at
            .is_some_and(|at| at > now.saturating_sub(HOUR))
        {
            Action::Ignore
        } else {
            Action::Limited
        };
    }
    Action::Answer
}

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

impl Context {
    pub(super) async fn join_group(
        &self,
        connection: &Connection,
        event: EventId,
        chat: &ChatId,
        name: Option<&str>,
        by_owner: bool,
        now: i64,
    ) -> Result<()> {
        let _guard = self.groups.lock().await;
        if self
            .store
            .seen(connection.id.clone(), event.clone())
            .await?
        {
            return Ok(());
        }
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
        if group.state == State::Pending && group.question.is_none() {
            let card = self
                .host
                .ask(GroupRequest {
                    bot: &connection.bot,
                    app: connection.app,
                    group: &group.id,
                    name: &group.name,
                })
                .await?;
            self.store.question(&group.id, card).await?;
        }
        self.store.handled(connection.id.clone(), event).await?;
        self.host.changed();
        Ok(())
    }

    pub(super) async fn leave_group(
        &self,
        connection: &Connection,
        event: EventId,
        chat: &ChatId,
        now: i64,
    ) -> Result<()> {
        let _guard = self.groups.lock().await;
        if self
            .store
            .seen(connection.id.clone(), event.clone())
            .await?
        {
            return Ok(());
        }
        if let Some(group) = self.store.group(&connection.id, chat, now).await? {
            self.revoke(&connection.bot, &group.id).await?;
        }
        self.store.handled(connection.id.clone(), event).await?;
        self.host.changed();
        Ok(())
    }

    /// The chat app gave a group another id. Its access, threads and queued replies stay.
    pub(super) async fn readdress_group(
        &self,
        connection: &Connection,
        from: &ChatId,
        to: &ChatId,
    ) -> Result<()> {
        let _guard = self.groups.lock().await;
        self.store.readdress_group(&connection.id, from, to).await
    }

    pub(super) async fn accept_group(
        &self,
        connection: &Connection,
        event: EventId,
        message: GroupMessage,
        now: i64,
    ) -> Result<()> {
        let _guard = self.groups.lock().await;
        if self
            .store
            .seen(connection.id.clone(), event.clone())
            .await?
        {
            return Ok(());
        }
        // A turn that began before a crash is found again, however old its message is by now.
        if let Some(pending) = self.store.inflight(&connection.id, &event).await? {
            let op = operation(connection, &event)?;
            if let Some(turn) = self
                .host
                .recover_turn(&connection.bot, &pending.thread, &op)
                .await?
            {
                return self
                    .store
                    .accept_group(&connection.id, &event, &turn, pending)
                    .await;
            }
            self.store.abandon(&connection.id, &event).await?;
        }
        if !message.is_fresh(now) {
            return Ok(());
        }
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
                group.name = name;
                self.host.changed();
            }
        }
        self.refresh_admission(&connection.bot, &mut group).await?;
        let notice = match admit(&group, now) {
            Action::Ignore => None,
            Action::Refuse => Some(Refusal::OwnerRequired),
            Action::Limited => Some(Refusal::HourlyLimit),
            Action::Answer => match self
                .answer_group(connection, &group, &message, &event, now)
                .await
            {
                Ok(()) => return Ok(()),
                Err(Error::ModelNotIsolated) if group.model_blocked => None,
                Err(Error::ModelNotIsolated) => Some(Refusal::Model),
                Err(Error::Paused)
                    if group
                        .paused_at
                        .is_some_and(|at| at > now.saturating_sub(HOUR)) =>
                {
                    None
                }
                Err(Error::Paused) => Some(Refusal::Paused),
                Err(error) => return Err(error),
            },
        };
        self.store
            .finish_refusal(&connection.id, &event, &group.id, notice, now)
            .await?;
        let Some(notice) = notice else {
            return Ok(());
        };
        self.host.changed();
        let result = self
            .group_send(
                connection,
                Outbound {
                    chat: &message.chat,
                    thread: message.thread.as_ref(),
                    reply: Some(&message.message),
                    part: &connection.platform.plain(notice.text()),
                },
            )
            .await;
        if matches!(
            result,
            Err(Error::Rejected | Error::Missing | Error::Storage)
        ) {
            result?;
        }
        Ok(())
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

    async fn answer_group(
        &self,
        connection: &Connection,
        group: &Group,
        message: &GroupMessage,
        event: &EventId,
        now: i64,
    ) -> Result<()> {
        if group.model_blocked && !self.host.isolated(&connection.bot).await {
            return Err(Error::ModelNotIsolated);
        }
        let thread = if let Some(thread) = self.store.thread(&group.id, message).await? {
            thread
        } else {
            self.host.can_open(&connection.bot).await?;
            let thread = self
                .host
                .open_thread(&connection.bot, connection.app, &group.name, group.access)
                .await?;
            self.store
                .bind(&group.id, &thread, message.thread.as_ref())
                .await?;
            thread
        };
        let operation = operation(connection, event)?;
        let pending = self
            .store
            .reserve(&connection.id, &thread, event, message, now)
            .await?;
        let speaker =
            label(&message.speaker).unwrap_or_else(|| format!("{} member", connection.app.label()));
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
        if let Some(card) = self.store.pending_question(group).await? {
            self.host
                .cancel_question(bot, &card, self.clock.now().0)
                .await?;
        }
        for thread in self.store.threads(group).await? {
            self.host.end_thread(bot, &thread).await?;
        }
        self.store.revoke(group).await?;
        self.host.changed();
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
