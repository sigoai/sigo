//! Typed desktop client wrapper for `sigo.model_access.v1.ModelAccessService` (ADR-0087,
//! SIGO-1120).
//!
//! All `sigo_protocol::model_access::v1` protobuf types are translated strictly inside this module
//! and never appear in the public API. API key request fields use `sigo_types::secret::SecretString`
//! so secrets are redacted in `Debug` output and never persisted in snapshots or logs.

use prost::Message as _;
use serde::{Deserialize, Serialize};
use sigo_protocol::model_access::v1::{
    CoalescedQuotaEvent as ProtoCoalescedQuotaEvent, CodingPlanChoice as ProtoCodingPlanChoice,
    CodingPlanChoices as ProtoCodingPlanChoices,
    CodingPlanModelChoice as ProtoCodingPlanModelChoice,
    CodingPlanReadiness as ProtoCodingPlanReadiness,
    ConnectCredentialRequest as ProtoConnectCredentialRequest,
    ConnectCredentialResponse as ProtoConnectCredentialResponse,
    ConnectCustomEndpointRequest as ProtoConnectCustomEndpointRequest,
    ConnectCustomEndpointResponse as ProtoConnectCustomEndpointResponse,
    DetectCliAgentsRequest as ProtoDetectCliAgentsRequest,
    DetectCliAgentsResponse as ProtoDetectCliAgentsResponse,
    DetectedCliAgent as ProtoDetectedCliAgent,
    DisconnectCredentialRequest as ProtoDisconnectCredentialRequest,
    DisconnectCredentialResponse as ProtoDisconnectCredentialResponse,
    DiscoverCustomModelsRequest as ProtoDiscoverCustomModelsRequest,
    DiscoverCustomModelsResponse as ProtoDiscoverCustomModelsResponse,
    GetCredentialBalanceRequest as ProtoGetCredentialBalanceRequest,
    GetCredentialBalanceResponse as ProtoGetCredentialBalanceResponse,
    GetOverviewRequest as ProtoGetOverviewRequest, GetOverviewResponse as ProtoGetOverviewResponse,
    GetQuotaRequest as ProtoGetQuotaRequest, GetQuotaResponse as ProtoGetQuotaResponse,
    ModelCredentialSummary as ProtoModelCredentialSummary, ModelReadiness as ProtoModelReadiness,
    ModelReadinessFix as ProtoModelReadinessFix, ModelSlotConfig as ProtoModelSlotConfig,
    ModelSlotTarget as ProtoModelSlotTarget, QuotaWindowState as ProtoQuotaWindowState,
    RecheckCredentialRequest as ProtoRecheckCredentialRequest,
    RecheckCredentialResponse as ProtoRecheckCredentialResponse,
    ReplaceCredentialRequest as ProtoReplaceCredentialRequest,
    ReplaceCredentialResponse as ProtoReplaceCredentialResponse,
    StartCodingPlanSignInRequest as ProtoStartCodingPlanSignInRequest,
    StartCodingPlanSignInResponse as ProtoStartCodingPlanSignInResponse,
    UpdateSlotsRequest as ProtoUpdateSlotsRequest, UpdateSlotsResponse as ProtoUpdateSlotsResponse,
};
use sigo_types::secret::SecretString;

use crate::types::EnvironmentClientError;

pub(crate) const MODEL_ACCESS_GET_OVERVIEW_PATH: &str =
    "/sigo.model_access.v1.ModelAccessService/GetOverview";
pub(crate) const MODEL_ACCESS_DETECT_CLI_AGENTS_PATH: &str =
    "/sigo.model_access.v1.ModelAccessService/DetectCliAgents";
pub(crate) const MODEL_ACCESS_UPDATE_SLOTS_PATH: &str =
    "/sigo.model_access.v1.ModelAccessService/UpdateSlots";
pub(crate) const MODEL_ACCESS_CONNECT_CREDENTIAL_PATH: &str =
    "/sigo.model_access.v1.ModelAccessService/ConnectCredential";
