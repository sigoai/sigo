//! Chat launch hooks and permission report paths for Claude Code and Codex terminals
//! (ADR-0012, decision 0131, decision 0141), matching
//! `contexts/conversations/src/server/{claude-permission,codex-hook}.ts` and
//! `apps/host-daemon/src/workbench-agent-launch.ts`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{CLAUDE_CHAT_LABEL, CODEX_CHAT_LABEL};

const STATE_PREFIX: &str = "/<session-flags>/config.toml";
const TIMEOUT_SEC: u64 = 10;

/// Validates a lowercase hyphenated UUID token (matching `TOKEN` regex in TS).
pub fn is_valid_chat_token(token: &str) -> bool {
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

/// Path where the Claude Code PermissionRequest hook for `token` writes its report.
pub fn claude_permission_path(reports: &Path, token: &str) -> Option<PathBuf> {
    is_valid_chat_token(token).then(|| reports.join(format!("claude-{token}.permission.json")))
}

/// Path where the Codex PermissionRequest hook writes beside its SessionStart `report_path`.
pub fn codex_permission_path(report_path: &Path) -> PathBuf {
    let s = report_path.to_string_lossy();
    if let Some(stem) = s.strip_suffix(".json") {
        PathBuf::from(format!("{stem}.permission.json"))
    } else {
        PathBuf::from(format!("{s}.permission.json"))
    }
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
pub fn codex_config_fingerprint(value: &Value) -> String {
    let canonical = serde_json::to_string(&sort_json_value(value)).unwrap_or_default();
    let digest = Sha256::digest(canonical.as_bytes());
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    format!("sha256:{hex}")
}

/// Merges Sigo's `PermissionRequest` hook into Claude Code's `--settings` launch argument.
pub fn claude_permission_settings(own_args: &[String], report_path: &Path) -> Option<Vec<String>> {
    let report_str = report_path.to_str()?;
    if has_unsafe_hook_path_char(report_str) {
        return None;
    }
    let temporary = shell_quote(&format!("{report_str}.tmp"));
    let command = format!(
        "cat > {temporary} && mv {temporary} {}",
        shell_quote(report_str)
    );
    let hooks = serde_json::json!({
        "PermissionRequest": [{
            "matcher": "*",
            "hooks": [{
                "type": "command",
                "command": command,
                "timeout": TIMEOUT_SEC,
            }]
        }]
    });

    let at = own_args.iter().position(|arg| arg == "--settings");
    let mut settings = Map::new();
    if let Some(pos) = at
        && let Some(raw) = own_args.get(pos + 1)
    {
        let parsed: Value = serde_json::from_str(raw).ok()?;
        settings = parsed.as_object()?.clone();
    }
    settings.insert("hooks".to_owned(), hooks);
    let json = serde_json::to_string(&Value::Object(settings)).ok()?;

    let mut out = own_args.to_vec();
    match at {
        Some(pos) if pos + 1 < out.len() => {
            out[pos + 1] = json;
        }
        Some(_) => {
            out.push(json);
        }
        None => {
            out.push("--settings".to_owned());
            out.push(json);
        }
    }
    Some(out)
}

/// Builds Codex `-c` overrides for `SessionStart` and `PermissionRequest` hooks plus trusted state.
pub fn codex_chat_hook_args(report_path: &Path) -> Option<Vec<String>> {
    let report_str = report_path.to_str()?;
    if has_unsafe_hook_path_char(report_str) {
        return None;
    }
    let perm_path = codex_permission_path(report_path);
    let perm_str = perm_path.to_str()?;
    if has_unsafe_hook_path_char(perm_str) {
        return None;
    }

    let specs = [
        ("SessionStart", "session_start", report_str),
        ("PermissionRequest", "permission_request", perm_str),
    ];

    let mut args = Vec::with_capacity(6);
    let mut states = Vec::with_capacity(2);
    for (event, key, path) in specs {
        let temporary = shell_quote(&format!("{path}.tmp"));
        let command = format!("cat > {temporary} && mv {temporary} {}", shell_quote(path));
        let trusted = codex_config_fingerprint(&serde_json::json!({
            "event_name": key,
            "hooks": [{
                "type": "command",
                "command": command,
                "timeout": TIMEOUT_SEC,
                "async": false,
            }]
        }));
        let override_arg = format!(
            "hooks.{event}=[{{hooks=[{{type=\"command\",command={},timeout={TIMEOUT_SEC}}}]}}]",
            toml_string(&command)
        );
        let state_entry = format!(
            "{}={{trusted_hash={}}}",
            toml_string(&format!("{STATE_PREFIX}:{key}:0:0")),
            toml_string(&trusted)
        );
        args.push("-c".to_owned());
        args.push(override_arg);
        states.push(state_entry);
    }
    args.push("-c".to_owned());
    args.push(format!("hooks.state={{{}}}", states.join(",")));
    Some(args)
}

/// Generated launch arguments and label for a Claude Code or Codex Chat hook.
pub struct AgentChatHook {
    pub args: Vec<String>,
    pub label_key: &'static str,
    pub label_value: String,
}

/// Generates a UUID token, ensures `reports` exists with mode `0700`, and returns the hook args + label.
pub fn prepare_agent_chat_hook(
    agent: &str,
    reports: &Path,
    own_args: &[String],
) -> Option<AgentChatHook> {
    let token = Uuid::new_v4().to_string();
    let (args, label_key) = match agent {
        "claude" => {
            let perm_path = claude_permission_path(reports, &token)?;
            (
                claude_permission_settings(own_args, &perm_path)?,
                CLAUDE_CHAT_LABEL,
            )
        }
        "codex" => {
            let report_path = reports.join(format!("{token}.json"));
            let mut merged = own_args.to_vec();
            merged.extend(codex_chat_hook_args(&report_path)?);
            (merged, CODEX_CHAT_LABEL)
        }
        _ => return None,
    };

    if std::fs::create_dir_all(reports).is_err() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(reports, std::fs::Permissions::from_mode(0o700));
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

    #[test]
    fn claude_permission_settings_merges_existing_status_line_and_rejects_unsafe_paths() {
        let own = vec![
            "--settings".to_owned(),
            r#"{"statusLine":{"type":"command","command":"x"}}"#.to_owned(),
        ];
        let args =
            claude_permission_settings(&own, Path::new("/tmp/codex-chat/claude-1.permission.json"))
                .unwrap();
        assert_eq!(args.len(), 2);
        assert_eq!(args[0], "--settings");
        let parsed: Value = serde_json::from_str(&args[1]).unwrap();
        assert_eq!(parsed["statusLine"]["command"], "x");
        assert_eq!(
            parsed["hooks"]["PermissionRequest"][0]["matcher"],
            Value::String("*".to_owned())
        );

        assert!(claude_permission_settings(&[], Path::new("/tmp\\bad/x.json")).is_none());
        assert!(claude_permission_settings(&[], Path::new("/tmp/bad\nx.json")).is_none());
    }

    #[test]
    fn codex_chat_hook_args_matches_fingerprint_and_rejects_backslashes() {
        let args = codex_chat_hook_args(Path::new("/state/codex-chat/0b7d.json")).unwrap();
        assert_eq!(args.len(), 6);
        assert_eq!(args[0], "-c");
        assert!(args[1].starts_with("hooks.SessionStart=[{hooks=[{type=\"command\",command="));
        assert_eq!(args[2], "-c");
        assert!(args[3].starts_with("hooks.PermissionRequest=[{hooks=[{type=\"command\",command="));
        assert_eq!(args[4], "-c");
        assert!(args[5].starts_with("hooks.state={"));
        assert!(args[5].contains("trusted_hash=\"sha256:"));

        assert!(codex_chat_hook_args(Path::new("/state\\x/report.json")).is_none());
    }
}
