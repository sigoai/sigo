//! On-demand `filesRail` and `filePeek` `PartialEq` projection slices and controller
//! (`ADR-0087`, `SIGO-1112`).
//!
//! Pure Rust with zero `nsh` dependencies. Subscriptions (`Watch` and `WatchChanges`) are
//! strictly on-demand: while the Files right rail is closed, zero streams are opened; closing
//! the rail cancels active stream tokens immediately so no lingering subscriptions remain.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use sigo_environment_client::{
    EnvironmentClientError, FilesChangeEntryInfo, FilesChangeStatusInfo, FilesChangesSnapshotInfo,
    FilesDirEntryInfo, FilesEntryKindInfo, FilesFileKindInfo, FilesReadDiffResult,
    FilesReadFileResult, FilesReadPurpose, FilesRootInfo, FilesRootKindInfo, FilesSearchEntryInfo,
    FilesSearchStreamPort, FilesTerminalResolveModeInfo, FilesTerminalTarget,
    FilesWatchChangesEvent, FilesWatchChangesStreamPort, FilesWatchEvent, FilesWatchEventKindInfo,
    FilesWatchStreamPort, ListDirInfo, OpenRootForFileInfo, ResolveTerminalPathInfo,
};
use tokio_util::sync::CancellationToken;

use crate::error::ShellClientError;
use crate::ports::{BoxFuture, SliceReceiver, SliceSlot};

const DEFAULT_READ_MAX_BYTES: u64 = 512 * 1024;
const DEFAULT_SEARCH_LIMIT: u32 = 120;

/// One flattened row in the lazy-loaded `Files` right rail tree (`DeskFiles.dc.html`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "UI projection slice mirrored 1:1 by the NSH TSX bridge: each flag is an independent display fact (SIGO-1176 follow-up)"
)]
pub struct FilesRailEntrySlice {
    pub path: String,
    pub name: String,
    pub is_directory: bool,
    pub expanded: bool,
    pub loading: bool,
    pub depth: u32,
    /// `"A"` | `"M"` | `"D"` | `None`.
    pub git_status: Option<String>,
    pub contains_changes: bool,
    pub ignored: bool,
    pub live_agent: Option<String>,
    pub match_start: Option<u32>,
    pub match_end: Option<u32>,
}

/// One changed file row in the `Changes` tab of the `Files` right rail (`DeskFiles.dc.html`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesChangeEntrySlice {
    pub path: String,
    pub name: String,
    pub dir: String,
    /// `"A"` | `"M"` | `"D"`.
    pub status: String,
    pub untracked: bool,
    pub added: u64,
    pub removed: u64,
    pub binary: bool,
    pub live_agent: Option<String>,
}

/// Equality-checked `Files` right rail projection slice (zero monotonic revision counters).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "UI projection slice mirrored 1:1 by the NSH TSX bridge: each flag is an independent display fact (SIGO-1176 follow-up)"
)]
pub struct FilesRailSlice {
    pub open: bool,
    /// `"files"` | `"changes"`.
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
    pub entries: Vec<FilesRailEntrySlice>,
    pub changes: Vec<FilesChangeEntrySlice>,
    pub changes_file_count: u64,
    pub changes_added: u64,
    pub changes_removed: u64,
    pub error: Option<String>,
}

impl Default for FilesRailSlice {
    fn default() -> Self {
        Self {
            open: false,
            active_tab: String::from("files"),
            environment_id: String::new(),
            space_id: String::new(),
            root_handle: String::new(),
            root_name: String::new(),
            root_detail: String::new(),
            root_path: String::new(),
            is_git_repo: false,
            is_local: true,
            pinned: false,
            offline: false,
            offline_detail: String::new(),
            loading: false,
            filter_open: false,
            filter_query: String::new(),
            selected_path: None,
            entries: Vec::new(),
            changes: Vec::new(),
            changes_file_count: 0,
            changes_added: 0,
            changes_removed: 0,
            error: None,
        }
    }
}

/// Equality-checked `FilePeek` floating viewer projection slice (`FilePeek.dc.html`, `FilePeekWide.dc.html`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "UI projection slice mirrored 1:1 by the NSH TSX bridge: each flag is an independent display fact (SIGO-1176 follow-up)"
)]
pub struct FilePeekSlice {
    pub open: bool,
    /// `"rail"` | `"terminal"` | `"chat"` | `"pane"`.
    pub source: String,
    pub environment_id: String,
    pub root_handle: String,
    pub path: String,
    pub resolved_path: String,
    pub name: String,
    pub dir: String,
    /// `"file"` | `"diff"` | `"preview"`.
    pub view_mode: String,
    pub has_diff: bool,
    pub is_markdown: bool,
    /// `"text"` | `"image"` | `"binary"` | `"loading"` | `"gone"` | `"error"`.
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

impl Default for FilePeekSlice {
    fn default() -> Self {
        Self {
            open: false,
            source: String::from("rail"),
            environment_id: String::new(),
            root_handle: String::new(),
            path: String::new(),
            resolved_path: String::new(),
            name: String::new(),
            dir: String::new(),
            view_mode: String::from("file"),
            has_diff: false,
            is_markdown: false,
            kind: String::from("text"),
            mime: String::new(),
            content: String::new(),
            diff_patch: String::new(),
            added: 0,
            removed: 0,
            line_count: 0,
            total_line_count: 0,
            truncated: false,
            size_bytes: 0,
            is_local: true,
            can_open_externally: true,
            can_pin_as_pane: true,
            live_agent: None,
            origin_label: None,
            highlight_line: None,
            highlight_column: None,
            error: None,
        }
    }
}

/// Consumer-owned async port wrapping `FilesService` RPCs for `FilesProjection`.
pub trait ShellFilesPort: Send + Sync {
    fn open_root_for_space<'a>(
        &'a self,
        environment_id: &'a str,
        core_id: &'a str,
        space_id: &'a str,
        operation_id: &'a str,
    ) -> BoxFuture<'a, Result<FilesRootInfo, EnvironmentClientError>>;

    fn open_root_for_file<'a>(
        &'a self,
        environment_id: &'a str,
        core_id: &'a str,
        path: &'a str,
        operation_id: &'a str,
    ) -> BoxFuture<'a, Result<OpenRootForFileInfo, EnvironmentClientError>>;

    fn resolve_terminal_path<'a>(
        &'a self,
        environment_id: &'a str,
        core_id: &'a str,
        terminal_id: &'a str,
        target: &'a FilesTerminalTarget,
        mode: FilesTerminalResolveModeInfo,
        operation_id: &'a str,
    ) -> BoxFuture<'a, Result<ResolveTerminalPathInfo, EnvironmentClientError>>;

    fn list_dir<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        operation_id: &'a str,
    ) -> BoxFuture<'a, Result<ListDirInfo, EnvironmentClientError>>;

    fn read_file<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        max_bytes: Option<u64>,
        purpose: FilesReadPurpose,
        operation_id: &'a str,
    ) -> BoxFuture<'a, Result<FilesReadFileResult, EnvironmentClientError>>;

    fn read_diff<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        operation_id: &'a str,
    ) -> BoxFuture<'a, Result<FilesReadDiffResult, EnvironmentClientError>>;

    fn watch_files<'a>(
        &'a self,
        root: &'a str,
        operation_id: &'a str,
        session_id: &'a str,
    ) -> BoxFuture<'a, Result<Box<dyn FilesWatchStreamPort>, EnvironmentClientError>>;

    fn watch_changes<'a>(
        &'a self,
        root: &'a str,
        operation_id: &'a str,
        session_id: &'a str,
    ) -> BoxFuture<'a, Result<Box<dyn FilesWatchChangesStreamPort>, EnvironmentClientError>>;

    fn search_files<'a>(
        &'a self,
        root: &'a str,
        query: &'a str,
        limit: Option<u32>,
        operation_id: &'a str,
    ) -> BoxFuture<'a, Result<Box<dyn FilesSearchStreamPort>, EnvironmentClientError>>;

    fn set_open_files<'a>(
        &'a self,
        session_id: &'a str,
        root: &'a str,
        paths: &'a [String],
    ) -> BoxFuture<'a, Result<(), EnvironmentClientError>>;

    fn cancel_operation<'a>(
        &'a self,
        operation_id: &'a str,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>>;
}

