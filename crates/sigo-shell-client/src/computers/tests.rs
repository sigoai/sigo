use super::*;
use sigo_environment_client::{
    ChannelError, ComputerOrigin, EnvironmentClient, EnvironmentConnectionSnapshot, FakeHost,
    RelayAccountPort, RemoteAccess, VersionMismatchInfo, WindowDemand,
};
use sigo_service_client::{ReportedEnvironmentOrigin, ServiceOrigin};
use sigo_types::{BoxFuture, id::AccountId, secret::SecretString};
use tokio::sync::watch;

fn entry(id: &str, origin: ComputerOrigin, access: RemoteAccess) -> ComputerSessionEntry {
    let mut entry = ComputerSessionEntry::new(id.parse().unwrap(), id.to_owned(), origin);
    entry.access = access;
    entry
}

#[test]
fn offline_non_self_computer_is_removable_while_online_and_self_are_not() {
    let local = entry("env-self", ComputerOrigin::Local, RemoteAccess::Offline);
    assert!(local.can_create());
    assert!(!local.can_remove());
    let online = entry("env-remote", ComputerOrigin::Remote, RemoteAccess::Online);
    assert!(online.can_create());
    assert!(!online.can_remove());
    let mut offline = entry("env-other", ComputerOrigin::Remote, RemoteAccess::Offline);
    assert!(!offline.can_create());
    assert!(offline.can_remove());
    offline.service_online = true;
    assert!(!offline.can_remove());
    let pending = entry(
        "env-pending",
        ComputerOrigin::Remote,
        RemoteAccess::PendingApproval {
            verification_code: "1234".into(),
            expires_at_ms: 100,
        },
    );
    assert!(!pending.can_create());
    assert_eq!(
        pending.to_snapshot().approval.unwrap().verification_code,
        "1234"
    );
}

#[test]
fn an_incompatible_computer_says_which_side_to_update_and_is_not_connecting() {
    let mut entry = entry(
        "env-tokyo",
        ComputerOrigin::Remote,
        RemoteAccess::Connecting,
    );
    entry.service_online = true;
    let refused = |update_desktop| EnvironmentConnectionSnapshot {
        state_label: "failed",
        version_mismatch: Some(VersionMismatchInfo {
            update_desktop,
            daemon_version: None,
        }),
        ..Default::default()
    };
    entry.observe(&refused(false));
    assert_eq!(entry.status().label(), "update_computer");
    entry.observe(&refused(true));
    assert_eq!(entry.status().label(), "update_app");
    assert!(!entry.can_create());
    entry.observe(&EnvironmentConnectionSnapshot::default());
    assert_eq!(entry.status().label(), "connecting");
    assert!(entry.to_snapshot().approval.is_none());
}

#[test]
fn a_release_build_lists_development_instances_in_settings_only() {
    let mut state = ComputersState {
        listing: ComputerListing::Listed,
        ..Default::default()
    };
    for (id, origin, development) in [
        ("self", ComputerOrigin::Local, true),
        ("studio", ComputerOrigin::Remote, false),
        ("worktree", ComputerOrigin::Remote, true),
    ] {
        let mut entry = entry(id, origin, RemoteAccess::Online);
        entry.development = development;
        state.computers.insert(entry.environment_id.clone(), entry);
    }
    let ids = |entries: &[ComputerEntrySnapshot]| {
        entries
            .iter()
            .map(|entry| entry.environment_id.to_string())
            .collect::<Vec<_>>()
    };
    let release = state.build_snapshot();
    assert_eq!(ids(&release.computers), ["self", "studio"]);
    assert_eq!(ids(&release.settings_only), ["worktree"]);
    state.shows_development = true;
    let development = state.build_snapshot();
    assert_eq!(ids(&development.computers), ["self", "studio", "worktree"]);
    assert_eq!(development.settings_only.len(), 0);
}

/// Native has an account, and its Service takes requests but never answers one.
struct SilentService {
    origin: ServiceOrigin,
    local: watch::Sender<Option<EnvironmentClient>>,
    superseded: watch::Sender<bool>,
    window: WindowDemand,
}

struct SameAccount(AccountView);

impl AccountChanges for SameAccount {
    fn current(&mut self) -> AccountView {
        self.0.clone()
    }

    fn changed(&mut self) -> BoxFuture<'_, bool> {
        Box::pin(std::future::pending())
    }
}

impl ComputerPort for SilentService {
    fn account(&self) -> AccountView {
        AccountView {
            phase: AccountState::SignedIn,
            service_origin: self.origin.to_string(),
            account_id: Some(AccountId::from_static("account-1")),
        }
    }

    fn service_origin(&self) -> ServiceOrigin {
        self.origin.clone()
    }

    fn account_changes(&self) -> Box<dyn AccountChanges> {
        Box::new(SameAccount(self.account()))
    }

