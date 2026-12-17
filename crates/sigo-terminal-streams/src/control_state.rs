//! Pure terminal control arbitration state machine (ADR-0082 section 4, ADR-0085 section 2).
//!
//! Zero-I/O decisions for viewer presence, epochs, suspended/active control leases, and guarded
//! restart-resume takes. `TerminalControlGroup` is the single-owner actor that applies these
//! decisions and owns the live writer tasks.

use std::collections::HashSet;

use sigo_records::records::{
    ControlHolder, ControlOwner, DownstreamRecord, InputRejection, MAX_RECORD_VIEWERS, TakeResult,
};

/// One mounted viewer connected to a terminal control group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlViewer {
    pub viewer_id: u64,
    pub presence_key: String,
    pub holder: ControlHolder,
    pub visible: bool,
}

/// Arbitration metadata for the single control lease (if any).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlLease {
    pub viewer_id: u64,
    pub holder: ControlHolder,
    /// True for a background pre-size lease or after the owning viewer hid its mount.
    pub suspended: bool,
}

/// Inputs to a control take, independent of any I/O.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TakeRequest {
    pub viewer_id: u64,
    pub holder: ControlHolder,
    pub visible: bool,
    pub resume: bool,
    pub expected_restart_pty: Option<(u32, u64)>,
    pub pty: Option<(u32, u64)>,
}

/// Pure control-group operations used by the actor and directly by property tests.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ControlOp {
    Connect {
        viewer_id: u64,
        presence_key: String,
        holder: ControlHolder,
        visible: bool,
    },
    Disconnect {
        viewer_id: u64,
    },
    SetVisibility {
        viewer_id: u64,
        visible: bool,
    },
    Take(TakeRequest),
    Input {
        viewer_id: u64,
        epoch: u32,
    },
    DaemonRestart,
}

/// Result of applying one [`ControlOp`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ControlOutcome {
    Connected,
    Disconnected {
        released_active: bool,
        viewers_empty: bool,
    },
    Visibility {
        epoch_bumped: bool,
    },
    Take {
        result: TakeResult,
        broadcast_change: bool,
    },
    Input(Result<(), InputRejection>),
    Restarted {
        had_control_holder: bool,
    },
}

/// How a take must proceed after the pure arbitration checks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TakePlan {
    Conflict,
    ReuseHidden,
    ReuseVisible,
    AcquireHidden,
    AcquireVisible,
}

/// Pure take outcome plus whether other viewers must be notified.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TakeDecision {
    pub(crate) result: TakeResult,
    pub(crate) broadcast_change: bool,
}

/// Pure arbitration state for one terminal's control group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlState {
    epoch: u32,
    lease: Option<ControlLease>,
    viewers: Vec<ControlViewer>,
    had_control_before_restart: bool,
    taken_since_boot: bool,
}

impl ControlState {
    pub fn new(had_control_before_restart: bool) -> Self {
        Self {
            epoch: 1,
            lease: None,
            viewers: Vec::new(),
            had_control_before_restart,
            taken_since_boot: false,
        }
    }

    pub fn epoch(&self) -> u32 {
        self.epoch
    }

    pub fn lease(&self) -> Option<&ControlLease> {
        self.lease.as_ref()
    }

    pub fn viewers(&self) -> &[ControlViewer] {
        &self.viewers
    }

    pub fn had_control_before_restart(&self) -> bool {
        self.had_control_before_restart
    }

    pub fn taken_since_boot(&self) -> bool {
        self.taken_since_boot
    }

    /// Visible presence holders excluding `exclude_presence_key`, deduplicated by presence key
    /// (at most one `Computer`) and capped at [`MAX_RECORD_VIEWERS`].
    pub fn presence_for(&self, exclude_presence_key: &str) -> Vec<ControlHolder> {
        let mut seen = HashSet::new();
        let mut seen_computer = false;
        let mut out = Vec::new();
        for viewer in &self.viewers {
            if !viewer.visible || viewer.presence_key == exclude_presence_key {
                continue;
            }
            if matches!(viewer.holder, ControlHolder::Computer) {
                if seen_computer {
                    continue;
                }
                seen_computer = true;
            } else if !seen.insert(viewer.presence_key.as_str()) {
                continue;
            }
            out.push(viewer.holder.clone());
            if out.len() >= MAX_RECORD_VIEWERS {
                break;
            }
        }
        out
    }

    pub fn owner_for(&self, viewer_id: u64) -> ControlOwner {
        match &self.lease {
            Some(lease) if !lease.suspended => {
                if lease.viewer_id == viewer_id {
                    ControlOwner::SelfOwned
                } else {
                    ControlOwner::Other(lease.holder.clone())
                }
            }
            _ => ControlOwner::None,
        }
    }

