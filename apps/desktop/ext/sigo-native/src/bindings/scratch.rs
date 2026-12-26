use super::run;
pub(crate) mod snapshot;

use super::signals::watch_signal;
use crate::binding_id::JsId;
use crate::composition::root;
use crate::{OpenAsPaneOutcome, ScratchSnapshot, ShellError};
use nsh_core::prelude::{ModuleCx, Signal, module, signal};
use sigo_types::id::SpaceId;

/// Native desktop Scratch terminal sheet bridge exposed to TSX via `import { SigoScratch } from "sigo-native"`.
#[module]
pub struct SigoScratch;

#[module]
#[expect(clippy::needless_pass_by_value, reason = "NSH by value")]
impl SigoScratch {
    /// Returns a read-only reactive signal of the Scratch terminal sheet snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<ScratchSnapshot> {
        match root() {
            Ok(active) => watch_signal(active.scratch.snapshot(), active.scratch.subscribe()),
            Err(_) => signal(ScratchSnapshot::default()),
        }
    }

    /// Toggles Scratch open/closed immediately (returns `opening` or `ready`; never awaits Host).
    #[expect(
        clippy::unused_async,
        clippy::unused_async_trait_impl,
        reason = "NSH exposes an `async` module function to TSX as a Promise; that is the binding's contract"
    )]
    pub async fn toggle() -> Result<ScratchSnapshot, ShellError> {
        root()?.scratch.toggle()
    }

    /// Opens Scratch immediately for the current Files root (warm reopen never calls Host).
    #[expect(
        clippy::unused_async,
        clippy::unused_async_trait_impl,
        reason = "NSH exposes an `async` module function to TSX as a Promise; that is the binding's contract"
    )]
    pub async fn open() -> Result<ScratchSnapshot, ShellError> {
        root()?.scratch.open()
    }

    /// Hides Scratch immediately, keeping the shell alive and restoring focus.
    pub fn close() -> Result<ScratchSnapshot, ShellError> {
        Ok(root()?.scratch.close())
    }

    /// Toggles Scratch sheet zoom.
    pub fn toggle_zoom(_cx: &mut ModuleCx) -> Result<ScratchSnapshot, ShellError> {
        Ok(root()?.scratch.toggle_zoom())
    }

    /// Sets the Scratch sheet zoomed state explicitly (`SIGO-1190` zoom shortcut seam).
    pub fn set_zoomed(zoomed: bool) -> Result<ScratchSnapshot, ShellError> {
        Ok(root()?.scratch.set_zoomed(zoomed))
    }

    /// Updates Scratch logical focus target (`"main-pane"`, `"scratch-input"`, `"scratch-header"`, `"scratch-search"`, `"sidebar"`).
    pub fn set_focus(target: String, _cx: &mut ModuleCx) -> Result<ScratchSnapshot, ShellError> {
        root()?.scratch.set_focus(&target)
    }

    /// Opens or closes Scratch's in-pane search bar (`DP-091`).
    pub fn set_search_open(open: bool, _cx: &mut ModuleCx) -> Result<ScratchSnapshot, ShellError> {
        root()?.scratch.set_search_open(open)
    }

    /// Retries a failed or core-lost Scratch request with a fresh generation.
    pub fn retry() -> Result<ScratchSnapshot, ShellError> {
        root()?.scratch.retry()
    }

    /// Opens Scratch for a chosen Workspace Space (`SIGO-1191` chooser binding).
    pub fn open_for_space(space_id: JsId<SpaceId>) -> Result<ScratchSnapshot, ShellError> {
        root()?.scratch.open_for_space(space_id.as_ref())
    }

    /// Cancels the Workspace Space chooser (`needsSpace`) and queues page focus restoration for
    /// when the dialog's close transition finishes (`SIGO-1191`).
    pub fn cancel_space_picker() -> Result<ScratchSnapshot, ShellError> {
        Ok(root()?.scratch.cancel_space_picker())
    }

    /// Restores page focus once the Space chooser has closed (`SIGO-1191` Dialog `onClose`).
    pub fn complete_space_picker_cancel() -> Result<ScratchSnapshot, ShellError> {
        Ok(root()?.scratch.restore_space_picker_focus())
    }

    /// Dismisses a placement error without closing the Scratch sheet.
    pub fn dismiss_error() -> Result<ScratchSnapshot, ShellError> {
        Ok(root()?.scratch.dismiss_error())
    }

    /// Converts the current Scratch session into a layout pane (`Decision 0113`).
    pub async fn open_as_pane() -> Result<OpenAsPaneOutcome, ShellError> {
        run(|active| async move { active.scratch.open_as_pane().await }).await?
    }

    /// Reports measured stage dimensions so the default 40% sheet geometry matches the stage.
    pub fn set_stage_geometry(width: f64, height: f64) -> Result<ScratchSnapshot, ShellError> {
        Ok(root()?.scratch.set_stage_geometry(width, height))
    }

    /// Commits a dragged sheet height in points (`SIGO-1190`).
    pub fn set_sheet_height(height: f64) -> Result<ScratchSnapshot, ShellError> {
        Ok(root()?.scratch.set_sheet_height(height))
    }

    /// Reports measured sheet outer dimensions for exact PTY grid sizing (`SIGO-1190`).
    pub fn set_sheet_size(width: f64, height: f64) -> Result<ScratchSnapshot, ShellError> {
        Ok(root()?.scratch.set_sheet_size(width, height))
    }
}
