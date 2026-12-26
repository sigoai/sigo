use std::cell::RefCell;
use std::collections::HashSet;
use std::rc::Rc;
use std::time::{Duration, Instant};

use proptest::collection::vec;
use proptest::prelude::*;

use sigo_records::records::ClientInstanceId;

use super::super::ControllerId;
use super::*;
use crate::handoff::{HandoffControl, HandoffControlExt};

#[derive(Default)]
struct IoLog {
    next_id: u32,
    open: HashSet<u32>,
    resizes: Vec<(u32, TerminalGrid)>,
    inputs: Vec<(u32, Vec<u8>)>,
}

#[derive(Clone)]
struct Ios(Rc<RefCell<IoLog>>);

impl Ios {
    fn new() -> Self {
        Self(Rc::new(RefCell::new(IoLog::default())))
    }

    fn open(&self) -> FakeIo {
        let mut log = self.0.borrow_mut();
        log.next_id += 1;
        let id = log.next_id;
        log.open.insert(id);
        FakeIo {
            id,
            log: Rc::clone(&self.0),
        }
    }

    fn open_ids(&self) -> HashSet<u32> {
        self.0.borrow().open.clone()
    }

    fn resize_count(&self) -> usize {
        self.0.borrow().resizes.len()
    }

    fn input_count(&self) -> usize {
        self.0.borrow().inputs.len()
    }

    /// Everything the program received, whichever writer it came through.
    fn received(&self) -> Vec<u8> {
        let log = self.0.borrow();
        log.inputs
            .iter()
            .flat_map(|(_, data)| data.clone())
            .collect()
    }
}

struct FakeIo {
    id: u32,
    log: Rc<RefCell<IoLog>>,
}

impl LeaseIo for FakeIo {
    fn input(&self, data: &[u8], _automatic: bool) -> bool {
        self.log.borrow_mut().inputs.push((self.id, data.to_vec()));
        true
    }

    fn resize(&self, grid: TerminalGrid) -> bool {
        self.log.borrow_mut().resizes.push((self.id, grid));
        true
    }

    fn apply_display(&mut self, _display: &CoreDisplay) {}

    fn close(self) {
        let mut log = self.log.borrow_mut();
        let closed = log.open.remove(&self.id);
        assert!(closed, "lease writer {} closed twice", self.id);
        let marker = log.inputs.iter().rev().find_map(|(id, data)| {
            (*id == self.id && [PASTE_START, PASTE_END].contains(&data.as_slice())).then_some(data)
        });
        assert_ne!(
            marker.map(Vec::as_slice),
            Some(PASTE_START),
            "lease writer {} left a paste open",
            self.id
        );
    }
}

const GRID: TerminalGrid = TerminalGrid {
    cols: 120,
    rows: 40,
};
const SMALL: TerminalGrid = TerminalGrid { cols: 80, rows: 24 };
const PTY: PtyInstance = PtyInstance {
    pid: 7,
    created_ms: 70,
};

const PASTE_START: &[u8] = b"\x1b[200~";
const PASTE_END: &[u8] = b"\x1b[201~";

const PHONE: u8 = 0;
const DESKTOP: u8 = 2;
/// Another running client of the phone's device, such as a second browser tab.
const PHONE_OTHER_TAB: u8 = 4;

fn client(n: u8) -> Client {
    let device = |digest: &str| ControllerId::Device {
        device_id: digest.repeat(64).parse().unwrap(),
        enrollment: 1,
    };
    Client {
        caller: match n {
            PHONE | PHONE_OTHER_TAB => device("a"),
            1 => device("b"),
            DESKTOP => ControllerId::Local {
                pid: 100,
                start_time_us: 1,
            },
            _ => ControllerId::Anonymous { channel: 9 },
        },
        instance: ClientInstanceId([n; 16]),
    }
}

fn holder(n: u8) -> ControlHolder {
    match n {
        PHONE | 1 | PHONE_OTHER_TAB => ControlHolder::Device {
            name: Some(format!("device {}", n % 4)),
        },
        _ => ControlHolder::Computer,
    }
}

fn other_device(n: u8) -> ControlOwner {
    ControlOwner::Other {
        holder: holder(n),
        same_device: false,
    }
}

fn same_device(n: u8) -> ControlOwner {
    ControlOwner::Other {
        holder: holder(n),
        same_device: true,
    }
}

fn viewer(id: u64, n: u8, visible: bool) -> Viewer {
    Viewer {
        id: ViewerId(id),
        client: client(n),
        holder: holder(n),
        connection: id,
        visible,
    }
}

fn take(id: u64, resume: bool, pty: Option<PtyInstance>) -> TakeRequest {
    TakeRequest {
        viewer: ViewerId(id),
        grid: GRID,
        resume,
        pty,
        display: CoreDisplay::default(),
    }
}

/// Runs a take to completion, attaching a fresh writer when the core asks for one.
fn run_take(core: &mut ControlCore<FakeIo>, ios: &Ios, request: TakeRequest) -> TakeResult {
    match core.begin_take(request) {
        TakeStep::Done(outcome) => outcome.result,
        TakeStep::Attach { token, .. } => core.finish_take(token, Some(ios.open())).result,
    }
}

