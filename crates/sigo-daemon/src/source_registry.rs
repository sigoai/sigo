use std::path::{Path, PathBuf};

use rusqlite::params;
use sigo_store::{
    StoreError,
    store::{read_existing_async, write_once_async},
};
use std::time::Duration;
use tokio::sync::watch;

use sigo_explainer_capture::explainer_sources::{SourceError, SourceOrigin, checkout_marker};

const FILENAME: &str = "explainer-source-checkouts.sqlite3";
const MAX_REGISTERED: i64 = 128;

/// Register the actual checkout of an authenticated native publication.
pub(crate) async fn register_checkout(
    state_dir: &Path,
    origin: &SourceOrigin,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), SourceError> {
    let root = PathBuf::from(&origin.root);
    let marker = checkout_marker(&root, cancel).await?;
    let db_path = state_dir.join(FILENAME);
    write_once_async(db_path, move |mut db| -> Result<(), StoreError> {
        db.busy_timeout(Duration::from_millis(300))?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS checkouts (
                root TEXT PRIMARY KEY, marker TEXT NOT NULL, seen_at INTEGER NOT NULL
            );",
        )?;
        let tx = db.transaction()?;
        tx.execute(
            "INSERT INTO checkouts VALUES (?1, ?2, unixepoch())
             ON CONFLICT(root) DO UPDATE SET marker=excluded.marker, seen_at=excluded.seen_at",
            params![root.to_str(), marker],
        )?;
        tx.execute(
            "DELETE FROM checkouts WHERE root IN (
                SELECT root FROM checkouts ORDER BY seen_at DESC, root LIMIT -1 OFFSET ?1
            )",
            [MAX_REGISTERED],
        )?;
        tx.commit()?;
        Ok(())
    })
    .await
    .map_err(|_| SourceError::Unavailable)
}

pub(crate) async fn registered_checkout(
    state_dir: &Path,
    origin: &SourceOrigin,
    cancel: &mut watch::Receiver<bool>,
) -> Option<PathBuf> {
    let root = PathBuf::from(&origin.root);
    let db_path = state_dir.join(FILENAME);
    let path = origin.root.clone();
    let expected: String = read_existing_async(
        db_path,
        Duration::from_millis(300),
        move |db| -> Result<String, StoreError> {
            Ok(db.query_row(
                "SELECT marker FROM checkouts WHERE root = ?1",
                [path],
                |row| row.get(0),
            )?)
        },
    )
    .await
    .ok()??;
    let actual = checkout_marker(&root, cancel).await.ok()?;
    (expected == actual).then_some(root)
}

/// List recently registered local checkouts whose git common directory markers still match.
pub(crate) async fn registered_checkouts(
    state_dir: &Path,
    limit: usize,
    cancel: &mut watch::Receiver<bool>,
) -> Vec<PathBuf> {
    let db_path = state_dir.join(FILENAME);
    let limit = i64::try_from(limit).unwrap_or(MAX_REGISTERED);
    let entries: Vec<(String, String)> = read_existing_async(
        db_path,
        Duration::from_millis(300),
        move |db| -> Result<Vec<_>, StoreError> {
            let Ok(mut stmt) = db
                .prepare("SELECT root, marker FROM checkouts ORDER BY seen_at DESC, root LIMIT ?1")
            else {
                return Ok(Vec::new());
            };
            let Ok(rows) = stmt.query_map([limit], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            }) else {
                return Ok(Vec::new());
            };
            Ok(rows.filter_map(Result::ok).collect())
        },
    )
    .await
    .ok()
    .flatten()
    .unwrap_or_default();
    let mut verified = Vec::new();
    for (root, marker) in entries {
        let path = PathBuf::from(root);
        if checkout_marker(&path, cancel).await.ok().as_deref() == Some(marker.as_str()) {
            verified.push(path);
        }
    }
    verified
}
