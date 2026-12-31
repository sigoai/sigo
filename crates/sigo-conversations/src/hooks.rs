//! Launch arguments that let agents tell Sigo what they ask and use (ADR-0102): permission hooks for Claude Code and
//! Codex, for Claude Code a status line that also saves what it is given, and for Pi an extension.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::Read as _;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use sigo_types::id::CliSessionId;
use uuid::Uuid;

use crate::model::PermissionEntry;
use crate::{CLAUDE_CHAT_LABEL, CODEX_CHAT_LABEL, PI_CHAT_LABEL, pi};

const STATE_PREFIX: &str = "/<session-flags>/config.toml";
const TIMEOUT_SEC: u64 = 10;

/// Base launch flags Sigo always passes to Codex so its process owns its rollout files
/// directly (`--no-daemon`) and does not show a blocking startup update prompt (ADR-0086).
pub(crate) const CODEX_LAUNCH_BASE_ARGS: &[&str] =
    &["--no-daemon", "-c", "check_for_update_on_startup=false"];

/// Validates a lowercase hyphenated UUID token (matching `TOKEN` regex in TS).
pub(crate) fn is_valid_chat_token(token: &str) -> bool {
    let bytes = token.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (idx, &b) in bytes.iter().enumerate() {
        if matches!(idx, 8 | 13 | 18 | 23) {
            if b != b'-' {
                return false;
            }
        } else if !matches!(b, b'0'..=b'9' | b'a'..=b'f') {
            return false;
        }
    }
    true
}

/// The last permission request that was recorded.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct HookReport {
    /// No two requests of one conversation share it.
    pub id: String,
    /// `None` when it is about something that only the screen can tell.
    pub entry: Option<PermissionEntry>,
}

/// Reads what the hook left at `path`. `None` when there is nothing from `session`.
pub(crate) fn read_permission_report(
    path: &Path,
    session: &CliSessionId,
    entry: fn(&Value, &CliSessionId, i64) -> Option<PermissionEntry>,
) -> Option<HookReport> {
    let mut file = File::open(path).ok()?;
    let at = crate::words::system_ms(file.metadata().ok()?.modified().ok()?);
    let mut raw = String::new();
    file.read_to_string(&mut raw).ok()?;
    let json: Value = serde_json::from_str(&raw).ok()?;
    (json.get("session_id").and_then(Value::as_str) == Some(session.as_str())).then(|| HookReport {
        id: at.to_string(),
        entry: entry(&json, session, at),
    })
}

/// Path where the Claude Code `PermissionRequest` hook for `token` writes its report.
pub(crate) fn claude_permission_path(reports: &Path, token: &str) -> Option<PathBuf> {
    is_valid_chat_token(token).then(|| reports.join(format!("claude-{token}.permission.json")))
}

/// Path where Claude Code's status line for `token` saves its input: model, effort and limits.
pub(crate) fn claude_status_path(reports: &Path, token: &str) -> Option<PathBuf> {
    is_valid_chat_token(token).then(|| reports.join(format!("claude-{token}.status.json")))
}

/// The newest status line input of any Claude Code on this computer that has limits in it.
pub(crate) fn claude_limits_path(reports: &Path) -> PathBuf {
    reports.join("claude-limits.json")
}

/// Path where the Codex PermissionRequest hook for `token` writes its report.
pub(crate) fn codex_permission_path(reports: &Path, token: &str) -> Option<PathBuf> {
    is_valid_chat_token(token).then(|| reports.join(format!("{token}.permission.json")))
}

/// Path where the Codex hook for `token` writes the newest plan.
pub(crate) fn codex_plan_path(reports: &Path, token: &str) -> Option<PathBuf> {
    is_valid_chat_token(token).then(|| reports.join(format!("{token}.plan.json")))
}

/// POSIX single-quote escaping (`'` -> `'\''`); safe when caller forbids `\` and controls.
pub fn shell_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

fn has_unsafe_hook_path_char(path: &str) -> bool {
    path.bytes().any(|b| b == b'\\' || b <= 0x1f || b == 0x7f)
}

fn toml_string(text: &str) -> String {
    serde_json::to_string(text)
        .unwrap_or_else(|_| "\"\"".to_owned())
        .replace('\x7f', "\\u007f")
}

