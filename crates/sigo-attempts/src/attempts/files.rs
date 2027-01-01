//! The files that a Task hands to its agents (ADR-0124).
//!
//! Each Attempt gets copies of its own when its agent is told of them, outside of the directory it
//! works in, and they go when it ends. What is on the disk is compared with the Attempts that are
//! stored, so it does not matter how one ended or whether the Runtime was there.

use std::collections::HashSet;
use std::fs::Permissions;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use rusqlite::Connection;
use sigo_store::{StoreError, ensure_private_dir_async};
use sigo_types::BoxFuture;
use sigo_types::id::TaskId;
use thiserror::Error;
use tokio::fs;
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

use super::{Attempts, AttemptsError};
use crate::attempt_machine::{AttemptId, AttemptTerminal};

/// In the state directory. A folder for each terminal, in it one for each Attempt, and in that the
/// copies.
const FOLDER: &str = "attempt-files";
const TRY_AGAIN: Duration = Duration::from_secs(30);
const MAX_FOLDER_NAME: usize = 24;

/// One file of a Task. Whoever keeps the Task keeps the bytes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskFile {
    /// A plain file name. It holds nothing that a shell or the message field of an agent reads as
    /// more than a letter.
    pub name: String,
    pub bytes: FileBytes,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileBytes {
    Here(PathBuf),
    /// They are on their way, and an agent does not start without them.
    Awaited,
    /// They do not come back.
    Gone,
}

/// Where the files of a Task are.
pub trait TaskFiles: Send + Sync {
    /// In the order in which the Task names them.
    fn of<'a>(&'a self, task: &'a TaskId) -> BoxFuture<'a, Result<Vec<TaskFile>, StoreError>>;
}

/// What one Attempt was handed.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Handed {
    pub paths: Vec<String>,
    /// Names of files that are gone.
    pub missing: Vec<String>,
    /// What an agent that Sigo starts may read: the copies of every Attempt in its terminal. `None`
    /// without files.
    pub readable: Option<PathBuf>,
}