pub(crate) const MODEL_ACCESS_CONNECT_CUSTOM_ENDPOINT_PATH: &str =
    "/sigo.model_access.v1.ModelAccessService/ConnectCustomEndpoint";
pub(crate) const MODEL_ACCESS_REPLACE_CREDENTIAL_PATH: &str =
    "/sigo.model_access.v1.ModelAccessService/ReplaceCredential";
pub(crate) const MODEL_ACCESS_RECHECK_CREDENTIAL_PATH: &str =
    "/sigo.model_access.v1.ModelAccessService/RecheckCredential";
pub(crate) const MODEL_ACCESS_DISCONNECT_CREDENTIAL_PATH: &str =
    "/sigo.model_access.v1.ModelAccessService/DisconnectCredential";
pub(crate) const MODEL_ACCESS_GET_CREDENTIAL_BALANCE_PATH: &str =
    "/sigo.model_access.v1.ModelAccessService/GetCredentialBalance";
pub(crate) const MODEL_ACCESS_DISCOVER_CUSTOM_MODELS_PATH: &str =
    "/sigo.model_access.v1.ModelAccessService/DiscoverCustomModels";
pub(crate) const MODEL_ACCESS_GET_QUOTA_PATH: &str =
    "/sigo.model_access.v1.ModelAccessService/GetQuota";
pub(crate) const MODEL_ACCESS_START_CODING_PLAN_SIGN_IN_PATH: &str =
    "/sigo.model_access.v1.ModelAccessService/StartCodingPlanSignIn";

/// Metadata for a saved model credential on an Environment (never includes the secret API key).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCredentialSummaryInfo {
    pub id: String,
    pub environment_id: String,
    pub provider: String,
    pub mode: String,
    pub base_url: String,
    pub key_last4: String,
    pub status: String,
    pub checked_at: Option<i64>,
    pub region: String,
    pub protocol: String,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Detected local coding CLI agent (e.g. Claude Code, Codex, Antigravity).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedCliAgentInfo {
    pub id: String,
    pub binary: String,
    pub display_name: String,
    pub detected: bool,
    pub status: String,
    pub executable_path: String,
    pub version: String,
    pub brain_adapter_kind: String,
    pub coding_run_command: String,
    pub updated_at: i64,
}

/// Model target assigned to a Bot slot (`brain` or `routine_cheap`).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSlotTargetInfo {
    pub mode: String,
    pub provider: String,
    pub model_id: String,
    pub credential_id: String,
    pub cli_kind: String,
    pub effort: String,
}

/// Per-Bot model slot configuration.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSlotConfigInfo {
    pub bot_id: String,
    pub brain: Option<ModelSlotTargetInfo>,
    pub routine_cheap: Option<ModelSlotTargetInfo>,
    pub updated_at: i64,
}

/// Remediation hint attached to a `ModelReadinessInfo` entry.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelReadinessFixInfo {
    pub kind: String,
    pub coding_plan: String,
    pub command: String,
    pub guide_url: String,
    pub resets_at: Option<i64>,
    pub credential_id: String,
    pub provider_name: String,
    pub billing_url: String,
}

/// Readiness state for a coding plan or Bot model slot.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelReadinessInfo {
    pub state: String,
    pub coding_plan: String,
    pub credential_id: String,
    pub fix: Option<ModelReadinessFixInfo>,
    pub checked_at: Option<i64>,
}

/// Readiness summary for one coding plan on an Environment.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodingPlanReadinessInfo {
    pub coding_plan: String,
    pub display_name: String,
    pub readiness: Option<ModelReadinessInfo>,
}

/// Selectable effort/option entry for a coding plan model.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodingPlanChoiceInfo {
    pub value: String,
    pub name: String,
    pub description: String,
}

