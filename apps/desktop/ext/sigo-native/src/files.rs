//! Thin NSH signal and action binding layer for `sigo-shell-client::FilesProjection` and
//! `sigo-environment-client::FilesService` (ADR-0087, SIGO-1112).
//!
//! Contains ZERO domain logic. Adapts `FilesRailSlice` and `FilePeekSlice` into `JsObject`
//! view models published via equality-checked NSH `signal<T: PartialEq>` (`set`), names the
//! computer of each entry point, and gives `FilesProjection` its connections and its runtime.

use crate::binding_id::OptionalJsId;
use sigo_types::id::{CoreId, EnvironmentId, FilesSessionId, OperationId, SpaceId};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::{
    ChannelError, EnvironmentClient, EnvironmentClientError, FilesReadDiffResult,
    FilesReadFileResult, FilesReadPurpose, FilesRootInfo, FilesSearchStreamPort, FilesTarget,
    FilesTerminalResolveModeInfo, FilesTerminalSource, FilesTerminalTarget,
    FilesTerminalTargetKind, FilesWatchChangesStreamPort, FilesWatchStreamPort, ListDirInfo,
    OpenRootForFileInfo, ResolveTerminalPathInfo,
};
use sigo_shell_client::{
    FileLineRange, FilePeekSlice, FileViewId, FilesChangeEntrySlice, FilesConnection,
    FilesConnector, FilesProjection, FilesRailEntrySlice, FilesRailSlice, FilesSnapshotCache,
    ShellFilesPort, SliceReceiver, build_direct_chat_patch_peek, build_failed_file_slice,
};
use sigo_types::BoxFuture;
use sigo_types::time::SystemClock;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use crate::account::AccountSnapshot;
use crate::computers::{ComputersManager, ComputersSnapshot};
use crate::local_files::{LocalFileAction, LocalFileCommand, LocalFileError};
use crate::runtime::RuntimeSpawner;
use crate::terminal_interactions::FilePeekState;
use crate::workbench::WorkbenchManager;
use crate::worker::Worker;

mod snapshot_store;
mod terminal_insert;

pub use snapshot_store::FilesSnapshotStore;
pub use terminal_insert::TerminalInsertError;

// ---- Thin JsObject mirrors of `sigo-shell-client` PartialEq slices (zero revision fields) ----

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct FilesRailEntrySliceVm {
    pub path: String,
    pub name: String,
    pub is_directory: bool,
    pub expanded: bool,
    pub loading: bool,
    /// The rows of this folder are known, so it opens also while its computer is away.
    pub listed: bool,
    pub depth: u32,
    pub git_status: Option<String>,
    pub contains_changes: bool,
    pub ignored: bool,
    pub live_agent: Option<String>,
    pub match_start: Option<u32>,
    pub match_end: Option<u32>,
}

