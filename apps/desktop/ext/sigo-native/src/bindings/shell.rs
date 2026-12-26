pub(crate) mod command;
pub(crate) mod snapshot;
use command::ShellCommand;

use super::signals::latest;
use crate::composition::root;
use crate::{ShellError, ShellIntent, ShellSnapshot};
use nsh_core::prelude::{ModuleCx, Signal, module};
use snapshot::{
    PaneSummarySnapshot, ShellConnectionSnapshot, ShellWindowSnapshot, TerminalSettingsSnapshot,
};

#[cfg(target_os = "macos")]
use crate::appkit;
/// Native desktop shell bridge exposed to TSX via `import { SigoShell } from "sigo-native"`.
#[module]
pub struct SigoShell;

#[module]
impl SigoShell {
    /// Window title, motion, login and status updates.
    pub fn window(_cx: &mut ModuleCx) -> Signal<ShellWindowSnapshot> {
        latest(
            |active| active.store.subscribe_window(),
            ShellSnapshot::default().window,
        )
    }

    /// Current Environment identity and connection state.
    pub fn connection(_cx: &mut ModuleCx) -> Signal<ShellConnectionSnapshot> {
        latest(
            |active| active.store.subscribe_connection(),
            ShellSnapshot::default().connection,
        )
    }

    /// Terminal preferences and Secure Keyboard Entry.
    pub fn terminal(_cx: &mut ModuleCx) -> Signal<TerminalSettingsSnapshot> {
        latest(
            |active| active.store.subscribe_terminal(),
            ShellSnapshot::default().terminal,
        )
    }

    /// Mounted pane summaries and terminal search results.
    pub fn panes(_cx: &mut ModuleCx) -> Signal<Vec<PaneSummarySnapshot>> {
        latest(
            |active| active.store.subscribe_panes(),
            ShellSnapshot::default().panes,
        )
    }

    /// Dispatches a typed `ShellIntent` and returns the updated view-model snapshot.
    pub async fn dispatch(command: ShellCommand) -> Result<ShellSnapshot, ShellError> {
        let active = root()?;
        let intent = command.try_into()?;
        active
            .runtime
            .run_tracked(active.workbench.dispatch_intent_async(intent))
            .await?
    }

    /// Increments the reactive demo counter and returns the updated view-model snapshot.
    pub fn increment(_cx: &mut ModuleCx) -> Result<ShellSnapshot, ShellError> {
        root()?.store.dispatch(ShellIntent::IncrementCounter)
    }

    /// Reports whether the owned Tokio runtime is initialized and ready.
    pub fn runtime_ready() -> bool {
        root().is_ok()
    }

    /// Whether macOS is asked to Reduce transparency. Windows then dim, never blur (Decision 0167).
    pub fn reduce_transparency() -> bool {
        #[cfg(target_os = "macos")]
        {
            appkit::reduce_transparency()
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }

    /// Asks for files or folders and returns their paths, empty when the person cancels.
    #[cfg_attr(
        not(target_os = "macos"),
        expect(
            clippy::unused_async,
            clippy::unused_async_trait_impl,
            reason = "awaits the AppKit open panel on macOS; other platforms build a stub"
        )
    )]
    pub async fn choose_paths() -> Vec<String> {
        #[cfg(target_os = "macos")]
        {
            appkit::open_panel::choose_paths().await
        }
        #[cfg(not(target_os = "macos"))]
        {
            Vec::new()
        }
    }

    /// Reports whether the test-only automation seam feature is compiled into this binary.
    pub fn automation_enabled() -> bool {
        cfg!(feature = "automation")
    }
}

#[cfg(test)]
#[test]
fn release_default_features_exclude_automation_seam() {
    assert_eq!(
        SigoShell::automation_enabled(),
        cfg!(feature = "automation")
    );
}