/// Selectable model entry for a coding plan.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodingPlanModelChoiceInfo {
    pub value: String,
    pub name: String,
    pub description: String,
    pub has_efforts: bool,
    pub efforts: Vec<CodingPlanChoiceInfo>,
}

/// Model and effort choices advertised by a coding plan.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodingPlanChoicesInfo {
    pub coding_plan: String,
    pub models: Vec<CodingPlanModelChoiceInfo>,
    pub efforts: Vec<CodingPlanChoiceInfo>,
}

/// Subscription quota window state on an Environment.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaWindowStateInfo {
    pub subscription_key: String,
    pub environment_id: String,
    pub status: String,
    pub exhausted_at: Option<i64>,
    pub resets_at: Option<i64>,
    pub probe_count: u32,
    pub reason: Option<String>,
    pub affected_bot_ids: Vec<String>,
    pub queued_count: u32,
    pub updated_at: i64,
}

/// Coalesced event waiting for a quota window reset.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoalescedQuotaEventInfo {
    pub id: String,
    pub subscription_key: String,
    pub target_key: String,
    pub bot_id: String,
    pub task_id: String,
    pub routine_id: String,
    pub source: String,
    pub entity_key: String,
    pub latest_payload_json: String,
    pub event_count: u32,
    pub first_seen_at: i64,
    pub last_seen_at: i64,
}

/// Response from `ModelAccessService/GetOverview`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelAccessOverviewInfo {
    pub environment_id: String,
    pub credentials: Vec<ModelCredentialSummaryInfo>,
    pub detected_clis: Vec<DetectedCliAgentInfo>,
    pub coding_plans: Vec<CodingPlanReadinessInfo>,
    pub bot_model: Option<ModelSlotConfigInfo>,
    pub bot_models: Vec<ModelSlotConfigInfo>,
    pub readiness: Option<ModelReadinessInfo>,
    pub quota_windows: Vec<QuotaWindowStateInfo>,
    pub coding_plan_choices: Vec<CodingPlanChoicesInfo>,
}

/// Response from `ModelAccessService/DetectCliAgents`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectCliAgentsInfo {
    pub detected_clis: Vec<DetectedCliAgentInfo>,
    pub recommended_coding_cli: String,
}

/// Request payload for `ModelAccessService/UpdateSlots`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct UpdateModelSlotsSpec {
    pub bot_id: String,
    pub brain: Option<ModelSlotTargetInfo>,
    pub routine_cheap: Option<ModelSlotTargetInfo>,
}

/// Response from `ModelAccessService/UpdateSlots`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateModelSlotsInfo {
    pub slots: Option<ModelSlotConfigInfo>,
    pub readiness: Option<ModelReadinessInfo>,
}

/// Request payload for `ModelAccessService/ConnectCredential`.
///
/// `api_key` is wrapped in `SecretString` so `Debug` never prints key material.
#[derive(Debug, Clone)]
pub struct ConnectModelCredentialSpec {
    pub provider: String,
    pub api_key: SecretString,
    pub model_id: String,
    pub bot_id: String,
}

/// Response from `ModelAccessService/ConnectCredential` and `ConnectCustomEndpoint`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectModelCredentialInfo {
    pub credential: Option<ModelCredentialSummaryInfo>,
    pub slots: Option<ModelSlotConfigInfo>,
    pub readiness: Option<ModelReadinessInfo>,
}

/// Request payload for `ModelAccessService/ConnectCustomEndpoint`.
///
/// `api_key` is wrapped in `SecretString` so `Debug` never prints key material.
#[derive(Debug, Clone)]
pub struct ConnectCustomEndpointSpec {
    pub base_url: String,
    pub protocol: String,
    pub api_key: Option<SecretString>,
    pub model_id: String,
    pub bot_id: String,
}

/// Request payload for `ModelAccessService/ReplaceCredential`.
#[derive(Debug, Clone)]
pub struct ReplaceModelCredentialSpec {
    pub credential_id: String,
    pub api_key: SecretString,
    pub model_id: String,
}

