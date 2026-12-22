//! Thin NSH signal and action binding layer for `sigo-shell-client::FilesProjection` and
//! `sigo-environment-client::FilesService` (ADR-0087, SIGO-1112).
//!
//! Contains ZERO domain logic. Adapts `FilesRailSlice` and `FilePeekSlice` into `JsObject`
//! view models published via equality-checked NSH `signal<T: PartialEq>` (`set`), and drives
//! on-demand `Watch` / `WatchChanges` streams using tracked tasks cancelled immediately when
//! the Files right rail closes.

use std::path::Path;
use std::sync::Arc;

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::{
    EnvironmentClient, EnvironmentClientError, FilesReadDiffResult, FilesReadFileResult,
    FilesReadPurpose, FilesRootInfo, FilesSearchStreamPort, FilesTerminalResolveModeInfo,
    FilesTerminalTarget, FilesTerminalTargetKind, FilesWatchChangesStreamPort,
    FilesWatchStreamPort, ListDirInfo, OpenRootForFileInfo, ResolveTerminalPathInfo,
};
use sigo_shell_client::{
    BoxFuture, FilePeekSlice, FilesChangeEntrySlice, FilesProjection, FilesRailEntrySlice,
    FilesRailSlice, ShellFilesPort, SliceReceiver, build_direct_chat_patch_peek,
    build_loading_pane_file_slice, build_local_fallback_peek, build_local_pane_file_slice,
};

use crate::computers::ComputersManager;
use crate::runtime::RuntimeSpawner;
use crate::state::ShellError;
use crate::terminal_interactions::FilePeekState;
use crate::workbench::WorkbenchManager;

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
    pub environment_id: String,
    pub space_id: String,
    pub root_handle: String,
    pub root_name: String,
    pub root_detail: String,
    pub root_path: String,
    pub is_git_repo: bool,
    pub is_local: bool,
    pub pinned: bool,
    pub offline: bool,
    pub offline_detail: String,
    pub loading: bool,
    pub filter_open: bool,
    pub filter_query: String,
    pub selected_path: Option<String>,
    pub entries: Vec<FilesRailEntrySliceVm>,
    pub changes: Vec<FilesChangeEntrySliceVm>,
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
            environment_id: s.environment_id,
            space_id: s.space_id,
            root_handle: s.root_handle,
            root_name: s.root_name,
            root_detail: s.root_detail,
            root_path: s.root_path,
            is_git_repo: s.is_git_repo,
            is_local: s.is_local,
            pinned: s.pinned,
            offline: s.offline,
            offline_detail: s.offline_detail,
            loading: s.loading,
            filter_open: s.filter_open,
            filter_query: s.filter_query,
            selected_path: s.selected_path,
            entries: s.entries.into_iter().map(Into::into).collect(),
            changes: s.changes.into_iter().map(Into::into).collect(),
            changes_file_count: s.changes_file_count,
            changes_added: s.changes_added,
            changes_removed: s.changes_removed,
            error: s.error,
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
    pub environment_id: String,
    pub root_handle: String,
    pub path: String,
    pub resolved_path: String,
    pub name: String,
    pub dir: String,
    pub view_mode: String,
    pub has_diff: bool,
    pub is_markdown: bool,
    pub kind: String,
    pub mime: String,
    pub content: String,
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
            environment_id: s.environment_id,
            root_handle: s.root_handle,
            path: s.path,
            resolved_path: s.resolved_path,
            name: s.name,
            dir: s.dir,
            view_mode: s.view_mode,
            has_diff: s.has_diff,
            is_markdown: s.is_markdown,
            kind: s.kind,
            mime: s.mime,
            content: s.content,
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
        environment_id: &'a str,
        core_id: &'a str,
        space_id: &'a str,
        operation_id: &'a str,
    ) -> BoxFuture<'a, Result<FilesRootInfo, EnvironmentClientError>> {
        Box::pin(async move {
            self.client
                .files_open_root_for_space(environment_id, core_id, space_id, operation_id)
                .await
        })
    }

    fn open_root_for_file<'a>(
        &'a self,
        environment_id: &'a str,
        core_id: &'a str,
        path: &'a str,
        operation_id: &'a str,
    ) -> BoxFuture<'a, Result<OpenRootForFileInfo, EnvironmentClientError>> {
        Box::pin(async move {
            self.client
                .files_open_root_for_file(environment_id, core_id, path, operation_id)
                .await
        })
    }

    fn resolve_terminal_path<'a>(
        &'a self,
        environment_id: &'a str,
        core_id: &'a str,
        terminal_id: &'a str,
        target: &'a FilesTerminalTarget,
        mode: FilesTerminalResolveModeInfo,
        operation_id: &'a str,
    ) -> BoxFuture<'a, Result<ResolveTerminalPathInfo, EnvironmentClientError>> {
        Box::pin(async move {
            self.client
                .files_resolve_terminal_path(
                    environment_id,
                    core_id,
                    terminal_id,
                    target,
                    mode,
                    operation_id,
                )
                .await
        })
    }

    fn list_dir<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        operation_id: &'a str,
    ) -> BoxFuture<'a, Result<ListDirInfo, EnvironmentClientError>> {
        Box::pin(async move { self.client.files_list_dir(root, path, operation_id).await })
    }

    fn read_file<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        max_bytes: Option<u64>,
        purpose: FilesReadPurpose,
        operation_id: &'a str,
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
        operation_id: &'a str,
    ) -> BoxFuture<'a, Result<FilesReadDiffResult, EnvironmentClientError>> {
        Box::pin(async move { self.client.files_read_diff(root, path, operation_id).await })
    }

    fn watch_files<'a>(
        &'a self,
        root: &'a str,
        operation_id: &'a str,
        session_id: &'a str,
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
        operation_id: &'a str,
        session_id: &'a str,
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
        operation_id: &'a str,
    ) -> BoxFuture<'a, Result<Box<dyn FilesSearchStreamPort>, EnvironmentClientError>> {
        Box::pin(async move {
            self.client
                .files_search(root, query, limit, operation_id)
                .await
        })
    }

    fn set_open_files<'a>(
        &'a self,
        session_id: &'a str,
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
        operation_id: &'a str,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        Box::pin(async move { self.client.files_cancel_operation(operation_id).await })
    }
}

