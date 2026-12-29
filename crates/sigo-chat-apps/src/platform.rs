//! Where the core meets the chat apps. Each match is exhaustive, so a new chat app does not
//! compile until every one of these questions has its answer.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_types::{
    id::{DecisionCardId, TurnId},
    secret::SecretString,
};

use crate::{
    Connection, Context, Error, FailureCause, Result, SkipReason,
    account::{Account, App, Identity, Profile, Status},
    ids::{AppAccountId, ChatId, EventId, MessageId, PersonId, ThreadId},
    inbox::SentFile,
    lark::{self, AppCredential, Lark},
    notices::{DecisionNotice, Question, REPLY},
    store::Store,
    telegram::{self, Telegram},
    working::Face,
};

/// The way to each chat app from this computer.
#[derive(Clone)]
pub struct Clients {
    pub telegram: Telegram,
    pub lark: Lark,
}

/// What the owner enters to connect an account.
pub(crate) enum Credential {
    Telegram { token: SecretString },
    Lark(AppCredential),
}

/// A credential that the chat app took. The account keeps the secret, sealed.
pub(crate) struct Verified {
    pub identity: Identity,
    pub secret: SecretString,
    /// The connection that is open already, on a chat app that connects before anybody pairs.
    pub socket: Option<lark::Socket>,
}

impl Credential {
    /// The account that it says it is for, where a credential names one.
    pub(crate) fn names(&self) -> Option<(App, AppAccountId)> {
        match self {
            Self::Telegram { .. } => None,
            Self::Lark(credential) => Some((App::Lark, AppAccountId::new(&credential.app))),
        }
    }

    /// Asks the chat app whose credential this is.
    pub(crate) async fn verify(self, clients: &Clients) -> Result<Verified> {
        match self {
            Self::Telegram { token } => {
                let identity = clients.telegram.verify(&token).await?;
                Ok(Verified {
                    identity,
                    secret: token,
                    socket: None,
                })
            }
            Self::Lark(credential) => {
                let opened = clients.lark.open(credential).await?;
                Ok(Verified {
                    identity: opened.identity,
                    secret: opened.secret,
                    socket: Some(opened.socket),
                })
            }
        }
    }
}

/// How far the owner has come with what a chat app asks of them outside of Sigo.
#[derive(Clone, PartialEq, Eq)]
pub(crate) enum Setup {
    Lark(lark::Setup),
}

/// What a chat app allows with the card of a turn at work.
#[derive(Clone, Copy)]
pub(crate) struct CardLimits {
    /// The least time between two steps on one card.
    pub pace: Duration,
    /// For how long a card can be changed after it was sent.
    pub changeable_ms: i64,
    /// For how long sending it again shows no second one.
    pub repeatable_ms: i64,
}

/// One message as the chat app takes it: formatted, and within its size. Only the module that
/// rendered it reads it again. It is saved before it is sent.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(transparent)]
pub(crate) struct Part(serde_json::Value);

impl Part {
    pub(crate) fn new(payload: serde_json::Value) -> Self {
        Self(payload)
    }

    pub(crate) fn decode<T: serde::de::DeserializeOwned>(&self) -> Result<T> {
        T::deserialize(&self.0).map_err(|_| Error::Storage)
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Outbound<'a> {
    pub chat: &'a ChatId,
    pub thread: Option<&'a ThreadId>,
    /// The message that this one answers.
    pub reply: Option<&'a MessageId>,
    pub part: &'a Part,
    pub key: &'a SendKey,
}

/// How long all files of one message may take to arrive.
pub(crate) const DOWNLOAD_TIME: Duration = Duration::from_secs(60);
/// What a Bot takes. No more is read of a file whose size nobody says.
pub(crate) const LARGEST_FILE: usize = 20 * 1024 * 1024;
/// How many files a Bot takes with one message.
pub(crate) const MOST_FILES: usize = 10;

/// What a quoted message holds, or why the chat app will never say.
pub(crate) type QuotedFiles = std::result::Result<Vec<SentFile>, SkipReason>;

/// What became of asking for a file. An error is worth another try.
pub(crate) enum Download {
    Bytes(Vec<u8>),
    /// Asking again changes nothing.
    Never(SkipReason),
}

/// What one message is sent for, in terms that are saved. Sending again has the same key, so a chat
/// app that takes keys shows the message once.
#[derive(Clone, Debug)]
pub(crate) struct SendKey(String);

impl SendKey {
    pub(crate) fn reply(turn: &TurnId, part: usize) -> Self {
        Self(format!("reply/{turn}/{part}"))
    }

