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
use sigo_types::id::{
    BotId, CliAgentId, CoreId, CredentialId, EnvironmentId, ModelId, OperationId, RoutineId,
    TaskId, TerminalId,
};
use sigo_types::secret::SecretString;

use crate::EnvironmentClient;
use crate::error::{CallError, EnvironmentClientError};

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
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCredentialSummaryInfo {
    pub id: CredentialId,
    pub environment_id: EnvironmentId,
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
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedCliAgentInfo {
    pub id: CliAgentId,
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
    #[serde(default, with = "optional_id")]
    pub model_id: Option<ModelId>,
    #[serde(default, with = "optional_id")]
    pub credential_id: Option<CredentialId>,
    pub cli_kind: String,
    pub effort: String,
}

/// Per-Bot model slot configuration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSlotConfigInfo {
    pub bot_id: BotId,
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
    #[serde(default, with = "optional_id")]
    pub credential_id: Option<CredentialId>,
    pub provider_name: String,
    pub billing_url: String,
}

/// Readiness state for a coding plan or Bot model slot.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelReadinessInfo {
    pub state: String,
    pub coding_plan: String,
    #[serde(default, with = "optional_id")]
    pub credential_id: Option<CredentialId>,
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
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaWindowStateInfo {
    pub subscription_key: String,
    pub environment_id: EnvironmentId,
    pub status: String,
    pub exhausted_at: Option<i64>,
    pub resets_at: Option<i64>,
    pub probe_count: u32,
    pub reason: Option<String>,
    pub affected_bot_ids: Vec<BotId>,
    pub queued_count: u32,
    pub updated_at: i64,
}

/// Coalesced event waiting for a quota window reset.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoalescedQuotaEventInfo {
    pub id: OperationId,
    pub subscription_key: String,
    pub target_key: String,
    pub bot_id: BotId,
    #[serde(default, with = "optional_id")]
    pub task_id: Option<TaskId>,
    #[serde(default, with = "optional_id")]
    pub routine_id: Option<RoutineId>,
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
    #[serde(default, with = "optional_id")]
    pub environment_id: Option<EnvironmentId>,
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
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateModelSlotsSpec {
    pub bot_id: BotId,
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
    pub model_id: Option<ModelId>,
    pub bot_id: Option<BotId>,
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
    pub model_id: Option<ModelId>,
    pub bot_id: Option<BotId>,
}

