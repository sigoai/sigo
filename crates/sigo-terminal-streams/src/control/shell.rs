//! Single-owner actor that drives one terminal's [`ControlCore`].
//!
//! The actor applies commands in arrival order, runs core attaches concurrently and feeds their
//! results back as events, asks core for the PTY's grid before it answers a granted take, wakes at the next Control grace deadline, delivers `control` records to
//! every mount, and exits (removing itself from the registry) once the group is idle.

use std::collections::HashMap;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use herdr_client::types::Display as CoreDisplay;
use sigo_records::records::{
    ControlOwner, DownstreamRecord, InputRejection, TakeResult, TerminalGrid,
};
use sigo_types::sync::MutexExt;
use tokio::sync::{mpsc, oneshot};
use tokio_util::task::TaskTracker;

use super::attach::{AttachTerminal, BoxLeaseIo};
use super::core::{
    Broadcast, ControlCore, TakeOutcome, TakeRequest, TakeStep, TakeToken, Viewer, ViewerId,
};
use super::{Departure, HandedOverControl, LastControl, PtyInstance};
use crate::actor::reply_from;
use crate::terminal_images::MountImages;

/// Where a mount receives `control` records and which file landings a control move cancels.
#[derive(Clone)]
pub(crate) struct ViewerRuntime {
    pub(crate) mount_id: u32,
    pub(crate) control_tx: mpsc::Sender<DownstreamRecord>,
    pub(crate) overflow: tokio_util::sync::CancellationToken,
    pub(crate) images: Arc<StdMutex<MountImages>>,
}

impl ViewerRuntime {
    fn send_control(&self, record: DownstreamRecord) {
        if let Err(mpsc::error::TrySendError::Full(_)) = self.control_tx.try_send(record) {
            self.overflow.cancel();
        }
    }
}

/// A take as the records channel requests it.
pub(crate) struct ControlTake {
    pub(crate) viewer: ViewerId,
    pub(crate) mount_id: u32,
    pub(crate) take_id: u32,
    pub(crate) grid: TerminalGrid,
    pub(crate) resume: bool,
    pub(crate) pty: Option<PtyInstance>,
    pub(crate) display: CoreDisplay,
    pub(crate) attach: Box<dyn AttachTerminal>,
}

enum Command {
    Connect {
        viewer: Viewer,
        runtime: ViewerRuntime,
        reply: oneshot::Sender<DownstreamRecord>,
    },
    Leave {
        viewer: ViewerId,
        departure: Departure,
        reply: oneshot::Sender<()>,
    },
    SetVisibility {
        viewer: ViewerId,
        visible: bool,
        reply: oneshot::Sender<()>,
    },
    Snapshot {
        viewer: ViewerId,
        mount_id: u32,
        take_id: u32,
        take: TakeResult,
        reply: oneshot::Sender<DownstreamRecord>,
    },
    ApplyDisplay {
        viewer: ViewerId,
        display: CoreDisplay,
        reply: oneshot::Sender<()>,
    },
    Holds {
        viewer: ViewerId,
        epoch: u32,
        reply: oneshot::Sender<Result<(), InputRejection>>,
    },
    Input {
        viewer: ViewerId,
        epoch: u32,
        data: Vec<u8>,
        automatic: bool,
        reply: oneshot::Sender<Result<(), InputRejection>>,
    },
    Insert(Insert),
    Resize {
        viewer: ViewerId,
        epoch: u32,
        seq: u32,
        grid: TerminalGrid,
        reply: oneshot::Sender<bool>,
    },
    PtyResized {
        grid: TerminalGrid,
    },
    Take {
        take: ControlTake,
        reply: oneshot::Sender<(TakeResult, DownstreamRecord)>,
    },
    IsObservedByDevice {
        reply: oneshot::Sender<bool>,
    },
    HandOver {
        reply: oneshot::Sender<Option<HandedOverControl>>,
    },
    Shutdown {
        reply: oneshot::Sender<()>,
    },
}

/// What a control actor reports to its registry.
pub(crate) struct ActorHooks {
    /// Runs when active control goes to another client or program, before the take that
    /// moved it is answered, and when the end of a lease ended a paste.
    pub(crate) on_control: Box<dyn Fn(&LastControl) + Send>,
    /// Runs once when the actor exits because the group became idle.
    pub(crate) on_idle: Box<dyn FnOnce() + Send>,
}

