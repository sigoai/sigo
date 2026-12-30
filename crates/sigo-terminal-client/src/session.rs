//! Multiplexed `TerminalService/Records` session manager with dual-lane priority support
//! (`Interactive` for focused pane, `Background` for unfocused panes per ADR-0087 Gate 7) and
//! structured concurrency (`SessionTasks`, zero detached `tokio::spawn`).

use sigo_types::id::{EnvironmentId, PaneId};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_environment_client::{EnvironmentClient, RecordsStreamPort, TerminalStreamPriority};
use sigo_records::records::{
    DownstreamRecord, RecordDecoder, TERMINAL_RECORDS_VERSION, UnmountReason, UpstreamRecord,
    encode_upstream,
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc, oneshot, watch};
use tokio_util::sync::{CancellationToken, DropGuard};
use tracing::Instrument;

use crate::pane::TerminalPane;
use crate::presence::{SessionPresenceTracker, map_control_holders};
use crate::recovery::{self, Request, Signals};
use crate::tasks::SessionTasks;
use crate::types::{TerminalClientError, TerminalPaneConfig};

const HELLO_TIMEOUT: Duration = Duration::from_secs(5);
/// How long a new session waits for a connection that is just coming back.
const CONNECTION_WAIT: Duration = Duration::from_secs(5);

const LANE_CAPACITY: usize = 1024;
// Keep a large upload together so a file larger than the record queue still fits.
// A separate permit limits how many upload payloads a slow lane can retain.
const UPLOAD_CAPACITY: usize = 4;

enum LaneMessage {
    Record(UpstreamRecord),
    Upload(Vec<UpstreamRecord>, OwnedSemaphorePermit),
}

#[derive(Clone)]
pub(crate) struct LaneSender {
    records: mpsc::Sender<LaneMessage>,
    uploads: Arc<Semaphore>,
    cancel: CancellationToken,
}

impl LaneSender {
    pub(crate) fn is_closed(&self) -> bool {
        self.cancel.is_cancelled() || self.records.is_closed()
    }

    // Pane callbacks hold the machine lock. Never block it or skip one record
    // and continue with the next. End this lane and let recovery remount it.
    pub(crate) fn send(&self, record: UpstreamRecord) -> Result<(), TerminalClientError> {
        self.enqueue(LaneMessage::Record(record))
    }

    pub(crate) fn send_upload(
        &self,
        records: Vec<UpstreamRecord>,
    ) -> Result<(), TerminalClientError> {
        let permit = Arc::clone(&self.uploads).try_acquire_owned().map_err(|_| {
            TerminalClientError::InvalidPayload(
                "Too many uploads. Wait for an upload to finish and try again.".into(),
            )
        })?;
        self.enqueue(LaneMessage::Upload(records, permit))
    }

    fn enqueue(&self, message: LaneMessage) -> Result<(), TerminalClientError> {
        if !self.is_closed() && self.records.try_send(message).is_ok() {
            return Ok(());
        }
        self.cancel.cancel();
        Err(TerminalClientError::StreamClosed)
    }
}

struct StreamLane {
    tx: LaneSender,
    stream: Arc<dyn RecordsStreamPort>,
    cancel: CancellationToken,
}

impl Drop for StreamLane {
    fn drop(&mut self) {
        self.cancel.cancel();
        self.stream.close();
    }
}

struct ActiveLanes {
    interactive: StreamLane,
    background: Option<StreamLane>,
}

pub(crate) struct SessionInner {
    lanes: Mutex<ActiveLanes>,
    mounts_by_id: Arc<Mutex<HashMap<u32, Arc<TerminalPane>>>>,
    panes_by_name: Mutex<HashMap<PaneId, Arc<TerminalPane>>>,
    pane_priorities: Mutex<HashMap<PaneId, TerminalStreamPriority>>,
    presence: Arc<SessionPresenceTracker>,
    next_mount_id: AtomicU32,
    /// Whether anybody wants the streams. A closed window does not.
    streams_wanted: watch::Sender<bool>,
    recovery: mpsc::Sender<Request>,
    /// Ends the recovery task with the session.
    _recovery_stop: DropGuard,
    tasks: SessionTasks,
}

/// Manages mounted [`TerminalPane`] instances over one Environment's terminal records streams.
#[derive(Clone)]
pub struct TerminalSession {
    inner: Arc<SessionInner>,
}

impl TerminalSession {
    /// Opens interactive and background `TerminalRecords` streams on `env` and waits for
    /// `DownstreamRecord::Hello` on both lanes. From then on the session follows the connection
    /// generations of `env`: it brings its streams back by itself.
    pub async fn connect(env: &EnvironmentClient) -> Result<Self, TerminalClientError> {
        env.wait_connected(CONNECTION_WAIT).await?;
        let interactive = env
            .open_terminal_records_stream(TerminalStreamPriority::Interactive)
            .await?;
        let background = env
            .open_terminal_records_stream(TerminalStreamPriority::Background)
            .await?;
        let (session, signals) = Self::open(interactive, Some(background))
            .instrument(streams_span(env))
            .await?;
        session.inner.tasks.spawn(recovery::follow(
            Arc::downgrade(&session.inner),
            env.clone(),
            signals,
        ));
        Ok(session)
    }

    /// Creates a `TerminalSession` over injected [`RecordsStreamPort`] stream(s) (S2 fake-port seam).
    /// It has no connection to follow, so only [`Self::reattach_streams`] replaces its streams.
    pub async fn from_streams(
        interactive: Box<dyn RecordsStreamPort>,
        background: Option<Box<dyn RecordsStreamPort>>,
    ) -> Result<Self, TerminalClientError> {
        let (session, _) = Self::open(interactive, background).await?;
        Ok(session)
    }

    async fn open(
        interactive: Box<dyn RecordsStreamPort>,
        background: Option<Box<dyn RecordsStreamPort>>,
    ) -> Result<(Self, Signals), TerminalClientError> {
        let mounts_by_id: Arc<Mutex<HashMap<u32, Arc<TerminalPane>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let presence = Arc::new(SessionPresenceTracker::new());
        let tasks = SessionTasks::on_current_runtime();

        let interactive_lane = spawn_lane(
            Arc::from(interactive),
            "interactive",
            Arc::clone(&mounts_by_id),
            Arc::clone(&presence),
            &tasks,
            tasks.child_token(),
        )
        .await?;

        let background_lane = match background {
            Some(stream) => Some(
                spawn_lane(
                    Arc::from(stream),
                    "background",
                    Arc::clone(&mounts_by_id),
                    Arc::clone(&presence),
                    &tasks,
                    tasks.child_token(),
                )
                .await?,
            ),
            None => None,
        };

        let (recovery, requests) = mpsc::channel(recovery::REQUEST_CAPACITY);
        let (streams_wanted, wanted) = watch::channel(true);
        let stop = tasks.child_token();
        let session = Self {
            inner: Arc::new(SessionInner {
                lanes: Mutex::new(ActiveLanes {
                    interactive: interactive_lane,
                    background: background_lane,
                }),
                mounts_by_id,
                panes_by_name: Mutex::new(HashMap::new()),
                pane_priorities: Mutex::new(HashMap::new()),
                presence,
                next_mount_id: AtomicU32::new(1),
                streams_wanted,
                recovery,
                _recovery_stop: stop.clone().drop_guard(),
                tasks,
            }),
        };
        let signals = Signals {
            requests,
            wanted,
            stop,
        };
        Ok((session, signals))
    }

