//! How far a turn of a conversation with the owner is, for the person who started it in a chat app.

use rusqlite::{OptionalExtension, params};
use sigo_types::{
    error::{DomainError, IntoDomainError},
    id::{BotId, ConversationId, DecisionCardId, TurnId},
};

use super::{
    OwnerMessages, TurnCommandError, attachment_text::READ_ATTACHMENT,
    connection_waits::REQUEST_CONNECTION, proposals::PROPOSE_TASK,
};
use crate::turn_machine::TurnStatus;

/// How far the reply to the owner is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DirectReply {
    /// At work. The step is in words for the owner, and can name what the Bot reads or changes.
    Working {
        step: &'static str,
    },
    /// Over. A turn that used a tool and then had nothing to say has no text.
    Replied(String),
    /// Somebody stopped it, so what the model had written by then is no answer.
    Stopped,
    Failed(TurnFailure),
}

/// Why a turn ended without its answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnFailure {
    pub cause: FailureCause,
    /// The card in the Bot conversation that tells the owner about it.
    pub card: Option<DecisionCardId>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FailureCause {
    /// The model was asked and gave no answer.
    NoAnswer,
    /// The model has no quota left, or no longer takes its key.
    ModelUnavailable,
    /// The Runtime ended while the turn worked, and what was under way cannot be repeated.
    Interrupted,
}

/// What a turn does, by the last tool that it called.
fn step(tool: Option<&str>) -> &'static str {
    let Some(tool) = tool else { return "Thinking" };
    match tool {
        "bot_read_tasks" => "Reading the Tasks",
        "bot_read_result" => "Reading the result of a Task",
        "bot_read_terminals" => "Looking at the terminals",
        "bot_read_materials" => "Reading my notes",
        READ_ATTACHMENT => "Reading a file",
        "bot_update_memory" => "Writing a note",
        "bot_create_task" => "Creating a Task",
        PROPOSE_TASK => "Proposing a Task",
        super::new_bot::PROPOSE_BOT => "Proposing a Bot",
        super::questions::ASK_OWNER => "Asking you a question",
        "bot_dispatch_task" => "Starting a Task",
        "bot_restart_task" => "Starting a Task again",
        "bot_stop_task" => "Stopping a Task",
        "bot_write_task" => "Updating a Task",
        "bot_present_result" => "Preparing a result for you",
        "bot_send_back" => "Sending a result back",
        "bot_answer_request" => "Answering an agent",
        "bot_propose_terminals" => "Choosing terminals",
        "bot_external_send" => "Sending data to a service",
        "read_skill" => "Reading a Skill",
        "save_skill" => "Saving a Skill",
        "routine_read_reports" => "Reading Routine reports",
        "list_routines" => "Reading the Routines",
        "propose_routine_create" => "Preparing a Routine",
        "propose_routine_update" | "propose_routine_delete" => "Preparing a change to a Routine",
        super::connector_calls::SEARCH_TOOLS => "Looking for a tool",
        REQUEST_CONNECTION => "Asking for a connection",
        // Only a connected service has tools that are not Sigo's own.
        _ => "Using a connected service",
    }
}

struct Row {
    status: TurnStatus,
    /// The state of its wait, when it waits for a model.
    wait: Option<String>,
    tool: Option<String>,
    text: String,
    card: Option<(DecisionCardId, Option<String>)>,
}

