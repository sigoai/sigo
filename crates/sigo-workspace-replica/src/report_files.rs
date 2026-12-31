//! The files of reports that wait to be sent. The Runtime writes them before it queues a report, and
//! they go once the Service has the revision that names them.

use std::collections::HashSet;
use std::path::PathBuf;
use std::time::{Duration, SystemTime};

use serde::Deserialize;
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::delivery::{DELIVER_TASK_MUTATION, DeliveredFile, REPORT_FILES_FOLDER};

use crate::mutations::{MutationOutcome, OutboxEntry};

/// An upload gets a minute, and a second more for each of these. A slow connection sends a file of
/// 25 MB in that time as well.
const SLOWEST_BYTES_PER_SECOND: u64 = 50 * 1024;
/// Longer than a computer is left alone with a report that it could not queue yet.
const KEPT: Duration = Duration::from_hours(90 * 24);
/// A file that the Service has. It is not uploaded again when the report is.
const UPLOADED: &str = "uploaded";

#[derive(Clone)]
pub(crate) struct ReportFiles(PathBuf);

impl ReportFiles {
    pub(crate) fn new(state_dir: &std::path::Path) -> Self {
        Self(state_dir.join(REPORT_FILES_FOLDER))
    }

    /// `None` for an ID that is no plain name, so no payload can point elsewhere.
    fn path(&self, file: &DeliveredFile) -> Option<PathBuf> {
        uuid::Uuid::try_parse(&file.id)
            .ok()
            .map(|id| self.0.join(id.to_string()))
    }

    /// Uploads what `entry` names. An upload that is repeated changes nothing. Fails with the final
    /// refusal, or with `None` when it is worth another try.
    pub(crate) async fn upload(
        &self,
        origin: &ServiceOrigin,
        bearer: &str,
        entry: &OutboxEntry,
    ) -> Result<(), Option<MutationOutcome>> {
        let files = files_of(entry);
        if files.is_empty() {
            return Ok(());
        }
        let refused = |message: String| {
            Some(MutationOutcome::Rejected {
                code: "usage".to_owned(),
                message: Some(message),
            })
        };
        for file in files {
            let path = self.path(&file);
            let uploaded_as = path.as_ref().map(|path| path.with_extension(UPLOADED));
            if uploaded_as.as_ref().is_some_and(|path| path.exists()) {
                continue;
            }
            let timeout = Duration::from_secs(60 + file.size / SLOWEST_BYTES_PER_SECOND);
            let client = ServiceClient::with_timeout(origin.clone(), timeout).map_err(|_| None)?;
            let waiting = path.clone();
            let content = match path {
                Some(path) => tokio::task::spawn_blocking(move || std::fs::read(path)).await,
                None => Ok(Err(std::io::ErrorKind::InvalidInput.into())),
            };
            let content = content
                .map_err(|_| None)?
                .map_err(|_| refused(format!("{} is not on this computer any more.", file.name)))?;
            let uploaded = client
                .put_workspace_attachment(
                    bearer,
                    &entry.workspace_id,
                    &file.id,
                    &file.name,
                    &file.content_type,
                    content,
                )
                .await;
            match uploaded {
                Ok(()) => {
                    // Without the mark it is uploaded again, which changes nothing.
                    if let Some((from, to)) = waiting.zip(uploaded_as) {
                        let _ = tokio::fs::rename(from, to).await;
                    }
                }
                Err(ServiceError::Status {
                    status: 400 | 409 | 411 | 413,
                    message,
                    ..
                }) => {
                    let why = message.unwrap_or_else(|| "The Service refused it.".to_owned());
                    return Err(refused(format!("{} was not taken. {why}", file.name)));
                }
                Err(_) => return Err(None),
            }
        }
        Ok(())
    }

    pub(crate) async fn forget(&self, entry: &OutboxEntry) {
        let paths: Vec<PathBuf> = files_of(entry)
            .iter()
            .filter_map(|file| self.path(file))
            .flat_map(|path| [path.with_extension(UPLOADED), path])
            .collect();
        if paths.is_empty() {
            return;
        }
        let _ = tokio::task::spawn_blocking(move || {
            for path in paths {
                let _ = std::fs::remove_file(path);
            }
        })
        .await;
    }

    /// Removes old files that no write in `entries` names: their report was discarded, or the computer
    /// stopped between the file and the report.
    pub(crate) fn sweep(&self, entries: &[OutboxEntry]) {
        let named: HashSet<PathBuf> = entries
            .iter()
            .flat_map(files_of)
            .filter_map(|file| self.path(&file))
            .collect();
        let Ok(folder) = std::fs::read_dir(&self.0) else {
            return;
        };
        for file in folder.flatten() {
            let modified = file.metadata().and_then(|it| it.modified());
            let is_old = modified.is_ok_and(|at| {
                SystemTime::now()
                    .duration_since(at)
                    .is_ok_and(|age| age > KEPT)
            });
            if is_old && !named.contains(&file.path().with_extension("")) {
                let _ = std::fs::remove_file(file.path());
            }
        }
    }
}

fn files_of(entry: &OutboxEntry) -> Vec<DeliveredFile> {
    if entry.mutation.mutation_type != DELIVER_TASK_MUTATION {
        return Vec::new();
    }
    entry
        .mutation
        .payload
        .get("files")
        .and_then(|files| Vec::deserialize(files).ok())
        .unwrap_or_default()
}