/// Request payload for `ModelAccessService/ReplaceCredential`.
#[derive(Debug, Clone)]
pub struct ReplaceModelCredentialSpec {
    pub credential_id: CredentialId,
    pub api_key: SecretString,
    pub model_id: Option<ModelId>,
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
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisconnectModelCredentialInfo {
    pub deleted: bool,
    pub credential_id: CredentialId,
    pub updated_bot_ids: Vec<BotId>,
}

/// Response from `ModelAccessService/GetCredentialBalance`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCredentialBalanceInfo {
    pub credential_id: CredentialId,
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
    pub models: Vec<ModelId>,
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
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodingPlanSignInTerminalRefInfo {
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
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

/// Empty strings on the wire mean a slot or optional selection is absent.
mod optional_id {
    use serde::{Deserialize, Deserializer, Serializer};
    use std::str::FromStr;

    #[expect(clippy::ref_option, reason = "Serde passes the field by reference")]
    pub(super) fn serialize<T: AsRef<str>, S: Serializer>(
        value: &Option<T>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(value.as_ref().map_or("", AsRef::as_ref))
    }

    pub(super) fn deserialize<
        'de,
        T: FromStr<Err = sigo_types::id::IdError>,
        D: Deserializer<'de>,
    >(
        deserializer: D,
    ) -> Result<Option<T>, D::Error> {
        let value = String::deserialize(deserializer)?;
        super::optional(&value).map_err(serde::de::Error::custom)
    }
}

fn optional<T: std::str::FromStr<Err = sigo_types::id::IdError>>(
    value: &str,
) -> Result<Option<T>, sigo_types::id::IdError> {
    (!value.is_empty()).then(|| value.parse()).transpose()
}

fn from_proto_credential(
    p: ProtoModelCredentialSummary,
) -> Result<ModelCredentialSummaryInfo, EnvironmentClientError> {
    Ok(ModelCredentialSummaryInfo {
        id: p.id.parse()?,
        environment_id: p.environment_id.parse()?,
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
    })
}

fn from_proto_cli(
    p: ProtoDetectedCliAgent,
) -> Result<DetectedCliAgentInfo, EnvironmentClientError> {
    Ok(DetectedCliAgentInfo {
        id: p.id.parse()?,
        binary: p.binary,
        display_name: p.display_name,
        detected: p.detected,
        status: p.status,
        executable_path: p.executable_path,
        version: p.version,
        brain_adapter_kind: p.brain_adapter_kind,
        coding_run_command: p.coding_run_command,
        updated_at: p.updated_at,
    })
}

fn from_proto_slot_target(
    p: ProtoModelSlotTarget,
) -> Result<ModelSlotTargetInfo, EnvironmentClientError> {
    Ok(ModelSlotTargetInfo {
        mode: p.mode,
        provider: p.provider,
        model_id: optional(&p.model_id)?,
        credential_id: optional(&p.credential_id)?,
        cli_kind: p.cli_kind,
        effort: p.effort,
    })
}

fn to_proto_slot_target(t: &ModelSlotTargetInfo) -> ProtoModelSlotTarget {
    ProtoModelSlotTarget {
        mode: t.mode.clone(),
        provider: t.provider.clone(),
        model_id: t
            .model_id
            .as_ref()
            .map_or_else(String::new, ModelId::to_string),
        credential_id: t
            .credential_id
            .as_ref()
            .map_or_else(String::new, CredentialId::to_string),
        cli_kind: t.cli_kind.clone(),
        effort: t.effort.clone(),
    }
}

fn from_proto_slot_config(
    p: ProtoModelSlotConfig,
) -> Result<ModelSlotConfigInfo, EnvironmentClientError> {
    Ok(ModelSlotConfigInfo {
        bot_id: p.bot_id.parse()?,
        brain: p.brain.map(from_proto_slot_target).transpose()?,
        routine_cheap: p.routine_cheap.map(from_proto_slot_target).transpose()?,
        updated_at: p.updated_at,
    })
}

fn from_proto_readiness_fix(
    p: ProtoModelReadinessFix,
) -> Result<ModelReadinessFixInfo, EnvironmentClientError> {
    Ok(ModelReadinessFixInfo {
        kind: p.kind,
        coding_plan: p.coding_plan,
        command: p.command,
        guide_url: p.guide_url,
        resets_at: p.has_resets_at.then_some(p.resets_at),
        credential_id: optional(&p.credential_id)?,
        provider_name: p.provider_name,
        billing_url: p.billing_url,
    })
}

fn from_proto_readiness(
    p: ProtoModelReadiness,
) -> Result<ModelReadinessInfo, EnvironmentClientError> {
    Ok(ModelReadinessInfo {
        state: p.state,
        coding_plan: p.coding_plan,
        credential_id: optional(&p.credential_id)?,
        fix: p.fix.map(from_proto_readiness_fix).transpose()?,
        checked_at: p.has_checked_at.then_some(p.checked_at),
    })
}

fn from_proto_coding_plan_readiness(
    p: ProtoCodingPlanReadiness,
) -> Result<CodingPlanReadinessInfo, EnvironmentClientError> {
    Ok(CodingPlanReadinessInfo {
        coding_plan: p.coding_plan,
        display_name: p.display_name,
        readiness: p.readiness.map(from_proto_readiness).transpose()?,
    })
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

fn from_proto_quota_window(
    p: ProtoQuotaWindowState,
) -> Result<QuotaWindowStateInfo, EnvironmentClientError> {
    Ok(QuotaWindowStateInfo {
        subscription_key: p.subscription_key,
        environment_id: p.environment_id.parse()?,
        status: p.status,
        exhausted_at: p.has_exhausted_at.then_some(p.exhausted_at),
        resets_at: p.has_resets_at.then_some(p.resets_at),
        probe_count: p.probe_count,
        reason: p.has_reason.then_some(p.reason),
        affected_bot_ids: p
            .affected_bot_ids
            .into_iter()
            .map(|id| id.parse())
            .collect::<Result<_, _>>()?,
        queued_count: p.queued_count,
        updated_at: p.updated_at,
    })
}

fn from_proto_quota_event(
    p: ProtoCoalescedQuotaEvent,
) -> Result<CoalescedQuotaEventInfo, EnvironmentClientError> {
    Ok(CoalescedQuotaEventInfo {
        id: p.id.parse()?,
        subscription_key: p.subscription_key,
        target_key: p.target_key,
        bot_id: p.bot_id.parse()?,
        task_id: optional(&p.task_id)?,
        routine_id: optional(&p.routine_id)?,
        source: p.source,
        entity_key: p.entity_key,
        latest_payload_json: p.latest_payload_json,
        event_count: p.event_count,
        first_seen_at: p.first_seen_at,
        last_seen_at: p.last_seen_at,
    })
}

pub(crate) fn encode_get_overview_request(bot_id: Option<&BotId>) -> Vec<u8> {
    ProtoGetOverviewRequest {
        bot_id: bot_id.map_or_else(String::new, BotId::to_string),
    }
    .encode_to_vec()
}

pub(crate) fn decode_get_overview_response(
    bytes: &[u8],
) -> Result<ModelAccessOverviewInfo, EnvironmentClientError> {
    let resp = ProtoGetOverviewResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid GetOverviewResponse: {err}"
        )))
    })?;
    Ok(ModelAccessOverviewInfo {
        environment_id: optional(&resp.environment_id)?,
        credentials: resp
            .credentials
            .into_iter()
            .map(from_proto_credential)
            .collect::<Result<_, _>>()?,
        detected_clis: resp
            .detected_clis
            .into_iter()
            .map(from_proto_cli)
            .collect::<Result<_, _>>()?,
        coding_plans: resp
            .coding_plans
            .into_iter()
            .map(from_proto_coding_plan_readiness)
            .collect::<Result<_, _>>()?,
        bot_model: resp.bot_model.map(from_proto_slot_config).transpose()?,
        bot_models: resp
            .bot_models
            .into_iter()
            .map(from_proto_slot_config)
            .collect::<Result<_, _>>()?,
        readiness: resp.readiness.map(from_proto_readiness).transpose()?,
        quota_windows: resp
            .quota_windows
            .into_iter()
            .map(from_proto_quota_window)
            .collect::<Result<_, _>>()?,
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
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid DetectCliAgentsResponse: {err}"
        )))
    })?;
    Ok(DetectCliAgentsInfo {
        detected_clis: resp
            .detected_clis
            .into_iter()
            .map(from_proto_cli)
            .collect::<Result<_, _>>()?,
        recommended_coding_cli: resp.recommended_coding_cli,
    })
}

