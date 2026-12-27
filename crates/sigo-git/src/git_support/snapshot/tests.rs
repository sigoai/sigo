use std::collections::BTreeMap;
use std::process::Command;
use std::time::SystemTime;

use super::*;
use crate::git_support::run_scoped_readonly_git;

/// A repository on a branch, with a staged, an unstaged, a deleted, an untracked and an ignored file.
pub(in crate::git_support) struct Repo {
    pub(in crate::git_support) base: PathBuf,
    pub(in crate::git_support) root: PathBuf,
}

impl Repo {
    pub(in crate::git_support) fn empty() -> Self {
        let base = std::env::temp_dir().join(format!("sigo-snapshot-{}", uuid::Uuid::new_v4()));
        let repo = Self {
            root: base.join("repo"),
            base,
        };
        fs::create_dir_all(&repo.root).unwrap();
        fs::create_dir(repo.base.join("scratch")).unwrap();
        repo.git(&["init", "-q", "-b", "work"]);
        repo
    }

    pub(in crate::git_support) fn busy() -> Self {
        let repo = Self::empty();
        for name in ["same", "staged", "unstaged", "deleted", "both"] {
            repo.write(name, "one\n");
        }
        repo.write(".gitignore", "ignored\n");
        repo.git(&["add", "-A"]);
        repo.commit("init");
        repo.write("staged", "two\n");
        repo.write("both", "two\n");
        repo.git(&["add", "staged", "both"]);
        repo.write("both", "three\n");
        repo.write("unstaged", "two\n");
        fs::remove_file(repo.root.join("deleted")).unwrap();
        repo.write("new folder/untracked \u{4fee}", "new\n");
        repo.write("intended", "later\n");
        repo.git(&["add", "-N", "intended"]);
        repo.write("ignored", "secret\n");
        repo
    }

    pub(in crate::git_support) fn write(&self, name: &str, text: &str) {
        let path = self.root.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    pub(in crate::git_support) fn git(&self, args: &[&str]) -> String {
        let out = Command::new("git")
            .args(["-c", "user.name=Test", "-c", "user.email=test@example.com"])
            .args(args)
            .current_dir(&self.root)
            // Looking must not refresh the index that a test compares.
            .env("GIT_OPTIONAL_LOCKS", "0")
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    }

    pub(in crate::git_support) fn commit(&self, message: &str) {
        self.git(&["commit", "-q", "-m", message]);
    }

    pub(in crate::git_support) async fn snapshot(&self, name: &str) -> WorktreeSnapshot {
        self.snapshot_with(name, SnapshotLimits::default())
            .await
            .unwrap()
    }

    async fn snapshot_with(
        &self,
        name: &str,
        limits: SnapshotLimits,
    ) -> Result<WorktreeSnapshot, SnapshotError> {
        let scratch = self.base.join("scratch");
        let taken =
            snapshot_worktree(&self.root, name, &scratch, limits, Duration::from_secs(30)).await;
        assert_eq!(fs::read_dir(scratch).unwrap().count(), 0, "a file is left");
        taken
    }

    /// Everything a person or an agent could notice. Objects and Sigo's own refs are not in it.
    pub(in crate::git_support) fn observed(&self) -> Observed {
        let git_dir = self.root.join(self.git(&["rev-parse", "--git-dir"]).trim());
        let mut files = BTreeMap::new();
        collect(&self.root, &mut files);
        files.retain(|path, _| !path.starts_with(self.root.join(".git")));
        let mut kept = BTreeMap::new();
        collect(&git_dir, &mut kept);
        let common = self.git(&["rev-parse", "--git-common-dir"]);
        collect(&self.root.join(common.trim()), &mut kept);
        kept.retain(|path, _| {
            let path = path.to_string_lossy();
            !path.contains("/objects/") && !path.contains("/refs/sigo/")
        });
        Observed {
            files,
            kept,
            status: self.git(&["status", "--porcelain=v2", "--branch", "-z"]),
            staged: self.git(&["ls-files", "--stage", "-z"]),
            refs: self
                .git(&["for-each-ref"])
                .lines()
                .filter(|line| !line.contains("refs/sigo/"))
                .map(ToOwned::to_owned)
                .collect(),
            reflog: self.git(&["reflog", "--all"]),
        }
    }

    /// The files of a snapshot with their content.
    fn holds(&self, commit: &str) -> BTreeMap<String, String> {
        self.git(&["ls-tree", "-r", "-z", "--name-only", commit])
            .split('\0')
            .filter(|name| !name.is_empty())
            .map(|name| {
                let text = self.git(&["show", &format!("{commit}:{name}")]);
                (name.to_owned(), text)
            })
            .collect()
    }
}

impl Drop for Repo {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.base);
    }
}

