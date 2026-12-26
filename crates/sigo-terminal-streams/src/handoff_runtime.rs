//! Planned-restart handoff adoption/export and full shutdown for `TerminalStreams`.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

#[cfg(unix)]
use herdr_client::session::{AdoptedAttachSpec, AttachFeatures, AttachFrame, CoreSession};
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};

#[cfg(unix)]
use crate::connection_pool::{core_handoff_from_fd, handoff_metadata, handoff_session_options};
use crate::control::PtyInstance;
use crate::events::CoreStreamEvent;
use crate::handoff::{
    HandoffControl, HandoffControlExt, HandoffCore, HandoffEnvelope, HandoffGrids,
    HandoffSizeEvent, HandoffStream, HandoffStreamExt,
};
use crate::manager::TerminalStreams;
use crate::resume_ring::{RESUME_RING_CAPACITY, ResumeRing, ResumeRingSnapshot};
use crate::stream::{SharedTerminalStream, synthetic_terminal};
use herdr_client::session::CoreTerminalChannel;
#[cfg(unix)]
use sigo_platform::fd::{InheritableFd, adopt_inherited_fd};
use sigo_records::records::TerminalGrid;
use sigo_records::records::TerminalReference;
use sigo_records::records::UnmountReason;

impl TerminalStreams {
    #[cfg(unix)]
    pub async fn adopt_handoff(&self, envelope: &HandoffEnvelope) -> usize {
        if let Ok(daemon_id) = envelope.daemon_id.parse() {
            (*self.inner.daemon_id.lock_unpoisoned()).clone_from(&daemon_id);
        }
        self.inner
            .generation
            .store(envelope.generation.max(1), Ordering::Release);

        // Group handoff streams by core_id so all channels on a core are pre-registered atomically
        // BEFORE `run_driver` drains `unparsed_inbound`.
        let mut streams_by_core: HashMap<&str, Vec<(&HandoffStream, HandoffGrids)>> =
            HashMap::new();
        for s in &envelope.streams {
            // A stream with an out-of-range grid is not adopted, like one whose core fd is gone.
            let Ok(grids) = s.grids() else {
                continue;
            };
            streams_by_core
                .entry(&s.core_id)
                .or_default()
                .push((s, grids));
        }

        let mut adopted_count = 0usize;
        for core in &envelope.cores {
            // `-1` means that the previous daemon could not pass this connection on.
            let Ok(Ok(owned_fd)) = u32::try_from(core.fd).map(adopt_inherited_fd) else {
                continue;
            };
            let Some(metadata) = handoff_metadata(core) else {
                continue;
            };
            let core_id = metadata.core_id.clone();
            let handoff = core_handoff_from_fd(owned_fd, metadata);

            let core_streams = streams_by_core
                .remove(core.core_id.as_str())
                .unwrap_or_default();
            let specs: Vec<AdoptedAttachSpec> = core_streams
                .iter()
                .map(|(hs, grids)| AdoptedAttachSpec {
                    channel: hs.observe_channel,
                    terminal: synthetic_terminal(hs, grids.grid),
                    features: AttachFeatures {
                        resize_notifications: hs.resize_notifications,
                        size_control: hs.size_control,
                        automatic_input: hs.automatic_input,
                    },
                })
                .collect();

            let opts = handoff_session_options(core.framed);

            let Ok((session, channels)) =
                CoreSession::adopt_handoff_with_channels(handoff, specs, &opts)
            else {
                continue;
            };

            self.inner
                .cores
                .insert_terminal(core_id, PathBuf::from(&core.socket_path), session.clone())
                .await;

            for ((hs, grids), channel) in core_streams.into_iter().zip(channels) {
                let snapshot = ResumeRingSnapshot {
                    start_offset: hs.start_offset,
                    end_offset: hs.end_offset,
                    bytes: hs.ring_bytes.clone(),
                    size_events: grids.size_events,
                    last_evicted_grid: grids.last_evicted_grid,
                };
                let ring = ResumeRing::from_snapshot(RESUME_RING_CAPACITY, snapshot);
                let Ok(stream_id) = hs.stream_id.parse::<sigo_types::id::StreamId>() else {
                    continue;
                };
                let reference = TerminalReference {
                    environment_id: hs.environment_id.clone().into(),
                    core_id: hs.core_id.clone().into(),
                    address: hs.address.clone().into(),
                };
                if let Some(handed) = hs.control.as_ref().and_then(HandoffControl::to_handed) {
                    let pty = (hs.pty_pid != 0).then_some(PtyInstance {
                        pid: hs.pty_pid,
                        created_ms: hs.pty_created_ms,
                    });
                    self.inner
                        .controls
                        .adopt(
                            &reference,
                            handed,
                            pty,
                            tokio::time::Instant::now().into_std(),
                        )
                        .await;
                }
                let routed_address = hs.address.clone();
                let shared = self.spawn_shared_stream(
                    stream_id.clone(),
                    hs.resume_scope.clone(),
                    reference,
                    PathBuf::from(&core.socket_path),
                    session.clone(),
                    routed_address,
                    None,
                    channel,
                    ring,
                    hs.pty_pid.ne(&0).then_some(hs.pty_pid),
                    hs.pty_created_ms,
                    grids.grid.cols,
                    grids.grid.rows,
                    None,
                );
                self.schedule_detach_grace(&shared);
                self.inner
                    .streams
                    .lock()
                    .await
                    .insert(stream_id.clone(), shared);
                adopted_count += 1;
            }
        }
        adopted_count
    }

