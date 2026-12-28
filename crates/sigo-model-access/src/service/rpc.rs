//! Generated `sigo.model_access.v1.ModelAccessService` implementation.

use super::overview::QuotaReport;
use super::{Arc, ModelAccessServiceState, SecretString, WorkbenchCall};
use crate::conversion::{detected_agent_to_wire, readiness_to_wire};
use crate::error::RequestError;
use sigo_protocol::model_access::v1::{
    ClearQuotaRequest, ClearQuotaResponse, ConnectCredentialRequest, ConnectCredentialResponse,
    ConnectCustomEndpointRequest, ConnectCustomEndpointResponse, DetectCliAgentsRequest,
    DetectCliAgentsResponse, DisconnectCredentialRequest, DisconnectCredentialResponse,
    DiscoverCustomModelsRequest, DiscoverCustomModelsResponse, GetCredentialBalanceRequest,
    GetCredentialBalanceResponse, GetOverviewRequest, GetOverviewResponse, GetQuotaRequest,
    GetQuotaResponse, ModelAccessService, RecheckCredentialRequest, RecheckCredentialResponse,
    ReplaceCredentialRequest, ReplaceCredentialResponse, ReportQuotaRequest, ReportQuotaResponse,
    StartCodingPlanSignInRequest, StartCodingPlanSignInResponse, UpdateSlotsRequest,
    UpdateSlotsResponse,
};
use sigo_rpc::{RpcAuthorizer, Trailer};
use sigo_types::error::IntoDomainError;
use sigo_types::id::{BotId, CredentialId, IdError, ModelId};

impl From<RequestError> for Trailer {
    fn from(error: RequestError) -> Self {
        error.into_domain_error().into()
    }
}

// Defer individual ID errors so the service can preserve validation and lookup precedence.
fn optional_id<T: std::str::FromStr<Err = IdError>>(raw: &str) -> Result<Option<T>, IdError> {
    let raw = raw.trim();
    (!raw.is_empty()).then(|| raw.parse()).transpose()
}

fn credential_id(id: &str) -> Result<CredentialId, RequestError> {
    id.trim()
        .parse()
        .map_err(crate::error::invalid_id("Invalid credentialId."))
}

/// Generated RPC service adapter for `sigo.model_access.v1.ModelAccessService`.
pub struct ModelAccessRpc {
    state: Arc<ModelAccessServiceState>,
}

impl ModelAccessRpc {
    pub fn new(state: Arc<ModelAccessServiceState>) -> Self {
        Self { state }
    }
}

