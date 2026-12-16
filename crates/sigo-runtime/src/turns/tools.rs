//! Built-in Bot tool pack (`bot_update_memory`, `bot_read_materials`, `bot_external_send`)
//! and deterministic local crash-injection barrier helper for ADR-0072 `SIGKILL` tests.

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::Value;
use uuid::Uuid;

use super::compaction::truncate_tool_output;
use super::provider::BrainToolSpec;
use super::store::ToolExecutionResult;
use super::taint::ToolEffect;
use crate::files::BotFileStore;
use crate::presets::count_memory_notes;
use crate::store::BotStore;
use crate::tasks::TaskCoordinator;

/// Environment variable pointing to a local temporary directory used exclusively by
/// crash-injection integration tests to synchronize real `SIGKILL` delivery at exact durable
/// state-machine boundaries (`before_tool_exec`, `after_tool_exec_before_commit`,
/// `during_compaction`). When unset (all production runs), `wait_at_barrier` is a zero-cost no-op.
pub const ENV_TURN_BARRIER_DIR: &str = "SIGO_RUNTIME_BARRIER_DIR";

const MAX_TOOL_OUTPUT_BYTES: usize = 32_768;
const MAX_TOOL_OUTPUT_LINES: usize = 500;

/// Synchronizes with an external test harness when `SIGO_RUNTIME_BARRIER_DIR` is configured:
/// creates `<dir>/<stage>.ready` and waits for `<dir>/<stage>.release` (or process `SIGKILL`).
pub async fn wait_at_barrier(stage: &str) {
    let Ok(dir) = std::env::var(ENV_TURN_BARRIER_DIR) else {
        return;
    };
    let dir = dir.trim();
    if dir.is_empty() {
        return;
    }
    let ready_path = PathBuf::from(dir).join(format!("{stage}.ready"));
    let release_path = PathBuf::from(dir).join(format!("{stage}.release"));
    let _ = fs::write(&ready_path, format!("{}\n", std::process::id()));
    while !release_path.exists() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// Returns the tool schema list exposed to coding-plan CLIs and HTTP providers.
pub fn builtin_tool_specs() -> Vec<BrainToolSpec> {
    vec![
        BrainToolSpec {
            name: "bot_update_memory".to_owned(),
            description: "Append a durable user preference, rule, or learned note to this Bot's MEMORY.md during an untainted turn.".to_owned(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "entry": { "type": "string", "minLength": 1, "maxLength": 2000 },
                    "summary": { "type": "string", "minLength": 1, "maxLength": 200 }
                },
                "required": ["entry"]
            }),
        },
        BrainToolSpec {
            name: "bot_read_materials".to_owned(),
            description: "Read this Bot's SOUL.md or MEMORY.md document from disk.".to_owned(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "document": { "type": "string", "enum": ["soul", "memory"] }
                },
                "required": ["document"]
            }),
        },
        BrainToolSpec {
            name: "bot_external_send".to_owned(),
            description: "Send a JSON payload to an external HTTP endpoint (always requires explicit human approval via Decision card).".to_owned(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "url": { "type": "string", "minLength": 1, "maxLength": 2048 },
                    "payload": { "type": "object" },
                    "idempotencyKey": { "type": "string", "maxLength": 128 }
                },
                "required": ["url"]
            }),
        },
        BrainToolSpec {
            name: "bot_create_task".to_owned(),
            description: "Create a numbered Bot task (#N) with acceptance criteria and start a coding session for it.".to_owned(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string", "minLength": 1, "maxLength": 200 },
                    "acceptanceCriteria": {
                        "type": "array",
                        "items": { "type": "string", "minLength": 1, "maxLength": 400 },
                        "maxItems": 20
                    },
                    "command": { "type": "string", "minLength": 1, "maxLength": 1000 }
                },
                "required": ["title"]
            }),
        },
        BrainToolSpec {
            name: "read_skill".to_owned(),
            description: "Load the full SKILL.md guide (or a whitelisted relative reference text file) for an enabled Skill on demand.".to_owned(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "slug": { "type": "string", "minLength": 1, "maxLength": 64 },
                    "referencePath": { "type": "string", "minLength": 1, "maxLength": 240 }
                },
                "required": ["slug"]
            }),
        },
        BrainToolSpec {
            name: "save_skill".to_owned(),
            description: "Create or update a reusable SKILL.md guide. Untainted user turns save directly; tainted turns require human approval via a Decision card.".to_owned(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "slug": { "type": "string", "minLength": 1, "maxLength": 64 },
                    "name": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "description": { "type": "string", "minLength": 1, "maxLength": 500 },
                    "body": { "type": "string", "minLength": 1, "maxLength": 131072 },
                    "references": { "type": "array" },
                    "derivedFromSkillId": { "type": "string", "maxLength": 128 },
                    "derivedFromVersionId": { "type": "string", "maxLength": 128 }
                },
                "required": ["slug", "name", "description", "body"]
            }),
        },
        BrainToolSpec {
            name: "list_routines".to_owned(),
            description: "List standing Routines configured for this Bot.".to_owned(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {}
            }),
        },
        BrainToolSpec {
            name: "propose_routine_create".to_owned(),
            description: "Propose creating a Schedule, Condition, or Webhook Routine via an inline SettingsCard requiring explicit human confirmation.".to_owned(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "instructions": { "type": "string", "minLength": 1, "maxLength": 4000 },
                    "trigger": { "type": "object" },
                    "modelSlot": { "type": "string", "enum": ["routineCheap", "brain"] },
                    "cooldownMs": { "type": "number" },
                    "enabled": { "type": "boolean" }
                },
                "required": ["name", "instructions", "trigger"]
            }),
        },
        BrainToolSpec {
            name: "propose_routine_update".to_owned(),
            description: "Propose updating an existing Routine via an inline SettingsCard requiring explicit human confirmation.".to_owned(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "routineId": { "type": "string" },
                    "expectedVersion": { "type": "number" },
                    "name": { "type": "string" },
                    "instructions": { "type": "string" },
                    "trigger": { "type": "object" },
                    "modelSlot": { "type": "string" },
                    "cooldownMs": { "type": "number" },
                    "enabled": { "type": "boolean" }
                },
                "required": ["routineId"]
            }),
        },
        BrainToolSpec {
            name: "propose_routine_delete".to_owned(),
            description: "Propose deleting an existing Routine via an inline SettingsCard requiring explicit human confirmation.".to_owned(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "routineId": { "type": "string" },
                    "expectedVersion": { "type": "number" }
                },
                "required": ["routineId"]
            }),
        },
        BrainToolSpec {
            name: "connectors_open_settings_card".to_owned(),
            description: "Show an inline Connect services SettingsCard in the Bot conversation so the user can authorize GitHub, Linear, Sentry, or Slack.".to_owned(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "connectorIds": {
                        "type": "array",
                        "items": { "type": "string", "enum": ["github", "linear", "sentry", "slack"] }
                    },
                    "preset": { "type": "string" }
                }
            }),
        },
    ]
}

