//! `OpenCode`'s records, as entries, and the permission it waits for (ADR-0102).

use std::collections::HashMap;
use std::path::Path;

use serde_json::{Map, Value};
use sigo_types::id::{CliSessionId, ProviderToolId};
use sigo_types::time::{UnixMs, format_rfc3339_millis};

use super::store::{Record, open_calls};
use crate::claude::transcript::{
    EVERY_MATCH, change_file, cut_output, kept_hunks, parse_ask_input, parse_todo_plan,
};
use crate::constants::truncate_chars;
use crate::hooks::HookReport;
use crate::look::{List, Look, same_words};
use crate::model::{
    CommandEntry, CommandOutputEntry, Entry, MessageEntry, MessageKind, NoticeEntry, NoticeTone,
    PermissionEntry, ThinkingEntry, ToolCallEntry, ToolResultEntry, ToolResultStatus,
};
use crate::pi::transcript::{changes, tool_call};

const SUMMARY_MAX_CHARS: usize = 512;

fn text<'a>(value: &'a Value, path: &str) -> &'a str {
    value
        .pointer(path)
        .and_then(Value::as_str)
        .unwrap_or_default()
}

/// The time at `path`, or `before` without one.
fn time(value: &Value, path: &str, before: i64) -> String {
    let at = value
        .pointer(path)
        .and_then(Value::as_i64)
        .unwrap_or(before);
    format_rfc3339_millis(UnixMs(at))
}

pub(super) fn entries(records: &[Record], directory: &str) -> Vec<Entry> {
    let mut entries = Vec::new();
    // The calls that started a subagent, by its session.
    let mut started: HashMap<&str, ProviderToolId> = HashMap::new();
    let mut rests = true;
    let mut failed = false;
    for record in records {
        let id = record.id.clone();
        let at = Some(time(&record.data, "/time/created", record.at));
        let message = |kind, words: &str| {
            Entry::Message(MessageEntry {
                id: record.id.clone(),
                kind,
                text: words.to_owned(),
                at: at.clone(),
                ..Default::default()
            })
        };
        let notice = |words: &str, tone| NoticeEntry {
            id: format!("{}:end", record.id),
            text: truncate_chars(words, SUMMARY_MAX_CHARS),
            tone,
            at: at.clone(),
            ..Default::default()
        };
        match record.kind.as_str() {
            "user" => {
                entries.push(message(MessageKind::User, text(&record.data, "/text")));
                (rests, failed) = (false, false);
            }
            "assistant" => {
                for (place, part) in record.parts.iter().enumerate() {
                    if text(part, "/type") == "tool" && text(part, "/name") == "subagent" {
                        let call = text(part, "/id").parse().ok();
                        started.extend(
                            call.map(|call| (text(part, "/state/metadata/sessionID"), call)),
                        );
                    }
                    // The last words of an answer are as old as its end.
                    let ended = (place + 1 == record.parts.len())
                        .then(|| time(&record.data, "/time/completed", record.at));
                    let id = format!("{id}:{place}");
                    entries.extend(answer_part(id, part, record.at, ended, directory));
                }
                // The record that ends the turn says that it was stopped.
                let why = text(&record.data, "/error/message");
                if !why.is_empty() && text(&record.data, "/error/type") != "aborted" {
                    entries.push(Entry::Notice(notice(why, NoticeTone::Failed)));
                    failed = true;
                }
            }
            "idle" => {
                match text(&record.data, "/outcome") {
                    "interrupted" => {
                        entries.push(Entry::Notice(notice("Stopped", NoticeTone::Stopped)));
                    }
                    "failed" if !failed => {
                        let why = Some(text(&record.data, "/error/message"));
                        let why = why.filter(|why| !why.is_empty());
                        entries.push(Entry::Notice(notice(
                            why.unwrap_or("The model did not answer"),
                            NoticeTone::Failed,
                        )));
                    }
                    _ => {}
                }
                rests = true;
            }
            "shell" => {
                entries.push(Entry::Command(CommandEntry {
                    id: id.clone(),
                    text: format!("!{}", text(&record.data, "/command")),
                    at: at.clone(),
                }));
                if record.data.get("output").is_some() {
                    entries.push(Entry::CommandOutput(CommandOutputEntry {
                        id: format!("{id}:output"),
                        text: cut_output(text(&record.data, "/output/output")).0,
                        at: Some(time(&record.data, "/time/completed", record.at)),
                    }));
                }
            }
            "compaction" if text(&record.data, "/status") == "completed" => {
                entries.push(message(
                    MessageKind::Compaction,
                    text(&record.data, "/summary"),
                ));
            }
            // A subagent that went on in the background has ended.
            "synthetic" if text(&record.data, "/metadata/source") == "subagent" => {
                let whole = text(&record.data, "/text").trim();
                let result = whole
                    .split_once(">\n")
                    .and_then(|(_, rest)| rest.strip_suffix("</background-result>"))
                    .unwrap_or(whole);
                let tone = match text(&record.data, "/metadata/state") {
                    "completed" => NoticeTone::Done,
                    _ => NoticeTone::Failed,
                };
                entries.push(Entry::Notice(NoticeEntry {
                    mid_turn: !rests,
                    tool_use_id: started
                        .get(text(&record.data, "/metadata/childID"))
                        .cloned(),
                    result: Some(cut_output(result.trim()).0),
                    ..notice(text(&record.data, "/description"), tone)
                }));
                rests = false;
            }
            _ => {}
        }
    }
    entries
}