impl From<Row> for DirectReply {
    fn from(row: Row) -> Self {
        match row.status {
            TurnStatus::Queued => Self::Working {
                step: match row.wait.as_deref() {
                    Some("blocked") => "Waiting until the model is back",
                    Some("asks") => "Waiting for you in Sigo",
                    _ => "Waiting to start",
                },
            },
            TurnStatus::ParkedDecision => Self::Working {
                step: "Waiting for you in Sigo",
            },
            TurnStatus::Running | TurnStatus::Compacting => Self::Working {
                step: step(row.tool.as_deref()),
            },
            // A model that called no tool and wrote nothing did not answer.
            TurnStatus::Done if row.text.is_empty() && row.tool.is_none() => {
                Self::Failed(TurnFailure {
                    cause: FailureCause::NoAnswer,
                    card: None,
                })
            }
            TurnStatus::Done | TurnStatus::Unanswered => Self::Replied(row.text),
            TurnStatus::Aborted => Self::Stopped,
            TurnStatus::Failed | TurnStatus::Interrupted => {
                let (card, code) = row.card.unzip();
                let cause = match (row.status, code.flatten().as_deref()) {
                    (TurnStatus::Interrupted, _) | (_, Some("interrupted")) => {
                        FailureCause::Interrupted
                    }
                    (
                        _,
                        Some("model_access" | "limit_reached" | "invalid_key" | "out_of_credit")
                        | None,
                    ) => FailureCause::ModelUnavailable,
                    _ => FailureCause::NoAnswer,
                };
                Self::Failed(TurnFailure { cause, card })
            }
        }
    }
}

impl OwnerMessages {
    /// `None` for a turn that this computer does not have, such as one from before the Bot moved.
    pub async fn direct_reply(
        &self,
        bot: &BotId,
        turn: &TurnId,
    ) -> Result<Option<DirectReply>, DomainError> {
        let store = self.0.turn_store();
        let answers = store
            .turn_that_answers(bot, turn)
            .await
            .map_err(TurnCommandError::from)
            .map_err(IntoDomainError::into_domain_error)?;
        // One reply answers all that they said in the same chat app.
        let told = answers != *turn
            && store
                .reply_goes_to_earlier_message(turn)
                .await
                .map_err(TurnCommandError::from)
                .map_err(IntoDomainError::into_domain_error)?;
        let (bot, turn) = (bot.clone(), answers);
        let row = store
            .sqlite()
            .read_async(move |db| {
                Ok(db
                    .query_row(
                        "SELECT t.status,
                            (SELECT c.tool_name FROM bot_tool_idempotency c
                              WHERE c.bot_id = t.bot_id AND c.turn_id = t.id
                              ORDER BY c.updated_at DESC, c.rowid DESC LIMIT 1),
                            (SELECT json_extract(i.payload_json, '$.parts[0].text')
                               FROM bot_conversation_items i
                              WHERE i.turn_id = t.id AND i.kind = 'assistant_message'
                                AND json_extract(i.payload_json, '$.parts[0].kind') = 'text'
                              ORDER BY i.seq DESC LIMIT 1),
                            c.id, json_extract(c.payload_json, '$.failureCode'),
                            (SELECT state FROM bot_turn_waits w WHERE w.turn_id = t.id)
                         FROM bot_turns t LEFT JOIN bot_decision_cards c
                           ON c.conversation_id = t.conversation_id AND c.kind = 'error'
                          AND json_extract(c.payload_json, '$.turnId') = t.id
                         WHERE t.id = ?1 AND t.bot_id = ?2 AND t.conversation_id IN (SELECT id FROM bot_conversations WHERE bot_id = ?2 AND kind = 'owner')
                         LIMIT 1",
                        params![
                            turn.as_str(),
                            bot.as_str()
                        ],
                        |row| {
                            let card = sigo_store::row_optional_id(row, 3)?;
                            let code = row.get(4)?;
                            let wait = row.get(5)?;
                            Ok(Row {
                                status: TurnStatus::from_str_lossy(&row.get::<_, String>(0)?),
                                wait,
                                tool: row.get(1)?,
                                text: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                                card: card.map(|card| (card, code)),
                            })
                        },
                    )
                    .optional()?)
            })
            .await
            .map_err(TurnCommandError::from)
            .map_err(IntoDomainError::into_domain_error)?;
        Ok(row.map(DirectReply::from).map(|reply| match reply {
            DirectReply::Working { .. } => reply,
            _ if told => DirectReply::Replied(String::new()),
            _ => reply,
        }))
    }

