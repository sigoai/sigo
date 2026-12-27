//! Persist checkout markers using the existing bounded registry format.

use std::path::Path;
use std::time::Duration;

use rusqlite::params;

use crate::StoreError;
use crate::store::{read_existing_async, write_once_async};

const FILENAME: &str = "explainer-source-checkouts.sqlite3";
const MAX_REGISTERED: i64 = 128;

pub async fn register(state_dir: &Path, root: String, marker: String) -> Result<(), StoreError> {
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
            params![root, marker],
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
}

pub async fn marker(state_dir: &Path, path: String) -> Option<String> {
    let db_path = state_dir.join(FILENAME);
    read_existing_async(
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
    .ok()?
}

pub async fn recent(state_dir: &Path, limit: usize) -> Vec<(String, String)> {
    let db_path = state_dir.join(FILENAME);
    let limit = i64::try_from(limit).unwrap_or(MAX_REGISTERED);
    read_existing_async(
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
    .unwrap_or_default()
}