fn answer_part(
    id: String,
    part: &Value,
    before: i64,
    ended: Option<String>,
    directory: &str,
) -> Vec<Entry> {
    let at = Some(time(part, "/time/created", before));
    let words = text(part, "/text");
    match text(part, "/type") {
        "text" if !words.trim().is_empty() => vec![Entry::Message(MessageEntry {
            id,
            kind: MessageKind::Assistant,
            text: words.to_owned(),
            at: ended.or(at),
            ..Default::default()
        })],
        "reasoning" if !words.trim().is_empty() => vec![Entry::Thinking(ThinkingEntry {
            id,
            text: words.to_owned(),
            at,
        })],
        "tool" => tool_part(id, part, at, before, directory).unwrap_or_default(),
        _ => Vec::new(),
    }
}

/// A call, and its result once it has one. While the model still writes the call, its input is no object.
fn tool_part(
    id: String,
    part: &Value,
    at: Option<String>,
    before: i64,
    directory: &str,
) -> Option<Vec<Entry>> {
    let call: ProviderToolId = text(part, "/id").parse().ok()?;
    let state = part.get("state")?;
    let input = state.get("input")?.as_object()?;
    let name = text(part, "/name");
    if name == "todowrite" {
        let plan = parse_todo_plan(id, input.get("todos")?, at)?;
        return (text(state, "/status") == "completed").then(|| vec![Entry::Plan(plan)]);
    }
    let result_id = format!("{id}:result");
    let mut entries = vec![Entry::ToolCall(ToolCallEntry {
        id,
        at,
        ask: if name == "question" {
            questions(input).unwrap_or_default()
        } else {
            Vec::new()
        },
        ..tool_call(call.clone(), name, input, directory)
    })];
    let status = match text(state, "/status") {
        "completed" => ToolResultStatus::Done,
        "error" if text(state, "/error/type") == "aborted" => ToolResultStatus::Interrupted,
        "error" => ToolResultStatus::Failed,
        _ => return Some(entries),
    };
    let content = state.get("content").and_then(Value::as_array);
    let mut printed: Vec<&str> = content
        .into_iter()
        .flatten()
        .map(|item| text(item, "/text"))
        .filter(|text| !text.is_empty())
        .collect();
    let exit_code = state
        .pointer("/metadata/exit")
        .and_then(Value::as_i64)
        .and_then(|code| code.try_into().ok());
    if exit_code.is_some() {
        printed.retain(|text| !text.starts_with("Exit code: "));
    }
    printed.extend(Some(text(state, "/error/message")).filter(|why| !why.is_empty()));
    let files = state.pointer("/metadata/files").and_then(Value::as_array);
    let mut hunks: Vec<_> = files
        .into_iter()
        .flatten()
        .flat_map(|file| changes(Some(text(file, "/patch")), None))
        .collect();
    if hunks.is_empty() && name == "write" && status == ToolResultStatus::Done {
        hunks = changes(None, input.get("content").and_then(Value::as_str));
    }
    let (hunks, added, removed) = kept_hunks(hunks);
    let (output, line_count) = cut_output(&printed.join("\n"));
    entries.push(Entry::ToolResult(ToolResultEntry {
        id: result_id,
        status: match exit_code {
            Some(1..) => ToolResultStatus::Failed,
            _ => status,
        },
        text: output,
        line_count,
        exit_code: exit_code.filter(|code: &i32| *code != 0),
        hunks,
        added,
        removed,
        background: name == "subagent" && text(state, "/metadata/status") == "running",
        at: Some(time(part, "/time/completed", before)),
        ..ToolResultEntry::new(call)
    }));
    Some(entries)
}

