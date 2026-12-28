//! The policy of a Bot as clients set it. What a Guardrail stops is decided in `foreman::requests`.

use sigo_protocol::bots::v1::{UpdateBotPolicyRequest, UpdateBotPolicyResponse};
use sigo_rpc::Trailer;

use super::invalid_request;
use super::service::{parse_bot_id, trailer};
use crate::bots_service::BotsServiceState;
use crate::error::BotError;
use crate::presets::{AutonomyLevel, create_default_bot_guardrails};
use crate::records::BotGuardrailRule;

const MAX_GUARDRAILS_COUNT: usize = 32;

impl BotsServiceState {
    pub(crate) async fn update_policy(
        &self,
        request: &UpdateBotPolicyRequest,
    ) -> Result<UpdateBotPolicyResponse, Trailer> {
        let bot_id = parse_bot_id(request.bot_id.trim(), "Invalid botId.")?;
        let level = match request.autonomy_level.trim() {
            "" => None,
            level => Some(
                AutonomyLevel::parse(level)
                    .ok_or_else(|| invalid_request("Invalid autonomyLevel."))?,
            ),
        };
        if request.guardrails.len() > MAX_GUARDRAILS_COUNT {
            return Err(invalid_request("Too many guardrail rules."));
        }
        let guardrails = if request.has_guardrails {
            let rules = request
                .guardrails
                .iter()
                .cloned()
                .map(crate::conversions::domain_guardrail);
            let rules: Vec<BotGuardrailRule> = rules
                .collect::<Result<_, _>>()
                .map_err(|_| invalid_request("Invalid guardrail id."))?;
            Some(with_default_guardrails(&rules))
        } else {
            None
        };
        let bot = self
            .core
            .bot_store
            .update_policy(&bot_id, level, guardrails.as_deref(), self.core.now_ms())
            .await
            .map_err(|error| trailer(error.into()))?
            .ok_or_else(|| trailer(BotError::NotFound))?;
        self.core.emit_bots_updated().await;
        Ok(UpdateBotPolicyResponse {
            bot: Some(bot.into()),
        })
    }
}

/// `incoming` over the default rules, which a Bot always has. The owner alone lifts any of them.
fn with_default_guardrails(incoming: &[BotGuardrailRule]) -> Vec<BotGuardrailRule> {
    let mut ordered = create_default_bot_guardrails();
    for rule in incoming {
        let rule = BotGuardrailRule {
            non_delegable: true,
            ..rule.clone()
        };
        match ordered.iter_mut().find(|known| known.id == rule.id) {
            Some(slot) => *slot = rule,
            None => ordered.push(rule),
        }
    }
    ordered
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_guardrails_stay_and_only_the_owner_lifts_a_rule() {
        let custom = BotGuardrailRule {
            id: "prod_deploy".parse().unwrap(),
            label: "No prod deploy".to_owned(),
            description: "Ask before deploying.".to_owned(),
            enabled: true,
            non_delegable: false,
            pattern: Some("deploy prod".to_owned()),
        };
        let merged = with_default_guardrails(&[custom]);
        let ids: Vec<_> = merged.iter().map(|rule| rule.id.as_str()).collect();
        assert_eq!(ids, ["merge_main", "signin_2fa", "prod_deploy"]);
        assert!(merged.iter().all(|rule| rule.non_delegable));
    }
}