fn lease_viewer(core: &ControlCore<FakeIo>) -> Option<ViewerId> {
    match &core.lease {
        Some(Lease::Held { viewer, .. }) => Some(*viewer),
        _ => None,
    }
}

fn is_graced(core: &ControlCore<FakeIo>) -> bool {
    matches!(core.lease, Some(Lease::Graced { .. }))
}

#[test]
fn reconnect_inside_grace_resumes_without_resize_or_input() {
    let ios = Ios::new();
    let now = Instant::now();
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, 0, true));
    assert_eq!(
        run_take(&mut core, &ios, take(1, false, Some(PTY))),
        TakeResult::Taken
    );
    let resizes = ios.resize_count();

    core.leave(ViewerId(1), Departure::ChannelClosed, now);
    assert!(is_graced(&core));

    core.connect(viewer(2, 0, true));
    assert_eq!(core.owner_for(ViewerId(2)), ControlOwner::None);
    let step = core.begin_take(take(2, true, Some(PTY)));
    assert!(matches!(step, TakeStep::Done(outcome) if outcome.result == TakeResult::Taken));
    assert_eq!(lease_viewer(&core), Some(ViewerId(2)));
    assert_eq!(ios.resize_count(), resizes, "a resume must not resize");
    assert_eq!(ios.input_count(), 0);
    assert_eq!(ios.open_ids().len(), 1, "the graced writer is reused");
}

#[test]
fn resume_after_grace_expiry_attaches_at_the_holders_grid() {
    let ios = Ios::new();
    let now = Instant::now();
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, 0, true));
    run_take(&mut core, &ios, take(1, false, Some(PTY)));
    core.leave(ViewerId(1), Departure::ChannelClosed, now);
    core.tick(now + CONTROL_GRACE);

    // Releasing the lease let the PTY fall back to a size nobody on this device asked for.
    core.connect(viewer(2, 0, true));
    let request = take(2, true, Some(PTY));
    let TakeStep::Attach { grid, token } = core.begin_take(request) else {
        panic!("an expired lease needs a fresh attach");
    };
    assert_eq!(grid, GRID);
    assert_eq!(
        core.finish_take(token, Some(ios.open())).result,
        TakeResult::Taken
    );
    assert_eq!(lease_viewer(&core), Some(ViewerId(2)));
    assert_eq!(ios.input_count(), 0);
}

#[test]
fn a_granted_take_settles_on_the_lease_that_is_left_when_core_answers() {
    let ios = Ios::new();
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, 0, true));
    core.connect(viewer(2, 1, true));
    run_take(&mut core, &ios, take(1, false, Some(PTY)));
    assert_eq!(
        core.settle_take(ViewerId(1), Some(SMALL)).result,
        TakeResult::Taken
    );

    run_take(&mut core, &ios, take(2, false, Some(PTY)));
    assert_eq!(
        core.settle_take(ViewerId(1), Some(GRID)).result,
        TakeResult::Conflict,
        "another viewer took control before core answered"
    );
    assert_eq!(lease_viewer(&core), Some(ViewerId(2)));

    // A terminal that does not answer cannot be controlled.
    let outcome = core.settle_take(ViewerId(2), None);
    assert_eq!(outcome.result, TakeResult::Unavailable);
    assert!(outcome.broadcast.is_some());
    assert_eq!(lease_viewer(&core), None);
    assert!(ios.open_ids().is_empty());
}

#[test]
fn another_device_taking_during_grace_wins_and_the_holder_stays_observing() {
    let ios = Ios::new();
    let now = Instant::now();
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, 0, true));
    core.connect(viewer(2, 1, true));
    run_take(&mut core, &ios, take(1, false, Some(PTY)));
    core.leave(ViewerId(1), Departure::ChannelClosed, now);
    assert_eq!(
        core.owner_for(ViewerId(2)),
        other_device(0),
        "other viewers still see the holder during its grace"
    );

    assert_eq!(
        run_take(&mut core, &ios, take(2, false, Some(PTY))),
        TakeResult::Taken
    );
    assert_eq!(lease_viewer(&core), Some(ViewerId(2)));
    assert_eq!(ios.open_ids().len(), 1, "the graced writer was closed");

    core.connect(viewer(3, 0, true));
    assert_eq!(
        run_take(&mut core, &ios, take(3, true, Some(PTY))),
        TakeResult::Conflict
    );
    assert_eq!(core.owner_for(ViewerId(3)), other_device(1));
}

#[test]
fn grace_expiry_releases_like_a_departure() {
    let ios = Ios::new();
    let now = Instant::now();
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, 2, true));
    run_take(&mut core, &ios, take(1, false, Some(PTY)));
    let epoch = core.epoch();
    core.leave(ViewerId(1), Departure::ChannelClosed, now);
    assert_eq!(core.next_deadline(), Some(now + CONTROL_GRACE));
    assert!(!core.is_idle());

    assert_eq!(
        core.tick(
            (now + CONTROL_GRACE)
                .checked_sub(Duration::from_millis(1))
                .unwrap()
        ),
        None
    );
    assert!(core.tick(now + CONTROL_GRACE).is_some());
    assert!(core.is_idle());
    assert!(ios.open_ids().is_empty());
    assert_eq!(core.epoch(), epoch + 1);
}

