//! Generated `sigo.model_access.v1.ModelAccessService` implementation.

use super::{
    Arc, ClearQuotaRequest, ClearQuotaResponse, ConnectCredentialRequest,
    ConnectCredentialResponse, ConnectCustomEndpointRequest, ConnectCustomEndpointResponse,
    DetectCliAgentsRequest, DetectCliAgentsResponse, DisconnectCredentialRequest,
    DisconnectCredentialResponse, DiscoverCustomModelsRequest, DiscoverCustomModelsResponse,
    GetCredentialBalanceRequest, GetCredentialBalanceResponse, GetOverviewRequest,
    GetOverviewResponse, GetQuotaRequest, GetQuotaResponse, ModelAccessService,
    ModelAccessServiceState, RecheckCredentialRequest, RecheckCredentialResponse,
    ReplaceCredentialRequest, ReplaceCredentialResponse, ReportQuotaRequest, ReportQuotaResponse,
    RpcAuthorizer, StartCodingPlanSignInRequest, StartCodingPlanSignInResponse, Trailer,
    UpdateSlotsRequest, UpdateSlotsResponse, WorkbenchCall, internal_err,
};

/// Generated RPC service adapter for `sigo.model_access.v1.ModelAccessService`.
pub struct ModelAccessRpc {
    state: Arc<ModelAccessServiceState>,
}

impl ModelAccessRpc {
    pub fn new(state: Arc<ModelAccessServiceState>) -> Self {
        Self { state }
    }
}

impl<A: RpcAuthorizer> ModelAccessService<A> for ModelAccessRpc
where
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn get_overview(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetOverviewRequest,
    ) -> Result<GetOverviewResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.get_overview_sync(&request))
            .await
            .map_err(internal_err)?
    }

    async fn detect_cli_agents(
        &self,
        _caller: A::WorkbenchCtx,
        request: DetectCliAgentsRequest,
    ) -> Result<DetectCliAgentsResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.detect_cli_agents(request).await
    }

    async fn update_slots(
        &self,
        _caller: A::WorkbenchCtx,
        request: UpdateSlotsRequest,
    ) -> Result<UpdateSlotsResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.update_slots_sync(request))
            .await
            .map_err(internal_err)?
    }

    async fn connect_credential(
        &self,
        _caller: A::WorkbenchCtx,
        request: ConnectCredentialRequest,
    ) -> Result<ConnectCredentialResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.connect_credential(request).await
    }

    async fn connect_custom_endpoint(
        &self,
        _caller: A::WorkbenchCtx,
        request: ConnectCustomEndpointRequest,
    ) -> Result<ConnectCustomEndpointResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.connect_custom_endpoint(request).await
    }

    async fn replace_credential(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReplaceCredentialRequest,
    ) -> Result<ReplaceCredentialResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.replace_credential(request).await
    }

    async fn recheck_credential(
        &self,
        _caller: A::WorkbenchCtx,
        request: RecheckCredentialRequest,
    ) -> Result<RecheckCredentialResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.recheck_credential(request).await
    }

    async fn disconnect_credential(
        &self,
        _caller: A::WorkbenchCtx,
        request: DisconnectCredentialRequest,
    ) -> Result<DisconnectCredentialResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.disconnect_credential_sync(request))
            .await
            .map_err(internal_err)?
    }

    async fn get_credential_balance(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetCredentialBalanceRequest,
    ) -> Result<GetCredentialBalanceResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.get_credential_balance(request).await
    }

    async fn discover_custom_models(
        &self,
        _caller: A::WorkbenchCtx,
        request: DiscoverCustomModelsRequest,
    ) -> Result<DiscoverCustomModelsResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.discover_custom_models(request).await
    }

    async fn get_quota(
        &self,
        _caller: A::WorkbenchCtx,
        _request: GetQuotaRequest,
    ) -> Result<GetQuotaResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.get_quota_sync())
            .await
            .map_err(internal_err)?
    }

    async fn report_quota(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReportQuotaRequest,
    ) -> Result<ReportQuotaResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.report_quota_sync(request))
            .await
            .map_err(internal_err)?
    }

    async fn clear_quota(
        &self,
        _caller: A::WorkbenchCtx,
        request: ClearQuotaRequest,
    ) -> Result<ClearQuotaResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.clear_quota_sync(&request))
            .await
            .map_err(internal_err)?
    }

    async fn start_coding_plan_sign_in(
        &self,
        _caller: A::WorkbenchCtx,
        request: StartCodingPlanSignInRequest,
    ) -> Result<StartCodingPlanSignInResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.start_sign_in(request).await
    }
}
