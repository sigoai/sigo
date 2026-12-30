//! Pi's transcript lines, as entries (ADR-0102).
//!
//! A line names the one it follows (`parentId`). Pi only appends, so after a rewind a second line follows the same one.

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};
use sigo_types::id::ProviderToolId;

use crate::claude::transcript::{
    TOOL_OUTPUT_MAX_CHARS, cut_output, first_string_value, input_lines, kept_hunks,
    parse_todo_plan, text_change_hunks, text_of_content,
};
use crate::codex::transcript::unified_hunks;
use crate::constants::truncate_chars;
use crate::log::Line;
use crate::model::{
    CommandEntry, CommandOutputEntry, Entry, MessageEntry, MessageKind, NoticeEntry, NoticeTone,
    PlanTaskStatus, ThinkingEntry, ToolCallEntry, ToolHunk, ToolKind, ToolResultEntry,
    ToolResultStatus,
};

const SUMMARY_MAX_CHARS: usize = 512;

#[derive(Default)]
pub(crate) struct PiLineParser {
    cwd: String,
    /// What stands before a line that shows nothing, by its id. A message after a new model follows the line about the
    /// model, and a rewind has to see that both follow the same answer.
    hidden: HashMap<String, String>,
    /// What a `write` that has no result yet writes.
    written: HashMap<String, String>,
    /// Plan tool calls already emitted from `answer`, whose successful `toolResult` is skipped.
    plan_calls: HashSet<String>,
    /// Stateful `todo` extension tool calls whose `toolResult.details.todos` carries the full plan.
    todo_calls: HashSet<String>,
}

impl PiLineParser {
    pub(crate) fn parse(&mut self, line: &str) -> Line {
        let Ok(Value::Object(line)) = serde_json::from_str::<Value>(line) else {
            return Line::Malformed;
        };
        let text = |key: &str| line.get(key).and_then(Value::as_str);
        let Some(kind) = text("type") else {
            return Line::Malformed;
        };
        if kind == "session" {
            text("cwd").unwrap_or_default().clone_into(&mut self.cwd);
            return Line::Ignored;
        }
        let Some(id) = text("id") else {
            return Line::Unknown;
        };
        let at = text("timestamp").map(ToOwned::to_owned);
        let before = text("parentId").unwrap_or_default();
        let before = self
            .hidden
            .get(before)
            .map_or(before, String::as_str)
            .to_owned();
        let entries = match kind {
            "message" => line
                .get("message")
                .and_then(Value::as_object)
                .map(|message| self.message(id, message, at.as_ref()))
                .unwrap_or_default(),
            "compaction" => vec![Entry::Message(MessageEntry {
                id: id.to_owned(),
                kind: MessageKind::Compaction,
                text: text("summary").unwrap_or_default().to_owned(),
                at,
                ..Default::default()
            })],
            "custom" => parse_custom_plan(id, &line, at).into_iter().collect(),
            _ => Vec::new(),
        };
        if entries.is_empty() {
            self.hidden.insert(id.to_owned(), before);
            return Line::Ignored;
        }
        Line::Entries {
            entries,
            branch: Some(before),
        }
    }

    fn message(
        &mut self,
        id: &str,
        message: &Map<String, Value>,
        at: Option<&String>,
    ) -> Vec<Entry> {
        let at = at.cloned();
        let text = |key: &str| message.get(key).and_then(Value::as_str);
        match text("role") {
            Some("user") => {
                let words = as_typed(&text_of_content(message.get("content")));
                vec![Entry::Message(MessageEntry {
                    id: id.to_owned(),
                    kind: MessageKind::User,
                    text: words,
                    at,
                    ..Default::default()
                })]
            }
            Some("assistant") => self.answer(id, message, at.as_ref()),
            Some("toolResult") => self.result(id, message, at).into_iter().collect(),
            Some("bashExecution") => {
                let hidden = message.get("excludeFromContext") == Some(&Value::Bool(true));
                let mark = if hidden { "!!" } else { "!" };
                vec![
                    Entry::Command(CommandEntry {
                        id: id.to_owned(),
                        text: format!("{mark}{}", text("command").unwrap_or_default()),
                        at: at.clone(),
                    }),
                    Entry::CommandOutput(CommandOutputEntry {
                        id: format!("{id}:output"),
                        text: cut_output(text("output").unwrap_or_default()).0,
                        at,
                    }),
                ]
            }
            _ => Vec::new(),
        }
    }

