//! The updater owns its blocking work so signature checks, lock contention and
//! migration rehearsal cannot occupy the daemon's executor. A cancelled caller
//! closes the progress channel before joining the worker.

use std::io;
use tokio::sync::{mpsc, oneshot};

use sigo_platform::worker::OwnedWorker;

pub(super) async fn run<T: Send + 'static>(
    operation: impl FnOnce() -> T + Send + 'static,
) -> io::Result<T> {
    OwnedWorker::new("sigo-update", 1).run(operation).await
}

pub(super) async fn progress<T: Send + 'static, P: Send + 'static>(
    operation: impl FnOnce(mpsc::Sender<P>) -> T + Send + 'static,
    mut report: impl FnMut(P),
) -> io::Result<T> {
    let worker = OwnedWorker::new("sigo-update", 1);
    // Drop the receiver before the worker joins on cancellation.
    let (sender, mut events) = mpsc::channel(8);
    let (reply, receiver) = oneshot::channel();
    worker.try_submit(move || {
        let _ = reply.send(operation(sender));
    })?;
    while let Some(event) = events.recv().await {
        report(event);
    }
    receiver
        .await
        .map_err(|_| io::Error::other("Update worker stopped."))
}
