//! Shared Files manager: opaque root handles, cancellations, watchers, search, changes, and
//! agent-write tracking.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::id::{FilesOperationId, FilesSession, RootHandle};
use crate::model::{ChangesSnapshot, ReadPurpose, RootInfo, SearchChunk};
use herdr_client::session::CoreSession;
use herdr_client::types::Terminal;
use serde_json::Value;
use sigo_types::id::{CoreId, EnvironmentId, TerminalId};
use sigo_types::sync::MutexExt;
use tokio::sync::watch as sync_watch;
use tokio_util::task::TaskTracker;

use crate::agent_write::{AgentWriteSubscription, FilesAgentWriteTracker};
use crate::config::{AgentActivityPort, Config, TerminalRootPort};
use crate::diff::{FILES_DIFF_DEADLINE, LocalFileDiffResult, compute_local_file_diff};
use crate::error::FilesError;
use crate::git_changes::{ChangesSubscription, FilesChangesTracker};
use crate::local_source::{
    LocalDirListResult, LocalFileReadPrepared, ResolvedLocalRoot, list_local_dir,
    prepare_local_file_read,
};
use crate::paths::validate_relative_path;
use crate::remote_machine::{
    ConnectedRemoteMachine, DEFAULT_REMOTE_EXEC_TIMEOUT_SECS, RemoteFileDiffRequest,
    RemoteFileReadRequest, RemotePlatform, compute_remote_file_diff, list_remote_dir,
    prepare_remote_file_read,
};
use crate::remote_poller::{RemoteChangesSubscription, RemoteFilesPoller, RemoteWatchSubscription};
pub use crate::roots::ManagedFilesRoot;
use crate::roots::RootRegistry;
use crate::search::{FILES_SEARCH_DEADLINE, FilesPathIndex};
use crate::watch::{LocalFilesWatcher, LocalWatchSubscription, WatchNotification};

pub(crate) const FILES_CHANNEL_VERSION: u32 = 1;
pub(crate) const FILES_MAX_FRAME_BYTES: u32 = 1024 * 1024;
pub(crate) const FILES_MAX_CONCURRENT_OPS: u32 = 8;
pub(crate) const FILES_ROOT_OPEN_DEADLINE: Duration = Duration::from_secs(5);
pub(crate) const FILES_DIR_LIST_DEADLINE: Duration = Duration::from_secs(5);
pub(crate) const FILES_FILE_READ_DEADLINE: Duration = Duration::from_secs(5);
pub(crate) const FILES_TERMINAL_RESOLVE_DEADLINE: Duration = Duration::from_secs(5);

mod manager_root_open;

pub(crate) const FILES_MAX_OPEN_WATCHED_FILES: usize = 32;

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
    pub async fn recv(&mut self) -> Option<ChangesSnapshot> {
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
    environment_id: EnvironmentId,
    terminal_root: Arc<dyn TerminalRootPort>,
    tasks: TaskTracker,
    registry: Arc<Mutex<RootRegistry>>,
    operations: Arc<Mutex<HashMap<FilesOperationId, sync_watch::Sender<bool>>>>,
    watcher: LocalFilesWatcher,
    path_index: FilesPathIndex,
    changes: FilesChangesTracker,
    agent_writes: FilesAgentWriteTracker,
    remote_poller: RemoteFilesPoller,
}

/// RAII guard that ends an operation: it removes the cancellation handle and stops blocking scans that
/// still poll the flag, which matters when the RPC deadline drops the handler.
pub struct OperationGuard {
    cancel: sync_watch::Sender<bool>,
    key: Option<FilesOperationId>,
    operations: Arc<Mutex<HashMap<FilesOperationId, sync_watch::Sender<bool>>>>,
}

impl Drop for OperationGuard {
    fn drop(&mut self) {
        self.cancel.send_replace(true);
        if let Some(key) = self.key.take() {
            let mut operations = self.operations.lock_unpoisoned();
            if operations
                .get(&key)
                .is_some_and(|tx| tx.same_channel(&self.cancel))
            {
                operations.remove(&key);
            }
        }
    }
}

enum CoreLookup {
    Local(CoreSession),
    Remote {
        session: CoreSession,
        machine_id: CoreId,
        machine_name: String,
        connected: bool,
    },
}

