//! Files owns the blocking walks, bounded reads and CPU-heavy search passes. A walk can take
//! many filesystem calls, and its iterator must stay off the threads serving terminals.

use std::sync::{Arc, Mutex};
use std::thread::{Builder, JoinHandle};

use sigo_types::sync::MutexExt as _;
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc, oneshot};

use crate::FilesError;

type Job = Box<dyn FnOnce() + Send>;

#[derive(Clone)]
pub(crate) struct Scans {
    workers: Arc<Mutex<Option<Workers>>>,
    streams: Arc<Semaphore>,
}

impl Default for Scans {
    fn default() -> Self {
        Self {
            workers: Arc::default(),
            streams: Arc::new(Semaphore::new(16)),
        }
    }
}

struct Workers {
    queue: Option<mpsc::Sender<Job>>,
    threads: Vec<JoinHandle<()>>,
}

impl Workers {
    fn start() -> Option<Self> {
        // Wait for a slot when full. A cancelled caller drops its reply, so queued work can
        // be skipped. Keep a second lane for short operations while a search walks the tree.
        let (queue, jobs) = mpsc::channel::<Job>(16);
        let jobs = Arc::new(Mutex::new(jobs));
        let mut workers = Self {
            queue: Some(queue),
            threads: Vec::new(),
        };
        for _ in 0..2 {
            let jobs = Arc::clone(&jobs);
            #[expect(
                clippy::disallowed_methods,
                reason = "Files joins its scan threads on drop"
            )]
            let thread = Builder::new()
                .name("sigo-files-scan".into())
                .spawn(move || {
                    loop {
                        let next = jobs.lock_unpoisoned().blocking_recv();
                        let Some(job) = next else { return };
                        job();
                    }
                })
                .ok()?;
            workers.threads.push(thread);
        }
        Some(workers)
    }
}

impl Drop for Workers {
    fn drop(&mut self) {
        self.queue.take();
        for thread in self.threads.drain(..) {
            let _ = thread.join();
        }
    }
}

impl Scans {
    fn queue(&self) -> Option<mpsc::Sender<Job>> {
        let mut workers = self.workers.lock_unpoisoned();
        if workers.is_none() {
            *workers = Workers::start();
        }
        workers.as_ref()?.queue.clone()
    }

    pub(crate) async fn run<T: Send + 'static>(
        &self,
        job: impl FnOnce() -> T + Send + 'static,
    ) -> Option<T> {
        let (reply, result) = oneshot::channel();
        self.queue()?
            .send(Box::new(move || {
                if !reply.is_closed() {
                    let _ = reply.send(job());
                }
            }))
            .await
            .ok()?;
        result.await.ok()
    }

    pub(crate) fn stream_slot(&self) -> Result<OwnedSemaphorePermit, FilesError> {
        // Streams have independent threads. Bound their count even if clients stop reading.
        Arc::clone(&self.streams).try_acquire_owned().map_err(|_| {
            FilesError::limit_exceeded("Too many open file streams. Close a file and try again.")
        })
    }
}
