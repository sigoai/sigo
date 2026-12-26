//! Typed desktop client for the part of `sigo.connectors.v2.ConnectorsService` that native Settings
//! uses: the sign-ins of a computer, and ending one (ADR-0107, SIGO-1364).
//!
//! Signing in and reviewing a server stay in the Web dialog, which Settings opens.

use std::time::Duration;

use prost::Message as _;
use serde::{Deserialize, Serialize};
use sigo_protocol::connectors::v2 as proto;
use sigo_types::error::codes::CONNECTION_NOT_FOUND;
use sigo_types::reveal::reveal_hidden_characters;

use crate::EnvironmentClient;
use crate::error::{CallError, EnvironmentClientError};

const LIST_CONNECTORS_PATH: &str = "/sigo.connectors.v2.ConnectorsService/ListConnectors";
const DISCONNECT_CONNECTOR_PATH: &str = "/sigo.connectors.v2.ConnectorsService/DisconnectConnector";
/// The computer first asks the service to end the sign-in, and waits up to ten seconds for it.
const DISCONNECT_TIMEOUT: Duration = Duration::from_secs(30);

/// The sign-ins of one computer and the Bots that use them.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorsInfo {
    /// The services that this computer lists, in its order.
    pub catalog: Vec<ConnectorServiceInfo>,
    pub connections: Vec<ConnectionInfo>,
    pub grants: Vec<ConnectionGrantInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorServiceInfo {
    pub id: String,
    pub name: String,
    pub mark: String,
    /// The page of the service where the owner chooses what it shares, such as repositories.
    pub access_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInfo {
    pub id: String,
    pub connector_id: String,
    /// `catalog` or `owner_added`.
    pub kind: String,
    /// From the service or the server, with hidden characters shown.
    pub display_name: String,
    pub account: String,
    /// `active`, `unreviewed`, `changed` or `reauth_required`.
    pub status: String,
    pub authorized_at: Option<i64>,
    pub server_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionGrantInfo {
    pub bot_id: String,
    pub connection_id: String,
    /// `off`, `read` or `write`.
    pub level: String,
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
    Ok(ConnectorsInfo {
        catalog: resp
            .catalog
            .into_iter()
            .map(|entry| ConnectorServiceInfo {
                id: entry.id,
                name: entry.name,
                mark: entry.mark,
                access_url: entry.access_url,
            })
            .collect(),
        connections: resp
            .connections
            .into_iter()
            .map(|connection| ConnectionInfo {
                id: connection.id,
                connector_id: connection.connector_id,
                kind: connection.kind,
                display_name: reveal_hidden_characters(&connection.display_name).into(),
                account: reveal_hidden_characters(&connection.external_account_label).into(),
                status: connection.status,
                authorized_at: connection.authorized_at,
                server_url: connection.server_url,
            })
            .collect(),
        grants: resp
            .grants
            .into_iter()
            .map(|grant| ConnectionGrantInfo {
                bot_id: grant.bot_id,
                connection_id: grant.connection_id,
                level: grant.level,
            })
            .collect(),
    })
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
        connection_id: &str,
    ) -> Result<DisconnectConnectorInfo, EnvironmentClientError> {
        let req = proto::DisconnectConnectorRequest {
            connection_id: connection_id.to_owned(),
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

    #[test]
    fn a_name_from_a_server_shows_its_hidden_characters() {
        let bytes = proto::ListConnectorsResponse {
            connections: vec![proto::ConnectionView {
                id: "conn_1".into(),
                kind: "owner_added".into(),
                display_name: "Acme\u{202e}wiki".into(),
                status: "changed".into(),
                server_url: Some("https://wiki.acme.example/mcp".into()),
                ..Default::default()
            }],
            grants: vec![proto::ConnectionGrant {
                bot_id: "bot_iris".into(),
                connection_id: "conn_1".into(),
                level: "write".into(),
                updated_at: 1,
            }],
            ..Default::default()
        }
        .encode_to_vec();

        let info = decode_connectors(&bytes).unwrap();

        assert_eq!(info.connections[0].display_name, "Acme\\u{202e}wiki");
        assert_eq!(info.connections[0].status, "changed");
        assert_eq!(info.grants[0].bot_id, "bot_iris");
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
