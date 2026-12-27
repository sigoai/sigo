//! The last known tree of the rail, kept on this device for when the computer is away
//! (`ADR-0039`, `SIGO-1224`).
//!
//! `live` folders are captured while they change, and shown again with their age. File contents
//! never get here: they stay in memory.

use sigo_types::BoxFuture;
use sigo_types::id::{CoreId, EnvironmentId, SpaceId};
use sigo_types::time::UnixMs;

use super::{
    Arc, BTreeMap, BTreeSet, CachedDir, CancellationToken, Deserialize, Duration,
    FilesChangesSnapshotInfo, FilesDirEntryInfo, FilesProjection, FilesRootInfo, FilesState,
    FilesTarget, RailPhase, Serialize,
};

/// The most rows, folders' entries and changed files together, that one snapshot holds.
pub const FILES_SNAPSHOT_MAX_ROWS: usize = 20_000;

/// Collects a burst of changes into one write.
const SAVE_PAUSE: Duration = Duration::from_secs(2);
/// An unchanged live tree is written again this often, so its age stays close to the truth.
const RESAVE: Duration = Duration::from_mins(5);
/// How often the age of an offline tree is worded again.
const AGE_TICK: Duration = Duration::from_secs(30);

/// Version of the serialized form of [`FilesTreeSnapshot`]: raise it with every change of that
/// form. A device deletes a snapshot of another version.
pub const FILES_SNAPSHOT_VERSION: u32 = 1;

/// Structure, Git marks and expansion of one Files root. Persisted, see [`FILES_SNAPSHOT_VERSION`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FilesTreeSnapshot {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub computer_name: String,
    pub is_local: bool,
    /// Without its handle, which ends with the Host process.
    pub root: FilesRootInfo,
    /// Spaces that showed this root, each with when it last did, in Unix milliseconds.
    pub spaces: BTreeMap<SpaceId, i64>,
    /// When the computer last confirmed the tree, in Unix milliseconds.
    pub saved_at_ms: i64,
    /// Loaded folders, the closest to the root first.
    pub dirs: Vec<FilesDirSnapshot>,
    pub expanded: Vec<String>,
    pub changes: Option<FilesChangesSnapshotInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FilesDirSnapshot {
    pub path: String,
    pub entries: Vec<FilesDirEntryInfo>,
}

impl FilesTreeSnapshot {
    #[must_use]
    pub fn row_count(&self) -> usize {
        let changes = self.changes.as_ref().map_or(0, |info| info.entries.len());
        let listed: usize = self.dirs.iter().map(|dir| dir.entries.len()).sum();
        listed + changes
    }

    /// The Space that showed this root last.
    #[must_use]
    pub fn last_space(&self) -> Option<(&SpaceId, i64)> {
        let last = self.spaces.iter().max_by_key(|(_, shown_at)| **shown_at)?;
        Some((last.0, *last.1))
    }

    fn shows_the_same_as(&self, other: &Self) -> bool {
        self.root == other.root
            && self.dirs == other.dirs
            && self.expanded == other.expanded
            && self.changes == other.changes
            && self.computer_name == other.computer_name
    }
}

/// Which snapshot to show. Without a target nothing is known but what the rail showed last.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FilesSnapshotQuery {
    pub target: Option<FilesTarget>,
    pub space_id: Option<SpaceId>,
}

impl FilesSnapshotQuery {
    /// When the wanted Space showed the root of `snapshot`, or `None` if it is not wanted.
    #[must_use]
    pub fn rank(&self, snapshot: &FilesTreeSnapshot) -> Option<i64> {
        let same_target = self.target.as_ref().is_none_or(|target| {
            target.environment_id() == &snapshot.environment_id
                && target.core_id() == &snapshot.core_id
        });
        if !same_target {
            return None;
        }
        match &self.space_id {
            Some(space_id) => snapshot.spaces.get(space_id).copied(),
            None => snapshot.last_space().map(|(_, shown_at)| shown_at),
        }
    }
}

