//! How a Chat state words what an agent did. Every agent and every client says it this way
//! (ADR-0102, decisions 0151 and 0199).

use std::time::SystemTime;

use sigo_protocol::chat::v1::{ChatStep, ChatStepKind, ChatWorkState};

use crate::model::{ToolCallEntry, ToolKind, ToolResultEntry, ToolResultStatus};

/// `12s`, `4m 12s`, `1h 5m`; at least `1s`.
pub(crate) fn duration(ms: i64) -> String {
    let seconds = ((ms.max(0) + 500) / 1000).max(1);
    let (hours, minutes, rest) = (seconds / 3600, seconds % 3600 / 60, seconds % 60);
    if hours > 0 {
        format!("{hours}h {minutes}m")
    } else if minutes > 0 && rest > 0 {
        format!("{minutes}m {rest}s")
    } else if minutes > 0 {
        format!("{minutes}m")
    } else {
        format!("{rest}s")
    }
}

pub(crate) fn plural(count: usize, one: &str, many: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { many })
}

pub(crate) fn first_line(text: &str) -> &str {
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or_default()
}

pub(crate) fn file_name(path: &str) -> &str {
    path.rsplit(['/', '\\'])
        .find(|part| !part.is_empty())
        .unwrap_or(path)
}

/// MCP tools are named `mcp__<server>__<tool>`; the last part says what it does.
fn tool_name(name: &str) -> &str {
    name.rsplit("__")
        .find(|part| !part.is_empty())
        .unwrap_or(name)
}

fn is_web_page(name: &str) -> bool {
    matches!(name, "WebFetch" | "read_url_content" | "open_page")
}

fn creates(call: &ToolCallEntry, result: Option<&ToolResultEntry>) -> bool {
    matches!(call.name.as_str(), "Write" | "write_to_file")
        && result.is_none_or(|result| result.hunks.iter().all(|hunk| hunk.old_start == 0))
}

/// What a call did to what: "Ran" and "pnpm check".
fn verb_and_subject(
    call: &ToolCallEntry,
    result: Option<&ToolResultEntry>,
    running: bool,
) -> (String, String) {
    let pick = |now: &str, done: &str| (if running { now } else { done }).to_owned();
    match call.tool {
        ToolKind::Command => (pick("Running", "Ran"), first_line(&call.text).to_owned()),
        ToolKind::File => (pick("Reading", "Read"), call.text.clone()),
        ToolKind::Edit if creates(call, result) => (pick("Writing", "Wrote"), call.text.clone()),
        ToolKind::Edit => (pick("Editing", "Edited"), call.text.clone()),
        ToolKind::Search => (
            pick("Searching for", "Searched for"),
            match &call.scope {
                Some(scope) if !scope.is_empty() => {
                    format!("\u{201c}{}\u{201d} in {scope}", call.text)
                }
                _ => format!("\u{201c}{}\u{201d}", call.text),
            },
        ),
        ToolKind::Agent => (
            call.agent_type
                .clone()
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| "Agent".to_owned()),
            first_line(&call.text).to_owned(),
        ),
        ToolKind::Other if is_web_page(&call.name) => (
            pick("Opening", "Opened"),
            call.text
                .trim_start_matches("https://")
                .trim_start_matches("http://")
                .trim_end_matches('/')
                .to_owned(),
        ),
        ToolKind::Other => (
            format!("{} {}", pick("Using", "Used"), tool_name(&call.name)),
            first_line(&call.text).to_owned(),
        ),
    }
}

/// One call in flight in a few words, for the line that says what the agent does now.
pub(crate) fn now(call: &ToolCallEntry) -> String {
    match call.tool {
        ToolKind::Command => match &call.description {
            Some(description) => description.clone(),
            None => format!("Running {}", first_line(&call.text)),
        },
        ToolKind::File => format!(
            "Reading {}",
            file_name(call.file.as_deref().unwrap_or(&call.text))
        ),
        ToolKind::Edit => format!(
            "Editing {}",
            file_name(call.file.as_deref().unwrap_or(&call.text))
        ),
        ToolKind::Search => format!("Searching for \u{201c}{}\u{201d}", call.text),
        ToolKind::Agent if call.text.is_empty() => "Working with a subagent".to_owned(),
        ToolKind::Agent => call.text.clone(),
        ToolKind::Other => {
            let (verb, subject) = verb_and_subject(call, None, true);
            if is_web_page(&call.name) {
                format!("{verb} {subject}")
            } else {
                verb
            }
        }
    }
}

