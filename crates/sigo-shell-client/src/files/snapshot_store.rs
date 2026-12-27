//! Files tree snapshots on disk (`SIGO-1224`): one versioned `0600` JSON file per root in
//! `$SIGO_STATE_DIR/files-snapshots`.
//!
//! A file name is `<account scope>.<Environment>.<core and root>.json`, each part a digest, so
//! deleting the files of an account or a Computer never depends on reading them. The time a file
//! was modified is the time its root was last used.

use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use super::{FILES_SNAPSHOT_VERSION, FilesSnapshotCache, FilesSnapshotQuery, FilesTreeSnapshot};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_types::{BoxFuture, id::EnvironmentId};

use sigo_platform::private_file::write_private_file;
use sigo_platform::worker::OwnedWorker as Worker;

const MAX_ROOTS: usize = 20;
const DIRECTORY: &str = "files-snapshots";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredSnapshot {
    version: u32,
    snapshot: FilesTreeSnapshot,
}

fn digest(parts: &[&str]) -> String {
    let mut hash = Sha256::new();
    for part in parts {
        hash.update(part.as_bytes());
        hash.update([0]);
    }
    let bytes: [u8; 32] = hash.finalize().into();
    let (half, _) = bytes.split_at(16);
    sigo_types::hex_lower(half)
}

fn file_name(scope: &str, snapshot: &FilesTreeSnapshot) -> String {
    let root = &snapshot.root;
    let folder = root.root_path.as_deref().unwrap_or(&root.name);
    format!(
        "{}.{}.{}.json",
        digest(&[scope]),
        digest(&[snapshot.environment_id.as_str()]),
        digest(&[snapshot.core_id.as_str(), folder])
    )
}

#[derive(Clone)]
pub struct FilesSnapshotStore {
    files: SnapshotFiles,
    worker: Worker,
}

#[derive(Clone)]
struct SnapshotFiles {
    dir: PathBuf,
}

impl FilesSnapshotStore {
    #[must_use]
    pub fn new(state_dir: &Path) -> Self {
        Self {
            files: SnapshotFiles {
                dir: state_dir.join(DIRECTORY),
            },
            // One writer serializes the read-modify-rename sequence with deletion and eviction.
            worker: Worker::new("sigo-files-snapshots", 8),
        }
    }

    /// Waits for the private writer to finish the snapshots queued before shutdown.
    pub async fn drain(&self) {
        let _ = self.worker.run(|| ()).await;
    }

    /// Runs `work` off the async threads. A failure costs an offline tree and nothing else.
    fn run<T: Send + 'static>(
        &self,
        what: &'static str,
        work: impl FnOnce(&SnapshotFiles) -> io::Result<T> + Send + 'static,
    ) -> BoxFuture<'static, Option<T>> {
        let store = self.files.clone();
        let worker = self.worker.clone();
        Box::pin(async move {
            let done = worker.run(move || work(&store)).await;
            match done.flatten() {
                Ok(value) => Some(value),
                Err(error) => {
                    tracing::warn!(%error, "failed to {what} a Files snapshot");
                    None
                }
            }
        })
    }
}

