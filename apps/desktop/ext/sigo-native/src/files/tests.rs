//! Controller tests: what each Files entry point sends to Host, and what it shows on failure.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use sigo_account_client::HttpServiceAccountPort;
use sigo_environment_client::{
    CallError, ChannelError, CreateTerminalSpec, DaemonDescriptorInfo, DaemonDiagnostics,
    DaemonStatus, EnvironmentCatalog, EnvironmentClient, EnvironmentClientError,
    EnvironmentClientOptions, EnvironmentConnectionPort, EnvironmentConnector, ErrorKind,
    HelloInfo, LayoutEditOutcome, LayoutSnapshot, LocalEnvironmentInfo, RecordsStreamPort,
    TerminalStreamPriority, TransportTarget,
};
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_types::BoxFuture;
use sigo_types::time::SystemClock;
use tokio::sync::mpsc;

use sigo_environment_client::FilesDirEntryInfo;
use sigo_shell_client::{FilesDirSnapshot, FilesTreeSnapshot};

use super::*;
use crate::account::AccountController;
use crate::computers::ComputerEntrySnapshot;
use crate::keychain::DesktopKeychain;
use crate::runtime::ShellRuntime;
use crate::state::ShellStore;

const ENV: &str = "env-studio";
const LOCAL_CORE: &str = "core-local";
const REMOTE_CORE: &str = "machine-box";
const WAIT: Duration = Duration::from_secs(5);

/// One recorded Files RPC: the method name and its decoded protobuf string fields.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Call {
    method: String,
    fields: Vec<(u64, Vec<u8>)>,
}

impl Call {
    fn text(&self, number: u64) -> String {
        text(&self.fields, number)
    }

    fn nested(&self, number: u64) -> Vec<(u64, Vec<u8>)> {
        let bytes = self.fields.iter().find(|(n, _)| *n == number);
        decode(bytes.map(|(_, bytes)| bytes.as_slice()).unwrap_or_default())
    }
}

fn text(fields: &[(u64, Vec<u8>)], number: u64) -> String {
    fields
        .iter()
        .find(|(n, _)| *n == number)
        .map(|(_, bytes)| String::from_utf8(bytes.clone()).unwrap())
        .unwrap_or_default()
}

/// Reads the length-delimited fields of a protobuf message. `sigo-native` may not depend on the
/// generated types (ADR-0087 section 10), so the test reads the wire format itself.
fn decode(mut bytes: &[u8]) -> Vec<(u64, Vec<u8>)> {
    fn varint(bytes: &mut &[u8]) -> u64 {
        let mut value = 0;
        for shift in (0..64).step_by(7) {
            let (byte, rest) = bytes.split_first().unwrap();
            *bytes = rest;
            value |= u64::from(byte & 0x7f) << shift;
            if byte & 0x80 == 0 {
                break;
            }
        }
        value
    }
    let mut fields = Vec::new();
    while !bytes.is_empty() {
        let key = varint(&mut bytes);
        let value = varint(&mut bytes);
        if key & 7 == 2 {
            let (field, rest) = bytes.split_at(usize::try_from(value).unwrap());
            fields.push((key >> 3, field.to_vec()));
            bytes = rest;
        }
    }
    fields
}

/// Host stand-in that records every Files request and answers it with a domain error.
struct FakeHost {
    calls: mpsc::UnboundedSender<Call>,
}

impl EnvironmentConnectionPort for FakeHost {
    fn hello<'a>(
        &'a self,
        app_version: &'a str,
        features: &'a [String],
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<HelloInfo, EnvironmentClientError>> {
        Box::pin(async move {
            Ok(HelloInfo {
                protocol_version: 1,
                app_version: app_version.to_owned(),
                features: features.to_vec(),
                daemon: Some(DaemonDescriptorInfo {
                    environment_id: EnvironmentId::from_static(ENV),
                    app_version: String::from("0.1.0"),
                    pid: 1,
                    started_at_ms: 1,
                    host: String::from("cli"),
                }),
                degraded: vec![],
            })
        })
    }

