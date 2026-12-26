use super::{
    Config, EnterWorktreeRequest, EnterWorktreeResponse, GetAgentAvailabilityRequest,
    GetAgentAvailabilityResponse, GetWorktreeCatalogRequest, GetWorktreeCatalogResponse,
    RemoveScratchRequest, RemoveScratchResponse, RemoveWorktreeRequest, RemoveWorktreeResponse,
    RpcAuthorizer, SummonScratchRequest, SummonScratchResponse, Trailer, WorkbenchCall,
    WorktreeManager, WorktreeService,
};

impl WorktreeManager {
    pub fn config(&self) -> &Config {
        &self.config
    }
}

/// Generated `sigo.terminals.v1.WorktreeService` implementation (ADR-0081).
pub struct WorktreeRpcService {
    worktree: WorktreeManager,
}

impl WorktreeRpcService {
    pub fn new(worktree: WorktreeManager) -> Self {
        Self { worktree }
    }
}

impl<A> WorktreeService<A> for WorktreeRpcService
where
    A: RpcAuthorizer,
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn get_worktree_catalog(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetWorktreeCatalogRequest,
    ) -> Result<GetWorktreeCatalogResponse, Trailer> {
        self.worktree.get_worktree_catalog(request).await
    }

    async fn enter_worktree(
        &self,
        caller: A::WorkbenchCtx,
        request: EnterWorktreeRequest,
    ) -> Result<EnterWorktreeResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.worktree.config.allow_remote_writes;
        self.worktree.enter_worktree(request, may_control).await
    }

    async fn get_agent_availability(
        &self,
        caller: A::WorkbenchCtx,
        request: GetAgentAvailabilityRequest,
    ) -> Result<GetAgentAvailabilityResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.worktree.config.allow_remote_writes;
        self.worktree
            .get_agent_availability(request, may_control)
            .await
    }

    async fn summon_scratch(
        &self,
        caller: A::WorkbenchCtx,
        request: SummonScratchRequest,
    ) -> Result<SummonScratchResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.worktree.config.allow_remote_writes;
        let env_id = self
            .worktree
            .config
            .environment_scope
            .environment_id()
            .await;
        self.worktree
            .summon_scratch(request, &env_id, may_control)
            .await
    }

    async fn remove_scratch(
        &self,
        caller: A::WorkbenchCtx,
        request: RemoveScratchRequest,
    ) -> Result<RemoveScratchResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.worktree.config.allow_remote_writes;
        let env_id = self
            .worktree
            .config
            .environment_scope
            .environment_id()
            .await;
        self.worktree
            .remove_scratch(request, &env_id, may_control)
            .await
    }

    async fn remove_worktree(
        &self,
        caller: A::WorkbenchCtx,
        request: RemoveWorktreeRequest,
    ) -> Result<RemoveWorktreeResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.worktree.config.allow_remote_writes;
        self.worktree.remove_worktree(request, may_control).await
    }
}