impl SnapshotFiles {
    /// Names of the files here, also of writes that were cut off.
    fn names(&self) -> io::Result<Vec<String>> {
        let entries = match fs::read_dir(&self.dir) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            entries => entries?,
        };
        entries
            .map(|entry| Ok(entry?.file_name().to_string_lossy().into_owned()))
            .collect()
    }

    fn remove(&self, unwanted: impl Fn(&str) -> bool) -> io::Result<()> {
        let mut result = Ok(());
        for name in self.names()?.iter().filter(|name| unwanted(name)) {
            // One file that stays must not keep the others.
            result = fs::remove_file(self.dir.join(name)).and(result);
        }
        result
    }

    /// Deletes the file when it is damaged, has another version or is not what its name says.
    fn read(&self, scope: &str, name: &str) -> Option<FilesTreeSnapshot> {
        let path = self.dir.join(name);
        let raw = fs::read(&path).ok()?;
        let stored = serde_json::from_slice::<StoredSnapshot>(&raw).ok();
        let snapshot = stored
            .filter(|stored| stored.version == FILES_SNAPSHOT_VERSION)
            .map(|stored| stored.snapshot)
            .filter(|snapshot| file_name(scope, snapshot) == name);
        if snapshot.is_none() {
            let _ = fs::remove_file(&path);
        }
        snapshot
    }

    fn save_now(&self, scope: &str, mut snapshot: FilesTreeSnapshot) -> io::Result<()> {
        create_private_dir(&self.dir)?;
        let name = file_name(scope, &snapshot);
        if let Some(previous) = self.read(scope, &name) {
            for (space_id, shown_at) in previous.spaces {
                snapshot.spaces.entry(space_id).or_insert(shown_at);
            }
        }
        let content = serde_json::to_string(&StoredSnapshot {
            version: FILES_SNAPSHOT_VERSION,
            snapshot,
        })?;
        fs::create_dir_all(&self.dir)?;
        write_private_file(&self.dir.join(name), content.as_bytes())?;
        self.evict()
    }

    fn evict(&self) -> io::Result<()> {
        let mut used = Vec::new();
        for name in self.names()? {
            let modified = fs::metadata(self.dir.join(&name))?.modified()?;
            used.push((modified, name));
        }
        used.sort_unstable();
        let excess = used.len().saturating_sub(MAX_ROOTS);
        for (_, name) in used.iter().take(excess) {
            fs::remove_file(self.dir.join(name))?;
        }
        Ok(())
    }

    fn load_now(
        &self,
        scope: &str,
        query: &FilesSnapshotQuery,
    ) -> io::Result<Option<FilesTreeSnapshot>> {
        let mut prefix = format!("{}.", digest(&[scope]));
        if let Some(target) = &query.target {
            prefix = format!("{prefix}{}.", digest(&[target.environment_id().as_str()]));
        }
        let best = self
            .names()?
            .into_iter()
            .filter(|name| name.starts_with(&prefix))
            .filter_map(|name| {
                let snapshot = self.read(scope, &name)?;
                Some((query.rank(&snapshot)?, name, snapshot))
            })
            .max_by_key(|(rank, ..)| *rank);
        let Some((_, name, snapshot)) = best else {
            return Ok(None);
        };
        let file = File::options().append(true).open(self.dir.join(name))?;
        file.set_modified(SystemTime::now())?;
        Ok(Some(snapshot))
    }
}

