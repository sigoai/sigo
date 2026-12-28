//! The commands and skills of Codex: its skills as it reports them itself (ADR-0099), its commands from a table.

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::chat::{ChatCommand, ChatCommandKind, ChatCommandSource};
use serde_json::{Value, json};

use crate::adapter::{AdapterPaths, TerminalFacts};
use crate::commands::{Listed, built_in, entry, levels, without_doubles};
use crate::query::{self, ANSWERS_WITHIN, Queries, QueryFailed};

/// The commands of its interface (0.179.0). It reports none of them, and it has no commands of the person's own.
const BUILT_IN: &[(&str, &str)] = &[
    ("model", "Choose the model and how long it thinks"),
    ("status", "Show the session's settings and token usage"),
    ("permissions", "Choose what Codex may do"),
    ("diff", "Show the git diff, with untracked files"),
    ("skills", "Choose a skill"),
    ("resume", "Resume a saved chat"),
    ("mcp", "List MCP tools"),
    ("fast", "Faster answers, for more usage"),
    ("presets", "Run or save prompts and commands"),
    ("ide", "Include the open files and selection of your editor"),
    ("keymap", "Change the shortcuts"),
    ("vim", "Vim mode in the message field"),
    ("experimental", "Experimental features"),
    ("approve", "Try a denied action once more"),
    ("memories", "Set up memories"),
    ("import", "Import settings and chats from Claude Code"),
    ("hooks", "Manage hooks"),
    ("review", "Review the current changes"),
    ("rename", "Rename this chat"),
    ("new", "Start a new chat"),
    ("clear", "Clear the terminal and start a new chat"),
    ("archive", "Archive this chat"),
    ("delete", "Delete this chat for good"),
    ("fork", "Fork this chat"),
    ("worktree", "Go on in a new worktree"),
    ("app", "Go on in the Codex app"),
    ("init", "Write an AGENTS.md for Codex"),
    ("compact", "Summarize the conversation to free up context"),
    ("config", "Open settings"),
    ("recap", "Summarize the conversation now"),
    ("plan", "Switch to Plan mode"),
    ("voice", "Start or stop voice"),
    ("goal", "Work towards a goal for a long time"),
    ("persistent", "Turn on persistent mode"),
    ("agents", "Open the agents"),
    ("subagents", "Switch between the subagents of this chat"),
    ("side", "Start a side conversation"),
    ("copy", "Copy the last response"),
    ("export", "Export the conversation as Markdown"),
    ("raw", "Raw scrollback"),
    ("tui", "Choose the interface for the next start"),
    ("mention", "Mention a file"),
    ("daemon", "Manage the background server"),
    ("rc", "Manage remote control"),
    ("warnings", "Show warnings"),
    ("cd", "Change the working directory"),
    ("pwd", "Show the working directory"),
    ("usage", "Show the account's usage"),
    ("title", "Set up the terminal title"),
    ("statusline", "Set up the status line"),
    ("theme", "Choose a color theme"),
    ("pets", "Choose or hide the pet"),
    ("plugins", "Browse plugins"),
    ("logout", "Log out of Codex"),
    ("exit", "Exit Codex"),
    ("feedback", "Send logs to the maintainers"),
    ("ps", "List background terminals"),
    ("stop", "Stop all background terminals"),
];

/// What those take that take words, from the usage lines of its interface (0.179.0).
const HINTS: &[(&str, &str)] = &[
    ("model", "[model] [--reasoning=<level>]"),
    ("permissions", "[profile]"),
    ("resume", "[session]"),
    ("mcp", "[verbose|login <name>]"),
    ("ide", "[on|off|status]"),
    ("keymap", "[debug]"),
    ("review", "[instructions]"),
    ("rename", "[name]"),
    ("plan", "[prompt]"),
    ("voice", "[settings|mute|stop]"),
    ("goal", "[<objective>|clear|edit|pause|resume]"),
    ("side", "[prompt]"),
    ("raw", "[on|off]"),
    ("cd", "[directory]"),
    ("usage", "[daily|weekly|cumulative]"),
];

/// The number of the question about skills.
const SKILLS: u64 = 2;

