//! Connectors wire projections and request parsing.

use std::borrow::Cow;

use sigo_protocol::connectors::v2 as wire;
use sigo_types::id::{ExternalAccountId, IdError};
use sigo_types::secret::SecretString;

use crate::ConnectorsError;
use crate::catalog::CatalogEntry;
use crate::mcp_manifest::{McpFrozenManifest, McpFrozenTool, McpManifestDiff, McpToolDriftItem};
use crate::policy::GrantLevel;
use crate::service::{
    AddMcpServer, ApproveMcpDrift, ConnectToken, ConnectorFailureKind, ConnectorList,
    ConnectorToolInput, ConnectorToolResult, DeviceSignInProgress, DeviceSignInStart, Disconnected,
    FinishedPage, GrantChange, ManualRevocation, OAuthStart, RefreshedMcpServer, ServerOutcome,
    ServerSignIn, StartOAuth, parse_server_address,
};
use crate::store::{Connected, SignInRequest, StoredConnection, StoredGrant};

impl From<StoredConnection> for wire::ConnectionView {
    fn from(value: StoredConnection) -> Self {
        Self {
            id: value.id.into_inner(),
            environment_id: value.environment_id.into_inner(),
            connector_id: value.connector_id.into_inner(),
            kind: value.kind,
            display_name: value.display_name,
            external_account_id: value
                .external_account_id
                .map(ExternalAccountId::into_inner)
                .unwrap_or_default(),
            external_account_label: value.external_account_label,
            scopes: value.scopes,
            status: value.status,
            last_error: value.last_error,
            authorized_at: value.authorized_at,
            updated_at: value.updated_at,
            server_url: value.server_url,
            mcp_manifest: value.mcp_manifest.map(Into::into),
        }
    }
}

impl From<StoredGrant> for wire::ConnectionGrant {
    fn from(value: StoredGrant) -> Self {
        Self {
            bot_id: value.bot_id.into_inner(),
            connection_id: value.connection_id.into_inner(),
            level: value.level,
            updated_at: value.updated_at,
        }
    }
}

impl From<&CatalogEntry> for wire::ConnectorCatalogEntry {
    fn from(entry: &CatalogEntry) -> Self {
        let owned = |values: &[&str]| values.iter().map(|value| (*value).to_owned()).collect();
        Self {
            id: entry.id.to_string(),
            name: entry.name.to_owned(),
            description: entry.description.to_owned(),
            category: entry.category.to_owned(),
            mark: entry.mark.to_owned(),
            server_url: entry.server_url.clone().into_owned(),
            sign_in: owned(entry.sign_in),
            own_write_tools: owned(entry.own_write_tools),
            access_url: entry.access_url.clone().map(Cow::into_owned),
        }
    }
}

impl From<McpFrozenManifest> for wire::McpFrozenManifest {
    fn from(value: McpFrozenManifest) -> Self {
        Self {
            connection_id: value.connection_id.into_inner(),
            server_url: value.server_url,
            server_name: value.server_name,
            approved_at: value.approved_at,
            approved_by: value.approved_by,
            manifest_hash: value.manifest_hash,
            last_checked_at: value.last_checked_at,
            has_drift: value.has_drift,
            tools: value.tools.into_iter().map(Into::into).collect(),
            live_manifest_hash: value.live_manifest_hash,
        }
    }
}

impl From<McpFrozenTool> for wire::McpFrozenTool {
    fn from(value: McpFrozenTool) -> Self {
        Self {
            name: value.name,
            description: value.description,
            input_schema_json: value.input_schema_json,
            schema_hash: value.schema_hash,
            effect: value.effect,
            enabled: value.enabled,
            drifted: value.drifted,
            drift_summary: value.drift_summary,
            live_description: value.live_description,
            live_input_schema_json: value.live_input_schema_json,
            live_schema_hash: value.live_schema_hash,
            live_effect: value.live_effect,
            drift_kind: value.drift_kind,
        }
    }
}

