//! Black-box contract tests for the resume ring public facade.

use sigo_records::records::{DownstreamRecord, TerminalGrid, decode_downstream};
use sigo_terminal_streams::{RESUME_RING_CAPACITY, ResumeRing};

#[test]
fn ring_never_exceeds_fixed_capacity_and_tracks_monotonic_offsets() {
    let mut ring = ResumeRing::new(RESUME_RING_CAPACITY);
    let chunk = vec![b'A'; 4096];
    for i in 0..200u64 {
        ring.append_data(&chunk);
        assert_eq!(ring.end_offset(), (i + 1) * 4096);
        assert!(ring.len() <= RESUME_RING_CAPACITY);
    }
    assert!(!ring.can_resume(0));
    assert_eq!(ring.end_offset(), 200 * 4096);
    assert_eq!(ring.start_offset(), 200 * 4096 - 256 * 1024);
    assert!(!ring.can_resume(ring.start_offset() - 1));
    assert!(ring.can_resume(ring.start_offset()));
    assert!(ring.can_resume(ring.end_offset()));
    assert!(!ring.can_resume(ring.end_offset() + 1));
}

#[test]
fn ring_encodes_chunks_across_wrap_and_stops_at_size_boundaries() {
    let mut ring = ResumeRing::new(16);
    ring.record_size(TerminalGrid { cols: 80, rows: 24 });
    ring.append_data(b"0123456789");
    ring.record_size(TerminalGrid {
        cols: 100,
        rows: 30,
    });
    ring.append_data(b"abcdefghij");
    let mut buf = Vec::new();
    let n1 = ring.encode_chunk_into(7, 4, 64, &mut buf).unwrap().unwrap();
    assert_eq!(n1, 6);
    assert_eq!(
        decode_downstream(&buf).unwrap(),
        DownstreamRecord::Output {
            mount_id: 7,
            data: b"456789".to_vec()
        }
    );
    buf.clear();
    let n2 = ring
        .encode_chunk_into(7, 10, 64, &mut buf)
        .unwrap()
        .unwrap();
    assert_eq!(n2, 10);
    assert_eq!(
        decode_downstream(&buf).unwrap(),
        DownstreamRecord::Output {
            mount_id: 7,
            data: b"abcdefghij".to_vec()
        }
    );
}

#[test]
fn snapshot_roundtrip_preserves_ring_and_sizes() {
    let mut ring = ResumeRing::new(64);
    ring.record_size(TerminalGrid { cols: 80, rows: 24 });
    ring.append_data(b"hello ");
    ring.record_size(TerminalGrid {
        cols: 120,
        rows: 40,
    });
    ring.append_data(b"world!");
    let snap = ring.snapshot();
    let restored = ResumeRing::from_snapshot(64, snap);
    assert_eq!(restored.start_offset(), 0);
    assert_eq!(restored.end_offset(), 12);
    assert_eq!(restored.read_bytes(0, 64).unwrap(), b"hello world!");
    assert_eq!(
        restored.grid_at(0),
        Some(TerminalGrid { cols: 80, rows: 24 })
    );
    assert_eq!(
        restored.grid_at(6),
        Some(TerminalGrid {
            cols: 120,
            rows: 40
        })
    );
}
