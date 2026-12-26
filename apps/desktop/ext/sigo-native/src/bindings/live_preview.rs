pub(crate) mod snapshot;

use crate::binding_id::JsId;
use crate::composition::root;
use crate::{LivePreviewSnapshot, ShellError};

use super::signals::latest;
use nsh_core::prelude::{ModuleCx, Signal, module};
use sigo_types::id::PreviewWindowId;

/// The Live Preview windows, exposed to TSX via `import { SigoLivePreview } from "sigo-native"`
/// (SIGO-1215).
#[module]
pub struct SigoLivePreview;

#[module]
#[expect(clippy::needless_pass_by_value, reason = "NSH by value")]
impl SigoLivePreview {
    /// Returns a read-only equality-checked accessor for the open windows.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<LivePreviewSnapshot> {
        latest(
            |active| active.live_previews.subscribe(),
            LivePreviewSnapshot::default(),
        )
    }

    /// The person closed the window. Its session ends.
    pub fn close(id: JsId<PreviewWindowId>) -> Result<(), ShellError> {
        root()?.live_previews.close(id.as_ref());
        Ok(())
    }

    /// `Try again` and `Reopen preview`.
    pub fn try_again(id: JsId<PreviewWindowId>) -> Result<(), ShellError> {
        root()?.live_previews.try_again(id.as_ref());
        Ok(())
    }

    /// Loads the page again.
    pub fn reload(id: JsId<PreviewWindowId>) -> Result<(), ShellError> {
        root()?.live_previews.reload(id.as_ref());
        Ok(())
    }

    /// Goes to the page before this one.
    pub fn back(id: JsId<PreviewWindowId>) -> Result<(), ShellError> {
        root()?.live_previews.go_back(id.as_ref());
        Ok(())
    }

    /// Goes to the page after this one.
    pub fn forward(id: JsId<PreviewWindowId>) -> Result<(), ShellError> {
        root()?.live_previews.go_forward(id.as_ref());
        Ok(())
    }

    /// Opens the terminal that ran the site in the workbench.
    pub async fn open_terminal(id: JsId<PreviewWindowId>) -> Result<(), ShellError> {
        root()?.open_terminal_from_preview(id.as_ref()).await
    }

    /// Opens the Bot in the workbench.
    pub async fn open_bot(id: JsId<PreviewWindowId>) -> Result<(), ShellError> {
        root()?.open_bot_from_preview(id.as_ref()).await
    }
}