fn create_private_dir(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

impl FilesSnapshotCache for FilesSnapshotStore {
    fn save<'a>(&'a self, scope: &'a str, snapshot: FilesTreeSnapshot) -> BoxFuture<'a, ()> {
        let scope = scope.to_owned();
        let saved = self.run("store", move |store| store.save_now(&scope, snapshot));
        Box::pin(async move {
            saved.await;
        })
    }

    fn load<'a>(
        &'a self,
        scope: &'a str,
        query: &'a FilesSnapshotQuery,
    ) -> BoxFuture<'a, Option<FilesTreeSnapshot>> {
        let (scope, query) = (scope.to_owned(), query.clone());
        let loaded = self.run("read", move |store| store.load_now(&scope, &query));
        Box::pin(async move { loaded.await.flatten() })
    }

    fn retain_scope<'a>(&'a self, scope: &'a str) -> BoxFuture<'a, ()> {
        let kept = format!("{}.", digest(&[scope]));
        let removed = self.run("delete", move |store| {
            store.remove(|name| !name.starts_with(&kept))
        });
        Box::pin(async move {
            removed.await;
        })
    }

    fn retain_environments(&self, environment_ids: BTreeSet<EnvironmentId>) -> BoxFuture<'_, ()> {
        let kept: BTreeSet<String> = environment_ids
            .iter()
            .map(|id| digest(&[id.as_str()]))
            .collect();
        let removed = self.run("delete", move |store| {
            store.remove(|name| name.split('.').nth(1).is_none_or(|id| !kept.contains(id)))
        });
        Box::pin(async move {
            removed.await;
        })
    }

    fn forget_environment<'a>(&'a self, environment_id: &'a EnvironmentId) -> BoxFuture<'a, ()> {
        let environment = digest(&[environment_id.as_str()]);
        let removed = self.run("delete", move |store| {
            store.remove(|name| name.split('.').nth(1) == Some(&environment))
        });
        Box::pin(async move {
            removed.await;
        })
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use serde_json::{Value, json};
    use sigo_environment_client::FilesTarget;

    use super::*;

    struct TempStore(FilesSnapshotStore);

    impl TempStore {
        fn new() -> Self {
            let state = std::env::temp_dir().join(format!("sigo-files-{}", uuid::Uuid::new_v4()));
            Self(FilesSnapshotStore::new(&state))
        }

        async fn load(&self, scope: &str, core_id: &str) -> Option<FilesTreeSnapshot> {
            self.0.load(scope, &query("env-1", core_id)).await
        }

        /// The one file here.
        fn file(&self) -> PathBuf {
            let [name] = self.0.files.names().unwrap().try_into().unwrap();
            self.0.files.dir.join(name)
        }
    }

    impl Drop for TempStore {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(self.0.files.dir.parent().unwrap());
        }
    }

    fn query(environment_id: &str, core_id: &str) -> FilesSnapshotQuery {
        FilesSnapshotQuery {
            target: Some(
                FilesTarget::new(environment_id.parse().unwrap(), core_id.parse().unwrap())
                    .unwrap(),
            ),
            space_id: Some("space-1".parse().unwrap()),
        }
    }

    /// Version 1 as it is on disk. A change here is a change of a persisted contract.
    fn v1() -> Value {
        json!({
            "environmentId": "env-1",
            "coreId": "core-1",
            "computerName": "vps-tokyo",
            "isLocal": false,
            "root": {
                "handle": "", "name": "sigo", "kind": "git", "branch": "main",
                "isMachineTarget": true, "rootPath": "/srv/sigo"
            },
            "spaces": { "space-1": 1_700_000_000_000_i64 },
            "savedAtMs": 1_700_000_000_000_i64,
            "dirs": [
                { "path": "", "entries": [
                    { "name": "src", "path": "src", "kind": "directory", "chain": [],
                      "size": null, "ignored": false },
                    { "name": "out", "path": "out", "kind": "symlink", "chain": [],
                      "size": null, "ignored": true }
                ] },
                { "path": "src", "entries": [
                    { "name": "a.rs", "path": "src/a.rs", "kind": "file", "chain": [],
                      "size": null, "ignored": false }
                ] }
            ],
            "expanded": ["src"],
            "changes": {
                "root": "", "isGitRepo": true, "fileCount": 1, "added": 2, "removed": 0,
                "truncated": false, "unavailable": false, "unavailableReason": null,
                "entries": [
                    { "path": "src/a.rs", "status": "modified", "untracked": false, "added": 2,
                      "removed": null, "binary": false }
                ]
            }
        })
    }

    fn snapshot() -> FilesTreeSnapshot {
        serde_json::from_value(v1()).unwrap()
    }

    fn of_root(path: &str) -> FilesTreeSnapshot {
        let mut snapshot = snapshot();
        snapshot.root.root_path = Some(path.to_owned());
        snapshot
    }

    #[test]
    fn snapshots_do_not_wait_for_the_tokio_blocking_pool() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .max_blocking_threads(1)
            .enable_time()
            .build()
            .unwrap();
        let (started, ready) = std::sync::mpsc::channel();
        let (release, wait) = std::sync::mpsc::channel();
        let busy = runtime.spawn_blocking(move || {
            started.send(()).unwrap();
            let _ = wait.recv();
        });
        ready.recv().unwrap();
        let store = TempStore::new();
        let result = runtime.block_on(async {
            tokio::time::timeout(Duration::from_secs(2), async {
                store.0.save("a", snapshot()).await;
                store.load("a", "core-1").await
            })
            .await
        });
        release.send(()).unwrap();
        runtime.block_on(busy).unwrap();
        assert_eq!(result.unwrap(), Some(snapshot()));
    }

    #[tokio::test]
    async fn a_saved_tree_comes_back_the_same_from_a_private_v1_file() {
        let store = TempStore::new();
        store.0.save("a", snapshot()).await;
        assert_eq!(store.load("a", "core-1").await, Some(snapshot()));

        let raw: Value = serde_json::from_slice(&fs::read(store.file()).unwrap()).unwrap();
        assert_eq!(raw, json!({ "version": 1, "snapshot": v1() }));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&store.file()), 0o600);
            assert_eq!(mode(&store.0.files.dir), 0o700);
        }
    }

    #[tokio::test]
    async fn a_damaged_or_unknown_file_is_deleted_and_replaced() {
        let store = TempStore::new();
        store.0.save("a", snapshot()).await;
        let good = fs::read_to_string(store.file()).unwrap();
        for bad in [
            String::new(),
            good[..good.len() / 2].to_owned(),
            good.replace("\"version\":1", "\"version\":2"),
            good.replace("\"expanded\"", "\"opened\""),
            // Another core's tree under this name.
            good.replace("core-1", "core-2"),
        ] {
            fs::write(store.file(), &bad).unwrap();
            assert_eq!(store.load("a", "core-1").await, None, "{bad}");
            assert_eq!(store.0.files.names().unwrap(), [""; 0]);
            store.0.save("a", snapshot()).await;
            assert!(store.load("a", "core-1").await.is_some());
        }
    }

    #[tokio::test]
    async fn cores_accounts_and_spaces_never_see_each_others_trees() {
        let store = TempStore::new();
        store.0.save("a", snapshot()).await;
        assert!(store.load("a", "core-2").await.is_none());
        assert!(store.load("b", "core-1").await.is_none());
        let mut other = query("env-1", "core-1");
        other.space_id = Some("space-2".parse().unwrap());
        assert!(store.0.load("a", &other).await.is_none());

        // Two Spaces on one folder share its snapshot.
        let mut second = snapshot();
        second.spaces = [("space-2".parse().unwrap(), 1_700_000_000_500)].into();
        store.0.save("a", second).await;
        assert!(store.0.load("a", &other).await.is_some());
        assert!(store.load("a", "core-1").await.is_some());
    }

    #[tokio::test]
    async fn only_the_20_most_recently_used_roots_stay() {
        let store = TempStore::new();
        let long_ago = SystemTime::now() - Duration::from_secs(3_600);
        for n in 0..20 {
            let mut root = of_root(&format!("/srv/{n}"));
            root.spaces = [(format!("old-{n}").parse().unwrap(), 1)].into();
            let path = store.0.files.dir.join(file_name("a", &root));
            store.0.save("a", root).await;
            let file = File::options().append(true).open(path).unwrap();
            file.set_modified(long_ago + Duration::from_secs(n))
                .unwrap();
        }
        let space = |n: u32| FilesSnapshotQuery {
            target: None,
            space_id: Some(format!("old-{n}").parse().unwrap()),
        };
        // Shown again, so the oldest is now the second.
        assert!(store.0.load("a", &space(0)).await.is_some());
        store.0.save("a", of_root("/srv/new")).await;
        assert_eq!(store.0.files.names().unwrap().len(), 20);
        assert!(store.0.load("a", &space(1)).await.is_none());
        assert!(store.0.load("a", &space(0)).await.is_some());
        assert!(store.load("a", "core-1").await.is_some());
    }

    #[tokio::test]
    async fn an_account_and_a_computer_can_be_forgotten() {
        let store = TempStore::new();
        let mut elsewhere = snapshot();
        elsewhere.environment_id = "env-2".parse().unwrap();
        store.0.save("a", snapshot()).await;
        store.0.save("a", elsewhere.clone()).await;
        let both = BTreeSet::from(["env-1".parse().unwrap(), "env-2".parse().unwrap()]);
        store.0.retain_environments(both).await;
        assert_eq!(store.0.files.names().unwrap().len(), 2);
        let second = BTreeSet::from(["env-2".parse().unwrap()]);
        store.0.retain_environments(second).await;
        assert_eq!(store.0.files.names().unwrap().len(), 1);
        store.0.save("a", snapshot()).await;
        store
            .0
            .forget_environment(&EnvironmentId::from_static("env-1"))
            .await;
        assert!(store.load("a", "core-1").await.is_none());
        let kept = store.0.load("a", &query("env-2", "core-1")).await;
        assert_eq!(kept, Some(elsewhere));

        // Also what cannot be read, and a write that was cut off.
        fs::write(store.file().with_extension("json.tmp"), "{").unwrap();
        store.0.retain_scope("signed-out").await;
        assert_eq!(store.0.files.names().unwrap(), [""; 0]);
    }
}
