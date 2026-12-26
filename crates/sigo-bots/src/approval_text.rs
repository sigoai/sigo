//! What a guardrail card shows of the action that approving it runs.
//!
//! Every argument the approval binds is a field with its complete value. Clients that read
//! `fields` cut long values themselves, offer the whole text, and send `fullTextOpened` with the
//! approval. Older clients only show `actionCommand`; when the text does not fit there, it says so
//! and the Host daemon refuses their approval.
use sigo_types::id::ConnectionId;

use serde_json::{Map, Value, json};
use sigo_types::reveal::{has_hidden_characters, reveal_hidden_characters};
use thiserror::Error;

use crate::tasks::RunPermission;

/// Clients reject a whole Bot when `actionCommand` is longer, counted in UTF-16 units.
const MAX_ACTION_COMMAND_UNITS: usize = 2000;
const CUT_MARKER: &str = "\n[Cut here. Update Sigo on this device to read all of it and approve.]";
/// More than this cannot be sent to every device with the rest of the Bot.
const MAX_TOTAL_BYTES: usize = 128 * 1024;
const MAX_LABEL_CHARS: usize = 60;
const MAX_FIELDS: usize = 40;
const SIGO_LABELS: &[&str] = &[
    "Tool",
    "Connection",
    "Arguments",
    "Network access",
    "Working directory",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
#[error(
    "This needs the user's approval, but its arguments are too long to show them. Nothing ran. Shorten the arguments and try again."
)]
pub(crate) struct ApprovalTextTooLong;

#[derive(Debug, Clone, PartialEq, Eq)]
struct Field {
    label: String,
    value: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ApprovalText {
    fields: Vec<Field>,
}

impl ApprovalText {
    /// The arguments of one tool call, the ones that decide what it does first.
    pub(crate) fn for_call(
        tool_name: &str,
        connection_id: Option<&ConnectionId>,
        args: &Value,
    ) -> Result<Self, ApprovalTextTooLong> {
        let first = connection_id.map(|id| field("Connection", id.as_str()));
        Self::of_arguments(tool_name, known_arguments(tool_name), first, args).fitting()
    }

    /// The tool call that a coding agent asks permission for.
    pub(crate) fn for_permission(permission: &RunPermission) -> Result<Self, ApprovalTextTooLong> {
        let RunPermission { tool, cwd, input } = permission;
        let mut input = input.clone();
        let network = permission.network_target().map(|target| {
            input.remove("description");
            field("Network access", target)
        });
        let known: &[(&str, &str)] = match tool.as_str() {
            "Bash" => &[
                ("command", "Command"),
                ("description", "Description by the agent"),
            ],
            "apply_patch" => &[("command", "Patch")],
            _ => &[],
        };
        let mut text = Self::of_arguments(tool, known, network, &Value::Object(input));
        if let Some(cwd) = cwd {
            text.fields.push(field("Working directory", cwd));
        }
        text.fitting()
    }

    fn of_arguments(
        tool_name: &str,
        known: &[(&str, &str)],
        first: Option<Field>,
        args: &Value,
    ) -> Self {
        let mut fields = Vec::new();
        if known.is_empty() {
            fields.push(field("Tool", tool_name));
        }
        fields.extend(first);
        let empty = Map::new();
        let arguments = args.as_object().unwrap_or(&empty);
        for (key, label) in known {
            if let Some(value) = arguments.get(*key) {
                fields.push(field(label, &value_text(value)));
            }
        }
        let rest: Vec<(&String, &Value)> = arguments
            .iter()
            .filter(|(key, _)| known.iter().all(|(name, _)| name != key))
            .collect();
        let labels_fit = rest.len() + fields.len() <= MAX_FIELDS
            && rest.iter().all(|(key, _)| {
                !key.trim().is_empty()
                    && key.chars().count() <= MAX_LABEL_CHARS
                    && !key.contains('\n')
                    && !has_hidden_characters(key)
                    // The model chose this name, so it cannot repeat one of Sigo's labels.
                    && !SIGO_LABELS.contains(&key.as_str())
                    && known.iter().all(|(_, label)| label != key)
            });
        if !args.is_object() && !args.is_null() {
            fields.push(field("Arguments", &value_text(args)));
        } else if labels_fit {
            fields.extend(
                rest.into_iter()
                    .map(|(key, value)| field(key, &value_text(value))),
            );
        } else {
            let rest: Map<String, Value> = rest
                .into_iter()
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect();
            fields.push(field("Arguments", &value_text(&Value::Object(rest))));
        }
        if fields.is_empty() {
            fields.push(field("Tool", tool_name));
        }
        Self { fields }
    }

