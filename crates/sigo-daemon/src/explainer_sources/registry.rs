use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags, params};
use tokio::sync::watch;

use super::git::Git;
use super::{SourceError, SourceOrigin};

const FILENAME: &str = "explainer-source-checkouts.sqlite3";
const MAX_REGISTERED: i64 = 128;

/// Register the actual checkout of an authenticated native publication.
pub async fn register_checkout(
    state_dir: &Path,
    origin: &SourceOrigin,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), SourceError> {
    let root = PathBuf::from(&origin.root);
    let marker = checkout_marker(&root, cancel).await?;
    let db_path = state_dir.join(FILENAME);
    tokio::task::spawn_blocking(move || {
        let mut db = Connection::open(db_path)?;
        db.busy_timeout(std::time::Duration::from_millis(300))?;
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
        tx.commit()
    })
    .await
    .map_err(|_| SourceError::Unavailable)?
    .map_err(|_| SourceError::Unavailable)
}

pub async fn registered_checkout(
    state_dir: &Path,
    origin: &SourceOrigin,
    cancel: &mut watch::Receiver<bool>,
) -> Option<PathBuf> {
    let root = PathBuf::from(&origin.root);
    let db_path = state_dir.join(FILENAME);
    let path = origin.root.clone();
    let expected: String = tokio::task::spawn_blocking(move || {
        let db = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
        db.query_row(
            "SELECT marker FROM checkouts WHERE root = ?1",
            [path],
            |row| row.get(0),
        )
        .ok()
    })
    .await
    .ok()??;
    let actual = checkout_marker(&root, cancel).await.ok()?;
    (expected == actual).then_some(root)
}

async fn checkout_marker(
    root: &Path,
    cancel: &mut watch::Receiver<bool>,
) -> Result<String, SourceError> {
    let mut git = Git::new(root, cancel);
    if Path::new(&git.root().await?) != root {
        return Err(SourceError::RepositoryUnavailable);
    }
    let output = git
        .read(
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
            4096,
        )
        .await?
        .ok_or(SourceError::RepositoryUnavailable)?;
    let location = std::str::from_utf8(&output)
        .ok()
        .and_then(|line| line.strip_suffix('\n'))
        .filter(|line| Path::new(line).is_absolute() && !line.chars().any(char::is_control))
        .ok_or(SourceError::RepositoryUnavailable)?;
    let metadata_path = PathBuf::from(location);
    let metadata = tokio::task::spawn_blocking(move || std::fs::metadata(metadata_path))
        .await
        .map_err(|_| SourceError::RepositoryUnavailable)?
        .map_err(|_| SourceError::RepositoryUnavailable)?;
    if !metadata.is_dir() {
        return Err(SourceError::RepositoryUnavailable);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(format!("{}:{}", metadata.dev(), metadata.ino()))
    }
    #[cfg(not(unix))]
    {
        let created = metadata
            .created()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .ok_or(SourceError::RepositoryUnavailable)?;
        Ok(format!("{location}:{}", created.as_nanos()))
    }
}
