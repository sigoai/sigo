use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use herdr_client::types::Display as CoreDisplay;
use sigo_records::records::{
    ClientInstanceId, ControlHolder, ControlOwner, DownstreamRecord, FileUploadStatus,
    InputRejection, PasteResult, TakeResult, TerminalGrid, TerminalReference,
};
use sigo_types::BoxFuture;
use tokio::sync::mpsc;
use tokio_util::task::TaskTracker;

use super::super::attach::{AttachTerminal, BoxLeaseIo, DynLeaseIo};
use super::super::core::{ControlCore, Viewer, ViewerId};
use super::super::{CONTROL_GRACE, Client, ControlRegistry, ControllerId, Departure, PtyInstance};
use super::{ActorHooks, ControlTake, TerminalControl, ViewerRuntime};
use crate::terminal_images::{MountImages, MountLandingCallbacks};

/// The size `herdr-core` gives a PTY once nobody controls it.
const UNCONTROLLED: TerminalGrid = TerminalGrid {
    cols: 200,
    rows: 120,
};
const DESKTOP_GRID: TerminalGrid = TerminalGrid {
    cols: 120,
    rows: 40,
};
const PHONE_GRID: TerminalGrid = TerminalGrid { cols: 60, rows: 20 };

/// A fake core terminal: its PTY size, and what crossed the control channel.
struct Counters {
    attaches: AtomicUsize,
    resizes: AtomicUsize,
    inputs: AtomicUsize,
    written: StdMutex<Vec<u8>>,
    open: AtomicUsize,
    /// How many times core will not say what the PTY's grid is.
    silent_reads: AtomicUsize,
    pty: StdMutex<TerminalGrid>,
}

impl Default for Counters {
    fn default() -> Self {
        Self {
            attaches: AtomicUsize::new(0),
            resizes: AtomicUsize::new(0),
            inputs: AtomicUsize::new(0),
            written: StdMutex::new(Vec::new()),
            open: AtomicUsize::new(0),
            silent_reads: AtomicUsize::new(0),
            pty: StdMutex::new(UNCONTROLLED),
        }
    }
}

impl Counters {
    fn pty(&self) -> TerminalGrid {
        *self.pty.lock().unwrap()
    }
}

struct FakeAttach(Arc<Counters>);

impl AttachTerminal for FakeAttach {
    fn attach(
        self: Box<Self>,
        grid: TerminalGrid,
        _display: CoreDisplay,
    ) -> BoxFuture<'static, Option<BoxLeaseIo>> {
        Box::pin(async move {
            *self.0.pty.lock().unwrap() = grid;
            self.0.attaches.fetch_add(1, Ordering::SeqCst);
            self.0.open.fetch_add(1, Ordering::SeqCst);
            let io: BoxLeaseIo = Box::new(FakeIo(Arc::clone(&self.0)));
            Some(io)
        })
    }
}

struct FakeIo(Arc<Counters>);

impl DynLeaseIo for FakeIo {
    fn input(&self, data: &[u8], _automatic: bool) -> bool {
        self.0.written.lock().unwrap().extend_from_slice(data);
        self.0.inputs.fetch_add(1, Ordering::SeqCst);
        true
    }

    fn resize(&self, grid: TerminalGrid) -> bool {
        *self.0.pty.lock().unwrap() = grid;
        self.0.resizes.fetch_add(1, Ordering::SeqCst);
        true
    }

    fn apply_display(&mut self, _display: &CoreDisplay) {}

    fn actual_grid(&self) -> BoxFuture<'static, Option<TerminalGrid>> {
        let counters = Arc::clone(&self.0);
        Box::pin(async move {
            let silent = counters
                .silent_reads
                .try_update(Ordering::SeqCst, Ordering::SeqCst, |left| {
                    left.checked_sub(1)
                })
                .is_ok();
            (!silent).then(|| counters.pty())
        })
    }

    fn close(self: Box<Self>) {
        if self.0.open.fetch_sub(1, Ordering::SeqCst) == 1 {
            *self.0.pty.lock().unwrap() = UNCONTROLLED;
        }
    }
}

