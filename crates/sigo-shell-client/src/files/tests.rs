use std::sync::atomic::{AtomicBool, AtomicUsize};

use sigo_environment_client::{
    ErrorKind, FilesAgentWriteInfo, FilesDiffHunkInfo, FilesDiffHunkLineInfo,
    FilesDiffLineKindInfo, FilesDiffMetaInfo, FilesDiffStatusInfo, FilesFileKindInfo,
    FilesReadFileMetaInfo, FilesSearchBatchInfo, FilesSearchMatchSpanInfo, FilesTerminalTargetKind,
    FilesWatchChangesEvent, FilesWatchEvent, FilesWatchEventKindInfo, FilesWatchFileChangeInfo,
};
use tokio::sync::mpsc;

use sigo_types::time::FakeClock;

use super::*;
use std::sync::Mutex;

mod snapshots;

#[test]
fn empty_rail_and_peek_keep_the_desktop_string_contract() {
    let rail = serde_json::to_value(FilesRailSlice::default()).unwrap();
    assert_eq!(
        (
            rail["environmentId"].as_str(),
            rail["coreId"].as_str(),
            rail["spaceId"].as_str()
        ),
        (Some(""), Some(""), Some(""))
    );
    let peek = serde_json::to_value(FilePeekSlice::default()).unwrap();
    assert_eq!(
        (peek["environmentId"].as_str(), peek["coreId"].as_str()),
        (Some(""), Some(""))
    );
    assert_eq!(
        serde_json::from_value::<FilesRailSlice>(rail).unwrap(),
        FilesRailSlice::default()
    );
    assert_eq!(
        serde_json::from_value::<FilePeekSlice>(peek).unwrap(),
        FilePeekSlice::default()
    );
}

struct FakeWatchStream {
    rx: mpsc::UnboundedReceiver<FilesWatchEvent>,
    active_count: Arc<AtomicUsize>,
    unknown_root: bool,
    cancelled: AtomicBool,
}

impl FakeWatchStream {
    fn new(
        rx: mpsc::UnboundedReceiver<FilesWatchEvent>,
        active_count: Arc<AtomicUsize>,
        unknown_root: bool,
    ) -> Self {
        active_count.fetch_add(1, Ordering::AcqRel);
        Self {
            rx,
            active_count,
            unknown_root,
            cancelled: AtomicBool::new(false),
        }
    }
}

impl Drop for FakeWatchStream {
    fn drop(&mut self) {
        if !self.cancelled.swap(true, Ordering::AcqRel) {
            self.active_count.fetch_sub(1, Ordering::AcqRel);
        }
    }
}

impl FilesWatchStreamPort for FakeWatchStream {
    fn recv(&mut self) -> BoxFuture<'_, Result<Option<FilesWatchEvent>, EnvironmentClientError>> {
        Box::pin(async move {
            if self.unknown_root {
                return Err(domain(codes::ROOT_NOT_FOUND));
            }
            Ok(self.rx.recv().await)
        })
    }

    fn cancel(&self) {
        if !self.cancelled.swap(true, Ordering::AcqRel) {
            self.active_count.fetch_sub(1, Ordering::AcqRel);
        }
    }
}

struct FakeWatchChangesStream {
    rx: mpsc::UnboundedReceiver<FilesWatchChangesEvent>,
    active_count: Arc<AtomicUsize>,
}

impl FakeWatchChangesStream {
    fn new(
        rx: mpsc::UnboundedReceiver<FilesWatchChangesEvent>,
        active_count: Arc<AtomicUsize>,
    ) -> Self {
        active_count.fetch_add(1, Ordering::AcqRel);
        Self { rx, active_count }
    }
}

impl FilesWatchChangesStreamPort for FakeWatchChangesStream {
    fn recv(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<FilesWatchChangesEvent>, EnvironmentClientError>> {
        Box::pin(async move { Ok(self.rx.recv().await) })
    }

    fn cancel(&self) {
        self.active_count.fetch_sub(1, Ordering::AcqRel);
    }
}

struct FakeSearchStream {
    batches: Vec<FilesSearchBatchInfo>,
}

impl FilesSearchStreamPort for FakeSearchStream {
    fn recv(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<FilesSearchBatchInfo>, EnvironmentClientError>> {
        Box::pin(async move {
            if self.batches.is_empty() {
                Ok(None)
            } else {
                Ok(Some(self.batches.remove(0)))
            }
        })
    }

    fn cancel(&self) {}
}

fn domain(code: &str) -> EnvironmentClientError {
    EnvironmentClientError::Call(CallError::domain(
        ErrorKind::FailedPrecondition,
        code.to_owned(),
        String::from("Remote machine is disconnected."),
    ))
}

const FIRST_TEXT: &str = "export function Files() {}\n";

/// A computer with one repository at `/Users/dev/sigo`.
struct FakeFilesPort {
    list_calls: Mutex<Vec<String>>,
    open_files_calls: Mutex<Vec<Vec<String>>>,
    /// Current root handle; a restarted Host answers with a new one.
    handle: Mutex<String>,
    offline: AtomicBool,
    /// The computer no longer trusts this device.
    revoked: AtomicBool,
    watches_opened: AtomicUsize,
    active_watch_streams: Arc<AtomicUsize>,
    active_changes_streams: Arc<AtomicUsize>,
    watch_tx: Mutex<Option<mpsc::UnboundedSender<FilesWatchEvent>>>,
    changes_tx: Mutex<Option<mpsc::UnboundedSender<FilesWatchChangesEvent>>>,
    /// Domain error code answered by every root, folder and file request.
    refuse_with: Mutex<Option<&'static str>>,
    /// Domain error code answered only by the named request.
    refuse_only: Mutex<Option<(&'static str, &'static str)>>,
    /// Text of every file; `None` once the files are deleted.
    text: Mutex<Option<String>>,
    kind: Mutex<FilesFileKindInfo>,
    /// Root entries beside `apps` and `README.md`.
    extra_file: Mutex<Option<&'static str>>,
    /// Holds the next `ReadFile`, which has already seen the text, until notified.
    read_gate: Mutex<Option<Arc<tokio::sync::Notify>>>,
    /// Query and limit of every search.
    search_calls: Mutex<Vec<(String, Option<u32>)>>,
    search_gate: Mutex<Option<Arc<tokio::sync::Notify>>>,
    /// What Host says about all matches of a search: how many, and whether it left some out.
    search_total: Mutex<(u64, bool)>,
    root_kind: Mutex<FilesRootKindInfo>,
    on_remote_machine: AtomicBool,
}

impl FakeFilesPort {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            list_calls: Mutex::default(),
            open_files_calls: Mutex::default(),
            handle: Mutex::new(String::from("root-1")),
            offline: AtomicBool::new(false),
            revoked: AtomicBool::new(false),
            watches_opened: AtomicUsize::new(0),
            active_watch_streams: Arc::default(),
            active_changes_streams: Arc::default(),
            watch_tx: Mutex::default(),
            changes_tx: Mutex::default(),
            refuse_with: Mutex::default(),
            refuse_only: Mutex::default(),
            text: Mutex::new(Some(String::from(FIRST_TEXT))),
            kind: Mutex::new(FilesFileKindInfo::Text),
            extra_file: Mutex::default(),
            read_gate: Mutex::default(),
            search_calls: Mutex::default(),
            search_gate: Mutex::default(),
            search_total: Mutex::new((1, false)),
            root_kind: Mutex::new(FilesRootKindInfo::Git),
            on_remote_machine: AtomicBool::new(false),
        })
    }

    fn check(&self) -> Result<(), EnvironmentClientError> {
        if self.offline.load(Ordering::Acquire) {
            return Err(EnvironmentClientError::Channel(ChannelError::NotConnected));
        }
        if self.revoked.load(Ordering::Acquire) {
            return Err(EnvironmentClientError::Channel(ChannelError::DeviceRevoked));
        }
        match *self.refuse_with.lock().unwrap() {
            Some(code) => Err(domain(code)),
            None => Ok(()),
        }
    }

    fn check_only(&self, request: &str) -> Result<(), EnvironmentClientError> {
        match *self.refuse_only.lock().unwrap() {
            Some((refused, code)) if refused == request => Err(domain(code)),
            _ => Ok(()),
        }
    }

    fn root(&self) -> FilesRootInfo {
        FilesRootInfo {
            handle: self.handle.lock().unwrap().clone(),
            name: "sigo".into(),
            kind: *self.root_kind.lock().unwrap(),
            branch: Some("feat/sigo-1112".into()),
            is_machine_target: self.on_remote_machine.load(Ordering::Acquire),
            root_path: Some("/Users/dev/sigo".into()),
        }
    }

    fn write(&self, text: &str) {
        *self.text.lock().unwrap() = Some(text.to_owned());
    }

    fn watches(&self) -> (usize, usize) {
        (
            self.watches_opened.load(Ordering::Acquire),
            self.active_watch_streams.load(Ordering::Acquire),
        )
    }

    fn send(&self, event: FilesWatchEvent) {
        let guard = self.watch_tx.lock().unwrap();
        guard.as_ref().unwrap().send(event).unwrap();
    }

    fn send_change(&self, path: &str, kind: FilesWatchEventKindInfo) {
        self.send(FilesWatchEvent::Event {
            root: "root-1".into(),
            seq: 1,
            dirs: vec![],
            files: vec![FilesWatchFileChangeInfo {
                path: path.into(),
                kind,
            }],
            git_meta_changed: false,
            changes_changed: true,
            branch: None,
            overflow: false,
            agent_writes: None,
        });
    }

    /// Breaks every stream; `offline` also refuses new connections.
    fn drop_connection(&self, offline: bool) {
        self.offline.store(offline, Ordering::Release);
        *self.watch_tx.lock().unwrap() = None;
        *self.changes_tx.lock().unwrap() = None;
    }
}

