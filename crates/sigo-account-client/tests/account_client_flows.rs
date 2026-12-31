//! S2 public-interface tests for `sigo-account-client` using in-memory fake ports (ADR-0087 §9).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use prost::Message as _;
use sigo_account_client::{
    ACCOUNT_JWT_REFRESH_LEAD_MS, AccountClient, AccountClientPorts, AccountError, AccountPhase,
    AccountProfile, ConfirmationDecision, ConfirmationPort, ConfirmationPrompt, CredentialSource,
    DESKTOP_KEYCHAIN_SERVICE, DeviceTrustPort, ExternalBrowserPort, KeychainPort,
    LinkedAccountNotice, PlatformKeychainPort, SensitiveAction, SensitiveActionResult,
    ServiceAccountPort, SignInFailure, SignOutEvent, SignOutListenerPort, StoredDesktopSession,
    desktop_keychain_account_key,
};
use sigo_platform::keychain::{FakeKeychain, KeychainBackend, KeychainError};
use sigo_protocol::desktop_bridge::v1::{
    AccountTokenStatus, ApproveDeviceCodeIntent, CreatePersonalAccessTokenIntent,
    DeleteAccountIntent, IssueAddDeviceLoginIntent, NativeToWeb, RequestAccountToken,
    RequestNativeSignIn, RequestSignOut, SensitiveAccountActionRequest, SensitiveActionErrorCode,
    WebToNative, native_to_web, sensitive_account_action_request,
    sensitive_account_action_response, web_to_native,
};
use sigo_service_client::ReportedEnvironmentOrigin;
use sigo_service_client::{AccountEnvironments, EnvironmentLinkOutcome, EnvironmentLinkRequest};
use sigo_service_client::{
    AccountProvider, AccountSession, AccountUser, AddDeviceLogin, DeleteUserOutcome, SessionInfo,
};
use sigo_service_client::{CloudEnvironmentState, CloudEnvironmentSummary, CloudUsageSummary};
use sigo_service_client::{
    CreatePersonalAccessTokenRequest, CreatedPersonalAccessToken,
    PERSONAL_ACCESS_TOKEN_LIMIT_REACHED_CODE, PersonalAccessTokenSummary,
    generate_personal_access_token, parse_personal_access_token,
};
use sigo_service_client::{ServiceError, ServiceOrigin};
use sigo_types::BoxFuture;
use sigo_types::secret::SecretString;
use sigo_types::time::{Clock, FakeClock, UnixMs};

const TEST_ORIGIN: &str = "https://api.sigo.test";
const TEST_BEARER: &str = "sess_long_lived_secret_bearer_001";

#[derive(Default)]
struct FakeBrowser {
    urls: Mutex<Vec<String>>,
    unavailable: AtomicBool,
}

impl ExternalBrowserPort for FakeBrowser {
    fn open_external(&self, url: &str) -> Result<(), AccountError> {
        if self.unavailable.load(Ordering::Relaxed) {
            return Err(AccountError::InvalidRequest(
                "test browser unavailable".into(),
            ));
        }
        self.urls.lock().unwrap().push(url.to_owned());
        Ok(())
    }
}

struct FakeConfirmation {
    decision: Mutex<ConfirmationDecision>,
    prompts: Mutex<Vec<ConfirmationPrompt>>,
    pause: Mutex<Option<tokio::sync::oneshot::Receiver<()>>>,
}

impl FakeConfirmation {
    fn new(decision: ConfirmationDecision) -> Self {
        Self {
            decision: Mutex::new(decision),
            prompts: Mutex::new(Vec::new()),
            pause: Mutex::new(None),
        }
    }

    fn set(&self, decision: ConfirmationDecision) {
        *self.decision.lock().unwrap() = decision;
    }

    fn prompts(&self) -> Vec<ConfirmationPrompt> {
        self.prompts.lock().unwrap().clone()
    }
}

impl ConfirmationPort for FakeConfirmation {
    fn confirm(
        &self,
        prompt: ConfirmationPrompt,
    ) -> BoxFuture<'_, Result<ConfirmationDecision, AccountError>> {
        self.prompts.lock().unwrap().push(prompt);
        let decision = *self.decision.lock().unwrap();
        let pause = self.pause.lock().unwrap().take();
        Box::pin(async move {
            if let Some(pause) = pause {
                pause.await.unwrap();
            }
            Ok(decision)
        })
    }
}

#[derive(Default)]
struct FakeSignOutListener {
    events: Mutex<Vec<SignOutEvent>>,
}

impl SignOutListenerPort for FakeSignOutListener {
    fn on_signed_out(&self, event: SignOutEvent) {
        self.events.lock().unwrap().push(event);
    }
}

fn make_jwt(iss: &str, aud: &str, sub: &str, iat_s: i64, exp_s: i64) -> SecretString {
    let header = URL_SAFE_NO_PAD.encode(r#"{"alg":"EdDSA","kid":"k1"}"#);
    let payload = URL_SAFE_NO_PAD.encode(
        serde_json::json!({
            "iss": iss,
            "aud": aud,
            "sub": sub,
            "iat": iat_s,
            "exp": exp_s,
        })
        .to_string(),
    );
    SecretString::new(format!("{header}.{payload}.c2lnbmF0dXJl"))
}

struct FakeService {
    clock: Arc<FakeClock>,
    origin: String,
    calls: Mutex<Vec<String>>,
    bearer_revoked: Mutex<bool>,
    pat_limit_reached: Mutex<bool>,
    minted_count: Mutex<u32>,
    bad_jwt_aud: Mutex<bool>,
    pause_mint: Mutex<Option<tokio::sync::oneshot::Receiver<()>>>,
}

impl FakeService {
    fn new(clock: Arc<FakeClock>, origin: &str) -> Self {
        Self {
            clock,
            origin: origin.to_owned(),
            calls: Mutex::new(Vec::new()),
            bearer_revoked: Mutex::new(false),
            pat_limit_reached: Mutex::new(false),
            minted_count: Mutex::new(0),
            bad_jwt_aud: Mutex::new(false),
            pause_mint: Mutex::new(None),
        }
    }

    fn record(&self, name: &str) {
        self.calls.lock().unwrap().push(name.to_owned());
    }

    fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }
}

impl ServiceAccountPort for FakeService {
    fn get_session<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<Option<AccountSession>, ServiceError>> {
        self.record(&format!("get_session:{bearer}"));
        let revoked = *self.bearer_revoked.lock().unwrap();
        Box::pin(async move {
            if revoked || bearer != TEST_BEARER {
                return Err(ServiceError::Unauthorized);
            }
            Ok(Some(AccountSession {
                user: AccountUser {
                    id: "acc-ada".parse().unwrap(),
                    name: "Ada Lovelace".into(),
                    email: "ada@sigo.test".into(),
                    image: None,
                },
                session: SessionInfo {
                    expires_at: serde_json::json!("2027-01-01T00:00:00Z"),
                },
                personal_access_token: None,
            }))
        })
    }

    fn sign_out<'a>(&'a self, bearer: &'a str) -> BoxFuture<'a, Result<(), ServiceError>> {
        self.record(&format!("sign_out:{bearer}"));
        Box::pin(async move { Ok(()) })
    }

    fn mint_account_token<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<SecretString, ServiceError>> {
        self.record(&format!("mint_account_token:{bearer}"));
        let revoked = *self.bearer_revoked.lock().unwrap();
        let bad_aud = *self.bad_jwt_aud.lock().unwrap();
        let now_s = self.clock.now().0 / 1000;
        let pause = self.pause_mint.lock().unwrap().take();
        Box::pin(async move {
            if let Some(pause) = pause {
                pause.await.unwrap();
            }
            if revoked || bearer != TEST_BEARER {
                return Err(ServiceError::Unauthorized);
            }
            let mut count = self.minted_count.lock().unwrap();
            *count += 1;
            let aud = if bad_aud {
                "https://wrong.audience"
            } else {
                &self.origin
            };
            Ok(make_jwt(&self.origin, aud, "acc-ada", now_s, now_s + 900))
        })
    }