#[test]
fn unmount_revocation_and_anonymous_callers_release_at_once() {
    for (departure, n) in [
        (Departure::Unmounted, 0),
        (Departure::Revoked, 0),
        (Departure::ChannelClosed, 3),
    ] {
        let ios = Ios::new();
        let mut core = ControlCore::new(None);
        core.connect(viewer(1, n, true));
        run_take(&mut core, &ios, take(1, false, Some(PTY)));
        core.leave(ViewerId(1), departure, Instant::now());
        assert!(core.is_idle(), "{departure:?} for client {n}");
        assert!(ios.open_ids().is_empty());
    }
}

#[test]
fn restart_reclaim_attaches_at_the_holders_grid_for_the_same_program_only() {
    let ios = Ios::new();
    let now = Instant::now();
    let handed = HandedOverControl {
        client: client(0),
        holder: holder(0),
    };
    let mut core = ControlCore::<FakeIo>::handed_over(handed.clone(), Some(PTY), now);
    core.connect(viewer(1, 0, true));
    let request = take(1, true, Some(PTY));
    match core.begin_take(request) {
        TakeStep::Attach { grid, token } => {
            assert_eq!(
                grid, GRID,
                "a resume attaches at the returning holder's size"
            );
            assert_eq!(
                core.finish_take(token, Some(ios.open())).result,
                TakeResult::Taken
            );
        }
        TakeStep::Done(outcome) => panic!("expected an attach, got {outcome:?}"),
    }

    let mut core = ControlCore::<FakeIo>::handed_over(handed, Some(PTY), now);
    core.connect(viewer(1, 0, true));
    assert_eq!(
        run_take(&mut core, &ios, take(1, true, Some(OTHER_PROGRAM))),
        TakeResult::Conflict
    );
}

#[test]
fn a_resume_never_preempts_a_take_that_landed_during_its_attach() {
    let ios = Ios::new();
    let now = Instant::now();
    let mut core = ControlCore::new(None);
    core.connect(viewer(3, 0, true));
    core.connect(viewer(2, 1, true));
    run_take(&mut core, &ios, take(3, false, Some(PTY)));
    core.leave(ViewerId(3), Departure::ChannelClosed, now);
    core.tick(now + CONTROL_GRACE);
    core.connect(viewer(1, 0, true));
    let TakeStep::Attach { token, .. } = core.begin_take(take(1, true, Some(PTY))) else {
        panic!("vacant resume attaches");
    };
    assert_eq!(
        run_take(&mut core, &ios, take(2, false, Some(PTY))),
        TakeResult::Taken
    );
    assert_eq!(
        core.finish_take(token, Some(ios.open())).result,
        TakeResult::Conflict
    );
    assert_eq!(lease_viewer(&core), Some(ViewerId(2)));
    assert_eq!(ios.open_ids().len(), 1);
}

#[test]
fn attention_take_preempts_a_take_that_landed_during_its_attach() {
    let ios = Ios::new();
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, 0, true));
    core.connect(viewer(2, 1, true));
    let TakeStep::Attach { token, .. } = core.begin_take(take(1, false, Some(PTY))) else {
        panic!("vacant take attaches");
    };
    run_take(&mut core, &ios, take(2, false, Some(PTY)));
    assert_eq!(
        core.finish_take(token, Some(ios.open())).result,
        TakeResult::Taken
    );
    assert_eq!(lease_viewer(&core), Some(ViewerId(1)));
    assert_eq!(ios.open_ids().len(), 1);
}

#[test]
fn a_viewer_leaving_during_its_attach_gets_no_lease() {
    let ios = Ios::new();
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, 0, true));
    let TakeStep::Attach { token, .. } = core.begin_take(take(1, false, Some(PTY))) else {
        panic!("vacant take attaches");
    };
    core.leave(ViewerId(1), Departure::ChannelClosed, Instant::now());
    assert!(!core.is_idle(), "a take in flight keeps the group alive");
    assert_eq!(
        core.finish_take(token, Some(ios.open())).result,
        TakeResult::Unavailable
    );
    assert!(core.is_idle());
    assert!(ios.open_ids().is_empty());
}

/// A device can be back before the Host daemon notices that its old channel died.
#[test]
fn a_resume_replaces_the_same_devices_connection_that_did_not_close_yet() {
    let ios = Ios::new();
    let now = Instant::now();
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, 2, true));
    run_take(&mut core, &ios, take(1, false, Some(PTY)));

    core.connect(viewer(2, 2, true));
    assert_eq!(
        run_take(&mut core, &ios, take(2, true, Some(OTHER_PROGRAM))),
        TakeResult::Conflict
    );
    let step = core.begin_take(take(2, true, Some(PTY)));
    assert!(
        matches!(step, TakeStep::Done(outcome) if outcome.result == TakeResult::Taken),
        "{step:?}"
    );
    core.leave(ViewerId(1), Departure::ChannelClosed, now);
    assert_eq!(lease_viewer(&core), Some(ViewerId(2)));
    assert_eq!(ios.resize_count(), 0, "a resume must not resize");
    assert_eq!(ios.open_ids().len(), 1, "the writer is reused");
}

