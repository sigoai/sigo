//! What becomes of a **Request** of an agent that works for a Bot (ADR-0103, ADR-0104).
//!
//! Code goes first, in a fixed order: the Attempt's own report command is let through, a
//! **Guardrail** goes to the owner, and so does a request that Sigo cannot read in full or that has
//! several questions. Only what is left reaches the Bot, which can pick one option for this one
//! time, reply in words, or pass it on.

mod git;
mod guardrails;
mod hosts;
mod intake;
mod judge;
mod options;
mod record;
mod send;
mod shell;
mod stopped;
mod wrappers;

#[cfg(test)]
mod tests;

use std::path::Path;

pub(crate) use self::intake::{RequestIntake, Sight};
pub(super) use self::judge::{BadAnswer, ToBot, Took, answer_of_bot, prompt};
pub(crate) use self::record::{Asked, AskedKind, Record, Records};
pub(crate) use self::send::AnswerSender;
pub(super) use self::send::may_have_arrived;
pub(super) use self::stopped::{NextStop, next_stop};
use super::state::fits_fence;
use crate::attempt_machine::RequestClass;
use crate::records::BotGuardrailRule;

/// What code alone says about a Request.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Sorted {
    class: RequestClass,
    /// The label of the Guardrail it hits.
    guardrail: Option<String>,
    /// Whether the Bot may see it at all.
    for_bot: bool,
}

impl Sorted {
    /// The owner looks at it, because Sigo cannot.
    const UNREADABLE: Self = Self {
        class: RequestClass::Unreadable,
        guardrail: None,
        for_bot: false,
    };

    const fn report() -> Self {
        Self {
            class: RequestClass::ReportCommand,
            guardrail: None,
            for_bot: false,
        }
    }
}

/// Sorts everything but the report command. The order is fixed: a Guardrail first, then what Sigo
/// cannot read or what has more than one answer. `directory` is where the agent works.
fn sort(asked: &Asked, rules: &[BotGuardrailRule], directory: Option<&Path>) -> Sorted {
    let to_owner = |class| Sorted {
        class,
        guardrail: None,
        for_bot: false,
    };
    if asked.kind == AskedKind::Screen {
        return to_owner(RequestClass::Unreadable);
    }
    if let Some(rule) = guardrails::hit(rules, &asked.text_for_rules(), directory) {
        return Sorted {
            guardrail: Some(rule.label.clone()),
            ..to_owner(RequestClass::Guardrail)
        };
    }
    if asked.cut || !fits_fence(&judge::describe(asked)) {
        return to_owner(RequestClass::Unreadable);
    }
    if asked.only_question().is_none() {
        return to_owner(RequestClass::SeveralQuestions);
    }
    Sorted {
        class: RequestClass::Judgeable,
        guardrail: None,
        // The answer to a question of the agent program itself lasts.
        for_bot: asked.kind != AskedKind::List,
    }
}
