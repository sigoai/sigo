//! Reconcile completed observations with the last visible cycle, without I/O.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::PathBuf;

use sigo_types::patch::Patch;

use crate::RootHandle;
use crate::model::{
    ChangeEntry, ChangeStatus, ChangesSnapshot, ChangesSummary, ChangesUnavailableReason,
    WatchEventKind, WatchFileChange,
};
use crate::watch::{
    FILES_WATCH_MAX_DIRS_PER_EVENT, FILES_WATCH_MAX_FILES_PER_EVENT, WatchNotification,
    parent_relative_dir,
};

pub(super) enum Observation {
    Disconnected,
    Connected {
        changes: Option<Result<ChangesSnapshot, ChangesUnavailableReason>>,
        branch: Patch<Option<String>>,
        // An unreadable path retains its previous fingerprint. Only a confirmed missing
        // file produces a deletion.
        fingerprints: BTreeMap<String, Option<String>>,
    },
}

#[derive(Default)]
pub(super) struct Baseline {
    snapshot: Option<ChangesSnapshot>,
    entries: HashMap<String, ChangeEntry>,
    branch: Option<String>,
    fingerprints: HashMap<String, String>,
    established: bool,
    seq: u64,
}

#[derive(Default)]
struct Changes {
    files: BTreeMap<String, WatchEventKind>,
    branch: Patch<Option<String>>,
    snapshot_changed: bool,
}

impl Baseline {
    pub(super) fn new(branch: Option<String>) -> Self {
        Self {
            branch,
            ..Self::default()
        }
    }

    pub(super) fn reconcile(
        &mut self,
        root: &RootHandle,
        root_path: PathBuf,
        observation: Observation,
    ) -> (Option<ChangesSnapshot>, Option<WatchNotification>) {
        let mut changes = Changes::default();
        let snapshot = match observation {
            Observation::Disconnected => Some(build_unavailable_snapshot(
                root,
                self.snapshot.as_ref(),
                ChangesUnavailableReason::Failed,
            )),
            Observation::Connected {
                changes: result,
                branch,
                fingerprints,
            } => {
                if let Patch::Set(branch) = branch {
                    if self.established && self.branch != branch {
                        changes.branch = Patch::Set(branch.clone());
                    }
                    self.branch = branch;
                }
                let snapshot = match result {
                    Some(Ok(snapshot)) => {
                        changes.snapshot_changed =
                            self.established && self.snapshot.as_ref() != Some(&snapshot);
                        let entries = snapshot
                            .entries
                            .iter()
                            .map(|entry| (entry.path.clone(), entry.clone()))
                            .collect();
                        if self.established {
                            compare_entries(&self.entries, &entries, &mut changes.files);
                        }
                        self.entries = entries;
                        Some(snapshot)
                    }
                    Some(Err(reason)) => Some(build_unavailable_snapshot(
                        root,
                        self.snapshot.as_ref(),
                        reason,
                    )),
                    None => None,
                };
                self.fingerprints
                    .retain(|path, _| fingerprints.contains_key(path));
                for (path, fingerprint) in fingerprints {
                    let Some(fingerprint) = fingerprint else {
                        continue;
                    };
                    let kind = if fingerprint == "missing" {
                        WatchEventKind::Delete
                    } else {
                        WatchEventKind::Update
                    };
                    if let Some(previous) = self.fingerprints.get(&path)
                        && previous != &fingerprint
                    {
                        changes.files.insert(path.clone(), kind);
                    }
                    self.fingerprints.insert(path, fingerprint);
                }
                snapshot
            }
        };
        self.established = true;
        let snapshot = snapshot.filter(|snapshot| self.snapshot.as_ref() != Some(snapshot));
        if let Some(snapshot) = &snapshot {
            self.snapshot = Some(snapshot.clone());
        }
        let notice = changes.notification(root, root_path, self.seq.saturating_add(1));
        if let Some(notice) = &notice {
            self.seq = notice.seq;
        }
        (snapshot, notice)
    }
}

fn compare_entries(
    previous: &HashMap<String, ChangeEntry>,
    next: &HashMap<String, ChangeEntry>,
    files: &mut BTreeMap<String, WatchEventKind>,
) {
    for (path, entry) in next {
        if previous.get(path) == Some(entry) {
            continue;
        }
        let kind = match entry.status {
            ChangeStatus::Deleted => WatchEventKind::Delete,
            ChangeStatus::Added if !previous.contains_key(path) => WatchEventKind::Create,
            _ => WatchEventKind::Update,
        };
        files.insert(path.clone(), kind);
    }
    for path in previous.keys() {
        if !next.contains_key(path) {
            files.entry(path.clone()).or_insert(WatchEventKind::Update);
        }
    }
}

