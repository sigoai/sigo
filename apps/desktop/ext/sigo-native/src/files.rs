//! Thin NSH signal and action binding layer for `sigo-shell-client::FilesProjection` and
//! `sigo-environment-client::FilesService` (ADR-0087, SIGO-1112).
//!
//! Adapts `FilesRailSlice` and `FilePeekSlice` into
//! view models published via equality-checked NSH `signal<T: PartialEq>` (`set`), names the
//! computer of each entry point, and gives `FilesProjection` its connections and its runtime.

use crate::bindings::account::snapshot::AccountStatus;
pub use crate::bindings::files::snapshot::*;
use sigo_shell_client::files::access::{AccountScope, Computer, Directory};
use sigo_shell_client::files::names_web_page;
use sigo_shell_client::files::navigation::RailSource;
use sigo_types::id::{CoreId, EnvironmentId, SpaceId};
use std::sync::Arc;

#[cfg(test)]
use sigo_environment_client::FilesRootInfo;
use sigo_environment_client::{ChannelError, FilesTarget};
use sigo_shell_client::{
    FileLineRange, FilePeekSlice, FileViewId, FilesChangeEntrySlice, FilesConnection,
    FilesConnector, FilesProjection, FilesRailEntrySlice, FilesRailSlice, FilesSnapshotCache,
    SliceReceiver,
};
use sigo_types::BoxFuture;
use sigo_types::time::SystemClock;
use tokio::sync::watch;

use crate::account::AccountSnapshot;
use crate::computers::{ComputersManager, ComputersSnapshot};
use crate::local_files::{LocalFileAction, LocalFileError};
use crate::runtime::RuntimeSpawner;
use crate::terminal_interactions::FilePeekState;
use crate::workbench::WorkbenchManager;
use crate::worker::Worker;

mod terminal_insert;

pub use sigo_shell_client::files::snapshot_store::FilesSnapshotStore;
pub use terminal_insert::TerminalInsertError;

impl From<FilesRailEntrySlice> for FilesRailEntrySliceVm {
    fn from(s: FilesRailEntrySlice) -> Self {
        Self {
            path: s.path,
            name: s.name,
            directory: s.is_directory.then_some(FilesDirectoryVm {
                expanded: s.expanded,
                loading: s.loading,
                listed: s.listed,
            }),
            depth: s.depth,
            git_status: s
                .git_status
                .as_deref()
                .and_then(FileChangeStatus::from_code),
            contains_changes: s.contains_changes,
            ignored: s.ignored,
            live_agent: s.live_agent,
            match_start: s.match_start,
            match_end: s.match_end,
        }
    }
}

impl From<FilesChangeEntrySlice> for FilesChangeEntrySliceVm {
    fn from(s: FilesChangeEntrySlice) -> Self {
        Self {
            path: s.path,
            name: s.name,
            dir: s.dir,
            status: FileChangeStatus::from_code(&s.status).unwrap_or_default(),
            untracked: s.untracked,
            added: s.added,
            removed: s.removed,
            binary: s.binary,
            live_agent: s.live_agent,
        }
    }
}

impl From<FilesRailSlice> for FilesRailSliceVm {
    fn from(s: FilesRailSlice) -> Self {
        Self {
            open: s.open,
            active_tab: s.active_tab.as_str().into(),
            environment_id: s.environment_id.into(),
            core_id: s.core_id.into(),
            space_id: s.space_id.into(),
            root_handle: s.root_handle,
            root_name: s.root_name,
            root_detail: s.root_detail,
            root_path: s.root_path,
            root: FilesRootVm {
                is_git_repo: s.is_git_repo,
                is_local: s.is_local,
                pinned: s.pinned,
            },
            offline: s.offline,
            offline_title: s.offline_title,
            offline_detail: s.offline_detail,
            loading: s.loading,
            filter: FilesFilterVm {
                open: s.filter_open,
                query: s.filter_query,
                total_matches: s.filter_total_matches,
                truncated: s.filter_truncated,
                limit: s.filter_limit,
            },
            selected_path: s.selected_path,
            entries: s.entries.into_iter().map(Into::into).collect(),
            changes: s.changes.into_iter().map(Into::into).collect(),
            changes_state: s.changes_state.as_str().into(),
            changes_file_count: s.changes_file_count,
            changes_added: s.changes_added,
            changes_removed: s.changes_removed,
            error: s.error,
        }
    }
}

