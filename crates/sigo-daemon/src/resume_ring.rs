//! Fixed-cap 256 KiB resume ring addressed by monotonic absolute `u64` byte offsets (ADR-0072).
//!
//! Designed to stay strictly within the Stage 5 memory budget (`<= 400 KiB` idle, `<= 640 KiB`
//! sustained output per attached terminal):
//! - Starts small (`4 KiB`) so idle attached terminals consume minimal memory.
//! - Never doubles past `RESUME_RING_CAPACITY` (`256 KiB`): old bytes are evicted BEFORE
//!   appending new bytes so `VecDeque` never reallocates to 512 KiB.
//! - Encodes downstream `0x44 output` records directly from `VecDeque::as_slices()` into a
//!   caller-owned reusable buffer without intermediate `Vec` copies.

use std::collections::VecDeque;

use sigo_records::records::{
    TerminalGrid, TerminalRecordError, encode_downstream_output_slices_into,
};

/// Maximum retained output history per resumable terminal stream (256 KiB).
pub const RESUME_RING_CAPACITY: usize = 256 * 1024;

/// Maximum single output record payload emitted from the ring (32 KiB per SIGO-819).
pub const MAX_RING_READ_CHUNK: usize = 32 * 1024;

/// Initial capacity for idle streams so idle attached terminals stay well below 400 KiB.
const INITIAL_RING_CAPACITY: usize = 4 * 1024;

/// Maximum size-change markers kept within the ring window.
const MAX_SIZE_EVENTS: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SizeEvent {
    pub offset: u64,
    pub grid: TerminalGrid,
}

/// Serializable snapshot of a `ResumeRing` for planned daemon restart handoff.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResumeRingSnapshot {
    pub start_offset: u64,
    pub end_offset: u64,
    pub bytes: Vec<u8>,
    pub size_events: Vec<SizeEvent>,
    pub last_evicted_grid: Option<TerminalGrid>,
}

/// Fixed-capacity byte ring with monotonic `u64` offsets and interleaved PTY size history.
#[derive(Debug)]
pub struct ResumeRing {
    capacity: usize,
    bytes: VecDeque<u8>,
    start_offset: u64,
    end_offset: u64,
    size_events: VecDeque<SizeEvent>,
    last_evicted_grid: Option<TerminalGrid>,
}

impl Default for ResumeRing {
    fn default() -> Self {
        Self::new(RESUME_RING_CAPACITY)
    }
}

impl ResumeRing {
    pub fn new(capacity: usize) -> Self {
        let cap = capacity.max(1);
        let initial = cap.min(INITIAL_RING_CAPACITY);
        let mut bytes = VecDeque::new();
        bytes.reserve_exact(initial);
        Self {
            capacity: cap,
            bytes,
            start_offset: 0,
            end_offset: 0,
            size_events: VecDeque::new(),
            last_evicted_grid: None,
        }
    }

    pub fn from_snapshot(capacity: usize, snapshot: ResumeRingSnapshot) -> Self {
        let cap = capacity.max(1);
        let kept_len = snapshot.bytes.len().min(cap);
        let drop_prefix = snapshot.bytes.len() - kept_len;
        let start_offset = snapshot.start_offset.saturating_add(drop_prefix as u64);
        let end_offset = start_offset.saturating_add(kept_len as u64);
        let mut bytes = VecDeque::new();
        bytes.reserve_exact(kept_len.max(cap.min(INITIAL_RING_CAPACITY)).min(cap));
        bytes.extend(&snapshot.bytes[drop_prefix..]);

        let mut last_evicted_grid = snapshot.last_evicted_grid;
        let mut size_events = VecDeque::new();
        for ev in snapshot.size_events {
            if ev.offset < start_offset {
                last_evicted_grid = Some(ev.grid);
            } else if ev.offset <= end_offset {
                size_events.push_back(ev);
            }
        }

        Self {
            capacity: cap,
            bytes,
            start_offset,
            end_offset,
            size_events,
            last_evicted_grid,
        }
    }

