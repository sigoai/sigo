//! Control-lease, Take control, and Observing projection helpers for `sigo-terminal-client`
//! (ADR-0016, ADR-0073, ADR-0087, SIGO-1056).

use sigo_records::records::{ControlHolder, ControlOwner, TakeResult, UnmountReason};
use sigo_terminal_machine::{
    LeaseOwner, ObservingBanner, TakeOutcome, TerminalMachine, UnmountCause,
};

/// Pure domain snapshot of a pane's control lease and `Observing` banner state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PaneControlSnapshot {
    /// Canonical state label (`Unmounted`, `Mounting`, `Observing`, `Taking`, `Controlled`).
    pub state_label: &'static str,
    /// Active write epoch (`Some(epoch)` when `Controlled`, `None` otherwise).
    pub epoch: Option<u32>,
    /// True when the pane is in `Observing` mode (never called `read-only`).
    pub is_observing: bool,
    /// True when this pane holds write control.
    pub is_controlled: bool,
    /// Display name of the other holder when `Observing`, if reported by the Host daemon.
    pub other_holder: Option<String>,
    /// Canonical `Observing` banner copy when observing, or `None` when not observing.
    pub banner: Option<ObservingBanner>,
    /// Most recent `Take` outcome reported by the Host daemon.
    pub last_take_outcome: TakeOutcome,
}

/// Maps wire `TakeResult` to sans-IO `TakeOutcome`.
#[must_use]
pub(crate) const fn map_take_result(result: TakeResult) -> TakeOutcome {
    match result {
        TakeResult::None => TakeOutcome::None,
        TakeResult::Taken => TakeOutcome::Taken,
        TakeResult::Conflict => TakeOutcome::Conflict,
        TakeResult::Unavailable => TakeOutcome::Unavailable,
    }
}

/// Maps wire `UnmountReason` to the sans-IO `UnmountCause`: a stopping Host daemon or core reports
/// `CoreUnavailable`, and its viewers mount again once the terminal is served.
#[must_use]
pub(crate) const fn map_unmount_reason(reason: UnmountReason) -> UnmountCause {
    match reason {
        UnmountReason::CoreUnavailable => UnmountCause::ServiceLost,
        UnmountReason::Unmounted
        | UnmountReason::TerminalUnavailable
        | UnmountReason::TerminalEnded
        | UnmountReason::Denied
        | UnmountReason::Limit => UnmountCause::Ended,
    }
}

/// Maps wire `ControlOwner` to sans-IO `LeaseOwner`.
#[must_use]
pub(crate) fn map_control_owner(owner: ControlOwner) -> LeaseOwner {
    match owner {
        ControlOwner::None => LeaseOwner::None,
        ControlOwner::SelfOwned => LeaseOwner::SelfOwned,
        ControlOwner::Other {
            holder: ControlHolder::Computer,
            ..
        } => LeaseOwner::Other {
            holder: Some(String::from("This computer")),
        },
        ControlOwner::Other {
            holder: ControlHolder::Device { name },
            ..
        } => LeaseOwner::Other {
            // Without a name it still is somebody: a vacant terminal has no holder.
            holder: Some(name.unwrap_or_else(|| String::from("Another device"))),
        },
    }
}

/// Projects a pure [`PaneControlSnapshot`] from the pane's [`TerminalMachine`].
#[must_use]
pub(crate) fn project_control_snapshot(machine: &TerminalMachine) -> PaneControlSnapshot {
    PaneControlSnapshot {
        state_label: machine.state().phase().label(),
        epoch: machine.state().epoch(),
        is_observing: machine.is_observing(),
        is_controlled: machine.is_controlled(),
        other_holder: machine.other_holder().map(str::to_owned),
        banner: machine.observing_banner(),
        last_take_outcome: machine.last_take_outcome(),
    }
}

#[cfg(test)]
mod tests {
    use sigo_terminal_machine::{GridSize, TerminalEvent};

    use super::*;

    #[test]
    fn observing_snapshot_projects_canonical_copy_and_take_control_cta() {
        let mut machine = TerminalMachine::new();
        let _ = machine.transition(TerminalEvent::MountRequested {
            grid: GridSize::new(80, 24),
            cell: None,
            visible: true,
        });
        let _ = machine.transition(TerminalEvent::MountedAck);
        let _ = machine.transition(TerminalEvent::ControlUpdate {
            epoch: 2,
            take_id: 0,
            take: map_take_result(TakeResult::None),
            grid: None,
            owner: map_control_owner(ControlOwner::Other {
                holder: ControlHolder::Device {
                    name: Some(String::from("Ada's iPhone")),
                },
                same_device: false,
            }),
        });

        let snap = project_control_snapshot(&machine);
        assert_eq!(snap.state_label, "Observing");
        assert!(snap.is_observing);
        assert!(!snap.is_controlled);
        assert_eq!(snap.epoch, None);
        assert_eq!(snap.other_holder.as_deref(), Some("Ada's iPhone"));
        let banner = snap.banner.expect("observing banner");
        assert_eq!(banner.label, "Observing");
        assert_eq!(banner.detail, "Ada's iPhone is in control");
        assert_eq!(banner.cta, "Take control");
    }

    #[test]
    fn controlled_snapshot_clears_observing_banner_and_exposes_epoch() {
        let mut machine = TerminalMachine::new();
        let _ = machine.transition(TerminalEvent::MountRequested {
            grid: GridSize::new(100, 30),
            cell: None,
            visible: true,
        });
        let _ = machine.transition(TerminalEvent::TakeRequested);
        let _ = machine.transition(TerminalEvent::MountedAck);
        let _ = machine.transition(TerminalEvent::ControlUpdate {
            epoch: 9,
            take_id: 1,
            take: map_take_result(TakeResult::Taken),
            grid: Some(GridSize::new(100, 30)),
            owner: map_control_owner(ControlOwner::SelfOwned),
        });

        let snap = project_control_snapshot(&machine);
        assert_eq!(snap.state_label, "Controlled");
        assert!(!snap.is_observing);
        assert!(snap.is_controlled);
        assert_eq!(snap.epoch, Some(9));
        assert!(snap.banner.is_none());
        assert_eq!(snap.last_take_outcome, TakeOutcome::Taken);
    }
}
