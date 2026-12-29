//! Connection choices for a Bot proposal. The model requests access by ID and level.
//! Only Connectors can supply the account and service names that the owner approves.

use std::collections::HashSet;

use rusqlite::Transaction;
use serde::{Deserialize, Serialize};
use sigo_store::StoreError;
use sigo_types::id::{BotId, ConnectionId, ConnectorId};

use super::{
    ConnectionKind, ConnectionStatus, ConnectorsError, ConnectorsServiceState, FenceNonce,
    GrantLevel, SetGrantInput, StoredConnection, check_level_of_kind, invalid_request, json,
    wrap_untrusted_content,
};
use crate::store::{query_connection_by_id, upsert_grant_tx};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Level {
    Read,
    Write,
}

impl From<Level> for GrantLevel {
    fn from(level: Level) -> Self {
        match level {
            Level::Read => Self::Read,
            Level::Write => Self::Write,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProposalRequest {
    connector_id: ConnectorId,
    connection_id: Option<ConnectionId>,
    level: Level,
}

/// The exact connection shown on the card, including the account the owner saw.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProposalGrant {
    connector_id: ConnectorId,
    connection_id: ConnectionId,
    pub service: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    level: Level,
    sign_in: bool,
}

fn available(connection: &StoredConnection) -> bool {
    matches!(
        ConnectionStatus::parse(&connection.status),
        Some(ConnectionStatus::Active)
    )
}

fn account_of(connection: &StoredConnection) -> Option<String> {
    let label = connection.external_account_label.trim();
    if let Some(url) = connection.server_url.as_deref() {
        let address = url::Url::parse(url).ok()?;
        return Some(address[url::Position::BeforeHost..url::Position::AfterPort].to_owned());
    }
    if label.is_empty() {
        return None;
    }
    Some(sigo_types::reveal::reveal_hidden_characters(label).into_owned())
}

impl ConnectorsServiceState {
    fn proposal_service(&self, connection: &StoredConnection) -> String {
        if connection.server_url.is_some() {
            return sigo_types::reveal::reveal_hidden_characters(&connection.display_name)
                .into_owned();
        }
        self.service_name(connection)
    }

    /// A Main conversation can propose services on this computer independently of its own grants.
    pub async fn describe_proposal_connections(&self) -> Result<String, ConnectorsError> {
        let mut lines = Vec::new();
        let mut seed = String::new();
        for connection in self
            .store
            .list_connections()
            .await?
            .iter()
            .filter(|c| available(c))
        {
            let levels = if connection.kind == ConnectionKind::OwnerAdded.as_str() {
                &["write"][..]
            } else {
                &["read", "write"][..]
            };
            let line = json!({
                "connectorId": connection.connector_id,
                "connectionId": connection.id,
                "service": self.service_name(connection),
                "account": account_of(connection),
                "levels": levels,
            });
            seed.push_str(connection.id.as_str());
            lines.push(line.to_string());
        }
        if lines.is_empty() {
            return Ok("No services are signed in on this computer.".to_owned());
        }
        let list = lines.join("\n");
        seed.push_str(&list);
        Ok(wrap_untrusted_content(
            FenceNonce::derived_from(&seed),
            &list,
            "proposal-connections",
        ))
    }

    pub async fn resolve_proposal_grants(
        &self,
        requests: &[ProposalRequest],
    ) -> Result<Vec<ProposalGrant>, ConnectorsError> {
        let connections = self.store.list_connections().await?;
        let mut seen = HashSet::new();
        let mut grants = Vec::new();
        for request in requests {
            let mut candidates = connections.iter().filter(|c| {
                c.connector_id == request.connector_id
                    && request.connection_id.as_ref().is_none_or(|id| c.id == *id)
                    && available(c)
            });
            let Some(connection) = candidates.next() else {
                return Err(invalid_request(
                    "Choose a signed-in connection on this computer.",
                ));
            };
            if candidates.next().is_some() {
                return Err(invalid_request(
                    "Ask the owner which account to use, then give its connectionId.",
                ));
            }
            check_level_of_kind(&connection.kind, request.level.into())?;
            if !seen.insert(
                connection
                    .server_url
                    .as_deref()
                    .unwrap_or(connection.connector_id.as_str()),
            ) {
                return Err(invalid_request("Choose only one connection per connector."));
            }
            let service = self.proposal_service(connection);
            let account = account_of(connection);
            if connection.server_url.is_none()
                && connections.iter().any(|c| {
                    available(c)
                        && c.id != connection.id
                        && c.connector_id == connection.connector_id
                        && account == account_of(c)
                })
            {
                return Err(invalid_request(
                    "These accounts have the same name. Ask the owner to distinguish them in Connectors before proposing this service.",
                ));
            }
            if service.encode_utf16().count() > 400
                || account
                    .as_ref()
                    .is_some_and(|label| label.encode_utf16().count() > 400)
            {
                return Err(invalid_request("Choose an account with a shorter name."));
            }
            grants.push(ProposalGrant {
                connector_id: connection.connector_id.clone(),
                connection_id: connection.id.clone(),
                service,
                account,
                level: request.level,
                sign_in: false,
            });
        }
        Ok(grants)
    }

    /// Write only the approved grant in the caller's transaction. The owner may have
    /// disconnected this account since the card opened. Never substitute another one.
    pub fn grant_proposal_tx(
        &self,
        tx: &Transaction<'_>,
        bot_id: &BotId,
        grant: &ProposalGrant,
        now_ms: i64,
    ) -> Result<bool, StoreError> {
        let Some(connection) =
            query_connection_by_id(tx, self.store.environment_id(), &grant.connection_id)?
        else {
            return Ok(false);
        };
        if grant.sign_in
            || !available(&connection)
            || connection.connector_id != grant.connector_id
            || self.proposal_service(&connection) != grant.service
            || account_of(&connection) != grant.account
        {
            return Ok(false);
        }
        let level = grant.level.into();
        check_level_of_kind(&connection.kind, level).map_err(std::io::Error::other)?;
        upsert_grant_tx(
            tx,
            SetGrantInput {
                bot_id: bot_id.clone(),
                connection_id: grant.connection_id.clone(),
                level,
                now_ms,
            },
        )?;
        Ok(true)
    }
}