    /// A line that answers an event without a turn.
    pub(crate) fn line(event: &EventId) -> Self {
        Self(format!("line/{}", event.as_ref()))
    }

    pub(crate) fn notice(source: &str, card: &DecisionCardId, version: u32) -> Self {
        Self(format!("notice/{source}/{card}/{version}"))
    }

    /// The card that shows that a turn is at work.
    pub(crate) fn working(turn: &TurnId) -> Self {
        Self(format!("working/{turn}"))
    }

    pub(crate) fn proposal(line: &str) -> Self {
        Self(format!("proposal/{line}"))
    }
}

impl AsRef<str> for SendKey {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

/// A one-time secret that makes its first sender the owner.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum PairingCode {
    /// The link hands it over. It is long, and means nothing else in a chat.
    Link(String),
    /// A person types it. It is short enough to be guessed, and the owner may write such a number
    /// to the Bot later.
    Typed(String),
}

impl PairingCode {
    pub(crate) fn hash(&self) -> Vec<u8> {
        let (Self::Link(code) | Self::Typed(code)) = self;
        Sha256::digest(code.as_bytes()).to_vec()
    }

    pub(crate) fn typed(&self) -> Option<&str> {
        match self {
            Self::Link(_) => None,
            Self::Typed(code) => Some(code),
        }
    }
}

/// A code and the address of the direct chat where it counts.
pub(crate) struct PairingOffer {
    pub code: PairingCode,
    pub url: String,
}

/// A chat app with the credential of one account.
pub(crate) enum Platform {
    Telegram(telegram::Session),
    Lark(Box<lark::Session>),
}

impl App {
    /// A line written by code, sent as it is.
    pub(crate) fn plain(self, text: &str) -> Part {
        match self {
            Self::Telegram => telegram::plain(text),
            Self::Lark => lark::plain(text),
        }
    }
}

impl Account {
    /// The account with the state that its setup shows, where the chat app has one to finish.
    pub(crate) fn with_setup(self, setup: Option<&Setup>) -> Self {
        let status = match (self.identity.app(), self.status) {
            (App::Lark, Status::NotPaired) => {
                // Before the first check nobody knows, and there is usually something left.
                let stage = match setup {
                    Some(Setup::Lark(setup)) => setup.stage(),
                    None => Some(lark::Stage::Unfinished),
                };
                stage.map_or(Status::NotPaired, Status::LarkSetup)
            }
            (App::Telegram | App::Lark, status) => status,
        };
        Self { status, ..self }
    }
}

impl Platform {
    fn app(&self) -> App {
        match self {
            Self::Telegram(_) => App::Telegram,
            Self::Lark(_) => App::Lark,
        }
    }

    pub(crate) fn open(
        clients: &Clients,
        identity: &Identity,
        credential: SecretString,
    ) -> Result<Self> {
        match &identity.profile {
            Profile::Telegram { username } => telegram::Session::new(
                clients.telegram.clone(),
                credential,
                &identity.id,
                username.clone(),
            )
            .map(Self::Telegram),
            Profile::Lark { region } => Ok(Self::Lark(Box::new(lark::Session::new(
                clients.lark.clone(),
                *region,
                &identity.id,
                credential,
            )))),
        }
    }

