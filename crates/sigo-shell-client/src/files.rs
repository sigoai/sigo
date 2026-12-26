//! On-demand `filesRail` and `filePeek` `PartialEq` projection slices and controller
//! (`ADR-0087`, `SIGO-1112`, `SIGO-1207`).
//!
//! Pure Rust with zero `nsh` dependencies. Subscriptions are strictly on-demand: the rail, the
//! peek and the file panes that show one root share a single `Watch` (`live`), which ends with
//! the last of them. `views` opens, reads and re-reads the files themselves.

mod links;
mod live;
mod snapshot;
mod views;
mod written_lines;

use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sigo_environment_client::{
    CallError, ChannelError, EnvironmentClientError, FilesChangeEntryInfo, FilesChangeStatusInfo,
    FilesChangesSnapshotInfo, FilesDirEntryInfo, FilesEntryKindInfo, FilesReadDiffResult,
    FilesReadFileResult, FilesReadPurpose, FilesRootInfo, FilesRootKindInfo, FilesSearchEntryInfo,
    FilesSearchStreamPort, FilesTarget, FilesTerminalResolveModeInfo, FilesTerminalSource,
    FilesTerminalTarget, FilesWatchChangesStreamPort, FilesWatchStreamPort, ListDirInfo,
    OpenRootForFileInfo, ResolveTerminalPathInfo,
};
use sigo_types::id::{CoreId, EnvironmentId, FilesSessionId, OperationId, SpaceId};
use sigo_types::time::{Clock, UnixMs};
use sigo_types::{BoxFuture, error::codes};
use tokio_util::sync::CancellationToken;

pub use self::links::{FileLink, parse_file_link};
use self::live::{LiveRoot, LiveRootId};
pub use self::snapshot::{
    FILES_SNAPSHOT_MAX_ROWS, FILES_SNAPSHOT_VERSION, FilesDirSnapshot, FilesSnapshotCache,
    FilesSnapshotQuery, FilesTreeSnapshot,
};
use self::views::OpenFile;
pub use self::views::{FileRequest, FileViewId};
pub use self::written_lines::FileLineRange;
use crate::error::ShellClientError;
use crate::ports::{SliceReceiver, SliceSlot};

/// The largest image Host serves. It shortens text on its own, whatever this asks for.
const READ_MAX_BYTES: u64 = 8 * 1024 * 1024;
const CHANGES_LOADING: &str = "loading";
/// The most hits Host sends for one search (`FILES_SEARCH_MAX_RESULTS` in `sigo-files`).
const SEARCH_LIMIT: u32 = 2_000;

// The desktop snapshot contract represents a missing target by the empty string.
mod optional_id {
    use serde::{Deserialize, Deserializer, Serializer};
    use std::fmt::Display;
    use std::str::FromStr;

    pub(super) fn serialize<T: AsRef<str>, S: Serializer>(
        value: &Option<T>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(value.as_ref().map_or("", AsRef::as_ref))
    }

    pub(super) fn deserialize<'de, T: FromStr, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Option<T>, D::Error>
    where
        T::Err: Display,
    {
        let raw = String::deserialize(deserializer)?;
        if raw.is_empty() {
            return Ok(None);
        }
        raw.parse().map(Some).map_err(serde::de::Error::custom)
    }
}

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
    /// The rows of this folder are known, so it opens also while its computer is away.
    pub listed: bool,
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
    #[serde(with = "optional_id")]
    pub environment_id: Option<EnvironmentId>,
    /// Core of the listed root. A Remote machine shares its Environment and differs by this.
    #[serde(with = "optional_id")]
    pub core_id: Option<CoreId>,
    #[serde(with = "optional_id")]
    pub space_id: Option<SpaceId>,
    pub root_handle: String,
    pub root_name: String,
    pub root_detail: String,
    pub root_path: String,
    pub is_git_repo: bool,
    pub is_local: bool,
    pub pinned: bool,
    pub offline: bool,
    /// Names the computer that is away. Empty unless `offline`.
    pub offline_title: String,
    /// Says how old the shown files are. Empty unless `offline`.
    pub offline_detail: String,
    pub loading: bool,
    pub filter_open: bool,
    pub filter_query: String,
    /// Every file that matches the filter, `None` without an answer to a query.
    pub filter_total_matches: Option<u64>,
    /// `entries` holds only the first of those matches.
    pub filter_truncated: bool,
    /// The most matches that are listed.
    pub filter_limit: u32,
    pub selected_path: Option<String>,
    pub entries: Vec<FilesRailEntrySlice>,
    pub changes: Vec<FilesChangeEntrySlice>,
    /// `"loading"` | `"notGit"` | `"unavailable"` | `"ready"`: what an empty `changes` means.
    pub changes_state: String,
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
            environment_id: None,
            core_id: None,
            space_id: None,
            root_handle: String::new(),
            root_name: String::new(),
            root_detail: String::new(),
            root_path: String::new(),
            is_git_repo: false,
            is_local: true,
            pinned: false,
            offline: false,
            offline_title: String::new(),
            offline_detail: String::new(),
            loading: false,
            filter_open: false,
            filter_query: String::new(),
            filter_total_matches: None,
            filter_truncated: false,
            filter_limit: SEARCH_LIMIT,
            selected_path: None,
            entries: Vec::new(),
            changes: Vec::new(),
            changes_state: String::from(CHANGES_LOADING),
            changes_file_count: 0,
            changes_added: 0,
            changes_removed: 0,
            error: None,
        }
    }
}

