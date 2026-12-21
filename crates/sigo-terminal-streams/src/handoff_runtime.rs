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
use crate::control::TerminalControlGroup;
use crate::events::CoreStreamEvent;
use crate::handoff::{HandoffCore, HandoffEnvelope, HandoffSizeEvent, HandoffStream};
use crate::manager::TerminalStreams;
use crate::resume_ring::{RESUME_RING_CAPACITY, ResumeRing, ResumeRingSnapshot, SizeEvent};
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
        if !envelope.daemon_id.is_empty() {
            (*self.inner.daemon_id.lock_unpoisoned()).clone_from(&envelope.daemon_id);
        }
        self.inner
            .generation
            .store(envelope.generation.max(1), Ordering::Release);

        // Group handoff streams by core_id so all channels on a core are pre-registered atomically
        // BEFORE `run_driver` drains `unparsed_inbound`.
        let mut streams_by_core: HashMap<&str, Vec<&HandoffStream>> = HashMap::new();
        for s in &envelope.streams {
            streams_by_core.entry(&s.core_id).or_default().push(s);
        }

        let mut adopted_count = 0usize;
        for core in &envelope.cores {
            // `-1` means that the previous daemon could not pass this connection on.
            let Ok(Ok(owned_fd)) = u32::try_from(core.fd).map(adopt_inherited_fd) else {
                continue;
            };
            let metadata = handoff_metadata(core);
            let handoff = core_handoff_from_fd(owned_fd, metadata);

            let core_streams = streams_by_core
                .remove(core.core_id.as_str())
                .unwrap_or_default();
            let specs: Vec<AdoptedAttachSpec> = core_streams
                .iter()
                .map(|hs| AdoptedAttachSpec {
                    channel: hs.observe_channel,
                    terminal: synthetic_terminal(hs),
                    features: AttachFeatures {
                        resize_notifications: hs.resize_notifications,
                        size_control: hs.size_control,
                        automatic_input: hs.automatic_input,
                    },
                })
                .collect();

            let opts = handoff_session_options(core.framed);

            let Ok((session, channels)) =
                CoreSession::adopt_handoff_with_channels(handoff, specs, opts)
            else {
                continue;
            };

            self.inner
                .cores
                .insert_terminal(
                    core.core_id.clone(),
                    PathBuf::from(&core.socket_path),
                    session.clone(),
                )
                .await;

            for (hs, channel) in core_streams.into_iter().zip(channels) {
                let snapshot = ResumeRingSnapshot {
                    start_offset: hs.start_offset,
                    end_offset: hs.end_offset,
                    bytes: hs.ring_bytes.clone(),
                    size_events: hs
                        .size_events
                        .iter()
                        .map(|ev| SizeEvent {
                            offset: ev.offset,
                            grid: TerminalGrid {
                                cols: ev.cols as u16,
                                rows: ev.rows as u16,
                            },
                        })
                        .collect(),
                    last_evicted_grid: hs.has_last_evicted_grid.then_some(TerminalGrid {
                        cols: hs.last_evicted_cols as u16,
                        rows: hs.last_evicted_rows as u16,
                    }),
                };
                let ring = ResumeRing::from_snapshot(RESUME_RING_CAPACITY, snapshot);
                let reference = TerminalReference {
                    environment_id: hs.environment_id.clone(),
                    core_id: hs.core_id.clone(),
                    address: hs.address.clone(),
                };
                if hs.had_control_holder {
                    let ctrl = self.control_group_for(&reference).await;
                    ctrl.mark_had_control_before_restart().await;
                }
                let routed_address = hs.address.clone();
                let shared = self.spawn_shared_stream(
                    hs.stream_id.clone(),
                    "local".to_owned(),
                    reference,
                    PathBuf::from(&core.socket_path),
                    session.clone(),
                    routed_address,
                    None,
                    channel,
                    ring,
                    hs.pty_pid.ne(&0).then_some(hs.pty_pid),
                    hs.pty_created_ms,
                    hs.cols as u16,
                    hs.rows as u16,
                );
                self.schedule_detach_grace(Arc::clone(&shared));
                self.inner
                    .streams
                    .lock()
                    .await
                    .insert(hs.stream_id.clone(), shared);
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
            bool,
        )> = Vec::with_capacity(streams.len());

        for stream in streams {
            stream.cancel_detach_timer();
            let had_holder = {
                let ctrl = {
                    let controls = self.inner.controls.lock().await;
                    controls.get(&stream.reference).cloned()
                };
                if let Some(ctrl) = ctrl {
                    ctrl.take_lease_for_handoff().await
                } else {
                    false
                }
            };
            if let Some(stop_tx) = stream.reader_stop_tx.lock().await.take() {
                let _ = stop_tx.send(());
            }
            let ch = if let Some(handle) = stream.reader_handle.lock().await.take() {
                handle.await.ok()
            } else {
                None
            };
            stopped_streams.push((stream, ch, had_holder));
        }

        // 2. Export every live terminal `CoreSession` (flushes outbound CLOSE frames for active
        //    channels, detaches the live Unix socket fd + `unparsed_inbound` + `outstanding_credit`).
        let exported = self.inner.cores.export_terminal().await;
        let handoff_cores = exported.cores;
        let owned_fds = exported.fds;
        let exported_core_ids = exported.ids;

        // 3. Drain any frames that `run_driver` pushed into `channel.rx` BEFORE `export_handoff`
        //    finished, directly into each stream's `ResumeRing` (0 gaps, 0 duplicates!).
        let mut handoff_streams = Vec::new();
        for (stream, maybe_ch, had_control_holder) in stopped_streams {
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

            if !exported_core_ids.contains(&stream.reference.core_id) {
                continue;
            }
            let g = stream.state.lock_unpoisoned();
            if g.closed {
                continue;
            }
            let snap = g.ring.snapshot();
            handoff_streams.push(HandoffStream {
                stream_id: stream.stream_id.clone(),
                environment_id: stream.reference.environment_id.clone(),
                core_id: stream.reference.core_id.clone(),
                address: stream.reference.address.clone(),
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
                had_control_holder,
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
        let controls: Vec<Arc<TerminalControlGroup>> = {
            let mut map = self.inner.controls.lock().await;
            map.drain().map(|(_, v)| v).collect()
        };
        for ctrl in controls {
            ctrl.shutdown().await;
        }
        self.inner.cores.close_all().await;
        self.inner.tasks.close();
        let _ = tokio::time::timeout(Duration::from_secs(2), self.inner.tasks.wait()).await;
    }
}
