//! Connector authorization policy evaluation.

use serde_json::{Value, json};
use sigo_protocol::connectors::v2::{ConnectionGrant, ConnectionView};

use crate::mcp_manifest::{canonical_json, sha256_hex};

pub(crate) struct PolicyInput<'a> {
    pub bot_id: &'a str,
    pub connection: &'a ConnectionView,
    pub grant: Option<&'a ConnectionGrant>,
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
        rule_id: &'static str,
        intent_hash: String,
        detail: String,
    },
}

pub(crate) fn compute_intent_hash(value: &Value) -> String {
    sha256_hex(canonical_json(value).as_bytes())
}

/// Refuses a call that no tool of the connection may answer: its sign-in is gone, or this Bot has no
/// grant. Checked before the service is contacted.
pub(crate) fn refuse_connection(
    connection: &ConnectionView,
    grant: Option<&ConnectionGrant>,
) -> Option<(&'static str, String)> {
    let name = &connection.display_name;
    if connection.status == "reauth_required" {
        return Some((
            "connection_reauth_required",
            format!("The sign-in to {name} expired. Reconnect it in Connectors."),
        ));
    }
    if connection.status != "active" {
        return Some((
            "connection_not_active",
            format!("{name} is {}.", connection.status),
        ));
    }
    grant.is_none_or(|grant| grant.level == "off").then(|| {
        (
            "grant_off",
            format!("This Bot does not have access to {name}."),
        )
    })
}

/// Decides one tool call from the connection's status, the Bot's grant, the effect of the tool, and
/// whether the turn holds outside text.
pub(crate) fn evaluate_connector_tool_access(input: &PolicyInput<'_>) -> PolicyDecision {
    if let Some((code, reason)) = refuse_connection(input.connection, input.grant) {
        return PolicyDecision::Deny { code, reason };
    }

    if input.effect == "read" {
        return PolicyDecision::Allow;
    }

    if input.grant.is_some_and(|grant| grant.level == "read") {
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
                rule_id: "tainted_write",
                intent_hash: compute_intent_hash(&json!({
                    "gate": "connector_tainted_write",
                    "botId": input.bot_id,
                    "connectionId": input.connection.id,
                    "tool": input.tool_name,
                    "args": input.args,
                })),
                detail: "The Bot received text from outside, so changes in a connector need your approval.".to_owned(),
            };
        }
        return PolicyDecision::Allow;
    }

    // `external_send` always requires explicit Guardrail approval.
    if input.guardrail_approved {
        return PolicyDecision::Allow;
    }
    PolicyDecision::ParkForDecision {
        rule_id: "external_send",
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
