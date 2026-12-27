//! Reads a Bot Run's own agent prompt (Claude Code / Codex transcript + PermissionRequest hook)
//! into `RunAsked`, attaches Chat hooks when spawning Claude Code / Codex runs, and presses paced
//! key sequences (decision 0141, parity with `apps/host-daemon/src/bot-run-asked.ts`).
use sigo_types::id::CliSessionId;

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use herdr_client::session::CoreSession;
use herdr_client::types::{
    KeysResult, METHOD_TERMINAL_KEYS, TerminalKeysParams, TerminalSendParams,
};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::guardrails::{
    CODEX_NETWORK_PREFIX, MAX_ASKED_CHARS, MAX_OPTION_LABEL_CHARS, QuestionDecisionOption,
    QuestionDecisionQuestion, RunAsked, RunPermission, is_valid_run_sequence_key,
};

pub(crate) const CLAUDE_CHAT_LABEL: &str = "sigo.claude-chat";
pub(crate) const CODEX_CHAT_LABEL: &str = "sigo.codex-chat";
pub(crate) const RUN_KEY_PAUSE_MS: u64 = 250;

const ASKED_NEAR_MS: i64 = 30_000;
const CORE_RPC_TIMEOUT: Duration = Duration::from_secs(15);
const HOOK_TIMEOUT_SEC: u64 = 10;
const CODEX_STATE_PREFIX: &str = "/<session-flags>/config.toml";
const CODEX_DECLINE: &str = "No, and tell Codex what to do differently";

/// Launch hook arguments and terminal label attached to Claude Code or Codex Bot runs.
#[derive(Debug, Clone)]
pub(crate) struct RunChatHook {
    pub args: Vec<String>,
    pub label_key: &'static str,
    pub label_value: String,
}

pub(crate) fn shell_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

fn has_unsafe_hook_path_char(path: &str) -> bool {
    path.bytes().any(|b| b == b'\\' || b <= 0x1f || b == 0x7f)
}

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
pub(crate) fn prepare_run_chat_hook(agent_driver: &str, state_dir: &Path) -> Option<RunChatHook> {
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

    if fs::create_dir_all(&reports).is_err() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&reports, fs::Permissions::from_mode(0o700));
    }

    Some(RunChatHook {
        args,
        label_key,
        label_value: token,
    })
}

/// Presses a Run's answer keys one at a time (250 ms apart), then optionally types `text` + Enter.
pub(crate) async fn press_run_keys(
    session: &CoreSession,
    address: &str,
    keys: &[String],
    text: Option<&str>,
) -> bool {
    let opts = herdr_client::session::CoreRpcCallOptions {
        timeout: Some(CORE_RPC_TIMEOUT),
        write: true,
    };
    for (idx, key) in keys.iter().enumerate() {
        if idx > 0 {
            tokio::time::sleep(Duration::from_millis(RUN_KEY_PAUSE_MS)).await;
        }
        let res = session
            .call_typed::<_, KeysResult>(
                METHOD_TERMINAL_KEYS,
                &TerminalKeysParams {
                    caller: None,
                    keys: vec![key.clone()],
                    terminal: address.to_owned(),
                },
                opts.clone(),
            )
            .await;
        if res.is_err() {
            return false;
        }
    }
    if let Some(reply_text) = text {
        tokio::time::sleep(Duration::from_millis(RUN_KEY_PAUSE_MS)).await;
        let params = TerminalSendParams {
            caller: None,
            force: Some(true),
            condition: None,
            terminal: address.to_owned(),
            text: reply_text.to_owned(),
            timeout: None,
            wait: Some(false),
        };
        if tokio::time::timeout(CORE_RPC_TIMEOUT, session.terminal_send(params))
            .await
            .ok()
            .and_then(Result::ok)
            .is_none()
        {
            return false;
        }
    }
    true
}