/// Consumer-owned port of the snapshots on this device. `scope` names the account they belong to;
/// one scope never sees another's. A snapshot that cannot be stored or read is only a missing one,
/// so nothing here fails.
pub trait FilesSnapshotCache: Send + Sync {
    /// Keeps `snapshot` in place of the last one of its root, and only the most recently used.
    fn save<'a>(&'a self, scope: &'a str, snapshot: FilesTreeSnapshot) -> BoxFuture<'a, ()>;

    /// The best ranked snapshot, which now counts as used.
    fn load<'a>(
        &'a self,
        scope: &'a str,
        query: &'a FilesSnapshotQuery,
    ) -> BoxFuture<'a, Option<FilesTreeSnapshot>>;

    /// Deletes the snapshots of every other scope.
    fn retain_scope<'a>(&'a self, scope: &'a str) -> BoxFuture<'a, ()>;

    /// Deletes the snapshots of every Computer that is not in `environment_ids`.
    fn retain_environments(&self, environment_ids: BTreeSet<EnvironmentId>) -> BoxFuture<'_, ()>;

    /// Deletes the snapshots of one Computer and the Remote machines reached through it.
    fn forget_environment<'a>(&'a self, environment_id: &'a EnvironmentId) -> BoxFuture<'a, ()>;
}

fn depth(path: &str) -> usize {
    if path.is_empty() {
        return 0;
    }
    path.matches('/').count() + 1
}

/// Words an age for the offline notice (`DeskFiles` `files=offline`).
fn age_label(age: Duration) -> String {
    let minutes = age.as_secs() / 60;
    let (count, unit) = match minutes {
        0 => return String::from("less than a minute ago"),
        1..60 => (minutes, "minute"),
        60..1_440 => (minutes / 60, "hour"),
        _ => (minutes / 1_440, "day"),
    };
    let plural = if count == 1 { "" } else { "s" };
    format!("{count} {unit}{plural} ago")
}

impl FilesState {
    fn has_tree(&self) -> bool {
        self.dir_cache.contains_key("")
    }

    fn tree_is_live(&self) -> bool {
        self.phase == RailPhase::Online && self.has_tree() && self.as_of.is_none()
    }

    /// Title and text of the offline notice.
    pub(super) fn offline_notice(&self, now: UnixMs) -> (String, String) {
        if self.phase != RailPhase::Offline {
            return Default::default();
        }
        let title = if self.computer_name.is_empty() {
            String::from("Computer offline")
        } else {
            format!("{} is offline", self.computer_name)
        };
        let detail = match self.as_of.filter(|_| self.has_tree()) {
            Some(as_of) => format!(
                "These are its files from {}. They open again when it is back.",
                age_label(now.saturating_duration_since(as_of))
            ),
            None => String::from("Its files show here when it is back."),
        };
        (title, detail)
    }

    fn capture(&self, now: UnixMs) -> Option<FilesTreeSnapshot> {
        if !self.tree_is_live() {
            return None;
        }
        let (target, root) = self.target.as_ref().zip(self.root.as_ref())?;
        let mut room = FILES_SNAPSHOT_MAX_ROWS;
        let mut loaded: Vec<_> = self.dir_cache.iter().collect();
        loaded.sort_by_key(|(path, _)| depth(path));
        let mut dirs = Vec::new();
        for (path, cached) in loaded {
            if room == 0 {
                break;
            }
            let entries: Vec<_> = cached
                .entries
                .iter()
                .take(room)
                .map(|entry| FilesDirEntryInfo {
                    size: None,
                    ..entry.clone()
                })
                .collect();
            room -= entries.len();
            dirs.push(FilesDirSnapshot {
                path: path.clone(),
                entries,
            });
        }
        let kept: BTreeSet<&String> = dirs.iter().map(|dir| &dir.path).collect();
        let expanded = self.expanded_dirs.iter();
        let expanded = expanded.filter(|path| kept.contains(path)).cloned();
        Some(FilesTreeSnapshot {
            environment_id: target.environment_id().to_owned(),
            core_id: target.core_id().to_owned(),
            computer_name: self.computer_name.clone(),
            is_local: self.is_local,
            root: FilesRootInfo {
                handle: String::new(),
                ..root.clone()
            },
            spaces: BTreeMap::from([(self.space_id.clone()?, now.0)]),
            saved_at_ms: now.0,
            expanded: expanded.collect(),
            dirs,
            changes: self
                .changes
                .as_ref()
                .map(|changes| FilesChangesSnapshotInfo {
                    root: String::new(),
                    unavailable_reason: None,
                    truncated: changes.truncated || changes.entries.len() > room,
                    entries: changes.entries.iter().take(room).cloned().collect(),
                    is_git_repo: changes.is_git_repo,
                    file_count: changes.file_count,
                    added: changes.added,
                    removed: changes.removed,
                    unavailable: changes.unavailable,
                }),
        })
    }