    fn status(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<DaemonStatus, EnvironmentClientError>> {
        Box::pin(async { Err(EnvironmentClientError::Channel(ChannelError::NotConnected)) })
    }

    fn diagnostics(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<DaemonDiagnostics, EnvironmentClientError>> {
        Box::pin(async { Err(EnvironmentClientError::Channel(ChannelError::NotConnected)) })
    }

    fn get_catalog(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<EnvironmentCatalog, EnvironmentClientError>> {
        Box::pin(async { Err(EnvironmentClientError::Channel(ChannelError::NotConnected)) })
    }

    fn read_layout<'a>(
        &'a self,
        _core_id: &'a CoreId,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutSnapshot, EnvironmentClientError>> {
        Box::pin(async { Err(EnvironmentClientError::Channel(ChannelError::NotConnected)) })
    }

    fn create_terminal<'a>(
        &'a self,
        _core_id: &'a CoreId,
        _version: u64,
        _spec: CreateTerminalSpec,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutEditOutcome, EnvironmentClientError>> {
        Box::pin(async { Err(EnvironmentClientError::Channel(ChannelError::NotConnected)) })
    }

    fn open_terminal_records_stream(
        &self,
        _priority: TerminalStreamPriority,
    ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
        Err(EnvironmentClientError::Channel(ChannelError::NotConnected))
    }

    fn unary_rpc_bytes<'a>(
        &'a self,
        method: &'a str,
        request: Vec<u8>,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<Vec<u8>, EnvironmentClientError>> {
        let _ = self.calls.send(Call {
            method: method.rsplit('/').next().unwrap_or_default().to_owned(),
            fields: decode(&request),
        });
        Box::pin(async {
            Err(EnvironmentClientError::Call(CallError::domain(
                ErrorKind::PermissionDenied,
                "outside_root",
                "refused",
            )))
        })
    }

    fn get_local_environment(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<LocalEnvironmentInfo, EnvironmentClientError>> {
        Box::pin(async {
            Ok(LocalEnvironmentInfo {
                id: EnvironmentId::from_static(ENV),
                name: String::from("Studio"),
            })
        })
    }

    fn close(&self) {}

    fn wait_closed(&self) -> BoxFuture<'_, Option<sigo_environment_client::ChannelClose>> {
        Box::pin(std::future::pending())
    }
}

struct FakeConnector {
    calls: mpsc::UnboundedSender<Call>,
}

impl EnvironmentConnector for FakeConnector {
    fn connect<'a>(
        &'a self,
        _target: &'a TransportTarget,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, ChannelError>> {
        let calls = self.calls.clone();
        Box::pin(async move {
            let host: Box<dyn EnvironmentConnectionPort> = Box::new(FakeHost { calls });
            Ok(host)
        })
    }
}

struct Harness {
    runtime: ShellRuntime,
    files: FilesController,
    calls: Mutex<mpsc::UnboundedReceiver<Call>>,
    dir: std::path::PathBuf,
}

impl Harness {
    /// Connects a workbench whose selected core is `core_id`. The Files rail is never opened.
    fn new(core_id: &str, machine_target: bool) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "sigo-files-controller-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let runtime = ShellRuntime::new().unwrap();
        let store = ShellStore::new();
        let workbench = WorkbenchManager::new(store.clone());
        let origin = ServiceOrigin::parse("https://api.sigo.test").unwrap();
        let account = AccountController::with_ports(
            &runtime,
            store,
            origin.clone(),
            Arc::new(HttpServiceAccountPort::new(
                ServiceClient::new(origin).unwrap(),
            )),
            DesktopKeychain::for_test(Some(dir.join("keychain.json"))),
            false,
            Some(String::from("Test MacBook")),
            None,
        );
        let (calls_tx, calls) = mpsc::unbounded_channel();
        let client = runtime
            .handle()
            .block_on(EnvironmentClient::connect_with_ports(
                TransportTarget::Local {
                    state_dir: dir.clone(),
                },
                Arc::new(FakeConnector { calls: calls_tx }),
                Arc::new(SystemClock),
                EnvironmentClientOptions::default(),
            ))
            .unwrap();
        workbench.connect_core_for_test(client, &core_id.parse().unwrap(), machine_target);
        let computers = ComputersManager::new(&runtime, account, workbench.clone());
        let files = FilesController::new(
            runtime.spawner(),
            computers,
            workbench,
            Arc::new(FilesSnapshotStore::new(&dir)),
        );
        Self {
            runtime,
            files,
            calls: Mutex::new(calls),
            dir,
        }
    }