/// Whether the content is what the computer has now, or the last version read before the file or
/// the connection was lost.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FileFreshness {
    #[default]
    Live,
    Deleted,
    Offline,
}

impl FileFreshness {
    /// The name in view models.
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Live => "live",
            Self::Deleted => "deleted",
            Self::Offline => "offline",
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
    /// `"rail"` | `"terminal"` | `"chat"` | `"link"` | `"pane"`.
    pub source: String,
    #[serde(with = "optional_id")]
    pub environment_id: Option<EnvironmentId>,
    #[serde(with = "optional_id")]
    pub core_id: Option<CoreId>,
    pub root_handle: String,
    pub path: String,
    pub resolved_path: String,
    pub name: String,
    pub dir: String,
    /// `"file"` | `"diff"` | `"preview"`.
    pub view_mode: String,
    pub has_diff: bool,
    pub is_markdown: bool,
    /// `"text"` | `"image"` | `"binary"` | `"loading"` | `"error"`.
    pub kind: String,
    pub freshness: FileFreshness,
    pub mime: String,
    pub content: String,
    /// Names the bytes of an image for [`FilesProjection::file_image`]. Other bytes, other id.
    pub image_id: Option<u64>,
    /// The lines the agent in `live_agent` wrote since it began.
    pub written_lines: Vec<FileLineRange>,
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
            environment_id: None,
            core_id: None,
            root_handle: String::new(),
            path: String::new(),
            resolved_path: String::new(),
            name: String::new(),
            dir: String::new(),
            view_mode: String::from("file"),
            has_diff: false,
            is_markdown: false,
            kind: String::from("text"),
            freshness: FileFreshness::Live,
            mime: String::new(),
            content: String::new(),
            image_id: None,
            written_lines: Vec::new(),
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

impl FilePeekSlice {
    /// Names the root that holds the file. Host decides whether that root is on this computer.
    fn enter_root(&mut self, root: &FilesRootInfo, relative_path: &str, is_local: bool) {
        root.handle.clone_into(&mut self.root_handle);
        relative_path.clone_into(&mut self.path);
        self.resolved_path = join_root_and_rel(root.root_path.as_deref(), relative_path);
        (self.name, self.dir) = split_name_and_dir(relative_path);
        self.is_markdown = is_markdown_path(relative_path);
        self.is_local = is_local && !root.is_machine_target;
        self.can_open_externally = self.is_local;
    }

    /// Whether the slice shows a file that was read, not a loading or error state.
    fn has_content(&self) -> bool {
        !matches!(self.kind.as_str(), "loading" | "error")
    }

