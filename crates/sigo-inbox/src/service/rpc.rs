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

use crate::approvals::{OperationAdmissionError, OperationApprovalDecision};
use crate::proto::operation_approval_to_proto;

use super::quick_reply::{AgentSummary, ReplyStatus};
use super::{InboxService, MarkAction};
use crate::handler::ReplyInput;
use crate::marks::PersistedMarkAction;
use crate::proto::{handler_to_proto, request_from_proto};
use crate::proto::{identity_from_proto, inbox_to_proto};
use sigo_protocol::terminals::v1::InboxMarkAction;
use sigo_protocol::terminals::v1::{
    AgentRequest, InboxAgentSummary, InboxPermissionOption, InboxPermissionPrompt,
    InboxQuickReplyInputKind, InboxRequestStatus,
};

fn invalid_request(message: &'static str) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, message)
}

fn parse_request(request: Option<AgentRequest>) -> Result<crate::inbox::InboxRequest, Trailer> {
    let request = request.ok_or_else(|| invalid_request("Missing Inbox request."))?;
    request_from_proto(request).ok_or_else(|| invalid_request("Invalid Inbox request."))
}

fn status_to_proto(status: ReplyStatus) -> i32 {
    let status = match status {
        ReplyStatus::Current => InboxRequestStatus::Current,
        ReplyStatus::Sent => InboxRequestStatus::Sent,
        ReplyStatus::Handled => InboxRequestStatus::Handled,
        ReplyStatus::Superseded => InboxRequestStatus::Superseded,
        ReplyStatus::Unverifiable => InboxRequestStatus::Unverifiable,
        ReplyStatus::TerminalUnavailable => InboxRequestStatus::TerminalUnavailable,
    };
    status as i32
}

fn summary_to_proto(summary: AgentSummary) -> InboxAgentSummary {
    InboxAgentSummary {
        state: summary.state.map_or(0, crate::inbox::AgentState::to_proto),
        title: summary.title,
        has_since: summary.since.is_some(),
        since: summary.since.unwrap_or_default(),
    }
}

impl OperationAdmissionError {
    pub fn into_trailer(self) -> Trailer {
        sigo_types::error::DomainError::from(self).into()
    }
}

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
        let inbox = self.inbox.get_inbox().await?;
        Ok(GetInboxResponse {
            inbox: Some(inbox_to_proto(&inbox)),
        })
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
        let entry = request
            .entry
            .ok_or_else(|| invalid_request("Missing Inbox entry identity."))?;
        let identity = identity_from_proto(entry)
            .ok_or_else(|| invalid_request("Invalid Inbox entry identity."))?;
        let action = match InboxMarkAction::try_from(request.action) {
            Ok(InboxMarkAction::Read) => MarkAction::Persist(PersistedMarkAction::Read),
            Ok(InboxMarkAction::Unread) => MarkAction::Persist(PersistedMarkAction::Unread),
            Ok(InboxMarkAction::Mute) => MarkAction::Persist(PersistedMarkAction::Mute),
            Ok(InboxMarkAction::Unmute) => MarkAction::Persist(PersistedMarkAction::Unmute),
            Ok(InboxMarkAction::Snooze) => MarkAction::Persist(PersistedMarkAction::Snooze),
            Ok(InboxMarkAction::Unsnooze) => MarkAction::Persist(PersistedMarkAction::Unsnooze),
            Ok(InboxMarkAction::Pin) => MarkAction::SetPinned(true),
            Ok(InboxMarkAction::Unpin) => MarkAction::SetPinned(false),
            Ok(InboxMarkAction::Unspecified) | Err(_) => {
                return Err(invalid_request("Unknown Inbox mark action."));
            }
        };
        self.inbox.mark_inbox(identity, action).await?;
        Ok(MarkInboxResponse { marked: true })
    }

    async fn preview_inbox(
        &self,
        _caller: A::WorkbenchCtx,
        request: PreviewInboxRequest,
    ) -> Result<PreviewInboxResponse, Trailer> {
        let preview = self
            .inbox
            .preview_inbox(parse_request(request.request)?)
            .await?;
        Ok(PreviewInboxResponse {
            status: status_to_proto(preview.status),
            tail: preview.tail,
            agent: preview.agent.map(summary_to_proto),
            handler: preview.handler.as_ref().map(handler_to_proto),
            permission: preview.permission.map(|prompt| InboxPermissionPrompt {
                question: prompt.question,
                command: prompt.command,
                options: prompt
                    .options
                    .into_iter()
                    .map(|option| InboxPermissionOption {
                        key: option.key,
                        text: option.text,
                    })
                    .collect(),
                escape: prompt.escape,
            }),
        })
    }

    async fn reply_inbox(
        &self,
        caller: A::WorkbenchCtx,
        request: ReplyInboxRequest,
    ) -> Result<ReplyInboxResponse, Trailer> {
        let session_id = caller.session_id();
        let ctx = caller.rpc_context().clone();
        let query = parse_request(request.request)?;
        let input = request
            .input
            .ok_or_else(|| invalid_request("Missing quick reply input."))?;
        let reply = match InboxQuickReplyInputKind::try_from(input.kind) {
            Ok(InboxQuickReplyInputKind::Key) => ReplyInput::Key(input.value),
            Ok(InboxQuickReplyInputKind::Text) => ReplyInput::Text(input.value),
            Ok(InboxQuickReplyInputKind::Keys) => ReplyInput::Keys(input.keys),
            Ok(InboxQuickReplyInputKind::Unspecified) | Err(_) => {
                return Err(invalid_request("Unknown quick reply input kind."));
            }
        };
        let result = self
            .inbox
            .reply_inbox(query, reply, &session_id, &ctx)
            .await?;
        Ok(ReplyInboxResponse {
            status: status_to_proto(result.status),
            agent: result.agent.map(summary_to_proto),
            handler: result.handler.as_ref().map(handler_to_proto),
        })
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
