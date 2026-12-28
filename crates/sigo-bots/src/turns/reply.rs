//! Whether a turn of an Outside conversation answers, and what the others in its thread said
//! (ADR-0119).
//!
//! A message that nobody addressed to the Bot may be for somebody else. Its turn has to say, with
//! one tool, whether it answers. Until then it can do nothing else, and a turn that never says so
//! has no reply.

use std::collections::HashMap;
use std::sync::Mutex;

use rusqlite::types::{Assign, FromSql, FromSqlError, FromSqlResult, ToSql, ValueRef};
use serde::Deserialize;
use serde_json::{Value, json};
use sigo_routines::scrub_webhook_tokens;
use sigo_store::StoreError;
use sigo_types::{id::TurnId, sync::MutexExt};

use super::{
    TurnEngine,
    provider::BrainMessage,
    provider::BrainToolSpec,
    store::{ToolExecutionResult, TurnRecord},
    taint::wrap_untrusted_content,
    tools::ExecutedToolOutcome,
};

pub(super) const DECIDE_REPLY: &str = "bot_decide_reply";

/// Read by the model while its turn is [`TurnReply::Undecided`].
pub(super) const INSTRUCTIONS: &str = "<addressing>\n\
    The newest message does not mention you. Its author has talked to you in this thread before, so it may be for you or for somebody else.\n\
    Call bot_decide_reply before anything else. Choose \"no_reply\" when it is for somebody else, or when it asks nothing of you, such as thanks.\n\
    The people see nothing until you choose \"reply\". What you write without that call is thrown away.\n\
    </addressing>";

/// Whether the people in the conversation get an answer from a turn. Saved with the turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TurnReply {
    /// Somebody spoke to the Bot.
    Always,
    /// The model has not said yet. A turn that ends like this has no reply.
    Undecided,
    /// The model chose to answer.
    Reply,
    /// The model chose not to.
    Silent,
}

impl TurnReply {
    const ALL: [Self; 4] = [Self::Always, Self::Undecided, Self::Reply, Self::Silent];

    pub(crate) fn key(self) -> &'static str {
        match self {
            Self::Always => "always",
            Self::Undecided => "undecided",
            Self::Reply => "reply",
            Self::Silent => "silent",
        }
    }

    pub(crate) fn is_known(self) -> bool {
        matches!(self, Self::Always | Self::Reply)
    }

    pub(super) fn after_message(mentioned: bool) -> Self {
        if mentioned {
            Self::Always
        } else {
            Self::Undecided
        }
    }

    /// What a message changes that joins a turn at work. A turn that chose silence did not know it.
    pub(crate) fn joined_by(self, message: Self) -> Self {
        match (self, message) {
            (_, Self::Always) => Self::Always,
            (Self::Silent, _) => Self::Undecided,
            (now, _) => now,
        }
    }
}

impl ToSql for TurnReply {
    fn to_sql(&self, target: Assign<'_>) -> rusqlite::Result<()> {
        self.key().to_sql(target)
    }
}

impl FromSql for TurnReply {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        let key = value.as_str()?;
        Self::ALL
            .into_iter()
            .find(|reply| reply.key() == key)
            .ok_or(FromSqlError::InvalidType)
    }
}

/// A line that was not for the Bot. It is held in memory only, so it has no `Debug` or `Serialize`.
pub struct Overheard {
    pub speaker: String,
    pub text: String,
}

/// What the turns at work were told of their threads. A restart forgets it.
#[derive(Default)]
pub(super) struct OverheardLines(Mutex<HashMap<TurnId, Vec<String>>>);

impl OverheardLines {
    pub(super) fn add(&self, turn: &TurnId, lines: &[Overheard]) {
        if lines.is_empty() {
            return;
        }
        // The next lines of a text are set in, so that none passes for the words of another person.
        let lines = lines.iter().map(|line| {
            let line = format!("{}: {}", line.speaker, line.text.replace('\n', "\n  "));
            scrub_webhook_tokens(&line).0
        });
        self.0
            .lock_unpoisoned()
            .entry(turn.clone())
            .or_default()
            .extend(lines);
    }

    pub(super) fn message(&self, turn: &TurnId) -> Option<BrainMessage> {
        let lines = self.0.lock_unpoisoned().get(turn)?.join("\n");
        let wrapped = wrap_untrusted_content(&lines, Some("others in this thread"));
        Some(BrainMessage {
            role: "user".to_owned(),
            text: format!(
                "What was written in this thread since your last turn, and was not for you:\n{}",
                wrapped.wrapped
            ),
            tool_name: None,
            tool_call_id: None,
        })
    }

