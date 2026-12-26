pub(crate) mod snapshot;

use super::signals::root_signal;
use crate::composition::root;
use crate::{ShellError, ShellIntent, ShellSnapshot};
use nsh_core::prelude::{ModuleCx, Signal, module};

#[cfg(target_os = "macos")]
use crate::appkit;
/// Native desktop shell bridge exposed to TSX via `import { SigoShell } from "sigo-native"`.
#[module]
pub struct SigoShell;

#[module]
impl SigoShell {
    /// Returns a read-only reactive signal of the desktop shell view-model snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<ShellSnapshot> {
        root_signal(|active| {
            (
                active.store.snapshot().unwrap_or_default(),
                active.store.subscribe_snapshots(),
            )
        })
    }

    /// Dispatches a JSON-encoded typed `ShellIntent` and returns the updated view-model snapshot.
    pub async fn dispatch(intent_json: String) -> Result<ShellSnapshot, ShellError> {
        let active = root()?;
        let intent: ShellIntent = serde_json::from_str(&intent_json)
            .map_err(|err| ShellError::InvalidIntent(err.to_string()))?;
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
