//! Connector authorization policy evaluation.

use serde_json::{Value, json};
use sigo_protocol::connectors::v2::{ConnectionGrant, ConnectionView};

use crate::mcp_manifest::{canonical_json, sha256_hex};

/// Who a Bot is talking with when it calls a tool. A caller always says so, and the policy matches
/// every kind, so a new one does not compile until its rule is written (SIGO-1338).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConversationKind {
    /// The conversation of the owner with the Bot, its Routines included.
    Owner,
}

pub(crate) struct PolicyInput<'a> {
    pub conversation: ConversationKind,
    pub bot_id: &'a str,
    pub connection: &'a ConnectionView,
    /// Name of the connector in Sigo's or the owner's words. The account in the connection's own
    /// name is outside text.
    pub service: &'a str,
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

/// What the Bot and the owner read about a sign-in that the service ended.
pub(crate) fn sign_in_expired(service: &str) -> String {
    format!("The sign-in to {service} expired. Reconnect it in Connectors.")
}

/// Refuses a call that no tool of the connection may answer: its sign-in is gone, or this Bot has no
/// grant. Checked before the service is contacted. A `changed` server passes: the live list then
/// tells whether it is back to what the owner reviewed.
pub(crate) fn refuse_connection(
    connection: &ConnectionView,
    service: &str,
    grant: Option<&ConnectionGrant>,
) -> Option<(&'static str, String)> {
    if connection.status == "reauth_required" {
        return Some(("connection_reauth_required", sign_in_expired(service)));
    }
    if connection.status == "unreviewed" {
        return Some((
            "connection_not_active",
            format!("The owner has not reviewed the tools of {service} yet, in Connectors."),
        ));
    }
    if !matches!(connection.status.as_str(), "active" | "changed") {
        return Some((
            "connection_not_active",
            format!("{service} is {}.", connection.status),
        ));
    }
    grant.is_none_or(|grant| grant.level == "off").then(|| {
        (
            "grant_off",
            format!("This Bot does not have access to {service}."),
        )
    })
}

/// Decides one tool call from the kind of conversation, the connection's status, the Bot's grant, the
/// effect of the tool, and whether the turn holds outside text.
pub(crate) fn evaluate_connector_tool_access(input: &PolicyInput<'_>) -> PolicyDecision {
    match input.conversation {
        ConversationKind::Owner => evaluate_for_owner(input),
    }
}

fn evaluate_for_owner(input: &PolicyInput<'_>) -> PolicyDecision {
    if let Some((code, reason)) = refuse_connection(input.connection, input.service, input.grant) {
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
                input.service, input.tool_name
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
