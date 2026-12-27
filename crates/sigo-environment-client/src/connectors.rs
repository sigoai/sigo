//! Typed desktop client for the part of `sigo.connectors.v2.ConnectorsService` that native Settings
//! uses: the sign-ins of a computer, and ending one (ADR-0110, SIGO-1364).
//!
//! Signing in and reviewing a server stay in the Web dialog, which Settings opens.

use std::time::Duration;

use prost::Message as _;
use serde::{Deserialize, Serialize};
use sigo_protocol::connectors::v2 as proto;
use sigo_types::error::codes::CONNECTION_NOT_FOUND;
use sigo_types::id::{BotId, ConnectionId};
use sigo_types::reveal::reveal_hidden_characters;
use url::Url;

use crate::EnvironmentClient;
use crate::error::{CallError, EnvironmentClientError};

const LIST_CONNECTORS_PATH: &str = "/sigo.connectors.v2.ConnectorsService/ListConnectors";
const DISCONNECT_CONNECTOR_PATH: &str = "/sigo.connectors.v2.ConnectorsService/DisconnectConnector";
/// The computer deletes the sign-in at once, and then waits up to ten seconds for the service.
const DISCONNECT_TIMEOUT: Duration = Duration::from_secs(30);

/// The sign-ins of one computer, as Settings lists them: the services in the order of the catalog,
/// then the servers that were added by URL, by name.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorsInfo {
    pub connections: Vec<ConnectionInfo>,
}

/// One sign-in and the Bots that use it. The Web client has the same rules in
/// `contexts/connectors/src/headless`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInfo {
    pub id: ConnectionId,
    /// The service, or what a server that was added by URL calls itself, with hidden characters shown.
    pub name: String,
    pub mark: Option<String>,
    /// Whose account it is, or the host of an added server. Empty where the service has not said it.
    pub account: String,
    /// When it was signed in to. Set when only that tells it from another sign-in of the account.
    pub since: Option<i64>,
    pub state: ConnectionState,
    /// The page of the service where the owner chooses what it shares, such as repositories.
    pub access_url: Option<String>,
    pub added_by_url: bool,
    /// Something is there to sign in with: this version lists the service, or it has an address.
    pub can_sign_in: bool,
    pub uses: Vec<ConnectionUseInfo>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnectionState {
    Connected,
    Expired,
    Unreviewed,
    Changed,
}

impl ConnectionState {
    /// `None` for a state from a newer computer, which has no words here.
    fn of(status: &str) -> Option<Self> {
        match status {
            "active" => Some(Self::Connected),
            "reauth_required" => Some(Self::Expired),
            "unreviewed" => Some(Self::Unreviewed),
            "changed" => Some(Self::Changed),
            _ => None,
        }
    }
}

/// A Bot that uses a sign-in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionUseInfo {
    pub bot_id: BotId,
    pub level: ConnectionLevel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnectionLevel {
    Read,
    Write,
}

/// What is left to do after a sign-in was ended.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisconnectConnectorInfo {
    /// Set when the service may still take the old sign-in.
    pub manual_revocation: Option<ManualRevocationInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualRevocationInfo {
    pub message: String,
    pub url: Option<String>,
}

fn unreadable(what: &str, err: &prost::DecodeError) -> EnvironmentClientError {
    EnvironmentClientError::Call(CallError::invalid_response(format!(
        "invalid {what}: {err}"
    )))
}

fn decode_connectors(bytes: &[u8]) -> Result<ConnectorsInfo, EnvironmentClientError> {
    let resp = proto::ListConnectorsResponse::decode(bytes)
        .map_err(|err| unreadable("ListConnectorsResponse", &err))?;
    let mut rows: Vec<(usize, ConnectionInfo)> = resp
        .connections
        .iter()
        .filter_map(|connection| connection_row(connection, &resp).transpose())
        .collect::<Result<_, _>>()?;
    rows.sort_by(|(a, left), (b, right)| {
        (a, &left.name, &left.id).cmp(&(b, &right.name, &right.id))
    });
    Ok(ConnectorsInfo {
        connections: rows.into_iter().map(|(_, row)| row).collect(),
    })
}

