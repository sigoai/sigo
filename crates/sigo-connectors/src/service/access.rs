//! What the owner has to do before a Bot can use a service, and whether it is done (ADR-0110).

use serde::{Deserialize, Serialize};
use sigo_types::id::{BotId, ConnectionId, ConnectorId};

use super::{
    ConnectionKind, ConnectionStatus, ConnectorsError, ConnectorsServiceState, GrantLevel,
    StoredConnection,
};

/// The one step that is missing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AccessStep {
    /// The service ended the sign-in of a connection that the Bot uses.
    Reconnect,
    /// Nobody is signed in on this computer, or only with a sign-in that ended.
    Connect,
    /// The computer is signed in. Only this Bot may not use it.
    TurnOn,
}

/// What to ask the owner. It is part of the card that asks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingAccess {
    #[serde(rename = "ask")]
    pub step: AccessStep,
    pub connector_id: ConnectorId,
    /// The service in Sigo's or the owner's words.
    pub service: String,
    /// `None` when the computer has no connection to the service.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connection_id: Option<ConnectionId>,
    /// In the words of the service, so it is only for the owner.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
}

/// What a Bot wants to use.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WantedAccess {
    Connection(ConnectionId),
    /// Any connection to a service of the catalog.
    Service(ConnectorId),
}

/// Where an earlier [`MissingAccess`] stands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AccessStanding {
    StillMissing,
    /// The owner did it.
    Granted,
    /// The owner decided against it, with a sentence that says how.
    Withdrawn(String),
}

/// A connection with what one Bot may do with it.
struct Held {
    connection: StoredConnection,
    level: GrantLevel,
}

impl Held {
    fn is_used(&self) -> bool {
        self.level != GrantLevel::Off
    }

    fn sign_in_ended(&self) -> bool {
        ConnectionStatus::parse(&self.connection.status) == Some(ConnectionStatus::ReauthRequired)
    }

    /// What the grants of one Bot exclude each other by: the service, or the address of a server.
    fn connector(&self) -> &str {
        self.connection
            .server_url
            .as_deref()
            .unwrap_or(self.connection.connector_id.as_str())
    }
}

impl ConnectorsServiceState {
    /// What the owner has to do before the Bot can use `wanted`. `None` when nothing the owner is asked
    /// for would help: the Bot has it already, uses another account of the service, or the connection
    /// is gone.
    pub async fn missing_access(
        &self,
        bot_id: &BotId,
        wanted: &WantedAccess,
    ) -> Result<Option<MissingAccess>, ConnectorsError> {
        let held = self.held_by(bot_id).await?;
        let found = match wanted {
            WantedAccess::Connection(id) => {
                let Some(asked) = held.iter().find(|held| held.connection.id == *id) else {
                    return Ok(None);
                };
                let uses_another = held.iter().any(|other| {
                    other.connection.id != *id
                        && other.is_used()
                        && other.connector() == asked.connector()
                });
                if uses_another {
                    return Ok(None);
                }
                asked
            }
            WantedAccess::Service(id) => {
                let Some(entry) = self.catalog_entry(id.as_str()) else {
                    return Ok(None);
                };
                // The one in use, else one that works, else the latest.
                let best = held
                    .iter()
                    .filter(|held| {
                        held.connection.kind == ConnectionKind::Catalog.as_str()
                            && held.connection.connector_id == *id
                    })
                    .max_by_key(|held| {
                        (
                            held.is_used(),
                            !held.sign_in_ended(),
                            held.connection.authorized_at,
                        )
                    });
                match best {
                    Some(held) => held,
                    None => {
                        return Ok(Some(MissingAccess {
                            step: AccessStep::Connect,
                            connector_id: id.clone(),
                            service: entry.name.to_owned(),
                            connection_id: None,
                            account: None,
                        }));
                    }
                }
            }
        };
        let step = match (found.is_used(), found.sign_in_ended()) {
            (true, true) => AccessStep::Reconnect,
            (true, false) => return Ok(None),
            (false, true) => AccessStep::Connect,
            (false, false) => AccessStep::TurnOn,
        };
        let connection = &found.connection;
        let from_catalog = connection.server_url.is_none();
        if from_catalog
            && self
                .catalog_entry(connection.connector_id.as_str())
                .is_none()
        {
            // This version of Sigo has no way to sign in there.
            return Ok(None);
        }
        Ok(Some(MissingAccess {
            step,
            connector_id: connection.connector_id.clone(),
            service: self.service_name(connection),
            connection_id: Some(connection.id.clone()),
            account: Some(connection.external_account_label.clone())
                .filter(|account| from_catalog && !account.is_empty()),
        }))
    }

    /// Whether the owner did what `missing` asks for.
    pub async fn access_standing(
        &self,
        bot_id: &BotId,
        missing: &MissingAccess,
    ) -> Result<AccessStanding, ConnectorsError> {
        let held = self.held_by(bot_id).await?;
        let asked = missing
            .connection_id
            .as_ref()
            .and_then(|id| held.iter().find(|held| held.connection.id == *id));
        let connector = asked.map_or(missing.connector_id.as_str(), Held::connector);
        let used = held
            .iter()
            .find(|held| held.is_used() && held.connector() == connector);
        if let Some(used) = used {
            // Another account does as well: the call then says which connection to use.
            return Ok(
                if used.sign_in_ended() && missing.step != AccessStep::TurnOn {
                    AccessStanding::StillMissing
                } else {
                    AccessStanding::Granted
                },
            );
        }
        if missing.step == AccessStep::Connect
            && self
                .store
                .proposal_level(bot_id, &missing.connector_id)
                .await?
                == Some(GrantLevel::Off)
        {
            return Ok(AccessStanding::Withdrawn(format!(
                "{} was turned off for this Bot.",
                missing.service
            )));
        }
        let gone = missing.connection_id.is_some() && asked.is_none();
        let from_catalog = self.catalog_entry(missing.connector_id.as_str()).is_some();
        Ok(match missing.step {
            _ if gone && !(missing.step == AccessStep::Connect && from_catalog) => {
                AccessStanding::Withdrawn(format!("{} was disconnected.", missing.service))
            }
            AccessStep::Reconnect => AccessStanding::Withdrawn(format!(
                "{} was turned off for this Bot.",
                missing.service
            )),
            AccessStep::Connect | AccessStep::TurnOn => AccessStanding::StillMissing,
        })
    }

    async fn held_by(&self, bot_id: &BotId) -> Result<Vec<Held>, ConnectorsError> {
        let grants = self.store.list_grants(Some(bot_id)).await?;
        let connections = self.store.list_connections().await?;
        Ok(connections
            .into_iter()
            .map(|connection| {
                let level = grants
                    .iter()
                    .find(|grant| grant.connection_id == connection.id)
                    .and_then(|grant| GrantLevel::parse(&grant.level))
                    .unwrap_or(GrantLevel::Off);
                Held { connection, level }
            })
            .collect())
    }
}