/// Response from `ModelAccessService/ReplaceCredential`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceModelCredentialInfo {
    pub credential: Option<ModelCredentialSummaryInfo>,
}

/// Response from `ModelAccessService/RecheckCredential`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecheckModelCredentialInfo {
    pub credential: Option<ModelCredentialSummaryInfo>,
    pub ok: bool,
    pub error_code: String,
}

/// Response from `ModelAccessService/DisconnectCredential`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisconnectModelCredentialInfo {
    pub deleted: bool,
    pub credential_id: String,
    pub updated_bot_ids: Vec<String>,
}

/// Response from `ModelAccessService/GetCredentialBalance`.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCredentialBalanceInfo {
    pub credential_id: String,
    pub provider: String,
    pub status: String,
    pub amount: Option<f64>,
    pub currency: String,
    pub formatted: String,
}

/// Request payload for `ModelAccessService/DiscoverCustomModels`.
#[derive(Debug, Clone)]
pub struct DiscoverCustomModelsSpec {
    pub base_url: String,
    pub protocol: String,
    pub api_key: Option<SecretString>,
}

/// Response from `ModelAccessService/DiscoverCustomModels`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverCustomModelsInfo {
    pub normalized_base_url: String,
    pub models: Vec<String>,
}

/// Response from `ModelAccessService/GetQuota`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelQuotaInfo {
    pub windows: Vec<QuotaWindowStateInfo>,
    pub queued_events: Vec<CoalescedQuotaEventInfo>,
    pub next_wake_at: Option<i64>,
}

/// Reference to the terminal opened by `ModelAccessService/StartCodingPlanSignIn`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodingPlanSignInTerminalRefInfo {
    pub core_id: String,
    pub terminal_id: String,
}

/// Response from `ModelAccessService/StartCodingPlanSignIn`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartCodingPlanSignInInfo {
    pub terminal: Option<CodingPlanSignInTerminalRefInfo>,
    pub command: String,
}

// ---------------------------------------------------------------------------
// Private proto <-> domain translation
// ---------------------------------------------------------------------------

fn from_proto_credential(p: ProtoModelCredentialSummary) -> ModelCredentialSummaryInfo {
    ModelCredentialSummaryInfo {
        id: p.id,
        environment_id: p.environment_id,
        provider: p.provider,
        mode: p.mode,
        base_url: p.base_url,
        key_last4: p.key_last4,
        status: p.status,
        checked_at: p.has_checked_at.then_some(p.checked_at),
        region: p.region,
        protocol: p.protocol,
        created_at: p.created_at,
        updated_at: p.updated_at,
    }
}

fn from_proto_cli(p: ProtoDetectedCliAgent) -> DetectedCliAgentInfo {
    DetectedCliAgentInfo {
        id: p.id,
        binary: p.binary,
        display_name: p.display_name,
        detected: p.detected,
        status: p.status,
        executable_path: p.executable_path,
        version: p.version,
        brain_adapter_kind: p.brain_adapter_kind,
        coding_run_command: p.coding_run_command,
        updated_at: p.updated_at,
    }
}

fn from_proto_slot_target(p: ProtoModelSlotTarget) -> ModelSlotTargetInfo {
    ModelSlotTargetInfo {
        mode: p.mode,
        provider: p.provider,
        model_id: p.model_id,
        credential_id: p.credential_id,
        cli_kind: p.cli_kind,
        effort: p.effort,
    }
}

fn to_proto_slot_target(t: &ModelSlotTargetInfo) -> ProtoModelSlotTarget {
    ProtoModelSlotTarget {
        mode: t.mode.clone(),
        provider: t.provider.clone(),
        model_id: t.model_id.clone(),
        credential_id: t.credential_id.clone(),
        cli_kind: t.cli_kind.clone(),
        effort: t.effort.clone(),
    }
}

