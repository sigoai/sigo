//! What Lark missed while the computer was away, and what the owner sees when an account cannot go
//! on (SIGO-1418).

use super::lark_direct::{MESSAGE, OWNER, Paired, Setup, words};
use super::lark_topics::said;
use super::*;
use sigo_chat_apps::test_support::{
    APP_ID, APP_SECRET, FakeLark, NEW_APP_SECRET, direct_message, in_thread, listed, thread_of,
};
use sigo_protocol::bots::v1::BotSnapshotsServiceClient;

/// When the owner of these tests paired.
const PAIRED: i64 = 1_800_000_000_000;
const HOUR: i64 = 3_600_000;
const PAIRED_LINE: &str = "Paired. You can talk to me here.";

async fn until(what: &str, mut reached: impl AsyncFnMut() -> bool) {
    tokio::time::timeout(PATIENCE, async {
        while !reached().await {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("{what}"));
}

impl Paired {
    /// Until the owner's messages are exactly these.
    async fn has_heard(&self, messages: &[&str]) {
        until("the Bot did not get every message", async || {
            self.said_by_the_owner().await.len() >= messages.len()
        })
        .await;
        self.settled().await;
        assert_eq!(self.said_by_the_owner().await, messages);
    }

    async fn is(&self, status: ChatAccountStatus) {
        wait_status(&self.runtime, &self.bot, status).await;
    }

    async fn away(&self) {
        self.lark().set_reachable(false).await;
        self.is(ChatAccountStatus::Connecting).await;
    }
}

#[tokio::test]
async fn what_the_owner_wrote_in_the_last_day_is_answered_once_after_an_interruption() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    app.say("om_live", OWNER, "Before").await;
    app.wait_until_sent(2).await;
    paired.away().await;
    paired.setup.clock.advance(Duration::from_hours(30));

    let at = |hours: i64| PAIRED + hours * HOUR;
    app.keep(listed("om_early", OWNER, "Before pairing", at(-1)))
        .await;
    app.keep(listed("om_old", OWNER, "Too old", at(5))).await;
    app.keep(listed("om_1", OWNER, "One", at(10))).await;
    app.keep(json!({"message_id": "om_broken"})).await;
    let mut gone = listed("om_gone", OWNER, "This message was recalled", at(11));
    gone["deleted"] = json!(true);
    app.keep(gone).await;
    let mut other = listed("om_other", OWNER, "Not the owner", at(12));
    other["sender"]["id"] = json!("ou_other");
    app.keep(other).await;
    app.keep(listed("om_2", OWNER, "Two", at(20))).await;
    app.keep(listed("om_3", OWNER, "Three", at(29))).await;

    // Neither a limit nor a failure loses what is behind it.
    app.list_in_pages_of(2).await;
    app.limit_next_list(0, 1).await;
    app.fail_next_list(2, 500, json!({})).await;
    let expired = json!({"code": 230_001, "msg": "invalid page_token"});
    app.fail_next_list(4, 400, expired).await;
    app.set_reachable(true).await;
    paired.has_heard(&["Before", "One", "Two", "Three"]).await;

    // Lark repeats one of them, as an event with the time of the message.
    let mut again = direct_message("om_2", OWNER, "text", &json!({"text": "Two"}));
    again["message"]["create_time"] = json!(at(20).to_string());
    app.push(MESSAGE, again).await;
    app.wait_until_confirmed().await;
    // And the next interruption reads all of it once more.
    app.disconnect().await;
    app.wait_connected(true).await;
    app.keep(listed("om_4", OWNER, "Four", at(30))).await;
    app.disconnect().await;
    paired
        .has_heard(&["Before", "One", "Two", "Three", "Four"])
        .await;
    let sent = app.wait_until_sent(6).await;
    paired.settled().await;
    assert_eq!(words(&sent[..1]), [PAIRED_LINE]);
    assert!(
        sent[1..]
            .iter()
            .all(|sent| sent.words() == "Hello from Ada.")
    );
    assert!(sent.iter().all(|sent| sent.chat == "oc_ou_owner"));
    let seen = ["om_live", "om_1", "om_2", "om_3", "om_4"];
    let seen = seen.map(|message| (message.to_owned(), "OnIt".to_owned()));
    until("a message has no reaction", async || {
        app.reactions().await.len() >= seen.len()
    })
    .await;
    assert_eq!(app.reactions().await, seen);
    paired.end().await;
}

#[tokio::test]
async fn a_message_from_before_the_pairing_is_not_answered_when_its_event_is_late() {
    let paired = Setup::paired(None).await;
    let mut late = direct_message("om_early", OWNER, "text", &json!({"text": "Anybody?"}));
    late["message"]["create_time"] = json!((PAIRED - 1).to_string());
    paired.lark().push(MESSAGE, late).await;
    paired.lark().say("om_1", OWNER, "Hello").await;
    paired.has_heard(&["Hello"]).await;
    paired.end().await;
}

#[tokio::test]
async fn a_reply_in_a_thread_is_read_back_into_the_conversation_of_its_topic() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    paired.away().await;
    // Lark lists the chat without the replies in its threads, and each thread on its top message.
    let mut root = listed("om_root", OWNER, "Root", PAIRED);
    root["thread_id"] = json!(thread_of("om_root"));
    app.keep(root).await;
    let reply = listed("om_reply", OWNER, "Reply", PAIRED + 1);
    app.keep(in_thread(reply, "om_root")).await;
    let more = listed("om_more", OWNER, "More", PAIRED + 2);
    app.keep(in_thread(more, "om_root")).await;
    app.set_reachable(true).await;
    // The message at the top is one of the chat, also where the thread lists it once more.
    paired.has_heard(&["Root"]).await;

    until("the topic has no conversation", async || {
        paired.topics().await.len() == 1
    })
    .await;
    let topic = paired.topics().await.remove(0).id;
    until("a reply in the thread was not read", async || {
        paired.talk(&topic).await.contains(&said("owner", "More"))
    })
    .await;
    paired.settled().await;
    let by_owner = paired.talk(&topic).await.into_iter();
    let by_owner: Vec<_> = by_owner.filter(|(by, _)| by == "owner").collect();
    assert_eq!(by_owner, [said("owner", "Reply"), said("owner", "More")]);
    // The second reply can reach the Bot while it answers the first, which is then one answer.
    paired.answered(&topic, 1).await;
    let sent = app.wait_until_sent(3).await;
    assert_eq!((&sent[1].thread, &sent[1].answers), (&None, &None));
    assert_eq!(sent[2].thread.as_deref(), Some("om_root"));
    paired.end().await;
}

