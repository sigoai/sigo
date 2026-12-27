//! What a row or a step opens to (ADR-0102).

use sigo_types::id::ProviderToolId;
use std::collections::HashMap;

use crate::chat::{ChatDetail, ChatLine, ChatLineKind, ChatStep, ChatWorkState};

use crate::model::{Entry, MessageKind, ToolCallEntry, ToolHunk, ToolKind, ToolResultEntry};
use crate::words;

/// The step, row or background item with this id; none when it is not there any more.
pub(crate) fn detail(
    id: &str,
    entries: &[Entry],
    nested: &HashMap<ProviderToolId, &[Entry]>,
    groups: &HashMap<sigo_types::id::ChatRowId, Vec<ChatStep>>,
) -> Option<ChatDetail> {
    if let Some(steps) = groups.get(id) {
        // A row of one step opens to that step.
        if let [only] = steps.as_slice() {
            return detail(only.id.as_str(), entries, nested, &HashMap::new());
        }
        return Some(ChatDetail {
            steps: steps.clone(),
            ..Default::default()
        });
    }
    let (scope, at) = std::iter::once(entries)
        .chain(nested.values().copied())
        .find_map(|scope| Some((scope, scope.iter().position(|entry| entry.id() == id)?)))?;
    match scope.get(at)? {
        Entry::Message(message) if message.kind == MessageKind::Compaction => {
            Some(text(message.text.clone()))
        }
        Entry::Thinking(thinking) => Some(text(thinking.text.clone())),
        Entry::Command(_) => {
            let printed = scope.get(at + 1).and_then(|next| match next {
                Entry::CommandOutput(output) => Some(output.text.as_str()),
                _ => None,
            });
            Some(ChatDetail {
                lines: output(printed.unwrap_or_default().trim_matches('\n'), false),
                ..Default::default()
            })
        }
        Entry::Notice(notice) => Some(text(notice.result.clone().unwrap_or_default())),
        Entry::ToolCall(call) => {
            let result = scope.iter().find_map(|entry| match entry {
                Entry::ToolResult(result) if result.tool_use_id == call.tool_use_id => Some(result),
                _ => None,
            });
            Some(if call.tool == ToolKind::Agent {
                agent(
                    call,
                    result,
                    scope,
                    nested.get(&call.tool_use_id).copied().unwrap_or_default(),
                )
            } else {
                tool(call, result)
            })
        }
        _ => None,
    }
}

fn text(text: String) -> ChatDetail {
    ChatDetail {
        text,
        ..Default::default()
    }
}

/// What a subagent did, then what it found.
fn agent(
    call: &ToolCallEntry,
    result: Option<&ToolResultEntry>,
    scope: &[Entry],
    nested: &[Entry],
) -> ChatDetail {
    let ended = scope.iter().find_map(|entry| match entry {
        Entry::Notice(notice) if notice.tool_use_id.as_ref() == Some(&call.tool_use_id) => {
            Some(notice.result.clone().unwrap_or_default())
        }
        _ => None,
    });
    let background = result.is_some_and(|result| result.background);
    let live = if background {
        ended.is_none()
    } else {
        result.is_none()
    };
    let steps = nested
        .iter()
        .filter_map(|entry| match entry {
            Entry::ToolCall(call) => {
                let result = nested.iter().find_map(|entry| match entry {
                    Entry::ToolResult(result) if result.tool_use_id == call.tool_use_id => {
                        Some(result)
                    }
                    _ => None,
                });
                Some(words::step(
                    call.id.parse().ok()?,
                    call,
                    result,
                    words::state_of(result, live),
                ))
            }
            _ => None,
        })
        .collect();
    ChatDetail {
        steps,
        text: if background {
            ended.unwrap_or_default()
        } else {
            result.map(|result| result.text.clone()).unwrap_or_default()
        },
        ..Default::default()
    }
}