fn from_proto_slot_config(p: ProtoModelSlotConfig) -> ModelSlotConfigInfo {
    ModelSlotConfigInfo {
        bot_id: p.bot_id,
        brain: p.brain.map(from_proto_slot_target),
        routine_cheap: p.routine_cheap.map(from_proto_slot_target),
        updated_at: p.updated_at,
    }
}

fn from_proto_readiness_fix(p: ProtoModelReadinessFix) -> ModelReadinessFixInfo {
    ModelReadinessFixInfo {
        kind: p.kind,
        coding_plan: p.coding_plan,
        command: p.command,
        guide_url: p.guide_url,
        resets_at: p.has_resets_at.then_some(p.resets_at),
        credential_id: p.credential_id,
        provider_name: p.provider_name,
        billing_url: p.billing_url,
    }
}

fn from_proto_readiness(p: ProtoModelReadiness) -> ModelReadinessInfo {
    ModelReadinessInfo {
        state: p.state,
        coding_plan: p.coding_plan,
        credential_id: p.credential_id,
        fix: p.fix.map(from_proto_readiness_fix),
        checked_at: p.has_checked_at.then_some(p.checked_at),
    }
}

fn from_proto_coding_plan_readiness(p: ProtoCodingPlanReadiness) -> CodingPlanReadinessInfo {
    CodingPlanReadinessInfo {
        coding_plan: p.coding_plan,
        display_name: p.display_name,
        readiness: p.readiness.map(from_proto_readiness),
    }
}

fn from_proto_choice(p: ProtoCodingPlanChoice) -> CodingPlanChoiceInfo {
    CodingPlanChoiceInfo {
        value: p.value,
        name: p.name,
        description: p.description,
    }
}

fn from_proto_model_choice(p: ProtoCodingPlanModelChoice) -> CodingPlanModelChoiceInfo {
    CodingPlanModelChoiceInfo {
        value: p.value,
        name: p.name,
        description: p.description,
        has_efforts: p.has_efforts,
        efforts: p.efforts.into_iter().map(from_proto_choice).collect(),
    }
}

fn from_proto_choices(p: ProtoCodingPlanChoices) -> CodingPlanChoicesInfo {
    CodingPlanChoicesInfo {
        coding_plan: p.coding_plan,
        models: p.models.into_iter().map(from_proto_model_choice).collect(),
        efforts: p.efforts.into_iter().map(from_proto_choice).collect(),
    }
}

fn from_proto_quota_window(p: ProtoQuotaWindowState) -> QuotaWindowStateInfo {
    QuotaWindowStateInfo {
        subscription_key: p.subscription_key,
        environment_id: p.environment_id,
        status: p.status,
        exhausted_at: p.has_exhausted_at.then_some(p.exhausted_at),
        resets_at: p.has_resets_at.then_some(p.resets_at),
        probe_count: p.probe_count,
        reason: p.has_reason.then_some(p.reason),
        affected_bot_ids: p.affected_bot_ids,
        queued_count: p.queued_count,
        updated_at: p.updated_at,
    }
}

fn from_proto_quota_event(p: ProtoCoalescedQuotaEvent) -> CoalescedQuotaEventInfo {
    CoalescedQuotaEventInfo {
        id: p.id,
        subscription_key: p.subscription_key,
        target_key: p.target_key,
        bot_id: p.bot_id,
        task_id: p.task_id,
        routine_id: p.routine_id,
        source: p.source,
        entity_key: p.entity_key,
        latest_payload_json: p.latest_payload_json,
        event_count: p.event_count,
        first_seen_at: p.first_seen_at,
        last_seen_at: p.last_seen_at,
    }
}

pub(crate) fn encode_get_overview_request(bot_id: Option<&str>) -> Vec<u8> {
    ProtoGetOverviewRequest {
        bot_id: bot_id.unwrap_or_default().to_owned(),
    }
    .encode_to_vec()
}

