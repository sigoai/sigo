//! Files entry points validate the Environment and core before any read.

use super::{
    Arc, CoreId, EnvironmentId, FileRequest, FileViewId, FilesProjection, FilesTarget,
    build_direct_chat_patch_peek, build_failed_file_slice, is_web_page_path, join_root_and_rel,
};
use sigo_environment_client::{
    FilesTerminalResolveModeInfo, FilesTerminalSource, FilesTerminalTarget, FilesTerminalTargetKind,
};
use sigo_terminal_client::{LinkTarget, TerminalAddress};

/// Gets whether a file exists, or `None` when its computer could not be asked. Runs on any thread.
pub type FileAnswer = Box<dyn FnOnce(Option<bool>) + Send>;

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
        let link = terminal_target(&state.raw_path, path);
        self.open_file_from_terminal_link(
            source,
            link,
            Some("Opened from terminal"),
            state.line,
            state.column,
        );
    }

    /// The absolute path of the page that a terminal link names, as its computer resolves it.
    /// `None` when `FilePeek` shows the link: the file is not a page, is on another computer, or
    /// was not found.
    pub async fn local_web_page(
        &self,
        state: &sigo_terminal_client::FilePeekState,
    ) -> Option<String> {
        if !names_web_page(state) {
            return None;
        }
        let target =
            FilesTarget::new(state.environment_id.clone()?, state.core_id.clone()?).ok()?;
        let connection = self.connector.connect(&target).await.ok()?;
        if !connection.is_local {
            return None;
        }
        let request = FileRequest::Terminal {
            source: FilesTerminalSource::new(target, state.terminal_id.clone()?),
            link: terminal_target(&state.raw_path, &state.resolved_path),
        };
        let (root, path) = self.locate(&connection, &request).await.ok()?;
        (!root.is_machine_target).then(|| join_root_and_rel(root.root_path.as_deref(), &path))
    }

    /// Asks the computer of `terminal` whether it has the `file` that a link in its output names.
    pub fn check_terminal_file(
        self: &Arc<Self>,
        terminal: TerminalAddress,
        file: LinkTarget,
        answer: FileAnswer,
    ) {
        let this = Arc::clone(self);
        self.connector.spawn(Box::pin(async move {
            answer(this.terminal_file_exists(terminal, &file).await);
        }));
    }

    async fn terminal_file_exists(
        &self,
        terminal: TerminalAddress,
        file: &LinkTarget,
    ) -> Option<bool> {
        let LinkTarget::FilePath {
            raw, resolved_path, ..
        } = file
        else {
            return None;
        };
        let target = FilesTarget::new(terminal.environment_id, terminal.core_id).ok()?;
        let connection = self.connector.connect(&target).await.ok()?;
        let source = FilesTerminalSource::new(target, terminal.terminal_id);
        let link = terminal_target(raw, resolved_path);
        let mode = FilesTerminalResolveModeInfo::Check;
        let operation = self.next_operation_id("check-terminal-path").ok()?;
        let answer = connection
            .port
            .resolve_terminal_path(&source, &link, mode, &operation)
            .await
            .ok()?;
        Some(answer.found)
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

/// Whether a terminal link names an HTML page, which opens in the browser. A link to a line is
/// about the source, so it does not.
#[must_use]
pub fn names_web_page(state: &sigo_terminal_client::FilePeekState) -> bool {
    state.open && state.line.is_none() && is_web_page_path(&state.resolved_path)
}

/// The terminal link as Host resolves it. The host name of a `file:` URI is checked there.
fn terminal_target(raw_path: &str, resolved_path: &str) -> FilesTerminalTarget {
    let (kind, value) = if raw_path.starts_with("file://") {
        (FilesTerminalTargetKind::FileUri, raw_path)
    } else if resolved_path.starts_with('/') || resolved_path.starts_with("~/") {
        (FilesTerminalTargetKind::Path, resolved_path)
    } else {
        (FilesTerminalTargetKind::Relative, resolved_path)
    };
    FilesTerminalTarget {
        kind,
        value: value.to_owned(),
        raw_value: raw_path.to_owned(),
        directory_uri: String::new(),
    }
}