impl From<McpManifestDiff> for wire::McpManifestDiff {
    fn from(value: McpManifestDiff) -> Self {
        Self {
            has_drift: value.has_drift,
            items: value.items.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<McpToolDriftItem> for wire::McpToolDriftItem {
    fn from(value: McpToolDriftItem) -> Self {
        Self {
            tool_name: value.tool_name,
            kind: value.kind,
            frozen_description: value.frozen_description,
            live_description: value.live_description,
            frozen_schema_hash: value.frozen_schema_hash,
            live_schema_hash: value.live_schema_hash,
            frozen_effect: value.frozen_effect,
            live_effect: value.live_effect,
        }
    }
}

/// Parses an identifier of a request, or refuses the request with `message`.
pub(crate) fn id<T>(raw: &str, message: &'static str) -> Result<T, ConnectorsError>
where
    T: for<'a> TryFrom<&'a str, Error = IdError>,
{
    T::try_from(raw).map_err(|source| ConnectorsError::InvalidId { message, source })
}

pub(crate) fn optional_id<T>(
    raw: Option<&str>,
    message: &'static str,
) -> Result<Option<T>, ConnectorsError>
where
    T: for<'a> TryFrom<&'a str, Error = IdError>,
{
    raw.map(|raw| id(raw, message)).transpose()
}

pub(crate) const INVALID_BOT: &str = "Invalid botId.";
pub(crate) const INVALID_CONNECTION: &str = "Invalid connectionId.";

fn grant_level(raw: &str) -> Result<GrantLevel, ConnectorsError> {
    GrantLevel::parse(raw)
        .ok_or_else(|| ConnectorsError::InvalidRequest("Invalid grant level.".to_owned()))
}

/// What the owner asks for when a sign-in to a catalog service starts.
fn sign_in_request(
    connector: &str,
    bot: Option<&str>,
    level: Option<&str>,
    reconnect: Option<&str>,
) -> Result<SignInRequest, ConnectorsError> {
    Ok(SignInRequest {
        connector_id: connector.parse().map_err(|_| {
            // The catalog has no entry with an id of another shape.
            ConnectorsError::InvalidRequest(format!("Unknown connector \"{connector}\"."))
        })?,
        bot_id: optional_id(bot, INVALID_BOT)?,
        grant_level: level.map(grant_level).transpose()?,
        from_proposal: false,
        reconnect: optional_id(reconnect, INVALID_CONNECTION)?,
    })
}

impl TryFrom<wire::StartConnectorOAuthRequest> for StartOAuth {
    type Error = ConnectorsError;

    fn try_from(req: wire::StartConnectorOAuthRequest) -> Result<Self, Self::Error> {
        Ok(Self {
            request: sign_in_request(
                &req.connector_id,
                req.bot_id.as_deref(),
                req.grant_level.as_deref(),
                req.reconnect_connection_id.as_deref(),
            )?,
            return_to: req.return_to,
        })
    }
}

impl TryFrom<wire::StartConnectorDeviceSignInRequest> for SignInRequest {
    type Error = ConnectorsError;

    fn try_from(req: wire::StartConnectorDeviceSignInRequest) -> Result<Self, Self::Error> {
        sign_in_request(
            &req.connector_id,
            req.bot_id.as_deref(),
            req.grant_level.as_deref(),
            req.reconnect_connection_id.as_deref(),
        )
    }
}

impl TryFrom<wire::ConnectConnectorTokenRequest> for ConnectToken {
    type Error = ConnectorsError;

    fn try_from(req: wire::ConnectConnectorTokenRequest) -> Result<Self, Self::Error> {
        Ok(Self {
            request: sign_in_request(
                &req.connector_id,
                req.bot_id.as_deref(),
                req.grant_level.as_deref(),
                req.reconnect_connection_id.as_deref(),
            )?,
            token: SecretString::new(req.token.trim().to_owned()),
        })
    }
}

impl From<wire::CompleteConnectorOAuthRequest> for FinishedPage {
    fn from(req: wire::CompleteConnectorOAuthRequest) -> Self {
        Self {
            state: req.state,
            code: req.code,
            error: req.error,
            issuer: req.issuer,
        }
    }
}

impl TryFrom<wire::SetConnectionGrantRequest> for GrantChange {
    type Error = ConnectorsError;

    fn try_from(req: wire::SetConnectionGrantRequest) -> Result<Self, Self::Error> {
        let invalid = "Invalid grant request.";
        Ok(Self {
            bot_id: id(&req.bot_id, invalid)?,
            connection_id: id(&req.connection_id, invalid)?,
            level: grant_level(&req.level)?,
        })
    }
}

impl TryFrom<wire::AddMcpServerRequest> for AddMcpServer {
    type Error = ConnectorsError;

    fn try_from(req: wire::AddMcpServerRequest) -> Result<Self, Self::Error> {
        use wire::add_mcp_server_request::SignIn;

        Ok(Self {
            address: parse_server_address(&req.server_url)?,
            bot_id: optional_id(req.bot_id.as_deref(), INVALID_BOT)?,
            sign_in: match req.sign_in {
                Some(SignIn::Discover(sign_in)) => ServerSignIn::Discover {
                    return_to: sign_in.return_to,
                },
                Some(SignIn::Token(sign_in)) => {
                    ServerSignIn::Token(SecretString::new(sign_in.token))
                }
                Some(SignIn::None(_)) => ServerSignIn::None,
                None => {
                    return Err(ConnectorsError::InvalidRequest(
                        "Choose how to sign in to the server.".to_owned(),
                    ));
                }
            },
        })
    }
}

impl TryFrom<wire::ApproveMcpDriftRequest> for ApproveMcpDrift {
    type Error = ConnectorsError;

    fn try_from(req: wire::ApproveMcpDriftRequest) -> Result<Self, Self::Error> {
        Ok(Self {
            connection_id: id(&req.connection_id, INVALID_CONNECTION)?,
            expected_manifest_hash: req.expected_manifest_hash,
            approved_by: req.approved_by,
        })
    }
}

impl TryFrom<wire::ExecuteConnectorToolRequest> for ConnectorToolInput {
    type Error = ConnectorsError;

    fn try_from(req: wire::ExecuteConnectorToolRequest) -> Result<Self, Self::Error> {
        let invalid = "Invalid execute tool request.";
        Ok(Self {
            bot_id: id(&req.bot_id, invalid)?,
            connection_id: id(&req.connection_id, invalid)?,
            tool_name: req.tool_name,
            args_json: req.args_json,
            tainted: req.tainted.unwrap_or(false),
            guardrail_approved: req.guardrail_approved.unwrap_or(false),
            approved_rule: None,
        })
    }
}

impl From<ConnectorToolResult> for wire::ExecuteConnectorToolResponse {
    fn from(result: ConnectorToolResult) -> Self {
        match result {
            ConnectorToolResult::Success {
                text,
                tainted,
                effect,
                data_json,
            } => Self {
                ok: true,
                text,
                tainted,
                effect,
                data_json,
                ..Self::default()
            },
            ConnectorToolResult::Failure(failure) => {
                let (outcome, diff) = match failure.kind {
                    ConnectorFailureKind::Denied
                    | ConnectorFailureKind::SignInEnded
                    | ConnectorFailureKind::TurnedOff => ("denied", None),
                    ConnectorFailureKind::Error => ("error", None),
                    ConnectorFailureKind::DriftBlocked(diff) => {
                        ("drift_blocked", diff.map(Into::into))
                    }
                };
                Self {
                    outcome: outcome.to_owned(),
                    code: failure.code,
                    message: failure.message,
                    text: failure.text,
                    tainted: failure.tainted,
                    diff,
                    ..Self::default()
                }
            }
            ConnectorToolResult::NeedsApproval(approval) => Self {
                outcome: "park_for_decision".to_owned(),
                code: approval.code,
                message: approval.message,
                intent_hash: Some(approval.intent_hash),
                ..Self::default()
            },
        }
    }
}

impl From<ConnectorList> for wire::ListConnectorsResponse {
    fn from(list: ConnectorList) -> Self {
        Self {
            environment_id: list.environment_id.into_inner(),
            catalog: list.catalog.iter().map(Into::into).collect(),
            connections: list.connections.into_iter().map(Into::into).collect(),
            grants: list.grants.into_iter().map(Into::into).collect(),
            added_server_limit: list
                .added_servers
                .map(|(plan, used)| wire::AddedServerLimit {
                    plan: plan.name,
                    servers: plan.servers,
                    used,
                }),
        }
    }
}

impl From<OAuthStart> for wire::StartConnectorOAuthResponse {
    fn from(value: OAuthStart) -> Self {
        Self {
            state: value.state,
            authorize_url: value.authorize_url,
            redirect_uri: value.redirect_uri,
            expires_at: value.expires_at,
        }
    }
}

impl From<Connected> for wire::CompleteConnectorOAuthResponse {
    fn from(value: Connected) -> Self {
        Self {
            connection: Some(value.connection.into()),
            grant: value.grant.map(Into::into),
        }
    }
}

impl From<Connected> for wire::ConnectConnectorTokenResponse {
    fn from(value: Connected) -> Self {
        Self {
            connection: Some(value.connection.into()),
            grant: value.grant.map(Into::into),
        }
    }
}

impl From<DeviceSignInStart> for wire::StartConnectorDeviceSignInResponse {
    fn from(value: DeviceSignInStart) -> Self {
        Self {
            sign_in_id: value.key,
            user_code: value.user_code,
            verification_url: value.verification_url,
            expires_at: value.expires_at,
            retry_after_ms: value.retry_after_ms,
        }
    }
}

impl From<DeviceSignInProgress> for wire::PollConnectorDeviceSignInResponse {
    fn from(value: DeviceSignInProgress) -> Self {
        use wire::poll_connector_device_sign_in_response::Outcome;

        Self {
            outcome: Some(match value {
                DeviceSignInProgress::Waiting { retry_after_ms } => {
                    Outcome::Waiting(wire::ConnectorDeviceSignInWaiting { retry_after_ms })
                }
                DeviceSignInProgress::Done {
                    connected,
                    choose_access_retry_after_ms,
                } => Outcome::Done(Box::new(wire::ConnectorDeviceSignInDone {
                    connection: Some(connected.connection.into()),
                    grant: connected.grant.map(Into::into),
                    choose_access_retry_after_ms,
                })),
            }),
        }
    }
}

impl From<ManualRevocation> for wire::ManualRevocation {
    fn from(value: ManualRevocation) -> Self {
        Self {
            message: value.message,
            url: value.url,
        }
    }
}

impl From<Disconnected> for wire::DisconnectConnectorResponse {
    fn from(value: Disconnected) -> Self {
        Self {
            connection_id: value.connection_id.into_inner(),
            ended_grants: value.ended_grants.into_iter().map(Into::into).collect(),
            manual_revocation: value.manual_revocation.map(Into::into),
        }
    }
}

impl From<ServerOutcome> for wire::AddMcpServerResponse {
    fn from(value: ServerOutcome) -> Self {
        use wire::add_mcp_server_response::Outcome;

        Self {
            outcome: Some(match value {
                ServerOutcome::Added(added) => Outcome::Added(Box::new(wire::McpServerAdded {
                    connection: Some(added.connection.into()),
                    grant: added.grant.map(Into::into),
                })),
                ServerOutcome::SignIn(started) => Outcome::SignIn(started.into()),
            }),
        }
    }
}

impl From<RefreshedMcpServer> for wire::RefreshMcpServerResponse {
    fn from(value: RefreshedMcpServer) -> Self {
        Self {
            connection: Some(value.connection.into()),
            manifest: Some(value.manifest.into()),
            diff: Some(value.diff.into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::service::{ConnectorApproval, ConnectorToolFailure};
    use prost::Message;

    #[test]
    fn tool_outcomes_preserve_optional_fields_and_wire_bytes() {
        let approved = wire::ExecuteConnectorToolResponse::from(
            ConnectorToolResult::NeedsApproval(ConnectorApproval {
                code: "rule".to_owned(),
                message: "Ask".to_owned(),
                intent_hash: "hash".to_owned(),
                connection_name: "Linear".to_owned(),
            }),
        );
        assert_eq!(
            approved.encode_to_vec(),
            b"\x32\x11park_for_decision\x3a\x04rule\x42\x03Ask\x52\x04hash"
        );
        assert_eq!(
            approved,
            wire::ExecuteConnectorToolResponse {
                outcome: "park_for_decision".to_owned(),
                code: "rule".to_owned(),
                message: "Ask".to_owned(),
                intent_hash: Some("hash".to_owned()),
                ..Default::default()
            }
        );
        let missing = wire::ExecuteConnectorToolResponse::from(ConnectorToolResult::Failure(
            ConnectorToolFailure {
                kind: ConnectorFailureKind::DriftBlocked(None),
                code: "mcp_manifest_missing".to_owned(),
                message: "Missing".to_owned(),
                text: String::new(),
                tainted: false,
            },
        ));
        assert_eq!(
            missing,
            wire::ExecuteConnectorToolResponse {
                outcome: "drift_blocked".to_owned(),
                code: "mcp_manifest_missing".to_owned(),
                message: "Missing".to_owned(),
                ..Default::default()
            }
        );
    }
}
