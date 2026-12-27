pub(crate) mod snapshot;

use super::run;
use crate::ShellError;
use crate::binding_id::{JsId, OptionalJsId};
use nsh_core::prelude::module;
use sigo_environment_client::{
    ConnectCustomEndpointSpec, ConnectModelCredentialSpec, DiscoverCustomModelsSpec,
    EnvironmentClient, EnvironmentClientError, ReplaceModelCredentialSpec, UpdateModelSlotsSpec,
};
use sigo_types::id::{BotId, CredentialId, EnvironmentId, ModelId};
use sigo_types::secret::SecretString;
use snapshot::{
    ConnectModelCredentialVm, DetectCliAgentsVm, DisconnectModelCredentialVm,
    DiscoverCustomModelsVm, ModelAccessOverviewVm, ModelCredentialBalanceVm, ModelQuotaVm,
    ModelSlotTargetVm, RecheckModelCredentialVm, ReplaceModelCredentialVm, StartCodingPlanSignInVm,
    UpdateModelSlotsVm,
};

/// Native `ModelAccessService` bridge exposed to TSX via `import { SigoModels } from "sigo-native"`
/// (SIGO-1120). API keys are wrapped in `SecretString` immediately and never stored in any
/// view-model slice, log, or automation snapshot.
#[module]
pub struct SigoModels;

#[module]
impl SigoModels {
    /// Reads available models and configuration for the selected Computer and Bot.
    pub async fn get_overview(
        computer: String,
        bot_id: OptionalJsId<BotId>,
    ) -> Result<ModelAccessOverviewVm, ShellError> {
        model_call(&computer, |client| async move {
            client.get_model_access_overview(bot_id.as_ref()).await
        })
        .await
    }

    /// Reads the CLI agents installed on the selected Computer.
    pub async fn detect_cli_agents(computer: String) -> Result<DetectCliAgentsVm, ShellError> {
        model_call(&computer, |client| async move {
            client.detect_cli_agents().await
        })
        .await
    }

    /// Updates the model targets used by a Bot.
    pub async fn update_slots(
        computer: String,
        bot_id: JsId<BotId>,
        brain: Option<ModelSlotTargetVm>,
        routine_cheap: Option<ModelSlotTargetVm>,
    ) -> Result<UpdateModelSlotsVm, ShellError> {
        model_call(&computer, |client| async move {
            client
                .update_model_slots(&UpdateModelSlotsSpec {
                    bot_id: bot_id.into_inner(),
                    brain: brain.map(Into::into),
                    routine_cheap: routine_cheap.map(Into::into),
                })
                .await
        })
        .await
    }

    /// Connects a provider credential and returns its public metadata.
    pub async fn connect_credential(
        computer: String,
        provider: String,
        api_key: String,
        model_id: OptionalJsId<ModelId>,
        bot_id: OptionalJsId<BotId>,
    ) -> Result<ConnectModelCredentialVm, ShellError> {
        let api_key = optional_secret(&api_key)
            .ok_or_else(|| ShellError::InvalidIntent("API key is required".into()))?;
        model_call(&computer, |client| async move {
            client
                .connect_model_credential(&ConnectModelCredentialSpec {
                    provider: provider.trim().to_owned(),
                    api_key,
                    model_id: model_id.into_inner(),
                    bot_id: bot_id.into_inner(),
                })
                .await
        })
        .await
    }

    /// Connects a custom endpoint and returns its public metadata.
    pub async fn connect_custom_endpoint(
        computer: String,
        base_url: String,
        protocol: String,
        api_key: String,
        model_id: OptionalJsId<ModelId>,
        bot_id: OptionalJsId<BotId>,
    ) -> Result<ConnectModelCredentialVm, ShellError> {
        let api_key = optional_secret(&api_key);
        model_call(&computer, |client| async move {
            client
                .connect_custom_endpoint(&ConnectCustomEndpointSpec {
                    base_url: base_url.trim().to_owned(),
                    protocol: protocol.trim().to_owned(),
                    api_key,
                    model_id: model_id.into_inner(),
                    bot_id: bot_id.into_inner(),
                })
                .await
        })
        .await
    }

    /// Replaces a credential without exposing the stored key.
    pub async fn replace_credential(
        computer: String,
        credential_id: JsId<CredentialId>,
        api_key: String,
        model_id: OptionalJsId<ModelId>,
    ) -> Result<ReplaceModelCredentialVm, ShellError> {
        let api_key = optional_secret(&api_key)
            .ok_or_else(|| ShellError::InvalidIntent("New API key is required".into()))?;
        model_call(&computer, |client| async move {
            client
                .replace_model_credential(&ReplaceModelCredentialSpec {
                    credential_id: credential_id.into_inner(),
                    api_key,
                    model_id: model_id.into_inner(),
                })
                .await
        })
        .await
    }

