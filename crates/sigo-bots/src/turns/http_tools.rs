//! Tool calls of a model that Sigo reaches over HTTP: how its API declares tools, and how it asks for
//! a call. A subscription CLI gets the same tools through the MCP bridge.

use std::collections::BTreeMap;

use serde_json::{Value, json};
use sigo_types::id::ToolCallId;
use uuid::Uuid;

use super::provider::{BrainMessage, BrainToolSpec, ModelToolCall};
use super::store::ToolIdempotencyRecord;

/// The shape of the requests and answers of an endpoint.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HttpApi {
    AnthropicMessages,
    OpenAiCompletions,
}

impl HttpApi {
    /// The value of `tools` in a request.
    pub(crate) fn declare(self, tools: &[BrainToolSpec]) -> Value {
        tools
            .iter()
            .map(|tool| match self {
                Self::AnthropicMessages => json!({
                    "name": tool.name,
                    "description": tool.description,
                    "input_schema": tool.parameters,
                }),
                Self::OpenAiCompletions => json!({
                    "type": "function",
                    "function": {
                        "name": tool.name,
                        "description": tool.description,
                        "parameters": tool.parameters,
                    },
                }),
            })
            .collect()
    }

    /// Whether an answer, or one event of it, says that it ended at its length limit.
    fn is_cut(self, answer: &Value) -> bool {
        match self {
            Self::AnthropicMessages => ["/stop_reason", "/delta/stop_reason"]
                .iter()
                .any(|at| text(answer, at) == "max_tokens"),
            Self::OpenAiCompletions => text(answer, "/choices/0/finish_reason") == "length",
        }
    }

    /// The tool calls in a whole answer.
    pub(crate) fn calls_in(self, answer: &Value) -> Vec<ModelToolCall> {
        let list = |at: &str| {
            answer
                .pointer(at)
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
        };
        let calls = match self {
            Self::AnthropicMessages => list("/content")
                .filter(|block| text(block, "/type") == "tool_use")
                .filter_map(|block| {
                    let input = block.get("input").unwrap_or(&Value::Null);
                    call(text(block, "/name"), written(input))
                })
                .collect(),
            Self::OpenAiCompletions => list("/choices/0/message/tool_calls")
                .filter_map(|asked| {
                    let arguments = asked.pointer("/function/arguments");
                    call(
                        text(asked, "/function/name"),
                        written(arguments.unwrap_or(&Value::Null)),
                    )
                })
                .collect(),
        };
        without_cut_call(calls, self.is_cut(answer))
    }

    /// The tool calls in an answer that came as server-sent events.
    pub(crate) fn calls_in_events(self, body: &str) -> Vec<ModelToolCall> {
        let index_of = |part: &Value| part.get("index").and_then(Value::as_u64).unwrap_or(0);
        let mut calls: BTreeMap<u64, (String, String)> = BTreeMap::new();
        let events = body
            .lines()
            .filter_map(|line| line.strip_prefix("data:"))
            .filter_map(|data| serde_json::from_str::<Value>(data.trim()).ok());
        let mut cut = false;
        for event in events {
            cut |= self.is_cut(&event);
            match self {
                Self::AnthropicMessages => {
                    let index = index_of(&event);
                    if text(&event, "/content_block/type") == "tool_use" {
                        let name = text(&event, "/content_block/name").to_owned();
                        calls.insert(index, (name, String::new()));
                    } else if let Some((_, input)) = calls.get_mut(&index) {
                        input.push_str(text(&event, "/delta/partial_json"));
                    }
                }
                Self::OpenAiCompletions => {
                    let asked = event.pointer("/choices/0/delta/tool_calls");
                    for part in asked.and_then(Value::as_array).into_iter().flatten() {
                        let (name, input) = calls.entry(index_of(part)).or_default();
                        name.push_str(text(part, "/function/name"));
                        input.push_str(text(part, "/function/arguments"));
                    }
                }
            }
        }
        let calls = calls
            .into_values()
            .filter_map(|(name, input)| call(&name, written(&Value::String(input))))
            .collect();
        without_cut_call(calls, cut)
    }
}

