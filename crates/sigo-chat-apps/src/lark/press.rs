//! What a press of a button on a card is answered with. Only the person who pressed sees a toast.

use serde_json::{Value, json};

/// No card that Sigo sends has a button that Lark reports yet, so this one is of another program.
pub(super) fn answer() -> Value {
    json!({"toast": {"type": "info", "content": "This button no longer works. Open Sigo."}})
}
