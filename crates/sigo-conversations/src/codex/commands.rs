//! The commands and skills of Codex. Transitional: SIGO-1306 replaces the scan of its folders by what Codex reports.

use std::fs;
use std::path::{Path, PathBuf};

use sigo_protocol::chat::v1::{ChatCommand, ChatCommandKind, ChatCommandSource};

use crate::adapter::{AdapterPaths, TerminalFacts};
use crate::commands::{Listed, built_in, without_doubles};
use crate::query::Queries;
use crate::skill_files::{markdown_entry, read_head, skills_in};

const MAX_FILES: usize = 400;

const BUILT_IN: &[(&str, &str)] = &[
    ("model", "Choose the model and how long it thinks"),
    ("status", "Show the session's settings and token usage"),
    ("permissions", "Choose what Codex may do"),
    ("diff", "Show the git diff, with untracked files"),
    ("skills", "Choose a skill"),
    ("resume", "Resume a saved chat"),
    ("mcp", "List MCP tools"),
    ("fast", "Twice the speed, for more usage"),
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

#[expect(clippy::unnecessary_wraps, reason = "every agent has the same lister")]
pub(super) fn list(terminal: &TerminalFacts, paths: &AdapterPaths, _: &Queries) -> Listed {
    let mut list = built_in(BUILT_IN);
    for (folder, source) in [
        (terminal.cwd.join(".codex"), ChatCommandSource::Project),
        (terminal.cwd.join(".agents"), ChatCommandSource::Project),
        (paths.codex_home.clone(), ChatCommandSource::Personal),
    ] {
        list.extend(command_files(&folder.join("commands"), source));
        list.extend(skills_in(&folder.join("skills"), '$', source));
    }
    Ok(without_doubles(list))
}

fn collect_md_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_FILES {
            break;
        }
        let path = entry.path();
        if path.is_dir() {
            collect_md_files(&path, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some("md") {
            out.push(path);
        }
    }
}

fn command_files(folder: &Path, source: ChatCommandSource) -> Vec<ChatCommand> {
    let mut paths = Vec::new();
    collect_md_files(folder, &mut paths);
    paths
        .iter()
        .filter_map(|path| {
            let name = format!("/{}", path.file_stem()?.to_str()?);
            markdown_entry(&name, &read_head(path)?, ChatCommandKind::Command, source)
        })
        .collect()
}
