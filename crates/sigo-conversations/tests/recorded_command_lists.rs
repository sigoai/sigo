//! Guards the command and skill lists recorded from the real agents (SIGO-1302): they stay
//! parseable, keep the entries later tickets rely on, and never carry the recorder's identity.
//!
//! How they were recorded, in a project holding the skills `design` and `design-review` (in
//! `.claude/skills` and `.agents/skills`) plus a Claude Code plugin `sigofx` with the skill `hello`:
//!
//! - `claude/2.1.358/initialize_response.json`: the reply to one
//!   `{"type":"control_request","request_id":"init-1","request":{"subtype":"initialize"}}` line on
//!   the stdin of `claude -p --input-format stream-json --output-format stream-json --verbose
//!   --no-session-persistence --strict-mcp-config --settings '{"disableAllHooks":true}'
//!   --plugin-dir <plugin>`.
//! - `codex/0.179.0/skills_list_response.json`: the reply of `codex app-server` (JSON lines on
//!   stdio) to `skills/list` with `{"cwds":["<project>"],"forceReload":true}`, sent after
//!   `initialize` and `initialized`.
//! - `agy/1.6.1/slash_popup.txt`: every row of the popup the Antigravity TUI opens on `/`, in its
//!   order. `agy/1.6.1/skills_panel.txt`: the groups and rows of its `/skills` panel.
//!
//! The project is `/work/project` and the home directory `/home/user`. Skills, plugins and agents
//! the recorder installed personally keep their shape under placeholder names and descriptions
//! (`personal-*`); account fields are `<redacted>`. Built-in, system, synced, project and
//! `sigofx` entries are verbatim.

use std::fs;
use std::path::PathBuf;

use serde_json::Value;

fn fixture(relative: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/conversations")
        .join(relative);
    fs::read_to_string(&path).unwrap_or_else(|err| panic!("{}: {err}", path.display()))
}

const RECORDED: &[&str] = &[
    "claude/2.1.358/initialize_response.json",
    "codex/0.179.0/skills_list_response.json",
    "agy/1.6.1/slash_popup.txt",
    "agy/1.6.1/skills_panel.txt",
];

fn looks_like_email(text: &str) -> bool {
    let is_local = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '%' | '+' | '-');
    text.match_indices('@').any(|(at, _)| {
        let before = text[..at].chars().next_back().is_some_and(is_local);
        let domain: String = text[at + 1..]
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
            .collect();
        before
            && domain
                .split_once('.')
                .is_some_and(|(host, tld)| !host.is_empty() && tld.len() >= 2)
    })
}

#[test]
fn recorded_lists_carry_no_local_identity() {
    for relative in RECORDED {
        let text = fixture(relative);
        assert!(!text.contains("/Users/"), "{relative}: macOS home path");
        assert!(
            text.split("/home/")
                .skip(1)
                .all(|rest| rest.starts_with("user/")),
            "{relative}: home path other than /home/user"
        );
        assert!(!looks_like_email(&text), "{relative}: email address");
    }
}

#[test]
fn claude_initialize_response_lists_project_plugin_and_builtin_commands() {
    let doc: Value = serde_json::from_str(&fixture(RECORDED[0])).unwrap();
    let commands = doc["response"]["response"]["commands"].as_array().unwrap();
    let find = |name: &str| {
        commands
            .iter()
            .find(|command| command["name"] == name)
            .unwrap_or_else(|| panic!("missing {name}"))
    };
    assert_eq!(find("design")["source"], "project");
    assert_eq!(find("design-review")["source"], "project");
    assert_eq!(find("compact")["builtin"], true);
    // A plugin skill is `<plugin>:<skill>` and carries neither `source` nor `builtin`.
    let plugin = find("sigofx:hello");
    assert!(plugin.get("source").is_none() && plugin.get("builtin").is_none());
    assert_eq!(plugin["aliases"][0], "hello");
}

#[test]
fn codex_skills_list_response_lists_repo_user_and_system_skills() {
    let doc: Value = serde_json::from_str(&fixture(RECORDED[1])).unwrap();
    let entry = &doc["result"]["data"][0];
    assert_eq!(entry["cwd"], "/work/project");
    let skills = entry["skills"].as_array().unwrap();
    let scope_of = |name: &str| {
        skills
            .iter()
            .find(|skill| skill["name"] == name)
            .unwrap_or_else(|| panic!("missing {name}"))["scope"]
            .clone()
    };
    assert_eq!(scope_of("design"), "repo");
    assert_eq!(scope_of("design-review"), "repo");
    assert_eq!(scope_of("skill-creator"), "system");
    // A plugin skill has scope `user`; only `pluginId` tells it apart.
    assert!(
        skills
            .iter()
            .any(|skill| { skill["scope"] == "user" && skill["pluginId"].is_string() })
    );
}

#[test]
fn antigravity_lists_hold_builtin_commands_and_workspace_skills() {
    let popup = fixture(RECORDED[2]);
    let names: Vec<&str> = popup
        .lines()
        .filter_map(|line| line.split_whitespace().next())
        .collect();
    for name in ["/skills", "/compact", "/design", "/design-review"] {
        assert!(names.contains(&name), "slash popup misses {name}");
    }
    let panel = fixture(RECORDED[3]);
    for group in [
        "Workspace skills · Workspace config",
        "Global skills · From ~/.gemini/antigravity-cli/skills",
        "/home/user/.agents/skills · From ~/.agents",
        "/home/user/.gemini/antigravity-cli/builtin/skills · Built-in",
        "/home/user/.gemini/config/skills · From ~/.gemini/config",
    ] {
        assert!(
            panel.lines().any(|line| line == group),
            "panel misses {group}"
        );
    }
}