    /// Checks whether the credential can still be used.
    pub async fn recheck_credential(
        computer: String,
        credential_id: JsId<CredentialId>,
    ) -> Result<RecheckModelCredentialVm, ShellError> {
        model_call(&computer, |client| async move {
            client
                .recheck_model_credential(credential_id.as_ref())
                .await
        })
        .await
    }

    /// Disconnects a credential and applies any replacement target.
    pub async fn disconnect_credential(
        computer: String,
        credential_id: JsId<CredentialId>,
        replacement: Option<ModelSlotTargetVm>,
    ) -> Result<DisconnectModelCredentialVm, ShellError> {
        model_call(&computer, |client| async move {
            client
                .disconnect_model_credential(
                    credential_id.as_ref(),
                    replacement.map(Into::into).as_ref(),
                )
                .await
        })
        .await
    }

    /// Reads the balance reported by a provider.
    pub async fn get_credential_balance(
        computer: String,
        credential_id: JsId<CredentialId>,
    ) -> Result<ModelCredentialBalanceVm, ShellError> {
        model_call(&computer, |client| async move {
            client
                .get_model_credential_balance(credential_id.as_ref())
                .await
        })
        .await
    }

    /// Lists models advertised by a custom endpoint.
    pub async fn discover_custom_models(
        computer: String,
        base_url: String,
        protocol: String,
        api_key: String,
    ) -> Result<DiscoverCustomModelsVm, ShellError> {
        let api_key = optional_secret(&api_key);
        model_call(&computer, |client| async move {
            client
                .discover_custom_models(&DiscoverCustomModelsSpec {
                    base_url: base_url.trim().to_owned(),
                    protocol: protocol.trim().to_owned(),
                    api_key,
                })
                .await
        })
        .await
    }

    /// Reads the selected Computer's current model quota.
    pub async fn get_quota(computer: String) -> Result<ModelQuotaVm, ShellError> {
        model_call(
            &computer,
            |client| async move { client.get_model_quota().await },
        )
        .await
    }

    /// Starts sign-in for the selected coding plan.
    pub async fn start_coding_plan_sign_in(
        computer: String,
        coding_plan: String,
    ) -> Result<StartCodingPlanSignInVm, ShellError> {
        model_call(&computer, |client| async move {
            client.start_coding_plan_sign_in(coding_plan.trim()).await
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
    call: impl FnOnce(EnvironmentClient) -> F + Send + 'static,
) -> Result<V, ShellError>
where
    T: Send + 'static,
    V: From<T>,
    F: Future<Output = Result<T, EnvironmentClientError>> + Send + 'static,
{
    let environment = model_environment(computer)?;
    let response = run(|active| async move {
        let (client, _) = active
            .computers
            .resolve_environment_client(environment.as_ref())
            .await?;
        call(client)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))
    })
    .await??;
    Ok(response.into())
}

fn optional_secret(raw: &str) -> Option<SecretString> {
    let trimmed = raw.trim();
    (!trimmed.is_empty()).then(|| SecretString::new(trimmed.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::account::AccountSnapshot;
    use sigo_environment_client::{ModelAccessOverviewInfo, ModelSlotTargetInfo};

    #[test]
    fn model_slot_round_trip_preserves_typed_identifiers_and_mode() {
        let target = ModelSlotTargetInfo {
            mode: "byok_api".into(),
            provider: "openrouter".into(),
            model_id: Some("model-1".parse().unwrap()),
            credential_id: Some("credential-1".parse().unwrap()),
            cli_kind: String::new(),
            effort: "high".into(),
        };
        let snapshot = ModelSlotTargetVm::from(target.clone());
        assert_eq!(ModelSlotTargetInfo::from(snapshot), target);
    }

    #[test]
    fn secret_material_is_redacted_in_debug_and_absent_from_snapshots() {
        let api_key = "sk-ant-api03-TESTSECRETVALUE1234567890";
        let pat = "sigo_pat_Ab3xK9mQ2vLr7TzW4nYp8sHc1dFg6j0eXq2B";

        let secret_opt = optional_secret(api_key).unwrap();
        assert!(!format!("{secret_opt:?}").contains(api_key));

        let acct_json = serde_json::to_string(&AccountSnapshot::default()).unwrap();
        assert!(!acct_json.contains(api_key));
        assert!(!acct_json.contains(pat));

        let overview_json = serde_json::to_string(&ModelAccessOverviewInfo::default()).unwrap();
        assert!(!overview_json.contains("apiKey"));
        assert!(!overview_json.contains("token"));
    }
}
