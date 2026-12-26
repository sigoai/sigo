use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use sigo_explainer_capture::explainer_sources::{
    SourceChangeKind, SourceError, compare_sources, read_source_diff, read_source_origin,
};
use tokio::sync::watch;

struct Repository(PathBuf);

impl Repository {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("sigo-explainer-git-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        let repo = Self(path);
        repo.git(&["init", "-b", "main"]);
        repo.git(&["config", "user.name", "Sigo"]);
        repo.git(&["config", "user.email", "test@example.invalid"]);
        repo.git(&["config", "commit.gpgSign", "false"]);
        repo.git(&[
            "remote",
            "add",
            "origin",
            "https://fixture-user:fixture-password@example.invalid/code/repo.git",
        ]);
        repo
    }

    fn git(&self, args: &[&str]) -> String {
        let output = Command::new("git")
            .args(args)
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap())
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .current_dir(&self.0)
            .output()
            .unwrap();
        assert!(output.status.success(), "{args:?}: {:?}", output.stderr);
        String::from_utf8(output.stdout).unwrap().trim().into()
    }

    fn write(&self, path: &str, contents: &str) {
        fs::write(self.0.join(path), contents).unwrap();
    }

    fn commit(&self, message: &str) -> String {
        self.git(&["add", "-A"]);
        self.git(&["commit", "-m", message]);
        self.git(&["rev-parse", "HEAD"])
    }

    fn set_default(&self, commit: &str) {
        self.git(&["update-ref", "refs/remotes/origin/main", commit]);
        self.git(&[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/main",
        ]);
    }

    fn root(&self) -> &Path {
        &self.0
    }
}