struct NoLanding;

impl MountLandingCallbacks for NoLanding {
    fn holds(&self, _epoch: u32) -> BoxFuture<'_, bool> {
        Box::pin(async { false })
    }

    fn write(&self, _epoch: u32, _bytes: &[u8]) -> BoxFuture<'_, bool> {
        Box::pin(async { false })
    }

    fn reply_paste(&self, _paste_id: u32, _result: PasteResult) {}

    fn reply_file(&self, _paste_id: u32, _status: FileUploadStatus) {}
}

const PTY: PtyInstance = PtyInstance {
    pid: 7,
    created_ms: 70,
};

fn phone() -> Client {
    Client {
        caller: ControllerId::Device {
            device_id: "a".repeat(64).parse().unwrap(),
            enrollment: 1,
        },
        instance: ClientInstanceId([1; 16]),
    }
}

fn desktop() -> Client {
    Client {
        caller: ControllerId::Local {
            pid: 100,
            start_time_us: 1,
        },
        instance: ClientInstanceId([2; 16]),
    }
}

fn mounting(
    id: u64,
    client: Client,
    tasks: &TaskTracker,
) -> (Viewer, ViewerRuntime, mpsc::Receiver<DownstreamRecord>) {
    let (control_tx, control_rx) = mpsc::channel(64);
    let holder = match client.caller {
        ControllerId::Device { .. } => ControlHolder::Device {
            name: Some("Phone".into()),
        },
        _ => ControlHolder::Computer,
    };
    let viewer = Viewer {
        id: ViewerId(id),
        client,
        holder,
        connection: id,
        visible: true,
    };
    let runtime = ViewerRuntime {
        mount_id: u32::try_from(id).unwrap_or(0),
        control_tx,
        overflow: tokio_util::sync::CancellationToken::new(),
        images: Arc::new(StdMutex::new(MountImages::new(
            Arc::new(NoLanding),
            tasks.clone(),
        ))),
    };
    (viewer, runtime, control_rx)
}

fn control_take(
    id: u64,
    resume: bool,
    grid: TerminalGrid,
    attach: Box<dyn AttachTerminal>,
) -> ControlTake {
    ControlTake {
        viewer: ViewerId(id),
        mount_id: u32::try_from(id).unwrap_or(0),
        take_id: 1,
        grid,
        resume,
        pty: Some(PTY),
        display: CoreDisplay::default(),
        attach,
    }
}

struct Harness {
    control: TerminalControl,
    counters: Arc<Counters>,
    idle: Arc<AtomicBool>,
    tasks: TaskTracker,
}

impl Harness {
    fn new() -> Self {
        let tasks = TaskTracker::new();
        let idle = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&idle);
        let control = TerminalControl::spawn(
            &tasks,
            ControlCore::new(None),
            ActorHooks {
                on_control: Box::new(|_| {}),
                on_idle: Box::new(move || flag.store(true, Ordering::SeqCst)),
            },
        );
        Self {
            control,
            counters: Arc::new(Counters::default()),
            idle,
            tasks,
        }
    }

    async fn mount(&self, id: u64, client: Client) -> mpsc::Receiver<DownstreamRecord> {
        let (viewer, runtime, control_rx) = mounting(id, client, &self.tasks);
        self.control
            .connect(viewer, runtime)
            .await
            .expect("the group is live");
        control_rx
    }

    async fn take(&self, id: u64, resume: bool) -> TakeResult {
        self.take_at(id, resume, DESKTOP_GRID).await
    }

    async fn take_at(&self, id: u64, resume: bool, grid: TerminalGrid) -> TakeResult {
        self.take_stating(id, resume, grid).await.0
    }

    /// Takes control and returns the grid the reply states with the result.
    async fn take_stating(
        &self,
        id: u64,
        resume: bool,
        grid: TerminalGrid,
    ) -> (TakeResult, Option<TerminalGrid>) {
        let (result, record) = self
            .control
            .take(control_take(
                id,
                resume,
                grid,
                Box::new(FakeAttach(Arc::clone(&self.counters))),
            ))
            .await;
        let DownstreamRecord::Control { grid, .. } = record else {
            panic!("a take is answered by a control record");
        };
        (result, grid)
    }
}

