//! Rust Files channel foundation (ADR-0038, ADR-0039, ADR-0072, SIGO-844):
//! opaque root handles, path & symlink confinement, directory listing, chunked streaming
//! file reads, terminal path resolution, explicit cancellation, and immediate revocation teardown.

pub mod agent_write;
pub mod classification;
pub mod diff;
pub mod git_changes;
pub mod local_source;
pub mod paths;
pub mod remote_machine;
pub mod remote_poller;
pub mod rpc;
pub mod search;
pub mod terminal_resolve;
pub mod watch;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::{
    DocGetParams, DocGetResult, METHOD_DOC_GET, MachineState, Terminal, TerminalListParams,
    TerminalState,
};
use serde_json::Value;
use sigo_protocol::files::v1::{
    FilesChangesSnapshot, FilesFileReadPurpose, FilesRootInfo, FilesRootKind,
    FilesTerminalPathTarget, FilesTerminalRef, FilesTerminalResolveMode, SearchResponse,
};
use sigo_protocol::{
    DOMAIN_CODE_FILES_CANCELLED, DOMAIN_CODE_FILES_INTERNAL_ERROR, DOMAIN_CODE_FILES_INVALID_PATH,
    DOMAIN_CODE_FILES_LIMIT_EXCEEDED, DOMAIN_CODE_FILES_NOT_DIRECTORY, DOMAIN_CODE_FILES_NOT_FILE,
    DOMAIN_CODE_FILES_NOT_FOUND, DOMAIN_CODE_FILES_OUTSIDE_ROOT,
    DOMAIN_CODE_FILES_REMOTE_MACHINE_UNSUPPORTED, DOMAIN_CODE_FILES_ROOT_NOT_FOUND,
    DOMAIN_CODE_FILES_SENSITIVE_PREFETCH_DENIED, DOMAIN_CODE_FILES_TERMINAL_NOT_FOUND,
    DOMAIN_CODE_FILES_TIMEOUT, DOMAIN_CODE_FILES_UNAVAILABLE, DOMAIN_CODE_INVALID_REQUEST,
};
use sigo_rpc::{StatusCode, Trailer};
use tokio::sync::watch as sync_watch;
use uuid::Uuid;

use crate::agents::projection::AgentProjectionManager;
use crate::files::agent_write::{AgentWriteSubscription, FilesAgentWriteTracker};
use crate::files::diff::{FILES_DIFF_DEADLINE, LocalFileDiffResult, compute_local_file_diff};
use crate::files::git_changes::{ChangesSubscription, FilesChangesTracker};
use crate::files::local_source::{
    LocalDirListResult, LocalFileReadPrepared, ResolvedLocalRoot, list_local_dir,
    prepare_local_file_read, resolve_local_root,
};
use crate::files::paths::{
    canonical_local_file_path, is_inside_root, is_valid_absolute_path, remote_posix_relative,
    split_parent_dir, to_posix_relative, validate_relative_path,
};
use crate::files::remote_machine::{
    ConnectedRemoteMachine, DEFAULT_REMOTE_EXEC_TIMEOUT_SECS, RemoteFileDiffRequest,
    RemoteFileReadRequest, RemotePlatform, compute_remote_file_diff, list_remote_dir,
    prepare_remote_file_read, resolve_remote_root,
};
use crate::files::remote_poller::{
    RemoteChangesSubscription, RemoteFilesPoller, RemoteWatchSubscription,
};
use crate::files::search::{FILES_SEARCH_DEADLINE, FilesPathIndex};
use crate::files::terminal_resolve::{resolve_local_terminal_path, resolve_remote_terminal_path};
use crate::files::watch::{LocalFilesWatcher, LocalWatchSubscription, WatchNotification};
use crate::streams::TerminalStreamManager;

pub const FILES_CHANNEL_VERSION: u32 = 1;
pub const FILES_MAX_FRAME_BYTES: u32 = 1024 * 1024;
pub const FILES_MAX_CONCURRENT_OPS: u32 = 8;
pub const FILES_ROOT_OPEN_DEADLINE: Duration = Duration::from_secs(5);
pub const FILES_DIR_LIST_DEADLINE: Duration = Duration::from_secs(5);
pub const FILES_FILE_READ_DEADLINE: Duration = Duration::from_secs(5);
pub const FILES_TERMINAL_RESOLVE_DEADLINE: Duration = Duration::from_secs(5);

#[derive(Debug, Clone)]
pub struct FilesError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
}

impl FilesError {
    pub fn invalid_request(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::InvalidArgument,
            code: DOMAIN_CODE_INVALID_REQUEST,
            message: msg.into(),
        }
    }

    pub fn invalid_path(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::InvalidArgument,
            code: DOMAIN_CODE_FILES_INVALID_PATH,
            message: msg.into(),
        }
    }

    pub fn outside_root(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::PermissionDenied,
            code: DOMAIN_CODE_FILES_OUTSIDE_ROOT,
            message: msg.into(),
        }
    }

    pub fn root_not_found(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NotFound,
            code: DOMAIN_CODE_FILES_ROOT_NOT_FOUND,
            message: msg.into(),
        }
    }

    pub fn terminal_not_found(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NotFound,
            code: DOMAIN_CODE_FILES_TERMINAL_NOT_FOUND,
            message: msg.into(),
        }
    }

    pub fn not_found(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NotFound,
            code: DOMAIN_CODE_FILES_NOT_FOUND,
            message: msg.into(),
        }
    }

    pub fn not_directory(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::FailedPrecondition,
            code: DOMAIN_CODE_FILES_NOT_DIRECTORY,
            message: msg.into(),
        }
    }

    pub fn not_file(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::FailedPrecondition,
            code: DOMAIN_CODE_FILES_NOT_FILE,
            message: msg.into(),
        }
    }

    pub fn sensitive_prefetch_denied() -> Self {
        Self {
            status: StatusCode::PermissionDenied,
            code: DOMAIN_CODE_FILES_SENSITIVE_PREFETCH_DENIED,
            message: "Sensitive files cannot be prefetched.".to_owned(),
        }
    }

    pub fn cancelled() -> Self {
        Self {
            status: StatusCode::Cancelled,
            code: DOMAIN_CODE_FILES_CANCELLED,
            message: "Operation cancelled.".to_owned(),
        }
    }

    pub fn timeout(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::DeadlineExceeded,
            code: DOMAIN_CODE_FILES_TIMEOUT,
            message: msg.into(),
        }
    }

    pub fn remote_machine_unsupported() -> Self {
        Self {
            status: StatusCode::Unimplemented,
            code: DOMAIN_CODE_FILES_REMOTE_MACHINE_UNSUPPORTED,
            message: "Not available on remote machines".to_owned(),
        }
    }

    pub fn unavailable(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::Unavailable,
            code: DOMAIN_CODE_FILES_UNAVAILABLE,
            message: msg.into(),
        }
    }

    pub fn limit_exceeded(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::FailedPrecondition,
            code: DOMAIN_CODE_FILES_LIMIT_EXCEEDED,
            message: msg.into(),
        }
    }

    pub fn internal_error(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::Internal,
            code: DOMAIN_CODE_FILES_INTERNAL_ERROR,
            message: msg.into(),
        }
    }

    pub fn into_trailer(self) -> Trailer {
        Trailer::error(self.status, self.code, self.message)
    }
}