#[test]
fn a_resume_wins_over_the_same_devices_earlier_resume_in_flight() {
    let ios = Ios::new();
    let now = Instant::now();
    let mut core = phone_took_over(&ios, now);
    run_take(&mut core, &ios, take(2, false, Some(PTY)));
    core.leave(ViewerId(2), Departure::ChannelClosed, now);
    core.tick(now + CONTROL_GRACE);

    core.connect(viewer(3, 0, true));
    core.connect(viewer(4, 0, true));
    let [first, second] = [3, 4].map(|id| match core.begin_take(take(id, true, Some(PTY))) {
        TakeStep::Attach { token, .. } => token,
        TakeStep::Done(outcome) => panic!("a vacant resume attaches, got {outcome:?}"),
    });
    core.finish_take(first, Some(ios.open()));
    assert_eq!(
        core.finish_take(second, Some(ios.open())).result,
        TakeResult::Taken
    );
    core.leave(ViewerId(3), Departure::ChannelClosed, now);
    assert_eq!(lease_viewer(&core), Some(ViewerId(4)));
    assert_eq!(ios.open_ids().len(), 1);
}

const OTHER_PROGRAM: PtyInstance = PtyInstance {
    pid: 8,
    created_ms: 80,
};

#[test]
fn a_resume_never_takes_control_from_another_client_of_the_same_device() {
    let ios = Ios::new();
    let now = Instant::now();
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, PHONE, true));
    run_take(&mut core, &ios, take(1, false, Some(PTY)));
    core.leave(ViewerId(1), Departure::ChannelClosed, now);
    core.connect(viewer(2, PHONE_OTHER_TAB, true));
    assert_eq!(
        run_take(&mut core, &ios, take(2, true, Some(PTY))),
        TakeResult::Conflict,
        "the other tab never held control"
    );
    run_take(&mut core, &ios, take(2, false, Some(PTY)));

    core.connect(viewer(3, PHONE, true));
    assert!(matches!(
        core.owner_for(ViewerId(3)),
        ControlOwner::Other {
            same_device: true,
            ..
        }
    ));
    assert_eq!(
        run_take(&mut core, &ios, take(3, true, Some(PTY))),
        TakeResult::Conflict
    );
    assert_eq!(lease_viewer(&core), Some(ViewerId(2)));
    core.leave(ViewerId(2), Departure::Unmounted, now);
    assert_eq!(
        run_take(&mut core, &ios, take(3, true, Some(PTY))),
        TakeResult::Conflict,
        "the other tab controlled last"
    );
}

#[test]
fn a_late_resume_of_an_older_connection_never_displaces_the_newer_one() {
    let ios = Ios::new();
    let now = Instant::now();
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, PHONE, true));
    run_take(&mut core, &ios, take(1, false, Some(PTY)));
    core.leave(ViewerId(1), Departure::ChannelClosed, now);
    core.tick(now + CONTROL_GRACE);

    core.connect(viewer(2, PHONE, true));
    core.connect(viewer(3, PHONE, true));
    let [older, newer] = [2, 3].map(|id| match core.begin_take(take(id, true, Some(PTY))) {
        TakeStep::Attach { token, .. } => token,
        TakeStep::Done(outcome) => panic!("a vacant resume attaches, got {outcome:?}"),
    });
    assert_eq!(
        core.finish_take(newer, Some(ios.open())).result,
        TakeResult::Taken
    );
    let late = core.finish_take(older, Some(ios.open()));
    assert_eq!(late.result, TakeResult::Conflict);
    assert!(late.disturbed, "its attach may have moved the PTY");
    assert_eq!(lease_viewer(&core), Some(ViewerId(3)));
    assert_eq!(ios.open_ids().len(), 1);
}

/// The same as the resume above, but the old connection had asked with the user's attention.
#[test]
fn a_late_attention_take_of_an_older_connection_never_displaces_the_newer_one() {
    let ios = Ios::new();
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, PHONE, true));
    core.connect(viewer(2, PHONE, true));
    let TakeStep::Attach { token, .. } = core.begin_take(take(1, false, Some(PTY))) else {
        panic!("a vacant terminal needs an attach");
    };
    assert_eq!(
        run_take(&mut core, &ios, take(2, false, Some(PTY))),
        TakeResult::Taken
    );
    assert_eq!(
        core.finish_take(token, Some(ios.open())).result,
        TakeResult::Conflict,
        "it attached before the newer connection took control"
    );
    assert_eq!(
        run_take(&mut core, &ios, take(1, false, Some(PTY))),
        TakeResult::Conflict,
        "it arrived after"
    );
    assert_eq!(lease_viewer(&core), Some(ViewerId(2)));

    // Two panes of one connection still take control from each other.
    core.connect(Viewer {
        connection: 2,
        ..viewer(3, PHONE, true)
    });
    for id in [3, 2] {
        assert_eq!(
            run_take(&mut core, &ios, take(id, false, Some(PTY))),
            TakeResult::Taken
        );
    }
}

