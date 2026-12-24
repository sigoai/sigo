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

    fn resizes(&self) -> Vec<TerminalGrid> {
        self.0.borrow().resizes.iter().map(|(_, g)| *g).collect()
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
        current_grid: Some(GRID),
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
    let mut core = ControlCore::new();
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
    let mut core = ControlCore::new();
    core.connect(viewer(1, 0, true));
    run_take(&mut core, &ios, take(1, false, Some(PTY)));
    core.leave(ViewerId(1), Departure::ChannelClosed, now);
    core.tick(now + CONTROL_GRACE);

    // Releasing the lease let the PTY fall back to a size nobody on this device asked for.
    core.connect(viewer(2, 0, true));
    let request = TakeRequest {
        current_grid: Some(SMALL),
        ..take(2, true, Some(PTY))
    };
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
fn resume_inside_grace_corrects_a_pty_that_is_not_at_the_holders_grid() {
    let ios = Ios::new();
    let mut core = ControlCore::new();
    core.connect(viewer(1, 0, true));
    run_take(&mut core, &ios, take(1, false, Some(PTY)));
    core.leave(ViewerId(1), Departure::ChannelClosed, Instant::now());

    // The holder's last resize was lost with its channel.
    core.connect(viewer(2, 0, true));
    let request = TakeRequest {
        current_grid: Some(SMALL),
        ..take(2, true, Some(PTY))
    };
    assert_eq!(run_take(&mut core, &ios, request), TakeResult::Taken);
    assert_eq!(ios.resizes(), vec![GRID]);
}

#[test]
fn another_device_taking_during_grace_wins_and_the_holder_stays_observing() {
    let ios = Ios::new();
    let now = Instant::now();
    let mut core = ControlCore::new();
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
    let mut core = ControlCore::new();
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
        let mut core = ControlCore::new();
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
    let request = TakeRequest {
        current_grid: Some(SMALL),
        ..take(1, true, Some(PTY))
    };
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

    let other_program = PtyInstance {
        pid: 8,
        created_ms: 80,
    };
    let mut core = ControlCore::<FakeIo>::handed_over(handed, Some(PTY), now);
    core.connect(viewer(1, 0, true));
    assert_eq!(
        run_take(&mut core, &ios, take(1, true, Some(other_program))),
        TakeResult::Conflict
    );
}

#[test]
fn a_resume_never_preempts_a_take_that_landed_during_its_attach() {
    let ios = Ios::new();
    let mut core = ControlCore::new();
    core.connect(viewer(1, 0, true));
    core.connect(viewer(2, 1, true));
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
    let mut core = ControlCore::new();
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
    let mut core = ControlCore::new();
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

#[test]
fn hand_over_reports_the_holder_and_closes_the_writer() {
    let ios = Ios::new();
    let mut core = ControlCore::new();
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
        let mut core = ControlCore::<FakeIo>::new();
        let mut tokens: Vec<(TakeToken, bool)> = Vec::new();
        let mut epoch = core.epoch();

        for op in ops {
            let resizes = ios.resize_count();
            let inputs = ios.input_count();
            let holder_before = active_holder(&core);
            let mut resume_step = false;
            match op.clone() {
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
                        PtyInstance { pid: 8, created_ms: 80 }
                    });
                    if let TakeStep::Attach { token, .. } = core.begin_take(take(id, resume, pty)) {
                        tokens.push((token, resume));
                    }
                }
                Op::Finish { pick, attached } => {
                    if !tokens.is_empty() {
                        let (token, resume) = tokens.remove(pick % tokens.len());
                        resume_step = resume;
                        let io = attached.then(|| ios.open());
                        core.finish_take(token, io);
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

            // A resume whose PTY is known to be at its grid never resizes; one that waited for an
            // attach may confirm its grid once. It never writes or displaces an active holder.
            if resume_step {
                let allowed = usize::from(matches!(op, Op::Finish { .. }));
                prop_assert!(ios.resize_count() - resizes <= allowed);
                prop_assert_eq!(ios.input_count(), inputs);
                if let Some((viewer, controller)) = holder_before
                    && core.viewers.iter().any(|v| v.id == viewer)
                {
                    let after = active_holder(&core);
                    prop_assert!(
                        after.as_ref().is_some_and(|(_, c)| *c == controller),
                        "resume displaced the active holder"
                    );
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
        let mut core = ControlCore::<FakeIo>::new();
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