impl From<FileLineRange> for FileLineRangeVm {
    fn from(range: FileLineRange) -> Self {
        Self {
            start: range.start,
            end: range.end,
        }
    }
}

impl From<FilePeekSlice> for FilePeekSliceVm {
    fn from(s: FilePeekSlice) -> Self {
        Self {
            open: s.open,
            source: s.source.as_str().into(),
            environment_id: s.environment_id.into(),
            core_id: s.core_id.into(),
            root_handle: s.root_handle,
            path: s.path,
            resolved_path: s.resolved_path,
            name: s.name,
            dir: s.dir,
            view_mode: s.view_mode.as_str().into(),
            views: FileViewsVm {
                has_diff: s.has_diff,
                is_markdown: s.is_markdown,
            },
            kind: s.kind.as_str().into(),
            freshness: match s.freshness {
                sigo_shell_client::FileFreshness::Live => FileFreshnessVm::Live,
                sigo_shell_client::FileFreshness::Offline => FileFreshnessVm::Offline,
                sigo_shell_client::FileFreshness::Deleted => FileFreshnessVm::Deleted,
            },
            mime: s.mime,
            content: s.content,
            image_id: s.image_id,
            written_lines: s.written_lines.into_iter().map(Into::into).collect(),
            diff_patch: s.diff_patch,
            added: s.added,
            removed: s.removed,
            line_count: s.line_count,
            total_line_count: s.total_line_count,
            truncated: s.truncated,
            size_bytes: s.size_bytes,
            actions: FileActionsVm {
                is_local: s.is_local,
                can_open_externally: s.can_open_externally,
                can_pin_as_pane: s.can_pin_as_pane,
            },
            live_agent: s.live_agent,
            origin_label: s.origin_label,
            highlight_line: s.highlight_line,
            highlight_column: s.highlight_column,
            error: s.error,
        }
    }
}

// ---- EnvironmentClient -> ShellFilesPort adapter ----

/// Reaches the computers Desktop knows and runs Files work on the native runtime.
struct DesktopFilesConnector {
    runtime: RuntimeSpawner,
    computers: ComputersManager,
    workbench: WorkbenchManager,
}

impl FilesConnector for DesktopFilesConnector {
    /// Only a file confirmed to be on this Mac is local: a Remote machine shares the local
    /// Environment and differs by its core.
    fn connect<'a>(
        &'a self,
        target: &'a FilesTarget,
    ) -> BoxFuture<'a, Result<FilesConnection, ChannelError>> {
        Box::pin(async move {
            let (client, is_self) = self
                .computers
                .resolve_environment_client(Some(target.environment_id()))
                .await
                .map_err(|_| ChannelError::NotConnected)?;
            Ok(sigo_shell_client::files::connection::connected(
                target,
                self.workbench.connected_core(),
                client,
                is_self,
                self.computers
                    .client
                    .name(target.environment_id())
                    .unwrap_or_default(),
            ))
        })
    }

    fn spawn(&self, task: BoxFuture<'static, ()>) {
        self.runtime.spawn_tracked(task);
    }
}

/// Thin native controller that names the computer behind each Files entry point.
#[derive(Clone)]
pub struct FilesController {
    local_files: Worker,
    runtime: RuntimeSpawner,
    workbench: WorkbenchManager,
    layout: Option<crate::layout::LayoutController>,
    projection: Arc<FilesProjection>,
}

