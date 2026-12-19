//! Consumer-owned port traits and `PartialEq`-deduplicated slice channels for `sigo-shell-client`.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use sigo_environment_client::{EnvironmentClientError, EnvironmentStreamEvent, InboxStreamEvent};
use tokio::sync::watch;

/// Heap-allocated future used by object-safe stream ports.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Consumer-owned port for consuming `EnvironmentStreamService/StreamEnvironment` events.
pub trait ShellEnvironmentStreamPort: Send {
    fn next_event(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<EnvironmentStreamEvent>, EnvironmentClientError>>;

    fn close(&mut self);
}

/// Consumer-owned port for consuming `InboxService/StreamInbox` events for one Environment.
pub trait ShellInboxStreamPort: Send {
    fn next_event(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<InboxStreamEvent>, EnvironmentClientError>>;

    fn close(&mut self);
}

/// Equality-checked reactive slice publisher backed by `tokio::sync::watch`.
///
/// Publishing a value equal to the current slice (`PartialEq`) performs ZERO notifications,
/// guaranteeing downstream signals and QuickJS listeners stay completely idle on unrelated updates.
#[derive(Debug)]
pub struct SliceSlot<T: Clone + PartialEq> {
    tx: watch::Sender<T>,
    notifications: Arc<AtomicU64>,
}

impl<T: Clone + PartialEq> SliceSlot<T> {
    /// Creates a new slice slot initialized with `initial`.
    #[must_use]
    pub fn new(initial: T) -> Self {
        let (tx, _) = watch::channel(initial);
        Self {
            tx,
            notifications: Arc::new(AtomicU64::new(0)),
        }
    }

    /// Publishes `next` only when `next != current`. Returns `true` if a notification was emitted.
    pub fn publish(&self, next: T) -> bool {
        let changed = self.tx.send_if_modified(|current| {
            if *current == next {
                false
            } else {
                *current = next;
                true
            }
        });
        if changed {
            self.notifications.fetch_add(1, Ordering::AcqRel);
        }
        changed
    }

    /// Returns a clone of the current slice value.
    #[must_use]
    pub fn current(&self) -> T {
        self.tx.borrow().clone()
    }

    /// Total number of notifications emitted since creation (for diagnostics and tests).
    #[must_use]
    pub fn notification_count(&self) -> u64 {
        self.notifications.load(Ordering::Acquire)
    }

    /// Subscribes a receiver that wakes only when the slice value actually changes.
    #[must_use]
    pub fn subscribe(&self) -> SliceReceiver<T> {
        SliceReceiver {
            rx: self.tx.subscribe(),
        }
    }
}

/// Subscriber handle for a `PartialEq`-deduplicated slice slot.
#[derive(Debug, Clone)]
pub struct SliceReceiver<T: Clone + PartialEq> {
    rx: watch::Receiver<T>,
}

impl<T: Clone + PartialEq> SliceReceiver<T> {
    /// Returns the latest slice value without marking it seen.
    #[must_use]
    pub fn borrow_clone(&self) -> T {
        self.rx.borrow().clone()
    }

    /// Returns `true` if a new, unequal value has been published since this receiver last observed it.
    #[must_use]
    pub fn has_changed(&self) -> bool {
        self.rx.has_changed().unwrap_or(false)
    }

    /// Marks the current value as seen and returns a clone of it.
    #[must_use]
    pub fn borrow_and_update_clone(&mut self) -> T {
        self.rx.borrow_and_update().clone()
    }

    /// Waits until a new, unequal value is published.
    pub async fn changed(&mut self) -> Result<(), watch::error::RecvError> {
        self.rx.changed().await
    }
}
