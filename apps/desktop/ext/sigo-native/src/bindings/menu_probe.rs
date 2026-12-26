pub(crate) mod snapshot;

use super::signals::watch_signal;
use crate::{MenuSelectionRequest, ShellError, menu_probe};
use nsh_core::prelude::{ModuleCx, Signal, module};

/// Native popup menu automation probe bridge exposed to TSX via `import { SigoMenuProbe } from "sigo-native"`.
#[module]
pub struct SigoMenuProbe;

#[module]
impl SigoMenuProbe {
    /// Returns the reactive pending selection request signal driven by `test.menu.select`.
    pub fn pending_selection(_cx: &mut ModuleCx) -> Signal<MenuSelectionRequest> {
        let probe = menu_probe::shared();
        watch_signal(probe.pending_selection(), probe.subscribe_selection())
    }

    /// Records the most recently opened popup menu model when `automation` is enabled.
    #[expect(clippy::needless_pass_by_value, reason = "NSH by value")]
    pub fn record_popup(payload_json: String) -> Result<u64, ShellError> {
        #[cfg(feature = "automation")]
        {
            Ok(menu_probe::shared()
                .record_popup_json(&payload_json)?
                .revision)
        }
        #[cfg(not(feature = "automation"))]
        {
            let _ = payload_json;
            Ok(0)
        }
    }

    /// Records a native alert when `automation` is enabled. AppKit draws it, so no tree shows it.
    pub fn record_alert(title: String, description: String) -> Result<(), ShellError> {
        #[cfg(feature = "automation")]
        menu_probe::shared().record_alert(title, description)?;
        #[cfg(not(feature = "automation"))]
        drop((title, description));
        Ok(())
    }

    /// Marks the active popup menu closed while preserving its recorded model.
    pub fn mark_closed() -> Result<u64, ShellError> {
        #[cfg(feature = "automation")]
        {
            Ok(menu_probe::shared().mark_closed()?.revision)
        }
        #[cfg(not(feature = "automation"))]
        {
            Ok(0)
        }
    }

    /// Returns the last recorded popup menu snapshot as JSON.
    pub fn snapshot_json() -> Result<String, ShellError> {
        let snapshot = menu_probe::shared().snapshot()?;
        serde_json::to_string(&snapshot).map_err(|err| ShellError::InvalidIntent(err.to_string()))
    }

    /// Acknowledges that TSX processed the selection request for `revision`.
    pub fn ack_selection(revision: u64) -> Result<(), ShellError> {
        menu_probe::shared().ack_selection(revision)
    }
}
