//! Generated Protobuf `sigo.bots.v1.BotsService` RPC adapter for the Bots aggregate.

use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::bots::v1::{
    AcceptDeliveryRequest, AcceptDeliveryResponse, AnswerAgentRequestRequest,
    AnswerAgentRequestResponse, AnswerDecisionCardRequest, AnswerDecisionCardResponse,
    AnswerTaskFailureRequest, AnswerTaskFailureResponse, BotsService, CancelLocalTaskRequest,
    CancelLocalTaskResponse, CheckLendableRequest, CheckLendableResponse, CompactBotContextRequest,
    CompactBotContextResponse, CorrectAgentAnswerRequest, CorrectAgentAnswerResponse,
    CorrectDelegatedAnswerRequest, CorrectDelegatedAnswerResponse, CreateBotRequest,
    CreateBotResponse, CreateBotTaskRequest, CreateBotTaskResponse, DecideAgentGuardrailRequest,
    DecideAgentGuardrailResponse, DeleteBotRequest, DeleteBotResponse, DiscardKeptWorktreeRequest,
    DiscardKeptWorktreeResponse, DismissLendProposalRequest, DismissLendProposalResponse,
    EditLocalTaskRequest, EditLocalTaskResponse, GetBotDocumentRequest, GetBotDocumentResponse,
    GetBotInboxRequest, GetBotInboxResponse, GetBotRequest, GetBotResponse, GetProofDiffRequest,
    GetProofDiffResponse, LendTerminalRequest, LendTerminalResponse, ListBotTasksRequest,
    ListBotTasksResponse, ListBotsRequest, ListBotsResponse, ListDeliveryProofsRequest,
    ListDeliveryProofsResponse, ListLocalTasksRequest, ListLocalTasksResponse, LocalTaskInbox,
    MarkBotReadRequest, MarkBotReadResponse, NoPatchReason, OpenFollowUpTaskRequest,
    OpenFollowUpTaskResponse, ReadDeliveryChangeRequest, ReadDeliveryChangeResponse,
    ReplyDecisionCardRequest, ReplyDecisionCardResponse, ReportAttemptRequest,
    ReportAttemptResponse, RequestDeliveryChangesRequest, RequestDeliveryChangesResponse,
    SaveBotDocumentRequest, SaveBotDocumentResponse, SendBotMessageRequest, SendBotMessageResponse,
    StartCleanBotContextRequest, StartCleanBotContextResponse, StopBotTurnRequest,
    StopBotTurnResponse, StreamBotsRequest, StreamBotsResponse, SubmitDeliveryProofRequest,
    SubmitDeliveryProofResponse, TakeBackTerminalRequest, TakeBackTerminalResponse,
    UpdateBotPolicyRequest, UpdateBotPolicyResponse, UpdateBotRequest, UpdateBotResponse,
    UpdateBotTaskRequest, UpdateBotTaskResponse,
    read_delivery_change_response::Result as ShownChange,
};
use sigo_rpc::{ResponseSink, RpcAuthorizer, StatusCode, Trailer, WorkbenchCall};
use sigo_types::error::{DomainError, codes};
use tokio::sync::broadcast::error::RecvError;

use crate::bots_service::{BotsServiceState, internal_err, invalid_request};
use crate::evidence::{Changes, NoPatch};
use crate::local_tasks::{LocalTaskWork, read_report, trailer};
use crate::presets::{BOT_CONVERSATION_PROTOCOL_VERSION, is_valid_bot_id};
use crate::stream_inbox::{InboxEntries, SentInbox, changes_inbox};

/// Generated RPC service adapter for `sigo.bots.v1.BotsService`.
pub struct BotsRpc {
    state: Arc<BotsServiceState>,
}

impl BotsRpc {
    pub fn new(state: Arc<BotsServiceState>) -> Self {
        Self { state }
    }
}