impl ShellFilesPort for FakeFilesPort {
    fn open_root_for_space<'a>(
        &'a self,
        _files_target: &'a FilesTarget,
        _space_id: &'a SpaceId,
        _operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<FilesRootInfo, EnvironmentClientError>> {
        Box::pin(async {
            self.check()?;
            Ok(self.root())
        })
    }

    fn open_root_for_file<'a>(
        &'a self,
        _files_target: &'a FilesTarget,
        path: &'a str,
        _operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<OpenRootForFileInfo, EnvironmentClientError>> {
        Box::pin(async move {
            self.check()?;
            Ok(OpenRootForFileInfo {
                root: self.root(),
                relative_path: path.trim_start_matches("/Users/dev/sigo/").to_owned(),
            })
        })
    }

    fn resolve_terminal_path<'a>(
        &'a self,
        _source: &'a FilesTerminalSource,
        target: &'a FilesTerminalTarget,
        _mode: FilesTerminalResolveModeInfo,
        _operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<ResolveTerminalPathInfo, EnvironmentClientError>> {
        Box::pin(async move {
            self.check()?;
            Ok(ResolveTerminalPathInfo {
                found: true,
                root: Some(self.root()),
                relative_path: format!("apps/desktop/{}", target.value),
                matched_literal: false,
            })
        })
    }

    fn list_dir<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        _operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<ListDirInfo, EnvironmentClientError>> {
        Box::pin(async move {
            self.list_calls.lock().unwrap().push(path.to_owned());
            self.check()?;
            let extra = *self.extra_file.lock().unwrap();
            let entries = if path.is_empty() {
                let mut entries = vec![
                    FilesDirEntryInfo {
                        name: "apps".into(),
                        path: "apps".into(),
                        kind: FilesEntryKindInfo::Directory,
                        chain: vec![],
                        size: None,
                        ignored: false,
                    },
                    FilesDirEntryInfo {
                        name: "README.md".into(),
                        path: "README.md".into(),
                        kind: FilesEntryKindInfo::File,
                        chain: vec![],
                        size: Some(420),
                        ignored: false,
                    },
                ];
                entries.extend(extra.map(|name| FilesDirEntryInfo {
                    name: name.into(),
                    path: name.into(),
                    kind: FilesEntryKindInfo::File,
                    chain: vec![],
                    size: Some(1),
                    ignored: false,
                }));
                entries
            } else {
                vec![FilesDirEntryInfo {
                    name: "FilesRail.tsx".into(),
                    path: format!("{path}/FilesRail.tsx"),
                    kind: FilesEntryKindInfo::File,
                    chain: vec![],
                    size: Some(1200),
                    ignored: false,
                }]
            };
            Ok(ListDirInfo {
                root: root.to_owned(),
                path: path.to_owned(),
                entries,
                truncated: false,
            })
        })
    }

    fn read_file<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        max_bytes: Option<u64>,
        _purpose: FilesReadPurpose,
        _operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<FilesReadFileResult, EnvironmentClientError>> {
        Box::pin(async move {
            let text = self.text.lock().unwrap().clone();
            let gate = self.read_gate.lock().unwrap().take();
            if let Some(gate) = gate {
                gate.notified().await;
            }
            self.check()?;
            let text = text.ok_or_else(|| domain(codes::NOT_FOUND))?;
            let mut bytes = text.into_bytes();
            let whole = bytes.len();
            // Host refuses to send more than 8 MiB at once.
            assert!(max_bytes.is_some_and(|max| max <= 8 * 1024 * 1024));
            bytes.truncate(usize::try_from(max_bytes.unwrap()).unwrap());
            Ok(FilesReadFileResult {
                meta: FilesReadFileMetaInfo {
                    root: root.to_owned(),
                    path: path.to_owned(),
                    size: 28,
                    kind: *self.kind.lock().unwrap(),
                    mime: "text/typescript".into(),
                    line_count: Some(2),
                    total_line_count: Some(2),
                    truncated: false,
                    git_state: "modified".into(),
                    mtime_ms: 1_700_000_000_000,
                    sensitive: false,
                },
                partial: bytes.len() < whole,
                bytes,
            })
        })
    }

    fn read_diff<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        _operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<FilesReadDiffResult, EnvironmentClientError>> {
        Box::pin(async move {
            self.check_only("read-diff")?;
            Ok(FilesReadDiffResult {
                meta: FilesDiffMetaInfo {
                    root: root.to_owned(),
                    path: path.to_owned(),
                    status: FilesDiffStatusInfo::Modified,
                    added: 1,
                    removed: 0,
                    ..Default::default()
                },
                hunks: vec![FilesDiffHunkInfo {
                    header: "@@ -1,0 +1,1 @@".into(),
                    old_start: 1,
                    old_lines: 0,
                    new_start: 1,
                    new_lines: 1,
                    lines: vec![FilesDiffHunkLineInfo {
                        kind: FilesDiffLineKindInfo::Add,
                        old_line: None,
                        new_line: Some(1),
                        text: "export function Files() {}".into(),
                    }],
                }],
            })
        })
    }

