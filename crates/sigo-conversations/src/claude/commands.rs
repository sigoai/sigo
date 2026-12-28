//! The commands and skills of Claude Code, as it reports them itself (ADR-0099).

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::chat::{ChatCommand, ChatCommandKind, ChatCommandSource};
use serde_json::Value;

use crate::adapter::{AdapterPaths, TerminalFacts};
use crate::commands::{Listed, also_named, built_in, entry, levels, without_doubles};
use crate::query::{self, ANSWERS_WITHIN, Queries, QueryFailed};

/// Commands of its interface that its report leaves out (2.1.358). What it reports wins.
const NOT_REPORTED: &[(&str, &str)] = &[
    ("resume", "Resume a previous session"),
    ("rewind", "Restore earlier code, conversation, or both"),
    (
        "status",
        "Show version, account, model, MCP servers and setup warnings",
    ),
    ("permissions", "Manage allow and deny tool permission rules"),
    ("memory", "Edit CLAUDE.md files and memory settings"),
    ("hooks", "View hook configurations for tool events"),
    ("help", "Show help and available commands"),
    ("exit", "Exit Claude Code"),
];

/// Reported, but of no use to a person in Chat: its own plumbing, and names that were removed or renamed.
const HIDDEN: &[&str] = &[
    "__remote-workflow",
    "workflow-launch-exec",
    "heapdump",
    "agents",
    "extra-usage",
];

const ASK: &str = "{\"type\":\"control_request\",\"request_id\":\"sigo\",\"request\":{\"subtype\":\"initialize\"}}\n";

/// Asks a process of its own. It runs no hook, connects to no MCP server, calls no model and saves no session.
pub(super) fn list(terminal: &TerminalFacts, paths: &AdapterPaths, queries: &Queries) -> Listed {
    let program = queries
        .find_program(terminal, &["claude"])
        .ok_or(QueryFailed::DidNotStart)?;
    let mut command = query::command(&program, &terminal.cwd);
    command
        .args(["-p", "--verbose", "--no-session-persistence"])
        .args(["--input-format", "stream-json"])
        .args(["--output-format", "stream-json"])
        .arg("--strict-mcp-config")
        .args(["--settings", r#"{"disableAllHooks":true}"#])
        .env("DISABLE_AUTOUPDATER", "1");
    use_home(&mut command, paths);
    let reported = queries
        .ask(command, ASK, ANSWERS_WITHIN, answer)?
        .ok_or(QueryFailed::NoAnswer)?;
    let mut list = reported.commands;
    list.extend(
        built_in(NOT_REPORTED, &[])
            .into_iter()
            .filter(|command| !reported.names.contains(&command.name)),
    );
    Ok(without_doubles(list))
}

pub(super) fn places(folder: &Path, paths: &AdapterPaths) -> Vec<PathBuf> {
    let of_a_level = [
        ".claude/skills",
        ".claude/commands",
        ".claude/settings.json",
        ".claude/settings.local.json",
    ];
    let of_the_person = [
        "skills",
        "commands",
        "settings.json",
        "plugins/installed_plugins.json",
    ];
    levels(folder)
        .flat_map(|level| of_a_level.map(|place| level.join(place)))
        .chain(of_the_person.map(|place| paths.claude_home.join(place)))
        .collect()
}

/// Set only when it is not the default, because Claude Code keeps another sign-in for each value. A relative one would
/// be a folder in the project.
fn use_home(command: &mut Command, paths: &AdapterPaths) {
    let default = std::env::var_os("HOME").map(|home| Path::new(&home).join(".claude"));
    if paths.claude_home.is_absolute() && default.as_ref() != Some(&paths.claude_home) {
        command.env("CLAUDE_CONFIG_DIR", &paths.claude_home);
    }
}

struct Reported {
    commands: Vec<ChatCommand>,
    /// All it answers to, also other names of a command and hidden ones.
    names: HashSet<String>,
}

/// None while `line` is not the answer; none inside when the answer has no list. The rest of the answer has the
/// person's account in it and goes nowhere.
#[expect(
    clippy::option_option,
    reason = "no answer yet and an answer without a list are not the same"
)]
fn answer(line: &str) -> Option<Option<Reported>> {
    let line: Value = serde_json::from_str(line).ok()?;
    if line.get("type")?.as_str()? != "control_response" {
        return None;
    }
    let Some(reported) = line
        .pointer("/response/response/commands")
        .and_then(Value::as_array)
    else {
        return Some(None);
    };
    let names = reported
        .iter()
        .flat_map(|command| {
            let aliases = command.get("aliases").and_then(Value::as_array);
            command
                .get("name")
                .into_iter()
                .chain(aliases.into_iter().flatten())
        })
        .filter_map(|name| Some(format!("/{}", name.as_str()?)))
        .collect();
    Some(Some(Reported {
        commands: reported.iter().filter_map(command).collect(),
        names,
    }))
}

