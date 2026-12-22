//! Single-owner `TerminalControlGroup` actor for one terminal across all connected records
//! channels and mounts (ADR-0016, ADR-0028, ADR-0049, ADR-0082 section 4).
//!
//! All arbitration decisions live in the pure [`ControlState`] state machine; the actor owns the
//! live control writer/drain task, viewer outboxes, and image landing resources.

use std::collections::HashMap;
use std::sync::{Arc, Mutex as StdMutex};

use herdr_client::framing::Grid as CoreGrid;
use herdr_client::session::CoreTerminalWriter;
use herdr_client::types::Display as CoreDisplay;
use sigo_records::records::{
    ControlHolder, DownstreamRecord, InputRejection, TakeResult, TerminalGrid,
};
use sigo_types::sync::MutexExt;
use tokio::sync::{mpsc, oneshot};
use tokio_util::task::TaskTracker;

use crate::control_state::{
    ControlOp, ControlState, ControlViewer, TakeDecision, TakePlan, TakeRequest,
};
use crate::terminal_images::MountImages;
use crate::util::{has_display, merge_display};

/// Live writer and drain task backing the active or suspended control lease.
pub(crate) struct LeaseIo {
    pub(crate) writer: CoreTerminalWriter,
    pub(crate) drain_task: tokio::task::JoinHandle<()>,
    pub(crate) display: CoreDisplay,
}

impl LeaseIo {
    pub(crate) fn new(
        writer: CoreTerminalWriter,
        drain_task: tokio::task::JoinHandle<()>,
        display: CoreDisplay,
    ) -> Self {
        Self {
            writer,
            drain_task,
            display,
        }
    }

    fn close(self) {
        self.drain_task.abort();
        self.writer.close();
    }
}

pub(crate) struct DisconnectOutcome {
    pub(crate) viewers_empty: bool,
}

pub(crate) enum TakePrepareReply {
    Done(TakeDecision),
    Acquire(TakePlan),
}

struct ViewerRuntime {
    mount_id: u32,
    control_tx: mpsc::UnboundedSender<DownstreamRecord>,
    images: Arc<StdMutex<MountImages>>,
}

enum Command {
    Connect {
        viewer: ControlViewer,
        runtime: ViewerRuntime,
        reply: oneshot::Sender<()>,
    },
    Disconnect {
        viewer_id: u64,
        reply: oneshot::Sender<DisconnectOutcome>,
    },
    SetVisibility {
        viewer_id: u64,
        visible: bool,
        reply: oneshot::Sender<bool>,
    },
    Snapshot {
        viewer_id: u64,
        presence_key: String,
        mount_id: u32,
        take_id: u32,
        take: TakeResult,
        reply: oneshot::Sender<DownstreamRecord>,
    },
    Broadcast {
        exclude_viewer_id: Option<u64>,
        cancel_files: bool,
        reply: oneshot::Sender<()>,
    },
    ApplyDisplay {
        viewer_id: u64,
        display: CoreDisplay,
        reply: oneshot::Sender<()>,
    },
    Holds {
        viewer_id: u64,
        epoch: u32,
        reply: oneshot::Sender<Result<(), InputRejection>>,
    },
    SendInput {
        viewer_id: u64,
        epoch: u32,
        data: Vec<u8>,
        automatic: bool,
        reply: oneshot::Sender<Result<(), InputRejection>>,
    },
    Resize {
        viewer_id: u64,
        visible: bool,
        epoch: u32,
        cols: u16,
        rows: u16,
        reply: oneshot::Sender<bool>,
    },
    PrepareTake {
        request: TakeRequest,
        grid: TerminalGrid,
        display: CoreDisplay,
        reply: oneshot::Sender<TakePrepareReply>,
    },
    CommitTake {
        request: TakeRequest,
        plan: TakePlan,
        io: LeaseIo,
        reply: oneshot::Sender<TakeDecision>,
    },
    IsObservedByDevice {
        reply: oneshot::Sender<bool>,
    },
    TakeLeaseForHandoff {
        reply: oneshot::Sender<bool>,
    },
    MarkHadControlBeforeRestart {
        reply: oneshot::Sender<()>,
    },
    IsEmpty {
        reply: oneshot::Sender<bool>,
    },
    Shutdown {
        reply: oneshot::Sender<()>,
    },
}

