//! What a press of a button on a card does, and what it is answered with. Only the person who
//! pressed sees a toast.
//!
//! Lark waits three seconds for the answer. What takes longer goes on beside it.

use serde::Deserialize;
use serde_json::{Value, json};
use sigo_types::id::TurnId;

use super::{inbound::Press, notice};
use crate::{Connection, Context, notices::Chosen, working::Stop};

/// The button that answers a Question with one of its choices.
pub(super) const ANSWER: &str = "answer";

/// The button that stops a turn.
pub(super) const STOP: &str = "stop";

const GONE: &str = "This button no longer works. Open Sigo.";

/// Deals with one press. `None` for a button that asks for nothing here, such as one that opens a
/// link.
pub(super) async fn answer(
    context: &Context,
    connection: &Connection,
    press: &Press,
) -> Option<Value> {
    // The value says which button it was. Whether this person may press it is asked of what is
    // saved, by `press.operator` and `press.message`.
    Some(match press.value.get("action")?.as_str()? {
        ANSWER => choose(context, connection, press).await,
        STOP => toast(stop(context, connection, press).await),
        _ => toast(GONE),
    })
}

async fn choose(context: &Context, connection: &Connection, press: &Press) -> Value {
    let choice = press.value.get("choice").and_then(Value::as_u64);
    let Some(choice) = choice.and_then(|choice| usize::try_from(choice).ok()) else {
        return toast(GONE);
    };
    let chosen = context.choose(connection, &press.operator, &press.message, choice);
    match chosen.await {
        // The buttons go at once, for everybody who sees the card.
        Ok(Chosen::Now(question)) => notice::replacement(&question),
        Ok(Chosen::NotOwner) => toast("Only the owner of this Bot can answer this."),
        Ok(Chosen::NoChoice) => toast(GONE),
        Err(_) => toast("Sigo could not take your answer. Try again."),
    }
}

pub(super) fn toast(content: &str) -> Value {
    json!({"toast": {"type": "info", "content": content}})
}

async fn stop(context: &Context, connection: &Connection, press: &Press) -> &'static str {
    #[derive(Deserialize)]
    struct Button {
        turn: TurnId,
    }
    let Ok(Button { turn }) = Button::deserialize(&press.value) else {
        return GONE;
    };
    match context
        .ask_to_stop(connection, &turn, &press.message, &press.operator)
        .await
    {
        Ok(Stop::Asked) => "Stopping.",
        Ok(Stop::NotAllowed) => {
            "Only the person who asked and the owner of this Bot can stop this."
        }
        Ok(Stop::Over) => "This has already ended.",
        Err(_) => "Sigo could not stop this. Try again.",
    }
}
