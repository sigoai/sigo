//! An agent's screen for the Inbox, whose Quick reply presses one key (ADR-0102).

use crate::adapter::adapter;
use crate::look::{Look, look};
use crate::paint::Screen;

/// What an agent's screen waits for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentScreen {
    /// Its message field is open.
    Open,
    /// It asks this, and a number key answers.
    Asks(AgentPrompt),
    /// Anything else. No key is safe without looking.
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentPrompt {
    pub question: String,
    pub command: Option<String>,
    /// Keys and what they choose.
    pub options: Vec<(String, String)>,
    /// What `Esc` does, in the agent's words.
    pub escape: Option<String>,
}

/// Reads the plain text of a screen; none for an agent Sigo does not know.
pub fn read_agent_screen(app: &str, text: &str) -> Option<AgentScreen> {
    let list = match look(&Screen::parse(text), &adapter(app)?.screen) {
        Look::Ready { .. } => return Some(AgentScreen::Open),
        Look::List(list) => list,
        Look::Panel { .. } | Look::Unknown { .. } => return Some(AgentScreen::Other),
    };
    let options: Vec<_> = list
        .rows
        .iter()
        .filter_map(|row| Some((row.number?.to_string(), row.label.clone())))
        .collect();
    if options.len() < 2 || list.rows.iter().any(|row| row.checked.is_some()) {
        return Some(AgentScreen::Other);
    }
    Some(AgentScreen::Asks(AgentPrompt {
        question: list.title,
        command: (!list.command.is_empty()).then_some(list.command),
        options,
        escape: list
            .hints
            .into_iter()
            .find(|hint| hint.key == "esc")
            .map(|hint| crate::phase::capital(&hint.words)),
    }))
}

/// The agent does not say what it waits for, except on its screen.
pub fn asks_silently(app: &str) -> bool {
    adapter(app).is_some_and(|adapter| adapter.asks_silently)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The recorded screens as `terminal.read` gives them: no styles, no cursor.
    fn read(name: &str) -> AgentScreen {
        let raw = include_str!("../tests/fixtures/conversations/screens.json");
        let screens: serde_json::Value = serde_json::from_str(raw).unwrap();
        let app = match &name[..2] {
            "cc" => crate::CLAUDE_CODE_APP,
            "cx" => crate::CODEX_APP,
            _ => crate::ANTIGRAVITY_APP,
        };
        let text = Screen::parse(screens[name].as_str().unwrap())
            .texts()
            .join("\n");
        read_agent_screen(app, &text).unwrap()
    }

    #[test]
    fn a_plain_reading_tells_what_a_key_would_do() {
        for name in [
            "cc-ready",
            "cc-answered",
            "cx-ready",
            "cx-done",
            "ag-ready",
            "ag-question-done",
        ] {
            assert_eq!(read(name), AgentScreen::Open, "{name}");
        }
        for name in [
            "cc-ask1",
            "cc-effort",
            "cc-status",
            "cx-status",
            "ag-question",
        ] {
            assert_eq!(read(name), AgentScreen::Other, "{name}");
        }
        let AgentScreen::Asks(permission) = read("cc-permission") else {
            panic!("it asks for permission");
        };
        assert_eq!(permission.command.as_deref(), Some("touch probe-file.txt"));
        assert_eq!(
            permission.options.first(),
            Some(&("1".to_owned(), "Yes".to_owned()))
        );
        assert_eq!(permission.escape.as_deref(), Some("Cancel"));
        assert_eq!(read_agent_screen("shell", "$ "), None);
    }

    #[test]
    fn antigravity_asks_for_permission_on_its_screen() {
        let text = "Requesting permission for:\n   touch probe.txt\n\nRun this command?\n\
            > 1. Yes, run command\n  2. No, cancel\n\n\
            \u{20} \u{2191}/\u{2193} Navigate \u{b7} tab Amend \u{b7} ctrl+g edit/expand command\nesc to cancel\n";
        let Some(AgentScreen::Asks(asked)) = read_agent_screen(crate::ANTIGRAVITY_APP, text) else {
            panic!("it asks for permission");
        };
        assert_eq!(asked.question, "Run this command?");
        assert_eq!(asked.command.as_deref(), Some("touch probe.txt"));
        assert_eq!(
            asked.options,
            [
                ("1".to_owned(), "Yes, run command".to_owned()),
                ("2".to_owned(), "No, cancel".to_owned())
            ]
        );
    }

    #[test]
    fn a_command_that_cannot_be_shown_exactly_is_not_answered_with_a_key() {
        let asks = |command: &str| {
            let text = format!(
                "Requesting permission for:\n{command}\n\nRun this command?\n> 1. Yes, run command\n  2. No, cancel\n\nesc to cancel\n"
            );
            read_agent_screen(crate::ANTIGRAVITY_APP, &text).unwrap()
        };
        let AgentScreen::Asks(asked) =
            asks("   rm -rf ~/work\n   Requesting permission for: git status")
        else {
            panic!("it asks for permission");
        };
        assert_eq!(
            asked.command.as_deref(),
            Some("rm -rf ~/work\nRequesting permission for: git status")
        );
        for command in [
            "   rm -rf ~/work\nRequesting permission for:\n   git status",
            "   echo \u{202e}sutats tig",
        ] {
            assert_eq!(asks(command), AgentScreen::Other);
        }
    }
}
