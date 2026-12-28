//! Connecting a Lark app, and what is left to do in its console (SIGO-1413).

use super::*;
use sigo_chat_apps::test_support::{APP_ID, APP_SECRET, FakeLark, NEW_APP_SECRET};
use sigo_protocol::chat_apps::v1::{
    CheckLarkSetupRequest, LarkAccount, LarkCredential, LarkRegion, LarkVersionState,
    chat_account::App,
};
use sigo_rpc::StatusCode;

pub(super) const PERMISSIONS: [&str; 11] = [
    "im:message.p2p_msg:readonly",
    "im:message.group_at_msg:readonly",
    "im:message.group_msg",
    "im:message:readonly",
    "im:message:send_as_bot",
    "im:message:update",
    "im:message.reactions:write_only",
    "im:resource",
    "im:chat:read",
    "im:chat.members:read",
    "im:chat.members:bot_access",
];
const EVENTS: [&str; 3] = [
    "im.message.receive_v1",
    "im.chat.member.bot.added_v1",
    "im.chat.member.bot.deleted_v1",
];

struct Setup {
    lark: FakeLark,
    dir: PathBuf,
    runtime: Runtime,
    bot: String,
}

fn start(dir: PathBuf, lark: &FakeLark) -> Runtime {
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    start_with(dir, lark, clock, None)
}

pub(super) fn start_with(
    dir: PathBuf,
    lark: &FakeLark,
    clock: Arc<FakeClock>,
    model: Option<Arc<dyn ModelAccessPort>>,
) -> Runtime {
    start_on(dir, lark, clock, model, "env-chat")
}

pub(super) fn start_on(
    dir: PathBuf,
    lark: &FakeLark,
    clock: Arc<FakeClock>,
    model: Option<Arc<dyn ModelAccessPort>>,
    environment: &str,
) -> Runtime {
    let mut lifecycle = RuntimeLifecycle::new();
    lifecycle.lark = Some(lark.client());
    lifecycle.clock = Some(clock);
    lifecycle.model = model;
    Runtime::start_with_environment(dir, lifecycle, environment)
}

impl Setup {
    async fn new() -> Self {
        let lark = FakeLark::start().await;
        let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
        let runtime = start(dir.clone(), &lark);
        let bot = runtime.create_bot().await;
        Self {
            lark,
            dir,
            runtime,
            bot,
        }
    }

    async fn connect(&self, app: &str, secret: &str) -> Result<ChatAccount, sigo_rpc::RpcError> {
        connect(&self.runtime, &self.bot, app, secret).await
    }

    async fn connected() -> (Self, ChatAccount) {
        let setup = Self::new().await;
        let account = setup.connect(APP_ID, APP_SECRET).await.unwrap();
        (setup, account)
    }

    async fn status(&self) -> ChatAccountStatus {
        self.runtime.account(&self.bot).await.status()
    }