/// Handle to one terminal's control actor.
pub(crate) struct TerminalControl {
    tx: mpsc::Sender<Command>,
}

impl TerminalControl {
    pub(crate) fn spawn(
        tasks: &TaskTracker,
        core: ControlCore<BoxLeaseIo>,
        hooks: ActorHooks,
    ) -> Self {
        let ActorHooks {
            on_control,
            on_idle,
        } = hooks;
        let (tx, rx) = mpsc::channel(64);
        // Only completion tasks wait for space. The actor drains replies in order
        // and never blocks on a full queue while it owns a lease.
        let (attach_tx, attach_rx) = mpsc::channel(32);
        // Grid reads can carry a pending take reply, so backpressure the worker.
        let (grid_tx, grid_rx) = mpsc::channel(32);
        let actor = ControlActor {
            reported_control: core.last_control().cloned(),
            on_control,
            core,
            runtimes: HashMap::new(),
            takes: HashMap::new(),
            attach_tx,
            grid_tx,
            grid_reads: 0,
            holder_size: None,
            inserts: Vec::new(),
            reported_grid: None,
            tasks: tasks.clone(),
        };
        tasks.spawn(actor.run(rx, attach_rx, grid_rx, on_idle));
        Self { tx }
    }

    async fn request<T>(&self, command: Command, rx: oneshot::Receiver<T>) -> Option<T> {
        self.tx.send(command).await.ok()?;
        reply_from(&self.tx, rx).await
    }

    /// Adds a mount and returns its first `control` record; `None` when the actor already exited
    /// (the registry then starts a new group).
    pub(crate) async fn connect(
        &self,
        viewer: Viewer,
        runtime: ViewerRuntime,
    ) -> Option<DownstreamRecord> {
        let (reply, rx) = oneshot::channel();
        self.request(
            Command::Connect {
                viewer,
                runtime,
                reply,
            },
            rx,
        )
        .await
    }

    pub(crate) async fn leave(&self, viewer: ViewerId, departure: Departure) {
        let (reply, rx) = oneshot::channel();
        let _ = self
            .request(
                Command::Leave {
                    viewer,
                    departure,
                    reply,
                },
                rx,
            )
            .await;
    }

    pub(crate) async fn set_visibility(&self, viewer: ViewerId, visible: bool) {
        let (reply, rx) = oneshot::channel();
        let _ = self
            .request(
                Command::SetVisibility {
                    viewer,
                    visible,
                    reply,
                },
                rx,
            )
            .await;
    }

    /// The viewer's current `control` record, answering `take_id` with `take`.
    pub(crate) async fn snapshot(
        &self,
        viewer: ViewerId,
        mount_id: u32,
        take_id: u32,
        take: TakeResult,
    ) -> DownstreamRecord {
        let (reply, rx) = oneshot::channel();
        self.request(
            Command::Snapshot {
                viewer,
                mount_id,
                take_id,
                take,
                reply,
            },
            rx,
        )
        .await
        .unwrap_or_else(|| unavailable_record(mount_id, take_id, take))
    }

    pub(crate) async fn apply_display(&self, viewer: ViewerId, display: &CoreDisplay) {
        let (reply, rx) = oneshot::channel();
        let _ = self
            .request(
                Command::ApplyDisplay {
                    viewer,
                    display: display.clone(),
                    reply,
                },
                rx,
            )
            .await;
    }

    pub(crate) async fn holds(&self, viewer: ViewerId, epoch: u32) -> Result<(), InputRejection> {
        let (reply, rx) = oneshot::channel();
        self.request(
            Command::Holds {
                viewer,
                epoch,
                reply,
            },
            rx,
        )
        .await
        .unwrap_or(Err(InputRejection::Unavailable))
    }

    pub(crate) async fn input(
        &self,
        viewer: ViewerId,
        epoch: u32,
        data: &[u8],
        automatic: bool,
    ) -> Result<(), InputRejection> {
        let (reply, rx) = oneshot::channel();
        self.request(
            Command::Input {
                viewer,
                epoch,
                data: data.to_vec(),
                automatic,
                reply,
            },
            rx,
        )
        .await
        .unwrap_or(Err(InputRejection::Unavailable))
    }