    fn failed(self, message: String) -> Self {
        Self {
            kind: String::from("error"),
            content: String::new(),
            image_id: None,
            written_lines: Vec::new(),
            can_pin_as_pane: false,
            error: Some(message),
            ..self
        }
    }
}

const NOT_CONNECTED_MESSAGE: &str = "This computer is not connected. Reconnect it and try again.";
const FILE_MISSING_MESSAGE: &str =
    "It may have been moved or deleted. Check the path and try again.";

/// Says why a Files request failed and what to do next, without internal ids or paths.
fn files_error_message(err: &EnvironmentClientError) -> String {
    let message = match err {
        EnvironmentClientError::Channel(err) => match err {
            ChannelError::ProtocolMismatch(_) | ChannelError::VersionMismatch { .. } => {
                "Sigo and this computer run different versions. Update both and try again."
            }
            refused if refused.is_access_refusal() => {
                "This device has no access to the computer. Restore access and try again."
            }
            _ => NOT_CONNECTED_MESSAGE,
        },
        EnvironmentClientError::Closed => NOT_CONNECTED_MESSAGE,
        EnvironmentClientError::Call(_) if err.is_deadline() => {
            "The computer took too long to answer. Try again."
        }
        EnvironmentClientError::Call(call) => match call.domain_code.as_deref().unwrap_or_default()
        {
            codes::NOT_FOUND | codes::NOT_FILE | codes::NOT_DIRECTORY => FILE_MISSING_MESSAGE,
            codes::ROOT_NOT_FOUND => {
                "The folder is not available. Open a terminal in it and try again."
            }
            codes::TERMINAL_NOT_FOUND => {
                "The terminal has ended. Open the file from Files or another terminal."
            }
            codes::OUTSIDE_ROOT => {
                "The file is outside the folders of your terminals. Open a terminal in its folder and try again."
            }
            codes::INVALID_PATH => "The path is not complete. Open the file from Files.",
            codes::TIMEOUT => "The computer took too long to answer. Try again.",
            // Host writes these for the user, for example "Remote machine is disconnected."
            codes::UNAVAILABLE | codes::REMOTE_MACHINE_UNSUPPORTED => {
                return format!("{} Check the computer and try again.", call.message);
            }
            _ => "The computer could not read it. Try again.",
        },
    };
    message.to_owned()
}

/// The connection to the computer broke or was never made.
fn is_offline(err: &EnvironmentClientError) -> bool {
    match err {
        EnvironmentClientError::Channel(err) => {
            !err.is_access_refusal()
                && !matches!(
                    err,
                    ChannelError::ProtocolMismatch(_) | ChannelError::VersionMismatch { .. }
                )
        }
        EnvironmentClientError::Closed => true,
        EnvironmentClientError::Call(_) => false,
    }
}

fn has_code(err: &EnvironmentClientError, expected: &[&str]) -> bool {
    err.domain_code()
        .is_some_and(|code| expected.contains(&code))
}

/// The same request can succeed later without the user: the computer or the remote machine behind
/// it is away.
fn is_retryable(err: &EnvironmentClientError) -> bool {
    is_offline(err)
        || has_code(err, &[codes::UNAVAILABLE])
        || (err.as_call().is_some_and(CallError::is_unanswered) && !err.is_deadline())
}

/// The request went unanswered, so it says nothing about the file or folder.
fn is_transient(err: &EnvironmentClientError) -> bool {
    is_retryable(err)
        || err.is_deadline()
        || has_code(err, &[codes::TIMEOUT, codes::ROOT_NOT_FOUND])
}

fn is_missing(err: &EnvironmentClientError) -> bool {
    has_code(
        err,
        &[codes::NOT_FOUND, codes::NOT_FILE, codes::NOT_DIRECTORY],
    )
}

/// Growing pause between attempts to reach a computer.
struct Backoff(Duration);

impl Backoff {
    const FIRST: Duration = Duration::from_millis(100);
    const LONGEST: Duration = Duration::from_secs(3);

    const fn new() -> Self {
        Self(Self::FIRST)
    }

    async fn pause(&mut self) {
        let pause = self.0;
        self.0 = pause.saturating_mul(2).min(Self::LONGEST);
        tokio::time::sleep(pause).await;
    }
}

/// An open connection to the computer of one [`FilesTarget`].
pub struct FilesConnection {
    pub port: Arc<dyn ShellFilesPort>,
    /// Name of the Computer or Remote machine; empty when it is not known.
    pub computer_name: String,
    /// `true` only for files confirmed to be on this Mac.
    pub is_local: bool,
}

/// Consumer-owned port that reaches computers and runs the background work of `FilesProjection`.
pub trait FilesConnector: Send + Sync {
    /// Connects again when the connection was lost.
    fn connect<'a>(
        &'a self,
        target: &'a FilesTarget,
    ) -> BoxFuture<'a, Result<FilesConnection, ChannelError>>;

    fn spawn(&self, task: BoxFuture<'static, ()>);
}

/// Consumer-owned async port wrapping `FilesService` RPCs for `FilesProjection`.
pub trait ShellFilesPort: Send + Sync {
    fn open_root_for_space<'a>(
        &'a self,
        files_target: &'a FilesTarget,
        space_id: &'a SpaceId,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<FilesRootInfo, EnvironmentClientError>>;

    fn open_root_for_file<'a>(
        &'a self,
        files_target: &'a FilesTarget,
        path: &'a str,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<OpenRootForFileInfo, EnvironmentClientError>>;

    fn resolve_terminal_path<'a>(
        &'a self,
        source: &'a FilesTerminalSource,
        target: &'a FilesTerminalTarget,
        mode: FilesTerminalResolveModeInfo,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<ResolveTerminalPathInfo, EnvironmentClientError>>;

    fn list_dir<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<ListDirInfo, EnvironmentClientError>>;

