use std::sync::{Mutex, MutexGuard};

use serde_json::json;

use super::*;

/// What a fake macOS was asked to do. Reads are not recorded.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Call {
    Register,
    Unregister,
    RemoveLegacy,
    OpenSettings,
}

struct FakeState {
    status: LoginItemStatus,
    /// The status registering leaves, and whether macOS reports an error.
    register: (LoginItemStatus, Result<(), LoginItemError>),
    unregister: (LoginItemStatus, Result<(), LoginItemError>),
    legacy: Result<u32, LoginItemError>,
    calls: Vec<Call>,
}

#[derive(Clone)]
struct FakeMacos(Arc<Mutex<FakeState>>);

impl FakeMacos {
    fn new(status: LoginItemStatus) -> Self {
        Self(Arc::new(Mutex::new(FakeState {
            status,
            register: (LoginItemStatus::Enabled, Ok(())),
            unregister: (LoginItemStatus::NotRegistered, Ok(())),
            legacy: Ok(0),
            calls: Vec::new(),
        })))
    }

    fn state(&self) -> MutexGuard<'_, FakeState> {
        self.0.lock().unwrap()
    }

    fn calls(&self) -> Vec<Call> {
        self.state().calls.clone()
    }
}

impl LoginItemPort for FakeMacos {
    fn status(&self) -> LoginItemStatus {
        self.state().status
    }

    fn set(&self, enabled: bool) -> Result<(), LoginItemError> {
        let mut state = self.state();
        let (call, (status, result)) = if enabled {
            (Call::Register, state.register.clone())
        } else {
            (Call::Unregister, state.unregister.clone())
        };
        state.calls.push(call);
        state.status = status;
        result
    }

    fn open_system_settings(&self) {
        self.state().calls.push(Call::OpenSettings);
    }

    fn remove_legacy_item(&self) -> Result<u32, LoginItemError> {
        let mut state = self.state();
        state.calls.push(Call::RemoveLegacy);
        state.legacy.clone()
    }
}

struct TestDir(PathBuf);

impl TestDir {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-login-item-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn file(&self) -> PathBuf {
        self.0.join("desktop-login-item.json")
    }

    fn save(&self, record: &Value) {
        fs::write(self.file(), record.to_string()).unwrap();
    }

    fn saved(&self) -> Value {
        serde_json::from_str(&fs::read_to_string(self.file()).unwrap()).unwrap()
    }

    /// Starts Sigo on this directory: opens the store, then does what startup does.
    fn launch(&self, macos: &FakeMacos) -> LoginState {
        let mut store = self.open(macos, false);
        store.refresh();
        store.remove_legacy_item();
        store
    }

