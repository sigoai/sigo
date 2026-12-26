//! The commands and skills of Antigravity: a table of its own ones, and the skills it finds in its folders (ADR-0099).

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use sigo_protocol::chat::v1::{ChatCommand, ChatCommandKind, ChatCommandSource};

use super::skills::{self, skills};
use crate::adapter::{AdapterPaths, TerminalFacts};
use crate::commands::{Listed, also_named, built_in, entry, without_doubles};
use crate::query::Queries;

/// The commands of its `/` menu (1.6.1).
const COMMANDS: &[(&str, &str)] = &[
    ("add-dir", "Add a directory to the workspace"),
    ("agents", "Inspect subagents and list custom agents"),
    ("artifact", "View and review artifacts"),
    ("btw", "Ask a side question without interrupting the task"),
    ("changelog", "Show release notes and changes"),
    ("clear", "Clear the conversation and start a new one"),
    (
        "compact",
        "Summarize the conversation now to free up context",
    ),
    ("config", "Open settings"),
    ("context", "Show how much of the context is used"),
    ("copy", "Copy the last response"),
    ("credits", "Show remaining G1 credits and purchase link"),
    (
        "detach",
        "Detach from the shared CLI server and leave its sessions running",
    ),
    ("diff", "View uncommitted changes and changes of each turn"),
    ("effort", "Set the reasoning effort"),
    ("exit", "Exit Antigravity"),
    ("feedback", "Send feedback about the agent"),
    ("fork", "Go on in a copy of this conversation"),
    ("help", "Show commands and shortcuts"),
    ("hooks", "Manage hooks for tool events"),
    ("keybindings", "Set your own shortcuts"),
    ("logout", "Log out"),
    ("mcp", "Manage MCP servers"),
    ("model", "Set the model"),
    ("open", "Open a file"),
    ("permissions", "Manage tool permissions"),
    ("plugin", "Manage plugins"),
    ("projects", "Create and edit projects"),
    ("record", "Dictate a message with the microphone"),
    ("remote-control", "Turn on remote control for this session"),
    ("rename", "Rename this conversation"),
    ("resume", "Browse and resume past conversations"),
    ("rewind", "Go back to an earlier message"),
    ("skills", "List the skills"),
    ("statusline", "Turn the status line on or off"),
    ("tasks", "View background tasks"),
    ("theme", "Choose a color scheme"),
    ("thinking", "Show or hide the model's full thinking"),
    ("title", "Turn the custom window title on or off"),
    ("upgrade", "Show your plan and the page to upgrade it"),
    ("usage", "Show how much of the plan is used"),
    ("voice", "Talk with the agent by voice"),
];

/// What those take that take words, from its own usage lines and release notes (1.6.4).
const HINTS: &[(&str, &str)] = &[
    ("add-dir", "<directory>"),
    ("btw", "<question>"),
    ("compact", "[message]"),
    ("copy", "[n|btw]"),
    ("effort", "[level]"),
    ("fork", "[project]"),
    ("model", "[model] [prompt]"),
    ("open", "<file>"),
    ("plugin", "[list|install|uninstall|enable|disable]"),
    ("remote-control", "[on|off|pair|status|unpair <number>]"),
    ("rename", "<name>"),
    ("resume", "[id]"),
    ("skills", "[reload]"),
    ("statusline", "[<command>|on|off|delete]"),
    ("theme", "[scheme]"),
    ("thinking", "[on|off]"),
    ("title", "[on|off]"),
    ("voice", "[speaker|speed|volume|duplex]"),
];

/// Its commands that are prompts for the model, so words follow them as they follow a skill.
const PROMPTS: &[(&str, &str)] = &[
    ("browser", "Invoke a browser agent for web tasks"),
    ("goal", "Work until a goal is completely finished"),
    ("grill-me", "Interview me to align on a plan"),
    (
        "learn",
        "Keep what worked or was corrected as a skill or a rule",
    ),
    ("plan", "Plan carefully before doing a task"),
    ("schedule", "Run a task later or again and again"),
];

/// Other names of its commands, and what they are names of. They are no entries, and a skill with such a name is not in
/// its menu either.
const ALIASES: &[(&str, &str)] = &[
    ("branch", "fork"),
    ("new", "clear"),
    ("quit", "exit"),
    ("quota", "usage"),
    ("settings", "config"),
    ("switch", "resume"),
    ("undo", "rewind"),
];

/// The skills it ships with that are in its menu. Its folder of them has more, and a skill of the person or of the
/// project with the same name wins.
const SHIPPED_SKILLS: &[(&str, &str)] = &[
    (
        "agy-customizations",
        "How to make skills, rules, plugins, hooks and MCP servers for Antigravity",
    ),
    (
        "antigravity-guide",
        "Questions about Antigravity: features, models, plans and quotas",
    ),
    (
        "run-workflow",
        "Write and run a script that directs many agents",
    ),
    (
        "swarm",
        "Several agents work on one task at the same time; uses a lot of quota",
    ),
];

pub(super) fn places(folder: &Path, paths: &AdapterPaths) -> Vec<PathBuf> {
    skills::places(folder, &paths.agy_home)
}

#[expect(clippy::unnecessary_wraps, reason = "every agent has the same lister")]
pub(super) fn list(terminal: &TerminalFacts, paths: &AdapterPaths, _: &Queries) -> Listed {
    use ChatCommandKind::Skill;
    use ChatCommandSource::{Builtin, System};
    let mut list = built_in(COMMANDS, HINTS);
    for command in &mut list {
        let name = command.name.trim_start_matches('/').to_owned();
        let others = ALIASES.iter().filter(|(_, of)| *of == name);
        also_named(command, others.map(|(alias, _)| *alias));
    }
    let prompt = |source| {
        move |(name, description): &(&str, &str)| {
            entry(format!("/{name}"), description, "", Skill, source)
        }
    };
    list.extend(PROMPTS.iter().filter_map(prompt(Builtin)));

    let mut taken: HashSet<String> = list
        .iter()
        .map(|command: &ChatCommand| command.name.clone())
        .chain(ALIASES.iter().map(|(name, _)| format!("/{name}")))
        .collect();
    for skill in skills(&terminal.cwd, &paths.agy_home) {
        let name = format!("/{}", skill.name);
        // A hidden skill still takes its name from those that come after it.
        if taken.insert(name.clone()) && !skill.hidden {
            list.extend(entry(
                name,
                &skill.description,
                &skill.hint,
                Skill,
                skill.source,
            ));
        }
    }
    list.extend(
        SHIPPED_SKILLS
            .iter()
            .filter(|(name, _)| !taken.contains(&format!("/{name}")))
            .filter_map(prompt(System)),
    );
    Ok(without_doubles(list))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::assert_all_in;

    #[test]
    fn every_hint_and_every_other_name_belongs_to_a_command() {
        assert_all_in(HINTS.iter().map(|(name, _)| *name), COMMANDS);
        assert_all_in(ALIASES.iter().map(|(_, name)| *name), COMMANDS);
    }
}