#[derive(Default)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "projection-layer state feeding the UI slices: each flag mirrors one independent display fact (SIGO-1176 follow-up)"
)]
struct FilesState {
    open: bool,
    active_tab: String,
    environment_id: String,
    space_id: String,
    root: Option<FilesRootInfo>,
    computer_detail: Option<String>,
    is_local: bool,
    pinned: bool,
    offline: bool,
    offline_detail: String,
    loading: bool,
    filter_open: bool,
    filter_query: String,
    selected_path: Option<String>,
    dir_cache: BTreeMap<String, Vec<FilesDirEntryInfo>>,
    expanded_dirs: BTreeSet<String>,
    loading_dirs: BTreeSet<String>,
    search_entries: Option<Vec<FilesSearchEntryInfo>>,
    changes: Option<FilesChangesSnapshotInfo>,
    live_agents: BTreeMap<String, String>,
    error: Option<String>,
    watch_cancel: Option<CancellationToken>,
    peek: FilePeekSlice,
}

/// On-demand projection controller for the `Files` right rail and `FilePeek` viewer.
pub struct FilesProjection {
    session_id: String,
    next_op_id: AtomicU64,
    state: Mutex<FilesState>,
    rail_slot: SliceSlot<FilesRailSlice>,
    peek_slot: SliceSlot<FilePeekSlice>,
}

impl Default for FilesProjection {
    fn default() -> Self {
        Self::new("desktop-files-session")
    }
}

impl FilesProjection {
    #[must_use]
    pub fn new(session_id: impl Into<String>) -> Self {
        let initial_state = FilesState {
            active_tab: String::from("files"),
            is_local: true,
            ..Default::default()
        };
        Self {
            session_id: session_id.into(),
            next_op_id: AtomicU64::new(1),
            state: Mutex::new(initial_state),
            rail_slot: SliceSlot::new(FilesRailSlice::default()),
            peek_slot: SliceSlot::new(FilePeekSlice::default()),
        }
    }

    fn next_operation_id(&self, prefix: &str) -> String {
        let seq = self.next_op_id.fetch_add(1, Ordering::Relaxed);
        format!("{prefix}-{seq}")
    }

    #[must_use]
    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    #[must_use]
    pub fn subscribe_files_rail(&self) -> SliceReceiver<FilesRailSlice> {
        self.rail_slot.subscribe()
    }

    #[must_use]
    pub fn subscribe_file_peek(&self) -> SliceReceiver<FilePeekSlice> {
        self.peek_slot.subscribe()
    }

    #[must_use]
    pub fn files_rail_snapshot(&self) -> FilesRailSlice {
        self.rail_slot.current()
    }

    #[must_use]
    pub fn file_peek_snapshot(&self) -> FilePeekSlice {
        self.peek_slot.current()
    }

    #[must_use]
    pub fn files_rail_notifications(&self) -> u64 {
        self.rail_slot.notification_count()
    }

    #[must_use]
    pub fn file_peek_notifications(&self) -> u64 {
        self.peek_slot.notification_count()
    }

    /// Returns `true` only while an active rail watch subscription token is live.
    #[must_use]
    pub fn has_active_subscription(&self) -> bool {
        let guard = self.lock_state();
        guard
            .watch_cancel
            .as_ref()
            .is_some_and(|token| !token.is_cancelled())
    }

    /// Opens the `Files` right rail for a Space, lazily lists the root directory, and returns
    /// the `CancellationToken` governing `Watch` and `WatchChanges` streams.
    pub async fn open_rail<P: ShellFilesPort + ?Sized>(
        &self,
        port: &P,
        environment_id: &str,
        core_id: &str,
        space_id: &str,
        is_local: bool,
        computer_detail: Option<&str>,
    ) -> Result<CancellationToken, ShellClientError> {
        let cancel = CancellationToken::new();
        {
            let mut guard = self.lock_state();
            if let Some(prev) = guard.watch_cancel.take() {
                prev.cancel();
            }
            guard.open = true;
            environment_id.clone_into(&mut guard.environment_id);
            space_id.clone_into(&mut guard.space_id);
            guard.is_local = is_local;
            guard.computer_detail = computer_detail.map(ToOwned::to_owned);
            guard.loading = true;
            guard.offline = false;
            guard.offline_detail.clear();
            guard.error = None;
            guard.watch_cancel = Some(cancel.clone());
        }
        self.publish_rail();

        let open_op = self.next_operation_id("open-root");
        let root = match port
            .open_root_for_space(environment_id, core_id, space_id, &open_op)
            .await
        {
            Ok(root) => root,
            Err(err) => {
                {
                    let mut guard = self.lock_state();
                    guard.loading = false;
                    guard.error = Some(err.to_string());
                    if let Some(tok) = guard.watch_cancel.take() {
                        tok.cancel();
                    }
                }
                self.publish_rail();
                return Err(ShellClientError::Environment(err));
            }
        };

        let list_op = self.next_operation_id("list-dir");
        let listing = port.list_dir(&root.handle, "", &list_op).await;
        {
            let mut guard = self.lock_state();
            let same_root = guard
                .root
                .as_ref()
                .is_some_and(|prev| prev.handle == root.handle);
            if !same_root {
                guard.dir_cache.clear();
                guard.expanded_dirs.clear();
                guard.changes = None;
                guard.live_agents.clear();
                guard.search_entries = None;
            }
            guard.root = Some(root);
            guard.loading = false;
            match listing {
                Ok(dir) => {
                    guard.dir_cache.insert(String::new(), dir.entries);
                    guard.error = None;
                }
                Err(err) => {
                    guard.error = Some(err.to_string());
                }
            }
        }
        self.publish_rail();
        Ok(cancel)
    }

    /// Closes the `Files` right rail and immediately cancels active `Watch` / `WatchChanges`
    /// subscription tokens so zero background streams linger.
    pub fn close_rail(&self) {
        {
            let mut guard = self.lock_state();
            if let Some(token) = guard.watch_cancel.take() {
                token.cancel();
            }
            guard.open = false;
            guard.loading = false;
        }
        self.publish_rail();
    }

    /// Switches the active right rail tab between `"files"` and `"changes"`.
    pub fn set_rail_tab(&self, tab: &str) {
        let normalized = if tab == "changes" { "changes" } else { "files" };
        {
            let mut guard = self.lock_state();
            normalized.clone_into(&mut guard.active_tab);
        }
        self.publish_rail();
    }

    /// Toggles whether the Files rail stays pinned to its current root when focus moves.
    pub fn toggle_pin(&self) {
        {
            let mut guard = self.lock_state();
            guard.pinned = !guard.pinned;
        }
        self.publish_rail();
    }

    /// Sets the selected file/directory path in the right rail.
    pub fn select_path(&self, path: Option<&str>) {
        {
            let mut guard = self.lock_state();
            guard.selected_path = path.map(ToOwned::to_owned);
        }
        self.publish_rail();
    }

    /// Marks the rail offline while preserving the last known tree snapshot.
    pub fn set_offline(&self, offline: bool, detail: &str) {
        {
            let mut guard = self.lock_state();
            guard.offline = offline;
            detail.clone_into(&mut guard.offline_detail);
            if offline && let Some(token) = guard.watch_cancel.take() {
                token.cancel();
            }
        }
        self.publish_rail();
    }

    /// Opens or closes the inline file filter bar.
    pub fn set_filter_open(&self, open: bool) {
        {
            let mut guard = self.lock_state();
            guard.filter_open = open;
            if !open {
                guard.filter_query.clear();
                guard.search_entries = None;
            }
        }
        self.publish_rail();
    }

    /// Updates the filter query and streams matching paths via `FilesService/Search`.
    pub async fn set_filter_query<P: ShellFilesPort + ?Sized>(
        &self,
        port: &P,
        query: &str,
    ) -> Result<(), ShellClientError> {
        let trimmed = query.trim();
        let root_handle = {
            let mut guard = self.lock_state();
            query.clone_into(&mut guard.filter_query);
            if trimmed.is_empty() {
                guard.search_entries = None;
                drop(guard);
                self.publish_rail();
                return Ok(());
            }
            guard.root.as_ref().map(|r| r.handle.clone())
        };
        self.publish_rail();

        let Some(root_handle) = root_handle else {
            return Ok(());
        };
        let op_id = self.next_operation_id("search");
        let mut stream = port
            .search_files(&root_handle, trimmed, Some(DEFAULT_SEARCH_LIMIT), &op_id)
            .await?;
        let mut collected = Vec::new();
        while let Some(batch) = stream.recv().await? {
            collected.extend(batch.entries);
            if batch.done {
                break;
            }
        }
        {
            let mut guard = self.lock_state();
            if guard.filter_query.trim() == trimmed {
                guard.search_entries = Some(collected);
            }
        }
        self.publish_rail();
        Ok(())
    }