struct TerminalLocation {
    cwd: String,
    is_remote_machine: bool,
    machine_id: Option<CoreId>,
    machine_name: Option<String>,
    session: CoreSession,
    connected: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FilePaneAuth {
    Layout,
    TerminalRoot,
    /// A file that was sent into a terminal, such as an image of a Chat message.
    Sent,
}

#[derive(Debug, Clone)]
pub struct TerminalResolveOutput {
    pub found: bool,
    pub root: Option<RootInfo>,
    pub relative_path: Option<String>,
    pub matched_literal: bool,
}

impl FilesManager {
    pub fn new(
        config: Config,
        terminal_root: Arc<dyn TerminalRootPort>,
        agent_activity: Arc<dyn AgentActivityPort>,
    ) -> Self {
        Self::with_watcher_backend(
            config,
            terminal_root,
            agent_activity,
            sigo_platform::fs_watch::SystemFsWatcher,
        )
    }

    pub fn with_watcher_backend(
        config: Config,
        terminal_root: Arc<dyn TerminalRootPort>,
        agent_activity: Arc<dyn AgentActivityPort>,
        backend: impl sigo_platform::fs_watch::FsWatcherBackend + 'static,
    ) -> Self {
        let tasks = config.tasks.clone();
        let watcher = LocalFilesWatcher::with_backend(backend, tasks.clone());
        let path_index = FilesPathIndex::new(watcher.clone(), tasks.clone());
        let changes = FilesChangesTracker::new(watcher.clone(), tasks.clone());
        let agent_writes =
            FilesAgentWriteTracker::new(&watcher, agent_activity, config.clock, tasks.clone());
        let remote_poller = RemoteFilesPoller::new(
            crate::remote_poller::FILES_REMOTE_POLL_INTERVAL,
            Arc::clone(&terminal_root),
            tasks.clone(),
        );
        Self {
            environment_id: config.environment_id,
            terminal_root,
            tasks,
            registry: Arc::new(Mutex::new(RootRegistry::default())),
            operations: Arc::new(Mutex::new(HashMap::new())),
            watcher,
            path_index,
            changes,
            agent_writes,
            remote_poller,
        }
    }

    pub fn environment_id(&self) -> &EnvironmentId {
        &self.environment_id
    }

    pub fn path_index(&self) -> &FilesPathIndex {
        &self.path_index
    }

    pub fn remote_poller(&self) -> &RemoteFilesPoller {
        &self.remote_poller
    }

    pub fn get_root(&self, root_handle: &RootHandle) -> Option<ManagedFilesRoot> {
        self.registry
            .lock_unpoisoned()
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

    async fn require_connected_remote_machine(
        &self,
        machine_id: Option<&CoreId>,
    ) -> Result<ConnectedRemoteMachine, FilesError> {
        let Some(id) = machine_id else {
            return Err(FilesError::unavailable("Remote machine is disconnected."));
        };
        match self.find_core(id).await {
            Some(CoreLookup::Remote {
                session,
                machine_name,
                connected: true,
                ..
            }) => Ok(ConnectedRemoteMachine {
                session,
                machine_name,
            }),
            _ => Err(FilesError::unavailable("Remote machine is disconnected.")),
        }
    }

    pub async fn watch_root(
        &self,
        root_handle: &RootHandle,
        session_id: FilesSession,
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
            let sub = self.remote_poller.watch(session_id, &managed);
            return Ok((managed, WatchSubscription::Remote(sub), None));
        }
        let watch_sub = self
            .watcher
            .watch(root_handle.clone(), &managed.resolved, cancel)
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
        root_handle: &RootHandle,
        session_id: FilesSession,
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
            let sub = self.remote_poller.observe_changes(session_id, &managed);
            return Ok((managed, UnifiedChangesSubscription::Remote(sub)));
        }
        let sub = self
            .changes
            .observe(root_handle.clone(), managed.resolved.clone());
        Ok((managed, UnifiedChangesSubscription::Local(sub)))
    }

