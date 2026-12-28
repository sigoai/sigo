//! View models of Settings > Connectors.

use nsh_core::prelude::{JsObject, PropEnum};
use sigo_environment_client as client;
use sigo_types::id::{BotId, ConnectionId};

use crate::binding_id::JsId;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ConnectionState {
    Connected,
    Expired,
    Unreviewed,
    Changed,
}

impl From<client::ConnectionState> for ConnectionState {
    fn from(value: client::ConnectionState) -> Self {
        match value {
            client::ConnectionState::Connected => Self::Connected,
            client::ConnectionState::Expired => Self::Expired,
            client::ConnectionState::Unreviewed => Self::Unreviewed,
            client::ConnectionState::Changed => Self::Changed,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ConnectionLevel {
    Read,
    Write,
}

impl From<client::ConnectionLevel> for ConnectionLevel {
    fn from(value: client::ConnectionLevel) -> Self {
        match value {
            client::ConnectionLevel::Read => Self::Read,
            client::ConnectionLevel::Write => Self::Write,
        }
    }
}

/// A Bot that uses a sign-in.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ConnectionUseVm {
    pub bot_id: JsId<BotId>,
    pub level: ConnectionLevel,
}

impl From<client::ConnectionUseInfo> for ConnectionUseVm {
    fn from(value: client::ConnectionUseInfo) -> Self {
        Self {
            bot_id: value.bot_id.into(),
            level: value.level.into(),
        }
    }
}

/// One sign-in of a computer.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ConnectionVm {
    pub id: JsId<ConnectionId>,
    /// The service, or the name of a server that was added by URL.
    pub name: String,
    pub mark: Option<String>,
    /// Whose account it is, or the host of an added server.
    pub account: String,
    /// When it was signed in to. Set when only that tells it from another sign-in of the account.
    pub since: Option<i64>,
    pub state: ConnectionState,
    /// The page of the service where the owner chooses what it shares, such as repositories.
    pub access_url: Option<String>,
    pub added_by_url: bool,
    /// Something is there to sign in with: this version lists the service, or it has an address.
    pub can_sign_in: bool,
    pub uses: Vec<ConnectionUseVm>,
}

impl From<client::ConnectionInfo> for ConnectionVm {
    fn from(value: client::ConnectionInfo) -> Self {
        Self {
            id: value.id.into(),
            name: value.name,
            mark: value.mark,
            account: value.account,
            since: value.since,
            state: value.state.into(),
            access_url: value.access_url,
            added_by_url: value.added_by_url,
            can_sign_in: value.can_sign_in,
            uses: value.uses.into_iter().map(Into::into).collect(),
        }
    }
}

/// The sign-ins of a computer, in the order that Settings lists them.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ConnectorsVm {
    pub connections: Vec<ConnectionVm>,
}

impl From<client::ConnectorsInfo> for ConnectorsVm {
    fn from(value: client::ConnectorsInfo) -> Self {
        Self {
            connections: value.connections.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ManualRevocationVm {
    pub message: String,
    pub url: Option<String>,
}

impl From<client::ManualRevocationInfo> for ManualRevocationVm {
    fn from(value: client::ManualRevocationInfo) -> Self {
        Self {
            message: value.message,
            url: value.url,
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DisconnectConnectorVm {
    /// Set when the service may still take the old sign-in.
    pub manual_revocation: Option<ManualRevocationVm>,
}

impl From<client::DisconnectConnectorInfo> for DisconnectConnectorVm {
    fn from(value: client::DisconnectConnectorInfo) -> Self {
        Self {
            manual_revocation: value.manual_revocation.map(Into::into),
        }
    }
}