    /// Expands or collapses a directory in the tree; expanding an uncached directory triggers
    /// a lazy `FilesService/ListDir` call.
    pub async fn toggle_dir<P: ShellFilesPort + ?Sized>(
        &self,
        port: &P,
        path: &str,
    ) -> Result<(), ShellClientError> {
        let needs_fetch = {
            let mut guard = self.lock_state();
            if guard.expanded_dirs.contains(path) {
                guard.expanded_dirs.remove(path);
                drop(guard);
                self.publish_rail();
                return Ok(());
            }
            guard.expanded_dirs.insert(path.to_owned());
            let cached = guard.dir_cache.contains_key(path);
            if !cached {
                guard.loading_dirs.insert(path.to_owned());
            }
            (!cached, guard.root.as_ref().map(|r| r.handle.clone()))
        };
        self.publish_rail();

        let (fetch, Some(root_handle)) = needs_fetch else {
            return Ok(());
        };
        if !fetch {
            return Ok(());
        }

        let op_id = self.next_operation_id("list-dir");
        let result = port.list_dir(&root_handle, path, &op_id).await;
        {
            let mut guard = self.lock_state();
            guard.loading_dirs.remove(path);
            match result {
                Ok(dir) => {
                    guard.dir_cache.insert(path.to_owned(), dir.entries);
                }
                Err(err) => {
                    guard.error = Some(err.to_string());
                }
            }
        }
        self.publish_rail();
        Ok(())
    }

    /// Consumes a `FilesService/Watch` stream until EOF, error, or cancellation.
    pub async fn ingest_watch_stream<P: FilesWatchStreamPort + ?Sized>(
        &self,
        stream: &mut P,
        cancel: CancellationToken,
    ) -> Result<(), ShellClientError> {
        loop {
            let next = tokio::select! {
                () = cancel.cancelled() => {
                    stream.cancel();
                    return Ok(());
                }
                res = stream.recv() => res?,
            };
            match next {
                Some(event) => self.apply_watch_event(event),
                None => return Ok(()),
            }
        }
    }

    /// Consumes a `FilesService/WatchChanges` stream until EOF, error, or cancellation.
    pub async fn ingest_watch_changes_stream<P: FilesWatchChangesStreamPort + ?Sized>(
        &self,
        stream: &mut P,
        cancel: CancellationToken,
    ) -> Result<(), ShellClientError> {
        loop {
            let next = tokio::select! {
                () = cancel.cancelled() => {
                    stream.cancel();
                    return Ok(());
                }
                res = stream.recv() => res?,
            };
            match next {
                Some(event) => self.apply_watch_changes_event(event),
                None => return Ok(()),
            }
        }
    }

    /// Applies one `FilesWatchEvent` frame to the rail and active `FilePeek` slices.
    pub fn apply_watch_event(&self, event: FilesWatchEvent) {
        let mut peek_changed = false;
        {
            let mut guard = self.lock_state();
            if let FilesWatchEvent::Event {
                branch,
                files,
                agent_writes,
                ..
            } = event
            {
                if let Some(next_branch) = branch
                    && let Some(root) = guard.root.as_mut()
                {
                    root.branch = next_branch;
                }
                if let Some(writes) = agent_writes {
                    guard.live_agents.clear();
                    for write in writes {
                        let name = write.agent_name.unwrap_or_else(|| String::from("agent"));
                        guard.live_agents.insert(write.path, name);
                    }
                    if guard.peek.open {
                        let next_agent = guard.live_agents.get(&guard.peek.path).cloned();
                        if guard.peek.live_agent != next_agent {
                            guard.peek.live_agent = next_agent;
                            peek_changed = true;
                        }
                    }
                }
                for change in files {
                    if change.kind == FilesWatchEventKindInfo::Delete
                        && guard.peek.open
                        && guard.peek.path == change.path
                    {
                        guard.peek.kind = String::from("gone");
                        peek_changed = true;
                    }
                }
            }
        }
        self.publish_rail();
        if peek_changed {
            self.publish_peek();
        }
    }

    /// Applies one `FilesWatchChangesEvent` frame to the rail slice.
    pub fn apply_watch_changes_event(&self, event: FilesWatchChangesEvent) {
        if let FilesWatchChangesEvent::Snapshot { snapshot, .. } = event {
            {
                let mut guard = self.lock_state();
                guard.changes = Some(snapshot);
            }
            self.publish_rail();
        }
    }

    /// Opens `FilePeek` for a path inside the active root (Entry point #1: Files rail / Changes).
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub async fn open_file_peek<P: ShellFilesPort + ?Sized>(
        &self,
        port: &P,
        path: &str,
        preferred_mode: Option<&str>,
        source: &str,
        origin_label: Option<&str>,
        highlight_line: Option<u32>,
        highlight_column: Option<u32>,
    ) -> Result<(), ShellClientError> {
        let (root_handle, root_path, environment_id, is_git_repo, is_local, live_agent) = {
            let mut guard = self.lock_state();
            let Some(root) = guard.root.clone() else {
                return Err(ShellClientError::Environment(
                    EnvironmentClientError::Transport("no files root is open".into()),
                ));
            };
            guard.selected_path = Some(path.to_owned());
            let (name, dir) = split_name_and_dir(path);
            let resolved_path = join_root_and_rel(root.root_path.as_deref(), path);
            let is_local = guard.is_local && !root.is_machine_target;
            let live_agent = guard.live_agents.get(path).cloned();
            guard.peek = FilePeekSlice {
                open: true,
                source: source.to_owned(),
                environment_id: guard.environment_id.clone(),
                root_handle: root.handle.clone(),
                path: path.to_owned(),
                resolved_path,
                name,
                dir,
                view_mode: preferred_mode.unwrap_or("file").to_owned(),
                has_diff: false,
                is_markdown: is_markdown_path(path),
                kind: String::from("loading"),
                is_local,
                can_open_externally: is_local,
                can_pin_as_pane: true,
                live_agent: live_agent.clone(),
                origin_label: origin_label.map(ToOwned::to_owned),
                highlight_line,
                highlight_column,
                ..Default::default()
            };
            (
                root.handle,
                root.root_path,
                guard.environment_id.clone(),
                root.kind == FilesRootKindInfo::Git,
                is_local,
                live_agent,
            )
        };
        self.publish_rail();
        self.publish_peek();

        self.load_file_and_diff_into_peek(
            port,
            &environment_id,
            &root_handle,
            root_path.as_deref(),
            path,
            is_git_repo,
            is_local,
            preferred_mode,
            source,
            live_agent,
            origin_label,
            highlight_line,
            highlight_column,
        )
        .await
    }

    /// Entry point #2: Resolves a terminal `Cmd+click` path via `ResolveTerminalPath` against
    /// the terminal's active cell cwd and opens `FilePeek`.
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub async fn open_file_from_terminal_link<P: ShellFilesPort + ?Sized>(
        &self,
        port: &P,
        environment_id: &str,
        core_id: &str,
        terminal_id: &str,
        target: &FilesTerminalTarget,
        is_local: bool,
        origin_label: Option<&str>,
        line: Option<u32>,
        column: Option<u32>,
    ) -> Result<bool, ShellClientError> {
        let op_id = self.next_operation_id("resolve-terminal-path");
        let resolved = port
            .resolve_terminal_path(
                environment_id,
                core_id,
                terminal_id,
                target,
                FilesTerminalResolveModeInfo::Open,
                &op_id,
            )
            .await?;
        let Some(root) = resolved.root else {
            return Ok(false);
        };
        if !resolved.found {
            return Ok(false);
        }
        let is_local_effective = is_local && !root.is_machine_target;
        self.load_file_and_diff_into_peek(
            port,
            environment_id,
            &root.handle,
            root.root_path.as_deref(),
            &resolved.relative_path,
            root.kind == FilesRootKindInfo::Git,
            is_local_effective,
            Some("file"),
            "terminal",
            None,
            origin_label,
            line,
            column,
        )
        .await?;
        Ok(true)
    }