    /// Wants working streams, also after [`Self::close_streams`], and returns when every pane has
    /// them. Opens nothing when nothing is missing. Requests share a recovery that already runs.
    ///
    /// An error is only about this moment: the session goes on trying, with growing pauses and on
    /// the next connection generation.
    pub async fn recover(&self) -> Result<(), Arc<TerminalClientError>> {
        self.request_streams(false).await
    }

    /// As [`Self::recover`], but also mounts again on new streams when none has ended: the core
    /// came back, or the user asked for a retry.
    pub async fn remount(&self) -> Result<(), Arc<TerminalClientError>> {
        self.request_streams(true).await
    }

    async fn request_streams(&self, even_if_open: bool) -> Result<(), Arc<TerminalClientError>> {
        self.inner
            .streams_wanted
            .send_if_modified(|wanted| !std::mem::replace(wanted, true));
        let (answer, answered) = oneshot::channel();
        let request = Request {
            even_if_open,
            answer,
        };
        // The recovery task drops the request when the session or its connection client ends.
        let _ = self.inner.recovery.send(request).await;
        answered
            .await
            .unwrap_or_else(|_| Err(Arc::new(TerminalClientError::StreamClosed)))
    }

    /// Replaces the underlying stream lanes in place and re-mounts every surviving pane with
    /// its saved [`sigo_records::records::TerminalResumeCursor`] (S2 fake-port seam).
    pub async fn reattach_streams(
        &self,
        interactive: Box<dyn RecordsStreamPort>,
        background: Option<Box<dyn RecordsStreamPort>>,
    ) -> Result<(), TerminalClientError> {
        self.inner.streams_wanted.send_replace(true);
        self.inner.replace_streams(interactive, background).await
    }

    /// Gates or ungates input across all mounted panes (DP-001, DP-024).
    pub fn set_all_input_gated(&self, gated: bool) {
        for pane in self.panes() {
            pane.set_input_gated(gated);
        }
    }

    /// Mounts a terminal pane on the chosen priority lane and returns its [`TerminalPane`] handle.
    pub fn mount_pane(
        &self,
        config: TerminalPaneConfig,
        priority: TerminalStreamPriority,
    ) -> Result<Arc<TerminalPane>, TerminalClientError> {
        if self.inner.tasks.is_cancelled() || !*self.inner.streams_wanted.borrow() {
            return Err(TerminalClientError::StreamClosed);
        }
        let mut by_name = self
            .inner
            .panes_by_name
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if by_name.contains_key(&config.pane_id) {
            return Err(TerminalClientError::DuplicatePane(config.pane_id));
        }
        let mount_id = self.inner.next_mount_id.fetch_add(1, Ordering::Relaxed);
        let tx = {
            let lanes = self
                .inner
                .lanes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            match priority {
                TerminalStreamPriority::Interactive => lanes.interactive.tx.clone(),
                TerminalStreamPriority::Background => lanes
                    .background
                    .as_ref()
                    .map_or_else(|| lanes.interactive.tx.clone(), |b| b.tx.clone()),
            }
        };

        let pane = Arc::new(TerminalPane::new(
            mount_id,
            &config,
            tx,
            self.inner.tasks.clone(),
        )?);
        self.inner
            .mounts_by_id
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(mount_id, Arc::clone(&pane));
        self.inner
            .pane_priorities
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(config.pane_id.clone(), priority);
        by_name.insert(config.pane_id, Arc::clone(&pane));
        Ok(pane)
    }

    /// Looks up a mounted pane by its UI pane id.
    #[must_use]
    pub fn pane(&self, pane_id: &PaneId) -> Option<Arc<TerminalPane>> {
        self.inner
            .panes_by_name
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(pane_id)
            .cloned()
    }

    /// Returns all currently mounted panes.
    #[must_use]
    pub fn panes(&self) -> Vec<Arc<TerminalPane>> {
        self.inner
            .panes_by_name
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .values()
            .cloned()
            .collect()
    }

    /// Applies updated font family & size immediately to every mounted pane (`NT-08`, `DP-080`).
    pub fn set_font_all(&self, settings: &crate::types::TerminalFontSettings) {
        for pane in self.panes() {
            pane.set_font(settings.clone());
        }
    }

    /// Applies updated macOS Option-as-Alt mode immediately to every mounted pane (`DP-102`).
    pub fn set_option_as_alt_all(&self, mode: sigo_vt::OptionAsAlt) {
        for pane in self.panes() {
            pane.set_option_as_alt(mode);
        }
    }

