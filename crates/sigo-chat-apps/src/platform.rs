//! Where the core meets the chat apps. Each match is exhaustive, so a new chat app does not
//! compile until every one of these questions has its answer.

use serde::{Deserialize, Serialize};
use sigo_types::secret::SecretString;

use crate::{
    Connection, Context, Error, Result,
    account::{Identity, Profile},
    ids::{ChatId, MessageId, ThreadId},
    store::Store,
    telegram::{self, Telegram},
};

/// The way to each chat app from this computer.
#[derive(Clone)]
pub struct Clients {
    pub telegram: Telegram,
}

/// What the owner enters to connect an account.
pub(crate) enum Credential {
    Telegram { token: SecretString },
}

impl Credential {
    /// Asks the chat app whose credential this is. The secret is what the account keeps, sealed.
    pub(crate) async fn verify(self, clients: &Clients) -> Result<(Identity, SecretString)> {
        match self {
            Self::Telegram { token } => {
                let identity = clients.telegram.verify(&token).await?;
                Ok((identity, token))
            }
        }
    }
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
}

/// A one-time secret and the address that hands it to the Bot.
pub(crate) struct PairingOffer {
    pub code: String,
    pub url: String,
}

/// A chat app with the credential of one account.
pub(crate) enum Platform {
    Telegram(telegram::Session),
}

impl Platform {
    /// `None` where this version has no client for the chat app.
    pub(crate) fn open(
        clients: &Clients,
        identity: &Identity,
        credential: SecretString,
    ) -> Result<Option<Self>> {
        match &identity.profile {
            Profile::Telegram { username } => telegram::Session::new(
                clients.telegram.clone(),
                credential,
                &identity.id,
                username.clone(),
            )
            .map(|session| Some(Self::Telegram(session))),
            Profile::Lark { .. } => Ok(None),
        }
    }

    /// Receives until the connection ends. Every message goes through [`Context::accept`].
    pub(crate) async fn receive(&self, context: &Context, connection: &Connection) -> Result<()> {
        match self {
            Self::Telegram(session) => session.receive(context, connection).await,
        }
    }

    pub(crate) fn render(&self, text: &str) -> Vec<Part> {
        match self {
            Self::Telegram(_) => telegram::render(text),
        }
    }

    /// A line written by code, sent as it is.
    pub(crate) fn plain(&self, text: &str) -> Part {
        match self {
            Self::Telegram(_) => telegram::plain(text),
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
        }
    }

    pub(crate) async fn typing(&self, chat: &ChatId) -> Result<()> {
        match self {
            Self::Telegram(session) => session.typing(chat).await,
        }
    }

    pub(crate) fn pairing_offer(&self) -> Result<PairingOffer> {
        match self {
            Self::Telegram(session) => session.pairing_offer(),
        }
    }

    /// Ends another receiver of the account's messages, at the owner's word.
    pub(crate) async fn take_over(&self) -> Result<()> {
        match self {
            Self::Telegram(session) => session.remove_webhook().await,
        }
    }

    #[cfg(feature = "test-support")]
    pub(crate) fn checkpoints(&self) -> &crate::test_support::Checkpoints {
        match self {
            Self::Telegram(session) => session.checkpoints(),
        }
    }
}