fn last_owner(rx: &mut mpsc::Receiver<DownstreamRecord>) -> Option<ControlOwner> {
    let mut owner = None;
    while let Ok(record) = rx.try_recv() {
        if let DownstreamRecord::Control { owner: next, .. } = record {
            owner = Some(next);
        }
    }
    owner
}

#[tokio::test(start_paused = true)]
async fn desktop_reconnect_inside_grace_keeps_the_writer_and_size() {
    let h = Harness::new();
    let _first = h.mount(1, desktop()).await;
    assert_eq!(h.take(1, false).await, TakeResult::Taken);
    h.control.leave(ViewerId(1), Departure::ChannelClosed).await;

    tokio::time::sleep(CONTROL_GRACE / 2).await;
    let _second = h.mount(2, desktop()).await;
    assert_eq!(h.take(2, true).await, TakeResult::Taken);

    assert_eq!(h.counters.attaches.load(Ordering::SeqCst), 1);
    assert_eq!(h.counters.resizes.load(Ordering::SeqCst), 0);
    assert_eq!(h.counters.inputs.load(Ordering::SeqCst), 0);
    assert_eq!(h.counters.pty(), DESKTOP_GRID);
    assert_eq!(h.counters.open.load(Ordering::SeqCst), 1);
    assert!(!h.idle.load(Ordering::SeqCst));
}

#[tokio::test(start_paused = true)]
async fn desktop_reconnect_after_grace_returns_the_pty_to_its_size() {
    let h = Harness::new();
    // An observer keeps the group, and its epoch, alive past the grace.
    let _phone = h.mount(9, phone()).await;
    let _first = h.mount(1, desktop()).await;
    assert_eq!(h.take(1, false).await, TakeResult::Taken);
    h.control.leave(ViewerId(1), Departure::ChannelClosed).await;

    tokio::time::sleep(CONTROL_GRACE + Duration::from_millis(1)).await;
    tokio::task::yield_now().await;
    assert_eq!(h.counters.pty(), UNCONTROLLED);

    let _second = h.mount(2, desktop()).await;
    assert_eq!(h.take(2, true).await, TakeResult::Taken);
    assert_eq!(h.counters.pty(), DESKTOP_GRID);
    assert_eq!(h.counters.inputs.load(Ordering::SeqCst), 0);
}

/// A phone that changed networks is back while its old channel still looks open to the Host daemon.
#[tokio::test(start_paused = true)]
async fn a_returning_client_resumes_while_its_old_connection_is_still_open() {
    let h = Harness::new();
    let mut old = h.mount(1, phone()).await;
    assert_eq!(h.take_at(1, false, PHONE_GRID).await, TakeResult::Taken);

    let (viewer, runtime, mut returned) = mounting(2, phone(), &h.tasks);
    let first = h
        .control
        .connect(viewer, runtime)
        .await
        .expect("the group is live");
    assert!(
        matches!(
            first,
            DownstreamRecord::Control {
                owner: ControlOwner::None,
                ..
            }
        ),
        "the client must not read its own old connection as another viewer: {first:?}"
    );
    let (result, stated) = h.take_stating(2, true, PHONE_GRID).await;
    assert_eq!((result, stated), (TakeResult::Taken, Some(PHONE_GRID)));
    assert!(matches!(
        last_owner(&mut old),
        Some(ControlOwner::Other { .. })
    ));

    // The Host daemon notices the old channel later; the new one keeps control.
    h.control.leave(ViewerId(1), Departure::ChannelClosed).await;
    assert_eq!(last_owner(&mut returned), Some(ControlOwner::SelfOwned));
    assert_eq!(h.counters.attaches.load(Ordering::SeqCst), 1);
    assert_eq!(h.counters.resizes.load(Ordering::SeqCst), 0);
    assert_eq!(h.counters.inputs.load(Ordering::SeqCst), 0);
    assert_eq!(h.counters.pty(), PHONE_GRID);
}

