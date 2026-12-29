//! What an account keeps when its data changes form: in the database, and on the way to another
//! computer.

use super::*;
use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{Connection, params};
use sigo_protocol::bots::v1::{
    BotSnapshotsServiceClient, ImportMigrationRequest, ListLocalTasksRequest,
};
use sigo_protocol::chat_apps::v1::{GroupAccess, LarkAccount, LarkRegion, chat_account::App};
use sigo_protocol::tasks::v1::TasksServiceClient;
use sigo_store::{SchemaPlan, StoreConfig, open_writer, rehearse_and_apply};
use std::fmt::Write;

fn bundle_key(request: &ImportMigrationRequest) -> (LessSafeKey, String) {
    let key = URL_SAFE_NO_PAD.decode(&request.key_base64_url).unwrap();
    let aad = format!(
        "Sigo bot-migration-bundle v1\0{}\0env-chat\0env-destination\0{}",
        request.migration_id, request.bot_id
    );
    let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &key).unwrap());
    (key, aad)
}

pub(super) fn open_bundle(request: &ImportMigrationRequest) -> Value {
    let (key, aad) = bundle_key(request);
    let packed = URL_SAFE_NO_PAD.decode(&request.ciphertext).unwrap();
    let nonce = Nonce::try_assume_unique_for_key(&packed[1..13]).unwrap();
    let mut ciphertext = packed[13..].to_vec();
    let bytes = key
        .open_in_place(nonce, Aad::from(aad.as_bytes()), &mut ciphertext)
        .unwrap();
    serde_json::from_slice(bytes).unwrap()
}

pub(super) fn seal_bundle(
    request: &ImportMigrationRequest,
    bundle: &Value,
) -> ImportMigrationRequest {
    let (key, aad) = bundle_key(request);
    let mut packed = URL_SAFE_NO_PAD.decode(&request.ciphertext).unwrap()[..1].to_vec();
    let nonce = [7; 12];
    packed.extend_from_slice(&nonce);
    let mut sealed = bundle.to_string().into_bytes();
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce),
        Aad::from(aad.as_bytes()),
        &mut sealed,
    )
    .unwrap();
    packed.extend_from_slice(&sealed);
    let ciphertext = URL_SAFE_NO_PAD.encode(packed);
    let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, ciphertext.as_bytes());
    ImportMigrationRequest {
        content_hash: digest.as_ref().iter().fold(String::new(), |mut hex, byte| {
            let _ = write!(hex, "{byte:02x}");
            hex
        }),
        ciphertext,
        ..request.clone()
    }
}

/// Puts the chat tables back into the form of the last release that knew Telegram only.
fn with_earlier_tables(dir: &std::path::Path) -> Connection {
    let path = dir.join("bots.sqlite");
    let mut db = open_writer(&path, &StoreConfig::default()).unwrap();
    for table in [
        "topics",
        "sent_parts",
        "pairing_guesses",
        "working_cards",
        "turn_askers",
        "group_inflight",
        "group_replies",
        "group_turns",
        "thread_people",
        "threads",
        "groups",
        "decision_notices",
        "private_notices",
        "replies",
        "events",
        "accounts",
    ] {
        db.execute_batch(&format!("DROP TABLE chatapp_{table}"))
            .unwrap();
    }
    db.execute(
        "DELETE FROM schema_migrations WHERE namespace = 'chat-apps'",
        [],
    )
    .unwrap();
    let plan = sigo_chat_apps::schema_plan();
    let earlier = SchemaPlan {
        migrations: &plan.migrations[..6],
        ..plan
    };
    rehearse_and_apply(&path, &mut db, &earlier).unwrap();
    db
}

