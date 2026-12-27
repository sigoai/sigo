//! Tool calls of a model that Sigo reaches over HTTP: how its API declares tools, and how it asks for
//! a call. A subscription CLI gets the same tools through the MCP bridge.

use std::collections::BTreeMap;

use serde_json::{Value, json};
use sigo_types::id::ToolCallId;
use uuid::Uuid;

use super::provider::{BrainMessage, BrainToolSpec, ModelToolCall};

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

    /// The tool calls in a whole answer.
    pub(crate) fn calls_in(self, answer: &Value) -> Vec<ModelToolCall> {
        let list = |at: &str| {
            answer
                .pointer(at)
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
        };
        match self {
            Self::AnthropicMessages => list("/content")
                .filter(|block| text(block, "/type") == "tool_use")
                .filter_map(|block| {
                    let input = block.get("input").cloned().unwrap_or_default();
                    call(text(block, "/name"), input)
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
        }
    }

    /// The tool calls in an answer that came as server-sent events.
    pub(crate) fn calls_in_events(self, body: &str) -> Vec<ModelToolCall> {
        let index_of = |part: &Value| part.get("index").and_then(Value::as_u64).unwrap_or(0);
        let mut calls: BTreeMap<u64, (String, String)> = BTreeMap::new();
        let events = body
            .lines()
            .filter_map(|line| line.strip_prefix("data:"))
            .filter_map(|data| serde_json::from_str::<Value>(data.trim()).ok());
        for event in events {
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
        calls
            .into_values()
            .filter_map(|(name, input)| call(&name, written(&Value::String(input))))
            .collect()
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

/// Whether an endpoint turned a request down because its model takes no tools.
pub(crate) fn takes_no_tools(status: u16, body: &str) -> bool {
    let body = body.to_ascii_lowercase();
    matches!(status, 400 | 404 | 422)
        && (body.contains("not support tool")
            || body.contains("support tool use")
            || body.contains("not support function"))
}

/// Endpoints may count their ids from the start in every answer, so each call gets one of its own.
fn call(name: &str, arguments: Value) -> Option<ModelToolCall> {
    let id: ToolCallId = format!("http_{}", Uuid::new_v4().simple()).parse().ok()?;
    (!name.is_empty()).then(|| ModelToolCall {
        id,
        name: name.to_owned(),
        arguments: if arguments.is_object() {
            arguments
        } else {
            json!({})
        },
    })
}

/// Arguments that the model wrote as JSON in a string. What cannot be read becomes empty, and the
/// tool then says what it needs.
fn written(arguments: &Value) -> Value {
    arguments
        .as_str()
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or_else(|| arguments.clone())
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
    fn only_a_model_without_tools_is_asked_again_without_them() {
        assert!(takes_no_tools(
            400,
            "registry.ollama.ai/library/x does not support tools"
        ));
        assert!(takes_no_tools(
            404,
            "No endpoints found that support tool use"
        ));
        assert!(!takes_no_tools(400, "tools.0.input_schema: invalid"));
        assert!(!takes_no_tools(500, "does not support tools"));
    }
}