pub(crate) fn decode_get_overview_response(
    bytes: &[u8],
) -> Result<ModelAccessOverviewInfo, EnvironmentClientError> {
    let resp = ProtoGetOverviewResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Transport(format!("invalid GetOverviewResponse: {err}"))
    })?;
    Ok(ModelAccessOverviewInfo {
        environment_id: resp.environment_id,
        credentials: resp
            .credentials
            .into_iter()
            .map(from_proto_credential)
            .collect(),
        detected_clis: resp.detected_clis.into_iter().map(from_proto_cli).collect(),
        coding_plans: resp
            .coding_plans
            .into_iter()
            .map(from_proto_coding_plan_readiness)
            .collect(),
        bot_model: resp.bot_model.map(from_proto_slot_config),
        bot_models: resp
            .bot_models
            .into_iter()
            .map(from_proto_slot_config)
            .collect(),
        readiness: resp.readiness.map(from_proto_readiness),
        quota_windows: resp
            .quota_windows
            .into_iter()
            .map(from_proto_quota_window)
            .collect(),
        coding_plan_choices: resp
            .coding_plan_choices
            .into_iter()
            .map(from_proto_choices)
            .collect(),
    })
}

pub(crate) fn encode_detect_cli_agents_request() -> Vec<u8> {
    ProtoDetectCliAgentsRequest {}.encode_to_vec()
}

pub(crate) fn decode_detect_cli_agents_response(
    bytes: &[u8],
) -> Result<DetectCliAgentsInfo, EnvironmentClientError> {
    let resp = ProtoDetectCliAgentsResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Transport(format!("invalid DetectCliAgentsResponse: {err}"))
    })?;
    Ok(DetectCliAgentsInfo {
        detected_clis: resp.detected_clis.into_iter().map(from_proto_cli).collect(),
        recommended_coding_cli: resp.recommended_coding_cli,
    })
}

pub(crate) fn encode_update_slots_request(spec: &UpdateModelSlotsSpec) -> Vec<u8> {
    ProtoUpdateSlotsRequest {
        bot_id: spec.bot_id.clone(),
        brain: spec.brain.as_ref().map(to_proto_slot_target),
        routine_cheap: spec.routine_cheap.as_ref().map(to_proto_slot_target),
    }
    .encode_to_vec()
}

pub(crate) fn decode_update_slots_response(
    bytes: &[u8],
) -> Result<UpdateModelSlotsInfo, EnvironmentClientError> {
    let resp = ProtoUpdateSlotsResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Transport(format!("invalid UpdateSlotsResponse: {err}"))
    })?;
    Ok(UpdateModelSlotsInfo {
        slots: resp.slots.map(from_proto_slot_config),
        readiness: resp.readiness.map(from_proto_readiness),
    })
}

pub(crate) fn encode_connect_credential_request(spec: &ConnectModelCredentialSpec) -> Vec<u8> {
    ProtoConnectCredentialRequest {
        provider: spec.provider.clone(),
        api_key: spec.api_key.expose_secret().to_owned(),
        model_id: spec.model_id.clone(),
        bot_id: spec.bot_id.clone(),
    }
    .encode_to_vec()
}

pub(crate) fn decode_connect_credential_response(
    bytes: &[u8],
) -> Result<ConnectModelCredentialInfo, EnvironmentClientError> {
    let resp = ProtoConnectCredentialResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Transport(format!("invalid ConnectCredentialResponse: {err}"))
    })?;
    Ok(ConnectModelCredentialInfo {
        credential: resp.credential.map(from_proto_credential),
        slots: resp.slots.map(from_proto_slot_config),
        readiness: resp.readiness.map(from_proto_readiness),
    })
}

pub(crate) fn encode_connect_custom_endpoint_request(spec: &ConnectCustomEndpointSpec) -> Vec<u8> {
    ProtoConnectCustomEndpointRequest {
        base_url: spec.base_url.clone(),
        protocol: spec.protocol.clone(),
        api_key: spec
            .api_key
            .as_ref()
            .map(|secret| secret.expose_secret().to_owned())
            .unwrap_or_default(),
        model_id: spec.model_id.clone(),
        bot_id: spec.bot_id.clone(),
    }
    .encode_to_vec()
}