#[derive(Debug, Clone)]
pub struct ManagedFilesRoot {
    pub info: FilesRootInfo,
    pub resolved: ResolvedLocalRoot,
    pub is_remote_machine: bool,
    pub machine_id: Option<String>,
    pub remote_platform: Option<RemotePlatform>,
    pub scoped_file_path: Option<String>,
}

#[derive(Default)]
struct RootRegistry {
    roots_by_handle: HashMap<String, ManagedFilesRoot>,
    handles_by_canonical_key: HashMap<String, String>,
    scoped_handles_by_key: HashMap<String, String>,
}

impl RootRegistry {
    fn canonical_key(is_remote: bool, machine_id: Option<&str>, root_path: &Path) -> String {
        let p = root_path.to_string_lossy();
        if is_remote {
            format!("remote:{}:{p}", machine_id.unwrap_or(""))
        } else {
            format!("local:{p}")
        }
    }

    fn register_root(
        &mut self,
        resolved: ResolvedLocalRoot,
        is_remote_machine: bool,
        machine_id: Option<String>,
        remote_platform: Option<RemotePlatform>,
    ) -> FilesRootInfo {
        let key = Self::canonical_key(
            is_remote_machine,
            machine_id.as_deref(),
            &resolved.root_path,
        );
        if let Some(existing_handle) = self.handles_by_canonical_key.get(&key).cloned()
            && let Some(existing) = self.roots_by_handle.get_mut(&existing_handle)
        {
            let root_path_str = resolved.root_path.to_string_lossy().into_owned();
            existing.info.name = resolved.name.clone();
            existing.info.kind = resolved.kind as i32;
            existing.info.has_branch = resolved.branch.is_some();
            existing.info.branch = resolved.branch.clone().unwrap_or_default();
            existing.info.is_remote_machine = is_remote_machine;
            existing.info.has_root_path = !root_path_str.is_empty();
            existing.info.root_path = root_path_str;
            existing.resolved = resolved;
            existing.remote_platform = remote_platform;
            return existing.info.clone();
        }
        let handle = Uuid::new_v4().to_string();
        let root_path_str = resolved.root_path.to_string_lossy().into_owned();
        let info = FilesRootInfo {
            handle: handle.clone(),
            name: resolved.name.clone(),
            kind: resolved.kind as i32,
            branch: resolved.branch.clone().unwrap_or_default(),
            has_branch: resolved.branch.is_some(),
            is_remote_machine,
            revision: 1,
            has_root_path: !root_path_str.is_empty(),
            root_path: root_path_str,
        };
        self.roots_by_handle.insert(
            handle.clone(),
            ManagedFilesRoot {
                info: info.clone(),
                resolved,
                is_remote_machine,
                machine_id,
                remote_platform,
                scoped_file_path: None,
            },
        );
        self.handles_by_canonical_key.insert(key, handle);
        info
    }

    fn register_scoped_file_root(
        &mut self,
        resolved: ResolvedLocalRoot,
        is_remote_machine: bool,
        machine_id: Option<String>,
        remote_platform: Option<RemotePlatform>,
        scoped_file_path: String,
    ) -> FilesRootInfo {
        let base_key = Self::canonical_key(
            is_remote_machine,
            machine_id.as_deref(),
            &resolved.root_path,
        );
        let scoped_key = format!("{base_key}\0{scoped_file_path}");
        if let Some(existing_handle) = self.scoped_handles_by_key.get(&scoped_key)
            && let Some(existing) = self.roots_by_handle.get(existing_handle)
        {
            return existing.info.clone();
        }
        let handle = Uuid::new_v4().to_string();
        let root_path_str = resolved.root_path.to_string_lossy().into_owned();
        let info = FilesRootInfo {
            handle: handle.clone(),
            name: resolved.name.clone(),
            kind: resolved.kind as i32,
            branch: resolved.branch.clone().unwrap_or_default(),
            has_branch: resolved.branch.is_some(),
            is_remote_machine,
            revision: 1,
            has_root_path: !root_path_str.is_empty(),
            root_path: root_path_str,
        };
        self.roots_by_handle.insert(
            handle.clone(),
            ManagedFilesRoot {
                info: info.clone(),
                resolved,
                is_remote_machine,
                machine_id,
                remote_platform,
                scoped_file_path: Some(scoped_file_path),
            },
        );
        self.scoped_handles_by_key.insert(scoped_key, handle);
        info
    }

    fn find_open_root_containing_file(
        &self,
        is_remote: bool,
        machine_id: Option<&str>,
        file_path: &Path,
    ) -> Option<(FilesRootInfo, String)> {
        let mut best: Option<(FilesRootInfo, String, usize)> = None;
        for managed in self.roots_by_handle.values() {
            if managed.scoped_file_path.is_some() {
                continue;
            }
            if managed.is_remote_machine != is_remote {
                continue;
            }
            if is_remote && managed.machine_id.as_deref() != machine_id {
                continue;
            }
            let rel = if is_remote {
                remote_posix_relative(
                    &managed.resolved.root_path.to_string_lossy(),
                    &file_path.to_string_lossy(),
                )
            } else {
                to_posix_relative(&managed.resolved.root_path, file_path)
            };
            let Some(rel) = rel else {
                continue;
            };
            let root_len = managed.resolved.root_path.as_os_str().len();
            if best.as_ref().is_none_or(|(_, _, prev)| root_len > *prev) {
                best = Some((managed.info.clone(), rel, root_len));
            }
        }
        best.map(|(info, rel, _)| (info, rel))
    }
}