    /// Strict input-epoch check: wrong viewer or suspended lease is `NotHeld` before stale
    /// epochs are considered; only the active holder with a mismatched epoch is `StaleEpoch`.
    pub fn holds(&self, viewer_id: u64, epoch: u32) -> Result<(), InputRejection> {
        match &self.lease {
            None => Err(InputRejection::NotHeld),
            Some(lease) if lease.viewer_id != viewer_id || lease.suspended => {
                Err(InputRejection::NotHeld)
            }
            Some(_) if self.epoch != epoch => Err(InputRejection::StaleEpoch),
            Some(_) => Ok(()),
        }
    }

    pub fn apply(&mut self, op: ControlOp) -> ControlOutcome {
        match op {
            ControlOp::Connect {
                viewer_id,
                presence_key,
                holder,
                visible,
            } => {
                let viewer = ControlViewer {
                    viewer_id,
                    presence_key,
                    holder,
                    visible,
                };
                if let Some(existing) = self
                    .viewers
                    .iter_mut()
                    .find(|existing| existing.viewer_id == viewer_id)
                {
                    *existing = viewer;
                } else {
                    self.viewers.push(viewer);
                }
                ControlOutcome::Connected
            }
            ControlOp::Disconnect { viewer_id } => {
                let outcome = self.disconnect(viewer_id);
                ControlOutcome::Disconnected {
                    released_active: outcome.0,
                    viewers_empty: outcome.1,
                }
            }
            ControlOp::SetVisibility { viewer_id, visible } => {
                let epoch_bumped = self.set_visibility(viewer_id, visible);
                ControlOutcome::Visibility { epoch_bumped }
            }
            ControlOp::Take(request) => {
                let plan = self.take_plan(&request);
                let decision = match plan {
                    TakePlan::Conflict => TakeDecision {
                        result: TakeResult::Conflict,
                        broadcast_change: false,
                    },
                    TakePlan::ReuseHidden | TakePlan::ReuseVisible => {
                        self.commit_reuse(&request, plan)
                    }
                    TakePlan::AcquireHidden | TakePlan::AcquireVisible => {
                        self.commit_acquire(&request, plan)
                    }
                };
                ControlOutcome::Take {
                    result: decision.result,
                    broadcast_change: decision.broadcast_change,
                }
            }
            ControlOp::Input { viewer_id, epoch } => {
                ControlOutcome::Input(self.holds(viewer_id, epoch))
            }
            ControlOp::DaemonRestart => {
                let had_control_holder = self.daemon_restart();
                ControlOutcome::Restarted { had_control_holder }
            }
        }
    }

    pub(crate) fn control_record(
        &self,
        viewer_id: u64,
        presence_key: &str,
        mount_id: u32,
        take_id: u32,
        take: TakeResult,
    ) -> DownstreamRecord {
        DownstreamRecord::Control {
            mount_id,
            epoch: self.epoch,
            take_id,
            take,
            owner: self.owner_for(viewer_id),
            viewers: self.presence_for(presence_key),
        }
    }

    pub(crate) fn accepts_resize(&self, viewer_id: u64, visible: bool, epoch: u32) -> bool {
        match &self.lease {
            Some(lease)
                if lease.viewer_id == viewer_id && !lease.suspended && self.epoch == epoch =>
            {
                true
            }
            Some(lease) if !visible && lease.viewer_id == viewer_id && lease.suspended => true,
            _ => false,
        }
    }

    pub(crate) fn is_observed_by_device(&self) -> bool {
        self.viewers
            .iter()
            .any(|viewer| viewer.visible && matches!(viewer.holder, ControlHolder::Device { .. }))
    }

    pub(crate) fn take_plan(&self, request: &TakeRequest) -> TakePlan {
        if !request.visible {
            if request.resume {
                return TakePlan::Conflict;
            }
            if let Some(lease) = &self.lease {
                if lease.viewer_id != request.viewer_id || !lease.suspended {
                    return TakePlan::Conflict;
                }
                return TakePlan::ReuseHidden;
            }
            if self
                .viewers
                .iter()
                .any(|viewer| viewer.viewer_id != request.viewer_id && viewer.visible)
            {
                return TakePlan::Conflict;
            }
            return TakePlan::AcquireHidden;
        }

        if request.resume {
            if let Some(lease) = &self.lease
                && lease.viewer_id != request.viewer_id
                && !lease.suspended
            {
                return TakePlan::Conflict;
            }
            if let Some((expected_pid, expected_created)) = request.expected_restart_pty
                && (request.pty != Some((expected_pid, expected_created)) || self.taken_since_boot)
            {
                return TakePlan::Conflict;
            }
        }
        if let Some(lease) = &self.lease
            && lease.viewer_id == request.viewer_id
        {
            return TakePlan::ReuseVisible;
        }
        TakePlan::AcquireVisible
    }

