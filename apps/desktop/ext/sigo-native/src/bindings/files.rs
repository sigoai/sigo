pub(crate) mod snapshot;

use crate::binding_id::{JsId, OptionalJsId};
use crate::composition::root;
use crate::local_files::LocalFileAction;
use crate::{FilePeekSliceVm, ShellError};

use super::signals::slice_signal;
use nsh_core::prelude::{ModuleCx, PropEnum, Signal, module};
use sigo_types::id::{CoreId, EnvironmentId, SpaceId};
use snapshot::{FileViewMode, FilesRailTab};

/// Native `FilesService` actions exposed to TSX via `import { SigoFiles } from "sigo-native"`
/// (ADR-0087, SIGO-1112).
#[module]
pub struct SigoFiles;

#[module]
#[expect(clippy::needless_pass_by_value, reason = "NSH by value")]
impl SigoFiles {
    /// Opens or closes the `Files` right rail and keeps the choice (on-demand `Watch` / `WatchChanges` subscriptions).
    pub async fn set_rail_open(
        open: bool,
        space_id: OptionalJsId<SpaceId>,
    ) -> Result<(), ShellError> {
        root()?
            .set_files_rail_open(open, space_id.into_inner())
            .await;
        Ok(())
    }

    /// Switches the active right rail tab (`"files"` | `"changes"`).
    pub fn set_rail_tab(tab: FilesRailTab) -> Result<(), ShellError> {
        root()?.files.set_rail_tab(tab.js_name());
        Ok(())
    }

    /// Toggles whether the Files rail stays pinned to its current root.
    pub fn toggle_pin() -> Result<(), ShellError> {
        root()?.files.toggle_pin();
        Ok(())
    }

    /// Selects a path in the Files rail.
    pub fn select_path(path: Option<String>) -> Result<(), ShellError> {
        root()?.files.select_path(path.as_deref());
        Ok(())
    }

    /// Opens/closes the inline filter bar and triggers `FilesService/Search`.
    pub fn set_filter(open: bool, query: String) -> Result<(), ShellError> {
        root()?.files.set_filter(open, &query);
        Ok(())
    }

    /// Lazily expands or collapses a directory via `FilesService/ListDir`.
    pub fn toggle_dir(path: String) -> Result<(), ShellError> {
        root()?.files.toggle_dir(path);
        Ok(())
    }

    /// Opens `FilePeek` for a path in the active root.
    pub fn open_file_peek(path: String, mode: Option<FileViewMode>) -> Result<(), ShellError> {
        root()?
            .files
            .open_file_peek(&path, mode.as_ref().map(PropEnum::js_name));
        Ok(())
    }

    /// The diff of a changed file of the rail as a unified patch, empty when it has no lines to
    /// show. Resolves to `null` when its computer could not be asked.
    pub async fn read_change(path: String) -> Result<Option<String>, ShellError> {
        Ok(root()?.files.read_change(path).await)
    }

    /// Opens `FilePeek` from a `ChatThread` turn-change card in the pane of that Environment and
    /// core.
    pub fn open_file_from_chat(
        environment_id: JsId<EnvironmentId>,
        core_id: JsId<CoreId>,
        path: String,
        diff_patch: Option<String>,
    ) -> Result<(), ShellError> {
        root()?.files.open_file_from_chat(
            environment_id.as_ref(),
            core_id.as_ref(),
            &path,
            diff_patch.as_deref(),
        );
        Ok(())
    }

    /// Follows `href` as written in the file `path` of the given computer: a web page or an email
    /// address opens in its app, another file in `FilePeek`. Every other link does nothing.
    /// Returns the path of a file that does not open because its computer is offline.
    pub fn open_file_link(
        environment_id: JsId<EnvironmentId>,
        core_id: JsId<CoreId>,
        path: String,
        href: String,
    ) -> Result<Option<String>, ShellError> {
        root()?.open_file_link(environment_id.as_ref(), core_id.as_ref(), &path, &href)
    }