async fn with_local_tasks<T: Send + 'static>(
    state: &Arc<BotsServiceState>,
    call: impl FnOnce(&LocalTaskWork) -> Result<T, Trailer> + Send + 'static,
) -> Result<T, Trailer> {
    let state = Arc::clone(state);
    let _lease = state.activity.acquire_lease();
    tokio::task::spawn_blocking(move || call(state.local_tasks()?))
        .await
        .map_err(internal_err)?
}

async fn read_inbox(state: &Arc<BotsServiceState>) -> Result<InboxEntries, Trailer> {
    let state = Arc::clone(state);
    tokio::task::spawn_blocking(move || {
        Ok(InboxEntries {
            bot_tasks: state.tasks.inbox_entries()?,
            local_tasks: local_task_inbox(&state)?,
        })
    })
    .await
    .map_err(internal_err)?
}

/// Without a readable table there are no Local Tasks to answer, and the rest of the Inbox works.
fn local_task_inbox(state: &BotsServiceState) -> Result<LocalTaskInbox, Trailer> {
    match state.local_tasks() {
        Ok(work) => work.inbox().map_err(trailer),
        Err(_) => Ok(LocalTaskInbox::default()),
    }
}

/// The whole state of a `StreamBots` subscriber, with the Inbox when it asked for it.
async fn snapshot_frame(
    state: &Arc<BotsServiceState>,
    target_bot: Option<String>,
    sent_inbox: Option<&mut SentInbox>,
) -> Result<StreamBotsResponse, Trailer> {
    let st = Arc::clone(state);
    let snapshot = tokio::task::spawn_blocking(move || {
        st.turns
            .build_snapshot_event(target_bot.as_deref(), |bot| st.build_documents(bot))
    })
    .await
    .map_err(internal_err)??;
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
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.list_bots())
            .await
            .map_err(internal_err)?
    }

    async fn create_bot(
        &self,
        _caller: A::WorkbenchCtx,
        request: CreateBotRequest,
    ) -> Result<CreateBotResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.create_bot(request))
            .await
            .map_err(internal_err)?
    }

    async fn get_bot(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetBotRequest,
    ) -> Result<GetBotResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.get_bot(&request))
            .await
            .map_err(internal_err)?
    }

    async fn update_bot(
        &self,
        _caller: A::WorkbenchCtx,
        request: UpdateBotRequest,
    ) -> Result<UpdateBotResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.update_bot(&request))
            .await
            .map_err(internal_err)?
    }

    async fn delete_bot(
        &self,
        _caller: A::WorkbenchCtx,
        request: DeleteBotRequest,
    ) -> Result<DeleteBotResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        state.stop_bot_terminals(&request.bot_id).await?;
        tokio::task::spawn_blocking(move || state.delete_bot(request))
            .await
            .map_err(internal_err)?
    }

    async fn get_bot_document(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetBotDocumentRequest,
    ) -> Result<GetBotDocumentResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.get_document(&request))
            .await
            .map_err(internal_err)?
    }

    async fn save_bot_document(
        &self,
        _caller: A::WorkbenchCtx,
        request: SaveBotDocumentRequest,
    ) -> Result<SaveBotDocumentResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.save_document(request))
            .await
            .map_err(internal_err)?
    }

    async fn send_bot_message(
        &self,
        _caller: A::WorkbenchCtx,
        request: SendBotMessageRequest,
    ) -> Result<SendBotMessageResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.turns.send_message(request).await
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
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.turns.mark_read(&request))
            .await
            .map_err(internal_err)?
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
        let state = Arc::clone(&self.state);
        if req.protocol_version != 0 && req.protocol_version != BOT_CONVERSATION_PROTOCOL_VERSION {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::BOT_CONVERSATION_VERSION_MISMATCH,
                "Unsupported Bot conversation protocol version.",
            ));
        }
        let target_bot = if req.bot_id.trim().is_empty() {
            None
        } else {
            let id = req.bot_id.trim().to_owned();
            if !is_valid_bot_id(&id) {
                return Err(invalid_request("Invalid botId."));
            }
            Some(id)
        };

        // Subscribe BEFORE snapshotting so no live events are missed.
        let mut rx = state.turns.subscribe();
        let mut sent_inbox = req.include_inbox.then(SentInbox::default);
        let snapshot = snapshot_frame(&state, target_bot.clone(), sent_inbox.as_mut()).await?;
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
                                    sent.change(read_inbox(&state).await?)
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
                            snapshot_frame(&state, target_bot.clone(), sent_inbox.as_mut()).await?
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

    async fn list_bot_tasks(
        &self,
        _caller: A::WorkbenchCtx,
        request: ListBotTasksRequest,
    ) -> Result<ListBotTasksResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.tasks.list_tasks(&request.bot_id))
            .await
            .map_err(internal_err)?
    }

    fn create_bot_task(
        &self,
        _caller: A::WorkbenchCtx,
        _request: CreateBotTaskRequest,
    ) -> impl Future<Output = Result<CreateBotTaskResponse, Trailer>> + Send {
        std::future::ready(Err(Trailer::error(
            StatusCode::FailedPrecondition,
            codes::INVALID_REQUEST,
            "This version of Sigo no longer starts work this way. Ask the Bot in its conversation.",
        )))
    }

    async fn update_bot_task(
        &self,
        _caller: A::WorkbenchCtx,
        request: UpdateBotTaskRequest,
    ) -> Result<UpdateBotTaskResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.tasks.update_task(request).await
    }

    async fn correct_delegated_answer(
        &self,
        _caller: A::WorkbenchCtx,
        request: CorrectDelegatedAnswerRequest,
    ) -> Result<CorrectDelegatedAnswerResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.tasks.correct_delegated_answer(request).await
    }

    async fn update_bot_policy(
        &self,
        _caller: A::WorkbenchCtx,
        request: UpdateBotPolicyRequest,
    ) -> Result<UpdateBotPolicyResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.tasks.update_policy(&request))
            .await
            .map_err(internal_err)?
    }

    async fn get_bot_inbox(
        &self,
        _caller: A::WorkbenchCtx,
        _request: GetBotInboxRequest,
    ) -> Result<GetBotInboxResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || {
            let mut inbox = state.tasks.get_inbox()?;
            inbox.local_tasks = Some(local_task_inbox(&state)?);
            Ok(inbox)
        })
        .await
        .map_err(internal_err)?
    }

    async fn submit_delivery_proof(
        &self,
        _caller: A::WorkbenchCtx,
        request: SubmitDeliveryProofRequest,
    ) -> Result<SubmitDeliveryProofResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.proofs.submit_delivery_proof(&request))
            .await
            .map_err(internal_err)?
    }

    async fn list_delivery_proofs(
        &self,
        _caller: A::WorkbenchCtx,
        request: ListDeliveryProofsRequest,
    ) -> Result<ListDeliveryProofsResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.proofs.list_delivery_proofs(&request))
            .await
            .map_err(internal_err)?
    }

    async fn get_proof_diff(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetProofDiffRequest,
    ) -> Result<GetProofDiffResponse, Trailer> {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || state.proofs.get_proof_diff(&request))
            .await
            .map_err(internal_err)?
    }

    async fn list_local_tasks(
        &self,
        _caller: A::WorkbenchCtx,
        request: ListLocalTasksRequest,
    ) -> Result<ListLocalTasksResponse, Trailer> {
        with_local_tasks(&self.state, move |tasks| tasks.list(request)).await
    }

    async fn edit_local_task(
        &self,
        _caller: A::WorkbenchCtx,
        request: EditLocalTaskRequest,
    ) -> Result<EditLocalTaskResponse, Trailer> {
        let task = with_local_tasks(&self.state, move |tasks| tasks.edit(request)).await?;
        Ok(EditLocalTaskResponse { task: Some(task) })
    }

    async fn accept_delivery(
        &self,
        _caller: A::WorkbenchCtx,
        request: AcceptDeliveryRequest,
    ) -> Result<AcceptDeliveryResponse, Trailer> {
        let task = with_local_tasks(&self.state, move |tasks| tasks.accept(request)).await?;
        Ok(AcceptDeliveryResponse { task: Some(task) })
    }

    async fn answer_agent_request(
        &self,
        _caller: A::WorkbenchCtx,
        request: AnswerAgentRequestRequest,
    ) -> Result<AnswerAgentRequestResponse, Trailer> {
        let task = with_local_tasks(&self.state, move |tasks| tasks.answer_agent(request)).await?;
        Ok(AnswerAgentRequestResponse { task: Some(task) })
    }

    async fn decide_agent_guardrail(
        &self,
        _caller: A::WorkbenchCtx,
        request: DecideAgentGuardrailRequest,
    ) -> Result<DecideAgentGuardrailResponse, Trailer> {
        let task =
            with_local_tasks(&self.state, move |tasks| tasks.decide_guardrail(request)).await?;
        Ok(DecideAgentGuardrailResponse { task: Some(task) })
    }

    async fn correct_agent_answer(
        &self,
        _caller: A::WorkbenchCtx,
        request: CorrectAgentAnswerRequest,
    ) -> Result<CorrectAgentAnswerResponse, Trailer> {
        let task = with_local_tasks(&self.state, move |tasks| {
            tasks.correct_agent_answer(request)
        })
        .await?;
        Ok(CorrectAgentAnswerResponse { task: Some(task) })
    }

    async fn request_delivery_changes(
        &self,
        _caller: A::WorkbenchCtx,
        request: RequestDeliveryChangesRequest,
    ) -> Result<RequestDeliveryChangesResponse, Trailer> {
        let task =
            with_local_tasks(&self.state, move |tasks| tasks.request_changes(request)).await?;
        Ok(RequestDeliveryChangesResponse { task: Some(task) })
    }

    async fn cancel_local_task(
        &self,
        _caller: A::WorkbenchCtx,
        request: CancelLocalTaskRequest,
    ) -> Result<CancelLocalTaskResponse, Trailer> {
        let task = with_local_tasks(&self.state, move |tasks| tasks.cancel(request)).await?;
        Ok(CancelLocalTaskResponse { task: Some(task) })
    }

    async fn answer_task_failure(
        &self,
        _caller: A::WorkbenchCtx,
        request: AnswerTaskFailureRequest,
    ) -> Result<AnswerTaskFailureResponse, Trailer> {
        let task =
            with_local_tasks(&self.state, move |tasks| tasks.answer_failure(request)).await?;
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
        with_local_tasks(&self.state, move |tasks| tasks.dismiss_proposal(&request)).await?;
        Ok(DismissLendProposalResponse {})
    }

    async fn report_attempt(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReportAttemptRequest,
    ) -> Result<ReportAttemptResponse, Trailer> {
        let (outcome, summary) = read_report(&request)?;
        let _lease = self.state.activity.acquire_lease();
        self.state
            .evidence_capture()?
            .report(request.token, outcome, summary)
            .await
            .map_err(DomainError::from)?;
        Ok(ReportAttemptResponse {})
    }

    async fn open_follow_up_task(
        &self,
        _caller: A::WorkbenchCtx,
        request: OpenFollowUpTaskRequest,
    ) -> Result<OpenFollowUpTaskResponse, Trailer> {
        let task =
            with_local_tasks(&self.state, move |tasks| tasks.open_follow_up(request)).await?;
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

    async fn read_delivery_change(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReadDeliveryChangeRequest,
    ) -> Result<ReadDeliveryChangeResponse, Trailer> {
        let ReadDeliveryChangeRequest {
            task_id,
            attempt_id,
            path,
        } = request;
        let changes = with_local_tasks(&self.state, move |tasks| {
            tasks.changes_of(task_id, attempt_id)
        })
        .await?;
        let Changes::Captured(changes) = changes else {
            return Err(invalid_request(
                "The changes of this result were not captured.",
            ));
        };
        let result = match changes.patch(&path).await {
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