    /// Unmounts `pane_id`, sending `UpstreamRecord::Unmount` and detaching it from the session.
    pub fn unmount_pane(&self, pane_id: &PaneId) -> Result<(), TerminalClientError> {
        let pane = self
            .inner
            .panes_by_name
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(pane_id)
            .ok_or_else(|| TerminalClientError::PaneNotFound(pane_id.to_owned()))?;
        self.inner
            .mounts_by_id
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&pane.mount_id());
        self.inner
            .pane_priorities
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(pane_id);
        self.inner.presence.remove_pane(pane_id);
        pane.send_unmount();
        Ok(())
    }

    /// Releases every mounted pane on leaving the terminal view (`DP-075`), sending
    /// `UpstreamRecord::Unmount` for each mount and clearing session viewer presence immediately.
    pub fn release_all_mounts(&self) -> usize {
        let panes: Vec<Arc<TerminalPane>> = {
            let mut by_name = self
                .inner
                .panes_by_name
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let list: Vec<_> = by_name.drain().map(|(_, p)| p).collect();
            self.inner
                .mounts_by_id
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clear();
            self.inner
                .pane_priorities
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clear();
            list
        };
        self.inner.presence.clear();
        let count = panes.len();
        for pane in panes {
            pane.leave_view();
        }
        count
    }

    /// Returns the aggregated canonical observer presence label across active panes (decision 0063).
    #[must_use]
    pub fn active_viewers_label(&self) -> Option<String> {
        self.inner.presence.label()
    }

    /// Returns the aggregated canonical observer presence label for a specific subset of panes.
    #[must_use]
    pub fn viewers_label_for_panes(&self, pane_ids: &[&PaneId]) -> Option<String> {
        self.inner.presence.label_for_panes(pane_ids)
    }

    /// Releases the active streams for window close while keeping mounted [`TerminalPane`]
    /// state, VT buffers, and resume cursors intact for a later [`Self::recover`].
    pub fn close_streams(&self) {
        self.inner.streams_wanted.send_replace(false);
        let lanes = self
            .inner
            .lanes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        lanes.interactive.cancel.cancel();
        lanes.interactive.stream.close();
        if let Some(bg) = &lanes.background {
            bg.cancel.cancel();
            bg.stream.close();
        }
    }

    /// Gracefully closes all streams and joins tracked reader/writer tasks.
    pub async fn shutdown(&self) {
        self.inner.streams_wanted.send_replace(false);
        self.inner.tasks.cancel();
        let panes: Vec<Arc<TerminalPane>> = {
            let mut by_name = self
                .inner
                .panes_by_name
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let list: Vec<_> = by_name.drain().map(|(_, p)| p).collect();
            self.inner
                .mounts_by_id
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clear();
            self.inner
                .pane_priorities
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clear();
            list
        };
        for pane in panes {
            pane.on_stream_reset();
        }
        self.inner.presence.clear();
        {
            let lanes = self
                .inner
                .lanes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            lanes.interactive.cancel.cancel();
            lanes.interactive.stream.close();
            if let Some(bg) = &lanes.background {
                bg.cancel.cancel();
                bg.stream.close();
            }
        }
        self.inner.tasks.join().await;
    }
}

impl SessionInner {
    /// Swaps in new lanes and mounts every pane on the lane it was on, from its saved cursor.
    pub(crate) async fn replace_streams(
        &self,
        interactive: Box<dyn RecordsStreamPort>,
        background: Option<Box<dyn RecordsStreamPort>>,
    ) -> Result<(), TerminalClientError> {
        if self.tasks.is_cancelled() {
            return Err(TerminalClientError::StreamClosed);
        }
        let new_interactive = spawn_lane(
            Arc::from(interactive),
            "interactive",
            Arc::clone(&self.mounts_by_id),
            Arc::clone(&self.presence),
            &self.tasks,
            self.tasks.child_token(),
        )
        .await?;
        let new_background = match background {
            Some(stream) => Some(
                spawn_lane(
                    Arc::from(stream),
                    "background",
                    Arc::clone(&self.mounts_by_id),
                    Arc::clone(&self.presence),
                    &self.tasks,
                    self.tasks.child_token(),
                )
                .await?,
            ),
            None => None,
        };

        let interactive_tx = new_interactive.tx.clone();
        let background_tx = new_background
            .as_ref()
            .map_or_else(|| interactive_tx.clone(), |b| b.tx.clone());

        // Keep mounts and unmounts ordered with the lane swap and remounts.
        let by_name = self
            .panes_by_name
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if self.tasks.is_cancelled() {
            return Err(TerminalClientError::StreamClosed);
        }
        let old_lanes = {
            let mut lanes = self
                .lanes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            // `close_streams` came first, so these streams are not wanted any more.
            if !*self.streams_wanted.borrow() {
                return Err(TerminalClientError::StreamClosed);
            }
            std::mem::replace(
                &mut *lanes,
                ActiveLanes {
                    interactive: new_interactive,
                    background: new_background,
                },
            )
        };
        old_lanes.interactive.cancel.cancel();
        old_lanes.interactive.stream.close();
        if let Some(bg) = old_lanes.background {
            bg.cancel.cancel();
            bg.stream.close();
        }

        let priorities = self
            .pane_priorities
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for (id, pane) in by_name.iter() {
            let tx = match priorities.get(id) {
                Some(TerminalStreamPriority::Background) => background_tx.clone(),
                _ => interactive_tx.clone(),
            };
            pane.reattach_and_remount(tx);
        }
        Ok(())
    }

    /// Resolves when a lane has ended.
    pub(crate) fn lane_end(&self) -> impl Future<Output = ()> + Send + 'static {
        let (interactive, background) = {
            let lanes = self
                .lanes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let background = lanes.background.as_ref().map(|lane| lane.cancel.clone());
            (lanes.interactive.cancel.clone(), background)
        };
        async move {
            match background {
                Some(background) => tokio::select! {
                    () = interactive.cancelled() => {}
                    () = background.cancelled() => {}
                },
                None => interactive.cancelled().await,
            }
        }
    }

    /// Reports whether a records lane ended while the session still owns its panes.
    pub(crate) fn lane_ended(&self) -> bool {
        let lanes = self
            .lanes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        lanes.interactive.cancel.is_cancelled()
            || lanes
                .background
                .as_ref()
                .is_some_and(|lane| lane.cancel.is_cancelled())
    }

    /// Reports whether the Host gave up a pane for a reason that can pass, such as a core that was
    /// not there yet.
    pub(crate) fn pane_waits_for_host(&self) -> bool {
        self.panes_by_name
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .values()
            .any(|pane| {
                matches!(
                    pane.view_model().unmounted_reason,
                    Some(UnmountReason::CoreUnavailable | UnmountReason::TerminalUnavailable)
                )
            })
    }
}

/// Ties the lanes opened within it to the connection generation that carries them.
pub(crate) fn streams_span(env: &EnvironmentClient) -> tracing::Span {
    let snapshot = env.snapshot();
    tracing::info_span!(
        "terminal_streams",
        environment_id = snapshot
            .environment_id
            .as_ref()
            .map_or("", EnvironmentId::as_str),
        generation = snapshot.generation
    )
}