    fn answer(
        &mut self,
        id: &str,
        message: &Map<String, Value>,
        at: Option<&String>,
    ) -> Vec<Entry> {
        let mut entries = Vec::new();
        let blocks = message.get("content").and_then(Value::as_array);
        for (place, block) in blocks.into_iter().flatten().enumerate() {
            let id = format!("{id}:{place}");
            let text = |key: &str| block.get(key).and_then(Value::as_str).unwrap_or_default();
            match text("type") {
                "text" if !text("text").trim().is_empty() => {
                    entries.push(Entry::Message(MessageEntry {
                        id,
                        kind: MessageKind::Assistant,
                        text: text("text").to_owned(),
                        at: at.cloned(),
                        ..Default::default()
                    }));
                }
                "thinking" => entries.push(Entry::Thinking(ThinkingEntry {
                    id,
                    text: text("thinking").to_owned(),
                    at: at.cloned(),
                })),
                "toolCall" => {
                    let Ok(call) = text("id").parse::<ProviderToolId>() else {
                        continue;
                    };
                    let none = Map::new();
                    let input = block
                        .get("arguments")
                        .and_then(Value::as_object)
                        .unwrap_or(&none);
                    let name = text("name");
                    if matches!(
                        name,
                        "todowrite" | "TodoWrite" | "update_plan" | "update_steps"
                    ) && let Some(items) = plan_items(input)
                        && let Some(plan) = parse_todo_plan(id.clone(), items, at.cloned())
                    {
                        self.plan_calls.insert(call.as_str().to_owned());
                        entries.push(Entry::Plan(plan));
                        continue;
                    }
                    if name == "todo"
                        && input
                            .get("action")
                            .and_then(Value::as_str)
                            .is_some_and(|a| matches!(a, "list" | "add" | "toggle" | "clear"))
                    {
                        self.todo_calls.insert(call.as_str().to_owned());
                        continue;
                    }
                    if name == "write"
                        && let Some(content) = input.get("content").and_then(Value::as_str)
                    {
                        self.written
                            .insert(call.as_str().to_owned(), content.to_owned());
                    }
                    entries.push(Entry::ToolCall(ToolCallEntry {
                        id,
                        at: at.cloned(),
                        ..tool_call(call, name, input, &self.cwd)
                    }));
                }
                _ => {}
            }
        }
        let notice = |text: &str, tone| {
            Entry::Notice(NoticeEntry {
                id: format!("{id}:end"),
                text: truncate_chars(text, SUMMARY_MAX_CHARS),
                tone,
                at: at.cloned(),
                ..Default::default()
            })
        };
        match message.get("stopReason").and_then(Value::as_str) {
            Some("aborted") => entries.push(notice("Stopped", NoticeTone::Stopped)),
            Some("error") => {
                let why = message.get("errorMessage").and_then(Value::as_str);
                entries.push(notice(
                    why.unwrap_or("The model did not answer"),
                    NoticeTone::Failed,
                ));
            }
            _ => {}
        }
        entries
    }

    fn result(
        &mut self,
        id: &str,
        message: &Map<String, Value>,
        at: Option<String>,
    ) -> Option<Entry> {
        let call = message.get("toolCallId")?.as_str()?;
        let failed = message.get("isError") == Some(&Value::Bool(true));
        if self.plan_calls.remove(call) && !failed {
            return None;
        }
        let was_todo = self.todo_calls.remove(call);
        if !failed
            && let Some(details) = message.get("details").and_then(Value::as_object)
            && let Some(items) = plan_items(details)
            && let Some(plan) = parse_todo_plan(id.to_owned(), items, at.clone())
        {
            return Some(Entry::Plan(plan));
        }
        if was_todo && !failed {
            return None;
        }
        let whole = text_of_content(message.get("content"));
        let (printed, exit_code) = without_exit_code(&whole);
        let written = self.written.remove(call).filter(|_| !failed);
        let patch = message
            .get("details")
            .and_then(|details| details.get("patch")?.as_str());
        let (hunks, added, removed) = kept_hunks(changes(patch, written.as_deref()));
        let (text, line_count) = cut_output(printed);
        Some(Entry::ToolResult(ToolResultEntry {
            id: id.to_owned(),
            status: if failed && whole.trim_end().ends_with("Command aborted") {
                ToolResultStatus::Interrupted
            } else if failed {
                ToolResultStatus::Failed
            } else {
                ToolResultStatus::Done
            },
            text,
            line_count,
            exit_code,
            hunks,
            added,
            removed,
            at,
            ..ToolResultEntry::new(call.parse().ok()?)
        }))
    }
}

/// Extracts a plan task array from a tool input, tool result details, or custom entry data.
fn plan_items(obj: &Map<String, Value>) -> Option<&Value> {
    obj.get("todos")
        .or_else(|| obj.get("plan"))
        .or_else(|| obj.get("steps"))
}

