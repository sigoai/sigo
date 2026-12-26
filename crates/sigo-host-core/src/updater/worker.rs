//! The updater owns its blocking work so signature checks, lock contention and
//! migration rehearsal cannot occupy the daemon's executor. A cancelled caller
//! closes the progress channel before joining the worker.

use std::io;
use std::thread::JoinHandle;

use tokio::sync::{mpsc, oneshot};

struct Worker(Option<JoinHandle<()>>);

impl Drop for Worker {
    fn drop(&mut self) {
        if let Some(handle) = self.0.take() {
            let _ = handle.join();
        }
    }
}

fn start<T: Send + 'static>(
    operation: impl FnOnce() -> T + Send + 'static,
) -> io::Result<(Worker, oneshot::Receiver<T>)> {
    let (reply, receiver) = oneshot::channel();
    #[expect(
        clippy::disallowed_methods,
        reason = "the updater owns and joins its service and staging threads"
    )]
    let handle = std::thread::Builder::new()
        .name("sigo-update".into())
        .spawn(move || {
            let _ = reply.send(operation());
        })?;
    Ok((Worker(Some(handle)), receiver))
}

pub(super) async fn run<T: Send + 'static>(
    operation: impl FnOnce() -> T + Send + 'static,
) -> io::Result<T> {
    let (_worker, receiver) = start(operation)?;
    receiver
        .await
        .map_err(|_| io::Error::other("Update worker stopped."))
}

pub(super) async fn progress<T: Send + 'static, P: Send + 'static>(
    operation: impl FnOnce(mpsc::Sender<P>) -> T + Send + 'static,
    mut report: impl FnMut(P),
) -> io::Result<T> {
    let (sender, events) = mpsc::channel(8);
    let (_worker, receiver) = start(move || operation(sender))?;
    // Drop this receiver before the join guard if the future is cancelled.
    let mut events = events;
    while let Some(event) = events.recv().await {
        report(event);
    }
    receiver
        .await
        .map_err(|_| io::Error::other("Update worker stopped."))
}
