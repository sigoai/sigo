//! Native `ModelAccessService` dispatch helpers for `sigo-native` (SIGO-1120).
//!
//! All API key inputs are immediately wrapped in `SecretString` and passed directly to
//! `sigo-environment-client::EnvironmentClient` without ever being written into any view-model
//! slice, snapshot, automation state, or log output.

use sigo_environment_client::{
    ConnectCustomEndpointSpec, ConnectModelCredentialInfo, ConnectModelCredentialSpec,
    DetectCliAgentsInfo, DisconnectModelCredentialInfo, DiscoverCustomModelsInfo,
    DiscoverCustomModelsSpec, ModelAccessOverviewInfo, ModelCredentialBalanceInfo, ModelQuotaInfo,
    ModelSlotTargetInfo, RecheckModelCredentialInfo, ReplaceModelCredentialInfo,
    ReplaceModelCredentialSpec, StartCodingPlanSignInInfo, UpdateModelSlotsInfo,
    UpdateModelSlotsSpec,
};
use sigo_types::id::{BotId, CredentialId, EnvironmentId, ModelId};
use sigo_types::secret::SecretString;

use crate::computers::ComputersManager;
use crate::state::ShellError;

fn optional_secret(raw: &str) -> Option<SecretString> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(SecretString::new(trimmed.to_owned()))
    }
}

pub(crate) async fn get_overview(
    computers: &ComputersManager,
    environment_id: Option<&EnvironmentId>,
    bot_id: Option<&BotId>,
) -> Result<ModelAccessOverviewInfo, ShellError> {
    let (client, _) = computers.resolve_environment_client(environment_id).await?;
    client
        .get_model_access_overview(bot_id)
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))
}

pub(crate) async fn detect_cli_agents(
    computers: &ComputersManager,
    environment_id: Option<&EnvironmentId>,
) -> Result<DetectCliAgentsInfo, ShellError> {
    let (client, _) = computers.resolve_environment_client(environment_id).await?;
    client
        .detect_cli_agents()
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))
}

pub(crate) async fn update_slots(
    computers: &ComputersManager,
    environment_id: Option<&EnvironmentId>,
    bot_id: &BotId,
    brain: Option<ModelSlotTargetInfo>,
    routine_cheap: Option<ModelSlotTargetInfo>,
) -> Result<UpdateModelSlotsInfo, ShellError> {
    let (client, _) = computers.resolve_environment_client(environment_id).await?;
    let spec = UpdateModelSlotsSpec {
        bot_id: bot_id.clone(),
        brain,
        routine_cheap,
    };
    client
        .update_model_slots(&spec)
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))
}

pub(crate) async fn connect_credential(
    computers: &ComputersManager,
    environment_id: Option<&EnvironmentId>,
    provider: &str,
    api_key: String,
    model_id: Option<&ModelId>,
    bot_id: Option<&BotId>,
) -> Result<ConnectModelCredentialInfo, ShellError> {
    let key = optional_secret(&api_key)
        .ok_or_else(|| ShellError::InvalidIntent("API key is required".into()))?;
    let (client, _) = computers.resolve_environment_client(environment_id).await?;
    let spec = ConnectModelCredentialSpec {
        provider: provider.trim().to_owned(),
        api_key: key,
        model_id: model_id.cloned(),
        bot_id: bot_id.cloned(),
    };
    client
        .connect_model_credential(&spec)
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))
}

pub(crate) async fn connect_custom_endpoint(
    computers: &ComputersManager,
    environment_id: Option<&EnvironmentId>,
    base_url: &str,
    protocol: &str,
    api_key: String,
    model_id: Option<&ModelId>,
    bot_id: Option<&BotId>,
) -> Result<ConnectModelCredentialInfo, ShellError> {
    let (client, _) = computers.resolve_environment_client(environment_id).await?;
    let spec = ConnectCustomEndpointSpec {
        base_url: base_url.trim().to_owned(),
        protocol: protocol.trim().to_owned(),
        api_key: optional_secret(&api_key),
        model_id: model_id.cloned(),
        bot_id: bot_id.cloned(),
    };
    client
        .connect_custom_endpoint(&spec)
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))
}

pub(crate) async fn replace_credential(
    computers: &ComputersManager,
    environment_id: Option<&EnvironmentId>,
    credential_id: &CredentialId,
    api_key: String,
    model_id: Option<&ModelId>,
) -> Result<ReplaceModelCredentialInfo, ShellError> {
    let key = optional_secret(&api_key)
        .ok_or_else(|| ShellError::InvalidIntent("New API key is required".into()))?;
    let (client, _) = computers.resolve_environment_client(environment_id).await?;
    let spec = ReplaceModelCredentialSpec {
        credential_id: credential_id.clone(),
        api_key: key,
        model_id: model_id.cloned(),
    };
    client
        .replace_model_credential(&spec)
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))
}

pub(crate) async fn recheck_credential(
    computers: &ComputersManager,
    environment_id: Option<&EnvironmentId>,
    credential_id: &CredentialId,
) -> Result<RecheckModelCredentialInfo, ShellError> {
    let (client, _) = computers.resolve_environment_client(environment_id).await?;
    client
        .recheck_model_credential(credential_id)
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))
}

pub(crate) async fn disconnect_credential(
    computers: &ComputersManager,
    environment_id: Option<&EnvironmentId>,
    credential_id: &CredentialId,
    replacement: Option<ModelSlotTargetInfo>,
) -> Result<DisconnectModelCredentialInfo, ShellError> {
    let (client, _) = computers.resolve_environment_client(environment_id).await?;
    client
        .disconnect_model_credential(credential_id, replacement.as_ref())
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))
}

pub(crate) async fn get_credential_balance(
    computers: &ComputersManager,
    environment_id: Option<&EnvironmentId>,
    credential_id: &CredentialId,
) -> Result<ModelCredentialBalanceInfo, ShellError> {
    let (client, _) = computers.resolve_environment_client(environment_id).await?;
    client
        .get_model_credential_balance(credential_id)
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))
}

pub(crate) async fn discover_custom_models(
    computers: &ComputersManager,
    environment_id: Option<&EnvironmentId>,
    base_url: &str,
    protocol: &str,
    api_key: String,
) -> Result<DiscoverCustomModelsInfo, ShellError> {
    let (client, _) = computers.resolve_environment_client(environment_id).await?;
    let spec = DiscoverCustomModelsSpec {
        base_url: base_url.trim().to_owned(),
        protocol: protocol.trim().to_owned(),
        api_key: optional_secret(&api_key),
    };
    client
        .discover_custom_models(&spec)
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))
}

pub(crate) async fn get_quota(
    computers: &ComputersManager,
    environment_id: Option<&EnvironmentId>,
) -> Result<ModelQuotaInfo, ShellError> {
    let (client, _) = computers.resolve_environment_client(environment_id).await?;
    client
        .get_model_quota()
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))
}

pub(crate) async fn start_coding_plan_sign_in(
    computers: &ComputersManager,
    environment_id: Option<&EnvironmentId>,
    coding_plan: &str,
) -> Result<StartCodingPlanSignInInfo, ShellError> {
    let (client, _) = computers.resolve_environment_client(environment_id).await?;
    client
        .start_coding_plan_sign_in(coding_plan.trim())
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::account::AccountSnapshot;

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
        let snapshot = crate::bindings::models::snapshot::ModelSlotTargetVm::from(target.clone());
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