    /// The bytes of an image that an open file shows, `null` once no open file does.
    pub fn file_image(image_id: u64) -> Result<Option<Vec<u8>>, ShellError> {
        Ok(root()?.files.file_image(image_id))
    }

    /// Repeats the request behind the current `FilePeek` after an error.
    pub fn retry_file_peek() -> Result<(), ShellError> {
        root()?.files.retry_file_peek();
        Ok(())
    }

    /// Switches `FilePeek` view mode (`"file"` | `"diff"` | `"preview"`).
    pub fn set_peek_view_mode(mode: FileViewMode) -> Result<(), ShellError> {
        root()?.files.set_peek_view_mode(mode.js_name());
        Ok(())
    }

    /// Closes `FilePeek` and clears open-file watch hints.
    pub fn close_file_peek() -> Result<(), ShellError> {
        root()?.files.close_file_peek();
        Ok(())
    }

    /// Puts `text` as one line into the focused terminal of the given computer, without Enter.
    /// Returns a `TerminalInsertError` code, or `null` once it was sent.
    pub fn insert_into_focused_terminal(
        environment_id: JsId<EnvironmentId>,
        core_id: JsId<CoreId>,
        text: String,
    ) -> Result<Option<String>, ShellError> {
        let inserted = root()?.files.insert_into_focused_terminal(
            environment_id.as_ref(),
            core_id.as_ref(),
            &text,
        );
        Ok(inserted.err().map(|err| err.code().to_owned()))
    }

    /// Puts the shell-escaped absolute `path` into the focused terminal, as
    /// `insertIntoFocusedTerminal` does.
    pub fn insert_path_into_focused_terminal(
        environment_id: JsId<EnvironmentId>,
        core_id: JsId<CoreId>,
        path: String,
    ) -> Result<Option<String>, ShellError> {
        let inserted = root()?
            .files
            .insert_path(environment_id.as_ref(), core_id.as_ref(), &path);
        Ok(inserted.err().map(|err| err.code().to_owned()))
    }

    /// Opens a local file in its default app (`DP-083`). Resolves to a failure code, or `null`
    /// once macOS accepted the file.
    pub async fn open_externally(path: String) -> Result<Option<String>, ShellError> {
        run_local_file(LocalFileAction::OpenFile, path).await
    }

    /// Selects a local file or folder in Finder. Resolves to a failure code or `null`.
    pub async fn reveal_in_finder(path: String) -> Result<Option<String>, ShellError> {
        run_local_file(LocalFileAction::Reveal, path).await
    }

    /// Opens a local folder itself in Finder. Resolves to a failure code or `null`.
    pub async fn open_in_finder(path: String) -> Result<Option<String>, ShellError> {
        run_local_file(LocalFileAction::OpenFolder, path).await
    }

    /// Opens the file of a `PaneContent::File` pane and returns its id. `environment_id` and
    /// `core_id` are those of the scene that holds the pane. The file stays live until
    /// `closeFilePane`.
    pub fn open_file_pane(
        environment_id: JsId<EnvironmentId>,
        core_id: JsId<CoreId>,
        path: String,
    ) -> Result<u64, ShellError> {
        Ok(root()?
            .files
            .open_file_pane(environment_id.as_ref(), core_id.as_ref(), &path))
    }

    /// The live slices of an open file pane.
    pub fn file_pane(id: u64, _cx: &mut ModuleCx) -> Signal<FilePeekSliceVm> {
        let slices = root().ok().and_then(|r| r.files.subscribe_file_pane(id));
        slice_signal(slices)
    }

    /// Ends the reads and the subscription of a file pane.
    pub fn close_file_pane(id: u64) -> Result<(), ShellError> {
        root()?.files.close_file_pane(id);
        Ok(())
    }
}

/// The failure code of a local file action for TSX, or `None` when macOS took the path.
async fn run_local_file(
    action: LocalFileAction,
    path: String,
) -> Result<Option<String>, ShellError> {
    let result = root()?.files.run_local_file(action, path).await;
    Ok(result.err().map(|err| err.code().to_owned()))
}
