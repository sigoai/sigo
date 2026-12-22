use super::{
    EditLayoutRequest, EditLayoutResponse, LayoutManager, LayoutService, ReadLayoutRequest,
    ReadLayoutResponse, ResponseSink, RpcAuthorizer, Trailer, WatchLayoutRequest,
    WatchLayoutResponse, WorkbenchCall,
};

/// Generated `sigo.layout.v1.LayoutService` implementation (ADR-0081).
pub struct LayoutRpcService {
    layout: LayoutManager,
}

impl LayoutRpcService {
    pub fn new(layout: LayoutManager) -> Self {
        Self { layout }
    }
}

impl<A> LayoutService<A> for LayoutRpcService
where
    A: RpcAuthorizer,
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn read_layout(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReadLayoutRequest,
    ) -> Result<ReadLayoutResponse, Trailer> {
        self.layout.read_layout(request).await
    }

    async fn edit_layout(
        &self,
        caller: A::WorkbenchCtx,
        request: EditLayoutRequest,
    ) -> Result<EditLayoutResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.layout.config.allow_remote_writes;
        self.layout
            .edit_layout(request, may_control, Some(&self.layout.config.state_dir))
            .await
    }

    async fn watch_layout(
        &self,
        caller: A::WorkbenchCtx,
        request: WatchLayoutRequest,
        responses: ResponseSink<WatchLayoutResponse>,
    ) -> Result<(), Trailer> {
        self.layout
            .watch_layout(request, &responses, caller.rpc_context())
            .await
    }
}