    /// A question of a coding agent, and the option that approving picks.
    pub(crate) fn for_question(question: &str, answer: &str) -> Result<Self, ApprovalTextTooLong> {
        Self {
            fields: vec![
                field("Question", question),
                field("Approve answers", answer),
            ],
        }
        .fitting()
    }

    pub(crate) fn for_time_limit(limit: &str) -> Self {
        Self {
            fields: vec![field("Time limit", limit)],
        }
    }

    pub(crate) fn followed_by(mut self, other: Self) -> Result<Self, ApprovalTextTooLong> {
        self.fields.extend(other.fields);
        self.fitting()
    }

    /// The whole request of a program that says it in its own words.
    pub(crate) fn for_agent_request(text: &str) -> Result<Self, ApprovalTextTooLong> {
        Self {
            fields: vec![field("Pending action", text)],
        }
        .fitting()
    }

    fn fitting(self) -> Result<Self, ApprovalTextTooLong> {
        let bytes: usize = self
            .fields
            .iter()
            .map(|field| field.label.len() + field.value.len())
            .sum();
        if bytes > MAX_TOTAL_BYTES {
            return Err(ApprovalTextTooLong);
        }
        Ok(self)
    }

    /// Adds the text to a guardrail card payload.
    pub(crate) fn add_to(&self, payload: &mut Value) {
        let (action_command, cut) = self.action_command();
        payload["actionCommand"] = Value::String(action_command);
        payload["fields"] = self
            .fields
            .iter()
            .map(|field| json!({ "label": field.label, "value": field.value }))
            .collect();
        if cut {
            payload["fullTextRequired"] = Value::Bool(true);
        }
    }

    /// All fields as one text, and whether it had to be cut.
    fn action_command(&self) -> (String, bool) {
        let text = match self.fields.as_slice() {
            [only] => only.value.clone(),
            fields => fields
                .iter()
                .map(|field| format!("{}: {}", field.label, field.value))
                .collect::<Vec<_>>()
                .join("\n"),
        };
        if text.encode_utf16().count() <= MAX_ACTION_COMMAND_UNITS {
            return (text, false);
        }
        let mut left = MAX_ACTION_COMMAND_UNITS - CUT_MARKER.encode_utf16().count();
        let mut shown: String = text
            .chars()
            .take_while(|c| {
                let fits = c.len_utf16() <= left;
                left = left.saturating_sub(c.len_utf16());
                fits
            })
            .collect();
        shown.push_str(CUT_MARKER);
        (shown, true)
    }
}

/// Makes a card that only its terminal, or a decline, can settle: the request cannot be shown whole.
pub(crate) fn mark_unreadable(payload: &mut Value) {
    payload["actionCommand"] =
        json!("Sigo cannot show the whole request here. Read it in the terminal, or decline it.");
    payload["fullTextRequired"] = Value::Bool(true);
    if let Some(card) = payload.as_object_mut() {
        card.remove("fields");
    }
}

/// Whether the device that sent `answer` showed everything that the card's approval runs.
pub(crate) fn approval_saw_full_text(payload: &Value, answer: &Value) -> bool {
    payload.get("fullTextRequired").and_then(Value::as_bool) != Some(true)
        || (payload.get("fields").is_some()
            && answer.get("fullTextOpened").and_then(Value::as_bool) == Some(true))
}

pub(crate) const FULL_TEXT_NOT_OPENED: &str =
    "This device did not show the whole request. Update Sigo on it, read all of it, then approve.";

fn field(label: &str, value: &str) -> Field {
    let value = if value.is_empty() {
        "(empty)".to_owned()
    } else {
        reveal_hidden_characters(value).into_owned()
    };
    Field {
        label: label.to_owned(),
        value,
    }
}

/// Arguments of the built-in tools that a card can hold, with their labels.
fn known_arguments(tool_name: &str) -> &'static [(&'static str, &'static str)] {
    match tool_name {
        "bot_create_task" => &[
            ("command", "Command"),
            ("title", "Task title"),
            ("acceptanceCriteria", "Acceptance criteria"),
        ],
        "bot_external_send" => &[
            ("url", "Destination URL"),
            ("payload", "Content to send"),
            ("idempotencyKey", "Request key"),
        ],
        "bot_update_memory" => &[("entry", "New MEMORY.md entry"), ("summary", "Summary")],
        "save_skill" => &[
            ("slug", "Skill"),
            ("name", "Name"),
            ("description", "Description"),
            ("body", "SKILL.md"),
            ("references", "Reference files"),
        ],
        _ => &[],
    }
}