    fn watch_files<'a>(
        &'a self,
        root: &'a str,
        _operation_id: &'a OperationId,
        _session_id: &'a FilesSessionId,
    ) -> BoxFuture<'a, Result<Box<dyn FilesWatchStreamPort>, EnvironmentClientError>> {
        Box::pin(async move {
            let (tx, rx) = mpsc::unbounded_channel();
            let unknown_root = *self.handle.lock().unwrap() != root;
            if !unknown_root {
                let root = root.to_owned();
                tx.send(FilesWatchEvent::Ready { root }).unwrap();
                self.watches_opened.fetch_add(1, Ordering::AcqRel);
                *self.watch_tx.lock().unwrap() = Some(tx);
            }
            Ok::<Box<dyn FilesWatchStreamPort>, _>(Box::new(FakeWatchStream::new(
                rx,
                Arc::clone(&self.active_watch_streams),
                unknown_root,
            )))
        })
    }

    fn watch_changes<'a>(
        &'a self,
        _root: &'a str,
        _operation_id: &'a OperationId,
        _session_id: &'a FilesSessionId,
    ) -> BoxFuture<'a, Result<Box<dyn FilesWatchChangesStreamPort>, EnvironmentClientError>> {
        Box::pin(async move {
            let (tx, rx) = mpsc::unbounded_channel();
            *self.changes_tx.lock().unwrap() = Some(tx);
            Ok::<Box<dyn FilesWatchChangesStreamPort>, _>(Box::new(FakeWatchChangesStream::new(
                rx,
                Arc::clone(&self.active_changes_streams),
            )))
        })
    }

    fn search_files<'a>(
        &'a self,
        root: &'a str,
        query: &'a str,
        limit: Option<u32>,
        _operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<Box<dyn FilesSearchStreamPort>, EnvironmentClientError>> {
        Box::pin(async move {
            self.check_only("search")?;
            let call = (query.to_owned(), limit);
            self.search_calls.lock().unwrap().push(call);
            let gate = self.search_gate.lock().unwrap().take();
            if let Some(gate) = gate {
                gate.notified().await;
            }
            let (total_matches, truncated) = *self.search_total.lock().unwrap();
            Ok::<Box<dyn FilesSearchStreamPort>, _>(Box::new(FakeSearchStream {
                batches: vec![FilesSearchBatchInfo {
                    root: root.to_owned(),
                    seq: 1,
                    entries: vec![FilesSearchEntryInfo {
                        path: "apps/FilesRail.tsx".into(),
                        kind: FilesEntryKindInfo::File,
                        matches: vec![FilesSearchMatchSpanInfo { start: 5, end: 10 }],
                    }],
                    ancestors: vec!["apps".into()],
                    done: true,
                    total_matches,
                    truncated,
                    index_truncated: false,
                }],
            }))
        })
    }

    fn set_open_files<'a>(
        &'a self,
        _session_id: &'a FilesSessionId,
        _root: &'a str,
        paths: &'a [String],
    ) -> BoxFuture<'a, Result<(), EnvironmentClientError>> {
        Box::pin(async move {
            self.open_files_calls.lock().unwrap().push(paths.to_vec());
            self.check_only("set-open-files")?;
            Ok(())
        })
    }

    fn cancel_operation<'a>(
        &'a self,
        _operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        Box::pin(async { Ok(true) })
    }
}

struct FakeConnector {
    port: Arc<FakeFilesPort>,
    tasks: tokio_util::task::TaskTracker,
    is_local: bool,
}

impl FilesConnector for FakeConnector {
    fn connect<'a>(
        &'a self,
        _target: &'a FilesTarget,
    ) -> BoxFuture<'a, Result<FilesConnection, ChannelError>> {
        Box::pin(async {
            if self.port.offline.load(Ordering::Acquire) {
                return Err(ChannelError::NotConnected);
            }
            let port = Arc::clone(&self.port);
            Ok(FilesConnection {
                port,
                computer_name: String::from("vps-tokyo"),
                is_local: self.is_local,
            })
        })
    }

    fn spawn(&self, task: BoxFuture<'static, ()>) {
        drop(self.tasks.spawn(task));
    }
}

fn projection(port: &Arc<FakeFilesPort>, is_local: bool) -> Arc<FilesProjection> {
    let clock = Arc::new(FakeClock::new(UnixMs(0)));
    projection_with(port, is_local, Arc::default(), clock)
}

fn projection_with(
    port: &Arc<FakeFilesPort>,
    is_local: bool,
    snapshots: Arc<snapshots::MemoryCache>,
    clock: Arc<FakeClock>,
) -> Arc<FilesProjection> {
    let connector = Arc::new(FakeConnector {
        port: Arc::clone(port),
        tasks: tokio_util::task::TaskTracker::new(),
        is_local,
    });
    Arc::new(FilesProjection::new(
        FilesSessionId::from_static("sess-1"),
        connector,
        snapshots,
        clock,
        CancellationToken::new(),
    ))
}

/// Lets the background tasks work until `reached` holds. The clock of these tests is paused.
async fn until(what: &str, reached: impl Fn() -> bool) {
    for _ in 0..3_000 {
        if reached() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("never reached: {what}");
}

/// Gives every task that has something to do the time to do it.
async fn settle() {
    tokio::time::sleep(Duration::from_secs(10)).await;
}

fn target() -> FilesTarget {
    FilesTarget::new(
        EnvironmentId::from_static("env-1"),
        CoreId::from_static("core-1"),
    )
    .unwrap()
}

async fn open_rail(proj: &Arc<FilesProjection>) {
    proj.open_rail(&target(), &SpaceId::from_static("space-1"));
    until("the rail lists the root", || {
        !proj.files_rail_snapshot().entries.is_empty()
    })
    .await;
}

async fn open_peek(proj: &Arc<FilesProjection>, path: &str) {
    proj.open_file_peek(path, Some("file"));
    until("the peek shows the file", || {
        proj.file_peek_snapshot().kind == "text"
    })
    .await;
}

fn open_pane(
    proj: &Arc<FilesProjection>,
    path: &str,
) -> (FileViewId, SliceReceiver<FilePeekSlice>) {
    let id = proj.open_file_pane(target(), &format!("/Users/dev/sigo/{path}"));
    (id, proj.subscribe_file_pane(id).unwrap())
}

fn names(proj: &FilesProjection) -> Vec<String> {
    let rail = proj.files_rail_snapshot();
    rail.entries.into_iter().map(|entry| entry.name).collect()
}

#[tokio::test(start_paused = true)]
async fn the_rail_is_lazy_and_leaves_no_subscription_when_it_closes() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    settle().await;
    assert_eq!(port.watches(), (0, 0));
    assert!(port.list_calls.lock().unwrap().is_empty());

    open_rail(&proj).await;
    until("both streams are open", || {
        port.watches() == (1, 1) && port.active_changes_streams.load(Ordering::Acquire) == 1
    })
    .await;
    settle().await;
    assert!(port.list_calls.lock().unwrap().iter().all(String::is_empty));

    port.changes_tx
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .send(FilesWatchChangesEvent::Snapshot {
            root: "root-1".into(),
            seq: 1,
            snapshot: FilesChangesSnapshotInfo {
                root: "root-1".into(),
                is_git_repo: true,
                entries: vec![FilesChangeEntryInfo {
                    path: "apps/FilesRail.tsx".into(),
                    status: FilesChangeStatusInfo::Modified,
                    untracked: false,
                    added: Some(12),
                    removed: Some(3),
                    binary: false,
                }],
                file_count: 1,
                added: 12,
                removed: 3,
                truncated: false,
                unavailable: false,
                unavailable_reason: None,
            },
        })
        .unwrap();
    port.send(FilesWatchEvent::Event {
        root: "root-1".into(),
        seq: 1,
        dirs: vec!["apps".into()],
        files: vec![],
        git_meta_changed: false,
        changes_changed: true,
        branch: Some(Some("main".into())),
        overflow: false,
        agent_writes: Some(vec![FilesAgentWriteInfo {
            path: "apps/FilesRail.tsx".into(),
            agent_name: Some("claude".into()),
            updated_at: 1,
            expires_at: 100,
        }]),
    });
    proj.toggle_dir("apps").await;
    settle().await;

    let rail = proj.files_rail_snapshot();
    assert!(rail.open && rail.entries[0].expanded && rail.entries[0].contains_changes);
    assert_eq!(rail.root_detail, "main");
    assert_eq!(rail.entries[1].path, "apps/FilesRail.tsx");
    assert_eq!(rail.entries[1].git_status.as_deref(), Some("M"));
    assert_eq!(rail.entries[1].live_agent.as_deref(), Some("claude"));
    assert_eq!(rail.changes_file_count, 1);

    let before = proj.files_rail_notifications();
    proj.set_rail_tab("files");
    assert_eq!(proj.files_rail_notifications(), before);

    proj.close_rail();
    settle().await;
    assert_eq!(port.watches(), (1, 0));
    assert_eq!(port.active_changes_streams.load(Ordering::Acquire), 0);
}

