//! Connectors wire projections and request parsing.

use crate::ConnectorsError;
use crate::catalog::{ConnectorManifest, ConnectorToolManifest, get_connector_manifest};
use crate::http::assert_allowed_connector_url;
use crate::mcp_manifest::{McpFrozenManifest, McpFrozenTool, McpManifestDiff, McpToolDriftItem};
use crate::service::{
    ApproveMcpDrift, ConnectToken, Connected, ConnectorFailureKind, ConnectorList,
    ConnectorToolInput, ConnectorToolResult, GrantChange, InspectedMcpTool, McpInspection,
    OAuthStart, RefreshedMcpServer, SaveMcpServer, SavedMcpServer, StartOAuth,
    is_valid_grant_level,
};
use crate::store::{StoredConnection, StoredGrant};
use sigo_protocol::connectors::v1 as wire;
use sigo_types::id::{BotId, ConnectionId, ConnectorId};
use sigo_types::secret::SecretString;
use url::Url;

impl From<StoredConnection> for wire::ConnectionView {
    fn from(value: StoredConnection) -> Self {
        Self {
            id: value.id.into_inner(),
            environment_id: value.environment_id.into_inner(),
            connector_id: value.connector_id.into_inner(),
            kind: value.kind,
            display_name: value.display_name,
            external_account_id: value.external_account_id.into_inner(),
            external_account_label: value.external_account_label,
            api_base_url: value.api_base_url,
            scopes: value.scopes,
            status: value.status,
            last_error: value.last_error,
            mcp_server_url: value.mcp_server_url,
            has_authorized_at: value.has_authorized_at,
            authorized_at: value.authorized_at,
            updated_at: value.updated_at,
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
            own_write_auto: value.own_write_auto,
            updated_at: value.updated_at,
        }
    }
}

