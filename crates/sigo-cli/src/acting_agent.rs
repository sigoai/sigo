//! Which coding agent runs this command (ADR-0077).
//!
//! The name is what the agent or its environment says. It is shown to people, and is never proof and
//! never decides what a command may do. Every command that records an agent asks here.

use crate::codes::ErrorCode;
use crate::output::CliError;
use crate::workspace::sanitize_display;

/// The Service takes no longer name.
const MAX_CHARS: usize = 100;

/// Names an agent gives itself in `AI_AGENT` or `AGENT`, and the name people read for each.
const NAMES: &[(&str, &str)] = &[
    ("claude-code", "Claude Code"),
    ("claude", "Claude Code"),
    ("codex", "Codex"),
    ("cursor-cli", "Cursor"),
    ("cursor", "Cursor"),
    ("gemini-cli", "Gemini CLI"),
    ("gemini", "Gemini CLI"),
    ("antigravity", "Antigravity"),
    ("opencode", "OpenCode"),
    ("pi", "Pi"),
    ("amp", "Amp"),
    ("goose", "Goose"),
    ("github-copilot-cli", "GitHub Copilot"),
    ("github-copilot", "GitHub Copilot"),
];

/// Variables that an agent sets only for the commands it runs itself. One that is also set for a
/// person, such as `CURSOR_TRACE_ID` in the terminal of an editor, is not here.
const MARKERS: &[(&str, &str)] = &[
    ("CLAUDECODE", "Claude Code"),
    ("CODEX_THREAD_ID", "Codex"),
    ("CODEX_SANDBOX", "Codex"),
    ("CODEX_CI", "Codex"),
    ("CURSOR_AGENT", "Cursor"),
    ("GEMINI_CLI", "Gemini CLI"),
    ("ANTIGRAVITY_AGENT", "Antigravity"),
    ("OPENCODE", "OpenCode"),
    ("PI_CODING_AGENT", "Pi"),
    ("COPILOT_CLI", "GitHub Copilot"),
    ("COPILOT_AGENT_SESSION_ID", "GitHub Copilot"),
];

/// The agent that runs this command, or `None` for a shell that names none. `via` is what the agent
/// wrote itself, and comes first.
pub(crate) fn acting_agent(via: Option<&str>) -> Result<Option<String>, CliError> {
    from_environment(via, |name| std::env::var(name).ok())
}

fn from_environment(
    via: Option<&str>,
    read: impl Fn(&str) -> Option<String>,
) -> Result<Option<String>, CliError> {
    if let Some(via) = via {
        let via = via.trim();
        if via.is_empty() || via.chars().count() > MAX_CHARS || via.contains(char::is_control) {
            return Err(CliError::new(
                ErrorCode::Usage,
                format!("--via takes one line of 1 to {MAX_CHARS} characters."),
                "Use the short name of the agent, such as --via Codex.",
            ));
        }
        return Ok(Some(via.to_owned()));
    }
    let set = |name: &str| read(name).filter(|value| !matches!(value.trim(), "" | "0" | "false"));
    // An agent that another one started has the variables of both, and nothing tells which is inside.
    let mut names: Vec<String> = Vec::new();
    let said = ["AI_AGENT", "AGENT"]
        .into_iter()
        .filter_map(|name| set(name).as_deref().and_then(readable));
    let marked = MARKERS
        .iter()
        .filter(|(variable, _)| set(variable).is_some())
        .map(|(_, name)| (*name).to_owned());
    for name in said.chain(marked) {
        if !names.contains(&name) {
            names.push(name);
        }
    }
    match names.as_slice() {
        [] => Ok(None),
        [name] => Ok(Some(name.clone())),
        [first, .., last] => Err(CliError::new(
            ErrorCode::Usage,
            format!(
                "This shell names more than one agent: {} and {}.",
                sanitize_display(first),
                sanitize_display(last)
            ),
            "Run the same command again with --via and your own name, such as --via Codex.",
        )),
    }
}

/// `claude-code_2-1-358_agent` and `claude-code/2.1` are Claude Code. An agent that is not known here
/// keeps the name it has.
fn readable(value: &str) -> Option<String> {
    let value = value.trim();
    // `AGENT=1` says that there is one, not which.
    if value == "1" || value == "true" {
        return None;
    }
    let known = NAMES.iter().find(|(id, _)| {
        value
            .strip_prefix(id)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with(['_', '/', '@']))
    });
    if let Some((_, name)) = known {
        return Some((*name).to_owned());
    }
    let fits = value.chars().count() <= MAX_CHARS && !value.contains(char::is_control);
    fits.then(|| value.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn named(via: Option<&str>, variables: &[(&str, &str)]) -> Result<Option<String>, String> {
        let read = |name: &str| {
            let found = variables.iter().find(|(variable, _)| *variable == name);
            found.map(|(_, value)| (*value).to_owned())
        };
        from_environment(via, read).map_err(|error| error.message)
    }

    #[test]
    fn an_agent_is_named_by_what_it_sets_for_its_own_commands() {
        for (variables, name) in [
            (
                &[
                    ("CLAUDECODE", "1"),
                    ("AI_AGENT", "claude-code_2-1-358_agent"),
                ][..],
                "Claude Code",
            ),
            (
                &[("CODEX_THREAD_ID", "0199"), ("CODEX_SANDBOX", "seatbelt")],
                "Codex",
            ),
            (&[("OPENCODE", "1"), ("AGENT", "1")], "OpenCode"),
            (&[("AGENT", "amp")], "Amp"),
            (&[("AI_AGENT", "claude-code/2.1")], "Claude Code"),
            (&[("AI_AGENT", "my_agent")], "my_agent"),
        ] {
            assert_eq!(
                named(None, variables),
                Ok(Some(name.to_owned())),
                "{variables:?}"
            );
        }
    }

    #[test]
    fn a_shell_of_a_person_names_none() {
        assert_eq!(named(None, &[]), Ok(None));
        let editor = [
            ("CURSOR_TRACE_ID", "a1"),
            ("TERM_PROGRAM", "vscode"),
            ("AI_AGENT", " "),
        ];
        assert_eq!(named(None, &editor), Ok(None));
        assert_eq!(named(None, &[("CLAUDECODE", "0")]), Ok(None));
    }

    #[test]
    fn an_agent_inside_another_one_has_to_say_its_own_name() {
        let nested = [("CLAUDECODE", "1"), ("CODEX_THREAD_ID", "0199")];
        assert_eq!(
            named(None, &nested),
            Err("This shell names more than one agent: Claude Code and Codex.".to_owned())
        );
        assert_eq!(
            named(Some(" Codex "), &nested),
            Ok(Some("Codex".to_owned()))
        );
        for via in ["", "  ", "two\nlines", &"x".repeat(101)] {
            named(Some(via), &[]).unwrap_err();
        }
    }
}