    /// Entry point #3: Opens `FilePeek` from a `ChatThread` turn-change card (`onOpenFile`).
    pub async fn open_file_from_chat<P: ShellFilesPort + ?Sized>(
        &self,
        port: &P,
        environment_id: &str,
        core_id: &str,
        path: &str,
        is_local: bool,
        diff_patch: Option<&str>,
    ) -> Result<(), ShellClientError> {
        let op_id = self.next_operation_id("open-root-file");
        match port
            .open_root_for_file(environment_id, core_id, path, &op_id)
            .await
        {
            Ok(opened) => {
                let effective_local = is_local && !opened.root.is_machine_target;
                let preferred = if diff_patch.is_some() { "diff" } else { "file" };
                self.load_file_and_diff_into_peek(
                    port,
                    environment_id,
                    &opened.root.handle,
                    opened.root.root_path.as_deref(),
                    &opened.relative_path,
                    opened.root.kind == FilesRootKindInfo::Git,
                    effective_local,
                    Some(preferred),
                    "chat",
                    None,
                    Some("Opened from Chat"),
                    None,
                    None,
                )
                .await
            }
            Err(_) if diff_patch.is_some() => {
                let mut slice = build_direct_chat_patch_peek(path, diff_patch.unwrap_or_default());
                environment_id.clone_into(&mut slice.environment_id);
                slice.is_local = is_local;
                slice.can_open_externally = is_local;
                {
                    let mut guard = self.lock_state();
                    guard.peek = slice;
                }
                self.publish_peek();
                Ok(())
            }
            Err(err) => Err(ShellClientError::Environment(err)),
        }
    }

    /// Entry point #4: Reads file content and optional diff for a `PaneContent::File` pane.
    pub async fn read_file_for_pane<P: ShellFilesPort + ?Sized>(
        &self,
        port: &P,
        environment_id: &str,
        core_id: &str,
        path: &str,
        is_local: bool,
    ) -> Result<FilePeekSlice, ShellClientError> {
        let open_op = self.next_operation_id("pane-open");
        let opened = port
            .open_root_for_file(environment_id, core_id, path, &open_op)
            .await?;
        let read_op = self.next_operation_id("pane-read");
        let file = port
            .read_file(
                &opened.root.handle,
                &opened.relative_path,
                Some(DEFAULT_READ_MAX_BYTES),
                FilesReadPurpose::Open,
                &read_op,
            )
            .await?;
        let diff_op = self.next_operation_id("pane-diff");
        let diff = port
            .read_diff(&opened.root.handle, &opened.relative_path, &diff_op)
            .await
            .ok();
        let content = String::from_utf8_lossy(&file.bytes).into_owned();
        let (diff_patch, added, removed, has_diff) = match diff {
            Some(d) => {
                let patch = d.to_unified_patch();
                let has = !patch.is_empty() || d.meta.added > 0 || d.meta.removed > 0;
                (patch, d.meta.added, d.meta.removed, has)
            }
            None => (String::new(), 0, 0, false),
        };
        let (name, dir) = split_name_and_dir(&opened.relative_path);
        let line_count = file
            .meta
            .line_count
            .unwrap_or_else(|| content.lines().count() as u64);
        let effective_local = is_local && !opened.root.is_machine_target;
        Ok(FilePeekSlice {
            open: true,
            source: String::from("pane"),
            environment_id: environment_id.to_owned(),
            root_handle: opened.root.handle,
            path: opened.relative_path,
            resolved_path: path.to_owned(),
            name,
            dir,
            view_mode: String::from("file"),
            has_diff,
            is_markdown: is_markdown_path(path),
            kind: String::from("text"),
            mime: file.meta.mime,
            content,
            diff_patch,
            added,
            removed,
            line_count,
            total_line_count: file.meta.total_line_count.unwrap_or(line_count),
            truncated: file.meta.truncated || file.partial,
            size_bytes: file.meta.size,
            is_local: effective_local,
            can_open_externally: effective_local,
            can_pin_as_pane: false,
            ..Default::default()
        })
    }

    /// Switches `FilePeek` view mode between `"file"`, `"diff"`, and `"preview"`.
    pub fn set_peek_view_mode(&self, mode: &str) {
        let normalized = match mode {
            "diff" => "diff",
            "preview" => "preview",
            _ => "file",
        };
        {
            let mut guard = self.lock_state();
            if guard.peek.open {
                normalized.clone_into(&mut guard.peek.view_mode);
            }
        }
        self.publish_peek();
    }

    /// Closes `FilePeek` and clears open-file watch hints via `SetOpenFiles`.
    pub async fn close_file_peek<P: ShellFilesPort + ?Sized>(&self, port: Option<&P>) {
        let root_handle = {
            let mut guard = self.lock_state();
            let handle = guard.peek.root_handle.clone();
            guard.peek = FilePeekSlice::default();
            handle
        };
        self.publish_peek();
        if let Some(port) = port
            && !root_handle.is_empty()
        {
            let _ = port
                .set_open_files(&self.session_id, &root_handle, &[])
                .await;
        }
    }

