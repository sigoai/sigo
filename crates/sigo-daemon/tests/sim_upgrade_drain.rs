//! In-process virtual-time simulations for hot-upgrade drain, frame-boundary terminal handoff,
//! and updater activation rollback (ADR-0082 section 4, ADR-0085 section 3.2).
//!
//! Zero wall-clock sleeps, zero spawned OS processes: terminal handoff uses the lossless resume
//! ring + owner-only `handoff.pb`, and updater rollback runs the production rollback routine
//! against an in-memory fake updater filesystem, fake process table, and fake health probe.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use proptest::prelude::*;
use sigo_host_core::{
    ActivationRollbackPorts, HANDOFF_STATE_FILE, UpdateError, rollback_failed_activation,
};
use sigo_records::records::TerminalGrid;
use sigo_terminal_streams::{
    HANDOFF_FORMAT_VERSION, HandoffCore, HandoffCredit, HandoffEnvelope, HandoffSizeEvent,
    HandoffStream, RESUME_RING_CAPACITY, ResumeRing, ResumeRingSnapshot, take_handoff_file,
    write_handoff_file,
};
use sigo_types::test_support::PropTier;

fn temp_dir(tag: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "sigo-{tag}-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn snapshot_from_handoff(stream: &HandoffStream) -> ResumeRingSnapshot {
    ResumeRingSnapshot {
        start_offset: stream.start_offset,
        end_offset: stream.end_offset,
        bytes: stream.ring_bytes.clone(),
        size_events: stream
            .size_events
            .iter()
            .map(|ev| sigo_terminal_streams::SizeEvent {
                offset: ev.offset,
                grid: TerminalGrid {
                    cols: u16::try_from(ev.cols).unwrap(),
                    rows: u16::try_from(ev.rows).unwrap(),
                },
            })
            .collect(),
        last_evicted_grid: stream.has_last_evicted_grid.then_some(TerminalGrid {
            cols: u16::try_from(stream.last_evicted_cols).unwrap(),
            rows: u16::try_from(stream.last_evicted_rows).unwrap(),
        }),
    }
}

