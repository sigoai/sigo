//! A resource's private, lazy FIFO for synchronous operations. Jobs capture the data
//! they need, never the worker that runs them. Closing the last owner drains accepted
//! jobs even if their callers have already dropped the replies.

use std::io;
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};

use sigo_types::sync::MutexExt;
use tokio::sync::{mpsc, oneshot};

type Job = Box<dyn FnOnce() + Send>;

#[derive(Clone)]
pub struct OwnedWorker {
    name: &'static str,
    capacity: usize,
    owner: Arc<Owner>,
}

#[derive(Default)]
struct Owner(Mutex<Option<Thread>>);

struct Thread {
    sender: mpsc::Sender<Job>,
    handle: JoinHandle<()>,
}

impl OwnedWorker {
    /// One queue and one thread per resource. The first submission starts the thread.
    pub fn new(name: &'static str, capacity: usize) -> Self {
        Self {
            name,
            capacity: capacity.max(1),
            owner: Arc::default(),
        }
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "each resource owns its named thread and joins it on drop"
    )]
    fn sender(&self) -> io::Result<mpsc::Sender<Job>> {
        let mut thread = self.owner.0.lock_unpoisoned();
        if let Some(thread) = thread.as_ref() {
            return Ok(thread.sender.clone());
        }
        let (sender, mut queue) = mpsc::channel::<Job>(self.capacity);
        let handle = thread::Builder::new()
            .name(self.name.into())
            .spawn(move || {
                while let Some(job) = queue.blocking_recv() {
                    job();
                }
            })?;
        *thread = Some(Thread {
            sender: sender.clone(),
            handle,
        });
        Ok(sender)
    }

    /// Backpressure suspends the caller without occupying an executor thread.
    pub async fn run<T: Send + 'static>(
        &self,
        job: impl FnOnce() -> T + Send + 'static,
    ) -> io::Result<T> {
        let (reply, result) = oneshot::channel();
        self.sender()?
            .send(Box::new(move || {
                let _ = reply.send(job());
            }))
            .await
            .map_err(|_| io::ErrorKind::BrokenPipe)?;
        result.await.map_err(io::Error::other)
    }

    /// Main-thread callbacks must handle a full queue without waiting.
    pub fn try_submit(&self, job: impl FnOnce() + Send + 'static) -> io::Result<()> {
        self.sender()?
            .try_send(Box::new(job))
            .map_err(|err| match err {
                mpsc::error::TrySendError::Full(_) => io::ErrorKind::WouldBlock.into(),
                mpsc::error::TrySendError::Closed(_) => io::ErrorKind::BrokenPipe.into(),
            })
    }
}

impl Drop for Owner {
    fn drop(&mut self) {
        if let Some(Thread { sender, handle }) = self.0.lock_unpoisoned().take() {
            drop(sender);
            if handle.thread().id() != thread::current().id() {
                let _ = handle.join();
            }
        }
    }
}
