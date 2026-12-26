use super::{Workbench, handle_get_catalog_for_caller, handle_read_screen, terminal_unavailable};
use sigo_access::SessionCaller;
use sigo_peer_environment::ReadScreen;
use sigo_protocol::terminals::v1::{
    GetCatalogRequest, GetCatalogResponse, ReadScreenRequest, ReadScreenResponse, WorkbenchService,
};
use sigo_rpc::Trailer;

use crate::rpc_auth::{DaemonAuthorizer, WorkbenchCtx};
impl WorkbenchService<DaemonAuthorizer> for Workbench {
    async fn get_catalog(
        &self,
        caller: WorkbenchCtx,
        _request: GetCatalogRequest,
    ) -> Result<GetCatalogResponse, Trailer> {
        let local_owner = matches!(caller.caller(), SessionCaller::Local(_));
        let catalog = handle_get_catalog_for_caller(&self.streams, local_owner).await;
        Ok(GetCatalogResponse {
            catalog: Some(catalog.into()),
        })
    }

    async fn read_screen(
        &self,
        _caller: WorkbenchCtx,
        request: ReadScreenRequest,
    ) -> Result<ReadScreenResponse, Trailer> {
        let reference = request
            .reference
            .map(|value| {
                Ok::<_, Trailer>(sigo_peer_environment::TerminalReference {
                    environment_id: value
                        .environment_id
                        .parse()
                        .map_err(|_| terminal_unavailable())?,
                    core_id: value.core_id.parse().map_err(|_| terminal_unavailable())?,
                    terminal_id: value
                        .terminal_id
                        .parse()
                        .map_err(|_| terminal_unavailable())?,
                })
            })
            .transpose()?;
        let text = handle_read_screen(
            &self.streams,
            ReadScreen {
                reference,
                lines: request.lines,
            },
        )
        .await?;
        Ok(ReadScreenResponse { text })
    }
}