    fn create_personal_access_token<'a>(
        &'a self,
        bearer: &'a str,
        request: &'a CreatePersonalAccessTokenRequest,
    ) -> BoxFuture<'a, Result<CreatedPersonalAccessToken, ServiceError>> {
        self.record(&format!("create_pat:{}", request.name));
        let revoked = *self.bearer_revoked.lock().unwrap();
        let limit = *self.pat_limit_reached.lock().unwrap();
        let now_ms = self.clock.now().0;
        Box::pin(async move {
            if revoked || bearer != TEST_BEARER {
                return Err(ServiceError::Unauthorized);
            }
            if limit {
                return Err(ServiceError::Status {
                    status: 409,
                    code: Some(PERSONAL_ACCESS_TOKEN_LIMIT_REACHED_CODE.to_owned()),
                    message: Some("Token limit reached.".to_owned()),
                });
            }
            let token = generate_personal_access_token().unwrap();
            let parsed = parse_personal_access_token(token.expose_secret()).unwrap();
            Ok(CreatedPersonalAccessToken {
                id: "pat-001".parse().unwrap(),
                name: request.name.clone(),
                display_prefix: parsed.display_prefix,
                expires_at: request
                    .expires_in_days
                    .map(|d| now_ms + i64::from(d) * 86_400_000),
                created_at: now_ms,
                token,
            })
        })
    }

    fn list_personal_access_tokens<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<Vec<PersonalAccessTokenSummary>, ServiceError>> {
        self.record("list_pats");
        let revoked = *self.bearer_revoked.lock().unwrap();
        let now_ms = self.clock.now().0;
        Box::pin(async move {
            if revoked || bearer != TEST_BEARER {
                return Err(ServiceError::Unauthorized);
            }
            Ok(vec![PersonalAccessTokenSummary {
                id: "pat-001".parse().unwrap(),
                name: "CI deploy".into(),
                display_prefix: "sigo_pat_Ab3x".into(),
                expires_at: Some(now_ms + 90 * 86_400_000),
                last_used_at: Some(now_ms - 3_600_000),
                created_at: now_ms - 86_400_000,
            }])
        })
    }

    fn revoke_personal_access_token<'a>(
        &'a self,
        bearer: &'a str,
        id: &'a sigo_types::id::PersonalAccessTokenId,
    ) -> BoxFuture<'a, Result<(), ServiceError>> {
        self.record(&format!("revoke_pat:{id}"));
        let revoked = *self.bearer_revoked.lock().unwrap();
        Box::pin(async move {
            if revoked || bearer != TEST_BEARER {
                return Err(ServiceError::Unauthorized);
            }
            Ok(())
        })
    }

    fn revoke_other_sessions<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<(), ServiceError>> {
        self.record("revoke_other_sessions");
        let revoked = *self.bearer_revoked.lock().unwrap();
        Box::pin(async move {
            if revoked || bearer != TEST_BEARER {
                return Err(ServiceError::Unauthorized);
            }
            Ok(())
        })
    }

    fn fetch_cloud_usage<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<CloudUsageSummary, ServiceError>> {
        self.record("fetch_cloud_usage");
        let revoked = *self.bearer_revoked.lock().unwrap();
        let now_ms = self.clock.now().0;
        Box::pin(async move {
            if revoked || bearer != TEST_BEARER {
                return Err(ServiceError::Unauthorized);
            }
            Ok(CloudUsageSummary {
                account_id: "acc-ada".parse().unwrap(),
                day: "2026-12-20".into(),
                plan: "pro".into(),
                limit_seconds: 14_400,
                used_seconds: 3_600,
                remaining_seconds: 10_800,
                usage_ratio: 0.25,
                warning80: false,
                exhausted: false,
                resets_at: "2026-12-21T00:00:00Z".into(),
                environments: vec![CloudEnvironmentSummary {
                    environment_id: "env-cloud-1".parse().unwrap(),
                    name: "Cloud computer".into(),
                    state: CloudEnvironmentState::Running,
                    active_backup_key: None,
                    updated_at: now_ms,
                }],
            })
        })
    }

    fn link_environment<'a>(
        &'a self,
        bearer: &'a str,
        request: &'a EnvironmentLinkRequest,
    ) -> BoxFuture<'a, Result<EnvironmentLinkOutcome, ServiceError>> {
        self.record(&format!("link_env:{}", request.environment_id));
        let revoked = *self.bearer_revoked.lock().unwrap();
        Box::pin(async move {
            if revoked || bearer != TEST_BEARER {
                return Err(ServiceError::Unauthorized);
            }
            Ok(EnvironmentLinkOutcome::Linked {
                environment_id: request.environment_id.clone(),
            })
        })
    }

    fn list_environments<'a>(
        &'a self,
        _bearer: &'a str,
    ) -> BoxFuture<'a, Result<AccountEnvironments, ServiceError>> {
        self.record("list_envs");
        Box::pin(async move {
            Ok(AccountEnvironments {
                quota: 3,
                environments: Vec::new(),
            })
        })
    }

    fn approve_device_code<'a>(
        &'a self,
        bearer: &'a str,
        user_code: &'a str,
    ) -> BoxFuture<'a, Result<(), ServiceError>> {
        self.record(&format!("approve_device:{user_code}"));
        let revoked = *self.bearer_revoked.lock().unwrap();
        Box::pin(async move {
            if revoked || bearer != TEST_BEARER {
                return Err(ServiceError::Unauthorized);
            }
            Ok(())
        })
    }

    fn deny_device_code<'a>(
        &'a self,
        bearer: &'a str,
        user_code: &'a str,
    ) -> BoxFuture<'a, Result<(), ServiceError>> {
        self.record(&format!("deny_device:{user_code}"));
        let revoked = *self.bearer_revoked.lock().unwrap();
        Box::pin(async move {
            if revoked || bearer != TEST_BEARER {
                return Err(ServiceError::Unauthorized);
            }
            Ok(())
        })
    }

    fn issue_add_device_login<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<AddDeviceLogin, ServiceError>> {
        self.record("issue_add_device_login");
        let revoked = *self.bearer_revoked.lock().unwrap();
        let now_ms = self.clock.now().0;
        Box::pin(async move {
            if revoked || bearer != TEST_BEARER {
                return Err(ServiceError::Unauthorized);
            }
            Ok(AddDeviceLogin {
                token: SecretString::new("b".repeat(43)),
                expires_at: now_ms + 300_000,
            })
        })
    }

    fn cancel_add_device_login<'a>(
        &'a self,
        bearer: &'a str,
        token: &'a str,
    ) -> BoxFuture<'a, Result<(), ServiceError>> {
        self.record(&format!("cancel_add_device_login:{token}"));
        let revoked = *self.bearer_revoked.lock().unwrap();
        Box::pin(async move {
            if revoked || bearer != TEST_BEARER {
                return Err(ServiceError::Unauthorized);
            }
            Ok(())
        })
    }

    fn delete_user<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, Result<DeleteUserOutcome, ServiceError>> {
        self.record("delete_user");
        let revoked = *self.bearer_revoked.lock().unwrap();
        Box::pin(async move {
            if revoked || bearer != TEST_BEARER {
                return Err(ServiceError::Unauthorized);
            }
            Ok(DeleteUserOutcome::Deleted)
        })
    }
}

#[derive(Default)]
struct InterruptibleKeychain {
    backend: Arc<FakeKeychain>,
    deny_writes: Arc<AtomicBool>,
    deny_reads: Arc<AtomicBool>,
}

