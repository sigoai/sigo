use super::*;

#[tokio::test]
async fn create_now_starts_one_turn_even_with_concurrent_answers_and_replay() {
    let root = Root::new();
    let protocol = "openai-completions";
    let (base_url, requests) = model_endpoint(vec![
        asks(protocol, "bot_propose_bot", &json!({
            "name":"Nova","summary":"Checks releases.","responsibility":"Check the latest release.",
            "start":{"kind":"now"}
        })),
        replies(protocol, "Ready for review."),
        replies(protocol, "The release is ready."),
    ]).await;
    let brain = Arc::new(HttpModelAccess { protocol, base_url });
    let bench = Bench::start(&root.0, Arc::<HttpModelAccess>::clone(&brain)).await;
    bench.says("Ready for review.").await;
    let details = bench.bot().await;
    let card: Value = serde_json::from_str(&details.decision_cards_json[0]).unwrap();
    assert_eq!(card["payload"]["start"], json!({"kind":"now"}));
    let bot_id = card["payload"]["botId"].as_str().unwrap().to_owned();
    let create = |state: &BotsServiceState| {
        let request = AnswerDecisionCardRequest {
            bot_id: bench.bot_id.clone(),
            card_id: card["id"].as_str().unwrap().to_owned(),
            expected_version: 1,
            answer_json: json!({"decision":"create"}).to_string(),
            device_label: "Mac".to_owned(),
        };
        let turns = state.turns.clone();
        async move { turns.answer_decision(request).await.unwrap() }
    };
    let (first, second) = tokio::join!(create(&bench.state), create(&bench.state));
    assert!(first.ok && second.ok);
    assert_eq!(first.card_json, second.card_json);
    let nova = GetBotConversationRequest {
        conversation_id: bot_id.clone(),
        bot_id,
    };
    let details = eventually("first report", async || {
        let details = bench.state.get_bot_conversation(&nova).await.unwrap();
        details
            .items
            .iter()
            .any(|i| i.payload_json.contains("The release is ready."))
            .then_some(details)
    })
    .await;
    let opening = details
        .items
        .iter()
        .find(|i| i.kind == "assistant_message")
        .unwrap();
    assert!(opening.payload_json.contains("I start now."));
    bench.state.shutdown();
    let reopened = Bench::open(&root.0, brain, None).await.0;
    assert_eq!(create(&reopened).await.card_json, first.card_json);
    assert_eq!(requests.lock().unwrap().len(), 3);
    reopened.shutdown();
}

#[tokio::test]
async fn only_valid_schedules_and_conditions_reach_the_owner() {
    let root = Root::new();
    let protocol = "openai-completions";
    let proposal = |start| {
        asks(
            protocol,
            "bot_propose_bot",
            &json!({
                "name":"Nova","summary":"Checks releases.","responsibility":"Check the latest release.",
                "start":start
            }),
        )
    };
    let schedule = json!({"kind":"schedule","scheduleKind":"cron","cron":"0 9 * * 1-5"});
    let condition = json!({
        "kind":"condition","source":{"sourceKind":"repository","repoPath":"/tmp/repo","metric":"dirty_files"},
        "operator":"gt","threshold":0
    });
    let (base_url, requests) = model_endpoint(vec![
        proposal(json!({"kind":"now","trigger":schedule})),
        proposal(json!({"kind":"routine","trigger":{"kind":"webhook"}})),
        proposal(json!({"kind":"routine","trigger":{"kind":"schedule","cron":"0 25 * * *"}})),
        proposal(json!({"kind":"routine","trigger":{"kind":"condition","operator":"gt"}})),
        proposal(json!({"kind":"routine","trigger":{"kind":"schedule","cron":"0 9 31 2 *"}})),
        proposal(json!({"kind":"routine","trigger":schedule})),
        proposal(json!({"kind":"routine","trigger":condition})),
        replies(protocol, "Ready for review."),
    ])
    .await;
    let bench = Bench::start(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    bench.says("Ready for review.").await;
    let details = bench.bot().await;
    let cards: Vec<Value> = details
        .decision_cards_json
        .iter()
        .map(|s| serde_json::from_str::<Value>(s).unwrap())
        .filter(|c| c["kind"] == "new_bot")
        .collect();
    assert_eq!(cards.len(), 2, "{cards:?}");
    let schedule_card = cards.iter().find(|c| c["status"] == "superseded").unwrap();
    let condition_card = cards.iter().find(|c| c["status"] == "pending").unwrap();
    assert_eq!(
        schedule_card["payload"]["start"]["label"],
        "Weekdays at 09:00 UTC"
    );
    assert_eq!(
        schedule_card["payload"]["start"]["trigger"]["cron"],
        "0 9 * * 1-5"
    );
    assert_eq!(
        condition_card["payload"]["start"]["trigger"]["pollIntervalMs"],
        60_000
    );
    let requests = requests.lock().unwrap();
    assert!(requests[2]["messages"].to_string().contains("Webhook"));
    assert!(requests[3]["messages"].to_string().contains("trigger.cron"));
    bench.state.shutdown();
}

/// The answer to a question starts a turn in Main, so another conversation asks in its own words.
#[tokio::test]
async fn a_side_conversation_opens_no_question_in_main() {
    let root = Root::new();
    let protocol = "openai-completions";
    let (base_url, requests) = model_endpoint(vec![
        asks(
            protocol,
            "bot_ask_owner",
            &json!({"question":"Which project?", "options":["Atlas","Boreal"]}),
        ),
        replies(protocol, "Which project do you mean?"),
    ])
    .await;
    let bench = Bench::create(&root.0, Arc::new(HttpModelAccess { protocol, base_url })).await;
    let request = SendBotMessageRequest {
        bot_id: bench.bot_id.clone(),
        conversation_id: "side_1".to_owned(),
        opens_conversation: true,
        operation_id: "op_side".to_owned(),
        text: "Plan the project".to_owned(),
        ..Default::default()
    };
    bench.state.turns.send_message(request).await.unwrap();
    eventually("the answer", async || {
        (requests.lock().unwrap().len() == 2).then_some(())
    })
    .await;
    assert!(
        requests.lock().unwrap()[1]["messages"]
            .to_string()
            .contains("Ask with this tool only in Main or in the conversation of a Task.")
    );
    assert_eq!(bench.bot().await.decision_cards_json, Vec::<String>::new());
    bench.state.shutdown();
}