/// Parses Pi's `custom` session entries persisted by plan/todo extensions (`plan-mode`).
fn parse_custom_plan(id: &str, line: &Map<String, Value>, at: Option<String>) -> Option<Entry> {
    let custom_type = line.get("customType").and_then(Value::as_str)?;
    if !matches!(custom_type, "plan-mode" | "plan" | "todo") {
        return None;
    }
    let data = line.get("data").and_then(Value::as_object)?;
    let mut plan = parse_todo_plan(id.to_owned(), plan_items(data)?, at)?;
    // Pi's plan-mode extension marks steps only as completed/not completed; when executing,
    // the first incomplete step is the active one.
    if data.get("executing").and_then(Value::as_bool) == Some(true)
        && !plan
            .tasks
            .iter()
            .any(|task| task.status == PlanTaskStatus::InProgress)
        && let Some(next) = plan
            .tasks
            .iter_mut()
            .find(|task| task.status == PlanTaskStatus::Pending)
    {
        next.status = PlanTaskStatus::InProgress;
    }
    Some(Entry::Plan(plan))
}

/// The lines a tool changed, from its patch or from the whole new file.
///
/// shortcut: neither Pi nor `OpenCode` says what a file that is written whole had before, so its old lines are not
/// counted; read them once an agent records them.
pub(crate) fn changes(patch: Option<&str>, written: Option<&str>) -> Vec<ToolHunk> {
    match (patch, written) {
        (Some(patch), _) => unified_hunks(patch),
        (None, Some(written)) => text_change_hunks(None, written),
        (None, None) => Vec::new(),
    }
}

/// Pi puts the text of a skill into the message that calls it: `/skill:name words`.
fn as_typed(text: &str) -> String {
    let typed = || {
        let rest = text.strip_prefix("<skill name=\"")?;
        let (name, rest) = rest.split_once('"')?;
        let (_, words) = rest.split_once("\n</skill>")?;
        Some(
            format!("/skill:{name} {}", words.trim())
                .trim_end()
                .to_owned(),
        )
    };
    typed().unwrap_or_else(|| text.to_owned())
}

/// Pi writes how a command ended below what it printed: `Command exited with code 1`.
fn without_exit_code(output: &str) -> (&str, Option<i32>) {
    let read = || {
        let (printed, end) = output.trim_end().rsplit_once('\n').unwrap_or(("", output));
        let code = end.strip_prefix("Command exited with code ")?;
        Some((printed.trim_end(), Some(code.trim().parse().ok()?)))
    };
    read().unwrap_or((output, None))
}

/// A call of Pi or `OpenCode`, whose own tools have the same names for the same things.
pub(crate) fn tool_call(
    call: ProviderToolId,
    name: &str,
    input: &Map<String, Value>,
    cwd: &str,
) -> ToolCallEntry {
    let (tool, subject) = match name {
        "bash" | "shell" => (ToolKind::Command, "command"),
        "read" | "ls" => (ToolKind::File, "path"),
        "write" | "edit" | "apply_patch" => (ToolKind::Edit, "path"),
        "grep" | "find" | "glob" => (ToolKind::Search, "pattern"),
        "websearch" => (ToolKind::Search, "query"),
        "subagent" => (ToolKind::Agent, "description"),
        "webfetch" => (ToolKind::Other, "url"),
        _ => (ToolKind::Other, ""),
    };
    let text = |key: &str| {
        let text = input.get(key).and_then(Value::as_str);
        text.filter(|text| !text.is_empty())
    };
    let subject = text(subject).or_else(|| {
        (tool == ToolKind::Other)
            .then(|| first_string_value(input))
            .flatten()
    });
    let here = |path: &str| -> String {
        let inside = path
            .strip_prefix(cwd)
            .and_then(|path| path.strip_prefix('/'));
        inside
            .filter(|_| !cwd.is_empty())
            .unwrap_or(path)
            .to_owned()
    };
    let is_file = matches!(tool, ToolKind::File | ToolKind::Edit);
    ToolCallEntry {
        tool,
        name: truncate_chars(name, 256),
        text: truncate_chars(
            &subject.map_or_else(String::new, |subject| {
                if is_file {
                    here(subject)
                } else {
                    subject.to_owned()
                }
            }),
            TOOL_OUTPUT_MAX_CHARS,
        ),
        scope: text("path")
            .filter(|_| tool == ToolKind::Search)
            .map(|path| truncate_chars(&here(path), 4096)),
        file: subject.filter(|_| is_file).and_then(|path| {
            let whole = if path.starts_with('/') {
                path.to_owned()
            } else {
                format!("{cwd}/{}", path.trim_start_matches("./"))
            };
            (whole.starts_with('/') && whole.len() <= 4096 && !path.starts_with('~'))
                .then_some(whole)
        }),
        input: if tool == ToolKind::Other {
            input_lines(input)
        } else {
            Vec::new()
        },
        description: text("description")
            .filter(|_| tool == ToolKind::Command)
            .map(|words| truncate_chars(words, 256)),
        agent_type: text("agent")
            .filter(|_| tool == ToolKind::Agent)
            .map(|agent| truncate_chars(agent, 256)),
        ..ToolCallEntry::new(call)
    }
}
