pub(crate) mod snapshot;

use crate::binding_id::{JsId, OptionalJsId};
use crate::composition::root;
use crate::{ComputersManager, ShellError, models};
use nsh_core::prelude::module;
use sigo_types::id::{BotId, CredentialId, EnvironmentId, ModelId};
use snapshot::*;

/// Native `ModelAccessService` bridge exposed to TSX via `import { SigoModels } from "sigo-native"`
/// (SIGO-1120). API keys are wrapped in `SecretString` immediately and never stored in any
/// view-model slice, log, or automation snapshot.
#[module]
pub struct SigoModels;

#[module]
impl SigoModels {
    pub async fn get_overview(
        computer: String,
        bot_id: OptionalJsId<BotId>,
    ) -> Result<ModelAccessOverviewVm, ShellError> {
        model_call(&computer, |computers, environment| async move {
            models::get_overview(&computers, environment.as_ref(), bot_id.as_ref()).await
        })
        .await
    }

    pub async fn detect_cli_agents(computer: String) -> Result<DetectCliAgentsVm, ShellError> {
        model_call(&computer, |computers, environment| async move {
            models::detect_cli_agents(&computers, environment.as_ref()).await
        })
        .await
    }

    pub async fn update_slots(
        computer: String,
        bot_id: JsId<BotId>,
        brain: Option<ModelSlotTargetVm>,
        routine_cheap: Option<ModelSlotTargetVm>,
    ) -> Result<UpdateModelSlotsVm, ShellError> {
        model_call(&computer, |computers, environment| async move {
            models::update_slots(
                &computers,
                environment.as_ref(),
                bot_id.as_ref(),
                brain.map(Into::into),
                routine_cheap.map(Into::into),
            )
            .await
        })
        .await
    }

    pub async fn connect_credential(
        computer: String,
        provider: String,
        api_key: String,
        model_id: OptionalJsId<ModelId>,
        bot_id: OptionalJsId<BotId>,
    ) -> Result<ConnectModelCredentialVm, ShellError> {
        model_call(&computer, |computers, environment| async move {
            models::connect_credential(
                &computers,
                environment.as_ref(),
                &provider,
                api_key,
                model_id.as_ref(),
                bot_id.as_ref(),
            )
            .await
        })
        .await
    }

    pub async fn connect_custom_endpoint(
        computer: String,
        base_url: String,
        protocol: String,
        api_key: String,
        model_id: OptionalJsId<ModelId>,
        bot_id: OptionalJsId<BotId>,
    ) -> Result<ConnectModelCredentialVm, ShellError> {
        model_call(&computer, |computers, environment| async move {
            models::connect_custom_endpoint(
                &computers,
                environment.as_ref(),
                &base_url,
                &protocol,
                api_key,
                model_id.as_ref(),
                bot_id.as_ref(),
            )
            .await
        })
        .await
    }

    pub async fn replace_credential(
        computer: String,
        credential_id: JsId<CredentialId>,
        api_key: String,
        model_id: OptionalJsId<ModelId>,
    ) -> Result<ReplaceModelCredentialVm, ShellError> {
        model_call(&computer, |computers, environment| async move {
            models::replace_credential(
                &computers,
                environment.as_ref(),
                credential_id.as_ref(),
                api_key,
                model_id.as_ref(),
            )
            .await
        })
        .await
    }

    pub async fn recheck_credential(
        computer: String,
        credential_id: JsId<CredentialId>,
    ) -> Result<RecheckModelCredentialVm, ShellError> {
        model_call(&computer, |computers, environment| async move {
            models::recheck_credential(&computers, environment.as_ref(), credential_id.as_ref())
                .await
        })
        .await
    }

    pub async fn disconnect_credential(
        computer: String,
        credential_id: JsId<CredentialId>,
        replacement: Option<ModelSlotTargetVm>,
    ) -> Result<DisconnectModelCredentialVm, ShellError> {
        model_call(&computer, |computers, environment| async move {
            models::disconnect_credential(
                &computers,
                environment.as_ref(),
                credential_id.as_ref(),
                replacement.map(Into::into),
            )
            .await
        })
        .await
    }

    pub async fn get_credential_balance(
        computer: String,
        credential_id: JsId<CredentialId>,
    ) -> Result<ModelCredentialBalanceVm, ShellError> {
        model_call(&computer, |computers, environment| async move {
            models::get_credential_balance(&computers, environment.as_ref(), credential_id.as_ref())
                .await
        })
        .await
    }

    pub async fn discover_custom_models(
        computer: String,
        base_url: String,
        protocol: String,
        api_key: String,
    ) -> Result<DiscoverCustomModelsVm, ShellError> {
        model_call(&computer, |computers, environment| async move {
            models::discover_custom_models(
                &computers,
                environment.as_ref(),
                &base_url,
                &protocol,
                api_key,
            )
            .await
        })
        .await
    }

    pub async fn get_quota(computer: String) -> Result<ModelQuotaVm, ShellError> {
        model_call(&computer, |computers, environment| async move {
            models::get_quota(&computers, environment.as_ref()).await
        })
        .await
    }

    pub async fn start_coding_plan_sign_in(
        computer: String,
        coding_plan: String,
    ) -> Result<StartCodingPlanSignInVm, ShellError> {
        model_call(&computer, |computers, environment| async move {
            models::start_coding_plan_sign_in(&computers, environment.as_ref(), &coding_plan).await
        })
        .await
    }
}

fn model_environment(value: &str) -> Result<Option<EnvironmentId>, ShellError> {
    match value.trim() {
        "" | "local" => Ok(None),
        value => value.parse().map(Some).map_err(|_| {
            ShellError::InvalidIntent(
                "Invalid computer. Refresh My computers and try again.".to_owned(),
            )
        }),
    }
}

async fn model_call<T, V, F>(
    computer: &str,
    call: impl FnOnce(ComputersManager, Option<EnvironmentId>) -> F,
) -> Result<V, ShellError>
where
    T: Send + 'static,
    V: From<T>,
    F: Future<Output = Result<T, ShellError>> + Send + 'static,
{
    let environment = model_environment(computer)?;
    let active = root()?;
    let response = active
        .runtime
        .run_tracked(call(active.computers.clone(), environment))
        .await??;
    Ok(response.into())
}