    fn open(&self, macos: &FakeMacos, started_hidden: bool) -> LoginState {
        LoginState::with_port(
            self.file(),
            Arc::new(macos.clone()),
            false,
            started_hidden,
            Arc::new(|_| {}),
        )
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn follows_account_until_manual_override_and_rejects_non_boolean() {
    let dir = TestDir::new();
    let macos = FakeMacos::new(LoginItemStatus::NotFound);
    let published = Arc::new(Mutex::new(Vec::new()));
    let changes = Arc::clone(&published);
    let mut store = LoginState::with_port(
        dir.file(),
        Arc::new(macos.clone()),
        false,
        false,
        Arc::new(move |open| changes.lock().unwrap().push(open)),
    );
    store.refresh();
    store.remove_legacy_item();

    assert!(!store.snapshot().open_at_login);
    assert!(store.on_account_signed_in().open_at_login);
    assert!(!store.on_account_signed_out().open_at_login);
    // Construction publishes the saved choice, then refresh publishes the OS status.
    assert_eq!(*published.lock().unwrap(), [false, false, true, false]);
    assert!(store.on_account_signed_in().open_at_login);

    // Manual disable sticks across sign-out and sign-in.
    assert!(!store.set_manual(false).open_at_login);
    assert!(!store.on_account_signed_out().open_at_login);
    assert!(!store.on_account_signed_in().open_at_login);

    // Manual enable sticks across sign-out.
    assert!(store.set_manual(true).open_at_login);
    assert!(store.on_account_signed_out().open_at_login);

    // Non-boolean rejected with stable error without leaking internals.
    let err = store.set_manual_json(&json!("yes")).unwrap_err();
    assert_eq!(err, INVALID_LOGIN_ITEM_ERROR);
    assert!(store.snapshot().open_at_login);

    // Persists across restart.
    let mut reloaded = dir.open(&macos, true);
    assert!(reloaded.snapshot().open_at_login);
    assert_eq!(reloaded.snapshot().policy, LoginItemPolicy::ManualOverride);
    let wire = serde_json::to_value(reloaded.snapshot()).unwrap();
    assert_eq!(wire.get("policy"), Some(&json!("manualOverride")));
    assert_eq!(wire.get("issue"), Some(&json!("none")));
    assert!(reloaded.snapshot().started_hidden);
    assert!(!reloaded.snapshot().window_open);
    assert!(reloaded.window(true).window_open);
}

#[test]
fn settings_shows_what_macos_says_and_never_registers_again() {
    use LoginItemIssue::{NeedsApproval, None};
    use LoginItemStatus::{Enabled, NotFound, NotRegistered, RequiresApproval};

    for policy in ["autoFollow", "manualOverride"] {
        for (saved, status, shown, issue) in [
            (true, Enabled, true, None),
            (true, RequiresApproval, false, NeedsApproval),
            (true, NotRegistered, false, None),
            (true, NotFound, false, None),
            (false, Enabled, true, None),
            (false, RequiresApproval, false, None),
            (false, NotRegistered, false, None),
            (false, NotFound, false, None),
        ] {
            let case = format!("{policy}, saved {saved}, macOS {status:?}");
            let dir = TestDir::new();
            dir.save(
                &json!({ "policy": policy, "openAtLogin": saved, "legacyItemPending": false }),
            );
            let before = dir.saved();
            let macos = FakeMacos::new(status);
            let mut store = dir.launch(&macos);
            // The account of a signed-in user is ready after launch; that is not a new sign-in.
            if saved {
                store.on_account_signed_in();
            }
            let snapshot = store.refresh();
            assert_eq!(snapshot.open_at_login, shown, "{case}");
            assert_eq!(snapshot.issue, issue, "{case}");
            assert_eq!(macos.calls(), [], "{case}");
            assert_eq!(dir.saved(), before, "{case}");
        }
    }
}

#[test]
fn turning_it_off_in_system_settings_shows_after_the_app_is_active_again() {
    let dir = TestDir::new();
    let macos = FakeMacos::new(LoginItemStatus::NotFound);
    let mut store = dir.launch(&macos);
    assert!(store.set_manual(true).open_at_login);

    macos.state().status = LoginItemStatus::RequiresApproval;
    let snapshot = store.refresh();
    assert!(!snapshot.open_at_login);
    assert_eq!(snapshot.issue, LoginItemIssue::NeedsApproval);
    store.port.open_system_settings();
    assert_eq!(macos.calls(), [Call::Register, Call::OpenSettings]);

    macos.state().status = LoginItemStatus::Enabled;
    let snapshot = store.refresh();
    assert!(snapshot.open_at_login);
    assert_eq!(snapshot.issue, LoginItemIssue::None);
}

#[test]
fn a_refused_change_shows_the_real_state_until_macos_agrees() {
    use LoginItemStatus::{Enabled, NotRegistered, RequiresApproval};
    let refusal = || {
        Err(LoginItemError::Refused(String::from(
            "Operation not permitted",
        )))
    };

    let dir = TestDir::new();
    let macos = FakeMacos::new(NotRegistered);
    macos.state().register = (NotRegistered, refusal());
    let mut store = dir.launch(&macos);
    let snapshot = store.set_manual(true);
    assert!(!snapshot.open_at_login);
    assert_eq!(snapshot.issue, LoginItemIssue::TurnOnFailed);
    // Looking again changes nothing; adding Sigo in System Settings does.
    assert_eq!(store.refresh().issue, LoginItemIssue::TurnOnFailed);
    macos.state().status = Enabled;
    let snapshot = store.refresh();
    assert!(snapshot.open_at_login);
    assert_eq!(snapshot.issue, LoginItemIssue::None);

    macos.state().unregister = (Enabled, refusal());
    let snapshot = store.set_manual(false);
    assert!(snapshot.open_at_login);
    assert_eq!(snapshot.issue, LoginItemIssue::TurnOffFailed);

    // `kSMErrorLaunchDeniedByUser`: an error, but the way out is approval.
    macos.state().register = (RequiresApproval, refusal());
    let snapshot = store.set_manual(true);
    assert!(!snapshot.open_at_login);
    assert_eq!(snapshot.issue, LoginItemIssue::NeedsApproval);
}

#[test]
fn an_old_login_item_moves_to_the_new_registration_once() {
    let dir = TestDir::new();
    dir.save(&json!({ "policy": "autoFollow", "openAtLogin": true }));
    let macos = FakeMacos::new(LoginItemStatus::NotFound);
    macos.state().legacy = Ok(1);

    let snapshot = dir.launch(&macos).snapshot();
    assert!(snapshot.open_at_login);
    assert_eq!(snapshot.policy, LoginItemPolicy::AutoFollow);
    assert_eq!(macos.calls(), [Call::RemoveLegacy, Call::Register]);

    // Later launches do not ask System Events again, also after turning it off and on.
    dir.launch(&macos).set_manual(false);
    dir.launch(&macos).set_manual(true);
    dir.launch(&macos);
    let calls = macos.calls();
    let removals = calls.iter().filter(|call| **call == Call::RemoveLegacy);
    assert_eq!(removals.count(), 1);
}

#[test]
fn an_old_login_item_the_user_already_removed_is_not_added_back() {
    let dir = TestDir::new();
    dir.save(&json!({ "policy": "manualOverride", "openAtLogin": true }));
    let macos = FakeMacos::new(LoginItemStatus::NotFound);
    assert!(!dir.launch(&macos).snapshot().open_at_login);
    dir.launch(&macos);
    assert_eq!(macos.calls(), [Call::RemoveLegacy]);
}

#[test]
fn users_without_an_old_login_item_never_reach_system_events() {
    for saved in [
        None,
        Some(json!({ "policy": "autoFollow", "openAtLogin": false })),
        Some(json!({ "policy": "manualOverride", "openAtLogin": false })),
    ] {
        let dir = TestDir::new();
        if let Some(saved) = &saved {
            dir.save(saved);
        }
        let macos = FakeMacos::new(LoginItemStatus::NotFound);
        dir.launch(&macos).set_manual(true);
        dir.launch(&macos);
        assert_eq!(macos.calls(), [Call::Register], "{saved:?}");
    }
}

#[test]
fn a_failed_removal_says_so_and_stays_pending_through_a_change_of_choice() {
    let dir = TestDir::new();
    dir.save(&json!({ "policy": "manualOverride", "openAtLogin": true }));
    let macos = FakeMacos::new(LoginItemStatus::NotFound);
    macos.state().legacy = Err(LoginItemError::Refused(String::from(
        "Not authorized to send Apple events",
    )));

    let mut store = dir.launch(&macos);
    assert_eq!(store.snapshot().issue, LoginItemIssue::LegacyItemKept);
    store.set_manual(false);

    macos.state().legacy = Ok(1);
    macos.state().calls.clear();
    let store = dir.launch(&macos);
    assert_eq!(store.snapshot().issue, LoginItemIssue::None);
    assert!(!store.snapshot().open_at_login);
    assert_eq!(macos.calls(), [Call::RemoveLegacy]);
    assert_eq!(dir.saved().get("legacyItemPending"), Some(&json!(false)));
}

#[test]
fn a_login_item_launch_or_a_launcher_starts_hidden() {
    let hidden = |env: Option<&str>, args: &[&str], login_item: bool| {
        starts_hidden(env, args.iter().map(ToString::to_string), || login_item)
    };
    assert!(hidden(None, &[], true));
    assert!(hidden(Some("1"), &[], false));
    assert!(hidden(None, &["--hidden"], false));
    assert!(!hidden(None, &[], false));
    assert!(!hidden(Some("0"), &["--other"], false));
}