impl Drop for Repository {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[tokio::test]
async fn compares_the_local_default_ref_instead_of_the_worktree_or_feature_head() {
    let repo = Repository::new();
    repo.write("literal 🧪 [*].rs", "baseline\n");
    repo.write("unchanged", "same\n");
    repo.commit("baseline");
    let (_cancel_tx, mut cancel) = watch::channel(false);
    let baseline = read_source_origin(
        repo.root(),
        None,
        &["literal 🧪 [*].rs".into(), "unchanged".into()],
        &mut cancel,
    )
    .await
    .unwrap();

    repo.write("literal 🧪 [*].rs", "default branch\n");
    let target = repo.commit("default changes");
    repo.set_default(&target);
    repo.git(&["switch", "-c", "feature"]);
    repo.write("unchanged", "feature branch only\n");
    repo.commit("feature changes");
    repo.write("literal 🧪 [*].rs", "uncommitted worktree\n");

    let result = compare_sources(repo.root(), &baseline, &mut cancel)
        .await
        .unwrap();
    assert_eq!(result.target_commit, target);
    assert_eq!(result.branch, "main");
    assert_eq!(result.total, 2);
    assert_eq!(result.changes.len(), 1);
    assert_eq!(result.changes[0].path, "literal 🧪 [*].rs");
    assert_eq!(result.changes[0].kind, SourceChangeKind::Modified);
    assert_eq!(result.changes[0].added, Some(1));
}

#[tokio::test]
async fn reports_a_rename_and_deletion_and_opens_the_pinned_diff_after_the_branch_moves() {
    let repo = Repository::new();
    let original = "old [name].rs";
    repo.write(
        original,
        "first line\nsecond line\nthird line\nfourth line\nold text\n",
    );
    repo.write("deleted", "deleted content\n");
    let commit = repo.commit("baseline");
    let (_cancel_tx, mut cancel) = watch::channel(false);
    let inputs = [original.into(), "deleted".into()];
    let baseline = read_source_origin(repo.root(), Some(&commit), &inputs, &mut cancel)
        .await
        .unwrap();
    assert_eq!(
        compare_sources(repo.root(), &baseline, &mut cancel)
            .await
            .unwrap_err(),
        SourceError::DefaultBranchUnavailable
    );

    repo.git(&["mv", original, "new name.rs"]);
    repo.write(
        "new name.rs",
        "first line\nsecond line\nthird line\nfourth line\npinned text\n",
    );
    fs::remove_file(repo.root().join("deleted")).unwrap();
    let target = repo.commit("renamed and deleted the listed files");
    repo.set_default(&target);
    let result = compare_sources(repo.root(), &baseline, &mut cancel)
        .await
        .unwrap();
    assert_eq!(result.changes.len(), 2);
    let rename = &result.changes[0];
    assert_eq!(rename.kind, SourceChangeKind::Renamed);
    assert_eq!(rename.new_path.as_deref(), Some("new name.rs"));
    assert_eq!((rename.added, rename.removed), (Some(1), Some(1)));
    assert_eq!(result.changes[1].kind, SourceChangeKind::Deleted);
    assert_eq!(result.changes[1].removed, Some(1));

    repo.write("new name.rs", "later changes\n");
    let newer = repo.commit("advanced the default branch");
    repo.set_default(&newer);
    let diff = read_source_diff(repo.root(), &baseline, &target, original, &mut cancel)
        .await
        .unwrap();
    assert_eq!(diff.added, 1);
    assert!(format!("{:?}", diff.hunks).contains("pinned text"));
    assert!(!format!("{:?}", diff.hunks).contains("later changes"));
}

#[tokio::test]
async fn verifies_repository_identity_before_using_another_checkout() {
    let original = Repository::new();
    original.write("source.rs", "from baseline\n");
    original.commit("baseline");
    let (_cancel_tx, mut cancel) = watch::channel(false);
    let baseline = read_source_origin(original.root(), None, &["source.rs".into()], &mut cancel)
        .await
        .unwrap();
    assert!(baseline.identity.is_some());

    let checkout = Repository(
        std::env::temp_dir().join(format!("sigo-explainer-alternate-{}", uuid::Uuid::new_v4())),
    );
    fs::create_dir(checkout.root()).unwrap();
    original.git(&[
        "clone",
        "--local",
        original.root().to_str().unwrap(),
        checkout.root().to_str().unwrap(),
    ]);
    checkout.git(&["config", "user.name", "Sigo"]);
    checkout.git(&["config", "user.email", "test@example.invalid"]);
    checkout.git(&[
        "remote",
        "set-url",
        "origin",
        "git@example.invalid:code/repo.git",
    ]);
    checkout.write("source.rs", "known default branch\n");
    let target = checkout.commit("changed");
    checkout.set_default(&target);
    let compared = compare_sources(checkout.root(), &baseline, &mut cancel)
        .await
        .unwrap();
    assert_eq!(compared.target_commit, target);
    assert_eq!(compared.changes.len(), 1);

    // The same path and baseline commit cannot identify a different repository.
    checkout.git(&[
        "remote",
        "set-url",
        "origin",
        "https://example.invalid/Code/repo.git",
    ]);
    assert_eq!(
        compare_sources(checkout.root(), &baseline, &mut cancel)
            .await
            .unwrap_err(),
        SourceError::RepositoryUnavailable,
    );
}

#[tokio::test]
async fn deleted_file_replaced_by_directory_does_not_leak_nested_files() {
    let repo = Repository::new();
    fs::create_dir_all(repo.root().join("src")).unwrap();
    repo.write("src/foo", "original listed file\n");
    repo.commit("baseline");
    let (_cancel_tx, mut cancel) = watch::channel(false);
    let baseline = read_source_origin(repo.root(), None, &["src/foo".into()], &mut cancel)
        .await
        .unwrap();

    fs::remove_file(repo.root().join("src/foo")).unwrap();
    fs::create_dir(repo.root().join("src/foo")).unwrap();
    repo.write("src/foo/secret.txt", "top-secret-unlisted-data\n");
    repo.write("src/foo/oversized.txt", &"x\n".repeat(300 * 1024));
    let target = repo.commit("replace file with directory");
    repo.set_default(&target);

    let comparison = compare_sources(repo.root(), &baseline, &mut cancel)
        .await
        .unwrap();
    assert_eq!(comparison.changes.len(), 1);
    assert_eq!(comparison.changes[0].path, "src/foo");
    assert_eq!(comparison.changes[0].kind, SourceChangeKind::Deleted);

    let diff = read_source_diff(repo.root(), &baseline, &target, "src/foo", &mut cancel)
        .await
        .unwrap();
    assert_eq!(diff.added, 0);
    assert_eq!(diff.removed, 1);
    let rendered = format!("{:?}", diff.hunks);
    assert!(rendered.contains("original listed file"));
    assert!(!rendered.contains("secret.txt"));
    assert!(!rendered.contains("top-secret-unlisted-data"));
    assert!(!rendered.contains("oversized.txt"));
}

#[tokio::test]
async fn unrelated_multi_remote_checkout_reports_repository_unavailable() {
    let (_cancel_tx, mut cancel) = watch::channel(false);

    let with_remote = Repository::new();
    with_remote.write("source.rs", "baseline\n");
    with_remote.commit("baseline");
    let baseline_with_identity =
        read_source_origin(with_remote.root(), None, &["source.rs".into()], &mut cancel)
            .await
            .unwrap();
    assert!(baseline_with_identity.identity.is_some());

    let local_only = Repository::new();
    local_only.git(&["remote", "remove", "origin"]);
    local_only.write("source.rs", "baseline\n");
    local_only.commit("baseline");
    let baseline_without_identity =
        read_source_origin(local_only.root(), None, &["source.rs".into()], &mut cancel)
            .await
            .unwrap();
    assert!(baseline_without_identity.identity.is_none());

    let unrelated = Repository::new();
    unrelated.git(&["remote", "remove", "origin"]);
    unrelated.git(&[
        "remote",
        "add",
        "upstream",
        "https://example.invalid/other/upstream.git",
    ]);
    unrelated.git(&[
        "remote",
        "add",
        "fork",
        "https://example.invalid/other/fork.git",
    ]);
    unrelated.write("other.rs", "unrelated\n");
    unrelated.commit("unrelated");

    assert_eq!(
        compare_sources(unrelated.root(), &baseline_with_identity, &mut cancel)
            .await
            .unwrap_err(),
        SourceError::RepositoryUnavailable,
    );
    assert_eq!(
        compare_sources(unrelated.root(), &baseline_without_identity, &mut cancel)
            .await
            .unwrap_err(),
        SourceError::RepositoryUnavailable,
    );
}