#[test]
fn sim_terminal_handoff_file_roundtrip_preserves_ring_and_core_stream_state() {
    let dir = temp_dir("sim-handoff");
    let ring = ResumeRing::new(RESUME_RING_CAPACITY);
    let snap = ring.snapshot();
    let envelope = HandoffEnvelope {
        version: HANDOFF_FORMAT_VERSION,
        daemon_id: "sim-daemon".to_owned(),
        generation: 7,
        listener_fd: 12,
        socket_path: "/tmp/daemon.sock".to_owned(),
        cores: vec![HandoffCore {
            socket_path: "/tmp/core.sock".to_owned(),
            core_id: "core-sim".to_owned(),
            has_core_name: true,
            core_name: "local".to_owned(),
            has_core_version: true,
            core_version: "1.0.0".to_owned(),
            framed: true,
            size_control: true,
            features: vec!["size_control".to_owned()],
            methods: vec!["hello".to_owned()],
            next_rpc_id: 99,
            unparsed_inbound: vec![0xde, 0xad, 0xbe, 0xef],
            outstanding_credit: vec![HandoffCredit {
                channel: 3,
                owed_bytes: 4096,
            }],
            fd: 21,
        }],
        streams: vec![HandoffStream {
            stream_id: "stream-1".to_owned(),
            environment_id: "env-sim".to_owned(),
            core_id: "core-sim".to_owned(),
            address: "terminal-1".to_owned(),
            observe_channel: 3,
            pty_pid: 4242,
            pty_created_ms: 1_700_000_000_000,
            cols: 80,
            rows: 24,
            resize_notifications: true,
            size_control: true,
            automatic_input: true,
            start_offset: snap.start_offset,
            end_offset: snap.end_offset,
            ring_bytes: snap.bytes,
            size_events: Vec::<HandoffSizeEvent>::new(),
            has_last_evicted_grid: false,
            last_evicted_cols: 0,
            last_evicted_rows: 0,
            control: Some(sigo_terminal_streams::HandoffControl {
                controller: Some(sigo_terminal_streams::HandoffController::Local(
                    sigo_terminal_streams::HandoffLocal {
                        pid: 4242,
                        start_time_us: 1,
                    },
                )),
                device_name: None,
                holder_is_device: false,
                client_instance: vec![1; 16],
            }),
            resume_scope: "local".to_owned(),
        }],
    };
    let path = write_handoff_file(&dir, &envelope).unwrap();
    let loaded = take_handoff_file(&path).unwrap();
    assert_eq!(loaded, envelope);
    assert!(!path.exists());
    assert_eq!(
        loaded.cores[0].unparsed_inbound,
        vec![0xde, 0xad, 0xbe, 0xef]
    );
    assert_eq!(loaded.cores[0].outstanding_credit[0].owed_bytes, 4096);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn sim_terminal_handoff_cursor_behind_ring_start_falls_back_to_snapshot() {
    let ring_capacity = RESUME_RING_CAPACITY;
    let mut ring = ResumeRing::new(ring_capacity);
    ring.record_size(TerminalGrid { cols: 80, rows: 24 });
    // Sustain more output than the 256 KiB ring can retain across a frame-boundary handoff.
    let chunk = vec![b'x'; 1024];
    for _ in 0..(ring_capacity / chunk.len() + 40) {
        ring.append_data(&chunk);
    }
    assert!(
        ring.start_offset() > 0,
        "ring must have evicted oldest bytes"
    );
    let mut stale_cursor = 0u64;
    assert!(
        !ring.can_resume(stale_cursor),
        "viewer cursor behind ring start must fall back to snapshot"
    );
    stale_cursor = ring.start_offset();
    assert!(ring.can_resume(stale_cursor));

    let snap = ring.snapshot();
    let handoff = HandoffStream {
        stream_id: "stream-overflow".to_owned(),
        environment_id: "env-sim".to_owned(),
        core_id: "core-sim".to_owned(),
        address: "t".to_owned(),
        observe_channel: 1,
        pty_pid: 1,
        pty_created_ms: 0,
        cols: 80,
        rows: 24,
        resize_notifications: false,
        size_control: false,
        automatic_input: false,
        start_offset: snap.start_offset,
        end_offset: snap.end_offset,
        ring_bytes: snap.bytes,
        size_events: snap
            .size_events
            .iter()
            .map(|ev| HandoffSizeEvent {
                offset: ev.offset,
                cols: u32::from(ev.grid.cols),
                rows: u32::from(ev.grid.rows),
            })
            .collect(),
        has_last_evicted_grid: snap.last_evicted_grid.is_some(),
        last_evicted_cols: snap.last_evicted_grid.map_or(0, |g| u32::from(g.cols)),
        last_evicted_rows: snap.last_evicted_grid.map_or(0, |g| u32::from(g.rows)),
        control: None,
        resume_scope: "local".to_owned(),
    };
    let adopted = ResumeRing::from_snapshot(ring_capacity, snapshot_from_handoff(&handoff));
    assert_eq!(adopted.start_offset(), ring.start_offset());
    assert_eq!(adopted.end_offset(), ring.end_offset());
    assert!(!adopted.can_resume(0));
    assert!(adopted.can_resume(ring.start_offset()));
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Sim))]
    #[test]
    fn sim_terminal_handoff_frame_boundary_roundtrip_has_zero_lost_or_duplicated_bytes(
        chunks in proptest::collection::vec(proptest::collection::vec(any::<u8>(), 1..24), 4..40),
        split_at in 1usize..40,
    ) {
        let split = split_at.min(chunks.len());
        let capacity = RESUME_RING_CAPACITY;
        let mut ring = ResumeRing::new(capacity);
        let mut reference = Vec::new();
        let mut size_events = Vec::new();
        let mut cols = 80u16;
        let rows = 24u16;
        for (idx, chunk) in chunks[..split].iter().enumerate() {
            ring.append_data(chunk);
            reference.extend_from_slice(chunk);
            if idx % 3 == 0 {
                cols = cols.saturating_add(1);
                let grid = TerminalGrid { cols, rows };
                ring.record_size(grid);
                size_events.push(HandoffSizeEvent {
                    offset: ring.end_offset(),
                    cols: u32::from(grid.cols),
                    rows: u32::from(grid.rows),
                });
            }
        }
        let exported = ring.snapshot();
        let stream = HandoffStream {
            stream_id: "stream-prop".to_owned(),
            environment_id: "env-sim".to_owned(),
            core_id: "core-sim".to_owned(),
            address: "t".to_owned(),
            observe_channel: 1,
            pty_pid: 1,
            pty_created_ms: 0,
            cols: 80,
            rows: 24,
            resize_notifications: false,
            size_control: false,
            automatic_input: false,
            start_offset: exported.start_offset,
            end_offset: exported.end_offset,
            ring_bytes: exported.bytes.clone(),
            size_events: size_events.clone(),
            has_last_evicted_grid: exported.last_evicted_grid.is_some(),
            last_evicted_cols: 0,
            last_evicted_rows: 0,
            control: None,
            resume_scope: "local".to_owned(),
        };
        let mut adopted = ResumeRing::from_snapshot(capacity, snapshot_from_handoff(&stream));
        prop_assert_eq!(adopted.end_offset(), exported.end_offset);
        for chunk in &chunks[split..] {
            adopted.append_data(chunk);
            reference.extend_from_slice(chunk);
        }
        // Total output stays below ring capacity for the property case range? Not guaranteed with
        // 40 chunks * 23 bytes = 920 bytes << 256 KiB, so no eviction occurred.
        let all = adopted.read_bytes(0, reference.len() + 1).expect("full history retained");
        prop_assert_eq!(&all, &reference);
        let mid = export_mid_cursor(&exported);
        prop_assert!(adopted.can_resume(mid));
        prop_assert_eq!(&adopted.read_bytes(mid, usize::MAX).unwrap(), &reference[usize::try_from(mid).unwrap()..]);
    }
}

