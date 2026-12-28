//! Request handling before a supervisor can act.

use crate::attempts::guardrails;
use crate::record::{self, Asked, AskedKind};
mod observe;
mod send;
mod stopped;
pub use self::observe::RequestIntake;
pub(crate) use self::observe::Sight;
pub use self::send::AnswerSender;
pub(crate) use self::send::may_have_arrived;
pub(crate) use self::stopped::{NextStop, next_stop};

use crate::attempt_machine::{Judge, RequestClass};
use crate::attempts::{AttemptsError, guardrails::GuardrailRule};
use std::path::Path;

/// The supervisor supplies its policy and decides whether the text fits its input limits.
pub trait RequestPolicy: Send + Sync {
    fn policy<'a>(
        &'a self,
        id: &'a sigo_types::id::BotId,
    ) -> sigo_types::BoxFuture<'a, Result<(Judge, Vec<GuardrailRule>), AttemptsError>>;
    fn fits(&self, asked: &Asked) -> bool;
}

/// What code alone says about a Request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sorted {
    pub class: RequestClass,
    /// The label of the Guardrail it hits.
    pub guardrail: Option<String>,
    /// Whether the Bot may see it at all.
    pub for_bot: bool,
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
pub fn sort(
    asked: &Asked,
    rules: &[GuardrailRule],
    directory: Option<&Path>,
    fits: impl FnOnce(&Asked) -> bool,
) -> Sorted {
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
    if asked.cut || !fits(asked) {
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