    pub(super) fn forget(&self, turn: &TurnId) {
        self.0.lock_unpoisoned().remove(turn);
    }
}

pub(super) fn tool() -> BrainToolSpec {
    BrainToolSpec {
        name: DECIDE_REPLY.to_owned(),
        description: "Say whether you answer the newest message. With \"reply\", go on and write the answer. With \"no_reply\", the turn ends and the people see nothing.".to_owned(),
        parameters: json!({
            "type": "object", "additionalProperties": false,
            "properties": { "outcome": { "type": "string", "enum": ["reply", "no_reply"] } },
            "required": ["outcome"]
        }),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Decision {
    outcome: Outcome,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    Reply,
    NoReply,
}

/// Why a call cannot run in a turn that has not said whether it answers, or that ends in silence.
pub(super) fn reason_to_wait(reply: TurnReply, tool: &str) -> Option<&'static str> {
    match reply {
        TurnReply::Undecided if tool != DECIDE_REPLY => {
            Some("Call bot_decide_reply first. Nothing else runs before it.")
        }
        TurnReply::Silent => Some("You chose not to reply. End your turn now."),
        TurnReply::Always if tool == DECIDE_REPLY => {
            Some("Somebody spoke to you in this turn, so answer. There is nothing to decide.")
        }
        TurnReply::Reply if tool == DECIDE_REPLY => {
            Some("You already chose to reply. Write the answer.")
        }
        TurnReply::Always | TurnReply::Undecided | TurnReply::Reply => None,
    }
}

impl TurnEngine {
    /// The saved turn. Messages that join it change its steering count, and maybe whether it answers.
    pub(super) async fn turn_progress(&self, turn_id: &TurnId) -> Result<TurnRecord, StoreError> {
        let turn = self.core.turn_store.get_turn(turn_id).await?;
        turn.ok_or_else(|| std::io::Error::other("Turn unavailable").into())
    }

    /// Whether the turn gives an answer, or `None` when a message joined it since `seen` was read. What
    /// a model wrote without choosing to reply was never said, so neither the transcript nor its
    /// session may keep it.
    pub(super) async fn answers_what_it_saw(&self, seen: &TurnRecord) -> Option<bool> {
        let now = self.turn_progress(&seen.id).await.ok()?;
        (now.steering_count == seen.steering_count).then(|| now.reply.is_known())
    }

    /// Ends a turn whose model chose not to answer, unless a message joined it meanwhile.
    pub(super) async fn end_silent_turn(&self, turn: &TurnRecord) -> bool {
        let chose_silence = async || {
            self.turn_progress(&turn.id)
                .await
                .is_ok_and(|now| now.reply == TurnReply::Silent)
        };
        if !chose_silence().await {
            return false;
        }
        let admission = self.admission(&turn.conversation_id).lock_owned().await;
        if !chose_silence().await {
            return false;
        }
        self.finish_done(&turn.bot_id, &turn.id, turn.started_at, "", None, admission)
            .await;
        true
    }

    pub(super) async fn decide_reply(&self, turn: &TurnId, args: &Value) -> ExecutedToolOutcome {
        let (text, is_error) = match Decision::deserialize(args) {
            Err(_) => (
                "Give an outcome: \"reply\" or \"no_reply\".".to_owned(),
                true,
            ),
            Ok(Decision { outcome }) => {
                let (reply, text) = match outcome {
                    Outcome::Reply => (TurnReply::Reply, "Now write the answer."),
                    Outcome::NoReply => (TurnReply::Silent, "End your turn now."),
                };
                match self.core.turn_store.decide_reply(turn, reply).await {
                    Ok(true) => (text.to_owned(), false),
                    Ok(false) => (
                        "Somebody spoke to you meanwhile, so answer.".to_owned(),
                        true,
                    ),
                    Err(error) => (format!("Sigo could not save this: {error}"), true),
                }
            }
        };
        ExecutedToolOutcome {
            result: ToolExecutionResult {
                text,
                is_error,
                details: None,
            },
            memory_receipt: None,
            documents_updated: false,
            tainted_output: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mention_makes_a_working_turn_answer_and_a_new_message_reopens_a_silent_one() {
        use TurnReply::{Always, Reply, Silent, Undecided};
        for (now, message, expected) in [
            (Undecided, Always, Always),
            (Silent, Always, Always),
            (Reply, Always, Always),
            (Always, Undecided, Always),
            (Reply, Undecided, Reply),
            (Undecided, Undecided, Undecided),
            (Silent, Undecided, Undecided),
        ] {
            assert_eq!(now.joined_by(message), expected, "{now:?} {message:?}");
        }
    }
}
