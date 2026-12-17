//! Wall-clock reads for records that store Unix milliseconds as unsigned integers.

use sigo_types::time::{Clock, SystemClock, UnixMs};

/// The current Unix time in milliseconds. A clock set before 1970 reads as 0.
pub fn now_ms_u64() -> u64 {
    unsigned_ms(SystemClock.now())
}

/// Converts to unsigned milliseconds, mapping times before 1970 to 0.
pub(crate) fn unsigned_ms(time: UnixMs) -> u64 {
    u64::try_from(time.0).unwrap_or(0)
}