    /// Writes `data` at the cursor, but never inside an open text paste: it waits for the paste's end,
    /// and is refused when the lease ends first. Dropping the future withdraws it.
    pub(crate) async fn insert(
        &self,
        viewer: ViewerId,
        epoch: u32,
        data: Vec<u8>,
    ) -> Result<(), InputRejection> {
        let (reply, rx) = oneshot::channel();
        let insert = Insert {
            viewer,
            epoch,
            data,
            reply,
        };
        self.request(Command::Insert(insert), rx)
            .await
            .unwrap_or(Err(InputRejection::Unavailable))
    }

    /// Core reported a new PTY size, whoever asked for it.
    pub(crate) async fn pty_resized(&self, grid: TerminalGrid) {
        let _ = self.tx.send(Command::PtyResized { grid }).await;
    }

    pub(crate) async fn resize(
        &self,
        viewer: ViewerId,
        epoch: u32,
        seq: u32,
        grid: TerminalGrid,
    ) -> bool {
        let (reply, rx) = oneshot::channel();
        self.request(
            Command::Resize {
                viewer,
                epoch,
                seq,
                grid,
                reply,
            },
            rx,
        )
        .await
        .unwrap_or(false)
    }

    /// Runs a take to completion and returns its result with the requester's `control` record.
    pub(crate) async fn take(&self, take: ControlTake) -> (TakeResult, DownstreamRecord) {
        let (mount_id, take_id) = (take.mount_id, take.take_id);
        let (reply, rx) = oneshot::channel();
        self.request(Command::Take { take, reply }, rx)
            .await
            .unwrap_or_else(|| {
                (
                    TakeResult::Unavailable,
                    unavailable_record(mount_id, take_id, TakeResult::Unavailable),
                )
            })
    }

    pub(crate) async fn is_observed_by_device(&self) -> bool {
        let (reply, rx) = oneshot::channel();
        self.request(Command::IsObservedByDevice { reply }, rx)
            .await
            .unwrap_or(false)
    }

    /// Releases control for a planned restart and reports who held it.
    pub(crate) async fn hand_over(&self) -> Option<HandedOverControl> {
        let (reply, rx) = oneshot::channel();
        self.request(Command::HandOver { reply }, rx)
            .await
            .flatten()
    }

    pub(crate) async fn shutdown(&self) {
        let (reply, rx) = oneshot::channel();
        let _ = self.request(Command::Shutdown { reply }, rx).await;
    }
}

fn unavailable_record(mount_id: u32, take_id: u32, take: TakeResult) -> DownstreamRecord {
    DownstreamRecord::Control {
        mount_id,
        epoch: 0,
        take_id,
        take,
        grid: None,
        owner: ControlOwner::None,
        viewers: Vec::new(),
    }
}

/// First and longest wait before a correction read is repeated.
const CORRECTION_RETRY: Duration = Duration::from_secs(1);
const MAX_CORRECTION_RETRY: Duration = Duration::from_secs(30);

/// A path that is written once no paste is open.
struct Insert {
    viewer: ViewerId,
    epoch: u32,
    data: Vec<u8>,
    reply: oneshot::Sender<Result<(), InputRejection>>,
}

struct PendingTake {
    mount_id: u32,
    take_id: u32,
    reply: oneshot::Sender<(TakeResult, DownstreamRecord)>,
}

/// What the PTY's grid is read for.
enum GridRead {
    /// Answers a granted take.
    Take(PendingTake),
    /// Tells the holder where its PTY is after another viewer's attach disturbed it. A read that
    /// core did not answer is repeated after `retry` for as long as the holder holds control.
    Correction { retry: Duration },
    /// Finds out whether the size core reported is one the holder asked for.
    Size {
        epoch: u32,
        seq: u32,
        retry: Duration,
    },
}

/// The size the active holder's PTY has as far as the holder knows. Core merges and delays the
/// sizes it reports, so a reported size alone does not tell whose resize it was. A read does: core
/// answers it after every resize this daemon sent before.
struct HolderSize {
    /// The epoch of the holder's take.
    epoch: u32,
    /// The holder's last resize since that take.
    seq: u32,
    grid: TerminalGrid,
    reading: bool,
    /// Core reported another size during the read.
    again: bool,
}

/// The PTY's grid as core reported it, for the viewer that held the lease when it was read.
struct GridReport {
    viewer: ViewerId,
    read: GridRead,
    grid: Option<TerminalGrid>,
}

