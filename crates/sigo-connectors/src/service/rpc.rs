//! Generated `sigo.connectors.v2.ConnectorsService` implementation.

use super::{
    AddMcpServerRequest, AddMcpServerResponse, ApproveMcpDriftRequest, ApproveMcpDriftResponse,
    Arc, CompleteConnectorOAuthRequest, CompleteConnectorOAuthResponse,
    ConnectConnectorTokenRequest, ConnectConnectorTokenResponse, ConnectorsService,
    ConnectorsServiceState, ConversationKind, DisconnectConnectorRequest,
    DisconnectConnectorResponse, ExecuteConnectorToolRequest, ExecuteConnectorToolResponse,
    ListConnectorsRequest, ListConnectorsResponse, PollConnectorDeviceSignInRequest,
    PollConnectorDeviceSignInResponse, RefreshMcpServerRequest, RefreshMcpServerResponse,
    RemoveMcpServerRequest, RemoveMcpServerResponse, RpcAuthorizer, SetConnectionGrantRequest,
    SetConnectionGrantResponse, StartConnectorDeviceSignInRequest,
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
        let _lease = self.state.activity.acquire_lease();
        self.state.disconnect(request).await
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

    async fn add_mcp_server(
        &self,
        _caller: A::WorkbenchCtx,
        request: AddMcpServerRequest,
    ) -> Result<AddMcpServerResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.add_mcp_server(request).await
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
