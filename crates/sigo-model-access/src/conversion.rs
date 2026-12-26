//! Model Access wire projections. Storage and service code use domain values.
use crate::catalog::{DetectedCliAgent, get_coding_plan_setup, is_valid_effort, is_valid_mode};
use crate::choices::{CodingPlanChoice, CodingPlanChoices, CodingPlanModelChoice};
use crate::error::{RequestError, invalid_request};
use crate::probe::CredentialBalance;
use crate::readiness::{CodingPlanReadiness, ModelReadiness, ModelReadinessFix};
use crate::sign_in::SignInTerminal;
use crate::store::{
    CoalescedQuotaEvent, QuotaWindowState, SlotConfig, StoredCredential, StoredSlotTarget,
};
use sigo_protocol::model_access::v1 as wire;
use sigo_types::id::{BotId, CredentialId, RoutineId, TaskId};

impl TryFrom<wire::ModelSlotTarget> for StoredSlotTarget {
    type Error = RequestError;

    fn try_from(target: wire::ModelSlotTarget) -> Result<Self, Self::Error> {
        if !is_valid_mode(&target.mode)
            || target.provider.trim().is_empty()
            || target.provider.len() > 120
            || target.model_id.trim().is_empty()
            || target.model_id.len() > 200
            || target.credential_id.len() > 128
        {
            return Err(invalid_request("Invalid model slot target."));
        }
        if !target.cli_kind.is_empty() && get_coding_plan_setup(&target.cli_kind).is_none() {
            return Err(invalid_request("Invalid cliKind in model slot target."));
        }
        if !target.effort.is_empty() && !is_valid_effort(&target.effort) {
            return Err(invalid_request("Invalid effort in model slot target."));
        }
        Ok(Self {
            mode: target.mode,
            provider: target.provider,
            model_id: target
                .model_id
                .parse()
                .map_err(crate::error::invalid_id("Invalid model slot target."))?,
            credential_id: (!target.credential_id.is_empty())
                .then(|| target.credential_id.parse())
                .transpose()
                .map_err(crate::error::invalid_id("Invalid model slot target."))?,
            cli_kind: (!target.cli_kind.is_empty()).then_some(target.cli_kind),
            effort: (!target.effort.is_empty()).then_some(target.effort),
        })
    }
}

impl From<StoredSlotTarget> for wire::ModelSlotTarget {
    fn from(target: StoredSlotTarget) -> Self {
        Self {
            mode: target.mode,
            provider: target.provider,
            model_id: target.model_id.into_inner(),
            credential_id: target
                .credential_id
                .map(CredentialId::into_inner)
                .unwrap_or_default(),
            cli_kind: target.cli_kind.unwrap_or_default(),
            effort: target.effort.unwrap_or_default(),
        }
    }
}

impl From<StoredCredential> for wire::ModelCredentialSummary {
    fn from(value: StoredCredential) -> Self {
        Self {
            id: value.id.into_inner(),
            environment_id: value.environment_id.into_inner(),
            provider: value.provider,
            mode: value.mode,
            base_url: value.base_url,
            key_last4: value.key_last4,
            status: value.status,
            has_checked_at: value.checked_at.is_some(),
            checked_at: value.checked_at.unwrap_or_default(),
            region: value.region,
            protocol: value.protocol,
            created_at: value.created_at,
            updated_at: value.updated_at,
        }
    }
}

impl From<SlotConfig> for wire::ModelSlotConfig {
    fn from(value: SlotConfig) -> Self {
        Self {
            bot_id: value.bot_id.into_inner(),
            brain: value.brain.map(Into::into),
            routine_cheap: value.routine_cheap.map(Into::into),
            updated_at: value.updated_at,
        }
    }
}

impl From<DetectedCliAgent> for wire::DetectedCliAgent {
    fn from(value: DetectedCliAgent) -> Self {
        Self {
            id: value.id.into_inner(),
            binary: value.binary,
            display_name: value.display_name,
            detected: value.detected,
            status: value.status,
            executable_path: value.executable_path,
            version: value.version,
            brain_adapter_kind: value.brain_adapter_kind,
            coding_run_command: value.coding_run_command,
            updated_at: value.updated_at,
        }
    }
}

impl From<ModelReadiness> for wire::ModelReadiness {
    fn from(value: ModelReadiness) -> Self {
        Self {
            state: value.state,
            coding_plan: value.coding_plan,
            credential_id: value
                .credential_id
                .map(CredentialId::into_inner)
                .unwrap_or_default(),
            fix: value.fix.map(Into::into),
            has_checked_at: value.checked_at.is_some(),
            checked_at: value.checked_at.unwrap_or_default(),
        }
    }
}

