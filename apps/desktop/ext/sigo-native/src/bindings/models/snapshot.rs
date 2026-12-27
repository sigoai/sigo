//! Desktop model access views. Domain identifiers and finite states are converted once
//! when crossing the NSH boundary. Queued events expose metadata, never their raw payload.

use nsh_core::prelude::{JsObject, PropEnum};
use sigo_environment_client as client;
use sigo_types::id::{
    BotId, CliAgentId, CoreId, CredentialId, EnvironmentId, ModelId, OperationId, RoutineId,
    TaskId, TerminalId,
};

use crate::binding_id::{JsId, OptionalJsId};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ModelMode {
    #[prop(rename = "subscription_cli")]
    SubscriptionCli,
    #[prop(rename = "byok_api")]
    ByokApi,
    #[prop(rename = "custom_https")]
    CustomHttps,
    Unknown,
}

impl From<String> for ModelMode {
    fn from(value: String) -> Self {
        match value.as_str() {
            "subscription_cli" => Self::SubscriptionCli,
            "byok_api" => Self::ByokApi,
            "custom_https" => Self::CustomHttps,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum CredentialStatus {
    Ok,
    #[prop(rename = "invalid_key")]
    InvalidKey,
    #[prop(rename = "out_of_credit")]
    OutOfCredit,
    Unknown,
}

impl From<String> for CredentialStatus {
    fn from(value: String) -> Self {
        match value.as_str() {
            "ok" => Self::Ok,
            "invalid_key" => Self::InvalidKey,
            "out_of_credit" => Self::OutOfCredit,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum CliAgentStatus {
    Ready,
    #[prop(rename = "not_found")]
    NotFound,
    #[prop(rename = "sign_in_required")]
    SignInRequired,
    Unknown,
}

impl From<String> for CliAgentStatus {
    fn from(value: String) -> Self {
        match value.as_str() {
            "ready" => Self::Ready,
            "not_found" => Self::NotFound,
            "sign_in_required" => Self::SignInRequired,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ReadinessState {
    Ready,
    #[prop(rename = "no_model")]
    NoModel,
    #[prop(rename = "not_found")]
    NotFound,
    #[prop(rename = "sign_in_required")]
    SignInRequired,
    #[prop(rename = "limit_reached")]
    LimitReached,
    #[prop(rename = "credential_rejected")]
    CredentialRejected,
    Unknown,
}

impl From<String> for ReadinessState {
    fn from(value: String) -> Self {
        match value.as_str() {
            "ready" => Self::Ready,
            "no_model" => Self::NoModel,
            "not_found" => Self::NotFound,
            "sign_in_required" => Self::SignInRequired,
            "limit_reached" => Self::LimitReached,
            "credential_rejected" => Self::CredentialRejected,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ReadinessFixKind {
    Install,
    #[prop(rename = "sign_in")]
    SignIn,
    #[prop(rename = "wait_for_reset")]
    WaitForReset,
    #[prop(rename = "replace_key")]
    ReplaceKey,
    #[prop(rename = "add_credit")]
    AddCredit,
    #[prop(rename = "open_model_settings")]
    OpenModelSettings,
    Unknown,
}

impl From<String> for ReadinessFixKind {
    fn from(value: String) -> Self {
        match value.as_str() {
            "install" => Self::Install,
            "sign_in" => Self::SignIn,
            "wait_for_reset" => Self::WaitForReset,
            "replace_key" => Self::ReplaceKey,
            "add_credit" => Self::AddCredit,
            "open_model_settings" => Self::OpenModelSettings,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum QuotaWindowStatus {
    Ok,
    Exhausted,
    Unknown,
}

impl From<String> for QuotaWindowStatus {
    fn from(value: String) -> Self {
        match value.as_str() {
            "ok" => Self::Ok,
            "exhausted" => Self::Exhausted,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum BalanceStatus {
    Available,
    Unavailable,
    Unsupported,
    Unknown,
}

impl From<String> for BalanceStatus {
    fn from(value: String) -> Self {
        match value.as_str() {
            "available" => Self::Available,
            "unavailable" => Self::Unavailable,
            "unsupported" => Self::Unsupported,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ModelCredentialSummaryVm {
    pub id: JsId<CredentialId>,
    pub environment_id: JsId<EnvironmentId>,
    pub provider: String,
    pub mode: ModelMode,
    pub base_url: String,
    pub key_last4: String,
    pub status: CredentialStatus,
    pub checked_at: Option<i64>,
    pub region: String,
    pub protocol: String,
    pub created_at: i64,
    pub updated_at: i64,
}

impl From<client::ModelCredentialSummaryInfo> for ModelCredentialSummaryVm {
    fn from(value: client::ModelCredentialSummaryInfo) -> Self {
        Self {
            id: value.id.into(),
            environment_id: value.environment_id.into(),
            provider: value.provider,
            mode: value.mode.into(),
            base_url: value.base_url,
            key_last4: value.key_last4,
            status: value.status.into(),
            checked_at: value.checked_at,
            region: value.region,
            protocol: value.protocol,
            created_at: value.created_at,
            updated_at: value.updated_at,
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DetectedCliAgentVm {
    pub id: JsId<CliAgentId>,
    pub binary: String,
    pub display_name: String,
    pub detected: bool,
    pub status: CliAgentStatus,
    pub executable_path: String,
    pub version: String,
    pub brain_adapter_kind: String,
    pub coding_run_command: String,
    pub updated_at: i64,
}

impl From<client::DetectedCliAgentInfo> for DetectedCliAgentVm {
    fn from(value: client::DetectedCliAgentInfo) -> Self {
        Self {
            id: value.id.into(),
            binary: value.binary,
            display_name: value.display_name,
            detected: value.detected,
            status: value.status.into(),
            executable_path: value.executable_path,
            version: value.version,
            brain_adapter_kind: value.brain_adapter_kind,
            coding_run_command: value.coding_run_command,
            updated_at: value.updated_at,
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ModelSlotTargetVm {
    pub mode: ModelMode,
    pub provider: String,
    pub model_id: OptionalJsId<ModelId>,
    pub credential_id: OptionalJsId<CredentialId>,
    pub cli_kind: String,
    pub effort: String,
}

impl From<client::ModelSlotTargetInfo> for ModelSlotTargetVm {
    fn from(value: client::ModelSlotTargetInfo) -> Self {
        Self {
            mode: value.mode.into(),
            provider: value.provider,
            model_id: value.model_id.into(),
            credential_id: value.credential_id.into(),
            cli_kind: value.cli_kind,
            effort: value.effort,
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ModelSlotConfigVm {
    pub bot_id: JsId<BotId>,
    pub brain: Option<ModelSlotTargetVm>,
    pub routine_cheap: Option<ModelSlotTargetVm>,
    pub updated_at: i64,
}

impl From<client::ModelSlotConfigInfo> for ModelSlotConfigVm {
    fn from(value: client::ModelSlotConfigInfo) -> Self {
        Self {
            bot_id: value.bot_id.into(),
            brain: value.brain.map(Into::into),
            routine_cheap: value.routine_cheap.map(Into::into),
            updated_at: value.updated_at,
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ModelReadinessFixVm {
    pub kind: ReadinessFixKind,
    pub coding_plan: String,
    pub command: String,
    pub guide_url: String,
    pub resets_at: Option<i64>,
    pub credential_id: OptionalJsId<CredentialId>,
    pub provider_name: String,
    pub billing_url: String,
}

impl From<client::ModelReadinessFixInfo> for ModelReadinessFixVm {
    fn from(value: client::ModelReadinessFixInfo) -> Self {
        Self {
            kind: value.kind.into(),
            coding_plan: value.coding_plan,
            command: value.command,
            guide_url: value.guide_url,
            resets_at: value.resets_at,
            credential_id: value.credential_id.into(),
            provider_name: value.provider_name,
            billing_url: value.billing_url,
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ModelReadinessVm {
    pub state: ReadinessState,
    pub coding_plan: String,
    pub credential_id: OptionalJsId<CredentialId>,
    pub fix: Option<ModelReadinessFixVm>,
    pub checked_at: Option<i64>,
}

impl From<client::ModelReadinessInfo> for ModelReadinessVm {
    fn from(value: client::ModelReadinessInfo) -> Self {
        Self {
            state: value.state.into(),
            coding_plan: value.coding_plan,
            credential_id: value.credential_id.into(),
            fix: value.fix.map(Into::into),
            checked_at: value.checked_at,
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CodingPlanReadinessVm {
    pub coding_plan: String,
    pub display_name: String,
    pub readiness: Option<ModelReadinessVm>,
}

impl From<client::CodingPlanReadinessInfo> for CodingPlanReadinessVm {
    fn from(value: client::CodingPlanReadinessInfo) -> Self {
        Self {
            coding_plan: value.coding_plan,
            display_name: value.display_name,
            readiness: value.readiness.map(Into::into),
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CodingPlanChoiceVm {
    pub value: String,
    pub name: String,
    pub description: String,
}

impl From<client::CodingPlanChoiceInfo> for CodingPlanChoiceVm {
    fn from(value: client::CodingPlanChoiceInfo) -> Self {
        Self {
            value: value.value,
            name: value.name,
            description: value.description,
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CodingPlanModelChoiceVm {
    pub value: String,
    pub name: String,
    pub description: String,
    pub has_efforts: bool,
    pub efforts: Vec<CodingPlanChoiceVm>,
}

impl From<client::CodingPlanModelChoiceInfo> for CodingPlanModelChoiceVm {
    fn from(value: client::CodingPlanModelChoiceInfo) -> Self {
        Self {
            value: value.value,
            name: value.name,
            description: value.description,
            has_efforts: value.has_efforts,
            efforts: value.efforts.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CodingPlanChoicesVm {
    pub coding_plan: String,
    pub models: Vec<CodingPlanModelChoiceVm>,
    pub efforts: Vec<CodingPlanChoiceVm>,
}

impl From<client::CodingPlanChoicesInfo> for CodingPlanChoicesVm {
    fn from(value: client::CodingPlanChoicesInfo) -> Self {
        Self {
            coding_plan: value.coding_plan,
            models: value.models.into_iter().map(Into::into).collect(),
            efforts: value.efforts.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct QuotaWindowStateVm {
    pub subscription_key: String,
    pub environment_id: JsId<EnvironmentId>,
    pub status: QuotaWindowStatus,
    pub exhausted_at: Option<i64>,
    pub resets_at: Option<i64>,
    pub probe_count: u32,
    pub reason: Option<String>,
    pub affected_bot_ids: Vec<JsId<BotId>>,
    pub queued_count: u32,
    pub updated_at: i64,
}

impl From<client::QuotaWindowStateInfo> for QuotaWindowStateVm {
    fn from(value: client::QuotaWindowStateInfo) -> Self {
        Self {
            subscription_key: value.subscription_key,
            environment_id: value.environment_id.into(),
            status: value.status.into(),
            exhausted_at: value.exhausted_at,
            resets_at: value.resets_at,
            probe_count: value.probe_count,
            reason: value.reason,
            affected_bot_ids: value.affected_bot_ids.into_iter().map(Into::into).collect(),
            queued_count: value.queued_count,
            updated_at: value.updated_at,
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CoalescedQuotaEventVm {
    pub id: JsId<OperationId>,
    pub subscription_key: String,
    pub target_key: String,
    pub bot_id: JsId<BotId>,
    pub task_id: OptionalJsId<TaskId>,
    pub routine_id: OptionalJsId<RoutineId>,
    pub source: String,
    pub entity_key: String,
    pub event_count: u32,
    pub first_seen_at: i64,
    pub last_seen_at: i64,
}

impl From<client::CoalescedQuotaEventInfo> for CoalescedQuotaEventVm {
    fn from(value: client::CoalescedQuotaEventInfo) -> Self {
        Self {
            id: value.id.into(),
            subscription_key: value.subscription_key,
            target_key: value.target_key,
            bot_id: value.bot_id.into(),
            task_id: value.task_id.into(),
            routine_id: value.routine_id.into(),
            source: value.source,
            entity_key: value.entity_key,
            event_count: value.event_count,
            first_seen_at: value.first_seen_at,
            last_seen_at: value.last_seen_at,
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ModelAccessOverviewVm {
    pub environment_id: OptionalJsId<EnvironmentId>,
    pub credentials: Vec<ModelCredentialSummaryVm>,
    pub detected_clis: Vec<DetectedCliAgentVm>,
    pub coding_plans: Vec<CodingPlanReadinessVm>,
    pub bot_model: Option<ModelSlotConfigVm>,
    pub bot_models: Vec<ModelSlotConfigVm>,
    pub readiness: Option<ModelReadinessVm>,
    pub quota_windows: Vec<QuotaWindowStateVm>,
    pub coding_plan_choices: Vec<CodingPlanChoicesVm>,
}

impl From<client::ModelAccessOverviewInfo> for ModelAccessOverviewVm {
    fn from(value: client::ModelAccessOverviewInfo) -> Self {
        Self {
            environment_id: value.environment_id.into(),
            credentials: value.credentials.into_iter().map(Into::into).collect(),
            detected_clis: value.detected_clis.into_iter().map(Into::into).collect(),
            coding_plans: value.coding_plans.into_iter().map(Into::into).collect(),
            bot_model: value.bot_model.map(Into::into),
            bot_models: value.bot_models.into_iter().map(Into::into).collect(),
            readiness: value.readiness.map(Into::into),
            quota_windows: value.quota_windows.into_iter().map(Into::into).collect(),
            coding_plan_choices: value
                .coding_plan_choices
                .into_iter()
                .map(Into::into)
                .collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DetectCliAgentsVm {
    pub detected_clis: Vec<DetectedCliAgentVm>,
    pub recommended_coding_cli: String,
}

impl From<client::DetectCliAgentsInfo> for DetectCliAgentsVm {
    fn from(value: client::DetectCliAgentsInfo) -> Self {
        Self {
            detected_clis: value.detected_clis.into_iter().map(Into::into).collect(),
            recommended_coding_cli: value.recommended_coding_cli,
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct UpdateModelSlotsVm {
    pub slots: Option<ModelSlotConfigVm>,
    pub readiness: Option<ModelReadinessVm>,
}

impl From<client::UpdateModelSlotsInfo> for UpdateModelSlotsVm {
    fn from(value: client::UpdateModelSlotsInfo) -> Self {
        Self {
            slots: value.slots.map(Into::into),
            readiness: value.readiness.map(Into::into),
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ConnectModelCredentialVm {
    pub credential: Option<ModelCredentialSummaryVm>,
    pub slots: Option<ModelSlotConfigVm>,
    pub readiness: Option<ModelReadinessVm>,
}

impl From<client::ConnectModelCredentialInfo> for ConnectModelCredentialVm {
    fn from(value: client::ConnectModelCredentialInfo) -> Self {
        Self {
            credential: value.credential.map(Into::into),
            slots: value.slots.map(Into::into),
            readiness: value.readiness.map(Into::into),
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ReplaceModelCredentialVm {
    pub credential: Option<ModelCredentialSummaryVm>,
}

impl From<client::ReplaceModelCredentialInfo> for ReplaceModelCredentialVm {
    fn from(value: client::ReplaceModelCredentialInfo) -> Self {
        Self {
            credential: value.credential.map(Into::into),
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct RecheckModelCredentialVm {
    pub credential: Option<ModelCredentialSummaryVm>,
    pub ok: bool,
    pub error_code: String,
}

impl From<client::RecheckModelCredentialInfo> for RecheckModelCredentialVm {
    fn from(value: client::RecheckModelCredentialInfo) -> Self {
        Self {
            credential: value.credential.map(Into::into),
            ok: value.ok,
            error_code: value.error_code,
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DisconnectModelCredentialVm {
    pub deleted: bool,
    pub credential_id: JsId<CredentialId>,
    pub updated_bot_ids: Vec<JsId<BotId>>,
}

impl From<client::DisconnectModelCredentialInfo> for DisconnectModelCredentialVm {
    fn from(value: client::DisconnectModelCredentialInfo) -> Self {
        Self {
            deleted: value.deleted,
            credential_id: value.credential_id.into(),
            updated_bot_ids: value.updated_bot_ids.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ModelCredentialBalanceVm {
    pub credential_id: JsId<CredentialId>,
    pub provider: String,
    pub status: BalanceStatus,
    pub amount: Option<f64>,
    pub currency: String,
    pub formatted: String,
}

impl From<client::ModelCredentialBalanceInfo> for ModelCredentialBalanceVm {
    fn from(value: client::ModelCredentialBalanceInfo) -> Self {
        Self {
            credential_id: value.credential_id.into(),
            provider: value.provider,
            status: value.status.into(),
            amount: value.amount,
            currency: value.currency,
            formatted: value.formatted,
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DiscoverCustomModelsVm {
    pub normalized_base_url: String,
    pub models: Vec<JsId<ModelId>>,
}

impl From<client::DiscoverCustomModelsInfo> for DiscoverCustomModelsVm {
    fn from(value: client::DiscoverCustomModelsInfo) -> Self {
        Self {
            normalized_base_url: value.normalized_base_url,
            models: value.models.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ModelQuotaVm {
    pub windows: Vec<QuotaWindowStateVm>,
    pub queued_events: Vec<CoalescedQuotaEventVm>,
    pub next_wake_at: Option<i64>,
}

impl From<client::ModelQuotaInfo> for ModelQuotaVm {
    fn from(value: client::ModelQuotaInfo) -> Self {
        Self {
            windows: value.windows.into_iter().map(Into::into).collect(),
            queued_events: value.queued_events.into_iter().map(Into::into).collect(),
            next_wake_at: value.next_wake_at,
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CodingPlanSignInTerminalRefVm {
    pub core_id: JsId<CoreId>,
    pub terminal_id: JsId<TerminalId>,
}

impl From<client::CodingPlanSignInTerminalRefInfo> for CodingPlanSignInTerminalRefVm {
    fn from(value: client::CodingPlanSignInTerminalRefInfo) -> Self {
        Self {
            core_id: value.core_id.into(),
            terminal_id: value.terminal_id.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct StartCodingPlanSignInVm {
    pub terminal: Option<CodingPlanSignInTerminalRefVm>,
    pub command: String,
}

impl From<client::StartCodingPlanSignInInfo> for StartCodingPlanSignInVm {
    fn from(value: client::StartCodingPlanSignInInfo) -> Self {
        Self {
            terminal: value.terminal.map(Into::into),
            command: value.command,
        }
    }
}

impl From<ModelSlotTargetVm> for client::ModelSlotTargetInfo {
    fn from(value: ModelSlotTargetVm) -> Self {
        Self {
            mode: value.mode.js_name().to_owned(),
            provider: value.provider,
            model_id: value.model_id.into_option(),
            credential_id: value.credential_id.into_option(),
            cli_kind: value.cli_kind,
            effort: value.effort,
        }
    }
}
