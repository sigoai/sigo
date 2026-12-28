//! The launch hook with which Chat reads the conversation and the permission requests of an agent in a
//! Bot terminal.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use sigo_types::report_command::shell_quote;
use uuid::Uuid;

const CLAUDE_CHAT_LABEL: &str = "sigo.claude-chat";
const CODEX_CHAT_LABEL: &str = "sigo.codex-chat";
const HOOK_TIMEOUT_SEC: u64 = 10;
const CODEX_STATE_PREFIX: &str = "/<session-flags>/config.toml";

/// Launch hook arguments and terminal label of a Bot terminal.
#[derive(Debug, Clone)]
pub(super) struct ChatHook {
    pub args: Vec<String>,
    pub label_key: &'static str,
    pub label_value: String,
}

fn has_unsafe_hook_path_char(path: &str) -> bool {
    path.bytes().any(|b| b == b'\\' || b <= 0x1f || b == 0x7f)
}

#[cfg(test)]
fn is_valid_uuid_token(token: &str) -> bool {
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

fn sort_json(value: &Value) -> Value {
    match value {
        Value::Array(arr) => Value::Array(arr.iter().map(sort_json).collect()),
        Value::Object(map) => {
            let mut sorted = BTreeMap::new();
            for (k, v) in map {
                sorted.insert(k.clone(), sort_json(v));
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

fn codex_fingerprint(value: &Value) -> String {
    let canonical = serde_json::to_string(&sort_json(value)).unwrap_or_default();
    let digest = Sha256::digest(canonical.as_bytes());
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    format!("sha256:{hex}")
}

fn toml_string(text: &str) -> String {
    serde_json::to_string(text)
        .unwrap_or_else(|_| "\"\"".to_owned())
        .replace('\x7f', "\\u007f")
}

/// Prepares Claude Code or Codex Chat hook CLI args + label under `<state_dir>/codex-chat`.
pub(super) async fn prepare_chat_hook(agent_driver: &str, state_dir: &Path) -> Option<ChatHook> {
    let reports = state_dir.join("codex-chat");
    let token = Uuid::new_v4().to_string();
    let (args, label_key) = match agent_driver {
        "claude-code" => {
            let perm_path = reports.join(format!("claude-{token}.permission.json"));
            let perm_str = perm_path.to_str()?;
            if has_unsafe_hook_path_char(perm_str) {
                return None;
            }
            let tmp = shell_quote(&format!("{perm_str}.tmp"));
            let cmd = format!("cat > {tmp} && mv {tmp} {}", shell_quote(perm_str));
            let json = serde_json::json!({
                "hooks": {
                    "PermissionRequest": [{
                        "matcher": "*",
                        "hooks": [{
                            "type": "command",
                            "command": cmd,
                            "timeout": HOOK_TIMEOUT_SEC,
                        }]
                    }]
                }
            })
            .to_string();
            (vec!["--settings".to_owned(), json], CLAUDE_CHAT_LABEL)
        }
        "codex" => {
            let report_path = reports.join(format!("{token}.json"));
            let perm_path = reports.join(format!("{token}.permission.json"));
            let report_str = report_path.to_str()?;
            let perm_str = perm_path.to_str()?;
            if has_unsafe_hook_path_char(report_str) || has_unsafe_hook_path_char(perm_str) {
                return None;
            }
            let specs = [
                ("SessionStart", "session_start", report_str),
                ("PermissionRequest", "permission_request", perm_str),
            ];
            let mut args = Vec::with_capacity(6);
            let mut states = Vec::with_capacity(2);
            for (event, key, path) in specs {
                let tmp = shell_quote(&format!("{path}.tmp"));
                let cmd = format!("cat > {tmp} && mv {tmp} {}", shell_quote(path));
                let trusted = codex_fingerprint(&serde_json::json!({
                    "event_name": key,
                    "hooks": [{
                        "type": "command",
                        "command": cmd,
                        "timeout": HOOK_TIMEOUT_SEC,
                        "async": false,
                    }]
                }));
                args.push("-c".to_owned());
                args.push(format!(
                    "hooks.{event}=[{{hooks=[{{type=\"command\",command={},timeout={HOOK_TIMEOUT_SEC}}}]}}]",
                    toml_string(&cmd)
                ));
                states.push(format!(
                    "{}={{trusted_hash={}}}",
                    toml_string(&format!("{CODEX_STATE_PREFIX}:{key}:0:0")),
                    toml_string(&trusted)
                ));
            }
            args.push("-c".to_owned());
            args.push(format!("hooks.state={{{}}}", states.join(",")));
            (args, CODEX_CHAT_LABEL)
        }
        _ => return None,
    };

    tokio::fs::create_dir_all(&reports).await.ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let private = fs::Permissions::from_mode(0o700);
        let _ = tokio::fs::set_permissions(&reports, private).await;
    }

    Some(ChatHook {
        args,
        label_key,
        label_value: token,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_hook_is_prepared_for_claude_and_codex() {
        let dir = std::env::temp_dir().join(format!("sigo-chat-hook-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();

        let claude = prepare_chat_hook("claude-code", &dir).await.unwrap();
        assert_eq!(claude.label_key, CLAUDE_CHAT_LABEL);
        assert!(is_valid_uuid_token(&claude.label_value));
        assert_eq!(claude.args[0], "--settings");
        assert!(claude.args[1].contains("PermissionRequest"));

        let codex = prepare_chat_hook("codex", &dir).await.unwrap();
        assert_eq!(codex.label_key, CODEX_CHAT_LABEL);
        assert!(is_valid_uuid_token(&codex.label_value));
        assert_eq!(codex.args.len(), 6);
        assert!(codex.args[5].contains("trusted_hash=\"sha256:"));

        assert!(prepare_chat_hook("opencode", &dir).await.is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}
