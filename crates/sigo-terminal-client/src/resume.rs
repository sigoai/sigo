//! Seamless `TerminalRecords` stream resume across Host daemon restart/reconnect
//! (`MountMode::Resume(TerminalResumeCursor)`, ADR-0083, ADR-0087, DP-023, DP-024, DP-025, DP-030).
//!
//! Tracks each pane's byte-exact [`TerminalResumeCursor`] and drives in-place stream reattachment
//! on [`crate::TerminalSession`] without dropping `sigo-vt::Terminal` or `CAMetalLayer` views.

use sigo_records::records::{MountMode, TerminalResumeCursor};

/// Action the pane's VT must take when `DownstreamRecord::ResumeStarted` arrives.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResumeDisposition {
    /// Keep existing VT state and append only incoming delta bytes (0 drops, 0 duplicates).
    SeamlessDelta,
    /// Cursor expired outside the daemon ring buffer; reset VT cleanly before feeding the fresh snapshot.
    ResetForFreshSnapshot,
}

/// Per-pane resume cursor and reconnect continuity state.
#[derive(Debug, Clone, Default)]
pub struct PaneResumeState {
    cursor: Option<TerminalResumeCursor>,
    has_received_output: bool,
    resumed_count: u32,
    last_resume_was_snapshot: bool,
}

impl PaneResumeState {
    /// Returns the latest resume cursor for `MountMode::Resume(...)`, if known.
    #[must_use]
    pub fn cursor(&self) -> Option<TerminalResumeCursor> {
        self.cursor.clone()
    }

    /// Number of times this pane has resumed on a reattached stream.
    #[must_use]
    pub const fn resumed_count(&self) -> u32 {
        self.resumed_count
    }

    /// Whether the most recent `ResumeStarted` required a full snapshot fallback.
    #[must_use]
    pub const fn last_resume_was_snapshot(&self) -> bool {
        self.last_resume_was_snapshot
    }

    /// Builds the [`MountMode`] to send on `UpstreamRecord::Mount`: always
    /// `MountMode::Resume(cursor)`, so the Host daemon allocates a ring-buffer cursor from the
    /// initial mount and replays exact delta bytes on reconnect.
    #[must_use]
    pub fn mount_mode(&self) -> MountMode {
        MountMode::Resume(self.cursor.clone())
    }

    /// Records `DownstreamRecord::ResumeStarted` from the Host daemon and reports whether the VT
    /// should keep its existing buffer (`SeamlessDelta`) or reset (`ResetForFreshSnapshot`).
    pub fn on_resume_started(
        &mut self,
        cursor: TerminalResumeCursor,
        snapshot: bool,
    ) -> ResumeDisposition {
        let is_reconnect = self.cursor.is_some() || self.has_received_output;
        if is_reconnect {
            self.resumed_count = self.resumed_count.saturating_add(1);
        }
        self.cursor = Some(cursor);
        self.last_resume_was_snapshot = snapshot;
        if snapshot && self.has_received_output {
            self.has_received_output = false;
            ResumeDisposition::ResetForFreshSnapshot
        } else {
            ResumeDisposition::SeamlessDelta
        }
    }

    /// Advances the active resume cursor offset by `byte_len` after feeding `DownstreamRecord::Output`.
    pub fn on_output_bytes(&mut self, byte_len: usize) {
        if byte_len == 0 {
            return;
        }
        self.has_received_output = true;
        if let Some(cursor) = self.cursor.as_mut() {
            cursor.offset = cursor.offset.saturating_add(byte_len as u64);
        }
    }
}

#[cfg(test)]
mod tests {
    use sigo_types::id::{CoreId, EnvironmentId, PaneId, TerminalId};
    use std::sync::Arc;
    use std::time::Duration;

    use sigo_environment_client::{
        EnvironmentClientError, RecordsStreamPort, TerminalStreamPriority,
    };
    use sigo_records::records::{
        ControlHolder, ControlOwner, DownstreamRecord, MountMode, RecordDecoder,
        TERMINAL_RECORDS_VERSION, TakeResult, TerminalGrid, TerminalResumeCursor, UpstreamRecord,
        encode_downstream,
    };
    use tokio::sync::{Mutex as AsyncMutex, mpsc};

    use super::*;
    use crate::session::TerminalSession;
    use crate::types::{TerminalAddress, TerminalPaneConfig};
    use sigo_terminal_machine::GridSize;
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

