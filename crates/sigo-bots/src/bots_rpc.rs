//! Generated Protobuf `sigo.bots.v1.BotsService` RPC adapter for the Bots aggregate.
use sigo_types::id::BotId;

use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::bots::v1::{
    AnswerDecisionCardRequest, AnswerDecisionCardResponse, BotsService, CompactBotContextRequest,
    CompactBotContextResponse, CorrectDelegatedAnswerRequest, CorrectDelegatedAnswerResponse,
    CreateBotRequest, CreateBotResponse, CreateBotTaskRequest, CreateBotTaskResponse,
    DeleteBotRequest, DeleteBotResponse, GetBotDocumentRequest, GetBotDocumentResponse,
    GetBotInboxRequest, GetBotInboxResponse, GetBotRequest, GetBotResponse, GetProofDiffRequest,
    GetProofDiffResponse, ListBotTasksRequest, ListBotTasksResponse, ListBotsRequest,
    ListBotsResponse, ListDeliveryProofsRequest, ListDeliveryProofsResponse, MarkBotReadRequest,
    MarkBotReadResponse, ReplyDecisionCardRequest, ReplyDecisionCardResponse,
    SaveBotDocumentRequest, SaveBotDocumentResponse, SendBotMessageRequest, SendBotMessageResponse,
    StartCleanBotContextRequest, StartCleanBotContextResponse, StopBotTurnRequest,
    StopBotTurnResponse, StreamBotsRequest, StreamBotsResponse, SubmitDeliveryProofRequest,
    SubmitDeliveryProofResponse, UpdateBotPolicyRequest, UpdateBotPolicyResponse, UpdateBotRequest,
    UpdateBotResponse, UpdateBotTaskRequest, UpdateBotTaskResponse,
};
use sigo_rpc::{ResponseSink, RpcAuthorizer, StatusCode, Trailer, WorkbenchCall};
use sigo_types::error::{IntoDomainError, codes};
use tokio::sync::broadcast::error::RecvError;

use crate::bots_service::BotsServiceState;
mod service;

fn invalid_request(message: &str) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, message)
}
use crate::presets::BOT_CONVERSATION_PROTOCOL_VERSION;
use crate::stream_inbox::{InboxChange, InboxEntries, SentInbox, changes_inbox};

impl From<InboxChange> for sigo_protocol::bots::v1::BotInboxChange {
    fn from(change: InboxChange) -> Self {
        Self {
            reset: change.reset,
            entries_json: change.entries_json,
            removed_task_ids: change
                .removed_task_ids
                .into_iter()
                .map(sigo_types::id::TaskId::into_inner)
                .collect(),
        }
    }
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

async fn read_inbox(state: &BotsServiceState) -> Result<InboxEntries, Trailer> {
    state.tasks.inbox_entries().await.map_err(Into::into)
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
        Some(sent) => Some(sent.reset(read_inbox(state).await?).into()),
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
        state
            .tasks
            .cleanup_bot(
                &request
                    .bot_id
                    .parse()
                    .map_err(|_| invalid_request("Invalid botId."))?,
            )
            .await;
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
                                    sent.change(read_inbox(state).await?).map(Into::into)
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

    async fn list_bot_tasks(
        &self,
        _caller: A::WorkbenchCtx,
        request: ListBotTasksRequest,
    ) -> Result<ListBotTasksResponse, Trailer> {
        let state = &self.state;
        let _lease = state.activity.acquire_lease();
        state
            .tasks
            .list_tasks(
                &request
                    .bot_id
                    .parse()
                    .map_err(|_| invalid_request("Invalid botId."))?,
            )
            .await
    }

    async fn create_bot_task(
        &self,
        _caller: A::WorkbenchCtx,
        request: CreateBotTaskRequest,
    ) -> Result<CreateBotTaskResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state.tasks.create_task(request).await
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
        let state = &self.state;
        let _lease = state.activity.acquire_lease();
        state.tasks.update_policy(&request).await
    }

    async fn get_bot_inbox(
        &self,
        _caller: A::WorkbenchCtx,
        _request: GetBotInboxRequest,
    ) -> Result<GetBotInboxResponse, Trailer> {
        let state = &self.state;
        let _lease = state.activity.acquire_lease();
        state.tasks.get_inbox().await
    }

    async fn submit_delivery_proof(
        &self,
        _caller: A::WorkbenchCtx,
        request: SubmitDeliveryProofRequest,
    ) -> Result<SubmitDeliveryProofResponse, Trailer> {
        let state = &self.state;
        let _lease = state.activity.acquire_lease();
        state.proofs.submit_delivery_proof(&request).await
    }

    async fn list_delivery_proofs(
        &self,
        _caller: A::WorkbenchCtx,
        request: ListDeliveryProofsRequest,
    ) -> Result<ListDeliveryProofsResponse, Trailer> {
        let state = &self.state;
        let _lease = state.activity.acquire_lease();
        state.proofs.list_delivery_proofs(&request).await
    }

    async fn get_proof_diff(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetProofDiffRequest,
    ) -> Result<GetProofDiffResponse, Trailer> {
        let state = &self.state;
        let _lease = state.activity.acquire_lease();
        state.proofs.get_proof_diff(&request).await
    }
}