impl FilesController {
    #[must_use]
    pub fn new(
        runtime: RuntimeSpawner,
        computers: ComputersManager,
        workbench: WorkbenchManager,
        snapshots: Arc<dyn FilesSnapshotCache>,
        layout: Option<crate::layout::LayoutController>,
    ) -> Self {
        let shutdown = runtime.shutdown_token();
        let connector = DesktopFilesConnector {
            runtime: runtime.clone(),
            computers,
            workbench: workbench.clone(),
        };
        // Host keeps open files per session id, and several Desktops can reach one Host.
        #[expect(
            clippy::expect_used,
            reason = "the static prefix and a UUID always form a valid session ID"
        )]
        let session_id = format!("desktop-files-{}", uuid::Uuid::new_v4())
            .parse()
            .expect("valid desktop Files session UUID");
        Self {
            projection: Arc::new(FilesProjection::new(
                session_id,
                Arc::new(connector),
                snapshots,
                Arc::new(SystemClock),
                shutdown,
            )),
            runtime,
            workbench,
            layout,
            // Keep macOS package checks and /usr/bin/open off NSH and the snapshot writer.
            local_files: Worker::new("sigo-local-files", 4),
        }
    }

    pub fn follow_access(
        &self,
        account: watch::Receiver<AccountSnapshot>,
        computers: watch::Receiver<ComputersSnapshot>,
    ) {
        self.projection
            .follow_access(account, computers, scope, directory);
    }

    /// Resolves the focused-pane Files root target with the same rule as Scratch.
    #[must_use]
    pub fn resolve_root_target(&self) -> Option<crate::files_root::FilesRootTarget> {
        let layout = self.layout.as_ref()?;
        crate::files_root::resolve_files_root_target(&self.workbench, layout, None)
    }

    #[must_use]
    pub fn files_rail(&self) -> FilesRailSliceVm {
        self.projection.files_rail_snapshot().into()
    }

    #[must_use]
    pub fn file_peek(&self) -> FilePeekSliceVm {
        self.projection.file_peek_snapshot().into()
    }

    #[must_use]
    pub fn subscribe_files_rail(&self) -> SliceReceiver<FilesRailSlice> {
        self.projection.subscribe_files_rail()
    }

    #[must_use]
    pub fn subscribe_file_peek(&self) -> SliceReceiver<FilePeekSlice> {
        self.projection.subscribe_file_peek()
    }

    fn source(&self) -> RailSource {
        RailSource {
            core: self.workbench.subscribe_connected_core(),
            scene: self
                .layout
                .as_ref()
                .map(crate::layout::LayoutController::subscribe_scene),
        }
    }

    pub fn set_rail_open(&self, open: bool, space_id: Option<SpaceId>) {
        self.projection.set_rail_open(open, space_id, self.source());
    }

    pub fn restore_rail(&self) {
        self.projection.restore_rail(self.source());
    }

    pub fn set_rail_tab(&self, tab: &str) {
        self.projection.set_rail_tab(tab);
    }

    pub fn toggle_pin(&self) {
        self.projection.toggle_pin();
    }

    pub fn select_path(&self, path: Option<&str>) {
        self.projection.select_path(path);
    }

    pub fn set_filter(&self, open: bool, query: &str) {
        self.projection.set_filter_open(open);
        if !open {
            return;
        }
        let search = self.projection.set_filter_query(query);
        self.runtime.spawn_tracked(async move {
            let _ = search.await;
        });
    }

    pub fn toggle_dir(&self, path: String) {
        let projection = Arc::clone(&self.projection);
        self.runtime
            .spawn_tracked(async move { projection.toggle_dir(&path).await });
    }

    pub fn open_file_peek(&self, path: &str, mode: Option<&str>) {
        self.projection.open_file_peek(path, mode);
    }

    /// The diff of a changed file of the rail, `None` when its computer could not be asked.
    pub async fn read_change(&self, path: String) -> Option<String> {
        let projection = Arc::clone(&self.projection);
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.runtime.spawn_tracked(async move {
            let _ = tx.send(projection.read_change(&path).await.ok());
        });
        rx.await.ok().flatten()
    }

    pub fn open_file_from_chat(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        path: &str,
        diff_patch: Option<&str>,
    ) {
        self.projection
            .open_chat_path(environment_id, core_id, path, diff_patch);
    }

    /// Follows a terminal file link: a page on this Mac opens in the browser, every other file in
    /// `FilePeek`, which also shows a page that macOS could not open.
    pub fn sync_from_terminal_peek(&self, state: &FilePeekState) {
        if !names_web_page(state) {
            self.projection.sync_from_terminal_peek(state);
            return;
        }
        let this = self.clone();
        let state = state.clone();
        self.runtime.spawn_tracked(async move {
            if let Some(page) = this.projection.local_web_page(&state).await
                && this
                    .run_local_file(LocalFileAction::OpenFile, page)
                    .await
                    .is_ok()
            {
                this.close_file_peek();
            } else {
                this.projection.sync_from_terminal_peek(&state);
            }
        });
    }

    /// For a terminal link, which names its own computer.
    #[cfg(target_os = "macos")]
    pub(crate) const fn projection(&self) -> &Arc<FilesProjection> {
        &self.projection
    }

    #[must_use]
    pub fn open_linked_file(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        path: &str,
    ) -> bool {
        self.projection
            .open_linked_path(environment_id, core_id, path)
    }

    #[must_use]
    pub fn file_image(&self, image_id: u64) -> Option<Vec<u8>> {
        self.projection.file_image(image_id)
    }

    /// Loads the file of the current peek again, for `Try again` in its error state.
    pub fn retry_file_peek(&self) {
        self.projection.retry_file_peek();
    }

    pub fn set_peek_view_mode(&self, mode: &str) {
        self.projection.set_peek_view_mode(mode);
    }

    pub fn close_file_peek(&self) {
        self.workbench.interactions().close_file_peek();
        self.projection.close_file_peek();
    }

    /// Checks `path` for `action` and hands it to macOS, off the main thread.
    pub async fn run_local_file(
        &self,
        action: LocalFileAction,
        path: String,
    ) -> Result<(), LocalFileError> {
        let store = self.workbench.store().clone();
        self.local_files
            .run(move || crate::local_files::run(&store, action, &path))
            .await
            .unwrap_or(Err(LocalFileError::Failed))
    }

    #[must_use]
    pub fn open_file_pane(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        path: &str,
    ) -> FileViewId {
        self.projection
            .open_pane_path(environment_id, core_id, path)
    }

    #[must_use]
    pub fn subscribe_file_pane(&self, id: FileViewId) -> Option<SliceReceiver<FilePeekSlice>> {
        self.projection.subscribe_file_pane(id)
    }

    pub fn close_file_pane(&self, id: FileViewId) {
        self.projection.close_file_pane(id);
    }
}

fn scope(account: &AccountSnapshot) -> AccountScope {
    match account.phase {
        AccountStatus::SignedIn => AccountScope::SignedIn {
            origin: account.service_origin.clone(),
            id: account.account_id.as_str().to_owned(),
        },
        AccountStatus::SignedOut => AccountScope::SignedOut,
        _ => AccountScope::Pending,
    }
}

fn directory(snapshot: &ComputersSnapshot) -> Directory {
    Directory {
        signed_in: snapshot.signed_in,
        listed: snapshot.listed,
        computers: snapshot
            .computers
            .iter()
            .map(|computer| Computer {
                id: computer.environment_id.as_ref().clone(),
                local: computer.is_self,
                refused: computer.status == crate::computers::ComputerStatus::Refused,
            })
            .collect(),
    }
}

#[cfg(test)]
mod tests;
