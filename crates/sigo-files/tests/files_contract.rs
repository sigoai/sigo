//! Black-box contract tests for the `sigo-files` Layer 3 crate public facade.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use prost::Message;
use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::limits::MAX_SECURE_CHANNEL_FRAME;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_files::{
    ActiveAgentTerminal, AgentActivityPort, Config, CoreSessionRef, FilesManager, FilesOperationId,
    FilesRpc, ResolvedLocalRoot, RootKind, TerminalRootPort,
};
use sigo_platform::fs_watch::{FakeFsWatcher, FsChange, FsEvent};
use sigo_protocol::files::v1::{
    CancelOperationRequest, FilesFileReadPurpose, FilesServiceClient, FilesServiceServer,
    ListDirRequest, ReadDiffRequest, ReadFileRequest, SearchRequest, SetVisibilityRequest,
    WatchChangesRequest, WatchRequest, files_service, read_diff_response, read_file_response,
    watch_changes_response, watch_response,
};
use sigo_rpc::{
    RpcAuthorizer, RpcCallOptions, RpcCapability, RpcClient, RpcContext, RpcError, RpcRouter,
    StatusCode, Trailer,
};
use sigo_types::BoxFuture;
use sigo_types::error::codes;
use sigo_types::id::{CoreId, EnvironmentId, TerminalId, TerminalRef, WorkbenchSession};
use sigo_types::time::{FakeClock, UnixMs};
use tokio::sync::watch;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

struct NoCore;

impl TerminalRootPort for NoCore {
    fn list_core_sessions(&self) -> BoxFuture<'_, Vec<CoreSessionRef>> {
        Box::pin(async { Vec::new() })
    }
}

struct StaticAgents {
    calls: Arc<AtomicUsize>,
    terminals: Arc<Mutex<Vec<ActiveAgentTerminal>>>,
}

impl AgentActivityPort for StaticAgents {
    fn working_agents(&self) -> BoxFuture<'_, Vec<ActiveAgentTerminal>> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let terminals = self.terminals.lock().unwrap().clone();
        Box::pin(async move { terminals })
    }
}

fn temp_base(prefix: &str) -> PathBuf {
    let base = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
    fs::create_dir_all(&base).unwrap();
    base
}

fn manager_with_backend(
    fresh: FakeFsWatcher,
    terminal_root: Arc<dyn TerminalRootPort>,
    activity: Arc<dyn AgentActivityPort>,
) -> FilesManager {
    FilesManager::with_watcher_backend(
        Config::new(EnvironmentId::from_static("env-test"), TaskTracker::new()),
        terminal_root,
        activity,
        fresh,
    )
}

fn empty_manager(fresh: FakeFsWatcher) -> FilesManager {
    let agents = Arc::new(StaticAgents {
        calls: Arc::new(AtomicUsize::new(0)),
        terminals: Arc::new(Mutex::new(Vec::new())),
    });
    manager_with_backend(fresh, Arc::new(NoCore), agents)
}

fn register_root(
    manager: &FilesManager,
    repo: &Path,
    kind: RootKind,
    branch: Option<&str>,
) -> String {
    manager
        .register_resolved_local_root(ResolvedLocalRoot {
            root_path: fs::canonicalize(repo).unwrap(),
            name: "repo".to_owned(),
            kind,
            branch: branch.map(ToOwned::to_owned),
        })
        .handle
        .as_str()
        .to_owned()
}

#[derive(Clone)]
struct TestCaller {
    session: WorkbenchSession,
    revocation: watch::Receiver<bool>,
}

struct Capability {
    session: WorkbenchSession,
    context: RpcContext,
    revocation: watch::Receiver<bool>,
}

impl RpcCapability for Capability {
    fn revalidate(&self) -> Result<(), Trailer> {
        if *self.revocation.borrow() {
            return Err(Trailer::error(
                StatusCode::Unauthenticated,
                "session_required",
                "Access was revoked.",
            ));
        }
        Ok(())
    }
}

impl sigo_files::WorkbenchCall for Capability {
    fn rpc_context(&self) -> &RpcContext {
        &self.context
    }

    fn record_activity(&self) {}

    fn session_id(&self) -> WorkbenchSession {
        self.session.clone()
    }
}

struct TestAuthorizer;

