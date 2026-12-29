use super::*;
use crate::{
    ComputerMetadataInput, DeviceAnswer, DeviceDecision, DeviceRequest, WorkbenchProjection,
};
use sigo_environment_client::{ChannelError, EnvironmentClient, RelayAccountPort, WindowDemand};
use sigo_environment_client::{
    ComputerOrigin, EnvironmentConnectionSnapshot, RemoteAccess, VersionMismatchInfo,
};
use sigo_service_client::{ReportedEnvironmentOrigin, ServiceOrigin};
use sigo_types::{
    BoxFuture,
    id::{AccountId, DeviceId},
    secret::SecretString,
};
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

/// Signed in as `zoe` or `max`, with no window and no Host daemon.
struct Port {
    account: watch::Sender<Option<&'static str>>,
    window: WindowDemand,
    environment: watch::Sender<Option<EnvironmentClient>>,
    superseded: watch::Sender<bool>,
}

fn view(id: Option<&'static str>) -> AccountView {
    AccountView {
        phase: id.map_or(AccountState::SignedOut, |_| AccountState::SignedIn),
        service_origin: "https://api.sigo.sh".into(),
        account_id: id.map(|id| id.parse().unwrap()),
    }
}

struct Changes(watch::Receiver<Option<&'static str>>);

impl AccountChanges for Changes {
    fn current(&mut self) -> AccountView {
        view(*self.0.borrow_and_update())
    }

    fn changed(&mut self) -> BoxFuture<'_, bool> {
        Box::pin(async { self.0.changed().await.is_ok() })
    }
}

impl ComputerPort for Port {
    fn account(&self) -> AccountView {
        view(*self.account.borrow())
    }

    fn service_origin(&self) -> ServiceOrigin {
        ServiceOrigin::parse("https://api.sigo.sh").unwrap()
    }

    fn account_changes(&self) -> Box<dyn AccountChanges> {
        Box::new(Changes(self.account.subscribe()))
    }

    fn session_bearer(&self) -> BoxFuture<'_, Result<SecretString, ComputerError>> {
        Box::pin(async { Err(ComputerError::Account("no session".into())) })
    }

    fn local_environment(&self) -> Option<EnvironmentClient> {
        None
    }

    fn ensure_local_environment(&self) -> BoxFuture<'_, Result<EnvironmentClient, ComputerError>> {
        Box::pin(async { Err(ComputerError::Workbench("no Host daemon".into())) })
    }

    fn subscribe_environment(&self) -> watch::Receiver<Option<EnvironmentClient>> {
        self.environment.subscribe()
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

struct NoKeys;

impl RelayAccountPort for NoKeys {
    fn service_origin(&self) -> ServiceOrigin {
        ServiceOrigin::parse("https://api.sigo.sh").unwrap()
    }

    fn account_jwt_secret(&self, _: bool) -> BoxFuture<'_, Result<SecretString, ChannelError>> {
        Box::pin(async { Err(ChannelError::SignInRequired) })
    }

    fn session_bearer(&self) -> BoxFuture<'_, Result<SecretString, ChannelError>> {
        Box::pin(async { Err(ChannelError::SignInRequired) })
    }

    fn get_secret(&self, _: &str) -> Option<SecretString> {
        None
    }

    fn set_secret(&self, _: &str, _: &str) -> Result<(), ChannelError> {
        Ok(())
    }

    fn delete_secret(&self, _: &str) {}
}

fn signed_in_as_zoe(shutdown: &CancellationToken) -> (Arc<Port>, ComputersManager) {
    let port = Arc::new(Port {
        account: watch::channel(Some("zoe")).0,
        window: WindowDemand::new(false),
        environment: watch::channel(None).0,
        superseded: watch::channel(false).0,
    });
    let manager = ComputersManager::new(
        tokio::runtime::Handle::current(),
        shutdown,
        Arc::<Port>::clone(&port),
        Arc::new(DesktopRelay::new(Arc::new(NoKeys), "Mac".into())),
        false,
    );
    (port, manager)
}

#[tokio::test]
async fn the_computers_of_an_account_go_with_it_also_without_a_signed_out_step() {
    for steps in [&[None, Some("max")][..], &[Some("max")]] {
        let shutdown = CancellationToken::new();
        let (port, manager) = signed_in_as_zoe(&shutdown);
        {
            let mut state = manager.state();
            state.listing = ComputerListing::Listed;
            state.account = view(Some("zoe")).identity();
            for (id, origin) in [
                ("mac", ComputerOrigin::Local),
                ("vps", ComputerOrigin::Remote),
            ] {
                let entry = entry(id, origin, RemoteAccess::Online);
                state.computers.insert(entry.environment_id.clone(), entry);
            }
        }
        let mut snapshots = manager.subscribe();
        manager.start_background();
        for step in steps {
            // Its task has read the account that is there now.
            for _ in 0..20 {
                tokio::task::yield_now().await;
            }
            port.account.send_replace(*step);
        }
        let left = snapshots
            .wait_for(|snapshot| snapshot.account.is_none() && snapshot.computers.len() == 1);
        let left = tokio::time::timeout(Duration::from_secs(5), left)
            .await
            .expect("the computers of zoe are gone")
            .unwrap()
            .clone();
        assert_eq!(left.computers[0].environment_id.as_str(), "mac");
        shutdown.cancel();
    }
}

#[tokio::test]
async fn a_new_device_waits_on_when_the_answer_did_not_reach_its_computer() {
    let shutdown = CancellationToken::new();
    let (_port, manager) = signed_in_as_zoe(&shutdown);
    let projection = WorkbenchProjection::new();
    let vps: EnvironmentId = "vps".parse().unwrap();
    projection.upsert_computer(ComputerMetadataInput {
        online: true,
        ..ComputerMetadataInput::new(vps.clone())
    });
    let device_id: DeviceId = "a".repeat(64).parse().unwrap();
    projection.set_device_requests(
        &vps,
        DeviceAnswer {
            requests: vec![DeviceRequest {
                device_id: device_id.clone(),
                name: "Phone".into(),
                kind: String::new(),
                code: "2222-2222".into(),
                expires_at_ms: i64::MAX,
            }],
            ..DeviceAnswer::default()
        },
    );
    assert_eq!(projection.waiting().counts.terminals, 1);
    // The directory has no such Computer, so nobody can tell it.
    let approve = DeviceDecision::Approve {
        code: "2222-2222".into(),
        expires_at_ms: i64::MAX,
    };
    for decision in [approve, DeviceDecision::Deny] {
        let answer = projection.decide_device_request(&manager, &vps, &device_id, decision);
        assert!(answer.await.is_err());
        assert_eq!(projection.waiting().counts.terminals, 1);
    }
    shutdown.cancel();
}