    pub async fn read_diff(
        &self,
        root_handle: &RootHandle,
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
            let machine = self
                .require_connected_remote_machine(managed.machine_id.as_ref())
                .await?;
            let platform = managed.remote_platform.unwrap_or(RemotePlatform::Posix);
            return compute_remote_file_diff(
                &machine,
                RemoteFileDiffRequest {
                    root: &managed.resolved,
                    platform,
                    root_handle,
                    revision: managed.revision,
                    relative_path: checked,
                    timeout_secs: DEFAULT_REMOTE_EXEC_TIMEOUT_SECS,
                },
                cancel,
            )
            .await;
        }
        compute_local_file_diff(
            self.watcher.scans(),
            &managed.resolved,
            root_handle,
            managed.revision,
            checked,
            FILES_DIFF_DEADLINE,
            cancel,
        )
        .await
    }

    pub async fn search(
        &self,
        root_handle: &RootHandle,
        query: &str,
        limit: Option<u32>,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<Vec<SearchChunk>, FilesError> {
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

    pub fn set_visibility(&self, session_id: &FilesSession, visible: bool) {
        self.remote_poller.set_visibility(session_id, visible);
    }

    pub fn is_session_visible(&self, session_id: &FilesSession) -> bool {
        self.remote_poller.is_session_visible(session_id)
    }

    pub fn set_open_files(
        &self,
        session_id: &FilesSession,
        root_handle: &RootHandle,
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

    pub fn detach_session(&self, session_id: &FilesSession) {
        self.remote_poller.detach_session(session_id);
    }

    /// Registers an optional client-chosen `operation_id` so `CancelOperation` can abort it.
    pub fn register_operation(
        &self,
        operation_id: Option<FilesOperationId>,
    ) -> (
        sync_watch::Sender<bool>,
        sync_watch::Receiver<bool>,
        OperationGuard,
    ) {
        let (tx, rx) = sync_watch::channel(false);
        if let Some(key) = &operation_id {
            self.operations
                .lock_unpoisoned()
                .insert(key.clone(), tx.clone());
        }
        (
            tx.clone(),
            rx,
            OperationGuard {
                cancel: tx,
                key: operation_id,
                operations: Arc::clone(&self.operations),
            },
        )
    }

    /// Signals cancellation for an in-flight `operation_id`; returns `true` if found.
    pub fn cancel_operation(&self, operation_id: &FilesOperationId) -> bool {
        let tx = self.operations.lock_unpoisoned().remove(operation_id);
        if let Some(tx) = tx {
            let _ = tx.send(true);
            true
        } else {
            false
        }
    }

    /// Registers a local directory directly (used by unit/integration tests without a live core).
    pub fn register_resolved_local_root(&self, resolved: ResolvedLocalRoot) -> RootInfo {
        let mut reg = self.registry.lock_unpoisoned();
        reg.register_root(resolved, false, None, None)
    }

    pub async fn list_dir(
        &self,
        root_handle: &RootHandle,
        relative_path: &str,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<(String, LocalDirListResult), FilesError> {
        let checked = validate_relative_path(relative_path)
            .map_err(FilesError::invalid_path)?
            .to_owned();
        let managed = {
            let reg = self.registry.lock_unpoisoned();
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
            let machine = self
                .require_connected_remote_machine(managed.machine_id.as_ref())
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
        let listed = list_local_dir(
            self.watcher.scans(),
            &managed.resolved,
            &checked,
            FILES_DIR_LIST_DEADLINE,
            cancel,
        )
        .await?;
        Ok((checked, listed))
    }

    pub async fn prepare_read_file(
        &self,
        root_handle: &RootHandle,
        relative_path: &str,
        max_bytes: Option<u64>,
        purpose: ReadPurpose,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<LocalFileReadPrepared, FilesError> {
        let checked = validate_relative_path(relative_path).map_err(FilesError::invalid_path)?;
        if checked.is_empty() {
            return Err(FilesError::not_file("Path is a directory."));
        }
        if purpose == ReadPurpose::Prefetch && crate::paths::is_sensitive_file_path(checked) {
            return Err(FilesError::sensitive_prefetch_denied());
        }
        let managed = {
            let reg = self.registry.lock_unpoisoned();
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
            let machine = self
                .require_connected_remote_machine(managed.machine_id.as_ref())
                .await?;
            let platform = managed.remote_platform.unwrap_or(RemotePlatform::Posix);
            return prepare_remote_file_read(
                &machine,
                RemoteFileReadRequest {
                    root: &managed.resolved,
                    platform,
                    root_handle,
                    revision: managed.revision,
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
            self.watcher.scans(),
            &managed.resolved,
            root_handle,
            managed.revision,
            checked,
            max_bytes,
            purpose,
            &self.tasks,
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

fn collect_space_terminals(space: &Value, out: &mut Vec<TerminalId>) {
    let Some(tabs) = space.get("tabs").and_then(Value::as_array) else {
        return;
    };
    for tab in tabs {
        if let Some(root) = tab.get("root") {
            collect_node_terminals(root, out);
        }
    }
}

fn collect_node_terminals(node: &Value, out: &mut Vec<TerminalId>) {
    if let Some(addr) = node
        .get("content")
        .and_then(|c| c.get("terminal"))
        .and_then(Value::as_str)
        && let Ok(id) = addr.parse()
    {
        out.push(id);
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            collect_node_terminals(child, out);
        }
    }
}
