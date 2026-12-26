use super::{
    Action, NativeExplainer, NativeExplainerClient, Request, check_caller_context, execute,
    invalid, link_unavailable,
};
use sigo_access::{DaemonAuthorizer, LocalOwnerCtx};
use sigo_protocol::conversations::v1::{
    NativeExplainerAction, NativeExplainerService, NativeExplainerServiceExecuteRequest,
    NativeExplainerServiceExecuteResponse,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::codes;
use sigo_types::peer::PeerOrigin;
impl NativeExplainerService<DaemonAuthorizer> for NativeExplainer {
    async fn execute(
        &self,
        caller: LocalOwnerCtx,
        request: NativeExplainerServiceExecuteRequest,
    ) -> Result<NativeExplainerServiceExecuteResponse, Trailer> {
        let peer = caller.peer();
        if peer.origin != PeerOrigin::UnixSocket {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::PERMISSION_DENIED,
                "Explainer commands require a native Unix socket.",
            ));
        }
        let action = match NativeExplainerAction::try_from(request.action) {
            Ok(NativeExplainerAction::List) => Action::List,
            Ok(NativeExplainerAction::View) => Action::View,
            Ok(NativeExplainerAction::Share) => Action::Share,
            Ok(NativeExplainerAction::Delete) => Action::Delete,
            Ok(NativeExplainerAction::Public) => Action::Public,
            Ok(NativeExplainerAction::Unspecified) | Err(_) => {
                return Err(invalid("Invalid Explainer action.").into());
            }
        };
        let request = Request {
            id: request.id,
            version: request.version,
            workspace_id: request
                .workspace_id
                .map(TryInto::try_into)
                .transpose()
                .map_err(|_| invalid("A Workspace ID is required."))?,
            account_id: request.account_id.parse().map_err(|_| link_unavailable())?,
            service_origin: request.service_origin,
            confirmed: request.confirmed,
        };
        let service = NativeExplainerClient::new(&self.state.host.environment, &request).await?;
        let context = self
            .state
            .host
            .callers
            .classify(peer, &service.environment_id)
            .await;
        check_caller_context(&context)?;
        let result = execute(&self.state, service, request, action, context, peer).await?;
        Ok(NativeExplainerServiceExecuteResponse {
            result_json: result.to_string().into_bytes(),
        })
    }
}
