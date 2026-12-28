//! Connector authorization policy evaluation.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sigo_types::id::{BotId, ConnectionId};

use crate::mcp_manifest::{canonical_json, sha256_hex};

/// Who a Bot is talking with when it calls a tool. A caller always says so, and the policy matches
/// every kind, so a new one does not compile until its rule is written (SIGO-1338).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConversationKind {
    /// The conversation of the owner with the Bot, its Routines included.
    Owner,
    /// An Outside conversation with reading allowed. An approval cannot enlarge it.
    OutsideRead,
}

/// What a Bot may do with a connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum GrantLevel {
    Off,
    Read,
    Write,
}

impl GrantLevel {
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        match raw {
            "off" => Some(Self::Off),
            "read" => Some(Self::Read),
            "write" => Some(Self::Write),
            _ => None,
        }
    }

    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Read => "read",
            Self::Write => "write",
        }
    }
}

/// What a tool may do (ADR-0110).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ToolEffect {
    Read,
    /// A read whose answer may hold a secret. The Bot keeps what it reads, so each call asks.
    SecretRead,
    OwnWrite,
    ExternalSend,
}

impl ToolEffect {
    /// An effect that nobody knows asks every time.
    pub(crate) fn parse(raw: &str) -> Self {
        match raw {
            "read" => Self::Read,
            "secret_read" => Self::SecretRead,
            "own_write" => Self::OwnWrite,
            _ => Self::ExternalSend,
        }
    }

    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::SecretRead => "secret_read",
            Self::OwnWrite => "own_write",
            Self::ExternalSend => "external_send",
        }
    }
}

/// The state of a connection. `Unreviewed` and `Changed` are only of a server that the owner added.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ConnectionStatus {
    Active,
    Unreviewed,
    Changed,
    ReauthRequired,
}

impl ConnectionStatus {
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        match raw {
            "active" => Some(Self::Active),
            "unreviewed" => Some(Self::Unreviewed),
            "changed" => Some(Self::Changed),
            "reauth_required" => Some(Self::ReauthRequired),
            _ => None,
        }
    }
}

pub(crate) struct PolicyInput<'a> {
    pub conversation: ConversationKind,
    pub bot_id: &'a BotId,
    pub connection_id: &'a ConnectionId,
    pub status: ConnectionStatus,
    /// Name of the connector in Sigo's or the owner's words. The connection's own name is outside
    /// text.
    pub service: &'a str,
    pub level: GrantLevel,
    pub tool_name: &'a str,
    pub effect: ToolEffect,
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

/// Whether the owner's approval of a card with this rule covers a tool that may do `effect`.
pub(crate) fn approval_covers(rule: &str, effect: ToolEffect) -> bool {
    match effect {
        ToolEffect::Read => true,
        ToolEffect::SecretRead => rule == "secret_read",
        // Cards from before ADR-0110 say `own_write_approval`.
        ToolEffect::OwnWrite => {
            matches!(
                rule,
                "tainted_write" | "own_write_approval" | "external_send"
            )
        }
        ToolEffect::ExternalSend => rule == "external_send",
    }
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
    status: ConnectionStatus,
    service: &str,
    level: GrantLevel,
) -> Option<(&'static str, String)> {
    match status {
        ConnectionStatus::ReauthRequired => {
            Some(("connection_reauth_required", sign_in_expired(service)))
        }
        ConnectionStatus::Unreviewed => Some((
            "connection_not_active",
            format!("The owner has not reviewed the tools of {service} yet, in Connectors."),
        )),
        ConnectionStatus::Active | ConnectionStatus::Changed => {
            (level == GrantLevel::Off).then(|| {
                (
                    "grant_off",
                    format!("This Bot does not have access to {service}."),
                )
            })
        }
    }
}

/// Decides one tool call from the kind of conversation, the connection's status, the Bot's grant, the
/// effect of the tool, and whether the turn holds outside text.
pub(crate) fn evaluate_connector_tool_access(input: &PolicyInput<'_>) -> PolicyDecision {
    match input.conversation {
        ConversationKind::Owner => evaluate_for_owner(input),
        ConversationKind::OutsideRead if input.effect == ToolEffect::Read => {
            evaluate_for_owner(input)
        }
        ConversationKind::OutsideRead => PolicyDecision::Deny {
            code: "outside_read_only",
            reason: "Only granted reads are available in this conversation.".to_owned(),
        },
    }
}

fn evaluate_for_owner(input: &PolicyInput<'_>) -> PolicyDecision {
    if let Some((code, reason)) = refuse_connection(input.status, input.service, input.level) {
        return PolicyDecision::Deny { code, reason };
    }

    if input.effect == ToolEffect::Read {
        return PolicyDecision::Allow;
    }

    // It changes nothing, so a grant to read is enough to ask for it.
    if input.effect == ToolEffect::SecretRead {
        if input.guardrail_approved {
            return PolicyDecision::Allow;
        }
        return PolicyDecision::ParkForDecision {
            rule_code: "secret_read",
            intent_hash: compute_intent_hash(&json!({
                "gate": "connector_secret_read",
                "botId": input.bot_id,
                "connectionId": input.connection_id,
                "tool": input.tool_name,
                "args": input.args,
            })),
            detail: format!(
                "The answer of {} may hold secrets, such as keys and passwords. If you approve, the Bot reads them and they stay in this conversation.",
                input.service
            ),
        };
    }

    if input.level == GrantLevel::Read {
        return PolicyDecision::Deny {
            code: "grant_read_only",
            reason: format!(
                "This Bot has read-only access to {}; write permission is required for {}.",
                input.service, input.tool_name
            ),
        };
    }

    if input.effect == ToolEffect::OwnWrite {
        if input.guardrail_approved {
            return PolicyDecision::Allow;
        }
        if input.tainted {
            return PolicyDecision::ParkForDecision {
                rule_code: "tainted_write",
                intent_hash: compute_intent_hash(&json!({
                    "gate": "connector_tainted_write",
                    "botId": input.bot_id,
                    "connectionId": input.connection_id,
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
        rule_code: "external_send",
        intent_hash: compute_intent_hash(&json!({
            "gate": "connector_external_send",
            "botId": input.bot_id,
            "connectionId": input.connection_id,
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
