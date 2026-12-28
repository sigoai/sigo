//! What a press of a button on a card does, and what it is answered with. Only the person who
//! pressed sees a toast.
//!
//! Lark waits three seconds for the answer. What takes longer goes on beside it.

use serde::Deserialize;
use serde_json::{Value, json};
use sigo_types::id::TurnId;

use super::inbound::Press;
use crate::{Connection, Context, working::Stop};

/// Deals with one press. `None` for a button that asks for nothing here, such as one that opens a
/// link. The value says which button it was. Whether this person may press it is asked of what is
/// saved.
pub(super) async fn answer(
    context: &Context,
    connection: &Connection,
    press: &Press,
) -> Option<Value> {
    Some(match press.value.get("action")?.as_str()? {
        "stop" => toast(stop(context, connection, press).await),
        _ => toast(UNKNOWN),
    })
}

const UNKNOWN: &str = "This button no longer works. Open Sigo.";

pub(super) fn toast(content: &str) -> Value {
    json!({"toast": {"type": "info", "content": content}})
}

async fn stop(context: &Context, connection: &Connection, press: &Press) -> &'static str {
    #[derive(Deserialize)]
    struct Button {
        turn: TurnId,
    }
    let Ok(Button { turn }) = Button::deserialize(&press.value) else {
        return UNKNOWN;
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