    /// Applies an externally resolved local file peek (for example from local filesystem
    /// fallback when no `FilesService` daemon is attached in headless tests).
    pub fn apply_direct_file_peek(&self, slice: FilePeekSlice) {
        {
            let mut guard = self.lock_state();
            guard.peek = slice;
        }
        self.publish_peek();
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    async fn load_file_and_diff_into_peek<P: ShellFilesPort + ?Sized>(
        &self,
        port: &P,
        environment_id: &str,
        root_handle: &str,
        root_path: Option<&str>,
        path: &str,
        is_git_repo: bool,
        is_local: bool,
        preferred_mode: Option<&str>,
        source: &str,
        live_agent: Option<String>,
        origin_label: Option<&str>,
        highlight_line: Option<u32>,
        highlight_column: Option<u32>,
    ) -> Result<(), ShellClientError> {
        let read_op = self.next_operation_id("read-file");
        let read_res = port
            .read_file(
                root_handle,
                path,
                Some(DEFAULT_READ_MAX_BYTES),
                FilesReadPurpose::Open,
                &read_op,
            )
            .await;

        let diff_res = if is_git_repo || preferred_mode == Some("diff") {
            let diff_op = self.next_operation_id("read-diff");
            port.read_diff(root_handle, path, &diff_op).await.ok()
        } else {
            None
        };

        let (name, dir) = split_name_and_dir(path);
        let resolved_path = join_root_and_rel(root_path, path);
        let is_markdown = is_markdown_path(path);

        let (diff_patch, added, removed, has_diff) = match diff_res {
            Some(diff) => {
                let patch = diff.to_unified_patch();
                let has = !patch.is_empty() || diff.meta.added > 0 || diff.meta.removed > 0;
                (patch, diff.meta.added, diff.meta.removed, has)
            }
            None => (String::new(), 0, 0, false),
        };

        let next_peek = match read_res {
            Ok(file) => {
                let kind = match file.meta.kind {
                    FilesFileKindInfo::Image => "image",
                    FilesFileKindInfo::Binary => "binary",
                    FilesFileKindInfo::Text => "text",
                };
                let content = if kind == "text" {
                    String::from_utf8_lossy(&file.bytes).into_owned()
                } else {
                    String::new()
                };
                let line_count = file
                    .meta
                    .line_count
                    .unwrap_or_else(|| content.lines().count() as u64);
                let total_line_count = file.meta.total_line_count.unwrap_or(line_count);
                let view_mode = match preferred_mode {
                    Some("diff") if has_diff => "diff",
                    Some("preview") | None if is_markdown => "preview",
                    _ => "file",
                };
                FilePeekSlice {
                    open: true,
                    source: source.to_owned(),
                    environment_id: environment_id.to_owned(),
                    root_handle: root_handle.to_owned(),
                    path: path.to_owned(),
                    resolved_path,
                    name,
                    dir,
                    view_mode: view_mode.to_owned(),
                    has_diff,
                    is_markdown,
                    kind: kind.to_owned(),
                    mime: file.meta.mime,
                    content,
                    diff_patch,
                    added,
                    removed,
                    line_count,
                    total_line_count,
                    truncated: file.meta.truncated || file.partial,
                    size_bytes: file.meta.size,
                    is_local,
                    can_open_externally: is_local,
                    can_pin_as_pane: true,
                    live_agent,
                    origin_label: origin_label.map(ToOwned::to_owned),
                    highlight_line,
                    highlight_column,
                    error: None,
                }
            }
            Err(err) => FilePeekSlice {
                open: true,
                source: source.to_owned(),
                environment_id: environment_id.to_owned(),
                root_handle: root_handle.to_owned(),
                path: path.to_owned(),
                resolved_path,
                name,
                dir,
                view_mode: if has_diff { "diff" } else { "file" }.to_owned(),
                has_diff,
                is_markdown,
                kind: String::from("error"),
                diff_patch,
                added,
                removed,
                is_local,
                can_open_externally: is_local,
                can_pin_as_pane: false,
                live_agent,
                origin_label: origin_label.map(ToOwned::to_owned),
                highlight_line,
                highlight_column,
                error: Some(err.to_string()),
                ..Default::default()
            },
        };

        {
            let mut guard = self.lock_state();
            guard.peek = next_peek;
        }
        self.publish_peek();

        let open_paths = vec![path.to_owned()];
        let _ = port
            .set_open_files(&self.session_id, root_handle, &open_paths)
            .await;
        Ok(())
    }

    fn publish_rail(&self) {
        let slice = {
            let guard = self.lock_state();
            build_rail_slice(&guard)
        };
        let _ = self.rail_slot.publish(slice);
    }

    fn publish_peek(&self) {
        let slice = {
            let guard = self.lock_state();
            guard.peek.clone()
        };
        let _ = self.peek_slot.publish(slice);
    }

    fn lock_state(&self) -> std::sync::MutexGuard<'_, FilesState> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

fn build_rail_slice(state: &FilesState) -> FilesRailSlice {
    let (root_handle, root_name, root_detail, root_path, is_git_repo, is_local) = match &state.root
    {
        Some(root) => {
            let mut detail_parts = Vec::new();
            if let Some(branch) = root.branch.as_deref().filter(|b| !b.is_empty()) {
                detail_parts.push(branch.to_owned());
            }
            if let Some(comp) = state.computer_detail.as_deref().filter(|c| !c.is_empty()) {
                detail_parts.push(comp.to_owned());
            }
            (
                root.handle.clone(),
                root.name.clone(),
                detail_parts.join(" · "),
                root.root_path.clone().unwrap_or_default(),
                root.kind == FilesRootKindInfo::Git,
                state.is_local && !root.is_machine_target,
            )
        }
        None => (
            String::new(),
            String::new(),
            String::new(),
            String::new(),
            false,
            state.is_local,
        ),
    };

    let mut status_by_path: BTreeMap<String, FilesChangeStatusInfo> = BTreeMap::new();
    let mut dirty_ancestors: BTreeSet<String> = BTreeSet::new();
    let mut changes = Vec::new();
    let mut changes_file_count = 0;
    let mut changes_added = 0;
    let mut changes_removed = 0;

    if let Some(snap) = &state.changes {
        changes_file_count = snap.file_count;
        changes_added = snap.added;
        changes_removed = snap.removed;
        for entry in &snap.entries {
            status_by_path.insert(entry.path.clone(), entry.status);
            collect_ancestors(&entry.path, &mut dirty_ancestors);
            changes.push(map_change_entry_slice(entry, &state.live_agents));
        }
    }

    let entries = if let Some(search_hits) = &state.search_entries {
        search_hits
            .iter()
            .map(|hit| {
                let (name, _) = split_name_and_dir(&hit.path);
                let first_span = hit.matches.first();
                FilesRailEntrySlice {
                    path: hit.path.clone(),
                    name,
                    is_directory: hit.kind == FilesEntryKindInfo::Directory,
                    expanded: false,
                    loading: false,
                    depth: 0,
                    git_status: status_by_path
                        .get(&hit.path)
                        .map(|s| s.short_code().to_owned()),
                    contains_changes: dirty_ancestors.contains(&hit.path),
                    ignored: false,
                    live_agent: state.live_agents.get(&hit.path).cloned(),
                    match_start: first_span.map(|s| s.start),
                    match_end: first_span.map(|s| s.end),
                }
            })
            .collect()
    } else {
        let mut flat = Vec::new();
        flatten_dir_tree(state, "", 0, &status_by_path, &dirty_ancestors, &mut flat);
        flat
    };

    FilesRailSlice {
        open: state.open,
        active_tab: state.active_tab.clone(),
        environment_id: state.environment_id.clone(),
        space_id: state.space_id.clone(),
        root_handle,
        root_name,
        root_detail,
        root_path,
        is_git_repo,
        is_local,
        pinned: state.pinned,
        offline: state.offline,
        offline_detail: state.offline_detail.clone(),
        loading: state.loading,
        filter_open: state.filter_open,
        filter_query: state.filter_query.clone(),
        selected_path: state.selected_path.clone(),
        entries,
        changes,
        changes_file_count,
        changes_added,
        changes_removed,
        error: state.error.clone(),
    }
}

fn flatten_dir_tree(
    state: &FilesState,
    dir_path: &str,
    depth: u32,
    status_by_path: &BTreeMap<String, FilesChangeStatusInfo>,
    dirty_ancestors: &BTreeSet<String>,
    out: &mut Vec<FilesRailEntrySlice>,
) {
    let Some(children) = state.dir_cache.get(dir_path) else {
        return;
    };
    for entry in children {
        let is_dir = entry.kind == FilesEntryKindInfo::Directory;
        let expanded = is_dir && state.expanded_dirs.contains(&entry.path);
        let loading = is_dir && state.loading_dirs.contains(&entry.path);
        let display_name = if entry.chain.len() > 1 {
            entry.chain.join("/")
        } else {
            entry.name.clone()
        };
        out.push(FilesRailEntrySlice {
            path: entry.path.clone(),
            name: display_name,
            is_directory: is_dir,
            expanded,
            loading,
            depth,
            git_status: status_by_path
                .get(&entry.path)
                .map(|s| s.short_code().to_owned()),
            contains_changes: is_dir && dirty_ancestors.contains(&entry.path),
            ignored: entry.ignored,
            live_agent: state.live_agents.get(&entry.path).cloned(),
            match_start: None,
            match_end: None,
        });
        if expanded {
            flatten_dir_tree(
                state,
                &entry.path,
                depth + 1,
                status_by_path,
                dirty_ancestors,
                out,
            );
        }
    }
}

fn map_change_entry_slice(
    entry: &FilesChangeEntryInfo,
    live_agents: &BTreeMap<String, String>,
) -> FilesChangeEntrySlice {
    let (name, dir) = split_name_and_dir(&entry.path);
    FilesChangeEntrySlice {
        path: entry.path.clone(),
        name,
        dir,
        status: entry.status.short_code().to_owned(),
        untracked: entry.untracked,
        added: entry.added.unwrap_or(0),
        removed: entry.removed.unwrap_or(0),
        binary: entry.binary,
        live_agent: live_agents.get(&entry.path).cloned(),
    }
}

fn collect_ancestors(path: &str, out: &mut BTreeSet<String>) {
    let mut current = path;
    while let Some((parent, _)) = current.rsplit_once('/') {
        if parent.is_empty() {
            break;
        }
        out.insert(parent.to_owned());
        current = parent;
    }
}

fn split_name_and_dir(path: &str) -> (String, String) {
    match path.rsplit_once('/') {
        Some((dir, name)) => (name.to_owned(), dir.to_owned()),
        None => (path.to_owned(), String::new()),
    }
}

fn join_root_and_rel(root_path: Option<&str>, rel: &str) -> String {
    if rel.starts_with('/') {
        return rel.to_owned();
    }
    match root_path {
        Some(root) if !root.is_empty() => {
            format!(
                "{}/{}",
                root.trim_end_matches('/'),
                rel.trim_start_matches('/')
            )
        }
        _ => rel.to_owned(),
    }
}

/// Builds a `FilePeekSlice` directly from a Chat turn-change diff patch when `FilesService`
/// is unavailable.
#[must_use]
pub fn build_direct_chat_patch_peek(path: &str, patch: &str) -> FilePeekSlice {
    let (name, dir) = split_name_and_dir(path);
    let (added, removed) = count_patch_lines(patch);
    FilePeekSlice {
        open: true,
        source: String::from("chat"),
        path: path.to_owned(),
        resolved_path: path.to_owned(),
        name,
        dir,
        view_mode: String::from("diff"),
        has_diff: true,
        is_markdown: is_markdown_path(path),
        kind: String::from("text"),
        diff_patch: patch.to_owned(),
        added,
        removed,
        is_local: true,
        can_open_externally: true,
        can_pin_as_pane: true,
        origin_label: Some(String::from("Opened from Chat")),
        ..Default::default()
    }
}

/// Builds a local fallback `FilePeekSlice` for a terminal `Cmd+click` file link when
/// `FilesService` is unavailable.
#[must_use]
pub fn build_local_fallback_peek(
    raw_path: &str,
    resolved_path: &str,
    content: String,
    is_local: bool,
    can_open_externally: bool,
    highlight_line: Option<u32>,
    highlight_column: Option<u32>,
) -> FilePeekSlice {
    let (name, dir) = split_name_and_dir(resolved_path);
    let line_count = content.lines().count() as u64;
    FilePeekSlice {
        open: true,
        source: String::from("terminal"),
        path: raw_path.to_owned(),
        resolved_path: resolved_path.to_owned(),
        name,
        dir,
        view_mode: String::from("file"),
        has_diff: false,
        is_markdown: is_markdown_path(resolved_path),
        kind: String::from("text"),
        content,
        line_count,
        total_line_count: line_count,
        is_local,
        can_open_externally,
        can_pin_as_pane: true,
        origin_label: Some(String::from("Opened from terminal")),
        highlight_line,
        highlight_column,
        ..Default::default()
    }
}

/// Builds an initial `"loading"` `FilePeekSlice` for a `PaneContent::File` pane while its
/// asynchronous read is in flight.
#[must_use]
pub fn build_loading_pane_file_slice(path: &str) -> FilePeekSlice {
    let (name, dir) = split_name_and_dir(path);
    FilePeekSlice {
        open: true,
        source: String::from("pane"),
        path: path.to_owned(),
        resolved_path: path.to_owned(),
        name,
        dir,
        view_mode: String::from("file"),
        has_diff: false,
        is_markdown: is_markdown_path(path),
        kind: String::from("loading"),
        is_local: true,
        can_open_externally: true,
        can_pin_as_pane: false,
        ..Default::default()
    }
}

/// Builds a local fallback `FilePeekSlice` for a `PaneContent::File` pane from already-read
/// content when `FilesService` is unavailable.
#[must_use]
pub fn build_local_pane_file_slice(path: &str, content: String) -> FilePeekSlice {
    let (name, dir) = split_name_and_dir(path);
    let line_count = content.lines().count() as u64;
    FilePeekSlice {
        open: true,
        source: String::from("pane"),
        path: path.to_owned(),
        resolved_path: path.to_owned(),
        name,
        dir,
        view_mode: String::from("file"),
        has_diff: false,
        is_markdown: is_markdown_path(path),
        kind: String::from("text"),
        content,
        line_count,
        total_line_count: line_count,
        is_local: true,
        can_open_externally: true,
        can_pin_as_pane: false,
        ..Default::default()
    }
}

fn is_markdown_path(path: &str) -> bool {
    std::path::Path::new(path).extension().is_some_and(|ext| {
        ["md", "mdx", "markdown"]
            .iter()
            .any(|markdown| ext.eq_ignore_ascii_case(markdown))
    })
}

fn count_patch_lines(patch: &str) -> (u64, u64) {
    let mut added = 0_u64;
    let mut removed = 0_u64;
    for line in patch.lines() {
        if line.starts_with('+') && !line.starts_with("+++") {
            added += 1;
        } else if line.starts_with('-') && !line.starts_with("---") {
            removed += 1;
        }
    }
    (added, removed)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use sigo_environment_client::{
        FilesAgentWriteInfo, FilesDiffHunkInfo, FilesDiffHunkLineInfo, FilesDiffLineKindInfo,
        FilesDiffMetaInfo, FilesDiffStatusInfo, FilesReadFileMetaInfo, FilesSearchBatchInfo,
        FilesSearchMatchSpanInfo, FilesTerminalTargetKind,
    };
    use tokio::sync::mpsc;

    use super::*;

    struct FakeWatchStream {
        rx: mpsc::UnboundedReceiver<FilesWatchEvent>,
        active_count: Arc<AtomicUsize>,
        cancelled: Arc<std::sync::atomic::AtomicBool>,
    }

    impl FakeWatchStream {
        fn new(
            rx: mpsc::UnboundedReceiver<FilesWatchEvent>,
            active_count: Arc<AtomicUsize>,
        ) -> Self {
            active_count.fetch_add(1, Ordering::AcqRel);
            Self {
                rx,
                active_count,
                cancelled: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            }
        }
    }

    impl Drop for FakeWatchStream {
        fn drop(&mut self) {
            if !self.cancelled.swap(true, Ordering::AcqRel) {
                self.active_count.fetch_sub(1, Ordering::AcqRel);
            }
        }
    }

    impl FilesWatchStreamPort for FakeWatchStream {
        fn recv(
            &mut self,
        ) -> BoxFuture<'_, Result<Option<FilesWatchEvent>, EnvironmentClientError>> {
            Box::pin(async move { Ok(self.rx.recv().await) })
        }

        fn cancel(&self) {
            if !self.cancelled.swap(true, Ordering::AcqRel) {
                self.active_count.fetch_sub(1, Ordering::AcqRel);
            }
        }
    }

    struct FakeWatchChangesStream {
        rx: mpsc::UnboundedReceiver<FilesWatchChangesEvent>,
        active_count: Arc<AtomicUsize>,
    }

    impl FakeWatchChangesStream {
        fn new(
            rx: mpsc::UnboundedReceiver<FilesWatchChangesEvent>,
            active_count: Arc<AtomicUsize>,
        ) -> Self {
            active_count.fetch_add(1, Ordering::AcqRel);
            Self { rx, active_count }
        }
    }

    impl FilesWatchChangesStreamPort for FakeWatchChangesStream {
        fn recv(
            &mut self,
        ) -> BoxFuture<'_, Result<Option<FilesWatchChangesEvent>, EnvironmentClientError>> {
            Box::pin(async move { Ok(self.rx.recv().await) })
        }

        fn cancel(&self) {
            self.active_count.fetch_sub(1, Ordering::AcqRel);
        }
    }