    pub fn snapshot(&self) -> ResumeRingSnapshot {
        let mut bytes = Vec::with_capacity(self.bytes.len());
        let (a, b) = self.bytes.as_slices();
        bytes.extend_from_slice(a);
        bytes.extend_from_slice(b);
        ResumeRingSnapshot {
            start_offset: self.start_offset,
            end_offset: self.end_offset,
            bytes,
            size_events: self.size_events.iter().copied().collect(),
            last_evicted_grid: self.last_evicted_grid,
        }
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    pub fn len(&self) -> usize {
        self.bytes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    pub fn start_offset(&self) -> u64 {
        self.start_offset
    }

    pub fn end_offset(&self) -> u64 {
        self.end_offset
    }

    /// Returns true if `cursor_offset` falls within `[start_offset, end_offset]`.
    pub fn can_resume(&self, cursor_offset: u64) -> bool {
        cursor_offset >= self.start_offset && cursor_offset <= self.end_offset
    }

    /// Appends PTY output bytes, evicting oldest bytes BEFORE pushing so `VecDeque` never doubles
    /// past `self.capacity`.
    pub fn append_data(&mut self, data: &[u8]) {
        if data.is_empty() {
            return;
        }
        let incoming = data.len();
        if incoming >= self.capacity {
            let skip = incoming - self.capacity;
            self.bytes.clear();
            self.ensure_bounded_capacity(self.capacity);
            self.bytes.extend(&data[skip..]);
            self.start_offset = self.end_offset.saturating_add(skip as u64);
            self.end_offset = self.end_offset.saturating_add(incoming as u64);
            self.evict_stale_sizes();
            return;
        }

        let needed = self.bytes.len() + incoming;
        if needed > self.capacity {
            let evict = needed - self.capacity;
            self.bytes.drain(..evict);
            self.start_offset = self.start_offset.saturating_add(evict as u64);
            self.evict_stale_sizes();
        }

        self.ensure_bounded_capacity(self.bytes.len() + incoming);
        self.bytes.extend(data);
        self.end_offset = self.end_offset.saturating_add(incoming as u64);
    }

    fn ensure_bounded_capacity(&mut self, target_len: usize) {
        let clamped = target_len.min(self.capacity);
        if self.bytes.capacity() < clamped {
            // Grow in bounded steps capped strictly at `self.capacity` using `reserve_exact`.
            let next_cap = (self.bytes.capacity().max(INITIAL_RING_CAPACITY) * 2)
                .max(clamped)
                .min(self.capacity);
            let additional = next_cap.saturating_sub(self.bytes.len());
            self.bytes.reserve_exact(additional);
        }
    }

    fn evict_stale_sizes(&mut self) {
        while let Some(front) = self.size_events.front() {
            if front.offset < self.start_offset {
                self.last_evicted_grid = Some(front.grid);
                self.size_events.pop_front();
            } else {
                break;
            }
        }
    }

    /// Records a PTY grid size change at the current `end_offset`.
    pub fn record_size(&mut self, grid: TerminalGrid) {
        if let Some(last) = self.size_events.back_mut()
            && last.offset == self.end_offset
        {
            last.grid = grid;
            return;
        }
        if self.size_events.len() >= MAX_SIZE_EVENTS
            && let Some(old) = self.size_events.pop_front()
        {
            self.last_evicted_grid = Some(old.grid);
        }
        self.size_events.push_back(SizeEvent {
            offset: self.end_offset,
            grid,
        });
    }

    /// Returns the active PTY grid at or before `offset` (if known).
    pub fn grid_at(&self, offset: u64) -> Option<TerminalGrid> {
        let mut grid = self.last_evicted_grid;
        for ev in &self.size_events {
            if ev.offset <= offset {
                grid = Some(ev.grid);
            } else {
                break;
            }
        }
        grid
    }

    /// Returns the latest known PTY grid.
    pub fn current_grid(&self) -> Option<TerminalGrid> {
        self.size_events
            .back()
            .map(|e| e.grid)
            .or(self.last_evicted_grid)
    }

    /// Returns the first size event strictly after `after_offset` (or at `offset` if `inclusive`).
    pub fn next_size_after(&self, offset: u64, inclusive: bool) -> Option<SizeEvent> {
        self.size_events
            .iter()
            .find(|ev| {
                if inclusive {
                    ev.offset >= offset
                } else {
                    ev.offset > offset
                }
            })
            .copied()
    }

    /// Encodes the next chunk of output bytes starting at `cursor_offset` directly into `out` as a
    /// downstream `0x44 output` record, stopping before any later `SizeEvent` offset so size changes
    /// are delivered at exact byte boundaries.
    ///
    /// Returns `Ok(Some(bytes_written))` when data was encoded, `Ok(None)` when caught up.
    pub fn encode_chunk_into(
        &self,
        mount_id: u32,
        cursor_offset: u64,
        max_bytes: usize,
        out: &mut Vec<u8>,
    ) -> Result<Option<usize>, TerminalRecordError> {
        if cursor_offset < self.start_offset || cursor_offset >= self.end_offset {
            return Ok(None);
        }
        let rel_start = (cursor_offset - self.start_offset) as usize;
        let available = self.bytes.len().saturating_sub(rel_start);
        if available == 0 {
            return Ok(None);
        }
        let mut take = available.min(max_bytes).min(MAX_RING_READ_CHUNK);
        if let Some(next_size) = self.next_size_after(cursor_offset, false) {
            let until_size = (next_size.offset - cursor_offset) as usize;
            if until_size > 0 && until_size < take {
                take = until_size;
            }
        }
        if take == 0 {
            return Ok(None);
        }

        let (s1, s2) = self.bytes.as_slices();
        let (part1, part2) = if rel_start < s1.len() {
            let from_s1 = (s1.len() - rel_start).min(take);
            let p1 = &s1[rel_start..rel_start + from_s1];
            let rem = take - from_s1;
            let p2 = &s2[..rem];
            (p1, p2)
        } else {
            let s2_start = rel_start - s1.len();
            (&s2[s2_start..s2_start + take], &[][..])
        };

        encode_downstream_output_slices_into(mount_id, part1, part2, out)?;
        Ok(Some(take))
    }

    /// Reads raw bytes from `cursor_offset` (helper for unit tests and inspection).
    pub fn read_bytes(&self, cursor_offset: u64, max_bytes: usize) -> Option<Vec<u8>> {
        if cursor_offset < self.start_offset || cursor_offset > self.end_offset {
            return None;
        }
        let rel_start = (cursor_offset - self.start_offset) as usize;
        let take = (self.bytes.len().saturating_sub(rel_start)).min(max_bytes);
        let mut out = Vec::with_capacity(take);
        let (s1, s2) = self.bytes.as_slices();
        if rel_start < s1.len() {
            let from_s1 = (s1.len() - rel_start).min(take);
            out.extend_from_slice(&s1[rel_start..rel_start + from_s1]);
            let rem = take - from_s1;
            out.extend_from_slice(&s2[..rem]);
        } else {
            let s2_start = rel_start - s1.len();
            out.extend_from_slice(&s2[s2_start..s2_start + take]);
        }
        Some(out)
    }
}

#[cfg(test)]
mod tests {
    use sigo_records::records::{DownstreamRecord, decode_downstream};

    use super::*;

    #[test]
    fn ring_never_exceeds_fixed_capacity_and_tracks_monotonic_offsets() {
        let mut ring = ResumeRing::new(256 * 1024);
        assert!(ring.bytes.capacity() <= INITIAL_RING_CAPACITY + 16);

        let chunk = vec![b'A'; 4096];
        for i in 0..200u64 {
            ring.append_data(&chunk);
            assert_eq!(ring.end_offset(), (i + 1) * 4096);
            assert!(ring.len() <= 256 * 1024);
            // `VecDeque` must never double to 512 KiB.
            assert!(
                ring.bytes.capacity() <= 256 * 1024 + 64,
                "ring capacity unexpectedly doubled to {}",
                ring.bytes.capacity()
            );
        }

        assert_eq!(ring.end_offset(), 200 * 4096);
        assert_eq!(ring.start_offset(), 200 * 4096 - 256 * 1024);
        assert!(!ring.can_resume(0));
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
        ring.append_data(b"abcdefghij"); // total 20 -> start_offset = 4, keeps "456789abcdefghij"

        assert_eq!(ring.start_offset(), 4);
        assert_eq!(ring.end_offset(), 20);
        assert_eq!(ring.grid_at(4), Some(TerminalGrid { cols: 80, rows: 24 }));
        assert_eq!(
            ring.grid_at(10),
            Some(TerminalGrid {
                cols: 100,
                rows: 30
            })
        );

        let mut buf = Vec::new();
        let n1 = ring
            .encode_chunk_into(7, 4, 64, &mut buf)
            .unwrap()
            .expect("first chunk");
        assert_eq!(n1, 6); // stops cleanly before size event at offset 10
        assert_eq!(
            decode_downstream(&buf).unwrap(),
            DownstreamRecord::Output {
                mount_id: 7,
                data: b"456789".to_vec(),
            }
        );

        buf.clear();
        let n2 = ring
            .encode_chunk_into(7, 10, 64, &mut buf)
            .unwrap()
            .expect("second chunk");
        assert_eq!(n2, 10);
        assert_eq!(
            decode_downstream(&buf).unwrap(),
            DownstreamRecord::Output {
                mount_id: 7,
                data: b"abcdefghij".to_vec(),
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
}
