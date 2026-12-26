//! Generated `sigo.connectors.v1.ConnectorsService` implementation.

use super::{
    ApproveMcpDriftRequest, ApproveMcpDriftResponse, Arc, CompleteConnectorOAuthRequest,
    CompleteConnectorOAuthResponse, ConnectConnectorTokenRequest, ConnectConnectorTokenResponse,
    ConnectorsService, ConnectorsServiceState, DisconnectConnectorRequest,
    DisconnectConnectorResponse, ExecuteConnectorToolRequest, ExecuteConnectorToolResponse,
    InspectMcpServerRequest, InspectMcpServerResponse, ListConnectorsRequest,
    ListConnectorsResponse, RefreshMcpServerRequest, RefreshMcpServerResponse,
    RemoveMcpServerRequest, RemoveMcpServerResponse, RpcAuthorizer, SaveMcpServerRequest,
    SaveMcpServerResponse, SetConnectionGrantRequest, SetConnectionGrantResponse,
    StartConnectorOAuthRequest, StartConnectorOAuthResponse, Trailer, WorkbenchCall,
};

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
        self.state.list_connectors(&request).await
    }

    async fn start_connector_o_auth(
        &self,
        _caller: A::WorkbenchCtx,
        request: StartConnectorOAuthRequest,
    ) -> Result<StartConnectorOAuthResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.start_oauth(request).await
    }

    async fn complete_connector_o_auth(
        &self,
        _caller: A::WorkbenchCtx,
        request: CompleteConnectorOAuthRequest,
    ) -> Result<CompleteConnectorOAuthResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.complete_oauth(request).await
    }

    async fn connect_connector_token(
        &self,
        _caller: A::WorkbenchCtx,
        request: ConnectConnectorTokenRequest,
    ) -> Result<ConnectConnectorTokenResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.connect_with_token(request).await
    }

    async fn disconnect_connector(
        &self,
        _caller: A::WorkbenchCtx,
        request: DisconnectConnectorRequest,
    ) -> Result<DisconnectConnectorResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.disconnect(&request).await
    }

    async fn set_connection_grant(
        &self,
        _caller: A::WorkbenchCtx,
        request: SetConnectionGrantRequest,
    ) -> Result<SetConnectionGrantResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.set_grant(request).await
    }

    async fn execute_connector_tool(
        &self,
        _caller: A::WorkbenchCtx,
        request: ExecuteConnectorToolRequest,
    ) -> Result<ExecuteConnectorToolResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.execute_tool(request).await
    }

    async fn inspect_mcp_server(
        &self,
        _caller: A::WorkbenchCtx,
        request: InspectMcpServerRequest,
    ) -> Result<InspectMcpServerResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.inspect_mcp_server(request).await
    }

    async fn save_mcp_server(
        &self,
        _caller: A::WorkbenchCtx,
        request: SaveMcpServerRequest,
    ) -> Result<SaveMcpServerResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.save_mcp_server(request).await
    }

    async fn refresh_mcp_server(
        &self,
        _caller: A::WorkbenchCtx,
        request: RefreshMcpServerRequest,
    ) -> Result<RefreshMcpServerResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.refresh_mcp_server(request).await
    }

    async fn approve_mcp_drift(
        &self,
        _caller: A::WorkbenchCtx,
        request: ApproveMcpDriftRequest,
    ) -> Result<ApproveMcpDriftResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.approve_mcp_drift(request).await
    }

    async fn remove_mcp_server(
        &self,
        _caller: A::WorkbenchCtx,
        request: RemoveMcpServerRequest,
    ) -> Result<RemoveMcpServerResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.remove_mcp_server(request).await
    }
}

use super::{BotId, ConnectionId, invalid_request};
pub(super) fn parse_bot_id(raw: Option<&str>) -> Result<Option<BotId>, Trailer> {
    raw.map(BotId::try_from)
        .transpose()
        .map_err(|_| invalid_request("Invalid botId."))
}

pub(super) fn parse_connection_id(raw: &str) -> Result<ConnectionId, Trailer> {
    raw.parse()
        .map_err(|_| invalid_request("Invalid connectionId."))
}

pub(super) fn parse_tool_ids(
    req: &super::ExecuteConnectorToolRequest,
) -> Result<(BotId, ConnectionId), Trailer> {
    let bot_id = req
        .bot_id
        .parse()
        .map_err(|_| invalid_request("Invalid botId."))?;
    Ok((bot_id, parse_connection_id(&req.connection_id)?))
}
