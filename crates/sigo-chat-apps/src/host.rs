//! What the chat apps ask of Bots, and what Bots says. The Runtime wires the two together.

use sigo_types::{
    BoxFuture,
    error::DomainError,
    id::{AttachmentId, BotId, ConversationId, DecisionCardId, OperationId, TurnId},
};

use crate::{App, Overheard, Question, Result};

/// Which conversation a message of the owner's direct chat is for.
#[derive(Clone, Copy)]
pub enum DirectSource<'a> {
    /// The Main conversation.
    Main,
    /// A conversation that is there: the one that a quoted message came from, or that of a topic.
    Conversation(&'a ConversationId),
    /// The Side conversation that this message opens, unless it did so before.
    Opens(&'a ConversationId),
}

impl<'a> DirectSource<'a> {
    /// `None` for Main, which Bots knows.
    pub(crate) fn conversation(self) -> Option<&'a ConversationId> {
        match self {
            Self::Conversation(id) | Self::Opens(id) => Some(id),
            Self::Main => None,
        }
    }
}

/// What the owner wrote in the direct chat. Without words, it needs at least one file that was kept.
pub struct DirectMessage<'a> {
    pub operation: OperationId,
    pub text: &'a str,
    /// The words are somebody else's, which the owner passed on.
    pub forwarded: bool,
    pub attached: Attached,
    pub source: DirectSource<'a>,
}

/// A picture or a file that arrived for a message. The message is sent after it.
pub struct ArrivedFile<'a> {
    /// That of the message. With the position it makes a repeat find what was kept before.
    pub operation: &'a OperationId,
    pub position: u32,
    /// Empty where the chat app has none.
    pub name: &'a str,
    pub bytes: Vec<u8>,
    /// It is of a message that this one quotes or forwards.
    pub quoted: bool,
}

/// What a message brings beside its words, in the order of the message.
#[derive(Clone, Debug, Default)]
pub struct Attached {
    pub kept: Vec<AttachmentId>,
    pub skipped: Vec<Skipped>,
}

/// A message of which nothing reached the Bot, and that has no words either.
pub struct NothingArrived<'a> {
    pub bot: &'a BotId,
    pub app: App,
    /// The Main one when it is absent.
    pub conversation: Option<&'a ConversationId>,
    pub operation: OperationId,
    /// Who sent it, in a group.
    pub speaker: Option<&'a str>,
    pub skipped: Vec<Skipped>,
}

