//! Overflow-aware arithmetic helpers for the Files crate (ADR-0097 section 5).

use std::time::Duration;

/// The instant `duration` from now, for deadlines and timers.
///
/// Callers pass constants or bounded configuration (seconds to minutes); only a duration of
/// centuries could overflow `Instant`, and such a deadline fires at once instead of panicking.
pub(crate) fn instant_in(duration: Duration) -> tokio::time::Instant {
    let now = tokio::time::Instant::now();
    now.checked_add(duration).unwrap_or(now)
}
