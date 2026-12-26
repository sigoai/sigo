use super::*;

pub(super) struct ResolvedCoreTarget {
    pub(super) _socket_path: PathBuf,
    pub(super) session: CoreSession,
    pub(super) machine_name: Option<String>,
}

impl ResolvedCoreTarget {
    pub(super) fn route_address(&self, address: &str) -> String {
        match &self.machine_name {
            Some(machine) => format!("{machine}/{address}"),
            None => address.to_owned(),
        }
    }

    pub(super) fn strip_address(&self, address: &str) -> String {
        if let Some(machine) = &self.machine_name
            && let Some(rest) = address.strip_prefix(&format!("{machine}/"))
            && !rest.is_empty()
        {
            return rest.to_owned();
        }
        address.to_owned()
    }
}

/// Generated `sigo.terminals.v1.TerminalDirectoryService` implementation (ADR-0081).
pub struct TerminalDirectoryRpcService {
    directory: TerminalDirectoryManager,
}

impl TerminalDirectoryRpcService {
    pub fn new(directory: TerminalDirectoryManager) -> Self {
        Self { directory }
    }
}

impl<A> TerminalDirectoryService<A> for TerminalDirectoryRpcService
where
    A: RpcAuthorizer,
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn list_directory(
        &self,
        _caller: A::WorkbenchCtx,
        request: ListDirectoryRequest,
    ) -> Result<ListDirectoryResponse, Trailer> {
        self.directory.list_directory(request.refresh).await
    }

    async fn rerun_terminal(
        &self,
        caller: A::WorkbenchCtx,
        request: RerunTerminalRequest,
    ) -> Result<RerunTerminalResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.directory.config.allow_remote_writes;
        let env_id = self
            .directory
            .config
            .environment_scope
            .environment_id()
            .await;
        self.directory
            .rerun_terminal(request, &env_id, may_control)
            .await
    }

    async fn end_terminal(
        &self,
        caller: A::WorkbenchCtx,
        request: EndTerminalRequest,
    ) -> Result<EndTerminalResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.directory.config.allow_remote_writes;
        let env_id = self
            .directory
            .config
            .environment_scope
            .environment_id()
            .await;
        self.directory
            .end_terminal(request, &env_id, may_control)
            .await
    }

    async fn reconnect_machine(
        &self,
        caller: A::WorkbenchCtx,
        request: ReconnectMachineRequest,
    ) -> Result<ReconnectMachineResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.directory.config.allow_remote_writes;
        let env_id = self
            .directory
            .config
            .environment_scope
            .environment_id()
            .await;
        self.directory
            .reconnect_machine(request, &env_id, may_control)
            .await
    }

    async fn remove_machine(
        &self,
        caller: A::WorkbenchCtx,
        request: RemoveMachineRequest,
    ) -> Result<RemoveMachineResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.directory.config.allow_remote_writes;
        let env_id = self
            .directory
            .config
            .environment_scope
            .environment_id()
            .await;
        self.directory
            .remove_machine(request, &env_id, may_control)
            .await
    }

    async fn read_finished_screen(
        &self,
        caller: A::WorkbenchCtx,
        request: ReadFinishedScreenRequest,
    ) -> Result<ReadFinishedScreenResponse, Trailer> {
        let env_id = self
            .directory
            .config
            .environment_scope
            .environment_id()
            .await;
        self.directory
            .read_finished_screen(request, &env_id, caller.rpc_context())
            .await
    }

    async fn read_terminal_previews(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReadTerminalPreviewsRequest,
    ) -> Result<ReadTerminalPreviewsResponse, Trailer> {
        let env_id = self
            .directory
            .config
            .environment_scope
            .environment_id()
            .await;
        self.directory
            .read_terminal_previews(request, &env_id)
            .await
    }

    async fn stream_terminal_previews(
        &self,
        caller: A::WorkbenchCtx,
        request: StreamTerminalPreviewsRequest,
        responses: ResponseSink<StreamTerminalPreviewsResponse>,
    ) -> Result<(), Trailer> {
        let env_id = self
            .directory
            .config
            .environment_scope
            .environment_id()
            .await;
        self.directory
            .stream_terminal_previews(request, responses, caller.rpc_context(), env_id)
            .await
    }

    async fn stage_screenshot(
        &self,
        _caller: A::LocalOwnerCtx,
        request: StageScreenshotRequest,
    ) -> Result<StageScreenshotResponse, Trailer> {
        let env_id = self
            .directory
            .config
            .environment_scope
            .environment_id()
            .await;
        self.directory.stage_screenshot(request, &env_id).await
    }
}
