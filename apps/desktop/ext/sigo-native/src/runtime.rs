//! Owned Tokio runtime and structured concurrency root for `sigo-native` (ADR-0082, ADR-0087).

use std::future::Future;

use tokio::runtime::{Builder, Handle, Runtime};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::state::ShellError;

/// Process-scoped Tokio runtime owned by the `sigo-native` composition root.
///
/// All background tasks are tracked with `TaskTracker` and cancelled via `CancellationToken` on
/// shutdown (ADR-0082: no detached `tokio::spawn`).
pub struct ShellRuntime {
    runtime: Runtime,
    tracker: TaskTracker,
    shutdown: CancellationToken,
}

impl ShellRuntime {
    /// Builds a dedicated multi-threaded Tokio runtime for desktop client work.
    pub fn new() -> Result<Self, ShellError> {
        let runtime = Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("sigo-native-rt")
            .enable_all()
            .build()
            .map_err(|err| ShellError::RuntimeInit(err.to_string()))?;
        tracing::debug!("initialized sigo-native Tokio runtime");
        Ok(Self {
            runtime,
            tracker: TaskTracker::new(),
            shutdown: CancellationToken::new(),
        })
    }

    /// Returns a handle to the owned Tokio runtime.
    pub fn handle(&self) -> Handle {
        self.runtime.handle().clone()
    }

    /// Returns the shared shutdown cancellation token.
    pub fn shutdown_token(&self) -> CancellationToken {
        self.shutdown.clone()
    }

    /// Spawns a tracked task on the owned runtime (ADR-0082 structured concurrency).
    pub fn spawn_tracked<F>(&self, future: F)
    where
        F: Future<Output = ()> + Send + 'static,
    {
        let _guard = self.runtime.enter();
        drop(self.tracker.spawn(future));
    }

    /// Cancels all tracked tasks and marks the tracker closed.
    pub fn request_shutdown(&self) {
        self.shutdown.cancel();
        self.tracker.close();
    }
}

impl Drop for ShellRuntime {
    fn drop(&mut self) {
        self.request_shutdown();
    }
}