    /// Shows `snapshot` as the last known tree of `target`.
    fn restore(&mut self, target: FilesTarget, snapshot: FilesTreeSnapshot) {
        self.clear_tree();
        if !self
            .space_id
            .as_ref()
            .is_some_and(|space| snapshot.spaces.contains_key(space))
        {
            self.space_id = snapshot.last_space().map(|(space_id, _)| space_id.clone());
        }
        self.target = Some(target);
        self.as_of = Some(UnixMs(snapshot.saved_at_ms));
        self.computer_name = snapshot.computer_name;
        self.is_local = snapshot.is_local;
        self.root = Some(snapshot.root);
        self.dir_cache = snapshot
            .dirs
            .into_iter()
            .map(|dir| {
                let cached = CachedDir {
                    // Any listing the computer answers replaces it.
                    ticket: 0,
                    entries: dir.entries,
                };
                (dir.path, cached)
            })
            .collect();
        self.expanded_dirs = snapshot.expanded.into_iter().collect();
        self.changes = snapshot.changes;
    }

    pub(super) fn forget_root(&mut self) {
        self.root = None;
        self.computer_name.clear();
        self.clear_tree();
    }
}

impl FilesProjection {
    /// Names the account whose snapshots may be shown and written, and deletes all others: a
    /// signed-out account leaves none behind. Until the first call nothing is kept.
    pub fn set_snapshot_scope(self: &Arc<Self>, scope: &str) {
        let key = scope.to_owned();
        let changed = self.transition(move |this, guard| {
            if guard.snapshot_scope.as_deref() == Some(key.as_str()) {
                return false;
            }
            guard.snapshot_epoch += 1;
            guard.snapshot_scope = Some(key);
            if guard.as_of.is_some() {
                guard.forget_root();
                this.publish_rail(guard);
            }
            true
        });
        if !changed {
            return;
        }
        let this = Arc::clone(self);
        let scope = scope.to_owned();
        self.connector.spawn(Box::pin(async move {
            let _writing = this.snapshot_io.lock().await;
            this.snapshots.retain_scope(&scope).await;
        }));
    }

    /// Drops what is known about a Computer that no longer lets this device in. An open rail asks
    /// it again, which says why there is nothing to show.
    pub fn forget_environment(self: &Arc<Self>, environment_id: &EnvironmentId) {
        let environment_id = environment_id.clone();
        self.transition(move |this, guard| {
            let shown = guard.target.as_ref();
            let shown = shown.is_some_and(|target| target.environment_id() == &environment_id);
            this.delete_environment(guard, &environment_id);
            if shown && guard.phase != RailPhase::Closed && guard.space_id.is_some() {
                guard.leave_rail_root();
                guard.phase = RailPhase::Loading;
                this.start_rail(guard);
            }
            this.publish_rail(guard);
        });
    }

    /// Deletes the snapshots of Computers that left the account while Sigo was not running.
    pub fn retain_environments(self: &Arc<Self>, environment_ids: BTreeSet<EnvironmentId>) {
        let this = Arc::clone(self);
        self.connector.spawn(Box::pin(async move {
            let _writing = this.snapshot_io.lock().await;
            this.snapshots.retain_environments(environment_ids).await;
        }));
    }

