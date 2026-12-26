use super::{WorkbenchRpcService, terminal_unavailable};
use sigo_protocol::terminals::v1::{
    GetCatalogRequest, GetCatalogResponse, ReadScreenRequest, ReadScreenResponse, WorkbenchService,
};
use sigo_rpc::{RpcAuthorizer, Trailer, WorkbenchCall};
use sigo_types::catalog::ReadScreen;

impl<A> WorkbenchService<A> for WorkbenchRpcService
where
    A: RpcAuthorizer,
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn get_catalog(
        &self,
        caller: A::WorkbenchCtx,
        _request: GetCatalogRequest,
    ) -> Result<GetCatalogResponse, Trailer> {
        let catalog = self.get_catalog(caller.is_local_owner()).await;
        Ok(GetCatalogResponse {
            catalog: Some(catalog.into()),
        })
    }

    async fn read_screen(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReadScreenRequest,
    ) -> Result<ReadScreenResponse, Trailer> {
        let reference = request
            .reference
            .map(|value| value.try_into().map_err(|_| terminal_unavailable()))
            .transpose()?;
        let text = self
            .read_screen(ReadScreen {
                reference,
                lines: request.lines,
            })
            .await?;
        Ok(ReadScreenResponse { text })
    }
}
