//! Property tests for the 256 KiB resume ring (ADR-0085 section 2, P0 item 3).

use proptest::collection::vec;
use proptest::prelude::*;
use sigo_records::records::{DownstreamRecord, TerminalGrid, decode_downstream};
use sigo_terminal_streams::{
    MAX_RING_READ_CHUNK, RESUME_RING_CAPACITY, ResumeRing, ResumeRingSnapshot, SizeEvent,
};
use sigo_types::test_support::PropTier;

fn grid() -> impl Strategy<Value = TerminalGrid> {
    (1u16..=240, 1u16..=120).prop_map(|(cols, rows)| TerminalGrid { cols, rows })
}

fn capacity() -> impl Strategy<Value = usize> {
    prop_oneof![
        4 => 1usize..=64,
        2 => 65usize..=1024,
        1 => Just(RESUME_RING_CAPACITY),
    ]
}

#[derive(Debug, Clone)]
enum Op {
    Append(Vec<u8>),
    Size(TerminalGrid),
    SnapshotRestore,
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        6 => vec(any::<u8>(), 0..=256).prop_map(Op::Append),
        1 => (any::<u8>(), 0..=4200usize).prop_map(|(b, n)| Op::Append(vec![b; n])),
        2 => grid().prop_map(Op::Size),
        2 => Just(Op::SnapshotRestore),
    ]
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]

    #[test]
    fn prop_resume_ring_matches_unbounded_reference_log(cap in capacity(), ops in vec(op(), 0..48), max_read in 1usize..=MAX_RING_READ_CHUNK) {
        let mut ring = ResumeRing::new(cap);
        let mut reference: Vec<u8> = Vec::new();
        let effective_cap = cap.max(1);

        for operation in ops {
            match operation {
                Op::Append(data) => {
                    ring.append_data(&data);
                    reference.extend_from_slice(&data);
                    let end = reference.len() as u64;
                    let start = end.saturating_sub(effective_cap as u64);
                    prop_assert_eq!(ring.end_offset(), end);
                    prop_assert_eq!(ring.start_offset(), start);
                    prop_assert_eq!(ring.len() as u64, end - start);
                    prop_assert!(ring.len() <= effective_cap);
                    prop_assert!(
                        ring.buffer_capacity() <= effective_cap,
                        "ring capacity {} exceeded limit {}",
                        ring.buffer_capacity(),
                        effective_cap
                    );
                    prop_assert_eq!(
                        ring.snapshot().bytes,
                        reference[usize::try_from(start).unwrap()..].to_vec()
                    );
                }
                Op::Size(size) => {
                    ring.record_size(size);
                    prop_assert_eq!(ring.current_grid(), Some(size));
                }
                Op::SnapshotRestore => {
                    let snap = ring.snapshot();
                    let restored = ResumeRing::from_snapshot(cap, snap.clone());
                    prop_assert_eq!(restored.snapshot(), snap);
                    ring = restored;
                }
            }

            // Exact `can_resume(cursor)` boundary and snapshot parity against the reference log.
            let start = ring.start_offset();
            let end = ring.end_offset();
            prop_assert!(ring.can_resume(start));
            prop_assert!(ring.can_resume(end));
            if start > 0 {
                prop_assert!(!ring.can_resume(start - 1));
            }
            prop_assert!(!ring.can_resume(end + 1));
            let mid = start + (end - start) / 2;
            prop_assert!(ring.can_resume(mid));
            prop_assert_eq!(
                ring.read_bytes(mid, usize::MAX).unwrap_or_default(),
                reference[usize::try_from(mid).unwrap()..].to_vec()
            );
            if start > 0 {
                prop_assert_eq!(ring.read_bytes(start - 1, 1), None);
            }

            // Exact byte and SizeEvent interleaving in `encode_chunk_into`.
            let snap = ring.snapshot();
            let mut cursor = snap.start_offset;
            let expected_bytes = &reference[usize::try_from(snap.start_offset).unwrap()..usize::try_from(snap.end_offset).unwrap()];
            while cursor < snap.end_offset {
                let next_size = ring.next_size_after(cursor, false).map(|ev| ev.offset);
                let mut expected_len = usize::try_from(snap.end_offset - cursor).unwrap();
                expected_len = expected_len.min(max_read).min(MAX_RING_READ_CHUNK);
                if let Some(next) = next_size {
                    expected_len = expected_len.min(usize::try_from(next - cursor).unwrap());
                }
                let mut out = Vec::new();
                let encoded = ring.encode_chunk_into(42, cursor, max_read, &mut out).expect("encode");
                prop_assert_eq!(encoded, Some(expected_len));
                match decode_downstream(&out).expect("decode") {
                    DownstreamRecord::Output { mount_id, data } => {
                        prop_assert_eq!(mount_id, 42);
                        let offset = usize::try_from(cursor - snap.start_offset).unwrap();
                        prop_assert_eq!(data, expected_bytes[offset..offset + expected_len].to_vec());
                    }
                    other => prop_assert!(false, "unexpected record {other:?}"),
                }
                cursor += expected_len as u64;
            }
            let mut out = Vec::new();
            prop_assert_eq!(ring.encode_chunk_into(42, snap.end_offset, max_read, &mut out).unwrap(), None);
        }
    }

    #[test]
    fn prop_resume_ring_oversize_snapshot_preserves_tail_and_last_evicted_grid(
        cap in 1usize..=512,
        total_len in 1usize..=4096,
        prefix_grid in grid(),
        evicted_grid in grid(),
        kept_grid in grid(),
        has_initial_grid in any::<bool>(),
    ) {
        let bytes: Vec<u8> = (0..total_len).map(|i| u8::try_from(i % 251).unwrap()).collect();
        let start_offset = 10_000u64;
        let end_offset = start_offset + total_len as u64;
        let size_events = vec![
            SizeEvent { offset: start_offset - 1, grid: evicted_grid },
            SizeEvent { offset: start_offset, grid: prefix_grid },
            SizeEvent { offset: end_offset, grid: kept_grid },
        ];
        let snapshot = ResumeRingSnapshot {
            start_offset,
            end_offset,
            bytes,
            size_events,
            last_evicted_grid: has_initial_grid.then_some(evicted_grid),
        };
        let restored = ResumeRing::from_snapshot(cap, snapshot);
        let kept = total_len.min(cap);
        let expected_start = end_offset - kept as u64;
        prop_assert_eq!(restored.start_offset(), expected_start);
        prop_assert_eq!(restored.end_offset(), end_offset);
        prop_assert_eq!(restored.len(), kept);
        let original_tail = (total_len - kept..total_len)
            .map(|i| u8::try_from(i % 251).unwrap())
            .collect::<Vec<_>>();
        prop_assert_eq!(
            restored.read_bytes(expected_start, usize::MAX).unwrap(),
            original_tail
        );
        // Over-capacity restore evicts the prefix event; a fitting restore keeps it.
        let expected_evicted = if kept < total_len { prefix_grid } else { evicted_grid };
        prop_assert_eq!(restored.grid_at(expected_start - 1), Some(expected_evicted));
        prop_assert_eq!(restored.grid_at(expected_start), Some(prefix_grid));
        prop_assert_eq!(restored.grid_at(end_offset), Some(kept_grid));
        }
}

#[test]
fn ring_256k_never_doubles_to_512k() {
    let mut ring = ResumeRing::new(RESUME_RING_CAPACITY);
    for _ in 0..200 {
        ring.append_data(&vec![b'A'; 4096]);
        assert!(ring.len() <= RESUME_RING_CAPACITY);
        assert!(ring.buffer_capacity() <= RESUME_RING_CAPACITY + 64);
    }
}