/// Text stays as written, a list of texts takes one line each, anything else is JSON.
fn value_text(value: &Value) -> String {
    if let Value::String(text) = value {
        return text.clone();
    }
    if let Value::Array(items) = value
        && !items.is_empty()
        && let Some(lines) = items
            .iter()
            .map(|item| item.as_str().filter(|line| !line.contains('\n')))
            .collect::<Option<Vec<_>>>()
    {
        return lines.join("\n");
    }
    serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload(tool: &str, args: &Value) -> Value {
        let mut payload = json!({ "title": "Approve" });
        ApprovalText::for_call(tool, None, args)
            .unwrap()
            .add_to(&mut payload);
        payload
    }

    #[test]
    fn every_argument_is_a_complete_field_in_a_fixed_order() {
        let command = format!("make deploy {}", "x".repeat(900));
        let card = payload(
            "bot_create_task",
            &json!({
                "title": "Ship",
                "acceptanceCriteria": ["Builds", "Deploys"],
                "command": command,
                "extra": { "force": true }
            }),
        );
        assert_eq!(
            card["fields"],
            json!([
                { "label": "Command", "value": command },
                { "label": "Task title", "value": "Ship" },
                { "label": "Acceptance criteria", "value": "Builds\nDeploys" },
                { "label": "extra", "value": "{\n  \"force\": true\n}" },
            ])
        );
        assert_eq!(card.get("fullTextRequired"), None);
        assert!(card["actionCommand"].as_str().unwrap().contains(&command));
    }

    #[test]
    fn text_an_older_client_cannot_show_whole_is_marked_and_needs_the_full_text() {
        // Two UTF-16 units each, so the limit falls inside a character.
        let entry = "\u{1f4bb}".repeat(1500);
        let card = payload("bot_update_memory", &json!({ "entry": entry }));
        let shown = card["actionCommand"].as_str().unwrap();
        assert!(shown.encode_utf16().count() <= 2000);
        assert!(
            shown
                .ends_with("[Cut here. Update Sigo on this device to read all of it and approve.]")
        );
        assert_eq!(card["fields"][0]["value"], entry);
        assert_eq!(card["fullTextRequired"], true);

        assert!(!approval_saw_full_text(
            &card,
            &json!({ "decision": "approve" })
        ));
        assert!(approval_saw_full_text(
            &card,
            &json!({ "decision": "approve", "fullTextOpened": true })
        ));
    }

    #[test]
    fn hidden_characters_are_shown_and_names_the_model_chose_cannot_pose_as_labels() {
        let card = payload(
            "bot_external_send",
            &json!({ "url": "https://a.example/\u{202e}moc", "Destination URL": "https://b.example" }),
        );
        assert_eq!(card["fields"][0]["value"], "https://a.example/\\u{202e}moc");
        assert_eq!(card["fields"][1]["label"], "Arguments");
    }

    #[test]
    fn a_call_without_text_still_makes_a_card_that_clients_accept() {
        for args in [json!({}), json!({ "entry": "" }), Value::Null] {
            let card = payload("bot_update_memory", &args);
            assert_ne!(card["actionCommand"], "", "{args}");
            assert_ne!(card["fields"], json!([]), "{args}");
        }
    }

    #[test]
    fn arguments_too_long_to_send_are_refused() {
        let args = json!({ "body": "a".repeat(MAX_TOTAL_BYTES) });
        assert_eq!(
            ApprovalText::for_call("save_skill", None, &args),
            Err(ApprovalTextTooLong)
        );
    }
}