pub(crate) fn encode_update_slots_request(spec: &UpdateModelSlotsSpec) -> Vec<u8> {
    ProtoUpdateSlotsRequest {
        bot_id: spec.bot_id.to_string(),
        brain: spec.brain.as_ref().map(to_proto_slot_target),
        routine_cheap: spec.routine_cheap.as_ref().map(to_proto_slot_target),
    }
    .encode_to_vec()
}

pub(crate) fn decode_update_slots_response(
    bytes: &[u8],
) -> Result<UpdateModelSlotsInfo, EnvironmentClientError> {
    let resp = ProtoUpdateSlotsResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid UpdateSlotsResponse: {err}"
        )))
    })?;
    Ok(UpdateModelSlotsInfo {
        slots: resp.slots.map(from_proto_slot_config).transpose()?,
        readiness: resp.readiness.map(from_proto_readiness).transpose()?,
    })
}

pub(crate) fn encode_connect_credential_request(spec: &ConnectModelCredentialSpec) -> Vec<u8> {
    ProtoConnectCredentialRequest {
        provider: spec.provider.clone(),
        api_key: spec.api_key.expose_secret().to_owned(),
        model_id: spec
            .model_id
            .as_ref()
            .map_or_else(String::new, ModelId::to_string),
        bot_id: spec
            .bot_id
            .as_ref()
            .map_or_else(String::new, BotId::to_string),
    }
    .encode_to_vec()
}

pub(crate) fn decode_connect_credential_response(
    bytes: &[u8],
) -> Result<ConnectModelCredentialInfo, EnvironmentClientError> {
    let resp = ProtoConnectCredentialResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid ConnectCredentialResponse: {err}"
        )))
    })?;
    Ok(ConnectModelCredentialInfo {
        credential: resp.credential.map(from_proto_credential).transpose()?,
        slots: resp.slots.map(from_proto_slot_config).transpose()?,
        readiness: resp.readiness.map(from_proto_readiness).transpose()?,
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
        model_id: spec
            .model_id
            .as_ref()
            .map_or_else(String::new, ModelId::to_string),
        bot_id: spec
            .bot_id
            .as_ref()
            .map_or_else(String::new, BotId::to_string),
    }
    .encode_to_vec()
}

pub(crate) fn decode_connect_custom_endpoint_response(
    bytes: &[u8],
) -> Result<ConnectModelCredentialInfo, EnvironmentClientError> {
    let resp = ProtoConnectCustomEndpointResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid ConnectCustomEndpointResponse: {err}"
        )))
    })?;
    Ok(ConnectModelCredentialInfo {
        credential: resp.credential.map(from_proto_credential).transpose()?,
        slots: resp.slots.map(from_proto_slot_config).transpose()?,
        readiness: resp.readiness.map(from_proto_readiness).transpose()?,
    })
}

pub(crate) fn encode_replace_credential_request(spec: &ReplaceModelCredentialSpec) -> Vec<u8> {
    ProtoReplaceCredentialRequest {
        credential_id: spec.credential_id.to_string(),
        api_key: spec.api_key.expose_secret().to_owned(),
        model_id: spec
            .model_id
            .as_ref()
            .map_or_else(String::new, ModelId::to_string),
    }
    .encode_to_vec()
}

pub(crate) fn decode_replace_credential_response(
    bytes: &[u8],
) -> Result<ReplaceModelCredentialInfo, EnvironmentClientError> {
    let resp = ProtoReplaceCredentialResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid ReplaceCredentialResponse: {err}"
        )))
    })?;
    Ok(ReplaceModelCredentialInfo {
        credential: resp.credential.map(from_proto_credential).transpose()?,
    })
}

pub(crate) fn encode_recheck_credential_request(credential_id: &CredentialId) -> Vec<u8> {
    ProtoRecheckCredentialRequest {
        credential_id: credential_id.to_string(),
    }
    .encode_to_vec()
}

pub(crate) fn decode_recheck_credential_response(
    bytes: &[u8],
) -> Result<RecheckModelCredentialInfo, EnvironmentClientError> {
    let resp = ProtoRecheckCredentialResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid RecheckCredentialResponse: {err}"
        )))
    })?;
    Ok(RecheckModelCredentialInfo {
        credential: resp.credential.map(from_proto_credential).transpose()?,
        ok: resp.ok,
        error_code: resp.error_code,
    })
}

pub(crate) fn encode_disconnect_credential_request(
    credential_id: &CredentialId,
    replacement: Option<&ModelSlotTargetInfo>,
) -> Vec<u8> {
    ProtoDisconnectCredentialRequest {
        credential_id: credential_id.to_string(),
        replacement: replacement.map(to_proto_slot_target),
    }
    .encode_to_vec()
}