#[tokio::test(start_paused = true)]
async fn a_failed_search_publishes_a_retryable_error_until_the_filter_changes() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    open_rail(&proj).await;
    proj.set_filter_open(true);
    *port.refuse_only.lock().unwrap() = Some(("search", "timeout"));
    assert!(proj.set_filter_query("rail").await.is_err());
    let rail = proj.files_rail_snapshot();
    assert_eq!(rail.filter_total_matches, None);
    assert!(rail.error.unwrap().contains("Try again"));

    proj.set_filter_open(false);
    assert!(proj.files_rail_snapshot().error.is_none());
    proj.set_filter_open(true);
    assert!(proj.set_filter_query("rail").await.is_err());
    *port.refuse_only.lock().unwrap() = None;
    proj.set_filter_query("rail").await.unwrap();
    let rail = proj.files_rail_snapshot();
    assert_eq!(rail.filter_total_matches, Some(1));
    assert!(rail.error.is_none());
}

#[tokio::test(start_paused = true)]
async fn a_filter_typed_while_the_rail_is_loading_is_applied_when_the_root_arrives() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    proj.open_rail(&target(), &SpaceId::from_static("space-1"));
    proj.set_filter_open(true);
    proj.set_filter_query("rail").await.unwrap();
    settle().await;
    let rail = proj.files_rail_snapshot();
    assert_eq!(rail.filter_query, "rail");
    assert_eq!(rail.filter_total_matches, Some(1));
    assert_eq!(port.search_calls.lock().unwrap().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn switching_spaces_clears_the_filter_and_cancels_the_old_search() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    open_rail(&proj).await;
    proj.set_filter_open(true);
    let gate = Arc::new(tokio::sync::Notify::new());
    *port.search_gate.lock().unwrap() = Some(Arc::clone(&gate));
    let pending = Arc::clone(&proj);
    let query = tokio::spawn(async move { pending.set_filter_query("rail").await.unwrap() });
    until("old search is pending", || {
        port.search_gate.lock().unwrap().is_none()
    })
    .await;
    proj.open_rail(&target(), &SpaceId::from_static("space-2"));
    settle().await;
    assert!(
        query.is_finished(),
        "switching roots must release the old search"
    );
    gate.notify_one();
    query.await.unwrap();
    assert_eq!(proj.files_rail_snapshot().filter_total_matches, None);
    assert_eq!(proj.files_rail_snapshot().filter_query, "");
}

#[tokio::test(start_paused = true)]
async fn a_new_query_cancels_old_requests_and_keeps_the_last_input_order() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    open_rail(&proj).await;
    proj.set_filter_open(true);
    let gate = Arc::new(tokio::sync::Notify::new());
    *port.search_gate.lock().unwrap() = Some(Arc::clone(&gate));
    let pending = Arc::clone(&proj);
    let query = tokio::spawn(async move { pending.set_filter_query("first").await.unwrap() });
    until("old search is pending", || {
        port.search_gate.lock().unwrap().is_none()
    })
    .await;

    let older = proj.set_filter_query("second");
    let latest = proj.set_filter_query("third");
    latest.await.unwrap();
    older.await.unwrap();
    settle().await;
    assert!(
        query.is_finished(),
        "the old request must not wait for its network reply"
    );
    query.await.unwrap();
    assert_eq!(proj.files_rail_snapshot().filter_query, "third");
    assert_eq!(port.search_calls.lock().unwrap().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn the_filter_asks_for_2000_files_and_keeps_how_many_match() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    open_rail(&proj).await;
    let total = || {
        let rail = proj.files_rail_snapshot();
        (rail.filter_total_matches, rail.filter_truncated)
    };
    proj.set_filter_open(true);
    assert_eq!(total(), (None, false));

    *port.search_total.lock().unwrap() = (5_312, true);
    proj.set_filter_query(" rail ").await.unwrap();
    assert_eq!(
        *port.search_calls.lock().unwrap(),
        [(String::from("rail"), Some(2_000))]
    );
    assert_eq!(names(&proj), ["FilesRail.tsx"]);
    assert_eq!(total(), (Some(5_312), true));

    *port.search_total.lock().unwrap() = (0, false);
    proj.set_filter_query("rails").await.unwrap();
    assert_eq!(total(), (Some(0), false));

    // A blank query shows the tree again, which is no answer to a search.
    proj.set_filter_query("  ").await.unwrap();
    assert_eq!(total(), (None, false));
    assert_eq!(names(&proj), ["apps", "README.md"]);
    assert_eq!(port.search_calls.lock().unwrap().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn an_empty_changes_list_says_what_it_means() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    let state = || proj.files_rail_snapshot().changes_state;
    assert_eq!(state(), "loading");
    open_rail(&proj).await;
    until("the changes stream is open", || {
        port.active_changes_streams.load(Ordering::Acquire) == 1
    })
    .await;
    assert_eq!(state(), "loading");

    for (is_git_repo, unavailable, expected) in [
        (true, false, "ready"),
        (true, true, "unavailable"),
        (false, false, "notGit"),
    ] {
        let snapshot = FilesChangesSnapshotInfo {
            root: "root-1".into(),
            is_git_repo,
            entries: vec![],
            file_count: 0,
            added: 0,
            removed: 0,
            truncated: false,
            unavailable,
            unavailable_reason: None,
        };
        let event = FilesWatchChangesEvent::Snapshot {
            root: "root-1".into(),
            seq: 1,
            snapshot,
        };
        let changes = port.changes_tx.lock().unwrap().clone().unwrap();
        changes.send(event).unwrap();
        settle().await;
        assert_eq!(state(), expected);
    }

    // The root alone answers for a folder outside Git.
    let port = FakeFilesPort::new();
    *port.root_kind.lock().unwrap() = FilesRootKindInfo::Directory;
    let proj = projection(&port, true);
    open_rail(&proj).await;
    assert_eq!(proj.files_rail_snapshot().changes_state, "notGit");
}

#[tokio::test(start_paused = true)]
async fn a_binary_file_in_the_peek_cannot_become_a_pane() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    open_rail(&proj).await;
    open_peek(&proj, "a.rs").await;
    assert!(proj.file_peek_snapshot().can_pin_as_pane);
    *port.kind.lock().unwrap() = FilesFileKindInfo::Binary;
    port.send_change("a.rs", FilesWatchEventKindInfo::Update);
    settle().await;
    let peek = proj.file_peek_snapshot();
    assert_eq!(peek.kind, "binary");
    assert!(!peek.can_pin_as_pane);
}