#[tokio::test]
async fn a_reply_in_a_thread_under_a_message_of_the_bot_is_read_back_into_its_conversation() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    app.say("om_1", OWNER, "Is it up?").await;
    let answer = app.wait_until_sent(2).await.remove(1).id;
    paired.knows_its_messages(1).await;
    paired.away().await;
    let reply = listed("om_2", OWNER, "Since when?", PAIRED + 1);
    app.keep(in_thread(reply, &answer)).await;
    app.set_reachable(true).await;
    // It goes where the message at the top came from, as its event would have.
    paired.has_heard(&["Is it up?", "Since when?"]).await;
    let sent = app.wait_until_sent(3).await;
    assert_eq!(sent[2].thread.as_deref(), Some(answer.as_str()));
    assert_eq!(sent[2].answers.as_deref(), Some("om_2"));
    assert_eq!(paired.topics().await.len(), 0);
    paired.end().await;
}

#[tokio::test]
async fn an_app_that_may_not_read_messages_goes_on_with_what_lark_sends() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    paired.away().await;
    app.keep(listed("om_1", OWNER, "Missed", PAIRED)).await;
    let denied = json!({"code": 99_991_672, "msg": "Access denied"});
    app.fail_next_list(0, 400, denied).await;
    app.set_reachable(true).await;
    app.wait_connected(true).await;
    app.say("om_2", OWNER, "Hello").await;
    paired.has_heard(&["Hello"]).await;
    paired.is(ChatAccountStatus::Connected).await;
    paired.end().await;
}

#[tokio::test]
async fn after_sleep_a_dead_connection_is_replaced_and_a_live_one_is_kept() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    // The real one asks for a ping every two minutes, which is too long to wait here.
    app.ping_every(120.0).await;
    app.disconnect().await;
    until("no new connection", async || app.connections().await == 2).await;
    paired.is(ChatAccountStatus::Connected).await;

    app.keep(listed("om_1", OWNER, "Alive", PAIRED)).await;
    paired.setup.clock.advance(Duration::from_secs(3600));
    paired.has_heard(&["Alive"]).await;
    assert_eq!(app.connections().await, 2);

    app.go_silent().await;
    app.keep(listed("om_2", OWNER, "Dead", PAIRED)).await;
    paired.setup.clock.advance(Duration::from_secs(3600));
    paired.has_heard(&["Alive", "Dead"]).await;
    assert_eq!(app.connections().await, 3);
    paired.end().await;
}

