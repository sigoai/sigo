//! Shared control arbitration (epochs, active/suspended leases, viewer presence) for one terminal
//! across all connected records channels and mounts (ADR-0016, ADR-0028, ADR-0049).

use std::collections::HashSet;
use std::sync::{Arc, Mutex as StdMutex};

use herdr_client::session::CoreTerminalWriter;
use herdr_client::types::Display as CoreDisplay;
use sigo_records::records::{
    ControlHolder, ControlOwner, DownstreamRecord, InputRejection, MAX_RECORD_VIEWERS, TakeResult,
};
use sigo_types::sync::MutexExt;
use tokio::sync::mpsc;

use crate::terminal_images::MountImages;

pub(crate) struct ViewerEntry {
    pub(crate) viewer_id: u64,
    pub(crate) presence_key: String,
    pub(crate) mount_id: u32,
    pub(crate) holder: ControlHolder,
    pub(crate) visible: bool,
    pub(crate) control_tx: mpsc::UnboundedSender<DownstreamRecord>,
    pub(crate) images: Arc<StdMutex<MountImages>>,
}

pub(crate) struct ActiveLease {
    pub(crate) viewer_id: u64,
    pub(crate) holder: ControlHolder,
    pub(crate) writer: CoreTerminalWriter,
    pub(crate) drain_task: tokio::task::JoinHandle<()>,
    pub(crate) display: CoreDisplay,
    pub(crate) suspended: bool,
}

impl ActiveLease {
    pub(crate) fn close(self) {
        self.drain_task.abort();
        self.writer.close();
    }
}

pub(crate) struct ControlGroupState {
    pub(crate) epoch: u32,
    pub(crate) lease: Option<ActiveLease>,
    pub(crate) viewers: Vec<ViewerEntry>,
    /// True if a viewer held control immediately prior to a planned daemon restart.
    pub(crate) had_control_before_restart: bool,
    /// True once any viewer takes control after boot (used for guarded resume take).
    pub(crate) taken_since_boot: bool,
}

/// Shared control arbitration (epochs, active/suspended leases, viewer presence) for one terminal
/// across all connected records channels and mounts (ADR-0016, ADR-0028, ADR-0049).
pub(crate) struct TerminalControlGroup {
    pub(crate) state: StdMutex<ControlGroupState>,
}

impl TerminalControlGroup {
    pub(crate) fn new(had_control_before_restart: bool) -> Self {
        Self {
            state: StdMutex::new(ControlGroupState {
                epoch: 1,
                lease: None,
                viewers: Vec::new(),
                had_control_before_restart,
                taken_since_boot: false,
            }),
        }
    }

    pub(crate) fn presence_for(
        viewers: &[ViewerEntry],
        exclude_presence_key: &str,
    ) -> Vec<ControlHolder> {
        let mut seen = HashSet::new();
        let mut seen_computer = false;
        let mut out = Vec::new();
        for v in viewers {
            if !v.visible || v.presence_key == exclude_presence_key {
                continue;
            }
            if matches!(v.holder, ControlHolder::Computer) {
                if seen_computer {
                    continue;
                }
                seen_computer = true;
            } else if !seen.insert(v.presence_key.as_str()) {
                continue;
            }
            out.push(v.holder.clone());
            if out.len() >= MAX_RECORD_VIEWERS {
                break;
            }
        }
        out
    }

    pub(crate) fn owner_for(lease: Option<&ActiveLease>, viewer_id: u64) -> ControlOwner {
        match lease {
            Some(l) if !l.suspended => {
                if l.viewer_id == viewer_id {
                    ControlOwner::SelfOwned
                } else {
                    ControlOwner::Other(l.holder.clone())
                }
            }
            _ => ControlOwner::None,
        }
    }

    pub(crate) fn holds(&self, viewer_id: u64, epoch: u32) -> Result<(), InputRejection> {
        let g = self.state.lock_unpoisoned();
        match &g.lease {
            None => Err(InputRejection::NotHeld),
            Some(l) if l.viewer_id != viewer_id || l.suspended => Err(InputRejection::NotHeld),
            Some(_) if g.epoch != epoch => Err(InputRejection::StaleEpoch),
            Some(_) => Ok(()),
        }
    }

    pub(crate) fn broadcast_control(&self, exclude_viewer_id: Option<u64>, cancel_files: bool) {
        let (targets, images_to_cancel) = {
            let g = self.state.lock_unpoisoned();
            let mut targets = Vec::with_capacity(g.viewers.len());
            let mut images = Vec::new();
            for v in &g.viewers {
                if cancel_files {
                    images.push(Arc::clone(&v.images));
                }
                if exclude_viewer_id == Some(v.viewer_id) {
                    continue;
                }
                let rec = DownstreamRecord::Control {
                    mount_id: v.mount_id,
                    epoch: g.epoch,
                    take_id: 0,
                    take: TakeResult::None,
                    owner: Self::owner_for(g.lease.as_ref(), v.viewer_id),
                    viewers: Self::presence_for(&g.viewers, &v.presence_key),
                };
                targets.push((v.control_tx.clone(), rec));
            }
            (targets, images)
        };
        for img in images_to_cancel {
            img.lock_unpoisoned().cancel_files();
        }
        for (tx, rec) in targets {
            let _ = tx.send(rec);
        }
    }

    pub(crate) fn control_snapshot_for(
        &self,
        viewer_id: u64,
        presence_key: &str,
        mount_id: u32,
        take_id: u32,
        take: TakeResult,
    ) -> DownstreamRecord {
        let g = self.state.lock_unpoisoned();
        DownstreamRecord::Control {
            mount_id,
            epoch: g.epoch,
            take_id,
            take,
            owner: Self::owner_for(g.lease.as_ref(), viewer_id),
            viewers: Self::presence_for(&g.viewers, presence_key),
        }
    }

    pub(crate) fn apply_display_facts(&self, viewer_id: u64, display: &CoreDisplay) {
        if display.cell.is_none()
            && display.fg.is_none()
            && display.bg.is_none()
            && display.cursor.is_none()
        {
            return;
        }
        let mut g = self.state.lock_unpoisoned();
        if let Some(lease) = g.lease.as_mut()
            && lease.viewer_id == viewer_id
        {
            if let Some(cell) = display.cell {
                lease.display.cell = Some(cell);
            }
            if let Some(fg) = &display.fg {
                lease.display.fg = Some(fg.clone());
            }
            if let Some(bg) = &display.bg {
                lease.display.bg = Some(bg.clone());
            }
            if let Some(cursor) = &display.cursor {
                lease.display.cursor = Some(cursor.clone());
            }
            let _ = lease.writer.send_facts(&lease.display);
        }
    }
}