impl From<ModelReadinessFix> for wire::ModelReadinessFix {
    fn from(value: ModelReadinessFix) -> Self {
        match value {
            ModelReadinessFix::Install {
                coding_plan,
                command,
                guide_url,
            } => Self {
                kind: "install".to_owned(),
                coding_plan,
                command,
                guide_url,
                ..Self::default()
            },
            ModelReadinessFix::SignIn {
                coding_plan,
                command,
            } => Self {
                kind: "sign_in".to_owned(),
                coding_plan,
                command,
                ..Self::default()
            },
            ModelReadinessFix::WaitForReset { resets_at } => Self {
                kind: "wait_for_reset".to_owned(),
                has_resets_at: resets_at.is_some(),
                resets_at: resets_at.unwrap_or_default(),
                ..Self::default()
            },
            ModelReadinessFix::ReplaceKey { credential_id } => Self {
                kind: "replace_key".to_owned(),
                credential_id: credential_id
                    .map(CredentialId::into_inner)
                    .unwrap_or_default(),
                ..Self::default()
            },
            ModelReadinessFix::AddCredit {
                credential_id,
                provider_name,
                billing_url,
            } => Self {
                kind: "add_credit".to_owned(),
                credential_id: credential_id
                    .map(CredentialId::into_inner)
                    .unwrap_or_default(),
                provider_name,
                billing_url,
                ..Self::default()
            },
            ModelReadinessFix::OpenModelSettings => Self {
                kind: "open_model_settings".to_owned(),
                ..Self::default()
            },
        }
    }
}

impl From<CodingPlanReadiness> for wire::CodingPlanReadiness {
    fn from(value: CodingPlanReadiness) -> Self {
        Self {
            coding_plan: value.coding_plan,
            display_name: value.display_name,
            readiness: Some(value.readiness.into()),
        }
    }
}

impl From<CodingPlanChoice> for wire::CodingPlanChoice {
    fn from(value: CodingPlanChoice) -> Self {
        Self {
            value: value.value,
            name: value.name,
            description: value.description,
        }
    }
}

impl From<CodingPlanModelChoice> for wire::CodingPlanModelChoice {
    fn from(value: CodingPlanModelChoice) -> Self {
        Self {
            value: value.value,
            name: value.name,
            description: value.description,
            has_efforts: value.efforts.is_some(),
            efforts: value
                .efforts
                .unwrap_or_default()
                .into_iter()
                .map(Into::into)
                .collect(),
        }
    }
}

impl From<CodingPlanChoices> for wire::CodingPlanChoices {
    fn from(value: CodingPlanChoices) -> Self {
        Self {
            coding_plan: value.coding_plan,
            models: value.models.into_iter().map(Into::into).collect(),
            efforts: value.efforts.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<QuotaWindowState> for wire::QuotaWindowState {
    fn from(value: QuotaWindowState) -> Self {
        Self {
            subscription_key: value.subscription_key,
            environment_id: value.environment_id.into_inner(),
            status: value.status,
            has_exhausted_at: value.exhausted_at.is_some(),
            exhausted_at: value.exhausted_at.unwrap_or_default(),
            has_resets_at: value.resets_at.is_some(),
            resets_at: value.resets_at.unwrap_or_default(),
            probe_count: value.probe_count,
            has_reason: value.reason.is_some(),
            reason: value.reason.unwrap_or_default(),
            affected_bot_ids: value
                .affected_bot_ids
                .into_iter()
                .map(BotId::into_inner)
                .collect(),
            queued_count: value.queued_count,
            updated_at: value.updated_at,
        }
    }
}

impl From<CoalescedQuotaEvent> for wire::CoalescedQuotaEvent {
    fn from(value: CoalescedQuotaEvent) -> Self {
        Self {
            id: value.id,
            subscription_key: value.subscription_key,
            target_key: value.target_key,
            bot_id: value.bot_id.into_inner(),
            task_id: value.task_id.map(TaskId::into_inner).unwrap_or_default(),
            routine_id: value
                .routine_id
                .map(RoutineId::into_inner)
                .unwrap_or_default(),
            source: value.source,
            entity_key: value.entity_key,
            latest_payload_json: value.latest_payload_json,
            event_count: value.event_count,
            first_seen_at: value.first_seen_at,
            last_seen_at: value.last_seen_at,
        }
    }
}

impl From<CredentialBalance> for wire::GetCredentialBalanceResponse {
    fn from(value: CredentialBalance) -> Self {
        Self {
            credential_id: value.credential_id.into_inner(),
            provider: value.provider,
            status: value.status,
            has_amount: value.amount.is_some(),
            amount: value.amount.unwrap_or_default(),
            currency: value.currency,
            formatted: value.formatted,
        }
    }
}

impl From<SignInTerminal> for wire::StartCodingPlanSignInResponse {
    fn from(value: SignInTerminal) -> Self {
        Self {
            terminal: Some(sigo_protocol::terminals::v1::TerminalRef {
                environment_id: value.environment_id.into_inner(),
                core_id: value.core_id.into_inner(),
                terminal_id: value.address,
            }),
            command: value.command,
        }
    }
}
