use super::{MuxStream, SendHalf};
use sigo_types::sync::MutexExt;
use tokio::sync::watch;

/// Observes one stream's outbound CLOSE without keeping the stream itself alive.
/// A reset or carrier failure also releases the waiter.
#[derive(Clone)]
pub struct CloseReceipt(watch::Receiver<bool>);

impl CloseReceipt {
    pub async fn wait(mut self) {
        let _ = self.0.wait_for(|&sent| sent).await;
    }
}

impl MuxStream {
    /// Half-closes the sending direction after any queued write finishes.
    pub fn close(&self) {
        let should_wake = {
            let mut state = self.session.state.lock_unpoisoned();
            if let Some(stream) = state.streams.get_mut(&self.id)
                && stream.send_half == SendHalf::Open
                && stream.failure.is_none()
            {
                stream.send_half = SendHalf::Closing;
                true
            } else {
                false
            }
        };
        if should_wake {
            self.session.write_notify.notify_one();
        }
    }

    /// Half-closes the sending direction and waits until the `CLOSE` frame is flushed on the wire
    /// (or the stream/session fails), so a trailer written immediately before is never raced by
    /// session shutdown or a subsequent `RESET`.
    pub async fn close_and_flush(&self) {
        self.close();
        self.close_receipt().wait().await;
    }

    /// Subscribes before a handler returns so its caller can wait for the exact reply.
    pub fn close_receipt(&self) -> CloseReceipt {
        CloseReceipt(self.close_sent_rx.clone())
    }
}