/// One-shot read of a blocked Run's prompt from its Claude Code or Codex conversation/hook.
pub(crate) async fn read_run_asked(
    session: &CoreSession,
    state_dir: &Path,
    address: &str,
    blocked_message: Option<&str>,
    blocked_at_ms: Option<i64>,
) -> Option<(String, RunAsked)> {
    let terminal = tokio::time::timeout(CORE_RPC_TIMEOUT, session.terminal_get(address))
        .await
        .ok()?
        .ok()?;
    let app = terminal
        .status
        .as_ref()
        .and_then(|s| s.app.as_deref())?
        .to_owned();
    let pid = terminal
        .foreground
        .as_ref()
        .and_then(|fg| u32::try_from(fg.pid).ok())
        .filter(|&p| p > 0);
    let claude_token = terminal.labels.get(CLAUDE_CHAT_LABEL).cloned();
    let codex_token = terminal.labels.get(CODEX_CHAT_LABEL).cloned();
    let reports_dir = state_dir.join("codex-chat");
    let claude_home = default_claude_home();
    let message = blocked_message.map(ToOwned::to_owned);

    match app.as_str() {
        "claude-code" => {
            read_claude_run_asked(
                &claude_home,
                &reports_dir,
                pid?,
                claude_token.as_deref(),
                message.as_deref(),
                blocked_at_ms,
            )
            .await
        }
        "codex" => {
            read_codex_run_asked(
                &reports_dir,
                codex_token.as_deref()?,
                message.as_deref(),
                blocked_at_ms,
            )
            .await
        }
        _ => None,
    }
}

fn default_claude_home() -> PathBuf {
    if let Some(dir) = std::env::var_os("SIGO_CLAUDE_HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(dir);
    }
    if let Some(dir) = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()) {
        return PathBuf::from(dir);
    }
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .map_or_else(|| PathBuf::from("."), PathBuf::from)
        .join(".claude")
}

