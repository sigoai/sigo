//! Waiting for the answer of a single-owner actor that can exit on its own.

use tokio::sync::{mpsc, oneshot};

/// The actor's answer to a command that `tx` accepted; `None` when the actor exited without one.
///
/// Waiting for `reply` alone can take forever. A command that is sent while the actor drops its
/// receiver can stay in the channel, and the channel, with the reply sender inside the command,
/// lives as long as the caller's `tx`.
pub(crate) async fn reply_from<C, T>(
    tx: &mpsc::Sender<C>,
    mut reply: oneshot::Receiver<T>,
) -> Option<T> {
    tokio::select! {
        biased;
        answer = &mut reply => answer.ok(),
        // The actor answers before it drops its receiver, so an answer is already here.
        () = tx.closed() => reply.try_recv().ok(),
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_command_left_in_the_channel_of_an_exited_actor_has_no_answer() {
        let (tx, rx) = mpsc::channel(1);
        let (reply, answer) = oneshot::channel::<()>();
        // `send` takes a permit and then writes. The actor exits between the two.
        let permit = tx.reserve().await.expect("the actor runs");
        drop(rx);
        permit.send(reply);
        let answered = tokio::time::timeout(Duration::from_secs(60), reply_from(&tx, answer)).await;
        assert_eq!(answered, Ok(None));
    }

    #[tokio::test]
    async fn the_last_answer_of_an_actor_arrives_after_it_exited() {
        let (tx, mut rx) = mpsc::channel(1);
        let (reply, answer) = oneshot::channel();
        tx.send(reply).await.expect("the actor runs");
        let command = rx.recv().await.expect("the command");
        command.send(7).expect("the caller waits");
        drop(rx);
        assert_eq!(reply_from(&tx, answer).await, Some(7));
    }
}
