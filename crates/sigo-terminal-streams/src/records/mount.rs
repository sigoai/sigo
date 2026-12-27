use super::{
    ActiveMount, Arc, AtomicBool, ChannelEndReason, ChannelState, Client, CoreDisplay,
    DownstreamRecord, HIDDEN_SETTLE_MS, MAX_MOUNTS_PER_CHANNEL, MountCallbacksImpl, MountImages,
    MountMode, MutexExt, Notify, OnceLock, Ordering, RecordsChannel, StdMutex, TerminalGrid,
    TerminalResumeCursor, UnmountReason, Viewer, ViewerId, ViewerRuntime, mpsc, send_record,
    spawn_mount_forwarder,
};
use sigo_records::records::{ClientInstanceId, TerminalReference};

pub(super) struct MountRequest {
    pub mount_id: u32,
    pub client: ClientInstanceId,
    pub visible: bool,
    pub screen_only: bool,
    pub reference: TerminalReference,
    pub grid: TerminalGrid,
    pub mode: MountMode,
}

impl RecordsChannel<'_> {
    pub(super) async fn mount(&self, state: &mut ChannelState, request: MountRequest) -> bool {
        let MountRequest {
            mount_id,
            client: instance,
            visible,
            screen_only,
            reference,
            grid,
            mode,
        } = request;
        let out_tx = &self.out_tx;
        if state.mounts.contains_key(&mount_id) {
            send_record(
                &DownstreamRecord::End {
                    reason: ChannelEndReason::ProtocolError,
                },
                &mut state.encode_scratch,
                out_tx,
            );
            return false;
        }
        if state.mounts.len() >= MAX_MOUNTS_PER_CHANNEL {
            send_record(
                &DownstreamRecord::Unmounted {
                    mount_id,
                    reason: UnmountReason::Limit,
                },
                &mut state.encode_scratch,
                out_tx,
            );
            return true;
        }
        let (resumable, requested_cursor) = match mode {
            MountMode::Standard => (false, None),
            MountMode::Resume(cursor) => (true, cursor),
        };
        let open_res = self
            .streams
            .open_or_resume_stream(
                &reference,
                self.resume_scope,
                requested_cursor.as_ref(),
                screen_only,
                grid,
            )
            .await;
        let (shared, start_offset, snapshot) = match open_res {
            Ok(v) => v,
            Err(reason) => {
                send_record(
                    &DownstreamRecord::Unmounted { mount_id, reason },
                    &mut state.encode_scratch,
                    out_tx,
                );
                return true;
            }
        };
        let viewer = ViewerId(
            self.streams
                .inner
                .next_viewer_id
                .fetch_add(1, Ordering::Relaxed),
        );
        // A stalled viewer must not block other viewers of the same
        // terminal. Overflow resets its records channel.
        let (ctrl_tx, ctrl_rx) = mpsc::channel(64);
        let mount_control = Arc::new(OnceLock::new());
        let images = Arc::new(StdMutex::new(MountImages::new(
            Arc::new(MountCallbacksImpl {
                mount_id,
                viewer,
                control: Arc::clone(&mount_control),
                out_tx: out_tx.clone(),
            }),
            self.streams.inner.tasks.clone(),
        )));
        shared.cancel_detach_timer();
        {
            let mut sg = shared.state.lock_unpoisoned();
            sg.active_viewers += 1;
        }
        let (control, ctrl) = self
            .streams
            .inner
            .controls
            .connect(
                &reference,
                Viewer {
                    id: viewer,
                    client: Client {
                        caller: self.controller.clone(),
                        instance,
                    },
                    holder: self.holder.clone(),
                    connection: self.stream.session_number(),
                    visible,
                },
                ViewerRuntime {
                    mount_id,
                    control_tx: ctrl_tx,
                    overflow: out_tx.overflow.clone(),
                    images: Arc::clone(&images),
                },
            )
            .await;
        let _ = mount_control.set(Arc::clone(&control));
        self.streams
            .record_device_observation(&self.holder, &reference);
        // Send `mounted`, optional `resume_started`, initial `size`, and `control`.
        send_record(
            &DownstreamRecord::Mounted { mount_id },
            &mut state.encode_scratch,
            out_tx,
        );
        if resumable {
            let cursor_id = shared.cursor_id(&self.streams.daemon_id());
            send_record(
                &DownstreamRecord::ResumeStarted {
                    mount_id,
                    cursor: TerminalResumeCursor {
                        id: cursor_id,
                        offset: start_offset,
                    },
                    snapshot,
                },
                &mut state.encode_scratch,
                out_tx,
            );
        }
        let initial_size = {
            let g = shared.state.lock_unpoisoned();
            g.ring.grid_at(start_offset).or_else(|| {
                (g.cols > 0 && g.rows > 0).then_some(TerminalGrid {
                    cols: g.cols,
                    rows: g.rows,
                })
            })
        };
        if let Some(grid) = initial_size {
            send_record(
                &DownstreamRecord::Size {
                    mount_id,
                    cols: grid.cols,
                    rows: grid.rows,
                },
                &mut state.encode_scratch,
                out_tx,
            );
        }
        send_record(&ctrl, &mut state.encode_scratch, out_tx);
        // Spawn output & control forwarder for this mount (reusing its frame buffer).
        let visible_flag = Arc::new(AtomicBool::new(visible));
        let visibility_notify = Arc::new(Notify::new());
        let initial_settle_until = if visible {
            0
        } else {
            self.now_ms().saturating_add(HIDDEN_SETTLE_MS)
        };
        let forwarder = spawn_mount_forwarder(
            &self.streams.inner.tasks,
            mount_id,
            Arc::clone(&shared),
            out_tx.clone(),
            Arc::clone(&self.streams.inner.tracer),
            Arc::clone(&visible_flag),
            Arc::clone(&visibility_notify),
            Arc::clone(&state.focused_mount_id),
            Arc::clone(&state.interactive_yield_until_ms),
            Arc::clone(&self.budget_bps),
            ctrl_rx,
            start_offset,
            snapshot,
            initial_size,
            initial_settle_until,
            self.channel_epoch,
        );
        state.mounts.insert(
            mount_id,
            ActiveMount {
                viewer,
                stream: shared,
                control,
                forwarder,
                visible: visible_flag,
                visibility_notify,
                display: CoreDisplay::default(),
                images,
            },
        );
        true
    }
}