pub(crate) fn decode_disconnect_credential_response(
    bytes: &[u8],
) -> Result<DisconnectModelCredentialInfo, EnvironmentClientError> {
    let resp = ProtoDisconnectCredentialResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid DisconnectCredentialResponse: {err}"
        )))
    })?;
    Ok(DisconnectModelCredentialInfo {
        deleted: resp.deleted,
        credential_id: resp.credential_id.parse()?,
        updated_bot_ids: resp
            .updated_bot_ids
            .into_iter()
            .map(|id| id.parse())
            .collect::<Result<_, _>>()?,
    })
}

pub(crate) fn encode_get_credential_balance_request(credential_id: &CredentialId) -> Vec<u8> {
    ProtoGetCredentialBalanceRequest {
        credential_id: credential_id.to_string(),
    }
    .encode_to_vec()
}

pub(crate) fn decode_get_credential_balance_response(
    bytes: &[u8],
) -> Result<ModelCredentialBalanceInfo, EnvironmentClientError> {
    let resp = ProtoGetCredentialBalanceResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid GetCredentialBalanceResponse: {err}"
        )))
    })?;
    Ok(ModelCredentialBalanceInfo {
        credential_id: resp.credential_id.parse()?,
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
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid DiscoverCustomModelsResponse: {err}"
        )))
    })?;
    Ok(DiscoverCustomModelsInfo {
        normalized_base_url: resp.normalized_base_url,
        models: resp
            .models
            .into_iter()
            .map(|id| id.parse())
            .collect::<Result<_, _>>()?,
    })
}

pub(crate) fn encode_get_quota_request() -> Vec<u8> {
    ProtoGetQuotaRequest {}.encode_to_vec()
}

pub(crate) fn decode_get_quota_response(
    bytes: &[u8],
) -> Result<ModelQuotaInfo, EnvironmentClientError> {
    let resp = ProtoGetQuotaResponse::decode(bytes).map_err(|err| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid GetQuotaResponse: {err}"
        )))
    })?;
    Ok(ModelQuotaInfo {
        windows: resp
            .windows
            .into_iter()
            .map(from_proto_quota_window)
            .collect::<Result<_, _>>()?,
        queued_events: resp
            .queued_events
            .into_iter()
            .map(from_proto_quota_event)
            .collect::<Result<_, _>>()?,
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
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid StartCodingPlanSignInResponse: {err}"
        )))
    })?;
    Ok(StartCodingPlanSignInInfo {
        terminal: resp
            .terminal
            .map(|t| {
                Ok::<_, EnvironmentClientError>(CodingPlanSignInTerminalRefInfo {
                    core_id: t.core_id.parse()?,
                    terminal_id: t.terminal_id.parse()?,
                })
            })
            .transpose()?,
        command: resp.command,
    })
}

