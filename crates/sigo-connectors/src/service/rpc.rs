//! Generated `sigo.connectors.v1.ConnectorsService` implementation.

use sigo_protocol::connectors::v1::{
    ApproveMcpDriftRequest, ApproveMcpDriftResponse, CompleteConnectorOAuthRequest,
    CompleteConnectorOAuthResponse, ConnectConnectorTokenRequest, ConnectConnectorTokenResponse,
    ConnectorsService, DisconnectConnectorRequest, DisconnectConnectorResponse,
    ExecuteConnectorToolRequest, ExecuteConnectorToolResponse, InspectMcpServerRequest,
    InspectMcpServerResponse, ListConnectorsRequest, ListConnectorsResponse,
    RefreshMcpServerRequest, RefreshMcpServerResponse, RemoveMcpServerRequest,
    RemoveMcpServerResponse, SaveMcpServerRequest, SaveMcpServerResponse,
    SetConnectionGrantRequest, SetConnectionGrantResponse, StartConnectorOAuthRequest,
    StartConnectorOAuthResponse,
};
use sigo_rpc::{RpcAuthorizer, Trailer};
use sigo_types::error::IntoDomainError;
use std::sync::Arc;

use super::ConnectorsServiceState;
use crate::conversion::{bearer, connection_id, optional_bot_id};
use crate::{ConnectorsError, WorkbenchCall};

/// Generated RPC service adapter for `sigo.connectors.v1.ConnectorsService`.
pub struct ConnectorsRpc {
    state: Arc<ConnectorsServiceState>,
}

impl ConnectorsRpc {
    pub fn new(state: Arc<ConnectorsServiceState>) -> Self {
        Self { state }
    }
}

impl<A: RpcAuthorizer> ConnectorsService<A> for ConnectorsRpc
where
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn list_connectors(
        &self,
        _caller: A::WorkbenchCtx,
        request: ListConnectorsRequest,
    ) -> Result<ListConnectorsResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .list_connectors(optional_bot_id(request.bot_id.as_deref()).map_err(trailer)?)
            .await
            .map_err(trailer)
            .map(Into::into)
    }

    async fn start_connector_o_auth(
        &self,
        _caller: A::WorkbenchCtx,
        request: StartConnectorOAuthRequest,
    ) -> Result<StartConnectorOAuthResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .start_oauth(request.try_into().map_err(trailer)?)
            .await
            .map_err(trailer)
            .map(Into::into)
    }

    async fn complete_connector_o_auth(
        &self,
        _caller: A::WorkbenchCtx,
        request: CompleteConnectorOAuthRequest,
    ) -> Result<CompleteConnectorOAuthResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .complete_oauth(request.state, request.code)
            .await
            .map_err(trailer)
            .map(Into::into)
    }

    async fn connect_connector_token(
        &self,
        _caller: A::WorkbenchCtx,
        request: ConnectConnectorTokenRequest,
    ) -> Result<ConnectConnectorTokenResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .connect_with_token(request.try_into().map_err(trailer)?)
            .await
            .map_err(trailer)
            .map(Into::into)
    }

    async fn disconnect_connector(
        &self,
        _caller: A::WorkbenchCtx,
        request: DisconnectConnectorRequest,
    ) -> Result<DisconnectConnectorResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let connection = self
            .state
            .disconnect(connection_id(&request.connection_id).map_err(trailer)?)
            .await
            .map_err(trailer)?;
        Ok(DisconnectConnectorResponse {
            connection: Some(connection.into()),
        })
    }

    async fn set_connection_grant(
        &self,
        _caller: A::WorkbenchCtx,
        request: SetConnectionGrantRequest,
    ) -> Result<SetConnectionGrantResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let grant = self
            .state
            .set_grant(request.try_into().map_err(trailer)?)
            .await
            .map_err(trailer)?;
        Ok(SetConnectionGrantResponse {
            grant: Some(grant.into()),
        })
    }

    async fn execute_connector_tool(
        &self,
        _caller: A::WorkbenchCtx,
        request: ExecuteConnectorToolRequest,
    ) -> Result<ExecuteConnectorToolResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .execute_tool(request.try_into().map_err(trailer)?)
            .await
            .map_err(trailer)
            .map(Into::into)
    }

    async fn inspect_mcp_server(
        &self,
        _caller: A::WorkbenchCtx,
        request: InspectMcpServerRequest,
    ) -> Result<InspectMcpServerResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .inspect_mcp_server(request.server_url, bearer(request.bearer_token.as_deref()))
            .await
            .map_err(trailer)
            .map(Into::into)
    }

    async fn save_mcp_server(
        &self,
        _caller: A::WorkbenchCtx,
        request: SaveMcpServerRequest,
    ) -> Result<SaveMcpServerResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .save_mcp_server(request.try_into().map_err(trailer)?)
            .await
            .map_err(trailer)
            .map(Into::into)
    }

    async fn refresh_mcp_server(
        &self,
        _caller: A::WorkbenchCtx,
        request: RefreshMcpServerRequest,
    ) -> Result<RefreshMcpServerResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .refresh_mcp_server(connection_id(&request.connection_id).map_err(trailer)?)
            .await
            .map_err(trailer)
            .map(Into::into)
    }

    async fn approve_mcp_drift(
        &self,
        _caller: A::WorkbenchCtx,
        request: ApproveMcpDriftRequest,
    ) -> Result<ApproveMcpDriftResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let (connection, manifest) = self
            .state
            .approve_mcp_drift(request.try_into().map_err(trailer)?)
            .await
            .map_err(trailer)?;
        Ok(ApproveMcpDriftResponse {
            connection: Some(connection.into()),
            manifest: Some(manifest.into()),
        })
    }

    async fn remove_mcp_server(
        &self,
        _caller: A::WorkbenchCtx,
        request: RemoveMcpServerRequest,
    ) -> Result<RemoveMcpServerResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let connection_id = connection_id(&request.connection_id).map_err(trailer)?;
        self.state
            .remove_mcp_server(connection_id.clone())
            .await
            .map_err(trailer)?;
        Ok(RemoveMcpServerResponse {
            removed: true,
            connection_id: connection_id.into_inner(),
        })
    }
}

fn trailer(error: ConnectorsError) -> Trailer {
    error.into_domain_error().into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ConnectorHttpError;
    use sigo_rpc::StatusCode;
    use sigo_types::error::codes;
    use std::error::Error;

    #[test]
    fn http_errors_retain_the_source_and_project_the_original_message() {
        for (cause, expected) in [
            (
                ConnectorHttpError::AuthFailed {
                    status: 401,
                    message: "Reconnect.".to_owned(),
                },
                Trailer::error(
                    StatusCode::Unauthenticated,
                    codes::AUTH_FAILED,
                    "Reconnect.",
                ),
            ),
            (
                ConnectorHttpError::Upstream("Unavailable.".to_owned()),
                Trailer::error(
                    StatusCode::Unavailable,
                    codes::UPSTREAM_ERROR,
                    "Unavailable.",
                ),
            ),
            (
                ConnectorHttpError::InvalidUrl("Invalid URL.".to_owned()),
                Trailer::error(
                    StatusCode::InvalidArgument,
                    codes::INVALID_REQUEST,
                    "Invalid URL.",
                ),
            ),
        ] {
            let error = ConnectorsError::from(cause);
            assert!(error.source().unwrap().is::<ConnectorHttpError>());
            assert_eq!(trailer(error), expected);
        }
    }
}