#[tokio::test(start_paused = true)]
async fn phone_that_took_over_keeps_control_and_size_when_desktop_returns() {
    let h = Harness::new();
    let _phone = h.mount(2, phone()).await;
    let _desktop = h.mount(1, desktop()).await;
    assert_eq!(h.take(1, false).await, TakeResult::Taken);
    h.control.leave(ViewerId(1), Departure::ChannelClosed).await;
    assert_eq!(h.take_at(2, false, PHONE_GRID).await, TakeResult::Taken);

    for (id, wait) in [(3, CONTROL_GRACE / 2), (4, CONTROL_GRACE)] {
        tokio::time::sleep(wait).await;
        let mut returned = h.mount(id, desktop()).await;
        assert_eq!(h.take(id, true).await, TakeResult::Conflict);
        assert_eq!(h.counters.pty(), PHONE_GRID);
        assert_eq!(h.counters.resizes.load(Ordering::SeqCst), 0);
        assert_eq!(last_owner(&mut returned), None, "nothing changed for it");
    }
}

#[tokio::test(start_paused = true)]
async fn phone_keeps_control_across_a_desktop_reconnect() {
    let h = Harness::new();
    let _desktop = h.mount(1, desktop()).await;
    let _phone = h.mount(2, phone()).await;
    assert_eq!(h.take_at(2, false, PHONE_GRID).await, TakeResult::Taken);

    h.control.leave(ViewerId(1), Departure::ChannelClosed).await;
    let _desktop = h.mount(3, desktop()).await;
    assert_eq!(h.take(3, true).await, TakeResult::Conflict);
    assert_eq!(h.control.holds(ViewerId(2), 2).await, Ok(()));
    assert_eq!(h.counters.pty(), PHONE_GRID);
    assert_eq!(h.counters.resizes.load(Ordering::SeqCst), 0);
    assert_eq!(h.counters.inputs.load(Ordering::SeqCst), 0);
}

/// ADR-0095 promises 10 seconds. Written out, so that changing `CONTROL_GRACE` fails here.
#[tokio::test(start_paused = true)]
async fn control_waits_for_its_holder_for_exactly_ten_seconds() {
    let h = Harness::new();
    let _desktop = h.mount(1, desktop()).await;
    let mut phone = h.mount(2, phone()).await;
    assert_eq!(h.take(1, false).await, TakeResult::Taken);
    h.control.leave(ViewerId(1), Departure::ChannelClosed).await;
    let _ = last_owner(&mut phone);

    tokio::time::sleep(Duration::from_millis(9_999)).await;
    tokio::task::yield_now().await;
    assert_eq!(last_owner(&mut phone), None, "still held for Desktop");
    assert_eq!(h.counters.open.load(Ordering::SeqCst), 1);
    assert_eq!(h.counters.pty(), DESKTOP_GRID);

    tokio::time::sleep(Duration::from_millis(2)).await;
    tokio::task::yield_now().await;
    assert_eq!(last_owner(&mut phone), Some(ControlOwner::None));
    assert_eq!(h.counters.open.load(Ordering::SeqCst), 0);
    assert_eq!(h.counters.pty(), UNCONTROLLED);
}