    async fn read_upstream(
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

    #[test]
    fn resume_state_tracks_cursor_offsets_and_snapshot_fallback() {
        let mut state = PaneResumeState::default();
        assert_eq!(state.mount_mode(), MountMode::Resume(None));

        let d1 = state.on_resume_started(
            TerminalResumeCursor {
                id: String::from("cur-1"),
                offset: 10,
            },
            true,
        );
        assert_eq!(d1, ResumeDisposition::SeamlessDelta);
        state.on_output_bytes(5);
        assert_eq!(
            state.cursor(),
            Some(TerminalResumeCursor {
                id: String::from("cur-1"),
                offset: 15,
            })
        );

        // In-ring reconnect -> SeamlessDelta (keep VT contents!).
        let d2 = state.on_resume_started(
            TerminalResumeCursor {
                id: String::from("cur-1"),
                offset: 15,
            },
            false,
        );
        assert_eq!(d2, ResumeDisposition::SeamlessDelta);
        assert_eq!(state.resumed_count(), 1);
        assert!(!state.last_resume_was_snapshot());

        // Cursor fell outside ring buffer -> ResetForFreshSnapshot.
        let d3 = state.on_resume_started(
            TerminalResumeCursor {
                id: String::from("cur-2"),
                offset: 0,
            },
            true,
        );
        assert_eq!(d3, ResumeDisposition::ResetForFreshSnapshot);
        assert_eq!(state.resumed_count(), 2);
        assert!(state.last_resume_was_snapshot());
    }

    #[tokio::test]
    async fn fake_session_resumes_across_daemon_restart_with_zero_drops_or_duplicates() {
        // First connection before daemon restart.
        let (up1_tx, mut up1_rx) = mpsc::unbounded_channel();
        let (down1_tx, down1_rx) = mpsc::unbounded_channel();
        down1_tx
            .send(
                encode_downstream(&DownstreamRecord::Hello {
                    version: TERMINAL_RECORDS_VERSION,
                    max_record_bytes: 65_536,
                })
                .unwrap(),
            )
            .unwrap();

        let session = TerminalSession::from_streams(
            Box::new(FakeStream {
                upstream_tx: up1_tx,
                downstream_rx: AsyncMutex::new(down1_rx),
            }),
            None,
        )
        .await
        .unwrap();

        let pane = session
            .mount_pane(
                TerminalPaneConfig::new(
                    PaneId::from_static("pane-0"),
                    TerminalAddress {
                        environment_id: EnvironmentId::from_static("env-1"),
                        core_id: CoreId::from_static("core-1"),
                        terminal_id: TerminalId::from_static("t7"),
                    },
                    GridSize::new(80, 24),
                ),
                TerminalStreamPriority::Interactive,
            )
            .unwrap();

        let mut up1_dec = RecordDecoder::<UpstreamRecord>::upstream();
        let first_mount = read_upstream(&mut up1_rx, &mut up1_dec).await;
        assert!(matches!(
            first_mount,
            UpstreamRecord::Mount {
                mount_id: 1,
                grid: TerminalGrid { cols: 80, rows: 24 },
                mode: MountMode::Resume(None),
                ..
            }
        ));

        down1_tx
            .send(encode_downstream(&DownstreamRecord::Mounted { mount_id: 1 }).unwrap())
            .unwrap();
        down1_tx
            .send(
                encode_downstream(&DownstreamRecord::ResumeStarted {
                    mount_id: 1,
                    cursor: TerminalResumeCursor {
                        id: String::from("daemon-a:t7"),
                        offset: 0,
                    },
                    snapshot: true,
                })
                .unwrap(),
            )
            .unwrap();
        down1_tx
            .send(
                encode_downstream(&DownstreamRecord::Control {
                    mount_id: 1,
                    epoch: 1,
                    take_id: 1,
                    take: TakeResult::Taken,
                    grid: Some(TerminalGrid { cols: 80, rows: 24 }),
                    owner: ControlOwner::SelfOwned,
                    viewers: vec![],
                })
                .unwrap(),
            )
            .unwrap();
        let part1 = b"ready000000010002";
        down1_tx
            .send(
                encode_downstream(&DownstreamRecord::Output {
                    mount_id: 1,
                    data: part1.to_vec(),
                })
                .unwrap(),
            )
            .unwrap();

        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if pane.grid_text().unwrap().text.contains("ready000000010002") {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        assert_eq!(
            pane.resume_cursor(),
            Some(TerminalResumeCursor {
                id: String::from("daemon-a:t7"),
                offset: part1.len() as u64,
            })
        );

        // Gate input while disconnected (DP-001 / DP-024).
        pane.set_input_gated(true);
        assert_eq!(pane.send_text("SHOULD_NOT_LEAK"), 0);

        // Simulate daemon restart: drop stream 1 and reattach stream 2 in-place on the SAME session!
        drop(down1_tx);

        let (up2_tx, mut up2_rx) = mpsc::unbounded_channel();
        let (down2_tx, down2_rx) = mpsc::unbounded_channel();
        down2_tx
            .send(
                encode_downstream(&DownstreamRecord::Hello {
                    version: TERMINAL_RECORDS_VERSION,
                    max_record_bytes: 65_536,
                })
                .unwrap(),
            )
            .unwrap();

        session
            .reattach_streams(
                Box::new(FakeStream {
                    upstream_tx: up2_tx,
                    downstream_rx: AsyncMutex::new(down2_rx),
                }),
                None,
            )
            .await
            .unwrap();

        let mut up2_dec = RecordDecoder::<UpstreamRecord>::upstream();
        let resume_mount = read_upstream(&mut up2_rx, &mut up2_dec).await;
        assert!(matches!(
            resume_mount,
            UpstreamRecord::Mount {
                mount_id: 1,
                grid: TerminalGrid { cols: 80, rows: 24 },
                mode: MountMode::Resume(Some(TerminalResumeCursor { ref id, offset })),
                ..
            } if id == "daemon-a:t7" && offset == part1.len() as u64
        ));

        // Replacement daemon sends Mounted + ResumeStarted(snapshot=false) + delta bytes.
        down2_tx
            .send(encode_downstream(&DownstreamRecord::Mounted { mount_id: 1 }).unwrap())
            .unwrap();
        down2_tx
            .send(
                encode_downstream(&DownstreamRecord::ResumeStarted {
                    mount_id: 1,
                    cursor: TerminalResumeCursor {
                        id: String::from("daemon-b:t7"),
                        offset: part1.len() as u64,
                    },
                    snapshot: false,
                })
                .unwrap(),
            )
            .unwrap();
        let part2 = b"00030004<END>";
        down2_tx
            .send(
                encode_downstream(&DownstreamRecord::Output {
                    mount_id: 1,
                    data: part2.to_vec(),
                })
                .unwrap(),
            )
            .unwrap();

        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if pane.grid_text().unwrap().text.contains("<END>") {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        let text = pane.grid_text().unwrap().text;
        assert!(text.contains("ready00000001000200030004<END>"));
        assert_eq!(text.matches("ready").count(), 1);
        assert_eq!(pane.view_model().resumed_count, 1);

        // Ungate input and verify same Arc<TerminalPane> identity was preserved.
        pane.set_input_gated(false);
        assert!(Arc::ptr_eq(
            &pane,
            &session.pane(&PaneId::from_static("pane-0")).unwrap()
        ));

        session.shutdown().await;
    }

    type Upstream = (
        mpsc::UnboundedReceiver<Vec<u8>>,
        RecordDecoder<UpstreamRecord>,
    );

    fn fake_stream() -> (Box<FakeStream>, mpsc::UnboundedSender<Vec<u8>>, Upstream) {
        let (up_tx, up_rx) = mpsc::unbounded_channel();
        let (down_tx, down_rx) = mpsc::unbounded_channel();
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
        (stream, down_tx, (up_rx, RecordDecoder::upstream()))
    }

    fn send_down(tx: &mpsc::UnboundedSender<Vec<u8>>, record: &DownstreamRecord) {
        tx.send(encode_downstream(record).unwrap()).unwrap();
    }

    /// Every upstream record sent until the stream stays quiet for 200 ms.
    async fn drain_upstream(upstream: &mut Upstream) -> Vec<UpstreamRecord> {
        let (rx, decoder) = upstream;
        let mut records = Vec::new();
        while let Ok(Some(chunk)) =
            tokio::time::timeout(Duration::from_millis(200), rx.recv()).await
        {
            records.extend(decoder.push(&chunk).unwrap());
        }
        records
    }

    /// Mounts one pane that holds control at 100x30, then replaces its records stream.
    async fn controlled_pane_reconnects(
        hide_before_reconnect: bool,
    ) -> (
        TerminalSession,
        mpsc::UnboundedSender<Vec<u8>>,
        Vec<UpstreamRecord>,
        Upstream,
    ) {
        let (stream1, down1, mut up1) = fake_stream();
        let session = TerminalSession::from_streams(stream1, None).await.unwrap();
        let pane = session
            .mount_pane(
                TerminalPaneConfig::new(
                    PaneId::from_static("pane-0"),
                    TerminalAddress {
                        environment_id: EnvironmentId::from_static("env-1"),
                        core_id: CoreId::from_static("core-1"),
                        terminal_id: TerminalId::from_static("t7"),
                    },
                    GridSize::new(100, 30),
                ),
                TerminalStreamPriority::Interactive,
            )
            .unwrap();
        pane.take_control();
        send_down(&down1, &DownstreamRecord::Mounted { mount_id: 1 });
        send_down(
            &down1,
            &DownstreamRecord::Control {
                mount_id: 1,
                epoch: 2,
                take_id: 1,
                take: TakeResult::Taken,
                grid: Some(TerminalGrid {
                    cols: 100,
                    rows: 30,
                }),
                owner: ControlOwner::SelfOwned,
                viewers: vec![],
            },
        );
        let first = drain_upstream(&mut up1).await;
        assert!(
            first.iter().any(|r| matches!(
                r,
                UpstreamRecord::Take {
                    resume: false,
                    cols: 100,
                    rows: 30,
                    ..
                }
            )),
            "the focused pane takes control at its measured grid: {first:?}"
        );
        assert_eq!(
            pane.view_model().control_state,
            sigo_terminal_machine::ControlPhase::Controlled
        );
        if hide_before_reconnect {
            pane.set_visible(false);
        }

        let (stream2, down2, mut up2) = fake_stream();
        drop(down1);
        session.reattach_streams(stream2, None).await.unwrap();
        let remount = drain_upstream(&mut up2).await;
        send_down(&down2, &DownstreamRecord::Mounted { mount_id: 1 });
        send_down(
            &down2,
            &DownstreamRecord::Control {
                mount_id: 1,
                epoch: 2,
                take_id: 0,
                take: TakeResult::None,
                grid: None,
                owner: ControlOwner::None,
                viewers: vec![],
            },
        );
        let mut after_ack = remount;
        after_ack.extend(drain_upstream(&mut up2).await);
        (session, down2, after_ack, up2)
    }

    #[tokio::test]
    async fn reconnect_inside_grace_resumes_control_with_zero_resize_and_zero_input() {
        let (session, down2, records, mut up2) = controlled_pane_reconnects(false).await;
        assert!(
            matches!(
                records.as_slice(),
                [
                    UpstreamRecord::Mount { visible: true, .. },
                    UpstreamRecord::Take {
                        resume: true,
                        cols: 100,
                        rows: 30,
                        ..
                    },
                ]
            ),
            "a returning holder only remounts and resumes: {records:?}"
        );
        let UpstreamRecord::Take { take_id, .. } = records[1] else {
            unreachable!()
        };
        send_down(
            &down2,
            &DownstreamRecord::Control {
                mount_id: 1,
                epoch: 3,
                take_id,
                take: TakeResult::Taken,
                grid: Some(TerminalGrid {
                    cols: 100,
                    rows: 30,
                }),
                owner: ControlOwner::SelfOwned,
                viewers: vec![],
            },
        );
        let after_resume = drain_upstream(&mut up2).await;
        assert!(
            after_resume.is_empty(),
            "resuming sends no resize, cell, or input: {after_resume:?}"
        );
        assert_eq!(
            session
                .pane(&PaneId::from_static("pane-0"))
                .unwrap()
                .view_model()
                .control_state,
            sigo_terminal_machine::ControlPhase::Controlled
        );
        session.shutdown().await;
    }

    #[tokio::test]
    async fn hidden_holder_remounts_hidden_and_does_not_take() {
        let (session, _down2, records, _up2) = controlled_pane_reconnects(true).await;
        assert!(
            matches!(
                records.as_slice(),
                [UpstreamRecord::Mount { visible: false, .. }]
            ),
            "a hidden pane remounts hidden and stays Observing: {records:?}"
        );
        session.shutdown().await;
    }

    #[tokio::test]
    async fn another_device_holding_control_keeps_it_across_reconnect() {
        let (session, down2, records, mut up2) = controlled_pane_reconnects(false).await;
        let Some(UpstreamRecord::Take { take_id, .. }) = records.get(1).cloned() else {
            panic!("expected a resume take: {records:?}");
        };
        send_down(
            &down2,
            &DownstreamRecord::Control {
                mount_id: 1,
                epoch: 4,
                take_id,
                take: TakeResult::Conflict,
                grid: None,
                owner: ControlOwner::Other {
                    holder: ControlHolder::Device {
                        name: Some(String::from("iPhone")),
                    },
                    same_device: false,
                },
                viewers: vec![],
            },
        );
        assert_eq!(drain_upstream(&mut up2).await, Vec::<UpstreamRecord>::new());
        let vm = session
            .pane(&PaneId::from_static("pane-0"))
            .unwrap()
            .view_model();
        assert_eq!(
            vm.control_state,
            sigo_terminal_machine::ControlPhase::Observing
        );
        assert_eq!(vm.other_holder.as_deref(), Some("iPhone"));
        session.shutdown().await;
    }
}
