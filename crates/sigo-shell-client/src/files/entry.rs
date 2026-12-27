//! Files entry points validate the Environment and core before any read.

use super::{
    Arc, CoreId, EnvironmentId, FileViewId, FilesProjection, FilesTarget,
    build_direct_chat_patch_peek, build_failed_file_slice,
};
use sigo_environment_client::{FilesTerminalSource, FilesTerminalTarget, FilesTerminalTargetKind};

impl FilesProjection {
    /// Entry point #3: a Chat card names the Environment and core of the pane it is in.
    pub fn open_chat_path(
        self: &Arc<Self>,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        path: &str,
        diff_patch: Option<&str>,
    ) {
        match (
            FilesTarget::new(environment_id.clone(), core_id.clone()),
            diff_patch,
        ) {
            (Ok(target), _) => self.open_file_from_chat(target, path, diff_patch),
            (Err(_), Some(patch)) => {
                self.apply_direct_file_peek(build_direct_chat_patch_peek(path, patch, false));
            }
            (Err(err), None) => {
                self.apply_direct_file_peek(build_failed_file_slice("chat", path, &err));
            }
        }
    }

    /// Entry point #2: Syncs a terminal `Cmd+click` file link into `FilePeek`. The computer the
    /// terminal runs on resolves and reads the file.
    pub fn sync_from_terminal_peek(self: &Arc<Self>, state: &sigo_terminal_client::FilePeekState) {
        if !state.open {
            self.close_file_peek();
            return;
        }
        let path = &state.resolved_path;
        let (Some(environment), Some(core), Some(terminal)) = (
            state.environment_id.as_ref(),
            state.core_id.as_ref(),
            state.terminal_id.as_ref(),
        ) else {
            self.close_file_peek();
            return;
        };
        let target = match FilesTarget::new(environment.clone(), core.clone()) {
            Ok(target) => target,
            Err(err) => {
                self.apply_direct_file_peek(build_failed_file_slice("terminal", path, &err));
                return;
            }
        };
        let source = FilesTerminalSource::new(target, terminal.clone());
        let kind = if path.starts_with('/') || path.starts_with("~/") {
            FilesTerminalTargetKind::Path
        } else {
            FilesTerminalTargetKind::Relative
        };
        let link = FilesTerminalTarget {
            kind,
            value: path.clone(),
            raw_value: state.raw_path.clone(),
            directory_uri: String::new(),
        };
        self.open_file_from_terminal_link(
            source,
            link,
            Some("Opened from terminal"),
            state.line,
            state.column,
        );
    }

    /// Opens `FilePeek` for a file that a file of the same computer links to. Returns `false` when
    /// it does not open because the computer is offline.
    #[must_use]
    pub fn open_linked_path(
        self: &Arc<Self>,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        path: &str,
    ) -> bool {
        match FilesTarget::new(environment_id.clone(), core_id.clone()) {
            Ok(target) => self.open_linked_file(target, path),
            Err(err) => {
                self.apply_direct_file_peek(build_failed_file_slice("link", path, &err));
                true
            }
        }
    }

    /// Opens the file of a `PaneContent::File` pane (Entry point #4) on the Environment and core
    /// of the scene that holds the pane. It stays live until [`Self::close_file_pane`].
    #[must_use]
    pub fn open_pane_path(
        self: &Arc<Self>,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        path: &str,
    ) -> FileViewId {
        match FilesTarget::new(environment_id.clone(), core_id.clone()) {
            Ok(target) => self.open_file_pane(target, path),
            Err(err) => self.open_failed_file_pane(path, &err),
        }
    }
}