    struct FakeSearchStream {
        batches: Vec<FilesSearchBatchInfo>,
    }

    impl FilesSearchStreamPort for FakeSearchStream {
        fn recv(
            &mut self,
        ) -> BoxFuture<'_, Result<Option<FilesSearchBatchInfo>, EnvironmentClientError>> {
            Box::pin(async move {
                if self.batches.is_empty() {
                    Ok(None)
                } else {
                    Ok(Some(self.batches.remove(0)))
                }
            })
        }

        fn cancel(&self) {}
    }

    struct FakeFilesPort {
        list_calls: Arc<Mutex<Vec<String>>>,
        open_files_calls: Arc<Mutex<Vec<Vec<String>>>>,
        active_watch_streams: Arc<AtomicUsize>,
        active_changes_streams: Arc<AtomicUsize>,
        watch_tx: Mutex<Option<mpsc::UnboundedSender<FilesWatchEvent>>>,
        changes_tx: Mutex<Option<mpsc::UnboundedSender<FilesWatchChangesEvent>>>,
    }

    impl FakeFilesPort {
        fn new() -> Self {
            Self {
                list_calls: Arc::new(Mutex::new(Vec::new())),
                open_files_calls: Arc::new(Mutex::new(Vec::new())),
                active_watch_streams: Arc::new(AtomicUsize::new(0)),
                active_changes_streams: Arc::new(AtomicUsize::new(0)),
                watch_tx: Mutex::new(None),
                changes_tx: Mutex::new(None),
            }
        }
    }

    impl ShellFilesPort for FakeFilesPort {
        fn open_root_for_space<'a>(
            &'a self,
            _environment_id: &'a str,
            _core_id: &'a str,
            _space_id: &'a str,
            _operation_id: &'a str,
        ) -> BoxFuture<'a, Result<FilesRootInfo, EnvironmentClientError>> {
            Box::pin(async {
                Ok(FilesRootInfo {
                    handle: "root-1".into(),
                    name: "sigo".into(),
                    kind: FilesRootKindInfo::Git,
                    branch: Some("feat/sigo-1112".into()),
                    is_machine_target: false,
                    root_path: Some("/Users/dev/sigo".into()),
                })
            })
        }

        fn open_root_for_file<'a>(
            &'a self,
            _environment_id: &'a str,
            _core_id: &'a str,
            path: &'a str,
            _operation_id: &'a str,
        ) -> BoxFuture<'a, Result<OpenRootForFileInfo, EnvironmentClientError>> {
            Box::pin(async move {
                Ok(OpenRootForFileInfo {
                    root: FilesRootInfo {
                        handle: "root-1".into(),
                        name: "sigo".into(),
                        kind: FilesRootKindInfo::Git,
                        branch: Some("feat/sigo-1112".into()),
                        is_machine_target: false,
                        root_path: Some("/Users/dev/sigo".into()),
                    },
                    relative_path: path.trim_start_matches("/Users/dev/sigo/").to_owned(),
                })
            })
        }

        fn resolve_terminal_path<'a>(
            &'a self,
            _environment_id: &'a str,
            _core_id: &'a str,
            _terminal_id: &'a str,
            target: &'a FilesTerminalTarget,
            _mode: FilesTerminalResolveModeInfo,
            _operation_id: &'a str,
        ) -> BoxFuture<'a, Result<ResolveTerminalPathInfo, EnvironmentClientError>> {
            Box::pin(async move {
                Ok(ResolveTerminalPathInfo {
                    found: true,
                    root: Some(FilesRootInfo {
                        handle: "root-1".into(),
                        name: "sigo".into(),
                        kind: FilesRootKindInfo::Git,
                        branch: Some("feat/sigo-1112".into()),
                        is_machine_target: false,
                        root_path: Some("/Users/dev/sigo".into()),
                    }),
                    relative_path: format!("apps/desktop/{}", target.value),
                    matched_literal: false,
                })
            })
        }

        fn list_dir<'a>(
            &'a self,
            root: &'a str,
            path: &'a str,
            _operation_id: &'a str,
        ) -> BoxFuture<'a, Result<ListDirInfo, EnvironmentClientError>> {
            Box::pin(async move {
                self.list_calls.lock().unwrap().push(path.to_owned());
                let entries = if path.is_empty() {
                    vec![
                        FilesDirEntryInfo {
                            name: "apps".into(),
                            path: "apps".into(),
                            kind: FilesEntryKindInfo::Directory,
                            chain: vec![],
                            size: None,
                            ignored: false,
                        },
                        FilesDirEntryInfo {
                            name: "README.md".into(),
                            path: "README.md".into(),
                            kind: FilesEntryKindInfo::File,
                            chain: vec![],
                            size: Some(420),
                            ignored: false,
                        },
                    ]
                } else {
                    vec![FilesDirEntryInfo {
                        name: "FilesRail.tsx".into(),
                        path: format!("{path}/FilesRail.tsx"),
                        kind: FilesEntryKindInfo::File,
                        chain: vec![],
                        size: Some(1200),
                        ignored: false,
                    }]
                };
                Ok(ListDirInfo {
                    root: root.to_owned(),
                    path: path.to_owned(),
                    entries,
                    truncated: false,
                })
            })
        }

        fn read_file<'a>(
            &'a self,
            root: &'a str,
            path: &'a str,
            _max_bytes: Option<u64>,
            _purpose: FilesReadPurpose,
            _operation_id: &'a str,
        ) -> BoxFuture<'a, Result<FilesReadFileResult, EnvironmentClientError>> {
            Box::pin(async move {
                Ok(FilesReadFileResult {
                    meta: FilesReadFileMetaInfo {
                        root: root.to_owned(),
                        path: path.to_owned(),
                        size: 28,
                        kind: FilesFileKindInfo::Text,
                        mime: "text/typescript".into(),
                        line_count: Some(2),
                        total_line_count: Some(2),
                        truncated: false,
                        git_state: "modified".into(),
                        mtime_ms: 1_700_000_000_000,
                        sensitive: false,
                    },
                    bytes: b"export function Files() {}\n".to_vec(),
                    partial: false,
                })
            })
        }

        fn read_diff<'a>(
            &'a self,
            root: &'a str,
            path: &'a str,
            _operation_id: &'a str,
        ) -> BoxFuture<'a, Result<FilesReadDiffResult, EnvironmentClientError>> {
            Box::pin(async move {
                Ok(FilesReadDiffResult {
                    meta: FilesDiffMetaInfo {
                        root: root.to_owned(),
                        path: path.to_owned(),
                        status: FilesDiffStatusInfo::Modified,
                        added: 1,
                        removed: 0,
                        ..Default::default()
                    },
                    hunks: vec![FilesDiffHunkInfo {
                        header: "@@ -1,0 +1,1 @@".into(),
                        old_start: 1,
                        old_lines: 0,
                        new_start: 1,
                        new_lines: 1,
                        lines: vec![FilesDiffHunkLineInfo {
                            kind: FilesDiffLineKindInfo::Add,
                            old_line: None,
                            new_line: Some(1),
                            text: "export function Files() {}".into(),
                        }],
                    }],
                })
            })
        }

        fn watch_files<'a>(
            &'a self,
            _root: &'a str,
            _operation_id: &'a str,
            _session_id: &'a str,
        ) -> BoxFuture<'a, Result<Box<dyn FilesWatchStreamPort>, EnvironmentClientError>> {
            Box::pin(async move {
                let (tx, rx) = mpsc::unbounded_channel();
                *self.watch_tx.lock().unwrap() = Some(tx);
                Ok::<Box<dyn FilesWatchStreamPort>, _>(Box::new(FakeWatchStream::new(
                    rx,
                    Arc::clone(&self.active_watch_streams),
                )))
            })
        }

        fn watch_changes<'a>(
            &'a self,
            _root: &'a str,
            _operation_id: &'a str,
            _session_id: &'a str,
        ) -> BoxFuture<'a, Result<Box<dyn FilesWatchChangesStreamPort>, EnvironmentClientError>>
        {
            Box::pin(async move {
                let (tx, rx) = mpsc::unbounded_channel();
                *self.changes_tx.lock().unwrap() = Some(tx);
                Ok::<Box<dyn FilesWatchChangesStreamPort>, _>(Box::new(
                    FakeWatchChangesStream::new(rx, Arc::clone(&self.active_changes_streams)),
                ))
            })
        }

        fn search_files<'a>(
            &'a self,
            root: &'a str,
            _query: &'a str,
            _limit: Option<u32>,
            _operation_id: &'a str,
        ) -> BoxFuture<'a, Result<Box<dyn FilesSearchStreamPort>, EnvironmentClientError>> {
            Box::pin(async move {
                Ok::<Box<dyn FilesSearchStreamPort>, _>(Box::new(FakeSearchStream {
                    batches: vec![FilesSearchBatchInfo {
                        root: root.to_owned(),
                        seq: 1,
                        entries: vec![FilesSearchEntryInfo {
                            path: "apps/FilesRail.tsx".into(),
                            kind: FilesEntryKindInfo::File,
                            matches: vec![FilesSearchMatchSpanInfo { start: 5, end: 10 }],
                        }],
                        ancestors: vec!["apps".into()],
                        done: true,
                        total_matches: 1,
                        truncated: false,
                        index_truncated: false,
                    }],
                }))
            })
        }

        fn set_open_files<'a>(
            &'a self,
            _session_id: &'a str,
            _root: &'a str,
            paths: &'a [String],
        ) -> BoxFuture<'a, Result<(), EnvironmentClientError>> {
            Box::pin(async move {
                self.open_files_calls.lock().unwrap().push(paths.to_vec());
                Ok(())
            })
        }

        fn cancel_operation<'a>(
            &'a self,
            _operation_id: &'a str,
        ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
            Box::pin(async { Ok(true) })
        }
    }

    #[tokio::test]
    async fn rail_is_on_demand_lazy_and_leaves_zero_lingering_subscriptions_on_close() {
        let port = FakeFilesPort::new();
        let proj = Arc::new(FilesProjection::new("sess-1"));

        // Closed by default: zero subscriptions, zero ListDir calls.
        assert!(!proj.has_active_subscription());
        assert_eq!(port.active_watch_streams.load(Ordering::Acquire), 0);
        assert_eq!(port.active_changes_streams.load(Ordering::Acquire), 0);
        assert!(port.list_calls.lock().unwrap().is_empty());

        // Open rail -> lazily lists only root ("") and starts on-demand watch streams.
        let cancel = proj
            .open_rail(&port, "env-1", "core-1", "space-1", true, None)
            .await
            .unwrap();
        assert!(proj.has_active_subscription());
        assert_eq!(*port.list_calls.lock().unwrap(), vec![String::new()]);

        let mut watch_stream = port.watch_files("root-1", "op-w", "sess-1").await.unwrap();
        let mut changes_stream = port
            .watch_changes("root-1", "op-c", "sess-1")
            .await
            .unwrap();
        assert_eq!(port.active_watch_streams.load(Ordering::Acquire), 1);
        assert_eq!(port.active_changes_streams.load(Ordering::Acquire), 1);

        let proj_w = Arc::clone(&proj);
        let cancel_w = cancel.clone();
        let watch_task = tokio::spawn(async move {
            proj_w
                .ingest_watch_stream(watch_stream.as_mut(), cancel_w)
                .await
                .unwrap();
        });
        let proj_c = Arc::clone(&proj);
        let cancel_c = cancel.clone();
        let changes_task = tokio::spawn(async move {
            proj_c
                .ingest_watch_changes_stream(changes_stream.as_mut(), cancel_c)
                .await
                .unwrap();
        });

        // Push a WatchChanges snapshot and Watch live agent write.
        port.changes_tx
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .send(FilesWatchChangesEvent::Snapshot {
                root: "root-1".into(),
                seq: 1,
                snapshot: FilesChangesSnapshotInfo {
                    root: "root-1".into(),
                    is_git_repo: true,
                    entries: vec![FilesChangeEntryInfo {
                        path: "apps/FilesRail.tsx".into(),
                        status: FilesChangeStatusInfo::Modified,
                        untracked: false,
                        added: Some(12),
                        removed: Some(3),
                        binary: false,
                    }],
                    file_count: 1,
                    added: 12,
                    removed: 3,
                    truncated: false,
                    unavailable: false,
                    unavailable_reason: None,
                },
            })
            .unwrap();
        port.watch_tx
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .send(FilesWatchEvent::Event {
                root: "root-1".into(),
                seq: 1,
                dirs: vec!["apps".into()],
                files: vec![],
                git_meta_changed: false,
                changes_changed: true,
                branch: None,
                overflow: false,
                agent_writes: Some(vec![FilesAgentWriteInfo {
                    path: "apps/FilesRail.tsx".into(),
                    agent_name: Some("claude".into()),
                    updated_at: 1,
                    expires_at: 100,
                }]),
            })
            .unwrap();

        tokio::task::yield_now().await;
        tokio::task::yield_now().await;

        // Expand "apps" lazily -> triggers second ListDir("apps").
        proj.toggle_dir(&port, "apps").await.unwrap();
        assert_eq!(
            *port.list_calls.lock().unwrap(),
            vec![String::new(), String::from("apps")]
        );
        let rail = proj.files_rail_snapshot();
        assert!(rail.open);
        assert_eq!(rail.entries.len(), 3);
        assert!(rail.entries[0].expanded);
        assert!(rail.entries[0].contains_changes);
        assert_eq!(rail.entries[1].path, "apps/FilesRail.tsx");
        assert_eq!(rail.entries[1].git_status.as_deref(), Some("M"));
        assert_eq!(rail.entries[1].live_agent.as_deref(), Some("claude"));
        assert_eq!(rail.changes_file_count, 1);

        // PartialEq deduplication: publishing identical tab emits zero extra notifications.
        let before = proj.files_rail_notifications();
        proj.set_rail_tab("files");
        assert_eq!(proj.files_rail_notifications(), before);

        // Close rail -> cancels both streams immediately with ZERO lingering subscriptions.
        proj.close_rail();
        watch_task.await.unwrap();
        changes_task.await.unwrap();
        assert!(!proj.has_active_subscription());
        assert_eq!(port.active_watch_streams.load(Ordering::Acquire), 0);
        assert_eq!(port.active_changes_streams.load(Ordering::Acquire), 0);
    }

    #[tokio::test]
    async fn opens_file_peek_from_rail_terminal_link_and_chat_card() {
        let port = FakeFilesPort::new();
        let proj = FilesProjection::new("sess-2");

        // 1. From Files rail
        proj.open_rail(&port, "env-1", "core-1", "space-1", true, None)
            .await
            .unwrap();
        proj.open_file_peek(
            &port,
            "apps/FilesRail.tsx",
            Some("diff"),
            "rail",
            None,
            None,
            None,
        )
        .await
        .unwrap();
        let peek = proj.file_peek_snapshot();
        assert!(peek.open);
        assert_eq!(peek.source, "rail");
        assert_eq!(peek.view_mode, "diff");
        assert!(peek.has_diff);
        assert!(peek.diff_patch.contains("+export function Files() {}"));
        assert!(peek.can_open_externally);

        // 2. From terminal Cmd+click (ResolveTerminalPath)
        let target = FilesTerminalTarget {
            kind: FilesTerminalTargetKind::Relative,
            value: "src/files/FilesRail.tsx".into(),
            raw_value: "src/files/FilesRail.tsx:14".into(),
            directory_uri: "file:///Users/dev/sigo/apps/desktop".into(),
        };
        let found = proj
            .open_file_from_terminal_link(
                &port,
                "env-1",
                "core-1",
                "term-1",
                &target,
                true,
                Some("Opened from pnpm dev"),
                Some(14),
                Some(3),
            )
            .await
            .unwrap();
        assert!(found);
        let term_peek = proj.file_peek_snapshot();
        assert_eq!(term_peek.source, "terminal");
        assert_eq!(term_peek.path, "apps/desktop/src/files/FilesRail.tsx");
        assert_eq!(term_peek.highlight_line, Some(14));
        assert_eq!(
            term_peek.origin_label.as_deref(),
            Some("Opened from pnpm dev")
        );

        // 3. From ChatThread turn-change card
        proj.open_file_from_chat(
            &port,
            "env-1",
            "core-1",
            "apps/desktop/src/files/FilesRail.tsx",
            true,
            Some("--- a/x\n+++ b/x\n@@ -1,0 +1,1 @@\n+hi\n"),
        )
        .await
        .unwrap();
        let chat_peek = proj.file_peek_snapshot();
        assert_eq!(chat_peek.source, "chat");
        assert_eq!(chat_peek.view_mode, "diff");

        // Close peek clears slice and notifies SetOpenFiles with empty list.
        proj.close_file_peek(Some(&port)).await;
        assert!(!proj.file_peek_snapshot().open);
        assert_eq!(
            port.open_files_calls.lock().unwrap().last().unwrap(),
            &Vec::<String>::new()
        );
    }

    #[test]
    fn pure_peek_builders_handle_chat_patches_local_fallback_and_pane_files() {
        let chat = build_direct_chat_patch_peek(
            "docs/README.md",
            "--- a/docs/README.md\n+++ b/docs/README.md\n@@ -1,1 +1,2 @@\n-old\n+new\n+more\n",
        );
        assert_eq!(chat.name, "README.md");
        assert_eq!(chat.dir, "docs");
        assert!(chat.is_markdown);
        assert_eq!(chat.added, 2);
        assert_eq!(chat.removed, 1);
        assert_eq!(chat.view_mode, "diff");

        let fallback = build_local_fallback_peek(
            "src/lib.rs",
            "/repo/src/lib.rs",
            String::from("fn a() {}\nfn b() {}\n"),
            true,
            true,
            Some(2),
            Some(4),
        );
        assert_eq!(fallback.name, "lib.rs");
        assert_eq!(fallback.dir, "/repo/src");
        assert_eq!(fallback.line_count, 2);
        assert_eq!(fallback.highlight_line, Some(2));
        assert_eq!(fallback.highlight_column, Some(4));

        let loading = build_loading_pane_file_slice("src/main.rs");
        assert_eq!(loading.source, "pane");
        assert_eq!(loading.kind, "loading");
        assert!(!loading.can_pin_as_pane);

        let local_pane = build_local_pane_file_slice("notes/spec.mdx", String::from("# Hi\n"));
        assert_eq!(local_pane.source, "pane");
        assert_eq!(local_pane.kind, "text");
        assert!(local_pane.is_markdown);
        assert_eq!(local_pane.line_count, 1);
    }

    #[tokio::test]
    async fn read_file_for_pane_returns_pane_slice_with_diff_metadata() {
        let port = FakeFilesPort::new();
        let proj = FilesProjection::new("sess-pane");
        let slice = proj
            .read_file_for_pane(
                &port,
                "env-1",
                "core-1",
                "apps/desktop/src/files/FilesRail.tsx",
                true,
            )
            .await
            .unwrap();
        assert!(slice.open);
        assert_eq!(slice.source, "pane");
        assert_eq!(slice.name, "FilesRail.tsx");
        assert_eq!(slice.dir, "apps/desktop/src/files");
        assert!(slice.has_diff);
        assert!(!slice.can_pin_as_pane);
        assert!(slice.content.contains("export function Files()"));
        assert_eq!(slice.added, 1);
        assert_eq!(slice.mime, "text/typescript");
    }
}
