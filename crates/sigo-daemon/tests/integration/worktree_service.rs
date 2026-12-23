//! End-to-end integration tests for `sigo.terminals.v1.WorktreeService`
//! (`GetWorktreeCatalog`, `EnterWorktree`, `GetAgentAvailability`, `GetAgentLimits`,
//! `SummonScratch`, `RemoveScratch`, `RemoveWorktree`) over a real `sigo-daemon` local Unix socket and
//! an isolated `herdr-core` (SIGO-843, ADR-0008, ADR-0009, ADR-0053, ADR-0057, ADR-0072, Decision 0113).

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use herdr_client::session::{CoreSession, CoreSessionOptions};
use herdr_client::types::TerminalRunParams;
use serde_json::json;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_daemon::{CoreConfig, DaemonOptions, DaemonRestartOutcome, start_daemon};
use sigo_host_core::ensure_private_socket_dir;
use sigo_protocol::environment::v1::CoreSourceKind;
use sigo_protocol::terminals::v1::{
    AgentLimitState, AgentLimitWindowKind, EnterWorktreeRequest, EnterWorktreeResponse,
    GetAgentAvailabilityRequest, GetAgentAvailabilityResponse, GetAgentLimitsRequest,
    GetAgentLimitsResponse, GetWorktreeCatalogRequest, GetWorktreeCatalogResponse,
    RemoveScratchRequest, RemoveScratchResponse, RemoveWorktreeRequest, RemoveWorktreeResponse,
    ScratchFileTarget, ScratchSpaceTarget, ScratchTerminalTarget, SummonScratchRequest,
    SummonScratchResponse, TerminalRef, WorktreeBranchChoice, WorktreeBranchPlan,
    WorktreeBranchPlanKind, WorktreeCatalogKind, WorktreeIntentKind, WorktreeOpenChoice,
    WorktreeRemovalRefusal, WorktreeSource, enter_worktree_request, summon_scratch_request,
    worktree_service::methods as worktree_methods,
};
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError, StatusCode};
use sigo_types::error::codes;
use tokio::net::UnixStream;
use uuid::Uuid;

fn find_hc() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("SIGO_TEST_HC") {
        let p = PathBuf::from(explicit);
        if p.is_file() {
            return Some(p);
        }
    }
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join("hc");
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!("{prefix}-{}", Uuid::new_v4()));
    ensure_private_socket_dir(&dir).unwrap();
    fs::canonicalize(&dir).unwrap()
}