fn sort_json_value(value: &Value) -> Value {
    match value {
        Value::Array(arr) => Value::Array(arr.iter().map(sort_json_value).collect()),
        Value::Object(map) => {
            let mut sorted = BTreeMap::new();
            for (k, v) in map {
                sorted.insert(k.clone(), sort_json_value(v));
            }
            let mut out = Map::new();
            for (k, v) in sorted {
                out.insert(k, v);
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

/// Codex's `version_for_toml`: `sha256:` over compact JSON with every object's keys sorted.
pub(crate) fn codex_config_fingerprint(value: &Value) -> String {
    let canonical = serde_json::to_string(&sort_json_value(value)).unwrap_or_default();
    let digest = Sha256::digest(canonical.as_bytes());
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    format!("sha256:{hex}")
}

/// Claude Code's settings for one launch: a permission hook, and a status line that saves its input and then runs the
/// person's own one. Sigo never writes Claude Code's settings files.
fn claude_launch_args(
    permission: &Path,
    status: &Path,
    limits: &Path,
    own_status_line: Option<Map<String, Value>>,
) -> Option<Vec<String>> {
    let safe = |path: &Path| {
        path.to_str()
            .filter(|path| !has_unsafe_hook_path_char(path))
            .map(shell_quote)
    };
    let (permission, status, limits) = (safe(permission)?, safe(status)?, safe(limits)?);
    let mut settings = serde_json::json!({
        // Newer models get no task tools without it, and Chat then has no plan to show.
        "env": { "CLAUDE_CODE_ENABLE_TODO_TOOLS": "1" },
        "hooks": {
            "PermissionRequest": [{
                "matcher": "*",
                "hooks": [{
                    "type": "command",
                    "command": format!("cat > {permission}.tmp && mv {permission}.tmp {permission}"),
                    "timeout": TIMEOUT_SEC,
                }]
            }]
        }
    });
    if let (Some(mut line), Some(settings)) = (own_status_line, settings.as_object_mut()) {
        let own = line.get("command").and_then(Value::as_str);
        let run = own.map_or_else(
            || ":".to_owned(),
            |own| format!("sh -c {}", shell_quote(own)),
        );
        // When saving fails, the person's command still gets its input.
        let script = format!(
            r#"t={status}.$$
if (umask 077 && cat > "$t") 2>/dev/null; then
  (umask 077; cp "$t" "$t.s" && mv -f "$t.s" {status}
  grep -q '"rate_limits"' "$t" && cp "$t" "$t.l" && mv -f "$t.l" {limits}) 2>/dev/null
  {run} < "$t"; s=$?; rm -f "$t"; exit $s
fi
{run}"#
        );
        line.insert("type".to_owned(), "command".into());
        line.insert(
            "command".to_owned(),
            format!("sh -c {}", shell_quote(&script)).into(),
        );
        settings.insert("statusLine".to_owned(), Value::Object(line));
    }
    Some(vec!["--settings".to_owned(), settings.to_string()])
}

/// The person's own status line, from the first of Claude Code's settings files that has one; empty when none does.
/// None when a file is not as expected, so that Claude Code starts without Sigo's status line instead of losing theirs.
fn own_status_line(cwd: &Path, claude_home: &Path) -> Option<Map<String, Value>> {
    for path in [
        cwd.join(".claude/settings.local.json"),
        cwd.join(".claude/settings.json"),
        claude_home.join("settings.json"),
    ] {
        let text = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return None,
        };
        let settings: Map<String, Value> = serde_json::from_str(&text).ok()?;
        if let Some(line) = settings.get("statusLine") {
            let line = line.as_object()?;
            line.get("command")?.as_str()?;
            return Some(line.clone());
        }
    }
    Some(Map::new())
}

/// Codex `-c` overrides for one launch: its plan tool, which is off by default, and the hooks that save what it asks
/// and its newest plan, with the state that makes Codex trust them. The transcript has the plan only as the source of
/// a script, so the hook is what tells it.
pub(crate) fn codex_chat_hook_args(permission: &Path, plan: &Path) -> Option<Vec<String>> {
    let mut args = vec!["-c".to_owned(), "tools.update_plan.enabled=true".to_owned()];
    let mut trusted = Vec::new();
    for (event, key, matcher, path) in [
        ("PermissionRequest", "permission_request", None, permission),
        ("PostToolUse", "post_tool_use", Some("update_plan"), plan),
    ] {
        let path = path.to_str()?;
        if has_unsafe_hook_path_char(path) {
            return None;
        }
        let temporary = shell_quote(&format!("{path}.tmp"));
        let command = format!("cat > {temporary} && mv {temporary} {}", shell_quote(path));
        let mut hook = serde_json::json!({
            "event_name": key,
            "hooks": [{
                "type": "command",
                "command": command,
                "timeout": TIMEOUT_SEC,
                "async": false,
            }]
        });
        let mut only = String::new();
        if let (Some(matcher), Some(hook)) = (matcher, hook.as_object_mut()) {
            hook.insert("matcher".to_owned(), matcher.into());
            only = format!("matcher={},", toml_string(matcher));
        }
        args.extend([
            "-c".to_owned(),
            format!(
                "hooks.{event}=[{{{only}hooks=[{{type=\"command\",command={},timeout={TIMEOUT_SEC}}}]}}]",
                toml_string(&command)
            ),
        ]);
        trusted.push(format!(
            "{}={{trusted_hash={}}}",
            toml_string(&format!("{STATE_PREFIX}:{key}:0:0")),
            toml_string(&codex_config_fingerprint(&hook))
        ));
    }
    args.extend([
        "-c".to_owned(),
        format!("hooks.state={{{}}}", trusted.join(",")),
    ]);
    Some(args)
}

/// Launch arguments, and the label that tells which files the hooks write.
pub struct AgentChatHook {
    pub args: Vec<String>,
    pub label_key: &'static str,
    pub label_value: String,
}

/// Makes `reports`, readable only by its owner, and the arguments that write there. `cwd` is where the agent starts.
pub fn prepare_agent_chat_hook(
    agent: &str,
    reports: &Path,
    cwd: &Path,
    claude_home: &Path,
) -> Option<AgentChatHook> {
    let token = Uuid::new_v4().to_string();
    let mut extension = None;
    let (args, label_key) = match agent {
        "claude" => (
            claude_launch_args(
                &claude_permission_path(reports, &token)?,
                &claude_status_path(reports, &token)?,
                &claude_limits_path(reports),
                own_status_line(cwd, claude_home),
            )?,
            CLAUDE_CHAT_LABEL,
        ),
        "codex" => {
            let permission = codex_permission_path(reports, &token)?;
            let mut args: Vec<String> = CODEX_LAUNCH_BASE_ARGS
                .iter()
                .map(|arg| (*arg).to_owned())
                .collect();
            args.extend(codex_chat_hook_args(
                &permission,
                &codex_plan_path(reports, &token)?,
            )?);
            (args, CODEX_CHAT_LABEL)
        }
        "pi" => {
            let path = extension.insert(pi::extension_path(reports, &token)?);
            (
                vec!["-e".to_owned(), path.to_str()?.to_owned()],
                PI_CHAT_LABEL,
            )
        }
        _ => return None,
    };

    std::fs::create_dir_all(reports).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(reports, std::fs::Permissions::from_mode(0o700));
    }
    if let Some(path) = extension {
        std::fs::write(path, pi::REPORT_EXTENSION).ok()?;
    }

    Some(AgentChatHook {
        args,
        label_key,
        label_value: token,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs the status line of a launch as Claude Code would, and gives what it printed.
    fn run_status_line(args: &[String], input: &str) -> String {
        use std::io::Write as _;
        let settings: Value = serde_json::from_str(&args[1]).unwrap();
        let mut child = std::process::Command::new("sh")
            .args(["-c", settings["statusLine"]["command"].as_str().unwrap()])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(input.as_bytes())
            .unwrap();
        String::from_utf8(child.wait_with_output().unwrap().stdout).unwrap()
    }

    #[test]
    fn the_status_line_saves_its_input_and_prints_what_the_persons_own_one_does() {
        let dir = crate::log::tests::TestDir::new();
        let (reports, cwd, home) = (dir.join("it's here"), dir.join("work"), dir.join("home"));
        std::fs::create_dir_all(cwd.join(".claude")).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        let launch = || prepare_agent_chat_hook("claude", &reports, &cwd, &home).unwrap();
        let saved = |hook: &AgentChatHook| {
            std::fs::read_to_string(claude_status_path(&reports, &hook.label_value).unwrap())
        };

        let hook = launch();
        assert_eq!(run_status_line(&hook.args, r#"{"model":1}"#), "");
        assert_eq!(saved(&hook).unwrap(), r#"{"model":1}"#);
        assert!(!claude_limits_path(&reports).exists());

        std::fs::write(
            home.join("settings.json"),
            r#"{"statusLine":{"type":"command","padding":2,"command":"echo \"it's $(cat)\"; exit 3"}}"#,
        )
        .unwrap();
        let hook = launch();
        let input = r#"{"rate_limits":{}}"#;
        assert_eq!(
            run_status_line(&hook.args, input),
            format!("it's {input}\n")
        );
        assert_eq!(saved(&hook).unwrap(), input);
        assert_eq!(
            std::fs::read_to_string(claude_limits_path(&reports)).unwrap(),
            input
        );
        let settings: Value = serde_json::from_str(&hook.args[1]).unwrap();
        assert_eq!(settings["statusLine"]["padding"], 2);
        assert_eq!(settings["hooks"]["PermissionRequest"][0]["matcher"], "*");
        assert_eq!(settings["env"]["CLAUDE_CODE_ENABLE_TODO_TOOLS"], "1");
        // Nothing is left behind but the two reports.
        assert_eq!(std::fs::read_dir(&reports).unwrap().count(), 3);

        // Settings that cannot be read may hold a status line, so it stays as it is.
        std::fs::write(cwd.join(".claude/settings.json"), "{ // mine").unwrap();
        let settings: Value = serde_json::from_str(&launch().args[1]).unwrap();
        assert!(settings.get("statusLine").is_none());
        assert!(settings.get("hooks").is_some());
    }

    #[test]
    fn a_folder_the_shell_would_read_otherwise_gets_no_hooks() {
        let nowhere = Path::new("/nowhere");
        for reports in ["/tmp\\bad", "/tmp/bad\nx"] {
            assert!(
                prepare_agent_chat_hook("claude", Path::new(reports), nowhere, nowhere).is_none()
            );
        }
    }

    #[test]
    fn codex_chat_hook_args_save_what_it_asks_and_its_plan() {
        let permission = Path::new("/state/codex-chat/0b7d.permission.json");
        let plan = Path::new("/state/codex-chat/0b7d.plan.json");
        let args = codex_chat_hook_args(permission, plan).unwrap();
        assert_eq!(args.len(), 8);
        assert!(args.iter().step_by(2).all(|flag| flag == "-c"));
        assert_eq!(args[1], "tools.update_plan.enabled=true");
        assert!(args[3].starts_with("hooks.PermissionRequest=[{hooks=[{type=\"command\",command="));
        assert!(args[3].contains("0b7d.permission.json"));
        assert!(args[5].starts_with("hooks.PostToolUse=[{matcher=\"update_plan\",hooks=["));
        assert!(args[5].contains("0b7d.plan.json"));
        assert!(args[7].starts_with("hooks.state={"));
        assert!(args[7].contains("permission_request:0:0"));
        assert!(args[7].contains("post_tool_use:0:0"));
        assert_eq!(args[7].matches("trusted_hash=\"sha256:").count(), 2);

        assert!(codex_chat_hook_args(Path::new("/state\\x/report.json"), plan).is_none());
    }

    #[test]
    fn prepare_agent_chat_hook_for_codex_adds_no_daemon_update_disable_and_permission_hook() {
        let reports = std::env::temp_dir().join(format!("sigo-codex-hook-test-{}", Uuid::new_v4()));
        let hook =
            prepare_agent_chat_hook("codex", &reports, Path::new("/"), Path::new("/")).unwrap();
        assert_eq!(hook.label_key, CODEX_CHAT_LABEL);
        assert!(is_valid_chat_token(&hook.label_value));
        assert_eq!(hook.args[0], "--no-daemon");
        assert_eq!(hook.args[1], "-c");
        assert_eq!(hook.args[2], "check_for_update_on_startup=false");
        assert!(
            hook.args
                .iter()
                .any(|arg| arg.starts_with("hooks.PermissionRequest="))
        );
        assert!(
            !hook
                .args
                .iter()
                .any(|arg| arg.contains("SessionStart") || arg.contains("session_start"))
        );
        let _ = std::fs::remove_dir_all(&reports);
    }
}
