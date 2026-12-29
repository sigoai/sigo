//! Whether a model can answer, and what a person does about it when it cannot.

use serde_json::Value;
use sigo_types::id::CredentialId;

use crate::plans::{CLI_SUBSCRIPTION_KINDS, DetectedCliAgent, get_coding_plan_setup};

/// Whether a model can answer, or why not. `BotModelReadinessState` of `@sigo/bots/contract`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ModelReadinessState {
    Ready,
    NotFound,
    SignInRequired,
    LimitReached,
    CredentialRejected,
    #[default]
    NoModel,
}

impl ModelReadinessState {
    /// The word on the wire.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::NotFound => "not_found",
            Self::SignInRequired => "sign_in_required",
            Self::LimitReached => "limit_reached",
            Self::CredentialRejected => "credential_rejected",
            Self::NoModel => "no_model",
        }
    }
}

/// Readiness of the selected model and its available recovery action.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ModelReadiness {
    pub state: ModelReadinessState,
    pub coding_plan: String,
    pub credential_id: Option<CredentialId>,
    pub fix: Option<ModelReadinessFix>,
    pub checked_at: Option<i64>,
}

/// The action a person can take to restore model availability.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ModelReadinessFix {
    Install {
        coding_plan: String,
        command: String,
        guide_url: String,
    },
    SignIn {
        coding_plan: String,
        command: String,
    },
    WaitForReset {
        resets_at: Option<i64>,
    },
    ReplaceKey {
        credential_id: Option<CredentialId>,
    },
    AddCredit {
        credential_id: Option<CredentialId>,
        provider_name: String,
        billing_url: String,
    },
    OpenModelSettings,
}

/// What a person does about `state` of this plan.
pub fn coding_plan_fix(
    state: ModelReadinessState,
    coding_plan: &str,
    resets_at: Option<i64>,
) -> ModelReadinessFix {
    let setup = get_coding_plan_setup(coding_plan);
    match state {
        ModelReadinessState::NotFound => ModelReadinessFix::Install {
            coding_plan: coding_plan.to_owned(),
            command: setup
                .and_then(|s| s.install_command)
                .unwrap_or_default()
                .to_owned(),
            guide_url: setup
                .map(|s| s.install_guide_url)
                .unwrap_or_default()
                .to_owned(),
        },
        ModelReadinessState::SignInRequired => ModelReadinessFix::SignIn {
            coding_plan: coding_plan.to_owned(),
            command: setup
                .map(|s| s.sign_in_command)
                .unwrap_or_default()
                .to_owned(),
        },
        ModelReadinessState::LimitReached => ModelReadinessFix::WaitForReset { resets_at },
        ModelReadinessState::Ready
        | ModelReadinessState::CredentialRejected
        | ModelReadinessState::NoModel => ModelReadinessFix::OpenModelSettings,
    }
}

/// Why this plan cannot answer now, or `None` when it is ready.
pub fn plan_problem(
    coding_plan: &str,
    discovery: &[DetectedCliAgent],
    limited: bool,
) -> Option<ModelReadinessState> {
    if limited {
        return Some(ModelReadinessState::LimitReached);
    }
    let agent = discovery
        .iter()
        .find(|agent| agent.id.as_str() == coding_plan);
    match agent.map(|agent| agent.status.as_str()) {
        None | Some("not_found") => Some(ModelReadinessState::NotFound),
        Some("sign_in_required") => Some(ModelReadinessState::SignInRequired),
        _ => None,
    }
}

/// A coding plan that is used up.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LimitedPlan {
    pub coding_plan: String,
    pub resets_at: Option<i64>,
}

/// What only the store of the Runtime knows about the models of a computer.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StoredModelFacts {
    pub limited: Vec<LimitedPlan>,
    /// An API key works, and its provider has a recommended model.
    pub key_ready: bool,
}

/// The first coding plan that can answer now. A Bot without a chosen model gets it.
pub fn first_ready_plan(
    discovery: &[DetectedCliAgent],
    limited: &[LimitedPlan],
) -> Option<&'static str> {
    CLI_SUBSCRIPTION_KINDS
        .iter()
        .copied()
        .find(|plan| plan_problem(plan, discovery, limit_of(plan, limited).is_some()).is_none())
}

fn limit_of<'a>(plan: &str, limited: &'a [LimitedPlan]) -> Option<&'a LimitedPlan> {
    limited.iter().find(|limit| limit.coding_plan == plan)
}

/// The Model readiness of the first Bot before it exists: a ready plan, else a working API key,
/// else the plan that needs the least to answer.
pub fn first_bot_readiness(
    discovery: &[DetectedCliAgent],
    stored: &StoredModelFacts,
) -> ModelReadiness {
    let checked_at = discovery.iter().map(|agent| agent.updated_at).max();
    let ready_plan = first_ready_plan(discovery, &stored.limited);
    if ready_plan.is_some() || stored.key_ready {
        return ModelReadiness {
            state: ModelReadinessState::Ready,
            coding_plan: ready_plan.unwrap_or_default().to_owned(),
            checked_at,
            ..Default::default()
        };
    }
    for wanted in [
        ModelReadinessState::LimitReached,
        ModelReadinessState::SignInRequired,
    ] {
        for &plan in CLI_SUBSCRIPTION_KINDS {
            let limit = limit_of(plan, &stored.limited);
            if plan_problem(plan, discovery, limit.is_some()) == Some(wanted) {
                return ModelReadiness {
                    state: wanted,
                    coding_plan: plan.to_owned(),
                    credential_id: None,
                    fix: Some(coding_plan_fix(
                        wanted,
                        plan,
                        limit.and_then(|limit| limit.resets_at),
                    )),
                    checked_at,
                };
            }
        }
    }
    ModelReadiness {
        fix: Some(ModelReadinessFix::OpenModelSettings),
        checked_at,
        ..Default::default()
    }
}

