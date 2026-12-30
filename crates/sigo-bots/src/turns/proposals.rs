//! The only command that can ask for work in an Outside conversation.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sigo_tasks::{TaskDescription, TaskTitle};
use sigo_types::id::{AttachmentId, BotId, TurnId};

use super::{
    TurnEngine, provider::BrainToolSpec, store::ToolExecutionResult, tools::ExecutedToolOutcome,
};
use crate::attachments::NotNamed;
use crate::{ConversationKind, QuestionAccess};

pub(super) const PROPOSE_TASK: &str = "bot_propose_task";

pub(super) fn tool() -> BrainToolSpec {
    BrainToolSpec {
        name: PROPOSE_TASK.to_owned(),
        description: "Ask the owner to start a Task. Cite the message that requested the work in this turn. Describe the requested work and what counts as done. Only the owner can start it.".to_owned(),
        parameters: json!({
            "type":"object", "additionalProperties":false,
            "properties":{
                "messageSeq":{"type":"integer","minimum":1,"description":"The number from the Message heading of the request."},
                "title":{"type":"string","minLength":1,"maxLength":200},
                "description":{"type":"string","minLength":1},
                "checklist":{"type":"array","minItems":1,"items":{"type":"string","minLength":1}},
                "attachments":crate::foreman::attachments()
            },
            "required":["messageSeq","title","description","checklist"]
        }),
    }
}

/// The owner's Question uses the client's UTF-16 length limit as well as the Task title rules.
pub(crate) fn proposal_title(title: &str) -> Option<TaskTitle> {
    if title.encode_utf16().count() > sigo_tasks::MAX_TITLE_CHARS {
        return None;
    }
    TaskTitle::try_from(title).ok()
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    #[serde(rename = "messageSeq")]
    message_seq: u32,
    title: String,
    description: String,
    checklist: Vec<String>,
    #[serde(default)]
    attachments: Vec<AttachmentId>,
}

impl Draft {
    fn parse(args: &Value) -> Option<Self> {
        let draft = Self::deserialize(args).ok()?;
        let draft = Self {
            message_seq: draft.message_seq,
            title: proposal_title(draft.title.trim())?.as_str().to_owned(),
            description: draft.description.trim().to_owned(),
            checklist: draft
                .checklist
                .into_iter()
                .map(|item| item.trim().to_owned())
                .collect(),
            attachments: draft.attachments,
        };
        let description =
            TaskDescription::with_checklist(&draft.description, &draft.checklist).ok()?;
        if draft.message_seq == 0
            || draft.description.is_empty()
            || draft.checklist.is_empty()
            || description.checklist() != draft.checklist
        {
            return None;
        }
        Some(draft)
    }
}

impl TurnEngine {
    pub(super) async fn propose_task(
        &self,
        bot: &BotId,
        turn: &TurnId,
        args: &Value,
        kind: ConversationKind,
    ) -> ExecutedToolOutcome {
        let result = |text: &str, is_error| ExecutedToolOutcome {
            result: ToolExecutionResult {
                text: text.to_owned(),
                is_error,
                details: None,
            },
            memory_receipt: None,
            documents_updated: false,
            tainted_output: false,
        };
        if kind == ConversationKind::MAIN {
            return result("This tool is unavailable in this conversation.", true);
        }
        let Some(draft) = Draft::parse(args) else {
            return result(
                "Give the request message number, a Task title, description and a checklist of single-line items.",
                true,
            );
        };
        let payload = json!({
            "title": draft.title, "prompt":"Proposed Task",
            "proposal":{"description":draft.description,"checklist":draft.checklist},
            "answerableOn":QuestionAccess::TrustedDevice, "allowFreeText":false,
            "options":[{"key":"start","label":"Start"},{"key":"decline","label":"Don't start"}]
        });
        let (seq, now) = (draft.message_seq, self.core.now_ms());
        let store = &self.core.turn_store;
        let opened = match store
            .open_proposal(bot, turn, seq, payload, draft.attachments, now)
            .await
        {
            Ok(opened) => opened,
            Err(NotNamed::Store(_)) => {
                return result(
                    "Sigo could not ask the owner. Check the request message number and try again.",
                    true,
                );
            }
            Err(refused) => return result(&refused.to_string(), true),
        };
        if opened.created {
            if let Ok(work) = &self.ports.local_tasks {
                work.attempts.notify_stored();
            }
            self.emit_parked(bot, opened.card_item.as_ref(), &opened.card, &opened.bot)
                .await;
        }
        result(
            "Sigo asked the owner. Only the owner can start this Task.",
            false,
        )
    }
}

