use super::{
    Arc, CheckConditionsRequest, CheckConditionsResponse, ClaimProposalWebhookUrlRequest,
    ClaimProposalWebhookUrlResponse, CreateRoutineRequest, CreateRoutineResponse,
    DeleteRoutineRequest, DeleteRoutineResponse, GetRoutineRequest, GetRoutineResponse,
    IngestSealedWebhookRequest, IngestSealedWebhookResponse, ListRoutinesRequest,
    ListRoutinesResponse, RoutinesService, RoutinesServiceState, RpcAuthorizer,
    RunRoutineNowRequest, RunRoutineNowResponse, SetBotRoutineMuteRequest,
    SetBotRoutineMuteResponse, ToggleRoutineRequest, ToggleRoutineResponse, Trailer,
    UpdateRoutineRequest, UpdateRoutineResponse, WorkbenchCall,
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
        let _lease = self.state.activity.acquire_lease();
        self.state.list_routines(&request).await
    }

    async fn get_routine(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetRoutineRequest,
    ) -> Result<GetRoutineResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.get_routine(&request).await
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
        let _lease = self.state.activity.acquire_lease();
        self.state.toggle_routine(&request).await
    }

    async fn delete_routine(
        &self,
        _caller: A::WorkbenchCtx,
        request: DeleteRoutineRequest,
    ) -> Result<DeleteRoutineResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.delete_routine(request).await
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
        let _lease = self.state.activity.acquire_lease();
        self.state.set_bot_routine_mute(request).await
    }

    fn claim_proposal_webhook_url(
        &self,
        _caller: A::WorkbenchCtx,
        request: ClaimProposalWebhookUrlRequest,
    ) -> impl Future<Output = Result<ClaimProposalWebhookUrlResponse, Trailer>> + Send {
        let _lease = self.state.activity.acquire_lease();
        std::future::ready(self.state.claim_proposal_webhook_url(&request))
    }
}