fn text<'a>(value: &'a Value, at: &str) -> &'a str {
    value
        .pointer(at)
        .and_then(Value::as_str)
        .unwrap_or_default()
}

/// What the endpoint reads of a message. The results of tools are text, as they are for a CLI: the
/// conversation holds no request that a structured result could answer.
pub(crate) fn message_text(message: &BrainMessage) -> String {
    if matches!(message.role.as_str(), "user" | "assistant") {
        return message.text.clone();
    }
    let name = message.tool_name.as_deref().unwrap_or("tool");
    format!("[ToolResult {name}]: {}", message.text)
}

/// Longest part of the arguments of a call that its result repeats.
const MAX_NAMED_ARGS_CHARS: usize = 500;

/// Puts the arguments of each call beside the name in its result. The request holds no calls, and the
/// model may have asked for one tool several times.
pub(crate) fn name_calls(
    mut messages: Vec<BrainMessage>,
    calls: &[ToolIdempotencyRecord],
) -> Vec<BrainMessage> {
    for message in &mut messages {
        let call = message
            .tool_call_id
            .as_ref()
            .and_then(|id| calls.iter().find(|call| call.pi_tool_call_id == *id));
        if let (Some(call), Some(name)) = (call, &mut message.tool_name) {
            name.push(' ');
            name.extend(call.args_json.chars().take(MAX_NAMED_ARGS_CHARS));
            if call.args_json.chars().nth(MAX_NAMED_ARGS_CHARS).is_some() {
                name.push_str("...");
            }
        }
    }
    messages
}

/// Why a call that the model asked for cannot run, in words for the model. `parked` says that a call
/// before it in the same answer waits for the owner.
pub(crate) fn reason_not_to_run(call: &ModelToolCall, parked: bool) -> Option<String> {
    let name = &call.name;
    if parked {
        return Some(format!(
            "\"{name}\" did not run: the call before it had to wait for the owner. Call it again if it is still needed."
        ));
    }
    (!call.arguments.is_object()).then(|| {
        format!(
            "\"{name}\" did not run: its arguments were cut off or are no JSON object. Send the whole call again, and make it shorter if it was long."
        )
    })
}

/// Endpoints may count their ids from the start in every answer, so each call gets one of its own.
fn call(name: &str, arguments: Value) -> Option<ModelToolCall> {
    let id: ToolCallId = format!("http_{}", Uuid::new_v4().simple()).parse().ok()?;
    (!name.is_empty()).then(|| ModelToolCall {
        id,
        name: name.to_owned(),
        arguments,
    })
}

/// Arguments that the model wrote as JSON in a string. A tool that takes nothing may get none. What
/// cannot be read stays a string, and [`reason_not_to_run`] then tells the model.
fn written(arguments: &Value) -> Value {
    match arguments {
        Value::Null => json!({}),
        Value::String(raw) if raw.trim().is_empty() => json!({}),
        Value::String(raw) => serde_json::from_str(raw).unwrap_or_else(|_| arguments.clone()),
        _ => arguments.clone(),
    }
}

