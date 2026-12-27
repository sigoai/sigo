use std::fs;

use super::*;
use crate::git_support::WorktreeSnapshot;
use crate::git_support::snapshot::tests::Repo;

const TIMEOUT: Duration = Duration::from_secs(30);

fn state(taken: &WorktreeSnapshot) -> TreeState<'_> {
    TreeState {
        tree: &taken.tree,
        head: taken.head.as_deref(),
    }
}

/// The branch that was made, or `None` when one had the work already.
async fn put(repo: &Repo, taken: &WorktreeSnapshot) -> Option<String> {
    put_on_a_branch(
        &taken.repository,
        state(taken),
        "fix-login",
        "Fix login",
        TIMEOUT,
    )
    .await
    .unwrap_or_else(|error| panic!("{error} in {}", repo.root.display()))
}

async fn has(taken: &WorktreeSnapshot) -> bool {
    is_on_a_branch(&taken.repository, state(taken), TIMEOUT)
        .await
        .unwrap()
}

fn line(repo: &Repo, args: &[&str]) -> String {
    repo.git(args).trim().to_owned()
}

fn branches(repo: &Repo) -> String {
    line(repo, &["branch", "--format=%(refname:short)"])
}

#[tokio::test]
async fn uncommitted_work_becomes_one_commit_and_nobody_sees_a_change_in_the_files() {
    let repo = Repo::busy();
    repo.git(&["config", "user.name", "Ada"]);
    repo.git(&["config", "user.email", "ada@example.com"]);
    let taken = repo.snapshot("a").await;
    // What comes later was not accepted.
    repo.write("later", "more\n");
    let before = repo.observed();
    assert!(!has(&taken).await);

    assert_eq!(put(&repo, &taken).await.as_deref(), Some("sigo/fix-login"));

    let after = repo.observed();
    assert_eq!(
        (after.files, after.status, after.staged),
        (before.files, before.status, before.staged)
    );
    let shown = line(
        &repo,
        &[
            "log",
            "-1",
            "--format=%T %P|%an <%ae>|%cn <%ce>|%B",
            "sigo/fix-login",
        ],
    );
    let head = taken.head.as_deref().unwrap();
    let ada = "Ada <ada@example.com>";
    assert_eq!(
        shown,
        format!("{} {head}|{ada}|{ada}|Fix login", taken.tree)
    );
    assert!(has(&taken).await);
}

#[tokio::test]
async fn committed_work_gets_a_branch_and_no_second_commit() {
    let repo = Repo::busy();
    repo.git(&["checkout", "-q", "--detach"]);
    repo.git(&["add", "-A"]);
    repo.commit("by the agent");
    let taken = repo.snapshot("a").await;
    assert!(!has(&taken).await, "a detached commit is on no branch");
    assert_eq!(put(&repo, &taken).await.as_deref(), Some("sigo/fix-login"));
    assert_eq!(
        line(&repo, &["rev-parse", "sigo/fix-login"]),
        taken.head.unwrap()
    );
}

#[tokio::test]
async fn work_that_a_branch_has_gets_no_other_one() {
    let repo = Repo::busy();
    repo.git(&["add", "-A"]);
    repo.commit("on the branch work");
    let taken = repo.snapshot("a").await;
    // Also below its tip, and when only a remote-tracking branch is left.
    repo.git(&["commit", "-q", "--allow-empty", "-m", "more"]);
    assert_eq!(put(&repo, &taken).await, None);
    repo.git(&["update-ref", "refs/remotes/origin/work", "HEAD"]);
    repo.git(&["checkout", "-q", "--orphan", "other"]);
    repo.git(&["branch", "-qD", "work"]);
    assert!(has(&taken).await);
    assert_eq!(put(&repo, &taken).await, None);
    assert_eq!(branches(&repo), "");
}