#[tokio::test(start_paused = true)]
async fn grace_expiry_releases_notifies_observers_and_retires_an_empty_group() {
    let h = Harness::new();
    let _desktop = h.mount(1, desktop()).await;
    let mut phone = h.mount(2, phone()).await;
    assert_eq!(h.take(1, false).await, TakeResult::Taken);
    h.control.leave(ViewerId(1), Departure::ChannelClosed).await;
    let _ = last_owner(&mut phone);

    tokio::time::sleep(CONTROL_GRACE + Duration::from_millis(1)).await;
    tokio::task::yield_now().await;
    assert_eq!(last_owner(&mut phone), Some(ControlOwner::None));
    assert_eq!(h.counters.open.load(Ordering::SeqCst), 0);

    h.control.leave(ViewerId(2), Departure::Unmounted).await;
    tokio::task::yield_now().await;
    assert!(h.idle.load(Ordering::SeqCst));
}

#[tokio::test(start_paused = true)]
async fn an_unreturned_holder_retires_the_group_after_its_grace() {
    let h = Harness::new();
    let _desktop = h.mount(1, desktop()).await;
    assert_eq!(h.take(1, false).await, TakeResult::Taken);
    h.control.leave(ViewerId(1), Departure::ChannelClosed).await;
    assert!(!h.idle.load(Ordering::SeqCst));

    tokio::time::sleep(CONTROL_GRACE + Duration::from_millis(1)).await;
    tokio::task::yield_now().await;
    assert!(h.idle.load(Ordering::SeqCst));
    assert_eq!(h.counters.open.load(Ordering::SeqCst), 0);
}

#[tokio::test(start_paused = true)]
async fn a_resume_states_the_grid_core_has_now() {
    let h = Harness::new();
    let _first = h.mount(1, desktop()).await;
    assert_eq!(h.take(1, false).await, TakeResult::Taken);
    h.control.leave(ViewerId(1), Departure::ChannelClosed).await;

    // The core resized the PTY, and the daemon's stream has not reported it yet.
    *h.counters.pty.lock().unwrap() = PHONE_GRID;
    let _second = h.mount(2, desktop()).await;
    let (result, stated) = h.take_stating(2, true, DESKTOP_GRID).await;
    assert_eq!(result, TakeResult::Taken);
    assert_eq!(stated, Some(PHONE_GRID), "the holder corrects from this");
    assert_eq!(h.counters.resizes.load(Ordering::SeqCst), 0);
}

/// An attach that reaches core only once `open` is notified.
struct LateAttach(Arc<Counters>, Arc<tokio::sync::Notify>);

impl AttachTerminal for LateAttach {
    fn attach(
        self: Box<Self>,
        grid: TerminalGrid,
        display: CoreDisplay,
    ) -> BoxFuture<'static, Option<BoxLeaseIo>> {
        Box::pin(async move {
            self.1.notified().await;
            Box::new(FakeAttach(self.0)).attach(grid, display).await
        })
    }
}

/// A refused resume moves the phone's PTY; returns the grid the phone is told, within a minute.
async fn stated_after_a_refused_attach(
    silent_reads: usize,
) -> (Option<TerminalGrid>, TerminalGrid) {
    let h = Harness::new();
    let mut phone_rx = h.mount(2, phone()).await;
    let _before = h.mount(3, desktop()).await;
    assert_eq!(h.take(3, false).await, TakeResult::Taken);
    h.control.leave(ViewerId(3), Departure::Unmounted).await;
    let _desktop = h.mount(1, desktop()).await;
    let open = Arc::new(tokio::sync::Notify::new());
    let late = h.control.take(control_take(
        1,
        true,
        DESKTOP_GRID,
        Box::new(LateAttach(Arc::clone(&h.counters), Arc::clone(&open))),
    ));
    let race = async {
        assert_eq!(h.take_at(2, false, PHONE_GRID).await, TakeResult::Taken);
        let _ = last_owner(&mut phone_rx);
        h.counters
            .silent_reads
            .store(silent_reads, Ordering::SeqCst);
        open.notify_one();
    };
    let ((late, _), ()) = tokio::join!(late, race);
    assert_eq!(late, TakeResult::Conflict);
    assert_eq!(
        h.counters.pty(),
        DESKTOP_GRID,
        "the refused attach moved it"
    );
    tokio::time::sleep(Duration::from_mins(1)).await;
    let mut stated = None;
    while let Ok(record) = phone_rx.try_recv() {
        if let DownstreamRecord::Control {
            grid: Some(grid),
            owner: ControlOwner::SelfOwned,
            take: TakeResult::None,
            ..
        } = record
        {
            stated = Some(grid);
        }
    }
    (stated, h.counters.pty())
}