/// Core can attach a terminal before its program has a process.
#[test]
fn a_hidden_holder_resumes_its_own_lease_of_a_program_without_a_process() {
    for (before, after) in [(None, None), (None, Some(PTY))] {
        let ios = Ios::new();
        let mut core = ControlCore::new(None);
        core.connect(viewer(1, DESKTOP, true));
        run_take(&mut core, &ios, take(1, false, before));
        core.set_visibility(ViewerId(1), false);
        core.set_visibility(ViewerId(1), true);
        assert_eq!(
            run_take(&mut core, &ios, take(1, true, after)),
            TakeResult::Taken
        );
        assert_eq!(ios.open_ids().len(), 1, "it still had its writer");
    }
}

#[test]
fn an_unknown_program_never_proves_the_same_program() {
    for wait in [Duration::ZERO, CONTROL_GRACE] {
        let ios = Ios::new();
        let now = Instant::now();
        let mut core = ControlCore::new(None);
        core.connect(viewer(1, PHONE, true));
        run_take(&mut core, &ios, take(1, false, None));
        core.connect(viewer(2, PHONE, true));
        assert_eq!(
            run_take(&mut core, &ios, take(2, true, None)),
            TakeResult::Conflict,
            "the old connection is open"
        );
        core.leave(ViewerId(1), Departure::ChannelClosed, now);
        core.tick(now + wait);
        assert_eq!(
            run_take(&mut core, &ios, take(2, true, None)),
            TakeResult::Conflict
        );
        assert_eq!(
            run_take(&mut core, &ios, take(2, false, None)),
            TakeResult::Taken,
            "attention still takes control"
        );
    }
}

#[test]
fn a_returning_client_sees_its_own_open_connection_as_vacant() {
    let ios = Ios::new();
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, PHONE, true));
    run_take(&mut core, &ios, take(1, false, Some(PTY)));
    core.connect(viewer(2, PHONE, true));
    core.connect(viewer(3, PHONE_OTHER_TAB, true));
    assert_eq!(core.owner_for(ViewerId(2)), ControlOwner::None);
    assert_eq!(core.owner_for(ViewerId(3)), same_device(0));

    // The displaced mount must not read this as a vacant lease and resume in turn.
    run_take(&mut core, &ios, take(2, true, Some(PTY)));
    assert_eq!(core.owner_for(ViewerId(1)), same_device(0));
}

/// Desktop (viewer 1) held control and lost its connection; the phone (viewer 2) then took over.
fn phone_took_over(ios: &Ios, now: Instant) -> ControlCore<FakeIo> {
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, 2, true));
    core.connect(viewer(2, 0, true));
    run_take(&mut core, ios, take(1, false, Some(PTY)));
    core.leave(ViewerId(1), Departure::ChannelClosed, now);
    assert_eq!(
        run_take(&mut core, ios, take(2, false, Some(PTY))),
        TakeResult::Taken
    );
    core
}

#[test]
fn a_resume_is_refused_after_another_device_took_control_and_went_away() {
    for away in ["background", "closed", "left"] {
        let ios = Ios::new();
        let now = Instant::now();
        let mut core = phone_took_over(&ios, now);
        match away {
            "background" => {
                core.set_visibility(ViewerId(2), false);
            }
            "closed" => {
                core.leave(ViewerId(2), Departure::ChannelClosed, now);
                core.tick(now + CONTROL_GRACE);
            }
            _ => {
                core.leave(ViewerId(2), Departure::Unmounted, now);
            }
        }

        core.connect(viewer(3, 2, true));
        let step = core.begin_take(take(3, true, Some(PTY)));
        assert!(
            matches!(step, TakeStep::Done(outcome) if outcome.result == TakeResult::Conflict),
            "phone {away}: {step:?}"
        );
        assert_eq!(core.owner_for(ViewerId(3)), ControlOwner::None);

        assert_eq!(
            run_take(&mut core, &ios, take(3, false, Some(PTY))),
            TakeResult::Taken,
            "attention still takes control"
        );
    }
}

#[test]
fn a_hidden_holder_is_refused_once_another_device_took_control_and_left() {
    let ios = Ios::new();
    let now = Instant::now();
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, 2, true));
    core.connect(viewer(2, 0, true));
    run_take(&mut core, &ios, take(1, false, Some(PTY)));
    core.set_visibility(ViewerId(1), false);
    run_take(&mut core, &ios, take(2, false, Some(PTY)));
    core.leave(ViewerId(2), Departure::Unmounted, now);

    // Sizing a hidden pane ahead of time is not control and does not renew the claim.
    run_take(&mut core, &ios, take(1, false, Some(PTY)));
    core.set_visibility(ViewerId(1), true);
    assert_eq!(
        run_take(&mut core, &ios, take(1, true, Some(PTY))),
        TakeResult::Conflict
    );
}

#[test]
fn a_hidden_holder_resumes_its_own_lease() {
    let ios = Ios::new();
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, 2, true));
    run_take(&mut core, &ios, take(1, false, Some(PTY)));
    core.set_visibility(ViewerId(1), false);
    core.set_visibility(ViewerId(1), true);
    assert_eq!(
        run_take(&mut core, &ios, take(1, true, Some(PTY))),
        TakeResult::Taken
    );
    assert_eq!(ios.resize_count(), 0);
}