pub const FILES_MAX_OPEN_WATCHED_FILES: usize = 32;

pub enum WatchSubscription {
    Local(LocalWatchSubscription),
    Remote(RemoteWatchSubscription),
}

impl WatchSubscription {
    pub async fn recv(&mut self) -> Option<WatchNotification> {
        match self {
            Self::Local(s) => s.recv().await,
            Self::Remote(s) => s.recv().await,
        }
    }
}

pub enum UnifiedChangesSubscription {
    Local(ChangesSubscription),
    Remote(RemoteChangesSubscription),
}

impl UnifiedChangesSubscription {
    pub async fn recv(&mut self) -> Option<FilesChangesSnapshot> {
        match self {
            Self::Local(s) => s.recv().await,
            Self::Remote(s) => s.recv().await,
        }
    }
}

/// Shared daemon-side Files manager holding opaque root handles, active operation cancellations,
/// reference-counted filesystem watchers, path search index, working-tree changes tracker,
/// remote machine poller, and agent-write tracker.
#[derive(Clone)]
pub struct FilesManager {
    registry: Arc<Mutex<RootRegistry>>,
    operations: Arc<Mutex<HashMap<String, sync_watch::Sender<bool>>>>,
    watcher: LocalFilesWatcher,
    path_index: FilesPathIndex,
    changes: FilesChangesTracker,
    agent_writes: FilesAgentWriteTracker,
    remote_poller: RemoteFilesPoller,
}

impl Default for FilesManager {
    fn default() -> Self {
        Self::new()
    }
}

/// RAII guard that ends an operation: it removes the cancellation handle and stops blocking scans that
/// still poll the flag, which matters when the RPC deadline drops the handler.
pub struct OperationGuard {
    cancel: sync_watch::Sender<bool>,
    key: Option<String>,
    operations: Arc<Mutex<HashMap<String, sync_watch::Sender<bool>>>>,
}

impl Drop for OperationGuard {
    fn drop(&mut self) {
        self.cancel.send_replace(true);
        if let Some(key) = self.key.take()
            && let Ok(mut map) = self.operations.lock()
        {
            map.remove(&key);
        }
    }
}

enum CoreLookup {
    Local(CoreSession),
    Remote {
        session: CoreSession,
        machine_id: String,
        machine_name: String,
        connected: bool,
    },
}

struct TerminalLocation {
    cwd: String,
    is_remote_machine: bool,
    machine_id: Option<String>,
    machine_name: Option<String>,
    session: CoreSession,
    connected: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FilePaneAuth {
    Layout,
    TerminalRoot,
}

#[derive(Debug, Clone)]
pub struct TerminalResolveOutput {
    pub found: bool,
    pub root: Option<FilesRootInfo>,
    pub relative_path: Option<String>,
    pub matched_literal: bool,
}

impl FilesManager {
    pub fn new() -> Self {
        let watcher = LocalFilesWatcher::new();
        let path_index = FilesPathIndex::new(watcher.clone());
        let changes = FilesChangesTracker::new(watcher.clone());
        let agent_writes = FilesAgentWriteTracker::new(&watcher);
        let remote_poller = RemoteFilesPoller::default();
        Self {
            registry: Arc::new(Mutex::new(RootRegistry::default())),
            operations: Arc::new(Mutex::new(HashMap::new())),
            watcher,
            path_index,
            changes,
            agent_writes,
            remote_poller,
        }
    }

    pub fn path_index(&self) -> &FilesPathIndex {
        &self.path_index
    }

    pub fn remote_poller(&self) -> &RemoteFilesPoller {
        &self.remote_poller
    }

    pub fn get_root(&self, root_handle: &str) -> Option<ManagedFilesRoot> {
        self.registry
            .lock()
            .expect("files registry lock poisoned")
            .roots_by_handle
            .get(root_handle)
            .cloned()
    }

    pub fn watcher(&self) -> &LocalFilesWatcher {
        &self.watcher
    }

    pub fn changes_tracker(&self) -> &FilesChangesTracker {
        &self.changes
    }

    pub fn agent_write_tracker(&self) -> &FilesAgentWriteTracker {
        &self.agent_writes
    }

    pub fn bind_agent_runtime(
        &self,
        streams: &TerminalStreamManager,
        agents: &AgentProjectionManager,
    ) {
        self.agent_writes.bind_runtime(streams, agents);
    }

    async fn require_connected_remote_machine(
        streams: &TerminalStreamManager,
        machine_id: Option<&str>,
    ) -> Result<ConnectedRemoteMachine, FilesError> {
        let Some(id) = machine_id.filter(|s| !s.is_empty()) else {
            return Err(FilesError::unavailable("Remote machine is disconnected."));
        };
        match Self::find_core(streams, id).await {
            Some(CoreLookup::Remote {
                session,
                machine_id,
                machine_name,
                connected: true,
            }) => Ok(ConnectedRemoteMachine {
                session,
                machine_id,
                machine_name,
            }),
            _ => Err(FilesError::unavailable("Remote machine is disconnected.")),
        }
    }

