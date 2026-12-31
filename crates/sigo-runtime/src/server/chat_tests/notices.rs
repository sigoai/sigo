use super::*;
use sigo_service_client::{
    RelayIdentity, RelayOperation, RuntimeRelay, ServiceOrigin, ServiceResult,
};

struct Linked(RelayIdentity);

impl RuntimeRelay for Linked {
    fn linked_identity(&self) -> BoxFuture<'_, ServiceResult<Option<RelayIdentity>>> {
        Box::pin(async { Ok(Some(self.0.clone())) })
    }

    fn authorize(
        &self,
        _: RelayIdentity,
        _: RelayOperation,
        _: [u8; 32],
    ) -> BoxFuture<'_, ServiceResult<SecretString>> {
        panic!("Decision links only need public discovery")
    }
}

/// A link to an account service, and the service that tells where its Web app is.
pub(super) async fn link() -> (Arc<dyn RuntimeRelay>, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let discovery = tokio::spawn(async move {
        loop {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = [0; 1024];
            let count = socket.read(&mut buffer).await.unwrap();
            assert!(buffer[..count].starts_with(b"GET /.well-known/sigo HTTP/1.1"));
            let body = json!({"service":"sigo", "version":2, "providers":[], "jwks":format!("http://{address}/keys"), "relay":"https://relay.example.org", "web":"https://bots.example.org"}).to_string();
            socket
                .write_all(
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    )
                    .as_bytes(),
                )
                .await
                .unwrap();
        }
    });
    let relay = Linked(RelayIdentity {
        environment_id: "01234567-89ab-cdef-0123-456789abcdef".parse().unwrap(),
        service_origin: ServiceOrigin::parse(&format!("http://{address}")).unwrap(),
    });
    (Arc::new(relay), discovery)
}

async fn linked(telegram: &FakeTelegram, dir: PathBuf) -> (Runtime, tokio::task::JoinHandle<()>) {
    let (relay, discovery) = link().await;
    let mut lifecycle = RuntimeLifecycle::new();
    lifecycle.telegram = Some(telegram.client());
    lifecycle.clock = Some(Arc::new(FakeClock::new(UnixMs(1_800_000_000_000))));
    lifecycle.relay = Some(relay);
    (Runtime::start_with_lifecycle(dir, lifecycle), discovery)
}

pub(super) async fn open(runtime: &Runtime, bot: &str, kind: &str, payload: Value) -> Value {
    let card = runtime
        .lifecycle
        .turns
        .get()
        .unwrap()
        .open_decision_card(
            &bot.parse().unwrap(),
            kind,
            &Uuid::new_v4().to_string(),
            &payload,
            false,
        )
        .await
        .unwrap()
        .unwrap();
    serde_json::to_value(card).unwrap()
}

#[tokio::test]
async fn a_paired_owner_receives_one_plain_question_without_a_link_or_phone() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(dir.clone(), &telegram, clock, None);
    let (bot, _, _) = pair(&runtime, &telegram).await;
    let question = open(
        &runtime,
        &bot,
        "question",
        json!({"title":"Color", "prompt":"Which color?\nPrivate details"}),
    )
    .await;
    wait_for_replies(&telegram, 1).await;
    assert_eq!(
        telegram.sent().await,
        [
            json!({"chat_id":9, "text":"Question: Which color?\nReply to this message with your answer."})
        ]
    );
    telegram.push(reply(701, 8, 1, "Red")).await;
    wait_for_replies(&telegram, 2).await;
    assert_eq!(
        telegram.sent().await[1],
        json!({"chat_id":8, "text":"This Bot is private."})
    );
    assert_eq!(
        card(&runtime, &bot, &question["id"]).await["status"],
        "pending"
    );
    runtime.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
}

fn reply(update: i64, sender: i64, to: i64, text: &str) -> Value {
    let mut reply = message(update, sender, text);
    reply["message"]["reply_to_message"] = json!({"message_id": to, "chat": {"id": sender, "type":"private"},
            "from":{"id":123_456_789,"is_bot":true},"text":"Question: Which color?"});
    reply
}

pub(super) async fn card(runtime: &Runtime, bot: &str, id: &Value) -> Value {
    runtime
        .bot(bot)
        .await
        .decision_cards_json
        .iter()
        .map(|raw| serde_json::from_str::<Value>(raw).unwrap())
        .find(|card| card["id"] == *id)
        .unwrap()
}

