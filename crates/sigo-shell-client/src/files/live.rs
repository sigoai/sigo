//! One shared `Watch` per live root, and the refreshes its events ask for.
//!
//! A root is live while the rail or an open file uses it. Its task follows the `Watch` stream,
//! re-reads what changed, and subscribes again after the connection was lost. Every read tells the
//! current state by itself, so an event only names what to read again.

use sigo_environment_client::{
    FilesWatchChangesEvent, FilesWatchChangesStreamPort, FilesWatchEvent, FilesWatchEventKindInfo,
};
use tokio::sync::Notify;

use super::{
    Arc, BTreeMap, BTreeSet, Backoff, CancellationToken, Duration, EnvironmentClientError,
    FileFreshness, FileViewId, FilesProjection, FilesRootInfo, FilesState, FilesTarget, RailPhase,
    ShellFilesPort, codes, files_error_message, has_code, is_missing, is_offline, is_transient,
};

pub(super) type LiveRootId = u64;

/// Host accepts this many open files per session and root.
const MAX_REPORTED_FILES: usize = 32;
/// Pause after a refresh, so a burst of writes costs a few reads instead of one per event.
const REFRESH_PAUSE: Duration = Duration::from_millis(100);
/// Pause before the next try when a refresh could not be answered.
const RETRY_PAUSE: Duration = Duration::from_secs(2);
const CLEANUP_LIMIT: Duration = Duration::from_secs(1);

pub(super) struct LiveRoot {
    target: FilesTarget,
    handle: String,
    cancel: CancellationToken,
    /// Wakes the refresh loop after work was added or the open files changed.
    wake: Arc<Notify>,
    online: bool,
    stale_dirs: BTreeSet<String>,
    /// Agent names by the path they are writing now.
    pub(super) live_agents: BTreeMap<String, String>,
}

/// What one pass of the refresh loop has to do.
struct Refresh {
    open_paths: Vec<String>,
    dirs: BTreeSet<String>,
    files: Vec<FileViewId>,
}

impl FilesState {
    fn root_files(
        &mut self,
        id: LiveRootId,
    ) -> impl Iterator<Item = (&FileViewId, &mut super::OpenFile)> {
        self.files
            .iter_mut()
            .filter(move |(_, file)| file.live == Some(id))
    }

    fn dir_is_shown(&self, path: &str) -> bool {
        path.is_empty() || self.dir_cache.contains_key(path) || self.loading_dirs.contains_key(path)
    }

    /// Asks for the listings a changed entry of `parent` can alter: its own, and that of the
    /// closest listed folder above, whose row may fold `parent` into one line.
    fn mark_parent_stale(&mut self, id: LiveRootId, parent: &str) {
        let mut stale = Vec::new();
        if self.dir_is_shown(parent) {
            stale.push(parent.to_owned());
        }
        let mut above = parent;
        while !above.is_empty() {
            above = above.rsplit_once('/').map_or("", |(dir, _)| dir);
            if self.dir_is_shown(above) {
                stale.push(above.to_owned());
                break;
            }
        }
        if let Some(root) = self.roots.get_mut(&id) {
            root.stale_dirs.extend(stale);
        }
    }

    /// Whether a write to `path` can add a row: its folder is listed without it, or its folder
    /// is folded into a row that has to be split.
    fn is_new_entry(&self, parent: &str, path: &str) -> bool {
        if let Some(cached) = self.dir_cache.get(parent) {
            return cached.entries.iter().all(|entry| entry.path != path);
        }
        if self.dir_is_shown(parent) {
            // Its first listing is on the way and may have missed the file.
            return true;
        }
        let below = format!("{parent}/");
        self.dir_cache
            .values()
            .flat_map(|cached| &cached.entries)
            .any(|entry| entry.path.starts_with(&below))
    }

    fn mark_all_dirs_stale(&mut self, id: LiveRootId) {
        if self.rail_root != Some(id) {
            return;
        }
        let dirs: Vec<String> = self.dir_cache.keys().cloned().collect();
        if let Some(root) = self.roots.get_mut(&id) {
            root.stale_dirs.extend(dirs);
            root.stale_dirs.insert(String::new());
        }
    }

    fn forget_dir(&mut self, path: &str) {
        let below = format!("{path}/");
        let kept = |dir: &String| dir != path && !dir.starts_with(&below);
        self.dir_cache.retain(|dir, _| kept(dir));
        self.expanded_dirs.retain(kept);
    }

    /// Ends the root's `Watch` when neither the rail nor an open file uses it any more.
    pub(super) fn release_root(&mut self, id: LiveRootId) {
        if self.rail_root == Some(id) || self.files.values().any(|file| file.live == Some(id)) {
            self.wake_root(id);
            return;
        }
        if let Some(root) = self.roots.remove(&id) {
            root.cancel.cancel();
        }
    }

