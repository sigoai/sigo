use super::run;
pub(crate) mod snapshot;

use super::signals::mapped_signal;
use crate::binding_id::JsId;
use crate::{OpenAsPaneOutcome, ScratchSnapshot, ShellError};
use nsh_core::prelude::{ModuleCx, Signal, module};
use sigo_scratch_client::Action;
use sigo_types::id::SpaceId;

/// Native desktop Scratch terminal sheet bridge exposed to TSX via `import { SigoScratch } from "sigo-native"`.
#[module]
pub struct SigoScratch;

#[module]
#[expect(clippy::needless_pass_by_value, reason = "NSH by value")]
impl SigoScratch {
    /// Returns a read-only reactive signal of the Scratch terminal sheet snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<ScratchSnapshot> {
        mapped_signal(|active| active.scratch.subscribe())
    }

    /// Toggles Scratch open/closed immediately (returns `opening` or `ready`; never awaits Host).
    pub async fn toggle() -> Result<ScratchSnapshot, ShellError> {
        dispatch(Action::Toggle).await
    }

    /// Opens Scratch immediately for the current Files root (warm reopen never calls Host).
    pub async fn open() -> Result<ScratchSnapshot, ShellError> {
        dispatch(Action::Open).await
    }

    /// Hides Scratch immediately, keeping the shell alive and restoring focus.
    pub async fn close() -> Result<ScratchSnapshot, ShellError> {
        dispatch(Action::Close).await
    }

    /// Toggles Scratch sheet zoom.
    pub async fn toggle_zoom() -> Result<ScratchSnapshot, ShellError> {
        dispatch(Action::ToggleZoom).await
    }

    /// Sets the Scratch sheet zoomed state explicitly (`SIGO-1190` zoom shortcut seam).
    pub async fn set_zoomed(zoomed: bool) -> Result<ScratchSnapshot, ShellError> {
        dispatch(Action::SetZoomed(zoomed)).await
    }

    /// Updates Scratch logical focus target (`"main-pane"`, `"scratch-input"`, `"scratch-header"`, `"scratch-search"`, `"sidebar"`).
    pub async fn set_focus(target: String) -> Result<ScratchSnapshot, ShellError> {
        dispatch(Action::SetFocus(target)).await
    }

    /// Opens or closes Scratch's in-pane search bar (`DP-091`).
    pub async fn set_search_open(open: bool) -> Result<ScratchSnapshot, ShellError> {
        dispatch(Action::SetSearchOpen(open)).await
    }

    /// Retries a failed or core-lost Scratch request with a fresh generation.
    pub async fn retry() -> Result<ScratchSnapshot, ShellError> {
        dispatch(Action::Retry).await
    }

    /// Opens Scratch for a chosen Workspace Space (`SIGO-1191` chooser binding).
    pub async fn open_for_space(space_id: JsId<SpaceId>) -> Result<ScratchSnapshot, ShellError> {
        dispatch(Action::OpenForSpace(space_id.into_inner())).await
    }

    /// Cancels the Workspace Space chooser (`needs_space`) and queues page focus restoration for
    /// when the dialog's close transition finishes (`SIGO-1191`).
    pub async fn cancel_space_picker() -> Result<ScratchSnapshot, ShellError> {
        dispatch(Action::CancelSpacePicker).await
    }

    /// Restores page focus once the Space chooser has closed (`SIGO-1191` Dialog `onClose`).
    pub async fn complete_space_picker_cancel() -> Result<ScratchSnapshot, ShellError> {
        dispatch(Action::RestoreSpacePickerFocus).await
    }

    /// Dismisses a placement error without closing the Scratch sheet.
    pub async fn dismiss_error() -> Result<ScratchSnapshot, ShellError> {
        dispatch(Action::DismissError).await
    }

    /// Converts the current Scratch session into a layout pane (`Decision 0113`).
    pub async fn open_as_pane() -> Result<OpenAsPaneOutcome, ShellError> {
        run(|active| async move { active.scratch.open_as_pane().await }).await?
    }

    /// Reports measured stage dimensions so the default 40% sheet geometry matches the stage.
    pub async fn set_stage_geometry(
        width: f64,
        height: f64,
    ) -> Result<ScratchSnapshot, ShellError> {
        dispatch(Action::SetStageGeometry(width, height)).await
    }

    /// Commits a dragged sheet height in points (`SIGO-1190`).
    pub async fn set_sheet_height(height: f64) -> Result<ScratchSnapshot, ShellError> {
        dispatch(Action::SetSheetHeight(height)).await
    }

    /// Reports measured sheet outer dimensions for exact PTY grid sizing (`SIGO-1190`).
    pub async fn set_sheet_size(width: f64, height: f64) -> Result<ScratchSnapshot, ShellError> {
        dispatch(Action::SetSheetSize(width, height)).await
    }
}

async fn dispatch(action: Action) -> Result<ScratchSnapshot, ShellError> {
    run(|active| async move { active.scratch.act(action).await }).await?
}
