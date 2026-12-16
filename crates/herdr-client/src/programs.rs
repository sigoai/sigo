//! Terminal program identification generated from the pinned `herdr-app` `defaults/programs.json`
//! contract (matching `herdr-app/src/programs.rs` and `contexts/terminals/src/programs.ts`).

use crate::types::herdr_app::{BUILT_IN_INTERPRETERS, BUILT_IN_PROGRAMS, BUILT_IN_SHELLS};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const PROGRAM_TEXT_MAX: usize = 256;
const SHELL_WRAPPERS: &[&str] = &[
    "command $argv[2..]; exec $argv[1] -i",
    "command $argv[2..]; exec $argv[1] -li",
];
const SCRIPT_SUFFIXES: &[&str] = &[".js", ".mjs", ".cjs", ".ts", ".py", ".rb"];

/// Resolved program displayed in UI for a terminal.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalProgram {
    pub key: String,
    pub name: String,
    pub agent: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProgramEntry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(rename = "match", default, skip_serializing_if = "Option::is_none")]
    pub aliases: Option<Vec<String>>,
}

/// Program identification table (`shells`, `interpreters`, `programs` sorted by key like `BTreeMap`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ProgramTable {
    pub shells: Vec<String>,
    pub interpreters: Vec<String>,
    pub programs: BTreeMap<String, ProgramEntry>,
}

#[derive(Deserialize)]
struct UserProgramTableRaw {
    #[serde(default)]
    shells: Option<Vec<String>>,
    #[serde(default)]
    interpreters: Option<Vec<String>>,
    #[serde(default)]
    programs: Option<BTreeMap<String, ProgramEntry>>,
}

impl ProgramTable {
    /// Load the built-in table generated at compile time from the pinned `herdr-app` commit.
    pub fn built_in() -> Self {
        let mut programs = BTreeMap::new();
        for spec in BUILT_IN_PROGRAMS {
            programs.insert(
                spec.key.to_owned(),
                ProgramEntry {
                    name: spec.name.map(ToOwned::to_owned),
                    aliases: if spec.aliases.is_empty() {
                        None
                    } else {
                        Some(spec.aliases.iter().map(|s| (*s).to_owned()).collect())
                    },
                },
            );
        }
        Self {
            shells: BUILT_IN_SHELLS.iter().map(|s| (*s).to_owned()).collect(),
            interpreters: BUILT_IN_INTERPRETERS
                .iter()
                .map(|s| (*s).to_owned())
                .collect(),
            programs,
        }
    }

    /// Overlay a user `programs.json` onto this table (`shells` and `interpreters` append,
    /// `programs` override entry-by-entry). Returns a clone of `self` if `user_json` is invalid.
    pub fn merge_user_json(&self, user_json: &str) -> Self {
        let Ok(parsed) = serde_json::from_str::<UserProgramTableRaw>(user_json) else {
            return self.clone();
        };
        let mut merged = self.clone();
        if let Some(extra_shells) = parsed.shells {
            merged.shells.extend(extra_shells);
        }
        if let Some(extra_interpreters) = parsed.interpreters {
            merged.interpreters.extend(extra_interpreters);
        }
        if let Some(extra_programs) = parsed.programs {
            for (key, entry) in extra_programs {
                let current = merged.programs.entry(key).or_default();
                if entry.name.is_some() {
                    current.name = entry.name;
                }
                if entry.aliases.as_ref().is_some_and(|a| !a.is_empty()) {
                    current.aliases = entry.aliases;
                }
            }
        }
        merged
    }

    /// Identify a terminal's program given agent-reported `app` and running `argv`.
    pub fn resolve(&self, app: Option<&str>, argv: &[String]) -> TerminalProgram {
        let app = app.filter(|s| !s.is_empty());
        if let Some(app_name) = app {
            return match self.find_entry(app_name) {
                Some((key, entry)) => program_shown(key, Some(entry), true, None),
                None => program_shown("agent", self.programs.get("agent"), true, Some(app_name)),
            };
        }

        let first = argv.first().map(String::as_str).unwrap_or("");
        let flag = argv.get(1).map(String::as_str).unwrap_or("");
        let script = argv.get(2).map(String::as_str).unwrap_or("");
        let command = argv.get(3).map(String::as_str).unwrap_or("");

        // Unwrap herdr-app login-shell wrappers (`zsh -ic '"$@"; exec "$0" -i' zsh <cmd>...` and fish).
        if argv.len() > 4
            && self.is_shell(first)
            && flag.starts_with('-')
            && flag.ends_with('c')
            && (script.contains("\"$@\"") || SHELL_WRAPPERS.contains(&script))
        {
            return self.resolve(None, &argv[4..]);
        }

        // Windows PowerShell wrapper: `pwsh -NoExit -Command "& 'codex' ..."`.
        if argv.len() == 4
            && self.is_shell(first)
            && flag == "-NoExit"
            && script == "-Command"
            && let Some(words) = powershell_words(command)
        {
            return self.resolve(None, &words);
        }

        if argv.is_empty() {
            return program_shown("shell", self.programs.get("shell"), false, None);
        }

        let program = executable_name(first);
        if self.interpreters.iter().any(|i| i == &program) {
            for arg in &argv[1..] {
                if arg.starts_with('-') {
                    continue;
                }
                let name = executable_name(arg);
                let stem = SCRIPT_SUFFIXES
                    .iter()
                    .find_map(|suffix| name.strip_suffix(suffix))
                    .unwrap_or(&name);
                if let Some((key, entry)) = self.find_entry(stem)
                    && !self.interpreters.iter().any(|i| i == key)
                {
                    return program_shown(key, Some(entry), false, None);
                }
            }
        }

        if let Some((key, entry)) = self.find_entry(&program) {
            return program_shown(key, Some(entry), false, None);
        }
        if self.shells.iter().any(|s| s == &program) {
            return program_shown("shell", self.programs.get("shell"), false, Some(&program));
        }
        program_shown(
            "program",
            self.programs.get("program"),
            false,
            Some(&program),
        )
    }

