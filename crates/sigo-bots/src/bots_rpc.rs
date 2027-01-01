//! RPC adapters for Bots and the Local Tasks and Attempts in this Runtime.
use sigo_types::id::BotId;

use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::bots::v1::{
    AcceptDeliveryRequest, AcceptDeliveryResponse, AnswerAgentRequestRequest,
    AnswerAgentRequestResponse, AnswerDecisionCardRequest, AnswerDecisionCardResponse,
    AnswerTaskFailureRequest, AnswerTaskFailureResponse, BotsService, CancelLocalTaskRequest,
    CancelLocalTaskResponse, ChangeWaitingMessagesRequest, ChangeWaitingMessagesResponse,
    CheckLendableRequest, CheckLendableResponse, CompactBotContextRequest,
    CompactBotContextResponse, CorrectAgentAnswerRequest, CorrectAgentAnswerResponse,
    CreateBotRequest, CreateBotResponse, DecideAgentGuardrailRequest, DecideAgentGuardrailResponse,
    DeleteBotRequest, DeleteBotResponse, DiscardKeptWorktreeRequest, DiscardKeptWorktreeResponse,
    DismissLendProposalRequest, DismissLendProposalResponse, EditLocalTaskRequest,
    EditLocalTaskResponse, GetBotConversationRequest, GetBotConversationResponse,
    GetBotDocumentRequest, GetBotDocumentResponse, GetBotInboxRequest, GetBotInboxResponse,
    GetBotRequest, GetBotResponse, LendTerminalRequest, LendTerminalResponse, ListBotsRequest,
    ListBotsResponse, ListLocalTasksRequest, ListLocalTasksResponse, LocalTaskInbox,
    MarkBotReadRequest, MarkBotReadResponse, NoPatchReason, OpenFollowUpTaskRequest,
    OpenFollowUpTaskResponse, PutBotAttachmentRequest, PutBotAttachmentResponse,
    ReadAttemptWorkDetailRequest, ReadAttemptWorkDetailResponse, ReadAttemptWorkRequest,
    ReadAttemptWorkResponse, ReadBotAttachmentRequest, ReadBotAttachmentResponse,
    ReadDeliveryChangeRequest, ReadDeliveryChangeResponse, RemoveBotAttachmentRequest,
    RemoveBotAttachmentResponse, ReplyDecisionCardRequest, ReplyDecisionCardResponse,
    ReportAttemptRequest, ReportAttemptResponse, RequestDeliveryChangesRequest,
    RequestDeliveryChangesResponse, SaveBotDocumentRequest, SaveBotDocumentResponse,
    SendBotMessageRequest, SendBotMessageResponse, StartCleanBotContextRequest,
    StartCleanBotContextResponse, StopBotTurnRequest, StopBotTurnResponse, StreamBotsRequest,
    StreamBotsResponse, TakeBackTerminalRequest, TakeBackTerminalResponse,
    UndoBotMemoryChangeRequest, UndoBotMemoryChangeResponse, UpdateBotPolicyRequest,
    UpdateBotPolicyResponse, UpdateBotRequest, UpdateBotResponse,
    read_delivery_change_response::Result as ShownChange,
};
use sigo_protocol::tasks::v1::TasksService;
use sigo_rpc::{ResponseSink, RpcAuthorizer, StatusCode, Trailer, WorkbenchCall};
use sigo_types::error::{DomainError, IntoDomainError, codes};
use tokio::sync::broadcast::error::RecvError;

mod agent_requests;
mod attempt_report;
mod attempt_work;
mod leftovers;
mod lending;
mod local_task_inbox;
mod local_tasks;
mod policy;
mod service;
mod stream_inbox;

use self::attempt_report::{read_handed, read_report};
pub use self::attempt_work::AttemptWorkPort;
use self::attempt_work::unread;
use self::local_tasks::task_id;
use self::stream_inbox::{SentInbox, changes_inbox};
use crate::BOT_CONVERSATION_PROTOCOL_VERSION;
use crate::attempts::AttemptsError;
use crate::bots_service::BotsServiceState;
use crate::config::ActivityLease;
use crate::evidence::{Changes, NoPatch};
use crate::local_tasks::LocalTaskWork;

