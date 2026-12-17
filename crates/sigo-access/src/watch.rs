//! Live per-device session tracking and immediate revocation watch fan-out (ADR-0066, ADR-0072).

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use sigo_types::id::DeviceId;
use sigo_types::sync::MutexExt;
use tokio::sync::watch;

struct DeviceWatchSlot {
    generation: u64,
    revoked_tx: watch::Sender<bool>,
    active_watchers: usize,
}

#[derive(Default)]
struct WatchRegistryInner {
    next_generation: u64,
    slots: HashMap<DeviceId, DeviceWatchSlot>,
}

/// Shared registry of active device sessions and immediate revocation notifications.
#[derive(Clone, Default)]
pub(crate) struct AccessRevocationWatch {
    inner: Arc<Mutex<WatchRegistryInner>>,
}

impl AccessRevocationWatch {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn watch_device(&self, device_id: &DeviceId) -> DeviceSessionWatch {
        let mut guard = self.inner.lock_unpoisoned();
        let next_gen = guard.next_generation.wrapping_add(1).max(1);
        guard.next_generation = next_gen;

        let slot = guard
            .slots
            .entry(device_id.clone())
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
            device_id: device_id.clone(),
            generation,
            rx,
        }
    }

    pub(crate) fn already_revoked(&self, device_id: &DeviceId) -> DeviceSessionWatch {
        let (tx, rx) = watch::channel(true);
        drop(tx);
        DeviceSessionWatch {
            registry: self.clone(),
            device_id: device_id.clone(),
            generation: 0,
            rx,
        }
    }

    pub(crate) fn notify_revoked(&self, device_id: &DeviceId) {
        let removed = {
            let mut guard = self.inner.lock_unpoisoned();
            guard.slots.remove(device_id)
        };
        if let Some(slot) = removed {
            let _ = slot.revoked_tx.send(true);
        }
    }

    pub(crate) fn online_device_ids(&self) -> HashSet<DeviceId> {
        let guard = self.inner.lock_unpoisoned();
        guard
            .slots
            .iter()
            .filter(|(_, slot)| slot.active_watchers > 0 && !*slot.revoked_tx.borrow())
            .map(|(id, _)| id.clone())
            .collect()
    }

    fn release(&self, device_id: &DeviceId, generation: u64) {
        if generation == 0 {
            return;
        }
        let mut guard = self.inner.lock_unpoisoned();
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
    device_id: DeviceId,
    generation: u64,
    rx: watch::Receiver<bool>,
}

impl DeviceSessionWatch {
    pub fn device_id(&self) -> &DeviceId {
        &self.device_id
    }

    pub fn is_revoked(&self) -> bool {
        *self.rx.borrow()
    }

    pub fn receiver(&self) -> watch::Receiver<bool> {
        self.rx.clone()
    }

    pub async fn revoked(&mut self) {
        let _ = self.rx.wait_for(|&revoked| revoked).await;
    }
}

impl Drop for DeviceSessionWatch {
    fn drop(&mut self) {
        self.registry.release(&self.device_id, self.generation);
    }
}
