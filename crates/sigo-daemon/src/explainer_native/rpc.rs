use super::{
    Action, NativeExplainer, NativeExplainerClient, Request, check_caller_context, execute, invalid,
};
use crate::peer::PeerOrigin;
use crate::rpc_auth::{DaemonAuthorizer, LocalOwnerCtx};
use sigo_protocol::conversations::v1::{
    NativeExplainerAction, NativeExplainerService, NativeExplainerServiceExecuteRequest,
    NativeExplainerServiceExecuteResponse,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::codes;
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
            workspace_id: request.workspace_id,
            account_id: request.account_id,
            service_origin: request.service_origin,
            confirmed: request.confirmed,
        };
        let service = NativeExplainerClient::new(&self.state.state_dir, &request).await?;
        let context = crate::inbox_wiring::classify_caller(
            peer,
            &self.state.streams,
            &service.environment_id,
        )
        .await;
        check_caller_context(&context)?;
        let result = execute(&self.state, service, request, action, context, peer).await?;
        Ok(NativeExplainerServiceExecuteResponse {
            result_json: result.to_string().into_bytes(),
        })
    }
}