impl EnvironmentClient {
    /// Executes `ModelAccessService/GetOverview` (idempotent read).
    pub async fn get_model_access_overview(
        &self,
        bot_id: Option<&BotId>,
    ) -> Result<ModelAccessOverviewInfo, EnvironmentClientError> {
        let req = encode_get_overview_request(bot_id);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_GET_OVERVIEW_PATH, req, true)
            .await?;
        decode_get_overview_response(&bytes)
    }

    /// Executes `ModelAccessService/DetectCliAgents` (idempotent read).
    pub async fn detect_cli_agents(&self) -> Result<DetectCliAgentsInfo, EnvironmentClientError> {
        let req = encode_detect_cli_agents_request();
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_DETECT_CLI_AGENTS_PATH, req, true)
            .await?;
        decode_detect_cli_agents_response(&bytes)
    }

    /// Executes `ModelAccessService/UpdateSlots` (mutating; never auto-replayed).
    pub async fn update_model_slots(
        &self,
        spec: &UpdateModelSlotsSpec,
    ) -> Result<UpdateModelSlotsInfo, EnvironmentClientError> {
        let req = encode_update_slots_request(spec);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_UPDATE_SLOTS_PATH, req, false)
            .await?;
        decode_update_slots_response(&bytes)
    }

    /// Executes `ModelAccessService/ConnectCredential` (mutating; never auto-replayed).
    pub async fn connect_model_credential(
        &self,
        spec: &ConnectModelCredentialSpec,
    ) -> Result<ConnectModelCredentialInfo, EnvironmentClientError> {
        let req = encode_connect_credential_request(spec);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_CONNECT_CREDENTIAL_PATH, req, false)
            .await?;
        decode_connect_credential_response(&bytes)
    }

    /// Executes `ModelAccessService/ConnectCustomEndpoint` (mutating; never auto-replayed).
    pub async fn connect_custom_endpoint(
        &self,
        spec: &ConnectCustomEndpointSpec,
    ) -> Result<ConnectModelCredentialInfo, EnvironmentClientError> {
        let req = encode_connect_custom_endpoint_request(spec);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_CONNECT_CUSTOM_ENDPOINT_PATH, req, false)
            .await?;
        decode_connect_custom_endpoint_response(&bytes)
    }

    /// Executes `ModelAccessService/ReplaceCredential` (mutating; never auto-replayed).
    pub async fn replace_model_credential(
        &self,
        spec: &ReplaceModelCredentialSpec,
    ) -> Result<ReplaceModelCredentialInfo, EnvironmentClientError> {
        let req = encode_replace_credential_request(spec);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_REPLACE_CREDENTIAL_PATH, req, false)
            .await?;
        decode_replace_credential_response(&bytes)
    }

    /// Executes `ModelAccessService/RecheckCredential` (mutating verification; never auto-replayed).
    pub async fn recheck_model_credential(
        &self,
        credential_id: &CredentialId,
    ) -> Result<RecheckModelCredentialInfo, EnvironmentClientError> {
        let req = encode_recheck_credential_request(credential_id);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_RECHECK_CREDENTIAL_PATH, req, false)
            .await?;
        decode_recheck_credential_response(&bytes)
    }

    /// Executes `ModelAccessService/DisconnectCredential` (mutating; never auto-replayed).
    pub async fn disconnect_model_credential(
        &self,
        credential_id: &CredentialId,
        replacement: Option<&ModelSlotTargetInfo>,
    ) -> Result<DisconnectModelCredentialInfo, EnvironmentClientError> {
        let req = encode_disconnect_credential_request(credential_id, replacement);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_DISCONNECT_CREDENTIAL_PATH, req, false)
            .await?;
        decode_disconnect_credential_response(&bytes)
    }

    /// Executes `ModelAccessService/GetCredentialBalance` (idempotent read).
    pub async fn get_model_credential_balance(
        &self,
        credential_id: &CredentialId,
    ) -> Result<ModelCredentialBalanceInfo, EnvironmentClientError> {
        let req = encode_get_credential_balance_request(credential_id);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_GET_CREDENTIAL_BALANCE_PATH, req, true)
            .await?;
        decode_get_credential_balance_response(&bytes)
    }

    /// Executes `ModelAccessService/DiscoverCustomModels` (idempotent read).
    pub async fn discover_custom_models(
        &self,
        spec: &DiscoverCustomModelsSpec,
    ) -> Result<DiscoverCustomModelsInfo, EnvironmentClientError> {
        let req = encode_discover_custom_models_request(spec);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_DISCOVER_CUSTOM_MODELS_PATH, req, true)
            .await?;
        decode_discover_custom_models_response(&bytes)
    }

    /// Executes `ModelAccessService/GetQuota` (idempotent read).
    pub async fn get_model_quota(&self) -> Result<ModelQuotaInfo, EnvironmentClientError> {
        let req = encode_get_quota_request();
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_GET_QUOTA_PATH, req, true)
            .await?;
        decode_get_quota_response(&bytes)
    }

    /// Executes `ModelAccessService/StartCodingPlanSignIn` (mutating; never auto-replayed).
    pub async fn start_coding_plan_sign_in(
        &self,
        coding_plan: &str,
    ) -> Result<StartCodingPlanSignInInfo, EnvironmentClientError> {
        let req = encode_start_coding_plan_sign_in_request(coding_plan);
        let bytes = self
            .unary_rpc_bytes(MODEL_ACCESS_START_CODING_PLAN_SIGN_IN_PATH, req, false)
            .await?;
        decode_start_coding_plan_sign_in_response(&bytes)
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::time::Duration;

    use sigo_types::time::{Clock, FakeClock, UnixMs};

    use super::*;
    use crate::error::ChannelError;
    use crate::transport::{EnvironmentConnectionPort, EnvironmentConnector, RecordsStreamPort};
    use crate::types::{
        CoreHealth, CreateTerminalSpec, DaemonDescriptorInfo, DaemonDiagnostics, DaemonStatus,
        EnvironmentCatalog, EnvironmentClientOptions, HelloInfo, LayoutEditOutcome, LayoutSnapshot,
        TerminalStreamPriority, TransportTarget,
    };
    use sigo_types::BoxFuture;

    #[test]
    fn debug_formatting_redacts_api_keys_in_all_specs() {
        let secret = "sk-ant-api03-SUPERSECRETKEY9999999999";
        let connect = ConnectModelCredentialSpec {
            provider: "anthropic".into(),
            api_key: SecretString::new(secret.to_owned()),
            model_id: Some("claude-sonnet-4-5".parse().unwrap()),
            bot_id: Some("bot-1".parse().unwrap()),
        };
        assert!(!format!("{connect:?}").contains(secret));

        let custom = ConnectCustomEndpointSpec {
            base_url: "http://127.0.0.1:11434/v1".into(),
            protocol: "openai".into(),
            api_key: Some(SecretString::new(secret.to_owned())),
            model_id: Some("qwen2.5-coder:32b".parse().unwrap()),
            bot_id: None,
        };
        assert!(!format!("{custom:?}").contains(secret));

        let replace = ReplaceModelCredentialSpec {
            credential_id: CredentialId::from_static("cred-1"),
            api_key: SecretString::new(secret.to_owned()),
            model_id: None,
        };
        assert!(!format!("{replace:?}").contains(secret));

        let discover = DiscoverCustomModelsSpec {
            base_url: "http://127.0.0.1:11434/v1".into(),
            protocol: "openai".into(),
            api_key: Some(SecretString::new(secret.to_owned())),
        };
        assert!(!format!("{discover:?}").contains(secret));
    }

    #[tokio::test]
    async fn model_access_service_wraps_all_twelve_rpcs_via_fake_connection() {
        use prost::Message as _;
        use sigo_protocol::model_access::v1 as ma_proto;
        use sigo_types::id::CoreId;
        use sigo_types::secret::SecretString;
        use std::sync::Mutex as StdMutex;

        struct ModelAccessFakeConn {
            seen_paths: Arc<StdMutex<Vec<String>>>,
        }

        impl EnvironmentConnectionPort for ModelAccessFakeConn {
            fn hello<'a>(
                &'a self,
                app_version: &'a str,
                features: &'a [String],
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<HelloInfo, EnvironmentClientError>> {
                let app_version = app_version.to_owned();
                let features = features.to_vec();
                Box::pin(async move {
                    Ok(HelloInfo {
                        protocol_version: 2,
                        app_version,
                        features,
                        daemon: Some(DaemonDescriptorInfo {
                            environment_id: EnvironmentId::from_static("env-ma"),
                            app_version: String::from("0.1.0"),
                            pid: 2026,
                            started_at_ms: 1_000,
                            host: String::from("fake-host"),
                        }),
                        degraded: vec![],
                    })
                })
            }

            fn status(
                &self,
                _timeout: Duration,
            ) -> BoxFuture<'_, Result<DaemonStatus, EnvironmentClientError>> {
                Box::pin(async {
                    Ok(DaemonStatus {
                        daemon: None,
                        link_state: String::from("linked"),
                        service_origin: String::new(),
                        trusted_devices: 1,
                        workbench_origin: String::new(),
                        degraded: vec![],
                        activity: None,
                    })
                })
            }

            fn diagnostics(
                &self,
                _timeout: Duration,
            ) -> BoxFuture<'_, Result<DaemonDiagnostics, EnvironmentClientError>> {
                Box::pin(async {
                    Ok(DaemonDiagnostics {
                        daemon: None,
                        core_health: CoreHealth::Reachable,
                        degraded: vec![],
                    })
                })
            }

            fn get_catalog(
                &self,
                _timeout: Duration,
            ) -> BoxFuture<'_, Result<EnvironmentCatalog, EnvironmentClientError>> {
                Box::pin(async {
                    Ok(EnvironmentCatalog {
                        environment_id: EnvironmentId::from_static("env-ma"),
                        name: String::from("MacBook Pro"),
                        targets: vec![],
                    })
                })
            }

            fn read_layout<'a>(
                &'a self,
                _core_id: &'a CoreId,
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<LayoutSnapshot, EnvironmentClientError>> {
                Box::pin(async {
                    Ok(LayoutSnapshot {
                        version: 1,
                        value_json: None,
                    })
                })
            }

            fn create_terminal<'a>(
                &'a self,
                _core_id: &'a CoreId,
                _version: u64,
                _spec: CreateTerminalSpec,
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<LayoutEditOutcome, EnvironmentClientError>> {
                Box::pin(async {
                    Ok(LayoutEditOutcome::Settled {
                        version: 1,
                        created_tab_id: None,
                        created_pane_id: None,
                        focused_pane_id: None,
                    })
                })
            }

            fn open_terminal_records_stream(
                &self,
                _priority: TerminalStreamPriority,
            ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
                Err(CallError::unsupported("terminal records").into())
            }

            fn close(&self) {}

            fn unary_rpc_bytes<'a>(
                &'a self,
                path: &'a str,
                request_bytes: Vec<u8>,
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<Vec<u8>, EnvironmentClientError>> {
                let path_owned = path.to_owned();
                let seen = Arc::clone(&self.seen_paths);
                Box::pin(async move {
                    seen.lock().unwrap().push(path_owned.clone());
                    let cred = ma_proto::ModelCredentialSummary {
                        id: "cred-1".into(),
                        environment_id: "env-ma".into(),
                        provider: "anthropic".into(),
                        mode: "api_key".into(),
                        base_url: "https://api.anthropic.com".into(),
                        key_last4: "4f2a".into(),
                        status: "working".into(),
                        has_checked_at: true,
                        checked_at: 1_700_000_000_000,
                        region: String::new(),
                        protocol: "anthropic".into(),
                        created_at: 1_700_000_000_000,
                        updated_at: 1_700_000_000_000,
                    };
                    match path_owned.as_str() {
                        MODEL_ACCESS_GET_OVERVIEW_PATH => {
                            let req =
                                ma_proto::GetOverviewRequest::decode(request_bytes.as_slice())
                                    .unwrap();
                            assert_eq!(req.bot_id, "bot-iris");
                            Ok(ma_proto::GetOverviewResponse {
                                environment_id: "env-ma".into(),
                                credentials: vec![cred],
                                detected_clis: vec![ma_proto::DetectedCliAgent {
                                    id: "codex".into(),
                                    binary: "codex".into(),
                                    display_name: "Codex".into(),
                                    detected: true,
                                    status: "ready".into(),
                                    executable_path: "/usr/local/bin/codex".into(),
                                    version: "1.0.0".into(),
                                    brain_adapter_kind: "codex".into(),
                                    coding_run_command: "codex".into(),
                                    updated_at: 1_700_000_000_000,
                                }],
                                coding_plans: vec![ma_proto::CodingPlanReadiness {
                                    coding_plan: "codex".into(),
                                    display_name: "Codex".into(),
                                    readiness: Some(ma_proto::ModelReadiness {
                                        state: "ready".into(),
                                        coding_plan: "codex".into(),
                                        credential_id: String::new(),
                                        fix: None,
                                        has_checked_at: true,
                                        checked_at: 1_700_000_000_000,
                                    }),
                                }],
                                bot_model: None,
                                bot_models: vec![],
                                readiness: None,
                                quota_windows: vec![],
                                coding_plan_choices: vec![],
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_DETECT_CLI_AGENTS_PATH => {
                            Ok(ma_proto::DetectCliAgentsResponse {
                                detected_clis: vec![],
                                recommended_coding_cli: "claude_code".into(),
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_UPDATE_SLOTS_PATH => {
                            let req =
                                ma_proto::UpdateSlotsRequest::decode(request_bytes.as_slice())
                                    .unwrap();
                            assert_eq!(req.bot_id, "bot-iris");
                            Ok(ma_proto::UpdateSlotsResponse {
                                slots: Some(ma_proto::ModelSlotConfig {
                                    bot_id: req.bot_id,
                                    brain: req.brain,
                                    routine_cheap: req.routine_cheap,
                                    updated_at: 1_700_000_000_100,
                                }),
                                readiness: None,
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_CONNECT_CREDENTIAL_PATH => {
                            let req = ma_proto::ConnectCredentialRequest::decode(
                                request_bytes.as_slice(),
                            )
                            .unwrap();
                            assert_eq!(req.provider, "anthropic");
                            assert_eq!(req.api_key, "sk-ant-test-secret");
                            Ok(ma_proto::ConnectCredentialResponse {
                                credential: Some(cred),
                                slots: None,
                                readiness: None,
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_CONNECT_CUSTOM_ENDPOINT_PATH => {
                            let req = ma_proto::ConnectCustomEndpointRequest::decode(
                                request_bytes.as_slice(),
                            )
                            .unwrap();
                            assert_eq!(req.base_url, "http://127.0.0.1:11434/v1");
                            assert_eq!(req.protocol, "openai");
                            Ok(ma_proto::ConnectCustomEndpointResponse {
                                credential: Some(ma_proto::ModelCredentialSummary {
                                    provider: "custom".into(),
                                    ..cred
                                }),
                                slots: None,
                                readiness: None,
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_REPLACE_CREDENTIAL_PATH => {
                            let req = ma_proto::ReplaceCredentialRequest::decode(
                                request_bytes.as_slice(),
                            )
                            .unwrap();
                            assert_eq!(req.credential_id, "cred-1");
                            assert_eq!(req.api_key, "sk-ant-replacement");
                            Ok(ma_proto::ReplaceCredentialResponse {
                                credential: Some(ma_proto::ModelCredentialSummary {
                                    key_last4: "99aa".into(),
                                    ..cred
                                }),
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_RECHECK_CREDENTIAL_PATH => {
                            Ok(ma_proto::RecheckCredentialResponse {
                                credential: Some(cred),
                                ok: true,
                                error_code: String::new(),
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_DISCONNECT_CREDENTIAL_PATH => {
                            Ok(ma_proto::DisconnectCredentialResponse {
                                deleted: true,
                                credential_id: "cred-1".into(),
                                updated_bot_ids: vec!["bot-iris".into()],
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_GET_CREDENTIAL_BALANCE_PATH => {
                            Ok(ma_proto::GetCredentialBalanceResponse {
                                credential_id: "cred-1".into(),
                                provider: "openrouter".into(),
                                status: "available".into(),
                                has_amount: true,
                                amount: 12.4,
                                currency: "USD".into(),
                                formatted: "$12.40 left".into(),
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_DISCOVER_CUSTOM_MODELS_PATH => {
                            Ok(ma_proto::DiscoverCustomModelsResponse {
                                normalized_base_url: "http://127.0.0.1:11434/v1".into(),
                                models: vec!["qwen2.5-coder:32b".into(), "llama3.3:70b".into()],
                            }
                            .encode_to_vec())
                        }
                        MODEL_ACCESS_GET_QUOTA_PATH => Ok(ma_proto::GetQuotaResponse {
                            windows: vec![ma_proto::QuotaWindowState {
                                subscription_key: "codex".into(),
                                environment_id: "env-ma".into(),
                                status: "ok".into(),
                                has_exhausted_at: false,
                                exhausted_at: 0,
                                has_resets_at: false,
                                resets_at: 0,
                                probe_count: 1,
                                has_reason: false,
                                reason: String::new(),
                                affected_bot_ids: vec![],
                                queued_count: 0,
                                updated_at: 1_700_000_000_000,
                            }],
                            queued_events: vec![],
                            has_next_wake_at: false,
                            next_wake_at: 0,
                        }
                        .encode_to_vec()),
                        MODEL_ACCESS_START_CODING_PLAN_SIGN_IN_PATH => {
                            let req = ma_proto::StartCodingPlanSignInRequest::decode(
                                request_bytes.as_slice(),
                            )
                            .unwrap();
                            assert_eq!(req.coding_plan, "claude_code");
                            Ok(ma_proto::StartCodingPlanSignInResponse {
                                terminal: Some(sigo_protocol::terminals::v1::TerminalRef {
                                    environment_id: "env-ma".into(),
                                    core_id: "core-1".into(),
                                    terminal_id: "term-login".into(),
                                }),
                                command: "claude login".into(),
                            }
                            .encode_to_vec())
                        }
                        other => Err(EnvironmentClientError::Channel(ChannelError::Lost(
                            format!("unimplemented RPC {other}"),
                        ))),
                    }
                })
            }
        }

        struct StaticConnector {
            seen_paths: Arc<StdMutex<Vec<String>>>,
        }
        impl EnvironmentConnector for StaticConnector {
            fn connect<'a>(
                &'a self,
                _target: &'a TransportTarget,
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, ChannelError>>
            {
                let seen_paths = Arc::clone(&self.seen_paths);
                Box::pin(async move {
                    Ok::<Box<dyn EnvironmentConnectionPort>, _>(Box::new(ModelAccessFakeConn {
                        seen_paths,
                    }))
                })
            }
        }

        let seen = Arc::new(StdMutex::new(Vec::new()));
        let clock: Arc<dyn Clock> = Arc::new(FakeClock::new(UnixMs(1_700_000_000_000)));
        let client = EnvironmentClient::connect_with_ports(
            TransportTarget::Local {
                state_dir: PathBuf::from("/tmp/fake-ma"),
            },
            Arc::new(StaticConnector {
                seen_paths: Arc::clone(&seen),
            }),
            clock,
            EnvironmentClientOptions::default(),
        )
        .await
        .unwrap();

        let overview = client
            .get_model_access_overview(Some(&BotId::from_static("bot-iris")))
            .await
            .unwrap();
        assert_eq!(
            overview.environment_id.as_ref().map(EnvironmentId::as_str),
            Some("env-ma")
        );
        assert_eq!(overview.credentials.len(), 1);
        assert_eq!(overview.credentials[0].key_last4, "4f2a");
        assert_eq!(overview.coding_plans[0].coding_plan, "codex");

        let cli = client.detect_cli_agents().await.unwrap();
        assert_eq!(cli.recommended_coding_cli, "claude_code");

        let slots = client
            .update_model_slots(&UpdateModelSlotsSpec {
                bot_id: BotId::from_static("bot-iris"),
                brain: Some(ModelSlotTargetInfo {
                    mode: "api_key".into(),
                    provider: "anthropic".into(),
                    model_id: Some("claude-sonnet-4-5".parse().unwrap()),
                    credential_id: Some("cred-1".parse().unwrap()),
                    cli_kind: String::new(),
                    effort: String::new(),
                }),
                routine_cheap: None,
            })
            .await
            .unwrap();
        assert_eq!(slots.slots.unwrap().bot_id.as_str(), "bot-iris");

        let connected = client
            .connect_model_credential(&ConnectModelCredentialSpec {
                provider: "anthropic".into(),
                api_key: SecretString::new("sk-ant-test-secret".into()),
                model_id: Some("claude-sonnet-4-5".parse().unwrap()),
                bot_id: Some("bot-iris".parse().unwrap()),
            })
            .await
            .unwrap();
        assert_eq!(connected.credential.unwrap().id.as_str(), "cred-1");

        let custom = client
            .connect_custom_endpoint(&ConnectCustomEndpointSpec {
                base_url: "http://127.0.0.1:11434/v1".into(),
                protocol: "openai".into(),
                api_key: None,
                model_id: Some("qwen2.5-coder:32b".parse().unwrap()),
                bot_id: None,
            })
            .await
            .unwrap();
        assert_eq!(custom.credential.unwrap().provider, "custom");

        let replaced = client
            .replace_model_credential(&ReplaceModelCredentialSpec {
                credential_id: CredentialId::from_static("cred-1"),
                api_key: SecretString::new("sk-ant-replacement".into()),
                model_id: None,
            })
            .await
            .unwrap();
        assert_eq!(replaced.credential.unwrap().key_last4, "99aa");

        let rechecked = client
            .recheck_model_credential(&CredentialId::from_static("cred-1"))
            .await
            .unwrap();
        assert!(rechecked.ok);

        let disconnected = client
            .disconnect_model_credential(&CredentialId::from_static("cred-1"), None)
            .await
            .unwrap();
        assert!(disconnected.deleted);
        assert_eq!(
            disconnected.updated_bot_ids,
            vec![BotId::from_static("bot-iris")]
        );

        let balance = client
            .get_model_credential_balance(&CredentialId::from_static("cred-1"))
            .await
            .unwrap();
        assert_eq!(balance.formatted, "$12.40 left");
        assert_eq!(balance.amount, Some(12.4));

        let discovered = client
            .discover_custom_models(&DiscoverCustomModelsSpec {
                base_url: "http://127.0.0.1:11434/v1".into(),
                protocol: "openai".into(),
                api_key: None,
            })
            .await
            .unwrap();
        assert_eq!(discovered.models.len(), 2);

        let quota = client.get_model_quota().await.unwrap();
        assert_eq!(quota.windows.len(), 1);
        assert_eq!(quota.windows[0].subscription_key, "codex");

        let sign_in = client
            .start_coding_plan_sign_in("claude_code")
            .await
            .unwrap();
        assert_eq!(sign_in.command, "claude login");
        assert_eq!(sign_in.terminal.unwrap().terminal_id.as_str(), "term-login");

        assert_eq!(seen.lock().unwrap().len(), 12);
        client.shutdown().await;
    }
}
