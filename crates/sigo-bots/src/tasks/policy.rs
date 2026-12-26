//! The policy of a Bot as clients set it, and quoted replies to the cards from before ADR-0103.
//!
//! What a Guardrail stops is decided in `foreman::requests`.

use serde_json::{Value, json};
use sigo_protocol::bots::v1::BotGuardrailRule;

use crate::presets::{AutonomyLevel, RETIRED_GUARDRAIL, create_default_bot_guardrails};
use crate::turns::store::DecisionCardView;

/// Returns `true` when `level` is a canonical `BotAutonomyLevel`.
pub(crate) fn is_valid_autonomy_level(level: &str) -> bool {
    AutonomyLevel::parse(level).is_some()
}

/// Merges incoming policy guardrails while ensuring the default guardrails remain present
/// and every rule is strictly `non_delegable = true`.
pub(crate) fn normalize_guardrails(incoming: &[BotGuardrailRule]) -> Vec<BotGuardrailRule> {
    let mut ordered = create_default_bot_guardrails();
    // An older client sends back every rule it once read.
    for rule in incoming.iter().filter(|rule| rule.id != RETIRED_GUARDRAIL) {
        let mut normalized = rule.clone();
        normalized.non_delegable = true;
        if let Some(slot) = ordered.iter_mut().find(|existing| existing.id == rule.id) {
            *slot = normalized;
        } else {
            ordered.push(normalized);
        }
    }
    ordered
}

/// The answer that a quoted reply gives to an open card, or `None` when it only sends the text.
///
/// In the permission dialog of a coding agent the Enter after a typed text approves, so a reply to
/// that guardrail card declines with the text as its note.
pub(crate) fn answer_of_reply(card: &DecisionCardView, text: &str) -> Option<Value> {
    if card.status != "pending" {
        return None;
    }
    match card.kind.as_str() {
        "question" => Some(json!({ "kind": "text", "text": text })),
        "guardrail" if card.payload.get("declineKeys").is_some() => {
            Some(json!({ "decision": "reject", "note": text }))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_guardrails_preserves_defaults_and_non_delegable() {
        let custom = BotGuardrailRule {
            id: "prod_deploy".to_owned(),
            label: "No prod deploy".to_owned(),
            description: "Ask before deploying.".to_owned(),
            enabled: true,
            non_delegable: false,
            has_max_duration_ms: false,
            max_duration_ms: 0,
            pattern: "deploy prod".to_owned(),
        };
        let time_limit = BotGuardrailRule {
            id: "max_run_duration".to_owned(),
            ..custom.clone()
        };
        let merged = normalize_guardrails(&[time_limit, custom]);
        let ids: Vec<_> = merged.iter().map(|rule| rule.id.as_str()).collect();
        assert_eq!(ids, ["merge_main", "signin_2fa", "prod_deploy"]);
        assert!(merged.iter().all(|r| r.non_delegable));
    }

    #[test]
    fn a_reply_to_the_dialog_of_an_agent_declines_instead_of_pressing_enter_on_yes() {
        let mut open = DecisionCardView {
            id: "card_1".to_owned(),
            bot_id: "bot_1".to_owned(),
            task_id: None,
            task_number: None,
            kind: "guardrail".to_owned(),
            status: "pending".to_owned(),
            version: 1,
            payload: json!({ "approveKeys": ["1"], "declineKeys": ["esc"] }),
            answer: None,
            answered_by: None,
            stale_reason: None,
            created_at: 1,
            updated_at: 1,
            expires_at: None,
            settled_at: None,
        };
        assert_eq!(
            answer_of_reply(&open, "Wait, why?"),
            Some(json!({ "decision": "reject", "note": "Wait, why?" }))
        );

        // A program without a dialog just gets the text, and the card stays open.
        open.payload = json!({});
        assert_eq!(answer_of_reply(&open, "Wait"), None);
    }
}
