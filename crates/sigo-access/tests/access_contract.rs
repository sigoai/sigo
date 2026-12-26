//! Black-box contract tests for `sigo-access` driven only through its public facade.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_access::{
    AccessEvent, AccessManager, AccessPolicy, ApprovalDecision, ApprovalDecisionResult,
    ApprovalDeferred, ApprovalFacts, ApprovalGatePort, ChannelGrantRedemption, ChannelGrantResult,
    Config, DaemonAuthorizer, DeviceAccess, DeviceId, DeviceTrust, EnvironmentLink,
    EnvironmentPort, OfflineAccess, OwnerAccess, RelayDeviceContext, SessionCaller,
    TicketRedemptionOutcome, UnixMs, ValidatedDeviceLabel, validate_device_label,
    verification_code,
};
use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol::access::v1::{
    AddDeviceCodeState, ApprovalState, ApproveOwnerDeviceRequest, ApproveOwnerDeviceResponse,
    CancelAddDeviceCodeRequest, CancelAddDeviceCodeResponse, DenyOwnerDeviceRequest,
    DenyOwnerDeviceResponse, DeviceAccessServiceServer, GetAddDeviceCodeStatusRequest,
    GetAddDeviceCodeStatusResponse, GetApprovalStatusRequest, GetApprovalStatusResponse,
    IssueAddDeviceCodeRequest, IssueAddDeviceCodeResponse, ListDevicesRequest, ListDevicesResponse,
    ListOwnerDevicesRequest, ListOwnerDevicesResponse, LogoutRequest, LogoutResponse,
    OwnerAccessServiceServer, RedeemAddDeviceCodeRequest, RedeemAddDeviceCodeResponse,
    RevokeDeviceRequest, RevokeDeviceResponse, SetOwnerPolicyRequest, SetOwnerPolicyResponse,
    device_access_service, owner_access_service,
};
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError, RpcRouter, StatusCode};
use sigo_service_client::signing::DeviceKeyJwk;
use sigo_types::BoxFuture;
use sigo_types::error::codes;
use sigo_types::peer::{PeerCredentials, PeerOrigin};
use sigo_types::time::FakeClock;
use uuid::Uuid;

#[derive(Default)]
struct TestEnvironment {
    link: Mutex<Option<EnvironmentLink>>,
    public_key: Mutex<Option<String>>,
}

impl TestEnvironment {
    fn linked(environment_id: &str, service_origin: &str, account_id: &str) -> Self {
        Self {
            link: Mutex::new(Some(EnvironmentLink {
                environment_id: environment_id.parse().unwrap(),
                service_origin: service_origin.to_owned(),
                account_id: account_id.parse().unwrap(),
            })),
            public_key: Mutex::new(Some("env-public-key".to_owned())),
        }
    }
}

impl EnvironmentPort for TestEnvironment {
    fn environment_id(&self) -> BoxFuture<'_, sigo_types::id::EnvironmentId> {
        Box::pin(async move { "env-test".parse().unwrap() })
    }

    fn environment_name(&self) -> BoxFuture<'_, String> {
        Box::pin(async move { "Test Computer".to_owned() })
    }

    fn active_link(&self) -> BoxFuture<'_, Option<EnvironmentLink>> {
        Box::pin(async move { self.link.lock().unwrap().clone() })
    }

    fn environment_public_key_b64u(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move { self.public_key.lock().unwrap().clone() })
    }
}