impl KeychainBackend for InterruptibleKeychain {
    fn get(&self, service: &str, name: &str) -> Result<Option<SecretString>, KeychainError> {
        if self.deny_reads.load(Ordering::Relaxed) {
            return Err(KeychainError::Other("test Keychain locked".into()));
        }
        self.backend.get(service, name)
    }

    fn set(&self, service: &str, name: &str, value: &str) -> Result<(), KeychainError> {
        if self.deny_writes.load(Ordering::Relaxed) {
            return Err(KeychainError::Other("test Keychain locked".into()));
        }
        self.backend.set(service, name, value)
    }

    fn delete(&self, service: &str, name: &str) -> Result<bool, KeychainError> {
        self.backend.delete(service, name)
    }
}

struct TestHarness {
    client: AccountClient,
    keychain: Arc<PlatformKeychainPort<InterruptibleKeychain>>,
    backend: Arc<FakeKeychain>,
    service: Arc<FakeService>,
    browser: Arc<FakeBrowser>,
    confirmation: Arc<FakeConfirmation>,
    sign_out_listener: Arc<FakeSignOutListener>,
    clock: Arc<FakeClock>,
    deny_writes: Arc<AtomicBool>,
    deny_reads: Arc<AtomicBool>,
}

impl TestHarness {
    fn new() -> Self {
        Self::with_origin(TEST_ORIGIN)
    }

    fn with_origin(origin: &str) -> Self {
        let clock = Arc::new(FakeClock::new(UnixMs(1_700_000_000_000)));
        let backend = InterruptibleKeychain::default();
        let deny_writes = Arc::<AtomicBool>::clone(&backend.deny_writes);
        let deny_reads = Arc::<AtomicBool>::clone(&backend.deny_reads);
        let raw_keychain = Arc::<FakeKeychain>::clone(&backend.backend);
        let keychain = Arc::new(PlatformKeychainPort::with_backend(
            backend,
            DESKTOP_KEYCHAIN_SERVICE,
        ));
        let service = Arc::new(FakeService::new(Arc::clone(&clock), origin));
        let browser = Arc::new(FakeBrowser::default());
        let confirmation = Arc::new(FakeConfirmation::new(ConfirmationDecision::Confirmed));
        let sign_out_listener = Arc::new(FakeSignOutListener::default());

        let client = AccountClient::new(AccountClientPorts {
            service_origin: ServiceOrigin::parse(origin).unwrap(),
            official: false,
            keychain: Arc::<PlatformKeychainPort<InterruptibleKeychain>>::clone(&keychain),
            service: Arc::<FakeService>::clone(&service),
            browser: Arc::<FakeBrowser>::clone(&browser),
            confirmation: Arc::<FakeConfirmation>::clone(&confirmation),
            sign_out_listener: Arc::<FakeSignOutListener>::clone(&sign_out_listener),
            clock: Arc::<FakeClock>::clone(&clock),
            computer_name: Some("Studio MacBook".into()),
        });

        Self {
            client,
            keychain,
            backend: raw_keychain,
            service,
            browser,
            confirmation,
            sign_out_listener,
            clock,
            deny_writes,
            deny_reads,
        }
    }

    fn restart(&self) -> AccountClient {
        AccountClient::new(AccountClientPorts {
            service_origin: self.client.service_origin(),
            official: false,
            keychain: Arc::<PlatformKeychainPort<InterruptibleKeychain>>::clone(&self.keychain),
            service: Arc::<FakeService>::clone(&self.service),
            browser: Arc::<FakeBrowser>::clone(&self.browser),
            confirmation: Arc::<FakeConfirmation>::clone(&self.confirmation),
            sign_out_listener: Arc::<FakeSignOutListener>::clone(&self.sign_out_listener),
            clock: Arc::<FakeClock>::clone(&self.clock),
            computer_name: None,
        })
    }

    async fn restore_existing_session(&self) {
        self.keychain
            .save_session(&StoredDesktopSession {
                service_origin: self.client.service_origin().as_str().to_owned(),
                bearer: SecretString::new(TEST_BEARER.to_owned()),
                account: AccountProfile {
                    id: "acc-ada".parse().unwrap(),
                    name: "Ada Lovelace".into(),
                    email: "ada@sigo.test".into(),
                    image: None,
                    provider: Some(AccountProvider::Github),
                },
                credential_source: CredentialSource::InteractiveSession,
                pending_confirmation: None,
            })
            .unwrap();
        assert_eq!(
            self.client.reload_from_keychain().await.unwrap().phase,
            AccountPhase::SignedIn
        );
    }
}

