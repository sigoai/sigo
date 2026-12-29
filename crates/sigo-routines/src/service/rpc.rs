use std::sync::Arc;

use sigo_protocol::routines::v1::{
    CheckConditionsRequest, CheckConditionsResponse, ClaimProposalWebhookUrlRequest,
    ClaimProposalWebhookUrlResponse, CreateRoutineRequest, CreateRoutineResponse,
    DeleteRoutineRequest, DeleteRoutineResponse, GetRoutineRequest, GetRoutineResponse,
    IngestSealedWebhookRequest, IngestSealedWebhookResponse, ListRoutinesRequest,
    ListRoutinesResponse, RoutinesService, RunRoutineNowRequest, RunRoutineNowResponse,
    SetBotRoutineMuteRequest, SetBotRoutineMuteResponse, ToggleRoutineRequest,
    ToggleRoutineResponse, UpdateRoutineRequest, UpdateRoutineResponse,
};
use sigo_rpc::{RpcAuthorizer, Trailer, WorkbenchCall};
use sigo_service_client::{SealedWebhookBoxJson, SealedWebhookDeliveryJson};
use sigo_types::error::IntoDomainError;
use sigo_types::id::{BotId, RoutineId};

use super::{RoutineError, RoutinesServiceState, invalid_request, is_uuid_lower};

fn trailer(err: RoutineError) -> Trailer {
    Trailer::from(err.into_domain_error())
}

fn bot_id(value: &str) -> Result<BotId, RoutineError> {
    value.parse().map_err(|source| RoutineError::InvalidId {
        message: "Invalid botId.",
        source,
    })
}

fn routine_id(value: &str) -> Result<RoutineId, RoutineError> {
    value.parse().map_err(|source| RoutineError::InvalidId {
        message: "Invalid routineId.",
        source,
    })
}

fn delivery(
    request: IngestSealedWebhookRequest,
) -> Result<SealedWebhookDeliveryJson, RoutineError> {
    let delivery = request
        .delivery
        .ok_or_else(|| invalid_request("delivery is required."))?;
    if !is_uuid_lower(&delivery.delivery_id) || !is_uuid_lower(&delivery.route_id) {
        return Err(invalid_request("Invalid sealed webhook delivery."));
    }
    let bot_id = delivery
        .bot_id
        .parse()
        .map_err(|source| RoutineError::InvalidId {
            message: "Invalid sealed webhook delivery.",
            source,
        })?;
    if delivery.received_at < 0 {
        return Err(invalid_request("Invalid sealed webhook delivery."));
    }
    let sealed_box = delivery
        .r#box
        .ok_or_else(|| invalid_request("delivery.box is required."))?;
    Ok(SealedWebhookDeliveryJson {
        delivery_id: delivery.delivery_id.parse()?,
        route_id: delivery.route_id.parse()?,
        bot_id,
        received_at: delivery.received_at,
        sealed_box: SealedWebhookBoxJson {
            version: sealed_box.version,
            epk: sealed_box.epk,
            ciphertext: sealed_box.ciphertext,
        },
    })
}

pub struct RoutinesRpc {
    state: Arc<RoutinesServiceState>,
}

impl RoutinesRpc {
    pub fn new(state: Arc<RoutinesServiceState>) -> Self {
        Self { state }
    }
}

