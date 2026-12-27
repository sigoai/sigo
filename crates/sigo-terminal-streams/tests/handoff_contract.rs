//! Black-box contract tests for owner-only handoff persistence and handoff DTOs.

use std::fs;
use std::path::PathBuf;

use sigo_records::records::TerminalGrid;
use sigo_terminal_streams::{
    HANDOFF_FORMAT_VERSION, HandoffControl, HandoffController, HandoffCore, HandoffCredit,
    HandoffDevice, HandoffEnvelope, HandoffGridError, HandoffSizeEvent, HandoffStream,
    HandoffStreamExt, SizeEvent, take_handoff_file, write_handoff_file,
};

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&dir).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
    }
    dir
}

#[test]
fn handoff_file_roundtrip_is_owner_only_and_deleted_on_take() {
    let dir = temp_dir("sigo-handoff");
    let envelope = HandoffEnvelope {
        version: HANDOFF_FORMAT_VERSION,
        daemon_id: "d-1".to_owned(),
        generation: 2,
        listener_fd: 7,
        socket_path: dir.join("daemon.sock").to_string_lossy().into_owned(),
        cores: vec![HandoffCore {
            socket_path: "/tmp/hc.sock".to_owned(),
            core_id: "core-1".to_owned(),
            has_core_name: true,
            core_name: "local".to_owned(),
            has_core_version: true,
            core_version: "0.1.23".to_owned(),
            framed: true,
            size_control: true,
            features: vec!["size_control".to_owned()],
            methods: vec!["hello".to_owned()],
            next_rpc_id: 42,
            unparsed_inbound: vec![1, 2, 3],
            outstanding_credit: vec![HandoffCredit {
                channel: 5,
                owed_bytes: 128,
            }],
            fd: 9,
        }],
        streams: vec![HandoffStream {
            stream_id: "s-1".to_owned(),
            environment_id: "env-1".to_owned(),
            core_id: "core-1".to_owned(),
            address: "t1".to_owned(),
            observe_channel: 5,
            pty_pid: 1234,
            pty_created_ms: 9999,
            cols: 80,
            rows: 24,
            resize_notifications: true,
            size_control: true,
            automatic_input: true,
            start_offset: 100,
            end_offset: 105,
            ring_bytes: b"hello".to_vec(),
            size_events: vec![HandoffSizeEvent {
                offset: 100,
                cols: 80,
                rows: 24,
            }],
            has_last_evicted_grid: false,
            last_evicted_cols: 0,
            last_evicted_rows: 0,
            control: Some(HandoffControl {
                controller: Some(HandoffController::Device(HandoffDevice {
                    device_id: "device-1".to_owned(),
                    enrollment: 7,
                })),
                device_name: Some("Phone".to_owned()),
                holder_is_device: true,
                client_instance: vec![1; 16],
            }),
            resume_scope: "device:device-1:7".to_owned(),
        }],
    };
    let path = write_handoff_file(&dir, &envelope).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::symlink_metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }
    let loaded = take_handoff_file(&path).unwrap();
    assert_eq!(loaded, envelope);
    assert!(!path.exists());
    let _ = fs::remove_dir_all(&dir);
}

fn sized_stream(cols: u32, rows: u32) -> HandoffStream {
    HandoffStream {
        cols,
        rows,
        size_events: vec![HandoffSizeEvent {
            offset: 100,
            cols: 120,
            rows: 40,
        }],
        has_last_evicted_grid: true,
        last_evicted_cols: 100,
        last_evicted_rows: 30,
        ..HandoffStream::default()
    }
}

#[test]
fn handoff_stream_grids_parse_u16_dimensions() {
    let grids = sized_stream(80, 24).grids().unwrap();
    assert_eq!(grids.grid, TerminalGrid { cols: 80, rows: 24 });
    assert_eq!(
        grids.size_events,
        vec![SizeEvent {
            offset: 100,
            grid: TerminalGrid {
                cols: 120,
                rows: 40
            },
        }]
    );
    assert_eq!(
        grids.last_evicted_grid,
        Some(TerminalGrid {
            cols: 100,
            rows: 30
        })
    );

    let mut without_evicted = sized_stream(80, 24);
    without_evicted.has_last_evicted_grid = false;
    without_evicted.last_evicted_cols = u32::MAX;
    assert_eq!(without_evicted.grids().unwrap().last_evicted_grid, None);
}

#[test]
fn handoff_stream_grids_reject_dimensions_beyond_u16() {
    assert_eq!(
        sized_stream(65_536, 24).grids(),
        Err(HandoffGridError {
            cols: 65_536,
            rows: 24
        })
    );

    let mut oversized_event = sized_stream(80, 24);
    oversized_event.size_events = vec![HandoffSizeEvent {
        offset: 100,
        cols: 120,
        rows: u32::MAX,
    }];
    assert_eq!(
        oversized_event.grids(),
        Err(HandoffGridError {
            cols: 120,
            rows: u32::MAX
        })
    );

    let mut oversized_evicted = sized_stream(80, 24);
    oversized_evicted.last_evicted_cols = 70_000;
    assert_eq!(
        oversized_evicted.grids(),
        Err(HandoffGridError {
            cols: 70_000,
            rows: 30
        })
    );
}