#[tokio::test]
async fn desktop_service_errors_publish_and_clear_without_replacing_the_active_origin() {
    use sigo_account_client::{DesktopAccount, DesktopAccountPorts, LinkedNoticePort};

    struct NoLink;
    impl LinkedNoticePort for NoLink {
        fn linked_notice<'a>(
            &'a self,
            _origin: &'a ServiceOrigin,
        ) -> BoxFuture<'a, Option<LinkedAccountNotice>> {
            Box::pin(async { None })
        }
    }

    let h = TestHarness::new();
    let origin = h.client.service_origin();
    let (account, owner) = DesktopAccount::new(DesktopAccountPorts {
        origin: origin.clone(),
        official_origin: origin.clone(),
        service_origin_file: std::env::temp_dir().join("sigo-unused-origin.json"),
        service: h.service,
        browser: h.browser,
        keychain: h.keychain,
        computer_name: None,
        linked_notice: Arc::new(NoLink),
    });
    let (mut updates, projection) = account.observe(|snapshot| snapshot);
    let exercise = async move {
        assert!(account.switch_service_origin("invalid").await.is_err());
        updates
            .wait_for(|state| state.service_switch_error.is_some())
            .await
            .unwrap();
        assert_eq!(account.client().service_origin(), origin);
        account.clear_service_switch_error().unwrap();
        updates
            .wait_for(|state| state.service_switch_error.is_none())
            .await
            .unwrap();
        assert!(account.snapshot().pending.is_none());
    };
    tokio::time::timeout(
        Duration::from_secs(2),
        Box::pin(async {
            tokio::join!(owner, projection, exercise);
        }),
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn switching_service_clears_the_notice_and_discards_late_refreshes() {
    let h = TestHarness::new();
    let original = h.client.service_origin();
    let notice = LinkedAccountNotice {
        server: original.host().to_owned(),
        account_name: None,
    };
    h.client
        .set_linked_notice(&original, Some(notice.clone()))
        .await;
    let target = ServiceOrigin::parse("https://other.sigo.test").unwrap();
    let service = Arc::new(FakeService::new(Arc::clone(&h.clock), target.as_str()));
    let switched = h
        .client
        .switch_service_origin(target, service, false, || Ok(()))
        .await
        .unwrap();
    assert!(switched.linked_notice.is_none());

    let late = h.client.set_linked_notice(&original, Some(notice)).await;
    assert!(late.linked_notice.is_none());
    assert!(h.client.view_model().linked_notice.is_none());
}

#[tokio::test]
async fn signed_out_startup_and_cli_linked_notice_lifecycle() {
    let h = TestHarness::new();
    let initial = h.client.view_model();
    assert_eq!(initial.phase, AccountPhase::SignedOut);
    assert!(initial.account.is_none());
    assert!(h.keychain.load_session(TEST_ORIGIN).unwrap().is_none());

    // CLI-linked notice appears while signed out and clears once Desktop signs in (DP-046).
    let with_notice = h
        .client
        .set_linked_notice(
            &h.client.service_origin(),
            Some(LinkedAccountNotice {
                server: "api.sigo.test".into(),
                account_name: Some("Ada Lovelace".into()),
            }),
        )
        .await;
    assert_eq!(with_notice.phase, AccountPhase::SignedOut);
    assert_eq!(
        with_notice
            .linked_notice
            .as_ref()
            .and_then(|n| n.account_name.as_deref()),
        Some("Ada Lovelace")
    );

    h.restore_existing_session().await;
    let signed_in = h.client.view_model();
    assert_eq!(signed_in.phase, AccountPhase::SignedIn);
    assert!(signed_in.linked_notice.is_none());
    assert_eq!(
        signed_in.account.as_ref().map(|a| a.name.as_str()),
        Some("Ada Lovelace")
    );
    // Secret bearer must never appear in the serialized view model.
    let serialized = serde_json::to_string(&signed_in).unwrap();
    assert!(!serialized.contains(TEST_BEARER));
}

#[tokio::test]
async fn a_confirmed_session_from_an_older_desktop_is_restored_and_wiped_on_sign_out() {
    let h = TestHarness::new();
    let key = desktop_keychain_account_key(TEST_ORIGIN);
    let record = serde_json::json!({
        "serviceOrigin": TEST_ORIGIN,
        "bearer": TEST_BEARER,
        "account": {
            "id": "acc-ada",
            "name": "Ada Lovelace",
            "email": "ada@sigo.test"
        }
    });
    h.backend
        .set(DESKTOP_KEYCHAIN_SERVICE, &key, &record.to_string())
        .unwrap();
    let client = h.restart();
    assert_eq!(client.view_model().phase, AccountPhase::SignedIn);
    // The normal sign-out path clears both items even when the new Keychain item exists.
    h.keychain
        .save_session(&h.keychain.load_session(TEST_ORIGIN).unwrap().unwrap())
        .unwrap();
    client.sign_out("test").await.unwrap();
    assert!(
        h.backend
            .get(DESKTOP_KEYCHAIN_SERVICE, &key)
            .unwrap()
            .is_none()
    );
    assert!(h.keychain.load_session(TEST_ORIGIN).unwrap().is_none());
}

#[tokio::test]
async fn existing_desktop_session_remains_usable_after_restart() {
    let h = TestHarness::new();
    h.restore_existing_session().await;
    let stored = h.keychain.load_session(TEST_ORIGIN).unwrap().unwrap();
    assert_eq!(stored.bearer.expose_secret(), TEST_BEARER);
    assert_eq!(stored.account.id.as_str(), "acc-ada");

    // Reconstructing AccountClient against the same Keychain restores SignedIn immediately.
    let restarted = AccountClient::new(AccountClientPorts {
        service_origin: ServiceOrigin::parse(TEST_ORIGIN).unwrap(),
        official: false,
        keychain: Arc::<PlatformKeychainPort<InterruptibleKeychain>>::clone(&h.keychain),
        service: Arc::<FakeService>::clone(&h.service),
        browser: Arc::<FakeBrowser>::clone(&h.browser),
        confirmation: Arc::<FakeConfirmation>::clone(&h.confirmation),
        sign_out_listener: Arc::<FakeSignOutListener>::clone(&h.sign_out_listener),
        clock: Arc::<FakeClock>::clone(&h.clock),
        computer_name: None,
    });
    assert_eq!(restarted.view_model().phase, AccountPhase::SignedIn);
    assert_eq!(
        restarted
            .verify_session()
            .await
            .unwrap()
            .unwrap()
            .id
            .as_str(),
        "acc-ada"
    );
    assert_eq!(
        restarted.view_model().account.as_ref().unwrap().email,
        "ada@sigo.test"
    );
}

#[tokio::test]
async fn a_late_token_cannot_restore_a_signed_out_session() {
    let h = TestHarness::new();
    h.restore_existing_session().await;
    let (resume, pause) = tokio::sync::oneshot::channel();
    *h.service.pause_mint.lock().unwrap() = Some(pause);
    let (token, ()) = tokio::join!(
        biased;
        h.client.account_jwt(true),
        async {
            h.client.sign_out("user").await.unwrap();
            resume.send(()).unwrap();
        }
    );
    assert!(token.is_err());
    assert_eq!(h.client.view_model().phase, AccountPhase::SignedOut);
}

#[tokio::test]
async fn a_late_unauthorized_reply_cannot_erase_the_next_session() {
    let h = TestHarness::new();
    h.restore_existing_session().await;
    *h.service.bearer_revoked.lock().unwrap() = true;
    let (resume, pause) = tokio::sync::oneshot::channel();
    *h.service.pause_mint.lock().unwrap() = Some(pause);
    let (token, ()) = tokio::join!(
        biased;
        h.client.account_jwt(true),
        async {
            h.client.sign_out("user").await.unwrap();
            *h.service.bearer_revoked.lock().unwrap() = false;
            h.restore_existing_session().await;
            resume.send(()).unwrap();
        }
    );
    assert!(token.is_err());
    assert_eq!(h.client.view_model().phase, AccountPhase::SignedIn);
    assert!(h.keychain.load_session(TEST_ORIGIN).unwrap().is_some());
}

#[tokio::test]
async fn confirmation_cannot_authorize_a_different_session() {
    let h = TestHarness::new();
    h.restore_existing_session().await;
    let (resume, pause) = tokio::sync::oneshot::channel();
    *h.confirmation.pause.lock().unwrap() = Some(pause);
    let (decision, ()) = tokio::join!(
        biased;
        h.client.execute_sensitive_action(SensitiveAction::ApproveDeviceCode {
            user_code: "ab12-cd34".into(),
            approve: true,
        }),
        async {
            h.client.sign_out("user").await.unwrap();
            h.restore_existing_session().await;
            resume.send(()).unwrap();
        }
    );
    assert!(decision.is_err());
    assert!(
        !h.service
            .calls()
            .iter()
            .any(|call| call.starts_with("approve_device:"))
    );
}

#[tokio::test]
async fn account_jwt_validates_claims_caches_refreshes_before_expiry_and_handles_revoked_bearer() {
    let h = TestHarness::new();
    assert!(matches!(
        h.client.account_jwt(false).await,
        Err(AccountError::Unauthenticated)
    ));

    h.restore_existing_session().await;

    // First mint validates iss/aud/sub/exp and caches in memory.
    let jwt1 = h.client.account_jwt(false).await.unwrap();
    assert_eq!(jwt1.service_origin, TEST_ORIGIN);
    assert_eq!(jwt1.account_id.as_str(), "acc-ada");
    assert_eq!(jwt1.expires_at_ms, 1_700_000_000_000 + 900_000);
    assert_eq!(*h.service.minted_count.lock().unwrap(), 1);

    // Calling again before refresh lead window hits cache (no second HTTP call).
    h.clock.advance(Duration::from_millis(60_000));
    let jwt2 = h.client.account_jwt(false).await.unwrap();
    assert_eq!(jwt2.token.expose_secret(), jwt1.token.expose_secret());
    assert_eq!(*h.service.minted_count.lock().unwrap(), 1);

    // Advancing into the proactive refresh window (< 2m remaining) triggers automatic refresh.
    h.clock.advance(Duration::from_millis(
        (900_000 - 60_000 - ACCOUNT_JWT_REFRESH_LEAD_MS + 1_000) as u64,
    ));
    let jwt3 = h.client.account_jwt(false).await.unwrap();
    assert!(jwt3.expires_at_ms > jwt1.expires_at_ms);
    assert_eq!(*h.service.minted_count.lock().unwrap(), 2);

    // Audience mismatch fails closed with InvalidJwt.
    *h.service.bad_jwt_aud.lock().unwrap() = true;
    assert!(matches!(
        h.client.account_jwt(true).await,
        Err(AccountError::InvalidJwt(_))
    ));
    *h.service.bad_jwt_aud.lock().unwrap() = false;

    // Revoked bearer (401) wipes Keychain, clears state, and notifies sign-out listeners.
    *h.service.bearer_revoked.lock().unwrap() = true;
    assert!(matches!(
        h.client.account_jwt(true).await,
        Err(AccountError::SessionExpired)
    ));
    assert_eq!(h.client.view_model().phase, AccountPhase::SignedOut);
    assert!(h.keychain.load_session(TEST_ORIGIN).unwrap().is_none());
    let events = h.sign_out_listener.events.lock().unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].reason, "session_expired");
    assert_eq!(
        events[0]
            .account_id
            .as_ref()
            .map(sigo_types::id::AccountId::as_str),
        Some("acc-ada")
    );
}