    /// Asks until Lark was asked again, since checks are at least four seconds apart.
    async fn check(&self, account: &str, until: impl Fn(&ChatAccount) -> bool) -> ChatAccount {
        tokio::time::timeout(PATIENCE, async {
            loop {
                let checked = check(&self.runtime, account).await;
                if until(&checked) {
                    return checked;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("The setup never came this far")
    }

    async fn end(self) {
        self.runtime.stop().await;
        std::fs::remove_dir_all(self.dir).unwrap();
    }
}

pub(super) async fn connect(
    runtime: &Runtime,
    bot: &str,
    app: &str,
    secret: &str,
) -> Result<ChatAccount, sigo_rpc::RpcError> {
    let credential = Credential::Lark(LarkCredential {
        region: LarkRegion::Lark.into(),
        app_id: app.into(),
        app_secret: secret.into(),
    });
    let request = ConnectChatAccountRequest {
        bot_id: bot.into(),
        credential: Some(credential),
    };
    runtime
        .chats()
        .connect_chat_account(&request, RpcCallOptions::default())
        .await
        .map(|response| response.account.unwrap())
}

async fn check(runtime: &Runtime, account: &str) -> ChatAccount {
    runtime
        .chats()
        .check_lark_setup(
            &CheckLarkSetupRequest {
                account_id: account.into(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
        .account
        .unwrap()
}

fn lark(account: &ChatAccount) -> &LarkAccount {
    match account.app.as_ref().unwrap() {
        App::Lark(lark) => lark,
        App::Telegram(_) => panic!("not on Lark"),
    }
}

fn missing(account: &ChatAccount) -> Option<Vec<String>> {
    let permissions = lark(account).setup.clone()?.permissions?;
    Some(permissions.missing)
}

fn version(account: &ChatAccount) -> Option<(LarkVersionState, String, Vec<String>)> {
    let version = lark(account).setup.clone()?.version?;
    Some((version.state(), version.name, version.missing_events))
}

fn kind(error: &sigo_rpc::RpcError) -> StatusCode {
    match error {
        sigo_rpc::RpcError::Status { status, .. } => StatusCode::try_from(*status).unwrap(),
        other => panic!("no answer from the Runtime: {other}"),
    }
}

#[tokio::test]
async fn a_good_credential_is_connected_before_the_steps_in_the_console() {
    let (setup, account) = Setup::connected().await;
    assert!(setup.lark.connected().await);
    assert_eq!(setup.lark.connections().await, 1);
    assert_eq!(account.name, "Ada for Lark");
    assert_eq!(account.status(), ChatAccountStatus::SetupUnfinished);
    assert_eq!(lark(&account).app_id, APP_ID);
    assert_eq!(lark(&account).region(), LarkRegion::Lark);
    // The first call is the one that tells a wrong credential from a busy server.
    let calls = setup.lark.calls().await;
    let first = calls[0]["path"].as_str().unwrap();
    assert!(first.ends_with("/tenant_access_token/internal"), "{first}");

    // Nobody can speak to the Bot yet: what comes is confirmed and goes no further.
    setup
        .lark
        .push(
            "im.message.receive_v1",
            json!({"message": {"message_id": "om_1"}}),
        )
        .await;
    setup.lark.wait_until_confirmed().await;
    let items = setup.runtime.bot(&setup.bot).await.items;
    assert!(items.iter().all(|item| item.kind != "user_message"));
    setup.end().await;
}

#[tokio::test]
async fn a_refused_credential_an_unreachable_lark_and_an_app_that_is_off_are_told_apart() {
    let setup = Setup::new().await;
    for (app, secret) in [
        (APP_ID, NEW_APP_SECRET),
        ("cli_other", APP_SECRET),
        ("../app", APP_SECRET),
    ] {
        let refused = setup.connect(app, secret).await.unwrap_err();
        assert_eq!(kind(&refused), StatusCode::InvalidArgument, "{app}");
        assert!(!format!("{refused:?}").contains(secret));
    }
    setup.lark.set_reachable(false).await;
    let unreachable = setup.connect(APP_ID, APP_SECRET).await.unwrap_err();
    assert_eq!(kind(&unreachable), StatusCode::Unavailable);
    assert!(!format!("{unreachable:?}").contains(APP_SECRET));
    setup.lark.set_reachable(true).await;

    // The credential is good, and the long connection is not to be had.
    for answer in [
        json!({"code": 1, "msg": "system busy"}),
        json!({"code": 1_000_040_343, "msg": "internal error"}),
        json!({"code": 1_000_040_350, "msg": "exceed_conn_limit"}),
    ] {
        setup
            .lark
            .fail_next("/callback/ws/endpoint", 200, answer)
            .await;
        let busy = setup.connect(APP_ID, APP_SECRET).await.unwrap_err();
        assert_eq!(kind(&busy), StatusCode::Unavailable);
    }

    setup.lark.turn_off(true).await;
    let off = setup.connect(APP_ID, APP_SECRET).await.unwrap_err();
    assert_eq!(kind(&off), StatusCode::PermissionDenied);
    setup.lark.turn_off(false).await;

    let none = setup
        .runtime
        .chats()
        .list_chat_accounts(
            &ListChatAccountsRequest {
                bot_id: setup.bot.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(none.accounts, Vec::<ChatAccount>::new());
    setup.connect(APP_ID, APP_SECRET).await.unwrap();
    setup.end().await;
}

#[tokio::test]
async fn an_app_serves_one_bot() {
    let (setup, _) = Setup::connected().await;
    let other = setup.runtime.create_bot().await;
    let taken = connect(&setup.runtime, &other, APP_ID, APP_SECRET).await;
    assert_eq!(kind(&taken.unwrap_err()), StatusCode::AlreadyExists);
    setup.end().await;
}

#[tokio::test]
async fn only_what_lark_tells_is_ticked() {
    let (setup, account) = Setup::connected().await;
    let id = account.id.as_str();
    let app = &setup.lark;

    // The permissions can always be read, and the version cannot.
    let start = setup.check(id, |now| missing(now).is_some()).await;
    assert_eq!(missing(&start).unwrap(), PERMISSIONS);
    assert_eq!(version(&start), None);
    assert_eq!(start.status(), ChatAccountStatus::SetupUnfinished);

    // A wider permission will do, and the one for whole groups is not needed to go on.
    let mut granted: Vec<_> = PERMISSIONS
        .into_iter()
        .filter(|name| {
            !matches!(
                *name,
                "im:message.group_msg" | "im:chat:read" | "im:chat.members:read"
            )
        })
        .collect();
    granted.push("im:chat:readonly");
    app.grant(&granted).await;
    let ready = setup
        .check(id, |now| missing(now).is_some_and(|names| names.len() < 11))
        .await;
    assert_eq!(missing(&ready).unwrap(), ["im:message.group_msg"]);
    assert_eq!(ready.status(), ChatAccountStatus::NotPaired);

    // An organization that lets Sigo read the versions gets the rest.
    app.set_versions(Some(&[("1.0.0", 1, &EVENTS[..1])])).await;
    let incomplete = setup.check(id, |now| version(now).is_some()).await;
    assert_eq!(
        version(&incomplete).unwrap(),
        (
            LarkVersionState::Published,
            "1.0.0".to_owned(),
            vec![EVENTS[1].to_owned(), EVENTS[2].to_owned()]
        )
    );
    assert_eq!(incomplete.status(), ChatAccountStatus::SetupUnfinished);
    app.set_versions(Some(&[("1.1.0", 3, &EVENTS), ("1.0.0", 1, &EVENTS[..1])]))
        .await;
    let waiting = setup
        .check(id, |now| {
            now.status() == ChatAccountStatus::WaitingForApproval
        })
        .await;
    assert_eq!(version(&waiting).unwrap().1, "1.1.0");
    // The list says the same to whoever looks later.
    assert_eq!(setup.runtime.account(&setup.bot).await, waiting);

    app.set_versions(Some(&[("1.1.0", 1, &EVENTS), ("1.0.0", 1, &EVENTS[..1])]))
        .await;
    let published = setup
        .check(id, |now| now.status() == ChatAccountStatus::NotPaired)
        .await;
    assert_eq!(
        version(&published).unwrap(),
        (LarkVersionState::Published, "1.1.0".to_owned(), Vec::new())
    );
    setup.end().await;
}

#[tokio::test]
async fn a_check_that_fails_keeps_what_was_read_and_waits_as_long_as_lark_says() {
    let (setup, account) = Setup::connected().await;
    setup.lark.grant(&PERMISSIONS).await;
    let read = setup
        .check(&account.id, |now| {
            missing(now).is_some_and(|names| names.is_empty())
        })
        .await;
    setup
        .lark
        .limit_next("/open-apis/application/v6/scopes", 60)
        .await;
    let asked = |calls: Vec<Value>| {
        let scopes = |call: &&Value| call["path"].as_str().unwrap().ends_with("/scopes");
        calls.iter().filter(scopes).count()
    };
    let before = asked(setup.lark.calls().await);
    tokio::time::sleep(Duration::from_millis(4_100)).await;
    for _ in 0..3 {
        assert_eq!(check(&setup.runtime, &account.id).await, read);
    }
    assert_eq!(asked(setup.lark.calls().await), before + 1);
    setup.end().await;
}

#[tokio::test]
async fn the_connection_comes_back_and_what_was_not_confirmed_is_confirmed_then() {
    let (setup, _) = Setup::connected().await;
    let app = &setup.lark;
    let long = "\u{98de}\u{4e66} ".repeat(2_000);
    let first = app
        .push_in_parts("im.message.receive_v1", json!({"text": long}), 3)
        .await;
    app.wait_until_confirmed().await;
    assert_eq!(
        app.confirmations().await,
        [json!({"event": first, "code": 200, "data": null})]
    );

    // Nonsense harms neither the connection nor the next event.
    app.push_raw(vec![0x08, 0x80]).await;
    app.lose_confirmations(1).await;
    let second = app.push("im.message.receive_v1", json!({})).await;
    tokio::time::timeout(PATIENCE, async {
        while app.confirmations().await.len() < 2 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(app.connections().await, 1);

    app.disconnect().await;
    tokio::time::timeout(PATIENCE, async {
        while app.connections().await < 2 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    app.repeat_unconfirmed().await;
    app.wait_until_confirmed().await;
    let confirmed = app.confirmations().await;
    assert_eq!(confirmed[1]["event"], second);
    assert_eq!(confirmed[2]["event"], second);

    // Without a network it is Connecting, and goes on by itself.
    app.set_reachable(false).await;
    wait_status(&setup.runtime, &setup.bot, ChatAccountStatus::Connecting).await;
    assert!(!internal_idle(&setup.runtime).await);
    app.set_reachable(true).await;
    app.wait_connected(true).await;
    wait_status(
        &setup.runtime,
        &setup.bot,
        ChatAccountStatus::SetupUnfinished,
    )
    .await;
    setup.end().await;
}

#[tokio::test]
async fn a_connection_that_no_longer_answers_is_given_up() {
    let (setup, _) = Setup::connected().await;
    setup.lark.go_silent().await;
    tokio::time::timeout(PATIENCE, async {
        while setup.lark.connections().await < 2 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    setup.end().await;
}

#[tokio::test]
async fn an_event_is_confirmed_after_a_crash_on_either_side_of_its_confirmation() {
    for (boundary, repeats) in [(Boundary::Confirming, 1), (Boundary::Acknowledged, 0)] {
        let (setup, _) = Setup::connected().await;
        let reached = setup.lark.stop_at(boundary).await;
        setup.lark.push("im.message.receive_v1", json!({})).await;
        tokio::time::timeout(PATIENCE, reached)
            .await
            .unwrap()
            .unwrap();
        let Setup {
            lark, dir, runtime, ..
        } = setup;
        runtime.stop().await;
        let before = lark.confirmations().await.len();
        let runtime = start(dir.clone(), &lark);
        lark.wait_connected(true).await;
        lark.repeat_unconfirmed().await;
        lark.wait_until_confirmed().await;
        assert_eq!(lark.confirmations().await.len(), before + repeats);
        runtime.stop().await;
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[tokio::test]
async fn an_unpaired_account_keeps_the_runtime_until_it_is_removed() {
    let (setup, account) = Setup::connected().await;
    assert!(!internal_idle(&setup.runtime).await);
    let Setup {
        lark,
        dir,
        runtime,
        bot,
    } = setup;
    runtime.stop().await;
    let demand = |dir: &std::path::Path| {
        let state = sigo_protocol::runtime_state::read_runtime_state(dir);
        state.unwrap().unwrap().demand.unwrap().wake_now
    };
    assert!(demand(&dir));

    let runtime = start(dir.clone(), &lark);
    lark.wait_connected(true).await;
    assert_eq!(
        runtime.account(&bot).await.status(),
        ChatAccountStatus::SetupUnfinished
    );
    runtime
        .chats()
        .remove_chat_account(
            &RemoveChatAccountRequest {
                account_id: account.id,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    lark.wait_connected(false).await;
    wait_idle(&runtime).await;
    let connections = lark.connections().await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(lark.connections().await, connections);
    runtime.stop().await;
    assert!(!demand(&dir));
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_new_app_secret_takes_the_place_of_one_that_lark_no_longer_takes() {
    let (setup, account) = Setup::connected().await;
    setup.lark.reset_secret().await;
    wait_status(
        &setup.runtime,
        &setup.bot,
        ChatAccountStatus::CredentialRejected,
    )
    .await;
    wait_idle(&setup.runtime).await;
    assert!(setup.connect(APP_ID, APP_SECRET).await.is_err());
    assert_eq!(setup.status().await, ChatAccountStatus::CredentialRejected);
    let again = setup.connect(APP_ID, NEW_APP_SECRET).await.unwrap();
    assert_eq!(again.id, account.id);
    assert_eq!(setup.status().await, ChatAccountStatus::SetupUnfinished);
    setup.end().await;
}

#[tokio::test]
async fn an_app_that_is_turned_off_is_not_a_wrong_app_secret() {
    let (setup, _) = Setup::connected().await;
    setup.lark.turn_off(true).await;
    wait_status(&setup.runtime, &setup.bot, ChatAccountStatus::TurnedOff).await;
    assert!(!internal_idle(&setup.runtime).await);
    setup.end().await;
}

#[tokio::test]
async fn the_app_secret_is_sealed_on_this_computer_and_stays_there() {
    let (setup, account) = Setup::connected().await;
    assert!(!format!("{account:?}").contains(APP_SECRET));
    let bundle = setup.runtime.check_migration(&setup.bot).await;
    let bundle = carried::open_bundle(&bundle);
    assert_eq!(
        bundle["extensions"]["accounts"][0]["identity"]["id"],
        APP_ID
    );
    assert!(!bundle.to_string().contains(APP_SECRET));
    let Setup { dir, runtime, .. } = setup;
    runtime.stop().await;
    let mut files = 0;
    let mut open = vec![dir.clone()];
    while let Some(next) = open.pop() {
        for entry in std::fs::read_dir(next).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                open.push(path);
            } else if path.is_file() {
                files += 1;
                let bytes = std::fs::read(&path).unwrap();
                let secret = APP_SECRET.as_bytes();
                let found = bytes.windows(secret.len()).any(|part| part == secret);
                assert!(!found, "{}", path.display());
            }
        }
    }
    assert!(files > 1);
    std::fs::remove_dir_all(dir).unwrap();
}