async fn spawn_lane(
    stream: Arc<dyn RecordsStreamPort>,
    label: &'static str,
    mounts_by_id: Arc<Mutex<HashMap<u32, Arc<TerminalPane>>>>,
    presence: Arc<SessionPresenceTracker>,
    tasks: &SessionTasks,
    cancel: CancellationToken,
) -> Result<StreamLane, TerminalClientError> {
    let cancel_on_failure = cancel.clone().drop_guard();
    let span = tracing::info_span!("terminal_lane", lane = label);
    let (records, mut rx) = mpsc::channel(LANE_CAPACITY);
    let tx = LaneSender {
        records,
        uploads: Arc::new(Semaphore::new(UPLOAD_CAPACITY)),
        cancel: cancel.clone(),
    };
    let (hello_tx, hello_rx) = oneshot::channel::<Result<(), TerminalClientError>>();

    let reader_stream = Arc::clone(&stream);
    let reader_mounts = Arc::clone(&mounts_by_id);
    let reader_shutdown = cancel.clone();

    tasks.spawn(
        async move {
            let _cancel_on_exit = reader_shutdown.clone().drop_guard();
            let mut decoder = RecordDecoder::downstream();
            let mut hello_tx = Some(hello_tx);
            'stream: loop {
                let raw = tokio::select! {
                    () = reader_shutdown.cancelled() => {
                        tracing::debug!(reason = "closed by this client", "terminal lane ended");
                        break;
                    }
                    chunk = reader_stream.recv() => match chunk {
                        Ok(Some(bytes)) => bytes,
                        Ok(None) => {
                            tracing::debug!(reason = "stream closed", "terminal lane ended");
                            break;
                        }
                        Err(err) => {
                            tracing::debug!(reason = %err, "terminal lane ended");
                            if let Some(hello_tx) = hello_tx.take() {
                                let _ = hello_tx.send(Err(err.into()));
                            }
                            break;
                        }
                    }
                };
                let records = match decoder.push(&raw) {
                    Ok(recs) => recs,
                    Err(err) => {
                        tracing::warn!(reason = %err, "terminal lane ended");
                        break;
                    }
                };
                for record in records {
                    match record {
                        DownstreamRecord::Hello {
                            version,
                            max_record_bytes,
                        } => {
                            tracing::debug!(
                                version,
                                max_record_bytes,
                                "terminal records hello received"
                            );
                            let supported = version == TERMINAL_RECORDS_VERSION;
                            if let Some(hello_tx) = hello_tx.take() {
                                let _ = hello_tx.send(if supported {
                                    Ok(())
                                } else {
                                    Err(TerminalClientError::RecordsRevision {
                                        daemon: version,
                                        client: TERMINAL_RECORDS_VERSION,
                                    })
                                });
                            }
                            if !supported {
                                break 'stream;
                            }
                        }
                        DownstreamRecord::Mounted { mount_id } => {
                            if let Some(pane) = lookup_mount(&reader_mounts, mount_id) {
                                pane.on_mounted();
                            }
                        }
                        DownstreamRecord::Control {
                            mount_id,
                            epoch,
                            take_id,
                            take,
                            grid,
                            owner,
                            viewers,
                        } => {
                            if let Some(pane) = lookup_mount(&reader_mounts, mount_id) {
                                presence.update_pane(pane.pane_id(), map_control_holders(&viewers));
                                pane.on_control(epoch, take_id, take, grid, owner, &viewers);
                            }
                        }
                        DownstreamRecord::Output { mount_id, data } => {
                            if let Some(pane) = lookup_mount(&reader_mounts, mount_id) {
                                pane.on_output(&data);
                            }
                        }
                        DownstreamRecord::Unmounted { mount_id, reason } => {
                            if let Some(pane) = lookup_mount(&reader_mounts, mount_id) {
                                presence.remove_pane(pane.pane_id());
                                pane.on_unmounted(reason);
                            }
                        }
                        DownstreamRecord::End { reason } => {
                            tracing::debug!(?reason, "terminal lane ended by the Host daemon");
                            break;
                        }
                        DownstreamRecord::ResumeStarted {
                            mount_id,
                            cursor,
                            snapshot,
                        } => {
                            if let Some(pane) = lookup_mount(&reader_mounts, mount_id) {
                                pane.on_resume_started(cursor, snapshot);
                            }
                        }
                        DownstreamRecord::Paste {
                            mount_id,
                            paste_id,
                            result,
                        } => {
                            if let Some(pane) = lookup_mount(&reader_mounts, mount_id) {
                                pane.on_paste_result(paste_id, result);
                            }
                        }
                        DownstreamRecord::FileUploaded {
                            mount_id,
                            paste_id,
                            status,
                        } => {
                            if let Some(pane) = lookup_mount(&reader_mounts, mount_id) {
                                pane.on_file_uploaded(paste_id, status);
                            }
                        }
                        DownstreamRecord::Moved {
                            mount_id,
                            seq,
                            cols,
                            rows,
                        } => {
                            if let Some(pane) = lookup_mount(&reader_mounts, mount_id) {
                                pane.on_pty_moved(
                                    seq,
                                    sigo_terminal_machine::GridSize::new(cols, rows),
                                );
                            }
                        }
                        DownstreamRecord::Size {
                            mount_id,
                            cols,
                            rows,
                        } => {
                            if let Some(pane) = lookup_mount(&reader_mounts, mount_id) {
                                pane.on_pty_size(sigo_terminal_machine::GridSize::new(cols, rows));
                            }
                        }
                        DownstreamRecord::InputReceipt { .. } => {}
                    }
                }
            }
        }
        .instrument(span.clone()),
    );

    // The reader drops the sender when the stream closes before `Hello`.
    tokio::time::timeout(HELLO_TIMEOUT, hello_rx)
        .await
        .map_err(|_| TerminalClientError::HelloTimeout)?
        .unwrap_or(Err(TerminalClientError::StreamClosed))?;

    let writer_stream = Arc::clone(&stream);
    let writer_shutdown = cancel.clone();
    tasks.spawn(async move {
        let _cancel_on_exit = writer_shutdown.clone().drop_guard();
        'writer: loop {
            let message = tokio::select! {
                biased;
                () = writer_shutdown.cancelled() => break,
                next = rx.recv() => match next {
                    Some(message) => message,
                    None => break,
                }
            };
            let records = match &message {
                LaneMessage::Record(record) => std::slice::from_ref(record),
                LaneMessage::Upload(records, _permit) => records.as_slice(),
            };
            for record in records {
                let bytes = match encode_upstream(record) {
                    Ok(bytes) => bytes,
                    Err(err) => {
                        tracing::warn!(error = %err, "failed to encode upstream terminal record");
                        continue;
                    }
                };
                let sent = tokio::select! {
                    biased;
                    () = writer_shutdown.cancelled() => break 'writer,
                    result = writer_stream.send(bytes) => result,
                };
                if let Err(err) = sent {
                    tracing::debug!(error = %err, "terminal records send ended");
                    break 'writer;
                }
            }
        }
    }.instrument(span));

    let _ = cancel_on_failure.disarm();
    Ok(StreamLane { tx, stream, cancel })
}