#[tokio::test]
async fn refused_private_and_decision_replies_wait_and_removal_cancels_retry() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(dir.clone(), &telegram, clock, None);
    let (bot, account, _) = pair(&runtime, &telegram).await;
    telegram.limit_next_send(1).await;
    let started = tokio::time::Instant::now();
    telegram.push(message(701, 8, "Private")).await;
    wait_for_replies(&telegram, 1).await;
    assert!(started.elapsed() >= Duration::from_secs(1));
    assert_eq!(
        telegram.sent().await,
        [json!({"chat_id":8,"text":"This Bot is private."})]
    );
    open(
        &runtime,
        &bot,
        "guardrail",
        json!({"title":"Merge", "detail":"Allow?"}),
    )
    .await;
    wait_for_replies(&telegram, 2).await;
    telegram.limit_next_send(1).await;
    let started = tokio::time::Instant::now();
    telegram.push(reply(702, 9, 2, "yes")).await;
    runtime.settled(&telegram).await;
    assert!(started.elapsed() >= Duration::from_secs(1));
    assert_eq!(
        telegram.sent().await[2]["text"],
        "Open Sigo to review this decision."
    );
    // Longer than anybody waits, so removal has to interrupt it.
    telegram.limit_next_send(3600).await;
    telegram.push(message(703, 7, "Private")).await;
    tokio::time::timeout(PATIENCE, async {
        while telegram.attempts().await.len() < 6 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    tokio::time::timeout(
        PATIENCE,
        runtime.chats().remove_chat_account(
            &RemoveChatAccountRequest {
                account_id: account.id,
            },
            RpcCallOptions::default(),
        ),
    )
    .await
    .unwrap()
    .unwrap();
    wait_idle(&runtime).await;
    assert_eq!(telegram.sent().await.len(), 3);
    runtime.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_duplicate_notice_and_a_forged_author_cannot_create_turns_or_answers() {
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
    let reached = telegram.stop_at(Boundary::NoticeSent).await;
    let question = open(
        &runtime,
        &bot,
        "question",
        json!({"title":"Color", "prompt":"Which color?", "allowFreeText":true, "options":[]}),
    )
    .await;
    tokio::time::timeout(PATIENCE, reached)
        .await
        .unwrap()
        .unwrap();
    runtime.stop().await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    wait_for_replies(&telegram, 2).await;
    telegram.push(reply(701, 9, 1, "Old copy")).await;
    let mut forged = reply(702, 9, 2, "Wrong author");
    forged["message"]["reply_to_message"]["from"]["id"] = json!(555);
    telegram.push(forged).await;
    runtime.settled(&telegram).await;
    assert_eq!(
        card(&runtime, &bot, &question["id"]).await["status"],
        "pending"
    );
    assert!(
        !runtime
            .main(&bot)
            .await
            .items
            .iter()
            .any(|i| i.kind == "user_message")
    );
    telegram.push(reply(703, 9, 2, "Blue")).await;
    runtime.settled(&telegram).await;
    assert_eq!(
        card(&runtime, &bot, &question["id"]).await["answer"]["text"],
        "Blue"
    );
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_reply_after_restart_answers_only_the_quoted_question() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(dir.clone(), &telegram, Arc::clone(&clock), None);
    let (bot, _, _) = pair(&runtime, &telegram).await;
    let first = open(
        &runtime,
        &bot,
        "question",
        json!({"title":"Color", "prompt":"Which color?", "allowFreeText":true, "options":[]}),
    )
    .await;
    wait_for_replies(&telegram, 1).await;
    runtime.stop().await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, None);
    runtime.bot(&bot).await;
    let second = open(
        &runtime,
        &bot,
        "question",
        json!({"title":"Size", "prompt":"Which size?", "allowFreeText":true, "options":[]}),
    )
    .await;
    wait_for_replies(&telegram, 2).await;
    assert_eq!(
        telegram.sent().await[1]["text"],
        "Question: Which size?\nReply to this message with your answer."
    );
    telegram.push(reply(701, 9, 1, "Red")).await;
    runtime.settled(&telegram).await;
    let saved = card(&runtime, &bot, &first["id"]).await;
    assert_eq!(saved["status"], "answered");
    assert_eq!(saved["answer"]["text"], "Red");
    assert_eq!(
        saved["answer"]["source"],
        json!({"kind":"chat_account","label":"Telegram"})
    );
    assert_eq!(
        card(&runtime, &bot, &second["id"]).await["status"],
        "pending"
    );
    telegram.push(reply(702, 9, 1, "Blue")).await;
    runtime.settled(&telegram).await;
    assert_eq!(
        card(&runtime, &bot, &first["id"]).await["answer"]["text"],
        "Red"
    );
    assert_eq!(
        card(&runtime, &bot, &second["id"]).await["status"],
        "pending"
    );
    runtime.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn trusted_decisions_return_the_exact_link_without_settling() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let (runtime, discovery) = linked(&telegram, dir.clone()).await;
    let (bot, _, _) = pair(&runtime, &telegram).await;
    for (index, (kind, payload, expected)) in [
        ("guardrail", json!({"title":"Merge", "detail":"Allow the merge?"}), "Guardrail: Allow the merge?"),
        ("delivery", json!({"title":"Review"}), "Review: Ready for your review."),
        ("question", json!({"title":"Directory", "prompt":"Which directory?", "answerableOn":"trusted_device"}), "Question: Which directory?"),
        ("question", json!({"title":"Pick", "prompt":"Choose an option", "allowFreeText":false}), "Question: Choose an option"),
    ].into_iter().enumerate() {
        let decision = open(&runtime, &bot, kind, payload).await;
        let id = decision["id"].as_str().unwrap();
        let link = format!("https://bots.example.org/computers/01234567-89ab-cdef-0123-456789abcdef/bots/{bot}?decision={id}");
        wait_for_replies(&telegram, 2 * index + 1).await;
        assert_eq!(telegram.sent().await[2 * index], json!({"chat_id":9,"text":format!("{expected}\n{link}")}));
        let offset = i64::try_from(index).unwrap();
        telegram.push(reply(701 + offset, 9, 1 + 2 * offset, "yes")).await;
        runtime.settled(&telegram).await;
        wait_for_replies(&telegram, 2 * index + 2).await;
        assert_eq!(telegram.sent().await[2 * index + 1], json!({"chat_id":9,"text":link}));
        assert_eq!(card(&runtime, &bot, &decision["id"]).await["status"], "pending");
    }
    runtime.stop().await;
    discovery.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

pub(super) async fn mute(runtime: &Runtime, bot: &str, muted: bool) {
    use sigo_protocol::routines::v1::{RoutinesServiceClient, SetBotRoutineMuteRequest};

    let request = SetBotRoutineMuteRequest {
        bot_id: bot.into(),
        muted,
    };
    RoutinesServiceClient::new(runtime.rpc.clone())
        .set_bot_routine_mute(&request, RpcCallOptions::default())
        .await
        .unwrap();
}

#[tokio::test]
async fn mute_suppresses_pending_notices_and_unmute_resumes_without_repeating() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let (runtime, discovery) = linked(&telegram, dir.clone()).await;
    let (bot, _, _) = pair(&runtime, &telegram).await;
    let mute = |muted| mute(&runtime, &bot, muted);
    open(&runtime, &bot, "question", json!({"prompt":"First?"})).await;
    wait_for_replies(&telegram, 1).await;
    mute(true).await;
    let pending = open(&runtime, &bot, "question", json!({"prompt":"Second?"})).await;
    tokio::time::timeout(PATIENCE, async {
        loop {
            let snapshot = sigo_protocol::runtime_state::read_runtime_state(&dir)
                .unwrap()
                .unwrap();
            if snapshot
                .push_alerts
                .iter()
                .any(|alert| alert.card_id == pending["id"] && alert.resolved)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(telegram.sent().await.len(), 1);
    mute(false).await;
    wait_for_replies(&telegram, 2).await;
    open(&runtime, &bot, "question", json!({"prompt":"Third?"})).await;
    wait_for_replies(&telegram, 3).await;
    let sent = telegram.sent().await;
    assert_eq!(sent.len(), 3);
    assert!(
        sent[1]["text"]
            .as_str()
            .unwrap()
            .starts_with("Question: Second?")
    );
    assert!(
        sent[2]["text"]
            .as_str()
            .unwrap()
            .starts_with("Question: Third?")
    );
    runtime.stop().await;
    discovery.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn moving_keeps_confirmed_notices_and_deduplicates_quoted_replies() {
    let telegram = FakeTelegram::start().await;
    let source = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let destination = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(source.clone(), &telegram, Arc::clone(&clock), None);
    let (bot, _, _) = pair(&runtime, &telegram).await;
    open(
        &runtime,
        &bot,
        "question",
        json!({"title":"Directory", "prompt":"Which directory?", "answerableOn":"trusted_device"}),
    )
    .await;
    wait_for_replies(&telegram, 1).await;
    telegram.push(reply(701, 9, 1, "yes")).await;
    runtime.settled(&telegram).await;
    wait_for_replies(&telegram, 2).await;
    let bundle = runtime.check_migration(&bot).await;
    runtime.stop().await;
    let runtime = Runtime::start_on(
        destination.clone(),
        &telegram,
        clock,
        None,
        "env-destination",
    );
    sigo_protocol::bots::v1::BotSnapshotsServiceClient::new(runtime.rpc.clone())
        .import_migration(&bundle, RpcCallOptions::default())
        .await
        .unwrap();
    runtime.submit(&bot, TOKEN).await.unwrap();
    telegram.push(reply(701, 9, 1, "yes")).await;
    telegram.push(reply(702, 9, 1, "yes")).await;
    runtime.settled(&telegram).await;
    wait_for_replies(&telegram, 3).await;
    assert_eq!(telegram.sent().await.len(), 3);
    assert_eq!(
        telegram.sent().await[2]["text"],
        "Open Sigo to review this decision."
    );
    runtime.stop().await;
    std::fs::remove_dir_all(source).unwrap();
    std::fs::remove_dir_all(destination).unwrap();
}

#[tokio::test]
async fn an_orderly_stop_waits_for_the_answer_to_a_send() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, task) = brain(None).await;
    let start = || {
        let (clock, model) = (Arc::clone(&clock), Arc::clone(&model));
        Runtime::start(dir.clone(), &telegram, clock, Some(model))
    };
    let runtime = start();
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram
        .answer_next_send_after(Duration::from_millis(500))
        .await;
    let question =
        json!({"title":"Color", "prompt":"Which color?", "allowFreeText":true, "options":[]});
    open(&runtime, &bot, "question", question).await;
    wait_for_replies(&telegram, 1).await;
    runtime.stop().await;

    let runtime = start();
    telegram
        .answer_next_send_after(Duration::from_millis(500))
        .await;
    telegram.push(message(701, 9, "Hello")).await;
    wait_for_replies(&telegram, 2).await;
    runtime.stop().await;

    let runtime = start();
    telegram.push(message(702, 9, "Again")).await;
    wait_for_replies(&telegram, 3).await;
    runtime.stop().await;
    let sent = telegram.sent().await;
    let said: Vec<_> = sent.iter().map(|m| m["text"].as_str().unwrap()).collect();
    assert_eq!(
        said,
        [
            "Question: Which color?\nReply to this message with your answer.",
            "Hello from Ada.",
            "Hello from Ada."
        ]
    );
    assert_eq!(runtime_replies(&dir), 0);
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn an_orderly_stop_waits_for_the_answer_to_a_line_about_a_message() {
    let setup = inbox::Setup::new().await;
    let runtime = setup.start();
    pair(&runtime, &setup.telegram).await;
    setup
        .telegram
        .answer_next_send_after(Duration::from_millis(500))
        .await;
    let mut sticker = message(701, 9, "");
    let said = sticker["message"].as_object_mut().unwrap();
    said.remove("text");
    said.insert("sticker".to_owned(), json!({"file_id": "sticker"}));
    setup.telegram.push(sticker).await;
    // Telegram shows the line, and its answer is still on the way.
    wait_for_replies(&setup.telegram, 1).await;
    runtime.stop().await;

    let runtime = setup.start();
    runtime.settled(&setup.telegram).await;
    assert_eq!(setup.telegram.sent().await.len(), 1);
    setup.end(runtime).await;
}

/// Replies that are still to be sent.
fn runtime_replies(dir: &std::path::Path) -> i64 {
    let db = rusqlite::Connection::open(dir.join("bots.sqlite")).unwrap();
    db.query_row(
        "SELECT COUNT(*) FROM chatapp_replies WHERE sent = 0",
        [],
        |row| row.get(0),
    )
    .unwrap()
}
