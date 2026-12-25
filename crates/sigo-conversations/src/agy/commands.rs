//! The commands and skills of Antigravity: a table of its own ones, and the skills it finds in its folders (ADR-0099).

use std::collections::HashSet;

use sigo_protocol::chat::v1::{ChatCommand, ChatCommandKind, ChatCommandSource};

use super::skills::skills;
use crate::adapter::{AdapterPaths, TerminalFacts};
use crate::commands::{Listed, built_in, entry, without_doubles};
use crate::query::Queries;

/// The commands of its `/` menu (1.6.1).
const COMMANDS: &[(&str, &str)] = &[
    ("agents", "Inspect subagents and list custom agents"),
    ("artifact", "View and review artifacts"),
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
    ("permissions", "Manage tool permissions"),
    ("plugin", "Manage plugins"),
    ("projects", "Create and edit projects"),
    ("record", "Dictate a message with the microphone"),
    ("remote-control", "Turn on remote control for this session"),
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

/// Its commands that only answer with an error when nothing follows them.
const TAKE_WORDS: &[(&str, &str, &str)] = &[
    ("add-dir", "Add a directory to the workspace", "<directory>"),
    (
        "btw",
        "Ask a side question without interrupting the task",
        "<question>",
    ),
    ("open", "Open a file", "<file>"),
    ("rename", "Rename this conversation", "<name>"),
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

/// Other names of its commands. They are no entries, but a skill with such a name is not in its menu either.
const ALIASES: &[&str] = &[
    "branch", "new", "quit", "quota", "settings", "switch", "undo",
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

#[expect(clippy::unnecessary_wraps, reason = "every agent has the same lister")]
pub(super) fn list(terminal: &TerminalFacts, paths: &AdapterPaths, _: &Queries) -> Listed {
    use ChatCommandKind::{Command, Skill};
    use ChatCommandSource::{Builtin, System};
    let mut list = built_in(COMMANDS);
    list.extend(TAKE_WORDS.iter().filter_map(|(name, description, hint)| {
        entry(format!("/{name}"), description, hint, Command, Builtin)
    }));
    let prompt = |source| {
        move |(name, description): &(&str, &str)| {
            entry(format!("/{name}"), description, "", Skill, source)
        }
    };
    list.extend(PROMPTS.iter().filter_map(prompt(Builtin)));

    let mut taken: HashSet<String> = list
        .iter()
        .map(|command: &ChatCommand| command.name.clone())
        .chain(ALIASES.iter().map(|name| format!("/{name}")))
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