pub(in crate::git_support) type Files = BTreeMap<PathBuf, (SystemTime, Vec<u8>)>;

#[derive(Debug, PartialEq)]
pub(in crate::git_support) struct Observed {
    pub(in crate::git_support) files: Files,
    kept: Files,
    pub(in crate::git_support) status: String,
    pub(in crate::git_support) staged: String,
    refs: Vec<String>,
    reflog: String,
}

fn collect(folder: &Path, into: &mut Files) {
    for entry in fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        let meta = fs::symlink_metadata(&path).unwrap();
        if meta.is_dir() {
            collect(&path, into);
        } else if meta.is_file() {
            into.insert(
                path.clone(),
                (meta.modified().unwrap(), fs::read(&path).unwrap()),
            );
        }
    }
}

fn expected_of_busy() -> BTreeMap<String, String> {
    [
        (".gitignore", "ignored\n"),
        ("both", "three\n"),
        ("intended", "later\n"),
        ("new folder/untracked \u{4fee}", "new\n"),
        ("same", "one\n"),
        ("staged", "two\n"),
        ("unstaged", "two\n"),
    ]
    .map(|(name, text)| (name.to_owned(), text.to_owned()))
    .into()
}

#[tokio::test]
async fn a_snapshot_has_all_work_and_changes_nothing_that_anybody_sees() {
    let repo = Repo::busy();
    // Even a user who logs every ref gets no reflog for it.
    repo.git(&["config", "core.logAllRefUpdates", "always"]);
    let before = repo.observed();
    let taken = repo.snapshot("attempts/a1/start").await;
    assert_eq!(repo.observed(), before);

    assert_eq!(repo.holds(&taken.commit), expected_of_busy());
    assert_eq!(taken.left_out, [""; 0]);
    let head = repo.git(&["rev-parse", "HEAD"]).trim().to_owned();
    assert_eq!(taken.head.as_deref(), Some(head.as_str()));
    let kept = repo.git(&[
        "rev-parse",
        "refs/sigo/attempts/a1/start",
        "refs/sigo/attempts/a1/start^",
    ]);
    assert_eq!(kept.lines().collect::<Vec<_>>(), [&taken.commit, &head]);
}

#[tokio::test]
async fn a_linked_worktree_is_recorded_without_a_trace_in_it_or_in_its_repository() {
    let main = Repo::busy();
    let base = main.base.join("linked");
    fs::create_dir_all(base.join("scratch")).unwrap();
    let linked = base.join("repo");
    main.git(&[
        "worktree",
        "add",
        "-q",
        "--detach",
        linked.to_str().unwrap(),
    ]);
    let repo = Repo { base, root: linked };
    repo.write("same", "changed\n");
    repo.git(&["add", "same"]);
    repo.write("untracked", "new\n");
    let before = (main.observed(), repo.observed());
    let taken = repo.snapshot("attempts/a1/start").await;
    assert_eq!((main.observed(), repo.observed()), before);
    let holds = repo.holds(&taken.commit);
    assert_eq!(holds["same"], "changed\n");
    assert_eq!(holds["untracked"], "new\n");

    // Once the worktree is gone, its repository still has the snapshot.
    let path = repo.root.to_str().unwrap();
    main.git(&["worktree", "remove", "--force", path]);
    main.git(&["gc", "-q", "--prune=now"]);
    let (_keep_open, mut cancel) = watch::channel(false);
    let outcome = run_scoped_readonly_git(
        GitReadScope::RepositoryFolder,
        &["diff", "--name-only", "HEAD", &taken.commit],
        &taken.repository,
        None,
        64 * 1024,
        Duration::from_secs(20),
        &mut cancel,
    )
    .await;
    let GitRunOutcome::Success { stdout, .. } = outcome else {
        panic!("{outcome:?}");
    };
    assert_eq!(String::from_utf8(stdout).unwrap(), "same\nuntracked\n");
}

