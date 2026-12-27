//! Connector authorization policy evaluation.
use sigo_types::id::BotId;

use crate::store::{StoredConnection, StoredGrant};
use serde_json::{Value, json};

use crate::mcp_manifest::{canonical_json, sha256_hex};

pub(crate) struct PolicyInput<'a> {
    pub bot_id: &'a BotId,
    pub connection: &'a StoredConnection,
    pub grant: Option<&'a StoredGrant>,
    pub tool_name: &'a str,
    pub effect: &'a str,
    pub args: &'a Value,
    pub tainted: bool,
    pub guardrail_approved: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PolicyDecision {
    Allow,
    Deny {
        code: &'static str,
        reason: String,
    },
    ParkForDecision {
        rule_code: &'static str,
        intent_hash: String,
        detail: String,
    },
}

pub(crate) fn compute_intent_hash(value: &Value) -> String {
    sha256_hex(canonical_json(value).as_bytes())
}

/// Evaluates environment `Connection` status, per-Bot `StoredGrant`, `EffectClass`, and turn
/// taint before executing any connector tool.
pub(crate) fn evaluate_connector_tool_access(input: &PolicyInput<'_>) -> PolicyDecision {
    if input.connection.status == "reauth_required" {
        return PolicyDecision::Deny {
            code: "connection_reauth_required",
            reason: format!(
                "{} needs re-authorization in Connected services.",
                input.connection.display_name
            ),
        };
    }
    if input.connection.status != "active" {
        return PolicyDecision::Deny {
            code: "connection_not_active",
            reason: format!(
                "{} is {}.",
                input.connection.display_name, input.connection.status
            ),
        };
    }

    let level = input.grant.map_or("off", |g| g.level.as_str());
    if level == "off" {
        return PolicyDecision::Deny {
            code: "grant_off",
            reason: format!(
                "This Bot does not have access to {}.",
                input.connection.display_name
            ),
        };
    }

    if input.effect == "read" {
        return PolicyDecision::Allow;
    }

    if level == "read" {
        return PolicyDecision::Deny {
            code: "grant_read_only",
            reason: format!(
                "This Bot has read-only access to {}; write permission is required for {}.",
                input.connection.display_name, input.tool_name
            ),
        };
    }

    if input.effect == "own_write" {
        if input.guardrail_approved {
            return PolicyDecision::Allow;
        }
        if input.tainted {
            return PolicyDecision::ParkForDecision {
                rule_code: "tainted_write",
                intent_hash: compute_intent_hash(&json!({
                    "gate": "connector_tainted_write",
                    "botId": input.bot_id,
                    "connectionId": input.connection.id,
                    "tool": input.tool_name,
                    "args": input.args,
                })),
                detail: "The Bot received text from outside, so changes in a connected service need your approval.".to_owned(),
            };
        }
        let own_write_auto = input.grant.is_some_and(|g| g.own_write_auto);
        if !own_write_auto {
            return PolicyDecision::ParkForDecision {
                rule_code: "own_write_approval",
                intent_hash: compute_intent_hash(&json!({
                    "gate": "connector_own_write",
                    "botId": input.bot_id,
                    "connectionId": input.connection.id,
                    "tool": input.tool_name,
                    "args": input.args,
                })),
                detail: format!(
                    "Automatic own-write is off for {}.",
                    input.connection.display_name
                ),
            };
        }
        return PolicyDecision::Allow;
    }

    // `external_send` always requires explicit Guardrail approval.
    if input.guardrail_approved {
        return PolicyDecision::Allow;
    }
    PolicyDecision::ParkForDecision {
        rule_code: "external_send",
        intent_hash: compute_intent_hash(&json!({
            "gate": "connector_external_send",
            "botId": input.bot_id,
            "connectionId": input.connection.id,
            "tool": input.tool_name,
            "args": input.args,
        })),
        detail: if input.tainted {
            "Blocked from unapproved execution during a tainted turn; review the exact payload carefully before approving.".to_owned()
        } else {
            "External messages, public comments, and PR merges always require your explicit approval.".to_owned()
        },
    }
}