    /// The conversation with the owner that a turn is in. `None` for a turn that this computer
    /// does not have, and for one of an Outside conversation.
    pub async fn conversation_of(
        &self,
        bot: &BotId,
        turn: &TurnId,
    ) -> Result<Option<ConversationId>, DomainError> {
        let (bot, turn) = (bot.clone(), turn.clone());
        self.0
            .turn_store()
            .sqlite()
            .read_async(move |db| {
                Ok(db
                    .query_row(
                        "SELECT t.conversation_id FROM bot_turns t
                           JOIN bot_conversations c ON c.id = t.conversation_id
                          WHERE t.id = ?1 AND t.bot_id = ?2 AND c.kind = 'owner'",
                        params![turn.as_str(), bot.as_str()],
                        |row| sigo_store::row_id(row, 0),
                    )
                    .optional()?)
            })
            .await
            .map_err(TurnCommandError::from)
            .map_err(IntoDomainError::into_domain_error)
    }

    /// The turn whose failure this card is about.
    pub async fn failed_turn(
        &self,
        bot: &BotId,
        card: &DecisionCardId,
    ) -> Result<Option<TurnId>, DomainError> {
        let card = self
            .0
            .turn_store()
            .get_decision_card(card)
            .await
            .map_err(TurnCommandError::from)
            .map_err(IntoDomainError::into_domain_error)?;
        Ok(card
            .filter(|card| card.bot_id == *bot && card.kind == "error")
            .and_then(|card| card.turn_id))
    }

    /// Stops a turn in any conversation of the Bot, for a person that the caller has checked. It
    /// changes nothing about a turn that is over.
    pub async fn stop(&self, bot: &BotId, turn: &TurnId) -> Result<(), DomainError> {
        self.0
            .stop_bot_turn(bot.clone(), turn.clone())
            .await
            .map(|_| ())
            .map_err(IntoDomainError::into_domain_error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{foreman, turns::tools::builtin_tool_specs};

    #[test]
    fn a_failure_has_its_cause_and_the_card_that_tells_of_it() {
        use FailureCause::{Interrupted, ModelUnavailable, NoAnswer};

        let card: DecisionCardId = "card-1".parse().unwrap();
        let ended = |status, code: Option<&str>| {
            let row = Row {
                status,
                wait: None,
                tool: Some("bot_read_tasks".to_owned()),
                text: String::new(),
                card: code.map(|code| (card.clone(), Some(code.to_owned()))),
            };
            match DirectReply::from(row) {
                DirectReply::Failed(failure) => (failure.cause, failure.card.is_some()),
                other => panic!("{other:?}"),
            }
        };
        for (status, code, expected) in [
            (TurnStatus::Failed, Some("model_error"), (NoAnswer, true)),
            (
                TurnStatus::Failed,
                Some("model_access"),
                (ModelUnavailable, true),
            ),
            // Such as a key that no longer works, which has no card.
            (TurnStatus::Failed, None, (ModelUnavailable, false)),
            (
                TurnStatus::Interrupted,
                Some("interrupted"),
                (Interrupted, true),
            ),
        ] {
            assert_eq!(ended(status, code), expected, "{status:?} {code:?}");
        }
    }

    #[test]
    fn every_tool_of_sigo_has_a_step_of_its_own() {
        let mut names: Vec<_> = builtin_tool_specs().into_iter().map(|t| t.name).collect();
        names.extend(foreman::tool_specs().into_iter().map(|t| t.name));
        names.push(super::super::proposals::tool().name);
        names.push(super::super::questions::tool().name);
        names.push(super::super::new_bot::tool().name);
        for name in names {
            assert_ne!(step(Some(&name)), "Using a connected service", "{name}");
        }
        assert_eq!(step(Some("create_issue")), "Using a connected service");
    }
}
