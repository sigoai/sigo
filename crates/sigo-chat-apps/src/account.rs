//! A **Chat account**, the same for every chat app. What only one chat app has is in [`Profile`]
//! and [`Problem`], each with the types of that chat app.

use rusqlite::Row;
use serde::{Deserialize, Serialize};
use sigo_types::id::BotId;

use crate::{ids::AppAccountId, lark, telegram};

/// A **Chat app**. Lark and Feishu are one, told apart by the region of the account.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum App {
    Telegram,
    Lark,
}

impl App {
    /// The name in the database and in operation ids.
    pub(crate) fn key(self) -> &'static str {
        match self {
            Self::Telegram => "telegram",
            Self::Lark => "lark",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Telegram => "Telegram",
            Self::Lark => "Lark",
        }
    }

    /// Whether an account is connected from its credential on. Lark's console saves its settings
    /// only while a client is connected, which is before anybody can pair.
    pub(crate) fn connects_unpaired(self) -> bool {
        match self {
            Self::Telegram => false,
            Self::Lark => true,
        }
    }

    pub(crate) fn read(row: &Row<'_>, index: usize) -> rusqlite::Result<Self> {
        match row.get_ref(index)?.as_str()? {
            "telegram" => Ok(Self::Telegram),
            "lark" => Ok(Self::Lark),
            _ => Err(rusqlite::Error::InvalidQuery),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Region {
    Lark,
    Feishu,
}

impl Region {
    fn key(self) -> &'static str {
        match self {
            Self::Lark => "lark",
            Self::Feishu => "feishu",
        }
    }
}

/// What an account has on one chat app only.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "app", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Profile {
    Telegram { username: String },
    Lark { region: Region },
}

impl Profile {
    pub(crate) fn app(&self) -> App {
        match self {
            Self::Telegram { .. } => App::Telegram,
            Self::Lark { .. } => App::Lark,
        }
    }

    pub(crate) fn username(&self) -> Option<&str> {
        match self {
            Self::Telegram { username } => Some(username),
            Self::Lark { .. } => None,
        }
    }

    pub(crate) fn region(&self) -> Option<&'static str> {
        match self {
            Self::Telegram { .. } => None,
            Self::Lark { region } => Some(region.key()),
        }
    }
}

/// Who the Bot is on the chat app, as the chat app itself says.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Identity {
    pub id: AppAccountId,
    pub name: String,
    pub profile: Profile,
}

impl Identity {
    /// The columns that [`Identity::read`] expects, in its order.
    pub(crate) const COLUMNS: &'static str = "app, app_account, name, username, region";

    pub(crate) fn read(row: &Row<'_>, first: usize) -> rusqlite::Result<Self> {
        let profile = match App::read(row, first)? {
            App::Telegram => Profile::Telegram {
                username: row.get(first + 3)?,
            },
            App::Lark => Profile::Lark {
                region: match row.get_ref(first + 4)?.as_str()? {
                    "lark" => Region::Lark,
                    "feishu" => Region::Feishu,
                    _ => return Err(rusqlite::Error::InvalidQuery),
                },
            },
        };
        Ok(Self {
            id: row.get(first + 1)?,
            name: row.get(first + 2)?,
            profile,
        })
    }

    pub(crate) fn app(&self) -> App {
        self.profile.app()
    }

    /// Whether the chat app could have issued this identity. An imported one was not checked by it.
    pub(crate) fn is_plausible(&self) -> bool {
        !self.name.trim().is_empty()
            && match &self.profile {
                Profile::Telegram { username } => telegram::is_identity(&self.id, username),
                Profile::Lark { .. } => lark::is_app_id(self.id.as_ref()),
            }
    }
}

/// What keeps an account from its messages, in the terms of its chat app.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Problem {
    Telegram(telegram::Conflict),
    Lark(lark::Problem),
}

impl Problem {
    fn key(self) -> &'static str {
        match self {
            Self::Telegram(conflict) => conflict.key(),
            Self::Lark(problem) => problem.key(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ConnectionState {
    /// Sigo keeps trying. A problem says what it waits for.
    Connecting(Option<Problem>),
    Connected,
    /// The chat app refused the credential. Only the owner can replace it.
    Rejected,
    /// Trying again is pointless until the owner acts on the problem.
    Stopped(Problem),
}

impl ConnectionState {
    /// The columns `connection_state` and `connection_problem`.
    pub(crate) fn columns(self) -> (&'static str, Option<&'static str>) {
        match self {
            Self::Connecting(problem) => ("connecting", problem.map(Problem::key)),
            Self::Connected => ("connected", None),
            Self::Rejected => ("rejected", None),
            Self::Stopped(problem) => ("stopped", Some(problem.key())),
        }
    }

    pub(crate) fn read(row: &Row<'_>, first: usize, app: App) -> rusqlite::Result<Self> {
        let problem = row
            .get::<_, Option<String>>(first + 1)?
            .map(|key| {
                match app {
                    App::Telegram => telegram::Conflict::from_key(&key).map(Problem::Telegram),
                    App::Lark => lark::Problem::from_key(&key).map(Problem::Lark),
                }
                .ok_or(rusqlite::Error::InvalidQuery)
            })
            .transpose()?;
        match (row.get_ref(first)?.as_str()?, problem) {
            ("connecting", problem) => Ok(Self::Connecting(problem)),
            ("connected", None) => Ok(Self::Connected),
            ("rejected", None) => Ok(Self::Rejected),
            ("stopped", Some(problem)) => Ok(Self::Stopped(problem)),
            _ => Err(rusqlite::Error::InvalidQuery),
        }
    }
}

/// What the owner sees, and with it what to do next.
#[derive(Clone, Copy)]
pub(crate) enum Status {
    NotPaired,
    Connected,
    Connecting,
    CredentialNeeded,
    CredentialRejected,
    Problem(Problem),
    /// Connected and not paired, with this left to do in Lark.
    LarkSetup(lark::Stage),
}

impl Status {
    pub(crate) fn of(app: App, has_credential: bool, state: ConnectionState, paired: bool) -> Self {
        if !has_credential {
            return Self::CredentialNeeded;
        }
        match state {
            ConnectionState::Rejected => Self::CredentialRejected,
            ConnectionState::Stopped(problem) | ConnectionState::Connecting(Some(problem)) => {
                Self::Problem(problem)
            }
            ConnectionState::Connecting(None) if app.connects_unpaired() => Self::Connecting,
            _ if !paired => Self::NotPaired,
            ConnectionState::Connected => Self::Connected,
            ConnectionState::Connecting(None) => Self::Connecting,
        }
    }
}

#[derive(Clone)]
pub(crate) struct Account {
    pub id: String,
    pub bot: BotId,
    pub identity: Identity,
    pub paired: bool,
    pub status: Status,
}