struct ControlActor {
    core: ControlCore<BoxLeaseIo>,
    on_control: Box<dyn Fn(&LastControl) + Send>,
    reported_control: Option<LastControl>,
    runtimes: HashMap<ViewerId, ViewerRuntime>,
    takes: HashMap<TakeToken, (ViewerId, PendingTake)>,
    attach_tx: mpsc::Sender<(TakeToken, Option<BoxLeaseIo>)>,
    grid_tx: mpsc::Sender<GridReport>,
    grid_reads: usize,
    holder_size: Option<HolderSize>,
    /// The latest size core reported for the PTY.
    reported_grid: Option<TerminalGrid>,
    /// In the order they came.
    inserts: Vec<Insert>,
    tasks: TaskTracker,
}

/// The actor's clock: tokio's, so paused-time tests drive Control grace deadlines.
fn now() -> Instant {
    tokio::time::Instant::now().into_std()
}

impl ControlActor {
    async fn run(
        mut self,
        mut rx: mpsc::Receiver<Command>,
        mut attach_rx: mpsc::Receiver<(TakeToken, Option<BoxLeaseIo>)>,
        mut grid_rx: mpsc::Receiver<GridReport>,
        on_idle: Box<dyn FnOnce() + Send>,
    ) {
        loop {
            let deadline = self.core.next_deadline();
            tokio::select! {
                biased;
                Some((token, io)) = attach_rx.recv() => self.finish_take(token, io),
                Some(report) = grid_rx.recv() => self.finish_grid_read(report),
                command = rx.recv() => {
                    let Some(command) = command else { break };
                    let running = self.handle(command);
                    // Before anyone can read it back: the end of a lease can change it too.
                    self.report_control();
                    if !running {
                        break;
                    }
                }
                () = sleep_until(deadline), if deadline.is_some() => {
                    if let Some(broadcast) = self.core.tick(now()) {
                        self.report_control();
                        self.broadcast(broadcast);
                    }
                }
            }
            self.write_inserts();
            if self.core.is_idle() && self.takes.is_empty() && self.grid_reads == 0 {
                on_idle();
                break;
            }
        }
        self.core.shut_down();
    }

    /// Writes the waiting paths, unless their lease ended or a paste is open.
    fn write_inserts(&mut self) {
        for insert in std::mem::take(&mut self.inserts) {
            if insert.reply.is_closed() {
                continue;
            }
            let Insert {
                viewer,
                epoch,
                data,
                ..
            } = &insert;
            let result = match self.core.holds(*viewer, *epoch) {
                Ok(()) if self.core.is_pasting() => {
                    self.inserts.push(insert);
                    continue;
                }
                Ok(()) => self.core.input(*viewer, *epoch, data, false),
                Err(rejection) => Err(rejection),
            };
            let _ = insert.reply.send(result);
        }
    }

    /// Returns `false` when the actor must stop.
    fn handle(&mut self, command: Command) -> bool {
        match command {
            Command::Connect {
                viewer,
                runtime,
                reply,
            } => {
                let id = viewer.id;
                let mount_id = runtime.mount_id;
                self.runtimes.insert(id, runtime);
                let broadcast = self.core.connect(viewer);
                let _ =
                    reply.send(
                        self.core
                            .control_record(id, mount_id, 0, TakeResult::None, None),
                    );
                self.broadcast(broadcast);
            }
            Command::Leave {
                viewer,
                departure,
                reply,
            } => {
                self.runtimes.remove(&viewer);
                let broadcast = self.core.leave(viewer, departure, now());
                self.broadcast(broadcast);
                let _ = reply.send(());
            }
            Command::SetVisibility {
                viewer,
                visible,
                reply,
            } => {
                let broadcast = self.core.set_visibility(viewer, visible);
                self.broadcast(broadcast);
                let _ = reply.send(());
            }
            Command::Snapshot {
                viewer,
                mount_id,
                take_id,
                take,
                reply,
            } => {
                let _ = reply.send(
                    self.core
                        .control_record(viewer, mount_id, take_id, take, None),
                );
            }
            Command::ApplyDisplay {
                viewer,
                display,
                reply,
            } => {
                self.core.apply_display(viewer, &display);
                let _ = reply.send(());
            }
            Command::Holds {
                viewer,
                epoch,
                reply,
            } => {
                let _ = reply.send(self.core.holds(viewer, epoch));
            }
            Command::Input {
                viewer,
                epoch,
                data,
                automatic,
                reply,
            } => {
                let _ = reply.send(self.core.input(viewer, epoch, &data, automatic));
            }
            Command::Insert(insert) => self.inserts.push(insert),
            Command::Resize {
                viewer,
                epoch,
                seq,
                grid,
                reply,
            } => {
                let accepted = self.core.resize(viewer, epoch, grid);
                if accepted
                    && let Some(size) = self.holder_size.as_mut()
                    && size.epoch == epoch
                {
                    size.seq = seq;
                    size.grid = grid;
                }
                let _ = reply.send(accepted);
            }
            Command::PtyResized { grid } => {
                self.reported_grid = Some(grid);
                self.check_holder_size();
            }
            Command::Take { take, reply } => self.begin_take(take, reply),
            Command::IsObservedByDevice { reply } => {
                let _ = reply.send(self.core.is_observed_by_device());
            }
            Command::HandOver { reply } => {
                let _ = reply.send(self.core.hand_over());
            }
            Command::Shutdown { reply } => {
                self.core.shut_down();
                self.report_control();
                let _ = reply.send(());
                return false;
            }
        }
        true
    }

