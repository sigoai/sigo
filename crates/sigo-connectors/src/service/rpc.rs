//! Generated `sigo.connectors.v2.ConnectorsService` implementation.

use super::{
    ApproveMcpDriftRequest, ApproveMcpDriftResponse, Arc, CompleteConnectorOAuthRequest,
    CompleteConnectorOAuthResponse, ConnectConnectorTokenRequest, ConnectConnectorTokenResponse,
    ConnectorsService, ConnectorsServiceState, ConversationKind, DisconnectConnectorRequest,
    DisconnectConnectorResponse, ExecuteConnectorToolRequest, ExecuteConnectorToolResponse,
    InspectMcpServerRequest, InspectMcpServerResponse, ListConnectorsRequest,
    ListConnectorsResponse, PollConnectorDeviceSignInRequest, PollConnectorDeviceSignInResponse,
    RefreshMcpServerRequest, RefreshMcpServerResponse, RemoveMcpServerRequest,
    RemoveMcpServerResponse, RpcAuthorizer, SaveMcpServerRequest, SaveMcpServerResponse,
    SetConnectionGrantRequest, SetConnectionGrantResponse, StartConnectorDeviceSignInRequest,
    StartConnectorDeviceSignInResponse, StartConnectorOAuthRequest, StartConnectorOAuthResponse,
    Trailer, WorkbenchCall, internal_err,
};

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
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.list_connectors(&request))
            .await
            .map_err(internal_err)?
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

    async fn start_connector_device_sign_in(
        &self,
        _caller: A::WorkbenchCtx,
        request: StartConnectorDeviceSignInRequest,
    ) -> Result<StartConnectorDeviceSignInResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.start_device_sign_in(request).await
    }

    async fn poll_connector_device_sign_in(
        &self,
        _caller: A::WorkbenchCtx,
        request: PollConnectorDeviceSignInRequest,
    ) -> Result<PollConnectorDeviceSignInResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.poll_device_sign_in(request).await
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
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.disconnect(&request))
            .await
            .map_err(internal_err)?
    }

    async fn set_connection_grant(
        &self,
        _caller: A::WorkbenchCtx,
        request: SetConnectionGrantRequest,
    ) -> Result<SetConnectionGrantResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.set_grant(request))
            .await
            .map_err(internal_err)?
    }

    async fn execute_connector_tool(
        &self,
        _caller: A::WorkbenchCtx,
        request: ExecuteConnectorToolRequest,
    ) -> Result<ExecuteConnectorToolResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        // An app that calls a tool itself acts for the owner.
        self.state
            .execute_tool(ConversationKind::Owner, request)
            .await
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
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.remove_mcp_server(request))
            .await
            .map_err(internal_err)?
    }
}
