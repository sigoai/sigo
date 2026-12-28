//! A result in words, for the Bot that checks it. All of it was written by an agent or a tool, so it
//! is untrusted text.

use std::fmt::Write;

use serde::Deserialize;
use serde_json::Value;
use sigo_types::id::{BotId, TaskId};

use super::state::{fence_up_to, totals};
use super::tools::{Foreman, ForemanError, parse};
use crate::attempt_machine::AttemptId;
use crate::evidence::{ChangeKind, Changes, Commands, Evidence, RanCommand};
use crate::local_tasks::LocalTaskWork;

const MAX_BYTES: usize = 65_536;
const MAX_LINES: usize = 2_000;
const MAX_FILES: usize = 200;
/// The last commands are the ones that check the work.
const MAX_COMMANDS: usize = 60;
const WITH_OUTPUT: usize = 20;
const SHORT_COMMAND: usize = 300;
const SHORT_OUTPUT: usize = 700;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Read {
    task_id: TaskId,
    attempt_id: AttemptId,
    file: Option<String>,
    command: Option<String>,
}

/// Runs the tool `bot_read_result`.
pub(crate) async fn read_result(
    work: &LocalTaskWork,
    bot: &BotId,
    args: &Value,
) -> Result<String, ForemanError> {
    let read: Read = parse(args)?;
    let foreman = Foreman {
        work,
        bot,
        call: "",
    };
    let task = foreman.own(&read.task_id).await?;
    let attempt = read.attempt_id;
    let (id, file) = (attempt.clone(), read.file.clone());
    let attempts = &work.attempts;
    let found = attempts.snapshot({
        let task = task.clone();
        move |attempts, conn| {
            let (state, _) = attempts.read_in(conn, &task)?;
            if state.attempt(&id).is_none() {
                return Ok(None);
            }
            let kept = file
                .as_deref()
                .map(|file| sigo_tasks::LocalTasks::kept_patch(conn, &id, file));
            let evidence = sigo_tasks::LocalTasks::evidence(conn, &id)?;
            Ok(evidence.zip(Some(kept.transpose()?.flatten())))
        }
    });
    let (evidence, kept) = found
        .await?
        .ok_or_else(|| ForemanError::NoResult(attempt.as_str().to_owned()))?;
    let asked = attempts.requirements_of(&task, &attempt).await?;
    let items = asked.description.checklist();
    let items: Vec<String> = items.into_iter().map(ToOwned::to_owned).collect();
    let text = match (&read.file, &read.command) {
        (Some(_), _) if kept.is_some() => kept.unwrap_or_default(),
        (Some(file), _) => change(&evidence, file).await,
        (None, Some(command)) => output(&evidence, command),
        (None, None) => overview(&items, &evidence),
    };
    let source = format!("sigo:result/{}", attempt.as_str());
    Ok(fence_up_to(&text, &source, MAX_BYTES, MAX_LINES))
}

async fn change(evidence: &Evidence, file: &str) -> String {
    let Changes::Captured(changes) = &evidence.changes else {
        return format!("Changes: {}", totals(&evidence.changes));
    };
    match crate::evidence::changes::patch(changes, file).await {
        Ok(text) => text,
        Err(why) => why.to_string(),
    }
}

fn output(evidence: &Evidence, id: &str) -> String {
    let number = id.strip_prefix('c').and_then(|digits| digits.parse().ok());
    let Some(ran) = number.and_then(|number| evidence.commands.numbered(number)) else {
        return format!("There is no command {id}.");
    };
    let cut = if ran.output_cut {
        "Only the end of the output is known.\n"
    } else {
        ""
    };
    format!(
        "{id} {}\n{}\n{cut}{}",
        ran.ending(),
        ran.command,
        ran.output
    )
}

fn overview(items: &[String], evidence: &Evidence) -> String {
    let mut text = String::new();
    if items.is_empty() {
        text.push_str("The Task has no checklist.\n");
    } else {
        text.push_str("Checklist:\n");
        for (place, item) in items.iter().enumerate() {
            let _ = writeln!(text, "{}. {item}", place + 1);
        }
    }
    let _ = writeln!(text, "\nWhat the agent claims:\n{}", evidence.summary);
    let _ = writeln!(text, "\nChanges: {}", totals(&evidence.changes));
    if let Changes::Captured(changes) = &evidence.changes {
        for file in changes.files.iter().take(MAX_FILES) {
            let kind = match file.kind {
                ChangeKind::Added => "added",
                ChangeKind::Modified => "changed",
                ChangeKind::Deleted => "deleted",
                ChangeKind::Renamed => "renamed",
            };
            let lines = file.lines.map_or_else(
                || "not text".to_owned(),
                |(new, old)| format!("+{new} -{old}"),
            );
            let _ = writeln!(text, "- {} ({kind}, {lines})", file.path);
        }
        let more = changes.total_files.saturating_sub(MAX_FILES);
        if more > 0 {
            let _ = writeln!(text, "- and {more} more files");
        }
        for left_out in &changes.end.left_out {
            let _ = writeln!(
                text,
                "- {left_out} (not captured: too large, or a repository)"
            );
        }
    }
    text.push_str("\nCommands the agent ran:\n");
    match &evidence.commands {
        Commands::NotRead { why } => {
            let _ = writeln!(text, "Not known. {why}");
        }
        Commands::Read { list, incomplete } => {
            if *incomplete || list.len() > MAX_COMMANDS {
                text.push_str("(Earlier commands are not shown.)\n");
            }
            if list.is_empty() {
                text.push_str("None.\n");
            }
            let hidden = list.len().saturating_sub(MAX_COMMANDS);
            let quiet = list.len().saturating_sub(WITH_OUTPUT);
            for (place, ran) in list.iter().enumerate().skip(hidden) {
                write_command(&mut text, place, ran, place >= quiet);
            }
        }
    }
    text
}

fn write_command(text: &mut String, place: usize, ran: &RanCommand, with_output: bool) {
    let command: String = ran.command.chars().take(SHORT_COMMAND).collect();
    let _ = writeln!(text, "c{} {}: {command}", place + 1, ran.ending());
    if with_output && !ran.output.trim().is_empty() {
        let skipped = ran.output.chars().count().saturating_sub(SHORT_OUTPUT);
        let end: String = ran.output.chars().skip(skipped).collect();
        let _ = writeln!(text, "{}", end.trim_end());
    }
}
