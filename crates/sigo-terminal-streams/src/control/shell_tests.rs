use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use herdr_client::types::Display as CoreDisplay;
use sigo_records::records::{
    ControlHolder, ControlOwner, DownstreamRecord, FileUploadStatus, PasteResult, TakeResult,
    TerminalGrid,
};
use tokio::sync::mpsc;
use tokio_util::task::TaskTracker;

use super::super::attach::{AttachFuture, AttachTerminal, BoxLeaseIo, DynLeaseIo};
use super::super::core::{ControlCore, Viewer, ViewerId};
use super::super::{CONTROL_GRACE, ControllerId, Departure, PtyInstance};
use super::{ControlTake, TerminalControl, ViewerRuntime};
use crate::terminal_images::{MountImages, MountLandingCallbacks};

#[derive(Default)]
struct Counters {
    attaches: AtomicUsize,
    resizes: AtomicUsize,
    open: AtomicUsize,
}

struct FakeAttach(Arc<Counters>);

impl AttachTerminal for FakeAttach {
    fn attach(self: Box<Self>, _grid: TerminalGrid, _display: CoreDisplay) -> AttachFuture {
        Box::pin(async move {
            self.0.attaches.fetch_add(1, Ordering::SeqCst);
            self.0.open.fetch_add(1, Ordering::SeqCst);
            let io: BoxLeaseIo = Box::new(FakeIo(Arc::clone(&self.0)));
            Some(io)
        })
    }
}

struct FakeIo(Arc<Counters>);

impl DynLeaseIo for FakeIo {
    fn input(&self, _data: &[u8], _automatic: bool) -> bool {
        true
    }

    fn resize(&self, _grid: TerminalGrid) -> bool {
        self.0.resizes.fetch_add(1, Ordering::SeqCst);
        true
    }

    fn apply_display(&mut self, _display: &CoreDisplay) {}

    fn close(self: Box<Self>) {
        self.0.open.fetch_sub(1, Ordering::SeqCst);
    }
}

struct NoLanding;

impl MountLandingCallbacks for NoLanding {
    fn holds(&self, _epoch: u32) -> Pin<Box<dyn Future<Output = bool> + Send + '_>> {
        Box::pin(async { false })
    }

    fn write(&self, _epoch: u32, _bytes: &[u8]) -> Pin<Box<dyn Future<Output = bool> + Send + '_>> {
        Box::pin(async { false })
    }

    fn reply_paste(&self, _paste_id: u32, _result: PasteResult) {}

    fn reply_file(&self, _paste_id: u32, _status: FileUploadStatus) {}
}

const PTY: PtyInstance = PtyInstance {
    pid: 7,
    created_ms: 70,
};

fn phone() -> ControllerId {
    ControllerId::Device {
        device_id: "phone".into(),
        enrollment: 1,
    }
}

fn desktop() -> ControllerId {
    ControllerId::Local {
        pid: 100,
        start_time_us: 1,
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
            ControlCore::new(),
            Box::new(move || flag.store(true, Ordering::SeqCst)),
        );
        Self {
            control,
            counters: Arc::new(Counters::default()),
            idle,
            tasks,
        }
    }

    async fn mount(
        &self,
        id: u64,
        controller: ControllerId,
    ) -> mpsc::UnboundedReceiver<DownstreamRecord> {
        let (control_tx, control_rx) = mpsc::unbounded_channel();
        let holder = match controller {
            ControllerId::Device { .. } => ControlHolder::Device {
                name: Some("Phone".into()),
            },
            _ => ControlHolder::Computer,
        };
        self.control
            .connect(
                Viewer {
                    id: ViewerId(id),
                    controller,
                    holder,
                    visible: true,
                },
                ViewerRuntime {
                    mount_id: u32::try_from(id).unwrap_or(0),
                    control_tx,
                    images: Arc::new(StdMutex::new(MountImages::new(
                        Arc::new(NoLanding),
                        self.tasks.clone(),
                    ))),
                },
            )
            .await
            .expect("the group is live");
        control_rx
    }

    async fn take(&self, id: u64, resume: bool) -> TakeResult {
        self.control
            .take(ControlTake {
                viewer: ViewerId(id),
                mount_id: u32::try_from(id).unwrap_or(0),
                take_id: 1,
                grid: TerminalGrid {
                    cols: 120,
                    rows: 40,
                },
                resume,
                pty: Some(PTY),
                current_grid: None,
                display: CoreDisplay::default(),
                attach: Box::new(FakeAttach(Arc::clone(&self.counters))),
            })
            .await
            .0
    }
}

fn last_owner(rx: &mut mpsc::UnboundedReceiver<DownstreamRecord>) -> Option<ControlOwner> {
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
    assert_eq!(h.counters.open.load(Ordering::SeqCst), 1);
    assert!(!h.idle.load(Ordering::SeqCst));
}

#[tokio::test(start_paused = true)]
async fn phone_keeps_control_across_a_desktop_reconnect() {
    let h = Harness::new();
    let _desktop = h.mount(1, desktop()).await;
    let _phone = h.mount(2, phone()).await;
    assert_eq!(h.take(2, false).await, TakeResult::Taken);

    h.control.leave(ViewerId(1), Departure::ChannelClosed).await;
    let _desktop = h.mount(3, desktop()).await;
    assert_eq!(h.take(3, true).await, TakeResult::Conflict);
    assert_eq!(h.control.holds(ViewerId(2), 2).await, Ok(()));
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