/// An answer that reached its length limit ends within its last call, whose arguments may look whole.
fn without_cut_call(mut calls: Vec<ModelToolCall>, cut: bool) -> Vec<ModelToolCall> {
    if cut && let Some(last) = calls.last_mut() {
        last.arguments = Value::Null;
    }
    calls
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked(calls: &[ModelToolCall]) -> Vec<(&str, &Value)> {
        calls
            .iter()
            .map(|call| (call.name.as_str(), &call.arguments))
            .collect()
    }

    #[test]
    fn both_apis_ask_for_calls_whole_and_in_events() {
        let input = json!({ "query": "create issue" });
        let expected = vec![("find", &input), ("list", &Value::Null)];
        let empty = json!({});
        let expected: Vec<_> = expected
            .into_iter()
            .map(|(name, input)| (name, if input.is_null() { &empty } else { input }))
            .collect();

        let anthropic = HttpApi::AnthropicMessages.calls_in(&json!({ "content": [
            { "type": "text", "text": "Looking." },
            { "type": "tool_use", "id": "a", "name": "find", "input": input },
            { "type": "tool_use", "id": "b", "name": "list", "input": {} },
        ]}));
        assert_eq!(asked(&anthropic), expected);
        assert_ne!(anthropic[0].id, anthropic[1].id);

        let openai = HttpApi::OpenAiCompletions.calls_in(&json!({ "choices": [{ "message": {
            "content": null,
            "tool_calls": [
                { "id": "call_0", "function": { "name": "find", "arguments": input.to_string() } },
                { "id": "call_0", "function": { "name": "list", "arguments": "" } },
            ]
        }}]}));
        assert_eq!(asked(&openai), expected);
        assert_ne!(openai[0].id, openai[1].id);

        let events = [
            json!({ "type": "content_block_start", "index": 1, "content_block": { "type": "tool_use", "name": "find" } }),
            json!({ "type": "content_block_delta", "index": 1, "delta": { "type": "input_json_delta", "partial_json": "{\"query\":" } }),
            json!({ "type": "content_block_delta", "index": 1, "delta": { "type": "input_json_delta", "partial_json": "\"create issue\"}" } }),
            json!({ "type": "content_block_start", "index": 2, "content_block": { "type": "tool_use", "name": "list" } }),
        ];
        let body = events.map(|event| format!("data: {event}\n\n")).concat();
        assert_eq!(
            asked(&HttpApi::AnthropicMessages.calls_in_events(&body)),
            expected
        );

        let part = |index: u32, function: Value| json!({ "choices": [{ "delta": { "tool_calls": [{ "index": index, "function": function }] } }] });
        let events = [
            part(0, json!({ "name": "find", "arguments": "" })),
            part(0, json!({ "arguments": "{\"query\":" })),
            part(0, json!({ "arguments": "\"create issue\"}" })),
            part(1, json!({ "name": "list" })),
        ];
        let body = events.map(|event| format!("data: {event}\n\n")).concat() + "data: [DONE]\n";
        assert_eq!(
            asked(&HttpApi::OpenAiCompletions.calls_in_events(&body)),
            expected
        );
    }

    #[test]
    fn a_call_at_the_length_limit_or_with_unreadable_arguments_does_not_run() {
        let whole = r#"{"query":"issue"}"#;
        let openai = |arguments: [&str; 2], finish: &str| {
            let calls = arguments
                .map(|written| json!({ "function": { "name": "find", "arguments": written } }));
            let answer = json!({ "choices": [{
                "finish_reason": finish, "message": { "tool_calls": calls }
            }]});
            HttpApi::OpenAiCompletions.calls_in(&answer)
        };
        let block = json!({ "type": "tool_use", "name": "find", "input": {} });
        let anthropic = json!({ "stop_reason": "max_tokens", "content": [block, block] });
        let events = [
            json!({ "index": 0, "content_block": { "type": "tool_use", "name": "find" } }),
            json!({ "index": 1, "content_block": { "type": "tool_use", "name": "find" } }),
            json!({ "type": "message_delta", "delta": { "stop_reason": "max_tokens" } }),
        ];
        let events = events.map(|event| format!("data: {event}\n\n")).concat();
        for (calls, runs) in [
            (openai([whole, whole], "tool_calls"), [true, true]),
            (openai([whole, whole], "length"), [true, false]),
            (openai(["{\"query", "[1]"], "tool_calls"), [false, false]),
            (
                HttpApi::AnthropicMessages.calls_in(&anthropic),
                [true, false],
            ),
            (
                HttpApi::AnthropicMessages.calls_in_events(&events),
                [true, false],
            ),
        ] {
            let found: Vec<bool> = calls
                .iter()
                .map(|call| reason_not_to_run(call, false).is_none())
                .collect();
            assert_eq!(found, runs, "{calls:?}");
        }
    }
}