#[test]
fn a_resume_of_a_vacant_terminal_needs_the_same_program() {
    let ios = Ios::new();
    let now = Instant::now();
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, 2, true));
    run_take(&mut core, &ios, take(1, false, Some(PTY)));
    core.leave(ViewerId(1), Departure::ChannelClosed, now);
    core.tick(now + CONTROL_GRACE);

    core.connect(viewer(2, 2, true));
    assert_eq!(
        run_take(&mut core, &ios, take(2, true, Some(OTHER_PROGRAM))),
        TakeResult::Conflict
    );
    assert_eq!(
        run_take(&mut core, &ios, take(2, true, Some(PTY))),
        TakeResult::Taken
    );
}

#[test]
fn hand_over_reports_the_holder_and_closes_the_writer() {
    let ios = Ios::new();
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, 2, true));
    run_take(&mut core, &ios, take(1, false, Some(PTY)));
    let handed = core.hand_over().expect("an active holder is handed over");
    assert_eq!(handed.client, client(2));
    assert!(ios.open_ids().is_empty());

    let mut stored = HandoffControl::from_handed(&handed).expect("Desktop can return");
    assert_eq!(stored.to_handed().map(|h| h.client), Some(client(2)));
    stored.client_instance.clear();
    assert!(
        stored.to_handed().is_none(),
        "a file from an older Host daemon names no client that can return"
    );
}

/// The phone (viewer 1) holds control and has sent the start of a paste.
fn phone_pastes(ios: &Ios) -> ControlCore<FakeIo> {
    let mut core = ControlCore::new(None);
    core.connect(viewer(1, PHONE, true));
    run_take(&mut core, ios, take(1, false, Some(PTY)));
    core.input(ViewerId(1), core.epoch(), b"\x1b[200~one", false)
        .unwrap();
    core
}

#[test]
fn a_paste_ends_with_its_lease_and_not_with_its_connection() {
    let now = Instant::now();
    let open: &[u8] = b"\x1b[200~one";
    let ended: &[u8] = b"\x1b[200~one\x1b[201~";

    let ios = Ios::new();
    let mut core = phone_pastes(&ios);
    core.leave(ViewerId(1), Departure::ChannelClosed, now);
    assert_eq!(
        ios.received(),
        open,
        "the holder can return inside its grace"
    );
    core.tick(now + CONTROL_GRACE);
    assert_eq!(ios.received(), ended, "grace expired");

    for departure in [Departure::Unmounted, Departure::Revoked] {
        let ios = Ios::new();
        phone_pastes(&ios).leave(ViewerId(1), departure, now);
        assert_eq!(ios.received(), ended, "{departure:?}");
    }

    let ios = Ios::new();
    phone_pastes(&ios).shut_down();
    assert_eq!(ios.received(), ended, "the Host daemon stops");

    let ios = Ios::new();
    phone_pastes(&ios).hand_over();
    assert_eq!(ios.received(), ended, "a planned restart");

    let ios = Ios::new();
    let mut core = phone_pastes(&ios);
    core.connect(viewer(2, DESKTOP, true));
    run_take(&mut core, &ios, take(2, false, Some(PTY)));
    core.input(ViewerId(2), core.epoch(), b"b", false).unwrap();
    assert_eq!(ios.received(), [ended, b"b"].concat(), "another device");
}

#[test]
fn a_returning_client_ends_its_own_paste_inside_the_grace() {
    let ios = Ios::new();
    let now = Instant::now();
    let mut core = phone_pastes(&ios);
    core.leave(ViewerId(1), Departure::ChannelClosed, now);
    core.connect(viewer(2, PHONE, true));
    run_take(&mut core, &ios, take(2, true, Some(PTY)));
    core.input(ViewerId(2), core.epoch(), PASTE_END, false)
        .unwrap();
    core.tick(now + CONTROL_GRACE);
    core.leave(ViewerId(2), Departure::Unmounted, now);
    assert_eq!(ios.received(), b"\x1b[200~one\x1b[201~");
}

/// The client cannot know that the Host daemon ended its paste, so it ends it once more.
#[test]
fn the_program_never_gets_a_second_end_of_one_paste() {
    let now = Instant::now();
    let come_back = |mut core: ControlCore<FakeIo>, ios: &Ios, resume: bool| {
        core.connect(viewer(9, PHONE, true));
        assert_eq!(
            run_take(&mut core, ios, take(9, resume, Some(PTY))),
            TakeResult::Taken
        );
        core.input(ViewerId(9), core.epoch(), PASTE_END, false)
            .unwrap();
        core.input(ViewerId(9), core.epoch(), b"a", false).unwrap();
        ios.received()
    };
    let expected = b"\x1b[200~one\x1b[201~a";

    let ios = Ios::new();
    let mut core = phone_pastes(&ios);
    core.leave(ViewerId(1), Departure::ChannelClosed, now);
    core.tick(now + CONTROL_GRACE);
    assert_eq!(come_back(core, &ios, true), expected, "after the grace");

    // The group went idle, or the Host daemon stopped and started again: only the record is left.
    let ios = Ios::new();
    let mut core = phone_pastes(&ios);
    core.shut_down();
    let core = ControlCore::new(core.last_control().cloned());
    assert_eq!(come_back(core, &ios, true), expected, "a new group");

    let ios = Ios::new();
    let handed = phone_pastes(&ios).hand_over().unwrap();
    let core = ControlCore::handed_over(handed, Some(PTY), now);
    assert_eq!(come_back(core, &ios, true), expected, "a planned restart");

    let ios = Ios::new();
    let mut core = phone_pastes(&ios);
    core.connect(viewer(2, DESKTOP, true));
    run_take(&mut core, &ios, take(2, false, Some(PTY)));
    core.leave(ViewerId(2), Departure::Unmounted, now);
    assert_eq!(come_back(core, &ios, false), expected, "after Desktop");
}

