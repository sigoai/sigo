//! The `/` list of Pi: a table of its own commands, and what its report says that extensions, prompts and skills add
//! (ADR-0099).

use serde_json::Value;

use super::read_report;
use crate::adapter::{AdapterPaths, TerminalFacts};
use crate::chat::{ChatCommandKind, ChatCommandSource};
use crate::commands::{Listed, built_in, entry, without_doubles};
use crate::query::Queries;

/// The commands of its `/` menu (1.5.2).
const COMMANDS: &[(&str, &str)] = &[
    ("bug", "Report a bug to the Pi developers"),
    ("changelog", "Show what is new"),
    ("clone", "Go on in a copy of this conversation"),
    ("compact", "Summarize the conversation to free up context"),
    ("copy", "Copy the last answer"),
    ("export", "Save the conversation as a file"),
    (
        "fork",
        "Go on from an earlier message in a new conversation",
    ),
    ("hotkeys", "Show all shortcuts"),
    ("import", "Open a conversation from a file"),
    ("login", "Log in to a provider"),
    ("logout", "Log out of a provider"),
    ("model", "Choose the model"),
    ("name", "Name this conversation"),
    ("new", "Start a new conversation"),
    ("quit", "Quit Pi"),
    (
        "reload",
        "Read extensions, skills, prompts and settings again",
    ),
    ("resume", "Open another conversation"),
    (
        "scoped-models",
        "Choose the models that Ctrl+P goes through",
    ),
    ("session", "Show facts about this conversation"),
    ("settings", "Open the settings"),
    ("share", "Share the conversation with a link"),
    ("thinking", "Choose how much the model thinks"),
    ("tree", "Go to another place in the conversation"),
    ("trust", "Save whether you trust this project"),
];

const HINTS: &[(&str, &str)] = &[
    ("bug", "<description>"),
    ("compact", "[instructions]"),
    ("export", "[path]"),
    ("import", "<path>"),
    ("login", "[provider]"),
    ("model", "[provider/model]"),
    ("name", "<name>"),
    ("thinking", "[level]"),
];

#[expect(clippy::unnecessary_wraps, reason = "every agent has the same lister")]
pub(super) fn list(terminal: &TerminalFacts, paths: &AdapterPaths, _: &Queries) -> Listed {
    let mut list = built_in(COMMANDS, HINTS);
    let report = read_report(terminal, paths).unwrap_or_default();
    let added = report.get("commands").and_then(Value::as_array);
    for command in added.into_iter().flatten() {
        let text = |key: &str| command.get(key).and_then(Value::as_str).unwrap_or_default();
        let (kind, source) = match text("source") {
            "skill" => (ChatCommandKind::Skill, ChatCommandSource::Personal),
            "prompt" => (ChatCommandKind::Command, ChatCommandSource::Personal),
            _ => (ChatCommandKind::Command, ChatCommandSource::Plugin),
        };
        let name = format!("/{}", text("name"));
        list.extend(entry(name, text("description"), "", kind, source));
    }
    Ok(without_doubles(list))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::assert_all_in;

    #[test]
    fn every_hint_belongs_to_a_command() {
        assert_all_in(HINTS.iter().map(|(name, _)| *name), COMMANDS);
    }
}
