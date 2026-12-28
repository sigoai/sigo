use sigo_store::SqliteStore;
use sigo_tasks::LocalTasks;
use std::path::Path;

/// The same Attempt schema as the Runtime, with a standalone Local Task store.
pub(super) async fn open(dir: &Path) -> SqliteStore {
    let path = dir.join("bots.sqlite");
    let fresh = !path.exists();
    let store = SqliteStore::open(path, None, sigo_store::StoreConfig::default()).unwrap();
    LocalTasks::open(&store).await.unwrap();
    if fresh {
        store
            .write(|conn| Ok(conn.execute_batch(sigo_attempts::SCHEMA)?))
            .unwrap();
    }
    store
}
