pub(crate) mod snapshot;

use super::signals::latest;
use crate::composition::root;
use crate::{ShellError, WindowLifecycleSnapshot};
use nsh_core::prelude::{ModuleCx, Signal, module};

/// Native desktop workbench window lifecycle bridge exposed to TSX via `SigoWindow`.
///
/// `open()` publishes the single window-demand bit owned by [`WindowDemand`]; closing the last
/// window releases window-only work while the app root/tray stay alive (`ADR-0093`, `SIGO-1146`).
#[module]
pub struct SigoWindow;

#[module]
impl SigoWindow {
    /// Returns a read-only latest-value signal of workbench window demand.
    pub fn open(_cx: &mut ModuleCx) -> Signal<bool> {
        latest(|active| active.workbench.window_demand().subscribe(), true)
    }

    /// Updates the window-demand bit from the controlled `<Window open>` callback or tray reopen.
    pub fn set_open(open: bool) -> Result<WindowLifecycleSnapshot, ShellError> {
        Ok(root()?.workbench.window_demand().set_open(open).into())
    }

    /// Returns the current window-demand lifecycle snapshot for diagnostics.
    pub fn lifecycle() -> Result<WindowLifecycleSnapshot, ShellError> {
        Ok(root()?.workbench.window_demand().snapshot().into())
    }
}