impl RpcAuthorizer for TestAuthorizer {
    type Caller = TestCaller;
    type PublicCtx = Capability;
    type LocalOwnerCtx = Capability;
    type RelayDeviceCtx = Capability;
    type TrustedRelayCtx = Capability;
    type WorkbenchCtx = Capability;
    type RuntimeInternalCtx = Capability;

    fn caller_kind(&self, _caller: &Self::Caller) -> &'static str {
        "test"
    }

    fn revocation_signal(&self, caller: &Self::Caller) -> Option<watch::Receiver<bool>> {
        Some(caller.revocation.clone())
    }

    fn authorize_public(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::PublicCtx, Trailer> {
        Ok(Capability {
            session: caller.session.clone(),
            context,
            revocation: caller.revocation.clone(),
        })
    }

    fn authorize_local_owner(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::LocalOwnerCtx, Trailer> {
        self.authorize_public(caller, context)
    }

    fn authorize_relay_device(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::RelayDeviceCtx, Trailer> {
        self.authorize_public(caller, context)
    }

    fn authorize_trusted_relay(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::TrustedRelayCtx, Trailer> {
        self.authorize_public(caller, context)
    }

    fn authorize_workbench(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::WorkbenchCtx, Trailer> {
        let capability = self.authorize_public(caller, context)?;
        capability.revalidate()?;
        Ok(capability)
    }

    fn authorize_runtime_internal(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::RuntimeInternalCtx, Trailer> {
        self.authorize_public(caller, context)
    }

    fn authorize_remote_write(&self, _caller: &Self::Caller) -> Result<(), Trailer> {
        Ok(())
    }
}

struct Connection {
    client: FilesServiceClient,
    revocation: watch::Sender<bool>,
    dispatch: tokio::task::JoinHandle<()>,
}

fn connect(manager: FilesManager) -> Connection {
    connect_as(manager, WorkbenchSession::Local)
}

fn connect_as(manager: FilesManager, session: WorkbenchSession) -> Connection {
    let (revocation, revocation_rx) = watch::channel(false);
    let caller = TestCaller {
        session,
        revocation: revocation_rx,
    };
    let (client_carrier, server_carrier) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    let client_session = MuxSession::open_local(
        client_carrier,
        SessionRole::Initiator,
        SessionOptions::default(),
    );
    let server_session = MuxSession::open_local(
        server_carrier,
        SessionRole::Responder,
        SessionOptions::default(),
    );
    let router = Arc::new(
        RpcRouter::new(TestAuthorizer)
            .with_service(FilesServiceServer::new(FilesRpc::new(manager))),
    );
    let dispatch = router.spawn_dispatch(server_session, Arc::new(caller));
    Connection {
        client: FilesServiceClient::new(RpcClient::new(client_session)),
        revocation,
        dispatch,
    }
}

#[tokio::test]
async fn an_old_operation_guard_cannot_unregister_its_replacement() {
    let manager = empty_manager(FakeFsWatcher::default());
    let key = FilesOperationId::from_wire("key", WorkbenchSession::Local).unwrap();
    let (_, _, first) = manager.register_operation(Some(key.clone()));
    let (_, canceled, _replacement) = manager.register_operation(Some(key.clone()));
    drop(first);
    assert!(manager.cancel_operation(&key));
    assert!(*canceled.borrow());
}

#[tokio::test]
async fn explicit_cancellation_is_scoped_to_the_authenticated_caller() {
    let dir = temp_base("watch-cancel");
    let manager = empty_manager(FakeFsWatcher::default());
    let root = register_root(&manager, &dir, RootKind::Directory, None);
    let first = connect(manager.clone());
    let other = connect_as(manager, WorkbenchSession::Runtime);
    let mut stream = first
        .client
        .watch(
            &WatchRequest {
                root,
                operation_id: "same-key".into(),
                session_id: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(matches!(
        stream.recv().await.unwrap().unwrap().frame,
        Some(watch_response::Frame::Ready(_))
    ));
    let request = CancelOperationRequest {
        operation_id: "same-key".into(),
    };
    let result = other
        .client
        .cancel_operation(&request, RpcCallOptions::default())
        .await
        .unwrap();
    assert!(!result.cancelled);
    let result = first
        .client
        .cancel_operation(&request, RpcCallOptions::default())
        .await
        .unwrap();
    assert!(result.cancelled);
    first.dispatch.abort();
    other.dispatch.abort();
    fs::remove_dir_all(dir).unwrap();
}

fn domain_code(err: RpcError) -> String {
    match err {
        RpcError::Status { domain_code, .. } => domain_code,
        other => panic!("expected a trailer, got {other:?}"),
    }
}

#[tokio::test]
async fn missing_directory_preserves_io_cause_and_rpc_status() {
    let dir = temp_base("sigo-files-missing");
    let manager = empty_manager(FakeFsWatcher::default());
    let root = register_root(&manager, &dir, RootKind::Directory, None);
    let (_, mut cancel) = watch::channel(false);
    let err = manager
        .list_dir(&root.parse().unwrap(), "absent", &mut cancel)
        .await
        .unwrap_err();
    let source = std::error::Error::source(&err).unwrap();
    assert_eq!(
        source.downcast_ref::<std::io::Error>().unwrap().kind(),
        std::io::ErrorKind::NotFound
    );

    let conn = connect(manager);
    let err = conn
        .client
        .list_dir(
            &ListDirRequest {
                root,
                path: "absent".into(),
                operation_id: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    let RpcError::Status {
        status,
        domain_code,
        message,
        details,
        ..
    } = err
    else {
        panic!("expected a status trailer");
    };
    assert_eq!(status, StatusCode::NotFound as i32);
    assert_eq!(domain_code, codes::NOT_FOUND);
    assert_eq!(message, "Path not found.");
    assert!(details.is_empty());
    conn.dispatch.abort();
    fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn empty_text_preserves_present_zero_line_counts_on_the_wire() {
    let dir = temp_base("sigo-files-empty");
    fs::write(dir.join("empty"), []).unwrap();
    let manager = empty_manager(FakeFsWatcher::default());
    let root = register_root(&manager, &dir, RootKind::Directory, None);
    let connection = connect(manager);
    let mut stream = connection
        .client
        .read_file(
            &ReadFileRequest {
                root: root.clone(),
                path: "empty".into(),
                purpose: 99,
                ..Default::default()
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let response = stream.recv().await.unwrap().unwrap();
    let Some(read_file_response::Frame::Meta(frame)) = response.frame else {
        panic!("expected file metadata");
    };
    assert!(frame.done && !frame.partial);
    let mut meta = frame.meta.unwrap();
    assert_eq!(meta.root, root);
    // Exclude the random handle and filesystem timestamp from the byte fixture.
    meta.root.clear();
    meta.mtime_ms = 0;
    assert_eq!(
        meta.encode_to_vec(),
        b"\x12\x05empty\x20\x01\x2a\x0atext/plain\x38\x01\x48\x01\x60\x01"
    );
    assert!(stream.recv().await.unwrap().is_none());
    connection.dispatch.abort();
    fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn rpc_root_boundary_rejects_traversal_symlink_escape_and_sensitive_prefetch() {
    let base = temp_base("sigo-files-boundary");
    let repo = base.join("repo");
    let outside = base.join("outside");
    fs::create_dir_all(&repo).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("secret.txt"), "top secret\n").unwrap();
    fs::write(repo.join(".env"), "DEMO=1\n").unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&outside, repo.join("escape")).unwrap();
        std::os::unix::fs::symlink(outside.join("secret.txt"), repo.join("secret-link")).unwrap();
    }

    let fake = FakeFsWatcher::default();
    let manager = empty_manager(fake);
    let handle = register_root(&manager, &repo, RootKind::Directory, None);
    let connection = connect(manager);

    let err = connection
        .client
        .list_dir(
            &ListDirRequest {
                root: handle.clone(),
                path: "../outside".to_owned(),
                operation_id: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert_eq!(domain_code(err), codes::INVALID_PATH);

    #[cfg(unix)]
    {
        let err = connection
            .client
            .list_dir(
                &ListDirRequest {
                    root: handle.clone(),
                    path: "escape".to_owned(),
                    operation_id: String::new(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap_err();
        assert_eq!(domain_code(err), codes::OUTSIDE_ROOT);

        let mut stream = connection
            .client
            .read_file(
                &ReadFileRequest {
                    root: handle.clone(),
                    path: "secret-link".to_owned(),
                    max_bytes: 0,
                    has_max_bytes: false,
                    purpose: FilesFileReadPurpose::Open as i32,
                    operation_id: String::new(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        let err = stream.recv().await.unwrap_err();
        assert_eq!(domain_code(err), codes::OUTSIDE_ROOT);
    }

    let mut stream = connection
        .client
        .read_file(
            &ReadFileRequest {
                root: handle.clone(),
                path: ".env".to_owned(),
                max_bytes: 0,
                has_max_bytes: false,
                purpose: FilesFileReadPurpose::Prefetch as i32,
                operation_id: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let err = stream.recv().await.unwrap_err();
    assert_eq!(domain_code(err), codes::SENSITIVE_PREFETCH_DENIED);

    let err = connection
        .client
        .list_dir(
            &ListDirRequest {
                root: "missing".to_owned(),
                path: String::new(),
                operation_id: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert_eq!(domain_code(err), codes::ROOT_NOT_FOUND);

    let _ = fs::remove_dir_all(&base);
    connection.dispatch.abort();
}

#[tokio::test]
async fn rpc_chunked_read_tears_down_immediately_on_device_revocation() {
    let base = temp_base("sigo-files-revoke");
    let repo = base.join("repo");
    fs::create_dir_all(&repo).unwrap();
    let mut png = vec![
        0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ];
    png.resize(1024 * 1024, 0x5a);
    fs::write(repo.join("large.png"), &png).unwrap();

    let fake = FakeFsWatcher::default();
    let manager = empty_manager(fake);
    let handle = register_root(&manager, &repo, RootKind::Directory, None);
    let connection = connect(manager);

    let mut stream = connection
        .client
        .read_file(
            &ReadFileRequest {
                root: handle.clone(),
                path: "large.png".to_owned(),
                max_bytes: 0,
                has_max_bytes: false,
                purpose: FilesFileReadPurpose::Open as i32,
                operation_id: "op-revoke".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let first = stream.recv().await.unwrap().expect("meta frame");
    match first.frame {
        Some(read_file_response::Frame::Meta(meta)) => assert!(!meta.done),
        other => panic!("expected meta frame, got {other:?}"),
    }

    let _ = connection.revocation.send(true);

    let mut saw_teardown = false;
    let mut chunks_after_revoke = 0usize;
    loop {
        match stream.recv().await {
            Ok(Some(_)) => {
                chunks_after_revoke += 1;
                assert!(
                    chunks_after_revoke < 16,
                    "stream failed to tear down on revoke"
                );
            }
            Ok(None) => break,
            Err(RpcError::Status {
                status,
                domain_code,
                ..
            }) => {
                assert_eq!(status, StatusCode::Unauthenticated as i32);
                assert_eq!(domain_code, codes::DEVICE_REVOKED);
                saw_teardown = true;
                break;
            }
            Err(RpcError::Mux(_)) => {
                saw_teardown = true;
                break;
            }
            Err(other) => panic!("unexpected rpc error: {other:?}"),
        }
    }
    assert!(saw_teardown, "expected stream teardown on revocation");

    let err = connection
        .client
        .list_dir(
            &ListDirRequest {
                root: handle,
                path: String::new(),
                operation_id: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert_eq!(domain_code(err), codes::SESSION_REQUIRED);

    let _ = fs::remove_dir_all(&base);
    connection.dispatch.abort();
}

fn git(repo: &Path, args: &[&str]) {
    let status = std::process::Command::new("git")
        .args(args)
        .current_dir(repo)
        .env("GIT_AUTHOR_NAME", "Sigo Test")
        .env("GIT_AUTHOR_EMAIL", "test@sigo.local")
        .env("GIT_COMMITTER_NAME", "Sigo Test")
        .env("GIT_COMMITTER_EMAIL", "test@sigo.local")
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?} failed");
}

#[tokio::test]
async fn rpc_git_diff_changes_search_watch_and_revocation_teardown() {
    let base = temp_base("sigo-files-git");
    let repo = base.join("repo");
    fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-b", "main"]);
    fs::write(repo.join("README.md"), "# Hello\nline 1\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-m", "init"]);
    fs::write(repo.join("README.md"), "# Hello\nline 1\nline 2\n").unwrap();
    fs::write(repo.join("new.txt"), "brand new\n").unwrap();

    let fake = FakeFsWatcher::default();
    let manager = empty_manager(fake.clone());
    let handle = register_root(&manager, &repo, RootKind::Git, Some("main"));
    let connection = connect(manager);

    let mut diff_stream = connection
        .client
        .read_diff(
            &ReadDiffRequest {
                root: handle.clone(),
                path: "README.md".to_owned(),
                operation_id: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let first = diff_stream.recv().await.unwrap().unwrap();
    match first.frame {
        Some(read_diff_response::Frame::Meta(meta)) => {
            let meta = meta.meta.unwrap();
            assert_eq!(meta.added, 1);
            assert_eq!(meta.removed, 0);
        }
        other => panic!("expected diff meta, got {other:?}"),
    }
    let second = diff_stream.recv().await.unwrap().unwrap();
    match second.frame {
        Some(read_diff_response::Frame::Hunks(hunks)) => {
            assert_eq!(hunks.hunks.len(), 1);
            let lines = &hunks.hunks[0].lines;
            assert_eq!(
                lines.iter().map(|line| line.kind).collect::<Vec<_>>(),
                [1, 1, 2]
            );
            assert_eq!(lines[2].new_line, 3);
            assert!(lines[2].has_new_line && !lines[2].has_old_line);
        }
        other => panic!("expected diff hunks, got {other:?}"),
    }
    assert!(diff_stream.recv().await.unwrap().is_none());

    let mut changes_stream = connection
        .client
        .watch_changes(
            &WatchChangesRequest {
                root: handle.clone(),
                operation_id: String::new(),
                session_id: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(matches!(
        changes_stream.recv().await.unwrap().unwrap().frame,
        Some(watch_changes_response::Frame::Ready(_))
    ));
    let event = tokio::time::timeout(Duration::from_secs(5), changes_stream.recv())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    match event.frame {
        Some(watch_changes_response::Frame::Event(event)) => {
            let snapshot = event.snapshot.unwrap();
            assert!(snapshot.is_git_repo);
            assert_eq!(snapshot.entries.len(), 2);
            assert_eq!(snapshot.root, handle);
            assert!(!snapshot.unavailable);
            assert_eq!(snapshot.unavailable_reason, 0);
            let tracked = &snapshot.entries[0];
            assert_eq!(tracked.path, "README.md");
            assert_eq!(tracked.status, 2);
            assert!(tracked.has_added && tracked.has_removed);
            assert_eq!((tracked.added, tracked.removed), (1, 0));
            let untracked = &snapshot.entries[1];
            assert_eq!(untracked.path, "new.txt");
            assert_eq!(untracked.status, 1);
            assert!(untracked.untracked);
        }
        other => panic!("expected changes event, got {other:?}"),
    }
    drop(changes_stream);

    let mut search_stream = connection
        .client
        .search(
            &SearchRequest {
                root: handle.clone(),
                query: "new".to_owned(),
                limit: 0,
                has_limit: false,
                operation_id: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let chunk = search_stream.recv().await.unwrap().unwrap();
    assert!(chunk.done);
    assert_eq!(chunk.total_matches, 1);
    assert_eq!(chunk.entries[0].path, "new.txt");
    assert_eq!(chunk.entries[0].kind, 2);
    assert!(search_stream.recv().await.unwrap().is_none());

    let mut watch_stream = connection
        .client
        .watch(
            &WatchRequest {
                root: handle.clone(),
                operation_id: String::new(),
                session_id: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(matches!(
        watch_stream.recv().await.unwrap().unwrap().frame,
        Some(watch_response::Frame::Ready(_))
    ));
    let canonical = fs::canonicalize(&repo).unwrap();
    assert_eq!(fake.active_scopes().len(), 1);
    assert!(fake.emit(&canonical, FsEvent::Overflow));
    let watch_event = tokio::time::timeout(Duration::from_secs(5), watch_stream.recv())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    match watch_event.frame {
        Some(watch_response::Frame::Event(event)) => assert!(event.overflow),
        other => panic!("expected watch event, got {other:?}"),
    }

    let _ = connection.revocation.send(true);
    let err = tokio::time::timeout(Duration::from_secs(3), watch_stream.recv())
        .await
        .unwrap()
        .unwrap_err();
    assert_eq!(domain_code(err), codes::DEVICE_REVOKED);
    let released = async {
        while !fake.active_scopes().is_empty() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(5), released)
        .await
        .expect("last watch client releases the OS watcher");

    let _ = fs::remove_dir_all(&base);
    connection.dispatch.abort();
}

#[tokio::test]
async fn watch_and_agent_write_tracking_use_injected_backend_ports_and_fake_clock() {
    let base = temp_base("sigo-files-watch");
    let repo = base.join("repo");
    fs::create_dir_all(&repo).unwrap();
    let canonical = fs::canonicalize(&repo).unwrap();

    let fake = FakeFsWatcher::default();
    let clock = Arc::new(FakeClock::new(UnixMs(1_000)));
    let calls = Arc::new(AtomicUsize::new(0));
    let activity = Arc::new(StaticAgents {
        calls: Arc::clone(&calls),
        terminals: Arc::new(Mutex::new(vec![ActiveAgentTerminal {
            id: TerminalRef {
                core_id: CoreId::from_static("core-1"),
                terminal_id: TerminalId::from_static("terminal-1"),
            },
            cwd: canonical.to_string_lossy().into_owned(),
            name: Some("claude".to_owned()),
        }])),
    });
    let manager =
        FilesManager::with_watcher_backend(
            Config::new(EnvironmentId::from_static("env-test"), TaskTracker::new())
                .with_clock(Arc::<FakeClock>::clone(&clock)),
            Arc::new(NoCore),
            activity,
            fake.clone(),
        );
    let handle = register_root(&manager, &repo, RootKind::Directory, None);
    let (_cancel_tx, mut cancel) = watch::channel(false);
    let (_managed, watch_sub, mut agent_sub) = manager
        .watch_root(
            &handle.parse().unwrap(),
            WorkbenchSession::Local.into(),
            &mut cancel,
        )
        .await
        .unwrap();
    assert_eq!(fake.active_scopes().len(), 1);

    let file = canonical.join("written.txt");
    fs::write(&file, "hello\n").unwrap();
    assert!(fake.emit(
        &canonical,
        FsEvent::Changed {
            path: file.clone(),
            change: FsChange::Create,
        },
    ));

    let agent_sub = agent_sub
        .as_mut()
        .expect("local watch carries agent writes");
    let writes = tokio::time::timeout(Duration::from_secs(5), agent_sub.recv())
        .await
        .unwrap()
        .expect("agent write snapshot");
    assert_eq!(writes.len(), 1);
    assert_eq!(writes[0].path, "written.txt");
    assert_eq!(writes[0].agent_name.as_deref(), Some("claude"));
    assert!(calls.load(Ordering::SeqCst) >= 1);
    assert_eq!(writes[0].expires_at, 1000 + 4_000);

    clock.advance(Duration::from_millis(4_001));
    assert_eq!(
        manager.agent_write_tracker().get_active_writes(&canonical),
        Vec::<sigo_files::AgentWrite>::new()
    );

    drop(watch_sub);
    let released = async {
        while !fake.active_scopes().is_empty() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(5), released)
        .await
        .expect("dropping the last watch releases the backend scope");

    let _ = fs::remove_dir_all(&base);
}

#[tokio::test]
async fn set_visibility_validates_root_and_updates_session_state() {
    let base = temp_base("sigo-files-visibility");
    let repo = base.join("repo");
    fs::create_dir_all(&repo).unwrap();
    let manager = empty_manager(FakeFsWatcher::default());
    let handle = register_root(&manager, &repo, RootKind::Directory, None);
    let connection = connect(manager.clone());

    connection
        .client
        .set_visibility(
            &SetVisibilityRequest {
                session_id: String::new(),
                visible: false,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(!manager.is_session_visible(&WorkbenchSession::Local.into()));

    let other = connect_as(manager.clone(), WorkbenchSession::Runtime);
    other
        .client
        .set_visibility(
            &SetVisibilityRequest {
                session_id: "local".to_owned(),
                visible: true,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(!manager.is_session_visible(&WorkbenchSession::Local.into()));
    other.dispatch.abort();

    connection
        .client
        .set_visibility(
            &SetVisibilityRequest {
                session_id: "local".to_owned(),
                visible: true,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(manager.is_session_visible(&WorkbenchSession::Local.into()));
    let err = connection
        .client
        .set_open_files(
            &sigo_protocol::files::v1::SetOpenFilesRequest {
                root: handle,
                paths: vec!["../escape".to_owned()],
                session_id: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert_eq!(domain_code(err), codes::INVALID_PATH);

    let _ = fs::remove_dir_all(&base);
    connection.dispatch.abort();
    let _ = files_service::methods::FILES_HELLO;
}
