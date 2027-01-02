//! What a Bot does now, in the words of its owner (`docs/design/rules/words-and-marks.md`, "What the
//! Bot does now").
//!
//! The words come from the call that Sigo runs, not from what a model driver tells of it. So Claude
//! Code, Codex and a model over HTTP say the same, and a step is over when its call is.

use std::time::Duration;

use serde_json::Value;
use sigo_types::id::{BotId, TurnId};

use super::connector_calls::{CALL_TOOL, SEARCH_TOOLS};
use super::{ModelToolCall, TurnEngine};
use sigo_connectors::CalledService;

pub(super) const THINKING: &str = "Thinking";
pub(super) const UNREACHABLE: &str = "Cannot reach the model, trying again";
/// Only a connected service has tools that are not Sigo's own.
const ANOTHER_TOOL: &str = "Using a connected service";
/// How long a service may take before the line says that the Bot waits for it.
const SLOW_SERVICE: Duration = Duration::from_secs(10);
const MAX_SERVICE_CHARS: usize = 60;

/// What a call of `tool` does. Never the name of the tool.
pub(super) fn words_for(tool: &str) -> &'static str {
    own_words(tool).unwrap_or(ANOTHER_TOOL)
}

/// `None` for a tool that is not Sigo's. A tool of Sigo without words here fails a test.
fn own_words(tool: &str) -> Option<&'static str> {
    Some(match tool {
        "bot_read_tasks" => "Looking at its Tasks",
        "bot_create_task" | "bot_write_task" | super::proposals::PROPOSE_TASK => {
            "Writing down the Task"
        }
        "bot_dispatch_task" | "bot_restart_task" => "Starting an agent",
        "bot_stop_task" => "Stopping the agent",
        "bot_answer_request" => "Answering the agent",
        "bot_send_back" => "Asking the agent for a correction",
        "bot_read_result" => "Checking the result",
        "bot_present_result" => "Preparing the result for you",
        "bot_read_terminals" | "bot_propose_terminals" => "Looking at your terminals",
        "bot_read_materials" | "read_skill" => "Looking up how you want it done",
        "save_skill" => "Saving a skill",
        super::memory_tool::UPDATE_MEMORY => "Updating its memory",
        super::conversation_tools::READ_CONVERSATIONS => "Looking through your earlier messages",
        super::attachment_text::READ_ATTACHMENT => "Reading the file",
        super::questions::ASK_OWNER => "Preparing a question for you",
        super::new_bot::PROPOSE_BOT => "Preparing a new Bot",
        "list_routines" | "routine_read_reports" => "Looking at its Routines",
        "propose_routine_create" | "propose_routine_update" | "propose_routine_delete" => {
            "Preparing the Routine"
        }
        "bot_external_send" => "Preparing a message",
        SEARCH_TOOLS => "Looking at your connected services",
        CALL_TOOL => ANOTHER_TOOL,
        super::connection_waits::REQUEST_CONNECTION => "Asking for a connection",
        // They only settle how the turn ends or what its conversation is called.
        super::conversation_tools::NAME_CONVERSATION
        | super::reply::DECIDE_REPLY
        | "routine_nothing_to_report" => THINKING,
        _ => return None,
    })
}

/// A step that the line shows while it runs.
struct Step {
    words: String,
    /// The service that it asks.
    service: Option<String>,
}

impl Step {
    fn of(tool: &str) -> Self {
        Self {
            words: words_for(tool).to_owned(),
            service: None,
        }
    }

    fn in_service(called: &CalledService) -> Self {
        let name: String = called.name.chars().take(MAX_SERVICE_CHARS).collect();
        let words = match called.reads {
            Some(true) => format!("Reading {name}"),
            Some(false) => format!("Writing to {name}"),
            None => format!("Using {name}"),
        };
        Self {
            words,
            service: Some(name),
        }
    }
}

impl TurnEngine {
    /// Runs `call` while the conversation says what it does.
    pub(super) async fn show_step<T>(
        &self,
        bot: &BotId,
        turn: &TurnId,
        call: &ModelToolCall,
        run: impl Future<Output = T>,
    ) -> T {
        let step = self.step_of(call).await;
        if step.words == THINKING {
            return run.await;
        }
        self.supervisor.begin_step(bot, turn, step.words).await;
        let ran = match step.service {
            Some(service) => {
                let slow = self
                    .supervisor
                    .reword_step(bot, turn, format!("Waiting for {service}"));
                when_slow(run, slow).await
            }
            None => run.await,
        };
        self.supervisor.end_step(bot, turn).await;
        ran
    }