/// Asks a process of its own. It starts no thread, so there is no conversation, no hook, no MCP server and no model.
pub(super) fn list(terminal: &TerminalFacts, paths: &AdapterPaths, queries: &Queries) -> Listed {
    let program = queries
        .find_program(terminal, &["codex"])
        .ok_or(QueryFailed::DidNotStart)?;
    let mut command = query::command(&program, &terminal.cwd);
    command
        .arg("app-server")
        // It updates the person's plugin marketplaces at every start. Ended in the middle, that leaves half a copy.
        .env("GIT_ALLOW_PROTOCOL", "none");
    use_home(&mut command, paths);
    let mut list = queries
        .ask(command, &questions(&terminal.cwd), ANSWERS_WITHIN, answer)?
        .ok_or(QueryFailed::NoAnswer)?;
    list.extend(built_in(BUILT_IN, HINTS));
    Ok(without_doubles(list))
}

pub(super) fn places(folder: &Path, paths: &AdapterPaths) -> Vec<PathBuf> {
    let of_a_level = [".agents/skills", ".codex/skills", ".codex/config.toml"];
    let home = &paths.codex_home;
    // `~/.agents` is the person's, wherever Codex keeps its own files.
    let person = if home.ends_with(".codex") {
        home.parent().map(Path::to_owned)
    } else {
        std::env::var_os("HOME").map(PathBuf::from)
    };
    levels(folder)
        .flat_map(|level| of_a_level.map(|place| level.join(place)))
        .chain(["skills", "config.toml"].map(|place| home.join(place)))
        .chain(person.map(|person| person.join(".agents/skills")))
        .collect()
}

/// Set only when it is not the default: Codex refuses a folder that is named and not there. A relative one would be a
/// folder in the project.
fn use_home(command: &mut Command, paths: &AdapterPaths) {
    let default = std::env::var_os("HOME").map(|home| Path::new(&home).join(".codex"));
    if paths.codex_home.is_absolute() && default.as_ref() != Some(&paths.codex_home) {
        command.env("CODEX_HOME", &paths.codex_home);
    }
}

fn questions(folder: &Path) -> String {
    let sigo = json!({ "name": "sigo", "title": "Sigo", "version": env!("CARGO_PKG_VERSION") });
    let hello = json!({ "id": 1, "method": "initialize", "params": { "clientInfo": sigo } });
    let ready = json!({ "method": "initialized" });
    let cwds = [folder.to_string_lossy()];
    let skills = json!({ "id": SKILLS, "method": "skills/list", "params": { "cwds": cwds } });
    format!("{hello}\n{ready}\n{skills}\n")
}

/// None while `line` is not the answer; none inside when the answer has no list.
#[expect(
    clippy::option_option,
    reason = "no answer yet and an answer without a list are not the same"
)]
fn answer(line: &str) -> Option<Option<Vec<ChatCommand>>> {
    let line: Value = serde_json::from_str(line).ok()?;
    if line.get("id")?.as_u64()? != SKILLS {
        return None;
    }
    let skills = line
        .pointer("/result/data/0/skills")
        .and_then(Value::as_array);
    // The project's come first, so they win over the person's with the same name.
    Some(skills.map(|skills| skills.iter().filter_map(skill).collect()))
}

fn skill(reported: &Value) -> Option<ChatCommand> {
    let text = |path: &str| {
        reported
            .pointer(path)
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
    };
    if reported.get("enabled").and_then(Value::as_bool) == Some(false) {
        return None;
    }
    let source = match text("/scope") {
        // A plugin's skills have the scope `user`.
        _ if text("/pluginId").is_some() => ChatCommandSource::Plugin,
        Some("repo") => ChatCommandSource::Project,
        Some("system") => ChatCommandSource::System,
        _ => ChatCommandSource::Personal,
    };
    // The short ones are for people, the long one tells the model when to use it.
    let description = text("/interface/shortDescription")
        .or_else(|| text("/shortDescription"))
        .or_else(|| text("/description"))
        .unwrap_or_default();
    entry(
        format!("${}", text("/name")?),
        description,
        "",
        ChatCommandKind::Skill,
        source,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::assert_all_in;

    #[test]
    fn a_home_that_is_not_absolute_is_not_passed_on() {
        for (home, passed) in [(".codex", false), ("/somewhere/codex", true)] {
            let paths = AdapterPaths {
                claude_home: home.into(),
                codex_home: home.into(),
                agy_home: PathBuf::new(),
                opencode_data: PathBuf::new(),
                opencode_config: PathBuf::new(),
                reports: PathBuf::new(),
            };
            let mut command = Command::new("codex");
            use_home(&mut command, &paths);
            let named = command.get_envs().any(|(name, _)| name == "CODEX_HOME");
            assert_eq!(named, passed, "{home}");
        }
    }

    #[test]
    fn every_hint_belongs_to_a_command() {
        assert_all_in(HINTS.iter().map(|(name, _)| *name), BUILT_IN);
    }
}