fn questions(input: &Map<String, Value>) -> Option<Vec<crate::model::AskQuestion>> {
    let mut questions = parse_ask_input(input)?;
    let asked = input.get("questions")?.as_array()?;
    for (question, asked) in questions.iter_mut().zip(asked) {
        question.multiple = asked.get("multiple") == Some(&Value::Bool(true));
    }
    Some(questions)
}

/// What the dialog on the screen would allow, from the one open call it is about. A call that waits for permission is
/// in the database with all of its input, and nothing there says that it waits. A subagent has a session of its own, so
/// what it asks for matches no call here and stays on `OpenCode`'s own screen.
pub(super) fn permission(path: &Path, session: &CliSessionId, look: &Look) -> Option<HookReport> {
    let Look::List(list) = look else {
        return None;
    };
    if !list.across {
        return None;
    }
    let (directory, calls) = open_calls(path, session).ok()?;
    let mut matching = calls
        .iter()
        .filter_map(|call| permission_of(call, list, &directory));
    let only = matching.next()?;
    matching.next().is_none().then(|| HookReport {
        id: only.id.clone(),
        entry: Some(only),
    })
}

fn permission_of(call: &Value, list: &List, directory: &str) -> Option<PermissionEntry> {
    let input = |key: &str| call.pointer("/state/input")?.get(key)?.as_str();
    let entry = PermissionEntry {
        id: format!("opencode-permission-{}", text(call, "/id")),
        at: call.pointer("/time/ran").and_then(Value::as_i64)?,
        ..Default::default()
    };
    let name = text(call, "/name");
    if name == "shell" {
        let command = input("command")?;
        return same_words(&list.command, command).then(|| PermissionEntry {
            question: "Run this command?".to_owned(),
            command: Some(command.to_owned()),
            ..entry
        });
    }
    let (before, after) = match name {
        "edit" => (Some(input("oldString")?), input("newString")?),
        "write" => (None, input("content")?),
        _ => return None,
    };
    let whole = input("path")?;
    // It says `Edit` for a file that it writes whole, too.
    let shown = list.title.strip_prefix("Edit ")?;
    if shown.is_empty() || (shown != whole && !whole.ends_with(&format!("/{shown}"))) {
        return None;
    }
    let mut cut = false;
    let inside = whole.strip_prefix(directory);
    let inside = inside.and_then(|path| path.strip_prefix('/'));
    let mut file = change_file(inside.unwrap_or(whole).to_owned(), before, after, &mut cut);
    if call.pointer("/state/input/replaceAll") == Some(&Value::Bool(true)) {
        file.lines.insert(0, EVERY_MATCH.to_owned());
    }
    Some(PermissionEntry {
        question: format!("{}?", list.title),
        files: vec![file],
        cut,
        ..entry
    })
}
