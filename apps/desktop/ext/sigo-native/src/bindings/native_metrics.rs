use crate::{ShellError, native_metrics};
use nsh_core::prelude::module;

/// Native desktop runtime measurement bridge exposed to TSX via `SigoNativeMetrics`.
#[module]
pub struct SigoNativeMetrics;

#[module]
impl SigoNativeMetrics {
    /// Records one native `Tray.set` commit and returns whether the displayed projection matched
    /// the immediately previous commit.
    #[expect(clippy::needless_pass_by_value, reason = "NSH by value")]
    pub fn record_tray_commit(signature_json: String) -> bool {
        native_metrics::shared().record_tray_commit(&signature_json)
    }

    /// Returns the current process-wide runtime metrics snapshot JSON for diagnostics/tests.
    pub fn snapshot_json() -> Result<String, ShellError> {
        native_metrics::snapshot_json()
            .map_err(|err| ShellError::InvalidIntent(format!("serialize runtime metrics: {err}")))
    }
}