/// Git before 2.44 treats every `.git` folder like the bare repository here.
#[tokio::test]
async fn a_bare_repository_is_read_only_when_it_is_named() {
    let main = Repo::busy();
    let bare = main.base.join("bare.git");
    let linked = main.base.join("linked");
    let folder = |path: &Path| path.to_str().unwrap().to_owned();
    main.git(&["clone", "-q", "--bare", ".", &folder(&bare)]);
    let git_dir = format!("--git-dir={}", folder(&bare));
    main.git(&[&git_dir, "worktree", "add", "-q", &folder(&linked), "work"]);
    fs::write(linked.join("new"), "new\n").unwrap();
    let limits = SnapshotLimits::default();
    let scratch = main.base.join("scratch");
    let taken = snapshot_worktree(&linked, "a", &scratch, limits, Duration::from_secs(20))
        .await
        .unwrap();
    assert_eq!(
        fs::canonicalize(&taken.repository).unwrap(),
        fs::canonicalize(&bare).unwrap()
    );

    let (_keep_open, mut cancel) = watch::channel(false);
    let mut read = async |scope| {
        run_scoped_readonly_git(
            scope,
            &["diff", "--name-only", "work", &taken.commit],
            &taken.repository,
            None,
            64 * 1024,
            Duration::from_secs(20),
            &mut cancel,
        )
        .await
    };
    let found = read(GitReadScope::CommittedData).await;
    assert!(matches!(found, GitRunOutcome::Failed { .. }), "{found:?}");
    let named = read(GitReadScope::RepositoryFolder).await;
    let GitRunOutcome::Success { stdout, .. } = named else {
        panic!("{named:?}");
    };
    assert_eq!(String::from_utf8(stdout).unwrap(), "new\n");
}

#[tokio::test]
async fn work_that_was_committed_meanwhile_is_in_the_difference() {
    let repo = Repo::busy();
    let start = repo.snapshot("attempts/a1/start").await;
    repo.git(&["add", "-A"]);
    repo.write("committed", "by the agent\n");
    repo.git(&["add", "committed"]);
    repo.commit("work");
    repo.git(&["checkout", "-q", "-b", "other"]);
    repo.write("loose", "not committed\n");
    let end = repo.snapshot("attempts/a1/end").await;

    let (_keep_open, mut cancel) = watch::channel(false);
    let outcome = run_scoped_readonly_git(
        GitReadScope::CommittedData,
        &["diff", "--name-status", &start.commit, &end.commit],
        &repo.root,
        None,
        64 * 1024,
        Duration::from_secs(20),
        &mut cancel,
    )
    .await;
    let GitRunOutcome::Success { stdout, .. } = outcome else {
        panic!("{outcome:?}");
    };
    assert_eq!(
        String::from_utf8(stdout).unwrap(),
        "A\tcommitted\nA\tloose\n"
    );
}

#[tokio::test]
async fn an_unborn_branch_and_a_conflict_can_be_recorded() {
    let repo = Repo::empty();
    repo.write("first", "one\n");
    let taken = repo.snapshot("a").await;
    assert_eq!(taken.head, None);
    assert_eq!(repo.holds(&taken.commit)["first"], "one\n");

    let repo = Repo::empty();
    repo.write("file", "base\n");
    repo.git(&["add", "-A"]);
    repo.commit("base");
    repo.git(&["checkout", "-q", "-b", "theirs"]);
    repo.write("file", "theirs\n");
    repo.git(&["commit", "-qam", "theirs"]);
    repo.git(&["checkout", "-q", "work"]);
    repo.write("file", "ours\n");
    repo.git(&["commit", "-qam", "ours"]);
    let merged = Command::new("git")
        .args(["-c", "user.name=T", "-c", "user.email=t@example.com"])
        .args(["merge", "-q", "theirs"])
        .current_dir(&repo.root)
        .output()
        .unwrap();
    assert!(!merged.status.success());
    let before = repo.observed();
    let taken = repo.snapshot("a").await;
    assert_eq!(repo.observed(), before);
    assert!(repo.holds(&taken.commit)["file"].contains("<<<<<<<"));
}

/// Somebody else holds the lock of the index, as during a commit.
#[tokio::test]
async fn a_locked_index_does_not_stop_it() {
    let repo = Repo::busy();
    fs::write(repo.root.join(".git/index.lock"), "").unwrap();
    let taken = repo.snapshot("a").await;
    assert_eq!(repo.holds(&taken.commit), expected_of_busy());
}

/// Git compares times first. A change right after the last `git add`, of the same size, still counts.
#[tokio::test]
async fn a_change_in_the_same_moment_as_the_index_is_seen() {
    let repo = Repo::empty();
    // Not now: Git may compare whole seconds, and then the copy would have the same time anyway.
    let moment = SystemTime::now() - Duration::from_hours(1);
    let set_time = |name: &str| {
        let file = fs::File::options().write(true).open(repo.root.join(name));
        file.unwrap().set_modified(moment).unwrap();
    };
    repo.write("file", "one\n");
    set_time("file");
    repo.git(&["add", "-A"]);
    repo.commit("init");
    // Otherwise the time of the inode gives the change away.
    repo.git(&["config", "core.trustctime", "false"]);
    repo.write("file", "two\n");
    set_time("file");
    set_time(".git/index");
    let taken = repo.snapshot("a").await;
    assert_eq!(repo.holds(&taken.commit)["file"], "two\n");
}

