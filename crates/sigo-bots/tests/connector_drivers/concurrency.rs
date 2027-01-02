use super::*;
use sigo_bots::OutsideAccess;
use sigo_model_access::{ModelReadiness, ModelTargetError, ResolvedModelTarget};
use sigo_types::id::{CredentialId, ModelId};
use sigo_types::time::UnixMs;

#[tokio::test]
async fn parked_owner_does_not_hold_up_an_outside_answer() {
    let root = Root::new();
    let protocol = "openai-completions";
    let (base_url, _) = model_endpoint(vec![
        asks(protocol, "connectors_call_tool", &json!({"connectionId": "conn_1", "toolName": "CreateIssue", "args": { "title": "Broken" }})),
        replies(protocol, "Group answer"),
    ]).await;
    let bench = Bench::start(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let card = eventually("parked owner", async || bench.pending_card().await).await;
    let port = bench.state.turns.owner_messages();
    let bot = bench.bot_id.parse().unwrap();
    let group = port
        .open_outside(&bot, "Group", "Source", OutsideAccess::AnswerOnly)
        .await
        .unwrap();
    port.send_outside(
        &bot,
        &group,
        "op".parse().unwrap(),
        sigo_bots::OutsideMessage::to_bot("Mei", "Hello"),
    )
    .await
    .unwrap();
    eventually("group reply", async || {
        let transcript = bench.conversation(group.as_str()).await.unwrap();
        transcript
            .items
            .iter()
            .any(|item| item.payload_json.contains("Group answer"))
            .then_some(())
    })
    .await;
    assert_eq!(bench.pending_card().await, Some(card));
    bench.state.shutdown();
}

#[tokio::test]
async fn three_groups_leave_room_for_owner_and_waiters_start_in_order_after_resume() {
    let root = Root::new();
    let protocol = "openai-completions";
    let delta = json!({"choices": [{"delta": {"content": "Working"}}]});
    let (base_url, requests) = model_endpoint_with_stream(vec![], Some(delta)).await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let port = bench.state.turns.owner_messages();
    let bot = bench.bot_id.parse().unwrap();
    let mut groups = Vec::new();
    for text in ["First", "Second", "Third", "Fourth", "Fifth"] {
        let group = port
            .open_outside(&bot, text, "Source", OutsideAccess::AnswerOnly)
            .await
            .unwrap();
        let turn = port
            .send_outside(
                &bot,
                &group,
                "op".parse().unwrap(),
                sigo_bots::OutsideMessage::to_bot("Mei", text),
            )
            .await
            .unwrap();
        groups.push((group, turn));
    }
    let main = sigo_bots::ChatTarget::Main;
    let owner = port
        .send(
            bot.clone(),
            "op".parse().unwrap(),
            sigo_bots::ChatMessage::new("Direct", "Owner"),
            main,
        )
        .await
        .unwrap();
    let started = async |count| {
        eventually("model starts", async || {
            let requests = requests.lock().unwrap();
            (requests.len() >= count)
                .then(|| requests.iter().map(Value::to_string).collect::<Vec<_>>())
        })
        .await
    };
    let first = started(4).await;
    assert_eq!(first.len(), 4);
    for text in ["First", "Second", "Third", "Owner"] {
        assert!(first.iter().any(|request| request.contains(text)));
    }
    let update = async |action: &str| {
        bench
            .state
            .update_bot(&sigo_protocol::bots::v1::UpdateBotRequest {
                bot_id: bench.bot_id.clone(),
                action: action.into(),
                ..Default::default()
            })
            .await
            .unwrap()
    };
    let stop = async |i: usize| {
        bench
            .state
            .turns
            .stop_turn(StopBotTurnRequest {
                bot_id: bench.bot_id.clone(),
                conversation_id: groups[i].0.to_string(),
                turn_id: groups[i].1.to_string(),
            })
            .await
            .unwrap()
    };
    update("pause").await;
    assert!(
        port.send_outside(
            &bot,
            &groups[0].0,
            "new".parse().unwrap(),
            sigo_bots::OutsideMessage::to_bot("Jo", "Paused")
        )
        .await
        .is_err()
    );
    assert!(
        port.send(
            bot.clone(),
            "new".parse().unwrap(),
            sigo_bots::ChatMessage::new("Direct", "Paused"),
            sigo_bots::ChatTarget::Main,
        )
        .await
        .is_err()
    );
    stop(0).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(requests.lock().unwrap().len(), 4);
    update("resume").await;
    assert!(started(5).await[4].contains("Fourth"));
    stop(1).await;
    assert!(started(6).await[5].contains("Fifth"));
    for i in 2..5 {
        stop(i).await;
    }
    bench
        .state
        .turns
        .stop_turn(StopBotTurnRequest {
            bot_id: bench.bot_id.clone(),
            conversation_id: bench.bot_id.clone(),
            turn_id: owner.to_string(),
        })
        .await
        .unwrap();
    bench.state.shutdown();
}

#[tokio::test]
async fn another_speaker_steers_the_same_turn_and_replay_keeps_the_original_item() {
    let root = Root::new();
    let protocol = "openai-completions";
    let release = Arc::new(Notify::new());
    let (base_url, requests) = model_endpoint_gated(
        vec![
            replies(protocol, "Stale reply"),
            asks(
                protocol,
                "bot_propose_task",
                &json!({
                    "messageSeq": 2, "title": "Fix login", "description": "Fix the redirect",
                    "checklist": ["Sign in twice"]
                }),
            ),
            replies(protocol, "Both speakers"),
        ],
        None,
        Some(Arc::clone(&release)),
    )
    .await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let port = bench.state.turns.owner_messages();
    let bot = bench.bot_id.parse().unwrap();
    let group = port
        .open_outside(&bot, "Group", "Source", OutsideAccess::AnswerOnly)
        .await
        .unwrap();
    let mut finished = port.subscribe();
    let turn = port
        .send_outside(
            &bot,
            &group,
            "one".parse().unwrap(),
            sigo_bots::OutsideMessage::to_bot("Mei", "First question"),
        )
        .await
        .unwrap();
    eventually("first model request", async || {
        (!requests.lock().unwrap().is_empty()).then_some(())
    })
    .await;
    let send = async || {
        port.send_outside(
            &bot,
            &group,
            "two".parse().unwrap(),
            sigo_bots::OutsideMessage::to_bot("Jo", "Another question"),
        )
        .await
        .unwrap()
    };
    assert_eq!(send().await, turn);
    assert_eq!(send().await, turn);
    release.notify_one();
    let reply = tokio::time::timeout(Duration::from_secs(5), finished.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(reply.turn_id, turn);
    assert_eq!(reply.reply, "Both speakers");
    assert_eq!(send().await, turn);
    let transcript = bench.conversation(group.as_str()).await.unwrap();
    let messages: Vec<_> = transcript
        .items
        .iter()
        .filter(|item| item.kind == "user_message")
        .collect();
    assert_eq!(messages.len(), 2);
    assert_eq!(
        serde_json::from_str::<Value>(&messages[1].payload_json).unwrap()["speaker"],
        "Jo"
    );
    assert_eq!(messages[1].turn_id, turn.as_str());
    assert!(
        !transcript
            .items
            .iter()
            .any(|item| item.payload_json.contains("Stale reply"))
    );
    let card = bench
        .bot()
        .await
        .decision_cards_json
        .iter()
        .map(|raw| serde_json::from_str::<Value>(raw).unwrap())
        .find(|card| card["payload"]["proposal"].is_object())
        .unwrap();
    assert_eq!(card["origin"]["speaker"], "Jo");
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    let prompt = requests[1].to_string();
    assert!(prompt.contains("Message 1"));
    assert!(prompt.contains("Mei: First question"));
    assert!(prompt.contains("Message 2"));
    assert!(prompt.contains("Jo: Another question"));
    bench.state.shutdown();
}

/// An API model is asked again after its tools, and reads then what came meanwhile. An answer that it
/// writes stays, and the next turn answers what came during it (SIGO-1580).
#[tokio::test]
async fn an_api_model_takes_messages_between_its_steps_and_keeps_every_answer() {
    for with_tool in [true, false] {
        let root = Root::new();
        let protocol = "openai-completions";
        let release = Arc::new(Notify::new());
        let first = if with_tool {
            asks(protocol, "list_routines", &json!({}))
        } else {
            replies(protocol, "First answer")
        };
        let (base_url, requests) = model_endpoint_gated(
            vec![first, replies(protocol, "Second answer")],
            None,
            Some(Arc::clone(&release)),
        )
        .await;
        let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
        let port = bench.state.turns.owner_messages();
        let bot: sigo_types::id::BotId = bench.bot_id.parse().unwrap();
        let mut finished = port.subscribe();
        let send = async |text: &str| {
            port.send(
                bot.clone(),
                text.parse().unwrap(),
                sigo_bots::ChatMessage::new("Telegram", text),
                sigo_bots::ChatTarget::Main,
            )
            .await
            .unwrap()
        };
        let turn = send("Question").await;
        eventually("first model request", async || {
            (!requests.lock().unwrap().is_empty()).then_some(())
        })
        .await;
        let later = send("And").await;
        assert_ne!(later, turn);
        assert_eq!(send("And").await, later);
        assert_eq!(send("Also").await, later);
        release.notify_one();
        let mut replies = Vec::new();
        for _ in 0..if with_tool { 1 } else { 2 } {
            let turn = tokio::time::timeout(Duration::from_secs(5), finished.recv()).await;
            replies.push(turn.unwrap().unwrap().reply);
        }
        let expected: &[&str] = if with_tool {
            &["Second answer"]
        } else {
            &["First answer", "Second answer"]
        };
        assert_eq!(replies, expected);
        {
            let requests = requests.lock().unwrap();
            assert_eq!(requests.len(), 2);
            assert!(!requests[0].to_string().contains("Also"));
            let messages = requests[1]["messages"].as_array().unwrap();
            let last = messages.iter().rev().take(2).map(Value::to_string);
            let last: Vec<_> = last.collect();
            assert!(
                last[0].contains("Also") && last[1].contains("And"),
                "{last:?}"
            );
        }

        // The chat app gets each answer once, also when a turn took the message in.
        let told = async |turn| port.direct_reply(&bot, turn).await.unwrap().unwrap();
        let said = |text: &str| sigo_bots::DirectReply::Replied(text.to_owned());
        assert_eq!(told(&turn).await, said(expected[0]));
        let second = if with_tool { "" } else { "Second answer" };
        assert_eq!(told(&later).await, said(second));
        let now = port.recover_turn(&bot, None, &"And".parse().unwrap()).await;
        let now = now.unwrap().unwrap();
        assert_eq!(now, if with_tool { turn } else { later });
        bench.state.shutdown();
    }
}

#[tokio::test]
async fn after_thirty_days_the_transcript_keeps_one_boundary_and_the_prompt_forgets() {
    let root = Root::new();
    let protocol = "openai-completions";
    let (base_url, requests) = model_endpoint(vec![
        replies(protocol, "A"),
        replies(protocol, "B"),
        replies(protocol, "C"),
    ])
    .await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let port = bench.state.turns.owner_messages();
    let bot = bench.bot_id.parse().unwrap();
    let group = port
        .open_outside(&bot, "Group", "Source", OutsideAccess::AnswerOnly)
        .await
        .unwrap();
    let mut finished = port.subscribe();
    let mut send = async |op: &str, text: &str| {
        port.send_outside(
            &bot,
            &group,
            op.parse().unwrap(),
            sigo_bots::OutsideMessage::to_bot("Mei", text),
        )
        .await
        .unwrap();
        finished.recv().await.unwrap();
    };
    let read = async || bench.conversation(group.as_str()).await.unwrap();
    send("one", "Previous context").await;
    bench.clock.advance(Duration::from_secs(30 * 86400 - 1));
    assert_eq!(read().await.compacted_through_seq, 0);
    send("two", "Still remembered").await;
    bench.clock.advance(Duration::from_hours(30 * 24));
    let expired = read().await;
    assert!(expired.compacted_through_seq > 0);
    assert_eq!(read().await.items, expired.items);
    assert!(
        expired
            .items
            .iter()
            .any(|item| item.text == "Previous context")
    );
    assert_eq!(
        expired
            .items
            .iter()
            .filter(|item| item.payload_json.contains("context_reset"))
            .count(),
        1
    );
    send("three", "New question").await;
    let requests = requests.lock().unwrap();
    assert!(requests[1].to_string().contains("Previous context"));
    assert!(!requests[2].to_string().contains("Previous context"));
    assert!(!requests[2].to_string().contains("Still remembered"));
    assert!(requests[2].to_string().contains("New question"));
    bench.state.shutdown();
}

#[tokio::test]
async fn a_directory_answer_waits_for_the_owner_slot_and_for_resume() {
    for pause in [false, true] {
        let root = Root::new();
        let protocol = "openai-completions";
        let release = Arc::new(Notify::new());
        let (base_url, requests) = model_endpoint_gated(
            vec![
                replies(protocol, "First reply"),
                replies(protocol, "Got the directory"),
            ],
            None,
            Some(Arc::clone(&release)),
        )
        .await;
        let bench = Bench::start(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
        let bot = bench.bot_id.parse().unwrap();
        let update = async |action: &str| {
            bench
                .state
                .update_bot(&sigo_protocol::bots::v1::UpdateBotRequest {
                    bot_id: bench.bot_id.clone(),
                    action: action.into(),
                    ..Default::default()
                })
                .await
                .unwrap()
        };
        eventually("first request", async || {
            (!requests.lock().unwrap().is_empty()).then_some(())
        })
        .await;
        let card = bench
            .state
            .turns
            .open_decision_card(
                &bot,
                "question",
                "task_place",
                &json!({
                    "title": "Where?", "prompt": "Where?", "directoryQuestion": true,
                    "allowFreeText": true, "options": [], "answerableOn": "trusted_device"
                }),
                false,
            )
            .await
            .unwrap()
            .unwrap();
        if pause {
            update("pause").await;
        }
        let answer = bench
            .state
            .turns
            .answer_decision(AnswerDecisionCardRequest {
                bot_id: bench.bot_id.clone(),
                card_id: card.id.to_string(),
                expected_version: card.version,
                answer_json: json!({ "kind": "text", "text": "Project directory" }).to_string(),
                device_label: "Test".to_owned(),
            })
            .await
            .unwrap();
        assert!(answer.ok);
        assert_eq!(requests.lock().unwrap().len(), 1);
        release.notify_one();
        bench.says("First reply").await;
        if pause {
            assert_eq!(requests.lock().unwrap().len(), 1);
            update("resume").await;
        }
        bench.says("Got the directory").await;
        let requests = requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert!(requests[1].to_string().contains("Project directory"));
        bench.state.shutdown();
    }
}

/// An API whose owner can choose another model at any time.
struct ChosenModel {
    api: HttpModelAccess,
    model: std::sync::Mutex<&'static str>,
}

impl ModelAccessPort for ChosenModel {
    fn auto_assign_ready_coding_plan<'a>(&'a self, bot: &'a BotId) -> BoxFuture<'a, ()> {
        self.api.auto_assign_ready_coding_plan(bot)
    }

    fn model_readiness<'a>(&'a self, bot: &'a BotId) -> BoxFuture<'a, ModelReadiness> {
        self.api.model_readiness(bot)
    }

    fn resolve_model_target<'a>(
        &'a self,
        bot: &'a BotId,
    ) -> BoxFuture<'a, Result<ResolvedModelTarget, ModelTargetError>> {
        Box::pin(async move {
            let mut target = self.api.resolve_model_target(bot).await?;
            if let ResolvedModelTarget::HttpApi { model_id, .. } = &mut target {
                *model_id = self.model.lock().unwrap().parse().unwrap();
            }
            Ok(target)
        })
    }

    fn report_cli_quota_exhausted<'a>(
        &'a self,
        _: &'a str,
        _: Option<&'a ModelId>,
        _: &'a str,
        _: Option<UnixMs>,
        _: Vec<BotId>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn report_credential_runtime_failure<'a>(
        &'a self,
        _: &'a CredentialId,
        _: &'a str,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn report_credential_limit<'a>(
        &'a self,
        _: &'a CredentialId,
        _: &'a str,
        _: Option<UnixMs>,
        _: Vec<BotId>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn report_cli_signed_out<'a>(&'a self, _: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn refresh_host_runtimes(&self, _: bool) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }
}

/// An API model is asked once for each step of a turn (SIGO-1584).
#[tokio::test]
async fn a_turn_ends_with_the_model_that_it_began_with() {
    let root = Root::new();
    let protocol = "openai-completions";
    let release = Arc::new(Notify::new());
    let (base_url, requests) = model_endpoint_gated(
        vec![
            asks(protocol, "list_routines", &json!({})),
            replies(protocol, "First answer"),
            replies(protocol, "Second answer"),
        ],
        None,
        Some(Arc::clone(&release)),
    )
    .await;
    let brain = Arc::new(ChosenModel {
        api: HttpModelAccess { protocol, base_url },
        model: std::sync::Mutex::new("before"),
    });
    let bench = Bench::start(&root.0, Arc::<ChosenModel>::clone(&brain)).await;
    eventually("first model request", async || {
        (!requests.lock().unwrap().is_empty()).then_some(())
    })
    .await;
    *brain.model.lock().unwrap() = "after";
    release.notify_one();
    bench.says("First answer").await;

    let port = bench.state.turns.owner_messages();
    let more = sigo_bots::ChatMessage::new("Telegram", "More");
    let bot = bench.bot_id.parse().unwrap();
    port.send(
        bot,
        "more".parse().unwrap(),
        more,
        sigo_bots::ChatTarget::Main,
    )
    .await
    .unwrap();
    bench.says("Second answer").await;
    let asked: Vec<_> = requests
        .lock()
        .unwrap()
        .iter()
        .map(|request| request["model"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(asked, ["before", "before", "after"]);
    bench.state.shutdown();
}