/// The row of a connection, and its place among the services.
fn connection_row(
    connection: &proto::ConnectionView,
    all: &proto::ListConnectorsResponse,
) -> Result<Option<(usize, ConnectionInfo)>, EnvironmentClientError> {
    let Some(state) = ConnectionState::of(&connection.status) else {
        return Ok(None);
    };
    let added_by_url = connection.kind == "owner_added";
    let listed = all
        .catalog
        .iter()
        .enumerate()
        .find(|(_, entry)| !added_by_url && entry.id == connection.connector_id);
    let entry = listed.map(|(_, entry)| entry);
    let twins = all.connections.iter().filter(|other| {
        other.connector_id == connection.connector_id
            && other.external_account_label == connection.external_account_label
    });
    let row = ConnectionInfo {
        id: connection.id.parse()?,
        name: entry.map_or_else(
            || reveal_hidden_characters(&connection.display_name).into(),
            |entry| entry.name.clone(),
        ),
        mark: entry.map(|entry| entry.mark.clone()),
        account: if added_by_url {
            host_of(connection.server_url.as_deref().unwrap_or_default())
        } else {
            reveal_hidden_characters(&connection.external_account_label).into()
        },
        since: connection
            .authorized_at
            .filter(|_| !added_by_url && twins.count() > 1),
        state,
        access_url: entry.and_then(|entry| entry.access_url.clone()),
        added_by_url,
        can_sign_in: entry.is_some() || connection.server_url.is_some(),
        uses: all
            .grants
            .iter()
            .filter(|grant| grant.connection_id == connection.id)
            .filter_map(|grant| {
                let level = match grant.level.as_str() {
                    "read" => ConnectionLevel::Read,
                    "write" => ConnectionLevel::Write,
                    _ => return None,
                };
                Some(
                    grant
                        .bot_id
                        .parse()
                        .map(|bot_id| ConnectionUseInfo { bot_id, level }),
                )
            })
            .collect::<Result<_, _>>()?,
    };
    let place = listed.map_or(all.catalog.len(), |(place, _)| place);
    Ok(Some((place, row)))
}

/// The host of an address, with its port where that is not the usual one.
fn host_of(address: &str) -> String {
    let url = Url::parse(address).ok();
    let host = url.as_ref().and_then(|url| {
        let host = url.host_str()?;
        Some(
            url.port()
                .map_or_else(|| host.to_owned(), |port| format!("{host}:{port}")),
        )
    });
    host.unwrap_or_else(|| address.to_owned())
}

fn decode_disconnected(bytes: &[u8]) -> Result<DisconnectConnectorInfo, EnvironmentClientError> {
    let resp = proto::DisconnectConnectorResponse::decode(bytes)
        .map_err(|err| unreadable("DisconnectConnectorResponse", &err))?;
    Ok(DisconnectConnectorInfo {
        manual_revocation: resp.manual_revocation.map(|manual| ManualRevocationInfo {
            message: manual.message,
            url: manual.url,
        }),
    })
}

impl EnvironmentClient {
    /// Executes `ConnectorsService/ListConnectors` for all Bots of the computer (idempotent read).
    pub async fn list_connectors(&self) -> Result<ConnectorsInfo, EnvironmentClientError> {
        let req = proto::ListConnectorsRequest { bot_id: None }.encode_to_vec();
        let bytes = self
            .unary_rpc_bytes(LIST_CONNECTORS_PATH, req, true)
            .await?;
        decode_connectors(&bytes)
    }