    /// Goes on with a connection that is open already.
    pub(crate) async fn adopt(&self, socket: lark::Socket) {
        match self {
            // It has none.
            Self::Telegram(_) => {}
            Self::Lark(session) => session.adopt(socket).await,
        }
    }

    /// Reads the setup, and the name of the account if that was not known yet. `None` where there is
    /// nothing to finish on the chat app.
    pub(crate) async fn check_setup(&self) -> Option<(Setup, Option<String>)> {
        match self {
            Self::Telegram(_) => None,
            Self::Lark(session) => {
                let setup = session.check().await;
                Some((Setup::Lark(setup), session.learn_name().await))
            }
        }
    }

    /// Receives until the connection ends. Every message goes through [`Context::accept`].
    pub(crate) async fn receive(&self, context: &Context, connection: &Connection) -> Result<()> {
        match self {
            Self::Telegram(session) => session.receive(context, connection).await,
            Self::Lark(session) => Box::pin(session.receive(context, connection)).await,
        }
    }

    pub(crate) fn render(&self, text: &str) -> Vec<Part> {
        match self {
            Self::Telegram(_) => telegram::render(text),
            Self::Lark(_) => lark::render(text),
        }
    }

    /// A line written by code, sent as it is.
    pub(crate) fn plain(&self, text: &str) -> Part {
        self.app().plain(text)
    }

    /// What tells the owner of a decision. One that is `typed` can be answered with a reply to it,
    /// and any other only in Sigo.
    pub(crate) fn notice(&self, notice: &DecisionNotice, typed: bool, link: Option<&str>) -> Part {
        match self {
            Self::Telegram(_) => {
                let mut text = format!("{}: {}", notice.kind.label(), notice.summary);
                for line in typed.then_some(REPLY).into_iter().chain(link) {
                    text.push('\n');
                    text.push_str(line);
                }
                telegram::plain(&text)
            }
            Self::Lark(_) => lark::notice(notice, link),
        }
    }

    /// A Question as it stands now, in a message that is changed when it is over. `None` where a
    /// Question is a notice like any other.
    pub(crate) fn question(&self, question: &Question, link: Option<&str>) -> Option<Part> {
        match self {
            Self::Telegram(_) => None,
            Self::Lark(_) => Some(lark::question(question, link)),
        }
    }

    /// Tells the owner why a turn has no answer, and what to do. It is empty where the notice about
    /// the decision does that.
    pub(crate) fn failure(&self, cause: &FailureCause, link: Option<&str>) -> Vec<Part> {
        match self {
            Self::Telegram(_) => Vec::new(),
            Self::Lark(_) => vec![lark::failure(cause, link)],
        }
    }

    /// Whether the reply of a turn says why it failed, so that the notice about that is left out.
    pub(crate) fn replies_tell_failures(&self) -> bool {
        match self {
            Self::Telegram(_) => false,
            Self::Lark(_) => true,
        }
    }

    /// `None` where the typing indicator shows that a turn works, and no card does.
    pub(crate) fn card_limits(&self) -> Option<CardLimits> {
        match self {
            Self::Telegram(_) => None,
            Self::Lark(_) => Some(lark::CARD_LIMITS),
        }
    }

    /// The card of a turn, where there are cards.
    pub(crate) fn working(&self, face: &Face, turn: &TurnId) -> Option<Part> {
        match self {
            Self::Telegram(_) => None,
            Self::Lark(_) => Some(lark::working(face, turn)),
        }
    }

    /// Sends the card of a turn. Unlike [`Self::send`] it tries no other form of it.
    pub(crate) async fn show(&self, message: Outbound<'_>) -> Result<MessageId> {
        match self {
            Self::Telegram(_) => Err(Error::Refused),
            Self::Lark(session) => session.show(message).await,
        }
    }