#[tokio::test(start_paused = true)]
async fn the_rail_the_peek_and_two_panes_share_one_watch() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    open_rail(&proj).await;
    open_peek(&proj, "a.rs").await;
    let (first, first_pane) = open_pane(&proj, "b.rs");
    let (second, second_pane) = open_pane(&proj, "c.rs");
    settle().await;
    assert_eq!(port.watches(), (1, 1));
    let reported = || port.open_files_calls.lock().unwrap().last().cloned();
    assert_eq!(reported().unwrap(), ["a.rs", "b.rs", "c.rs"]);

    // Closing one file keeps the others reported, and closing the rail keeps the panes live.
    proj.close_file_peek();
    proj.close_rail();
    settle().await;
    assert_eq!(reported().unwrap(), ["b.rs", "c.rs"]);
    assert_eq!(port.watches(), (1, 1));
    port.write("second\n");
    port.send_change("b.rs", FilesWatchEventKindInfo::Update);
    settle().await;
    assert_eq!(first_pane.borrow_clone().content, "second\n");
    assert_eq!(second_pane.borrow_clone().content, FIRST_TEXT);

    proj.close_file_pane(first);
    proj.close_file_pane(second);
    settle().await;
    assert_eq!(port.watches(), (1, 0));
    assert_eq!(reported().unwrap(), Vec::<String>::new());
}

#[tokio::test(start_paused = true)]
async fn created_and_deleted_files_appear_and_disappear_in_the_tree() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    open_rail(&proj).await;
    settle().await;
    // macOS reports a file that is created and written at once as an update.
    *port.extra_file.lock().unwrap() = Some("new.rs");
    port.send_change("new.rs", FilesWatchEventKindInfo::Update);
    settle().await;
    assert_eq!(names(&proj), ["apps", "README.md", "new.rs"]);
    *port.extra_file.lock().unwrap() = None;
    port.send_change("new.rs", FilesWatchEventKindInfo::Delete);
    settle().await;
    assert_eq!(names(&proj), ["apps", "README.md"]);

    // Writing a file that is already listed changes no row.
    port.list_calls.lock().unwrap().clear();
    port.send_change("README.md", FilesWatchEventKindInfo::Update);
    port.send_change("apps/deep/a.rs", FilesWatchEventKindInfo::Update);
    settle().await;
    assert!(port.list_calls.lock().unwrap().is_empty());
}

#[tokio::test(start_paused = true)]
async fn overflow_reads_every_open_file_and_loaded_folder_again() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    open_rail(&proj).await;
    proj.toggle_dir("apps").await;
    open_peek(&proj, "a.rs").await;
    let (_, pane) = open_pane(&proj, "b.rs");
    settle().await;
    port.list_calls.lock().unwrap().clear();
    port.write("after overflow\n");
    *port.extra_file.lock().unwrap() = Some("new.rs");
    port.send(FilesWatchEvent::Event {
        root: "root-1".into(),
        seq: 1,
        dirs: vec![],
        files: vec![],
        git_meta_changed: false,
        changes_changed: true,
        branch: None,
        overflow: true,
        agent_writes: None,
    });
    settle().await;
    assert_eq!(*port.list_calls.lock().unwrap(), ["", "apps"]);
    assert!(names(&proj).contains(&String::from("new.rs")));
    assert_eq!(proj.file_peek_snapshot().content, "after overflow\n");
    assert_eq!(pane.borrow_clone().content, "after overflow\n");
}

#[tokio::test(start_paused = true)]
async fn a_lost_connection_keeps_everything_and_recovers_by_itself() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    open_rail(&proj).await;
    let (_, pane) = open_pane(&proj, "b.rs");
    settle().await;

    port.drop_connection(true);
    settle().await;
    assert!(proj.files_rail_snapshot().offline);
    assert_eq!(names(&proj), ["apps", "README.md"]);
    let shown = pane.borrow_clone();
    assert_eq!(
        (shown.freshness.label(), shown.content.as_str()),
        ("offline", FIRST_TEXT)
    );

    // Host restarted: the old handle is unknown and the files changed meanwhile.
    *port.handle.lock().unwrap() = String::from("root-2");
    port.write("while offline\n");
    *port.extra_file.lock().unwrap() = Some("new.rs");
    port.offline.store(false, Ordering::Release);
    settle().await;
    let rail = proj.files_rail_snapshot();
    assert!(!rail.offline && rail.error.is_none());
    assert_eq!(rail.root_handle, "root-2");
    assert_eq!(names(&proj), ["apps", "README.md", "new.rs"]);
    let shown = pane.borrow_clone();
    assert_eq!(
        (shown.freshness.label(), shown.content.as_str()),
        ("live", "while offline\n")
    );
    assert_eq!(port.watches(), (2, 1));
    assert_eq!(port.active_changes_streams.load(Ordering::Acquire), 1);

    port.write("live again\n");
    port.send_change("b.rs", FilesWatchEventKindInfo::Update);
    settle().await;
    assert_eq!(pane.borrow_clone().content, "live again\n");
}

#[tokio::test(start_paused = true)]
async fn files_opened_while_the_computer_is_away_load_when_it_is_back() {
    let port = FakeFilesPort::new();
    port.offline.store(true, Ordering::Release);
    let proj = projection(&port, true);
    proj.open_rail(&target(), &SpaceId::from_static("space-1"));
    let (_, pane) = open_pane(&proj, "b.rs");
    settle().await;
    assert!(proj.files_rail_snapshot().offline);
    assert_eq!(pane.borrow_clone().kind, "error");

    port.offline.store(false, Ordering::Release);
    settle().await;
    assert!(!proj.files_rail_snapshot().offline);
    assert_eq!(names(&proj), ["apps", "README.md"]);
    assert_eq!(pane.borrow_clone().content, FIRST_TEXT);
}

#[tokio::test(start_paused = true)]
async fn a_deleted_file_keeps_its_last_content_until_it_is_back() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    open_rail(&proj).await;
    open_peek(&proj, "src/b.rs").await;
    assert!(proj.file_peek_snapshot().can_pin_as_pane);
    let (_, pane) = open_pane(&proj, "src/b.rs");
    settle().await;
    *port.text.lock().unwrap() = None;
    // Deleting the folder reports the folder only.
    port.send_change("src", FilesWatchEventKindInfo::Delete);
    settle().await;
    let shown = pane.borrow_clone();
    assert_eq!(
        (shown.freshness.label(), shown.content.as_str()),
        ("deleted", FIRST_TEXT)
    );
    assert!(!proj.file_peek_snapshot().can_pin_as_pane);
    port.write("back\n");
    port.send_change("src/b.rs", FilesWatchEventKindInfo::Create);
    settle().await;
    let shown = pane.borrow_clone();
    assert_eq!(
        (shown.freshness.label(), shown.content.as_str()),
        ("live", "back\n")
    );
}

#[tokio::test(start_paused = true)]
async fn an_older_read_never_replaces_newer_content() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    // The rail has the root online, so the read of the pane and the re-read overlap.
    open_rail(&proj).await;
    settle().await;
    let gate = Arc::new(tokio::sync::Notify::new());
    *port.read_gate.lock().unwrap() = Some(Arc::clone(&gate));
    let (_, pane) = open_pane(&proj, "b.rs");
    until("the first read is held", || {
        port.read_gate.lock().unwrap().is_none()
    })
    .await;
    port.write("newer\n");
    port.send_change("b.rs", FilesWatchEventKindInfo::Update);
    settle().await;
    assert_eq!(pane.borrow_clone().content, "newer\n");
    gate.notify_one();
    settle().await;
    assert_eq!(pane.borrow_clone().content, "newer\n");
}

#[tokio::test(start_paused = true)]
async fn a_live_update_keeps_the_view_the_user_chose() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    open_rail(&proj).await;
    open_peek(&proj, "a.rs").await;
    proj.set_peek_view_mode("diff");
    port.write("second\n");
    port.send_change("a.rs", FilesWatchEventKindInfo::Update);
    settle().await;
    let peek = proj.file_peek_snapshot();
    assert_eq!(
        (peek.view_mode.as_str(), peek.content.as_str()),
        ("diff", "second\n")
    );
}