impl<A: RpcAuthorizer> ModelAccessService<A> for ModelAccessRpc
where
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn get_overview(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetOverviewRequest,
    ) -> Result<GetOverviewResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let bot_id =
            optional_id(&request.bot_id).map_err(crate::error::invalid_id("Invalid botId."))?;
        let result = self.state.get_overview(bot_id.as_ref()).await?;
        Ok(GetOverviewResponse {
            environment_id: result.environment_id.into_inner(),
            credentials: result.credentials.into_iter().map(Into::into).collect(),
            detected_clis: result
                .detected_clis
                .into_iter()
                .map(detected_agent_to_wire)
                .collect(),
            coding_plans: result.coding_plans.into_iter().map(Into::into).collect(),
            bot_model: result.bot_model.map(Into::into),
            bot_models: result.bot_models.into_iter().map(Into::into).collect(),
            readiness: result.readiness.map(readiness_to_wire),
            quota_windows: result.quota_windows.into_iter().map(Into::into).collect(),
            coding_plan_choices: result
                .coding_plan_choices
                .into_iter()
                .map(Into::into)
                .collect(),
        })
    }

    async fn detect_cli_agents(
        &self,
        _caller: A::WorkbenchCtx,
        _request: DetectCliAgentsRequest,
    ) -> Result<DetectCliAgentsResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let (agents, recommended_coding_cli) = self.state.detect_cli_agents().await?;
        Ok(DetectCliAgentsResponse {
            detected_clis: agents.into_iter().map(detected_agent_to_wire).collect(),
            recommended_coding_cli,
        })
    }

    async fn update_slots(
        &self,
        _caller: A::WorkbenchCtx,
        request: UpdateSlotsRequest,
    ) -> Result<UpdateSlotsResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let bot_id = request
            .bot_id
            .trim()
            .parse()
            .map_err(crate::error::invalid_id("Invalid botId."))?;
        let (slots, readiness) = self
            .state
            .update_slots(
                bot_id,
                request.brain.map(TryInto::try_into).transpose(),
                request.routine_cheap.map(TryInto::try_into).transpose(),
            )
            .await?;
        Ok(UpdateSlotsResponse {
            slots: Some(slots.into()),
            readiness: Some(readiness_to_wire(readiness)),
        })
    }

    async fn connect_credential(
        &self,
        _caller: A::WorkbenchCtx,
        request: ConnectCredentialRequest,
    ) -> Result<ConnectCredentialResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let result = self
            .state
            .connect_credential(
                &request.provider,
                &SecretString::new(request.api_key),
                optional_id(&request.model_id),
                optional_id(&request.bot_id),
            )
            .await?;
        Ok(ConnectCredentialResponse {
            credential: Some(result.credential.into()),
            slots: result.slots.map(Into::into),
            readiness: result.readiness.map(readiness_to_wire),
        })
    }

    async fn connect_custom_endpoint(
        &self,
        _caller: A::WorkbenchCtx,
        request: ConnectCustomEndpointRequest,
    ) -> Result<ConnectCustomEndpointResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let result = self
            .state
            .connect_custom_endpoint(
                &request.base_url,
                &request.protocol,
                &SecretString::new(request.api_key),
                optional_id(&request.model_id),
                optional_id(&request.bot_id),
            )
            .await?;
        Ok(ConnectCustomEndpointResponse {
            credential: Some(result.credential.into()),
            slots: result.slots.map(Into::into),
            readiness: result.readiness.map(readiness_to_wire),
        })
    }

    async fn replace_credential(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReplaceCredentialRequest,
    ) -> Result<ReplaceCredentialResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let credential = self
            .state
            .replace_credential(
                credential_id(&request.credential_id)?,
                &SecretString::new(request.api_key),
                optional_id(&request.model_id),
            )
            .await?;
        Ok(ReplaceCredentialResponse {
            credential: Some(credential.into()),
        })
    }

    async fn recheck_credential(
        &self,
        _caller: A::WorkbenchCtx,
        request: RecheckCredentialRequest,
    ) -> Result<RecheckCredentialResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let result = self
            .state
            .recheck_credential(credential_id(&request.credential_id)?)
            .await?;
        Ok(RecheckCredentialResponse {
            credential: Some(result.credential.into()),
            ok: result.error_code.is_none(),
            error_code: result.error_code.unwrap_or_default(),
        })
    }

    async fn disconnect_credential(
        &self,
        _caller: A::WorkbenchCtx,
        request: DisconnectCredentialRequest,
    ) -> Result<DisconnectCredentialResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let id = credential_id(&request.credential_id)?;
        let replacement = request.replacement.map(TryInto::try_into).transpose()?;
        let bots = self
            .state
            .disconnect_credential(id.clone(), replacement)
            .await?;
        Ok(DisconnectCredentialResponse {
            deleted: true,
            credential_id: id.into_inner(),
            updated_bot_ids: bots.into_iter().map(BotId::into_inner).collect(),
        })
    }

    async fn get_credential_balance(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetCredentialBalanceRequest,
    ) -> Result<GetCredentialBalanceResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        Ok(self
            .state
            .get_credential_balance(credential_id(&request.credential_id)?)
            .await?
            .into())
    }

    async fn discover_custom_models(
        &self,
        _caller: A::WorkbenchCtx,
        request: DiscoverCustomModelsRequest,
    ) -> Result<DiscoverCustomModelsResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let result = self
            .state
            .discover_custom_models(
                &request.base_url,
                &request.protocol,
                &SecretString::new(request.api_key),
            )
            .await?;
        Ok(DiscoverCustomModelsResponse {
            normalized_base_url: result.normalized_url,
            models: result.models.into_iter().map(ModelId::into_inner).collect(),
        })
    }

    async fn get_quota(
        &self,
        _caller: A::WorkbenchCtx,
        _request: GetQuotaRequest,
    ) -> Result<GetQuotaResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let result = self.state.get_quota().await?;
        Ok(GetQuotaResponse {
            windows: result.windows.into_iter().map(Into::into).collect(),
            queued_events: result.queued_events.into_iter().map(Into::into).collect(),
            has_next_wake_at: result.next_wake_at.is_some(),
            next_wake_at: result.next_wake_at.unwrap_or_default(),
        })
    }

    async fn report_quota(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReportQuotaRequest,
    ) -> Result<ReportQuotaResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let bots = request.affected_bot_ids.into_iter().map(BotId::try_from);
        let report = QuotaReport::new(
            &request.subscription_key,
            &request.reason,
            request.has_resets_at.then_some(request.resets_at),
            bots,
        )?;
        let window = self.state.report_quota(report).await?;
        Ok(ReportQuotaResponse {
            window: Some(window.into()),
        })
    }

    async fn clear_quota(
        &self,
        _caller: A::WorkbenchCtx,
        request: ClearQuotaRequest,
    ) -> Result<ClearQuotaResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let (window, flushed_batches) = self.state.clear_quota(&request.subscription_key).await?;
        Ok(ClearQuotaResponse {
            window: Some(window.into()),
            flushed_batches,
        })
    }

    async fn start_coding_plan_sign_in(
        &self,
        _caller: A::WorkbenchCtx,
        request: StartCodingPlanSignInRequest,
    ) -> Result<StartCodingPlanSignInResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        Ok(self.state.start_sign_in(&request.coding_plan).await?.into())
    }
}