#[tokio::test]
async fn sign_out_calls_service_wipes_keychain_and_notifies_listeners() {
    let h = TestHarness::new();
    h.restore_existing_session().await;
    let _ = h.client.account_jwt(false).await.unwrap();
    assert!(h.client.view_model().has_cached_account_jwt);

    h.client.sign_out("user_action").await.unwrap();
    assert_eq!(h.client.view_model().phase, AccountPhase::SignedOut);
    assert!(!h.client.view_model().has_cached_account_jwt);
    assert!(h.keychain.load_session(TEST_ORIGIN).unwrap().is_none());
    assert!(
        h.service
            .calls()
            .iter()
            .any(|c| c == &format!("sign_out:{TEST_BEARER}"))
    );
    let events = h.sign_out_listener.events.lock().unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].reason, "user_action");
}

/// Records what happens to this device's trust next to the Service calls.
struct FakeDeviceTrust {
    service: Arc<FakeService>,
}

impl DeviceTrustPort for FakeDeviceTrust {
    fn end_trust(&self) -> BoxFuture<'_, Vec<String>> {
        self.service.record("end_trust");
        Box::pin(async { vec!["Studio".to_owned()] })
    }

    fn forget_device(&self) -> BoxFuture<'_, ()> {
        self.service.record("forget_device");
        Box::pin(async {})
    }
}

#[tokio::test]
async fn sign_out_ends_device_trust_first_and_names_unreached_computers_until_dismissed() {
    let h = TestHarness::new();
    h.client.bind_device_trust(Arc::new(FakeDeviceTrust {
        service: Arc::clone(&h.service),
    }));
    h.restore_existing_session().await;
    h.service.calls.lock().unwrap().clear();

    h.client.sign_out("web_request").await.unwrap();
    assert_eq!(
        h.service.calls(),
        [
            "end_trust".to_owned(),
            format!("sign_out:{TEST_BEARER}"),
            "forget_device".to_owned(),
        ]
    );
    let view = h.client.view_model();
    assert_eq!(view.phase, AccountPhase::SignedOut);
    assert_eq!(view.unreached_computers, ["Studio"]);
    let dismissed = h.client.dismiss_unreached_computers().await;
    assert_eq!(dismissed.unreached_computers, Vec::<String>::new());
}

#[tokio::test]
async fn an_expired_session_keeps_the_device_key() {
    let h = TestHarness::new();
    h.client.bind_device_trust(Arc::new(FakeDeviceTrust {
        service: Arc::clone(&h.service),
    }));
    h.restore_existing_session().await;
    h.service.calls.lock().unwrap().clear();
    *h.service.bearer_revoked.lock().unwrap() = true;

    assert!(matches!(
        h.client.account_jwt(true).await,
        Err(AccountError::SessionExpired)
    ));
    assert_eq!(h.client.view_model().phase, AccountPhase::SignedOut);
    let calls = h.service.calls();
    assert!(
        !calls
            .iter()
            .any(|c| c == "end_trust" || c == "forget_device")
    );
}

#[tokio::test]
async fn sensitive_actions_require_confirmation_and_cancel_makes_zero_service_calls() {
    let h = TestHarness::new();
    h.restore_existing_session().await;
    h.service.calls.lock().unwrap().clear();

    // Cancel confirmation -> ActionCancelled, prompt describes action & target, ZERO Service calls.
    h.confirmation.set(ConfirmationDecision::Cancelled);
    let err = h
        .client
        .execute_sensitive_action(SensitiveAction::CreatePersonalAccessToken {
            name: "CI runner".into(),
            expires_in_days: Some(90),
        })
        .await
        .unwrap_err();
    assert!(matches!(err, AccountError::ActionCancelled));
    assert!(
        h.service.calls().is_empty(),
        "cancelling confirmation must never call Service"
    );
    let prompt = h.confirmation.prompts().pop().unwrap();
    assert_eq!(prompt.title, "Create personal access token");
    assert!(prompt.message.contains("CI runner"));
    assert!(prompt.message.contains("Ada Lovelace"));
    assert!(!prompt.destructive);

    // Confirm -> calls Service with Keychain bearer and returns created token.
    h.confirmation.set(ConfirmationDecision::Confirmed);
    let created = h
        .client
        .execute_sensitive_action(SensitiveAction::CreatePersonalAccessToken {
            name: "CI runner".into(),
            expires_in_days: Some(90),
        })
        .await
        .unwrap();
    assert!(matches!(
        created,
        SensitiveActionResult::CreatedPersonalAccessToken(ref pat) if pat.name == "CI runner"
    ));
    assert_eq!(h.service.calls(), vec!["create_pat:CI runner"]);

    // Approve device code + Add phone issue/cancel.
    let approved = h
        .client
        .execute_sensitive_action(SensitiveAction::ApproveDeviceCode {
            user_code: "ab12-cd34".into(),
            approve: true,
        })
        .await
        .unwrap();
    assert!(matches!(
        approved,
        SensitiveActionResult::DeviceCodeDecided {
            ref user_code,
            approved: true
        } if user_code == "AB12CD34"
    ));

    let issued = h
        .client
        .execute_sensitive_action(SensitiveAction::IssueAddDeviceLogin {
            cancel: false,
            token: None,
        })
        .await
        .unwrap();
    let issued_token = match issued {
        SensitiveActionResult::AddDeviceLoginIssued(v) => v.token.expose_secret().to_owned(),
        other => panic!("unexpected result: {other:?}"),
    };
    let cancelled_add = h
        .client
        .execute_sensitive_action(SensitiveAction::IssueAddDeviceLogin {
            cancel: true,
            token: Some(issued_token),
        })
        .await
        .unwrap();
    assert!(matches!(
        cancelled_add,
        SensitiveActionResult::AddDeviceLoginCancelled
    ));

    // Link environment with proof request.
    let linked = h
        .client
        .execute_sensitive_action(SensitiveAction::LinkEnvironment {
            environment_id: "env-1".parse().unwrap(),
            name: "Studio MacBook".into(),
            proof_request: Some(Box::new(EnvironmentLinkRequest {
                environment_id: "env-1".parse().unwrap(),
                public_key: "pk".into(),
                name: "Studio MacBook".into(),
                proof: "sig".into(),
                origin: ReportedEnvironmentOrigin::Installed {
                    host_key: "key".into(),
                },
                channel_key_certificate: None,
                replaces: None,
            })),
        })
        .await
        .unwrap();
    assert!(matches!(
        linked,
        SensitiveActionResult::EnvironmentLinked {
            ref environment_id,
            ..
        } if environment_id.as_str() == "env-1"
    ));

    // DeleteAccount shows destructive prompt and wipes Keychain on completion.
    let deleted = h
        .client
        .execute_sensitive_action(SensitiveAction::DeleteAccount)
        .await
        .unwrap();
    assert!(matches!(
        deleted,
        SensitiveActionResult::AccountDeletion(DeleteUserOutcome::Deleted)
    ));
    assert!(h.confirmation.prompts().last().unwrap().destructive);
    assert_eq!(h.client.view_model().phase, AccountPhase::SignedOut);
    assert!(h.keychain.load_session(TEST_ORIGIN).unwrap().is_none());
}