fn export_mid_cursor(snapshot: &ResumeRingSnapshot) -> u64 {
    snapshot.start_offset + (snapshot.bytes.len() / 2) as u64
}

struct FakeRollbackState {
    current_link: Option<String>,
    handoff_exists: bool,
    health: Vec<(String, String, String)>,
    terminated: Vec<u32>,
    exited: Vec<u32>,
    spawned: Vec<(String, Option<u16>)>,
    old_still_serving: bool,
    existing_executables: HashSet<PathBuf>,
    next_pid: u32,
}

struct FakeRollbackPorts {
    state: Arc<Mutex<FakeRollbackState>>,
}

impl ActivationRollbackPorts for FakeRollbackPorts {
    fn remove_handoff(&self) {
        self.state.lock().unwrap().handoff_exists = false;
    }

    fn record_failure_health(&self, candidate_version: &str, reason: &str) {
        self.state.lock().unwrap().health.push((
            candidate_version.to_owned(),
            "upgrade_candidate_unhealthy".to_owned(),
            reason.to_owned(),
        ));
    }

    fn swap_current_link(&self, target_rel: &str) {
        self.state.lock().unwrap().current_link = Some(target_rel.to_owned());
    }

    fn remove_current_link(&self) {
        self.state.lock().unwrap().current_link = None;
    }

    fn candidate_exists(&self, executable: &Path) -> bool {
        self.state
            .lock()
            .unwrap()
            .existing_executables
            .contains(executable)
    }

    fn old_still_serving(
        &self,
        _old_pid: u32,
    ) -> std::pin::Pin<Box<dyn Future<Output = bool> + Send>> {
        let alive = self.state.lock().unwrap().old_still_serving;
        Box::pin(async move { alive })
    }

    fn terminate_candidate(&self, pid: u32) -> std::pin::Pin<Box<dyn Future<Output = ()> + Send>> {
        self.state.lock().unwrap().terminated.push(pid);
        Box::pin(async {})
    }

    fn wait_process_exit(&self, pid: u32) -> std::pin::Pin<Box<dyn Future<Output = ()> + Send>> {
        self.state.lock().unwrap().exited.push(pid);
        Box::pin(async {})
    }

    fn spawn_previous(
        &self,
        executable: &Path,
        _state_dir: &Path,
        port: Option<u16>,
    ) -> Result<u32, std::io::Error> {
        let mut state = self.state.lock().unwrap();
        state
            .spawned
            .push((executable.to_string_lossy().into_owned(), port));
        state.next_pid += 1;
        Ok(state.next_pid)
    }

    fn wait_for_healthy(
        &self,
        _old_pid: u32,
        _expected_pid: u32,
        _expected_version: Option<String>,
    ) -> std::pin::Pin<Box<dyn Future<Output = bool> + Send>> {
        Box::pin(async { true })
    }
}