#[tokio::test(start_paused = true)]
async fn an_unanswered_read_is_repeated() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    let (_, pane) = open_pane(&proj, "b.rs");
    settle().await;
    port.write("second\n");
    *port.refuse_with.lock().unwrap() = Some("timeout");
    port.send_change("b.rs", FilesWatchEventKindInfo::Update);
    settle().await;
    assert_eq!(pane.borrow_clone().content, FIRST_TEXT);
    *port.refuse_with.lock().unwrap() = None;
    settle().await;
    assert_eq!(pane.borrow_clone().content, "second\n");
}

#[tokio::test(start_paused = true)]
async fn a_change_is_read_from_the_root_of_the_rail() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    assert!(proj.read_change("b.rs").await.is_err(), "no rail is open");
    open_rail(&proj).await;
    let patch = proj.read_change("b.rs").await.unwrap();
    assert!(patch.starts_with("--- a/b.rs\n+++ b/b.rs\n@@ "));
    assert!(!proj.file_peek_snapshot().open);
}

#[tokio::test(start_paused = true)]
async fn opens_file_peek_from_rail_terminal_link_and_chat_card() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);

    open_rail(&proj).await;
    proj.open_file_peek("apps/FilesRail.tsx", Some("diff"));
    settle().await;
    let peek = proj.file_peek_snapshot();
    assert!(peek.open && peek.has_diff && peek.can_open_externally);
    assert_eq!(
        (peek.source.as_str(), peek.view_mode.as_str()),
        ("rail", "diff")
    );
    assert!(peek.diff_patch.contains("+export function Files() {}"));

    let link = FilesTerminalTarget {
        kind: FilesTerminalTargetKind::Relative,
        value: "src/files/FilesRail.tsx".into(),
        raw_value: "src/files/FilesRail.tsx:14".into(),
        directory_uri: "file:///Users/dev/sigo/apps/desktop".into(),
    };
    let source =
        FilesTerminalSource::new(target(), sigo_types::id::TerminalId::from_static("term-1"));
    proj.open_file_from_terminal_link(
        source,
        link,
        Some("Opened from pnpm dev"),
        Some(14),
        Some(3),
    );
    settle().await;
    let peek = proj.file_peek_snapshot();
    assert_eq!(peek.source, "terminal");
    assert_eq!(peek.path, "apps/desktop/src/files/FilesRail.tsx");
    assert_eq!(peek.highlight_line, Some(14));
    assert_eq!(peek.origin_label.as_deref(), Some("Opened from pnpm dev"));

    proj.open_file_from_chat(
        target(),
        "apps/desktop/src/files/FilesRail.tsx",
        Some("--- a/x\n+++ b/x\n@@ -1,0 +1,1 @@\n+hi\n"),
    );
    settle().await;
    let peek = proj.file_peek_snapshot();
    assert_eq!(
        (peek.source.as_str(), peek.view_mode.as_str()),
        ("chat", "diff")
    );

    proj.close_file_peek();
    assert!(!proj.file_peek_snapshot().open);
}

#[tokio::test(start_paused = true)]
async fn only_a_page_on_this_computer_opens_in_the_browser() {
    let link = |path: &str, line| sigo_terminal_client::FilePeekState {
        open: true,
        environment_id: Some(target().environment_id().clone()),
        core_id: Some(target().core_id().clone()),
        terminal_id: Some(sigo_types::id::TerminalId::from_static("term-1")),
        raw_path: path.into(),
        resolved_path: path.into(),
        line,
        ..Default::default()
    };
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    for page in ["design.html", "design.HTM"] {
        assert_eq!(
            proj.local_web_page(&link(page, None)).await,
            Some(format!("/Users/dev/sigo/apps/desktop/{page}"))
        );
    }
    assert_eq!(proj.local_web_page(&link("notes.txt", None)).await, None);
    assert_eq!(proj.local_web_page(&link("a.html", Some(3))).await, None);

    let elsewhere = projection(&port, false);
    assert_eq!(elsewhere.local_web_page(&link("a.html", None)).await, None);
    port.on_remote_machine.store(true, Ordering::Release);
    assert_eq!(proj.local_web_page(&link("a.html", None)).await, None);
}

#[test]
fn pure_peek_builders_handle_chat_patches_loading_and_failures() {
    let chat = build_direct_chat_patch_peek(
        "docs/README.md",
        "--- a/docs/README.md\n+++ b/docs/README.md\n@@ -1,1 +1,2 @@\n-old\n+new\n+more\n",
        false,
    );
    assert!(!chat.can_open_externally);
    assert_eq!(chat.name, "README.md");
    assert_eq!(chat.dir, "docs");
    assert!(chat.is_markdown);
    assert_eq!(chat.added, 2);
    assert_eq!(chat.removed, 1);
    assert_eq!(chat.view_mode, "diff");

    let loading = build_loading_file_slice("pane", "src/main.rs", true);
    assert_eq!(loading.source, "pane");
    assert_eq!(loading.kind, "loading");
    assert!(!loading.can_pin_as_pane);

    let failed = build_failed_file_slice(
        "terminal",
        "/repo/src/lib.rs",
        &EnvironmentClientError::Channel(ChannelError::NotConnected),
    );
    assert_eq!(
        (failed.kind.as_str(), failed.content.as_str()),
        ("error", "")
    );
    assert!(failed.error.unwrap().contains("Reconnect"));
    assert!(!failed.can_open_externally);
}

#[tokio::test(start_paused = true)]
async fn a_file_pane_shows_its_content_kind_and_diff() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    let (_, pane) = open_pane(&proj, "apps/desktop/src/files/FilesRail.tsx");
    assert_eq!(pane.borrow_clone().kind, "loading");
    settle().await;
    let slice = pane.borrow_clone();
    assert!(slice.open && slice.has_diff && !slice.can_pin_as_pane);
    assert_eq!(
        (slice.source.as_str(), slice.name.as_str(), slice.added),
        ("pane", "FilesRail.tsx", 1)
    );
    assert_eq!(slice.dir, "apps/desktop/src/files");
    assert_eq!(
        (slice.content.as_str(), slice.mime.as_str()),
        (FIRST_TEXT, "text/typescript")
    );

    for (kind, shown) in [
        (FilesFileKindInfo::Image, "image"),
        (FilesFileKindInfo::Binary, "binary"),
    ] {
        *port.kind.lock().unwrap() = kind;
        port.send_change(
            "apps/desktop/src/files/FilesRail.tsx",
            FilesWatchEventKindInfo::Update,
        );
        settle().await;
        let slice = pane.borrow_clone();
        assert_eq!((slice.kind.as_str(), slice.content.as_str()), (shown, ""));
    }
}

#[test]
fn only_a_file_on_this_computer_opens_externally() {
    let mut root = FakeFilesPort::new().root();
    let mut slice = FilePeekSlice::default();
    slice.enter_root(&root, "a.rs", true);
    assert!(slice.can_open_externally);
    slice.enter_root(&root, "a.rs", false);
    assert!(!slice.can_open_externally);
    // A Remote machine has its files elsewhere, also when this computer reaches it.
    root.is_machine_target = true;
    slice.enter_root(&root, "a.rs", true);
    assert!(!slice.can_open_externally);
}

