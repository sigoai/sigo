//! Conversation readers own their threads. Each job can hold a transcript cursor, inspect
//! process files, or ask an agent while a different terminal is already waiting on disk.

use std::sync::Arc;
use std::thread::{Builder, JoinHandle};

use tokio::runtime::Handle;
use tokio::sync::{Semaphore, oneshot};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

/// Keep terminal reads and background command discovery independent. A saturated group waits
/// for a slot. Dropping the caller cancels its probe, while the tracked job still owns the join.
#[derive(Clone)]
pub(crate) struct Readers {
    tasks: TaskTracker,
    stops: CancellationToken,
    slots: Arc<Semaphore>,
}

impl Readers {
    pub(crate) fn new(tasks: TaskTracker, stops: CancellationToken) -> Self {
        Self {
            tasks,
            stops,
            slots: Arc::new(Semaphore::new(8)),
        }
    }

    pub(crate) async fn read<T: Send + 'static>(
        &self,
        job: impl FnOnce(&CancellationToken) -> T + Send + 'static,
    ) -> Option<T> {
        let slot = tokio::select! {
            () = self.stops.cancelled() => return None,
            slot = Arc::clone(&self.slots).acquire_owned() => slot.ok()?,
        };
        let stops = self.stops.child_token();
        let _cancel = stops.clone().drop_guard();
        self.tasks
            .spawn(async move {
                let _slot = slot;
                run(&stops, job).await
            })
            .await
            .ok()?
    }
}

struct Reader {
    stop: CancellationToken,
    thread: Option<JoinHandle<()>>,
}

impl Drop for Reader {
    fn drop(&mut self) {
        self.stop.cancel();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// The owner waits asynchronously for the result. The adapter uses the host runtime for subprocess I/O.
pub(crate) async fn run<T: Send + 'static>(
    stops: &CancellationToken,
    read: impl FnOnce(&CancellationToken) -> T + Send + 'static,
) -> Option<T> {
    let (done, result) = oneshot::channel();
    let stop = stops.child_token();
    let cancelled = stop.clone();
    let runtime = Handle::current();
    #[expect(
        clippy::disallowed_methods,
        reason = "the request owns and joins its reader"
    )]
    let thread = Builder::new()
        .name("sigo-conversation".into())
        .spawn(move || {
            let _entered = runtime.enter();
            let _ = done.send(read(&cancelled));
        })
        .ok()?;
    let reader = Reader {
        stop,
        thread: Some(thread),
    };
    let value = result.await.ok();
    drop(reader);
    value
}