    fn session_bearer(&self) -> BoxFuture<'_, Result<SecretString, ComputerError>> {
        Box::pin(async { Ok(SecretString::from("bearer".to_owned())) })
    }

    fn local_environment(&self) -> Option<EnvironmentClient> {
        self.local.borrow().clone()
    }

    fn ensure_local_environment(&self) -> BoxFuture<'_, Result<EnvironmentClient, ComputerError>> {
        Box::pin(async { Err(ComputerError::Workbench("not started".into())) })
    }

    fn subscribe_environment(&self) -> watch::Receiver<Option<EnvironmentClient>> {
        self.local.subscribe()
    }

    fn subscribe_superseded(&self) -> watch::Receiver<bool> {
        self.superseded.subscribe()
    }

    fn window_demand(&self) -> WindowDemand {
        self.window.clone()
    }

    fn reported_origin<'a>(
        &'a self,
        _service: &'a ServiceOrigin,
        _account: &'a AccountId,
    ) -> BoxFuture<'a, Option<ReportedEnvironmentOrigin>> {
        Box::pin(async { None })
    }
}

impl RelayAccountPort for SilentService {
    fn service_origin(&self) -> ServiceOrigin {
        self.origin.clone()
    }

    fn account_jwt_secret(
        &self,
        _force_refresh: bool,
    ) -> BoxFuture<'_, Result<SecretString, ChannelError>> {
        Box::pin(std::future::pending())
    }

    fn session_bearer(&self) -> BoxFuture<'_, Result<SecretString, ChannelError>> {
        Box::pin(std::future::pending())
    }

    fn get_secret(&self, _name: &str) -> Option<SecretString> {
        None
    }

    fn set_secret(&self, _name: &str, _value: &str) -> Result<(), ChannelError> {
        Ok(())
    }

    fn delete_secret(&self, _name: &str) {}
}

fn manager_with_local_watch(
    port: u16,
) -> (ComputersManager, Arc<SilentService>, CancellationToken) {
    let service = Arc::new(SilentService {
        origin: ServiceOrigin::parse(&format!("http://127.0.0.1:{port}")).unwrap(),
        local: watch::Sender::new(None),
        superseded: watch::Sender::new(false),
        window: WindowDemand::new(true),
    });
    let shutdown = CancellationToken::new();
    let port = Arc::clone(&service);
    let relay = Arc::clone(&service);
    let manager = ComputersManager::new(
        tokio::runtime::Handle::current(),
        &shutdown,
        port,
        Arc::new(DesktopRelay::new(relay, "Mac".into())),
        false,
    );
    (manager, service, shutdown)
}

#[tokio::test]
async fn a_replaced_local_host_cannot_overwrite_the_new_listing() {
    let (manager, service, shutdown) = manager_with_local_watch(1);
    let old = FakeHost::connect("env-old").await;
    old.host.pause_catalog(true);
    service.local.send_replace(Some(old.client));
    let listing = manager.list_this_computer();
    tokio::pin!(listing);
    tokio::select! {
        biased;
        _ = &mut listing => panic!("the old catalog is still pending"),
        () = tokio::task::yield_now() => {}
    }
    let current = FakeHost::connect("env-current").await;
    service.local.send_replace(Some(current.client));
    manager.list_this_computer().await;
    old.host.pause_catalog(false);
    listing.await;
    let snapshot = manager.snapshot();
    assert_eq!(snapshot.computers.len(), 1);
    assert_eq!(snapshot.computers[0].environment_id.as_str(), "env-current");
    shutdown.cancel();
}

#[tokio::test]
async fn inbox_refresh_does_not_wait_for_the_catalog() {
    let (manager, service, shutdown) = manager_with_local_watch(1);
    let local = FakeHost::connect("env-local").await;
    local.host.pause_catalog(true);
    service.local.send_replace(Some(local.client));
    let listing = manager.list_this_computer();
    tokio::pin!(listing);
    tokio::select! {
        biased;
        _ = &mut listing => panic!("the catalog is still pending"),
        () = tokio::task::yield_now() => {}
    }
    assert_eq!(local.host.inbox_reads(), 1);
    local.host.pause_catalog(false);
    assert!(listing.await.is_some());
    shutdown.cancel();
}

#[tokio::test]
async fn this_computer_is_listed_while_the_service_never_answers() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (manager, service, shutdown) = manager_with_local_watch(port);
    let mut snapshots = manager.subscribe();
    manager.start_background();
    // The account task is already waiting for the Service when the local Host connects.
    tokio::time::sleep(Duration::from_millis(50)).await;
    let host = FakeHost::connect("env-local").await;
    service.local.send_replace(Some(host.client));

    let listed = tokio::time::timeout(
        Duration::from_secs(2),
        snapshots.wait_for(|snapshot| !snapshot.computers.is_empty()),
    )
    .await
    .expect("this computer is listed without the Service")
    .unwrap()
    .clone();
    let [computer] = listed.computers.as_slice() else {
        panic!("only this computer is known: {:?}", listed.computers);
    };
    assert_eq!(computer.environment_id.as_str(), "env-local");
    assert!(computer.origin.is_local());
    assert_eq!(computer.status, ComputerStatus::Online);
    // The other computers of the account are still unknown.
    assert_eq!(listed.listing, ComputerListing::AwaitingService);
    shutdown.cancel();
}