    /// Freezes all core reader tasks at frame boundaries, drains queued frames into their
    /// `ResumeRing`s, exports live `herdr-core` socket fds, and builds the serializable
    /// `HandoffCore` + `HandoffStream` tables for `handoff.pb`.
    #[cfg(unix)]
    pub async fn export_for_handoff(
        &self,
    ) -> (Vec<HandoffCore>, Vec<HandoffStream>, Vec<InheritableFd>) {
        // 1. Freeze every stream's core reader task and close active control channels (leaving
        //    only the lossless observing channels alive on the core sockets).
        let streams: Vec<Arc<SharedTerminalStream>> = {
            let mut map = self.inner.streams.lock().await;
            map.drain().map(|(_, v)| v).collect()
        };

        let mut stopped_streams: Vec<(
            Arc<SharedTerminalStream>,
            Option<CoreTerminalChannel>,
            Option<HandoffControl>,
        )> = Vec::with_capacity(streams.len());

        for stream in streams {
            stream.cancel_detach_timer();
            let control = match self.inner.controls.get(&stream.reference) {
                Some(ctrl) => ctrl.hand_over().await,
                None => None,
            }
            .as_ref()
            .and_then(HandoffControl::from_handed);
            if let Some(stop_tx) = stream.reader_stop_tx.lock().await.take() {
                let _ = stop_tx.send(());
            }
            let ch = if let Some(handle) = stream.reader_handle.lock().await.take() {
                handle.await.ok()
            } else {
                None
            };
            stopped_streams.push((stream, ch, control));
        }

        self.inner.controls.flush().await;

        // 2. Export every live terminal `CoreSession` (flushes outbound CLOSE frames for active
        //    channels, detaches the live Unix socket fd + `unparsed_inbound` + `outstanding_credit`).
        let exported = self.inner.cores.export_terminal().await;
        let handoff_cores = exported.cores;
        let owned_fds = exported.fds;
        let exported_core_ids = exported.ids;

        // 3. Drain any frames that `run_driver` pushed into `channel.rx` BEFORE `export_handoff`
        //    finished, directly into each stream's `ResumeRing` (0 gaps, 0 duplicates!).
        let mut handoff_streams = Vec::new();
        for (stream, maybe_ch, control) in stopped_streams {
            if let Some(mut ch) = maybe_ch {
                while let Some(item) = ch.try_next_frame() {
                    match item {
                        Ok(AttachFrame::Data(data)) => {
                            let mut g = stream.state.lock_unpoisoned();
                            g.ring.append_data(&data);
                        }
                        Ok(AttachFrame::Resize(grid) | AttachFrame::SizeControl { grid, .. }) => {
                            let mut g = stream.state.lock_unpoisoned();
                            g.cols = grid.cols;
                            g.rows = grid.rows;
                            g.ring.record_size(TerminalGrid {
                                cols: grid.cols,
                                rows: grid.rows,
                            });
                        }
                        Err(_) => break,
                    }
                }
                // IMPORTANT: Forget/leak the Drop? No - `CoreSession` driver is already stopped so
                // `ch.close()` sends into a closed `cmd_tx` and never touches the core socket!
                drop(ch);
            }

            if !exported_core_ids.contains(stream.reference.core_id.as_str()) {
                continue;
            }
            let g = stream.state.lock_unpoisoned();
            if g.closed {
                continue;
            }
            let snap = g.ring.snapshot();
            handoff_streams.push(HandoffStream {
                stream_id: stream.stream_id.to_string(),
                environment_id: stream.reference.environment_id.to_string(),
                core_id: stream.reference.core_id.to_string(),
                address: stream.reference.address.to_string(),
                observe_channel: g.observe_channel_id,
                pty_pid: g.pty_pid.unwrap_or(0),
                pty_created_ms: g.pty_created_ms,
                cols: u32::from(g.cols),
                rows: u32::from(g.rows),
                resize_notifications: g.features.resize_notifications,
                size_control: g.features.size_control,
                automatic_input: g.features.automatic_input,
                start_offset: snap.start_offset,
                end_offset: snap.end_offset,
                ring_bytes: snap.bytes,
                size_events: snap
                    .size_events
                    .into_iter()
                    .map(|ev| HandoffSizeEvent {
                        offset: ev.offset,
                        cols: u32::from(ev.grid.cols),
                        rows: u32::from(ev.grid.rows),
                    })
                    .collect(),
                has_last_evicted_grid: snap.last_evicted_grid.is_some(),
                last_evicted_cols: snap.last_evicted_grid.map_or(0, |gr| u32::from(gr.cols)),
                last_evicted_rows: snap.last_evicted_grid.map_or(0, |gr| u32::from(gr.rows)),
                control,
                resume_scope: stream.resume_scope.clone(),
            });
        }

        (handoff_cores, handoff_streams, owned_fds)
    }

    pub async fn close_all(&self) {
        let streams: Vec<Arc<SharedTerminalStream>> = {
            let mut map = self.inner.streams.lock().await;
            map.drain().map(|(_, v)| v).collect()
        };
        for stream in streams {
            let _ = self.inner.events.send(CoreStreamEvent::StreamClosed {
                stream_id: stream.stream_id.clone(),
                at: SystemClock.now(),
            });
            // A daemon shutdown or handover must not look like the terminal process ended;
            // connected viewers retain their screen and remount when another daemon serves the core.
            stream
                .close_and_drop_reader_with_reason(UnmountReason::CoreUnavailable)
                .await;
        }
        for ctrl in self.inner.controls.drain() {
            ctrl.shutdown().await;
        }
        self.inner.controls.flush().await;
        self.inner.cores.close_all().await;
        self.inner.tasks.close();
        let _ = tokio::time::timeout(Duration::from_secs(2), self.inner.tasks.wait()).await;
    }
}