    pub(super) fn wake_root(&self, id: LiveRootId) {
        if let Some(root) = self.roots.get(&id) {
            root.wake.notify_one();
        }
    }

    pub(super) fn leave_rail_root(&mut self) {
        if let Some(id) = self.rail_root.take() {
            self.release_root(id);
        }
    }

    fn take_refresh(&mut self, id: LiveRootId) -> Option<Refresh> {
        let dirs = std::mem::take(&mut self.roots.get_mut(&id)?.stale_dirs);
        let mut files = Vec::new();
        let mut open_paths = BTreeSet::new();
        for (file_id, file) in self.root_files(id) {
            open_paths.insert(file.slice.path.clone());
            if std::mem::take(&mut file.stale) {
                files.push(*file_id);
            }
        }
        Some(Refresh {
            open_paths: open_paths.into_iter().take(MAX_REPORTED_FILES).collect(),
            dirs,
            files,
        })
    }
}

impl FilesProjection {
    /// The live root of `handle`, started now when nothing uses it yet.
    pub(super) fn live_root(
        self: &Arc<Self>,
        state: &mut FilesState,
        target: &FilesTarget,
        handle: &str,
    ) -> LiveRootId {
        let existing = state
            .roots
            .iter()
            .find(|(_, root)| root.target == *target && root.handle == handle);
        if let Some((id, root)) = existing {
            root.wake.notify_one();
            return *id;
        }
        let id = self.next_id();
        let cancel = self.shutdown.child_token();
        let wake = Arc::new(Notify::new());
        state.roots.insert(
            id,
            LiveRoot {
                target: target.clone(),
                handle: handle.to_owned(),
                cancel: cancel.clone(),
                wake: Arc::clone(&wake),
                online: false,
                stale_dirs: BTreeSet::new(),
                live_agents: BTreeMap::new(),
            },
        );
        self.connector
            .spawn(Box::pin(Arc::clone(self).run_live_root(
                id,
                target.clone(),
                handle.to_owned(),
                cancel,
                wake,
            )));
        id
    }

    pub(super) fn join_rail_root(
        self: &Arc<Self>,
        state: &mut FilesState,
        target: &FilesTarget,
        root: &FilesRootInfo,
    ) {
        let id = self.live_root(state, target, &root.handle);
        let previous = state.rail_root.replace(id);
        if let Some(previous) = previous.filter(|previous| *previous != id) {
            state.release_root(previous);
        }
        // A root that is not online yet refreshes everything once it is.
        if state.roots.get(&id).is_some_and(|root| root.online) {
            state.mark_all_dirs_stale(id);
        }
    }

    async fn run_live_root(
        self: Arc<Self>,
        id: LiveRootId,
        target: FilesTarget,
        handle: String,
        cancel: CancellationToken,
        wake: Arc<Notify>,
    ) {
        let mut backoff = Backoff::new();
        while !cancel.is_cancelled() {
            let followed = self
                .follow_root(id, &target, &handle, &cancel, &wake, &mut backoff)
                .await;
            match followed {
                Err(err) if has_code(&err, &[codes::ROOT_NOT_FOUND]) => {
                    self.relocate(id);
                    return;
                }
                Err(err) if !is_offline(&err) => {}
                _ => self.mark_offline(id),
            }
            tokio::select! {
                biased;
                () = cancel.cancelled() => {}
                () = backoff.pause() => {}
            }
        }
    }

    /// Follows one `Watch` stream until it ends, fails or is cancelled.
    async fn follow_root(
        self: &Arc<Self>,
        id: LiveRootId,
        target: &FilesTarget,
        handle: &str,
        cancel: &CancellationToken,
        wake: &Notify,
        backoff: &mut Backoff,
    ) -> Result<(), EnvironmentClientError> {
        let op_id = self.next_operation_id("watch")?;
        let subscribe = async {
            let connection = self.connector.connect(target).await?;
            let stream = connection
                .port
                .watch_files(handle, &op_id, &self.session_id)
                .await?;
            Ok::<_, EnvironmentClientError>((connection.port, stream))
        };
        let (port, mut stream) = tokio::select! {
            biased;
            () = cancel.cancelled() => return Ok(()),
            subscribed = subscribe => subscribed?,
        };

        let mut reported = Vec::new();
        let followed = {
            let events = async {
                while let Some(event) = stream.recv().await? {
                    if matches!(event, FilesWatchEvent::Ready { .. }) {
                        *backoff = Backoff::new();
                        self.mark_online(id);
                    } else {
                        self.apply_watch_event(id, event);
                    }
                }
                Ok(())
            };
            tokio::select! {
                biased;
                () = cancel.cancelled() => Ok(()),
                followed = events => followed,
                () = self.refresh_root(id, port.as_ref(), handle, wake, &mut reported) => Ok(()),
            }
        };
        stream.cancel();
        if cancel.is_cancelled() && !reported.is_empty() && !self.is_live(target, handle) {
            // Host keeps polling the files of a remote machine until it hears they are closed.
            let clear = port.set_open_files(&self.session_id, handle, &[]);
            let _ = tokio::time::timeout(CLEANUP_LIMIT, clear).await;
        }
        followed
    }