fn fake_ports(old_still_serving: bool) -> (FakeRollbackPorts, Arc<Mutex<FakeRollbackState>>) {
    let state = Arc::new(Mutex::new(FakeRollbackState {
        current_link: Some("versions/1.1.0".to_owned()),
        handoff_exists: true,
        health: Vec::new(),
        terminated: Vec::new(),
        exited: Vec::new(),
        spawned: Vec::new(),
        old_still_serving,
        existing_executables: HashSet::from([PathBuf::from("/store/versions/1.0.0/sigo")]),
        next_pid: 500,
    }));
    (
        FakeRollbackPorts {
            state: Arc::clone(&state),
        },
        state,
    )
}

#[tokio::test(start_paused = true)]
async fn sim_updater_activation_failures_rollback_current_handoff_health_and_previous_binary() {
    let state_dir = PathBuf::from("/state");
    let prev_exe = PathBuf::from("/store/versions/1.0.0/sigo");
    let cases = [
        (
            "spawn_failed",
            None,
            "Failed to spawn replacement daemon: No such file or directory",
        ),
        (
            "crash_before_hello",
            Some(600),
            "Replacement daemon process (PID 600) exited before serving.",
        ),
        (
            "stale_version_hello",
            Some(601),
            "replacement daemon reported version '1.0.0', expected '1.1.0'",
        ),
        (
            "corrupt_handoff",
            Some(602),
            "Invalid handoff state: failed to decode handoff.pb",
        ),
    ];
    for (label, candidate_pid, reason) in cases {
        let (ports, state) = fake_ports(false);
        let err = rollback_failed_activation(
            &ports,
            &state_dir,
            "1.1.0",
            Some("versions/1.0.0"),
            Some(&prev_exe),
            None,
            Some(4123),
            4100,
            candidate_pid,
            reason.to_owned(),
        )
        .await;
        match err {
            UpdateError::CutoverFailed {
                candidate,
                rolled_back_to,
                detail,
                previous_serves,
            } => {
                assert_eq!(candidate, "1.1.0", "{label}");
                assert_eq!(rolled_back_to.as_deref(), Some("1.0.0"), "{label}");
                assert_eq!(detail, reason, "{label}");
                assert!(previous_serves, "{label}");
            }
            other => panic!("{label}: unexpected error {other:?}"),
        }
        let state = state.lock().unwrap();
        assert_eq!(
            state.current_link.as_deref(),
            Some("versions/1.0.0"),
            "{label}"
        );
        assert!(
            !state.handoff_exists,
            "{label}: stale handoff.pb must be removed"
        );
        assert_eq!(state.health.len(), 1, "{label}");
        assert_eq!(state.health[0].0, "1.1.0", "{label}");
        assert_eq!(state.health[0].1, "upgrade_candidate_unhealthy", "{label}");
        assert_eq!(state.health[0].2, reason, "{label}");
        assert_eq!(
            state.terminated,
            candidate_pid.into_iter().collect::<Vec<_>>(),
            "{label}"
        );
        assert_eq!(
            state.spawned,
            vec![("/store/versions/1.0.0/sigo".to_owned(), Some(4123))],
            "{label}: previous executable must be relaunched on its original port"
        );
        assert!(!state.handoff_exists, "{label}");
        let _ = HANDOFF_STATE_FILE;
    }
}

#[tokio::test(start_paused = true)]
async fn sim_updater_rollback_without_previous_link_removes_current_and_uses_fallback() {
    let (ports, state) = fake_ports(false);
    let fallback = PathBuf::from("/store/bootstrap/sigo");
    state
        .lock()
        .unwrap()
        .existing_executables
        .insert(fallback.clone());
    state.lock().unwrap().current_link = Some("versions/1.2.0".to_owned());
    let _ = rollback_failed_activation(
        &ports,
        Path::new("/state"),
        "1.2.0",
        None,
        None,
        Some(&fallback),
        None,
        4100,
        None,
        "replacement failed health check".to_owned(),
    )
    .await;
    let state = state.lock().unwrap();
    assert_eq!(state.current_link, None);
    assert!(!state.handoff_exists);
    assert_eq!(state.exited, vec![4100]);
    assert_eq!(
        state.spawned,
        vec![("/store/bootstrap/sigo".to_owned(), None)]
    );
}