#[tokio::test(start_paused = true)]
async fn a_refused_attach_that_moved_the_pty_is_reported_to_the_holder() {
    let (stated, pty) = stated_after_a_refused_attach(0).await;
    assert_eq!(stated, Some(pty), "the holder must learn where its PTY is");
}

#[tokio::test(start_paused = true)]
async fn a_correction_core_did_not_answer_is_read_again() {
    let (stated, pty) = stated_after_a_refused_attach(3).await;
    assert_eq!(stated, Some(pty), "the holder must learn where its PTY is");
}

/// The sizes a holder was told about, each with the resize it follows.
fn sizes_told(rx: &mut mpsc::Receiver<DownstreamRecord>) -> Vec<(u32, u16)> {
    let mut told = Vec::new();
    while let Ok(record) = rx.try_recv() {
        if let DownstreamRecord::Moved { seq, cols, .. } = record {
            told.push((seq, cols));
        }
    }
    told
}

const fn wide(cols: u16) -> TerminalGrid {
    TerminalGrid { cols, rows: 40 }
}

/// Core merges and delays the sizes it reports, so 110, 120, 110 can arrive as one 110.
#[tokio::test(start_paused = true)]
async fn a_holder_is_told_only_about_sizes_it_did_not_ask_for() {
    let h = Harness::new();
    let mut records = h.mount(1, desktop()).await;
    assert_eq!(h.take(1, false).await, TakeResult::Taken);
    let settle = || tokio::time::sleep(Duration::from_millis(1));

    // A size from before the take trails in.
    h.control.pty_resized(PHONE_GRID).await;
    settle().await;
    assert_eq!(sizes_told(&mut records), []);

    for (seq, cols) in [(1, 110), (2, 120), (3, 110)] {
        assert!(h.control.resize(ViewerId(1), 2, seq, wide(cols)).await);
    }
    for echo in [120, 110] {
        h.control.pty_resized(wide(echo)).await;
        settle().await;
    }
    assert_eq!(sizes_told(&mut records), [], "they are its own");

    for theirs in [71, 72] {
        *h.counters.pty.lock().unwrap() = wide(theirs);
        h.control.pty_resized(wide(theirs)).await;
        settle().await;
    }
    assert_eq!(sizes_told(&mut records), [(3, 71), (3, 72)]);

    // The other program leaves, and core gives the PTY back.
    *h.counters.pty.lock().unwrap() = wide(110);
    h.control.pty_resized(wide(110)).await;
    settle().await;
    assert_eq!(sizes_told(&mut records), [(3, 110)]);
}

#[tokio::test(start_paused = true)]
async fn a_size_that_core_did_not_state_is_read_again() {
    let h = Harness::new();
    let mut records = h.mount(1, desktop()).await;
    assert_eq!(h.take(1, false).await, TakeResult::Taken);
    h.counters.silent_reads.store(2, Ordering::SeqCst);
    *h.counters.pty.lock().unwrap() = PHONE_GRID;
    h.control.pty_resized(PHONE_GRID).await;
    tokio::time::sleep(Duration::from_mins(1)).await;
    assert_eq!(sizes_told(&mut records), [(0, PHONE_GRID.cols)]);
}

