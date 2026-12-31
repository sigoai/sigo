use super::*;

pub(super) fn added(actor: i64) -> Value {
    json!({"update_id":701,"my_chat_member":{
        "date":1_800_000_000, "chat":{"id":-100,"type":"supergroup","title":"Payments"},
        "from":{"id":actor,"is_bot":false},
        "old_chat_member":{"status":"left","user":{"id":123_456_789,"is_bot":true}},
        "new_chat_member":{"status":"member","user":{"id":123_456_789,"is_bot":true}}
    }})
}

pub(super) fn addressed(id: i64, text: &str) -> Value {
    json!({"update_id":id,"message":{
        "date":1_800_000_000, "message_id":id, "chat":{"id":-100,"type":"supergroup","title":"Payments"},
        "from":{"id":7,"first_name":"Kim","is_bot":false},
        "text":text, "entities":[{"type":"mention","offset":0,"length":8}]
    }})
}

#[tokio::test]
async fn owner_adds_group_and_only_addressed_text_creates_an_outside_reply() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (tx, mut requests) = tokio::sync::mpsc::unbounded_channel();
    let (model, task, _) = observing_brain_with_capture(None, Duration::ZERO, Some(tx)).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram.push(added(9)).await;
    telegram.push(addressed(702, "private history")).await;
    telegram.push(addressed(703, "@ada_bot hello")).await;
    runtime.settled(&telegram).await;
    let groups = runtime.account(&bot).await.groups;
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].name, "Payments");
    assert_eq!(
        groups[0].access(),
        sigo_protocol::chat_apps::v1::GroupAccess::AnswerOnly
    );
    let outside = runtime.bot(&bot).await.outside_conversations;
    assert_eq!(outside.len(), 1);
    wait_for_replies(&telegram, 1).await;
    let replies = telegram.sent().await;
    assert_eq!(replies[0]["chat_id"], -100);
    assert_eq!(replies[0]["reply_parameters"]["message_id"], 703);
    assert_eq!(replies[0]["text"], "Hello from Ada.");
    let prompt = requests.recv().await.unwrap();
    assert!(!prompt.to_string().contains("private history"));
    assert!(
        !std::fs::read(dir.join("bots.sqlite"))
            .unwrap()
            .windows(15)
            .any(|bytes| bytes == b"private history")
    );
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

