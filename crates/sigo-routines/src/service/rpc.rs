use super::{
    Arc, CheckConditionsRequest, CheckConditionsResponse, ClaimProposalWebhookUrlRequest,
    ClaimProposalWebhookUrlResponse, CreateRoutineRequest, CreateRoutineResponse,
    DeleteRoutineRequest, DeleteRoutineResponse, GetRoutineRequest, GetRoutineResponse,
    IngestSealedWebhookRequest, IngestSealedWebhookResponse, ListRoutinesRequest,
    ListRoutinesResponse, RoutinesService, RoutinesServiceState, RpcAuthorizer,
    RunRoutineNowRequest, RunRoutineNowResponse, SetBotRoutineMuteRequest,
    SetBotRoutineMuteResponse, ToggleRoutineRequest, ToggleRoutineResponse, Trailer,
    UpdateRoutineRequest, UpdateRoutineResponse, WorkbenchCall, internal_err,
};

pub struct RoutinesRpc {
    state: Arc<RoutinesServiceState>,
}

impl RoutinesRpc {
    pub fn new(state: Arc<RoutinesServiceState>) -> Self {
        Self { state }
    }
}

impl<A: RpcAuthorizer> RoutinesService<A> for RoutinesRpc
where
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn list_routines(
        &self,
        _caller: A::WorkbenchCtx,
        request: ListRoutinesRequest,
    ) -> Result<ListRoutinesResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.list_routines(&request))
            .await
            .map_err(internal_err)?
    }

    async fn get_routine(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetRoutineRequest,
    ) -> Result<GetRoutineResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.get_routine(&request))
            .await
            .map_err(internal_err)?
    }

    async fn create_routine(
        &self,
        _caller: A::WorkbenchCtx,
        request: CreateRoutineRequest,
    ) -> Result<CreateRoutineResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.create_routine(request).await
    }

    async fn update_routine(
        &self,
        _caller: A::WorkbenchCtx,
        request: UpdateRoutineRequest,
    ) -> Result<UpdateRoutineResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.update_routine(request).await
    }

    async fn toggle_routine(
        &self,
        _caller: A::WorkbenchCtx,
        request: ToggleRoutineRequest,
    ) -> Result<ToggleRoutineResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.toggle_routine(&request))
            .await
            .map_err(internal_err)?
    }

    async fn delete_routine(
        &self,
        _caller: A::WorkbenchCtx,
        request: DeleteRoutineRequest,
    ) -> Result<DeleteRoutineResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.delete_routine(request))
            .await
            .map_err(internal_err)?
    }

    async fn run_routine_now(
        &self,
        _caller: A::WorkbenchCtx,
        request: RunRoutineNowRequest,
    ) -> Result<RunRoutineNowResponse, Trailer> {
        self.state.run_routine_now(request).await
    }

    async fn check_conditions(
        &self,
        _caller: A::WorkbenchCtx,
        request: CheckConditionsRequest,
    ) -> Result<CheckConditionsResponse, Trailer> {
        self.state.check_conditions(request).await
    }

    async fn ingest_sealed_webhook(
        &self,
        _caller: A::WorkbenchCtx,
        request: IngestSealedWebhookRequest,
    ) -> Result<IngestSealedWebhookResponse, Trailer> {
        self.state.ingest_sealed_webhook(request).await
    }

    async fn set_bot_routine_mute(
        &self,
        _caller: A::WorkbenchCtx,
        request: SetBotRoutineMuteRequest,
    ) -> Result<SetBotRoutineMuteResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.set_bot_routine_mute(request))
            .await
            .map_err(internal_err)?
    }

    async fn claim_proposal_webhook_url(
        &self,
        _caller: A::WorkbenchCtx,
        request: ClaimProposalWebhookUrlRequest,
    ) -> Result<ClaimProposalWebhookUrlResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.claim_proposal_webhook_url(&request))
            .await
            .map_err(internal_err)?
    }
}
