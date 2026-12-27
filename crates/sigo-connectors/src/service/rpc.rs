//! Generated `sigo.connectors.v2.ConnectorsService` implementation. Every handler holds an activity
//! lease, so an idle exit never interrupts a sign-in, an inspection or a tool call.

use std::sync::Arc;

use sigo_protocol::connectors::v2::{
    AddMcpServerRequest, AddMcpServerResponse, ApproveMcpDriftRequest, ApproveMcpDriftResponse,
    CompleteConnectorOAuthRequest, CompleteConnectorOAuthResponse, ConnectConnectorTokenRequest,
    ConnectConnectorTokenResponse, ConnectorsService, DisconnectConnectorRequest,
    DisconnectConnectorResponse, ExecuteConnectorToolRequest, ExecuteConnectorToolResponse,
    ListConnectorsRequest, ListConnectorsResponse, PollConnectorDeviceSignInRequest,
    PollConnectorDeviceSignInResponse, RefreshMcpServerRequest, RefreshMcpServerResponse,
    SetConnectionGrantRequest, SetConnectionGrantResponse, StartConnectorDeviceSignInRequest,
    StartConnectorDeviceSignInResponse, StartConnectorOAuthRequest, StartConnectorOAuthResponse,
};
use sigo_rpc::{RpcAuthorizer, Trailer};
use sigo_types::error::IntoDomainError;

use super::ConnectorsServiceState;
use crate::conversion::{INVALID_BOT, INVALID_CONNECTION, id, optional_id};
use crate::{ConnectorsError, ConversationKind, WorkbenchCall};

/// Generated RPC service adapter for `sigo.connectors.v2.ConnectorsService`.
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
        let bot_id = optional_id(request.bot_id.as_deref(), INVALID_BOT).map_err(trailer)?;
        self.state
            .list_connectors(bot_id)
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
            .complete_oauth(request.into())
            .await
            .map_err(trailer)
            .map(Into::into)
    }

    async fn start_connector_device_sign_in(
        &self,
        _caller: A::WorkbenchCtx,
        request: StartConnectorDeviceSignInRequest,
    ) -> Result<StartConnectorDeviceSignInResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .start_device_sign_in(request.try_into().map_err(trailer)?)
            .await
            .map_err(trailer)
            .map(Into::into)
    }

    async fn poll_connector_device_sign_in(
        &self,
        _caller: A::WorkbenchCtx,
        request: PollConnectorDeviceSignInRequest,
    ) -> Result<PollConnectorDeviceSignInResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .poll_device_sign_in(request.sign_in_id)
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
        self.state
            .disconnect(id(&request.connection_id, INVALID_CONNECTION).map_err(trailer)?)
            .await
            .map_err(trailer)
            .map(Into::into)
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
        // An app that calls a tool itself acts for the owner.
        self.state
            .execute_tool(
                ConversationKind::Owner,
                request.try_into().map_err(trailer)?,
            )
            .await
            .map_err(trailer)
            .map(Into::into)
    }

    async fn add_mcp_server(
        &self,
        _caller: A::WorkbenchCtx,
        request: AddMcpServerRequest,
    ) -> Result<AddMcpServerResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .add_mcp_server(request.try_into().map_err(trailer)?)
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
            .refresh_mcp_server(id(&request.connection_id, INVALID_CONNECTION).map_err(trailer)?)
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