    pub async fn watch_root(
        &self,
        root_handle: &str,
        session_id: String,
        streams: &TerminalStreamManager,
        agents: &AgentProjectionManager,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<
        (
            ManagedFilesRoot,
            WatchSubscription,
            Option<AgentWriteSubscription>,
        ),
        FilesError,
    > {
        let managed = self
            .get_root(root_handle)
            .ok_or_else(|| FilesError::root_not_found("Unknown Files root handle."))?;
        if managed.is_remote_machine {
            let sub = self.remote_poller.watch(session_id, &managed, streams);
            return Ok((managed, WatchSubscription::Remote(sub), None));
        }
        self.agent_writes.bind_runtime(streams, agents);
        let watch_sub = self
            .watcher
            .watch(root_handle.to_owned(), &managed.resolved, cancel)
            .await?;
        let agent_sub = self
            .agent_writes
            .observe(managed.resolved.root_path.clone());
        Ok((
            managed,
            WatchSubscription::Local(watch_sub),
            Some(agent_sub),
        ))
    }

    pub fn watch_changes(
        &self,
        root_handle: &str,
        session_id: String,
        streams: &TerminalStreamManager,
    ) -> Result<(ManagedFilesRoot, UnifiedChangesSubscription), FilesError> {
        let managed = self
            .get_root(root_handle)
            .ok_or_else(|| FilesError::root_not_found("Unknown Files root handle."))?;
        if managed.scoped_file_path.is_some() {
            return Err(FilesError::outside_root(
                "Changes tracking is not allowed for a single-file root.",
            ));
        }
        if managed.is_remote_machine {
            let sub = self
                .remote_poller
                .observe_changes(session_id, &managed, streams);
            return Ok((managed, UnifiedChangesSubscription::Remote(sub)));
        }
        let sub = self
            .changes
            .observe(root_handle.to_owned(), managed.resolved.clone());
        Ok((managed, UnifiedChangesSubscription::Local(sub)))
    }

    pub async fn read_diff(
        &self,
        streams: &TerminalStreamManager,
        root_handle: &str,
        relative_path: &str,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<LocalFileDiffResult, FilesError> {
        let checked = validate_relative_path(relative_path).map_err(FilesError::invalid_path)?;
        if checked.is_empty() {
            return Err(FilesError::not_file("Path is a directory."));
        }
        let managed = self
            .get_root(root_handle)
            .ok_or_else(|| FilesError::root_not_found("Unknown Files root handle."))?;
        if let Some(ref scoped) = managed.scoped_file_path
            && scoped != checked
        {
            return Err(FilesError::outside_root(
                "File path is outside the scoped file root.",
            ));
        }
        if managed.is_remote_machine {
            let machine =
                Self::require_connected_remote_machine(streams, managed.machine_id.as_deref())
                    .await?;
            let platform = managed.remote_platform.unwrap_or(RemotePlatform::Posix);
            return compute_remote_file_diff(
                &machine,
                RemoteFileDiffRequest {
                    root: &managed.resolved,
                    platform,
                    root_handle,
                    revision: managed.info.revision,
                    relative_path: checked,
                    timeout_secs: DEFAULT_REMOTE_EXEC_TIMEOUT_SECS,
                },
                cancel,
            )
            .await;
        }
        compute_local_file_diff(
            &managed.resolved,
            root_handle,
            managed.info.revision,
            checked,
            FILES_DIFF_DEADLINE,
            cancel,
        )
        .await
    }

    pub async fn search(
        &self,
        root_handle: &str,
        query: &str,
        limit: Option<u32>,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<Vec<SearchResponse>, FilesError> {
        let managed = self
            .get_root(root_handle)
            .ok_or_else(|| FilesError::root_not_found("Unknown Files root handle."))?;
        if managed.scoped_file_path.is_some() {
            return Err(FilesError::outside_root(
                "Search is not allowed for a single-file root.",
            ));
        }
        if managed.is_remote_machine {
            return Err(FilesError::remote_machine_unsupported());
        }
        self.path_index
            .search(
                root_handle,
                &managed.resolved,
                query,
                limit,
                FILES_SEARCH_DEADLINE,
                cancel,
            )
            .await
    }

    pub fn set_visibility(&self, session_id: &str, visible: bool) {
        self.remote_poller.set_visibility(session_id, visible);
    }

    pub fn is_session_visible(&self, session_id: &str) -> bool {
        self.remote_poller.is_session_visible(session_id)
    }

    pub fn set_open_files(
        &self,
        session_id: &str,
        root_handle: &str,
        paths: Vec<String>,
    ) -> Result<(), FilesError> {
        if paths.len() > FILES_MAX_OPEN_WATCHED_FILES {
            return Err(FilesError::limit_exceeded("Too many tracked open files."));
        }
        let mut validated = Vec::with_capacity(paths.len());
        for p in paths {
            let checked = validate_relative_path(&p).map_err(FilesError::invalid_path)?;
            if checked.is_empty() {
                return Err(FilesError::invalid_path(
                    "Open file path must not be empty.",
                ));
            }
            validated.push(checked.to_owned());
        }
        self.remote_poller
            .set_open_files(session_id, root_handle, validated);
        Ok(())
    }

    pub fn detach_session(&self, session_id: &str) {
        self.remote_poller.detach_session(session_id);
    }

    /// Registers an optional client-chosen `operation_id` so `CancelOperation` can abort it.
    pub fn register_operation(
        &self,
        operation_id: &str,
    ) -> (
        sync_watch::Sender<bool>,
        sync_watch::Receiver<bool>,
        OperationGuard,
    ) {
        let (tx, rx) = sync_watch::channel(false);
        let key = if operation_id.is_empty() {
            None
        } else {
            let owned = operation_id.to_owned();
            if let Ok(mut map) = self.operations.lock() {
                map.insert(owned.clone(), tx.clone());
            }
            Some(owned)
        };
        (
            tx.clone(),
            rx,
            OperationGuard {
                cancel: tx,
                key,
                operations: Arc::clone(&self.operations),
            },
        )
    }

    /// Signals cancellation for an in-flight `operation_id`; returns `true` if found.
    pub fn cancel_operation(&self, operation_id: &str) -> bool {
        if operation_id.is_empty() {
            return false;
        }
        let tx = self
            .operations
            .lock()
            .ok()
            .and_then(|mut map| map.remove(operation_id));
        if let Some(tx) = tx {
            let _ = tx.send(true);
            true
        } else {
            false
        }
    }

    /// Registers a local directory directly (used by unit/integration tests without a live core).
    pub fn register_resolved_local_root(&self, resolved: ResolvedLocalRoot) -> FilesRootInfo {
        let mut reg = self.registry.lock().expect("files registry lock poisoned");
        reg.register_root(resolved, false, None, None)
    }

    async fn find_core(streams: &TerminalStreamManager, core_id: &str) -> Option<CoreLookup> {
        let cores = streams.list_core_sessions().await;
        if let Some((_, _, session)) = cores.iter().find(|(id, _, _)| id == core_id) {
            return Some(CoreLookup::Local(session.clone()));
        }
        for (_, _, session) in cores {
            if let Ok(machines) = session.machine_list().await
                && let Some(machine) = machines
                    .machines
                    .into_iter()
                    .find(|m| m.id == core_id && !m.name.is_empty())
            {
                return Some(CoreLookup::Remote {
                    session,
                    machine_id: machine.id,
                    machine_name: machine.name,
                    connected: machine.state == MachineState::Connected,
                });
            }
        }
        None
    }

    async fn read_layout_value(session: &CoreSession, machine_name: Option<&str>) -> Option<Value> {
        for doc_name in ["herdr-app", "herdr.layout"] {
            let params = DocGetParams {
                name: doc_name.to_owned(),
                on: machine_name.map(ToOwned::to_owned),
            };
            let res: Result<DocGetResult, _> = session
                .call_typed(METHOD_DOC_GET, &params, CoreRpcCallOptions::default())
                .await;
            if let Ok(doc) = res {
                return Some(doc.value);
            }
        }
        None
    }

    async fn resolve_terminal_location(
        streams: &TerminalStreamManager,
        environment_id: &str,
        reference: &FilesTerminalRef,
    ) -> Option<TerminalLocation> {
        if reference.environment_id != environment_id
            || reference.core_id.is_empty()
            || reference.address.is_empty()
        {
            return None;
        }
        let lookup = Self::find_core(streams, &reference.core_id).await?;
        let (session, is_remote, machine_id, machine_name, connected, routed_addr) = match lookup {
            CoreLookup::Local(session) => {
                (session, false, None, None, true, reference.address.clone())
            }
            CoreLookup::Remote {
                session,
                machine_id,
                machine_name,
                connected,
            } => {
                let routed = format!("{}/{}", machine_name, reference.address);
                (
                    session,
                    true,
                    Some(machine_id),
                    Some(machine_name),
                    connected,
                    routed,
                )
            }
        };

        if let Ok(term) = session.terminal_get(&routed_addr).await
            && let Some(cwd) = terminal_effective_cwd(&term)
        {
            return Some(TerminalLocation {
                cwd,
                is_remote_machine: is_remote,
                machine_id,
                machine_name,
                session,
                connected,
            });
        }

        // Fallback to terminal_list directory snapshot (matches `files-channel-location.ts`).
        if let Ok(list) = session
            .terminal_list(TerminalListParams {
                all: Some(true),
                labels: None,
            })
            .await
            && let Some(term) = list.terminals.iter().find(|t| t.address == routed_addr)
            && let Some(cwd) = terminal_effective_cwd(term)
        {
            return Some(TerminalLocation {
                cwd,
                is_remote_machine: is_remote,
                machine_id,
                machine_name,
                session,
                connected,
            });
        }

        None
    }

    pub async fn open_root(
        &self,
        streams: &TerminalStreamManager,
        environment_id: &str,
        reference: &FilesTerminalRef,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<FilesRootInfo, FilesError> {
        let location = Self::resolve_terminal_location(streams, environment_id, reference)
            .await
            .ok_or_else(|| FilesError::terminal_not_found("Terminal could not be found."))?;
        if location.is_remote_machine {
            if !location.connected {
                return Err(FilesError::unavailable("Remote machine is disconnected."));
            }
            let (Some(machine_id), Some(machine_name)) =
                (location.machine_id.clone(), location.machine_name.clone())
            else {
                return Err(FilesError::unavailable("Remote machine is disconnected."));
            };
            let machine = ConnectedRemoteMachine {
                session: location.session,
                machine_id: machine_id.clone(),
                machine_name,
            };
            let (resolved, platform) = resolve_remote_root(
                &machine,
                &location.cwd,
                DEFAULT_REMOTE_EXEC_TIMEOUT_SECS,
                cancel,
            )
            .await?;
            let mut reg = self.registry.lock().expect("files registry lock poisoned");
            return Ok(reg.register_root(resolved, true, Some(machine_id), Some(platform)));
        }
        let resolved = resolve_local_root(&location.cwd, FILES_ROOT_OPEN_DEADLINE, cancel).await?;
        let mut reg = self.registry.lock().expect("files registry lock poisoned");
        Ok(reg.register_root(resolved, false, None, None))
    }

    pub async fn open_root_for_file(
        &self,
        streams: &TerminalStreamManager,
        environment_id: &str,
        core_id: &str,
        file_path: &str,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<(FilesRootInfo, String), FilesError> {
        if !is_valid_absolute_path(file_path) {
            return Err(FilesError::invalid_path("Expected an absolute file path."));
        }
        if environment_id.is_empty() || core_id.is_empty() {
            return Err(FilesError::root_not_found(
                "Target core could not be found.",
            ));
        }
        let lookup = Self::find_core(streams, core_id)
            .await
            .ok_or_else(|| FilesError::root_not_found("Target core could not be found."))?;

        match lookup {
            CoreLookup::Local(session) => {
                let (parent_dir, _) = split_parent_dir(file_path, false);
                let canonical_target = canonical_local_file_path(Path::new(file_path));

                if let Some(ref canonical) = canonical_target {
                    let reg = self.registry.lock().expect("files registry lock poisoned");
                    if let Some(found) = reg.find_open_root_containing_file(false, None, canonical)
                    {
                        return Ok(found);
                    }
                }

                let auth = Self::authorize_local_file_pane_path(
                    &session,
                    file_path,
                    canonical_target.as_deref(),
                    cancel,
                )
                .await?
                .ok_or_else(|| {
                    FilesError::outside_root(
                        "File path is not inside an authorized Files root or layout File pane.",
                    )
                })?;

                let resolved =
                    resolve_local_root(&parent_dir, FILES_ROOT_OPEN_DEADLINE, cancel).await?;
                let relative_path = canonical_target
                    .as_deref()
                    .and_then(|p| to_posix_relative(&resolved.root_path, p))
                    .ok_or_else(|| {
                        FilesError::outside_root("File path is outside the resolved root.")
                    })?;

                let mut reg = self.registry.lock().expect("files registry lock poisoned");
                let root =
                    if resolved.kind == FilesRootKind::Directory && auth == FilePaneAuth::Layout {
                        reg.register_scoped_file_root(
                            resolved,
                            false,
                            None,
                            None,
                            relative_path.clone(),
                        )
                    } else {
                        reg.register_root(resolved, false, None, None)
                    };
                Ok((root, relative_path))
            }
            CoreLookup::Remote {
                session,
                machine_id,
                machine_name,
                connected,
            } => {
                if !connected {
                    return Err(FilesError::unavailable("Remote machine is disconnected."));
                }
                {
                    let reg = self.registry.lock().expect("files registry lock poisoned");
                    if let Some(found) = reg.find_open_root_containing_file(
                        true,
                        Some(&machine_id),
                        Path::new(file_path),
                    ) {
                        return Ok(found);
                    }
                }
                let mut authorized = false;
                if let Some(layout) = Self::read_layout_value(&session, Some(&machine_name)).await {
                    let mut pinned = Vec::new();
                    collect_layout_file_paths(&layout, &mut pinned);
                    if pinned.iter().any(|p| p == file_path) {
                        authorized = true;
                    }
                }
                if !authorized {
                    return Err(FilesError::outside_root(
                        "File path is not inside an authorized Files root or layout File pane.",
                    ));
                }
                let (parent_dir, _) = split_parent_dir(file_path, true);
                let machine = ConnectedRemoteMachine {
                    session,
                    machine_id: machine_id.clone(),
                    machine_name,
                };
                let (resolved, platform) = resolve_remote_root(
                    &machine,
                    &parent_dir,
                    DEFAULT_REMOTE_EXEC_TIMEOUT_SECS,
                    cancel,
                )
                .await?;
                let relative_path =
                    remote_posix_relative(&resolved.root_path.to_string_lossy(), file_path)
                        .ok_or_else(|| {
                            FilesError::outside_root("File path is outside the resolved root.")
                        })?;
                let mut reg = self.registry.lock().expect("files registry lock poisoned");
                let root = reg.register_root(resolved, true, Some(machine_id), Some(platform));
                Ok((root, relative_path))
            }
        }
    }

    async fn authorize_local_file_pane_path(
        session: &CoreSession,
        raw_path: &str,
        canonical_target: Option<&Path>,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<Option<FilePaneAuth>, FilesError> {
        // 1. Check active `herdr-app` LayoutSnapshot `{ file: { path } }` blocks.
        if let Some(layout) = Self::read_layout_value(session, None).await {
            let mut pinned_paths = Vec::new();
            collect_layout_file_paths(&layout, &mut pinned_paths);
            for pinned in pinned_paths {
                if pinned == raw_path {
                    return Ok(Some(FilePaneAuth::Layout));
                }
                if let Some(target_real) = canonical_target
                    && let Some(pinned_real) = canonical_local_file_path(Path::new(&pinned))
                    && pinned_real == target_real
                {
                    return Ok(Some(FilePaneAuth::Layout));
                }
            }
        }

        // 2. Check whether the path lies inside any live terminal's Files root on this core.
        let Ok(list) = session
            .terminal_list(TerminalListParams {
                all: Some(true),
                labels: None,
            })
            .await
        else {
            return Ok(None);
        };
        let target_check = canonical_target
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from(raw_path));
        let mut seen_cwds = HashSet::new();
        for term in list.terminals {
            if *cancel.borrow() {
                return Err(FilesError::cancelled());
            }
            if term.address.contains('/') || term.state != TerminalState::Live {
                continue;
            }
            let Some(cwd) = terminal_effective_cwd(&term) else {
                continue;
            };
            if !seen_cwds.insert(cwd.clone()) {
                continue;
            }
            if let Ok(resolved) = resolve_local_root(&cwd, FILES_ROOT_OPEN_DEADLINE, cancel).await
                && is_inside_root(&resolved.root_path, &target_check)
                && resolved.root_path != target_check
            {
                return Ok(Some(FilePaneAuth::TerminalRoot));
            }
        }
        Ok(None)
    }

    pub async fn open_root_for_space(
        &self,
        streams: &TerminalStreamManager,
        environment_id: &str,
        core_id: &str,
        space_id: &str,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<FilesRootInfo, FilesError> {
        if environment_id.is_empty() || core_id.is_empty() || space_id.is_empty() {
            return Err(FilesError::root_not_found(
                "Space folder could not be found.",
            ));
        }
        let lookup = Self::find_core(streams, core_id)
            .await
            .ok_or_else(|| FilesError::root_not_found("Space folder could not be found."))?;
        let (session, remote_info) = match lookup {
            CoreLookup::Local(session) => (session, None),
            CoreLookup::Remote {
                session,
                machine_id,
                machine_name,
                connected,
            } => {
                if !connected {
                    return Err(FilesError::unavailable("Remote machine is disconnected."));
                }
                (session, Some((machine_id, machine_name)))
            }
        };

        let remote_name = remote_info.as_ref().map(|(_, name)| name.as_str());
        let layout = Self::read_layout_value(&session, remote_name)
            .await
            .ok_or_else(|| FilesError::root_not_found("Space folder could not be found."))?;
        let space = layout
            .get("spaces")
            .and_then(Value::as_array)
            .and_then(|spaces| {
                spaces
                    .iter()
                    .find(|s| s.get("id").and_then(Value::as_str) == Some(space_id))
            })
            .ok_or_else(|| FilesError::root_not_found("Space folder could not be found."))?;

        let mut cwds: HashMap<String, String> = HashMap::new();
        let remote_prefix = remote_name.map(|n| format!("{n}/"));
        if let Ok(list) = session
            .terminal_list(TerminalListParams {
                all: Some(true),
                labels: None,
            })
            .await
        {
            for term in list.terminals {
                if term.state != TerminalState::Live {
                    continue;
                }
                let local_addr = match &remote_prefix {
                    Some(prefix) => match term.address.strip_prefix(prefix) {
                        Some(stripped) => stripped.to_owned(),
                        None => continue,
                    },
                    None => {
                        if term.address.contains('/') {
                            continue;
                        }
                        term.address.clone()
                    }
                };
                if let Some(cwd) = terminal_effective_cwd(&term) {
                    cwds.entry(local_addr).or_insert(cwd);
                }
            }
        }

        let mut terminals_in_space = Vec::new();
        collect_space_terminals(space, &mut terminals_in_space);
        let mut space_cwd = terminals_in_space
            .iter()
            .find_map(|addr| cwds.get(addr).cloned())
            .or_else(|| {
                space
                    .get("folder")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
            });

        if space_cwd.is_none() {
            for addr in terminals_in_space {
                if *cancel.borrow() {
                    return Err(FilesError::cancelled());
                }
                let routed = match remote_name {
                    Some(name) => format!("{name}/{addr}"),
                    None => addr,
                };
                if let Ok(term) = session.terminal_get(&routed).await
                    && let Some(cwd) = terminal_effective_cwd(&term)
                {
                    space_cwd = Some(cwd);
                    break;
                }
            }
        }

        let cwd = space_cwd
            .ok_or_else(|| FilesError::root_not_found("Space folder could not be found."))?;

        if let Some((machine_id, machine_name)) = remote_info {
            let machine = ConnectedRemoteMachine {
                session,
                machine_id: machine_id.clone(),
                machine_name,
            };
            let (resolved, platform) =
                resolve_remote_root(&machine, &cwd, DEFAULT_REMOTE_EXEC_TIMEOUT_SECS, cancel)
                    .await?;
            let mut reg = self.registry.lock().expect("files registry lock poisoned");
            return Ok(reg.register_root(resolved, true, Some(machine_id), Some(platform)));
        }

        let resolved = resolve_local_root(&cwd, FILES_ROOT_OPEN_DEADLINE, cancel).await?;
        let mut reg = self.registry.lock().expect("files registry lock poisoned");
        Ok(reg.register_root(resolved, false, None, None))
    }

    pub async fn resolve_terminal_path(
        &self,
        streams: &TerminalStreamManager,
        environment_id: &str,
        reference: &FilesTerminalRef,
        target: &FilesTerminalPathTarget,
        mode: FilesTerminalResolveMode,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<TerminalResolveOutput, FilesError> {
        let location = Self::resolve_terminal_location(streams, environment_id, reference)
            .await
            .ok_or_else(|| FilesError::terminal_not_found("Terminal could not be found."))?;

        let resolved_entry = if location.is_remote_machine {
            if !location.connected {
                return Err(FilesError::unavailable("Remote machine is disconnected."));
            }
            let machine_name = location
                .machine_name
                .as_deref()
                .ok_or_else(|| FilesError::unavailable("Remote machine is disconnected."))?;
            resolve_remote_terminal_path(
                &location.session,
                machine_name,
                &location.cwd,
                target,
                FILES_TERMINAL_RESOLVE_DEADLINE,
                cancel,
            )
            .await?
        } else {
            resolve_local_terminal_path(target, cancel).await?
        };

        let Some(entry) = resolved_entry else {
            return Ok(TerminalResolveOutput {
                found: false,
                root: None,
                relative_path: None,
                matched_literal: false,
            });
        };

        if mode == FilesTerminalResolveMode::Check {
            return Ok(TerminalResolveOutput {
                found: true,
                root: None,
                relative_path: None,
                matched_literal: entry.matched_literal,
            });
        }

        // Prefer an existing authorized non-scoped root containing this file.
        {
            let reg = self.registry.lock().expect("files registry lock poisoned");
            if let Some((root, rel)) = reg.find_open_root_containing_file(
                location.is_remote_machine,
                location.machine_id.as_deref(),
                Path::new(&entry.path),
            ) {
                return Ok(TerminalResolveOutput {
                    found: true,
                    root: Some(root),
                    relative_path: Some(rel),
                    matched_literal: entry.matched_literal,
                });
            }
        }

        // Next check whether the file lies inside this terminal's own Files root.
        if location.is_remote_machine {
            if let (Some(machine_id), Some(machine_name)) =
                (location.machine_id.clone(), location.machine_name.clone())
            {
                let machine = ConnectedRemoteMachine {
                    session: location.session.clone(),
                    machine_id: machine_id.clone(),
                    machine_name,
                };
                match resolve_remote_root(
                    &machine,
                    &location.cwd,
                    DEFAULT_REMOTE_EXEC_TIMEOUT_SECS,
                    cancel,
                )
                .await
                {
                    Ok((term_root, platform)) => {
                        if let Some(rel) = remote_posix_relative(
                            &term_root.root_path.to_string_lossy(),
                            &entry.path,
                        ) {
                            let mut reg =
                                self.registry.lock().expect("files registry lock poisoned");
                            let root = reg.register_root(
                                term_root,
                                true,
                                Some(machine_id),
                                Some(platform),
                            );
                            return Ok(TerminalResolveOutput {
                                found: true,
                                root: Some(root),
                                relative_path: Some(rel),
                                matched_literal: entry.matched_literal,
                            });
                        }
                    }
                    Err(err)
                        if err.code == DOMAIN_CODE_FILES_CANCELLED
                            || err.code == DOMAIN_CODE_FILES_TIMEOUT =>
                    {
                        return Err(err);
                    }
                    Err(_) => {}
                }
            }
        } else {
            match resolve_local_root(&location.cwd, FILES_TERMINAL_RESOLVE_DEADLINE, cancel).await {
                Ok(term_root) => {
                    if let Some(rel) =
                        to_posix_relative(&term_root.root_path, Path::new(&entry.path))
                    {
                        let mut reg = self.registry.lock().expect("files registry lock poisoned");
                        let root = reg.register_root(term_root, false, None, None);
                        return Ok(TerminalResolveOutput {
                            found: true,
                            root: Some(root),
                            relative_path: Some(rel),
                            matched_literal: entry.matched_literal,
                        });
                    }
                }
                Err(err)
                    if err.code == DOMAIN_CODE_FILES_CANCELLED
                        || err.code == DOMAIN_CODE_FILES_TIMEOUT =>
                {
                    return Err(err);
                }
                Err(_) => {}
            }
        }

        // Outside every Files root: issue a strictly single-file scoped handle.
        let (parent_dir, file_name) = split_parent_dir(&entry.path, location.is_remote_machine);
        let Ok(checked_name) = validate_relative_path(&file_name) else {
            return Ok(TerminalResolveOutput {
                found: false,
                root: None,
                relative_path: None,
                matched_literal: false,
            });
        };
        if checked_name.is_empty() {
            return Ok(TerminalResolveOutput {
                found: false,
                root: None,
                relative_path: None,
                matched_literal: false,
            });
        }
        let scoped_platform = if location.is_remote_machine {
            Some(
                if crate::files::remote_machine::is_windows_remote_path(&parent_dir) {
                    RemotePlatform::Windows
                } else {
                    RemotePlatform::Posix
                },
            )
        } else {
            None
        };
        let scoped_resolved = ResolvedLocalRoot {
            root_path: PathBuf::from(&parent_dir),
            name: parent_dir,
            kind: FilesRootKind::Directory,
            branch: None,
        };
        let mut reg = self.registry.lock().expect("files registry lock poisoned");
        let root = reg.register_scoped_file_root(
            scoped_resolved,
            location.is_remote_machine,
            location.machine_id,
            scoped_platform,
            checked_name.to_owned(),
        );
        Ok(TerminalResolveOutput {
            found: true,
            root: Some(root),
            relative_path: Some(checked_name.to_owned()),
            matched_literal: entry.matched_literal,
        })
    }

    pub async fn list_dir(
        &self,
        streams: &TerminalStreamManager,
        root_handle: &str,
        relative_path: &str,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<(String, LocalDirListResult), FilesError> {
        let checked = validate_relative_path(relative_path)
            .map_err(FilesError::invalid_path)?
            .to_owned();
        let managed = {
            let reg = self.registry.lock().expect("files registry lock poisoned");
            reg.roots_by_handle
                .get(root_handle)
                .cloned()
                .ok_or_else(|| FilesError::root_not_found("Unknown Files root handle."))?
        };
        if managed.scoped_file_path.is_some() {
            return Err(FilesError::outside_root(
                "Directory listing is not allowed for a single-file root.",
            ));
        }
        if managed.is_remote_machine {
            let machine =
                Self::require_connected_remote_machine(streams, managed.machine_id.as_deref())
                    .await?;
            let listed = list_remote_dir(
                &machine,
                &managed.resolved,
                &checked,
                DEFAULT_REMOTE_EXEC_TIMEOUT_SECS,
                cancel,
            )
            .await?;
            return Ok((checked, listed));
        }
        let listed =
            list_local_dir(&managed.resolved, &checked, FILES_DIR_LIST_DEADLINE, cancel).await?;
        Ok((checked, listed))
    }

    pub async fn prepare_read_file(
        &self,
        streams: &TerminalStreamManager,
        root_handle: &str,
        relative_path: &str,
        max_bytes: Option<u64>,
        purpose: FilesFileReadPurpose,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<LocalFileReadPrepared, FilesError> {
        let checked = validate_relative_path(relative_path).map_err(FilesError::invalid_path)?;
        if checked.is_empty() {
            return Err(FilesError::not_file("Path is a directory."));
        }
        if purpose == FilesFileReadPurpose::Prefetch
            && crate::files::paths::is_sensitive_file_path(checked)
        {
            return Err(FilesError::sensitive_prefetch_denied());
        }
        let managed = {
            let reg = self.registry.lock().expect("files registry lock poisoned");
            reg.roots_by_handle
                .get(root_handle)
                .cloned()
                .ok_or_else(|| FilesError::root_not_found("Unknown Files root handle."))?
        };
        if let Some(ref scoped) = managed.scoped_file_path
            && scoped != checked
        {
            return Err(FilesError::outside_root(
                "File path is outside the scoped file root.",
            ));
        }
        if managed.is_remote_machine {
            let machine =
                Self::require_connected_remote_machine(streams, managed.machine_id.as_deref())
                    .await?;
            let platform = managed.remote_platform.unwrap_or(RemotePlatform::Posix);
            return prepare_remote_file_read(
                &machine,
                RemoteFileReadRequest {
                    root: &managed.resolved,
                    platform,
                    root_handle,
                    revision: managed.info.revision,
                    relative_path: checked,
                    max_bytes,
                    purpose,
                    timeout_secs: DEFAULT_REMOTE_EXEC_TIMEOUT_SECS,
                },
                cancel,
            )
            .await;
        }
        prepare_local_file_read(
            &managed.resolved,
            root_handle,
            managed.info.revision,
            checked,
            max_bytes,
            purpose,
            cancel,
        )
        .await
    }
}

fn terminal_effective_cwd(term: &Terminal) -> Option<String> {
    if let Some(ref fg) = term.foreground
        && !fg.cwd.is_empty()
    {
        return Some(fg.cwd.clone());
    }
    if !term.cwd.is_empty() {
        return Some(term.cwd.clone());
    }
    None
}

fn collect_layout_file_paths(value: &Value, out: &mut Vec<String>) {
    let Some(spaces) = value.get("spaces").and_then(Value::as_array) else {
        return;
    };
    for space in spaces {
        let Some(tabs) = space.get("tabs").and_then(Value::as_array) else {
            continue;
        };
        for tab in tabs {
            if let Some(root) = tab.get("root") {
                collect_node_file_paths(root, out);
            }
        }
    }
}

fn collect_node_file_paths(node: &Value, out: &mut Vec<String>) {
    if let Some(path) = node
        .get("content")
        .and_then(|c| c.get("file"))
        .and_then(|f| f.get("path"))
        .and_then(Value::as_str)
        && !path.is_empty()
    {
        out.push(path.to_owned());
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            collect_node_file_paths(child, out);
        }
    }
}

fn collect_space_terminals(space: &Value, out: &mut Vec<String>) {
    let Some(tabs) = space.get("tabs").and_then(Value::as_array) else {
        return;
    };
    for tab in tabs {
        if let Some(root) = tab.get("root") {
            collect_node_terminals(root, out);
        }
    }
}

fn collect_node_terminals(node: &Value, out: &mut Vec<String>) {
    if let Some(addr) = node
        .get("content")
        .and_then(|c| c.get("terminal"))
        .and_then(Value::as_str)
        && !addr.is_empty()
    {
        out.push(addr.to_owned());
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            collect_node_terminals(child, out);
        }
    }
}
