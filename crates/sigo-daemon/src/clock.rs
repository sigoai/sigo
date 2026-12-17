//! Wall-clock helpers shared across daemon modules.

pub use sigo_host_core::now_ms_u64;
use sigo_types::time::UnixMs;

/// Clamps a signed `UnixMs` timestamp to `u64`.
pub const fn unsigned_ms(ts: UnixMs) -> u64 {
    if ts.0 < 0 { 0 } else { ts.0 as u64 }
}