#[tokio::test]
async fn desktop_bridge_protobuf_handles_token_sign_out_and_sensitive_actions() {
    let h = TestHarness::new();

    // 1. Signed-out RequestAccountToken -> SignedOut.
    let req_bytes = WebToNative {
        request_id: "req-1".into(),
        payload: Some(web_to_native::Payload::RequestAccountToken(
            RequestAccountToken {
                service_origin: TEST_ORIGIN.into(),
                force_refresh: false,
            },
        )),
    }
    .encode_to_vec();
    let reply_bytes = h
        .client
        .handle_desktop_bridge_frame(&req_bytes, |_| unreachable!("unexpected sign-in"))
        .await
        .unwrap();
    let reply = NativeToWeb::decode(reply_bytes.as_slice()).unwrap();
    assert_eq!(reply.request_id, "req-1");
    match reply.payload {
        Some(native_to_web::Payload::AccountToken(tok)) => {
            assert_eq!(tok.status, AccountTokenStatus::SignedOut as i32);
            assert_eq!(tok.token, "");
        }
        other => panic!("unexpected reply: {other:?}"),
    }

    h.restore_existing_session().await;
    let reply_bytes = h
        .client
        .handle_desktop_bridge_frame(&req_bytes, |_| unreachable!("unexpected sign-in"))
        .await
        .unwrap();
    let reply = NativeToWeb::decode(reply_bytes.as_slice()).unwrap();
    match reply.payload {
        Some(native_to_web::Payload::AccountToken(tok)) => {
            assert_eq!(tok.status, AccountTokenStatus::Authenticated as i32);
            assert_eq!(tok.account_id, "acc-ada");
            assert_eq!(tok.token.split('.').count(), 3);
        }
        other => panic!("unexpected reply: {other:?}"),
    }

    // Sensitive PAT creation: cancel returns CANCELLED with zero Service calls; confirm returns PAT.
    let pat_req = WebToNative {
        request_id: "req-pat".into(),
        payload: Some(web_to_native::Payload::SensitiveAccountAction(
            SensitiveAccountActionRequest {
                service_origin: TEST_ORIGIN.into(),
                action: Some(
                    sensitive_account_action_request::Action::CreatePersonalAccessToken(
                        CreatePersonalAccessTokenIntent {
                            name: "Bridge PAT".into(),
                            expires_in_days: Some(30),
                        },
                    ),
                ),
            },
        )),
    }
    .encode_to_vec();

    h.confirmation.set(ConfirmationDecision::Cancelled);
    let cancelled_reply = NativeToWeb::decode(
        h.client
            .handle_desktop_bridge_frame(&pat_req, |_| unreachable!("unexpected sign-in"))
            .await
            .unwrap()
            .as_slice(),
    )
    .unwrap();
    match cancelled_reply.payload {
        Some(native_to_web::Payload::SensitiveAccountAction(resp)) => match resp.outcome {
            Some(sensitive_account_action_response::Outcome::Error(err)) => {
                assert_eq!(err.code, SensitiveActionErrorCode::Cancelled as i32);
            }
            other => panic!("unexpected outcome: {other:?}"),
        },
        other => panic!("unexpected reply: {other:?}"),
    }

    h.confirmation.set(ConfirmationDecision::Confirmed);
    let ok_reply = NativeToWeb::decode(
        h.client
            .handle_desktop_bridge_frame(&pat_req, |_| unreachable!("unexpected sign-in"))
            .await
            .unwrap()
            .as_slice(),
    )
    .unwrap();
    match ok_reply.payload {
        Some(native_to_web::Payload::SensitiveAccountAction(resp)) => match resp.outcome {
            Some(sensitive_account_action_response::Outcome::CreatedPersonalAccessToken(pat)) => {
                assert_eq!(pat.name, "Bridge PAT");
                assert!(pat.token.starts_with("sigo_pat_"));
            }
            other => panic!("unexpected outcome: {other:?}"),
        },
        other => panic!("unexpected reply: {other:?}"),
    }

    // 4. ApproveDeviceCode & IssueAddDeviceLogin & DeleteAccount over bridge.
    let dev_req = WebToNative {
        request_id: "req-dev".into(),
        payload: Some(web_to_native::Payload::SensitiveAccountAction(
            SensitiveAccountActionRequest {
                service_origin: TEST_ORIGIN.into(),
                action: Some(sensitive_account_action_request::Action::ApproveDeviceCode(
                    ApproveDeviceCodeIntent {
                        user_code: "ABCD-EFGH".into(),
                        approve: true,
                    },
                )),
            },
        )),
    }
    .encode_to_vec();
    let dev_reply = NativeToWeb::decode(
        h.client
            .handle_desktop_bridge_frame(&dev_req, |_| unreachable!("unexpected sign-in"))
            .await
            .unwrap()
            .as_slice(),
    )
    .unwrap();
    assert!(matches!(
        dev_reply.payload,
        Some(native_to_web::Payload::SensitiveAccountAction(resp))
            if matches!(resp.outcome, Some(sensitive_account_action_response::Outcome::Completed(_)))
    ));

    let add_req = WebToNative {
        request_id: "req-add".into(),
        payload: Some(web_to_native::Payload::SensitiveAccountAction(
            SensitiveAccountActionRequest {
                service_origin: TEST_ORIGIN.into(),
                action: Some(
                    sensitive_account_action_request::Action::IssueAddDeviceLogin(
                        IssueAddDeviceLoginIntent {
                            cancel: false,
                            token: String::new(),
                        },
                    ),
                ),
            },
        )),
    }
    .encode_to_vec();
    let add_reply = NativeToWeb::decode(
        h.client
            .handle_desktop_bridge_frame(&add_req, |_| unreachable!("unexpected sign-in"))
            .await
            .unwrap()
            .as_slice(),
    )
    .unwrap();
    assert!(matches!(
        add_reply.payload,
        Some(native_to_web::Payload::SensitiveAccountAction(resp))
            if matches!(resp.outcome, Some(sensitive_account_action_response::Outcome::Completed(_)))
    ));

    // 5. Origin mismatch is rejected cleanly.
    let wrong_origin = WebToNative {
        request_id: "req-bad-origin".into(),
        payload: Some(web_to_native::Payload::SensitiveAccountAction(
            SensitiveAccountActionRequest {
                service_origin: "https://evil.example".into(),
                action: Some(sensitive_account_action_request::Action::DeleteAccount(
                    DeleteAccountIntent {},
                )),
            },
        )),
    }
    .encode_to_vec();
    let bad_reply = NativeToWeb::decode(
        h.client
            .handle_desktop_bridge_frame(&wrong_origin, |_| unreachable!("unexpected sign-in"))
            .await
            .unwrap()
            .as_slice(),
    )
    .unwrap();
    assert!(matches!(
        bad_reply.payload,
        Some(native_to_web::Payload::Error(err)) if err.code == "origin_mismatch"
    ));

    // 6. RequestSignOut clears session and returns SessionCleared.
    let sign_out_req = WebToNative {
        request_id: "req-out".into(),
        payload: Some(web_to_native::Payload::RequestSignOut(RequestSignOut {
            service_origin: TEST_ORIGIN.into(),
        })),
    }
    .encode_to_vec();
    let out_reply = NativeToWeb::decode(
        h.client
            .handle_desktop_bridge_frame(&sign_out_req, |_| unreachable!("unexpected sign-in"))
            .await
            .unwrap()
            .as_slice(),
    )
    .unwrap();
    assert!(matches!(
        out_reply.payload,
        Some(native_to_web::Payload::SessionCleared(c)) if c.service_origin == TEST_ORIGIN
    ));
    assert_eq!(h.client.view_model().phase, AccountPhase::SignedOut);
}

struct DesktopService {
    listener: tokio::net::TcpListener,
    origin: String,
}

