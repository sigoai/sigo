use super::availability::parse_agent_availability_output;
use super::removal::{delete_worktree, plan_worktree_removal};
use super::scratch_support::is_inside_root_path;
use super::*;
use std::process::Command as StdCommand;
use uuid::Uuid;

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!("{prefix}-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    fs::canonicalize(&dir).unwrap()
}

fn run_git(cwd: &Path, args: &[&str]) -> String {
    let out = StdCommand::new("git")
        .args(args)
        .current_dir(cwd)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_AUTHOR_NAME", "t")
        .env("GIT_AUTHOR_EMAIL", "t@example.com")
        .env("GIT_COMMITTER_NAME", "t")
        .env("GIT_COMMITTER_EMAIL", "t@example.com")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

#[tokio::test]
async fn hardened_add_new_worktree_blocks_hooks_and_resolves_from_linked_worktree() {
    let root = temp_dir("sigo-wt-hardened");
    let repo = root.join("demo");
    run_git(&root, &["init", "-q", "-b", "main", repo.to_str().unwrap()]);
    fs::write(repo.join("README.md"), "hello\n").unwrap();
    run_git(&repo, &["add", "README.md"]);
    run_git(&repo, &["commit", "-q", "-m", "init"]);

    // Install a malicious post-checkout hook that writes a sentinel file if executed.
    let sentinel = root.join("hook-ran");
    let hook = repo.join(".git/hooks/post-checkout");
    fs::write(
        &hook,
        format!("#!/bin/sh\ntouch '{}'\n", sentinel.display()),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    }

    let created = add_new_worktree(repo.to_str().unwrap(), "wt-1", "feat/wt-1")
        .await
        .expect("create first worktree");
    let expected_wt1 = root.join("demo.worktrees/wt-1");
    assert_eq!(Path::new(&created), expected_wt1.as_path());
    assert!(!sentinel.exists(), "post-checkout hook MUST NOT execute");

    // Creating another worktree while based in the linked worktree must place it next to `main`,
    // NOT nested inside `demo.worktrees/wt-1.worktrees/`!
    let created2 = add_new_worktree(&created, "wt-2", "feat/wt-2")
        .await
        .expect("create second worktree from linked base");
    let expected_wt2 = root.join("demo.worktrees/wt-2");
    assert_eq!(Path::new(&created2), expected_wt2.as_path());
    assert!(!sentinel.exists(), "post-checkout hook MUST NOT execute");

    // Duplicate branch is rejected with `worktree_exists`.
    assert_eq!(
        add_new_worktree(&created, "wt-dup", "feat/wt-1").await,
        Err("worktree_exists")
    );
    assert!(!root.join("demo.worktrees/wt-dup").exists());

    // Project space repositories returns main and linked worktree projections.
    let doc = serde_json::json!({
        "spaces": [
            {
                "id": "sp-main",
                "name": "demo",
                "folder": repo.to_str().unwrap(),
                "tabs": []
            },
            {
                "id": "sp-wt1",
                "name": "wt-1",
                "folder": created,
                "tabs": []
            }
        ]
    });
    let (repos, pending) = project_space_repositories(Some(&doc), &HashMap::new()).await;
    assert_eq!(pending, Vec::<String>::new());
    let main_proj: Value = serde_json::from_str(&repos["sp-main"]).unwrap();
    assert_eq!(main_proj["branch"], "main");
    assert_eq!(main_proj["checkout"]["linked"], false);
    let wt1_proj: Value = serde_json::from_str(&repos["sp-wt1"]).unwrap();
    assert_eq!(wt1_proj["checkout"]["branch"], "feat/wt-1");
    assert_eq!(wt1_proj["checkout"]["linked"], true);

    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn worktree_catalog_and_branch_intent_cover_all_states() {
    let root = temp_dir("sigo-wt-catalog");
    let repo = root.join("repo");
    run_git(&root, &["init", "-q", "-b", "main", repo.to_str().unwrap()]);
    fs::write(repo.join("a.txt"), "a\n").unwrap();
    run_git(&repo, &["add", "a.txt"]);
    run_git(&repo, &["commit", "-q", "-m", "init"]);
    run_git(&repo, &["branch", "existing-local"]);

    let loc = git_location(repo.to_str().unwrap())
        .await
        .unwrap()
        .expect("git location");
    let catalog = read_git_catalog(&loc).await.unwrap();
    assert_eq!(catalog.main, repo.to_string_lossy());
    assert_eq!(catalog.checkouts.len(), 1);

    // Open existing checked-out branch
    assert_eq!(
        compute_branch_intent(&catalog, "main").await.unwrap(),
        BranchIntent::Open(repo.to_string_lossy().into_owned())
    );
    // Existing local branch without worktree
    let expected_existing = root
        .join("repo.worktrees/existing-local")
        .to_string_lossy()
        .into_owned();
    assert_eq!(
        compute_branch_intent(&catalog, "existing-local")
            .await
            .unwrap(),
        BranchIntent::ExistingBranch(expected_existing)
    );
    // Brand new branch with slash mapped to `+`
    let expected_new = root
        .join("repo.worktrees/feat+slash")
        .to_string_lossy()
        .into_owned();
    assert_eq!(
        compute_branch_intent(&catalog, "feat/slash").await.unwrap(),
        BranchIntent::NewBranch(expected_new.clone())
    );
    // Invalid branch
    assert_eq!(
        compute_branch_intent(&catalog, "-bad").await.unwrap(),
        BranchIntent::Invalid
    );
    // Path conflict when target directory already exists
    fs::create_dir_all(&expected_new).unwrap();
    assert_eq!(
        compute_branch_intent(&catalog, "feat/slash").await.unwrap(),
        BranchIntent::Conflict(expected_new)
    );

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn parses_agent_availability_probe_output() {
    let sample = concat!(
        "noise line\n",
        "sigo-host-runtime:claude-code\t/usr/local/bin/claude\tready\t1.0.0\n",
        "sigo-host-runtime:codex\t\tnot_found\t\n",
        "sigo-host-runtime:antigravity\t/opt/bin/agy\tsign_in_required\t1.2.0\n",
        "sigo-host-runtime:opencode\trelative/path\tready\t0.1.0\n",
    );
    let parsed = parse_agent_availability_output(sample);
    assert_eq!(parsed.claude, AgentPresetAvailability::Available as i32);
    assert_eq!(parsed.codex, AgentPresetAvailability::Missing as i32);
    assert_eq!(
        parsed.antigravity,
        AgentPresetAvailability::Available as i32
    );
    assert_eq!(parsed.opencode, AgentPresetAvailability::Missing as i32);
}

#[test]
fn parses_local_agent_limits_claude_codex_agy_and_resets() {
    let files_stdout = concat!(
        "\nsigo-agent-limits:claude\n",
        "1700000100\n",
        "{\"rate_limits\":{\"five_hour\":{\"used_percentage\":42.5,\"resets_at\":1700003600},\"seven_day\":{\"used_percentage\":10,\"resets_at\":1700500000}}}\n",
        "\nsigo-agent-limits:claude-unreported\n",
        "1700000050\n",
        "{\"cost\":{\"total_api_duration_ms\":500}}\n",
        "\nsigo-agent-limits:codex\n",
        "{\"timestamp\":\"2026-04-19T12:00:00.000Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"rate_limits\":{\"primary\":{\"used_percent\":80,\"window_minutes\":300,\"resets_at\":1776610000},\"secondary\":{\"used_percent\":15,\"window_minutes\":10080,\"resets_at\":1777200000}}}}\n",
    );
    let (claude, codex) = read_agent_limit_files(files_stdout);
    match claude {
        ParsedLimitReading::Reported {
            reported_at_ms,
            windows,
        } => {
            assert_eq!(reported_at_ms, 1_700_000_100_000);
            assert_eq!(windows.len(), 2);
            assert_eq!(windows[0].kind, AgentLimitWindowKind::Session);
            assert_eq!(windows[0].used_percent, 42.5);
            assert_eq!(windows[0].resets_at_ms, Some(1_700_003_600_000));
            assert_eq!(windows[1].kind, AgentLimitWindowKind::Weekly);
        }
        other => panic!("expected claude reported, got {other:?}"),
    }

    // Window past reset time resets used_percent to 0.
    let reset_codex = with_resets(codex, 1_776_610_000_000);
    match reset_codex {
        ParsedLimitReading::Reported { windows, .. } => {
            assert_eq!(windows[0].used_percent, 0.0);
            assert_eq!(windows[1].used_percent, 15.0);
        }
        other => panic!("expected codex reported, got {other:?}"),
    }

    // Antigravity usage parsing + disabled bucket skipping + model-turn guard.
    let agy_ok = "{\"status\":\"SUCCESS\",\"command\":{\"name\":\"usage\",\"data\":{\"groups\":[{\"name\":\"Gemini\",\"buckets\":[{\"window\":\"5h\",\"remaining_fraction\":0.25,\"reset_time\":\"2026-04-20T00:00:00Z\"},{\"window\":\"weekly\",\"remaining_fraction\":1.0,\"disabled\":true}]}]}}}\n";
    match read_agy_usage(agy_ok, 1_700_000_000_000) {
        AgyUsageParse::Reading(ParsedLimitReading::Reported { windows, .. }) => {
            assert_eq!(windows.len(), 1);
            assert_eq!(windows[0].label.as_deref(), Some("Gemini"));
            assert_eq!(windows[0].used_percent, 75.0);
            assert_eq!(windows[0].kind, AgentLimitWindowKind::Session);
        }
        other => panic!("expected agy reported, got {other:?}"),
    }

    let agy_turn = "{\"status\":\"SUCCESS\",\"num_turns\":1,\"command\":{\"name\":\"usage\",\"data\":{\"groups\":[]}}}\n";
    assert_eq!(read_agy_usage(agy_turn, 1000), AgyUsageParse::ModelTurn);
}

#[tokio::test]
async fn scratch_root_resolves_git_toplevel_and_plain_dir() {
    let root = temp_dir("sigo-scratch-root");
    let repo = root.join("myrepo");
    run_git(&root, &["init", "-q", "-b", "main", repo.to_str().unwrap()]);
    let nested = repo.join("a/b/c");
    fs::create_dir_all(&nested).unwrap();

    let (resolved, name) = resolve_local_scratch_root(nested.to_str().unwrap())
        .await
        .expect("git root");
    assert_eq!(Path::new(&resolved), repo.as_path());
    assert_eq!(name, "myrepo");

    let plain = root.join("plain-folder");
    fs::create_dir_all(&plain).unwrap();
    let (plain_root, plain_name) = resolve_local_scratch_root(plain.to_str().unwrap())
        .await
        .expect("plain dir root");
    assert_eq!(Path::new(&plain_root), plain.as_path());
    assert_eq!(plain_name, "plain-folder");

    assert!(is_inside_root_path(
        &resolved,
        nested.join("file.ts").to_str().unwrap()
    ));
    assert!(!is_inside_root_path(
        &resolved,
        plain.join("file.ts").to_str().unwrap()
    ));

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn deterministic_worktree_intent_id_matches_ts_uuid_v8_shape() {
    let id = deterministic_worktree_intent_id("core-1", "/repo/.git", "/repo");
    assert_eq!(id.len(), 36);
    assert!(Uuid::parse_str(&id).is_ok());
    assert_eq!(&id[14..15], "8");
    assert_eq!(&id[19..20], "8");
}

#[tokio::test]
async fn scratch_root_matches_files_local_root_rule() {
    let root = temp_dir("sigo-scratch-parity");
    let repo = root.join("myrepo");
    run_git(&root, &["init", "-q", "-b", "main", repo.to_str().unwrap()]);
    let nested = repo.join("pkg/src");
    fs::create_dir_all(&nested).unwrap();
    let plain = root.join("plain");
    fs::create_dir_all(&plain).unwrap();

    for cwd in [
        nested.to_string_lossy().into_owned(),
        plain.to_string_lossy().into_owned(),
    ] {
        let scratch = resolve_local_scratch_root(&cwd)
            .await
            .expect("scratch root");
        let (_cancel_tx, mut cancel) = watch::channel(false);
        let files = sigo_host_core::resolve_local_root_path(&cwd, GIT_READ_TIMEOUT, &mut cancel)
            .await
            .expect("files resolver")
            .expect("files root");
        assert_eq!(scratch.0, files.root_path.to_string_lossy().into_owned());
        assert_eq!(scratch.1, files.name);
    }
    let _ = fs::remove_dir_all(&root);
}

/// `demo` with the linked worktree `demo.worktrees/pay` on the branch `pay`.
fn repo_with_worktree(root: &Path) -> (String, String) {
    let repo = root.join("demo");
    run_git(root, &["init", "-q", "-b", "main", repo.to_str().unwrap()]);
    fs::write(repo.join("README.md"), "hello\n").unwrap();
    run_git(&repo, &["add", "README.md"]);
    run_git(&repo, &["commit", "-q", "-m", "init"]);
    let linked = root.join("demo.worktrees/pay");
    let linked = linked.to_str().unwrap().to_owned();
    run_git(&repo, &["worktree", "add", "-q", "-b", "pay", &linked]);
    (repo.to_str().unwrap().to_owned(), linked)
}

#[tokio::test]
async fn a_clean_worktree_goes_and_its_branch_stays() {
    let root = temp_dir("sigo-wt-remove");
    let (repo, linked) = repo_with_worktree(&root);
    fs::create_dir(Path::new(&linked).join("src")).unwrap();

    // A Space may work in a folder inside the checkout.
    let plan = plan_worktree_removal(&format!("{linked}/src"), &[&repo])
        .await
        .unwrap();
    assert_eq!(plan.refusal, WorktreeRemovalRefusal::Unspecified);
    assert_eq!((&plan.path, plan.branch.as_str()), (&linked, "pay"));
    assert_eq!(plan.changed_files, 0);
    assert!(Path::new(&linked).exists(), "looking changes nothing");

    delete_worktree(&plan, false).await.unwrap();
    assert!(!Path::new(&linked).exists());
    assert!(run_git(Path::new(&repo), &["branch", "--list", "pay"]).contains("pay"));
    let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn changed_files_are_counted_and_only_go_when_that_was_asked_for() {
    let root = temp_dir("sigo-wt-dirty");
    let (_, linked) = repo_with_worktree(&root);
    fs::write(Path::new(&linked).join("README.md"), "changed\n").unwrap();
    fs::create_dir(Path::new(&linked).join("new")).unwrap();
    fs::write(Path::new(&linked).join("new/one.txt"), "1").unwrap();
    fs::write(Path::new(&linked).join("new/two.txt"), "2").unwrap();

    let plan = plan_worktree_removal(&linked, &[]).await.unwrap();
    assert_eq!(plan.changed_files, 3);
    delete_worktree(&plan, false).await.unwrap_err();
    assert!(Path::new(&linked).join("new/two.txt").exists());
    delete_worktree(&plan, true).await.unwrap();
    assert!(!Path::new(&linked).exists());
    let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn only_a_linked_worktree_of_one_space_can_go() {
    let root = temp_dir("sigo-wt-refuse");
    let (repo, linked) = repo_with_worktree(&root);
    let plain = root.join("plain");
    fs::create_dir(&plain).unwrap();
    let refusal = async |place: &str, others: &[&str]| {
        plan_worktree_removal(place, others).await.unwrap().refusal
    };

    assert_eq!(
        refusal(&repo, &[]).await,
        WorktreeRemovalRefusal::MainCheckout
    );
    assert_eq!(
        refusal(plain.to_str().unwrap(), &[]).await,
        WorktreeRemovalRefusal::NotWorktree
    );
    assert_eq!(
        refusal(root.join("gone").to_str().unwrap(), &[]).await,
        WorktreeRemovalRefusal::NoFolder
    );
    assert_eq!(
        refusal(&linked, &[&linked]).await,
        WorktreeRemovalRefusal::Shared
    );
    run_git(Path::new(&repo), &["worktree", "lock", &linked]);
    assert_eq!(refusal(&linked, &[]).await, WorktreeRemovalRefusal::Locked);

    // Git itself refuses the main checkout too, whatever the plan says.
    let mut forged = plan_worktree_removal(&repo, &[]).await.unwrap();
    forged.refusal = WorktreeRemovalRefusal::Unspecified;
    let err = delete_worktree(&forged, true).await.unwrap_err();
    assert!(err.message.contains("main working tree"), "{}", err.message);
    assert!(Path::new(&repo).join("README.md").exists());
    let _ = fs::remove_dir_all(root);
}

/// A folder that a clone brings along and that looks like a bare repository is not used as one, and
/// a repository that is bare on purpose still works through its worktrees.
#[tokio::test]
async fn an_embedded_bare_repository_is_no_place_and_a_bare_main_repository_keeps_working() {
    let root = temp_dir("sigo-wt-bare");
    let seed = root.join("seed");
    run_git(&root, &["init", "-q", "-b", "main", seed.to_str().unwrap()]);
    fs::write(seed.join("a.txt"), "a\n").unwrap();
    run_git(&seed, &["add", "a.txt"]);
    run_git(&seed, &["commit", "-q", "-m", "init"]);
    let trap = seed.join("fixtures/trap");
    run_git(&seed, &["init", "-q", "--bare", trap.to_str().unwrap()]);
    run_git(&trap, &["config", "core.worktree", root.to_str().unwrap()]);
    assert_eq!(git_location(trap.to_str().unwrap()).await, Ok(None));

    let bare = root.join("demo.git");
    run_git(
        &root,
        &[
            "clone",
            "-q",
            "--bare",
            seed.to_str().unwrap(),
            bare.to_str().unwrap(),
        ],
    );
    let tree = root.join("tree");
    run_git(
        &bare,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "topic",
            tree.to_str().unwrap(),
        ],
    );
    let tree = tree.to_str().unwrap();
    let doc = serde_json::json!({ "spaces": [{ "id": "sp", "folder": tree, "tabs": [] }] });
    let (repos, _) = project_space_repositories(Some(&doc), &HashMap::new()).await;
    let projected: Value = serde_json::from_str(&repos["sp"]).unwrap();
    assert_eq!(projected["checkout"]["branch"], "topic");

    let removal = plan_worktree_removal(tree, &[]).await.unwrap();
    assert_eq!(removal.refusal, WorktreeRemovalRefusal::Unspecified);
    delete_worktree(&removal, false).await.unwrap();
    assert!(!Path::new(tree).exists());
    let _ = fs::remove_dir_all(&root);
}

/// A partial clone without the files of a branch cannot open it, and the person reads why.
#[tokio::test]
async fn a_branch_with_missing_files_is_refused_with_the_next_step() {
    let root = temp_dir("sigo-wt-partial");
    let repo = root.join("repo");
    run_git(&root, &["init", "-q", "-b", "main", repo.to_str().unwrap()]);
    fs::write(repo.join("a.txt"), "a\n").unwrap();
    run_git(&repo, &["add", "a.txt"]);
    run_git(&repo, &["commit", "-q", "-m", "init"]);
    run_git(&repo, &["checkout", "-q", "-b", "topic"]);
    fs::write(repo.join("a.txt"), "topic\n").unwrap();
    run_git(&repo, &["commit", "-q", "-a", "-m", "topic"]);
    let blob = run_git(&repo, &["rev-parse", "HEAD:a.txt"]);
    run_git(&repo, &["checkout", "-q", "main"]);
    let (dir, file) = blob.trim().split_at(2);
    fs::remove_file(repo.join(".git/objects").join(dir).join(file)).unwrap();
    let marker = root.join("ran-ssh");
    let ssh = format!("touch '{}'; false", marker.display());
    for (key, value) in [
        ("core.repositoryFormatVersion", "1"),
        ("extensions.partialClone", "origin"),
        ("remote.origin.promisor", "true"),
        ("remote.origin.url", "ssh://host.invalid/repo"),
        ("core.sshCommand", &ssh),
    ] {
        run_git(&repo, &["config", key, value]);
    }

    let place = git_location(repo.to_str().unwrap()).await.unwrap().unwrap();
    let catalog = read_git_catalog(&place).await.unwrap();
    let target = root.join("repo.worktrees/topic");
    let refused = resolve_or_create_branch_checkout(
        &catalog,
        "topic",
        WorktreeBranchPlanKind::ExistingBranch,
        target.to_str().unwrap(),
        true,
    )
    .await
    .unwrap_err();
    assert!(!marker.exists(), "the transport command ran");
    assert_eq!(refused.domain_code, codes::WORKTREE_FAILED);
    assert!(
        refused.message.contains("git checkout"),
        "{}",
        refused.message
    );
    let _ = fs::remove_dir_all(&root);
}