/// Sigo died after Git had made the branch, and before it noted that.
#[tokio::test]
async fn a_repeated_call_finds_its_branch_also_when_the_owner_went_on_there() {
    let repo = Repo::busy();
    let taken = repo.snapshot("a").await;
    let made = put(&repo, &taken).await;
    assert_eq!(put(&repo, &taken).await, made);
    repo.git(&["symbolic-ref", "HEAD", "refs/heads/sigo/fix-login"]);
    repo.git(&["commit", "-q", "--allow-empty", "-m", "more"]);
    let tip = line(&repo, &["rev-parse", "sigo/fix-login"]);
    assert_eq!(put(&repo, &taken).await, made);
    assert_eq!(line(&repo, &["rev-parse", "sigo/fix-login"]), tip);
    assert_eq!(branches(&repo), "sigo/fix-login\nwork");
}

#[tokio::test]
async fn work_before_the_first_commit_gets_a_branch_too() {
    let repo = Repo::empty();
    repo.write("first", "one\n");
    let taken = repo.snapshot("a").await;
    assert!(!has(&taken).await);
    let made = put(&repo, &taken).await;
    assert_eq!(made.as_deref(), Some("sigo/fix-login"));
    assert_eq!(
        line(&repo, &["log", "--format=%T|%P", "sigo/fix-login"]),
        format!("{}|", taken.tree)
    );
    assert_eq!(put(&repo, &taken).await, made);
}

#[tokio::test]
async fn a_name_that_is_taken_is_left_alone() {
    let repo = Repo::busy();
    // On a Mac `Sigo/Fix-Login` is the same file, and a branch cannot be a folder of others.
    repo.git(&["branch", "Sigo/Fix-Login"]);
    repo.git(&["branch", "sigo/fix-login-2/part"]);
    let before = line(&repo, &["show-ref", "--heads"]);
    let taken = repo.snapshot("a").await;
    let made = put(&repo, &taken).await;
    assert_eq!(made.as_deref(), Some("sigo/fix-login-3"));
    repo.git(&["branch", "-qD", "sigo/fix-login-3"]);
    assert_eq!(line(&repo, &["show-ref", "--heads"]), before);

    let repo = Repo::busy();
    repo.git(&["branch", "sigo"]);
    let taken = repo.snapshot("a").await;
    let made = put(&repo, &taken).await;
    assert_eq!(made.as_deref(), Some("sigo-fix-login"));
}

#[tokio::test]
async fn no_hook_runs_and_an_owner_without_an_identity_gets_sigos() {
    let repo = Repo::busy();
    let marker = repo.base.join("hook-ran");
    let hook = repo.root.join(".git/hooks/reference-transaction");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    fs::write(&hook, format!("#!/bin/sh\ntouch '{}'\n", marker.display())).unwrap();
    make_executable(&hook);
    // Git takes an empty name for none, whatever the computer of the test has.
    repo.git(&["config", "user.name", ""]);
    repo.git(&["config", "user.email", "ada@example.com"]);
    let _ = fs::remove_file(&marker);
    let taken = repo.snapshot("a").await;
    let made = put(&repo, &taken).await.unwrap();
    assert!(!marker.exists());
    let author = line(&repo, &["log", "-1", "--format=%an <%ae>|%cn <%ce>", &made]);
    let sigo = "Sigo <sigo@localhost>";
    assert_eq!(author, format!("{sigo}|{sigo}"));
}

#[tokio::test]
async fn a_branch_that_cannot_be_made_says_why() {
    let repo = Repo::busy();
    let taken = repo.snapshot("a").await;
    let gone = repo.base.join("gone");
    let put = put_on_a_branch(&gone, state(&taken), "fix", "Fix", TIMEOUT).await;
    assert!(put.is_err());
    assert!(is_on_a_branch(&gone, state(&taken), TIMEOUT).await.is_err());

    // A lock that another Git left behind.
    fs::create_dir_all(repo.root.join(".git/refs/heads/sigo")).unwrap();
    fs::write(repo.root.join(".git/refs/heads/sigo/fix.lock"), "").unwrap();
    let put = put_on_a_branch(&taken.repository, state(&taken), "fix", "Fix", TIMEOUT).await;
    let why = put.unwrap_err().to_string();
    assert!(why.contains("fix.lock"), "{why}");
    assert_eq!(branches(&repo), "work");
}

#[cfg(unix)]
fn make_executable(path: &Path) {
    use std::os::unix::fs::PermissionsExt as _;
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(not(unix))]
fn make_executable(_: &Path) {}
