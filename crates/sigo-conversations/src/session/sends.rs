use sigo_types::id::{ChatRowId, ChatSendId, CliSessionId};
use std::collections::{HashMap, VecDeque};

/// A message on its way to its row.
pub(super) struct Sent {
    pub(super) id: ChatSendId,
    pub(super) text: String,
    pub(super) at: i64,
}

/// What Chat views sent to a terminal. It is kept when nobody watches: a device that lost its connection comes back
/// to see whether its message arrived.
#[derive(Default)]
pub(crate) struct Sends {
    pub(super) conversation: Option<CliSessionId>,
    /// Not on a row yet.
    pub(super) waiting: VecDeque<Sent>,
    /// The `send_id` of rows, by their id.
    pub(super) rows: HashMap<ChatRowId, ChatSendId>,
}

impl Sends {
    pub(crate) fn is_empty(&self) -> bool {
        self.waiting.is_empty() && self.rows.is_empty()
    }
}
