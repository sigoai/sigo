//! Local stand-ins for the chat apps, and the places in the core where a test can stop it.

mod telegram;

pub use telegram::{Conflict, FakeTelegram, NEW_TOKEN, TOKEN};

use std::sync::Arc;
use tokio::sync::{Mutex, oneshot};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Boundary {
    BotCommitted,
    NoticeSent,
    BeforeEnqueue,
    Enqueued,
    Sent(usize),
    Confirmed(usize),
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
