//! The background tasks of one terminal session.

use std::time::Duration;

use tokio::runtime::Handle;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

/// Spawns, cancels and joins the tasks of one session on the runtime that opened it.
///
/// Panes are called from threads outside that runtime, such as the AppKit main thread, where
/// `tokio::spawn` and `TaskTracker::spawn` panic. Spawning here works from any thread.
#[derive(Clone)]
pub(crate) struct SessionTasks {
    runtime: Handle,
    tracker: TaskTracker,
    shutdown: CancellationToken,
}

impl SessionTasks {
    /// Tasks on the current runtime. An async caller always has one.
    pub(crate) fn on_current_runtime() -> Self {
        Self {
            runtime: Handle::current(),
            tracker: TaskTracker::new(),
            shutdown: CancellationToken::new(),
        }
    }

    pub(crate) fn spawn<F>(&self, task: F)
    where
        F: Future<Output = ()> + Send + 'static,
    {
        drop(self.tracker.spawn_on(task, &self.runtime));
    }

    /// Runs `then` once after `delay`, unless the session ends first.
    pub(crate) fn spawn_after(&self, delay: Duration, then: impl FnOnce() + Send + 'static) {
        let shutdown = self.shutdown.clone();
        self.spawn(async move {
            tokio::select! {
                biased;
                () = shutdown.cancelled() => {}
                () = tokio::time::sleep(delay) => then(),
            }
        });
    }

    /// A token that ends with the session and can be cancelled before it.
    pub(crate) fn child_token(&self) -> CancellationToken {
        self.shutdown.child_token()
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.shutdown.is_cancelled()
    }

    pub(crate) fn cancel(&self) {
        self.shutdown.cancel();
    }

    /// Waits for every task to end. Call [`Self::cancel`] first.
    pub(crate) async fn join(&self) {
        self.tracker.close();
        self.tracker.wait().await;
    }
}