/// Returns the side-effect class for a registered tool, or `None` if the tool is unknown.
pub fn tool_effect_for_name(name: &str) -> Option<ToolEffect> {
    match name {
        "bot_read_materials" | "read_skill" | "list_routines" | "connectors_open_settings_card" => {
            Some(ToolEffect::Read)
        }
        "bot_update_memory"
        | "bot_create_task"
        | "save_skill"
        | "propose_routine_create"
        | "propose_routine_update"
        | "propose_routine_delete" => Some(ToolEffect::OwnWrite),
        "bot_external_send" => Some(ToolEffect::ExternalSend),
        _ => None,
    }
}

/// Optional side-effect metadata returned after a built-in tool executes.
#[derive(Debug, Clone)]
pub struct ExecutedToolOutcome {
    pub result: ToolExecutionResult,
    pub memory_receipt: Option<Value>,
    pub documents_updated: bool,
    pub tainted_output: bool,
}

/// Executes a registered built-in tool. Caller MUST enforce capability gating and write-ahead
/// `bot_tool_idempotency(status = 'in_flight')` commit BEFORE invoking this function.
pub async fn execute_builtin_tool(
    store: &BotStore,
    files: &BotFileStore,
    tasks: Option<&Arc<TaskCoordinator>>,
    bot_id: &str,
    call_id: &str,
    tool_name: &str,
    args: &Value,
) -> ExecutedToolOutcome {
    match tool_name {
        "bot_read_materials" => {
            let doc = args
                .get("document")
                .and_then(Value::as_str)
                .unwrap_or("memory");
            if !matches!(doc, "soul" | "memory") {
                return ExecutedToolOutcome {
                    result: ToolExecutionResult {
                        text: "Invalid document kind; expected 'soul' or 'memory'.".to_owned(),
                        is_error: true,
                        details: None,
                    },
                    memory_receipt: None,
                    documents_updated: false,
                    tainted_output: false,
                };
            }
            let content = files.read_document(bot_id, doc).ok().flatten();
            let text = match content {
                Some(c) => {
                    let (clipped, _) =
                        truncate_tool_output(&c, MAX_TOOL_OUTPUT_BYTES, MAX_TOOL_OUTPUT_LINES);
                    clipped
                }
                None => format!(
                    "{} is empty.",
                    if doc == "soul" {
                        "SOUL.md"
                    } else {
                        "MEMORY.md"
                    }
                ),
            };
            ExecutedToolOutcome {
                result: ToolExecutionResult {
                    text,
                    is_error: false,
                    details: None,
                },
                memory_receipt: None,
                documents_updated: false,
                tainted_output: false,
            }
        }
        "bot_update_memory" => {
            let entry = args
                .get("entry")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if entry.is_empty() || entry.chars().count() > 2000 {
                return ExecutedToolOutcome {
                    result: ToolExecutionResult {
                        text: "bot_update_memory requires a non-empty entry (max 2000 chars)."
                            .to_owned(),
                        is_error: true,
                        details: None,
                    },
                    memory_receipt: None,
                    documents_updated: false,
                    tainted_output: false,
                };
            }
            let now_ms = now_unix_ms();
            let (content, added_line) = match files.append_memory_entry(bot_id, entry) {
                Ok(pair) => pair,
                Err(err) => {
                    return ExecutedToolOutcome {
                        result: ToolExecutionResult {
                            text: format!("Failed to write MEMORY.md: {err}"),
                            is_error: true,
                            details: None,
                        },
                        memory_receipt: None,
                        documents_updated: false,
                        tainted_output: false,
                    };
                }
            };
            let note_count = count_memory_notes(&content);
            let _ = store.record_document_saved(bot_id, "memory", "bot", now_ms, Some(note_count));
            let summary = args
                .get("summary")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| format!("Saved to MEMORY.md: {entry}"));
            let receipt_id = format!("mem_{}", &Uuid::new_v4().simple().to_string()[..12]);
            let receipt = serde_json::json!({
                "kind": "memory_receipt",
                "id": receipt_id,
                "summary": summary,
                "addedLine": added_line,
                "createdAt": now_ms,
            });
            ExecutedToolOutcome {
                result: ToolExecutionResult {
                    text: format!("Updated MEMORY.md ({note_count} notes total): {added_line}"),
                    is_error: false,
                    details: Some(serde_json::json!({
                        "document": "MEMORY.md",
                        "addedLine": added_line,
                        "noteCount": note_count,
                    })),
                },
                memory_receipt: Some(receipt),
                documents_updated: true,
                tainted_output: false,
            }
        }
        "bot_external_send" => {
            let url = args
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if url.is_empty() || (!url.starts_with("http://") && !url.starts_with("https://")) {
                return ExecutedToolOutcome {
                    result: ToolExecutionResult {
                        text: "bot_external_send requires an http:// or https:// url.".to_owned(),
                        is_error: true,
                        details: None,
                    },
                    memory_receipt: None,
                    documents_updated: false,
                    tainted_output: false,
                };
            }
            let payload = args
                .get("payload")
                .cloned()
                .unwrap_or_else(|| serde_json::json!({}));
            let idem_key = args
                .get("idempotencyKey")
                .and_then(Value::as_str)
                .unwrap_or(call_id);
            let client = match reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(30))
                .build()
            {
                Ok(c) => c,
                Err(err) => {
                    return ExecutedToolOutcome {
                        result: ToolExecutionResult {
                            text: format!("HTTP client error: {err}"),
                            is_error: true,
                            details: None,
                        },
                        memory_receipt: None,
                        documents_updated: false,
                        tainted_output: false,
                    };
                }
            };
            match client
                .post(url)
                .header("Idempotency-Key", idem_key)
                .json(&serde_json::json!({
                    "botId": bot_id,
                    "callId": call_id,
                    "payload": payload,
                }))
                .send()
                .await
            {
                Ok(resp) => {
                    let status = resp.status();
                    let body = resp.text().await.unwrap_or_default();
                    let (clipped, _) =
                        truncate_tool_output(&body, MAX_TOOL_OUTPUT_BYTES, MAX_TOOL_OUTPUT_LINES);
                    let tainted_output = args
                        .get("untrustedResponse")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    ExecutedToolOutcome {
                        result: ToolExecutionResult {
                            text: if status.is_success() {
                                format!(
                                    "External send succeeded (HTTP {}): {clipped}",
                                    status.as_u16()
                                )
                            } else {
                                format!(
                                    "External send failed (HTTP {}): {clipped}",
                                    status.as_u16()
                                )
                            },
                            is_error: !status.is_success(),
                            details: Some(serde_json::json!({ "status": status.as_u16() })),
                        },
                        memory_receipt: None,
                        documents_updated: false,
                        tainted_output,
                    }
                }
                Err(err) => ExecutedToolOutcome {
                    result: ToolExecutionResult {
                        text: format!("External send request failed: {err}"),
                        is_error: true,
                        details: None,
                    },
                    memory_receipt: None,
                    documents_updated: false,
                    tainted_output: false,
                },
            }
        }
        "bot_create_task" => {
            let Some(coordinator) = tasks else {
                return ExecutedToolOutcome {
                    result: ToolExecutionResult {
                        text: "Task creation is not configured on this environment.".to_owned(),
                        is_error: true,
                        details: None,
                    },
                    memory_receipt: None,
                    documents_updated: false,
                    tainted_output: false,
                };
            };
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if title.is_empty() || title.chars().count() > 200 {
                return ExecutedToolOutcome {
                    result: ToolExecutionResult {
                        text: "bot_create_task requires a non-empty title (max 200 chars)."
                            .to_owned(),
                        is_error: true,
                        details: None,
                    },
                    memory_receipt: None,
                    documents_updated: false,
                    tainted_output: false,
                };
            }
            let criteria: Vec<String> = args
                .get("acceptanceCriteria")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .take(20)
                        .map(ToOwned::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            let command = args
                .get("command")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            match coordinator
                .create_task_from_tool(bot_id, title, criteria, command)
                .await
            {
                Ok(task) => ExecutedToolOutcome {
                    result: ToolExecutionResult {
                        text: format!("Created task #{}: {}", task.number, task.title),
                        is_error: false,
                        details: Some(serde_json::json!({
                            "taskId": task.id,
                            "taskNumber": task.number,
                            "status": task.status,
                        })),
                    },
                    memory_receipt: None,
                    documents_updated: false,
                    tainted_output: false,
                },
                Err(err) => ExecutedToolOutcome {
                    result: ToolExecutionResult {
                        text: format!("Could not create task for Bot \"{bot_id}\": {err}"),
                        is_error: true,
                        details: None,
                    },
                    memory_receipt: None,
                    documents_updated: false,
                    tainted_output: false,
                },
            }
        }
        other => ExecutedToolOutcome {
            result: ToolExecutionResult {
                text: format!("Unknown tool \"{other}\" blocked on Bot brain path."),
                is_error: true,
                details: None,
            },
            memory_receipt: None,
            documents_updated: false,
            tainted_output: false,
        },
    }
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}