pub(crate) fn decode_connect_custom_endpoint_response(
    bytes: &[u8],
) -> Result<ConnectModelCredentialInfo, EnvironmentClientError> {
    let resp = ProtoConnectCustomEndpointResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Transport(format!("invalid ConnectCustomEndpointResponse: {err}"))
    })?;
    Ok(ConnectModelCredentialInfo {
        credential: resp.credential.map(from_proto_credential),
        slots: resp.slots.map(from_proto_slot_config),
        readiness: resp.readiness.map(from_proto_readiness),
    })
}

pub(crate) fn encode_replace_credential_request(spec: &ReplaceModelCredentialSpec) -> Vec<u8> {
    ProtoReplaceCredentialRequest {
        credential_id: spec.credential_id.clone(),
        api_key: spec.api_key.expose_secret().to_owned(),
        model_id: spec.model_id.clone(),
    }
    .encode_to_vec()
}

pub(crate) fn decode_replace_credential_response(
    bytes: &[u8],
) -> Result<ReplaceModelCredentialInfo, EnvironmentClientError> {
    let resp = ProtoReplaceCredentialResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Transport(format!("invalid ReplaceCredentialResponse: {err}"))
    })?;
    Ok(ReplaceModelCredentialInfo {
        credential: resp.credential.map(from_proto_credential),
    })
}

pub(crate) fn encode_recheck_credential_request(credential_id: &str) -> Vec<u8> {
    ProtoRecheckCredentialRequest {
        credential_id: credential_id.to_owned(),
    }
    .encode_to_vec()
}

pub(crate) fn decode_recheck_credential_response(
    bytes: &[u8],
) -> Result<RecheckModelCredentialInfo, EnvironmentClientError> {
    let resp = ProtoRecheckCredentialResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Transport(format!("invalid RecheckCredentialResponse: {err}"))
    })?;
    Ok(RecheckModelCredentialInfo {
        credential: resp.credential.map(from_proto_credential),
        ok: resp.ok,
        error_code: resp.error_code,
    })
}

pub(crate) fn encode_disconnect_credential_request(
    credential_id: &str,
    replacement: Option<&ModelSlotTargetInfo>,
) -> Vec<u8> {
    ProtoDisconnectCredentialRequest {
        credential_id: credential_id.to_owned(),
        replacement: replacement.map(to_proto_slot_target),
    }
    .encode_to_vec()
}

pub(crate) fn decode_disconnect_credential_response(
    bytes: &[u8],
) -> Result<DisconnectModelCredentialInfo, EnvironmentClientError> {
    let resp = ProtoDisconnectCredentialResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Transport(format!("invalid DisconnectCredentialResponse: {err}"))
    })?;
    Ok(DisconnectModelCredentialInfo {
        deleted: resp.deleted,
        credential_id: resp.credential_id,
        updated_bot_ids: resp.updated_bot_ids,
    })
}

pub(crate) fn encode_get_credential_balance_request(credential_id: &str) -> Vec<u8> {
    ProtoGetCredentialBalanceRequest {
        credential_id: credential_id.to_owned(),
    }
    .encode_to_vec()
}

pub(crate) fn decode_get_credential_balance_response(
    bytes: &[u8],
) -> Result<ModelCredentialBalanceInfo, EnvironmentClientError> {
    let resp = ProtoGetCredentialBalanceResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Transport(format!("invalid GetCredentialBalanceResponse: {err}"))
    })?;
    Ok(ModelCredentialBalanceInfo {
        credential_id: resp.credential_id,
        provider: resp.provider,
        status: resp.status,
        amount: resp.has_amount.then_some(resp.amount),
        currency: resp.currency,
        formatted: resp.formatted,
    })
}

