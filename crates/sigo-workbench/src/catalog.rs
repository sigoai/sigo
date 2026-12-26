use std::path::{Path, PathBuf};

/// The working tree root that contains `cwd`, read from the file system. Desktop waits for the
/// catalog before it can show a terminal, so this must not spawn `git` once per Space.
pub async fn checkout_root(cwd: &str) -> Option<String> {
    // Let the catalog abandon a stalled network volume independently of filesystem I/O.
    let lookup = find_checkout_root(Path::new(cwd));
    let root = tokio::time::timeout(std::time::Duration::from_secs(3), lookup)
        .await
        .ok()??;
    root.into_os_string().into_string().ok()
}

async fn find_checkout_root(cwd: &Path) -> Option<PathBuf> {
    let cwd = tokio::fs::canonicalize(cwd).await.ok()?;
    for dir in cwd.ancestors() {
        let marker = dir.join(".git");
        let metadata = tokio::fs::metadata(&marker).await;
        if metadata.is_ok_and(|meta| meta.is_file()) {
            // Linked worktrees and submodules point at their Git directory.
            let text = tokio::fs::read_to_string(&marker).await.ok()?;
            let target = text.strip_prefix("gitdir:")?.trim();
            return is_git_dir(&dir.join(target)).await.then(|| dir.to_owned());
        }
        if is_git_dir(&marker).await {
            return Some(dir.to_owned());
        }
        if is_git_dir(dir).await {
            // Inside a bare repository or a Git directory there is no working tree.
            return None;
        }
    }
    None
}

async fn is_git_dir(dir: &Path) -> bool {
    let head = tokio::fs::symlink_metadata(dir.join("HEAD")).await;
    if head.is_err() {
        return false;
    }
    let common = tokio::fs::metadata(dir.join("commondir")).await;
    if common.is_ok_and(|meta| meta.is_file()) {
        return true;
    }
    let objects = tokio::fs::metadata(dir.join("objects")).await;
    let refs = tokio::fs::metadata(dir.join("refs")).await;
    objects.is_ok_and(|meta| meta.is_dir()) && refs.is_ok_and(|meta| meta.is_dir())
}

pub fn resolve_local_home() -> Option<String> {
    if let Ok(home) = std::env::var("HOME")
        && !home.is_empty()
    {
        return Some(home);
    }
    #[cfg(unix)]
    if let Ok(Some(user)) = sigo_platform::host::current_user()
        && let Some(home) = user.home_dir.to_str()
        && !home.is_empty()
    {
        return Some(home.to_owned());
    }
    None
}
#[cfg(test)]
mod tests {
    use super::find_checkout_root;
    fn git(cwd: &std::path::Path, args: &[&str]) -> Option<std::path::PathBuf> {
        let output = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
            .args(["-c", "protocol.file.allow=always"])
            .args(args)
            .current_dir(cwd)
            .output()
            .unwrap();
        let text = String::from_utf8(output.stdout).unwrap();
        output.status.success().then(|| text.trim_end().into())
    }

    #[tokio::test]
    async fn checkout_root_agrees_with_git_for_every_repository_layout() {
        let root = std::env::temp_dir().join(format!("sigo-checkout-root-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let root = root.as_path();
        for dir in [
            "plain/a",
            "repo/a/b",
            "repo/.git-not",
            "broken/.git",
            "stale",
        ] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        let repo = root.join("repo");
        git(root, &["init", "-q", "repo"]).unwrap();
        git(&repo, &["commit", "-q", "--allow-empty", "-m", "first"]).unwrap();
        git(&repo, &["worktree", "add", "-q", "../linked"]).unwrap();
        git(root, &["init", "-q", "--bare", "bare.git"]).unwrap();
        git(root, &["init", "-q", "outer"]).unwrap();
        git(
            &root.join("outer"),
            &["submodule", "add", "-q", "../repo", "sub"],
        )
        .unwrap();
        std::fs::write(root.join("stale/.git"), "gitdir: /nonexistent/repo\n").unwrap();
        std::os::unix::fs::symlink(repo.join("a"), root.join("alias")).unwrap();

        for (dir, inside) in [
            ("repo", true),
            ("repo/a/b", true),
            ("alias", true),
            ("linked", true),
            ("outer/sub", true),
            ("outer", true),
            ("plain/a", false),
            ("broken", false),
            ("stale", false),
            ("bare.git", false),
            ("bare.git/refs", false),
            ("repo/.git/refs", false),
            ("missing", false),
        ] {
            let cwd = root.join(dir);
            let expected = cwd
                .is_dir()
                .then(|| git(&cwd, &["rev-parse", "--show-toplevel"]))
                .flatten();
            assert_eq!(expected.is_some(), inside, "git: {dir}");
            assert_eq!(find_checkout_root(&cwd).await, expected, "{dir}");
        }
        std::fs::remove_dir_all(root).unwrap();
    }
}