fn run_git(cwd: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(args)
        .current_dir(cwd)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_AUTHOR_NAME", "t")
        .env("GIT_AUTHOR_EMAIL", "t@example.com")
        .env("GIT_COMMITTER_NAME", "t")
        .env("GIT_COMMITTER_EMAIL", "t@example.com")
        .output()
        .expect("git");
    assert!(
        out.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

struct IsolatedHc {
    root: PathBuf,
    socket: PathBuf,
    hc: PathBuf,
}

impl IsolatedHc {
    fn start(hc: PathBuf, cwd: &Path) -> Self {
        let root = temp_dir("sigo-wt-hc");
        let socket = root.join("hc.sock");
        let status = Command::new(&hc)
            .args([
                "run",
                "--bg",
                "--name",
                "main-shell",
                "--cwd",
                cwd.to_str().unwrap(),
                "/bin/sh",
                "-c",
                "sleep 60",
            ])
            .env("HOME", &root)
            .env("HC_SOCKET", &socket)
            .env("XDG_RUNTIME_DIR", &root)
            .env("XDG_CONFIG_HOME", &root)
            .env("XDG_STATE_HOME", &root)
            .env("XDG_DATA_HOME", &root)
            .env("XDG_CACHE_HOME", &root)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("spawn isolated hc");
        assert!(status.success(), "hc run --bg failed");
        Self { root, socket, hc }
    }

    fn stop(&self) {
        let _ = Command::new(&self.hc)
            .args(["server", "stop"])
            .env("HOME", &self.root)
            .env("HC_SOCKET", &self.socket)
            .env("XDG_RUNTIME_DIR", &self.root)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let _ = fs::remove_dir_all(&self.root);
    }
}

impl Drop for IsolatedHc {
    fn drop(&mut self) {
        self.stop();
    }
}

async fn connect_rpc(socket_path: &Path) -> (MuxSession, RpcClient) {
    let stream = UnixStream::connect(socket_path)
        .await
        .expect("connect unix");
    let session =
        MuxSession::open_local_unix(stream, SessionRole::Initiator, SessionOptions::default())
            .expect("open mux");
    let rpc = RpcClient::new(session.clone());
    (session, rpc)
}

#[tokio::test]
async fn worktree_scratch_availability_and_local_limits_end_to_end_with_zero_runtime_wakeups() {
    let Some(hc) = find_hc() else {
        eprintln!("skipping real-core WorktreeService integration test: `hc` not found");
        return;
    };

    let work_root = temp_dir("sigo-wt-e2e");
    let repo = work_root.join("demo");
    run_git(
        &work_root,
        &["init", "-q", "-b", "main", repo.to_str().unwrap()],
    );
    fs::write(repo.join("README.md"), "sigo\n").unwrap();
    let nested = repo.join("nested/sub");
    fs::create_dir_all(&nested).unwrap();
    fs::write(nested.join("inside.txt"), "ok\n").unwrap();
    run_git(&repo, &["add", "."]);
    run_git(&repo, &["commit", "-q", "-m", "init"]);

    // Add an idle worktree without a Space first, then install the post-checkout hook
    // so only `EnterWorktree` is tested for hook blocking.
    let idle_wt = work_root.join("demo.worktrees/idle-wt");
    run_git(
        &repo,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "idle-branch",
            idle_wt.to_str().unwrap(),
        ],
    );

    // Install a post-checkout hook that MUST NOT run during EnterWorktree.
    let sentinel = work_root.join("hook-sentinel");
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
    let outside_dir = work_root.join("outside");
    fs::create_dir_all(&outside_dir).unwrap();
    let outside_file = outside_dir.join("secret.txt");
    fs::write(&outside_file, "nope\n").unwrap();

    let core = IsolatedHc::start(hc, &nested);

    // Seed a synthetic Claude Code limits file in the isolated core's HOME so `GetAgentLimits`
    // reads real local files via `machine.exec` with zero Runtime wakeups.
    let limits_dir = core.root.join(".sigo/agent-limits");
    fs::create_dir_all(&limits_dir).unwrap();
    let future_reset_secs = 2_000_000_000i64;
    fs::write(
        limits_dir.join("claude-code.json"),
        format!(
            "1700000100\n{{\"rate_limits\":{{\"five_hour\":{{\"used_percentage\":37,\"resets_at\":{future_reset_secs}}}}}}}\n"
        ),
    )
    .unwrap();

    // Connect directly to isolated core to inspect its core_id and seed `herdr-app`.
    let core_session = CoreSession::connect(&core.socket, CoreSessionOptions::default())
        .await
        .expect("connect core");
    let core_id = core_session.core_id().to_owned();
    let main_term = core_session
        .terminal_list(herdr_client::types::TerminalListParams::default())
        .await
        .unwrap()
        .terminals
        .into_iter()
        .next()
        .expect("main terminal");

    // Also spawn a plain non-git terminal for `not-git` testing.
    let plain_run = core_session
        .terminal_run(TerminalRunParams {
            argv: Some(vec![
                "/bin/sh".to_owned(),
                "-c".to_owned(),
                "sleep 60".to_owned(),
            ]),
            cwd: Some(outside_dir.to_string_lossy().into_owned()),
            no_parent: Some(true),
            no_notify: Some(true),
            ..Default::default()
        })
        .await
        .unwrap();

    core_session
        .doc_set(
            "herdr-app",
            0,
            json!({
                "spaces": [
                    {
                        "id": "sp-main",
                        "name": "demo",
                        "folder": repo.to_string_lossy(),
                        "tabs": [
                            {
                                "id": "tb-main",
                                "name": "Main",
                                "root": {
                                    "id": "tb-main",
                                    "type": "row",
                                    "children": [
                                        { "id": "p-main", "type": "block", "content": { "terminal": main_term.address } }
                                    ]
                                }
                            }
                        ]
                    },
                    {
                        "id": "sp-plain",
                        "name": "plain",
                        "folder": outside_dir.to_string_lossy(),
                        "tabs": [
                            {
                                "id": "tb-plain",
                                "name": "Plain",
                                "root": {
                                    "id": "tb-plain",
                                    "type": "row",
                                    "children": [
                                        { "id": "p-plain", "type": "block", "content": { "terminal": plain_run.address } }
                                    ]
                                }
                            }
                        ]
                    }
                ]
            }),
        )
        .await
        .expect("seed herdr-app");

    let state_dir = temp_dir("sigo-wt-state");
    let DaemonRestartOutcome::Started(daemon) = start_daemon(DaemonOptions {
        state_dir: state_dir.clone(),
        app_version: "0.1.0".to_owned(),
        host: "cli".to_owned(),
        managed: false,
        core_config: CoreConfig {
            source: CoreSourceKind::Explicit,
            sockets: vec![core.socket.clone()],
        },
        handoff_path: None,
        inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
        replica_credential_reader: None,
    })
    .await
    else {
        panic!("failed to start daemon")
    };
    let env_id = daemon.streams.local_environment_id();

    let (_session, rpc) = connect_rpc(&daemon.socket_path).await;
    let call_opts = RpcCallOptions {
        deadline_ms: 20_000,
        ..Default::default()
    };

    // 1. GetWorktreeCatalog: non-git Space returns NOT_GIT.
    let not_git: GetWorktreeCatalogResponse = rpc
        .unary(
            worktree_methods::GET_WORKTREE_CATALOG,
            &GetWorktreeCatalogRequest {
                core_id: core_id.clone(),
                space_id: "sp-plain".to_owned(),
                source: None,
                branch: None,
            },
            call_opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(not_git.kind, WorktreeCatalogKind::NotGit as i32);

    // 2. GetWorktreeCatalog: repo Space returns main + idle worktrees, with sp-main mapped.
    let catalog: GetWorktreeCatalogResponse = rpc
        .unary(
            worktree_methods::GET_WORKTREE_CATALOG,
            &GetWorktreeCatalogRequest {
                core_id: core_id.clone(),
                space_id: "sp-main".to_owned(),
                source: None,
                branch: None,
            },
            call_opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(catalog.kind, WorktreeCatalogKind::Repository as i32);
    let source = catalog.source.clone().expect("source");
    assert_eq!(Path::new(&source.checkout), repo.as_path());
    assert_eq!(catalog.checkouts.len(), 2);
    let main_entry = catalog
        .checkouts
        .iter()
        .find(|c| Path::new(&c.path) == repo.as_path())
        .expect("main entry");
    assert_eq!(main_entry.space.as_ref().unwrap().id, "sp-main");
    let idle_entry = catalog
        .checkouts
        .iter()
        .find(|c| Path::new(&c.path) == idle_wt.as_path())
        .expect("idle entry");
    assert!(idle_entry.space.is_none());

    // 3. GetWorktreeCatalog with mismatched expected source fails with `worktree_source_changed`.
    let mismatch = rpc
        .unary::<GetWorktreeCatalogRequest, GetWorktreeCatalogResponse>(
            worktree_methods::GET_WORKTREE_CATALOG,
            &GetWorktreeCatalogRequest {
                core_id: core_id.clone(),
                space_id: "sp-main".to_owned(),
                source: Some(WorktreeSource {
                    common_dir: "/wrong/.git".to_owned(),
                    checkout: "/wrong".to_owned(),
                }),
                branch: None,
            },
            call_opts.clone(),
        )
        .await
        .unwrap_err();
    assert!(matches!(
        mismatch,
        RpcError::Status { status, ref domain_code, .. }
        if status == StatusCode::FailedPrecondition as i32 && domain_code == codes::WORKTREE_SOURCE_CHANGED
    ));

    // 4. GetWorktreeCatalog branch intent preview for new branch.
    let preview: GetWorktreeCatalogResponse = rpc
        .unary(
            worktree_methods::GET_WORKTREE_CATALOG,
            &GetWorktreeCatalogRequest {
                core_id: core_id.clone(),
                space_id: "sp-main".to_owned(),
                source: Some(source.clone()),
                branch: Some("feat/new-wt".to_owned()),
            },
            call_opts.clone(),
        )
        .await
        .unwrap();
    let intent = preview.intent.expect("branch intent");
    assert_eq!(intent.kind, WorktreeIntentKind::NewBranch as i32);
    let expected_new_path = intent.path.clone().expect("new branch path");

    // 5. EnterWorktree: opening existing idle worktree creates a Space & terminal in that cwd.
    let entered_idle: EnterWorktreeResponse = rpc
        .unary(
            worktree_methods::ENTER_WORKTREE,
            &EnterWorktreeRequest {
                core_id: core_id.clone(),
                space_id: "sp-main".to_owned(),
                source: Some(source.clone()),
                choice: Some(enter_worktree_request::Choice::Open(WorktreeOpenChoice {
                    path: idle_entry.path.clone(),
                })),
            },
            call_opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(entered_idle.checkout, idle_entry.path);
    assert_ne!(entered_idle.space_id, "sp-main");

    // 6. EnterWorktree: creating a brand new branch worktree succeeds without running hooks.
    let entered_new: EnterWorktreeResponse = rpc
        .unary(
            worktree_methods::ENTER_WORKTREE,
            &EnterWorktreeRequest {
                core_id: core_id.clone(),
                space_id: "sp-main".to_owned(),
                source: Some(source.clone()),
                choice: Some(enter_worktree_request::Choice::Branch(
                    WorktreeBranchChoice {
                        branch: "feat/new-wt".to_owned(),
                        expected: Some(WorktreeBranchPlan {
                            kind: WorktreeBranchPlanKind::NewBranch as i32,
                            path: expected_new_path.clone(),
                        }),
                    },
                )),
            },
            call_opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(entered_new.checkout, expected_new_path);
    assert!(Path::new(&expected_new_path).join("README.md").exists());
    assert!(!sentinel.exists(), "post-checkout hook MUST NOT execute");

    // 7. GetAgentAvailability succeeds locally.
    let avail: GetAgentAvailabilityResponse = rpc
        .unary(
            worktree_methods::GET_AGENT_AVAILABILITY,
            &GetAgentAvailabilityRequest {
                core_id: core_id.clone(),
            },
            call_opts.clone(),
        )
        .await
        .unwrap();
    assert!(avail.claude > 0 && avail.codex > 0 && avail.opencode > 0 && avail.antigravity > 0);

    // 8. GetAgentLimits reads local Claude Code limits file with ZERO Runtime wakeups.
    let limits: GetAgentLimitsResponse = rpc
        .unary(
            worktree_methods::GET_AGENT_LIMITS,
            &GetAgentLimitsRequest {
                core_id: core_id.clone(),
                agents: vec!["claude-code".to_owned(), "codex".to_owned()],
            },
            call_opts.clone(),
        )
        .await
        .unwrap();
    let claude_entry = limits
        .entries
        .iter()
        .find(|e| e.agent == "claude-code")
        .expect("claude-code limit entry");
    assert_eq!(claude_entry.state, AgentLimitState::Reported as i32);
    assert_eq!(claude_entry.windows.len(), 1);
    assert_eq!(
        claude_entry.windows[0].kind,
        AgentLimitWindowKind::Session as i32
    );
    assert_eq!(claude_entry.windows[0].used_percent, 37.0);

    // 9. SummonScratch (terminal target inside nested dir) resolves to Git worktree root and reuses same terminal.
    let scratch1: SummonScratchResponse = rpc
        .unary(
            worktree_methods::SUMMON_SCRATCH,
            &SummonScratchRequest {
                target: Some(summon_scratch_request::Target::Terminal(
                    ScratchTerminalTarget {
                        reference: Some(TerminalRef {
                            environment_id: env_id.clone(),
                            core_id: core_id.clone(),
                            terminal_id: main_term.address.clone(),
                        }),
                    },
                )),
            },
            call_opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(Path::new(&scratch1.root), repo.as_path());
    assert_eq!(scratch1.name, "demo");
    let scratch_ref = scratch1.reference.clone().expect("scratch ref");

    // Re-summon via Space target reuses the exact same Scratch terminal address!
    let scratch2: SummonScratchResponse = rpc
        .unary(
            worktree_methods::SUMMON_SCRATCH,
            &SummonScratchRequest {
                target: Some(summon_scratch_request::Target::Space(ScratchSpaceTarget {
                    environment_id: env_id.clone(),
                    core_id: core_id.clone(),
                    space_id: "sp-main".to_owned(),
                })),
            },
            call_opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(
        scratch2.reference.as_ref().unwrap().terminal_id,
        scratch_ref.terminal_id
    );

    // SummonScratch via authorized File target inside the repo reuses the same Scratch terminal!
    let scratch3: SummonScratchResponse = rpc
        .unary(
            worktree_methods::SUMMON_SCRATCH,
            &SummonScratchRequest {
                target: Some(summon_scratch_request::Target::File(ScratchFileTarget {
                    environment_id: env_id.clone(),
                    core_id: core_id.clone(),
                    path: nested.join("inside.txt").to_string_lossy().into_owned(),
                })),
            },
            call_opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(
        scratch3.reference.as_ref().unwrap().terminal_id,
        scratch_ref.terminal_id
    );

    // SummonScratch via unauthorized File path outside all roots is rejected with `outside_root`.
    let outside_err = rpc
        .unary::<SummonScratchRequest, SummonScratchResponse>(
            worktree_methods::SUMMON_SCRATCH,
            &SummonScratchRequest {
                target: Some(summon_scratch_request::Target::File(ScratchFileTarget {
                    environment_id: env_id.clone(),
                    core_id: core_id.clone(),
                    path: "/etc/hosts".to_owned(),
                })),
            },
            call_opts.clone(),
        )
        .await
        .unwrap_err();
    assert!(matches!(
        outside_err,
        RpcError::Status { status, ref domain_code, .. }
        if status == StatusCode::PermissionDenied as i32 && domain_code == codes::OUTSIDE_ROOT
    ));

    // 10. RemoveScratch refuses non-scratch terminals (`terminal_unavailable`) and removes labeled Scratch terminal.
    let non_scratch_err = rpc
        .unary::<RemoveScratchRequest, RemoveScratchResponse>(
            worktree_methods::REMOVE_SCRATCH,
            &RemoveScratchRequest {
                reference: Some(TerminalRef {
                    environment_id: env_id.clone(),
                    core_id: core_id.clone(),
                    terminal_id: main_term.address.clone(),
                }),
            },
            call_opts.clone(),
        )
        .await
        .unwrap_err();
    assert!(matches!(
        non_scratch_err,
        RpcError::Status { status, ref domain_code, .. }
        if status == StatusCode::NotFound as i32 && domain_code == codes::TERMINAL_UNAVAILABLE
    ));

    let removed: RemoveScratchResponse = rpc
        .unary(
            worktree_methods::REMOVE_SCRATCH,
            &RemoveScratchRequest {
                reference: Some(scratch_ref),
            },
            call_opts,
        )
        .await
        .unwrap();
    assert!(removed.removed);

    // CRITICAL INVARIANT: ZERO `sigo-runtime` wakeups across all Worktree/Scratch/Availability/Limits RPCs!
    assert_eq!(
        daemon.runtime_active_pid(),
        None,
        "WorktreeService RPCs MUST NEVER spawn or wake sigo-runtime"
    );

    daemon.stop().await;
    let _ = fs::remove_dir_all(&state_dir);
    let _ = fs::remove_dir_all(&work_root);
}

#[tokio::test]
async fn removes_the_linked_worktree_of_a_space_and_never_the_main_checkout() {
    let Some(hc) = find_hc() else {
        eprintln!("skipping real-core WorktreeService integration test: `hc` not found");
        return;
    };
    let work_root = temp_dir("sigo-wt-rm");
    let repo = work_root.join("demo");
    let linked = work_root.join("demo.worktrees/fix");
    run_git(
        &work_root,
        &["init", "-q", "-b", "main", repo.to_str().unwrap()],
    );
    run_git(&repo, &["commit", "-q", "--allow-empty", "-m", "init"]);
    let path = linked.to_str().unwrap();
    run_git(&repo, &["worktree", "add", "-q", "-b", "fix", path]);
    fs::write(linked.join("draft.txt"), "draft\n").unwrap();

    let core = IsolatedHc::start(hc, &repo);
    let core_session = CoreSession::connect(&core.socket, CoreSessionOptions::default())
        .await
        .expect("connect core");
    let run_in = |cwd: &Path| {
        core_session.terminal_run(TerminalRunParams {
            argv: Some(["/bin/sh", "-c", "sleep 60"].map(str::to_owned).to_vec()),
            cwd: Some(cwd.to_string_lossy().into_owned()),
            ..Default::default()
        })
    };
    let in_main = run_in(&repo).await.expect("run").address;
    let in_linked = run_in(&linked).await.expect("run").address;
    let space = |id: &str, folder: &Path, terminal: &str| {
        json!({
            "id": id, "name": id, "folder": folder.to_string_lossy(),
            "tabs": [{
                "id": format!("tb-{id}"),
                "root": {
                    "id": format!("p-{id}"), "type": "block", "content": { "terminal": terminal }
                }
            }]
        })
    };
    core_session
        .doc_set(
            "herdr-app",
            0,
            json!({ "spaces": [
                space("sp-main", &repo, &in_main), space("sp-fix", &linked, &in_linked)
            ] }),
        )
        .await
        .expect("seed herdr-app");

    let state_dir = temp_dir("sigo-wt-state");
    let DaemonRestartOutcome::Started(daemon) = start_daemon(DaemonOptions {
        state_dir: state_dir.clone(),
        app_version: "0.1.0".to_owned(),
        host: "cli".to_owned(),
        managed: false,
        core_config: CoreConfig {
            source: CoreSourceKind::Explicit,
            sockets: vec![core.socket.clone()],
        },
        handoff_path: None,
        inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
        replica_credential_reader: None,
    })
    .await
    else {
        panic!("failed to start daemon")
    };
    let (session, rpc) = connect_rpc(&daemon.socket_path).await;
    let remove = async |space_id: &str, check_only: bool, discard_changes: bool| {
        rpc.unary::<_, RemoveWorktreeResponse>(
            worktree_methods::REMOVE_WORKTREE,
            &RemoveWorktreeRequest {
                core_id: core_session.core_id().to_owned(),
                space_id: space_id.to_owned(),
                check_only,
                discard_changes,
                expected_path: None,
            },
            RpcCallOptions {
                deadline_ms: 20_000,
                ..Default::default()
            },
        )
        .await
        .expect("RemoveWorktree")
    };

    let main = remove("sp-main", false, true).await;
    assert!(!main.removed);
    assert_eq!(main.refusal, WorktreeRemovalRefusal::MainCheckout as i32);

    let state = remove("sp-fix", true, false).await;
    assert_eq!((state.path.as_str(), state.branch.as_str()), (path, "fix"));
    assert_eq!((state.changed_files, state.refusal), (1, 0));
    let kept = remove("sp-fix", false, false).await;
    assert!(!kept.removed && linked.join("draft.txt").exists());
    assert_eq!(kept.refusal, WorktreeRemovalRefusal::ChangedFiles as i32);

    assert!(remove("sp-fix", false, true).await.removed);
    assert!(!linked.exists() && repo.exists());
    assert!(
        run_git(&repo, &["branch"]).contains("fix"),
        "the branch stays"
    );

    session.close("test complete");
    core_session.close("test complete");
    daemon.stop().await;
    let _ = fs::remove_dir_all(&state_dir);
    let _ = fs::remove_dir_all(&work_root);
}
