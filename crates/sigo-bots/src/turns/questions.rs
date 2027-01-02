use serde::Deserialize;
use serde_json::{Value, json};
use sigo_types::id::{BotId, TurnId};

use super::{BrainToolSpec, ToolExecutionResult, TurnEngine, tools::ExecutedToolOutcome};
use crate::{ConversationKind, QuestionAccess};

pub(super) const ASK_OWNER: &str = "bot_ask_owner";

pub(super) fn tool() -> BrainToolSpec {
    BrainToolSpec {
        name: ASK_OWNER.to_owned(),
        description: "Ask only for missing information that would be costly to guess. Ask one question at a time, at most three in total. Offer distinct choices. The owner can pick one or type an answer. End this turn after asking. The answer starts a new turn in this conversation.".to_owned(),
        parameters: json!({
            "type": "object", "additionalProperties": false,
            "properties": {
                "question": {"type": "string", "minLength": 1, "maxLength": 200},
                "options": {
                    "type": "array", "minItems": 1, "maxItems": 10, "uniqueItems": true,
                    "items": {"type": "string", "minLength": 1, "maxLength": 240}
                }
            },
            "required": ["question", "options"]
        }),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Question {
    question: String,
    options: Vec<String>,
}

impl Question {
    fn payload(args: &Value) -> Option<Value> {
        let draft = Self::deserialize(args).ok()?;
        let question = draft.question.trim();
        if question.is_empty()
            || question.encode_utf16().count() > 200
            || !(1..=10).contains(&draft.options.len())
        {
            return None;
        }
        let mut options = Vec::new();
        let mut labels = std::collections::HashSet::new();
        for label in &draft.options {
            let label = label.trim();
            if label.is_empty() || label.encode_utf16().count() > 240 || !labels.insert(label) {
                return None;
            }
            options.push(json!({"key": (options.len() + 1).to_string(), "label": label}));
        }
        Some(json!({
            "title": question, "prompt": question, "options": options,
            "answerableOn": QuestionAccess::Typing, "allowFreeText": true
        }))
    }
}

impl TurnEngine {
    pub(super) async fn ask_owner(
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
            activity: Vec::new(),
            documents_updated: false,
            tainted_output: false,
        };
        if !matches!(kind, ConversationKind::MAIN | ConversationKind::TASK) {
            return result(
                "Ask with this tool only in Main or in the conversation of a Task.",
                true,
            );
        }
        let Some(payload) = Question::payload(args) else {
            return result(
                "Give one question of up to 200 characters and 1 to 10 distinct options of up to 240 characters each.",
                true,
            );
        };
        let intent = super::compute_intent_hash(&payload);
        let payload = crate::turn_machine::card_payload_for_turn(payload, turn);
        let asked = match self.turn_progress(turn).await {
            Ok(turn) => self
                .open_card_in(
                    bot,
                    Some(turn.conversation_id),
                    "question",
                    &intent,
                    &payload,
                )
                .await
                .map(|opened| opened.is_some()),
            Err(error) => Err(error),
        };
        match asked {
            Ok(true) => result(
                "The question is open. End this turn and continue when the owner answers.",
                false,
            ),
            _ => result("Sigo could not open the question. Try again.", true),
        }
    }
}
