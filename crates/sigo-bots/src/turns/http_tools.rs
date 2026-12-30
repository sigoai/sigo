//! Tool calls of a model that Sigo reaches over HTTP: how its API declares tools, and how it asks for
//! a call. A subscription CLI gets the same tools through the MCP bridge.

use std::collections::BTreeMap;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sigo_types::id::ToolCallId;
use uuid::Uuid;

use crate::attachments::ModelPicture;

use super::provider::{BrainMessage, BrainToolSpec, ModelToolCall};
use super::store::ToolIdempotencyRecord;

/// The shape of the requests and answers of an endpoint.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HttpApi {
    AnthropicMessages,
    OpenAiCompletions,
}

impl HttpApi {
    /// The value of `content` in a message: plain text, or parts when pictures follow it.
    pub(crate) fn content(self, text: String, pictures: &[ModelPicture]) -> Value {
        if pictures.is_empty() {
            return text.into();
        }
        std::iter::once(json!({"type": "text", "text": text}))
            .chain(pictures.iter().map(|picture| self.picture(picture)))
            .collect()
    }

    /// One picture as a part of `content`. Claude Code takes the form of the Anthropic API.
    pub(crate) fn picture(self, picture: &ModelPicture) -> Value {
        let (media_type, data) = (picture.format.media_type(), STANDARD.encode(&picture.bytes));
        match self {
            Self::AnthropicMessages => json!({
                "type": "image",
                "source": {"type": "base64", "media_type": media_type, "data": data},
            }),
            Self::OpenAiCompletions => json!({
                "type": "image_url",
                "image_url": {"url": format!("data:{media_type};base64,{data}")},
            }),
        }
    }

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
}

/// Tool arguments can be split arbitrarily across events. Only a finished answer may run them.
#[derive(Default)]
pub(super) struct StreamedCalls {
    calls: BTreeMap<u64, (String, String)>,
    cut: bool,
}

impl StreamedCalls {
    pub(super) fn record(&mut self, api: HttpApi, event: &Value) {
        let index_of = |part: &Value| part.get("index").and_then(Value::as_u64).unwrap_or(0);
        self.cut |= api.is_cut(event);
        match api {
            HttpApi::AnthropicMessages => {
                let index = index_of(event);
                if text(event, "/content_block/type") == "tool_use" {
                    let name = text(event, "/content_block/name").to_owned();
                    self.calls.insert(index, (name, String::new()));
                } else if let Some((_, input)) = self.calls.get_mut(&index) {
                    input.push_str(text(event, "/delta/partial_json"));
                }
            }
            HttpApi::OpenAiCompletions => {
                let asked = event.pointer("/choices/0/delta/tool_calls");
                for part in asked.and_then(Value::as_array).into_iter().flatten() {
                    let (name, input) = self.calls.entry(index_of(part)).or_default();
                    name.push_str(text(part, "/function/name"));
                    input.push_str(text(part, "/function/arguments"));
                }
            }
        }
    }

    pub(super) fn finish(self) -> Vec<ModelToolCall> {
        let calls = self
            .calls
            .into_values()
            .filter_map(|(name, input)| call(&name, written(&Value::String(input))))
            .collect();
        without_cut_call(calls, self.cut)
    }
}

fn text<'a>(value: &'a Value, at: &str) -> &'a str {
    value
        .pointer(at)
        .and_then(Value::as_str)
        .unwrap_or_default()
}

/// What the endpoint reads of a message, whose own words are `words`. The results of tools are text, as they are for a CLI: the
/// conversation holds no request that a structured result could answer.
pub(crate) fn message_text(message: &BrainMessage, words: String) -> String {
    if matches!(message.role.as_str(), "user" | "assistant") {
        return words;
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

    fn streamed(api: HttpApi, events: &[Value]) -> Vec<ModelToolCall> {
        let mut calls = StreamedCalls::default();
        for event in events {
            calls.record(api, event);
        }
        calls.finish()
    }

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
        assert_eq!(
            asked(&streamed(HttpApi::AnthropicMessages, &events)),
            expected
        );

        let part = |index: u32, function: Value| json!({ "choices": [{ "delta": { "tool_calls": [{ "index": index, "function": function }] } }] });
        let events = [
            part(0, json!({ "name": "find", "arguments": "" })),
            part(0, json!({ "arguments": "{\"query\":" })),
            part(0, json!({ "arguments": "\"create issue\"}" })),
            part(1, json!({ "name": "list" })),
        ];
        assert_eq!(
            asked(&streamed(HttpApi::OpenAiCompletions, &events)),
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
        for (calls, runs) in [
            (openai([whole, whole], "tool_calls"), [true, true]),
            (openai([whole, whole], "length"), [true, false]),
            (openai(["{\"query", "[1]"], "tool_calls"), [false, false]),
            (
                HttpApi::AnthropicMessages.calls_in(&anthropic),
                [true, false],
            ),
            (streamed(HttpApi::AnthropicMessages, &events), [true, false]),
        ] {
            let found: Vec<bool> = calls
                .iter()
                .map(|call| reason_not_to_run(call, false).is_none())
                .collect();
            assert_eq!(found, runs, "{calls:?}");
        }
    }
}