fn lookup_mount(
    mounts: &Arc<Mutex<HashMap<u32, Arc<TerminalPane>>>>,
    mount_id: u32,
) -> Option<Arc<TerminalPane>> {
    mounts
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .get(&mount_id)
        .cloned()
}

#[cfg(test)]
mod tests {
    use sigo_types::id::{CoreId, TerminalId};
    use std::sync::atomic::AtomicUsize;

    use sigo_environment_client::EnvironmentClientError;
    use sigo_records::records::{
        ControlOwner, DownstreamRecord, RecordDecoder, TakeResult, TerminalGrid, encode_downstream,
    };
    use sigo_vt::{KeyAction, KeyInput, KeyMods, OptionAsAlt, keys};
    use tokio::sync::Mutex as AsyncMutex;

    use super::*;
    use crate::types::{TerminalAddress, WakeSink};
    use sigo_types::BoxFuture;

    struct FakeStream {
        upstream_tx: mpsc::UnboundedSender<Vec<u8>>,
        downstream_rx: AsyncMutex<mpsc::UnboundedReceiver<Vec<u8>>>,
    }

    impl RecordsStreamPort for FakeStream {
        fn send(&self, bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
            let ok = self.upstream_tx.send(bytes).is_ok();
            Box::pin(async move {
                if ok {
                    Ok(())
                } else {
                    Err(EnvironmentClientError::Closed)
                }
            })
        }

        fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
            Box::pin(async move { Ok(self.downstream_rx.lock().await.recv().await) })
        }