/// Why an agent cannot be told of its files now.
#[derive(Debug, Error)]
pub enum NotHanded {
    #[error("a file of the Task is still on its way")]
    Awaited,
    #[error("the Attempt has ended")]
    Ended,
    #[error("a file of the Task was removed meanwhile")]
    Changed,
    #[error("{} is not valid UTF-8", .0.display())]
    NotUtf8(PathBuf),
    #[error("The files for the agent could not be copied: {0}")]
    NotCopied(#[source] io::Error),
    #[error(transparent)]
    Attempts(#[from] AttemptsError),
}

impl From<StoreError> for NotHanded {
    fn from(error: StoreError) -> Self {
        Self::Attempts(error.into())
    }
}

/// Makes the copies and deletes them.
#[derive(Clone)]
pub struct AttemptFiles {
    attempts: Attempts,
    source: Arc<dyn TaskFiles>,
    /// Held while copies are made or deleted, so that none is made for an Attempt that has ended.
    changing: Arc<Mutex<()>>,
}

impl AttemptFiles {
    pub fn new(attempts: Attempts, source: Arc<dyn TaskFiles>) -> Self {
        Self {
            attempts,
            source,
            changing: Arc::default(),
        }
    }

    /// Whether a file of `task` is still on its way. Nothing looks again by itself: whoever stores
    /// the bytes or gives up on them calls [`Attempts::look_again`].
    pub async fn is_waiting(&self, task: &TaskId) -> bool {
        self.source
            .of(task)
            .await
            .is_ok_and(|files| files.iter().any(|file| file.bytes == FileBytes::Awaited))
    }

    /// Makes the copies for `attempt`. Doing it again makes them anew in the same place.
    pub(crate) async fn hand(
        &self,
        task: &TaskId,
        attempt: &AttemptId,
    ) -> Result<Handed, NotHanded> {
        let _changing = self.changing.lock().await;
        let files = self.source.of(task).await?;
        if files.is_empty() {
            return Ok(Handed::default());
        }
        if files.iter().any(|file| file.bytes == FileBytes::Awaited) {
            return Err(NotHanded::Awaited);
        }
        let first = self.first_in_terminal(task, attempt).await?;
        let state = fs::canonicalize(self.attempts.state_dir())
            .await
            .map_err(NotHanded::NotCopied)?;
        let root = state.join(FOLDER);
        let readable = root.join(folder_name(&first));
        let folder = readable.join(folder_name(attempt));
        delete(&folder).await.map_err(NotHanded::NotCopied)?;
        for place in [&root, &readable, &folder] {
            ensure_private_dir_async(place)
                .await
                .map_err(|error| NotHanded::NotCopied(io::Error::other(error)))?;
        }
        let mut handed = Handed {
            readable: Some(readable),
            ..Handed::default()
        };
        // The number keeps two of the same name apart, and an agent from taking one for a file with
        // a meaning, as `AGENTS.md`.
        for (number, file) in (1..).zip(files) {
            let FileBytes::Here(from) = file.bytes else {
                handed.missing.push(file.name);
                continue;
            };
            let to = folder.join(format!("{number}-{}", file.name));
            copy(&from, &to).await?;
            let path = to.to_str().ok_or_else(|| NotHanded::NotUtf8(to.clone()))?;
            handed.paths.push(path.to_owned());
        }
        Ok(handed)
    }

    /// The first Attempt in the terminal of `attempt`, which has to be unfinished.
    async fn first_in_terminal(
        &self,
        task: &TaskId,
        attempt: &AttemptId,
    ) -> Result<AttemptId, NotHanded> {
        let (work, _) = self.attempts.read(task).await?;
        let known = work
            .attempt(attempt)
            .filter(|known| known.is_unfinished())
            .ok_or(NotHanded::Ended)?;
        Ok(match known.terminal() {
            Some(AttemptTerminal::Bot(terminal)) => terminal.label().clone(),
            Some(AttemptTerminal::Lent(_)) | None => attempt.clone(),
        })
    }

    /// Deletes the copies of ended Attempts until `stop`: at once those that an earlier Runtime
    /// left, and then after every change.
    pub async fn run(self, stop: CancellationToken) {
        let mut stored = self.attempts.watch_stored();
        loop {
            let swept = self.sweep().await;
            if let Err(error) = &swept {
                tracing::error!(%error, "Copies of an ended Attempt could not be deleted");
            }
            tokio::select! {
                biased;
                () = stop.cancelled() => return,
                changed = stored.changed() => if changed.is_err() {
                    return;
                },
                () = tokio::time::sleep(TRY_AGAIN), if swept.is_err() => {}
            }
        }
    }

    async fn sweep(&self) -> Result<(), AttemptsError> {
        let _changing = self.changing.lock().await;
        let root = self.attempts.state_dir().join(FOLDER);
        let terminals = entries(&root).await?;
        if terminals.is_empty() {
            return Ok(());
        }
        let unfinished = self
            .attempts
            .snapshot(|_, conn| unfinished_folders(conn))
            .await?;
        let mut deleted = false;
        for terminal in terminals {
            // What is no folder is not from Sigo, and a link must not lead out of here.
            if !is_folder(&terminal).await? {
                delete(&terminal).await?;
                continue;
            }
            let mut left = false;
            for attempt in entries(&terminal).await? {
                let name = attempt.file_name().unwrap_or_default().to_string_lossy();
                if unfinished.contains(&*name) {
                    left = true;
                } else {
                    delete(&attempt).await?;
                }
            }
            if !left {
                delete(&terminal).await?;
                deleted = true;
            }
        }
        if deleted {
            // Any commit decides anew whether the Runtime is needed.
            self.attempts.store(|_, _, _| Ok(())).await?;
        }
        Ok(())
    }
}

/// Whether copies are on the disk. Only a running Runtime can delete them.
pub(super) fn has_copies(state_dir: &Path) -> bool {
    std::fs::read_dir(state_dir.join(FOLDER)).is_ok_and(|mut found| found.next().is_some())
}

/// An ID may hold what a path cannot.
fn folder_name(attempt: &AttemptId) -> String {
    let mut name = sigo_platform::digest::sha256_hex(attempt.as_str().as_bytes());
    name.truncate(MAX_FOLDER_NAME);
    name
}

fn unfinished_folders(conn: &Connection) -> Result<HashSet<String>, AttemptsError> {
    let folders = conn
        .prepare_cached("SELECT id FROM attempt_history WHERE ended_at IS NULL")?
        .query_map([], |row| sigo_store::row_id(row, 0))?
        .map(|id| id.map(|id| folder_name(&id)))
        .collect::<Result<_, _>>()?;
    Ok(folders)
}

/// A copy, so that nothing the agent does reaches the file itself. Nobody may run or change it.
async fn copy(from: &Path, to: &Path) -> Result<(), NotHanded> {
    if let Err(error) = fs::copy(from, to).await {
        return Err(match fs::metadata(from).await {
            Err(gone) if gone.kind() == io::ErrorKind::NotFound => NotHanded::Changed,
            _ => NotHanded::NotCopied(error),
        });
    }
    fs::set_permissions(to, Permissions::from_mode(0o400))
        .await
        .map_err(NotHanded::NotCopied)
}

/// None when there is no such folder.
async fn entries(folder: &Path) -> io::Result<Vec<PathBuf>> {
    let mut found = match fs::read_dir(folder).await {
        Ok(found) => found,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut paths = Vec::new();
    while let Some(entry) = found.next_entry().await? {
        paths.push(entry.path());
    }
    Ok(paths)
}

async fn is_folder(path: &Path) -> io::Result<bool> {
    Ok(fs::symlink_metadata(path).await?.is_dir())
}

/// Deletes a file, a link or a folder with all that is in it. One that is gone is fine.
async fn delete(path: &Path) -> io::Result<()> {
    let deleted = match is_folder(path).await {
        Ok(true) => fs::remove_dir_all(path).await,
        Ok(false) => fs::remove_file(path).await,
        Err(error) => Err(error),
    };
    match deleted {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}
