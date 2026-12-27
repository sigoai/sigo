use crate::{TrayProjection, native_metrics};
use nsh_core::prelude::module;

/// Native desktop runtime measurement bridge exposed to TSX via `SigoNativeMetrics`.
#[module]
pub struct SigoNativeMetrics;

#[module]
impl SigoNativeMetrics {
    /// Records one native `Tray.set` commit and returns whether the displayed projection matched
    /// the immediately previous commit.
    pub fn record_tray_commit(projection: TrayProjection) -> bool {
        native_metrics::shared().record_tray_commit(projection)
    }
}
