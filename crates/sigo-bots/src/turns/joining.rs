//! Messages that the owner sends while a turn runs, and how they get into it (ADR-0133).
use sigo_types::BoxFuture;
use sigo_types::id::TurnId;

use super::provider::BrainMessage;

/// What waits in a turn of its own, and can go into the turn that runs.
pub(crate) struct WaitingMessages {
    /// The turn in which they wait. It names them until the CLI took them.
    pub from: TurnId,
    pub messages: Vec<BrainMessage>,
}

/// Where the driver of a CLI gets the messages that came after its turn began.
pub(crate) trait Joining: Send + Sync {
    /// Returns when another message may wait.
    fn arrived(&self) -> BoxFuture<'_, ()>;

    /// The messages that waited longest. They are recorded as sent before this returns, so the caller
    /// has to send them, once.
    fn send_next(&self) -> BoxFuture<'_, Option<WaitingMessages>>;

    /// The CLI confirmed that the model reads them in this turn.
    fn taken<'a>(&'a self, from: &'a TurnId) -> BoxFuture<'a, ()>;
}
