//! What a press of a button on a card does, and what it is answered with. Only the person who
//! pressed sees a toast.
//!
//! Lark waits three seconds for the answer. What takes longer goes on beside it.

use serde_json::{Value, json};

use super::inbound::Press;
use crate::{Connection, Context};

/// Deals with one press. `None` for a button that asks for nothing here, such as one that opens a
/// link.
#[expect(
    clippy::unused_async,
    reason = "every button that does something waits for the core"
)]
pub(super) async fn answer(
    _context: &Context,
    _connection: &Connection,
    press: &Press,
) -> Option<Value> {
    let action = press.value.get("action")?.as_str()?;
    // The value says which button it was. Whether this person may press it is asked of what is
    // saved, by `press.operator` and `press.message`.
    #[expect(clippy::match_single_binding, reason = "each button adds its arm")]
    match action {
        _ => Some(toast("This button no longer works. Open Sigo.")),
    }
}

pub(super) fn toast(content: &str) -> Value {
    json!({"toast": {"type": "info", "content": content}})
}