    fn begin_take(
        &mut self,
        take: ControlTake,
        reply: oneshot::Sender<(TakeResult, DownstreamRecord)>,
    ) {
        let ControlTake {
            viewer,
            mount_id,
            take_id,
            grid,
            resume,
            pty,
            display,
            attach,
        } = take;
        let step = self.core.begin_take(TakeRequest {
            viewer,
            grid,
            resume,
            pty,
            display: display.clone(),
        });
        let pending = PendingTake {
            mount_id,
            take_id,
            reply,
        };
        match step {
            TakeStep::Done(outcome) => self.answer_take(viewer, pending, outcome),
            TakeStep::Attach { token, grid } => {
                self.takes.insert(token, (viewer, pending));
                let attach_tx = self.attach_tx.clone();
                self.tasks.spawn(async move {
                    let io = attach.attach(grid, display).await;
                    if let Err(mpsc::error::SendError((_, Some(io)))) =
                        attach_tx.send((token, io)).await
                    {
                        super::core::LeaseIo::close(io);
                    }
                });
            }
        }
    }

    fn finish_take(&mut self, token: TakeToken, io: Option<BoxLeaseIo>) {
        let outcome = self.core.finish_take(token, io);
        let Some((viewer, pending)) = self.takes.remove(&token) else {
            return;
        };
        let disturbed = outcome.disturbed;
        self.answer_take(viewer, pending, outcome);
        if disturbed && let Some(holder) = self.core.active_viewer() {
            self.read_grid(
                holder,
                GridRead::Correction {
                    retry: CORRECTION_RETRY,
                },
                Duration::ZERO,
            );
        }
    }

    /// Answers a refused take at once, and a granted one after core confirmed the PTY's grid.
    fn answer_take(&mut self, viewer: ViewerId, pending: PendingTake, outcome: TakeOutcome) {
        self.report_control();
        if outcome.result == TakeResult::Taken {
            self.read_grid(viewer, GridRead::Take(pending), Duration::ZERO);
        } else {
            self.reply_take(viewer, pending, outcome.result, None);
        }
        if let Some(broadcast) = outcome.broadcast {
            self.broadcast(broadcast);
        }
    }

    fn report_control(&mut self) {
        if let Some(last) = self.core.last_control()
            && self.reported_control.as_ref() != Some(last)
        {
            (self.on_control)(last);
            self.reported_control = Some(last.clone());
        }
    }

    /// Reads the PTY's grid through the lease after `delay`, behind every attach, resize, and close
    /// already sent.
    fn read_grid(&mut self, viewer: ViewerId, read: GridRead, delay: Duration) {
        let grid = self.core.lease_io().map(|io| io.actual_grid());
        let grid_tx = self.grid_tx.clone();
        self.grid_reads += 1;
        self.tasks.spawn(async move {
            if !delay.is_zero() {
                tokio::select! {
                    () = grid_tx.closed() => return,
                    () = tokio::time::sleep(delay) => {}
                }
            }
            let grid = match grid {
                Some(grid) => grid.await,
                None => None,
            };
            let _ = grid_tx.send(GridReport { viewer, read, grid }).await;
        });
    }