    fn read_file<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        max_bytes: Option<u64>,
        purpose: FilesReadPurpose,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<FilesReadFileResult, EnvironmentClientError>>;

    fn read_diff<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<FilesReadDiffResult, EnvironmentClientError>>;

    fn watch_files<'a>(
        &'a self,
        root: &'a str,
        operation_id: &'a OperationId,
        session_id: &'a FilesSessionId,
    ) -> BoxFuture<'a, Result<Box<dyn FilesWatchStreamPort>, EnvironmentClientError>>;

    fn watch_changes<'a>(
        &'a self,
        root: &'a str,
        operation_id: &'a OperationId,
        session_id: &'a FilesSessionId,
    ) -> BoxFuture<'a, Result<Box<dyn FilesWatchChangesStreamPort>, EnvironmentClientError>>;

    fn search_files<'a>(
        &'a self,
        root: &'a str,
        query: &'a str,
        limit: Option<u32>,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<Box<dyn FilesSearchStreamPort>, EnvironmentClientError>>;

    fn set_open_files<'a>(
        &'a self,
        session_id: &'a FilesSessionId,
        root: &'a str,
        paths: &'a [String],
    ) -> BoxFuture<'a, Result<(), EnvironmentClientError>>;

    fn cancel_operation<'a>(
        &'a self,
        operation_id: &'a OperationId,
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
    target: Option<FilesTarget>,
    space_id: Option<SpaceId>,
    root: Option<FilesRootInfo>,
    is_local: bool,
    pinned: bool,
    offline: bool,
    computer_name: String,
    /// When the shown tree was last right; `None` while it follows the computer.
    as_of: Option<UnixMs>,
    /// Account whose snapshots may be used, `None` until it is known.
    snapshot_scope: Option<String>,
    /// Changes when snapshots are deleted, so a write that started before is dropped.
    snapshot_epoch: u64,
    loading: bool,
    filter_open: bool,
    filter_query: String,
    selected_path: Option<String>,
    dir_cache: BTreeMap<String, CachedDir>,
    expanded_dirs: BTreeSet<String>,
    loading_dirs: BTreeSet<String>,
    /// The answer to the filter query, `None` until there is one.
    search: Option<SearchResult>,
    changes: Option<FilesChangesSnapshotInfo>,
    error: Option<String>,
    /// Ends the rail's own background work when the rail closes or opens another root.
    rail_cancel: Option<CancellationToken>,
    rail_root: Option<LiveRootId>,
    /// The live roots, each with the one `Watch` its users share.
    roots: BTreeMap<LiveRootId, LiveRoot>,
    /// The file in `FilePeek` and the files of all file panes.
    files: BTreeMap<FileViewId, OpenFile>,
    peek: Option<FileViewId>,
}

impl FilesState {
    fn clear_tree(&mut self) {
        self.dir_cache.clear();
        self.expanded_dirs.clear();
        self.loading_dirs.clear();
        self.changes = None;
        self.search = None;
        self.as_of = None;
    }

    /// Keeps a listing unless a later one already answered.
    fn store_dir(&mut self, path: &str, ticket: u64, entries: Vec<FilesDirEntryInfo>) {
        if self
            .dir_cache
            .get(path)
            .is_none_or(|cached| cached.ticket < ticket)
        {
            self.dir_cache
                .insert(path.to_owned(), CachedDir { ticket, entries });
        }
    }

    fn live_agents(&self) -> Option<&BTreeMap<String, String>> {
        let root = self.roots.get(&self.rail_root?)?;
        Some(&root.live_agents)
    }
}

struct SearchResult {
    entries: Vec<FilesSearchEntryInfo>,
    /// Every match, also those past `SEARCH_LIMIT`.
    total_matches: u64,
    truncated: bool,
}

struct CachedDir {
    /// Orders listings by when they started.
    ticket: u64,
    entries: Vec<FilesDirEntryInfo>,
}

/// On-demand projection controller for the `Files` right rail, `FilePeek` and the file panes.
pub struct FilesProjection {
    session_id: FilesSessionId,
    connector: Arc<dyn FilesConnector>,
    snapshots: Arc<dyn FilesSnapshotCache>,
    clock: Arc<dyn Clock>,
    shutdown: CancellationToken,
    next_id: AtomicU64,
    /// Held over one write or deletion, so the last one asked for wins.
    snapshot_io: tokio::sync::Mutex<()>,
    /// Something in the rail changed, or it went offline.
    tree_changed: tokio::sync::Notify,
    state: Mutex<FilesState>,
    rail_slot: SliceSlot<FilesRailSlice>,
    peek_slot: Arc<SliceSlot<FilePeekSlice>>,
}