    fn is_shell(&self, word: &str) -> bool {
        let name = executable_name(word);
        self.shells.iter().any(|s| s == &name)
    }

    fn find_entry(&self, name: &str) -> Option<(&str, &ProgramEntry)> {
        let lower = name.to_lowercase();
        let by_key = self
            .programs
            .iter()
            .find(|(key, _)| key.as_str() == name || key.to_lowercase() == lower)
            .map(|(k, v)| (k.as_str(), v));
        let by_match = self
            .programs
            .iter()
            .find(|(_, entry)| {
                entry
                    .aliases
                    .as_deref()
                    .unwrap_or(&[])
                    .iter()
                    .any(|alias| alias.as_str() == name || alias.to_lowercase() == lower)
            })
            .map(|(k, v)| (k.as_str(), v));
        // Explicit key wins, except generic `agent` yields to aliases (Cursor's CLI binary is `agent`).
        if let (Some((key, _)), Some(matched)) = (by_key, by_match)
            && key == "agent"
        {
            return Some(matched);
        }
        by_key.or(by_match)
    }
}

fn executable_name(word: &str) -> String {
    let last = word.rsplit(['/', '\\']).next().unwrap_or(word);
    let trimmed = last.trim_start_matches('-');
    if trimmed.len() >= 4 && trimmed[trimmed.len() - 4..].eq_ignore_ascii_case(".exe") {
        trimmed[..trimmed.len() - 4].to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn is_ps_quote(c: char) -> bool {
    matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201a}' | '\u{201b}')
}

fn powershell_words(line: &str) -> Option<Vec<String>> {
    let rest = line.strip_prefix("& ")?;
    let chars: Vec<char> = rest.chars().collect();
    let mut words = Vec::new();
    let mut idx = 0usize;
    while idx < chars.len() {
        let ch = chars[idx];
        idx += 1;
        if ch == ' ' {
            continue;
        }
        if !is_ps_quote(ch) {
            return None;
        }
        let mut word = String::new();
        while idx < chars.len() {
            let next = chars[idx];
            idx += 1;
            if is_ps_quote(next) {
                if let Some(&following) = chars.get(idx)
                    && is_ps_quote(following)
                {
                    word.push(following);
                    idx += 1;
                    continue;
                }
                break;
            }
            word.push(next);
        }
        words.push(word);
    }
    Some(words)
}

fn truncate_chars(value: &str, max_chars: usize) -> String {
    value.chars().take(max_chars).collect()
}

fn program_shown(
    key: &str,
    entry: Option<&ProgramEntry>,
    agent: bool,
    explicit_name: Option<&str>,
) -> TerminalProgram {
    let shown_name = explicit_name
        .or_else(|| entry.and_then(|e| e.name.as_deref()))
        .unwrap_or(key);
    TerminalProgram {
        key: truncate_chars(key, PROGRAM_TEXT_MAX),
        name: truncate_chars(shown_name, PROGRAM_TEXT_MAX),
        agent,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn resolves_agents_interpreters_wrappers_and_user_overrides() {
        let table = ProgramTable::built_in();

        // Agent-reported app wins over argv.
        let claude = table.resolve(Some("claude-code"), &args(&["zsh"]));
        assert_eq!(claude.key, "claude");
        assert_eq!(claude.name, "Claude Code");
        assert!(claude.agent);

        // Cursor CLI binary `agent` yields from generic `agent` key to Cursor alias.
        let cursor = table.resolve(None, &args(&["/usr/local/bin/agent"]));
        assert_eq!(cursor.key, "cursor");
        assert!(!cursor.agent);

        // Login shell wrapper unwrapping.
        let wrapped = table.resolve(
            None,
            &args(&[
                "-zsh",
                "-ic",
                "\"$@\"; exec \"$0\" -i",
                "zsh",
                "codex",
                "--help",
            ]),
        );
        assert_eq!(wrapped.key, "codex");

        // PowerShell wrapper unwrapping.
        let pwsh = table.resolve(
            None,
            &args(&[
                "pwsh.exe",
                "-NoExit",
                "-Command",
                "& 'codex' '--model' 'o3'",
            ]),
        );
        assert_eq!(pwsh.key, "codex");

        // Interpreter script inspection (`node .../vite.js dev`).
        let vite = table.resolve(
            None,
            &args(&["node", "/repo/node_modules/.bin/vite.js", "dev"]),
        );
        assert_eq!(vite.key, "vite");

        // User overlay extends shells and overrides program names.
        let overlaid = table.merge_user_json(
            r#"{"shells":["myshell"],"programs":{"claude":{"name":"My Claude"}}}"#,
        );
        assert_eq!(overlaid.resolve(Some("claude"), &[]).name, "My Claude");
        assert_eq!(overlaid.resolve(None, &args(&["myshell"])).key, "shell");
    }
}