    /// Executes `ConnectorsService/DisconnectConnector` (mutating; never auto-replayed). A
    /// connection that is gone already counts as ended.
    pub async fn disconnect_connector(
        &self,
        connection_id: &ConnectionId,
    ) -> Result<DisconnectConnectorInfo, EnvironmentClientError> {
        let req = proto::DisconnectConnectorRequest {
            connection_id: connection_id.to_string(),
        }
        .encode_to_vec();
        match self
            .unary_rpc_bytes_once(DISCONNECT_CONNECTOR_PATH, req, DISCONNECT_TIMEOUT)
            .await
        {
            Ok(bytes) => decode_disconnected(&bytes),
            Err(err) if err.domain_code() == Some(CONNECTION_NOT_FOUND) => {
                Ok(DisconnectConnectorInfo::default())
            }
            Err(err) => Err(err),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connection(id: &str, connector_id: &str, account: &str) -> proto::ConnectionView {
        proto::ConnectionView {
            id: id.into(),
            connector_id: connector_id.into(),
            kind: "catalog".into(),
            external_account_label: account.into(),
            status: "active".into(),
            authorized_at: Some(7),
            ..Default::default()
        }
    }

    fn grant(bot_id: &str, connection_id: &str, level: &str) -> proto::ConnectionGrant {
        proto::ConnectionGrant {
            bot_id: bot_id.into(),
            connection_id: connection_id.into(),
            level: level.into(),
            updated_at: 1,
        }
    }

    #[test]
    fn services_come_as_the_catalog_lists_them_and_added_servers_after_them() {
        let entry = |id: &str, name: &str| proto::ConnectorCatalogEntry {
            id: id.into(),
            name: name.into(),
            mark: id.into(),
            ..Default::default()
        };
        let bytes = proto::ListConnectorsResponse {
            catalog: vec![entry("github", "GitHub"), entry("linear", "Linear")],
            connections: vec![
                proto::ConnectionView {
                    id: "wiki".into(),
                    connector_id: "mcp".into(),
                    kind: "owner_added".into(),
                    display_name: "Acme\u{202e}wiki".into(),
                    status: "changed".into(),
                    server_url: Some("https://wiki.acme.example/mcp".into()),
                    ..Default::default()
                },
                proto::ConnectionView {
                    status: "reauth_required".into(),
                    ..connection("linear", "linear", "Payments")
                },
                connection("b", "github", "zio-314"),
                connection("a", "github", "zio-314"),
                proto::ConnectionView {
                    status: "from_the_future".into(),
                    ..connection("later", "linear", "")
                },
            ],
            grants: vec![
                grant("iris", "wiki", "write"),
                grant("nova", "wiki", "off"),
                grant("nova", "a", "read"),
            ],
            ..Default::default()
        }
        .encode_to_vec();

        let rows = decode_connectors(&bytes).unwrap().connections;

        let shown: Vec<_> = rows
            .iter()
            .map(|row| {
                (
                    row.id.as_str(),
                    &*row.name,
                    &*row.account,
                    row.since,
                    row.state,
                )
            })
            .collect();
        assert_eq!(
            shown,
            [
                (
                    "a",
                    "GitHub",
                    "zio-314",
                    Some(7),
                    ConnectionState::Connected
                ),
                (
                    "b",
                    "GitHub",
                    "zio-314",
                    Some(7),
                    ConnectionState::Connected
                ),
                (
                    "linear",
                    "Linear",
                    "Payments",
                    None,
                    ConnectionState::Expired
                ),
                (
                    "wiki",
                    "Acme\\u{202e}wiki",
                    "wiki.acme.example",
                    None,
                    ConnectionState::Changed
                ),
            ]
        );
        let used = |id: &'static str, level| ConnectionUseInfo {
            bot_id: BotId::from_static(id),
            level,
        };
        assert_eq!(rows[0].uses, [used("nova", ConnectionLevel::Read)]);
        assert_eq!(rows[3].uses, [used("iris", ConnectionLevel::Write)]);
        assert!(rows[3].added_by_url && rows[3].can_sign_in);
    }

    #[test]
    fn what_is_left_to_do_at_the_service_is_kept() {
        let bytes = proto::DisconnectConnectorResponse {
            connection_id: "conn_1".into(),
            ended_grants: vec![],
            manual_revocation: Some(proto::ManualRevocation {
                message: "Linear did not confirm that the sign-in ended.".into(),
                url: Some("https://linear.app/settings".into()),
            }),
        }
        .encode_to_vec();

        let left = decode_disconnected(&bytes).unwrap().manual_revocation;

        assert_eq!(
            left.and_then(|manual| manual.url).as_deref(),
            Some("https://linear.app/settings")
        );
        assert_eq!(
            decode_disconnected(&[]).unwrap(),
            DisconnectConnectorInfo::default()
        );
    }
}
