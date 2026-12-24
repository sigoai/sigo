use std::cell::RefCell;
use std::collections::HashSet;
use std::rc::Rc;
use std::time::{Duration, Instant};

use proptest::collection::vec;
use proptest::prelude::*;

use super::*;

#[derive(Default)]
struct IoLog {
    next_id: u32,
    open: HashSet<u32>,
    resizes: Vec<(u32, TerminalGrid)>,
    inputs: Vec<u32>,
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
}

struct FakeIo {
    id: u32,
    log: Rc<RefCell<IoLog>>,
}

impl LeaseIo for FakeIo {
    fn input(&self, _data: &[u8], _automatic: bool) -> bool {
        self.log.borrow_mut().inputs.push(self.id);
        true
    }

    fn resize(&self, grid: TerminalGrid) -> bool {
        self.log.borrow_mut().resizes.push((self.id, grid));
        true
    }

    fn apply_display(&mut self, _display: &CoreDisplay) {}

    fn close(self) {
        let closed = self.log.borrow_mut().open.remove(&self.id);
        assert!(closed, "lease writer {} closed twice", self.id);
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

fn controller(n: u8) -> ControllerId {
    match n {
        0 => ControllerId::Device {
            device_id: "phone".into(),
            enrollment: 1,
        },
        1 => ControllerId::Device {
            device_id: "tablet".into(),
            enrollment: 1,
        },
        2 => ControllerId::Local {
            pid: 100,
            start_time_us: 1,
        },
        _ => ControllerId::Anonymous { channel: 9 },
    }
}

fn holder(n: u8) -> ControlHolder {
    match n {
        0 | 1 => ControlHolder::Device {
            name: Some(format!("device {n}")),
        },
        _ => ControlHolder::Computer,
    }
}

fn viewer(id: u64, n: u8, visible: bool) -> Viewer {
    Viewer {
        id: ViewerId(id),
        controller: controller(n),
        holder: holder(n),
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
        ControlOwner::Other(holder(0)),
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
    assert_eq!(core.owner_for(ViewerId(3)), ControlOwner::Other(holder(1)));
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
        assert!(core.is_idle(), "{departure:?} for controller {n}");
        assert!(ios.open_ids().is_empty());
    }
}

#[test]
fn restart_reclaim_attaches_at_the_holders_grid_for_the_same_program_only() {
    let ios = Ios::new();
    let now = Instant::now();
    let handed = HandedOverControl {
        controller: controller(0),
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
    assert_eq!(handed.controller, controller(2));
    assert!(ios.open_ids().is_empty());
}

#[derive(Debug, Clone)]
enum Op {
    Connect {
        id: u64,
        n: u8,
        visible: bool,
    },
    Leave {
        id: u64,
        departure: Departure,
    },
    Visibility {
        id: u64,
        visible: bool,
    },
    Take {
        id: u64,
        resume: bool,
        same_program: bool,
    },
    Finish {
        pick: usize,
        attached: bool,
    },
    Input {
        id: u64,
        stale: bool,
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
    prop_oneof![
        3 => (1u64..=5, 0u8..=3, any::<bool>())
            .prop_map(|(id, n, visible)| Op::Connect { id, n, visible }),
        2 => (1u64..=5, departure).prop_map(|(id, departure)| Op::Leave { id, departure }),
        2 => (1u64..=5, any::<bool>()).prop_map(|(id, visible)| Op::Visibility { id, visible }),
        4 => (1u64..=5, any::<bool>(), prop::bool::weighted(0.85))
            .prop_map(|(id, resume, same_program)| Op::Take { id, resume, same_program }),
        3 => (0usize..4, prop::bool::weighted(0.85))
            .prop_map(|(pick, attached)| Op::Finish { pick, attached }),
        2 => (1u64..=5, any::<bool>()).prop_map(|(id, stale)| Op::Input { id, stale }),
        2 => (0u64..=12_000).prop_map(|millis| Op::Advance { millis }),
    ]
}

/// Identity of whoever currently holds an active lease.
fn active_holder(core: &ControlCore<FakeIo>) -> Option<(ViewerId, ControllerId)> {
    match &core.lease {
        Some(Lease::Held {
            viewer,
            controller,
            suspended: false,
            ..
        }) => Some((*viewer, controller.clone())),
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
        let mut last_control: Option<(ControllerId, Option<PtyInstance>)> = None;
        let mut epoch = core.epoch();

        for op in ops {
            let resizes = ios.resize_count();
            let inputs = ios.input_count();
            let holder_before = active_holder(&core);
            let mut resume_step = false;
            let mut granted: Option<TakeRequest> = None;
            match op {
                Op::Connect { id, n, visible } => {
                    core.connect(viewer(id, n, visible));
                }
                Op::Leave { id, departure } => {
                    core.leave(ViewerId(id), departure, now);
                }
                Op::Visibility { id, visible } => {
                    core.set_visibility(ViewerId(id), visible);
                }
                Op::Take { id, resume, same_program } => {
                    resume_step = resume;
                    let pty = Some(if same_program {
                        PTY
                    } else {
                        OTHER_PROGRAM
                    });
                    let request = take(id, resume, pty);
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
                Op::Input { id, stale } => {
                    let epoch = if stale { core.epoch().wrapping_sub(1) } else { core.epoch() };
                    let accepted = core.input(ViewerId(id), epoch, b"x", false).is_ok();
                    let holds = matches!(
                        &core.lease,
                        Some(Lease::Held { viewer, suspended: false, .. }) if *viewer == ViewerId(id)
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
                Some(Lease::Held { io, .. } | Lease::Graced { io, .. }) => [io.id].into(),
                _ => HashSet::new(),
            };
            prop_assert_eq!(ios.open_ids(), lease_io);

            // A held lease belongs to a mounted viewer; a waiting lease to an app instance that
            // can come back.
            match &core.lease {
                Some(Lease::Held { viewer, .. }) => {
                    prop_assert!(core.viewers.iter().any(|v| v.id == *viewer));
                }
                Some(Lease::Graced { controller, .. } | Lease::Reclaimable { controller, .. }) => {
                    prop_assert!(controller.can_return());
                }
                None => {}
            }

            // A resume never resizes a lease, writes, or displaces an active holder.
            if resume_step {
                prop_assert_eq!(ios.resize_count(), resizes);
                prop_assert_eq!(ios.input_count(), inputs);
                if let Some((viewer, controller)) = holder_before.clone()
                    && core.viewers.iter().any(|v| v.id == viewer)
                {
                    let after = active_holder(&core);
                    prop_assert!(
                        after.as_ref().is_some_and(|(_, c)| *c == controller),
                        "resume displaced the active holder"
                    );
                }
            }

            // A resume is granted only to whoever controlled this program last. A holder that was
            // hidden or left since still counts: it took control.
            if let Some(request) = granted
                && let Some((viewer, controller)) = active_holder(&core)
                && viewer == request.viewer
            {
                if request.resume {
                    let already_held = holder_before == Some((viewer, controller.clone()));
                    prop_assert!(
                        already_held
                            || last_control == Some((controller.clone(), request.pty)),
                        "a resume took control back from {last_control:?}"
                    );
                }
                last_control = Some((controller, request.pty));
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