/// The first Attempt speaks for a proposal. Retries and later Reviews stay with the owner.
/// The Attempt and its notifications commit together, including a report that beat startup.
pub(crate) fn record_proposal_lines(
    conn: &rusqlite::Connection,
    task: &sigo_types::id::TaskId,
    before: &crate::TaskWork,
    after: &crate::TaskWork,
) -> Result<(), crate::AttemptsError> {
    use crate::{AttemptEnd, AttemptStatus, TaskOutcome};
    use rusqlite::{OptionalExtension, params};
    let first = after.attempts.first();
    if before.attempts.first() == first && before.outcome == after.outcome {
        return Ok(());
    }
    let Some(card) = conn
        .query_row(
            "SELECT proposal_id FROM bot_task_proposals WHERE task_id = ?1 AND proposal_id IS NOT NULL",
            [task.as_str()],
            |row| row.get::<_, String>(0),
        )
        .optional()?
    else {
        return Ok(());
    };
    if first.is_some_and(|attempt| attempt.status == AttemptStatus::Running)
        && before
            .attempts
            .first()
            .is_none_or(|attempt| attempt.status == AttemptStatus::Queued)
    {
        conn.execute("INSERT OR IGNORE INTO bot_proposal_lines (card_id,position,kind) VALUES (?1,2,'started')", [&card])?;
    }
    let (kind, pr) = match first.map(|attempt| &attempt.status) {
        Some(AttemptStatus::Ended(AttemptEnd::Delivered(evidence))) => {
            let summary = sigo_tasks::LocalTasks::summary(conn, evidence)?;
            (
                "delivered",
                summary
                    .as_deref()
                    .and_then(pull_request)
                    .map(ToOwned::to_owned),
            )
        }
        Some(AttemptStatus::Ended(AttemptEnd::GaveUp { .. } | AttemptEnd::Lost(_))) => {
            ("failed", None)
        }
        Some(AttemptStatus::Ended(AttemptEnd::Canceled)) => ("canceled", None),
        _ if after.outcome == TaskOutcome::Canceled => ("canceled", None),
        _ => return Ok(()),
    };
    conn.execute(
        "INSERT OR IGNORE INTO bot_proposal_lines (card_id, position, kind, pr_url) VALUES (?1, 3, ?2, ?3)",
        params![card,kind,pr],
    )?;
    Ok(())
}

/// Only the canonical URL can leave a report, even when wrapped in Markdown or punctuation.
fn pull_request(summary: &str) -> Option<&str> {
    summary
        .split_whitespace()
        .filter_map(|word| {
            let word = word.trim_end_matches(['.', ',', ';', '!', '?', '。', '，', '！', '？']);
            let word = match word.rsplit_once("](") {
                Some((_, target)) => target.strip_suffix(')')?,
                None => word,
            };
            Some(word.trim_matches(['(', ')', '<', '>', '[', ']', '`', '"', '\'']))
        })
        .find(|word| {
            let Some(path) = word.strip_prefix("https://github.com/") else {
                return false;
            };
            let mut parts = path.split('/');
            let valid = |part: &str| {
                !part.is_empty()
                    && !matches!(part, "." | "..")
                    && part
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
            };
            parts.next().is_some_and(valid)
                && parts.next().is_some_and(valid)
                && parts.next() == Some("pull")
                && parts.next().is_some_and(|number| {
                    !number.starts_with('0')
                        && number.bytes().all(|byte| byte.is_ascii_digit())
                        && number.parse::<u64>().is_ok()
                })
                && parts.next().is_none()
        })
}

pub(super) fn line_text(kind: &str, url: Option<&str>) -> Option<String> {
    Some(match kind {
        "asked" => "I asked the owner.".to_owned(),
        "started" => "The Task started.".to_owned(),
        "delivered" => match url.filter(|url| pull_request(url) == Some(*url)) {
            Some(url) => format!("The agent delivered the Task. {url}"),
            None => "The agent delivered the Task.".to_owned(),
        },
        "failed" => "The agent could not finish the Task.".to_owned(),
        "canceled" => "The Task was canceled.".to_owned(),
        _ => return None,
    })
}