#[tokio::test]
async fn no_network_a_refused_secret_and_an_app_that_is_off_are_three_states_that_end() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let id = paired.runtime.account(&paired.bot).await.id;
    paired.away().await;
    app.set_reachable(true).await;
    paired.is(ChatAccountStatus::Connected).await;

    // By every answer, and by the one place that says it when all else goes on.
    app.turn_off(true).await;
    paired.is(ChatAccountStatus::TurnedOff).await;
    app.keep(listed("om_1", OWNER, "While it was off", PAIRED))
        .await;
    app.turn_off(false).await;
    paired.is(ChatAccountStatus::Connected).await;
    paired.has_heard(&["While it was off"]).await;
    app.set_activate_status(1).await;
    paired.is(ChatAccountStatus::TurnedOff).await;
    app.set_activate_status(2).await;
    paired.is(ChatAccountStatus::Connected).await;

    app.reset_secret().await;
    paired.is(ChatAccountStatus::CredentialRejected).await;
    app.keep(listed("om_2", OWNER, "While it was refused", PAIRED))
        .await;
    let again = lark::connect(&paired.runtime, &paired.bot, APP_ID, NEW_APP_SECRET)
        .await
        .unwrap();
    assert_eq!(again.id, id);
    assert_eq!(again.status(), ChatAccountStatus::Connected);
    paired
        .has_heard(&["While it was off", "While it was refused"])
        .await;

    // No new App Secret helps an app that is gone.
    app.delete_app().await;
    paired.is(ChatAccountStatus::TurnedOff).await;
    paired.end().await;
}

#[tokio::test]
async fn an_answer_that_nobody_knows_never_blames_the_app_secret() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let token = "/open-apis/auth/v3/tenant_access_token/internal";
    for (answer, status) in [
        (
            json!({"code": 10014, "msg": "something new"}),
            ChatAccountStatus::TurnedOff,
        ),
        (
            json!({"code": 1_234_567, "msg": "something else"}),
            ChatAccountStatus::Connecting,
        ),
    ] {
        // The endpoint refuses for a reason of its own, and the token call is asked for it.
        for _ in 0..200 {
            let refused = json!({"code": 1_234_567, "msg": "?"});
            app.fail_next("/callback/ws/endpoint", 200, refused).await;
            app.fail_next(token, 200, answer.clone()).await;
        }
        app.disconnect().await;
        paired.is(status).await;
        app.clear_faults().await;
        paired.is(ChatAccountStatus::Connected).await;
    }
    paired.end().await;
}

#[tokio::test]
async fn the_credential_of_another_app_is_refused_and_changes_nothing() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let calls = app.calls().await.len();
    let refused = lark::connect(&paired.runtime, &paired.bot, "cli_other", APP_SECRET)
        .await
        .unwrap_err();
    let sigo_rpc::RpcError::Status {
        status,
        domain_code,
        ..
    } = &refused
    else {
        panic!("no answer from the Runtime: {refused}");
    };
    assert_eq!(*status, i32::from(sigo_rpc::StatusCode::AlreadyExists));
    assert_eq!(domain_code, "account_mismatch");
    // Lark was not asked, so nothing of that app was taken from whoever uses it.
    let asked = app.calls().await.split_off(calls);
    assert!(
        asked
            .iter()
            .all(|call| call["body"]["app_id"] != "cli_other")
    );
    assert_eq!(app.connections().await, 1);
    app.say("om_1", OWNER, "Hello").await;
    paired.has_heard(&["Hello"]).await;
    paired.is(ChatAccountStatus::Connected).await;
    paired.end().await;
}

/// The account of a Bot with a group and a conversation there, as if all of it had been on Lark.
fn on_lark(bundle: &mut Value) {
    let account = &mut bundle["extensions"]["accounts"][0];
    account["identity"] = json!({"id": APP_ID, "name": "Ada for Lark",
        "profile": {"app": "lark", "region": "lark"}});
    account["pairing"] = json!({"owner": OWNER, "chat": "oc_ou_owner", "atMs": PAIRED,
        "usedAtMs": PAIRED});
}