impl FilesProjection {
    /// `session_id` must be unique per running app: Host keeps the open files of each session.
    /// Cancelling `shutdown` ends all background work.
    #[must_use]
    pub fn new(
        session_id: FilesSessionId,
        connector: Arc<dyn FilesConnector>,
        snapshots: Arc<dyn FilesSnapshotCache>,
        clock: Arc<dyn Clock>,
        shutdown: CancellationToken,
    ) -> Self {
        let initial_state = FilesState {
            active_tab: String::from("files"),
            is_local: true,
            ..Default::default()
        };
        Self {
            session_id,
            connector,
            snapshots,
            clock,
            shutdown,
            next_id: AtomicU64::new(1),
            snapshot_io: tokio::sync::Mutex::new(()),
            tree_changed: tokio::sync::Notify::new(),
            state: Mutex::new(initial_state),
            rail_slot: SliceSlot::new(FilesRailSlice::default()),
            peek_slot: Arc::new(SliceSlot::new(FilePeekSlice::default())),
        }
    }

    /// Ids of views and roots, and tickets that order reads by when they started.
    fn next_id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::Relaxed)
    }

    /// Host registers operations of all its clients in one map, so the id names the session.
    fn next_operation_id(&self, prefix: &str) -> Result<OperationId, EnvironmentClientError> {
        Ok(format!("{}-{prefix}-{}", self.session_id, self.next_id()).parse()?)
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

    /// Opens the `Files` right rail for a Space: lists the root directory and keeps the tree and
    /// `Changes` live until the rail closes. While the computer is away it keeps trying.
    pub fn open_rail(self: &Arc<Self>, target: &FilesTarget, space_id: &SpaceId) {
        let mut guard = self.lock_state();
        self.retire_tree(&mut guard);
        guard.leave_rail_root();
        guard.open = true;
        if guard.target.as_ref() != Some(target) || guard.space_id.as_ref() != Some(space_id) {
            // Never show the tree of one computer or Space under another one's error.
            guard.forget_root();
        }
        guard.target = Some(target.clone());
        guard.space_id = Some(space_id.clone());
        guard.loading = true;
        guard.offline = false;
        guard.error = None;
        self.start_rail(&mut guard);
        self.publish_rail(&guard);
    }

    /// Loads the rail's target in the background, in place of any earlier load.
    fn start_rail(self: &Arc<Self>, state: &mut FilesState) {
        let Some((target, space_id)) = state.target.clone().zip(state.space_id.clone()) else {
            return;
        };
        let cancel = self.shutdown.child_token();
        if let Some(prev) = state.rail_cancel.replace(cancel.clone()) {
            prev.cancel();
        }
        self.connector.spawn(Box::pin(
            Arc::clone(self).load_rail(cancel, target, space_id),
        ));
    }

    async fn load_rail(
        self: Arc<Self>,
        cancel: CancellationToken,
        target: FilesTarget,
        space_id: SpaceId,
    ) {
        let load = async {
            let mut backoff = Backoff::new();
            let mut restored = false;
            while let Err(err) = self.try_load_rail(&cancel, &target, &space_id).await {
                if matches!(
                    err,
                    EnvironmentClientError::Channel(ChannelError::DeviceRevoked)
                ) {
                    let mut guard = self.lock_state();
                    if !cancel.is_cancelled() {
                        self.delete_environment(&mut guard, target.environment_id());
                    }
                } else if is_retryable(&err) && !std::mem::replace(&mut restored, true) {
                    let query = FilesSnapshotQuery {
                        target: Some(target.clone()),
                        space_id: Some(space_id.clone()),
                    };
                    self.restore_tree(&cancel, query).await;
                }
                {
                    let mut guard = self.lock_state();
                    if cancel.is_cancelled() {
                        return;
                    }
                    // A Remote machine that is away is offline too, once there is a tree to show.
                    let away = is_offline(&err)
                        || (is_retryable(&err) && guard.dir_cache.contains_key(""));
                    if away {
                        self.retire_tree(&mut guard);
                    }
                    guard.loading = false;
                    guard.offline = away;
                    guard.error = (!away).then(|| files_error_message(&err));
                    self.publish_rail(&guard);
                    self.tree_changed.notify_one();
                }
                // A Host that just restarted can refuse a folder it will serve a moment later.
                if !is_retryable(&err) && self.lock_state().dir_cache.is_empty() {
                    return;
                }
                backoff.pause().await;
            }
            self.follow_changes(&cancel).await;
        };
        tokio::select! {
            biased;
            () = cancel.cancelled() => {}
            _ = async { tokio::join!(load, self.keep_snapshot()) } => {}
        }
    }

    async fn try_load_rail(
        self: &Arc<Self>,
        cancel: &CancellationToken,
        target: &FilesTarget,
        space_id: &SpaceId,
    ) -> Result<(), EnvironmentClientError> {
        let connection = self.connector.connect(target).await?;
        let port = connection.port.as_ref();
        let open_op = self.next_operation_id("open-root")?;
        let root = port.open_root_for_space(target, space_id, &open_op).await?;
        {
            let mut guard = self.lock_state();
            if cancel.is_cancelled() {
                return Ok(());
            }
            // Handles end with the Host process; the folder is what the tree belongs to.
            let same_root = guard
                .root
                .as_ref()
                .is_some_and(|prev| prev.name == root.name && prev.root_path == root.root_path);
            if !same_root {
                guard.clear_tree();
            }
            guard.is_local = connection.is_local;
            guard.computer_name.clone_from(&connection.computer_name);
            self.join_rail_root(&mut guard, target, &root);
            guard.root = Some(root.clone());
        }

        let ticket = self.next_id();
        let list_op = self.next_operation_id("list-dir")?;
        let dir = port.list_dir(&root.handle, "", &list_op).await?;
        let mut guard = self.lock_state();
        if !cancel.is_cancelled() {
            guard.store_dir("", ticket, dir.entries);
            guard.loading = false;
            guard.offline = false;
            guard.as_of = None;
            guard.error = None;
            self.publish_rail(&guard);
        }
        Ok(())
    }

    /// Closes the `Files` right rail. Its `WatchChanges` ends now; its `Watch` ends unless an
    /// open file still uses the root.
    pub fn close_rail(self: &Arc<Self>) {
        let mut guard = self.lock_state();
        self.retire_tree(&mut guard);
        if let Some(token) = guard.rail_cancel.take() {
            token.cancel();
        }
        guard.leave_rail_root();
        guard.open = false;
        guard.loading = false;
        self.publish_rail(&guard);
    }

    /// Switches the active right rail tab between `"files"` and `"changes"`.
    pub fn set_rail_tab(&self, tab: &str) {
        let normalized = if tab == "changes" { "changes" } else { "files" };
        let mut guard = self.lock_state();
        normalized.clone_into(&mut guard.active_tab);
        self.publish_rail(&guard);
    }

    /// Toggles whether the Files rail stays pinned to its current root when focus moves.
    pub fn toggle_pin(&self) {
        let mut guard = self.lock_state();
        guard.pinned = !guard.pinned;
        self.publish_rail(&guard);
    }

    /// Sets the selected file/directory path in the right rail.
    pub fn select_path(&self, path: Option<&str>) {
        let mut guard = self.lock_state();
        guard.selected_path = path.map(ToOwned::to_owned);
        self.publish_rail(&guard);
    }

    /// Opens the rail offline: no Space can be asked, so only the last known tree can be shown,
    /// that of `target` when it is known.
    pub fn open_rail_offline(self: &Arc<Self>, target: Option<&FilesTarget>) {
        let cancel = {
            let mut guard = self.lock_state();
            self.open_rail_without_target(&mut guard);
            if target.is_some_and(|target| guard.target.as_ref() != Some(target)) {
                guard.forget_root();
                guard.target = target.cloned();
                guard.space_id = None;
            }
            guard.offline = true;
            guard.loading = false;
            guard.error = None;
            self.publish_rail(&guard);
            let cancel = self.shutdown.child_token();
            guard.rail_cancel = Some(cancel.clone());
            cancel
        };
        let this = Arc::clone(self);
        let query = FilesSnapshotQuery {
            target: target.cloned(),
            space_id: None,
        };
        self.connector.spawn(Box::pin(async move {
            let show = async {
                this.restore_tree(&cancel, query).await;
                this.keep_snapshot().await;
            };
            tokio::select! {
                biased;
                () = cancel.cancelled() => {}
                () = show => {}
            }
        }));
    }

    /// Opens the rail before its Space is known: it shows that it loads.
    pub fn open_rail_loading(self: &Arc<Self>) {
        let mut guard = self.lock_state();
        self.open_rail_without_target(&mut guard);
        guard.offline = false;
        guard.loading = true;
        self.publish_rail(&guard);
    }

    fn open_rail_without_target(self: &Arc<Self>, guard: &mut FilesState) {
        self.retire_tree(guard);
        if let Some(token) = guard.rail_cancel.take() {
            token.cancel();
        }
        guard.leave_rail_root();
        guard.open = true;
    }

    /// Opens or closes the inline file filter bar.
    pub fn set_filter_open(&self, open: bool) {
        let mut guard = self.lock_state();
        guard.filter_open = open;
        if !open {
            guard.filter_query.clear();
            guard.search = None;
        }
        self.publish_rail(&guard);
    }

    /// The computer and root handle the rail shows now.
    async fn rail_connection(&self) -> Result<(FilesConnection, String), EnvironmentClientError> {
        let (target, handle) = {
            let guard = self.lock_state();
            guard
                .target
                .clone()
                .zip(guard.root.as_ref().map(|root| root.handle.clone()))
                // A restored root has no handle until the computer opens it again.
                .filter(|(_, handle)| !handle.is_empty())
                .ok_or(EnvironmentClientError::Channel(ChannelError::NotConnected))?
        };
        Ok((self.connector.connect(&target).await?, handle))
    }

    /// Updates the filter query and streams matching paths via `FilesService/Search`.
    pub async fn set_filter_query(&self, query: &str) -> Result<(), ShellClientError> {
        let trimmed = query.trim();
        {
            let mut guard = self.lock_state();
            query.clone_into(&mut guard.filter_query);
            if trimmed.is_empty() {
                guard.search = None;
            }
            self.publish_rail(&guard);
        }
        if trimmed.is_empty() {
            return Ok(());
        }

        let (connection, root_handle) = self.rail_connection().await?;
        let op_id = self.next_operation_id("search")?;
        let mut stream = connection
            .port
            .search_files(&root_handle, trimmed, Some(SEARCH_LIMIT), &op_id)
            .await?;
        let mut result = SearchResult {
            entries: Vec::new(),
            total_matches: 0,
            truncated: false,
        };
        while let Some(batch) = stream.recv().await? {
            result.entries.extend(batch.entries);
            result.total_matches = batch.total_matches;
            result.truncated = batch.truncated;
            if batch.done {
                break;
            }
        }
        let mut guard = self.lock_state();
        if guard.filter_query.trim() == trimmed {
            guard.search = Some(result);
            self.publish_rail(&guard);
        }
        Ok(())
    }

    /// Expands or collapses a directory in the tree; expanding an uncached directory triggers
    /// a lazy `FilesService/ListDir` call.
    pub async fn toggle_dir(&self, path: &str) {
        {
            let mut guard = self.lock_state();
            let collapse = guard.expanded_dirs.remove(path);
            if !collapse {
                guard.expanded_dirs.insert(path.to_owned());
            }
            let fetch = !collapse && !guard.dir_cache.contains_key(path);
            if fetch {
                guard.loading_dirs.insert(path.to_owned());
            }
            self.publish_rail(&guard);
            if !fetch {
                return;
            }
        }

        let ticket = self.next_id();
        let listed = async {
            let (connection, root_handle) = self.rail_connection().await?;
            let op_id = self.next_operation_id("list-dir")?;
            let listing = connection.port.list_dir(&root_handle, path, &op_id).await?;
            Ok::<_, EnvironmentClientError>((root_handle, listing))
        }
        .await;
        let mut guard = self.lock_state();
        guard.loading_dirs.remove(path);
        match listed {
            Ok((root_handle, listing)) => {
                // The rail may have moved to another root meanwhile.
                if guard
                    .root
                    .as_ref()
                    .is_some_and(|root| root.handle == root_handle)
                {
                    guard.store_dir(path, ticket, listing.entries);
                    guard.error = None;
                }
            }
            Err(err) => {
                // Collapse the folder so pressing it again reads it again.
                guard.expanded_dirs.remove(path);
                guard.error = Some(files_error_message(&err));
            }
        }
        self.publish_rail(&guard);
    }

    /// Publishes under the state lock, so an older slice never replaces a newer one.
    fn publish_rail(&self, state: &FilesState) {
        let _ = self
            .rail_slot
            .publish(build_rail_slice(state, self.clock.now()));
        if !state.offline {
            self.tree_changed.notify_one();
        }
    }

    fn lock_state(&self) -> MutexGuard<'_, FilesState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn build_rail_slice(state: &FilesState, now: UnixMs) -> FilesRailSlice {
    let (offline_title, offline_detail) = state.offline_notice(now);
    let (root_handle, root_name, root_detail, root_path, is_git_repo, is_local) = match &state.root
    {
        Some(root) => (
            root.handle.clone(),
            root.name.clone(),
            root.branch.clone().unwrap_or_default(),
            root.root_path.clone().unwrap_or_default(),
            root.kind == FilesRootKindInfo::Git,
            state.is_local && !root.is_machine_target,
        ),
        None => (
            String::new(),
            String::new(),
            String::new(),
            String::new(),
            false,
            state.is_local,
        ),
    };

    let no_agents = BTreeMap::new();
    let live_agents = state.live_agents().unwrap_or(&no_agents);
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
            changes.push(map_change_entry_slice(entry, live_agents));
        }
    }

    let entries = if let Some(search) = &state.search {
        search
            .entries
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
                    listed: false,
                    depth: 0,
                    git_status: status_by_path
                        .get(&hit.path)
                        .map(|s| s.short_code().to_owned()),
                    contains_changes: dirty_ancestors.contains(&hit.path),
                    ignored: false,
                    live_agent: live_agents.get(&hit.path).cloned(),
                    match_start: first_span.map(|s| s.start),
                    match_end: first_span.map(|s| s.end),
                }
            })
            .collect()
    } else {
        let mut flat = Vec::new();
        flatten_dir_tree(
            state,
            "",
            0,
            &status_by_path,
            &dirty_ancestors,
            live_agents,
            &mut flat,
        );
        flat
    };

    FilesRailSlice {
        open: state.open,
        active_tab: state.active_tab.clone(),
        environment_id: state
            .target
            .as_ref()
            .map(|target| target.environment_id().clone()),
        core_id: state.target.as_ref().map(|target| target.core_id().clone()),
        space_id: state.space_id.clone(),
        root_handle,
        root_name,
        root_detail,
        root_path,
        is_git_repo,
        is_local,
        pinned: state.pinned,
        offline: state.offline,
        offline_title,
        offline_detail,
        loading: state.loading,
        filter_open: state.filter_open,
        filter_query: state.filter_query.clone(),
        filter_total_matches: state.search.as_ref().map(|search| search.total_matches),
        filter_truncated: state.search.as_ref().is_some_and(|search| search.truncated),
        filter_limit: SEARCH_LIMIT,
        selected_path: state.selected_path.clone(),
        entries,
        changes,
        changes_state: changes_state(state).to_owned(),
        changes_file_count,
        changes_added,
        changes_removed,
        error: state.error.clone(),
    }
}