        fn close(&self) {}
    }

    struct CountingWake(AtomicUsize);

    impl WakeSink for CountingWake {
        fn wake(&self) {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }

    async fn read_upstream_record(
        rx: &mut mpsc::UnboundedReceiver<Vec<u8>>,
        decoder: &mut RecordDecoder<UpstreamRecord>,
    ) -> UpstreamRecord {
        loop {
            let chunk = tokio::time::timeout(Duration::from_secs(2), rx.recv())
                .await
                .unwrap()
                .unwrap();
            let recs = decoder.push(&chunk).unwrap();
            if let Some(first) = recs.into_iter().next() {
                return first;
            }
        }
    }

    #[tokio::test]
    async fn large_upload_keeps_its_order_and_backpressures_only_more_uploads() {
        let (upstream_tx, mut upstream_rx) = mpsc::unbounded_channel();
        let (downstream_tx, downstream_rx) = mpsc::unbounded_channel();
        downstream_tx
            .send(
                encode_downstream(&DownstreamRecord::Hello {
                    version: TERMINAL_RECORDS_VERSION,
                    max_record_bytes: 65_536,
                })
                .unwrap(),
            )
            .unwrap();
        let stream = Arc::new(FakeStream {
            upstream_tx,
            downstream_rx: AsyncMutex::new(downstream_rx),
        });
        let tasks = SessionTasks::on_current_runtime();
        let cancel = CancellationToken::new();
        let lane = spawn_lane(
            stream,
            "interactive",
            Arc::default(),
            Arc::default(),
            &tasks,
            cancel.clone(),
        )
        .await
        .unwrap();
        let records = crate::file_drop::build_file_upload_records(
            1,
            1,
            1,
            "large.txt",
            &vec![0; (LANE_CAPACITY + 1) * 1024],
            1024,
        );
        assert!(records.len() > LANE_CAPACITY);
        let expected: Vec<_> = records
            .iter()
            .map(|record| encode_upstream(record).unwrap())
            .collect();
        lane.tx.send_upload(records).unwrap();
        for _ in 1..UPLOAD_CAPACITY {
            lane.tx
                .send_upload(vec![UpstreamRecord::Unmount { mount_id: 2 }])
                .unwrap();
        }
        assert!(
            lane.tx
                .send_upload(vec![UpstreamRecord::Unmount { mount_id: 3 }])
                .is_err()
        );
        lane.tx
            .send(UpstreamRecord::Unmount { mount_id: 4 })
            .unwrap();
        assert!(!cancel.is_cancelled());
        for bytes in expected {
            assert_eq!(upstream_rx.recv().await.unwrap(), bytes);
        }
        for _ in 1..UPLOAD_CAPACITY {
            assert_eq!(
                upstream_rx.recv().await.unwrap(),
                encode_upstream(&UpstreamRecord::Unmount { mount_id: 2 }).unwrap()
            );
        }
        assert_eq!(
            upstream_rx.recv().await.unwrap(),
            encode_upstream(&UpstreamRecord::Unmount { mount_id: 4 }).unwrap()
        );
        drop(lane);
        tasks.join().await;
    }

    #[tokio::test]
    async fn saturated_lane_ends_before_accepting_more_records() {
        let (upstream_tx, _upstream_rx) = mpsc::unbounded_channel();
        let (downstream_tx, downstream_rx) = mpsc::unbounded_channel();
        downstream_tx
            .send(
                encode_downstream(&DownstreamRecord::Hello {
                    version: TERMINAL_RECORDS_VERSION,
                    max_record_bytes: 65_536,
                })
                .unwrap(),
            )
            .unwrap();
        let stream = Arc::new(FakeStream {
            upstream_tx,
            downstream_rx: AsyncMutex::new(downstream_rx),
        });
        let tasks = SessionTasks::on_current_runtime();
        let cancel = CancellationToken::new();
        let lane = spawn_lane(
            stream,
            "interactive",
            Arc::default(),
            Arc::default(),
            &tasks,
            cancel.clone(),
        )
        .await
        .unwrap();
        for _ in 0..=LANE_CAPACITY {
            let _ = lane.tx.send(UpstreamRecord::Unmount { mount_id: 1 });
        }
        assert!(cancel.is_cancelled());
        assert!(
            lane.tx
                .send(UpstreamRecord::Unmount { mount_id: 1 })
                .is_err()
        );
        drop(lane);
        tasks.join().await;
    }

    #[tokio::test]
    async fn another_records_revision_is_refused() {
        for version in [TERMINAL_RECORDS_VERSION - 1, TERMINAL_RECORDS_VERSION + 1] {
            let (upstream_tx, _upstream_rx) = mpsc::unbounded_channel();
            let (downstream_tx, downstream_rx) = mpsc::unbounded_channel();
            downstream_tx
                .send(
                    encode_downstream(&DownstreamRecord::Hello {
                        version,
                        max_record_bytes: 65_536,
                    })
                    .unwrap(),
                )
                .unwrap();
            let opened = TerminalSession::from_streams(
                Box::new(FakeStream {
                    upstream_tx,
                    downstream_rx: AsyncMutex::new(downstream_rx),
                }),
                None,
            )
            .await;
            assert!(
                matches!(
                    opened,
                    Err(TerminalClientError::RecordsRevision { daemon, .. }) if daemon == version
                ),
                "revision {version} was accepted"
            );
        }
    }

    #[tokio::test]
    async fn a_stopped_daemon_keeps_the_panes_claim_on_control() {
        let stream = || {
            let (upstream_tx, upstream_rx) = mpsc::unbounded_channel();
            let (downstream_tx, downstream_rx) = mpsc::unbounded_channel();
            let hello = DownstreamRecord::Hello {
                version: TERMINAL_RECORDS_VERSION,
                max_record_bytes: 65_536,
            };
            downstream_tx
                .send(encode_downstream(&hello).unwrap())
                .unwrap();
            (
                Box::new(FakeStream {
                    upstream_tx,
                    downstream_rx: AsyncMutex::new(downstream_rx),
                }),
                upstream_rx,
                downstream_tx,
            )
        };
        let (first, _first_upstream, first_downstream) = stream();
        let session = TerminalSession::from_streams(first, None).await.unwrap();
        let pane = session
            .mount_pane(
                TerminalPaneConfig::new(
                    PaneId::from_static("pane-0"),
                    TerminalAddress {
                        environment_id: EnvironmentId::from_static("env-1"),
                        core_id: CoreId::from_static("core-1"),
                        terminal_id: TerminalId::from_static("t7"),
                    },
                    sigo_terminal_machine::GridSize::new(90, 28),
                ),
                TerminalStreamPriority::Interactive,
            )
            .unwrap();
        pane.on_mounted();
        pane.take_control();
        pane.on_control(
            5,
            1,
            TakeResult::Taken,
            Some(TerminalGrid { cols: 90, rows: 28 }),
            ControlOwner::SelfOwned,
            &[],
        );
        // A graceful stop unmounts every pane before the stream ends.
        pane.on_unmounted(UnmountReason::CoreUnavailable);
        assert_eq!(pane.send_text("during restart"), 0);
        assert!(!pane.has_pending_key_echo());
        drop(first_downstream);

        let (second, mut second_upstream, second_downstream) = stream();
        session.reattach_streams(second, None).await.unwrap();
        let mut decoder = RecordDecoder::upstream();
        assert!(matches!(
            read_upstream_record(&mut second_upstream, &mut decoder).await,
            UpstreamRecord::Mount { .. }
        ));
        second_downstream
            .send(encode_downstream(&DownstreamRecord::Mounted { mount_id: 1 }).unwrap())
            .unwrap();
        let next = read_upstream_record(&mut second_upstream, &mut decoder).await;
        assert!(matches!(next, UpstreamRecord::Take { resume: true, .. }));
        session.shutdown().await;
    }

    /// Control resizes the local VT, so a parked render loop has to draw again.
    #[tokio::test]
    async fn a_control_change_wakes_the_render_loop() {
        let (upstream_tx, _upstream) = mpsc::unbounded_channel();
        let (downstream, downstream_rx) = mpsc::unbounded_channel();
        downstream
            .send(
                encode_downstream(&DownstreamRecord::Hello {
                    version: TERMINAL_RECORDS_VERSION,
                    max_record_bytes: 65_536,
                })
                .unwrap(),
            )
            .unwrap();
        let stream = Box::new(FakeStream {
            upstream_tx,
            downstream_rx: AsyncMutex::new(downstream_rx),
        });
        let session = TerminalSession::from_streams(stream, None).await.unwrap();
        let address = TerminalAddress {
            environment_id: EnvironmentId::from_static("env-1"),
            core_id: CoreId::from_static("core-1"),
            terminal_id: TerminalId::from_static("t7"),
        };
        let grid = sigo_terminal_machine::GridSize::new(90, 28);
        let pane = session
            .mount_pane(
                TerminalPaneConfig::new(PaneId::from_static("pane-0"), address, grid),
                TerminalStreamPriority::Interactive,
            )
            .unwrap();
        let wake = Arc::new(CountingWake(AtomicUsize::new(0)));
        pane.set_wake_sink(Arc::<CountingWake>::clone(&wake));
        pane.on_mounted();
        pane.take_control();
        let (wakes, drawn) = (wake.0.load(Ordering::SeqCst), pane.dirty_generation());

        pane.on_control(
            5,
            1,
            TakeResult::Taken,
            Some(TerminalGrid { cols: 90, rows: 28 }),
            ControlOwner::SelfOwned,
            &[],
        );
        assert_eq!(
            pane.view_model().control_state,
            sigo_terminal_machine::ControlPhase::Controlled
        );
        assert!(wake.0.load(Ordering::SeqCst) > wakes);
        assert_ne!(pane.dirty_generation(), drawn, "a clean pane stays parked");
        session.shutdown().await;
    }

    #[tokio::test]
    async fn typing_reclaims_a_size_that_another_viewer_changed() {
        let (upstream_tx, mut upstream) = mpsc::unbounded_channel();
        let (downstream, downstream_rx) = mpsc::unbounded_channel();
        let send = |record: &DownstreamRecord| {
            downstream.send(encode_downstream(record).unwrap()).unwrap();
        };
        send(&DownstreamRecord::Hello {
            version: TERMINAL_RECORDS_VERSION,
            max_record_bytes: 65_536,
        });
        let stream = Box::new(FakeStream {
            upstream_tx,
            downstream_rx: AsyncMutex::new(downstream_rx),
        });
        let session = TerminalSession::from_streams(stream, None).await.unwrap();
        let pane = session
            .mount_pane(
                TerminalPaneConfig::new(
                    PaneId::from_static("pane-0"),
                    TerminalAddress {
                        environment_id: EnvironmentId::from_static("env-1"),
                        core_id: CoreId::from_static("core-1"),
                        terminal_id: TerminalId::from_static("t7"),
                    },
                    sigo_terminal_machine::GridSize::new(90, 28),
                ),
                TerminalStreamPriority::Interactive,
            )
            .unwrap();
        let mut decoder = RecordDecoder::upstream();
        assert!(matches!(
            read_upstream_record(&mut upstream, &mut decoder).await,
            UpstreamRecord::Mount { mount_id: 1, .. }
        ));
        pane.take_control();
        send(&DownstreamRecord::Mounted { mount_id: 1 });
        send(&DownstreamRecord::Control {
            mount_id: 1,
            epoch: 5,
            take_id: 1,
            take: TakeResult::Taken,
            grid: Some(TerminalGrid { cols: 90, rows: 28 }),
            owner: ControlOwner::SelfOwned,
            viewers: Vec::new(),
        });
        send(&DownstreamRecord::Moved {
            mount_id: 1,
            seq: 0,
            cols: 200,
            rows: 50,
        });
        // Output after the moved record proves the pane saw both.
        send(&DownstreamRecord::Output {
            mount_id: 1,
            data: b"moved".to_vec(),
        });
        let mut view = pane.subscribe_view_model();
        tokio::time::timeout(Duration::from_secs(2), async {
            while pane.output_bytes() == 0 {
                let _ = tokio::time::timeout(Duration::from_millis(10), view.changed()).await;
            }
        })
        .await
        .unwrap();

        pane.send_text("a");
        let mut sent = Vec::new();
        while !matches!(sent.last(), Some(UpstreamRecord::Input { .. })) {
            sent.push(read_upstream_record(&mut upstream, &mut decoder).await);
        }
        assert!(
            matches!(
                sent.as_slice(),
                [
                    ..,
                    UpstreamRecord::Resize {
                        cols: 90,
                        rows: 28,
                        epoch: 5,
                        ..
                    },
                    UpstreamRecord::Input { .. }
                ]
            ),
            "{sent:?}"
        );
        session.shutdown().await;
    }

    #[tokio::test]
    async fn closed_records_lane_can_remount_the_existing_pane() {
        let stream = || {
            let (upstream_tx, upstream_rx) = mpsc::unbounded_channel();
            let (downstream_tx, downstream_rx) = mpsc::unbounded_channel();
            downstream_tx
                .send(
                    encode_downstream(&DownstreamRecord::Hello {
                        version: TERMINAL_RECORDS_VERSION,
                        max_record_bytes: 65_536,
                    })
                    .unwrap(),
                )
                .unwrap();
            (
                Box::new(FakeStream {
                    upstream_tx,
                    downstream_rx: AsyncMutex::new(downstream_rx),
                }),
                upstream_rx,
                downstream_tx,
            )
        };
        let (initial, mut initial_upstream, initial_downstream) = stream();
        let session = TerminalSession::from_streams(initial, None).await.unwrap();
        let pane = session
            .mount_pane(
                TerminalPaneConfig::new(
                    PaneId::from_static("pane-0"),
                    TerminalAddress {
                        environment_id: EnvironmentId::from_static("env-1"),
                        core_id: CoreId::from_static("core-1"),
                        terminal_id: TerminalId::from_static("t7"),
                    },
                    sigo_terminal_machine::GridSize::new(90, 28),
                ),
                TerminalStreamPriority::Interactive,
            )
            .unwrap();
        let mut decoder = RecordDecoder::upstream();
        assert!(matches!(
            read_upstream_record(&mut initial_upstream, &mut decoder).await,
            UpstreamRecord::Mount { mount_id: 1, .. }
        ));
        assert!(!session.inner.lane_ended());
        drop(initial_downstream);
        tokio::time::timeout(Duration::from_secs(2), async {
            while !session.inner.lane_ended() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();

        let (replacement, mut replacement_upstream, replacement_downstream) = stream();
        session.reattach_streams(replacement, None).await.unwrap();
        assert!(matches!(
            read_upstream_record(&mut replacement_upstream, &mut decoder).await,
            UpstreamRecord::Mount { mount_id: 1, .. }
        ));
        assert!(!session.inner.lane_ended());
        assert!(Arc::ptr_eq(
            &pane,
            &session.pane(&PaneId::from_static("pane-0")).unwrap()
        ));
        replacement_downstream
            .send(encode_downstream(&DownstreamRecord::Mounted { mount_id: 1 }).unwrap())
            .unwrap();
        let mut view = pane.subscribe_view_model();
        assert!(
            tokio::time::timeout(
                Duration::from_secs(2),
                view.wait_for(
                    |model| model.control_state != sigo_terminal_machine::ControlPhase::Mounting
                ),
            )
            .await
            .unwrap()
            .is_ok()
        );
        session.shutdown().await;
    }

    #[tokio::test]
    async fn fake_stream_mounts_feeds_vt_encodes_keys_and_gates_hidden_wakes() {
        let (up_tx, mut up_rx) = mpsc::unbounded_channel();
        let (down_tx, down_rx) = mpsc::unbounded_channel();

        // Daemon sends Hello first on stream.
        down_tx
            .send(
                encode_downstream(&DownstreamRecord::Hello {
                    version: TERMINAL_RECORDS_VERSION,
                    max_record_bytes: 65_536,
                })
                .unwrap(),
            )
            .unwrap();

        let stream = Box::new(FakeStream {
            upstream_tx: up_tx,
            downstream_rx: AsyncMutex::new(down_rx),
        });
        let session = TerminalSession::from_streams(stream, None).await.unwrap();

        let config = TerminalPaneConfig::new(
            PaneId::from_static("pane-0"),
            TerminalAddress {
                environment_id: EnvironmentId::from_static("env-1"),
                core_id: CoreId::from_static("core-1"),
                terminal_id: TerminalId::from_static("t7"),
            },
            sigo_terminal_machine::GridSize::new(90, 28),
        );
        let pane = session
            .mount_pane(config, TerminalStreamPriority::Interactive)
            .unwrap();
        // The view that is replaced goes away after the next one attached.
        let replaced: Arc<dyn WakeSink> = Arc::new(CountingWake(AtomicUsize::new(0)));
        pane.set_wake_sink(Arc::clone(&replaced));
        let wake = Arc::new(CountingWake(AtomicUsize::new(0)));
        pane.set_wake_sink(Arc::<CountingWake>::clone(&wake));
        pane.clear_wake_sink(&replaced);
        let wakes_after_attach = wake.0.load(Ordering::SeqCst);

        let mut up_dec = RecordDecoder::<UpstreamRecord>::upstream();
        let mount_rec = read_upstream_record(&mut up_rx, &mut up_dec).await;
        assert!(matches!(
            mount_rec,
            UpstreamRecord::Mount {
                mount_id: 1,
                visible: true,
                ..
            }
        ));

        assert_eq!(
            pane.submit_pending_text("early", false),
            crate::PendingTextSubmission::NotReady,
        );
        assert!(up_rx.try_recv().is_err());

        // The user focuses the pane: once the Mount is acknowledged, Take asks for 90x28.
        pane.take_control();
        down_tx
            .send(encode_downstream(&DownstreamRecord::Mounted { mount_id: 1 }).unwrap())
            .unwrap();
        let take_rec = read_upstream_record(&mut up_rx, &mut up_dec).await;
        assert!(matches!(
            take_rec,
            UpstreamRecord::Take {
                mount_id: 1,
                cols: 90,
                rows: 28,
                ..
            }
        ));

        // Daemon grants Control epoch=5.
        // A paste too large to wait for control is refused, and the pane reports that once.
        let too_large = vec![b'x'; sigo_terminal_machine::MAX_PENDING_INPUT_BYTES + 1];
        assert_eq!(pane.send_raw_bytes(&too_large), 0);
        assert!(!pane.has_pending_key_echo());
        assert!(pane.take_input_refusal());
        assert!(!pane.take_input_refusal());

        down_tx
            .send(
                encode_downstream(&DownstreamRecord::Control {
                    mount_id: 1,
                    epoch: 5,
                    take_id: 1,
                    take: TakeResult::Taken,
                    grid: Some(TerminalGrid { cols: 90, rows: 28 }),
                    owner: ControlOwner::SelfOwned,
                    viewers: vec![],
                })
                .unwrap(),
            )
            .unwrap();

        // Wait until view model reflects Controlled.
        let mut vm_rx = pane.subscribe_view_model();
        tokio::time::timeout(Duration::from_secs(2), async {
            while vm_rx.borrow().control_state != sigo_terminal_machine::ControlPhase::Controlled {
                vm_rx.changed().await.unwrap();
            }
        })
        .await
        .unwrap();

        assert_eq!(
            pane.submit_pending_text("protected", true),
            crate::PendingTextSubmission::Secure,
        );
        assert!(up_rx.try_recv().is_err());
        for text in ["early", "你好"] {
            assert_eq!(
                pane.submit_pending_text(text, false),
                crate::PendingTextSubmission::Submitted,
            );
            assert!(matches!(
                read_upstream_record(&mut up_rx, &mut up_dec).await,
                UpstreamRecord::Input { mount_id: 1, epoch: 5, ref data, .. } if data == text.as_bytes()
            ));
        }

        // Another viewer moved the PTY: buffered text puts it back first, like typed keys (ADR-0016).
        pane.on_pty_moved(0, sigo_terminal_machine::GridSize::new(71, 21));
        assert_eq!(
            pane.submit_pending_text("back", false),
            crate::PendingTextSubmission::Submitted,
        );
        assert!(matches!(
            read_upstream_record(&mut up_rx, &mut up_dec).await,
            UpstreamRecord::Resize {
                epoch: 5,
                cols: 90,
                rows: 28,
                ..
            }
        ));
        assert!(matches!(
            read_upstream_record(&mut up_rx, &mut up_dec).await,
            UpstreamRecord::Input { ref data, .. } if data == b"back"
        ));

        // Encode key 'a' via sigo-vt::KeyEncoder and verify UpstreamRecord::Input.
        let (key, unshifted) = keys::from_w3c_code("KeyA");
        let sent = pane.send_key(
            &KeyInput {
                action: KeyAction::Press,
                key,
                mods: KeyMods::NONE,
                consumed_mods: KeyMods::NONE,
                composing: false,
                text: "a",
                unshifted_codepoint: unshifted,
            },
            OptionAsAlt::True,
        );
        assert_eq!(sent, 1);
        let input_rec = read_upstream_record(&mut up_rx, &mut up_dec).await;
        assert!(matches!(
            input_rec,
            UpstreamRecord::Input {
                mount_id: 1,
                epoch: 5,
                ref data,
                ..
            } if data == b"a"
        ));

        // Visible output wakes render sink and appears in VT grid text.
        down_tx
            .send(
                encode_downstream(&DownstreamRecord::Output {
                    mount_id: 1,
                    data: b"echo_visible_ok\r\n".to_vec(),
                })
                .unwrap(),
            )
            .unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if pane.grid_text().unwrap().text.contains("echo_visible_ok") {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert!(wake.0.load(Ordering::SeqCst) > wakes_after_attach);

        // Hiding the pane reaches the Host daemon, which keeps streaming into `sigo-vt`, while the
        // wake count MUST stay unchanged (0 GPU renders, ADR-0087 section 4).
        pane.set_visible(false);
        assert!(!pane.is_drawn());
        assert!(matches!(
            read_upstream_record(&mut up_rx, &mut up_dec).await,
            UpstreamRecord::Visibility {
                mount_id: 1,
                visible: false
            }
        ));
        let wakes_while_hidden = wake.0.load(Ordering::SeqCst);
        down_tx
            .send(
                encode_downstream(&DownstreamRecord::Output {
                    mount_id: 1,
                    data: b"hidden_background_output\r\n".to_vec(),
                })
                .unwrap(),
            )
            .unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if pane
                    .grid_text()
                    .unwrap()
                    .text
                    .contains("hidden_background_output")
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(
            wake.0.load(Ordering::SeqCst),
            wakes_while_hidden,
            "hidden pane must NOT wake render thread while VT keeps feeding"
        );

        // Showing pane again wakes render sink immediately so first frame draws current VT content.
        pane.set_visible(true);
        assert!(wake.0.load(Ordering::SeqCst) > wakes_while_hidden);

        assert!(matches!(
            read_upstream_record(&mut up_rx, &mut up_dec).await,
            UpstreamRecord::Visibility {
                mount_id: 1,
                visible: true
            }
        ));

        // Multi-chunk image upload over `UpstreamRecord::Image` -> `DownstreamRecord::Paste(Done)`.
        let image_bytes = vec![0x89_u8; sigo_records::records::TERMINAL_IMAGE_CHUNK_BYTES + 128];
        let paste_pane = Arc::clone(&pane);
        let paste_task = tokio::spawn(async move {
            paste_pane
                .paste_image(
                    sigo_records::records::TerminalImageType::Png,
                    image_bytes,
                    true,
                    Duration::from_secs(2),
                )
                .await
                .unwrap()
        });
        let chunk1 = read_upstream_record(&mut up_rx, &mut up_dec).await;
        let chunk2 = read_upstream_record(&mut up_rx, &mut up_dec).await;
        let paste_id = match chunk1 {
            UpstreamRecord::Image {
                mount_id: 1,
                paste_id,
                epoch: 5,
                offset: 0,
                last: false,
                ..
            } => paste_id,
            other => panic!("expected first image chunk, got {other:?}"),
        };
        assert!(matches!(
            chunk2,
            UpstreamRecord::Image {
                mount_id: 1,
                paste_id: pid,
                epoch: 5,
                last: true,
                ..
            } if pid == paste_id
        ));
        down_tx
            .send(
                encode_downstream(&DownstreamRecord::Paste {
                    mount_id: 1,
                    paste_id,
                    result: sigo_records::records::PasteResult::Done,
                })
                .unwrap(),
            )
            .unwrap();
        assert_eq!(
            paste_task.await.unwrap(),
            sigo_records::records::PasteResult::Done
        );

        session.shutdown().await;
    }
}