    pub(crate) fn commit_reuse(&mut self, request: &TakeRequest, plan: TakePlan) -> TakeDecision {
        match plan {
            TakePlan::ReuseHidden => TakeDecision {
                result: TakeResult::Taken,
                broadcast_change: false,
            },
            TakePlan::ReuseVisible => {
                if let Some(lease) = self.lease.as_mut()
                    && lease.viewer_id == request.viewer_id
                {
                    lease.suspended = false;
                    self.epoch = self.epoch.saturating_add(1);
                    self.taken_since_boot = true;
                    return TakeDecision {
                        result: TakeResult::Taken,
                        broadcast_change: true,
                    };
                }
                TakeDecision {
                    result: TakeResult::Conflict,
                    broadcast_change: false,
                }
            }
            _ => TakeDecision {
                result: TakeResult::Conflict,
                broadcast_change: false,
            },
        }
    }

    pub(crate) fn commit_acquire(&mut self, request: &TakeRequest, plan: TakePlan) -> TakeDecision {
        match plan {
            TakePlan::AcquireHidden => {
                if self.lease.is_some()
                    || self
                        .viewers
                        .iter()
                        .any(|viewer| viewer.viewer_id != request.viewer_id && viewer.visible)
                {
                    return TakeDecision {
                        result: TakeResult::Conflict,
                        broadcast_change: false,
                    };
                }
                self.lease = Some(ControlLease {
                    viewer_id: request.viewer_id,
                    holder: request.holder.clone(),
                    suspended: true,
                });
                TakeDecision {
                    result: TakeResult::Taken,
                    broadcast_change: false,
                }
            }
            TakePlan::AcquireVisible => {
                if request.resume
                    && self.lease.as_ref().is_some_and(|lease| {
                        lease.viewer_id != request.viewer_id && !lease.suspended
                    })
                {
                    return TakeDecision {
                        result: TakeResult::Conflict,
                        broadcast_change: false,
                    };
                }
                self.epoch = self.epoch.saturating_add(1);
                self.taken_since_boot = true;
                self.lease = Some(ControlLease {
                    viewer_id: request.viewer_id,
                    holder: request.holder.clone(),
                    suspended: false,
                });
                TakeDecision {
                    result: TakeResult::Taken,
                    broadcast_change: true,
                }
            }
            _ => TakeDecision {
                result: TakeResult::Conflict,
                broadcast_change: false,
            },
        }
    }

    pub(crate) fn lease_io_failed(&mut self, visible_reuse: bool) {
        self.lease = None;
        if visible_reuse {
            self.epoch = self.epoch.saturating_add(1);
        }
    }

    pub(crate) fn take_lease_for_handoff(&mut self) -> bool {
        let had_control = self.lease.as_ref().is_some_and(|lease| !lease.suspended);
        self.lease = None;
        self.had_control_before_restart = had_control;
        had_control
    }

    pub(crate) fn mark_had_control_before_restart(&mut self) {
        self.had_control_before_restart = true;
    }

    pub(crate) fn disconnect(&mut self, viewer_id: u64) -> (bool, bool) {
        self.viewers.retain(|viewer| viewer.viewer_id != viewer_id);
        let released_active = if self
            .lease
            .as_ref()
            .is_some_and(|lease| lease.viewer_id == viewer_id)
        {
            let active = self.lease.take().is_some_and(|lease| !lease.suspended);
            if active {
                self.epoch = self.epoch.saturating_add(1);
            }
            active
        } else {
            false
        };
        (released_active, self.viewers.is_empty())
    }

    pub(crate) fn set_visibility(&mut self, viewer_id: u64, visible: bool) -> bool {
        for viewer in &mut self.viewers {
            if viewer.viewer_id == viewer_id {
                viewer.visible = visible;
            }
        }
        if !visible
            && let Some(lease) = self.lease.as_mut()
            && lease.viewer_id == viewer_id
            && !lease.suspended
        {
            lease.suspended = true;
            self.epoch = self.epoch.saturating_add(1);
            true
        } else {
            false
        }
    }

    fn daemon_restart(&mut self) -> bool {
        let had_control = self.lease.as_ref().is_some_and(|lease| !lease.suspended);
        self.lease = None;
        self.viewers.clear();
        self.taken_since_boot = false;
        self.had_control_before_restart = had_control;
        self.epoch = self.epoch.saturating_add(1);
        had_control
    }
}