    fn is_live(self: &Arc<Self>, target: &FilesTarget, handle: &str) -> bool {
        let target = target.clone();
        let handle = handle.to_owned();
        self.transition(move |_, guard| {
            guard
                .roots
                .values()
                .any(|root| root.target == target && root.handle == handle)
        })
    }

    /// Reads what became stale, one request at a time, until the caller drops it.
    async fn refresh_root(
        self: &Arc<Self>,
        id: LiveRootId,
        port: &dyn ShellFilesPort,
        handle: &str,
        wake: &Notify,
        reported: &mut Vec<String>,
    ) {
        loop {
            wake.notified().await;
            if !self.root_is_online(id) {
                continue;
            }
            let Some(work) = self.transition(move |_, state| state.take_refresh(id)) else {
                continue;
            };
            let mut unanswered = false;
            if work.open_paths != *reported {
                match port
                    .set_open_files(&self.session_id, handle, &work.open_paths)
                    .await
                {
                    Ok(()) => *reported = work.open_paths,
                    Err(err) => unanswered = is_transient(&err),
                }
            }
            for dir in &work.dirs {
                unanswered |= !self.refresh_dir(id, port, handle, dir).await;
            }
            for file in &work.files {
                unanswered |= !self.read_view(*file, port).await;
            }
            if unanswered {
                tokio::select! {
                    () = wake.notified() => {}
                    () = tokio::time::sleep(RETRY_PAUSE) => {}
                }
                wake.notify_one();
            } else if !work.dirs.is_empty() || !work.files.is_empty() {
                tokio::time::sleep(REFRESH_PAUSE).await;
            }
        }
    }

    fn root_is_online(self: &Arc<Self>, id: LiveRootId) -> bool {
        self.transition(move |_, guard| guard.roots.get(&id).is_some_and(|root| root.online))
    }

    /// Lists a folder of the tree again. Returns `false` when the computer did not
    /// answer; the folder is then still stale.
    async fn refresh_dir(
        self: &Arc<Self>,
        id: LiveRootId,
        port: &dyn ShellFilesPort,
        handle: &str,
        path: &str,
    ) -> bool {
        let ticket = self.next_id();
        let listed = match self.next_operation_id("list-dir") {
            Ok(op_id) => port.list_dir(handle, path, &op_id).await,
            Err(err) => Err(err),
        };

        let path = path.to_owned();
        self.transition(move |this, guard| {
            if guard.rail_root != Some(id) || !guard.dir_is_shown(&path) {
                return true;
            }
            match listed {
                Ok(dir) => guard.store_dir(&path, ticket, dir.entries),
                Err(err) if is_missing(&err) && !path.is_empty() => guard.forget_dir(&path),
                Err(err) if is_transient(&err) => {
                    if let Some(root) = guard.roots.get_mut(&id) {
                        root.stale_dirs.insert(path);
                    }
                    return false;
                }
                Err(err) => guard.error = Some(files_error_message(&err)),
            }
            this.publish_rail(guard);
            true
        })
    }

    /// The subscription is in place: everything shown may have changed before it was.
    fn mark_online(self: &Arc<Self>, id: LiveRootId) {
        self.transition(move |this, guard| {
            guard.mark_all_dirs_stale(id);
            for (_, file) in guard.root_files(id) {
                file.stale = true;
            }
            if guard.rail_root == Some(id) {
                guard.phase = RailPhase::Online;
                guard.as_of = None;
                // Everything is read again, so an error from before says nothing about now.
                guard.error = None;
            }
            if let Some(root) = guard.roots.get_mut(&id) {
                root.online = true;
                root.wake.notify_one();
            }
            this.publish_rail(guard);
        });
    }