/// A folder outside Git never has changes, so its answer needs no `WatchChanges` snapshot.
fn changes_state(state: &FilesState) -> &'static str {
    match (&state.root, &state.changes) {
        (Some(root), _) if root.kind != FilesRootKindInfo::Git => "notGit",
        (_, Some(changes)) if !changes.is_git_repo => "notGit",
        (_, Some(changes)) if changes.unavailable => "unavailable",
        (_, Some(_)) => "ready",
        (_, None) => CHANGES_LOADING,
    }
}

fn flatten_dir_tree(
    state: &FilesState,
    dir_path: &str,
    depth: u32,
    status_by_path: &BTreeMap<String, FilesChangeStatusInfo>,
    dirty_ancestors: &BTreeSet<String>,
    live_agents: &BTreeMap<String, String>,
    out: &mut Vec<FilesRailEntrySlice>,
) {
    let Some(cached) = state.dir_cache.get(dir_path) else {
        return;
    };
    for entry in &cached.entries {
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
            listed: is_dir && state.dir_cache.contains_key(&entry.path),
            depth,
            git_status: status_by_path
                .get(&entry.path)
                .map(|s| s.short_code().to_owned()),
            contains_changes: is_dir && dirty_ancestors.contains(&entry.path),
            ignored: entry.ignored,
            live_agent: live_agents.get(&entry.path).cloned(),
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
                live_agents,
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
pub fn build_direct_chat_patch_peek(path: &str, patch: &str, is_local: bool) -> FilePeekSlice {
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
        is_local,
        can_open_externally: is_local,
        can_pin_as_pane: true,
        origin_label: Some(String::from("Opened from Chat")),
        ..Default::default()
    }
}

/// Builds the `"loading"` slice shown while a file is read. `source` is a `FilePeekSlice` source.
#[must_use]
pub fn build_loading_file_slice(source: &str, path: &str, is_local: bool) -> FilePeekSlice {
    let (name, dir) = split_name_and_dir(path);
    FilePeekSlice {
        open: true,
        source: source.to_owned(),
        path: path.to_owned(),
        resolved_path: path.to_owned(),
        name,
        dir,
        view_mode: String::from("file"),
        is_markdown: is_markdown_path(path),
        kind: String::from("loading"),
        is_local,
        can_open_externally: is_local,
        can_pin_as_pane: source != "pane",
        ..Default::default()
    }
}

/// Builds the `"error"` slice for a file whose computer could not be asked at all.
#[must_use]
pub fn build_failed_file_slice(
    source: &str,
    path: &str,
    err: &EnvironmentClientError,
) -> FilePeekSlice {
    build_loading_file_slice(source, path, false).failed(files_error_message(err))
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
mod tests;