#[tokio::test]
async fn an_upgrade_keeps_the_pairing_groups_threads_and_unsent_parts() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, task) = brain(None).await;
    let runtime = Runtime::start(
        dir.clone(),
        &telegram,
        Arc::clone(&clock),
        Some(Arc::clone(&model)),
    );
    let (bot, account, _) = pair(&runtime, &telegram).await;
    let waiting = runtime.create_bot().await;
    telegram.push(groups::added(9)).await;
    let mut topic = groups::addressed(702, "@ada_bot in a topic");
    topic["message"]["chat"]["is_forum"] = json!(true);
    topic["message"]["message_thread_id"] = json!(5);
    telegram.push(topic.clone()).await;
    wait_for_replies(&telegram, 1).await;
    let group = runtime.account(&bot).await.groups[0].id.clone();
    let conversation = runtime.bot(&bot).await.outside_conversations[0].id.clone();
    runtime.stop().await;

    let token: String = Connection::open(dir.join("bots.sqlite"))
        .unwrap()
        .query_row(
            "SELECT credential_envelope FROM chatapp_accounts",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let db = with_earlier_tables(&dir);
    db.execute(
        "INSERT INTO chatapp_accounts (id, bot_id, telegram_id, name, username, token_envelope,
             owner_id, paired_at_ms, connection_state)
         VALUES (?1, ?2, 123456789, 'Ada', 'ada_bot', ?3, 9, 1, 'connected')",
        params![account.id, bot, token],
    )
    .unwrap();
    db.execute(
        "INSERT INTO chatapp_accounts (id, bot_id, telegram_id, name, username, token_envelope, connection_state)
         VALUES (?1, ?2, 555, 'Other', 'other_bot', 'sealed', 'webhook')",
        params![Uuid::new_v4().to_string(), waiting],
    )
    .unwrap();
    db.execute(
        "INSERT INTO chatapp_groups (id, account_id, chat, name, access, state)
         VALUES (?1, ?2, -100, 'Payments', 'read', 'allowed')",
        params![group, account.id],
    )
    .unwrap();
    db.execute(
        "INSERT INTO chatapp_threads (id, group_id, topic) VALUES (?1, ?2, 5)",
        params![conversation, group],
    )
    .unwrap();
    // The later update is written first, and its id sorts first as text.
    for (update, turn, text) in [
        (1000, "turn-b", "Group second"),
        (999, "turn-a", "Group first"),
    ] {
        db.execute(
            "INSERT INTO chatapp_group_turns (thread, update_id, turn, original_chat, message, created, parts)
             VALUES (?1, ?2, ?3, -100, ?2, 1, ?4)",
            params![conversation, update, turn, json!([{"text": text}]).to_string()],
        )
        .unwrap();
    }
    db.execute_batch(&format!(
        "INSERT INTO chatapp_replies (account_id, turn_id, parts, next_part)
             VALUES ('{id}', 'turn-c', '[{{\"text\":\"Sent\"}},{{\"text\":\"Unsent\",\"entities\":[{{\"type\":\"bold\",\"offset\":0,\"length\":6}}]}}]', 1);
         INSERT INTO chatapp_updates VALUES ('{id}', 702, 'turn-d');
         INSERT INTO chatapp_notice_replies VALUES ('{id}', 703);",
        id = account.id
    ))
    .unwrap();
    drop(db);

    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    wait_for_replies(&telegram, 4).await;
    assert_eq!(
        telegram.sent().await[1..],
        [
            json!({"chat_id":-100,"text":"Group first","message_thread_id":5,"reply_parameters":{"message_id":999}}),
            json!({"chat_id":-100,"text":"Group second","message_thread_id":5,"reply_parameters":{"message_id":1000}}),
            json!({"chat_id":9,"text":"Unsent","entities":[{"type":"bold","offset":0,"length":6}]}),
        ]
    );
    wait_status(&runtime, &bot, ChatAccountStatus::Connected).await;
    let upgraded = runtime.account(&bot).await;
    assert_eq!(upgraded.id, account.id);
    assert_eq!(upgraded.app, account.app);
    assert_eq!(upgraded.groups[0].id, group);
    assert_eq!(upgraded.groups[0].access(), GroupAccess::Read);
    assert_eq!(
        runtime.account(&waiting).await.status(),
        ChatAccountStatus::UsedElsewhereWebhook
    );

    // What was dealt with stays so, and the topic goes on in its conversation.
    telegram.push(topic.clone()).await;
    telegram.push(message(703, 9, "Already declined")).await;
    topic["update_id"] = json!(1001);
    telegram.push(topic).await;
    telegram.push(message(1002, 9, "Still my Bot?")).await;
    runtime.settled(&telegram).await;
    wait_for_replies(&telegram, 6).await;
    let now = runtime.bot(&bot).await;
    assert_eq!(now.outside_conversations.len(), 1);
    assert_eq!(now.outside_conversations[0].id, conversation);
    assert_eq!(
        runtime
            .main(&bot)
            .await
            .items
            .iter()
            .filter(|item| item.kind == "user_message")
            .map(|item| item.text.as_str())
            .collect::<Vec<_>>(),
        ["Still my Bot?"]
    );
    runtime.stop().await;
    let tables: i64 = Connection::open(dir.join("bots.sqlite"))
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name LIKE 'chatapp_old_%'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(tables, 0);
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_group_message_stored_before_follow_ups_existed_is_still_a_mention() {
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    std::os::unix::fs::DirBuilderExt::mode(&mut std::fs::DirBuilder::new(), 0o700)
        .create(&dir)
        .unwrap();
    let path = dir.join("bots.sqlite");
    let mut db = open_writer(&path, &StoreConfig::default()).unwrap();
    let plan = sigo_chat_apps::schema_plan();
    let earlier = SchemaPlan {
        migrations: &plan.migrations[..8],
        ..plan
    };
    rehearse_and_apply(&path, &mut db, &earlier).unwrap();
    db.execute_batch(
        r#"INSERT INTO chatapp_accounts (id, bot_id, app, app_account, name, username)
               VALUES ('account', 'bot', 'telegram', '1', 'Ada', 'ada_bot');
           INSERT INTO chatapp_events (account_id, event, work) VALUES
               ('account', '1', '{"kind":"group","group":"g","message":{}}'),
               ('account', '2', '{"kind":"askOwner","group":"g"}'),
               ('account', '3', NULL);"#,
    )
    .unwrap();
    rehearse_and_apply(&path, &mut db, &plan).unwrap();
    let work = |event: &str| -> Option<String> {
        db.query_row(
            "SELECT work FROM chatapp_events WHERE event = ?1",
            [event],
            |row| row.get(0),
        )
        .unwrap()
    };
    assert_eq!(
        serde_json::from_str::<Value>(&work("1").unwrap()).unwrap(),
        json!({"kind":"group","group":"g","message":{},"mentioned":true})
    );
    assert_eq!(work("2").unwrap(), r#"{"kind":"askOwner","group":"g"}"#);
    assert_eq!(work("3"), None);
    drop(db);
    std::fs::remove_dir_all(dir).unwrap();
}

/// Gives the Bot a Local Task that it is working on, which moves with it.
fn assign_task(dir: &std::path::Path, bot: &str) {
    let db = open_writer(&dir.join("bots.sqlite"), &StoreConfig::default()).unwrap();
    db.execute(
        "INSERT INTO task_tasks (id, assignee_bot, requirements_version, outcome, created_at, updated_at)
         VALUES ('t1', ?1, 1, 'open', 1, 1)",
        [bot],
    )
    .unwrap();
    db.execute_batch(
        "INSERT INTO task_requirements VALUES ('t1', 1, 'Fix the login page', '', 1);
         INSERT INTO attempt_work (task_id, created_at, updated_at) VALUES ('t1', 1, 1);",
    )
    .unwrap();
}

async fn task_titles(runtime: &Runtime, bot: &str) -> Vec<String> {
    let request = ListLocalTasksRequest { bot_id: bot.into() };
    TasksServiceClient::new(runtime.rpc.clone())
        .list_local_tasks(&request, RpcCallOptions::default())
        .await
        .unwrap()
        .tasks
        .into_iter()
        .map(|task| task.title)
        .collect()
}

async fn moved(telegram: &FakeTelegram, bundle: &ImportMigrationRequest) -> (Runtime, PathBuf) {
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start_on(dir.clone(), telegram, clock, None, "env-destination");
    BotSnapshotsServiceClient::new(runtime.rpc.clone())
        .import_migration(bundle, RpcCallOptions::default())
        .await
        .unwrap();
    (runtime, dir)
}

async fn exported(telegram: &FakeTelegram) -> (String, ChatAccount, ImportMigrationRequest) {
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(dir.clone(), telegram, clock, None);
    let (bot, account, _) = pair(&runtime, telegram).await;
    assign_task(&dir, &bot);
    let bundle = runtime.check_migration(&bot).await;
    runtime.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
    (bot, account, bundle)
}

#[tokio::test]
async fn a_bundle_with_numbers_for_ids_arrives_with_its_pairing_and_groups() {
    let telegram = FakeTelegram::start().await;
    let (bot, account, request) = exported(&telegram).await;
    let mut bundle = open_bundle(&request);
    bundle["version"] = json!(9);
    let core = bundle["core"].as_object_mut().unwrap();
    core.remove("routineHits");
    core.remove("routineDeliveries");
    core.remove("sideConversations");
    bundle["extensions"] = json!({
        "id": account.id, "telegramId": 123_456_789, "name": "Ada", "username": "ada_bot",
        "ownerId": 9, "pairedAtMs": 1, "updates": [[701, "turn-a"]],
        "replies": [{"turnId":"turn-a","reply":null,"sent":false,"parts":"[{\"text\":\"Unsent\"}]","nextPart":0}],
        "notices": [{"source":"decision","card":"card-a","version":1,"message":41}],
        "noticeReplies": [702],
        "groups": [{"id": Uuid::new_v4().to_string(), "chat": -100, "name": "Payments", "state": "allowed",
            "access": "read", "question": null, "warned": false, "modelBlocked": false,
            "pausedAt": null, "limitedAt": null, "threads": []}]
    });
    let (runtime, dir) = moved(&telegram, &seal_bundle(&request, &bundle)).await;
    assert_eq!(task_titles(&runtime, &bot).await, ["Fix the login page"]);
    let arrived = runtime.account(&bot).await;
    assert_eq!(arrived.status(), ChatAccountStatus::CredentialNeeded);
    assert_eq!(arrived.groups[0].access(), GroupAccess::Read);
    runtime.submit(&bot, TOKEN).await.unwrap();
    wait_for_replies(&telegram, 1).await;
    assert_eq!(
        telegram.sent().await,
        [json!({"chat_id":9,"text":"Unsent"})]
    );
    wait_status(&runtime, &bot, ChatAccountStatus::Connected).await;
    runtime.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_bot_keeps_one_account_on_each_chat_app_when_it_moves() {
    let telegram = FakeTelegram::start().await;
    let (bot, account, request) = exported(&telegram).await;
    let mut bundle = open_bundle(&request);
    let lark = json!({
        "id": Uuid::new_v4().to_string(),
        "identity": {"id":"cli_sample","name":"Ada for Payments","profile":{"app":"lark","region":"feishu"}},
        "pairing": {"owner":"ou_owner","chat":"oc_direct","atMs":1,"usedAtMs":2},
        "events": [{"id":"om_1","turn":"turn-a"}], "replies": [],
        "notices": [{"source":"decision","card":"card-a","version":1,"message":"om_9","waits":true}],
        "groups": [{"id": Uuid::new_v4().to_string(), "chat":"oc_group", "name":"Release", "state":"allowed",
            "access":"answer_only", "question":null, "warned":false, "modelBlocked":false,
            "pausedAt":null, "limitedAt":null, "threads":[], "people":[]}],
        "cards": []
    });
    bundle["extensions"]["accounts"]
        .as_array_mut()
        .unwrap()
        .push(lark.clone());
    let (runtime, dir) = moved(&telegram, &seal_bundle(&request, &bundle)).await;
    assert_eq!(task_titles(&runtime, &bot).await, ["Fix the login page"]);
    let list = || async {
        runtime
            .chats()
            .list_chat_accounts(
                &ListChatAccountsRequest {
                    bot_id: bot.clone(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap()
            .accounts
    };
    let accounts = list().await;
    assert_eq!(accounts[0].app, account.app);
    assert_eq!(
        accounts[1].app,
        Some(App::Lark(LarkAccount {
            region: LarkRegion::Feishu.into(),
            app_id: "cli_sample".into(),
            setup: None,
        }))
    );
    assert_eq!(accounts[1].groups[0].name, "Release");
    // The buttons in Lark still have to go, and the last used chat stays the last.
    let kept: (bool, i64) = Connection::open(dir.join("bots.sqlite"))
        .unwrap()
        .query_row(
            "SELECT n.waits, a.used_at_ms FROM chatapp_decision_notices n
             JOIN chatapp_accounts a ON a.id = n.account_id WHERE n.message = 'om_9'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(kept, (true, 2));
    assert!(
        accounts
            .iter()
            .all(|account| account.status() == ChatAccountStatus::CredentialNeeded)
    );
    // A credential goes to the account of its own chat app.
    assert_eq!(
        runtime.submit(&bot, TOKEN).await.unwrap().id,
        accounts[0].id
    );
    assert_eq!(list().await[1], accounts[1]);

    bundle["extensions"]["accounts"][0] = lark;
    let twice = seal_bundle(&request, &bundle);
    let refused = BotSnapshotsServiceClient::new(runtime.rpc.clone())
        .import_migration(&twice, RpcCallOptions::default())
        .await;
    assert!(refused.is_err());
    assert_eq!(list().await.len(), 2);

    runtime
        .chats()
        .remove_chat_account(
            &RemoveChatAccountRequest {
                account_id: accounts[0].id.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(list().await, accounts[1..]);
    runtime.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_mention_that_failed_before_the_move_still_gets_its_word() {
    let telegram = FakeTelegram::start().await;
    let source = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    // No words and nothing done is no answer.
    let (model, task) = brain(Some(says(""))).await;
    let runtime = Runtime::start(source.clone(), &telegram, clock, Some(model));
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram.push(groups::added(9)).await;
    runtime.settled(&telegram).await;
    // From here on nothing is delivered.
    let reached = telegram.stop_at(Boundary::NoticeSent).await;
    notices::open(
        &runtime,
        &bot,
        "question",
        json!({"prompt": "Which color?"}),
    )
    .await;
    tokio::time::timeout(PATIENCE, reached)
        .await
        .unwrap()
        .unwrap();
    telegram
        .push(groups::addressed(702, "@ada_bot hello"))
        .await;
    runtime.settled(&telegram).await;
    tokio::time::timeout(PATIENCE, async {
        while runtime.bot(&bot).await.outside_conversations[0].working {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let bundle = runtime.check_migration(&bot).await;
    runtime.stop().await;
    assert_eq!(telegram.sent().await.len(), 1);
    let (runtime, dir) = moved(&telegram, &bundle).await;
    runtime.submit(&bot, TOKEN).await.unwrap();
    let told = json!({"chat_id": -100, "text": "I could not finish this. My owner can see why in Sigo.",
        "reply_parameters": {"message_id": 702}});
    tokio::time::timeout(PATIENCE, async {
        while !telegram.sent().await.contains(&told) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the group never got a word");
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(source).unwrap();
    std::fs::remove_dir_all(dir).unwrap();
}