/// Commands that also run alone, though their hint does not say so (2.1.358).
const RUN_ALONE: &[&str] = &["compact", "config", "effort", "model"];

/// What it can do without stands in brackets (`ChatCommand.hint`).
fn hint(name: &str, reported: &str) -> String {
    if reported.is_empty() || !RUN_ALONE.contains(&name) || reported.starts_with('[') {
        return reported.to_owned();
    }
    let words = reported
        .strip_prefix('<')
        .and_then(|words| words.strip_suffix('>'))
        .unwrap_or(reported);
    format!("[{words}]")
}

fn command(reported: &Value) -> Option<ChatCommand> {
    let text = |key: &str| {
        reported
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
    };
    let name = text("name").trim_start_matches('/');
    if name.is_empty() || HIDDEN.contains(&name) {
        return None;
    }
    let its_own = reported.get("builtin").and_then(Value::as_bool) == Some(true);
    let plugin = name.split_once(':').map(|(plugin, _)| plugin);
    let source = match text("source") {
        _ if its_own => ChatCommandSource::Builtin,
        "project" => ChatCommandSource::Project,
        "" if plugin.is_some() => ChatCommandSource::Plugin,
        // `user`, `synced` from the person's account, a `workflow` that is not its own, and what is new.
        _ => ChatCommandSource::Personal,
    };
    // Some of its own commands are prompts for the model, which take words like a skill. Those have a second description
    // for people, or are a workflow.
    let for_people = text("menuDescription");
    let kind = if its_own && for_people.is_empty() && text("source").is_empty() {
        ChatCommandKind::Command
    } else {
        ChatCommandKind::Skill
    };
    // The source stands beside the name, so it is not said twice.
    let described = if for_people.is_empty() {
        let whole = text("description");
        let whole = whole
            .strip_suffix(text("descriptionEnding"))
            .unwrap_or(whole);
        plugin
            .and_then(|plugin| whole.strip_prefix(&format!("({plugin}) ")))
            .unwrap_or(whole)
    } else {
        for_people
    };
    let mut command = entry(
        format!("/{name}"),
        described,
        &hint(name, text("argumentHint")),
        kind,
        source,
    )?;
    let aliases = reported.get("aliases").and_then(Value::as_array);
    also_named(
        &mut command,
        aliases.into_iter().flatten().filter_map(Value::as_str),
    );
    Some(command)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_home_that_is_not_absolute_is_not_passed_on() {
        for (home, passed) in [(".claude", false), ("/somewhere/claude", true)] {
            let paths = AdapterPaths {
                claude_home: home.into(),
                codex_home: home.into(),
                agy_home: PathBuf::new(),
                opencode_data: PathBuf::new(),
                opencode_config: PathBuf::new(),
                reports: PathBuf::new(),
            };
            let mut command = Command::new("claude");
            use_home(&mut command, &paths);
            let named = command
                .get_envs()
                .any(|(name, _)| name == "CLAUDE_CONFIG_DIR");
            assert_eq!(named, passed, "{home}");
        }
    }
}
