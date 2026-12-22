//! Overflow-aware length arithmetic for frames built from peer-controlled sizes (ADR-0096 section 5).

/// Sum of buffer lengths as a `Vec::with_capacity` hint. It saturates instead of wrapping: a
/// saturated hint only makes the allocation fail loudly, it never under-allocates silently.
pub(crate) fn capacity(parts: &[usize]) -> usize {
    parts
        .iter()
        .fold(0, |total, part| total.saturating_add(*part))
}