impl DesktopService {
    async fn new() -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        Self { listener, origin }
    }

    async fn next_request(&self, suffix: &str) -> tokio::net::TcpStream {
        self.request("POST", suffix).await
    }

    async fn request(&self, method: &str, suffix: &str) -> tokio::net::TcpStream {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};

        tokio::time::timeout(Duration::from_secs(5), async {
            let (socket, _) = self.listener.accept().await.unwrap();
            let mut reader = BufReader::new(socket);
            let mut line = String::new();
            reader.read_line(&mut line).await.unwrap();
            assert_eq!(line.trim(), format!("{method} {suffix} HTTP/1.1"));
            let mut length = 0;
            loop {
                line.clear();
                reader.read_line(&mut line).await.unwrap();
                if line.trim().is_empty() {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).await.unwrap();
            reader.into_inner()
        })
        .await
        .expect("expected Desktop HTTP request")
    }

    async fn start(&self, client: &AccountClient, reference: &str, expires_at: i64) -> String {
        let begin = client.begin_desktop_sign_in_request();
        let serve = async {
            let socket = self.next_request("/v1/desktop/sign-in-requests").await;
            assert_eq!(client.view_model().phase, AccountPhase::SigningIn);
            self.send_start(socket, reference, expires_at).await
        };
        let (result, browser_url) = tokio::join!(begin, serve);
        assert_eq!(
            result
                .unwrap()
                .as_ref()
                .map(sigo_types::id::SignInRequestId::as_str),
            Some(reference)
        );
        browser_url
    }

    async fn send_start(
        &self,
        socket: tokio::net::TcpStream,
        reference: &str,
        expires_at: i64,
    ) -> String {
        let browser_url = format!(
            "{}/v1/desktop/sign-in-requests/{reference}/browser",
            self.origin
        );
        send_desktop_response(
            socket,
            "201 Created",
            serde_json::json!({
                "version": 1,
                "requestId": reference,
                "browserUrl": browser_url,
                "expiresAt": expires_at,
            }),
        )
        .await;
        browser_url
    }

    async fn action(&self, reference: &str, action: &str) -> tokio::net::TcpStream {
        self.next_request(&format!(
            "/v1/desktop/sign-in-requests/{reference}/{action}"
        ))
        .await
    }
}

async fn send_desktop_response(
    mut socket: tokio::net::TcpStream,
    status: &str,
    response: serde_json::Value,
) {
    use tokio::io::AsyncWriteExt;

    let body = response.to_string();
    socket
        .write_all(
            format!(
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len(),
            )
            .as_bytes(),
        )
        .await
        .unwrap();
}

fn claimed_desktop_session() -> serde_json::Value {
    serde_json::json!({
        "state": "claimed",
        "bearer": "b".repeat(43),
        "account": { "id": "acc-ada", "name": "Ada Lovelace", "email": "ada@sigo.test" },
    })
}

async fn wait_for_failure(client: &AccountClient, failure: SignInFailure) {
    tokio::time::timeout(
        Duration::from_secs(3),
        client
            .subscribe()
            .wait_for(|view| view.failure.as_ref() == Some(&failure)),
    )
    .await
    .unwrap()
    .unwrap();
}

#[tokio::test]
async fn restart_before_approval_reopens_the_same_desktop_request() {
    let service = DesktopService::new().await;
    let h = TestHarness::with_origin(&service.origin);
    h.browser.unavailable.store(true, Ordering::Relaxed);
    let reference = "a".repeat(43);
    let request = WebToNative {
        request_id: "begin".into(),
        payload: Some(web_to_native::Payload::RequestNativeSignIn(
            RequestNativeSignIn {
                service_origin: service.origin.clone(),
                reason: "needs_auth".into(),
            },
        )),
    }
    .encode_to_vec();
    let mut started = None;
    let begin = h
        .client
        .handle_desktop_bridge_frame(&request, |id| started = Some(id));
    let serve = async {
        let socket = service.next_request("/v1/desktop/sign-in-requests").await;
        service
            .send_start(socket, &reference, h.clock.now().0 + 300_000)
            .await
    };
    let (reply, browser_url) = tokio::join!(begin, serve);
    assert_eq!(
        NativeToWeb::decode(reply.unwrap().as_slice())
            .unwrap()
            .request_id,
        "begin"
    );
    assert_eq!(
        started
            .as_ref()
            .map(sigo_types::id::SignInRequestId::as_str),
        Some(reference.as_str())
    );
    assert_eq!(
        h.client.view_model().failure,
        Some(SignInFailure::BrowserUnavailable)
    );
    h.browser.unavailable.store(false, Ordering::Relaxed);

    let restarted = h.restart();
    assert_eq!(
        restarted
            .pending_desktop_sign_in()
            .await
            .as_ref()
            .map(sigo_types::id::SignInRequestId::as_str),
        Some(reference.as_str())
    );
    assert_eq!(restarted.view_model().phase, AccountPhase::SigningIn);
    restarted.open_browser_again().await.unwrap();
    assert_eq!(*h.browser.urls.lock().unwrap(), [browser_url]);
}

#[tokio::test]
async fn offline_and_keychain_write_interruption_resume_through_a_lost_confirmation_response() {
    let service = DesktopService::new().await;
    let h = TestHarness::with_origin(&service.origin);
    let reference = "a".repeat(43);
    service
        .start(&h.client, &reference, h.clock.now().0 + 300_000)
        .await;
    h.deny_writes.store(true, Ordering::Relaxed);
    let client = Arc::new(h.restart());
    let poll = {
        let client = Arc::<AccountClient>::clone(&client);
        let reference = reference.clone();
        tokio::spawn(async move {
            client
                .complete_desktop_sign_in_request(&reference.parse().unwrap())
                .await;
        })
    };
    drop(service.action(&reference, "claim").await);
    wait_for_failure(&client, SignInFailure::ServiceUnreachable).await;
    h.clock.advance(Duration::from_secs(10));
    send_desktop_response(
        service.action(&reference, "claim").await,
        "200 OK",
        claimed_desktop_session(),
    )
    .await;
    wait_for_failure(&client, SignInFailure::KeychainDenied).await;
    assert!(client.session_bearer().await.is_err());

    h.deny_writes.store(false, Ordering::Relaxed);
    send_desktop_response(
        service.action(&reference, "claim").await,
        "200 OK",
        claimed_desktop_session(),
    )
    .await;
    let pending_confirmation = service.action(&reference, "confirm").await;
    assert!(
        h.backend
            .get(
                DESKTOP_KEYCHAIN_SERVICE,
                &desktop_keychain_account_key(&service.origin)
            )
            .unwrap()
            .is_none()
    );
    drop(pending_confirmation);
    poll.abort();
    assert!(poll.await.unwrap_err().is_cancelled());

    let restarted = h.restart();
    assert_eq!(restarted.view_model().phase, AccountPhase::SigningIn);
    assert!(restarted.session_bearer().await.is_err());
    h.deny_writes.store(true, Ordering::Relaxed);
    let serve = async {
        send_desktop_response(
            service.action(&reference, "confirm").await,
            "200 OK",
            serde_json::json!({
                "state": "complete",
            }),
        )
        .await;
    };
    let request_id = reference.parse().unwrap();
    tokio::join!(
        restarted.complete_desktop_sign_in_request(&request_id),
        serve
    );
    assert_eq!(restarted.view_model().phase, AccountPhase::SignedIn);
    assert_eq!(
        restarted.session_bearer().await.unwrap().expose_secret(),
        "b".repeat(43)
    );
    // The second Keychain write is optional even after the Service has pruned the request.
    let restored = h.restart();
    assert_eq!(restored.view_model().phase, AccountPhase::SigningIn);
    h.clock.advance(Duration::from_secs(4_000));
    let serve = async {
        send_desktop_response(
            service.request("GET", "/api/auth/get-session").await,
            "200 OK",
            serde_json::json!({
                "user": {"id": "account-1", "name": "Ada Lovelace", "email": "ada@example.test"},
                "session": {"expiresAt": h.clock.now().0 + 604_800_000},
            }),
        )
        .await;
    };
    tokio::join!(
        restored.complete_desktop_sign_in_request(&request_id),
        serve
    );
    assert_eq!(restored.view_model().phase, AccountPhase::SignedIn);
    assert_eq!(
        restored.session_bearer().await.unwrap().expose_secret(),
        "b".repeat(43)
    );
}

