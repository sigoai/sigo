//! The `/` list of `OpenCode`: a table of its own commands, and the ones that the person or the project adds as files
//! (ADR-0099).

use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::adapter::{AdapterPaths, TerminalFacts};
use crate::agy::skills::front_matter_of;
use crate::chat::{ChatCommandKind, ChatCommandSource};
use crate::commands::{Listed, built_in, entry, levels, without_doubles};
use crate::query::Queries;

/// The commands of its `/` menu (2.5.1).
const COMMANDS: &[(&str, &str)] = &[
    ("agents", "Switch agent"),
    ("automation", "Create and manage automations"),
    (
        "btw",
        "Ask a side question that does not join the conversation",
    ),
    ("cd", "Change the working directory"),
    ("clear", "Clear the session"),
    ("compact", "Summarize the conversation to free up context"),
    ("connect", "Connect an integration"),
    ("copy", "Copy the last answer"),
    ("debug", "View debug info"),
    ("diff", "View the changes"),
    ("editor", "Open the editor"),
    ("exit", "Exit OpenCode"),
    ("export", "Export the conversation"),
    ("fork", "Go on in a copy of this session"),
    ("goal", "Work until an objective is met"),
    ("help", "Show help"),
    ("highlights", "Show what is new"),
    ("init", "Set up AGENTS.md"),
    ("mcps", "View MCP servers"),
    ("models", "Switch model"),
    ("new", "Start a new session"),
    ("open", "Open a session or project"),
    ("pair", "Pair a device"),
    ("plugins", "View plugins"),
    ("reload", "Read the configuration again"),
    ("rename", "Rename this session"),
    ("review", "Review changes, uncommitted ones by default"),
    ("sessions", "Switch session"),
    ("settings", "Open the settings"),
    ("skills", "Choose a skill"),
    ("stats", "Show usage statistics"),
    ("status", "Show the status"),
    ("terminal", "Open a terminal"),
    ("themes", "Switch theme"),
    ("timeline", "Go to a message"),
    ("undo", "Take back the last message"),
    ("update", "Update OpenCode"),
];

const HINTS: &[(&str, &str)] = &[
    ("automation", "<what to do>"),
    ("btw", "<question>"),
    ("goal", "<objective>"),
    ("review", "[commit|branch|pr]"),
];

const FOLDERS: [&str; 2] = ["command", "commands"];

#[expect(clippy::unnecessary_wraps, reason = "every agent has the same lister")]
pub(super) fn list(terminal: &TerminalFacts, paths: &AdapterPaths, _: &Queries) -> Listed {
    let mut list = Vec::new();
    let added = of_the_project(&terminal.cwd)
        .map(|folder| (folder, ChatCommandSource::Project))
        .chain(of_the_person(paths).map(|folder| (folder, ChatCommandSource::Personal)));
    // shortcut: commands in subfolders and in `opencode.json` are left out, read them when somebody misses theirs.
    for (folder, source) in added {
        let files = std::fs::read_dir(folder).into_iter().flatten().flatten();
        let mut files: Vec<PathBuf> = files.map(|file| file.path()).collect();
        files.sort();
        for file in files {
            let Some(name) = file
                .extension()
                .filter(|end| *end == "md")
                .and_then(|_| file.file_stem()?.to_str())
            else {
                continue;
            };
            let about = front_matter_of(&file).unwrap_or_default();
            let about = about.get("description").and_then(Value::as_str);
            let kind = ChatCommandKind::Command;
            list.extend(entry(
                format!("/{name}"),
                about.unwrap_or_default(),
                "",
                kind,
                source,
            ));
        }
    }
    list.extend(built_in(COMMANDS, HINTS));
    Ok(without_doubles(list))
}

fn of_the_project(folder: &Path) -> impl Iterator<Item = PathBuf> {
    levels(folder).flat_map(|level| FOLDERS.map(|name| level.join(".opencode").join(name)))
}

fn of_the_person(paths: &AdapterPaths) -> impl Iterator<Item = PathBuf> {
    FOLDERS
        .map(|name| paths.opencode_config.join(name))
        .into_iter()
}

pub(super) fn places(folder: &Path, paths: &AdapterPaths) -> Vec<PathBuf> {
    of_the_project(folder).chain(of_the_person(paths)).collect()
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