fn invalid_request(message: impl Into<String>) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, message)
}

fn trailer(error: AttemptsError) -> Trailer {
    DomainError::from(error).into()
}

/// Generated RPC service adapter for `sigo.bots.v1.BotsService`.
pub struct BotsRpc {
    state: Arc<BotsServiceState>,
}

impl BotsRpc {
    pub fn new(state: Arc<BotsServiceState>) -> Self {
        Self { state }
    }
}

/// Task and Attempt calls share the Runtime's activity lease and storage with the Bot adapter.
pub struct TasksRpc {
    state: Arc<BotsServiceState>,
}

impl TasksRpc {
    pub fn new(state: Arc<BotsServiceState>) -> Self {
        Self { state }
    }

    /// The Local Tasks, and what keeps the Runtime awake while they are used.
    fn local_tasks(&self) -> Result<(&LocalTaskWork, ActivityLease), Trailer> {
        let lease = self.state.activity.acquire_lease();
        Ok((self.state.local_tasks()?, lease))
    }
}

/// Without a readable table there are no Local Tasks to answer, and the rest of the Inbox works.
async fn read_inbox(state: &BotsServiceState) -> Result<LocalTaskInbox, Trailer> {
    match state.local_tasks() {
        Ok(work) => work.inbox().await.map_err(trailer),
        Err(_) => Ok(LocalTaskInbox::default()),
    }
}

/// The whole state of a `StreamBots` subscriber, with the Inbox when it asked for it.
async fn snapshot_frame(
    state: &BotsServiceState,
    target_bot: Option<&BotId>,
    sent_inbox: Option<&mut SentInbox>,
) -> Result<StreamBotsResponse, Trailer> {
    let snapshot = state
        .turns
        .build_snapshot_event(target_bot)
        .await
        .map_err(IntoDomainError::into_domain_error)?;
    let inbox = match sent_inbox {
        Some(sent) => Some(sent.reset(read_inbox(state).await?)),
        None => None,
    };
    Ok(StreamBotsResponse {
        kind: snapshot.kind,
        revision: snapshot.revision,
        protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
        event_json: snapshot.event_json,
        inbox,
    })
}

