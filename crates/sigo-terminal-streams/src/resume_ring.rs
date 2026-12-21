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
        bytes.extend(snapshot.bytes.get(drop_prefix..).unwrap_or_default());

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

    /// Allocated capacity of the backing byte deque (never exceeds [`Self::capacity`] once warmed).
    pub fn buffer_capacity(&self) -> usize {
        self.bytes.capacity()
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
            self.bytes.extend(data.get(skip..).unwrap_or_default());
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
        let rel_start = usize::try_from(cursor_offset - self.start_offset).unwrap_or(usize::MAX);
        let available = self.bytes.len().saturating_sub(rel_start);
        if available == 0 {
            return Ok(None);
        }
        let mut take = available.min(max_bytes).min(MAX_RING_READ_CHUNK);
        if let Some(next_size) = self.next_size_after(cursor_offset, false) {
            let until_size =
                usize::try_from(next_size.offset - cursor_offset).unwrap_or(usize::MAX);
            if until_size > 0 && until_size < take {
                take = until_size;
            }
        }
        if take == 0 {
            return Ok(None);
        }

        let (s1, s2) = self.bytes.as_slices();
        let Some((part1, part2)) = ring_window(s1, s2, rel_start, take) else {
            return Ok(None);
        };

        encode_downstream_output_slices_into(mount_id, part1, part2, out)?;
        Ok(Some(take))
    }

    /// Reads raw bytes from `cursor_offset` (helper for unit tests and inspection).
    pub fn read_bytes(&self, cursor_offset: u64, max_bytes: usize) -> Option<Vec<u8>> {
        if cursor_offset < self.start_offset || cursor_offset > self.end_offset {
            return None;
        }
        let rel_start = usize::try_from(cursor_offset - self.start_offset).unwrap_or(usize::MAX);
        let take = (self.bytes.len().saturating_sub(rel_start)).min(max_bytes);
        let mut out = Vec::with_capacity(take);
        let (s1, s2) = self.bytes.as_slices();
        let (part1, part2) = ring_window(s1, s2, rel_start, take)?;
        out.extend_from_slice(part1);
        out.extend_from_slice(part2);
        Some(out)
    }
}

/// Returns the `take` bytes starting at `rel_start` of a ring split into `VecDeque::as_slices`
/// halves, or `None` when the window does not fit inside the ring.
fn ring_window<'a>(
    s1: &'a [u8],
    s2: &'a [u8],
    rel_start: usize,
    take: usize,
) -> Option<(&'a [u8], &'a [u8])> {
    if let Some(from_s1) = s1.len().checked_sub(rel_start).filter(|len| *len > 0) {
        let from_s1 = from_s1.min(take);
        let p1 = s1.get(rel_start..rel_start + from_s1)?;
        let p2 = s2.get(..take - from_s1)?;
        Some((p1, p2))
    } else {
        let s2_start = rel_start - s1.len();
        Some((s2.get(s2_start..s2_start.checked_add(take)?)?, &[]))
    }
}
