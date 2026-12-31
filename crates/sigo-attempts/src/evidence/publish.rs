//! What of the evidence leaves the computer with a report on a Workspace Task (ADR-0132).
//!
//! The agent's words, its links and the files it names go as it gave them, without report tokens. Of
//! what Sigo read itself, only the branch, the commit, the paths inside the repository and the counts
//! go. The folder, the commands with their output, the text of the changes, the snapshots and why
//! something was not captured stay here: [`Report`] has no field for them.

use std::path::{Path, PathBuf};
use std::time::Duration;

use sigo_git::{GitReadScope, GitRunOutcome, run_scoped_readonly_git};
use sigo_types::delivery::{
    self, Claims, DeliveredFile, FileChange, MAX_CHANGED_FILES, REPORT_FILES_FOLDER, Report, Source,
};
use uuid::Uuid;

use super::{ChangeKind, Changes};
use crate::attempts::{AttemptsError, redact_report_tokens};

const GIT_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_ANSWER_BYTES: usize = 16 * 1024;
const MAX_PATH_CHARS: usize = 1024;
const MAX_FILE_NAME_CHARS: usize = 128;

/// What an agent hands in with a finished report beside its summary.
#[derive(Debug, Clone, Default)]
pub struct Handed {
    pub claims: Claims,
    pub files: Vec<HandedFile>,
}

#[derive(Clone)]
pub struct HandedFile {
    pub name: String,
    pub content_type: String,
    pub content: Vec<u8>,
}

impl std::fmt::Debug for HandedFile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HandedFile")
            .field("name", &self.name)
            .field("bytes", &self.content.len())
            .finish_non_exhaustive()
    }
}

/// The files of a report on this disk. Dropping it removes them until the report is about to be stored.
pub(super) struct StoredFiles {
    folder: PathBuf,
    pub(super) files: Vec<DeliveredFile>,
    kept: bool,
}

impl StoredFiles {
    /// Writes the files where the Host daemon finds them by their IDs. They are on the disk when this
    /// returns, because the report that names them is stored next.
    pub(super) async fn write(
        state_dir: &Path,
        handed: Vec<HandedFile>,
    ) -> Result<Self, AttemptsError> {
        let folder = state_dir.join(REPORT_FILES_FOLDER);
        let written = tokio::task::spawn_blocking(move || {
            let mut stored = Self {
                folder,
                files: Vec::with_capacity(handed.len()),
                kept: false,
            };
            if handed.is_empty() {
                return Ok(stored);
            }
            sigo_store::ensure_private_dir(&stored.folder)?;
            for HandedFile {
                name,
                content_type,
                content,
            } in handed
            {
                let id = Uuid::new_v4().to_string();
                let path = stored.folder.join(&id);
                stored.files.push(DeliveredFile {
                    id,
                    name: redact_report_tokens(&name)
                        .chars()
                        .take(MAX_FILE_NAME_CHARS)
                        .collect(),
                    content_type,
                    size: content.len() as u64,
                });
                let mut file = std::fs::File::create_new(path)?;
                std::io::Write::write_all(&mut file, &content)?;
                file.sync_all()?;
            }
            Ok::<_, AttemptsError>(stored)
        });
        written.await.map_err(std::io::Error::other)?
    }

    /// From here only a refusal removes them. The caller can go away while the report is being stored,
    /// and a report without its files would be refused by the Service.
    pub(super) fn keep(&mut self) {
        self.kept = true;
    }

    /// The report was not stored.
    pub(super) fn discard(mut self) {
        self.kept = false;
    }
}

impl Drop for StoredFiles {
    fn drop(&mut self) {
        if !self.kept {
            for file in &self.files {
                let _ = std::fs::remove_file(self.folder.join(&file.id));
            }
        }
    }
}

/// The claims without report tokens, which an agent can copy out of its message by mistake.
pub(super) fn without_tokens(claims: Claims) -> Claims {
    let Claims {
        mut findings,
        mut checks,
        pull_request,
    } = claims;
    for finding in &mut findings {
        finding.note = redact_report_tokens(&finding.note);
    }
    for check in &mut checks {
        check.name = redact_report_tokens(&check.name);
        check.url = check.url.as_deref().map(redact_report_tokens);
    }
    Claims {
        findings,
        checks,
        pull_request: pull_request.as_deref().map(redact_report_tokens),
    }
}

pub(super) async fn report(
    summary: &str,
    claims: Claims,
    files: Vec<DeliveredFile>,
    changes: &Changes,
    directory: Option<&Path>,
) -> Result<Report, AttemptsError> {
    let source = source(changes, directory).await;
    let report = Report {
        summary: redact_report_tokens(summary),
        findings: claims.findings,
        checks: claims.checks,
        pull_request: claims.pull_request,
        files,
        source,
    };
    let size = serde_json::to_string(&report).map_err(std::io::Error::other)?;
    Report::check_size(&size).map_err(AttemptsError::ReportRefused)?;
    Ok(report)
}

