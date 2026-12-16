//! Live per-device session tracking and immediate revocation watch fan-out (ADR-0066, ADR-0072).
//!
//! Used by `relay_responder` to tear down active Noise NK + mux sessions the instant a device is
//! revoked, and exposed to downstream long-lived stream handlers (Terminal records, Files in
//! SIGO-844, Conversations in SIGO-845, Inbox in SIGO-861) so every stream for a revoked device
//! terminates immediately without waiting for the next frame.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use tokio::sync::watch;

struct DeviceWatchSlot {
    generation: u64,
    revoked_tx: watch::Sender<bool>,
    active_watchers: usize,
}

#[derive(Default)]
struct WatchRegistryInner {
    next_generation: u64,
    slots: HashMap<String, DeviceWatchSlot>,
}

/// Shared registry of active device sessions and immediate revocation notifications.
#[derive(Clone, Default)]
pub struct AccessRevocationWatch {
    inner: Arc<Mutex<WatchRegistryInner>>,
}

impl AccessRevocationWatch {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers an active session or long-lived stream for `device_id`.
    ///
    /// Dropping the returned [`DeviceSessionWatch`] automatically decrements the device's active
    /// session count (used for `online` status reporting). Calling [`DeviceSessionWatch::revoked`]
    /// resolves immediately when [`Self::notify_revoked`] is invoked for `device_id`.
    pub fn watch_device(&self, device_id: &str) -> DeviceSessionWatch {
        let mut guard = self.inner.lock().expect("access watch lock poisoned");
        let next_gen = guard.next_generation.wrapping_add(1).max(1);
        guard.next_generation = next_gen;

        let slot = guard
            .slots
            .entry(device_id.to_owned())
            .or_insert_with(|| DeviceWatchSlot {
                generation: next_gen,
                revoked_tx: watch::channel(false).0,
                active_watchers: 0,
            });
        slot.active_watchers = slot.active_watchers.saturating_add(1);
        let generation = slot.generation;
        let rx = slot.revoked_tx.subscribe();

        DeviceSessionWatch {
            registry: self.clone(),
            device_id: device_id.to_owned(),
            generation,
            rx,
        }
    }

    /// Returns a pre-triggered watch for a device that was already revoked before registration.
    pub fn already_revoked(&self, device_id: &str) -> DeviceSessionWatch {
        let (tx, rx) = watch::channel(true);
        drop(tx);
        DeviceSessionWatch {
            registry: self.clone(),
            device_id: device_id.to_owned(),
            generation: 0,
            rx,
        }
    }

    /// Immediately notifies ALL active sessions and streams for `device_id` that trust was revoked.
    ///
    /// Detaches the old generation's channel from the map so that if the device is later restored
    /// and re-enrolled, new sessions receive a clean un-triggered watch channel.
    pub fn notify_revoked(&self, device_id: &str) {
        let removed = {
            let mut guard = self.inner.lock().expect("access watch lock poisoned");
            guard.slots.remove(device_id)
        };
        if let Some(slot) = removed {
            let _ = slot.revoked_tx.send(true);
        }
    }

    /// Returns the set of `device_id`s that currently hold at least one live session watch.
    pub fn online_device_ids(&self) -> HashSet<String> {
        let guard = self.inner.lock().expect("access watch lock poisoned");
        guard
            .slots
            .iter()
            .filter(|(_, slot)| slot.active_watchers > 0 && !*slot.revoked_tx.borrow())
            .map(|(id, _)| id.clone())
            .collect()
    }

    fn release(&self, device_id: &str, generation: u64) {
        if generation == 0 {
            return;
        }
        let mut guard = self.inner.lock().expect("access watch lock poisoned");
        let remove = if let Some(slot) = guard.slots.get_mut(device_id) {
            if slot.generation == generation {
                slot.active_watchers = slot.active_watchers.saturating_sub(1);
                slot.active_watchers == 0
            } else {
                false
            }
        } else {
            false
        };
        if remove {
            guard.slots.remove(device_id);
        }
    }
}

/// RAII handle binding a live session or stream to a device's revocation status.
pub struct DeviceSessionWatch {
    registry: AccessRevocationWatch,
    device_id: String,
    generation: u64,
    rx: watch::Receiver<bool>,
}

impl DeviceSessionWatch {
    pub fn device_id(&self) -> &str {
        &self.device_id
    }

    /// Returns `true` if revocation has already been signaled for this session generation.
    pub fn is_revoked(&self) -> bool {
        *self.rx.borrow()
    }

    /// Clones a lightweight `watch::Receiver<bool>` for child streams (Files, Conversations,
    /// Terminal records, Inbox) so they can `select!` directly on revocation without extending
    /// the parent session's `online` registration.
    pub fn receiver(&self) -> watch::Receiver<bool> {
        self.rx.clone()
    }

    /// Resolves as soon as this device is revoked.
    pub async fn revoked(&mut self) {
        let _ = self.rx.wait_for(|&revoked| revoked).await;
    }
}

impl Drop for DeviceSessionWatch {
    fn drop(&mut self) {
        self.registry.release(&self.device_id, self.generation);
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[tokio::test]
    async fn notify_revoked_wakes_all_watchers_for_target_device_only() {
        let watch = AccessRevocationWatch::new();
        let mut a1 = watch.watch_device("dev-a");
        let mut a2 = watch.watch_device("dev-a");
        let mut child_rx = a1.receiver();
        let b1 = watch.watch_device("dev-b");

        let online = watch.online_device_ids();
        assert!(online.contains("dev-a"));
        assert!(online.contains("dev-b"));

        watch.notify_revoked("dev-a");

        tokio::time::timeout(Duration::from_millis(100), a1.revoked())
            .await
            .expect("watcher a1 must wake immediately");
        tokio::time::timeout(Duration::from_millis(100), a2.revoked())
            .await
            .expect("watcher a2 must wake immediately");
        tokio::time::timeout(Duration::from_millis(100), child_rx.wait_for(|&v| v))
            .await
            .expect("child stream receiver must wake immediately")
            .unwrap();

        assert!(a1.is_revoked());
        assert!(!b1.is_revoked());

        let online_after = watch.online_device_ids();
        assert!(!online_after.contains("dev-a"));
        assert!(online_after.contains("dev-b"));

        // Re-enrolling dev-a after restore gets a clean un-triggered watch generation.
        let a3 = watch.watch_device("dev-a");
        assert!(!a3.is_revoked());
        drop(a1);
        drop(a2);
        // Dropping old generation watches must not clobber the new generation's online status.
        assert!(watch.online_device_ids().contains("dev-a"));

        drop(a3);
        drop(b1);
        assert!(watch.online_device_ids().is_empty());
    }
}