    pub(super) fn delete_environment(
        self: &Arc<Self>,
        state: &mut FilesState,
        environment_id: &EnvironmentId,
    ) {
        state.snapshot_epoch += 1;
        let shown = state.target.as_ref();
        if shown.is_some_and(|target| target.environment_id() == environment_id) {
            state.forget_root();
        }
        let this = Arc::clone(self);
        let environment_id = environment_id.to_owned();
        self.connector.spawn(Box::pin(async move {
            let _writing = this.snapshot_io.lock().await;
            this.snapshots.forget_environment(&environment_id).await;
        }));
    }

    /// The tree stops following the computer: keeps it with the time it was last right.
    pub(super) fn retire_tree(self: &Arc<Self>, state: &mut FilesState) {
        let now = self.clock.now();
        if let Some(snapshot) = state.capture(now) {
            self.save_snapshot(state, snapshot);
        }
        if state.has_tree() {
            state.as_of.get_or_insert(now);
        }
    }

    /// Writes apart from the rail's own work, which may end before the write does. A write from
    /// before the account or the access changed is dropped.
    fn save_snapshot(self: &Arc<Self>, state: &FilesState, snapshot: FilesTreeSnapshot) {
        let Some(scope) = state.snapshot_scope.clone() else {
            return;
        };
        let epoch = state.snapshot_epoch;
        let this = Arc::clone(self);
        self.connector.spawn(Box::pin(async move {
            let _writing = this.snapshot_io.lock().await;
            if this.transition(move |_, guard| guard.snapshot_epoch == epoch) {
                this.snapshots.save(&scope, snapshot).await;
            }
        }));
    }

    /// Fills an empty rail with the last known tree.
    pub(super) async fn restore_tree(
        self: &Arc<Self>,
        cancel: &CancellationToken,
        query: FilesSnapshotQuery,
    ) {
        let Some((scope, epoch)) = self.transition(move |_, guard| {
            guard
                .snapshot_scope
                .clone()
                .filter(|_| !guard.has_tree())
                .map(|scope| (scope, guard.snapshot_epoch))
        }) else {
            return;
        };
        let Some(snapshot) = self.snapshots.load(&scope, &query).await else {
            return;
        };
        let Ok(target) =
            FilesTarget::new(snapshot.environment_id.clone(), snapshot.core_id.clone())
        else {
            return;
        };

        let cancel = cancel.clone();
        self.transition(move |this, guard| {
            if !cancel.is_cancelled() && guard.snapshot_epoch == epoch && !guard.has_tree() {
                guard.restore(target, snapshot);
                this.publish_rail(guard);
            }
        });
    }

    /// Until the rail closes, writes the tree while it is live and words its age while it is not.
    pub(super) async fn keep_snapshot(self: &Arc<Self>) {
        let mut last: Option<(u64, FilesTreeSnapshot)> = None;
        loop {
            let pause = if self.transition(|_, guard| guard.phase == RailPhase::Offline) {
                AGE_TICK
            } else {
                RESAVE
            };
            let resave = tokio::select! {
                () = self.tree_changed.notified() => {
                    tokio::time::sleep(SAVE_PAUSE).await;
                    false
                }
                () = tokio::time::sleep(pause) => true,
            };

            last = self.transition(move |this, guard| {
                if guard.phase == RailPhase::Offline {
                    this.publish_rail(guard);
                    return last;
                }
                let Some(snapshot) = guard.capture(this.clock.now()) else {
                    return last;
                };
                let saved = last.as_ref().is_some_and(|(epoch, last)| {
                    *epoch == guard.snapshot_epoch && last.shows_the_same_as(&snapshot)
                });
                if resave || !saved {
                    last = Some((guard.snapshot_epoch, snapshot.clone()));
                    this.save_snapshot(guard, snapshot);
                }
                last
            });
        }
    }
}