impl<A: RpcAuthorizer> BotsService<A> for BotsRpc
where
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn list_bots(
        &self,
        _caller: A::WorkbenchCtx,
        _request: ListBotsRequest,
    ) -> Result<ListBotsResponse, Trailer> {
        let state = &self.state;
        let _lease = state.activity.acquire_lease();
        state.list_bots().await
    }

    async fn create_bot(
        &self,
        _caller: A::WorkbenchCtx,
        request: CreateBotRequest,
    ) -> Result<CreateBotResponse, Trailer> {
        let state = &self.state;
        let _lease = state.activity.acquire_lease();
        state.create_bot(request).await
    }

    async fn get_bot(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetBotRequest,
    ) -> Result<GetBotResponse, Trailer> {
        let state = &self.state;
        let _lease = state.activity.acquire_lease();
        state.get_bot(&request).await
    }

    async fn get_bot_conversation(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetBotConversationRequest,
    ) -> Result<GetBotConversationResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.get_bot_conversation(&request).await
    }

    async fn list_bot_conversations(
        &self,
        _caller: A::WorkbenchCtx,
        request: sigo_protocol::bots::v1::ListBotConversationsRequest,
    ) -> Result<sigo_protocol::bots::v1::ListBotConversationsResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.list_bot_conversations(&request).await
    }

    async fn rename_bot_conversation(
        &self,
        _caller: A::WorkbenchCtx,
        request: sigo_protocol::bots::v1::RenameBotConversationRequest,
    ) -> Result<sigo_protocol::bots::v1::RenameBotConversationResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.turns.rename_conversation(&request).await
    }

    async fn archive_bot_conversation(
        &self,
        _caller: A::WorkbenchCtx,
        request: sigo_protocol::bots::v1::ArchiveBotConversationRequest,
    ) -> Result<sigo_protocol::bots::v1::ArchiveBotConversationResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.turns.archive_conversation(&request).await
    }

    async fn delete_bot_conversation(
        &self,
        _caller: A::WorkbenchCtx,
        request: sigo_protocol::bots::v1::DeleteBotConversationRequest,
    ) -> Result<sigo_protocol::bots::v1::DeleteBotConversationResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.turns.delete_conversation(&request).await
    }

    async fn update_bot(
        &self,
        _caller: A::WorkbenchCtx,
        request: UpdateBotRequest,
    ) -> Result<UpdateBotResponse, Trailer> {
        let state = &self.state;
        let _lease = state.activity.acquire_lease();
        state.update_bot(&request).await
    }

    async fn delete_bot(
        &self,
        _caller: A::WorkbenchCtx,
        request: DeleteBotRequest,
    ) -> Result<DeleteBotResponse, Trailer> {
        let state = &self.state;
        let _lease = state.activity.acquire_lease();
        state.delete_bot(request).await
    }

    async fn get_bot_document(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetBotDocumentRequest,
    ) -> Result<GetBotDocumentResponse, Trailer> {
        let state = &self.state;
        let _lease = state.activity.acquire_lease();
        state.get_document(&request).await
    }

    async fn save_bot_document(
        &self,
        _caller: A::WorkbenchCtx,
        request: SaveBotDocumentRequest,
    ) -> Result<SaveBotDocumentResponse, Trailer> {
        let state = &self.state;
        let _lease = state.activity.acquire_lease();
        state.save_document(request).await
    }

    async fn undo_bot_memory_change(
        &self,
        _caller: A::WorkbenchCtx,
        request: UndoBotMemoryChangeRequest,
    ) -> Result<UndoBotMemoryChangeResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.undo_memory(request).await
    }

    async fn send_bot_message(
        &self,
        _caller: A::WorkbenchCtx,
        request: SendBotMessageRequest,
    ) -> Result<SendBotMessageResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.turns.send_message(request).await
    }

    async fn put_bot_attachment(
        &self,
        _caller: A::WorkbenchCtx,
        request: PutBotAttachmentRequest,
    ) -> Result<PutBotAttachmentResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.put_attachment(request).await
    }

    async fn read_bot_attachment(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReadBotAttachmentRequest,
    ) -> Result<ReadBotAttachmentResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.read_attachment(request).await
    }

    async fn remove_bot_attachment(
        &self,
        _caller: A::WorkbenchCtx,
        request: RemoveBotAttachmentRequest,
    ) -> Result<RemoveBotAttachmentResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.remove_attachment(request).await
    }

    async fn change_waiting_messages(
        &self,
        _caller: A::WorkbenchCtx,
        request: ChangeWaitingMessagesRequest,
    ) -> Result<ChangeWaitingMessagesResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.turns.change_waiting(request).await
    }

    async fn stop_bot_turn(
        &self,
        _caller: A::WorkbenchCtx,
        request: StopBotTurnRequest,
    ) -> Result<StopBotTurnResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.turns.stop_turn(request).await
    }

    async fn mark_bot_read(
        &self,
        _caller: A::WorkbenchCtx,
        request: MarkBotReadRequest,
    ) -> Result<MarkBotReadResponse, Trailer> {
        let state = &self.state;
        let _lease = state.activity.acquire_lease();
        state.turns.mark_read(&request).await
    }

    async fn answer_decision_card(
        &self,
        _caller: A::WorkbenchCtx,
        request: AnswerDecisionCardRequest,
    ) -> Result<AnswerDecisionCardResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.turns.answer_decision(request).await
    }

    async fn reply_decision_card(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReplyDecisionCardRequest,
    ) -> Result<ReplyDecisionCardResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.turns.reply_decision(request).await
    }

    async fn stream_bots(
        &self,
        caller: A::WorkbenchCtx,
        req: StreamBotsRequest,
        responses: ResponseSink<StreamBotsResponse>,
    ) -> Result<(), Trailer> {
        let state = &self.state;
        if req.protocol_version != BOT_CONVERSATION_PROTOCOL_VERSION {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::BOT_CONVERSATION_VERSION_MISMATCH,
                "Unsupported Bot conversation protocol version.",
            ));
        }
        let target_bot = if req.bot_id.trim().is_empty() {
            None
        } else {
            let id = req
                .bot_id
                .trim()
                .parse()
                .map_err(|_| invalid_request("Invalid botId."))?;
            Some(id)
        };

        // Subscribe BEFORE snapshotting so no live events are missed.
        let mut rx = state.turns.subscribe();
        let mut sent_inbox = req.include_inbox.then(SentInbox::default);
        let snapshot = snapshot_frame(state, target_bot.as_ref(), sent_inbox.as_mut()).await?;
        if responses.send(&snapshot).await.is_err() {
            return Ok(());
        }

        let mut heartbeat = tokio::time::interval(Duration::from_secs(15));
        heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        heartbeat.tick().await;

        loop {
            let frame = tokio::select! {
                () = caller.rpc_context().cancelled() => break,
                _ = heartbeat.tick() => {
                    let rev = state.turns.current_revision();
                    let at = state.core.now_ms();
                    let hb_json = serde_json::json!({
                        "kind": "heartbeat",
                        "revision": rev,
                        "at": at,
                    }).to_string();
                    StreamBotsResponse {
                        kind: "heartbeat".to_owned(),
                        revision: rev,
                        event_json: hb_json,
                        ..Default::default()
                    }
                }
                ev = rx.recv() => {
                    match ev {
                        Ok(envelope) => {
                            if let Some(ref target) = target_bot
                                && let Some(ref ev_bot) = envelope.bot_id
                                && ev_bot != target
                            {
                                continue;
                            }
                            // Without its Inbox an event would leave the client behind, so a
                            // failed read ends the stream and the client asks again.
                            let inbox = match sent_inbox.as_mut() {
                                Some(sent) if changes_inbox(&envelope.kind) => {
                                    sent.change(read_inbox(state).await?)
                                }
                                _ => None,
                            };
                            StreamBotsResponse {
                                kind: envelope.kind,
                                revision: envelope.revision,
                                event_json: envelope.event_json,
                                inbox,
                                ..Default::default()
                            }
                        }
                        Err(RecvError::Lagged(_)) => {
                            snapshot_frame(state, target_bot.as_ref(), sent_inbox.as_mut()).await?
                        }
                        Err(RecvError::Closed) => break,
                    }
                }
            };
            if responses.send(&frame).await.is_err() {
                break;
            }
        }
        Ok(())
    }

    async fn compact_bot_context(
        &self,
        _caller: A::WorkbenchCtx,
        request: CompactBotContextRequest,
    ) -> Result<CompactBotContextResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.turns.compact_context(request).await
    }

    async fn start_clean_bot_context(
        &self,
        _caller: A::WorkbenchCtx,
        request: StartCleanBotContextRequest,
    ) -> Result<StartCleanBotContextResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.turns.start_clean_context(request).await
    }

    async fn update_bot_policy(
        &self,
        _caller: A::WorkbenchCtx,
        request: UpdateBotPolicyRequest,
    ) -> Result<UpdateBotPolicyResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.update_policy(&request).await
    }
}