#[tokio::test(start_paused = true)]
async fn the_last_holder_outlives_an_idle_group_and_the_host_daemon() {
    let state_dir =
        std::env::temp_dir().join(format!("sigo-control-registry-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&state_dir).unwrap();
    let reference = TerminalReference {
        environment_id: "local".into(),
        core_id: "core".into(),
        address: "t1".into(),
    };
    let counters = Arc::new(Counters::default());
    let tasks = TaskTracker::new();
    let mut next_viewer = 0;
    let mut visit = async |registry: &ControlRegistry, client, resume, grid| {
        next_viewer += 1;
        let (viewer, runtime, _records) = mounting(next_viewer, client, &tasks);
        let (control, _) = registry.connect(&reference, viewer, runtime).await;
        let attach = Box::new(FakeAttach(Arc::clone(&counters)));
        let (result, _) = control
            .take(control_take(next_viewer, resume, grid, attach))
            .await;
        control
            .leave(ViewerId(next_viewer), Departure::Unmounted)
            .await;
        tokio::task::yield_now().await;
        assert!(registry.get(&reference).is_none(), "the group is idle");
        result
    };

    let before = ControlRegistry::new(tasks.clone(), state_dir.clone());
    assert_eq!(
        visit(&before, desktop(), false, DESKTOP_GRID).await,
        TakeResult::Taken
    );
    assert_eq!(
        visit(&before, desktop(), true, DESKTOP_GRID).await,
        TakeResult::Taken,
        "nobody else took control"
    );
    assert_eq!(
        visit(&before, phone(), false, PHONE_GRID).await,
        TakeResult::Taken
    );
    assert_eq!(
        visit(&before, desktop(), true, DESKTOP_GRID).await,
        TakeResult::Conflict
    );

    // The last holder must be durable before another daemon can adopt the terminals.
    before.flush().await;
    tasks.close();
    tasks.wait().await;
    tasks.reopen();
    let after = ControlRegistry::new(tasks.clone(), state_dir.clone());
    let attaches = counters.attaches.load(Ordering::SeqCst);
    assert_eq!(
        visit(&after, desktop(), true, DESKTOP_GRID).await,
        TakeResult::Conflict,
        "a restarted Host daemon still knows the phone took control"
    );
    assert_eq!(counters.attaches.load(Ordering::SeqCst), attaches);
    assert_eq!(
        visit(&after, phone(), true, PHONE_GRID).await,
        TakeResult::Taken
    );
    std::fs::remove_dir_all(state_dir).unwrap();
}

/// An image's path must not become a part of the text that the user is pasting.
#[tokio::test(start_paused = true)]
async fn a_path_waits_for_the_end_of_an_open_paste() {
    let h = Harness::new();
    let _records = h.mount(1, desktop()).await;
    let attach = Box::new(FakeAttach(Arc::clone(&h.counters)));
    let taken = h.control.take(control_take(1, false, DESKTOP_GRID, attach));
    let (TakeResult::Taken, DownstreamRecord::Control { epoch, .. }) = taken.await else {
        panic!("the only viewer gets control");
    };
    let holder = ViewerId(1);
    let input = |data: &'static [u8]| h.control.input(holder, epoch, data, false);
    let written = || String::from_utf8(h.counters.written.lock().unwrap().clone()).unwrap();

    input(b"\x1b[200~one").await.unwrap();
    let mut path = Box::pin(h.control.insert(holder, epoch, b"'/a.png'".to_vec()));
    let mut withdrawn = Box::pin(h.control.insert(holder, epoch, b"'/b.png'".to_vec()));
    let wait = Duration::from_millis(10);
    assert!(tokio::time::timeout(wait, &mut path).await.is_err());
    assert!(tokio::time::timeout(wait, &mut withdrawn).await.is_err());
    drop(withdrawn);
    input(b"two\x1b[201~").await.unwrap();
    path.await.unwrap();
    input(b"x").await.unwrap();
    assert_eq!(written(), "\x1b[200~onetwo\x1b[201~'/a.png'x");

    input(b"\x1b[200~three").await.unwrap();
    let mut path = Box::pin(h.control.insert(holder, epoch, b"'/c.png'".to_vec()));
    assert!(tokio::time::timeout(wait, &mut path).await.is_err());
    h.control.leave(holder, Departure::Unmounted).await;
    assert_eq!(path.await, Err(InputRejection::NotHeld));
    assert!(!written().contains("c.png"));
}