fn temp_state_dir(prefix: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        Uuid::new_v4()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn manager(
    state_dir: &Path,
    clock: Arc<FakeClock>,
    environment: Arc<TestEnvironment>,
) -> AccessManager {
    AccessManager::new(Config::new(state_dir).with_clock(clock), environment)
}

/// Stores the owner's choice to trust new devices, which is no longer the default (ADR-0098).
fn trust_new_devices(state_dir: &Path) {
    OfflineAccess::new(Config::new(state_dir))
        .set_policy(AccessPolicy::Trust)
        .unwrap();
}

fn device_id(fill: char) -> DeviceId {
    DeviceId::try_from(fill.to_string().repeat(64)).unwrap()
}

#[test]
fn schema_plan_and_offline_facade_are_lazy_and_manage_policy() {
    let dir = temp_state_dir("sigo-access-offline");
    let clock = Arc::new(FakeClock::new(UnixMs(1_000_000)));
    let offline = OfflineAccess::new(Config::new(&dir).with_clock(clock));

    let plan = sigo_access::schema_plan();
    assert_eq!(plan.namespace, "access");
    assert_eq!(plan.migrations.len(), 3);
    assert_eq!(plan.migrations[0].version, 1);
    assert_eq!(AccessManager::schema_plan().namespace, "access");
    assert_eq!(OfflineAccess::schema_plan().namespace, "access");

    assert_eq!(offline.policy(), AccessPolicy::Approve);
    assert_eq!(
        offline.list_devices(),
        Vec::<sigo_access::TrustedDevice>::new()
    );
    assert_eq!(
        offline.pending_approvals(),
        Vec::<sigo_access::PendingApproval>::new()
    );
    assert_eq!(
        offline.revoked_devices(),
        Vec::<sigo_access::RevokedDevice>::new()
    );
    assert!(!dir.join("access.sqlite").exists());

    offline.set_policy(AccessPolicy::Approve).unwrap();
    assert_eq!(offline.policy(), AccessPolicy::Approve);
    assert!(dir.join("access.sqlite").exists());
    offline.set_policy(AccessPolicy::Trust).unwrap();
    assert_eq!(offline.policy(), AccessPolicy::Trust);

    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_new_device_needs_approval_unless_the_owner_stored_trust() {
    let dir = temp_state_dir("sigo-access-default");
    let clock = Arc::new(FakeClock::new(UnixMs(1_000_000)));
    let access = manager(&dir, clock, Arc::new(TestEnvironment::default()));
    let offline = OfflineAccess::new(Config::new(&dir));
    let known = device_id('a');
    let phone = device_id('b');

    offline.set_policy(AccessPolicy::Trust).unwrap();
    let issued = access.issue_add_device_code().await.unwrap();
    assert_eq!(
        access
            .redeem_channel_ticket(&known, &issued.code, None)
            .await,
        TicketRedemptionOutcome::Trusted
    );

    // An Environment that never stored a choice, with a device it already trusts.
    rusqlite::Connection::open(dir.join("access.sqlite"))
        .unwrap()
        .execute("DELETE FROM access_policy", [])
        .unwrap();
    assert_eq!(offline.policy(), AccessPolicy::Approve);
    let issued = access.issue_add_device_code().await.unwrap();
    assert_eq!(
        access
            .redeem_channel_ticket(&phone, &issued.code, None)
            .await,
        TicketRedemptionOutcome::UpdateRequired
    );
    assert_eq!(access.check_device_trust(&phone), DeviceTrust::Untrusted);
    assert_eq!(access.check_device_trust(&known), DeviceTrust::Trusted);
    assert_eq!(
        access
            .redeem_channel_ticket(&known, &issued.code, None)
            .await,
        TicketRedemptionOutcome::Trusted
    );

    offline.set_policy(AccessPolicy::Trust).unwrap();
    let issued = access.issue_add_device_code().await.unwrap();
    assert_eq!(
        access
            .redeem_channel_ticket(&phone, &issued.code, None)
            .await,
        TicketRedemptionOutcome::Trusted
    );

    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn add_device_code_issue_redeem_replay_revocation_and_events() {
    let dir = temp_state_dir("sigo-access-ticket");
    trust_new_devices(&dir);
    let clock = Arc::new(FakeClock::new(UnixMs(1_000_000)));
    let env = Arc::new(TestEnvironment::default());
    let access = manager(&dir, Arc::clone(&clock), env);
    let offline = OfflineAccess::new(Config::new(&dir).with_clock(Arc::<FakeClock>::clone(&clock)));

    let issued = access.issue_add_device_code().await.unwrap();
    assert_eq!(issued.code.len(), 43);
    assert_eq!(issued.expires_at, UnixMs(1_000_000 + 5 * 60 * 1000));

    let first = device_id('a');
    let second = device_id('b');
    let label = ValidatedDeviceLabel {
        name: "\u{5c0f}\u{660e} iPhone".to_owned(),
        kind: "phone".to_owned(),
    };
    let mut events = access.subscribe_events();
    assert_eq!(
        access
            .redeem_channel_ticket(&first, &issued.code, Some(&label))
            .await,
        TicketRedemptionOutcome::Trusted
    );
    assert!(access.is_trusted(&first));
    assert_eq!(access.check_device_trust(&first), DeviceTrust::Trusted);
    assert_eq!(access.trusted_device_ids().await, vec![first.clone()]);
    assert_eq!(
        access.device_enrollment(&first).await,
        Some(Some(UnixMs(1_000_000)))
    );
    let listed = access.list_trusted_devices();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, first);
    assert_eq!(listed[0].name.as_deref(), Some("\u{5c0f}\u{660e} iPhone"));
    assert_eq!(listed[0].kind.as_deref(), Some("phone"));
    assert_eq!(listed[0].added_via, "ticket");
    assert!(listed[0].confirmed);

    let watch = access.watch_device(&first);
    assert!(access.online_device_ids().contains(&first));
    assert!(!watch.is_revoked());

    // A code issued under Trust has to use the policy at redemption.
    let policy_changed = access.issue_add_device_code().await.unwrap();
    offline.set_policy(AccessPolicy::Approve).unwrap();
    assert_eq!(
        access
            .redeem_channel_ticket(&second, &policy_changed.code, None)
            .await,
        TicketRedemptionOutcome::UpdateRequired
    );
    assert!(!access.is_trusted(&second));
    assert_eq!(
        access
            .redeem_channel_ticket(&first, &policy_changed.code, None)
            .await,
        TicketRedemptionOutcome::Trusted
    );
    offline.set_policy(AccessPolicy::Trust).unwrap();

    // The same Add-device code is single-use.
    assert_eq!(
        access
            .redeem_channel_ticket(&second, &issued.code, None)
            .await,
        TicketRedemptionOutcome::Invalid
    );

    // Revocation emits DeviceRevoked and wakes live watches immediately.
    assert!(access.revoke_known_device(&first).unwrap());
    assert!(watch.is_revoked());
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(1), events.recv())
            .await
            .unwrap()
            .unwrap(),
        AccessEvent::DeviceRevoked(first.clone())
    );
    assert_eq!(access.check_device_trust(&first), DeviceTrust::Revoked);
    assert!(!access.is_trusted(&first));
    assert!(access.watch_device(&first).is_revoked());
    assert!(access.online_device_ids().is_empty());

    // An unknown device cannot be revoked as a known device.
    assert!(!access.revoke_known_device(&second).unwrap());
    assert_eq!(access.check_device_trust(&second), DeviceTrust::Untrusted);

    // A revoked device cannot redeem a fresh code and does not consume it.
    let fresh = access.issue_add_device_code().await.unwrap();
    assert_eq!(
        access
            .redeem_channel_ticket(&first, &fresh.code, None)
            .await,
        TicketRedemptionOutcome::Revoked
    );
    // Revoking requires approval for new devices until the owner stores Trust again.
    assert_eq!(offline.policy(), AccessPolicy::Approve);
    assert_eq!(
        access
            .redeem_channel_ticket(&second, &fresh.code, None)
            .await,
        TicketRedemptionOutcome::UpdateRequired
    );
    offline.set_policy(AccessPolicy::Trust).unwrap();
    assert_eq!(
        access
            .redeem_channel_ticket(&second, &fresh.code, None)
            .await,
        TicketRedemptionOutcome::Trusted
    );

    // Offline facade exposes the same owner snapshot without storage types.
    let snapshot = offline.owner_devices().unwrap();
    assert_eq!(snapshot.policy, AccessPolicy::Trust);
    assert_eq!(snapshot.devices.len(), 1);
    assert_eq!(snapshot.devices[0].id, second);
    assert_eq!(snapshot.revoked.len(), 1);
    assert_eq!(snapshot.revoked[0].id, first);
    assert!(offline.is_trusted(&second));
    assert!(offline.restore_device(&first).unwrap());
    assert_eq!(offline.check_device_trust(&first), DeviceTrust::Untrusted);

    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn concurrent_redemption_and_revocation_leave_the_device_revoked() {
    let dir = temp_state_dir("sigo-access-ticket-race");
    trust_new_devices(&dir);
    let clock = Arc::new(FakeClock::new(UnixMs(1_000_000)));
    let access = manager(&dir, clock, Arc::new(TestEnvironment::default()));
    let issued = access.issue_add_device_code().await.unwrap();
    let phone = device_id('a');
    let runtime = tokio::runtime::Handle::current();
    let start = std::sync::Barrier::new(2);
    let redeemed = std::thread::scope(|scope| {
        let redemption = scope.spawn(|| {
            start.wait();
            runtime.block_on(access.redeem_channel_ticket(&phone, &issued.code, None))
        });
        start.wait();
        access.revoke_device(&phone).unwrap();
        redemption.join().unwrap()
    });
    assert!(matches!(
        redeemed,
        TicketRedemptionOutcome::Trusted | TicketRedemptionOutcome::Revoked
    ));
    assert_eq!(access.check_device_trust(&phone), DeviceTrust::Revoked);
    assert!(access.watch_device(&phone).is_revoked());
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn add_device_code_expiry_cancel_and_offline_mutations() {
    let dir = temp_state_dir("sigo-access-expiry");
    trust_new_devices(&dir);
    let clock = Arc::new(FakeClock::new(UnixMs(5_000_000)));
    let env = Arc::new(TestEnvironment::default());
    let access = manager(&dir, Arc::clone(&clock), env);
    let offline = OfflineAccess::new(Config::new(&dir).with_clock(Arc::<FakeClock>::clone(&clock)));

    let expiring = access.issue_add_device_code().await.unwrap();
    clock.advance(Duration::from_millis(5 * 60 * 1000 + 1));
    assert_eq!(
        access
            .redeem_channel_ticket(&device_id('c'), &expiring.code, None)
            .await,
        TicketRedemptionOutcome::Invalid
    );

    // Offline approve/deny/confirm/revoke/restore operate on real rows.
    let dev = device_id('d');
    let code = access.issue_add_device_code().await.unwrap();
    assert_eq!(
        access.redeem_channel_ticket(&dev, &code.code, None).await,
        TicketRedemptionOutcome::Trusted
    );
    assert!(offline.confirm_device(&dev).unwrap());
    assert!(offline.revoke_known_device(&dev).unwrap());
    assert_eq!(offline.check_device_trust(&dev), DeviceTrust::Revoked);
    assert!(offline.restore_device(&dev).unwrap());
    assert_eq!(offline.check_device_trust(&dev), DeviceTrust::Untrusted);
    assert!(!offline.deny_device(&dev).unwrap());
    assert!(!offline.approve_device(&dev, None).unwrap());

    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn an_approval_names_the_request_whose_code_was_compared() {
    let dir = temp_state_dir("sigo-access-compared");
    trust_new_devices(&dir);
    let clock = Arc::new(FakeClock::new(UnixMs(5_000_000)));
    // Nothing listens there: a request that matches gets as far as asking the account service.
    let env = Arc::new(TestEnvironment::linked(
        "env-test",
        "http://127.0.0.1:9",
        "owner",
    ));
    let access = manager(&dir, Arc::clone(&clock), env);
    let offline = OfflineAccess::new(Config::new(&dir).with_clock(Arc::<FakeClock>::clone(&clock)));
    let acting = device_id('a');
    let issued = access.issue_add_device_code().await.unwrap();
    access
        .redeem_channel_ticket(&acting, &issued.code, None)
        .await;
    let waiting = device_id('b');
    rusqlite::Connection::open(dir.join("access.sqlite"))
        .unwrap()
        .execute(
            "INSERT INTO pending_approvals (device_id, session_digest, code, requested_at, expires_at)
             VALUES (?1, 'receipt', 'ABCD-2345', 5000000, 5600000)",
            [waiting.as_str()],
        )
        .unwrap();
    let shown = offline.pending_approvals().remove(0);

    for (code, expires_at) in [
        ("0000-0000", shown.expires_at),
        ("", UnixMs(0)),
        (shown.code.as_str(), UnixMs(shown.expires_at.0 + 1)),
    ] {
        let decision = ApprovalDecision::Approve { code, expires_at };
        assert_eq!(
            access
                .decide_channel_approval(&acting, &waiting, decision)
                .await,
            ApprovalDecisionResult::UnknownRequest
        );
    }
    let compared = ApprovalDecision::Approve {
        code: &shown.code,
        expires_at: shown.expires_at,
    };
    assert_ne!(
        access
            .decide_channel_approval(&acting, &waiting, compared)
            .await,
        ApprovalDecisionResult::UnknownRequest
    );

    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn grant_redemption_rejects_bad_commitment_link_and_grant() {
    let dir = temp_state_dir("sigo-access-grant");
    let clock = Arc::new(FakeClock::new(UnixMs(1_000_000)));
    let unlinked = Arc::new(TestEnvironment::default());
    let access = manager(&dir, Arc::clone(&clock), Arc::clone(&unlinked));
    let public_key = [4u8; 65];
    let first = device_id('a');

    let result = access
        .redeem_channel_grant(ChannelGrantRedemption {
            device_id: &first,
            device_public_key: &public_key,
            environment_key_b64u: "env-key",
            challenge: "challenge",
            commitment: "not-the-commitment",
            grant_jwt: "not-a-jwt",
            nonce: "0123456789abcdef0123456789abcdef",
            label: None,
        })
        .await;
    assert!(matches!(result, ChannelGrantResult::InvalidGrant));

    let dir2 = temp_state_dir("sigo-access-grant-linked");
    let linked = Arc::new(TestEnvironment::linked(
        "env-id",
        "http://127.0.0.1:1",
        "acct-1",
    ));
    let access = manager(&dir2, clock, linked);
    let result = access
        .redeem_channel_grant(ChannelGrantRedemption {
            device_id: &first,
            device_public_key: &public_key,
            environment_key_b64u: "env-key",
            challenge: "challenge",
            commitment: "not-the-commitment",
            grant_jwt: "not-a-jwt",
            nonce: "0123456789abcdef0123456789abcdef",
            label: None,
        })
        .await;
    assert!(matches!(result, ChannelGrantResult::InvalidGrant));
    let _ = fs::remove_dir_all(&dir);
    let _ = fs::remove_dir_all(&dir2);
}

struct AllowImmediateGate;

impl ApprovalGatePort for AllowImmediateGate {
    fn admit(
        &self,
        _peer: PeerCredentials,
        _facts: ApprovalFacts,
        immediate: BoxFuture<'static, Result<bool, sigo_types::error::DomainError>>,
        _deferred: ApprovalDeferred,
    ) -> BoxFuture<'static, Result<bool, sigo_types::error::DomainError>> {
        immediate
    }
}

fn spawn_router(
    router: Arc<RpcRouter<DaemonAuthorizer>>,
    session: MuxSession,
    caller: Arc<SessionCaller>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        while let Some(stream) = session.accept_stream().await {
            let router = Arc::clone(&router);
            let caller = Arc::clone(&caller);
            tokio::spawn(async move {
                router.dispatch_stream(stream, &caller).await;
            });
        }
    })
}

fn relay_session(
    router: Arc<RpcRouter<DaemonAuthorizer>>,
    id: DeviceId,
) -> (RpcClient, MuxSession, tokio::task::JoinHandle<()>) {
    let (ctx, _, _) =
        RelayDeviceContext::new(id, [4u8; 65], "env-key".to_owned(), None, None, None);
    let (initiator, responder) = memory_carrier_pair(65_536);
    let responder =
        MuxSession::open_local(responder, SessionRole::Responder, SessionOptions::default());
    let initiator =
        MuxSession::open_local(initiator, SessionRole::Initiator, SessionOptions::default());
    let task = spawn_router(router, responder, Arc::new(SessionCaller::Relay(ctx)));
    (RpcClient::new(initiator.clone()), initiator, task)
}

#[tokio::test]
async fn generated_owner_and_device_access_services_drive_facade_ports() {
    let dir = temp_state_dir("sigo-access-rpc");
    trust_new_devices(&dir);
    let clock = Arc::new(FakeClock::new(UnixMs(1_000_000)));
    let env = Arc::new(TestEnvironment::linked(
        "env-test",
        "https://example.com",
        "owner",
    ));
    let access = manager(&dir, Arc::clone(&clock), Arc::clone(&env));
    let router = Arc::new(
        RpcRouter::new(DaemonAuthorizer::new(access.clone(), false))
            .with_service(OwnerAccessServiceServer::new(OwnerAccess::new(
                access.clone(),
                Arc::new(AllowImmediateGate),
            )))
            .with_service(DeviceAccessServiceServer::new(DeviceAccess::new(
                access.clone(),
            ))),
    );

    let (client_carrier, server_carrier) = memory_carrier_pair(65_536);
    let server_session = MuxSession::open_local(
        server_carrier,
        SessionRole::Responder,
        SessionOptions::default(),
    );
    let client_session = MuxSession::open_local(
        client_carrier,
        SessionRole::Initiator,
        SessionOptions::default(),
    );
    let owner_task = spawn_router(
        Arc::clone(&router),
        server_session,
        Arc::new(SessionCaller::Local(PeerCredentials {
            uid: 0,
            pid: 1,
            start_time_us: 1,
            is_local_owner: true,
            origin: PeerOrigin::UnixSocket,
        })),
    );
    let owner_rpc = RpcClient::new(client_session.clone());

    let issued: IssueAddDeviceCodeResponse = owner_rpc
        .unary(
            owner_access_service::methods::ISSUE_ADD_DEVICE_CODE,
            &IssueAddDeviceCodeRequest {},
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(issued.code.len(), 43);
    assert_eq!(issued.environment_id, "env-test");
    assert_eq!(issued.environment_name, "Test Computer");
    assert_eq!(issued.expires_at_ms, 1_300_000);

    let waiting: GetAddDeviceCodeStatusResponse = owner_rpc
        .unary(
            owner_access_service::methods::GET_ADD_DEVICE_CODE_STATUS,
            &GetAddDeviceCodeStatusRequest {
                code: issued.code.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(waiting.state, AddDeviceCodeState::Waiting as i32);

    let cancelled: CancelAddDeviceCodeResponse = owner_rpc
        .unary(
            owner_access_service::methods::CANCEL_ADD_DEVICE_CODE,
            &CancelAddDeviceCodeRequest {
                code: issued.code.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(cancelled.done);
    let expired: GetAddDeviceCodeStatusResponse = owner_rpc
        .unary(
            owner_access_service::methods::GET_ADD_DEVICE_CODE_STATUS,
            &GetAddDeviceCodeStatusRequest { code: issued.code },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(expired.state, AddDeviceCodeState::Cancelled as i32);

    let issued: IssueAddDeviceCodeResponse = owner_rpc
        .unary(
            owner_access_service::methods::ISSUE_ADD_DEVICE_CODE,
            &IssueAddDeviceCodeRequest {},
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let phone = device_id('a');
    assert_eq!(
        access
            .redeem_channel_ticket(&phone, &issued.code, None)
            .await,
        TicketRedemptionOutcome::Trusted
    );
    let status_request = GetAddDeviceCodeStatusRequest { code: issued.code };
    let redeemed: GetAddDeviceCodeStatusResponse = owner_rpc
        .unary(
            owner_access_service::methods::GET_ADD_DEVICE_CODE_STATUS,
            &status_request,
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(redeemed.state, AddDeviceCodeState::Redeemed as i32);
    assert!(access.revoke_known_device(&phone).unwrap());
    let revoked: GetAddDeviceCodeStatusResponse = owner_rpc
        .unary(
            owner_access_service::methods::GET_ADD_DEVICE_CODE_STATUS,
            &status_request,
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(revoked.state, AddDeviceCodeState::Revoked as i32);

    // The approval gate port is invoked by owner policy changes.
    let policy: SetOwnerPolicyResponse = owner_rpc
        .unary(
            owner_access_service::methods::SET_OWNER_POLICY,
            &SetOwnerPolicyRequest {
                policy: "approve".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(policy.policy, "approve");
    let policy: SetOwnerPolicyResponse = owner_rpc
        .unary(
            owner_access_service::methods::SET_OWNER_POLICY,
            &SetOwnerPolicyRequest {
                policy: "trust".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(policy.policy, "trust");

    let fresh: IssueAddDeviceCodeResponse = owner_rpc
        .unary(
            owner_access_service::methods::ISSUE_ADD_DEVICE_CODE,
            &IssueAddDeviceCodeRequest {},
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let id = device_id('e');
    let (relay_rpc, relay_client_session, relay_task) =
        relay_session(Arc::clone(&router), id.clone());
    let redeemed: RedeemAddDeviceCodeResponse = relay_rpc
        .unary(
            device_access_service::methods::REDEEM_ADD_DEVICE_CODE,
            &RedeemAddDeviceCodeRequest {
                code: fresh.code,
                device: None,
                supports_approval: false,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(redeemed.trusted);

    let listed: ListDevicesResponse = relay_rpc
        .unary(
            device_access_service::methods::LIST_DEVICES,
            &ListDevicesRequest {},
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(listed.current_device_id, id.to_string());
    assert_eq!(listed.devices.len(), 1);
    assert!(listed.devices[0].online);

    let owner_list: ListOwnerDevicesResponse = owner_rpc
        .unary(
            owner_access_service::methods::LIST_OWNER_DEVICES,
            &ListOwnerDevicesRequest {},
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(owner_list.devices.len(), 1);
    assert_eq!(owner_list.devices[0].id, id.to_string());

    let offline = OfflineAccess::new(Config::new(&dir).with_clock(Arc::<FakeClock>::clone(&clock)));
    offline.set_policy(AccessPolicy::Approve).unwrap();
    for (id, decision) in [
        (device_id('1'), AddDeviceCodeState::Redeemed),
        (device_id('2'), AddDeviceCodeState::Denied),
        (device_id('3'), AddDeviceCodeState::Cancelled),
        (device_id('4'), AddDeviceCodeState::Expired),
        (device_id('5'), AddDeviceCodeState::Revoked),
    ] {
        let issued: IssueAddDeviceCodeResponse = owner_rpc
            .unary(
                owner_access_service::methods::ISSUE_ADD_DEVICE_CODE,
                &IssueAddDeviceCodeRequest {},
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert!(issued.policy_enforced);
        let status_request = GetAddDeviceCodeStatusRequest {
            code: issued.code.clone(),
        };
        let (mobile, session, task) = relay_session(Arc::clone(&router), id.clone());
        let cap: GetApprovalStatusResponse = mobile
            .unary(
                device_access_service::methods::GET_APPROVAL_STATUS,
                &GetApprovalStatusRequest {},
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert!(cap.supports_add_device_approval);
        let mut redemption = RedeemAddDeviceCodeRequest {
            code: issued.code,
            device: None,
            supports_approval: false,
        };
        let legacy = mobile
            .unary::<_, RedeemAddDeviceCodeResponse>(
                device_access_service::methods::REDEEM_ADD_DEVICE_CODE,
                &redemption,
                RpcCallOptions::default(),
            )
            .await
            .unwrap_err();
        assert!(
            matches!(legacy, RpcError::Status { status, .. } if status == StatusCode::FailedPrecondition as i32)
        );
        redemption.supports_approval = true;
        let reply: RedeemAddDeviceCodeResponse = mobile
            .unary(
                device_access_service::methods::REDEEM_ADD_DEVICE_CODE,
                &redemption,
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert!(!reply.trusted);
        let approval = reply.approval.unwrap();
        let denied = mobile
            .unary::<_, ListDevicesResponse>(
                device_access_service::methods::LIST_DEVICES,
                &ListDevicesRequest {},
                RpcCallOptions::default(),
            )
            .await;
        assert!(denied.is_err());

        // A disconnected attempt resumes only for the same authenticated device.
        session.close("reconnecting");
        task.abort();
        let (mobile, session, task) = relay_session(Arc::clone(&router), id.clone());
        let resumed: RedeemAddDeviceCodeResponse = mobile
            .unary(
                device_access_service::methods::REDEEM_ADD_DEVICE_CODE,
                &redemption,
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(resumed.approval, Some(approval.clone()));
        let status: GetAddDeviceCodeStatusResponse = owner_rpc
            .unary(
                owner_access_service::methods::GET_ADD_DEVICE_CODE_STATUS,
                &status_request,
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(status.state, AddDeviceCodeState::Pending as i32);
        assert_eq!(status.approval, Some(approval.clone()));

        // Desktop dismissal cancels only unused QR credentials.
        let _: CancelAddDeviceCodeResponse = owner_rpc
            .unary(
                owner_access_service::methods::CANCEL_ADD_DEVICE_CODE,
                &CancelAddDeviceCodeRequest {
                    code: status_request.code.clone(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(offline.pending_approvals().len(), 1);
        let mut request = ApproveOwnerDeviceRequest {
            device_id: approval.device_id,
            expected_code: approval.code,
            has_expected_approval: true,
            expected_expires_at_ms: approval.expires_at_ms - 1,
        };
        let stale = owner_rpc
            .unary::<_, ApproveOwnerDeviceResponse>(
                owner_access_service::methods::APPROVE_OWNER_DEVICE,
                &request,
                RpcCallOptions::default(),
            )
            .await;
        assert!(stale.is_err());
        request.expected_expires_at_ms = approval.expires_at_ms;
        match decision {
            AddDeviceCodeState::Redeemed => {
                let approved: ApproveOwnerDeviceResponse = owner_rpc
                    .unary(
                        owner_access_service::methods::APPROVE_OWNER_DEVICE,
                        &request,
                        RpcCallOptions::default(),
                    )
                    .await
                    .unwrap();
                assert!(approved.done);
                let ready: GetApprovalStatusResponse = mobile
                    .unary(
                        device_access_service::methods::GET_APPROVAL_STATUS,
                        &GetApprovalStatusRequest {},
                        RpcCallOptions::default(),
                    )
                    .await
                    .unwrap();
                assert_eq!(ready.state, ApprovalState::Approved as i32);
                let _: ListDevicesResponse = mobile
                    .unary(
                        device_access_service::methods::LIST_DEVICES,
                        &ListDevicesRequest {},
                        RpcCallOptions::default(),
                    )
                    .await
                    .unwrap();
            }
            AddDeviceCodeState::Denied => {
                let denied: DenyOwnerDeviceResponse = owner_rpc
                    .unary(
                        owner_access_service::methods::DENY_OWNER_DEVICE,
                        &DenyOwnerDeviceRequest {
                            device_id: id.to_string(),
                        },
                        RpcCallOptions::default(),
                    )
                    .await
                    .unwrap();
                assert!(denied.done);
            }
            AddDeviceCodeState::Cancelled => {
                let cancelled: LogoutResponse = mobile
                    .unary(
                        device_access_service::methods::LOGOUT,
                        &LogoutRequest {},
                        RpcCallOptions::default(),
                    )
                    .await
                    .unwrap();
                assert!(cancelled.disconnected);
            }
            AddDeviceCodeState::Expired => clock.advance(Duration::from_secs(601)),
            AddDeviceCodeState::Revoked => {
                access.revoke_device(&id).unwrap();
                let revoked: GetApprovalStatusResponse = mobile
                    .unary(
                        device_access_service::methods::GET_APPROVAL_STATUS,
                        &GetApprovalStatusRequest {},
                        RpcCallOptions::default(),
                    )
                    .await
                    .unwrap();
                assert_eq!(revoked.state, ApprovalState::Revoked as i32);
            }
            _ => unreachable!(),
        }
        let status: GetAddDeviceCodeStatusResponse = owner_rpc
            .unary(
                owner_access_service::methods::GET_ADD_DEVICE_CODE_STATUS,
                &status_request,
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(status.state, decision as i32);
        assert_eq!(
            access.is_trusted(&id),
            decision == AddDeviceCodeState::Redeemed
        );
        assert_eq!(
            offline.pending_approvals(),
            Vec::<sigo_access::PendingApproval>::new()
        );
        session.close("done");
        task.abort();
    }

    relay_client_session.close("done");
    client_session.close("done");
    relay_task.abort();
    owner_task.abort();
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn label_and_verification_helpers_match_wire_contract() {
    assert!(validate_device_label("  iPhone 16  ", "phone").is_some());
    assert!(validate_device_label("   ", "phone").is_none());
    assert!(validate_device_label("Phone", "invalid").is_none());
    assert!(validate_device_label("two\nlines", "phone").is_none());
    assert!(validate_device_label("hidden\u{200b}char", "phone").is_none());

    let jwk = DeviceKeyJwk {
        kty: "EC".to_owned(),
        crv: "P-256".to_owned(),
        x: "MKBCTNIcKUSDii11ySs3526iDZ8AiTo7Tu6KPAqv7D4".to_owned(),
        y: "4Etl6SRW2YiLUrN5vfvVHuhp7x8PxltmWWlbbM4IFyM".to_owned(),
    };
    let code = verification_code(
        "env-pub-key",
        &jwk,
        "challenge-123456",
        "abcdefghijklmnopqrstuvwxyz012345",
    );
    assert_eq!(code.len(), 9);
    assert_eq!(&code[4..5], "-");
}

/// Signing out ends the device's own trust (ADR-0098): the computer answers the call, and the same
/// key can no longer use this channel. It is a stranger then, which has to be approved again.
#[tokio::test]
async fn a_trusted_device_can_end_its_own_trust() {
    let dir = temp_state_dir("sigo-access-self-revoke");
    let offline = OfflineAccess::new(Config::new(&dir));
    offline.set_policy(AccessPolicy::Trust).unwrap();
    let clock = Arc::new(FakeClock::new(UnixMs(1_000_000)));
    let env = Arc::new(TestEnvironment::linked(
        "env-test",
        "https://example.com",
        "owner",
    ));
    let access = manager(&dir, clock, env);
    let router = Arc::new(
        RpcRouter::new(DaemonAuthorizer::new(access.clone(), false)).with_service(
            DeviceAccessServiceServer::new(DeviceAccess::new(access.clone())),
        ),
    );
    let id = device_id('a');
    let enroll = |code: String| RedeemAddDeviceCodeRequest {
        code,
        device: None,
        supports_approval: false,
    };
    let (rpc, _session, task) = relay_session(Arc::clone(&router), id.clone());
    let redeemed: RedeemAddDeviceCodeResponse = rpc
        .unary(
            device_access_service::methods::REDEEM_ADD_DEVICE_CODE,
            &enroll(access.issue_add_device_code().await.unwrap().code),
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(redeemed.trusted);

    let revoked: RevokeDeviceResponse = rpc
        .unary(
            device_access_service::methods::REVOKE_DEVICE,
            &RevokeDeviceRequest {
                device_id: id.to_string(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(revoked.revoked);
    assert!(
        rpc.unary::<_, ListDevicesResponse>(
            device_access_service::methods::LIST_DEVICES,
            &ListDevicesRequest {},
            RpcCallOptions::default(),
        )
        .await
        .is_err()
    );

    assert_eq!(access.check_device_trust(&id), DeviceTrust::Untrusted);

    offline.set_policy(AccessPolicy::Approve).unwrap();
    let (rpc, _session, retry) = relay_session(router, id.clone());
    let mut again = enroll(access.issue_add_device_code().await.unwrap().code);
    again.supports_approval = true;
    let asked: RedeemAddDeviceCodeResponse = rpc
        .unary(
            device_access_service::methods::REDEEM_ADD_DEVICE_CODE,
            &again,
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(!asked.trusted, "the same key needs a new approval");
    assert!(asked.approval.is_some());
    assert!(!access.is_trusted(&id));
    task.abort();
    retry.abort();
}

/// Only the device itself leaves without a trace: one that another device revoked stays out.
#[tokio::test]
async fn a_device_that_another_one_revoked_stays_revoked() {
    let dir = temp_state_dir("sigo-access-other-revoke");
    trust_new_devices(&dir);
    let clock = Arc::new(FakeClock::new(UnixMs(1_000_000)));
    let env = Arc::new(TestEnvironment::linked(
        "env-test",
        "https://example.com",
        "owner",
    ));
    let access = manager(&dir, clock, env);
    let router = Arc::new(
        RpcRouter::new(DaemonAuthorizer::new(access.clone(), false)).with_service(
            DeviceAccessServiceServer::new(DeviceAccess::new(access.clone())),
        ),
    );
    let (owner, lost) = (device_id('a'), device_id('b'));
    let enroll = async |rpc: &RpcClient| {
        rpc.unary::<_, RedeemAddDeviceCodeResponse>(
            device_access_service::methods::REDEEM_ADD_DEVICE_CODE,
            &RedeemAddDeviceCodeRequest {
                code: access.issue_add_device_code().await.unwrap().code,
                device: None,
                supports_approval: true,
            },
            RpcCallOptions::default(),
        )
        .await
    };
    let revoke_lost = async |rpc: &RpcClient| {
        rpc.unary::<_, RevokeDeviceResponse>(
            device_access_service::methods::REVOKE_DEVICE,
            &RevokeDeviceRequest {
                device_id: lost.to_string(),
            },
            RpcCallOptions::default(),
        )
        .await
    };
    let (owner_rpc, _owner_session, owner_task) = relay_session(Arc::clone(&router), owner);
    let (lost_rpc, _lost_session, lost_task) = relay_session(Arc::clone(&router), lost.clone());
    assert!(enroll(&owner_rpc).await.unwrap().trusted);
    assert!(enroll(&lost_rpc).await.unwrap().trusted);

    assert!(revoke_lost(&owner_rpc).await.unwrap().revoked);
    assert_eq!(access.check_device_trust(&lost), DeviceTrust::Revoked);
    // Signing out afterwards does not lift it, and neither does asking again.
    assert!(revoke_lost(&lost_rpc).await.is_err());
    let (retry_rpc, _retry_session, retry_task) = relay_session(router, lost.clone());
    let refused = enroll(&retry_rpc).await.unwrap_err();
    assert!(matches!(
        refused,
        RpcError::Status { domain_code, .. } if domain_code == codes::DEVICE_REVOKED
    ));
    assert_eq!(access.check_device_trust(&lost), DeviceTrust::Revoked);
    for task in [owner_task, lost_task, retry_task] {
        task.abort();
    }
}

/// Trust read from an unknown schema could let a revoked device in, so nobody is trusted and the
/// owner gets the next step instead of an empty device list.
#[tokio::test]
async fn a_drifted_store_trusts_no_device_and_tells_only_the_owner_why() {
    let dir = temp_state_dir("sigo-access-drift");
    let clock = Arc::new(FakeClock::new(UnixMs(1_000_000)));
    let access = manager(&dir, clock, Arc::new(TestEnvironment::default()));
    let offline = OfflineAccess::new(Config::new(&dir));
    let phone = device_id('a');
    offline.set_policy(AccessPolicy::Trust).unwrap();
    let issued = access.issue_add_device_code().await.unwrap();
    assert_eq!(
        access
            .redeem_channel_ticket(&phone, &issued.code, None)
            .await,
        TicketRedemptionOutcome::Trusted
    );
    assert!(offline.owner_devices().is_ok());

    rusqlite::Connection::open(dir.join("access.sqlite"))
        .unwrap()
        .execute(
            "UPDATE schema_migrations SET checksum = 'other' WHERE version = 2",
            [],
        )
        .unwrap();

    assert_eq!(access.check_device_trust(&phone), DeviceTrust::Untrusted);
    assert_eq!(offline.policy(), AccessPolicy::Approve);
    assert_ne!(
        access
            .redeem_channel_ticket(&phone, &issued.code, None)
            .await,
        TicketRedemptionOutcome::Trusted
    );
    for err in [
        offline.owner_devices().unwrap_err(),
        offline.set_policy(AccessPolicy::Trust).unwrap_err(),
        access.issue_add_device_code().await.unwrap_err(),
    ] {
        let err = sigo_types::error::DomainError::from(err);
        assert_eq!(err.code.as_ref(), codes::STORE_MIGRATION_DRIFT);
        assert!(err.details["recovery_action"].contains("access.sqlite.drift"));
    }
    let _ = fs::remove_dir_all(&dir);
}