    /// [`Error::Refused`] when the chat app will never take this message.
    pub(crate) async fn send(
        &self,
        store: &Store,
        account: &str,
        message: Outbound<'_>,
    ) -> Result<MessageId> {
        match self {
            Self::Telegram(session) => session.send(store, account, message).await,
            Self::Lark(session) => session.send(message).await,
        }
    }

    /// Puts `part` in the place of a message that the Bot sent. [`Error::Refused`] when that message
    /// cannot be changed any more.
    pub(crate) async fn change(&self, message: &MessageId, part: &Part) -> Result<()> {
        match self {
            // Nothing that is sent there changes later.
            Self::Telegram(_) => Ok(()),
            Self::Lark(session) => session.change(message, part).await,
        }
    }

    /// Whether an id names one message of the whole chat app. Where it does, a saved one needs no
    /// other proof that the Bot wrote it.
    pub(crate) fn has_unique_messages(&self) -> bool {
        match self {
            Self::Telegram(_) => false,
            Self::Lark(_) => true,
        }
    }

    /// Whether the Bot wrote this message. `None` when nobody says.
    pub(crate) async fn wrote(&self, message: &MessageId) -> Option<bool> {
        match self {
            // Whoever quotes one there says so.
            Self::Telegram(_) => Some(false),
            Self::Lark(session) => session.wrote(message).await,
        }
    }

    /// What a group is called now. `None` where its messages say it, or nobody knows.
    pub(crate) async fn group_name(&self, chat: &ChatId) -> Option<String> {
        match self {
            Self::Telegram(_) => None,
            Self::Lark(session) => session.group_name(chat).await,
        }
    }

    /// What a person in a group is called. `None` where their messages say it, or nobody knows.
    pub(crate) async fn person_name(&self, chat: &ChatId, person: &PersonId) -> Option<String> {
        match self {
            Self::Telegram(_) => None,
            Self::Lark(session) => session.name_of(chat, person).await,
        }
    }

    /// The words of a message in this group, if they can be read.
    pub(crate) async fn words_of(&self, chat: &ChatId, message: &MessageId) -> Option<String> {
        match self {
            Self::Telegram(_) => None,
            Self::Lark(session) => session.words_of(chat, message).await,
        }
    }

    /// The files of a message of this chat that somebody quotes, where the event does not bring them.
    /// An error is worth another try.
    pub(crate) async fn files_of(&self, chat: &ChatId, message: &MessageId) -> Result<QuotedFiles> {
        match self {
            Self::Telegram(_) => Ok(Ok(Vec::new())),
            Self::Lark(session) => session.files_of(chat, message).await,
        }
    }

    /// The bytes of a file that came with a message. [`Context::fetch`] is the one that asks.
    pub(crate) async fn download(&self, file: &SentFile) -> Result<Download> {
        match self {
            Self::Telegram(session) => session.download(file).await,
            Self::Lark(session) => session.download(file).await,
        }
    }

    pub(crate) async fn typing(&self, chat: &ChatId) -> Result<()> {
        match self {
            Self::Telegram(session) => session.typing(chat).await,
            // Lark has no typing indicator for a bot.
            Self::Lark(_) => Ok(()),
        }
    }

    pub(crate) fn pairing_offer(&self) -> Result<PairingOffer> {
        match self {
            Self::Telegram(session) => session.pairing_offer(),
            Self::Lark(session) => session.pairing_offer(),
        }
    }

    /// Ends another receiver of the account's messages, at the owner's word.
    pub(crate) async fn take_over(&self) -> Result<()> {
        match self {
            Self::Telegram(session) => session.remove_webhook().await,
            // Lark does not say whether another client is connected with the same app.
            Self::Lark(_) => Err(Error::Missing),
        }
    }

    #[cfg(feature = "test-support")]
    pub(crate) fn checkpoints(&self) -> &crate::test_support::Checkpoints {
        match self {
            Self::Telegram(session) => session.checkpoints(),
            Self::Lark(session) => session.checkpoints(),
        }
    }
}