fn tool(call: &ToolCallEntry, result: Option<&ToolResultEntry>) -> ChatDetail {
    let running = result.is_none();
    let stopped = result.is_some() && words::state_of(result, false) == ChatWorkState::Stopped;
    let printed = result.map_or("", |result| result.text.as_str());
    let mut detail = ChatDetail {
        file: call.file.clone().unwrap_or_default(),
        ..Default::default()
    };
    match call.tool {
        ToolKind::Command => {
            // Said in full when the row could only show its start.
            if call.text.trim().contains('\n') {
                detail.lines.extend(
                    call.text
                        .lines()
                        .map(|text| line(text, 0, ChatLineKind::Head)),
                );
            }
            if !stopped || !printed.is_empty() {
                detail.lines.extend(output(printed, running));
            }
            let took = result.map_or(0, |result| {
                words::at_ms(result.at.as_deref()) - words::at_ms(call.at.as_deref())
            });
            let exit = result
                .and_then(|result| result.exit_code)
                .filter(|code| *code != 0)
                .map(|code| format!("Exit {code}"));
            let took = (call.at.is_some() && took > 0).then(|| words::duration(took));
            detail.foot = [exit, took]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join(" \u{b7} ");
        }
        ToolKind::File => {
            let first = result.and_then(|result| result.first_line).unwrap_or(1);
            detail.line = first;
            detail.lines = if printed.is_empty() {
                vec![line("Nothing in it", 0, ChatLineKind::Quiet)]
            } else {
                (first..)
                    .zip(printed.lines())
                    .map(|(number, text)| line(text, number, ChatLineKind::Plain))
                    .collect()
            };
            if let Some(total) = result.and_then(|result| result.total_lines) {
                let shown = u32::try_from(printed.lines().count()).unwrap_or(u32::MAX);
                let last = first.saturating_add(shown).saturating_sub(1);
                if shown > 0 && shown < total {
                    detail.foot = format!("Lines {first} to {last} of {total}");
                }
            }
        }
        ToolKind::Edit => {
            let hunks = result.map_or(&[][..], |result| result.hunks.as_slice());
            detail.lines = diff_lines(hunks);
            detail.diff = !hunks.is_empty();
            detail.line = hunks.first().map_or(0, |hunk| hunk.new_start);
            if hunks.is_empty() {
                detail.lines = output(printed, running);
            }
        }
        ToolKind::Search => {
            detail.lines = words::places(printed).map_or_else(
                || output(printed, running),
                |places| {
                    let mut lines = Vec::new();
                    let mut file = "";
                    for (path, number, found) in places {
                        if path != file {
                            lines.push(line(path, 0, ChatLineKind::Head));
                            file = path;
                        }
                        lines.push(line(found, number, ChatLineKind::Plain));
                    }
                    lines
                },
            );
        }
        ToolKind::Agent | ToolKind::Other if !call.ask.is_empty() => {
            let answers = words::answered(call, printed);
            for (index, ask) in call.ask.iter().enumerate() {
                let answer = answers.get(index).copied();
                detail
                    .lines
                    .push(line(&ask.question, 0, ChatLineKind::Head));
                detail.lines.push(answer.map_or_else(
                    || line("Not answered", 0, ChatLineKind::Quiet),
                    |answer| line(answer, 0, ChatLineKind::Plain),
                ));
            }
        }
        ToolKind::Agent | ToolKind::Other => {
            for pair in &call.input {
                detail.lines.push(line(
                    &format!("{}: {}", pair.key, pair.value),
                    0,
                    ChatLineKind::Head,
                ));
            }
            detail.lines.extend(output(printed, running));
        }
    }
    if let Some(result) = result {
        let kept = u32::try_from(printed.lines().count()).unwrap_or(u32::MAX);
        if call.tool != ToolKind::File && result.line_count > kept {
            detail.lines.push(line(
                &format!(
                    "{} more in the terminal",
                    words::plural((result.line_count - kept) as usize, "line", "lines")
                ),
                0,
                ChatLineKind::Quiet,
            ));
        }
        if call.tool == ToolKind::Command && stopped {
            detail.lines.push(line("Stopped", 0, ChatLineKind::Quiet));
        }
    }
    detail
}

fn line(text: &str, number: u32, kind: ChatLineKind) -> ChatLine {
    ChatLine {
        text: text.to_owned(),
        number,
        kind,
    }
}

fn output(printed: &str, running: bool) -> Vec<ChatLine> {
    if printed.trim().is_empty() {
        let says = if running {
            "Nothing printed yet"
        } else {
            "Nothing printed"
        };
        return vec![line(says, 0, ChatLineKind::Quiet)];
    }
    printed
        .lines()
        .map(|text| line(text, 0, ChatLineKind::Plain))
        .collect()
}