    /// Keeps everything shown and says that it may be out of date.
    fn mark_offline(self: &Arc<Self>, id: LiveRootId) {
        self.transition(move |this, guard| {
            let Some(root) = guard.roots.get_mut(&id) else {
                return;
            };
            root.online = false;
            root.live_agents.clear();
            for (_, file) in guard.root_files(id) {
                file.set_live_agent(None);
                if file.slice.has_content() {
                    file.slice.freshness = FileFreshness::Offline;
                }
                file.publish();
            }
            if guard.rail_root == Some(id) {
                this.retire_tree(guard);
                guard.phase = RailPhase::Offline;
            }
            this.publish_rail(guard);
            this.tree_changed.notify_one();
        });
    }

    /// Host forgot the handle, for example because it restarted. Every user opens its folder or
    /// file again and joins the root that answers.
    fn relocate(self: &Arc<Self>, id: LiveRootId) {
        self.transition(move |this, guard| {
            guard.roots.remove(&id);
            let files: Vec<FileViewId> =
                guard.root_files(id).map(|(file_id, _)| *file_id).collect();
            for file in files {
                this.relocate_view(guard, file);
            }
            if guard.rail_root == Some(id) {
                guard.rail_root = None;
                this.start_rail(guard);
            }
        });
    }

    fn apply_watch_event(self: &Arc<Self>, id: LiveRootId, event: FilesWatchEvent) {
        let FilesWatchEvent::Event {
            files,
            git_meta_changed,
            branch,
            overflow,
            agent_writes,
            ..
        } = event
        else {
            return;
        };

        self.transition(move |this, guard| {
            let is_rail_root = guard.rail_root == Some(id);
            if is_rail_root
                && let Some(branch) = branch
                && let Some(root) = guard.root.as_mut()
            {
                root.branch = branch;
            }
            if let Some(writes) = agent_writes
                && let Some(root) = guard.roots.get_mut(&id)
            {
                root.live_agents = writes
                    .into_iter()
                    .map(|write| {
                        let name = write.agent_name.unwrap_or_else(|| String::from("agent"));
                        (write.path, name)
                    })
                    .collect();
                let agents = root.live_agents.clone();
                for (_, file) in guard.root_files(id) {
                    file.set_live_agent(agents.get(&file.slice.path).cloned());
                    file.publish();
                }
            }
            for (_, file) in guard.root_files(id) {
                // A commit or checkout changes the diff of files that stay the same on disk, and a
                // renamed or deleted folder is reported without the files in it.
                file.stale |= overflow
                    || git_meta_changed
                    || files.iter().any(|change| {
                        file.slice
                            .path
                            .strip_prefix(change.path.as_str())
                            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
                    });
            }
            if overflow {
                guard.mark_all_dirs_stale(id);
            } else if is_rail_root {
                for change in &files {
                    let parent = change.path.rsplit_once('/').map_or("", |(dir, _)| dir);
                    // The kind alone is not enough: macOS reports a new file as an update when it is
                    // written right after it is created.
                    if change.kind != FilesWatchEventKindInfo::Update
                        || guard.is_new_entry(parent, &change.path)
                    {
                        guard.mark_parent_stale(id, parent);
                    }
                }
            }
            guard.wake_root(id);
            this.publish_rail(guard);
        });
    }

    /// Follows `WatchChanges` of the rail's root until the rail closes or the root is gone.
    pub(super) async fn follow_changes(self: &Arc<Self>, cancel: &CancellationToken) {
        let mut backoff = Backoff::new();
        loop {
            let followed = self.follow_changes_once(cancel, &mut backoff).await;
            // A lost root restarts the whole rail; a single-file root has no changes.
            if followed
                .is_err_and(|err| has_code(&err, &[codes::ROOT_NOT_FOUND, codes::OUTSIDE_ROOT]))
            {
                return;
            }
            backoff.pause().await;
        }
    }

    async fn follow_changes_once(
        self: &Arc<Self>,
        cancel: &CancellationToken,
        backoff: &mut Backoff,
    ) -> Result<(), EnvironmentClientError> {
        let (connection, handle) = self.rail_connection().await?;
        let op_id = self.next_operation_id("watch-changes")?;
        let stream = connection
            .port
            .watch_changes(&handle, &op_id, &self.session_id)
            .await?;
        let mut stream = CancelOnDrop(stream);
        while let Some(event) = stream.0.recv().await? {
            *backoff = Backoff::new();
            if let FilesWatchChangesEvent::Snapshot { snapshot, .. } = event {
                let cancel = cancel.clone();
                self.transition(move |this, guard| {
                    if !cancel.is_cancelled() {
                        guard.changes = Some(snapshot);
                        this.publish_rail(guard);
                    }
                });
            }
        }
        Ok(())
    }
}

/// The rail drops its work when it closes, so the stream has to end with it.
struct CancelOnDrop(Box<dyn FilesWatchChangesStreamPort>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.cancel();
    }
}
