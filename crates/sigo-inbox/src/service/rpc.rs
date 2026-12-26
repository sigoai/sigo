//! Generated `sigo.terminals.v1.InboxService` implementation over constructor-injected ports.

use sigo_protocol::terminals::v1::{
    DecideOperationApprovalRequest, DecideOperationApprovalResponse, GetInboxRequest,
    GetInboxResponse, InboxService as ProtoInboxService, MarkInboxRequest, MarkInboxResponse,
    OperationApprovalDecision as ProtoOperationApprovalDecision, PreviewInboxRequest,
    PreviewInboxResponse, ReplyInboxRequest, ReplyInboxResponse, StreamInboxDisplayRequest,
    StreamInboxDisplayResponse, StreamInboxRequest, StreamInboxResponse,
};
use sigo_rpc::{ResponseSink, RpcAuthorizer, StatusCode, Trailer, WorkbenchCall};
use sigo_types::error::codes;
use uuid::Uuid;

use crate::approvals::OperationApprovalDecision;
use crate::proto::operation_approval_to_proto;

use super::InboxService;

/// Generated `sigo.terminals.v1.InboxService` wrapper with injected access/notification ports.
#[derive(Clone)]
pub struct InboxRpcService {
    inbox: InboxService,
}

impl InboxRpcService {
    pub fn new(inbox: InboxService) -> Self {
        Self { inbox }
    }
}

impl<A> ProtoInboxService<A> for InboxRpcService
where
    A: RpcAuthorizer,
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn get_inbox(
        &self,
        _caller: A::WorkbenchCtx,
        _request: GetInboxRequest,
    ) -> Result<GetInboxResponse, Trailer> {
        self.inbox.get_inbox().await
    }

    async fn stream_inbox(
        &self,
        caller: A::WorkbenchCtx,
        request: StreamInboxRequest,
        responses: ResponseSink<StreamInboxResponse>,
    ) -> Result<(), Trailer> {
        let ctx = caller.rpc_context().clone();
        self.inbox.stream_inbox(request, responses, &ctx).await
    }

    async fn mark_inbox(
        &self,
        _caller: A::WorkbenchCtx,
        request: MarkInboxRequest,
    ) -> Result<MarkInboxResponse, Trailer> {
        self.inbox.mark_inbox(request).await
    }

    async fn preview_inbox(
        &self,
        _caller: A::WorkbenchCtx,
        request: PreviewInboxRequest,
    ) -> Result<PreviewInboxResponse, Trailer> {
        self.inbox.preview_inbox(request).await
    }

    async fn reply_inbox(
        &self,
        caller: A::WorkbenchCtx,
        request: ReplyInboxRequest,
    ) -> Result<ReplyInboxResponse, Trailer> {
        let session_id = caller.session_id();
        let ctx = caller.rpc_context().clone();
        self.inbox.reply_inbox(request, &session_id, &ctx).await
    }

    async fn stream_inbox_display(
        &self,
        caller: A::WorkbenchCtx,
        request: StreamInboxDisplayRequest,
        responses: ResponseSink<StreamInboxDisplayResponse>,
    ) -> Result<(), Trailer> {
        let ctx = caller.rpc_context().clone();
        self.inbox
            .stream_inbox_display(request, responses, &ctx)
            .await
    }

    async fn decide_operation_approval(
        &self,
        caller: A::WorkbenchCtx,
        request: DecideOperationApprovalRequest,
    ) -> Result<DecideOperationApprovalResponse, Trailer> {
        if Uuid::parse_str(&request.request_id).is_err() {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Invalid approval request ID.",
            ));
        }
        let request_id = request.request_id.parse().map_err(|_| {
            Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Invalid approval request ID.",
            )
        })?;
        let decision = match ProtoOperationApprovalDecision::try_from(request.decision) {
            Ok(ProtoOperationApprovalDecision::Approve) => OperationApprovalDecision::Approve,
            Ok(ProtoOperationApprovalDecision::Decline) => OperationApprovalDecision::Decline,
            _ => {
                return Err(Trailer::error(
                    StatusCode::InvalidArgument,
                    codes::INVALID_REQUEST,
                    "Decision must be approve or decline.",
                ));
            }
        };
        let session_id = caller.session_id();
        let authority = self
            .inbox
            .access
            .approval_authority(&session_id, caller.rpc_context())
            .await;
        let Some(approval) = self
            .inbox
            .approvals
            .decide(&request_id, decision, authority)
            .await
        else {
            return Err(Trailer::error(
                StatusCode::NotFound,
                codes::REQUEST_UNAVAILABLE,
                "Operation approval request is unavailable.",
            ));
        };
        Ok(DecideOperationApprovalResponse {
            approval: Some(operation_approval_to_proto(&approval)),
        })
    }
}