impl<A: RpcAuthorizer> RoutinesService<A> for RoutinesRpc
where
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn list_routines(
        &self,
        _caller: A::WorkbenchCtx,
        request: ListRoutinesRequest,
    ) -> Result<ListRoutinesResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let bot_id = (!request.bot_id.is_empty())
            .then(|| bot_id(&request.bot_id))
            .transpose()
            .map_err(trailer)?;
        let result = self.state.list_routines(bot_id).await.map_err(trailer)?;
        Ok(ListRoutinesResponse {
            routines: result.routines.into_iter().map(Into::into).collect(),
            notifications_muted: result.notifications_muted,
            has_next_scheduled_wake_at: result.next_scheduled_wake_at.is_some(),
            next_scheduled_wake_at: result.next_scheduled_wake_at.unwrap_or_default(),
        })
    }

    async fn get_routine(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetRoutineRequest,
    ) -> Result<GetRoutineResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let id = routine_id(&request.routine_id).map_err(trailer)?;
        let detail = self.state.get_routine(&id).await.map_err(trailer)?;
        Ok(GetRoutineResponse {
            replayable_webhook_at: detail.replayable_webhook_at,
            routine: Some(detail.routine.into()),
            hits: detail.hits.into_iter().map(Into::into).collect(),
        })
    }

    async fn create_routine(
        &self,
        _caller: A::WorkbenchCtx,
        request: CreateRoutineRequest,
    ) -> Result<CreateRoutineResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let result = self
            .state
            .create_routine(request.try_into().map_err(trailer)?)
            .await
            .map_err(trailer)?;
        Ok(CreateRoutineResponse {
            routine: Some(result.routine.into()),
            one_time_webhook_url: result.one_time_webhook_url.unwrap_or_default(),
        })
    }

    async fn update_routine(
        &self,
        _caller: A::WorkbenchCtx,
        request: UpdateRoutineRequest,
    ) -> Result<UpdateRoutineResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let result = self
            .state
            .update_routine(request.try_into().map_err(trailer)?)
            .await
            .map_err(trailer)?;
        Ok(UpdateRoutineResponse {
            routine: Some(result.routine.into()),
            one_time_webhook_url: result.one_time_webhook_url.unwrap_or_default(),
        })
    }

    async fn toggle_routine(
        &self,
        _caller: A::WorkbenchCtx,
        request: ToggleRoutineRequest,
    ) -> Result<ToggleRoutineResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let id = routine_id(&request.routine_id).map_err(trailer)?;
        let version = request
            .has_expected_version
            .then_some(request.expected_version);
        let routine = self
            .state
            .toggle_routine(id, request.enabled, version)
            .await
            .map_err(trailer)?;
        Ok(ToggleRoutineResponse {
            routine: Some(routine.into()),
        })
    }

    async fn delete_routine(
        &self,
        _caller: A::WorkbenchCtx,
        request: DeleteRoutineRequest,
    ) -> Result<DeleteRoutineResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let id = routine_id(&request.routine_id).map_err(trailer)?;
        let version = request
            .has_expected_version
            .then_some(request.expected_version);
        self.state
            .delete_routine(&id, version)
            .await
            .map_err(trailer)?;
        Ok(DeleteRoutineResponse {
            deleted: true,
            routine_id: id.into_inner(),
        })
    }

    async fn run_routine_now(
        &self,
        _caller: A::WorkbenchCtx,
        request: RunRoutineNowRequest,
    ) -> Result<RunRoutineNowResponse, Trailer> {
        let id = routine_id(&request.routine_id).map_err(trailer)?;
        self.state
            .run_routine_now(&id, &request.trigger_summary)
            .await
            .map(Into::into)
            .map_err(trailer)
    }

    async fn check_conditions(
        &self,
        _caller: A::WorkbenchCtx,
        request: CheckConditionsRequest,
    ) -> Result<CheckConditionsResponse, Trailer> {
        let bot_id = (!request.bot_id.is_empty())
            .then(|| bot_id(&request.bot_id))
            .transpose()
            .map_err(trailer)?;
        let routine_id = (!request.routine_id.is_empty())
            .then(|| routine_id(&request.routine_id))
            .transpose()
            .map_err(trailer)?;
        let checked = self
            .state
            .check_conditions(bot_id, routine_id, request.force)
            .await
            .map_err(trailer)?;
        Ok(CheckConditionsResponse {
            checked: checked.into_iter().map(Into::into).collect(),
        })
    }

    async fn ingest_sealed_webhook(
        &self,
        _caller: A::WorkbenchCtx,
        request: IngestSealedWebhookRequest,
    ) -> Result<IngestSealedWebhookResponse, Trailer> {
        let delivery = delivery(request).map_err(trailer)?;
        self.state
            .ingest_sealed_webhook(delivery)
            .await
            .map(Into::into)
            .map_err(trailer)
    }

    async fn set_bot_routine_mute(
        &self,
        _caller: A::WorkbenchCtx,
        request: SetBotRoutineMuteRequest,
    ) -> Result<SetBotRoutineMuteResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let bot_id = bot_id(&request.bot_id).map_err(trailer)?;
        let notifications_muted = self
            .state
            .set_bot_routine_mute(&bot_id, request.muted)
            .await
            .map_err(trailer)?;
        Ok(SetBotRoutineMuteResponse {
            bot_id: bot_id.into_inner(),
            notifications_muted,
        })
    }

    fn claim_proposal_webhook_url(
        &self,
        _caller: A::WorkbenchCtx,
        request: ClaimProposalWebhookUrlRequest,
    ) -> impl Future<Output = Result<ClaimProposalWebhookUrlResponse, Trailer>> + Send {
        let _lease = self.state.activity.acquire_lease();
        let result = (|| {
            if request.card_id.is_empty() || request.card_id.len() > 128 {
                return Err(trailer(invalid_request("Invalid cardId.")));
            }
            let id = request
                .card_id
                .parse()
                .map_err(RoutineError::from)
                .map_err(trailer)?;
            Ok(match self.state.claim_proposal_webhook_url(&id) {
                Some((url, routine_id)) => ClaimProposalWebhookUrlResponse {
                    has_one_time_webhook_url: true,
                    one_time_webhook_url: url,
                    has_routine_id: true,
                    routine_id: routine_id.into_inner(),
                },
                None => ClaimProposalWebhookUrlResponse::default(),
            })
        })();
        std::future::ready(result)
    }
}