#[test]
fn a_client_ends_the_paste_that_a_crashed_host_daemon_left_open() {
    let ios = Ios::new();
    let mut core = ControlCore::new(phone_pastes(&ios).last_control().cloned());
    core.connect(viewer(2, PHONE, true));
    run_take(&mut core, &ios, take(2, true, Some(PTY)));
    core.input(ViewerId(2), core.epoch(), PASTE_END, false)
        .unwrap();
    assert_eq!(ios.received(), b"\x1b[200~one\x1b[201~");
}

#[derive(Debug, Clone)]
enum Op {
    /// Mount ids only grow, as in the Host daemon. Other steps name a mount by how many came after
    /// it, so reconnects of one client overlap.
    Connect {
        n: u8,
        visible: bool,
    },
    Leave {
        back: u64,
        departure: Departure,
    },
    Visibility {
        back: u64,
        visible: bool,
    },
    Take {
        back: u64,
        resume: bool,
        program: Option<PtyInstance>,
    },
    Finish {
        pick: usize,
        attached: bool,
    },
    Input {
        back: u64,
        stale: bool,
        data: &'static [u8],
    },
    Advance {
        millis: u64,
    },
}

fn op() -> impl Strategy<Value = Op> {
    let departure = prop_oneof![
        Just(Departure::Unmounted),
        Just(Departure::ChannelClosed),
        Just(Departure::Revoked),
    ];
    let program = prop_oneof![
        8 => Just(Some(PTY)),
        1 => Just(Some(OTHER_PROGRAM)),
        1 => Just(None),
    ];
    prop_oneof![
        3 => (0u8..=4, prop::bool::weighted(0.8))
            .prop_map(|(n, visible)| Op::Connect { n, visible }),
        2 => (0u64..5, departure).prop_map(|(back, departure)| Op::Leave { back, departure }),
        2 => (0u64..5, any::<bool>()).prop_map(|(back, visible)| Op::Visibility { back, visible }),
        4 => (0u64..5, any::<bool>(), program)
            .prop_map(|(back, resume, program)| Op::Take { back, resume, program }),
        3 => (0usize..4, prop::bool::weighted(0.85))
            .prop_map(|(pick, attached)| Op::Finish { pick, attached }),
        4 => (0u64..5, prop::bool::weighted(0.2), prop::sample::select(vec![&b"x"[..], PASTE_START, PASTE_END]))
            .prop_map(|(back, stale, data)| Op::Input { back, stale, data }),
        2 => (0u64..=12_000).prop_map(|millis| Op::Advance { millis }),
    ]
}