pub(crate) fn state_of(result: Option<&ToolResultEntry>, live: bool) -> ChatWorkState {
    match result.map(|result| result.status) {
        Some(ToolResultStatus::Done) => ChatWorkState::Done,
        Some(ToolResultStatus::Failed) => ChatWorkState::Failed,
        None if live => ChatWorkState::Running,
        Some(ToolResultStatus::Interrupted) | None => ChatWorkState::Stopped,
    }
}

/// Why a call failed, in the fewest words.
fn problem(call: &ToolCallEntry, result: &ToolResultEntry) -> String {
    let said = first_line(&result.text);
    let lower = said.to_lowercase();
    match (call.tool, result.exit_code) {
        (ToolKind::Command, Some(code)) => format!("Exit {code}"),
        (ToolKind::File | ToolKind::Edit, _)
            if lower.contains("not exist")
                || lower.contains("not found")
                || lower.contains("no such file") =>
        {
            "File not found".to_owned()
        }
        (ToolKind::Edit, _) => "Not changed".to_owned(),
        _ if said.is_empty() || said.chars().count() > 80 => "Failed".to_owned(),
        _ => said.to_owned(),
    }
}

/// `path:line:text` lines by file, or none when the output is something else.
pub(crate) fn places(text: &str) -> Option<Vec<(&str, u32, &str)>> {
    let places = text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| {
            let mut parts = line.splitn(3, ':');
            let (file, number, found) = (parts.next()?, parts.next()?, parts.next()?);
            Some((file, number.parse().ok()?, found))
        })
        .collect::<Option<Vec<_>>>()?;
    (!places.is_empty()).then_some(places)
}

fn search_note(result: &ToolResultEntry) -> String {
    if let Some(places) = places(&result.text) {
        let mut files: Vec<&str> = places.iter().map(|(file, ..)| *file).collect();
        files.dedup();
        let found = usize::try_from(result.line_count).unwrap_or(places.len());
        return format!(
            "{} in {}",
            plural(found.max(places.len()), "place", "places"),
            plural(files.len(), "file", "files")
        );
    }
    match result.line_count {
        0 => "Nothing found".to_owned(),
        count => plural(count as usize, "result", "results"),
    }
}

/// One call as a step, with its result when there is one.
pub(crate) fn step(
    call: &ToolCallEntry,
    result: Option<&ToolResultEntry>,
    state: ChatWorkState,
) -> ChatStep {
    let running = state == ChatWorkState::Running;
    let (verb, subject) = verb_and_subject(call, result, running);
    let mut step = ChatStep {
        id: call.id.clone(),
        kind: match call.tool {
            ToolKind::Command => ChatStepKind::Command,
            ToolKind::File => ChatStepKind::File,
            ToolKind::Edit => ChatStepKind::Edit,
            ToolKind::Search => ChatStepKind::Search,
            ToolKind::Agent => ChatStepKind::Agent,
            ToolKind::Other if !call.ask.is_empty() => ChatStepKind::Question,
            ToolKind::Other => ChatStepKind::Other,
        } as i32,
        verb,
        subject,
        state: state as i32,
        opens: call.tool == ToolKind::Command
            || !call.input.is_empty()
            || result.is_some_and(|result| !result.text.is_empty() || !result.hunks.is_empty()),
        ..Default::default()
    };
    if let Some(result) = result {
        step.added = result.added;
        step.removed = result.removed;
        let took = at_ms(result.at.as_deref()) - at_ms(call.at.as_deref());
        if call.at.is_some() && took > 0 {
            step.duration_ms = took;
        }
        if state == ChatWorkState::Failed {
            step.problem = problem(call, result);
        } else if call.tool == ToolKind::Search && state == ChatWorkState::Done {
            step.note = search_note(result);
        }
    }
    if let Some(first) = call.ask.first() {
        "Asked".clone_into(&mut step.verb);
        step.subject.clone_from(&first.question);
        step.problem.clear();
        step.note = result.map_or_else(String::new, |result| answers(call, &result.text));
        // One question and its answer are on the row.
        step.opens = call.ask.len() > 1;
    }
    step
}

fn answers(call: &ToolCallEntry, text: &str) -> String {
    let found = answered(call, text);
    if found.is_empty() {
        "Not answered".to_owned()
    } else {
        found.join(", ")
    }
}

/// What was chosen, from the text the agent got: `"Which size?"="Small"` or `A1: Small`.
pub(crate) fn answered<'a>(call: &ToolCallEntry, text: &'a str) -> Vec<&'a str> {
    let quoted = call.ask.iter().filter_map(|ask| {
        let start = format!("\"{}\"=\"", ask.question);
        let rest = text.split_once(&start)?.1;
        rest.split_once('"').map(|(answer, _)| answer)
    });
    let numbered = text.lines().filter_map(|line| {
        let (number, answer) = line.strip_prefix('A')?.split_once(": ")?;
        number.parse::<u32>().ok().map(|_| answer)
    });
    quoted.chain(numbered).filter(|a| !a.is_empty()).collect()
}