    fn next_call(&self) -> Call {
        let mut calls = self.calls.lock().unwrap_or_else(PoisonError::into_inner);
        self.runtime.handle().block_on(async {
            tokio::time::timeout(WAIT, calls.recv())
                .await
                .expect("no Files request")
                .unwrap()
        })
    }

    /// The peek once it left its loading state.
    fn settled_peek(&self) -> FilePeekSlice {
        let mut peek = self.files.subscribe_file_peek();
        self.runtime.handle().block_on(async {
            tokio::time::timeout(WAIT, async {
                loop {
                    let slice = peek.borrow_and_update_clone();
                    if slice.open && slice.kind != "loading" {
                        return slice;
                    }
                    peek.changed().await.unwrap();
                }
            })
            .await
            .expect("the peek never settled")
        })
    }

    /// A readable file on this Mac whose path the Host refuses.
    fn local_file(&self) -> String {
        let path = self.dir.join("same-path.txt");
        std::fs::write(&path, "content of this Mac\n").unwrap();
        path.to_string_lossy().into_owned()
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn opening_the_rail_names_the_connected_core() {
    let harness = Harness::new(LOCAL_CORE, false);
    harness
        .files
        .set_rail_open(true, Some(SpaceId::from_static("space-1")));
    let call = harness.next_call();
    assert_eq!(call.method, "OpenRootForSpace");
    assert_eq!(
        (call.text(1), call.text(2), call.text(3)),
        (ENV.into(), LOCAL_CORE.into(), "space-1".into())
    );
}

#[test]
fn a_chat_card_names_the_core_of_its_pane_without_the_rail() {
    let harness = Harness::new(LOCAL_CORE, false);
    let path = harness.local_file();
    harness.files.open_file_from_chat(
        &EnvironmentId::from_static(ENV),
        &CoreId::from_static(LOCAL_CORE),
        &path,
        None,
    );
    let call = harness.next_call();
    assert_eq!(call.method, "OpenRootForFile");
    assert_eq!(
        (call.text(1), call.text(2), call.text(3)),
        (ENV.into(), LOCAL_CORE.into(), path)
    );
    assert_eq!(harness.settled_peek().kind, "error");
}

#[test]
fn a_terminal_link_on_a_remote_machine_names_its_terminal_and_never_reads_this_mac() {
    let harness = Harness::new(REMOTE_CORE, true);
    let path = harness.local_file();
    harness.files.sync_from_terminal_peek(&FilePeekState {
        open: true,
        pane_id: "pane-7".parse().unwrap(),
        environment_id: ENV.parse().unwrap(),
        core_id: REMOTE_CORE.parse().unwrap(),
        terminal_id: "t7".parse().unwrap(),
        raw_path: String::from("same-path.txt"),
        resolved_path: path,
        ..FilePeekState::default()
    });
    let call = harness.next_call();
    assert_eq!(call.method, "ResolveTerminalPath");
    let reference = call.nested(1);
    assert_eq!(
        (
            text(&reference, 1),
            text(&reference, 2),
            text(&reference, 3)
        ),
        (ENV.into(), REMOTE_CORE.into(), "t7".into())
    );
    assert_refused(&harness.settled_peek());
}

#[test]
fn a_file_pane_on_a_remote_machine_names_its_core_and_never_reads_this_mac() {
    let harness = Harness::new(REMOTE_CORE, true);
    let path = harness.local_file();
    let pane = harness.files.open_file_pane(
        &EnvironmentId::from_static(ENV),
        &CoreId::from_static(REMOTE_CORE),
        &path,
    );
    let mut pane = harness.files.subscribe_file_pane(pane).unwrap();
    let call = harness.next_call();
    assert_eq!(call.method, "OpenRootForFile");
    assert_eq!(
        (call.text(1), call.text(2), call.text(3)),
        (ENV.into(), REMOTE_CORE.into(), path)
    );
    harness.runtime.handle().block_on(async {
        tokio::time::timeout(WAIT, pane.changed())
            .await
            .unwrap()
            .unwrap();
    });
    assert_refused(&pane.borrow_clone());
}

#[test]
fn blank_ids_fail_before_any_request() {
    let harness = Harness::new(LOCAL_CORE, false);
    assert!("".parse::<CoreId>().is_err());
    assert!(harness.calls.lock().unwrap().try_recv().is_err());
}

#[test]
fn try_again_repeats_the_same_request() {
    let harness = Harness::new(LOCAL_CORE, false);
    harness.files.open_file_from_chat(
        &EnvironmentId::from_static(ENV),
        &CoreId::from_static(LOCAL_CORE),
        "/repo/a.rs",
        None,
    );
    let first = harness.next_call();
    harness.settled_peek();
    harness.files.retry_file_peek();
    let again = harness.next_call();
    assert_eq!(
        (again.method, again.fields[..3].to_vec()),
        (first.method, first.fields[..3].to_vec())
    );
}

/// The error state: a next step to read, and no content or local action for the file.
fn assert_refused(slice: &FilePeekSlice) {
    assert_eq!((slice.kind.as_str(), slice.content.as_str()), ("error", ""));
    assert!(slice.error.as_deref().is_some_and(|text| !text.is_empty()));
    assert!(!slice.is_local && !slice.can_open_externally);
}

#[test]
fn a_restored_rail_loads_and_asks_for_nothing_until_a_space_is_known() {
    let harness = Harness::new(LOCAL_CORE, false);
    harness.files.restore_rail();
    let rail = harness.files.files_rail();
    assert!(rail.open && rail.loading && !rail.offline);

    // The next request is the one that names a Space.
    harness
        .files
        .set_rail_open(true, Some(SpaceId::from_static("space-1")));
    let call = harness.next_call();
    assert_eq!(call.method, "OpenRootForSpace");
    assert_eq!(call.text(3), "space-1");
}

#[test]
fn a_link_in_a_file_of_a_remote_machine_names_its_core_and_never_reads_this_mac() {
    let harness = Harness::new(REMOTE_CORE, true);
    let path = harness.local_file();
    assert!(harness.files.open_linked_file(
        &EnvironmentId::from_static(ENV),
        &CoreId::from_static(REMOTE_CORE),
        &path
    ));
    let call = harness.next_call();
    assert_eq!(call.method, "OpenRootForFile");
    assert_eq!(
        (call.text(1), call.text(2), call.text(3)),
        (ENV.into(), REMOTE_CORE.into(), path)
    );
    assert_refused(&harness.settled_peek());
}

/// Leaves one snapshot of `core_id` on the disk of `harness`, as an earlier launch would.
fn remember(harness: &Harness, core_id: &str) {
    let mut entry = FilesDirEntryInfo::default();
    "old.txt".clone_into(&mut entry.name);
    "old.txt".clone_into(&mut entry.path);
    let snapshot = FilesTreeSnapshot {
        environment_id: ENV.parse().unwrap(),
        core_id: core_id.parse().unwrap(),
        computer_name: String::from("Studio"),
        is_local: false,
        root: FilesRootInfo::default(),
        spaces: [(SpaceId::from_static("space-1"), 1)].into(),
        saved_at_ms: 1,
        dirs: vec![FilesDirSnapshot {
            path: String::new(),
            entries: vec![entry],
        }],
        expanded: vec![],
        changes: None,
    };
    let store = FilesSnapshotStore::new(&harness.dir);
    let saved = store.save("signed-out", snapshot);
    harness.runtime.handle().block_on(saved);
}

/// The senders keep the controller following.
fn follow(
    harness: &Harness,
    phase: &str,
) -> (
    watch::Sender<AccountSnapshot>,
    watch::Sender<ComputersSnapshot>,
) {
    let account = watch::Sender::new(AccountSnapshot {
        phase: phase.into(),
        ..AccountSnapshot::default()
    });
    let computers = watch::Sender::new(ComputersSnapshot::default());
    harness
        .files
        .follow_access(account.subscribe(), computers.subscribe());
    (account, computers)
}

/// The rail once `reached` holds.
fn rail_when(harness: &Harness, reached: impl Fn(&FilesRailSlice) -> bool) -> FilesRailSlice {
    let mut rail = harness.files.subscribe_files_rail();
    harness.runtime.handle().block_on(async {
        tokio::time::timeout(2 * WAIT, async {
            loop {
                let slice = rail.borrow_and_update_clone();
                if reached(&slice) {
                    return slice;
                }
                rail.changed().await.unwrap();
            }
        })
        .await
        .expect("the rail never got there")
    })
}

#[test]
fn a_restored_rail_without_a_space_shows_the_last_tree_of_the_selected_core() {
    let harness = Harness::new(LOCAL_CORE, false);
    remember(&harness, LOCAL_CORE);
    let (account, _computers) = follow(&harness, "signedOut");
    harness.files.restore_rail();
    let rail = rail_when(&harness, |rail| !rail.entries.is_empty());
    assert!(rail.offline && !rail.loading);
    assert_eq!(rail.offline_title, "Studio is offline");
    assert_eq!(rail.entries[0].name, "old.txt");

    // Another account sees nothing of it.
    account.send_modify(|account| account.phase = String::from("signedIn"));
    rail_when(&harness, |rail| rail.entries.is_empty());
}

#[test]
fn a_remote_machine_never_shows_the_tree_of_its_computer() {
    let harness = Harness::new(REMOTE_CORE, true);
    remember(&harness, LOCAL_CORE);
    let _followed = follow(&harness, "signedOut");
    harness.files.set_rail_open(true, None);
    std::thread::sleep(Duration::from_millis(300));
    let rail = harness.files.files_rail();
    assert!(rail.offline && rail.entries.is_empty());
}

fn computer(id: &str, is_self: bool, status: &str) -> ComputerEntrySnapshot {
    ComputerEntrySnapshot {
        environment_id: id.parse().unwrap(),
        name: String::new(),
        is_self,
        development: false,
        status: status.to_owned(),
        service_online: false,
        last_seen_at_ms: None,
        latency_ms: None,
        generation: String::new(),
        verification_code: String::new(),
        pending_expires_at_ms: 0,
        status_message: String::new(),
        can_create: false,
        can_remove: false,
        spaces: Vec::new(),
        terminal_count: 0,
        update_by: None,
    }
}

#[test]
fn a_refusing_or_removed_computer_is_lost_once_and_a_sign_out_loses_none() {
    let list = |signed_in: bool, computers: &[(&str, &str)]| ComputersSnapshot {
        signed_in,
        computers: computers
            .iter()
            .map(|(id, status)| computer(id, false, status))
            .collect(),
        ..ComputersSnapshot::default()
    };
    let mut known = BTreeMap::new();
    let mut lost = |now: ComputersSnapshot| {
        lost_computers(&mut known, &now)
            .into_iter()
            .map(EnvironmentId::into_inner)
            .collect::<Vec<_>>()
    };
    let online = [("a", "online"), ("b", "offline")];
    assert_eq!(lost(list(true, &online)), [""; 0]);
    let refused = [("a", "refused"), ("b", "offline")];
    assert_eq!(lost(list(true, &refused)), ["a"]);
    assert_eq!(lost(list(true, &refused)), [""; 0]);
    assert_eq!(lost(list(true, &refused[..1])), ["b"]);
    assert_eq!(lost(list(false, &[])), [""; 0]);
}

#[test]
fn snapshots_are_pruned_only_by_the_full_list_of_the_account() {
    let mut now = ComputersSnapshot {
        signed_in: true,
        computers: vec![
            computer("mac", true, "online"),
            computer("mini", false, "online"),
        ],
        ..Default::default()
    };
    // At launch the snapshot already says signed in, and holds only what is known so far.
    assert_eq!(account_computers(&now), None);
    now.listed = true;
    let kept = BTreeSet::from([
        EnvironmentId::from_static("mac"),
        EnvironmentId::from_static("mini"),
    ]);
    assert_eq!(account_computers(&now), Some(kept));
    now.computers.remove(0);
    assert_eq!(account_computers(&now), None);
}