/// Identity of whoever currently holds an active lease.
fn active_holder(core: &ControlCore<FakeIo>) -> Option<(ViewerId, Client)> {
    match &core.lease {
        Some(Lease::Held {
            viewer,
            client,
            suspended: false,
            ..
        }) => Some((*viewer, client.clone())),
        _ => None,
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    #[test]
    fn prop_control_sequences_preserve_invariants(ops in vec(op(), 0..120)) {
        let ios = Ios::new();
        let start = Instant::now();
        let mut now = start;
        let mut core = ControlCore::<FakeIo>::new(None);
        let mut tokens: Vec<(TakeToken, TakeRequest)> = Vec::new();
        // Who was granted active control last, and of which program, whatever became of it since.
        let mut last_control: Option<(Client, Option<PtyInstance>)> = None;
        // Mounts that held control at some time.
        let mut held: HashSet<ViewerId> = HashSet::new();
        let mut newest = 0_u64;
        let mut epoch = core.epoch();

        for op in ops {
            let resizes = ios.resize_count();
            let inputs = ios.input_count();
            let holder_before = active_holder(&core);
            let lease_before = match &core.lease {
                Some(Lease::Held { viewer, pty, .. }) => Some((*viewer, *pty)),
                _ => None,
            };
            let mount = |back: u64| ViewerId(newest.saturating_sub(back));
            let mut resume_step = false;
            let mut granted: Option<TakeRequest> = None;
            match op {
                Op::Connect { n, visible } => {
                    newest += 1;
                    core.connect(viewer(newest, n, visible));
                }
                Op::Leave { back, departure } => {
                    core.leave(mount(back), departure, now);
                }
                Op::Visibility { back, visible } => {
                    core.set_visibility(mount(back), visible);
                }
                Op::Take { back, resume, program } => {
                    resume_step = resume;
                    let request = take(mount(back).0, resume, program);
                    match core.begin_take(request.clone()) {
                        TakeStep::Attach { token, .. } => tokens.push((token, request)),
                        TakeStep::Done(outcome) => {
                            granted = (outcome.result == TakeResult::Taken).then_some(request);
                        }
                    }
                }
                Op::Finish { pick, attached } => {
                    if !tokens.is_empty() {
                        let (token, request) = tokens.remove(pick % tokens.len());
                        resume_step = request.resume;
                        let io = attached.then(|| ios.open());
                        let outcome = core.finish_take(token, io);
                        granted = (outcome.result == TakeResult::Taken).then_some(request);
                    }
                }
                Op::Input { back, stale, data } => {
                    let epoch = if stale { core.epoch().wrapping_sub(1) } else { core.epoch() };
                    let accepted = core.input(mount(back), epoch, data, false).is_ok();
                    let holds = matches!(
                        &core.lease,
                        Some(Lease::Held { viewer, suspended: false, .. }) if *viewer == mount(back)
                    );
                    prop_assert_eq!(accepted, holds && !stale);
                }
                Op::Advance { millis } => {
                    now += Duration::from_millis(millis);
                    core.tick(now);
                    prop_assert!(core.next_deadline().is_none_or(|deadline| deadline > now));
                }
            }

            // Every open writer is the lease's writer; nothing leaks, nothing closes twice.
            let lease_io: HashSet<u32> = match &core.lease {
                Some(Lease::Held { writer, .. } | Lease::Graced { writer, .. }) => [writer.io.id].into(),
                _ => HashSet::new(),
            };
            prop_assert_eq!(ios.open_ids(), lease_io);

            // A held lease belongs to a mounted viewer; a waiting lease to a client that
            // can come back.
            match &core.lease {
                Some(Lease::Held { viewer, .. }) => {
                    prop_assert!(core.viewers.iter().any(|v| v.id == *viewer));
                }
                Some(Lease::Graced { client, .. } | Lease::Reclaimable { client, .. }) => {
                    prop_assert!(client.caller.can_return());
                }
                None => {}
            }

            // A resume never resizes a lease or writes, except to end the paste of a lease that
            // it replaces. It displaces an active holder only when
            // that is an earlier mount of the same client.
            if resume_step {
                prop_assert_eq!(ios.resize_count(), resizes);
                prop_assert!(ios.0.borrow().inputs.iter().skip(inputs).all(|(_, data)| data == PASTE_END));
                if let Some((viewer, client)) = holder_before.clone()
                    && core.viewers.iter().any(|v| v.id == viewer)
                {
                    let after = active_holder(&core);
                    prop_assert!(
                        after.as_ref().is_some_and(|(v, c)| *c == client && *v >= viewer),
                        "resume displaced {viewer:?} with {after:?}"
                    );
                }
            }

            // A resume is granted only to the client that controlled this known program last. A
            // holder that was hidden or left since still counts: it took control. A mount that hid
            // with control keeps its writer, which proves the program when core does not name it.
            if let Some(request) = &granted {
                held.insert(request.viewer);
            }
            if let Some(request) = granted
                && let Some((viewer, client)) = active_holder(&core)
                && viewer == request.viewer
            {
                if request.resume {
                    let already_held = holder_before == Some((viewer, client.clone()));
                    let own_writer = lease_before.is_some_and(|(holder, pty)| {
                        holder == viewer && (pty.is_none() || request.pty.is_none())
                    });
                    let controlled_last = last_control.as_ref().is_some_and(|(last, pty)| {
                        *last == client
                            && (own_writer || request.pty.is_some() && *pty == request.pty)
                    });
                    prop_assert!(
                        already_held || controlled_last,
                        "a resume took control back from {last_control:?}"
                    );
                }
                last_control = Some((client, request.pty));
            }

            // Only a mount that may still resume from the client's own earlier connection sees an
            // active holder as nobody.
            if let Some((holder, client)) = active_holder(&core) {
                for v in core.viewers.iter().filter(|v| v.id != holder) {
                    let own_connection =
                        v.client == client && holder < v.id && !held.contains(&v.id);
                    prop_assert_eq!(core.owner_for(v.id) == ControlOwner::None, own_connection);
                }
            }

            prop_assert!(core.epoch() >= epoch);
            epoch = core.epoch();
        }
    }

    #[test]
    fn prop_presence_deduplicates_and_caps_viewers(
        viewers in vec((1u64..=40, 0u8..=3, any::<bool>()), 0..40),
    ) {
        let mut core = ControlCore::<FakeIo>::new(None);
        for (id, n, visible) in &viewers {
            core.connect(viewer(*id, *n, *visible));
        }
        for v in core.viewers().to_vec() {
            let presence = core.presence_for(v.id);
            prop_assert!(presence.len() <= MAX_RECORD_VIEWERS);
            prop_assert!(
                presence.iter().filter(|h| matches!(h, ControlHolder::Computer)).count() <= 1
            );
            if !matches!(v.holder, ControlHolder::Computer) {
                prop_assert!(!presence.contains(&v.holder), "own app instance is not presence");
            }
        }
    }
}