impl<A: RpcAuthorizer> TasksService<A> for TasksRpc
where
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn get_bot_inbox(
        &self,
        _caller: A::WorkbenchCtx,
        _request: GetBotInboxRequest,
    ) -> Result<GetBotInboxResponse, Trailer> {
        let state = &self.state;
        let _lease = state.activity.acquire_lease();
        Ok(GetBotInboxResponse {
            environment_id: state.environment_id.to_string(),
            revision: state.core.current_revision(),
            local_tasks: Some(read_inbox(state).await?),
        })
    }

    async fn list_local_tasks(
        &self,
        _caller: A::WorkbenchCtx,
        request: ListLocalTasksRequest,
    ) -> Result<ListLocalTasksResponse, Trailer> {
        let (tasks, _lease) = self.local_tasks()?;
        tasks.list(request).await
    }

    async fn edit_local_task(
        &self,
        _caller: A::WorkbenchCtx,
        request: EditLocalTaskRequest,
    ) -> Result<EditLocalTaskResponse, Trailer> {
        let (tasks, _lease) = self.local_tasks()?;
        let task = tasks.edit(request).await?;
        Ok(EditLocalTaskResponse { task: Some(task) })
    }

    async fn accept_delivery(
        &self,
        _caller: A::WorkbenchCtx,
        request: AcceptDeliveryRequest,
    ) -> Result<AcceptDeliveryResponse, Trailer> {
        let (tasks, _lease) = self.local_tasks()?;
        let task = tasks.accept(request).await?;
        Ok(AcceptDeliveryResponse { task: Some(task) })
    }

    async fn answer_agent_request(
        &self,
        _caller: A::WorkbenchCtx,
        request: AnswerAgentRequestRequest,
    ) -> Result<AnswerAgentRequestResponse, Trailer> {
        let (tasks, _lease) = self.local_tasks()?;
        let task = tasks.answer_agent(request).await?;
        Ok(AnswerAgentRequestResponse { task: Some(task) })
    }

    async fn decide_agent_guardrail(
        &self,
        _caller: A::WorkbenchCtx,
        request: DecideAgentGuardrailRequest,
    ) -> Result<DecideAgentGuardrailResponse, Trailer> {
        let (tasks, _lease) = self.local_tasks()?;
        let task = tasks.decide_guardrail(request).await?;
        Ok(DecideAgentGuardrailResponse { task: Some(task) })
    }

    async fn correct_agent_answer(
        &self,
        _caller: A::WorkbenchCtx,
        request: CorrectAgentAnswerRequest,
    ) -> Result<CorrectAgentAnswerResponse, Trailer> {
        let (tasks, _lease) = self.local_tasks()?;
        let task = tasks.correct_agent_answer(request).await?;
        Ok(CorrectAgentAnswerResponse { task: Some(task) })
    }

    async fn request_delivery_changes(
        &self,
        _caller: A::WorkbenchCtx,
        request: RequestDeliveryChangesRequest,
    ) -> Result<RequestDeliveryChangesResponse, Trailer> {
        let (tasks, _lease) = self.local_tasks()?;
        let task = tasks.request_changes(request).await?;
        Ok(RequestDeliveryChangesResponse { task: Some(task) })
    }

    async fn cancel_local_task(
        &self,
        _caller: A::WorkbenchCtx,
        request: CancelLocalTaskRequest,
    ) -> Result<CancelLocalTaskResponse, Trailer> {
        let (tasks, _lease) = self.local_tasks()?;
        let task = tasks.cancel(request).await?;
        Ok(CancelLocalTaskResponse { task: Some(task) })
    }

    async fn answer_task_failure(
        &self,
        _caller: A::WorkbenchCtx,
        request: AnswerTaskFailureRequest,
    ) -> Result<AnswerTaskFailureResponse, Trailer> {
        let (tasks, _lease) = self.local_tasks()?;
        let task = tasks.answer_failure(request).await?;
        Ok(AnswerTaskFailureResponse { task: Some(task) })
    }

    async fn check_lendable(
        &self,
        _caller: A::WorkbenchCtx,
        request: CheckLendableRequest,
    ) -> Result<CheckLendableResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.check_lendable(request).await
    }

    async fn lend_terminal(
        &self,
        _caller: A::WorkbenchCtx,
        request: LendTerminalRequest,
    ) -> Result<LendTerminalResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let task = Box::pin(self.state.lend(request)).await?;
        Ok(LendTerminalResponse { task: Some(task) })
    }

    async fn take_back_terminal(
        &self,
        _caller: A::WorkbenchCtx,
        request: TakeBackTerminalRequest,
    ) -> Result<TakeBackTerminalResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.take_back(request).await
    }

    async fn dismiss_lend_proposal(
        &self,
        _caller: A::WorkbenchCtx,
        request: DismissLendProposalRequest,
    ) -> Result<DismissLendProposalResponse, Trailer> {
        let (tasks, _lease) = self.local_tasks()?;
        tasks.dismiss_proposal(&request).await?;
        Ok(DismissLendProposalResponse {})
    }

    async fn report_attempt(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReportAttemptRequest,
    ) -> Result<ReportAttemptResponse, Trailer> {
        let (outcome, summary) = read_report(&request)?;
        let handed = request.details.map(read_handed).transpose()?;
        let _lease = self.state.activity.acquire_lease();
        let reported = self
            .state
            .evidence_capture()?
            .report(request.token, outcome, summary, handed)
            .await
            .map_err(DomainError::from)?;
        Ok(ReportAttemptResponse {
            workspace: reported.workspace,
        })
    }

    async fn open_follow_up_task(
        &self,
        _caller: A::WorkbenchCtx,
        request: OpenFollowUpTaskRequest,
    ) -> Result<OpenFollowUpTaskResponse, Trailer> {
        let (tasks, _lease) = self.local_tasks()?;
        let task = tasks.open_follow_up(request).await?;
        Ok(OpenFollowUpTaskResponse { task: Some(task) })
    }

    async fn discard_kept_worktree(
        &self,
        _caller: A::WorkbenchCtx,
        request: DiscardKeptWorktreeRequest,
    ) -> Result<DiscardKeptWorktreeResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let tasks = self.state.local_tasks()?.clone();
        let state_dir = &self.state.evidence_capture()?.state_dir;
        let task = Box::pin(tasks.discard_kept(state_dir, request)).await?;
        Ok(DiscardKeptWorktreeResponse { task: Some(task) })
    }

    async fn read_attempt_work(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReadAttemptWorkRequest,
    ) -> Result<ReadAttemptWorkResponse, Trailer> {
        let (port, conversation) = self.work_of(request.task_id, &request.attempt_id).await?;
        let rows = port.rows(conversation, request.before, request.rows);
        rows.await.map_err(unread)
    }

    async fn read_attempt_work_detail(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReadAttemptWorkDetailRequest,
    ) -> Result<ReadAttemptWorkDetailResponse, Trailer> {
        let (port, conversation) = self.work_of(request.task_id, &request.attempt_id).await?;
        let detail = port.detail(conversation, request.id);
        detail.await.map_err(unread)
    }

    async fn read_delivery_change(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReadDeliveryChangeRequest,
    ) -> Result<ReadDeliveryChangeResponse, Trailer> {
        let ReadDeliveryChangeRequest {
            task_id: of_task,
            attempt_id,
            path,
        } = request;
        let (tasks, _lease) = self.local_tasks()?;
        let (task, attempt) = (task_id(of_task)?, local_tasks::attempt_id(&attempt_id)?);
        let (changes, kept) = tasks
            .changes_of(task, attempt, path.clone())
            .await
            .map_err(trailer)?
            .ok_or_else(|| invalid_request("This Attempt has no result."))?;
        if let Some(patch) = kept {
            return Ok(ReadDeliveryChangeResponse {
                result: Some(ShownChange::Patch(patch)),
            });
        }
        let Changes::Captured(changes) = changes else {
            return Err(invalid_request(
                "The changes of this result were not captured.",
            ));
        };
        let result = match crate::evidence::changes::patch(&changes, &path).await {
            Ok(patch) => ShownChange::Patch(patch),
            Err(NoPatch::NotChanged) => {
                return Err(invalid_request("This file is not among the changes."));
            }
            Err(why) => ShownChange::NoPatch(
                match why {
                    NoPatch::NotText => NoPatchReason::NotText,
                    NoPatch::TooLong => NoPatchReason::TooLong,
                    NoPatch::NotChanged | NoPatch::Gone => NoPatchReason::Gone,
                }
                .into(),
            ),
        };
        Ok(ReadDeliveryChangeResponse {
            result: Some(result),
        })
    }
}