impl Changes {
    fn notification(
        self,
        root: &RootHandle,
        root_path: PathBuf,
        seq: u64,
    ) -> Option<WatchNotification> {
        if self.files.is_empty() && !self.branch.is_set() && !self.snapshot_changed {
            return None;
        }
        let total_files = self.files.len();
        let files: Vec<_> = self
            .files
            .into_iter()
            .take(FILES_WATCH_MAX_FILES_PER_EVENT)
            .map(|(path, kind)| WatchFileChange { path, kind })
            .collect();
        let dirs: BTreeSet<_> = files
            .iter()
            .map(|file| parent_relative_dir(&file.path).to_owned())
            .collect();
        let overflow = total_files > FILES_WATCH_MAX_FILES_PER_EVENT
            || dirs.len() > FILES_WATCH_MAX_DIRS_PER_EVENT;
        Some(WatchNotification {
            root_handle: root.clone(),
            root_path,
            seq,
            dirs: dirs
                .into_iter()
                .take(FILES_WATCH_MAX_DIRS_PER_EVENT)
                .collect(),
            files,
            git_meta_changed: self.branch.is_set(),
            changes_changed: true,
            branch: match self.branch {
                Patch::Keep => None,
                Patch::Set(branch) => Some(branch),
            },
            overflow,
        })
    }
}

fn build_unavailable_snapshot(
    root_handle: &RootHandle,
    previous: Option<&ChangesSnapshot>,
    reason: ChangesUnavailableReason,
) -> ChangesSnapshot {
    if let Some(prev) = previous {
        return ChangesSnapshot {
            root: root_handle.clone(),
            is_git_repo: prev.is_git_repo,
            entries: prev.entries.clone(),
            summary: prev.summary,
            truncated: prev.truncated,
            unavailable_reason: Some(reason),
        };
    }
    ChangesSnapshot {
        root: root_handle.clone(),
        is_git_repo: true,
        entries: Vec::new(),
        summary: ChangesSummary {
            file_count: 0,
            added: 0,
            removed: 0,
        },
        truncated: false,
        unavailable_reason: Some(reason),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn observation(branch: Patch<Option<String>>, fingerprint: Option<&str>) -> Observation {
        Observation::Connected {
            changes: None,
            branch,
            fingerprints: BTreeMap::from([("src/file".into(), fingerprint.map(str::to_owned))]),
        }
    }

    #[test]
    fn unreadable_files_retain_the_last_fingerprint_and_branch_updates_are_explicit() {
        let root = "root".parse().unwrap();
        let mut baseline = Baseline::default();
        let mut reconcile = |reading| baseline.reconcile(&root, "/remote".into(), reading).1;
        assert!(reconcile(observation(Patch::Set(Some("main".into())), Some("old"))).is_none());
        assert!(reconcile(observation(Patch::Keep, None)).is_none());
        let notice = reconcile(observation(Patch::Set(None), Some("missing"))).unwrap();
        assert_eq!(notice.seq, 1);
        assert_eq!(notice.branch, Some(None));
        assert_eq!(notice.files[0].kind, WatchEventKind::Delete);
        assert!(reconcile(observation(Patch::Keep, Some("missing"))).is_none());
        let notice = reconcile(observation(Patch::Keep, Some("new"))).unwrap();
        assert_eq!(notice.seq, 2);
        assert_eq!(notice.branch, None);
        assert_eq!(notice.files[0].kind, WatchEventKind::Update);
    }

    #[test]
    fn recovery_keeps_the_last_entries_and_emits_only_real_changes() {
        let root: RootHandle = "root".parse().unwrap();
        let mut snapshot =
            build_unavailable_snapshot(&root, None, ChangesUnavailableReason::Failed);
        snapshot.unavailable_reason = None;
        snapshot.entries.push(ChangeEntry {
            path: "saved".into(),
            status: ChangeStatus::Added,
            untracked: true,
            added: Some(1),
            removed: None,
            binary: false,
        });
        let connected = || Observation::Connected {
            changes: Some(Ok(snapshot.clone())),
            branch: Patch::Keep,
            fingerprints: BTreeMap::new(),
        };
        let mut baseline = Baseline::default();
        let mut reconcile = |reading| baseline.reconcile(&root, "/remote".into(), reading);
        assert!(reconcile(connected()).1.is_none());
        let (unavailable, notice) = reconcile(Observation::Disconnected);
        assert_eq!(unavailable.unwrap().entries, snapshot.entries);
        assert!(notice.is_none());
        assert!(reconcile(Observation::Disconnected).0.is_none());
        let (recovered, notice) = reconcile(connected());
        assert_eq!(recovered, Some(snapshot));
        let notice = notice.unwrap();
        assert_eq!(notice.seq, 1);
        assert!(notice.files.is_empty());
    }

    #[test]
    fn notices_are_sorted_and_capped_before_publication() {
        let mut changes = Changes::default();
        for index in (0..=FILES_WATCH_MAX_FILES_PER_EVENT).rev() {
            changes
                .files
                .insert(format!("dir-{index:05}/file"), WatchEventKind::Create);
        }
        let notice = changes
            .notification(&"root".parse().unwrap(), "/remote".into(), 1)
            .unwrap();
        assert!(notice.overflow);
        assert_eq!(notice.files.len(), FILES_WATCH_MAX_FILES_PER_EVENT);
        assert!(
            notice
                .files
                .windows(2)
                .all(|pair| pair[0].path < pair[1].path)
        );
        assert!(notice.dirs.len() <= FILES_WATCH_MAX_DIRS_PER_EVENT);
        assert!(notice.dirs.windows(2).all(|pair| pair[0] < pair[1]));
    }
}
