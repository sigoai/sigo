//! What an agent did since a moment, for the Bot that checks its work (ADR-0104): the commands it ran with how they
//! ended, what was typed to it, and its last words. Sigo runs none of the commands itself.

use std::collections::HashMap;

use crate::model::{
    Entry, MessageKind, ToolCallEntry, ToolKind, ToolResultEntry, ToolResultStatus,
};
use crate::words::at_ms;

/// The last ones count: an agent checks its work at the end.
const MOST_COMMANDS: usize = 200;
const MOST_MESSAGES: usize = 50;
const LONGEST_COMMAND: usize = 2_000;
const LONGEST_OUTPUT: usize = 4_000;
const LONGEST_WORDS: usize = 8_000;

/// Why the conversation of an agent cannot be read, as one sentence.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub(crate) struct NoRecord(pub String);

/// What an agent did. All text in it was written by an agent or a tool.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AttemptRecord {
    /// The commands of the agent and its subagents, oldest first.
    pub commands: Vec<AttemptCommand>,
    /// Older commands that are not listed.
    pub commands_left_out: u32,
    /// What was typed to the agent, oldest first.
    pub messages: Vec<String>,
    /// The end of what the agent said.
    pub last_words: String,
    /// The conversation is too long to be read back to the asked moment.
    pub cut_off: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AttemptCommand {
    pub command: String,
    pub outcome: CommandOutcome,
    /// `None` when the agent did not write it down.
    pub exit_code: Option<i32>,
    /// The end of what is known of the output.
    pub output: String,
    pub output_cut: bool,
    pub started_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CommandOutcome {
    /// It ended without an error. Whether it checked anything is another question.
    Done,
    Failed,
    Interrupted,
    /// It still runs, or went on in the background and its end is not known.
    Unfinished,
}

/// Reads `transcripts`, the main one first and then those of its subagents, from `since` on.
pub(crate) fn record(transcripts: &[&[Entry]], since: i64) -> AttemptRecord {
    let mut commands = Vec::new();
    for entries in transcripts {
        let results: HashMap<&str, &ToolResultEntry> = entries
            .iter()
            .filter_map(|entry| match entry {
                Entry::ToolResult(result) => Some((result.tool_use_id.as_str(), result)),
                _ => None,
            })
            .collect();
        commands.extend(entries.iter().filter_map(|entry| match entry {
            Entry::ToolCall(call) if call.tool == ToolKind::Command => {
                let at = at_ms(call.at.as_deref());
                let result = results.get(call.tool_use_id.as_str()).copied();
                (at >= since).then(|| command(call, result, at))
            }
            _ => None,
        }));
    }
    commands.sort_by_key(|command| command.started_at);
    let left_out = commands.len().saturating_sub(MOST_COMMANDS);
    commands.drain(..left_out);

    let main = transcripts.first().copied().unwrap_or_default();
    let said = |wanted: MessageKind| {
        main.iter().rev().filter_map(move |entry| match entry {
            Entry::Message(message)
                if message.kind == wanted && at_ms(message.at.as_deref()) >= since =>
            {
                Some(message.text.as_str())
            }
            _ => None,
        })
    };
    let mut messages: Vec<String> = said(MessageKind::User)
        .take(MOST_MESSAGES)
        .map(ToOwned::to_owned)
        .collect();
    messages.reverse();
    AttemptRecord {
        commands,
        commands_left_out: u32::try_from(left_out).unwrap_or(u32::MAX),
        messages,
        last_words: said(MessageKind::Assistant)
            .next()
            .map(|text| start_of(text, LONGEST_WORDS))
            .unwrap_or_default(),
        cut_off: false,
    }
}

fn command(call: &ToolCallEntry, result: Option<&ToolResultEntry>, at: i64) -> AttemptCommand {
    let outcome = match result {
        None => CommandOutcome::Unfinished,
        // It only says that the command was started.
        Some(result) if result.background => CommandOutcome::Unfinished,
        Some(result) => match result.status {
            ToolResultStatus::Done if result.exit_code.is_none_or(|code| code == 0) => {
                CommandOutcome::Done
            }
            ToolResultStatus::Done | ToolResultStatus::Failed => CommandOutcome::Failed,
            ToolResultStatus::Interrupted => CommandOutcome::Interrupted,
        },
    };
    let output = result.map_or("", |result| result.text.as_str());
    let shown = end_of(output, LONGEST_OUTPUT);
    let lines = u32::try_from(output.lines().count()).unwrap_or(u32::MAX);
    AttemptCommand {
        command: start_of(&call.text, LONGEST_COMMAND),
        outcome,
        exit_code: result.and_then(|result| result.exit_code),
        output_cut: shown.len() < output.len() || result.is_some_and(|it| it.line_count > lines),
        output: shown,
        started_at: at,
    }
}

fn start_of(text: &str, longest: usize) -> String {
    text.chars().take(longest).collect()
}

/// A test runner says at the end how it went.
fn end_of(text: &str, longest: usize) -> String {
    let skipped = text.chars().count().saturating_sub(longest);
    text.chars().skip(skipped).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::MessageEntry;

    const T: &str = "2026-12-26T10:00:";

    fn call(id: &str, second: u32, text: &str) -> Entry {
        Entry::ToolCall(ToolCallEntry {
            tool_use_id: id.parse().unwrap(),
            tool: ToolKind::Command,
            text: text.to_owned(),
            at: Some(format!("{T}{second:02}Z")),
            ..ToolCallEntry::default()
        })
    }

    fn result(id: &str, status: ToolResultStatus, exit_code: Option<i32>, text: &str) -> Entry {
        Entry::ToolResult(ToolResultEntry {
            tool_use_id: id.parse().unwrap(),
            status,
            exit_code,
            text: text.to_owned(),
            line_count: 1,
            ..ToolResultEntry::default()
        })
    }

    fn message(kind: MessageKind, second: u32, text: &str) -> Entry {
        Entry::Message(MessageEntry {
            kind,
            text: text.to_owned(),
            at: Some(format!("{T}{second:02}Z")),
            ..MessageEntry::default()
        })
    }

    #[test]
    fn a_record_has_what_happened_since_with_how_it_ended() {
        use CommandOutcome as Outcome;
        let main = [
            message(MessageKind::User, 1, "before"),
            call("old", 2, "make old"),
            result("old", ToolResultStatus::Done, None, "old"),
            message(MessageKind::User, 10, "do it"),
            call("a", 11, "make test"),
            result("a", ToolResultStatus::Done, None, "3 passed"),
            call("b", 12, "make lint"),
            result("b", ToolResultStatus::Failed, Some(2), "bad"),
            call("c", 13, "make odd"),
            result("c", ToolResultStatus::Done, Some(1), ""),
            call("d", 15, "sleep 9"),
            result("d", ToolResultStatus::Interrupted, None, ""),
            call("e", 16, "make slow"),
            message(MessageKind::Assistant, 17, "first"),
            message(MessageKind::Assistant, 18, "All done"),
        ];
        let subagent = [
            call("s", 14, "cargo test"),
            result("s", ToolResultStatus::Done, Some(0), "ok"),
        ];
        let read = record(&[&main, &subagent], at_ms(Some("2026-12-26T10:00:10Z")));
        let commands: Vec<_> = read
            .commands
            .iter()
            .map(|it| (it.command.as_str(), it.outcome, it.output.as_str()))
            .collect();
        assert_eq!(
            commands,
            [
                ("make test", Outcome::Done, "3 passed"),
                ("make lint", Outcome::Failed, "bad"),
                ("make odd", Outcome::Failed, ""),
                ("cargo test", Outcome::Done, "ok"),
                ("sleep 9", Outcome::Interrupted, ""),
                ("make slow", Outcome::Unfinished, ""),
            ]
        );
        assert_eq!(read.messages, ["do it"]);
        assert_eq!(read.last_words, "All done");
    }

    #[test]
    fn a_background_command_has_no_known_end() {
        let started = ToolResultEntry {
            tool_use_id: "a".parse().unwrap(),
            background: true,
            ..ToolResultEntry::default()
        };
        let read = record(
            &[&[call("a", 1, "make test &"), Entry::ToolResult(started)]],
            0,
        );
        assert_eq!(read.commands[0].outcome, CommandOutcome::Unfinished);
    }

    #[test]
    fn a_long_record_keeps_its_end() {
        let mut entries = Vec::new();
        for number in 0..=MOST_COMMANDS {
            let id = number.to_string();
            entries.push(call(&id, 1, &id));
            let output = format!("{}end", "x".repeat(LONGEST_OUTPUT));
            entries.push(result(&id, ToolResultStatus::Done, None, &output));
        }
        let read = record(&[&entries], 0);
        assert_eq!(read.commands_left_out, 1);
        assert_eq!(read.commands[0].command, "1");
        assert!(read.commands[0].output.ends_with("xend") && read.commands[0].output_cut);
        assert_eq!(read.commands[0].output.len(), LONGEST_OUTPUT);
    }
}
