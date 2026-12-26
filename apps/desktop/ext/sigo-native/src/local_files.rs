//! Native package lookup and launch for a checked local Files command.

use crate::state::ShellStore;
use sigo_shell_client::files::local_files::LocalFileCommand;
pub use sigo_shell_client::files::local_files::{LocalFileAction, LocalFileError};
use std::path::Path;

pub(crate) fn run(
    store: &ShellStore,
    action: LocalFileAction,
    path: &str,
) -> Result<(), LocalFileError> {
    let command = LocalFileCommand::resolve(action, path, is_package)?;
    let automation = store
        .snapshot()
        .map_err(|_| LocalFileError::Failed)?
        .automation_active;
    if automation || cfg!(test) {
        return store
            .with_hooks_mut(|hooks| hooks.local_file_opens.push(command.args()))
            .map_err(|_| LocalFileError::Failed);
    }
    #[cfg(target_os = "macos")]
    if crate::appkit::open_local_file(&command.args()) {
        return Ok(());
    }
    Err(LocalFileError::Failed)
}

/// Whether Finder treats this folder as one item, such as an app, whose default action is to
/// launch or open it.
fn is_package(path: &Path) -> bool {
    #[cfg(target_os = "macos")]
    {
        crate::appkit::is_file_package(path)
    }
    #[cfg(not(target_os = "macos"))]
    {
        path.extension().is_some_and(|ext| ext == "app")
    }
}