fn clip(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

fn run_keys(keys: &[String]) -> Option<Vec<String>> {
    if keys.is_empty() || keys.len() > 4 {
        return None;
    }
    if keys.iter().all(|k| is_valid_run_sequence_key(k)) {
        Some(keys.to_vec())
    } else {
        None
    }
}

fn permission_matches(
    perm_question: &str,
    perm_at_ms: i64,
    blocked_message: Option<&str>,
    blocked_at_ms: Option<i64>,
) -> bool {
    if blocked_message == Some(perm_question) {
        return true;
    }
    blocked_at_ms.is_some_and(|at| (perm_at_ms - at).abs() <= ASKED_NEAR_MS)
}

async fn read_mtime_ms(path: &Path) -> Option<i64> {
    let meta = tokio::fs::metadata(path).await.ok()?;
    let dur = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    Some(i64::try_from(dur.as_millis()).unwrap_or(i64::MAX))
}

async fn read_claude_run_asked(
    claude_home: &Path,
    reports_dir: &Path,
    pid: u32,
    claude_token: Option<&str>,
    blocked_message: Option<&str>,
    blocked_at_ms: Option<i64>,
) -> Option<(String, RunAsked)> {
    let sess_raw =
        tokio::fs::read_to_string(claude_home.join("sessions").join(format!("{pid}.json")))
            .await
            .ok()?;
    let sess_json: Value = serde_json::from_str(&sess_raw).ok()?;
    let session_id: CliSessionId = sess_json
        .get("sessionId")
        .and_then(Value::as_str)?
        .parse()
        .ok()?;

    // 1. Check PermissionRequest hook report first.
    if let Some(token) = claude_token.filter(|t| is_valid_uuid_token(t)) {
        let perm_path = reports_dir.join(format!("claude-{token}.permission.json"));
        if let (Ok(raw), Some(mtime_ms)) = (
            tokio::fs::read_to_string(&perm_path).await,
            read_mtime_ms(&perm_path).await,
        ) && let Ok(json) = serde_json::from_str::<Value>(&raw)
            && let Some((question, options)) = parse_claude_permission_for_run(&json, &session_id)
            && permission_matches(&question, mtime_ms, blocked_message, blocked_at_ms)
        {
            return Some((
                question,
                RunAsked {
                    permission: reported_permission(&json),
                    options,
                    ..Default::default()
                },
            ));
        }
    }

    // 2. Otherwise inspect latest unanswered `AskUserQuestion` from Claude's transcript.
    let transcript = find_claude_transcript(claude_home, &session_id).await?;
    read_claude_pending_ask(&transcript).await
}

/// The whole tool call of a `PermissionRequest` report that was already checked.
fn reported_permission(json: &Value) -> Option<RunPermission> {
    Some(RunPermission {
        tool: json.get("tool_name")?.as_str()?.to_owned(),
        cwd: json
            .get("cwd")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
        input: json
            .get("tool_input")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default(),
    })
}

fn parse_claude_permission_for_run(
    json: &Value,
    session_id: &CliSessionId,
) -> Option<(String, Vec<QuestionDecisionOption>)> {
    let obj = json.as_object()?;
    if obj.get("hook_event_name").and_then(Value::as_str) != Some("PermissionRequest")
        || obj.get("session_id").and_then(Value::as_str) != Some(session_id.as_str())
    {
        return None;
    }
    let tool = obj.get("tool_name").and_then(Value::as_str)?;
    if tool == "AskUserQuestion" || tool == "ExitPlanMode" {
        return None;
    }
    let input = obj.get("tool_input").and_then(Value::as_object);
    let cwd = obj.get("cwd").and_then(Value::as_str);
    let shown = |p: &str| -> String {
        if let Some(c) = cwd
            && let Some(rest) = p.strip_prefix(c).and_then(|r| r.strip_prefix('/'))
        {
            rest.to_owned()
        } else {
            p.to_owned()
        }
    };
    let path = input.and_then(|m| {
        m.get("file_path")
            .and_then(Value::as_str)
            .or_else(|| m.get("notebook_path").and_then(Value::as_str))
    });
    let question = if tool == "Bash" {
        let cmd = input
            .and_then(|m| m.get("command"))
            .and_then(Value::as_str)?;
        if cmd.is_empty() {
            return None;
        }
        input
            .and_then(|m| m.get("description"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Run this command?")
            .to_owned()
    } else if matches!(tool, "Edit" | "MultiEdit" | "Write")
        && let Some(p) = path
    {
        let verb = if tool == "Write" {
            "Write to"
        } else {
            "Make this edit to"
        };
        format!("{verb} {}?", shown(p))
    } else if let Some(rest) = tool.strip_prefix("mcp__")
        && let Some((server, name)) = rest.split_once("__")
    {
        format!("Allow {server} to run {name}?")
    } else if tool == "WebFetch"
        && let Some(url) = input.and_then(|m| m.get("url")).and_then(Value::as_str)
    {
        format!("Fetch {url}?")
    } else if let Some(p) = path {
        format!("Allow {tool} on {}?", shown(p))
    } else {
        format!("Allow {tool}?")
    };

    let options = vec![
        QuestionDecisionOption {
            key: "1".to_owned(),
            label: "Yes".to_owned(),
            description: None,
            keys: Some(vec!["1".to_owned()]),
            typed: None,
        },
        QuestionDecisionOption {
            key: "esc".to_owned(),
            label: "No".to_owned(),
            description: None,
            keys: Some(vec!["esc".to_owned()]),
            typed: None,
        },
    ];
    Some((clip(&question, 1024), options))
}

async fn find_claude_transcript(claude_home: &Path, session_id: &CliSessionId) -> Option<PathBuf> {
    let projects = claude_home.join("projects");
    let filename = format!("{session_id}.jsonl");
    let mut entries = tokio::fs::read_dir(&projects).await.ok()?;
    while let Ok(Some(entry)) = entries.next_entry().await {
        let candidate = entry.path().join(&filename);
        if tokio::fs::metadata(&candidate)
            .await
            .is_ok_and(|m| m.is_file())
        {
            return Some(candidate);
        }
    }
    None
}

async fn read_claude_pending_ask(transcript_path: &Path) -> Option<(String, RunAsked)> {
    let raw = tokio::fs::read_to_string(transcript_path).await.ok()?;
    let mut answered: HashSet<String> = HashSet::new();
    let mut last_ask: Option<(String, Map<String, Value>)> = None;

    for line in raw.lines() {
        let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let Some(content) = obj
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(Value::as_array)
        else {
            continue;
        };
        for block in content {
            let Some(b) = block.as_object() else {
                continue;
            };
            match b.get("type").and_then(Value::as_str) {
                Some("tool_use")
                    if b.get("name").and_then(Value::as_str) == Some("AskUserQuestion") =>
                {
                    if let (Some(id), Some(input)) = (
                        b.get("id").and_then(Value::as_str),
                        b.get("input").and_then(Value::as_object),
                    ) {
                        last_ask = Some((id.to_owned(), input.clone()));
                    }
                }
                Some("tool_result") => {
                    if let Some(id) = b.get("tool_use_id").and_then(Value::as_str) {
                        answered.insert(id.to_owned());
                    }
                }
                _ => {}
            }
        }
    }

    let (tool_use_id, input) = last_ask?;
    if answered.contains(&tool_use_id) {
        return None;
    }
    build_run_asked_from_questions_json(input.get("questions")?.as_array()?, true)
}

async fn read_codex_run_asked(
    reports_dir: &Path,
    codex_token: &str,
    blocked_message: Option<&str>,
    blocked_at_ms: Option<i64>,
) -> Option<(String, RunAsked)> {
    if !is_valid_uuid_token(codex_token) {
        return None;
    }
    let report_path = reports_dir.join(format!("{codex_token}.json"));
    let report_raw = tokio::fs::read_to_string(&report_path).await.ok()?;
    let report_json: Value = serde_json::from_str(&report_raw).ok()?;
    let session_id: CliSessionId = report_json
        .get("session_id")
        .and_then(Value::as_str)?
        .parse()
        .ok()?;
    let transcript_path = report_json.get("transcript_path").and_then(Value::as_str)?;

    // 1. Check PermissionRequest hook report first.
    let perm_path = reports_dir.join(format!("{codex_token}.permission.json"));
    if let (Ok(raw), Some(mtime_ms)) = (
        tokio::fs::read_to_string(&perm_path).await,
        read_mtime_ms(&perm_path).await,
    ) && let Ok(json) = serde_json::from_str::<Value>(&raw)
        && let Some((question, options)) = parse_codex_permission_for_run(&json, &session_id)
        && permission_matches(&question, mtime_ms, blocked_message, blocked_at_ms)
    {
        return Some((
            question,
            RunAsked {
                permission: reported_permission(&json),
                options,
                ..Default::default()
            },
        ));
    }

    // 2. Otherwise inspect latest unanswered `request_user_input` from Codex rollout.
    read_codex_pending_ask(Path::new(transcript_path)).await
}

fn parse_codex_permission_for_run(
    json: &Value,
    session_id: &CliSessionId,
) -> Option<(String, Vec<QuestionDecisionOption>)> {
    let obj = json.as_object()?;
    if obj.get("hook_event_name").and_then(Value::as_str) != Some("PermissionRequest")
        || obj.get("session_id").and_then(Value::as_str) != Some(session_id.as_str())
    {
        return None;
    }
    let tool = obj.get("tool_name").and_then(Value::as_str)?;
    let make_opt = |key: &str, label: &str| QuestionDecisionOption {
        key: key.to_owned(),
        label: label.to_owned(),
        description: None,
        keys: Some(vec![key.to_owned()]),
        typed: None,
    };
    if tool == "apply_patch" {
        let cmd = obj
            .get("tool_input")
            .and_then(Value::as_object)
            .and_then(|m| m.get("command"))
            .and_then(Value::as_str)?;
        if !cmd.contains("*** ") {
            return None;
        }
        return Some((
            "Would you like to make the following edits?".to_owned(),
            vec![
                make_opt("1", "Yes, proceed"),
                make_opt("2", "Yes, and don't ask again for these files"),
                make_opt("3", CODEX_DECLINE),
            ],
        ));
    }
    if let Some(rest) = tool.strip_prefix("mcp__")
        && let Some((server, name)) = rest.split_once("__")
    {
        return Some((
            clip(&format!("Allow {server} to run {name}?"), 1024),
            vec![make_opt("1", "Allow"), make_opt("esc", "Cancel")],
        ));
    }
    if tool != "Bash" {
        return None;
    }
    let input = obj.get("tool_input")?.as_object()?;
    let cmd = input.get("command").and_then(Value::as_str)?;
    if cmd.is_empty() {
        return None;
    }
    let desc = input.get("description").and_then(Value::as_str);
    let network = desc.and_then(|d| d.strip_prefix(CODEX_NETWORK_PREFIX));
    let question = if let Some(target) = network {
        format!("Allow network access to {target}?")
    } else {
        desc.map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Run this command?")
            .to_owned()
    };
    let mut options = if network.is_some() {
        vec![
            make_opt("1", "Yes, just this once"),
            make_opt("2", "Yes, and allow this host for this conversation"),
            make_opt("3", "Yes, and allow this host in the future"),
        ]
    } else {
        vec![make_opt("1", "Yes, proceed")]
    };
    options.push(make_opt("esc", CODEX_DECLINE));
    Some((clip(&question, 1024), options))
}

async fn read_codex_pending_ask(rollout_path: &Path) -> Option<(String, RunAsked)> {
    let raw = tokio::fs::read_to_string(rollout_path).await.ok()?;
    let mut answered: HashSet<String> = HashSet::new();
    let mut last_ask: Option<(String, Vec<Value>)> = None;

    for line in raw.lines() {
        let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if obj.get("type").and_then(Value::as_str) != Some("response_item") {
            continue;
        }
        let Some(payload) = obj.get("payload").and_then(Value::as_object) else {
            continue;
        };
        match payload.get("type").and_then(Value::as_str) {
            Some("function_call")
                if payload.get("name").and_then(Value::as_str) == Some("request_user_input") =>
            {
                if let (Some(call_id), Some(raw_args)) = (
                    payload.get("call_id").and_then(Value::as_str),
                    payload.get("arguments").and_then(Value::as_str),
                ) && let Ok(Value::Object(args)) = serde_json::from_str::<Value>(raw_args)
                    && let Some(questions) = args.get("questions").and_then(Value::as_array)
                {
                    last_ask = Some((call_id.to_owned(), questions.clone()));
                }
            }
            Some("function_call_output") => {
                if let Some(call_id) = payload.get("call_id").and_then(Value::as_str) {
                    answered.insert(call_id.to_owned());
                }
            }
            _ => {}
        }
    }

    let (call_id, questions) = last_ask?;
    if answered.contains(&call_id) {
        return None;
    }
    build_run_asked_from_questions_json(&questions, false)
}

/// Converts raw question-tool JSON (Claude `AskUserQuestion` or Codex `request_user_input`)
/// into `(question_text, RunAsked)` matching `bot-run-asked.ts::runAsked`.
pub(crate) fn build_run_asked_from_questions_json(
    raw_questions: &[Value],
    claude_style: bool,
) -> Option<(String, RunAsked)> {
    let mut parsed_questions: Vec<QuestionDecisionQuestion> = Vec::new();
    for raw in raw_questions.iter().take(8) {
        let obj = raw.as_object()?;
        let question = obj.get("question")?.as_str()?;
        let header = obj
            .get("header")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(|s| clip(s, 60));
        let multiple = claude_style
            && obj
                .get("multiSelect")
                .and_then(Value::as_bool)
                .unwrap_or(false);
        let raw_opts = obj
            .get("options")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or_default();

        let mut options: Vec<QuestionDecisionOption> = Vec::new();
        for (idx, opt_val) in raw_opts.iter().take(9).enumerate() {
            let opt_obj = opt_val.as_object()?;
            let label = opt_obj.get("label")?.as_str()?;
            let description = opt_obj
                .get("description")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(|s| clip(s, 400));
            let key = (idx + 1).to_string();
            let keys = run_keys(std::slice::from_ref(&key))?;
            options.push(QuestionDecisionOption {
                key,
                label: clip(label, MAX_OPTION_LABEL_CHARS),
                description,
                keys: Some(keys),
                typed: None,
            });
        }
        // `Other reply…` takes a typed reply (key = options.len() + 1 when <= 9).
        let other_idx = raw_opts.len() + 1;
        if options.len() < 10 {
            let other_key = other_idx.to_string();
            let other_keys = run_keys(std::slice::from_ref(&other_key));
            options.push(QuestionDecisionOption {
                key: clip(&other_key, 8),
                label: "Other reply\u{2026}".to_owned(),
                description: None,
                keys: other_keys,
                typed: Some(true),
            });
        }

        parsed_questions.push(QuestionDecisionQuestion {
            header,
            question: clip(question, MAX_ASKED_CHARS),
            options,
            multiple: multiple.then_some(true),
        });
    }

    let first = parsed_questions.first()?.clone();
    if parsed_questions.len() == 1 && first.multiple != Some(true) {
        if first.options.is_empty() {
            return None;
        }
        return Some((
            first.question,
            RunAsked {
                header: first.header,
                options: first.options,
                ..Default::default()
            },
        ));
    }

    // Multiple questions or single multiSelect:
    let (next, submit) = if claude_style {
        (
            Some(vec!["tab".to_owned()]),
            Some(if parsed_questions.len() == 1 {
                vec!["enter".to_owned()]
            } else {
                vec!["1".to_owned()]
            }),
        )
    } else {
        (None, None)
    };
    if parsed_questions.len() < 2 {
        // Single multiSelect question: `runAsked` requires >= 2 questions in `questions` or falls back.
        // Wait: in TS `runAsked`, `if (prompt.questions)` requires `questions.length >= 2`, so single
        // multi-select falls back to `undefined` (typed reply in Bot chat).
        return None;
    }
    Some((
        first.question,
        RunAsked {
            permission: None,
            header: first.header,
            options: Vec::new(),
            questions: Some(parsed_questions),
            start: None,
            next,
            submit,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prepares_claude_and_codex_run_chat_hooks() {
        let dir = std::env::temp_dir().join(format!("sigo-run-hook-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();

        let claude = prepare_run_chat_hook("claude-code", &dir).unwrap();
        assert_eq!(claude.label_key, CLAUDE_CHAT_LABEL);
        assert!(is_valid_uuid_token(&claude.label_value));
        assert_eq!(claude.args[0], "--settings");
        assert!(claude.args[1].contains("PermissionRequest"));

        let codex = prepare_run_chat_hook("codex", &dir).unwrap();
        assert_eq!(codex.label_key, CODEX_CHAT_LABEL);
        assert!(is_valid_uuid_token(&codex.label_value));
        assert_eq!(codex.args.len(), 6);
        assert!(codex.args[5].contains("trusted_hash=\"sha256:"));

        assert!(prepare_run_chat_hook("opencode", &dir).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn builds_single_and_multi_question_run_asked() {
        let single = vec![serde_json::json!({
            "header": "Database",
            "question": "Which database?",
            "options": [
                { "label": "SQLite", "description": "Embedded" },
                { "label": "Postgres" }
            ]
        })];
        let (q, asked) = build_run_asked_from_questions_json(&single, true).unwrap();
        assert_eq!(q, "Which database?");
        assert_eq!(asked.header.as_deref(), Some("Database"));
        assert_eq!(asked.options.len(), 3);
        assert_eq!(asked.options[0].keys, Some(vec!["1".to_owned()]));
        assert_eq!(asked.options[2].typed, Some(true));
        assert_eq!(asked.options[2].keys, Some(vec!["3".to_owned()]));

        let multi = vec![
            serde_json::json!({
                "question": "Step 1?",
                "multiSelect": true,
                "options": [{ "label": "A" }, { "label": "B" }]
            }),
            serde_json::json!({
                "question": "Step 2?",
                "options": [{ "label": "C" }, { "label": "D" }]
            }),
        ];
        let (_, multi_asked) = build_run_asked_from_questions_json(&multi, true).unwrap();
        assert_eq!(multi_asked.options, Vec::<QuestionDecisionOption>::new());
        assert_eq!(multi_asked.questions.as_ref().unwrap().len(), 2);
        assert_eq!(multi_asked.next, Some(vec!["tab".to_owned()]));
        assert_eq!(multi_asked.submit, Some(vec!["1".to_owned()]));
    }

    #[tokio::test]
    async fn a_permission_report_keeps_the_whole_tool_call() {
        let home = std::env::temp_dir().join(format!("sigo-run-asked-{}", Uuid::new_v4()));
        let reports = home.join("reports");
        fs::create_dir_all(home.join("sessions")).unwrap();
        fs::create_dir_all(&reports).unwrap();
        fs::write(home.join("sessions/7.json"), r#"{"sessionId":"s1"}"#).unwrap();
        let input = serde_json::json!({
            "command": "git push origin main",
            "description": "Run tests",
        });
        let token = Uuid::new_v4().to_string();
        let report = serde_json::json!({
            "hook_event_name": "PermissionRequest",
            "session_id": "s1",
            "cwd": "/repo",
            "tool_name": "Bash",
            "tool_input": input,
        });
        fs::write(
            reports.join(format!("claude-{token}.permission.json")),
            report.to_string(),
        )
        .unwrap();
        let (question, asked) =
            read_claude_run_asked(&home, &reports, 7, Some(&token), Some("Run tests"), None)
                .await
                .unwrap();
        assert_eq!(question, "Run tests");
        let permission = asked.permission.unwrap();
        assert_eq!(permission.tool, "Bash");
        assert_eq!(permission.cwd.as_deref(), Some("/repo"));
        assert_eq!(Value::Object(permission.input), input);
        let _ = fs::remove_dir_all(&home);
    }
}
