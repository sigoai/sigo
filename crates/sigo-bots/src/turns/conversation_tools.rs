//! The tools of a Bot about its conversations with its owner (ADR-0116): it names a Side
//! conversation in the first turn that it answers there, and it lists those conversations by
//! title, searches them and reads one.

mod read;
mod search;
pub(super) use read::{READ_CONVERSATIONS, read_tool};
pub(super) use search::RECALL;

use serde_json::Value;
use sigo_types::id::{BotId, TurnId};

use super::provider::{BrainToolSpec, ModelToolCall, ResolvedBrainTarget};
use super::store::{TITLE_CHARS, ToolExecutionResult, TurnRecord};
use super::tools::ExecutedToolOutcome;
use super::{TurnEngine, TurnReply};
use crate::ConversationKind;
use crate::presets::truncate_preview;

pub(super) const NAME_CONVERSATION: &str = "bot_name_conversation";
/// A model that names the conversation before it answers takes the answer for given and adds one line
/// to it. One that answered before would write the answer again.
const ANSWER_NEXT: &str = "The owner reads all that you write in this turn. If you have not \
    answered yet, write the whole answer now, with every source and link that belongs to it. If \
    you have, end your turn and repeat nothing.";

pub(super) fn name_tool() -> BrainToolSpec {
    BrainToolSpec {
        name: NAME_CONVERSATION.to_owned(),
        description: format!(
            "Give this conversation a short title of two to six words that says what it is about. \
             Call it once, in the same response as your first answer and after the text of that \
             answer. At most {TITLE_CHARS} characters. A title that the owner chose stays."
        ),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "title": { "type": "string", "minLength": 1, "maxLength": TITLE_CHARS }
            },
            "required": ["title"],
            "additionalProperties": false
        }),
    }
}

fn answered(text: impl Into<String>, is_error: bool) -> ExecutedToolOutcome {
    ExecutedToolOutcome {
        result: ToolExecutionResult {
            text: text.into(),
            is_error,
            details: None,
        },
        activity: Vec::new(),
        documents_updated: false,
        tainted_output: false,
    }
}

impl TurnEngine {
    /// What [`Self::step_tools`] gives a coding plan in every turn of Main or a Side conversation that
    /// answers the owner.
    pub(super) fn owner_session_tools(&self, kind: ConversationKind) -> Vec<BrainToolSpec> {
        let mut specs = self.turn_tools(kind, TurnReply::Always, false);
        if kind == ConversationKind::SIDE {
            specs.push(name_tool());
        }
        specs
    }

    /// The tools of one model step. A Side conversation offers its name to the first turn that
    /// the Bot answers. A coding plan reads its tools once for a session, so there every turn of
    /// a Side conversation has the tool, and the call decides.
    pub(super) async fn step_tools(
        &self,
        kind: ConversationKind,
        turn: &TurnRecord,
        target: &ResolvedBrainTarget,
    ) -> Vec<BrainToolSpec> {
        let mut specs = self.turn_tools(kind, turn.reply, turn.kind == "routine");
        if kind != ConversationKind::SIDE {
            return specs;
        }
        let names = matches!(target, ResolvedBrainTarget::SubscriptionCli { .. })
            || self
                .core
                .turn_store
                .answers_first(&turn.conversation_id, &turn.id)
                .await
                .unwrap_or_else(|error| {
                    tracing::warn!(turn = %turn.id, %error, "Could not tell whether this turn names its conversation");
                    false
                });
        if names {
            specs.push(name_tool());
        }
        specs
    }

    /// Runs the calls of an answer that only names its conversation, so that the turn ends with
    /// that answer and the name costs no further request to the model. Any other calls are
    /// returned as they came.
    pub(super) async fn calls_after_naming(
        &self,
        turn: &TurnRecord,
        answer: &str,
        calls: Vec<ModelToolCall>,
    ) -> Vec<ModelToolCall> {
        let only_names = !calls.is_empty()
            && calls
                .iter()
                .all(|call| call.name == NAME_CONVERSATION && call.arguments.is_object());
        if answer.trim().is_empty() || !only_names {
            return calls;
        }
        for call in calls {
            // When this fails the owner still has the answer, and the first words stay.
            if let Err(error) = self
                .run_model_call(&turn.bot_id, &turn.id, call, None)
                .await
            {
                tracing::warn!(turn = %turn.id, %error, "A conversation was not named");
            }
        }
        Vec::new()
    }

    /// The Bot names the Side conversation of `turn_id`.
    pub(super) async fn name_conversation(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        args: &Value,
        tainted: bool,
        kind: ConversationKind,
    ) -> ExecutedToolOutcome {
        if kind != ConversationKind::SIDE {
            return answered("Only a Side conversation takes a title.", true);
        }
        // A title is read in other conversations, so text from outside must not write one.
        if tainted {
            return answered(
                "This turn read text from outside, so the conversation keeps its title.",
                false,
            );
        }
        let title = args.get("title").and_then(Value::as_str).unwrap_or("");
        let title = truncate_preview(title, TITLE_CHARS);
        if title.is_empty() {
            return answered(format!("{NAME_CONVERSATION} requires a title."), true);
        }
        let store = &self.core.turn_store;
        let named = match store.get_turn(turn_id).await {
            Ok(Some(turn)) => store
                .name_side_by_bot(bot_id, &turn.conversation_id, title.clone())
                .await
                .map(|named| named.then_some(turn.conversation_id)),
            Ok(None) => Ok(None),
            Err(error) => Err(error),
        };
        match named {
            Ok(Some(conversation)) => {
                self.emit_conversation_updated(bot_id, &conversation).await;
                answered(
                    format!("This conversation is now titled \"{title}\". {ANSWER_NEXT}"),
                    false,
                )
            }
            Ok(None) => answered(
                format!("This conversation already has its title. It stays. {ANSWER_NEXT}"),
                false,
            ),
            Err(_) => answered("Sigo could not save the title. The first words stay.", true),
        }
    }
}