    fn finish_grid_read(&mut self, report: GridReport) {
        self.grid_reads -= 1;
        let GridReport { viewer, read, grid } = report;
        match read {
            GridRead::Take(pending) => {
                let outcome = self.core.settle_take(viewer, grid);
                let stated = grid.filter(|_| outcome.result == TakeResult::Taken);
                self.reply_take(viewer, pending, outcome.result, stated);
                if let Some(grid) = stated
                    && self.core.active_viewer() == Some(viewer)
                {
                    self.holder_size = Some(HolderSize {
                        epoch: self.core.epoch(),
                        seq: 0,
                        grid,
                        reading: false,
                        again: false,
                    });
                    self.check_holder_size();
                }
                if let Some(broadcast) = outcome.broadcast {
                    self.broadcast(broadcast);
                }
            }
            GridRead::Correction { retry } => {
                if self.core.active_viewer() != Some(viewer) {
                    return;
                }
                if grid.is_none() {
                    tracing::warn!(
                        retry_ms = retry.as_millis(),
                        "core did not state the size of a terminal that another viewer moved; asking again"
                    );
                    let next = GridRead::Correction {
                        retry: (retry * 2).min(MAX_CORRECTION_RETRY),
                    };
                    self.read_grid(viewer, next, retry);
                } else if let Some(runtime) = self.runtimes.get(&viewer) {
                    if let (Some(size), Some(grid)) = (self.holder_size.as_mut(), grid) {
                        size.grid = grid;
                    }
                    let record = self.core.control_record(
                        viewer,
                        runtime.mount_id,
                        0,
                        TakeResult::None,
                        grid,
                    );
                    runtime.send_control(record);
                }
            }
            GridRead::Size { epoch, seq, retry } => {
                self.finish_size_read(viewer, epoch, seq, retry, grid);
            }
        }
    }

    /// Reads the PTY's size when core reported one that the holder does not know.
    fn check_holder_size(&mut self) {
        let epoch = self.core.epoch();
        let (Some(viewer), Some(size)) = (self.core.active_viewer(), self.holder_size.as_mut())
        else {
            return;
        };
        if size.epoch != epoch {
            return;
        }
        if size.reading {
            size.again = true;
            return;
        }
        if self.reported_grid.is_none_or(|grid| grid == size.grid) {
            return;
        }
        size.reading = true;
        let read = GridRead::Size {
            epoch,
            seq: size.seq,
            retry: CORRECTION_RETRY,
        };
        self.read_grid(viewer, read, Duration::ZERO);
    }

    fn finish_size_read(
        &mut self,
        viewer: ViewerId,
        epoch: u32,
        seq: u32,
        retry: Duration,
        grid: Option<TerminalGrid>,
    ) {
        if self.core.active_viewer() != Some(viewer) || self.core.epoch() != epoch {
            return;
        }
        let Some(size) = self.holder_size.as_mut().filter(|size| size.epoch == epoch) else {
            return;
        };
        let Some(grid) = grid else {
            let read = GridRead::Size {
                epoch,
                seq: size.seq,
                retry: (retry * 2).min(MAX_CORRECTION_RETRY),
            };
            self.read_grid(viewer, read, retry);
            return;
        };
        size.reading = false;
        let again = std::mem::take(&mut size.again);
        if size.seq != seq {
            // The holder resized meanwhile, so the answer is about an older size.
            self.check_holder_size();
            return;
        }
        if grid != size.grid {
            size.grid = grid;
            if let Some(runtime) = self.runtimes.get(&viewer) {
                runtime.send_control(DownstreamRecord::Moved {
                    mount_id: runtime.mount_id,
                    seq,
                    cols: grid.cols,
                    rows: grid.rows,
                });
            }
        }
        if again {
            self.check_holder_size();
        }
    }

    fn reply_take(
        &self,
        viewer: ViewerId,
        pending: PendingTake,
        result: TakeResult,
        grid: Option<TerminalGrid>,
    ) {
        let record =
            self.core
                .control_record(viewer, pending.mount_id, pending.take_id, result, grid);
        let _ = pending.reply.send((result, record));
    }

    fn broadcast(&self, broadcast: Broadcast) {
        for viewer in self.core.viewers() {
            let Some(runtime) = self.runtimes.get(&viewer.id) else {
                continue;
            };
            if broadcast.cancel_uploads {
                runtime.images.lock_unpoisoned().cancel_uploads();
            }
            if broadcast.exclude == Some(viewer.id) {
                continue;
            }
            let record =
                self.core
                    .control_record(viewer.id, runtime.mount_id, 0, TakeResult::None, None);
            runtime.send_control(record);
        }
    }
}

async fn sleep_until(deadline: Option<Instant>) {
    if let Some(deadline) = deadline {
        tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)).await;
    }
}

#[cfg(test)]
#[path = "shell_tests.rs"]
mod tests;