impl From<ConnectorManifest> for wire::ConnectorManifest {
    fn from(value: ConnectorManifest) -> Self {
        Self {
            id: value.id.into_inner(),
            name: value.name,
            short_code: value.short_code,
            summary: value.summary,
            kind: value.kind,
            supports_oauth: value.supports_oauth,
            supports_token: value.supports_token,
            default_api_base_url: value.default_api_base_url,
            oauth_authorize_url: value.oauth_authorize_url,
            oauth_token_url: value.oauth_token_url,
            default_scopes: value.default_scopes,
            tools: value.tools.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<ConnectorToolManifest> for wire::ConnectorToolManifest {
    fn from(value: ConnectorToolManifest) -> Self {
        Self {
            name: value.name,
            title: value.title,
            description: value.description,
            effect: value.effect,
            provider_action: value.provider_action,
            input_schema_json: value.input_schema_json,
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

fn bot_id(raw: &str) -> Result<BotId, ConnectorsError> {
    raw.parse().map_err(|source| ConnectorsError::InvalidId {
        message: "Invalid botId.",
        source,
    })
}

pub(crate) fn optional_bot_id(raw: Option<&str>) -> Result<Option<BotId>, ConnectorsError> {
    raw.map(bot_id).transpose()
}

pub(crate) fn connection_id(raw: &str) -> Result<ConnectionId, ConnectorsError> {
    raw.parse().map_err(|source| ConnectorsError::InvalidId {
        message: "Invalid connectionId.",
        source,
    })
}

impl TryFrom<wire::ExecuteConnectorToolRequest> for ConnectorToolInput {
    type Error = ConnectorsError;

    fn try_from(request: wire::ExecuteConnectorToolRequest) -> Result<Self, Self::Error> {
        Ok(Self {
            bot_id: bot_id(&request.bot_id)?,
            connection_id: connection_id(&request.connection_id)?,
            tool_name: request.tool_name,
            args_json: request.args_json,
            tainted: request.tainted.unwrap_or(false),
            guardrail_approved: request.guardrail_approved.unwrap_or(false),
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
                    ConnectorFailureKind::Denied => ("denied", None),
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

fn first_party(raw: &str) -> Result<ConnectorManifest, ConnectorsError> {
    let id: ConnectorId = raw.parse().map_err(|source| ConnectorsError::InvalidId {
        message: "Invalid connectorId.",
        source,
    })?;
    get_connector_manifest(&id)
        .ok_or_else(|| ConnectorsError::InvalidRequest(format!("Unknown connector \"{id}\".")))
}

fn grant_level(level: Option<String>) -> Result<Option<String>, ConnectorsError> {
    if level
        .as_deref()
        .is_some_and(|level| !is_valid_grant_level(level))
    {
        return Err(ConnectorsError::InvalidRequest(
            "Invalid grantLevel.".to_owned(),
        ));
    }
    Ok(level)
}

pub(crate) fn bearer(raw: Option<&str>) -> Option<SecretString> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| SecretString::new(s.to_owned()))
}

impl TryFrom<wire::StartConnectorOAuthRequest> for StartOAuth {
    type Error = ConnectorsError;

    fn try_from(req: wire::StartConnectorOAuthRequest) -> Result<Self, Self::Error> {
        let manifest = first_party(&req.connector_id)?;
        let bot_id = optional_bot_id(req.bot_id.as_deref())?;
        let grant_level = grant_level(req.grant_level)?;
        let return_to =
            Url::parse(&req.return_to).map_err(|source| ConnectorsError::InvalidUrl {
                message: "Invalid returnTo URL.",
                source,
            })?;
        let authorize_base = req
            .authorize_url_override
            .unwrap_or_else(|| manifest.oauth_authorize_url.clone());
        let token_url = req
            .token_url_override
            .unwrap_or_else(|| manifest.oauth_token_url.clone());
        let api_base_url = req
            .api_base_url_override
            .unwrap_or_else(|| manifest.default_api_base_url.clone());
        assert_allowed_connector_url(&authorize_base)?;
        assert_allowed_connector_url(&token_url)?;
        assert_allowed_connector_url(&api_base_url)?;
        let client_id = req
            .client_id
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("sigo-{}", manifest.id))
            .parse()
            .map_err(|source| ConnectorsError::InvalidId {
                message: "Invalid clientId.",
                source,
            })?;
        Ok(Self {
            manifest,
            bot_id,
            grant_level,
            return_to,
            authorize_base,
            token_url,
            api_base_url,
            client_id,
            own_write_auto: req.own_write_auto.unwrap_or(true),
            scopes: req.scopes,
            relay_origin: req.relay_origin,
        })
    }
}

impl TryFrom<wire::ConnectConnectorTokenRequest> for ConnectToken {
    type Error = ConnectorsError;

    fn try_from(req: wire::ConnectConnectorTokenRequest) -> Result<Self, Self::Error> {
        let manifest = first_party(&req.connector_id)?;
        let token = SecretString::new(req.token.trim().to_owned());
        if !(1..=4096).contains(&token.expose_secret().len()) {
            return Err(ConnectorsError::InvalidRequest(
                "Token must be 1..=4096 characters.".to_owned(),
            ));
        }
        Ok(Self {
            manifest,
            token,
            bot_id: optional_bot_id(req.bot_id.as_deref())?,
            grant_level: grant_level(req.grant_level)?,
            own_write_auto: req.own_write_auto.unwrap_or(true),
            api_base_url_override: req.api_base_url_override,
            display_name: req.display_name,
        })
    }
}

impl TryFrom<wire::SetConnectionGrantRequest> for GrantChange {
    type Error = ConnectorsError;

    fn try_from(req: wire::SetConnectionGrantRequest) -> Result<Self, Self::Error> {
        Ok(Self {
            bot_id: bot_id(&req.bot_id)?,
            connection_id: connection_id(&req.connection_id)?,
            level: req.level,
            own_write_auto: req.own_write_auto,
        })
    }
}

impl TryFrom<wire::SaveMcpServerRequest> for SaveMcpServer {
    type Error = ConnectorsError;

    fn try_from(req: wire::SaveMcpServerRequest) -> Result<Self, Self::Error> {
        let normalized_url = assert_allowed_connector_url(&req.server_url)?.to_string();
        let server_name = req.server_name.trim().to_owned();
        if server_name.is_empty() || server_name.len() > 120 {
            return Err(ConnectorsError::InvalidRequest(
                "MCP serverName must be 1..=120 characters.".to_owned(),
            ));
        }
        if req.expected_manifest_hash.len() < 16 {
            return Err(ConnectorsError::InvalidRequest(
                "Invalid expectedManifestHash.".to_owned(),
            ));
        }
        Ok(Self {
            server_url: req.server_url,
            normalized_url,
            server_name,
            expected_manifest_hash: req.expected_manifest_hash,
            bot_id: optional_bot_id(req.bot_id.as_deref())?,
            grant_level: grant_level(req.grant_level)?,
            own_write_auto: req.own_write_auto.unwrap_or(false),
            bearer_token: bearer(req.bearer_token.as_deref()),
            approved_by: req.approved_by,
        })
    }
}

impl TryFrom<wire::ApproveMcpDriftRequest> for ApproveMcpDrift {
    type Error = ConnectorsError;

    fn try_from(req: wire::ApproveMcpDriftRequest) -> Result<Self, Self::Error> {
        Ok(Self {
            connection_id: connection_id(&req.connection_id)?,
            expected_manifest_hash: req.expected_manifest_hash,
            approved_by: req.approved_by,
        })
    }
}

impl From<ConnectorList> for wire::ListConnectorsResponse {
    fn from(list: ConnectorList) -> Self {
        Self {
            environment_id: list.environment_id.into_inner(),
            catalog: list.catalog.into_iter().map(Into::into).collect(),
            connections: list.connections.into_iter().map(Into::into).collect(),
            grants: list.grants.into_iter().map(Into::into).collect(),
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

impl From<InspectedMcpTool> for wire::InspectedMcpTool {
    fn from(tool: InspectedMcpTool) -> Self {
        Self {
            name: tool.name,
            description: tool.description,
            wrapped_description: tool.wrapped_description,
            input_schema_json: tool.input_schema_json,
            schema_hash: tool.schema_hash,
            effect: tool.effect,
        }
    }
}

impl From<McpInspection> for wire::InspectMcpServerResponse {
    fn from(value: McpInspection) -> Self {
        Self {
            server_url: value.server_url,
            server_name: value.server_name,
            manifest_hash: value.manifest_hash,
            tools: value.tools.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<Connected> for wire::ConnectConnectorTokenResponse {
    fn from(value: Connected) -> Self {
        Self {
            connection: Some(value.connection.into()),
            updated_existing: value.updated_existing,
            grant: value.grant.map(Into::into),
        }
    }
}

impl From<Connected> for wire::CompleteConnectorOAuthResponse {
    fn from(value: Connected) -> Self {
        Self {
            connection: Some(value.connection.into()),
            updated_existing: value.updated_existing,
            grant: value.grant.map(Into::into),
        }
    }
}

impl From<SavedMcpServer> for wire::SaveMcpServerResponse {
    fn from(value: SavedMcpServer) -> Self {
        Self {
            connection: Some(value.connection.into()),
            manifest: Some(value.manifest.into()),
            grant: value.grant.map(Into::into),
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