pub(crate) fn encode_discover_custom_models_request(spec: &DiscoverCustomModelsSpec) -> Vec<u8> {
    ProtoDiscoverCustomModelsRequest {
        base_url: spec.base_url.clone(),
        protocol: spec.protocol.clone(),
        api_key: spec
            .api_key
            .as_ref()
            .map(|secret| secret.expose_secret().to_owned())
            .unwrap_or_default(),
    }
    .encode_to_vec()
}

pub(crate) fn decode_discover_custom_models_response(
    bytes: &[u8],
) -> Result<DiscoverCustomModelsInfo, EnvironmentClientError> {
    let resp = ProtoDiscoverCustomModelsResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Transport(format!("invalid DiscoverCustomModelsResponse: {err}"))
    })?;
    Ok(DiscoverCustomModelsInfo {
        normalized_base_url: resp.normalized_base_url,
        models: resp.models,
    })
}

pub(crate) fn encode_get_quota_request() -> Vec<u8> {
    ProtoGetQuotaRequest {}.encode_to_vec()
}

pub(crate) fn decode_get_quota_response(
    bytes: &[u8],
) -> Result<ModelQuotaInfo, EnvironmentClientError> {
    let resp = ProtoGetQuotaResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Transport(format!("invalid GetQuotaResponse: {err}"))
    })?;
    Ok(ModelQuotaInfo {
        windows: resp
            .windows
            .into_iter()
            .map(from_proto_quota_window)
            .collect(),
        queued_events: resp
            .queued_events
            .into_iter()
            .map(from_proto_quota_event)
            .collect(),
        next_wake_at: resp.has_next_wake_at.then_some(resp.next_wake_at),
    })
}

pub(crate) fn encode_start_coding_plan_sign_in_request(coding_plan: &str) -> Vec<u8> {
    ProtoStartCodingPlanSignInRequest {
        coding_plan: coding_plan.to_owned(),
    }
    .encode_to_vec()
}

pub(crate) fn decode_start_coding_plan_sign_in_response(
    bytes: &[u8],
) -> Result<StartCodingPlanSignInInfo, EnvironmentClientError> {
    let resp = ProtoStartCodingPlanSignInResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Transport(format!("invalid StartCodingPlanSignInResponse: {err}"))
    })?;
    Ok(StartCodingPlanSignInInfo {
        terminal: resp.terminal.map(|t| CodingPlanSignInTerminalRefInfo {
            core_id: t.core_id,
            terminal_id: t.terminal_id,
        }),
        command: resp.command,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_formatting_redacts_api_keys_in_all_specs() {
        let secret = "sk-ant-api03-SUPERSECRETKEY9999999999";
        let connect = ConnectModelCredentialSpec {
            provider: "anthropic".into(),
            api_key: SecretString::new(secret.to_owned()),
            model_id: "claude-sonnet-4-5".into(),
            bot_id: "bot-1".into(),
        };
        assert!(!format!("{connect:?}").contains(secret));

        let custom = ConnectCustomEndpointSpec {
            base_url: "http://127.0.0.1:11434/v1".into(),
            protocol: "openai".into(),
            api_key: Some(SecretString::new(secret.to_owned())),
            model_id: "qwen2.5-coder:32b".into(),
            bot_id: String::new(),
        };
        assert!(!format!("{custom:?}").contains(secret));

        let replace = ReplaceModelCredentialSpec {
            credential_id: "cred-1".into(),
            api_key: SecretString::new(secret.to_owned()),
            model_id: String::new(),
        };
        assert!(!format!("{replace:?}").contains(secret));

        let discover = DiscoverCustomModelsSpec {
            base_url: "http://127.0.0.1:11434/v1".into(),
            protocol: "openai".into(),
            api_key: Some(SecretString::new(secret.to_owned())),
        };
        assert!(!format!("{discover:?}").contains(secret));
    }
}