/// A picture or a file that did not reach the Bot.
#[derive(Clone, Debug)]
pub struct Skipped {
    pub name: String,
    pub reason: SkipReason,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SkipReason {
    NotAccepted,
    TooLarge,
    /// The message had more than one message may bring.
    TooMany,
    NotDownloaded,
    /// The chat app wants the owner to allow this first.
    NotPermitted {
        permission: &'static str,
    },
    /// The same for a message that this one quotes.
    QuoteNotPermitted {
        permission: &'static str,
    },
    NotSaved,
    /// The disk is full.
    NoRoom,
}

pub trait Host: GroupHost + Send + Sync {
    /// An error says nothing about the Bot. Only `false` means that it is gone.
    fn bot_exists<'a>(&'a self, bot: &'a BotId) -> BoxFuture<'a, Result<bool>>;
    fn acquire_lease(&self) -> Box<dyn Send + Sync>;
    /// Shows the owner in Sigo what did not arrive and why. The Bot is not asked anything.
    fn show_nothing_arrived<'a>(
        &'a self,
        message: NothingArrived<'a>,
    ) -> BoxFuture<'a, std::result::Result<(), DomainError>>;
    fn changed(&self);
    fn answer<'a>(
        &'a self,
        bot: &'a BotId,
        app: App,
        card: &'a DecisionCardId,
        version: u32,
        text: &'a str,
    ) -> BoxFuture<'a, Result<Answer>>;
    /// The Question behind a decision, as it stands now. `None` when it is no Question.
    fn question<'a>(
        &'a self,
        bot: &'a BotId,
        card: &'a DecisionCardId,
    ) -> BoxFuture<'a, Result<Option<Question>>>;
    fn decision_link<'a>(
        &'a self,
        bot: &'a BotId,
        card: &'a DecisionCardId,
    ) -> BoxFuture<'a, Option<String>>;
    fn routine_report(
        &self,
        db: &rusqlite::Connection,
        notice: &crate::RoutineNotice,
    ) -> std::result::Result<String, sigo_store::StoreError>;
    /// Keeps a file for a message to this conversation, or to the Main one.
    fn keep<'a>(
        &'a self,
        bot: &'a BotId,
        conversation: Option<&'a ConversationId>,
        file: ArrivedFile<'a>,
    ) -> BoxFuture<'a, std::result::Result<AttachmentId, DomainError>>;
    /// Gives the Bot what its owner wrote in the direct chat.
    fn send<'a>(
        &'a self,
        bot: &'a BotId,
        app: App,
        message: DirectMessage<'a>,
    ) -> BoxFuture<'a, std::result::Result<TurnId, DomainError>>;
    /// `None` for a turn that this computer does not have.
    fn direct_reply<'a>(
        &'a self,
        bot: &'a BotId,
        turn: &'a TurnId,
    ) -> BoxFuture<'a, Result<Option<DirectReply>>>;
    /// The conversation with the owner that a turn is in. `None` for a turn that this computer does
    /// not have.
    fn conversation_of<'a>(
        &'a self,
        bot: &'a BotId,
        turn: &'a TurnId,
    ) -> BoxFuture<'a, Result<Option<ConversationId>>>;
    /// Stops a turn of the direct chat or of a group. One that is over stays as it is.
    fn stop<'a>(&'a self, bot: &'a BotId, turn: &'a TurnId) -> BoxFuture<'a, Result<()>>;
    /// The turn whose failure this decision is about.
    fn failed_turn<'a>(
        &'a self,
        bot: &'a BotId,
        card: &'a DecisionCardId,
    ) -> BoxFuture<'a, Result<Option<TurnId>>>;
    /// The page of the Bot in Sigo, if this computer can be reached from there.
    fn bot_link<'a>(&'a self, bot: &'a BotId) -> BoxFuture<'a, Option<String>>;
}

/// What became of words that were to answer a decision.
pub enum Answer {
    /// They count. The Bot may go on with them in a turn.
    Taken { turn: Option<TurnId> },
    /// They settled nothing: it cannot be answered by typing, or not any more.
    Declined,
}

/// How far the reply to the owner is.
pub enum DirectReply {
    /// At work, with the step in words for the owner.
    Working {
        step: &'static str,
    },
    /// Over. Without text the turn has nothing to say.
    Replied(String),
    /// Somebody stopped it. Nothing follows.
    Stopped,
    Failed(TurnFailure),
}

pub struct TurnFailure {
    pub cause: FailureCause,
    /// The decision that tells the owner about it in Sigo.
    pub card: Option<DecisionCardId>,
}

pub enum FailureCause {
    /// The model gave no answer.
    NoAnswer,
    /// The model has no quota left, or no longer takes its key.
    ModelUnavailable,
    /// Sigo restarted, and what was under way cannot be repeated.
    Interrupted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GroupAccess {
    AnswerOnly,
    Read,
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
    /// Without words, a message needs at least one file that was kept.
    pub attached: Attached,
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
        thread: Option<&'a ConversationId>,
        op: &'a OperationId,
    ) -> BoxFuture<'a, Result<Option<TurnId>>>;
    fn can_open<'a>(&'a self, bot: &'a BotId) -> BoxFuture<'a, Result<()>>;
    fn isolated<'a>(&'a self, bot: &'a BotId) -> BoxFuture<'a, bool>;
    /// Opens a conversation in the transaction that binds it to its group. After the commit,
    /// `thread_opened` tells who shows the conversations.
    fn open_thread(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot: &BotId,
        app: App,
        title: &str,
        access: GroupAccess,
    ) -> Result<ConversationId>;
    fn thread_opened(&self) -> BoxFuture<'_, ()>;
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
