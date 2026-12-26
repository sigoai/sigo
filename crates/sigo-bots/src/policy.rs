//! The policy of a Bot as clients set it. What a Guardrail stops is decided in `foreman::requests`.

use sigo_protocol::bots::v1::{BotGuardrailRule, UpdateBotPolicyRequest, UpdateBotPolicyResponse};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::codes;

use crate::bots_service::BotsServiceState;
use crate::presets::{AutonomyLevel, create_default_bot_guardrails, is_valid_bot_id};

const MAX_GUARDRAILS_COUNT: usize = 32;

impl BotsServiceState {
    pub(crate) fn update_policy(
        &self,
        request: &UpdateBotPolicyRequest,
    ) -> Result<UpdateBotPolicyResponse, Trailer> {
        let bot_id = request.bot_id.trim();
        if !is_valid_bot_id(bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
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
        let guardrails = request
            .has_guardrails
            .then(|| with_default_guardrails(&request.guardrails));
        let bot = self
            .core
            .bot_store
            .update_policy(bot_id, level, guardrails.as_deref(), self.core.now_ms())
            .map_err(|error| Trailer::error(StatusCode::Internal, "", error.to_string()))?
            .ok_or_else(|| {
                Trailer::error(StatusCode::NotFound, codes::BOT_NOT_FOUND, "Bot not found.")
            })?;
        self.core.emit_bots_updated();
        Ok(UpdateBotPolicyResponse { bot: Some(bot) })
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

fn invalid_request(message: &str) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_guardrails_stay_and_only_the_owner_lifts_a_rule() {
        let custom = BotGuardrailRule {
            id: "prod_deploy".to_owned(),
            label: "No prod deploy".to_owned(),
            description: "Ask before deploying.".to_owned(),
            enabled: true,
            pattern: "deploy prod".to_owned(),
            ..BotGuardrailRule::default()
        };
        let merged = with_default_guardrails(&[custom]);
        let ids: Vec<_> = merged.iter().map(|rule| rule.id.as_str()).collect();
        assert_eq!(ids, ["merge_main", "signin_2fa", "prod_deploy"]);
        assert!(merged.iter().all(|rule| rule.non_delegable));
    }
}
