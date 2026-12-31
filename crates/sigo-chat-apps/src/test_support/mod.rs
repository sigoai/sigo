//! Local stand-ins for the chat apps, and the places in the core where a test can stop it.

mod lark;
mod telegram;

pub use lark::{
    APP_ID, APP_SECRET, Edit, FakeLark, InGroup, NEW_APP_SECRET, Sent, direct_message, in_thread,
    listed, status, thread_of,
};
pub use telegram::{Conflict, FakeTelegram, NEW_TOKEN, TOKEN};

use std::{sync::Arc, time::Duration};
use tokio::sync::{Mutex, oneshot};

/// How long a test waits for something that must happen. A busy computer can be slow, so this is
/// not a claim about speed: only what never happens takes this long.
pub const PATIENCE: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Boundary {
    /// An event is admitted, and nothing of it is saved.
    BeforeStored,
    /// It is saved, and the chat app does not know.
    Stored,
    /// The chat app may know of it, and nothing of its files was asked for.
    BeforeDownload,
    /// The conversation of a group message is there, and the Bot does not have the message.
    Opened,
    /// The Bot is about to get it.
    BeforeTurn,
    BotCommitted,
    NoticeSent,
    /// The chat app has the card of a turn at work, and its message is not saved.
    CardSent,
    BeforeEnqueue,
    Enqueued,
    Sent(usize),
    Confirmed(usize),
    /// An event of the long connection is dealt with, and Lark does not know it yet.
    Confirming,
    /// Lark was sent the confirmation.
    Acknowledged,
}

type Pause = (Boundary, oneshot::Sender<()>);

#[derive(Clone, Default)]
pub(crate) struct Checkpoints(Arc<Mutex<Option<Pause>>>);

impl Checkpoints {
    pub(crate) async fn arm(&self, boundary: Boundary) -> oneshot::Receiver<()> {
        let (signal, reached) = oneshot::channel();
        *self.0.lock().await = Some((boundary, signal));
        reached
    }

    pub(crate) async fn pause(&self, boundary: Boundary) {
        let mut armed = self.0.lock().await;
        if armed
            .as_ref()
            .is_some_and(|(target, _)| *target == boundary)
            && let Some((_, signal)) = armed.take()
        {
            drop(armed);
            let _ = signal.send(());
            std::future::pending::<()>().await;
        }
    }
}