/// Thin native controller wiring `FilesProjection` to `EnvironmentClient` and tracked watch tasks.
#[derive(Clone)]
pub struct FilesController {
    runtime: RuntimeSpawner,
    handle: tokio::runtime::Handle,
    computers: ComputersManager,
    workbench: WorkbenchManager,
    layout: Option<crate::layout::LayoutController>,
    projection: Arc<FilesProjection>,
}

impl FilesController {
    #[must_use]
    pub fn new(
        runtime: RuntimeSpawner,
        handle: tokio::runtime::Handle,
        computers: ComputersManager,
        workbench: WorkbenchManager,
    ) -> Self {
        Self {
            runtime,
            handle,
            computers,
            workbench,
            layout: None,
            projection: Arc::new(FilesProjection::default()),
        }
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

    /// Opens or closes the Files right rail with strictly on-demand watch subscriptions.
    pub fn set_rail_open(
        &self,
        open: bool,
        environment_id: String,
        space_id: String,
    ) -> Result<(), ShellError> {
        if !open {
            self.projection.close_rail();
            return Ok(());
        }
        // Share the focused-pane root rule with Scratch; fall back to the explicit Space only
        // when the resolver has no usable Workbench target (e.g. an empty workspace shell).
        let resolved_space_id = self
            .resolve_root_target()
            .and_then(|target| match target.kind {
                crate::files_root::FilesRootTargetKind::Space { space_id } => Some(space_id),
                _ => (!target.space_id.is_empty()).then_some(target.space_id),
            })
            .filter(|id| !id.is_empty())
            .unwrap_or(space_id);
        let this = self.clone();
        self.runtime.spawn_tracked(async move {
            let (client, is_local) = match this
                .computers
                .resolve_environment_client(&environment_id)
                .await
            {
                Ok(pair) => pair,
                Err(err) => {
                    this.projection.set_offline(true, &err.to_string());
                    return;
                }
            };
            let port = EnvironmentFilesPort {
                client: client.clone(),
            };
            let Ok(cancel) = this
                .projection
                .open_rail(
                    &port,
                    &environment_id,
                    "",
                    &resolved_space_id,
                    is_local,
                    None,
                )
                .await
            else {
                return;
            };
            let root_handle = this.projection.files_rail_snapshot().root_handle;
            if root_handle.is_empty() {
                return;
            }
            let session_id = this.projection.session_id().to_owned();

            // Spawn Watch stream task bound to `cancel` (immediately cancelled on close_rail).
            let proj_w = Arc::clone(&this.projection);
            let client_w = client.clone();
            let root_w = root_handle.clone();
            let sess_w = session_id.clone();
            let cancel_w = cancel.clone();
            this.runtime.spawn_tracked(async move {
                if let Ok(mut stream) = client_w.files_watch(&root_w, "watch-files", &sess_w).await
                {
                    let _ = proj_w.ingest_watch_stream(stream.as_mut(), cancel_w).await;
                }
            });

            // Spawn WatchChanges stream task bound to `cancel`.
            let proj_c = Arc::clone(&this.projection);
            let client_c = client;
            let root_c = root_handle;
            let sess_c = session_id;
            let cancel_c = cancel;
            this.runtime.spawn_tracked(async move {
                if let Ok(mut stream) = client_c
                    .files_watch_changes(&root_c, "watch-changes", &sess_c)
                    .await
                {
                    let _ = proj_c
                        .ingest_watch_changes_stream(stream.as_mut(), cancel_c)
                        .await;
                }
            });
        });
        Ok(())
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
        let this = self.clone();
        self.runtime.spawn_tracked(async move {
            let env_id = this.projection.files_rail_snapshot().environment_id;
            if let Ok((client, _)) = this.computers.resolve_environment_client(&env_id).await {
                let port = EnvironmentFilesPort { client };
                let _ = this.projection.set_filter_query(&port, &query).await;
            }
        });
    }

    pub fn toggle_dir(&self, path: String) {
        let this = self.clone();
        self.runtime.spawn_tracked(async move {
            let env_id = this.projection.files_rail_snapshot().environment_id;
            if let Ok((client, _)) = this.computers.resolve_environment_client(&env_id).await {
                let port = EnvironmentFilesPort { client };
                let _ = this.projection.toggle_dir(&port, &path).await;
            }
        });
    }

    pub fn open_file_peek(&self, path: String, mode: Option<String>) {
        let this = self.clone();
        self.runtime.spawn_tracked(async move {
            let env_id = this.projection.files_rail_snapshot().environment_id;
            if let Ok((client, _)) = this.computers.resolve_environment_client(&env_id).await {
                let port = EnvironmentFilesPort { client };
                let _ = this
                    .projection
                    .open_file_peek(&port, &path, mode.as_deref(), "rail", None, None, None)
                    .await;
            }
        });
    }

    pub fn open_file_from_chat(&self, path: String, diff_patch: Option<String>) {
        let this = self.clone();
        self.runtime.spawn_tracked(async move {
            let env_id = this.projection.files_rail_snapshot().environment_id;
            if let Ok((client, is_local)) = this.computers.resolve_environment_client(&env_id).await
            {
                let port = EnvironmentFilesPort { client };
                let _ = this
                    .projection
                    .open_file_from_chat(&port, &env_id, "", &path, is_local, diff_patch.as_deref())
                    .await;
            } else if let Some(patch) = diff_patch {
                this.projection
                    .apply_direct_file_peek(build_direct_chat_patch_peek(&path, &patch));
            }
        });
    }

    /// Entry point #2: Syncs a terminal `Cmd+click` file link into `FilePeek` (resolving via
    /// `ResolveTerminalPath` when daemon FilesService is available, with local fallback).
    pub fn sync_from_terminal_peek(&self, state: &FilePeekState) {
        if !state.open {
            self.close_file_peek();
            return;
        }
        let this = self.clone();
        let state = state.clone();
        self.runtime.spawn_tracked(async move {
            let env_id = this.projection.files_rail_snapshot().environment_id;
            if let Ok((client, _)) = this.computers.resolve_environment_client(&env_id).await {
                let port = EnvironmentFilesPort { client };
                let target = FilesTerminalTarget {
                    kind: if state.resolved_path.starts_with('/') {
                        FilesTerminalTargetKind::Path
                    } else {
                        FilesTerminalTargetKind::Relative
                    },
                    value: state.resolved_path.clone(),
                    raw_value: state.raw_path.clone(),
                    directory_uri: String::new(),
                };
                if let Ok(true) = this
                    .projection
                    .open_file_from_terminal_link(
                        &port,
                        &env_id,
                        "",
                        &state.pane_id,
                        &target,
                        state.is_local,
                        Some("Opened from terminal"),
                        state.line,
                        state.column,
                    )
                    .await
                {
                    return;
                }
            }
            // Fallback for local files when FilesService is unavailable.
            let content = if state.is_local {
                let resolved_for_fs = state.resolved_path.clone();
                tokio::task::spawn_blocking(move || {
                    std::fs::read_to_string(Path::new(&resolved_for_fs)).unwrap_or_default()
                })
                .await
                .unwrap_or_default()
            } else {
                String::new()
            };
            this.projection
                .apply_direct_file_peek(build_local_fallback_peek(
                    &state.raw_path,
                    &state.resolved_path,
                    content,
                    state.is_local,
                    state.can_open_externally,
                    state.line,
                    state.column,
                ));
        });
    }

    pub fn set_peek_view_mode(&self, mode: &str) {
        self.projection.set_peek_view_mode(mode);
    }

    pub fn close_file_peek(&self) {
        self.workbench.interactions().close_file_peek();
        let this = self.clone();
        self.runtime.spawn_tracked(async move {
            let env_id = this.projection.file_peek_snapshot().environment_id;
            if let Ok((client, _)) = this.computers.resolve_environment_client(&env_id).await {
                let port = EnvironmentFilesPort { client };
                this.projection.close_file_peek(Some(&port)).await;
            } else {
                this.projection
                    .close_file_peek::<EnvironmentFilesPort>(None)
                    .await;
            }
        });
    }

    pub fn open_file_peek_externally(&self) -> Result<String, ShellError> {
        let peek = self.projection.file_peek_snapshot();
        if peek.open {
            if !peek.can_open_externally || !peek.is_local {
                return Err(ShellError::InvalidIntent(String::from(
                    "open externally is only available for local files",
                )));
            }
            #[cfg(all(target_os = "macos", not(feature = "automation")))]
            {
                let _ = std::process::Command::new("open")
                    .arg(&peek.resolved_path)
                    .spawn();
            }
            return Ok(peek.resolved_path);
        }
        self.workbench.interactions().open_file_peek_externally()
    }

    pub fn reveal_in_finder(&self, path: &str) -> Result<(), ShellError> {
        if path.trim().is_empty() {
            return Err(ShellError::InvalidIntent(String::from("empty path")));
        }
        #[cfg(all(target_os = "macos", not(feature = "automation")))]
        {
            let _ = std::process::Command::new("open")
                .args(["-R", path])
                .spawn();
        }
        Ok(())
    }

    /// Spawns an asynchronous file read for a `PaneContent::File` pane (Entry point #4) and
    /// returns a watch receiver initialized to a `"loading"` slice that updates once I/O finishes.
    #[must_use]
    pub fn read_file_for_pane(&self, path: String) -> tokio::sync::watch::Receiver<FilePeekSlice> {
        let initial = build_loading_pane_file_slice(&path);
        let (tx, rx) = tokio::sync::watch::channel(initial);
        let this = self.clone();
        self.handle.spawn(async move {
            let env_id = this.projection.files_rail_snapshot().environment_id;
            let fetched = if let Ok((client, is_local)) =
                this.computers.resolve_environment_client(&env_id).await
            {
                let port = EnvironmentFilesPort { client };
                this.projection
                    .read_file_for_pane(&port, &env_id, "", &path, is_local)
                    .await
                    .ok()
            } else {
                None
            };
            let slice = if let Some(slice) = fetched {
                slice
            } else {
                let path_for_fs = path.clone();
                let content = tokio::task::spawn_blocking(move || {
                    std::fs::read_to_string(Path::new(&path_for_fs)).unwrap_or_default()
                })
                .await
                .unwrap_or_default();
                build_local_pane_file_slice(&path, content)
            };
            let _ = tx.send(slice);
        });
        rx
    }
}