impl From<FilesRailEntrySlice> for FilesRailEntrySliceVm {
    fn from(s: FilesRailEntrySlice) -> Self {
        Self {
            path: s.path,
            name: s.name,
            is_directory: s.is_directory,
            expanded: s.expanded,
            loading: s.loading,
            listed: s.listed,
            depth: s.depth,
            git_status: s.git_status,
            contains_changes: s.contains_changes,
            ignored: s.ignored,
            live_agent: s.live_agent,
            match_start: s.match_start,
            match_end: s.match_end,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct FilesChangeEntrySliceVm {
    pub path: String,
    pub name: String,
    pub dir: String,
    pub status: String,
    pub untracked: bool,
    pub added: u64,
    pub removed: u64,
    pub binary: bool,
    pub live_agent: Option<String>,
}

impl From<FilesChangeEntrySlice> for FilesChangeEntrySliceVm {
    fn from(s: FilesChangeEntrySlice) -> Self {
        Self {
            path: s.path,
            name: s.name,
            dir: s.dir,
            status: s.status,
            untracked: s.untracked,
            added: s.added,
            removed: s.removed,
            binary: s.binary,
            live_agent: s.live_agent,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct FilesRailSliceVm {
    pub open: bool,
    pub active_tab: String,
    pub environment_id: OptionalJsId<EnvironmentId>,
    pub core_id: OptionalJsId<CoreId>,
    pub space_id: OptionalJsId<SpaceId>,
    pub root_handle: String,
    pub root_name: String,
    pub root_detail: String,
    pub root_path: String,
    pub is_git_repo: bool,
    pub is_local: bool,
    pub pinned: bool,
    pub offline: bool,
    pub offline_title: String,
    pub offline_detail: String,
    pub loading: bool,
    pub filter_open: bool,
    pub filter_query: String,
    pub filter_total_matches: Option<u64>,
    pub filter_truncated: bool,
    /// The most matches that are listed.
    pub filter_limit: u32,
    pub selected_path: Option<String>,
    pub entries: Vec<FilesRailEntrySliceVm>,
    pub changes: Vec<FilesChangeEntrySliceVm>,
    pub changes_state: String,
    pub changes_file_count: u64,
    pub changes_added: u64,
    pub changes_removed: u64,
    pub error: Option<String>,
}

impl From<FilesRailSlice> for FilesRailSliceVm {
    fn from(s: FilesRailSlice) -> Self {
        Self {
            open: s.open,
            active_tab: s.active_tab,
            environment_id: s.environment_id.into(),
            core_id: s.core_id.into(),
            space_id: s.space_id.into(),
            root_handle: s.root_handle,
            root_name: s.root_name,
            root_detail: s.root_detail,
            root_path: s.root_path,
            is_git_repo: s.is_git_repo,
            is_local: s.is_local,
            pinned: s.pinned,
            offline: s.offline,
            offline_title: s.offline_title,
            offline_detail: s.offline_detail,
            loading: s.loading,
            filter_open: s.filter_open,
            filter_query: s.filter_query,
            filter_total_matches: s.filter_total_matches,
            filter_truncated: s.filter_truncated,
            filter_limit: s.filter_limit,
            selected_path: s.selected_path,
            entries: s.entries.into_iter().map(Into::into).collect(),
            changes: s.changes.into_iter().map(Into::into).collect(),
            changes_state: s.changes_state,
            changes_file_count: s.changes_file_count,
            changes_added: s.changes_added,
            changes_removed: s.changes_removed,
            error: s.error,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
pub struct FileLineRangeVm {
    pub start: u32,
    pub end: u32,
}

impl From<FileLineRange> for FileLineRangeVm {
    fn from(range: FileLineRange) -> Self {
        Self {
            start: range.start,
            end: range.end,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct FilePeekSliceVm {
    pub open: bool,
    pub source: String,
    pub environment_id: OptionalJsId<EnvironmentId>,
    pub core_id: OptionalJsId<CoreId>,
    pub root_handle: String,
    pub path: String,
    pub resolved_path: String,
    pub name: String,
    pub dir: String,
    pub view_mode: String,
    pub has_diff: bool,
    pub is_markdown: bool,
    pub kind: String,
    pub freshness: String,
    pub mime: String,
    pub content: String,
    pub image_id: Option<u64>,
    pub written_lines: Vec<FileLineRangeVm>,
    pub diff_patch: String,
    pub added: u64,
    pub removed: u64,
    pub line_count: u64,
    pub total_line_count: u64,
    pub truncated: bool,
    pub size_bytes: u64,
    pub is_local: bool,
    pub can_open_externally: bool,
    pub can_pin_as_pane: bool,
    pub live_agent: Option<String>,
    pub origin_label: Option<String>,
    pub highlight_line: Option<u32>,
    pub highlight_column: Option<u32>,
    pub error: Option<String>,
}

impl From<FilePeekSlice> for FilePeekSliceVm {
    fn from(s: FilePeekSlice) -> Self {
        Self {
            open: s.open,
            source: s.source,
            environment_id: s.environment_id.into(),
            core_id: s.core_id.into(),
            root_handle: s.root_handle,
            path: s.path,
            resolved_path: s.resolved_path,
            name: s.name,
            dir: s.dir,
            view_mode: s.view_mode,
            has_diff: s.has_diff,
            is_markdown: s.is_markdown,
            kind: s.kind,
            freshness: s.freshness.label().to_owned(),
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
            is_local: s.is_local,
            can_open_externally: s.can_open_externally,
            can_pin_as_pane: s.can_pin_as_pane,
            live_agent: s.live_agent,
            origin_label: s.origin_label,
            highlight_line: s.highlight_line,
            highlight_column: s.highlight_column,
            error: s.error,
        }
    }
}

// ---- EnvironmentClient -> ShellFilesPort adapter ----

struct EnvironmentFilesPort {
    client: EnvironmentClient,
}

impl ShellFilesPort for EnvironmentFilesPort {
    fn open_root_for_space<'a>(
        &'a self,
        files_target: &'a FilesTarget,
        space_id: &'a SpaceId,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<FilesRootInfo, EnvironmentClientError>> {
        Box::pin(async move {
            self.client
                .files_open_root_for_space(files_target, space_id, operation_id)
                .await
        })
    }

    fn open_root_for_file<'a>(
        &'a self,
        files_target: &'a FilesTarget,
        path: &'a str,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<OpenRootForFileInfo, EnvironmentClientError>> {
        Box::pin(async move {
            self.client
                .files_open_root_for_file(files_target, path, operation_id)
                .await
        })
    }

    fn resolve_terminal_path<'a>(
        &'a self,
        source: &'a FilesTerminalSource,
        target: &'a FilesTerminalTarget,
        mode: FilesTerminalResolveModeInfo,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<ResolveTerminalPathInfo, EnvironmentClientError>> {
        Box::pin(async move {
            self.client
                .files_resolve_terminal_path(source, target, mode, operation_id)
                .await
        })
    }

    fn list_dir<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<ListDirInfo, EnvironmentClientError>> {
        Box::pin(async move { self.client.files_list_dir(root, path, operation_id).await })
    }

    fn read_file<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        max_bytes: Option<u64>,
        purpose: FilesReadPurpose,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<FilesReadFileResult, EnvironmentClientError>> {
        Box::pin(async move {
            self.client
                .files_read_file(root, path, max_bytes, purpose, operation_id)
                .await
        })
    }

    fn read_diff<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<FilesReadDiffResult, EnvironmentClientError>> {
        Box::pin(async move { self.client.files_read_diff(root, path, operation_id).await })
    }

    fn watch_files<'a>(
        &'a self,
        root: &'a str,
        operation_id: &'a OperationId,
        session_id: &'a FilesSessionId,
    ) -> BoxFuture<'a, Result<Box<dyn FilesWatchStreamPort>, EnvironmentClientError>> {
        Box::pin(async move {
            self.client
                .files_watch(root, operation_id, session_id)
                .await
        })
    }

    fn watch_changes<'a>(
        &'a self,
        root: &'a str,
        operation_id: &'a OperationId,
        session_id: &'a FilesSessionId,
    ) -> BoxFuture<'a, Result<Box<dyn FilesWatchChangesStreamPort>, EnvironmentClientError>> {
        Box::pin(async move {
            self.client
                .files_watch_changes(root, operation_id, session_id)
                .await
        })
    }

    fn search_files<'a>(
        &'a self,
        root: &'a str,
        query: &'a str,
        limit: Option<u32>,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<Box<dyn FilesSearchStreamPort>, EnvironmentClientError>> {
        Box::pin(async move {
            self.client
                .files_search(root, query, limit, operation_id)
                .await
        })
    }

    fn set_open_files<'a>(
        &'a self,
        session_id: &'a FilesSessionId,
        root: &'a str,
        paths: &'a [String],
    ) -> BoxFuture<'a, Result<(), EnvironmentClientError>> {
        Box::pin(async move {
            self.client
                .files_set_open_files(session_id, root, paths)
                .await
        })
    }

    fn cancel_operation<'a>(
        &'a self,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        Box::pin(async move { self.client.files_cancel_operation(operation_id).await })
    }
}

/// How long a restored rail waits for its Space before it shows the last known tree.
const RESTORE_WAIT: Duration = Duration::from_secs(5);

/// Reaches the computers Desktop knows and runs Files work on the native runtime.
struct DesktopFilesConnector {
    runtime: RuntimeSpawner,
    computers: ComputersManager,
    workbench: WorkbenchManager,
}

impl DesktopFilesConnector {
    /// A Remote machine has its own name; any other core has that of its Computer.
    fn computer_name(&self, target: &FilesTarget) -> String {
        let machine = self
            .workbench
            .connected_core()
            .filter(|core| core.machine_target && &core.core_id == target.core_id());
        if let Some(machine) = machine {
            return machine.core_name;
        }
        let computers = self.computers.snapshot().computers;
        computers
            .into_iter()
            .find(|computer| computer.environment_id.as_ref() == target.environment_id())
            .map(|computer| computer.name)
            .unwrap_or_default()
    }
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
            Ok(FilesConnection {
                port: Arc::new(EnvironmentFilesPort { client }),
                computer_name: self.computer_name(target),
                is_local: is_self && self.workbench.is_local_core(target.core_id()),
            })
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
    /// Ends the wait for a core when the rail closes or opens again.
    rail_wait: Arc<Mutex<CancellationToken>>,
}

impl FilesController {
    #[must_use]
    pub fn new(
        runtime: RuntimeSpawner,
        computers: ComputersManager,
        workbench: WorkbenchManager,
        snapshots: Arc<dyn FilesSnapshotCache>,
    ) -> Self {
        let shutdown = runtime.shutdown_token();
        let connector = DesktopFilesConnector {
            runtime: runtime.clone(),
            computers,
            workbench: workbench.clone(),
        };
        // Host keeps open files per session id, and several Desktops can reach one Host.
        let session_id = format!("desktop-files-{}", uuid::Uuid::new_v4())
            .parse()
            .expect("valid desktop Files session UUID");
        Self {
            projection: Arc::new(FilesProjection::new(
                session_id,
                Arc::new(connector),
                snapshots,
                Arc::new(SystemClock),
                shutdown.clone(),
            )),
            runtime,
            workbench,
            layout: None,
            // Keep macOS package checks and /usr/bin/open off NSH and the snapshot writer.
            local_files: Worker::new("sigo-local-files", 4),
            rail_wait: Arc::new(Mutex::new(shutdown.child_token())),
        }
    }

    /// Keeps tree snapshots only for the signed-in account and the Computers it can open.
    pub fn follow_access(
        &self,
        mut account: watch::Receiver<AccountSnapshot>,
        mut computers: watch::Receiver<ComputersSnapshot>,
    ) {
        if let Some(scope) = snapshot_scope(&account.borrow_and_update()) {
            self.projection.set_snapshot_scope(&scope);
        }
        let projection = Arc::clone(&self.projection);
        let shutdown = self.runtime.shutdown_token();
        self.runtime.spawn_tracked(async move {
            let mut known = BTreeMap::new();
            let mut pruned = false;
            loop {
                let now = computers.borrow_and_update().clone();
                // A Computer can leave the account while Sigo is closed.
                pruned &= now.signed_in;
                if !pruned && let Some(kept) = account_computers(&now) {
                    projection.retain_environments(kept);
                    pruned = true;
                }
                for environment_id in lost_computers(&mut known, &now) {
                    projection.forget_environment(&environment_id);
                }
                let changed = tokio::select! {
                    biased;
                    () = shutdown.cancelled() => return,
                    changed = account.changed() => changed,
                    changed = computers.changed() => changed,
                };
                if changed.is_err() {
                    return;
                }
                if let Some(scope) = snapshot_scope(&account.borrow_and_update()) {
                    projection.set_snapshot_scope(&scope);
                }
            }
        });
    }

    /// Attaches the layout controller so Files and Scratch share one Files root resolver
    /// (`Decision 0113`, `SIGO-1189`).
    pub fn attach_layout(&mut self, layout: crate::layout::LayoutController) {
        self.layout = Some(layout);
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

    /// Opens or closes the Files right rail.
    ///
    /// The rail shows the selected core's Space; `space_id` is used only when no focused pane
    /// names one. Without a selected core it opens offline and loads once there is one.
    pub fn set_rail_open(&self, open: bool, space_id: Option<SpaceId>) {
        let wait = self.renew_rail_wait();
        if !open {
            self.projection.close_rail();
            return;
        }
        if self.open_rail(space_id.as_ref()) {
            return;
        }
        self.open_rail_offline();
        self.open_rail_once_possible(space_id, wait, None);
    }

    /// Shows the last known tree of the selected core, or of any when none is selected.
    fn open_rail_offline(&self) {
        let target = self.workbench.files_target().ok();
        self.projection.open_rail_offline(target.as_ref());
    }

    /// Opens the rail that was open when the app quit. The core and its Spaces come later, so the
    /// rail shows that it loads until there is a Space to show, or until that takes too long.
    pub fn restore_rail(&self) {
        let wait = self.renew_rail_wait();
        self.projection.open_rail_loading();
        self.open_rail_once_possible(None, wait, Some(RESTORE_WAIT));
    }

    /// Ends the wait of an earlier call and returns the token of the next one.
    fn renew_rail_wait(&self) -> CancellationToken {
        let wait = self.runtime.shutdown_token().child_token();
        std::mem::replace(
            &mut *self
                .rail_wait
                .lock()
                .unwrap_or_else(PoisonError::into_inner),
            wait.clone(),
        )
        .cancel();
        wait
    }

    /// Tries again whenever the selected core or the layout changes, until the rail opens. After
    /// `offline_after` it counts as offline meanwhile.
    fn open_rail_once_possible(
        &self,
        space_id: Option<SpaceId>,
        wait: CancellationToken,
        mut offline_after: Option<Duration>,
    ) {
        let this = self.clone();
        let mut core = self.workbench.subscribe_connected_core();
        let mut scene = self
            .layout
            .as_ref()
            .map(crate::layout::LayoutController::subscribe_scene);
        self.runtime.spawn_tracked(async move {
            let started = tokio::time::Instant::now();
            loop {
                core.borrow_and_update();
                if let Some(scene) = &mut scene {
                    scene.borrow_and_update();
                }
                if wait.is_cancelled() || this.open_rail(space_id.as_ref()) {
                    return;
                }
                let scene_changed = async {
                    match &mut scene {
                        Some(scene) => scene.changed().await,
                        None => std::future::pending().await,
                    }
                };
                let too_long = async {
                    match offline_after {
                        Some(limit) => tokio::time::sleep_until(started + limit).await,
                        None => std::future::pending().await,
                    }
                };
                let changed = tokio::select! {
                    biased;
                    () = wait.cancelled() => return,
                    () = too_long => {
                        offline_after = None;
                        this.open_rail_offline();
                        continue;
                    }
                    changed = core.changed() => changed,
                    changed = scene_changed => changed,
                };
                if changed.is_err() {
                    return;
                }
            }
        });
    }

    /// Opens the rail for the selected core; `false` when none is selected or no Space is known.
    fn open_rail(&self, space_id: Option<&SpaceId>) -> bool {
        let Ok(target) = self.workbench.files_target() else {
            return false;
        };
        // Share the focused-pane root rule with Scratch; fall back to the explicit Space only
        // when the resolver has no usable Workbench target (e.g. an empty workspace shell).
        let resolved_space_id = self
            .resolve_root_target()
            .and_then(|target| match target.kind {
                crate::files_root::FilesRootTargetKind::Space { space_id } => Some(space_id),
                _ => Some(target.space_id),
            })
            .or_else(|| space_id.cloned())
            .or_else(|| {
                let scene = self.layout.as_ref()?.current_scene()?;
                (&scene.core_id == target.core_id())
                    .then_some(scene.active_space_id)
                    .flatten()
            });
        let Some(resolved_space_id) = resolved_space_id else {
            return false;
        };
        self.projection.open_rail(&target, &resolved_space_id);
        true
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

    pub fn set_filter(&self, open: bool, query: String) {
        self.projection.set_filter_open(open);
        if !open {
            return;
        }
        let projection = Arc::clone(&self.projection);
        self.runtime.spawn_tracked(async move {
            let _ = projection.set_filter_query(&query).await;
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

    /// Entry point #3: a Chat card names the Environment and core of the pane it is in.
    pub fn open_file_from_chat(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        path: &str,
        diff_patch: Option<&str>,
    ) {
        match (
            FilesTarget::new(environment_id.clone(), core_id.clone()),
            diff_patch,
        ) {
            (Ok(target), _) => self
                .projection
                .open_file_from_chat(target, path, diff_patch),
            (Err(_), Some(patch)) => self
                .projection
                .apply_direct_file_peek(build_direct_chat_patch_peek(path, patch, false)),
            (Err(err), None) => self
                .projection
                .apply_direct_file_peek(build_failed_file_slice("chat", path, &err)),
        }
    }

    /// Entry point #2: Syncs a terminal `Cmd+click` file link into `FilePeek`. The computer the
    /// terminal runs on resolves and reads the file.
    pub fn sync_from_terminal_peek(&self, state: &FilePeekState) {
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
                self.projection
                    .apply_direct_file_peek(build_failed_file_slice("terminal", path, &err));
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
        self.projection.open_file_from_terminal_link(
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
    pub fn open_linked_file(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        path: &str,
    ) -> bool {
        match FilesTarget::new(environment_id.clone(), core_id.clone()) {
            Ok(target) => self.projection.open_linked_file(target, path),
            Err(err) => {
                self.projection
                    .apply_direct_file_peek(build_failed_file_slice("link", path, &err));
                true
            }
        }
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
            .run(move || {
                LocalFileCommand::resolve(action, &path).and_then(|command| command.run(&store))
            })
            .await
            .unwrap_or(Err(LocalFileError::Failed))
    }

    /// Opens the file of a `PaneContent::File` pane (Entry point #4) on the Environment and core
    /// of the scene that holds the pane. It stays live until [`Self::close_file_pane`].
    #[must_use]
    pub fn open_file_pane(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        path: &str,
    ) -> FileViewId {
        match FilesTarget::new(environment_id.clone(), core_id.clone()) {
            Ok(target) => self.projection.open_file_pane(target, path),
            Err(err) => self.projection.open_failed_file_pane(path, &err),
        }
    }

    #[must_use]
    pub fn subscribe_file_pane(&self, id: FileViewId) -> Option<SliceReceiver<FilePeekSlice>> {
        self.projection.subscribe_file_pane(id)
    }

    pub fn close_file_pane(&self, id: FileViewId) {
        self.projection.close_file_pane(id);
    }
}

/// The account that owns the snapshots, or `None` while a sign-in is not decided.
fn snapshot_scope(account: &AccountSnapshot) -> Option<String> {
    match account.phase.as_str() {
        "signedIn" => Some(format!(
            "account {} {}",
            account.service_origin,
            account.account_id.as_str()
        )),
        "signedOut" => Some(String::from("signed-out")),
        _ => None,
    }
}

/// Every Computer whose snapshots may stay: those of the account and this one. `None` until the
/// account's list and this computer are both known.
fn account_computers(now: &ComputersSnapshot) -> Option<BTreeSet<EnvironmentId>> {
    let complete = now.listed && now.computers.iter().any(|computer| computer.is_self);
    complete.then(|| {
        let ids = now
            .computers
            .iter()
            .map(|c| c.environment_id.as_ref().clone());
        ids.collect()
    })
}

/// Computers that began to refuse this device, or left the account, since the last call. `known`
/// holds whether each refuses it. A sign-out empties the list without taking access away.
fn lost_computers(
    known: &mut BTreeMap<EnvironmentId, bool>,
    now: &ComputersSnapshot,
) -> Vec<EnvironmentId> {
    let next: BTreeMap<EnvironmentId, bool> = now
        .computers
        .iter()
        .map(|computer| {
            (
                computer.environment_id.as_ref().clone(),
                computer.status == "refused",
            )
        })
        .collect();
    let refused = next
        .iter()
        .filter(|(id, refused)| **refused && known.get(*id) != Some(&true));
    let removed = known
        .iter()
        .filter(|(id, _)| now.signed_in && !next.contains_key(*id));
    let lost = refused.chain(removed).map(|(id, _)| id.clone()).collect();
    *known = next;
    lost
}

#[cfg(test)]
mod tests;