async fn source(changes: &Changes, directory: Option<&Path>) -> Source {
    let changes = match changes {
        Changes::Captured(changes) => changes,
        Changes::NoRepository => return Source::NoRepository,
        // Why can name a folder, so it stays here.
        Changes::NotCaptured { .. } => return Source::NotRecorded,
    };
    let end = &changes.end;
    let (branch, committed) = match directory {
        Some(directory) => {
            let tree = end.head.as_ref().map(|head| format!("{head}^{{tree}}"));
            let tree = async {
                match &tree {
                    Some(tree) => git(directory, &["rev-parse", "--verify", tree]).await,
                    None => None,
                }
            };
            tokio::join!(
                git(directory, &["symbolic-ref", "--quiet", "--short", "HEAD"]),
                tree
            )
        }
        None => (None, None),
    };
    let is_hash = |hash: &String| {
        (40..=64).contains(&hash.len())
            && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    };
    Source::Recorded {
        branch: branch.filter(|name| name.chars().count() <= 255),
        commit: end.head.clone().filter(is_hash),
        uncommitted: committed.as_ref() != Some(&end.tree) || !end.left_out.is_empty(),
        files: changes
            .files
            .iter()
            .filter(|file| file.path.chars().count() <= MAX_PATH_CHARS)
            .take(MAX_CHANGED_FILES)
            .map(|file| delivery::ChangedFile {
                path: file.path.clone(),
                previous_path: file
                    .previous_path
                    .clone()
                    .filter(|path| path.chars().count() <= MAX_PATH_CHARS),
                kind: match file.kind {
                    ChangeKind::Added => FileChange::Added,
                    ChangeKind::Modified => FileChange::Modified,
                    ChangeKind::Deleted => FileChange::Deleted,
                    ChangeKind::Renamed => FileChange::Renamed,
                },
                added: file.lines.map(|lines| lines.0),
                removed: file.lines.map(|lines| lines.1),
            })
            .collect(),
        total_files: changes.total_files,
        added: changes.added,
        removed: changes.removed,
    }
}

/// One line that Git answers in `directory`, which changes nothing there.
async fn git(directory: &Path, args: &[&str]) -> Option<String> {
    let (_keep_open, mut cancel) = tokio::sync::watch::channel(false);
    let outcome = run_scoped_readonly_git(
        GitReadScope::RepositoryConfig,
        args,
        directory,
        None,
        MAX_ANSWER_BYTES,
        GIT_TIMEOUT,
        &mut cancel,
    )
    .await;
    match outcome {
        GitRunOutcome::Success { stdout, .. } => {
            let line = String::from_utf8(stdout).ok()?.trim().to_owned();
            (!line.is_empty()).then_some(line)
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::super::{CapturedChanges, ChangedFile, Snapshot};
    use super::*;

    #[tokio::test]
    async fn only_paths_inside_the_repository_counts_and_the_commit_are_published() {
        let head = "a".repeat(40);
        let changes = Changes::Captured(CapturedChanges {
            base: "private-base".to_owned(),
            end: Snapshot {
                repository: "/Users/ann/private/app/.git".into(),
                commit: "private-snapshot".to_owned(),
                tree: "private-tree".to_owned(),
                head: Some(head.clone()),
                left_out: vec!["private.env".to_owned()],
            },
            files: vec![ChangedFile {
                path: "src/pay.rs".to_owned(),
                previous_path: None,
                kind: ChangeKind::Modified,
                lines: Some((3, 1)),
            }],
            total_files: 1,
            added: 3,
            removed: 1,
        });
        let text = "Done. I ran sigo attempt report --token sgr_0123456789abcdef";
        let claims = without_tokens(Claims::default());
        let published = report(text, claims, Vec::new(), &changes, None)
            .await
            .unwrap();
        let json = serde_json::to_string(&published).unwrap();
        assert!(
            !json.contains("private") && !json.contains("/Users"),
            "{json}"
        );
        assert!(!json.contains("sgr_0123"), "{json}");
        let Source::Recorded {
            commit,
            uncommitted,
            files,
            ..
        } = published.source
        else {
            panic!("recorded");
        };
        assert_eq!((commit, uncommitted), (Some(head), true));
        assert_eq!(files[0].path, "src/pay.rs");

        let why = "Could not read /Users/ann/private".to_owned();
        let source = source(&Changes::NotCaptured { why }, None).await;
        assert_eq!(
            serde_json::to_string(&source).unwrap(),
            r#"{"kind":"not_recorded"}"#
        );
    }

    #[tokio::test]
    async fn files_of_a_report_that_was_not_stored_are_removed() {
        let state = std::env::temp_dir().join(format!("sigo-report-files-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&state).unwrap();
        let handed = || {
            vec![HandedFile {
                name: "shot.png".to_owned(),
                content_type: "image/png".to_owned(),
                content: vec![1, 2, 3],
            }]
        };
        let count = || {
            std::fs::read_dir(state.join(REPORT_FILES_FOLDER))
                .unwrap()
                .count()
        };
        drop(StoredFiles::write(&state, handed()).await.unwrap());
        assert_eq!(count(), 0);
        let mut refused = StoredFiles::write(&state, handed()).await.unwrap();
        refused.keep();
        refused.discard();
        assert_eq!(count(), 0);
        let mut stored = StoredFiles::write(&state, handed()).await.unwrap();
        assert_eq!(stored.files[0].size, 3);
        stored.keep();
        drop(stored);
        assert_eq!(count(), 1);
        std::fs::remove_dir_all(state).unwrap();
    }
}