/// An ISO 8601 time in Unix milliseconds; 0 when there is none.
pub(crate) fn at_ms(at: Option<&str>) -> i64 {
    at.and_then(|at| sigo_types::time::parse_rfc3339(at).ok())
        .map_or(0, |at| at.0)
}

pub(crate) fn system_ms(at: SystemTime) -> i64 {
    at.duration_since(SystemTime::UNIX_EPOCH)
        .ok()
        .and_then(|since| i64::try_from(since.as_millis()).ok())
        .unwrap_or(0)
}

pub(crate) fn now_ms() -> i64 {
    system_ms(SystemTime::now())
}

/// A thinking level as people read it: `xhigh` is "Extra high".
pub(crate) fn effort(level: &str) -> String {
    match level {
        "xhigh" => "Extra high".to_owned(),
        _ => capital(level),
    }
}

/// Several steps on one line: what is done, by kind, then what runs. Thinking is not counted.
pub(crate) fn summary(steps: &[ChatStep]) -> (String, String) {
    let count = |kind: ChatStepKind| {
        steps
            .iter()
            .filter(|step| {
                step.kind == kind as i32
                    && step.state != ChatWorkState::Running as i32
                    && step.state != ChatWorkState::Stopped as i32
            })
            .count()
    };
    let files = |kind: ChatStepKind| {
        let mut names: Vec<&str> = steps
            .iter()
            .filter(|step| step.kind == kind as i32 && step.state != ChatWorkState::Running as i32)
            .map(|step| step.subject.as_str())
            .collect();
        names.sort_unstable();
        names.dedup();
        names.len()
    };
    let mut parts = Vec::new();
    let mut say = |verb: &str, count: usize, one: &str, many: &str| {
        if count > 0 {
            parts.push(format!("{verb} {}", plural(count, one, many)));
        }
    };
    say("read", files(ChatStepKind::File), "file", "files");
    say("edited", files(ChatStepKind::Edit), "file", "files");
    say("ran", count(ChatStepKind::Command), "command", "commands");
    say("searched", count(ChatStepKind::Search), "time", "times");
    say(
        "asked",
        count(ChatStepKind::Question),
        "question",
        "questions",
    );
    say("used", count(ChatStepKind::Other), "tool", "tools");
    let done = capital(&parts.join(", "));
    let runs = steps
        .iter()
        .rfind(|step| step.state == ChatWorkState::Running as i32)
        .map(|step| {
            format!("{} {}", step.verb, step.subject)
                .trim_end()
                .to_owned()
        });
    let line = match (done.is_empty(), runs) {
        (false, Some(runs)) => format!("{done}. Now {}", lower_first(&runs)),
        (true, Some(runs)) => runs,
        (false, None) => done,
        (true, None) => plural(steps.len(), "step", "steps"),
    };
    let ended = |state: ChatWorkState, word: &str| {
        let count = steps
            .iter()
            .filter(|step| step.state == state as i32)
            .count();
        (count > 0).then(|| format!("{count} {word}"))
    };
    let problem = [
        ended(ChatWorkState::Failed, "failed"),
        ended(ChatWorkState::Stopped, "stopped"),
    ];
    (
        line,
        problem.into_iter().flatten().collect::<Vec<_>>().join(", "),
    )
}

fn capital(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(chars).collect()
    })
}

fn lower_first(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_lowercase().chain(chars).collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_read_as_on_the_boards() {
        for (ms, words) in [
            (0, "1s"),
            (12_400, "12s"),
            (120_000, "2m"),
            (252_000, "4m 12s"),
            (3_900_000, "1h 5m"),
        ] {
            assert_eq!(duration(ms), words);
        }
    }

    #[test]
    fn answers_are_read_from_what_the_agent_got() {
        let ask = |question: &str| crate::model::AskQuestion {
            question: question.to_owned(),
            ..Default::default()
        };
        let call = ToolCallEntry {
            ask: vec![ask("Which size?"), ask("Which color?")],
            ..Default::default()
        };
        assert_eq!(
            answers(
                &call,
                r#"User has answered: "Which size?"="Small", "Which color?"="Red"."#
            ),
            "Small, Red"
        );
        assert_eq!(
            answers(&call, "Created At: x\nA1: Apple\nA2: Small"),
            "Apple, Small"
        );
        assert_eq!(answers(&call, "The user declined"), "Not answered");
    }
}