#[tokio::test(start_paused = true)]
async fn host_refusals_become_error_states_with_a_next_step() {
    let port = FakeFilesPort::new();
    *port.refuse_with.lock().unwrap() = Some("unavailable");
    let proj = projection(&port, false);

    proj.open_rail(&target(), &SpaceId::from_static("space-1"));
    settle().await;
    let rail = proj.files_rail_snapshot();
    assert!(rail.open && !rail.loading && !rail.offline && rail.entries.is_empty());
    let shown = "Remote machine is disconnected. Check the computer and try again.";
    assert_eq!(rail.error.as_deref(), Some(shown));

    let pane = proj.open_file_pane(target(), "/repo/a.rs");
    let pane = proj.subscribe_file_pane(pane).unwrap();
    settle().await;
    let pane = pane.borrow_clone();
    assert_eq!((pane.kind.as_str(), pane.content.as_str()), ("error", ""));
    assert_eq!(pane.error.as_deref(), Some(shown));
    assert!(!pane.can_open_externally);

    let source =
        FilesTerminalSource::new(target(), sigo_types::id::TerminalId::from_static("term-1"));
    let link = FilesTerminalTarget {
        value: String::from("/repo/a.rs"),
        ..FilesTerminalTarget::default()
    };
    proj.open_file_from_terminal_link(source, link, None, None, None);
    settle().await;
    let peek = proj.file_peek_snapshot();
    assert_eq!((peek.kind.as_str(), peek.content.as_str()), ("error", ""));
    assert_eq!(
        (peek.name.as_str(), peek.source.as_str()),
        ("a.rs", "terminal")
    );

    // A Chat card still has its own patch; without one it shows the failure.
    proj.open_file_from_chat(target(), "/repo/a.rs", Some("+hi\n"));
    settle().await;
    let peek = proj.file_peek_snapshot();
    assert_eq!(peek.view_mode, "diff");
    assert!(!peek.can_open_externally);
    proj.open_file_from_chat(target(), "/repo/a.rs", None);
    settle().await;
    assert_eq!(proj.file_peek_snapshot().kind, "error");
}

#[tokio::test(start_paused = true)]
async fn try_again_loads_the_same_file() {
    let port = FakeFilesPort::new();
    *port.refuse_with.lock().unwrap() = Some("outside_root");
    let proj = projection(&port, true);
    proj.open_file_from_chat(target(), "/Users/dev/sigo/a.rs", None);
    settle().await;
    assert_eq!(proj.file_peek_snapshot().kind, "error");
    *port.refuse_with.lock().unwrap() = None;
    proj.retry_file_peek();
    assert_eq!(proj.file_peek_snapshot().kind, "loading");
    settle().await;
    let peek = proj.file_peek_snapshot();
    assert_eq!(
        (peek.path.as_str(), peek.content.as_str()),
        ("a.rs", FIRST_TEXT)
    );
}

#[tokio::test(start_paused = true)]
async fn a_refused_folder_collapses_and_reads_again() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    open_rail(&proj).await;
    settle().await;
    *port.refuse_with.lock().unwrap() = Some("timeout");
    proj.toggle_dir("apps").await;
    let rail = proj.files_rail_snapshot();
    assert!(rail.error.is_some() && !rail.entries[0].expanded);

    *port.refuse_with.lock().unwrap() = None;
    proj.toggle_dir("apps").await;
    let rail = proj.files_rail_snapshot();
    assert!(rail.error.is_none() && rail.entries[0].expanded);
}

#[tokio::test(start_paused = true)]
async fn a_folder_that_did_not_open_leaves_no_error_once_the_computer_is_back() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    open_rail(&proj).await;
    settle().await;
    port.drop_connection(true);
    settle().await;
    let rail = proj.files_rail_snapshot();
    assert!(rail.offline && !rail.entries[0].listed);
    proj.toggle_dir("apps").await;
    assert!(!proj.files_rail_snapshot().entries[0].expanded);

    port.offline.store(false, Ordering::Release);
    settle().await;
    let rail = proj.files_rail_snapshot();
    assert_eq!((rail.offline, rail.error), (false, None));
    proj.toggle_dir("apps").await;
    assert!(proj.files_rail_snapshot().entries[0].listed);
}

#[tokio::test(start_paused = true)]
async fn the_open_files_are_reported_again_after_an_unanswered_report() {
    let port = FakeFilesPort::new();
    *port.refuse_only.lock().unwrap() = Some(("set-open-files", "timeout"));
    let proj = projection(&port, true);
    open_rail(&proj).await;
    let _pane = open_pane(&proj, "b.rs");
    settle().await;
    *port.refuse_only.lock().unwrap() = None;
    let refused = port.open_files_calls.lock().unwrap().len();
    settle().await;
    let calls = port.open_files_calls.lock().unwrap().clone();
    assert_eq!(calls[refused..], [["b.rs"]]);
}

#[tokio::test(start_paused = true)]
async fn a_diff_that_was_not_answered_keeps_the_last_one_and_is_read_again() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    open_rail(&proj).await;
    let (_, pane) = open_pane(&proj, "b.rs");
    settle().await;
    let patch = pane.borrow_clone().diff_patch;
    assert_ne!(patch, "");

    *port.refuse_only.lock().unwrap() = Some(("read-diff", "timeout"));
    port.write("second\n");
    port.send_change("b.rs", FilesWatchEventKindInfo::Update);
    settle().await;
    let shown = pane.borrow_clone();
    assert_eq!(
        (shown.content.as_str(), &shown.diff_patch),
        ("second\n", &patch)
    );
    assert!(shown.has_diff && shown.added == 1);

    // No event comes for it: the root repeats the read by itself.
    *port.refuse_only.lock().unwrap() = None;
    *port.text.lock().unwrap() = Some(String::from("third\n"));
    settle().await;
    assert_eq!(pane.borrow_clone().content, "third\n");
}

#[tokio::test(start_paused = true)]
async fn another_core_never_shows_the_previous_tree() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    open_rail(&proj).await;
    *port.refuse_with.lock().unwrap() = Some("root_not_found");
    let machine = FilesTarget::new(
        EnvironmentId::from_static("env-1"),
        CoreId::from_static("machine-1"),
    )
    .unwrap();
    proj.open_rail(&machine, &SpaceId::from_static("space-1"));
    settle().await;
    let rail = proj.files_rail_snapshot();
    assert!(rail.entries.is_empty() && rail.root_handle.is_empty());
    assert!(rail.error.is_some());
}

#[tokio::test(start_paused = true)]
async fn closing_a_loading_peek_keeps_it_closed() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    // The rail has the root online, so only the held read can fill the peek.
    open_rail(&proj).await;
    settle().await;
    let gate = Arc::new(tokio::sync::Notify::new());
    *port.read_gate.lock().unwrap() = Some(Arc::clone(&gate));
    proj.open_file_from_chat(target(), "/repo/a.rs", None);
    until("the read is held", || {
        port.read_gate.lock().unwrap().is_none()
    })
    .await;
    assert_eq!(proj.file_peek_snapshot().kind, "loading");
    proj.close_file_peek();
    gate.notify_one();
    settle().await;
    assert!(!proj.file_peek_snapshot().open);
}

fn agent_event(writes: &[&str]) -> FilesWatchEvent {
    let agent_writes = writes.iter().map(|path| FilesAgentWriteInfo {
        path: (*path).into(),
        agent_name: Some("claude".into()),
        updated_at: 1,
        expires_at: 100,
    });
    FilesWatchEvent::Event {
        root: "root-1".into(),
        seq: 1,
        dirs: vec![],
        files: vec![],
        git_meta_changed: false,
        changes_changed: false,
        branch: None,
        overflow: false,
        agent_writes: Some(agent_writes.collect()),
    }
}

fn written(pane: &SliceReceiver<FilePeekSlice>) -> Vec<(u32, u32)> {
    let lines = pane.borrow_clone().written_lines;
    lines.iter().map(|range| (range.start, range.end)).collect()
}

/// A pane that shows the lines `a`, `b` and `c`.
async fn open_three_lines(
    port: &Arc<FakeFilesPort>,
) -> (Arc<FilesProjection>, SliceReceiver<FilePeekSlice>) {
    port.write("a\nb\nc\n");
    let proj = projection(port, true);
    let (_, pane) = open_pane(&proj, "src/b.rs");
    settle().await;
    assert_eq!(pane.borrow_clone().content, "a\nb\nc\n");
    (proj, pane)
}

async fn change(port: &FakeFilesPort, text: &str) {
    port.write(text);
    port.send_change("src/b.rs", FilesWatchEventKindInfo::Update);
    tokio::time::sleep(Duration::from_millis(500)).await;
}

