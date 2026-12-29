//! Routine reports and their replies through paired direct chats.

use super::*;
use sigo_protocol::routines::v1::{
    CreateRoutineRequest, RoutineTriggerInput, RoutinesServiceClient, RunRoutineNowRequest,
    ScheduleTrigger, routine_trigger_input::Trigger,
};

pub(super) async fn schedule(runtime: &Runtime, bot: &str) -> String {
    RoutinesServiceClient::new(runtime.rpc.clone())
        .create_routine(
            &CreateRoutineRequest {
                bot_id: bot.to_owned(),
                name: "Morning brief".to_owned(),
                instructions: "Report the changes.".to_owned(),
                trigger: Some(RoutineTriggerInput {
                    trigger: Some(Trigger::Schedule(ScheduleTrigger {
                        schedule_kind: "interval".to_owned(),
                        has_interval_ms: true,
                        interval_ms: 3_600_000,
                        ..Default::default()
                    })),
                }),
                ..Default::default()
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
        .routine
        .unwrap()
        .id
}

pub(super) async fn start(runtime: &Runtime, routine: &str) -> String {
    RoutinesServiceClient::new(runtime.rpc.clone())
        .run_routine_now(
            &RunRoutineNowRequest {
                routine_id: routine.to_owned(),
                trigger_summary: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
        .hit
        .unwrap()
        .conversation_id
}

#[tokio::test]
async fn telegram_receives_the_full_report_once_and_can_quote_it_after_a_move() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let now = sigo_types::time::SystemClock.now();
    let clock = Arc::new(FakeClock::new(now));
    let (model, task) = brain(Some(says("Two changes.\nThe second change is ready."))).await;
    let runtime = Runtime::start(
        dir.clone(),
        &telegram,
        Arc::clone(&clock),
        Some(Arc::clone(&model)),
    );
    let bot = pair_now(&runtime, &telegram, now).await;
    let routine = schedule(&runtime, &bot).await;
    let conversation = start(&runtime, &routine).await;
    wait_for_replies(&telegram, 1).await;
    assert_eq!(
        telegram.sent().await,
        [json!({"chat_id":9,"text":"Morning brief\n\nTwo changes.\nThe second change is ready."})]
    );
    // Telegram sees the request before it returns the message ID. A move
    // carries confirmed deliveries, so wait for that ID in the export.
    let bundle = tokio::time::timeout(PATIENCE, async {
        loop {
            let bundle = runtime.check_migration(&bot).await;
            let exported = carried::open_bundle(&bundle);
            if exported["extensions"]["accounts"][0]["reports"][0]["message"] == "1" {
                return bundle;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the migration never included the confirmed report");
    runtime.stop().await;
    let destination = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let runtime = Runtime::start_on(
        destination.clone(),
        &telegram,
        clock,
        Some(model),
        "env-destination",
    );
    sigo_protocol::bots::v1::BotSnapshotsServiceClient::new(runtime.rpc.clone())
        .import_migration(&bundle, RpcCallOptions::default())
        .await
        .unwrap();
    runtime.submit(&bot, TOKEN).await.unwrap();
    let mut reply = message(701, 9, "Which changes?");
    reply["message"]["date"] = json!(now.0 / 1000);
    reply["message"]["reply_to_message"] = json!({"message_id":1, "chat":{"id":9,"type":"private"}, "from":{"id":123_456_789,"is_bot":true},"text":"Morning brief"});
    telegram.push(reply).await;
    wait_for_replies(&telegram, 2).await;
    assert_eq!(
        telegram.sent().await[1],
        json!({"chat_id":9,"text":"Hello from Ada."})
    );
    assert_follow_up(&runtime, &bot, &conversation, "Telegram").await;
    let mut next = message(702, 9, "Another topic");
    next["message"]["date"] = json!(now.0 / 1000);
    telegram.push(next).await;
    wait_for_replies(&telegram, 3).await;
    assert!(
        runtime
            .bot(&bot)
            .await
            .items
            .iter()
            .any(|item| item.kind == "user_message" && item.text == "Another topic")
    );
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
    std::fs::remove_dir_all(destination).unwrap();
}

pub(super) async fn assert_follow_up(
    runtime: &Runtime,
    bot: &str,
    conversation: &str,
    label: &str,
) {
    let items = BotsServiceClient::new(runtime.rpc.clone())
        .get_routine_conversation(
            &sigo_protocol::bots::v1::GetRoutineConversationRequest {
                bot_id: bot.to_owned(),
                conversation_id: conversation.to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
        .items;
    let reply = items
        .iter()
        .find(|item| item.kind == "user_message" && item.text == "Which changes?")
        .expect("quoted reply should be in the Routine conversation");
    assert_eq!(
        serde_json::from_str::<Value>(&reply.payload_json).unwrap()["source"],
        json!({"kind":"chat_account","label":label})
    );
    assert!(
        runtime
            .bot(bot)
            .await
            .items
            .iter()
            .all(|item| item.text != "Which changes?")
    );
}

async fn pair_now(runtime: &Runtime, telegram: &FakeTelegram, now: UnixMs) -> String {
    let bot = runtime.create_bot().await;
    let account = runtime.submit(&bot, TOKEN).await.unwrap();
    let mut join = message(700, 9, &runtime.pair_link(&account.id).await);
    join["message"]["date"] = json!(now.0 / 1000);
    telegram.push(join).await;
    telegram.wait_for_ack().await;
    bot
}

async fn finished(runtime: &Runtime, routine: &str) -> sigo_protocol::routines::v1::RoutineHit {
    use sigo_protocol::routines::v1::GetRoutineRequest;
    let conversation = start(runtime, routine).await;
    let request = GetRoutineRequest {
        routine_id: routine.to_owned(),
    };
    let client = RoutinesServiceClient::new(runtime.rpc.clone());
    tokio::time::timeout(PATIENCE, async {
        loop {
            let response = client
                .get_routine(&request, RpcCallOptions::default())
                .await
                .unwrap();
            if let Some(hit) = response
                .hits
                .into_iter()
                .find(|hit| hit.conversation_id == conversation && hit.finished_at > 0)
            {
                return hit;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("Routine did not finish")
}

#[tokio::test]
async fn quiet_muted_and_cooling_hits_do_not_reach_the_chat() {
    use sigo_protocol::routines::v1::routine_hit::State;
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let now = sigo_types::time::SystemClock.now();
    let quiet = json!({"choices":[{"message":{"content":null,"tool_calls":[
        {"id":"call_0","type":"function","function":{"name":"routine_nothing_to_report","arguments":"{}"}}
    ]}}]});
    let (model, task) = brain(Some(quiet)).await;
    let runtime = Runtime::start(
        dir.clone(),
        &telegram,
        Arc::new(FakeClock::new(now)),
        Some(model),
    );
    let bot = pair_now(&runtime, &telegram, now).await;
    let routine = schedule(&runtime, &bot).await;
    assert_eq!(
        finished(&runtime, &routine).await.state,
        Some(State::NothingToReport(true))
    );
    notices::mute(&runtime, &bot, true).await;
    assert_eq!(
        finished(&runtime, &routine).await.push_suppressed_reason,
        "bot_muted"
    );
    notices::mute(&runtime, &bot, false).await;
    assert_eq!(
        finished(&runtime, &routine).await.push_suppressed_reason,
        ""
    );
    wait_for_replies(&telegram, 1).await;
    assert_eq!(
        finished(&runtime, &routine).await.push_suppressed_reason,
        "cooldown"
    );
    notices::open(&runtime, &bot, "question", json!({"prompt":"Ready?"})).await;
    wait_for_replies(&telegram, 2).await;
    assert_eq!(
        telegram.sent().await[0],
        json!({"chat_id":9,"text":"Morning brief\n\nHello from Ada."})
    );
    assert!(
        telegram.sent().await[1]["text"]
            .as_str()
            .unwrap()
            .contains("Ready?")
    );
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}