    async fn step_of(&self, call: &ModelToolCall) -> Step {
        let text = |key: &str| call.arguments.get(key).and_then(Value::as_str);
        match call.name.as_str() {
            CALL_TOOL => match (text("connectionId"), text("toolName")) {
                (Some(connection), Some(tool)) => self.service_step(connection, tool).await,
                _ => Step::of(CALL_TOOL),
            },
            super::connection_waits::REQUEST_CONNECTION => {
                let name = text("connectorId").and_then(sigo_connectors::catalog_name);
                Step {
                    words: name.map_or_else(
                        || words_for(&call.name).to_owned(),
                        |name| format!("Asking for {name}"),
                    ),
                    service: None,
                }
            }
            name => Step::of(name),
        }
    }

    async fn service_step(&self, connection: &str, tool: &str) -> Step {
        if let Some(connectors) = self.ports.connectors.as_ref()
            && let Ok(connection) = connection.parse()
            && let Some(called) = connectors.called_service(&connection, tool).await
        {
            return Step::in_service(&called);
        }
        Step::of(CALL_TOOL)
    }
}

/// Runs `slow` once when `run` takes longer than a person expects of a service.
async fn when_slow<T>(run: impl Future<Output = T>, slow: impl Future<Output = ()>) -> T {
    let mut run = std::pin::pin!(run);
    tokio::select! {
        biased;
        ran = &mut run => return ran,
        () = tokio::time::sleep(SLOW_SERVICE) => {}
    }
    slow.await;
    run.await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::turns::{TurnReply, execution::offered_tools};
    use crate::{ConversationKind, OutsideAccess};
    use std::cell::Cell;

    #[test]
    fn every_tool_that_a_model_can_get_has_words() {
        let mut names: Vec<String> = vec![super::super::conversation_tools::name_tool().name];
        for kind in [
            ConversationKind::MAIN,
            ConversationKind::SIDE,
            ConversationKind::TASK,
            ConversationKind::ROUTINE,
            ConversationKind::Webhook { verified: true },
            ConversationKind::Webhook { verified: false },
            ConversationKind::Outside(OutsideAccess::Read),
            ConversationKind::Outside(OutsideAccess::AnswerOnly),
        ] {
            for reply in [TurnReply::Always, TurnReply::Undecided] {
                for routine_turn in [false, true] {
                    let offered = offered_tools(kind, reply, routine_turn, true);
                    names.extend(offered.into_iter().map(|tool| tool.name));
                }
            }
        }
        for name in [
            CALL_TOOL,
            "bot_read_tasks",
            super::super::reply::DECIDE_REPLY,
        ] {
            assert!(names.iter().any(|offered| offered == name), "{name}");
        }
        for name in names {
            let words = own_words(&name);
            let words = words.unwrap_or_else(|| panic!("{name} needs words in `own_words`"));
            assert!(!words.contains('_') && !words.ends_with('.'), "{words}");
        }
    }

    /// The names that Claude Code and Codex have for their own tools, and one of a service.
    #[test]
    fn a_tool_that_nobody_knows_is_not_named() {
        for name in ["Bash", "WebSearch", "exec", "apply_patch", "create_issue"] {
            assert_eq!(words_for(name), ANOTHER_TOOL);
        }
    }

    #[test]
    fn a_service_is_named_with_what_the_call_does() {
        let words = |reads| {
            let name = "Linear".to_owned();
            Step::in_service(&CalledService { name, reads }).words
        };
        assert_eq!(words(Some(true)), "Reading Linear");
        assert_eq!(words(Some(false)), "Writing to Linear");
        assert_eq!(words(None), "Using Linear");
    }

    #[tokio::test(start_paused = true)]
    async fn only_a_slow_service_is_waited_for() {
        for (seconds, waits) in [(9, false), (11, true)] {
            let waited = Cell::new(false);
            let run = tokio::time::sleep(Duration::from_secs(seconds));
            when_slow(run, async { waited.set(true) }).await;
            assert_eq!(waited.get(), waits, "{seconds}");
        }
    }
}