#[tokio::test(start_paused = true)]
async fn lines_an_agent_writes_are_marked_until_its_mark_expires() {
    let port = FakeFilesPort::new();
    let (_proj, pane) = open_three_lines(&port).await;
    port.send(agent_event(&["src/b.rs"]));
    change(&port, "a\nB\nc\n").await;
    assert_eq!(written(&pane), [(2, 2)]);
    // A second write of the same turn keeps the lines of the first one.
    change(&port, "a\nB\nc\nd\ne\n").await;
    assert_eq!(written(&pane), [(2, 2), (4, 5)]);

    port.send(agent_event(&[]));
    settle().await;
    let shown = pane.borrow_clone();
    assert_eq!((shown.written_lines, shown.live_agent), (vec![], None));
    assert_eq!(shown.content, "a\nB\nc\nd\ne\n");
}

#[tokio::test(start_paused = true)]
async fn lines_are_marked_when_the_agent_is_named_after_the_change() {
    let port = FakeFilesPort::new();
    let (_proj, pane) = open_three_lines(&port).await;
    change(&port, "a\nb\nnew\nc\n").await;
    assert_eq!(written(&pane), []);
    port.send(agent_event(&["src/b.rs"]));
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(written(&pane), [(3, 3)]);
}

#[tokio::test(start_paused = true)]
async fn lines_someone_else_writes_are_never_marked() {
    let port = FakeFilesPort::new();
    let (_proj, pane) = open_three_lines(&port).await;
    port.send(agent_event(&["src/other.rs"]));
    change(&port, "a\nmine\nc\n").await;
    assert_eq!(written(&pane), []);
    // A write long after that change does not take it over.
    settle().await;
    port.send(agent_event(&["src/b.rs"]));
    change(&port, "a\nmine\nc\nd\n").await;
    assert_eq!(written(&pane), [(4, 4)]);
}

#[tokio::test(start_paused = true)]
async fn a_deleted_or_unreachable_file_has_no_marked_lines() {
    for offline in [false, true] {
        let port = FakeFilesPort::new();
        let (_proj, pane) = open_three_lines(&port).await;
        port.send(agent_event(&["src/b.rs"]));
        change(&port, "a\nB\nc\n").await;
        assert_eq!(written(&pane), [(2, 2)]);
        if offline {
            port.drop_connection(true);
        } else {
            *port.text.lock().unwrap() = None;
            port.send_change("src/b.rs", FilesWatchEventKindInfo::Delete);
        }
        settle().await;
        let shown = pane.borrow_clone();
        assert_eq!(
            shown.freshness.label(),
            if offline { "offline" } else { "deleted" }
        );
        assert_eq!(shown.content, "a\nB\nc\n");
        assert_eq!(shown.written_lines, []);
    }
}

#[tokio::test(start_paused = true)]
async fn a_large_image_of_a_remote_machine_comes_whole_from_the_computer() {
    let port = FakeFilesPort::new();
    // The path exists on no disk, so only `ReadFile` can give these bytes.
    let png = "p".repeat(600 * 1024);
    port.write(&png);
    *port.kind.lock().unwrap() = FilesFileKindInfo::Image;
    port.on_remote_machine.store(true, Ordering::Release);
    let proj = projection(&port, true);
    let (id, pane) = open_pane(&proj, "shot.png");
    settle().await;
    let shown = pane.borrow_clone();
    assert_eq!((shown.kind.as_str(), shown.is_local), ("image", false));
    assert_eq!((shown.content.as_str(), shown.truncated), ("", false));
    let image = shown.image_id.unwrap();
    assert_eq!(proj.file_image(image).unwrap(), png.as_bytes());

    // The same bytes keep their id, so the view does not draw them again; new bytes get a new one.
    port.send_change("shot.png", FilesWatchEventKindInfo::Update);
    settle().await;
    assert_eq!(pane.borrow_clone().image_id, Some(image));
    port.write("other");
    port.send_change("shot.png", FilesWatchEventKindInfo::Update);
    settle().await;
    let other = pane.borrow_clone().image_id.unwrap();
    assert_eq!(proj.file_image(other).unwrap(), b"other");
    assert_eq!(proj.file_image(image), None);

    // A deleted image stays on screen, and closing the pane drops its bytes.
    *port.text.lock().unwrap() = None;
    port.send_change("shot.png", FilesWatchEventKindInfo::Delete);
    settle().await;
    let shown = pane.borrow_clone();
    assert_eq!(shown.freshness.label(), "deleted");
    assert_eq!(shown.image_id, Some(other));
    proj.close_file_pane(id);
    assert_eq!(proj.file_image(other), None);
}

#[tokio::test(start_paused = true)]
async fn a_link_in_a_file_opens_the_other_file_in_the_peek() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    let from = "/Users/dev/sigo/docs/README.md";
    let link = |href| parse_file_link(from, href);
    let file = |path: &str| Some(FileLink::File(path.to_owned()));
    assert_eq!(link("guide.md"), file("/Users/dev/sigo/docs/guide.md"));
    assert_eq!(
        link("../src/my%20app.rs?plain=1#L4"),
        file("/Users/dev/sigo/src/my app.rs")
    );
    let web = "https://example.com/a?b=c#d";
    assert_eq!(link(web), Some(FileLink::External(web.to_owned())));
    assert_eq!(
        link("mailto:me@example.com"),
        Some(FileLink::External("mailto:me@example.com".to_owned()))
    );
    for ignored in [
        "#usage",
        "README.md",
        "javascript:alert(1)",
        "//host/share",
        "data:,x",
    ] {
        assert_eq!(link(ignored), None, "{ignored}");
    }

    assert!(proj.open_linked_file(target(), "/Users/dev/sigo/docs/guide.md"));
    settle().await;
    let peek = proj.file_peek_snapshot();
    assert_eq!(
        (peek.path.as_str(), peek.content.as_str()),
        ("docs/guide.md", FIRST_TEXT)
    );
    assert!(peek.open && peek.can_pin_as_pane);
    assert_eq!(peek.view_mode, "preview");
}

#[tokio::test(start_paused = true)]
async fn a_link_to_a_file_of_an_offline_computer_keeps_the_file_that_is_open() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, false);
    assert!(proj.open_linked_file(target(), "/Users/dev/sigo/README.md"));
    settle().await;
    port.drop_connection(true);
    settle().await;
    let shown = proj.file_peek_snapshot();
    assert_eq!(shown.freshness.label(), "offline");
    assert!(!proj.open_linked_file(target(), "/Users/dev/sigo/docs/guide.md"));
    settle().await;
    assert_eq!(proj.file_peek_snapshot(), shown);

    port.offline.store(false, Ordering::Release);
    settle().await;
    assert!(proj.open_linked_file(target(), "/Users/dev/sigo/docs/guide.md"));
}

#[tokio::test(start_paused = true)]
async fn markdown_opens_as_an_article_and_at_a_line_as_its_source() {
    let port = FakeFilesPort::new();
    let proj = projection(&port, true);
    open_rail(&proj).await;
    open_peek(&proj, "README.md").await;
    assert_eq!(proj.file_peek_snapshot().view_mode, "preview");
    for (line, mode) in [(None, "preview"), (Some(14), "file")] {
        let source =
            FilesTerminalSource::new(target(), sigo_types::id::TerminalId::from_static("t1"));
        let link = FilesTerminalTarget {
            kind: FilesTerminalTargetKind::Relative,
            value: "README.md".into(),
            raw_value: "README.md".into(),
            directory_uri: String::new(),
        };
        proj.open_file_from_terminal_link(source, link, None, line, None);
        settle().await;
        assert_eq!(proj.file_peek_snapshot().view_mode, mode);
    }
}