#[tokio::test]
async fn commands_of_the_repository_do_not_run_and_those_of_the_user_are_not_its_own() {
    let repo = Repo::busy();
    let marker = repo.base.join("ran");
    let touch = format!("touch '{}'; cat", marker.display());
    repo.write(".gitattributes", "* filter=evil\n");
    for (key, value) in [
        ("filter.evil.clean", touch.as_str()),
        ("filter.evil.required", "true"),
        ("core.fsmonitor", &touch),
        ("core.safecrlf", "true"),
        ("commit.gpgSign", "true"),
        ("gpg.program", &touch),
        ("core.splitIndex", "true"),
    ] {
        repo.git(&["config", key, value]);
    }
    let hooks = repo.root.join(".git/hooks");
    fs::create_dir_all(&hooks).unwrap();
    for hook in ["reference-transaction", "post-index-change", "pre-commit"] {
        let path = hooks.join(hook);
        fs::write(&path, format!("#!/bin/sh\ntouch '{}'\n", marker.display())).unwrap();
        #[cfg(unix)]
        fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    }
    let taken = repo.snapshot("a").await;
    assert!(!marker.exists(), "a command of the repository ran");
    let shared = |name: &str| name.starts_with("sharedindex");
    let mut left = fs::read_dir(repo.root.join(".git")).unwrap();
    assert!(!left.any(|it| shared(it.unwrap().file_name().to_str().unwrap())));
    fs::remove_file(repo.root.join(".gitattributes")).unwrap();
    assert_eq!(repo.holds(&taken.commit)["unstaged"], "two\n");
}

#[tokio::test]
async fn what_is_too_large_or_a_repository_of_its_own_is_left_out_by_name() {
    let repo = Repo::busy();
    repo.write("large", &"x".repeat(2000));
    repo.write("inner/file", "x\n");
    let inner = repo.root.join("inner");
    let made = Command::new("git")
        .args(["init", "-q"])
        .current_dir(&inner)
        .status()
        .unwrap();
    assert!(made.success());
    let limits = SnapshotLimits {
        file_bytes: 1000,
        ..SnapshotLimits::default()
    };
    let taken = repo.snapshot_with("a", limits).await.unwrap();
    assert_eq!(taken.left_out, ["inner/", "large"]);
    assert_eq!(repo.holds(&taken.commit), expected_of_busy());

    // Changes of files that Git knows come before new ones.
    let limits = SnapshotLimits {
        files: 4,
        ..SnapshotLimits::default()
    };
    let taken = repo.snapshot_with("b", limits).await.unwrap();
    let holds = repo.holds(&taken.commit);
    assert_eq!(holds["unstaged"], "two\n");
    assert!(!holds.contains_key("large"));
}

#[tokio::test]
async fn a_place_without_a_repository_says_so() {
    let repo = Repo::busy();
    fs::remove_dir_all(repo.root.join(".git")).unwrap();
    let refused = repo.snapshot_with("a", SnapshotLimits::default()).await;
    assert!(
        matches!(refused, Err(SnapshotError::NoRepository)),
        "{refused:?}"
    );
}

#[tokio::test]
async fn only_a_plain_name_below_the_private_refs_is_taken() {
    let repo = Repo::busy();
    let before = repo.observed();
    for name in ["", "../heads/work", "a b", "a\n"] {
        let refused = repo.snapshot_with(name, SnapshotLimits::default()).await;
        assert!(refused.is_err(), "{name:?}");
    }
    assert_eq!(repo.observed(), before);
}

#[tokio::test]
async fn a_snapshot_can_be_made_a_worktree_again() {
    let repo = Repo::busy();
    let taken = repo.snapshot("a").await;
    let before = repo.observed();
    let path = repo.base.join("again");
    let head = taken.head.as_deref().unwrap();
    let made = crate::git_support::restore_worktree(
        &repo.root,
        path.to_str().unwrap(),
        &taken.commit,
        head,
        Duration::from_secs(30),
    );
    assert!(matches!(made.await, GitRunOutcome::Success { .. }));

    let scratch = repo.base.join("scratch");
    let limits = SnapshotLimits::default();
    let again = snapshot_worktree(&path, "b", &scratch, limits, Duration::from_secs(30));
    let again = again.await.unwrap();
    assert_eq!((again.tree, again.head), (taken.tree, taken.head));
    assert!(path.join("new folder/untracked \u{4fee}").exists());
    // Nothing of the owner's own checkout moved.
    let after = repo.observed();
    assert_eq!(
        (after.files, after.status, after.staged),
        (before.files, before.status, before.staged)
    );
}