#[tokio::test]
async fn a_bot_that_moved_needs_only_the_app_secret_and_is_silent_once_lark_is_removed() {
    let telegram = FakeTelegram::start().await;
    let source = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let setup = Setup::new(None).await;
    let runtime = Runtime::start(
        source.clone(),
        &telegram,
        Arc::clone(&setup.clock),
        Some(Arc::clone(&setup.model)),
    );
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram.push(message(701, 9, "Before the move")).await;
    let mut membership = groups::added(9);
    membership["update_id"] = json!(702);
    telegram.push(membership).await;
    telegram
        .push(groups::addressed(703, "@ada_bot in the group"))
        .await;
    wait_for_replies(&telegram, 2).await;
    let request = runtime.check_migration(&bot).await;
    runtime.stop().await;
    std::fs::remove_dir_all(source).unwrap();
    let mut bundle = carried::open_bundle(&request);
    on_lark(&mut bundle);

    let mut lifecycle = RuntimeLifecycle::new();
    lifecycle.lark = Some(setup.lark.client());
    lifecycle.clock = Some(Arc::clone(&setup.clock));
    lifecycle.model = Some(Arc::clone(&setup.model));
    let runtime = Runtime::start_with_environment(setup.dir.clone(), lifecycle, "env-destination");
    BotSnapshotsServiceClient::new(runtime.rpc.clone())
        .import_migration(
            &carried::seal_bundle(&request, &bundle),
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let paired = Paired {
        setup,
        runtime,
        bot,
    };
    let app = paired.lark();
    let moved = paired.runtime.account(&paired.bot).await;
    assert_eq!(moved.status(), ChatAccountStatus::CredentialNeeded);
    assert_eq!(moved.groups[0].name, "Payments");
    assert_eq!(app.connections().await, 0);

    app.keep(listed("om_1", OWNER, "During the move", PAIRED + 1))
        .await;
    let back = lark::connect(&paired.runtime, &paired.bot, APP_ID, APP_SECRET)
        .await
        .unwrap();
    assert_eq!(back.id, moved.id);
    assert_eq!(back.status(), ChatAccountStatus::Connected);
    assert_eq!(back.groups, moved.groups);
    let said = ["Before the move", "During the move"];
    paired.has_heard(&said).await;
    app.wait_until_sent(1).await;

    let request = RemoveChatAccountRequest {
        account_id: back.id,
    };
    paired
        .runtime
        .chats()
        .remove_chat_account(&request, RpcCallOptions::default())
        .await
        .unwrap();
    app.wait_connected(false).await;
    app.say("om_2", OWNER, "Anybody?").await;
    wait_idle(&paired.runtime).await;
    assert_eq!(app.sent().await.len(), 1);
    assert_eq!(paired.said_by_the_owner().await, said);
    let outside = paired.runtime.bot(&paired.bot).await.outside_conversations;
    assert_eq!(outside.len(), 1);
    assert!(outside[0].ended);
    let conversation = paired
        .runtime
        .conversation(&paired.bot, &outside[0].id)
        .await;
    assert!(
        conversation
            .items
            .iter()
            .any(|item| item.text.contains("in the group"))
    );
    paired.end().await;
}

#[tokio::test]
async fn an_account_that_is_paired_again_starts_from_its_new_pairing() {
    let paired = Setup::paired(None).await;
    let app: &FakeLark = paired.lark();
    paired.away().await;
    let account = paired.runtime.account(&paired.bot).await;
    let request = RemoveChatAccountRequest {
        account_id: account.id,
    };
    paired
        .runtime
        .chats()
        .remove_chat_account(&request, RpcCallOptions::default())
        .await
        .unwrap();
    app.keep(listed("om_1", OWNER, "To nobody", PAIRED + HOUR))
        .await;
    paired.setup.clock.advance(Duration::from_hours(2));
    app.set_reachable(true).await;
    let account = lark::connect(&paired.runtime, &paired.bot, APP_ID, APP_SECRET)
        .await
        .unwrap();
    let code = lark_direct::code(&paired.runtime, &account.id).await;
    let mut event = direct_message("om_2", OWNER, "text", &json!({"text": code}));
    event["message"]["create_time"] = json!((PAIRED + 2 * HOUR).to_string());
    app.push(MESSAGE, event).await;
    app.wait_until_sent(2).await;
    app.disconnect().await;
    app.wait_connected(true).await;
    app.keep(listed("om_3", OWNER, "To the Bot", PAIRED + 2 * HOUR))
        .await;
    app.disconnect().await;
    paired.has_heard(&["To the Bot"]).await;
    paired.end().await;
}
