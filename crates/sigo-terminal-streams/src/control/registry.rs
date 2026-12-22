//! One control group per terminal, created on first mount and removed by the group itself once
//! it is idle.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Instant;

use sigo_records::records::{DownstreamRecord, TerminalReference};
use sigo_types::sync::MutexExt;
use tokio_util::task::TaskTracker;

use super::attach::BoxLeaseIo;
use super::core::{ControlCore, Viewer};
use super::shell::{TerminalControl, ViewerRuntime};
use super::{HandedOverControl, PtyInstance};

struct Entry {
    id: u64,
    control: Arc<TerminalControl>,
}

type Groups = Arc<StdMutex<HashMap<TerminalReference, Entry>>>;

pub(crate) struct ControlRegistry {
    groups: Groups,
    next_id: AtomicU64,
    tasks: TaskTracker,
}

impl ControlRegistry {
    pub(crate) fn new(tasks: TaskTracker) -> Self {
        Self {
            groups: Arc::new(StdMutex::new(HashMap::new())),
            next_id: AtomicU64::new(1),
            tasks,
        }
    }

    /// Mounts `viewer` on the terminal's control group, starting a group when none is live, and
    /// returns the group with the viewer's first `control` record.
    pub(crate) async fn connect(
        &self,
        reference: &TerminalReference,
        viewer: Viewer,
        runtime: ViewerRuntime,
    ) -> (Arc<TerminalControl>, DownstreamRecord) {
        loop {
            let (id, control) = self.get_or_spawn(reference);
            if let Some(record) = control.connect(viewer.clone(), runtime.clone()).await {
                return (control, record);
            }
            // The group went idle between lookup and connect; forget it and start another.
            let mut groups = self.groups.lock_unpoisoned();
            if groups.get(reference).is_some_and(|entry| entry.id == id) {
                groups.remove(reference);
            }
        }
    }

    pub(crate) fn get(&self, reference: &TerminalReference) -> Option<Arc<TerminalControl>> {
        self.groups
            .lock_unpoisoned()
            .get(reference)
            .map(|entry| Arc::clone(&entry.control))
    }

    /// Starts the group for a terminal whose control was held before a planned restart.
    pub(crate) fn adopt(
        &self,
        reference: &TerminalReference,
        handed: HandedOverControl,
        pty: Option<PtyInstance>,
        now: Instant,
    ) {
        let mut groups = self.groups.lock_unpoisoned();
        if groups.contains_key(reference) {
            return;
        }
        let entry = self.spawn(reference, ControlCore::handed_over(handed, pty, now));
        groups.insert(reference.clone(), entry);
    }

    pub(crate) fn drain(&self) -> Vec<Arc<TerminalControl>> {
        self.groups
            .lock_unpoisoned()
            .drain()
            .map(|(_, entry)| entry.control)
            .collect()
    }

    fn get_or_spawn(&self, reference: &TerminalReference) -> (u64, Arc<TerminalControl>) {
        let mut groups = self.groups.lock_unpoisoned();
        if let Some(entry) = groups.get(reference) {
            return (entry.id, Arc::clone(&entry.control));
        }
        let entry = self.spawn(reference, ControlCore::new());
        let pair = (entry.id, Arc::clone(&entry.control));
        groups.insert(reference.clone(), entry);
        pair
    }

    fn spawn(&self, reference: &TerminalReference, core: ControlCore<BoxLeaseIo>) -> Entry {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let groups = Arc::clone(&self.groups);
        let key = reference.clone();
        let on_idle = Box::new(move || {
            let mut groups = groups.lock_unpoisoned();
            if groups.get(&key).is_some_and(|entry| entry.id == id) {
                groups.remove(&key);
            }
        });
        Entry {
            id,
            control: Arc::new(TerminalControl::spawn(self.tasks.clone(), core, on_idle)),
        }
    }
}