#[tokio::test]
async fn service_switch_retires_an_in_flight_attempt_before_its_confirmation_returns() {
    let original = DesktopService::new().await;
    let replacement = DesktopService::new().await;
    let h = TestHarness::with_origin(&original.origin);
    let reference = "a".repeat(43);
    original
        .start(&h.client, &reference, h.clock.now().0 + 300_000)
        .await;
    let client = Arc::new(h.restart());
    let poll = {
        let client = Arc::<AccountClient>::clone(&client);
        let reference = reference.clone();
        tokio::spawn(async move {
            client
                .complete_desktop_sign_in_request(&reference.parse().unwrap())
                .await;
        })
    };
    send_desktop_response(
        original.action(&reference, "claim").await,
        "200 OK",
        claimed_desktop_session(),
    )
    .await;
    let old_confirmation = original.action(&reference, "confirm").await;
    let switched = tokio::time::timeout(
        Duration::from_secs(1),
        client.switch_service_origin(
            ServiceOrigin::parse(&replacement.origin).unwrap(),
            Arc::new(FakeService::new(
                Arc::<FakeClock>::clone(&h.clock),
                &replacement.origin,
            )),
            false,
            || Ok(()),
        ),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(switched.phase, AccountPhase::SignedOut);
    drop(old_confirmation);
    tokio::time::timeout(Duration::from_secs(1), poll)
        .await
        .unwrap()
        .unwrap();
    let new_reference = "c".repeat(43);
    replacement
        .start(&client, &new_reference, h.clock.now().0 + 300_000)
        .await;

    // Relaunch with the old Service before remote cleanup. The retired session is never restored.
    let restarted = Arc::new(h.restart());
    assert_eq!(restarted.view_model().phase, AccountPhase::SignedOut);
    assert!(restarted.pending_desktop_sign_in().await.is_none());
    let cleanup = {
        let restarted = Arc::<AccountClient>::clone(&restarted);
        tokio::spawn(async move { restarted.reconcile_retired_desktop_sign_ins().await })
    };
    send_desktop_response(
        original.action(&reference, "cancel").await,
        "200 OK",
        serde_json::json!({
            "state": "complete",
        }),
    )
    .await;
    send_desktop_response(
        original.next_request("/api/auth/sign-out").await,
        "200 OK",
        serde_json::json!({
            "success": true,
        }),
    )
    .await;
    assert_eq!(
        client
            .pending_desktop_sign_in()
            .await
            .as_ref()
            .map(sigo_types::id::SignInRequestId::as_str),
        Some(new_reference.as_str())
    );
    assert!(client.session_bearer().await.is_err());
    cleanup.abort();
    assert!(cleanup.await.unwrap_err().is_cancelled());
}

#[tokio::test]
async fn waking_after_expiry_ends_the_old_request_and_leaves_sign_in_available() {
    let service = DesktopService::new().await;
    let h = TestHarness::with_origin(&service.origin);
    let reference = "a".repeat(43);
    service
        .start(&h.client, &reference, h.clock.now().0 + 300_000)
        .await;
    h.clock.advance(Duration::from_secs(301));
    h.client
        .complete_desktop_sign_in_request(&reference.parse().unwrap())
        .await;
    assert_eq!(h.client.view_model().phase, AccountPhase::Failed);
    assert_eq!(
        h.client.view_model().failure,
        Some(SignInFailure::RequestExpired)
    );
    assert!(h.restart().pending_desktop_sign_in().await.is_none());
    let new_reference = "c".repeat(43);
    service
        .start(&h.client, &new_reference, h.clock.now().0 + 300_000)
        .await;
    assert_eq!(h.client.view_model().phase, AccountPhase::SigningIn);
}

#[tokio::test]
async fn canceled_creation_cannot_open_its_browser_or_replace_the_next_request() {
    let service = DesktopService::new().await;
    let h = TestHarness::with_origin(&service.origin);
    let client = Arc::new(h.restart());
    let creating = {
        let client = Arc::<AccountClient>::clone(&client);
        tokio::spawn(async move { client.begin_desktop_sign_in_request().await.unwrap() })
    };
    let old_start = service.next_request("/v1/desktop/sign-in-requests").await;
    assert_eq!(client.view_model().phase, AccountPhase::SigningIn);
    assert_eq!(client.cancel_sign_in().await.phase, AccountPhase::SignedOut);
    let latest = "c".repeat(43);
    let latest_url = service
        .start(&client, &latest, h.clock.now().0 + 300_000)
        .await;
    let retired = "a".repeat(43);
    service
        .send_start(old_start, &retired, h.clock.now().0 + 300_000)
        .await;
    assert_eq!(creating.await.unwrap(), None);
    assert_eq!(*h.browser.urls.lock().unwrap(), [latest_url]);

    let restarted = Arc::new(h.restart());
    assert_eq!(
        restarted
            .pending_desktop_sign_in()
            .await
            .as_ref()
            .map(sigo_types::id::SignInRequestId::as_str),
        Some(latest.as_str())
    );
    let cleanup = tokio::spawn(async move { restarted.reconcile_retired_desktop_sign_ins().await });
    send_desktop_response(
        service.action(&retired, "cancel").await,
        "200 OK",
        serde_json::json!({
            "state": "canceled",
        }),
    )
    .await;
    cleanup.abort();
    assert!(cleanup.await.unwrap_err().is_cancelled());
}

#[tokio::test]
async fn service_switch_retires_durable_request_after_startup_keychain_read_failure() {
    let original = DesktopService::new().await;
    let replacement = DesktopService::new().await;
    let h = TestHarness::with_origin(&original.origin);
    let reference = "a".repeat(43);
    original
        .start(&h.client, &reference, h.clock.now().0 + 300_000)
        .await;
    h.deny_reads.store(true, Ordering::Relaxed);
    let client = h.restart();
    assert_eq!(
        client.view_model().failure,
        Some(SignInFailure::KeychainDenied)
    );

    let target = ServiceOrigin::parse(&replacement.origin).unwrap();
    let service = Arc::new(FakeService::new(
        Arc::<FakeClock>::clone(&h.clock),
        &replacement.origin,
    ));
    assert!(
        client
            .switch_service_origin(
                target.clone(),
                Arc::<FakeService>::clone(&service),
                false,
                || panic!("must read Keychain before persisting")
            )
            .await
            .is_err()
    );
    h.deny_reads.store(false, Ordering::Relaxed);
    client
        .switch_service_origin(target, service, false, || Ok(()))
        .await
        .unwrap();
    assert!(h.restart().pending_desktop_sign_in().await.is_none());
}

#[tokio::test]
async fn retry_after_startup_keychain_is_unlocked_reopens_the_same_request() {
    let service = DesktopService::new().await;
    let h = TestHarness::with_origin(&service.origin);
    let reference = "a".repeat(43);
    let url = service
        .start(&h.client, &reference, h.clock.now().0 + 300_000)
        .await;
    h.deny_reads.store(true, Ordering::Relaxed);
    let client = h.restart();
    assert!(client.begin_desktop_sign_in_request().await.is_err());
    h.deny_reads.store(false, Ordering::Relaxed);
    assert_eq!(
        client
            .begin_desktop_sign_in_request()
            .await
            .unwrap()
            .as_ref()
            .map(sigo_types::id::SignInRequestId::as_str),
        Some(reference.as_str())
    );
    assert_eq!(*h.browser.urls.lock().unwrap(), [url.clone(), url]);
}