/// Changed lines with their numbers; a line between two parts of the file.
pub(crate) fn diff_lines(hunks: &[ToolHunk]) -> Vec<ChatLine> {
    let mut lines = Vec::new();
    for (index, hunk) in hunks.iter().enumerate() {
        if index > 0 {
            lines.push(line("\u{2026}", 0, ChatLineKind::Quiet));
        }
        let (mut old, mut new) = (hunk.old_start, hunk.new_start);
        for text in &hunk.lines {
            let (number, kind) = match text.as_bytes().first() {
                Some(b'+') => (new, ChatLineKind::Added),
                Some(b'-') => (old, ChatLineKind::Removed),
                _ => (new, ChatLineKind::Plain),
            };
            if kind != ChatLineKind::Added {
                old = old.saturating_add(1);
            }
            if kind != ChatLineKind::Removed {
                new = new.saturating_add(1);
            }
            lines.push(line(text.get(1..).unwrap_or_default(), number, kind));
        }
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shown(detail: &ChatDetail) -> Vec<(u32, &str)> {
        detail
            .lines
            .iter()
            .map(|line| (line.number, line.text.as_str()))
            .collect()
    }

    fn open(call: ToolCallEntry, result: Option<ToolResultEntry>) -> ChatDetail {
        let mut entries = vec![Entry::ToolCall(ToolCallEntry {
            id: "c".into(),
            tool_use_id: "u".parse().unwrap(),
            ..call
        })];
        entries.extend(result.map(|result| {
            Entry::ToolResult(ToolResultEntry {
                tool_use_id: "u".parse().unwrap(),
                ..result
            })
        }));
        detail("c", &entries, &HashMap::new(), &HashMap::new()).unwrap()
    }

    #[test]
    fn a_command_shows_what_it_printed_and_how_it_ended() {
        let call = ToolCallEntry {
            tool: ToolKind::Command,
            text: "pnpm check".into(),
            at: Some("2026-12-25T10:00:00.000Z".into()),
            ..Default::default()
        };
        assert_eq!(
            shown(&open(call.clone(), None)),
            [(0, "Nothing printed yet")]
        );
        let failed = open(
            call,
            Some(ToolResultEntry {
                text: "one\ntwo".into(),
                line_count: 5,
                exit_code: Some(1),
                at: Some("2026-12-25T10:00:21.000Z".into()),
                ..Default::default()
            }),
        );
        assert_eq!(
            shown(&failed),
            [(0, "one"), (0, "two"), (0, "3 lines more in the terminal")]
        );
        assert_eq!(failed.foot, "Exit 1 \u{b7} 21s");
    }

    #[test]
    fn questions_stand_over_their_answers() {
        let ask = |question: &str| crate::model::AskQuestion {
            question: question.into(),
            ..Default::default()
        };
        let asked = open(
            ToolCallEntry {
                ask: vec![ask("Which size?"), ask("Which color?")],
                ..Default::default()
            },
            Some(ToolResultEntry {
                text: r#"Answered: "Which size?"="Small". Continue with it."#.into(),
                ..Default::default()
            }),
        );
        assert_eq!(
            shown(&asked),
            [
                (0, "Which size?"),
                (0, "Small"),
                (0, "Which color?"),
                (0, "Not answered")
            ]
        );
    }

    #[test]
    fn an_edit_numbers_both_sides() {
        let edit = open(
            ToolCallEntry {
                tool: ToolKind::Edit,
                file: Some("/w/a.ts".into()),
                ..Default::default()
            },
            Some(ToolResultEntry {
                hunks: vec![ToolHunk {
                    old_start: 12,
                    new_start: 12,
                    lines: vec![" a".into(), "-b".into(), "+c".into(), " d".into()],
                }],
                ..Default::default()
            }),
        );
        assert_eq!(shown(&edit), [(12, "a"), (13, "b"), (13, "c"), (14, "d")]);
        assert!(edit.diff);
        assert_eq!((edit.file.as_str(), edit.line), ("/w/a.ts", 12));
    }

    #[test]
    fn found_places_stand_under_their_file() {
        let found = open(
            ToolCallEntry {
                tool: ToolKind::Search,
                ..Default::default()
            },
            Some(ToolResultEntry {
                text: "a.ts:15: closeTab\na.ts:41: x\nb.ts:8: y".into(),
                line_count: 3,
                ..Default::default()
            }),
        );
        assert_eq!(
            shown(&found),
            [
                (0, "a.ts"),
                (15, " closeTab"),
                (41, " x"),
                (0, "b.ts"),
                (8, " y")
            ]
        );
    }

    #[test]
    fn a_missing_id_is_gone() {
        assert_eq!(detail("x", &[], &HashMap::new(), &HashMap::new()), None);
    }
}