/// Handle to the single-owner terminal control group actor.
pub(crate) struct TerminalControlGroup {
    tx: mpsc::Sender<Command>,
}

struct ControlActor {
    state: ControlState,
    viewers: HashMap<u64, ViewerRuntime>,
    lease: Option<LeaseIo>,
}

impl TerminalControlGroup {
    pub(crate) fn spawn(tasks: &TaskTracker, had_control_before_restart: bool) -> Self {
        let (tx, rx) = mpsc::channel(64);
        let actor = ControlActor {
            state: ControlState::new(had_control_before_restart),
            viewers: HashMap::new(),
            lease: None,
        };
        tasks.spawn(actor.run(rx));
        Self { tx }
    }

    async fn request<T>(&self, command: Command, rx: oneshot::Receiver<T>) -> Option<T> {
        self.tx.send(command).await.ok()?;
        rx.await.ok()
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub(crate) async fn connect(
        &self,
        viewer_id: u64,
        presence_key: String,
        holder: ControlHolder,
        visible: bool,
        mount_id: u32,
        control_tx: mpsc::UnboundedSender<DownstreamRecord>,
        images: Arc<StdMutex<MountImages>>,
    ) {
        let (reply, rx) = oneshot::channel();
        let command = Command::Connect {
            viewer: ControlViewer {
                viewer_id,
                presence_key,
                holder,
                visible,
            },
            runtime: ViewerRuntime {
                mount_id,
                control_tx,
                images,
            },
            reply,
        };
        let _ = self.request(command, rx).await;
    }

    pub(crate) async fn disconnect(&self, viewer_id: u64) -> DisconnectOutcome {
        let (reply, rx) = oneshot::channel();
        self.request(Command::Disconnect { viewer_id, reply }, rx)
            .await
            .unwrap_or(DisconnectOutcome {
                viewers_empty: true,
            })
    }

    pub(crate) async fn set_visibility(&self, viewer_id: u64, visible: bool) -> bool {
        let (reply, rx) = oneshot::channel();
        self.request(
            Command::SetVisibility {
                viewer_id,
                visible,
                reply,
            },
            rx,
        )
        .await
        .unwrap_or(false)
    }

    pub(crate) async fn control_snapshot_for(
        &self,
        viewer_id: u64,
        presence_key: &str,
        mount_id: u32,
        take_id: u32,
        take: TakeResult,
    ) -> DownstreamRecord {
        let (reply, rx) = oneshot::channel();
        self.request(
            Command::Snapshot {
                viewer_id,
                presence_key: presence_key.to_owned(),
                mount_id,
                take_id,
                take,
                reply,
            },
            rx,
        )
        .await
        .unwrap_or(DownstreamRecord::Control {
            mount_id,
            epoch: 0,
            take_id,
            take,
            owner: sigo_records::records::ControlOwner::None,
            viewers: Vec::new(),
        })
    }

    pub(crate) async fn broadcast_control(
        &self,
        exclude_viewer_id: Option<u64>,
        cancel_files: bool,
    ) {
        let (reply, rx) = oneshot::channel();
        let _ = self
            .request(
                Command::Broadcast {
                    exclude_viewer_id,
                    cancel_files,
                    reply,
                },
                rx,
            )
            .await;
    }

    pub(crate) async fn apply_display_facts(&self, viewer_id: u64, display: &CoreDisplay) {
        if !has_display(display) {
            return;
        }
        let (reply, rx) = oneshot::channel();
        let _ = self
            .request(
                Command::ApplyDisplay {
                    viewer_id,
                    display: display.clone(),
                    reply,
                },
                rx,
            )
            .await;
    }

    pub(crate) async fn holds(&self, viewer_id: u64, epoch: u32) -> Result<(), InputRejection> {
        let (reply, rx) = oneshot::channel();
        self.request(
            Command::Holds {
                viewer_id,
                epoch,
                reply,
            },
            rx,
        )
        .await
        .unwrap_or(Err(InputRejection::Unavailable))
    }

    pub(crate) async fn send_input(
        &self,
        viewer_id: u64,
        epoch: u32,
        data: &[u8],
        automatic: bool,
    ) -> Result<(), InputRejection> {
        let (reply, rx) = oneshot::channel();
        self.request(
            Command::SendInput {
                viewer_id,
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

    pub(crate) async fn resize(
        &self,
        viewer_id: u64,
        visible: bool,
        epoch: u32,
        cols: u16,
        rows: u16,
    ) -> bool {
        let (reply, rx) = oneshot::channel();
        self.request(
            Command::Resize {
                viewer_id,
                visible,
                epoch,
                cols,
                rows,
                reply,
            },
            rx,
        )
        .await
        .unwrap_or(false)
    }

    pub(crate) async fn prepare_take(
        &self,
        request: TakeRequest,
        grid: TerminalGrid,
        display: &CoreDisplay,
    ) -> TakePrepareReply {
        let (reply, rx) = oneshot::channel();
        self.request(
            Command::PrepareTake {
                request,
                grid,
                display: display.clone(),
                reply,
            },
            rx,
        )
        .await
        .unwrap_or(TakePrepareReply::Done(TakeDecision {
            result: TakeResult::Unavailable,
            broadcast_change: false,
        }))
    }

    pub(crate) async fn commit_take(
        &self,
        request: TakeRequest,
        plan: TakePlan,
        io: LeaseIo,
    ) -> TakeDecision {
        let (reply, rx) = oneshot::channel();
        let decision = self
            .request(
                Command::CommitTake {
                    request,
                    plan,
                    io,
                    reply,
                },
                rx,
            )
            .await;
        decision.unwrap_or(TakeDecision {
            result: TakeResult::Unavailable,
            broadcast_change: false,
        })
    }

    pub(crate) async fn is_observed_by_device(&self) -> bool {
        let (reply, rx) = oneshot::channel();
        self.request(Command::IsObservedByDevice { reply }, rx)
            .await
            .unwrap_or(false)
    }

    pub(crate) async fn take_lease_for_handoff(&self) -> bool {
        let (reply, rx) = oneshot::channel();
        self.request(Command::TakeLeaseForHandoff { reply }, rx)
            .await
            .unwrap_or(false)
    }

    pub(crate) async fn mark_had_control_before_restart(&self) {
        let (reply, rx) = oneshot::channel();
        let _ = self
            .request(Command::MarkHadControlBeforeRestart { reply }, rx)
            .await;
    }

    pub(crate) async fn is_empty(&self) -> bool {
        let (reply, rx) = oneshot::channel();
        self.request(Command::IsEmpty { reply }, rx)
            .await
            .unwrap_or(true)
    }

    pub(crate) async fn shutdown(&self) {
        let (reply, rx) = oneshot::channel();
        let _ = self.request(Command::Shutdown { reply }, rx).await;
    }
}

impl ControlActor {
    async fn run(mut self, mut rx: mpsc::Receiver<Command>) {
        while let Some(command) = rx.recv().await {
            match command {
                Command::Connect {
                    viewer,
                    runtime,
                    reply,
                } => {
                    let viewer_id = viewer.viewer_id;
                    self.state.apply(ControlOp::Connect {
                        viewer_id,
                        presence_key: viewer.presence_key.clone(),
                        holder: viewer.holder.clone(),
                        visible: viewer.visible,
                    });
                    self.viewers.insert(viewer_id, runtime);
                    let _ = reply.send(());
                }
                Command::Disconnect { viewer_id, reply } => {
                    let owned_lease = self
                        .state
                        .lease()
                        .is_some_and(|lease| lease.viewer_id == viewer_id);
                    let (released_active, viewers_empty) =
                        match self.state.apply(ControlOp::Disconnect { viewer_id }) {
                            crate::control_state::ControlOutcome::Disconnected {
                                released_active,
                                viewers_empty,
                            } => (released_active, viewers_empty),
                            _ => (false, self.state.viewers().is_empty()),
                        };
                    self.viewers.remove(&viewer_id);
                    if owned_lease && let Some(io) = self.lease.take() {
                        io.close();
                    }
                    if !viewers_empty {
                        self.broadcast(None, released_active);
                    }
                    let _ = reply.send(DisconnectOutcome { viewers_empty });
                }
                Command::SetVisibility {
                    viewer_id,
                    visible,
                    reply,
                } => {
                    let epoch_bumped = match self
                        .state
                        .apply(ControlOp::SetVisibility { viewer_id, visible })
                    {
                        crate::control_state::ControlOutcome::Visibility { epoch_bumped } => {
                            epoch_bumped
                        }
                        _ => false,
                    };
                    let _ = reply.send(epoch_bumped);
                }
                Command::Snapshot {
                    viewer_id,
                    presence_key,
                    mount_id,
                    take_id,
                    take,
                    reply,
                } => {
                    let record = self.state.control_record(
                        viewer_id,
                        &presence_key,
                        mount_id,
                        take_id,
                        take,
                    );
                    let _ = reply.send(record);
                }
                Command::Broadcast {
                    exclude_viewer_id,
                    cancel_files,
                    reply,
                } => {
                    self.broadcast(exclude_viewer_id, cancel_files);
                    let _ = reply.send(());
                }
                Command::ApplyDisplay {
                    viewer_id,
                    display,
                    reply,
                } => {
                    if self
                        .state
                        .lease()
                        .is_some_and(|lease| lease.viewer_id == viewer_id)
                        && let Some(io) = self.lease.as_mut()
                    {
                        merge_display(&mut io.display, &display);
                        let _ = io.writer.send_facts(&io.display);
                    }
                    let _ = reply.send(());
                }
                Command::Holds {
                    viewer_id,
                    epoch,
                    reply,
                } => {
                    let _ = reply.send(self.state.holds(viewer_id, epoch));
                }
                Command::SendInput {
                    viewer_id,
                    epoch,
                    data,
                    automatic,
                    reply,
                } => {
                    let result = match self.state.holds(viewer_id, epoch) {
                        Err(reason) => Err(reason),
                        Ok(()) => match self.lease.as_ref() {
                            Some(io) => {
                                let written = if automatic {
                                    io.writer.send_automatic_input(&data)
                                } else {
                                    io.writer.send_input(&data)
                                };
                                written.map_err(|_| InputRejection::Unavailable)
                            }
                            None => Err(InputRejection::NotHeld),
                        },
                    };
                    let _ = reply.send(result);
                }
                Command::Resize {
                    viewer_id,
                    visible,
                    epoch,
                    cols,
                    rows,
                    reply,
                } => {
                    let accepted = if self.state.accepts_resize(viewer_id, visible, epoch) {
                        self.lease.as_ref().is_some_and(|io| {
                            io.writer.send_resize(CoreGrid { cols, rows }).is_ok()
                        })
                    } else {
                        false
                    };
                    let _ = reply.send(accepted);
                }
                Command::PrepareTake {
                    request,
                    grid,
                    display,
                    reply,
                } => {
                    let reply_value = self.prepare_take(&request, grid, &display);
                    let _ = reply.send(reply_value);
                }
                Command::CommitTake {
                    request,
                    plan,
                    io,
                    reply,
                } => {
                    let decision = self.state.commit_acquire(&request, plan);
                    if decision.result != TakeResult::Taken {
                        io.close();
                        let _ = reply.send(decision);
                        continue;
                    }
                    if has_display(&io.display) {
                        let _ = io.writer.send_facts(&io.display);
                    }
                    if let Some(old) = self.lease.replace(io) {
                        old.close();
                    }
                    let _ = reply.send(decision);
                }
                Command::IsObservedByDevice { reply } => {
                    let _ = reply.send(self.state.is_observed_by_device());
                }
                Command::TakeLeaseForHandoff { reply } => {
                    let had = self.state.take_lease_for_handoff();
                    if let Some(io) = self.lease.take() {
                        io.close();
                    }
                    let _ = reply.send(had);
                }
                Command::MarkHadControlBeforeRestart { reply } => {
                    self.state.mark_had_control_before_restart();
                    let _ = reply.send(());
                }
                Command::IsEmpty { reply } => {
                    let _ = reply.send(self.state.viewers().is_empty());
                }
                Command::Shutdown { reply } => {
                    self.state.lease_io_failed(false);
                    if let Some(io) = self.lease.take() {
                        io.close();
                    }
                    let _ = reply.send(());
                    break;
                }
            }
        }
        self.state.lease_io_failed(false);
        if let Some(io) = self.lease.take() {
            io.close();
        }
    }

    fn prepare_take(
        &mut self,
        request: &TakeRequest,
        grid: TerminalGrid,
        display: &CoreDisplay,
    ) -> TakePrepareReply {
        let plan = self.state.take_plan(request);
        match plan {
            TakePlan::Conflict => TakePrepareReply::Done(TakeDecision {
                result: TakeResult::Conflict,
                broadcast_change: false,
            }),
            TakePlan::ReuseHidden => {
                let resize_ok = self.lease.as_ref().is_some_and(|io| {
                    io.writer
                        .send_resize(CoreGrid {
                            cols: grid.cols,
                            rows: grid.rows,
                        })
                        .is_ok()
                });
                if !resize_ok {
                    self.state.lease_io_failed(false);
                    if let Some(io) = self.lease.take() {
                        io.close();
                    }
                    return TakePrepareReply::Done(TakeDecision {
                        result: TakeResult::Unavailable,
                        broadcast_change: false,
                    });
                }
                if let Some(io) = self.lease.as_mut() {
                    merge_display(&mut io.display, display);
                    if has_display(&io.display) {
                        let _ = io.writer.send_facts(&io.display);
                    }
                }
                TakePrepareReply::Done(self.state.commit_reuse(request, plan))
            }
            TakePlan::ReuseVisible => {
                let resize_ok = self.lease.as_ref().is_some_and(|io| {
                    io.writer
                        .send_resize(CoreGrid {
                            cols: grid.cols,
                            rows: grid.rows,
                        })
                        .is_ok()
                });
                if !resize_ok {
                    self.state.lease_io_failed(true);
                    if let Some(io) = self.lease.take() {
                        io.close();
                    }
                    self.broadcast(Some(request.viewer_id), true);
                    return TakePrepareReply::Done(TakeDecision {
                        result: TakeResult::Unavailable,
                        broadcast_change: false,
                    });
                }
                if let Some(io) = self.lease.as_mut() {
                    merge_display(&mut io.display, display);
                    if has_display(&io.display) {
                        let _ = io.writer.send_facts(&io.display);
                    }
                }
                TakePrepareReply::Done(self.state.commit_reuse(request, plan))
            }
            TakePlan::AcquireHidden | TakePlan::AcquireVisible => TakePrepareReply::Acquire(plan),
        }
    }

    fn broadcast(&self, exclude_viewer_id: Option<u64>, cancel_files: bool) {
        let mut targets = Vec::with_capacity(self.state.viewers().len());
        let mut images = Vec::new();
        for viewer in self.state.viewers() {
            let Some(runtime) = self.viewers.get(&viewer.viewer_id) else {
                continue;
            };
            if cancel_files {
                images.push(Arc::clone(&runtime.images));
            }
            if exclude_viewer_id == Some(viewer.viewer_id) {
                continue;
            }
            let record = self.state.control_record(
                viewer.viewer_id,
                &viewer.presence_key,
                runtime.mount_id,
                0,
                TakeResult::None,
            );
            targets.push((runtime.control_tx.clone(), record));
        }
        for images in images {
            images.lock_unpoisoned().cancel_files();
        }
        for (tx, record) in targets {
            let _ = tx.send(record);
        }
    }
}