pub(super) async fn update(
    runtime: &Runtime,
    bot: &str,
    change: sigo_protocol::chat_apps::v1::update_allowed_group_request::Change,
) {
    let account = runtime.account(bot).await;
    runtime
        .chats()
        .update_allowed_group(
            &sigo_protocol::chat_apps::v1::UpdateAllowedGroupRequest {
                account_id: account.id,
                group_id: account.groups[0].id.clone(),
                change: Some(change),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn membership_requires_a_trusted_choice_and_removal_closes_the_thread() {
    use sigo_protocol::chat_apps::v1::update_allowed_group_request::Change;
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
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram.push(added(6)).await;
    telegram.push(addressed(702, "@ada_bot first")).await;
    telegram.push(addressed(703, "@ada_bot again")).await;
    runtime.settled(&telegram).await;
    wait_for_replies(&telegram, 1).await;
    assert_eq!(runtime.account(&bot).await.groups, []);
    let cards = runtime.bot(&bot).await.decision_cards_json;
    let card: Value = serde_json::from_str(&cards[0]).unwrap();
    assert_eq!(card["payload"]["prompt"], "Allow Ada in Payments?");
    assert_eq!(card["payload"]["answerableOn"], "trusted_device");
    assert_eq!(
        telegram
            .sent()
            .await
            .iter()
            .filter(|m| m["chat_id"] == -100)
            .count(),
        1
    );
    let result = BotsServiceClient::new(runtime.rpc.clone())
        .answer_decision_card(
            &sigo_protocol::bots::v1::AnswerDecisionCardRequest {
                bot_id: bot.clone(),
                card_id: card["id"].as_str().unwrap().to_owned(),
                expected_version: 1,
                answer_json: json!({"kind":"option","optionKey":"allow","label":"Allow"})
                    .to_string(),
                device_label: "Desktop".into(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(result.ok, "{}", result.reason);
    assert_eq!(runtime.account(&bot).await.groups.len(), 1);
    runtime.stop().await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    telegram.push(addressed(702, "@ada_bot first")).await;
    telegram.push(addressed(703, "@ada_bot again")).await;
    runtime.settled(&telegram).await;
    assert_eq!(runtime.bot(&bot).await.outside_conversations, []);
    telegram.push(addressed(704, "@ada_bot next")).await;
    runtime.settled(&telegram).await;
    assert_eq!(runtime.bot(&bot).await.outside_conversations.len(), 1);
    update(&runtime, &bot, Change::Access(2)).await;
    assert_eq!(runtime.account(&bot).await.groups[0].access, 2);
    update(&runtime, &bot, Change::Remove(true)).await;
    assert_eq!(runtime.account(&bot).await.groups, []);
    telegram
        .push(addressed(705, "@ada_bot after removal"))
        .await;
    runtime.settled(&telegram).await;
    let outside = runtime.bot(&bot).await.outside_conversations;
    assert_eq!(outside.len(), 1);
    assert!(outside[0].ended);
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn replies_follow_the_original_chain_and_forum_topics_stay_separate() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, task) = brain(None).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram.push(added(9)).await;
    telegram.push(addressed(702, "@ada_bot first")).await;
    wait_for_replies(&telegram, 1).await;
    let mut reply = addressed(703, "follow up");
    reply["message"]["message_thread_id"] = json!(1);
    reply["message"]["reply_to_message"] = json!({"chat":{"id":-100,"type":"supergroup"},"message_id":1,"from":{"id":123_456_789,"is_bot":true},"text":"Hello from Ada."});
    telegram.push(reply).await;
    wait_for_replies(&telegram, 2).await;
    assert_eq!(runtime.bot(&bot).await.outside_conversations.len(), 1);
    for (id, topic) in [(704, 5), (705, 6), (706, 5)] {
        let mut input = addressed(id, "@ada_bot topic");
        input["message"]["chat"]["is_forum"] = json!(true);
        input["message"]["message_thread_id"] = json!(topic);
        telegram.push(input).await;
        wait_for_replies(&telegram, usize::try_from(id - 701).unwrap()).await;
    }
    assert_eq!(runtime.bot(&bot).await.outside_conversations.len(), 3);
    assert_eq!(telegram.sent().await[2]["message_thread_id"], 5);
    assert_eq!(telegram.sent().await[3]["message_thread_id"], 6);
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_group_upgrade_moves_queued_replies_and_access_across_restart() {
    use sigo_protocol::chat_apps::v1::update_allowed_group_request::Change;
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
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram.push(added(9)).await;
    runtime.settled(&telegram).await;
    update(&runtime, &bot, Change::Access(2)).await;
    telegram.fail_sends(true).await;
    telegram.push(addressed(702, "@ada_bot first")).await;
    telegram.push(json!({"update_id":703,"message":{"chat":{"id":-100,"type":"group"},"migrate_to_chat_id":-200}})).await;
    runtime.settled(&telegram).await;
    // A poll acknowledgement only confirms admission. Wait for the saved reply to reach
    // the upgraded destination, then restart before Telegram confirms delivery.
    tokio::time::timeout(PATIENCE, async {
        while !telegram
            .attempts()
            .await
            .iter()
            .any(|attempt| attempt["chat_id"] == -200)
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("queued reply to the upgraded group");
    runtime.stop().await;
    telegram.fail_sends(false).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    wait_for_replies(&telegram, 1).await;
    assert_eq!(telegram.sent().await[0]["chat_id"], -200);
    assert_eq!(runtime.account(&bot).await.groups[0].access, 2);
    let mut next = addressed(704, "@ada_bot following");
    next["message"]["chat"]["id"] = json!(-200);
    telegram.push(next).await;
    wait_for_replies(&telegram, 2).await;
    assert_eq!(
        telegram.sent().await[1]["reply_parameters"]["message_id"],
        704
    );
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn privacy_off_accepts_mentions_and_migration_errors_retarget_without_reusing_ids() {
    let telegram = FakeTelegram::start().await;
    telegram.disable_privacy().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, task) = brain(None).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram.push(added(9)).await;
    telegram.migrate_next_send(-200).await;
    telegram.push(addressed(702, "@ada_bot hello")).await;
    wait_for_replies(&telegram, 1).await;
    let sent = telegram.sent().await;
    assert_eq!(sent[0]["chat_id"], -200);
    assert!(sent[0].get("reply_parameters").is_none());
    let mut reply = addressed(703, "follow up");
    reply["message"]["chat"]["id"] = json!(-200);
    reply["message"]["reply_to_message"] = json!({"chat":{"id":-200,"type":"supergroup"},"message_id":1,"from":{"id":123_456_789,"is_bot":true},"text":"Hello from Ada."});
    telegram.push(reply).await;
    wait_for_replies(&telegram, 2).await;
    assert_eq!(runtime.bot(&bot).await.outside_conversations.len(), 1);
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn the_hourly_limit_counts_turns_across_threads_and_drops_expired_messages() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, task) = brain(None).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram.push(added(9)).await;
    let mut old = addressed(702, "@ada_bot late");
    old["message"]["date"] = json!(1_799_998_199);
    telegram.push(old).await;
    runtime.settled(&telegram).await;
    assert_eq!(runtime.bot(&bot).await.outside_conversations, []);
    assert_eq!(telegram.sent().await, Vec::<Value>::new());
    assert!(
        !std::fs::read(dir.join("bots.sqlite"))
            .unwrap()
            .windows(13)
            .any(|bytes| bytes == b"@ada_bot late")
    );
    for id in 703..=764 {
        telegram.push(addressed(id, "@ada_bot new question")).await;
    }
    runtime.settled(&telegram).await;
    assert_eq!(runtime.bot(&bot).await.outside_conversations.len(), 60);
    assert_eq!(
        telegram
            .sent()
            .await
            .iter()
            .filter(|m| m["text"] == "This group has reached its hourly limit. Try again later.")
            .count(),
        1
    );
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_proposal_routes_only_the_fixed_notice_to_the_requesting_thread() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let args = json!({"messageSeq":1,"title":"Fix login","description":"Fix the redirect","checklist":["Sign in twice"]});
    let (model, task) = brain(Some(json!({"choices":[{"finish_reason":"tool_calls","message":{"role":"assistant","tool_calls":[{
        "id":"call_1","type":"function","function":{"name":"bot_propose_task","arguments":args.to_string()}
    }]}}]}))).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram.push(added(9)).await;
    telegram.push(addressed(702, "@ada_bot fix login")).await;
    // The notice and the reply of the turn, in either order.
    wait_for_replies(&telegram, 2).await;
    let cards = runtime.bot(&bot).await.decision_cards_json;
    let card: Value = serde_json::from_str(&cards[0]).unwrap();
    assert_eq!(card["origin"]["speaker"], "Kim");
    assert_eq!(card["origin"]["title"], "Payments");
    assert_eq!(card["origin"]["sourceLabel"], "Payments (Telegram)");
    let sent = telegram.sent().await;
    assert!(sent.iter().any(|m| m["text"] == "I asked the owner."
        && m["chat_id"] == -100
        && m["reply_parameters"]["message_id"] == 702));
    assert!(
        !sent
            .iter()
            .filter(|m| m["chat_id"] == -100)
            .any(|m| m.to_string().contains("Fix the redirect"))
    );
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn crash_between_turn_and_receipt_recovers_the_same_chain_even_after_expiry() {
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
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram.push(added(9)).await;
    let committed = telegram.stop_at(Boundary::BotCommitted).await;
    telegram.push(addressed(702, "@ada_bot first")).await;
    tokio::time::timeout(PATIENCE, committed)
        .await
        .unwrap()
        .unwrap();
    tokio::time::timeout(PATIENCE, async {
        while runtime.bot(&bot).await.outside_conversations[0].working {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    runtime.stop().await;
    clock.advance(Duration::from_secs(1900));
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    runtime.settled(&telegram).await;
    assert_eq!(runtime.bot(&bot).await.outside_conversations.len(), 1);
    wait_for_replies(&telegram, 1).await;
    assert_eq!(telegram.sent().await.len(), 1);
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn removing_the_account_invalidates_a_pending_group_question() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(dir.clone(), &telegram, clock, None);
    let (bot, account, _) = pair(&runtime, &telegram).await;
    telegram.push(added(6)).await;
    runtime.settled(&telegram).await;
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
    let cards = runtime.bot(&bot).await.decision_cards_json;
    let card: Value = serde_json::from_str(&cards[0]).unwrap();
    assert_eq!(card["status"], "superseded");
    runtime.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn the_group_waits_for_an_isolated_model_and_recovers_without_rejoining() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(dir.clone(), &telegram, Arc::clone(&clock), None);
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram.push(added(9)).await;
    telegram.push(addressed(702, "@ada_bot one")).await;
    telegram.push(addressed(703, "@ada_bot two")).await;
    runtime.settled(&telegram).await;
    wait_for_replies(&telegram, 1).await;
    assert!(runtime.account(&bot).await.groups[0].change_model);
    assert_eq!(runtime.bot(&bot).await.outside_conversations, []);
    assert_eq!(telegram.sent().await.len(), 1);
    assert_eq!(
        telegram.sent().await[0]["text"],
        "I cannot answer here with my current model."
    );
    runtime.stop().await;
    let (model, task) = brain(None).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    assert!(!runtime.account(&bot).await.groups[0].change_model);
    telegram.push(addressed(702, "@ada_bot one")).await;
    telegram.push(addressed(703, "@ada_bot two")).await;
    runtime.settled(&telegram).await;
    assert_eq!(runtime.bot(&bot).await.outside_conversations, []);
    telegram.push(addressed(704, "@ada_bot new")).await;
    wait_for_replies(&telegram, 2).await;
    assert_eq!(telegram.sent().await[1]["text"], "Hello from Ada.");
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_second_mention_in_the_same_working_topic_steers_one_reply() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, task, release) = held_brain().await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram.push(added(9)).await;
    for id in 702..=703 {
        let mut message = addressed(id, "@ada_bot mention");
        message["message"]["chat"]["is_forum"] = json!(true);
        message["message"]["message_thread_id"] = json!(9);
        telegram.push(message).await;
    }
    runtime.settled(&telegram).await;
    release.send(true).unwrap();
    wait_for_replies(&telegram, 1).await;
    assert_eq!(telegram.sent().await.len(), 1);
    assert_eq!(runtime.bot(&bot).await.outside_conversations.len(), 1);
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn access_changes_apply_to_an_existing_thread_before_the_next_model_call() {
    use sigo_protocol::chat_apps::v1::update_allowed_group_request::Change;
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (tx, mut requests) = tokio::sync::mpsc::unbounded_channel();
    let (model, task, _) = observing_brain_with_capture(None, Duration::ZERO, Some(tx)).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram.push(added(9)).await;
    for (id, level) in [(702, 1), (703, 2), (704, 1)] {
        if id > 702 {
            update(&runtime, &bot, Change::Access(level)).await;
        }
        let mut message = addressed(id, "@ada_bot mention");
        message["message"]["chat"]["is_forum"] = json!(true);
        message["message"]["message_thread_id"] = json!(9);
        telegram.push(message).await;
        wait_for_replies(&telegram, usize::try_from(id - 701).unwrap()).await;
        let request = requests.recv().await.unwrap();
        let tools = request["tools"].as_array().unwrap();
        assert!(
            tools
                .iter()
                .any(|tool| tool["function"]["name"] == "bot_propose_task")
        );
        assert_eq!(
            tools
                .iter()
                .any(|tool| tool["function"]["name"] == "bot_read_tasks"),
            level == 2
        );
    }
    assert_eq!(runtime.bot(&bot).await.outside_conversations.len(), 1);
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn refused_groups_do_not_block_other_groups_or_private_replies() {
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
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram.refuse_group(-100, 400).await;
    telegram.refuse_group(-200, 403).await;
    for (id, chat) in [(701, -100), (703, -200), (705, -300)] {
        let mut member = added(9);
        member["update_id"] = json!(id);
        member["my_chat_member"]["chat"]["id"] = json!(chat);
        telegram.push(member).await;
        let mut input = addressed(id + 1, "@ada_bot hello");
        input["message"]["chat"]["id"] = json!(chat);
        if chat == -100 {
            input["message"]["chat"]["is_forum"] = json!(true);
            input["message"]["message_thread_id"] = json!(5);
        }
        telegram.push(input).await;
    }
    telegram.push(message(707, 9, "Private")).await;
    runtime.settled(&telegram).await;
    wait_for_replies(&telegram, 3).await;
    let sent = telegram.sent().await;
    let fallback = sent.iter().find(|item| item["chat_id"] == -100).unwrap();
    assert_eq!(fallback["message_thread_id"], 5);
    assert!(fallback.get("reply_parameters").is_none());
    assert!(sent.iter().any(|item| item["chat_id"] == -300));
    assert!(sent.iter().any(|item| item["chat_id"] == 9));
    runtime.stop().await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    telegram.push(message(708, 9, "After restart")).await;
    wait_for_replies(&telegram, 4).await;
    assert_eq!(
        telegram
            .attempts()
            .await
            .iter()
            .filter(|item| item["chat_id"] == -200)
            .count(),
        1
    );
    assert_eq!(
        runtime.account(&bot).await.status(),
        ChatAccountStatus::Connected
    );
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn pause_and_warning_refusal_do_not_create_threads_or_block_private_messages() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, task) = brain(None).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    let (bot, _, _) = pair(&runtime, &telegram).await;
    let update = |action: &str| {
        let client = BotsServiceClient::new(runtime.rpc.clone());
        let request = sigo_protocol::bots::v1::UpdateBotRequest {
            bot_id: bot.clone(),
            action: action.into(),
            name: String::new(),
            avatar: None,
        };
        async move {
            client
                .update_bot(&request, RpcCallOptions::default())
                .await
                .unwrap();
        }
    };
    telegram.push(added(9)).await;
    runtime.settled(&telegram).await;
    telegram.refuse_group(-100, 403).await;
    update("pause").await;
    telegram.push(addressed(702, "@ada_bot first")).await;
    telegram.push(addressed(703, "@ada_bot second")).await;
    runtime.settled(&telegram).await;
    update("resume").await;
    telegram.push(addressed(702, "@ada_bot first")).await;
    telegram.push(addressed(703, "@ada_bot second")).await;
    telegram.push(message(704, 9, "Private")).await;
    runtime.settled(&telegram).await;
    wait_for_replies(&telegram, 1).await;
    assert_eq!(telegram.sent().await[0]["chat_id"], 9);
    assert_eq!(runtime.bot(&bot).await.outside_conversations, []);
    assert_eq!(
        telegram
            .attempts()
            .await
            .iter()
            .filter(|item| item["chat_id"] == -100)
            .count(),
        1
    );
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}