/// `BotModelReadiness` of `@sigo/bots/contract`.
pub fn model_readiness_to_json(r: &ModelReadiness) -> Value {
    let fix = r.fix.as_ref().map(|fix| match fix {
        ModelReadinessFix::Install {
            coding_plan,
            command,
            guide_url,
        } => {
            let mut result = serde_json::json!({
                "kind": "install", "codingPlan": coding_plan, "guideUrl": guide_url,
            });
            if !command.is_empty()
                && let Some(fields) = result.as_object_mut()
            {
                fields.insert("command".to_owned(), Value::String(command.clone()));
            }
            result
        }
        ModelReadinessFix::SignIn {
            coding_plan,
            command,
        } => serde_json::json!({
            "kind": "sign_in", "codingPlan": coding_plan, "command": command,
        }),
        ModelReadinessFix::WaitForReset { resets_at } => serde_json::json!({
            "kind": "wait_for_reset", "resetsAt": resets_at,
        }),
        ModelReadinessFix::ReplaceKey { credential_id } => {
            let mut result = serde_json::json!({ "kind": "replace_key" });
            if let Some(id) = credential_id
                && let Some(fields) = result.as_object_mut()
            {
                fields.insert("credentialId".to_owned(), Value::String(id.to_string()));
            }
            result
        }
        ModelReadinessFix::AddCredit {
            credential_id,
            provider_name,
            billing_url,
        } => {
            let mut result = serde_json::json!({ "kind": "add_credit" });
            if let Some(id) = credential_id
                && let Some(fields) = result.as_object_mut()
            {
                fields.insert("credentialId".to_owned(), Value::String(id.to_string()));
            }
            if !provider_name.is_empty()
                && let Some(fields) = result.as_object_mut()
            {
                fields.insert(
                    "providerName".to_owned(),
                    Value::String(provider_name.clone()),
                );
            }
            if !billing_url.is_empty()
                && let Some(fields) = result.as_object_mut()
            {
                fields.insert("billingUrl".to_owned(), Value::String(billing_url.clone()));
            }
            result
        }
        ModelReadinessFix::OpenModelSettings => {
            serde_json::json!({ "kind": "open_model_settings" })
        }
    });
    let mut result =
        serde_json::json!({ "state": r.state.as_str(), "fix": fix, "checkedAt": r.checked_at });
    if !r.coding_plan.is_empty()
        && let Some(fields) = result.as_object_mut()
    {
        fields.insert(
            "codingPlan".to_owned(),
            Value::String(r.coding_plan.clone()),
        );
    }
    if let Some(id) = &r.credential_id
        && let Some(fields) = result.as_object_mut()
    {
        fields.insert("credentialId".to_owned(), Value::String(id.to_string()));
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_types::id::CliAgentId;

    fn computer(statuses: [&str; 3]) -> Vec<DetectedCliAgent> {
        let mut agents = crate::undiscovered_host_runtimes(7);
        for (agent, status) in agents.iter_mut().zip(statuses) {
            agent.status = status.to_owned();
        }
        assert_eq!(agents[0].id, CliAgentId::from_static("claude-code"));
        agents
    }

    fn limited(plan: &str) -> StoredModelFacts {
        StoredModelFacts {
            limited: vec![LimitedPlan {
                coding_plan: plan.to_owned(),
                resets_at: Some(99),
            }],
            key_ready: false,
        }
    }

    #[test]
    fn the_first_bot_takes_the_first_plan_that_can_answer() {
        let agents = computer(["ready", "ready", "not_found"]);
        let readiness = first_bot_readiness(&agents, &StoredModelFacts::default());
        assert_eq!(readiness.coding_plan, "claude-code");
        let readiness = first_bot_readiness(&agents, &limited("claude-code"));
        assert_eq!(
            (readiness.state, readiness.coding_plan.as_str()),
            (ModelReadinessState::Ready, "codex")
        );
    }

    #[test]
    fn an_api_key_answers_when_no_plan_can() {
        let stored = StoredModelFacts {
            key_ready: true,
            ..Default::default()
        };
        let agents = computer(["sign_in_required", "not_found", "not_found"]);
        assert_eq!(
            first_bot_readiness(&agents, &stored).state,
            ModelReadinessState::Ready
        );
    }

    #[test]
    fn what_is_missing_names_the_nearest_fix() {
        let agents = computer(["not_found", "sign_in_required", "not_found"]);
        let readiness = first_bot_readiness(&agents, &StoredModelFacts::default());
        assert_eq!(
            readiness.fix,
            Some(ModelReadinessFix::SignIn {
                coding_plan: "codex".to_owned(),
                command: "codex login".to_owned(),
            })
        );

        let agents = computer(["ready", "sign_in_required", "not_found"]);
        let readiness = first_bot_readiness(&agents, &limited("claude-code"));
        assert_eq!(
            readiness.fix,
            Some(ModelReadinessFix::WaitForReset {
                resets_at: Some(99)
            })
        );

        let agents = computer(["not_found"; 3]);
        let readiness = first_bot_readiness(&agents, &StoredModelFacts::default());
        assert_eq!(
            (readiness.state, readiness.fix),
            (
                ModelReadinessState::NoModel,
                Some(ModelReadinessFix::OpenModelSettings)
            )
        );
    }
}
